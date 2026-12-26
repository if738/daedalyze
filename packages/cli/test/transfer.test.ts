/* biome-ignore-all lint/suspicious/noTemplateCurlyInString: variables in texts and settings */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-transfer-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));
/** Claude Code and Codex. */
const basic = () => cpSync(fixture, repo, { recursive: true });
const put = (file: string, text: string | Buffer) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const read = (file: string) => readFileSync(join(repo, file), "utf8");

async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(argv, io);
  return { code, stdout, stderr };
}
const transfer = (component: string, to: string, ...rest: string[]) =>
  dz("transfer", component, repo, "--to", to, ...rest);

/** Shows the change, writes exactly that, and gives what was shown. */
async function carry(component: string, to: string, ...rest: string[]) {
  const shown = await transfer(component, to, ...rest);
  expect(shown.stderr).toBe("");
  const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
  expect((await transfer(component, to, ...rest, "--confirm", id)).code).toBe(EXIT.ok);
  return shown.stdout;
}
const statusOf = async (name: string): Promise<string[]> => {
  const { items } = JSON.parse((await dz("drift", repo, "--all", "--format", "json")).stdout);
  return items
    .filter((i: { sides: { name: string }[] }) => i.sides.some((s) => s.name === name))
    .map((i: { status: string }) => i.status);
};

const SKILL =
  "---\nname: deploy\ndescription: Deploys. Use for a release.\n---\n\n# Deploy\n\nRun `scripts/go.sh`.\n";

