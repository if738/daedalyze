import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HeadlessExit, RunRequest, SandboxMcpServer } from "@daedalyze/adapter-kit";
import { describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";
import { database, insert, recorded, temporary } from "./sessions.ts";

const { headless } = adapter;
if (!headless) throw new Error("no headless");

function repoOf(files: Record<string, string>): string {
  const root = temporary();
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const request = (over: Partial<RunRequest> = {}): RunRequest => ({
  runId: "11111111-1111-4111-8111-111111111111",
  prompt: "-v fix it",
  workdir: repoOf({}),
  maxTurns: 10,
  timeoutSeconds: 60,
  allowedTools: [],
  disallowedTools: [],
  env: {},
  ...over,
});

const start = async (over: Partial<RunRequest> = {}, mcp: SandboxMcpServer[] = []) => {
  const made = await headless.invocation(request(over), {
    home: "/home/dz",
    workdir: "/work",
    mcp,
  });
  return { ...made, config: JSON.parse(made.env.OPENCODE_CONFIG_CONTENT ?? "null") };
};

describe("a headless run of OpenCode", () => {
  it("takes the prompt as it is and lets the container be the boundary", async () => {
    const { argv, config, env } = await start({ env: { EVAL_X: "1" } });
    expect(argv.slice(-2)).toEqual(["--", "-v fix it"]);
    expect(argv).toContain("--auto");
    expect(env.EVAL_X).toBe("1");
    expect(config).toEqual({ share: "disabled", mcp: { servers: {} } });
  });

  it("puts mocks in place of servers and switches the others off", async () => {
    const workdir = repoOf({
      "opencode.json": JSON.stringify({
        mcp: {
          beta: { type: "local", command: ["real"], codemode: false },
          gamma: { type: "remote", url: "https://example.com/mcp" },
        },
      }),
    });
    const { config } = await start({ workdir }, [
      { name: "beta", command: "node", args: ["mock.mjs"] },
      { name: "extra", command: "node", args: ["extra.mjs"] },
    ]);
    expect(config.mcp.servers).toEqual({
      beta: { type: "local", command: ["node", "mock.mjs"], codemode: false },
      extra: { type: "local", command: ["node", "extra.mjs"] },
      gamma: { type: "local", command: ["false"], disabled: true },
    });
  });

  it("makes permission rules of the lists, the forbidden last", async () => {
    const { argv, config } = await start({
      allowedTools: ["Bash(npm test:*)", "edit", "mcp__my.server__find"],
      disallowedTools: ["read(*.pem)", "mcp__beta"],
    });
    expect(argv).not.toContain("--auto");
    const rules = (config.permissions as Record<string, string>[]).map(
      ({ action, resource, effect }) => `${effect} ${action} ${resource}`,
    );
    expect(rules[0]).toBe("deny * *");
    expect(rules).toContain("allow read *");
    expect(rules.slice(-5)).toEqual([
      "allow shell npm test *",
      "allow edit *",
      "allow my_server_find *",
      "deny read *.pem",
      "deny beta_* *",
    ]);
  });

  it("hands over the key of the provider the model is from, and opens its host only", async () => {
    const workdir = repoOf({ "opencode.json": '{ "model": "openai/gpt-6" }' });
    const own = await start({ workdir });
    expect(own.secrets).toEqual({ OPENAI_API_KEY: ["OPENAI_API_KEY"] });
    expect(own.egress).toEqual(["api.openai.com"]);
    const asked = await start({ workdir, model: "anthropic/claude-sonnet-5-6" });
    expect(asked.argv).toContain("--model=anthropic/claude-sonnet-5-6");
    expect(Object.keys(asked.secrets)).toEqual(["ANTHROPIC_API_KEY"]);
    // Which one OpenCode picks is not known then.
    expect(Object.keys((await start()).secrets)).toEqual(headless.credentials);
    await expect(start({ model: "local/x" })).rejects.toThrow("no way to the provider of local/x");
  });

  it("refuses to test the harness of version 1 with version 2", async () => {
    const workdir = repoOf({ ".daedalyze/config.yaml": "versions:\n  opencode: 1\n" });
    await expect(start({ workdir })).rejects.toThrow("versions: { opencode: 1 }");
  });
});

describe("what a run of OpenCode leaves", () => {
  function exit(stdout: object[], over: Partial<HeadlessExit> = {}, cost?: number): HeadlessExit {
    const home = temporary();
    const rows = recorded(2);
    if (cost !== undefined)
      for (const { data } of rows.session_message ?? []) {
        const priced = data as { cost?: number };
        if (priced.cost !== undefined) priced.cost = cost;
      }
    const db = database(join(home, ".local/share/opencode/opencode.db"), rows);
    insert(db, rows);
    db.close();
    return {
      exitCode: 0,
      stdout: `${stdout.map((line) => JSON.stringify(line)).join("\n")}\n{"type":"te`,
      stderr: "",
      timedOut: false,
      home,
      workdir: repoOf({}),
      sandboxHome: "/home/dz",
      sandboxWorkdir: "/work",
      ...over,
    };
  }
  const reply = { type: "text", part: { text: "done" } };

  it("is its session, the inputs of its tools, the reply and the cost", async () => {
    const outcome = await headless.collect(
      exit([{ type: "text", part: { text: "first" } }, reply], {}, 0.01),
      request({ mcpMocks: { beta: {} } }),
    );
    expect(outcome).toMatchObject({ status: "completed", lastMessage: "done", workdir: "/work" });
    // Those of the subagent and of the summary too.
    expect(outcome.costUsd).toBeCloseTo(0.15);
    expect(outcome.events[0]).toMatchObject({ type: "session.start", from: "run" });
    expect(outcome.events.find((e) => e.type === "mcp.call")).toMatchObject({ server: "beta" });
    const call = outcome.events.find((e) => e.type === "tool.call" && e.tool === "write");
    expect(call?.type === "tool.call" && outcome.toolInputs?.get(call.callId)).toMatchObject({
      content: "private text\n",
    });
  });

  it("has no cost when OpenCode knows no price", async () => {
    expect(await headless.collect(exit([reply]), request())).not.toHaveProperty("costUsd");
  });

  it("says why it failed or that it ran out of time", async () => {
    const error = { type: "error", error: { type: "unknown", message: "invalid x-api-key" } };
    expect(await headless.collect(exit([reply, error], { exitCode: 1 }), request())).toMatchObject({
      status: "error",
      error: "invalid x-api-key",
    });
    const silent = exit([], { exitCode: 2, stderr: "one\nno such flag\n" });
    expect(await headless.collect(silent, request())).toMatchObject({ error: "no such flag" });
    const late = await headless.collect(exit([], { exitCode: 137, timedOut: true }), request());
    expect(late.status).toBe("timeout");
    expect(late.events.length).toBeGreaterThan(10);
  });

  it("is nothing but the error when no session was made", async () => {
    const none = { ...exit([], { exitCode: 1, stderr: "bad config" }), home: temporary() };
    expect(await headless.collect(none, request())).toMatchObject({
      status: "error",
      events: [],
      error: "bad config",
    });
  });
});
