import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  dockerExec,
  dockerScripts,
  executePlan,
  fakeDriver,
  imageSpec,
  listFiles,
  normalizeGrader,
  planRuns,
  prepareScripts,
  Scenario,
  type ScriptGrader,
  type ScriptRequest,
  scriptOutcome,
  tryScripts,
  validateDataset,
} from "../../packages/runner/src/index.ts";
import { removeTemp } from "../../packages/runner/src/temp.ts";

/**
 * `script` graders in real containers; skipped without a Docker that runs
 * Linux containers. The image has the scripts and the user of the sandbox, but
 * no vendor CLI, so that it is built in seconds.
 */

const BASE = "node:22-bookworm-slim";
const call = async (timeout: number, args: string[]) =>
  (await promisify(execFile)("docker", args, { timeout })).stdout.trim();
const docker = (...args: string[]) => call(90_000, args);
const ready = await call(15_000, ["info", "--format", "{{.OSType}}"]).then(
  async (os) => {
    if (os !== "linux") return false;
    await docker("image", "inspect", BASE).catch(() => docker("pull", "-q", BASE));
    return true;
  },
  () => false,
);

const IMAGE = `daedalyze-script-test:${process.pid}`;
const OWN_ENTRYPOINT = `${IMAGE}-entrypoint`;
const temp: string[] = [];

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-test-"));
  temp.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

async function build(tag: string, files: Record<string, string>) {
  await docker("build", "-q", "-t", tag, tree(files));
}

const grader = (value: unknown) =>
  Scenario.parse({ name: "x", prompt: "p", graders: [normalizeGrader({ script: value })] })
    .graders[0] as ScriptGrader;

const RIGHT = "exports.add = (a, b) => a + b;\n";
const WRONG = "exports.add = (a, b) => a - b;\n";
const CHECK = `const test = require("node:test");
const assert = require("node:assert");
const { add } = require("../src/add.js");
test("adds", () => assert.equal(add(1, 2), 3));
`;

