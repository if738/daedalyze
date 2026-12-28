import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type DockerExec, type FakeAction, fakeDriver } from "@daedalyze/runner";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

/**
 * `script` graders through the CLI, with a scripted agent and a docker that
 * only acts: the commands "run" on the directories that they were given.
 */

const tmp = mkdtempSync(join(tmpdir(), "dz-cli-script-"));
/** Its own temporary directory: other test files leave theirs in the common one meanwhile. */
const temps = ["TMPDIR", "TEMP", "TMP"].map((name) => [name, process.env[name]] as const);
for (const [name] of temps) process.env[name] = tmp;
afterAll(() => {
  for (const [name, value] of temps)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  rmSync(tmp, { recursive: true, force: true });
});

let repo = "";
let store = "";
let agents = 0;
let act: (there: (path: string) => boolean, prompt: string) => FakeAction[];

const write = (rel: string, text: string) => {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
};
const scenario = (name: string, graders: string, extra = "") =>
  write(
    `.daedalyze/scenarios/${name}.yaml`,
    `prompt: Do ${name}\nruns: 1\n${extra}expect:\n${graders}`,
  );

beforeEach(() => {
  repo = mkdtempSync(join(tmp, "repo-"));
  store = `${repo}.sqlite`;
  agents = 0;
  act = () => [{ write: "result.txt", text: "good" }, { reply: "Done." }];
  write("CLAUDE.md", "# App\n");
});

/** Commands of the tests: `has <file> <text>` over the layers, `say <n>`, `missing`. */
function command(run: string, layers: string[]): { code: number; out: string } {
  const [name, file = "", text = ""] = run.split(" ");
  if (name === "missing") return { code: 127, out: "sh: 1: missing: not found" };
  if (name === "ok") return { code: 0, out: "all fine" };
  if (name === "bad")
    return {
      code: 1,
      out: `${[1, 2, 3, 4, 5, 6, 7].map((n) => `line ${n}`).join("\n")}\n\u001b[31mtoken=abcdef123456\u001b[0m in ${repo}`,
    };
  const at = layers.map((l) => join(l, file)).filter((p) => existsSync(p));
  const good = at.length > 0 && readFileSync(at.at(-1) as string, "utf8").includes(text);
  return { code: good ? 0 : 1, out: good ? "found" : `no ${text} in ${file}` };
}