describe("dz transfer", () => {
  it("a skill with its files, after which drift finds nothing", async () => {
    basic();
    put(".claude/skills/deploy/SKILL.md", SKILL);
    put(".claude/skills/deploy/scripts/go.sh", "#!/bin/sh\necho go\n");
    chmodSync(join(repo, ".claude/skills/deploy/scripts/go.sh"), 0o755);
    expect(await statusOf("deploy")).toEqual(["only"]);
    const shown = await transfer("deploy", "codex");
    expect(shown.stdout).toContain("skill deploy: claude-code -> codex");
    expect(shown.stdout).toContain("with the files next to it: scripts/go.sh");
    expect(shown.stdout).toContain("nothing is lost");
    expect(existsSync(join(repo, ".agents/skills/deploy"))).toBe(false);

    await carry("deploy", "codex");
    expect(read(".agents/skills/deploy/SKILL.md")).toBe(SKILL);
    expect(read(".agents/skills/deploy/scripts/go.sh")).toBe("#!/bin/sh\necho go\n");
    // Windows has no such mark.
    if (process.platform !== "win32")
      expect(statSync(join(repo, ".agents/skills/deploy/scripts/go.sh")).mode & 0o100).toBe(0o100);
    expect(await statusOf("deploy")).toEqual(["same"]);
    const again = await transfer("deploy", "codex");
    expect(again).toMatchObject({
      code: EXIT.config,
      stderr: expect.stringContaining("has the same already"),
    });
  });

  it("names every field, piece of syntax and file that is lost", async () => {
    basic();
    put(
      ".claude/skills/deploy/SKILL.md",
      SKILL.replace("---\n\n", "allowed-tools: Bash(git:*)\ncontext: fork\n---\n\n").replace(
        "Run ",
        "For $ARGUMENTS, state: !`git status`. Run ${CLAUDE_SKILL_DIR}/",
      ),
    );
    put(".claude/skills/deploy/logo.png", Buffer.from([0x89, 0x50, 0, 1, 0xff]));
    const { stdout } = await transfer("deploy", "codex", "--format", "json");
    const { transfer: plan, preview } = JSON.parse(stdout);
    expect(plan.losses.map((l: { what: string }) => l.what).sort()).toEqual(
      [
        "!`git status`",
        "$ARGUMENTS",
        "${CLAUDE_SKILL_DIR}",
        "allowed-tools",
        "context",
        "logo.png",
      ].sort(),
    );
    expect(preview.files.map((f: { file: string }) => f.file)).toEqual([
      ".agents/skills/deploy/SKILL.md",
    ]);
  });

  it("a command becomes a skill where there are no commands", async () => {
    basic();
    const shown = await carry("release-notes", "codex");
    expect(shown).toContain("codex has no commands in a repository, so it becomes a skill");
    expect(shown).toContain("which the model may start by itself");
    expect(shown).toContain("disable-model-invocation:");
    expect(read(".agents/skills/release-notes/SKILL.md")).toContain("name: release-notes\n");
    expect(await statusOf("release-notes")).toEqual(["same"]);
  });

  it("a rule goes into the counterpart of its file", async () => {
    basic();
    const rule = "Keep public API changes backwards compatible.";
    await carry(rule, "codex");
    expect(read("AGENTS.md")).toContain(`- ${rule}\n`);
    expect(await statusOf(rule)).toEqual(["same"]);
  });

  it("an instruction replaces its counterpart only with the diff shown", async () => {
    basic();
    const shown = await carry("CLAUDE.md", "codex");
    expect(shown).toContain("AGENTS.md is there already: its text is replaced");
    expect(shown).toContain("+- Keep public API changes backwards compatible.");
    expect(read("AGENTS.md")).toBe(read("CLAUDE.md"));
    expect(await statusOf("CLAUDE.md")).toEqual(["same"]);
  });

  it("an instruction for paths goes where the vendor has such a place", async () => {
    put("CLAUDE.md", "# Shop\n");
    put(".github/copilot-instructions.md", "# Shop\n");
    put(".claude/rules/tests.md", "---\npaths:\n  - '**/*.test.ts'\n---\n\nUse the fake clock.\n");
    // Copilot CLI reads .claude/rules by itself.
    const reads = await transfer(".claude/rules/tests.md", "copilot-cli");
    expect(reads.stderr).toContain("reads .claude/rules/tests.md itself");
    const refused = await transfer(".claude/rules/tests.md", "codex");
    expect(refused).toMatchObject({
      code: EXIT.config,
      stderr: expect.stringContaining("cannot limit an instruction to the files a pattern matches"),
    });
    put(
      ".github/instructions/api.instructions.md",
      "---\napplyTo: 'src/**/*.ts'\n---\n\nValidate.\n",
    );
    await carry(".github/instructions/api.instructions.md", "claude-code");
    expect(read(".claude/rules/api.md")).toMatch(/^---\npaths:\n {2}- src\/\*\*\/\*\.ts\n---\n/);
  });

  it("makes the first file of a vendor that has none here", async () => {
    put("CLAUDE.md", "# Shop\n\n- Run the tests.\n\nSee @docs/style.md.\n");
    const shown = await carry("CLAUDE.md", "codex");
    expect(shown).toContain("@docs/style.md: claude-code replaces it in the text");
    expect(shown).toContain("with this file codex counts as used here");
    expect(read("AGENTS.md")).toBe(read("CLAUDE.md"));
    put("apps/web/CLAUDE.md", "Web only.\n");
    const nested = await carry("apps/web/CLAUDE.md", "codex");
    expect(nested).toContain("loading: codex does not load it in a session started here");
    expect(read("apps/web/AGENTS.md")).toBe("Web only.\n");
  });

  it("an agent keeps its instructions, and the list of tools it loses is named", async () => {
    basic();
    // The instructions are compared, not the TOML around them.
    expect(await statusOf("code-reviewer")).toEqual(["same"]);
    put(
      ".claude/agents/tester.md",
      '---\nname: tester\ndescription: Tests a change.\ntools: Read, Grep\nmodel: opus\n---\n\nWrite the missing "tests".\n',
    );
    const shown = await carry("tester", "codex");
    expect(shown).toContain(
      "tools: Read, Grep: the names are those of claude-code; without a list",
    );
    expect(shown).toContain("model: opus:");
    expect(read(".codex/agents/tester.toml")).not.toContain("opus");
    expect(await statusOf("tester")).toEqual(["same"]);
  });

  it("says why it cannot be done", async () => {
    basic();
    put(".claude/commands/bare.md", "Do it.\n");
    const cases: [string, string, string][] = [
      ["bare", "codex", "needs a description"],
      ["security-checklist", "codex", "has the same already"],
      ["security-checklist", "copilot-cli", "reads"],
      [".claude/rules/api.md", "cursor", "nothing can be carried over to cursor"],
    ];
    for (const [component, to, why] of cases) {
      const { code, stderr } = await transfer(component, to, "--from", "claude-code");
      expect(stderr, component).toContain(why);
      expect(code).toBe(EXIT.config);
    }
    const given = await transfer("bare", "codex", "-d", "Does it.");
    expect(given.code).toBe(EXIT.ok);
    expect(given.stdout).toContain(".claude/commands/bare.md has no description");
  });
});

