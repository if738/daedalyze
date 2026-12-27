/* biome-ignore-all lint/suspicious/noTemplateCurlyInString: variables of a config */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT, run } from "../src/index.ts";
import type { MeasureHooks } from "../src/measure.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-measure-"));
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});

const SERVER = join(import.meta.dirname, "../../runner/test/mcp-server.mjs").replaceAll("\\", "/");
const NODE = process.execPath.replaceAll("\\", "/");
let n = 0;
let root = "";
let home = "";
let cache = "";
beforeEach(() => {
  const base = join(tmp, String(n++));
  root = join(base, "repo");
  home = join(base, "home");
  cache = join(base, "cache");
  for (const dir of [root, home, cache]) mkdirSync(dir, { recursive: true });
  vi.stubEnv("XDG_CACHE_HOME", cache);
});
function put(file: string, text: string, dir = root): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}
const log = () => join(root, "seen.log").replaceAll("\\", "/");
const seen = (): string[] =>
  existsSync(log()) ? readFileSync(log(), "utf8").trim().split("\n") : [];
const server = (mode: string, more = {}) => ({
  command: NODE,
  args: [SERVER, mode, log()],
  ...more,
});
const claude = (mcpServers: Record<string, unknown>) =>
  put(".mcp.json", JSON.stringify({ mcpServers }));

let asked: string[] = [];
async function budget(args: string[] = [], hooks: Partial<MeasureHooks> = {}) {
  let out = "";
  let err = "";
  asked = [];
  const code = await run(
    ["budget", root, ...args],
    {
      stdout: (t) => {
        out += t;
      },
      stderr: (t) => {
        err += t;
      },
    },
    {
      measure: {
        confirm: async (question) => asked.push(question) > 0,
        ...hooks,
      },
    },
  );
  return { code, out, err };
}
const sizes = () => JSON.parse(readFileSync(join(cache, "daedalyze", "mcp-sizes.json"), "utf8"));
const lines = async (args: string[] = []) =>
  JSON.parse((await budget(["--format", "json", ...args])).out).reports.flatMap(
    (r: { report: { lines: { kind: string }[] } }) =>
      r.report.lines.filter((l) => l.kind === "mcpServer"),
  );