describe.skipIf(!ready)("commands in real containers", { timeout: 90_000 }, () => {
  const checks = ready ? tree({ "checks/add.test.js": CHECK }) : "";
  const temps = ready ? tree({}) : "";

  beforeAll(async () => {
    const lines = imageSpec([]).dockerfile.split("\n");
    // Without the packages of the distribution: git and ripgrep are for the agents.
    const from = lines.findIndex((l) => l.startsWith("RUN apt-get"));
    const to = lines.findIndex((l, i) => i >= from && !l.endsWith("\\"));
    lines.splice(from, to - from + 1);
    await build(IMAGE, { Dockerfile: lines.join("\n"), ...imageSpec([]).files });
    await build(OWN_ENTRYPOINT, { Dockerfile: `FROM ${IMAGE}\nENTRYPOINT ["false"]\n` });
  }, 180_000);

  afterAll(async () => {
    await docker("image", "rm", "-f", OWN_ENTRYPOINT, IMAGE).catch(() => undefined);
    for (const d of temp) await removeTemp(d);
  });

  const run = async (
    value: unknown,
    workdir: string,
    request: Partial<ScriptRequest> = {},
    memory = "1g",
  ) => {
    const g = grader(value);
    const scripts = dockerScripts({
      image: IMAGE,
      filesOf: () => checks,
      tempBase: temps,
      memory,
    });
    const result = await scripts({ grader: g, workdir, env: {}, ...request });
    const { verdict, detail } = scriptOutcome(result, g, memory);
    return { ...result, verdict, detail };
  };

  it.concurrent("passes the right result, fails the wrong one, and changes neither", async () => {
    const check = { run: "node --test checks/add.test.js", files: "x" };
    const [right, wrong] = [tree({ "src/add.js": RIGHT }), tree({ "src/add.js": WRONG })];
    const [a, b, solved] = await Promise.all([
      run(check, right),
      run(check, wrong),
      run(check, wrong, { solution: right }),
    ]);
    expect([a.verdict, b.verdict, solved.verdict]).toEqual(["pass", "fail", "pass"]);
    expect(b.detail).toMatch(/^exit 1 in \d+\.\d s$/);
    expect(b.tail).toContain("not ok 1 - adds");
    expect(readdirSync(wrong)).toEqual(["src"]);
    expect(readFileSync(join(wrong, "src/add.js"), "utf8")).toBe(WRONG);
  });

  it.concurrent("has no network and no key, but the variables of the scenario", async () => {
    process.env.ANTHROPIC_API_KEY ??= "sk-test-not-a-real-key";
    const r = await run(
      `node -e '
        const os = require("node:os");
        console.log(JSON.stringify([
          Object.keys(os.networkInterfaces()).filter((n) => n !== "lo"),
          process.env.ANTHROPIC_API_KEY ?? null, process.env.EVAL_MODE, process.env.HOME, process.cwd(),
        ]));
        require("node:net").connect(443, "1.1.1.1").on("error", () => process.exit(9));
      '`,
      tree({}),
      { env: { EVAL_MODE: "fast" } },
    );
    expect(r).toMatchObject({ end: "exited", exitCode: 9 });
    expect(JSON.parse(r.tail)).toEqual([[], null, "fast", "/home/dz", "/work"]);
  });

  it.concurrent("tells the ends of a command from those of docker", async () => {
    const empty = tree({ "bin/x": "x" });
    const details = await Promise.all(
      [
        "exit 125",
        "no-such-command",
        "false\ntrue",
        { run: "true", cwd: "packages/api" },
        { run: "true", image: "daedalyze-no-such-image:1" },
        { run: "test $# = 0", image: OWN_ENTRYPOINT },
        "echo hi > /home/dz/a && echo hi > b && cat /home/dz/a b",
      ].map(async (value) => {
        const r = await run(value, empty);
        return `${r.verdict}: ${r.detail.replace(/\d+\.\d s/, "N s")}`;
      }),
    );
    expect(details).toEqual([
      "fail: exit 125 in N s",
      "fail: exit 127: command not found",
      "fail: exit 1 in N s",
      "fail: no directory packages/api after the run",
      expect.stringMatching(/^unknown: the container did not start: .*no such image/i),
      "pass: exit 0 in N s",
      "pass: exit 0 in N s",
    ]);
  });

  it.concurrent("names the lack of memory, also of a process that the command started", async () => {
    const r = await run(
      "node --test hungry.test.js",
      tree({
        "hungry.test.js": `require("node:test")("x", () => {
  const all = [];
  for (;;) all.push(Buffer.alloc(16 * 1024 * 1024, 1));
});
`,
      }),
      {},
      "256m",
    );
    expect(r).toMatchObject({ verdict: "fail", outOfMemory: true });
    expect(r.detail).toMatch(/^exit \d+, out of memory \(limit 256m\)$/);
  });

  it.concurrent("ends a command that hangs, and one that the user stops", async () => {
    const controller = new AbortController();
    const dir = tree({});
    const started = Date.now();
    const [hung, stopped] = await Promise.all([
      run({ run: "echo waiting; sleep 60 & wait", timeout_seconds: 3 }, dir),
      run("sleep 60", dir, { signal: controller.signal }),
      new Promise((r) => setTimeout(r, 2500)).then(() => controller.abort()),
    ]);
    expect(hung).toMatchObject({
      verdict: "fail",
      detail: "no result in 3 s",
      tail: "waiting",
    });
    expect(stopped).toMatchObject({ verdict: "unknown", detail: "stopped" });
    expect(Date.now() - started).toBeLessThan(45_000);
  });

  it.concurrent("tries the checks, then grades the work of an agent with them", async () => {
    const repo = tree({
      ".daedalyze/checks/add/checks/add.test.js": CHECK,
      ".daedalyze/solutions/add/src/add.js": RIGHT,
      ".daedalyze/scenarios/add.yaml": `prompt: Mend add
runs: 2
solution: .daedalyze/solutions/add
expect:
  - script:
      run: node --test checks/add.test.js && touch made-by-the-check
      files: .daedalyze/checks/add
    name: adds
  - not: { file_exists: made-by-the-check }
`,
      "src/add.js": WRONG,
    });
    const { scenarios, diagnostics } = await validateDataset({ root: repo });
    expect(diagnostics).toEqual([]);
    const scripts = await prepareScripts(scenarios, {
      root: repo,
      image: IMAGE,
      tempBase: temps,
      memory: "1g",
    });
    try {
      const tried = await tryScripts(
        scenarios.map((scenario) => ({ scenario })),
        scripts,
        { root: repo, workBase: temps },
      );
      expect(tried.map((t) => [t.level, t.untouched.verdict, t.solved?.verdict])).toEqual([
        ["ok", "fail", "pass"],
      ]);
      const batch = await executePlan(planRuns(scenarios, { vendors: ["fake"] }), {
        root: repo,
        workBase: temps,
        scripts,
        drivers: {
          fake: fakeDriver("fake", (_request, call) => ({
            actions: [{ write: "src/add.js", text: call === 1 ? RIGHT : WRONG }],
          })),
        },
      });
      expect(batch.records.map((r) => r.results.map((g) => g.verdict))).toEqual([
        ["pass", "pass"],
        ["fail", "pass"],
      ]);
    } finally {
      await scripts.dispose();
    }
    expect(await listFiles(repo)).toEqual(["src/add.js"]);
    expect(readFileSync(join(repo, "src/add.js"), "utf8")).toBe(WRONG);
  });

  // Not concurrent, so it runs when the others are over.
  it("leaves no container and no directory behind", async () => {
    const left = await docker(
      "ps",
      "-a",
      "--filter",
      `ancestor=${IMAGE}`,
      "--format",
      "{{.Names}}",
    );
    expect(left).toBe("");
    expect(readdirSync(temps)).toEqual([]);
  });
});

// `dockerExec` is what the containers above run through; it needs a docker client only.
describe.skipIf(!ready)("docker client", () => {
  it("keeps the end of a long output where it is asked to", async () => {
    const args = ["run", "--rm", "--network", "none", BASE, "seq", "1", "100000"];
    const { stdout } = await dockerExec(args, { tailBytes: 12 });
    expect(stdout).toBe("9999\n100000\n");
  }, 60_000);
});