describe("dz transfer of what runs code", () => {
  const VENDORS = ["claude-code", "codex", "copilot-cli"] as const;
  type Vendor = (typeof VENDORS)[number];
  const SERVERS = ".github/mcp.json";
  const HOOK_FILE = {
    "claude-code": ".claude/settings.json",
    codex: ".codex/hooks.json",
    "copilot-cli": ".github/hooks/hooks.json",
  };
  const pairs = VENDORS.flatMap((from) =>
    VENDORS.filter((to) => to !== from).map((to) => [from, to] as [Vendor, Vendor]),
  );
  /** Statuses that `drift` gives the pairs of two vendors, of one kind. */
  const pairOf = async (from: string, to: string, kind: string) => {
    const { items } = JSON.parse((await dz("drift", repo, "--all", "--format", "json")).stdout);
    return items
      .filter((i: { sides: { vendor: string; kind: string }[] }) => {
        const vendors = i.sides.map((s) => s.vendor);
        return i.sides[0]?.kind === kind && vendors.includes(from) && vendors.includes(to);
      })
      .map((i: { status: string }) => i.status);
  };
  const hooks = (event: string, hook: object, matcher?: string) =>
    JSON.stringify({ hooks: { [event]: [{ ...(matcher ? { matcher } : {}), hooks: [hook] }] } });
  const command = (text: string, more = {}) => ({ type: "command", command: text, ...more });

  it.each(pairs)("a hook and servers from %s to %s are the same afterwards", async (from, to) => {
    put(HOOK_FILE[from], hooks("PreToolUse", command("node check.mjs --all"), "Bash"));
    const http = "https://mcp.example/v1";
    if (from === "codex")
      put(
        ".codex/config.toml",
        `[mcp_servers.tracker]\ncommand = "npx"\nargs = ["-y", "tracker@1.2.3"]\nenv_vars = ["TRACKER_TOKEN"]\n\n[mcp_servers.tracker.env]\nLEVEL = "all"\n\n[mcp_servers.docs]\nurl = "${http}"\nbearer_token_env_var = "DOCS_TOKEN"\n`,
      );
    else
      put(
        from === "claude-code" ? ".mcp.json" : SERVERS,
        JSON.stringify({
          mcpServers: {
            tracker: {
              command: "npx",
              args: ["-y", "tracker@1.2.3"],
              env: { TRACKER_TOKEN: "${TRACKER_TOKEN}", LEVEL: "all" },
            },
            docs: { type: "http", url: http, headers: { Authorization: "Bearer ${DOCS_TOKEN}" } },
          },
        }),
      );

    // Copilot CLI reads the files of Claude Code by itself, so there is nothing to copy.
    if (from === "claude-code" && to === "copilot-cli") {
      put(".github/copilot-instructions.md", "# Shop\n");
      for (const what of ["hook:PreToolUse:Bash:0.0", "mcpServer:docs"])
        expect((await transfer(what, to, "--from", from)).stderr).toContain("itself");
      expect(await pairOf(from, to, "hook")).toEqual(["same"]);
      expect(await pairOf(from, to, "mcpServer")).toEqual(["same", "same"]);
      return;
    }
    const { ir } = JSON.parse((await dz("scan", repo, "--format", "json")).stdout);
    const hook = ir.nodes.find(
      (n: { kind: string; vendor: string }) => n.kind === "hook" && n.vendor === from,
    );
    const shown = await carry(hook.id, to);
    expect(shown).toContain("This will run code on your machine");
    expect(shown).toContain("  runs:      node check.mjs --all");
    expect(shown).toContain("nothing is lost");
    expect(shown).toContain("the command once there");
    expect(read(HOOK_FILE[to])).toContain("node check.mjs --all");
    expect(await pairOf(from, to, "hook")).toEqual(["same"]);

    const server = await carry("mcpServer:tracker", to, "--from", from);
    expect(server).toContain("is given:  TRACKER_TOKEN from your environment");
    await carry("mcpServer:docs", to, "--from", from);
    expect(await pairOf(from, to, "mcpServer")).toEqual(["same", "same"]);
    const written = read(
      { codex: ".codex/config.toml", "claude-code": ".mcp.json", "copilot-cli": SERVERS }[to],
    );
    for (const part of ["LEVEL", "DOCS_TOKEN", "TRACKER_TOKEN"]) expect(written).toContain(part);
  });

  it("refuses a server with a secret, and does not repeat it", async () => {
    const servers = {
      env: { command: "node", args: ["s.mjs"], env: { API_KEY: "hunter2" } },
      argument: { command: "node", args: ["s.mjs", "--api-key", "hunter2"] },
      header: { type: "http", url: "https://x.example", headers: { "X-Api-Key": "hunter2" } },
      bearer: {
        type: "http",
        url: "https://x.example",
        headers: { Authorization: "Bearer hunter2" },
      },
      loose: { command: "npx", args: ["-y", "tracker"] },
      sse: { type: "sse", url: "https://x.example/sse" },
    };
    put(".mcp.json", JSON.stringify({ mcpServers: servers }));
    put("AGENTS.md", "# Shop\n");
    for (const name of Object.keys(servers)) {
      const { code, stdout, stderr } = await transfer(`mcpServer:${name}`, "codex");
      expect(code, name).toBe(EXIT.config);
      const why = { loose: "no exact version", sse: "it speaks SSE" }[name];
      expect(stderr, name).toContain(why ?? "looks like a secret");
      expect(stdout + stderr).not.toContain("hunter2");
    }
    expect(existsSync(join(repo, ".codex"))).toBe(false);
  });

  it("names every field that is lost, and a tool the other does not know", async () => {
    put("AGENTS.md", "# Shop\n");
    const line = '"$CLAUDE_PROJECT_DIR"/check.sh';
    put(
      ".claude/settings.json",
      hooks("PreToolUse", command(line, { timeout: 5, if: "Bash(git *)" }), "NotebookEdit"),
    );
    const lost = async (component: string, to: string) => {
      const { stdout } = await transfer(component, to, "--from", "claude-code", "--format", "json");
      const { losses } = JSON.parse(stdout).transfer;
      return losses.map((l: { what: string }) => l.what);
    };
    expect(await lost("PreToolUse:NotebookEdit:0.0", "codex")).toEqual([
      "timeout",
      "if",
      "$CLAUDE_PROJECT_DIR",
      "matcher",
    ]);
    const headers = { "X-Team": "shop", "X-Key": "${TEAM_KEY}" };
    const web = { type: "http", url: "https://x.example", headers, alwaysLoad: true };
    put(".mcp.json", JSON.stringify({ mcpServers: { web } }));
    expect(await lost("mcpServer:web", "codex")).toEqual([
      "header X-Team",
      "header X-Key",
      "alwaysLoad",
    ]);
  });

  it("refuses an event the other lacks, a hook that is no command and one that is off", async () => {
    put("AGENTS.md", "# Shop\n");
    const PROMPT = { type: "prompt", prompt: "Is it safe?" };
    const cases: [string, object, string][] = [
      ["WorktreeCreate", command("node a.mjs"), "Codex has no event WorktreeCreate"],
      ["Stop", PROMPT, "it is no command"],
    ];
    for (const [event, hook, why] of cases) {
      put(".claude/settings.json", hooks(event, hook));
      const { code, stderr } = await transfer(`${event}:*:0.0`, "codex");
      expect(stderr).toContain(why);
      expect(code).toBe(EXIT.config);
    }
    const off = { command: "node", args: ["s.mjs"], disabled: true };
    put(".github/mcp.json", JSON.stringify({ mcpServers: { off } }));
    expect((await transfer("mcpServer:off", "codex")).stderr).toContain(
      "copilot-cli does not run mcpServer off (disabled), and a copy would run",
    );
  });

  it("replaces a server of the same name, and keeps a hook at the same point", async () => {
    const file = JSON.parse(hooks("Stop", command("node a.mjs")));
    put(".claude/settings.json", JSON.stringify(file));
    put(".codex/hooks.json", hooks("Stop", command("node b.mjs")));
    const shown = await carry("Stop:*:0.0", "codex", "--from", "claude-code");
    expect(shown).toContain("another hook at the same point, which stays: both run (node b.mjs)");
    for (const name of ["a.mjs", "b.mjs"]) expect(read(".codex/hooks.json")).toContain(name);

    put(".mcp.json", JSON.stringify({ mcpServers: { t: { command: "node", args: ["new.mjs"] } } }));
    put(
      ".codex/config.toml",
      '# Ours\nmodel = "gpt-5.2"\n\n[mcp_servers.t]\ncommand = "node"\nargs = ["old.mjs"]\nenabled_tools = ["read"]\n',
    );
    const replaced = await carry("mcpServer:t", "codex", "--from", "claude-code");
    expect(replaced).toContain("has another server of this name: it is replaced");
    expect(replaced).toContain("enabled_tools of codex: the server there is replaced as a whole");
    const config = read(".codex/config.toml");
    expect(config).toContain("# Ours");
    expect(config).toContain("new.mjs");
    expect(config).not.toContain("old.mjs");
    expect(await pairOf("claude-code", "codex", "mcpServer")).toEqual(["same"]);
  });

  it("says when the new file keeps another vendor from reading its own", async () => {
    // Copilot CLI passes over .github/mcp.json where there is an .mcp.json.
    const server = (name: string) => ({ command: "node", args: [`${name}.mjs`] });
    put(
      ".github/mcp.json",
      JSON.stringify({ mcpServers: { one: server("one"), two: server("two") } }),
    );
    put("CLAUDE.md", "# Shop\n");
    const shown = await transfer("mcpServer:one", "claude-code", "--from", "copilot-cli");
    expect(shown.stdout).toContain(
      "mcpServer two of copilot-cli: copilot-cli no longer loads it: the new file takes the place of .github/mcp.json",
    );
    expect(shown.stdout).not.toContain("one of copilot-cli: copilot-cli");
  });

  it("carries a hook of one's own settings only with a word about it", async () => {
    put("AGENTS.md", "# Shop\n");
    put(".claude/settings.local.json", hooks("Stop", command("node a.mjs")));
    const { stdout } = await transfer("Stop:*:0.0", "codex");
    expect(stdout).toContain("it is in your own settings; for codex it goes into a file everyone");
  });
});