// Each test starts Node.js a few times.
describe("budget --measure-mcp", { timeout: 30_000 }, () => {
  it("starts nothing without the flag, and nothing when the user says no", async () => {
    claude({ plain: server("plain") });
    const { out, err } = await budget();
    expect(out).toContain("unknown size: 1 (MCP tool schemas; budget --measure-mcp asks");
    expect(err).toBe("");
    const refused = await budget(["--measure-mcp"], { confirm: async () => false });
    expect(refused.err).toContain("nothing was started");
    expect(refused.code).toBe(EXIT.ok);
    expect(seen()).toEqual([]);
  });

  it("shows what runs, asks, and keeps the size without a name or a text", async () => {
    claude({ plain: server("plain", { alwaysLoad: true }) });
    const { out, err } = await budget(["--measure-mcp"]);
    expect(asked).toEqual(["ask them? [y/N] "]);
    expect(err).toContain("plain (Claude Code)");
    expect(err).toContain(
      `starts ${NODE.includes(" ") ? JSON.stringify(NODE) : NODE} ${SERVER} plain`,
    );
    expect(err).toContain("This is no sandbox");
    expect(err).toMatch(/plain \(Claude Code\): 2 tools, \d+ tokens; their names \d+/);
    expect(out).toMatch(/mcpServer +plain +full, measured \d{4}-\d\d-\d\d/);
    expect(out).not.toContain("unknown size");
    expect(seen()).not.toContain("tools/call");

    const kept = sizes();
    expect(JSON.stringify(kept)).not.toMatch(/one|Does|Ask for/);
    expect(Object.values(kept.servers)).toMatchObject([
      { tools: 2, tokens: { "local:o200k_base": { full: expect.any(Number) } } },
    ]);
    // Later reports know it and start nothing.
    const before = seen().length;
    expect(await lines()).toMatchObject([
      { part: "full", tokens: expect.any(Number), size: { origin: "observed" } },
    ]);
    expect(seen()).toHaveLength(before);
    // Another config is another server.
    claude({ plain: server("plain", { alwaysLoad: true, env: { MODE: "2" } }) });
    expect(await lines()).toMatchObject([{ tokens: null }]);
  });

  it("counts the names only where the schemas are loaded on demand", async () => {
    claude({ later: server("plain"), now: server("plain", { alwaysLoad: true }) });
    await budget(["--measure-mcp"]);
    const [a, b] = await lines();
    const [later, now] = a.part === "name" ? [a, b] : [b, a];
    expect(later.part).toBe("name");
    expect(later.tokens).toBeGreaterThan(0);
    expect(later.tokens).toBeLessThan(now.tokens);
    // One program for both: the fields that are not about the start do not count.
    expect(seen().filter((line) => line.startsWith("start"))).toHaveLength(1);
  });

  it("asks a server of two vendors once", async () => {
    claude({ plain: server("plain") });
    put(
      ".codex/config.toml",
      `[mcp_servers.plain]\ncommand = "${NODE}"\nargs = ${JSON.stringify([SERVER, "plain", log()])}\n`,
    );
    const { err } = await budget(["--measure-mcp", "--yes"]);
    expect(asked).toEqual([]);
    expect(err).toContain("plain (Claude Code, Codex)");
    expect(seen().filter((line) => line.startsWith("start"))).toHaveLength(1);
    expect(await lines()).toMatchObject([
      { tokens: expect.any(Number) },
      { tokens: expect.any(Number) },
    ]);
  });

  it("gives a server the variables its config names, not all", async () => {
    vi.stubEnv("TEST_TOKEN", "sesame-street");
    vi.stubEnv("DZ_OTHER", "private");
    claude({
      env: server("env", { env: { TEST_TOKEN: "${TEST_TOKEN}", DZ_MODE: "${DZ_MODE:-test}" } }),
    });
    const { out, err } = await budget(["--measure-mcp", "--yes", "--format", "json"]);
    expect(err).toContain("gets TEST_TOKEN from your environment");
    expect(err).toContain("sets DZ_MODE");
    expect(err).not.toContain("sesame");
    expect(JSON.parse(out).measured).toMatchObject([{ status: "measured" }]);
    const given = seen()
      .find((line) => line.startsWith("env "))
      ?.split(" ");
    expect(given).toEqual(expect.arrayContaining(["TEST_TOKEN", "DZ_MODE"]));
    expect(given).not.toContain("DZ_OTHER");
  });

  it("goes on after a crash and a server without an answer", async () => {
    vi.stubEnv("TEST_TOKEN", "sesame-street");
    claude({
      a: server("crash", { env: { TEST_TOKEN: "${TEST_TOKEN}" } }),
      b: server("silent"),
      c: server("paged"),
    });
    const { code, out, err } = await budget(["--measure-mcp", "--yes", "--format", "json"], {
      timeoutMs: 4_000,
    });
    expect(code).toBe(EXIT.ok);
    expect(JSON.parse(out).measured).toMatchObject([
      {
        name: "a",
        status: "failed",
        reason: "the program ended with exit code 3 before it answered: no token <redacted>",
      },
      { name: "b", status: "failed", reason: "no list of tools after 4 s" },
      { name: "c", status: "measured", tools: 3 },
    ]);
    expect(err).not.toContain("sesame");
    expect(Object.keys(sizes().servers)).toHaveLength(1);
  });

  it("leaves out what it cannot start as it is, and what is not of the repository", async () => {
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    put(".claude.json", JSON.stringify({ mcpServers: { mine: server("plain") } }), home);
    put(
      ".cursor/mcp.json",
      JSON.stringify({ mcpServers: { other: server("plain", { envFile: ".env" }) } }),
    );
    claude({
      key: server("plain", { env: { KEY: "${DZ_NOT_SET}" } }),
      open: {
        type: "http",
        url: "http://mcp.example.com/",
        headers: { Authorization: "Bearer ${PATH}" },
      },
      gone: { command: "dz-no-such-program" },
      extra: { type: "http", url: "https://mcp.example.com/", headers: { "X-Team": "a" } },
    });
    const { err } = await budget(["--measure-mcp", "--user", "--home", home]);
    expect(err).toContain("mine (Claude Code): it is not configured in the repository");
    expect(err).toMatch(/other \(Cursor.*\): it takes variables from a file/);
    expect(err).toContain("key (Claude Code): the variable DZ_NOT_SET it needs is not set");
    expect(err).toContain("open (Claude Code): its address is http");
    expect(err).toContain("gone (Claude Code): dz-no-such-program is not on PATH");
    expect(err).toContain("extra (Claude Code): its header X-Team is not sent here");
    expect(err).toContain("there is no MCP server to ask");
    expect(asked).toEqual([]);
    expect(seen()).toEqual([]);
  });

  it("checks the budget for the schemas of a server", async () => {
    put(".daedalyze/config.yaml", "budgets:\n  mcp_schema_tokens_per_server: { fail: 10 }\n");
    claude({ later: server("plain"), now: server("plain", { alwaysLoad: true }) });
    expect((await budget()).code).toBe(EXIT.ok);
    const { code, out } = await budget(["--measure-mcp"]);
    expect(code).toBe(EXIT.findings);
    expect(out).toMatch(/error: the tool schemas of MCP server now are \d+ tokens, over the fail/);
    expect(out).not.toContain("MCP server later are");
  });

  it("does not ask in a script, so it wants --yes there", async () => {
    claude({ plain: server("plain") });
    expect((await budget(["--measure-mcp", "--format", "json"])).code).toBe(EXIT.config);
    expect((await budget(["--yes"])).code).toBe(EXIT.config);
    expect(seen()).toEqual([]);
  });
});