function docker({ up = true, images = true } = {}) {
  const calls: string[][] = [];
  const state = new Map<string, { code: number; out: string }>();
  let layers: string[] = [];
  const exec: DockerExec = async (args) => {
    calls.push(args);
    const name = args.at(-1) ?? "";
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (args[0] === "version") return up ? ok("29.0\n") : { code: 1, stdout: "", stderr: "" };
    if (args[0] === "image")
      return images || name.startsWith("daedalyze") ? ok("sha256:1") : { ...ok(), code: 1 };
    if (args[0] === "create") {
      const made = args[2] as string;
      if (made.startsWith("dz-lay")) {
        layers = args
          .map((a) => /^type=bind,source=(.*),target=\/opt\//.exec(a)?.[1])
          .filter((a) => a !== undefined);
        state.set(made, { code: 0, out: "" });
      } else state.set(made, command(name, layers));
      return ok();
    }
    if (args[0] === "start") return ok(state.get(name)?.out);
    if (args[0] === "inspect")
      return ok(
        JSON.stringify({
          Status: "exited",
          Error: "",
          ExitCode: state.get(name)?.code,
          StartedAt: "2026-01-01T00:00:00Z",
          FinishedAt: "2026-01-01T00:00:01Z",
        }),
      );
    return ok();
  };
  return { exec, calls };
}

async function dz(argv: string[], exec: DockerExec = docker().exec) {
  let stdout = "";
  let stderr = "";
  const agent = fakeDriver("claude-code", ({ workdir, prompt }) => {
    agents += 1;
    return { costUsd: 0.1, actions: act((path) => existsSync(join(workdir, path)), prompt) };
  });
  const own = argv[0] === "dataset" ? [] : ["--run-store", store];
  const code = await run(
    [...argv, ...own],
    { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
    { drivers: { "claude-code": agent }, sandbox: { exec, hostEnv: {} } },
  );
  return { code, stdout, stderr };
}
const left = () => readdirSync(tmp).filter((f) => /^dz-(checks?|run)-/.test(f));

describe("dz run with commands", () => {
  const GOOD = "  - script: has result.txt good\n    name: the result is good\n";

  it("shows them in the plan, in both formats, and runs nothing for it", async () => {
    write(".daedalyze/checks/a/t.js", "x");
    write(".daedalyze/solutions/a/result.txt", "good");
    scenario(
      "a",
      `${GOOD}  - script: { run: ok, files: .daedalyze/checks/a, image: "mine:1", timeout_seconds: 5 }\n`,
      "solution: .daedalyze/solutions/a\n",
    );
    const d = docker();
    const text = await dz(["run", repo, "--dry-run"], d.exec);
    expect(text.code).toBe(EXIT.ok);
    expect(text.stderr).toContain(
      [
        "checks: 2 commands on the results of the runs, in containers without network or keys",
        "  the result is good: has result.txt good (at most 60 s, has a solution)",
        "  script ok (image mine:1, 1 file of .daedalyze/checks/a, at most 5 s, has a solution)",
        "  tried first without the agent, before a run is paid for",
      ].join("\n"),
    );
    const { stdout } = await dz(["run", repo, "--dry-run", "--format", "json"], d.exec);
    expect(JSON.parse(stdout).scripts).toEqual([
      {
        name: "the result is good",
        run: "has result.txt good",
        cwd: ".",
        timeoutSeconds: 60,
        solution: true,
      },
      {
        run: "ok",
        cwd: ".",
        timeoutSeconds: 5,
        image: "mine:1",
        files: { dir: ".daedalyze/checks/a", count: 1 },
        solution: true,
      },
    ]);
    expect(d.calls.some((c) => c[0] === "create")).toBe(false);
  });

  it("tries them first, then grades the work of the agent with them", async () => {
    write(".daedalyze/solutions/a/result.txt", "good");
    scenario("a", GOOD, "solution: .daedalyze/solutions/a\n");
    const ran = await dz(["run", repo, "--yes"]);
    expect(ran.stderr).toContain("trying the checks without the agent:");
    expect(ran.stderr).toMatch(
      /a {2}the result is good {2}fails before the work, passes on the solution {2}1\.0 s\n {8}no good in result\.txt/,
    );
    expect(ran.stderr).toContain("score 1.00");
    expect(ran.code).toBe(EXIT.ok);

    act = () => [{ write: "result.txt", text: "poor" }, { reply: "Done." }];
    const poor = await dz(["run", repo, "--yes"]);
    expect(poor.code).toBe(EXIT.findings);
    expect(poor.stdout).toContain("the result is good: 0/1 passed");
    expect(left()).toEqual([]);
  });

  it("starts no run when a check is broken", async () => {
    write(".daedalyze/solutions/b/other.txt", "x");
    scenario("a", "  - script: missing\n");
    scenario("b", GOOD, "solution: .daedalyze/solutions/b\n");
    const { code, stderr } = await dz(["run", repo, "--yes"]);
    expect(code).toBe(EXIT.config);
    expect(stderr).toContain("error: exit 127: command not found; for a file");
    expect(stderr).toContain(
      "error: does not pass on the solution of its own scenario (exit 1 in 1.0 s)",
    );
    expect(stderr).toContain("2 checks cannot grade the runs, so no run was started");
    expect(agents).toBe(0);
    expect(left()).toEqual([]);
  });

  it("needs docker and the images for them, whatever drives the agent", async () => {
    scenario("a", "  - script: { run: ok, image: mine:1 }\n");
    const down = await dz(["run", repo, "--yes"], docker({ up: false }).exec);
    expect(down.stderr).toContain("the runs need Docker");
    const missing = await dz(["run", repo, "--yes"], docker({ images: false }).exec);
    expect(missing.stderr).toContain(
      "the checks need an image that this machine does not have: mine:1; build or pull it first",
    );
    expect([down.code, missing.code, agents]).toEqual([EXIT.config, EXIT.config, 0]);
  });

  it("prints what a failed command wrote only when asked, cleaned, and never stores it", async () => {
    scenario("a", "  - script: bad\n  - not: { script: ok }\n    name: is not ok\n");
    const quiet = await dz(["run", repo, "--yes"]);
    // The preflight shows the end of it: no agent took part there.
    expect(quiet.stderr).toContain("line 7");
    expect(quiet.stderr).not.toContain("output of");
    const loud = await dz(["run", repo, "--yes", "--show-output", "--format", "json"]);
    const output = loud.stderr.slice(loud.stderr.indexOf("  output of"));
    expect(output).toContain("  output of bad, default/a claude-code #1:\n    line 1\n");
    expect(output).toContain("    token=[REDACTED:assignment] in ./\n");
    expect(output).toContain("  output of is not ok, default/a claude-code #1:\n    all fine\n");
    for (const text of [loud.stdout, readFileSync(store).toString("latin1")]) {
      expect(text).not.toContain("line 1");
      expect(text).not.toContain("abcdef123456");
    }
  });

  it("says when the other side of a comparison starts from something else", async () => {
    write(".claude/skills/x/SKILL.md", "---\nname: x\ndescription: X.\n---\n\nbody\n");
    scenario("a", "  - script: has .claude/skills/x/SKILL.md body\n");
    const { stderr } = await dz(["run", repo, "--yes", "--ablate", "skill:x"]);
    expect(stderr).toContain("fails without skill x");
    expect(stderr).toContain(
      "warn: already differs without the agent: fails without skill x (exit 1 in 1.0 s), passes as it is (exit 0 in 1.0 s)",
    );
    expect(agents).toBe(2);
  });
});

describe("dz prove with commands", () => {
  it("tells a skill that helps from one that does nothing and one that harms", async () => {
    for (const skill of ["helpful", "useless", "harmful"]) {
      write(
        `.claude/skills/${skill}/SKILL.md`,
        `---\nname: ${skill}\ndescription: The ${skill} skill.\n---\n\nDo it.\n`,
      );
      for (const n of [1, 2, 3])
        scenario(`${skill}-${n}`, `  - skill_invoked: ${skill}\n  - script: has result.txt good\n`);
    }
    act = (there, prompt) => {
      const skill = /helpful|useless|harmful/.exec(prompt)?.[0] ?? "";
      const has = there(`.claude/skills/${skill}/SKILL.md`);
      const good = skill === "helpful" ? has : skill === "harmful" ? !has : true;
      return [
        ...(has ? [{ skill }] : []),
        { write: "result.txt", text: good ? "good" : "poor" },
        { reply: "Done." },
      ];
    };
    const verdicts = await Promise.all(
      ["helpful", "useless", "harmful"].map(async (skill) => {
        const ran = await dz([
          ...["prove", skill, repo, "--yes", "--scenario"],
          ...[1, 2, 3].map((n) => `${skill}-${n}`),
          ...["--runs", "5", "--format", "json"],
        ]);
        return JSON.parse(ran.stdout).verdict.kind;
      }),
    );
    expect(verdicts).toEqual(["helps", "no-difference", "harms"]);
  });
});

describe("dz dataset check", () => {
  it("tries the commands and nothing else", async () => {
    write(".daedalyze/solutions/a/result.txt", "good");
    scenario("a", "  - script: has result.txt good\n", "solution: .daedalyze/solutions/a\n");
    scenario("b", "  - script: ok\n");
    scenario("c", "  - script: has result.txt good\n");
    scenario("d", "  - regex: Done\n");
    const refused = await dz(["dataset", "check", repo]);
    expect(refused.code).toBe(EXIT.config);
    expect(refused.stderr).toContain("not started: confirm with --yes");

    const ran = await dz(["dataset", "check", repo, "--yes"]);
    expect(ran.code).toBe(EXIT.ok);
    expect(ran.stdout.split("\n")).toEqual([
      "  a  script has result.txt good  fails before the work, passes on the solution  1.0 s",
      "        no good in result.txt",
      "  b  script ok                   passes before the work  1.0 s",
      "      warn: passes before the agent did anything: it only guards against breakage",
      "  c  script has result.txt good  fails before the work; not shown that it can pass  1.0 s",
      "        no good in result.txt",
      "  a solution in a scenario shows, before it is paid for, that its checks can pass",
      "",
    ]);
    expect(agents).toBe(0);
    expect(existsSync(store)).toBe(false);
    expect(left()).toEqual([]);
  });

  it("ends with 1 when a check is broken, and says why in JSON", async () => {
    scenario("a", "  - script: missing\n");
    scenario("b", "  - script: ok\n");
    const args = ["dataset", "check", repo, "--yes", "--format", "json"];
    const all = await dz(args);
    expect(all.code).toBe(EXIT.findings);
    expect(JSON.parse(all.stdout).checks[0]).toMatchObject({
      scenario: "a",
      label: "script missing",
      level: "error",
      untouched: { verdict: "fail", exitCode: 127, output: ["sh: 1: missing: not found"] },
      solution: null,
    });
    const one = await dz([...args, "--scenario", "b"]);
    expect(one.code).toBe(EXIT.ok);
    expect(JSON.parse(one.stdout).checks).toHaveLength(1);
  });

  it("has nothing to do without commands, and needs docker with them", async () => {
    scenario("a", "  - regex: Done\n");
    expect((await dz(["dataset", "check", repo])).stdout).toContain("nothing to try");
    scenario("b", "  - script: ok\n");
    const down = await dz(["dataset", "check", repo, "--yes"], docker({ up: false }).exec);
    expect([down.code, down.stderr]).toEqual([
      EXIT.config,
      expect.stringContaining("the checks need Docker"),
    ]);
  });

  it("shows more of the output when asked, also of a check that passes", async () => {
    scenario("a", "  - script: ok\n  - script: bad\n");
    const few = (await dz(["dataset", "check", repo, "--yes"])).stdout;
    expect(few).not.toContain("all fine");
    expect(few).not.toContain("line 1");
    const many = (await dz(["dataset", "check", repo, "--yes", "--show-output"])).stdout;
    expect(many).toContain("        all fine");
    expect(many).toContain("        line 1");
  });
});
