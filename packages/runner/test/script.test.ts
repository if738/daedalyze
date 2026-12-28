import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  type DockerExec,
  type DockerScriptsOptions,
  dockerScripts,
  type ExecOptions,
  type Grader,
  normalizeGrader,
  outputTail,
  runContainer,
  Scenario,
  type ScriptGrader,
  type ScriptRequest,
  type ScriptResult,
  scriptGraders,
  scriptOutcome,
} from "../src/index.ts";

const temp: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "dz-test-"));
  temp.push(d);
  return d;
};
afterAll(() => {
  for (const d of temp) rmSync(d, { recursive: true, force: true });
});

const parse = (entry: unknown): Grader =>
  Scenario.parse({ name: "x", prompt: "p", graders: [normalizeGrader(entry)] })
    .graders[0] as Grader;
const script = (value: unknown) => parse({ script: value }) as ScriptGrader;

interface Fake {
  /** `docker create` fails with this. */
  create?: string;
  /** State after the end; a normal end with exit code 0 by default. */
  state?: Record<string, unknown>;
  stdout?: string;
  stderr?: string;
  /** Runs while the container does. */
  during?: () => Promise<void> | void;
}

const ENDED = {
  Status: "exited",
  Error: "",
  ExitCode: 0,
  OOMKilled: false,
  StartedAt: "2026-12-28T10:00:00.000000001Z",
  FinishedAt: "2026-12-28T10:00:02.300000009Z",
};

/** Docker whose containers end as told, by the part of their name after `dz-`. */
function fake(ends: Record<string, Fake> = {}) {
  const calls: { args: string[]; options: ExecOptions | undefined }[] = [];
  const exec: DockerExec = async (args, options) => {
    calls.push({ args, options });
    const name = (args[0] === "create" ? args[2] : args.at(-1)) ?? "";
    const end = ends[name.split("-")[1] ?? ""] ?? {};
    const ok = { code: 0, stdout: "", stderr: "" };
    if (args[0] === "create" && end.create !== undefined)
      return { code: 1, stdout: "", stderr: end.create };
    if (args[0] === "start") {
      await end.during?.();
      return { code: 0, stdout: end.stdout ?? "", stderr: end.stderr ?? "" };
    }
    if (args[0] === "inspect")
      return { ...ok, stdout: `${JSON.stringify({ ...ENDED, ...end.state })}\n` };
    return ok;
  };
  const verbs = () => calls.map((c) => `${c.args[0]} ${c.args.join(" ").match(/dz-\w+/)?.[0]}`);
  const created = (kind: string) =>
    calls.find((c) => c.args[0] === "create" && c.args[2]?.startsWith(`dz-${kind}-`))?.args ?? [];
  return { exec, calls, verbs, created };
}

const run = (
  exec: DockerExec,
  grader: ScriptGrader = script("npm test"),
  request: Partial<ScriptRequest> = {},
  options: Partial<DockerScriptsOptions> = {},
) =>
  dockerScripts({
    image: "sandbox:1",
    exec,
    filesOf: (files) => (files === ".daedalyze/checks/a" ? "/copies/a" : undefined),
    tempBase: dir(),
    user: "1000:1000",
    ...options,
  })({ grader, workdir: "/host/result", env: {}, ...request });

const pairs = (args: string[], flag: string) =>
  args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));

describe("containers of a check", () => {
  it("lays the copy in one and runs the command in another, both locked", async () => {
    const d = fake({ check: { stdout: "1 passed\n", stderr: "warning\n" } });
    const base = dir();
    const result = await run(
      d.exec,
      script({
        run: "cd x\nnpm test",
        files: ".daedalyze/checks/a",
        cwd: "packages\\api",
        image: "mine:2",
      }),
      { env: { EVAL_MODE: "fast" }, solution: "/copies/solution" },
      { tempBase: base, cpus: 2 },
    );
    expect(result).toEqual({
      end: "exited",
      exitCode: 0,
      outOfMemory: false,
      durationMs: 2300,
      tail: "1 passed\nwarning",
    });
    expect(d.verbs()).toEqual([
      "create dz-lay",
      "start dz-lay",
      "inspect dz-lay",
      "rm dz-lay",
      "create dz-check",
      "start dz-check",
      "inspect dz-check",
      "rm dz-check",
    ]);
    const [lay, check] = [d.created("lay"), d.created("check")];
    for (const args of [lay, check]) {
      expect(pairs(args, "--network")).toEqual(["none"]);
      expect(pairs(args, "--cap-drop")).toEqual(["ALL"]);
      expect(pairs(args, "--security-opt")).toEqual(["no-new-privileges"]);
      expect(pairs(args, "--pull")).toEqual(["never"]);
      expect(pairs(args, "--user")).toEqual(["1000:1000"]);
      expect(pairs(args, "--pids-limit")).toHaveLength(1);
      expect(pairs(args, "--memory")).toHaveLength(1);
    }
    const work = pairs(check, "--mount")[0] ?? "";
    expect(work).toMatch(/^type=bind,source=.*dz-check-.*,target=\/work$/);
    expect(pairs(check, "--mount")).toHaveLength(1);
    expect(pairs(lay, "--mount")).toEqual([
      "type=bind,source=/host/result,target=/opt/dz-run,readonly",
      "type=bind,source=/copies/solution,target=/opt/dz-solution,readonly",
      "type=bind,source=/copies/a,target=/opt/dz-files,readonly",
      work,
    ]);
    // The sandbox image lays, whatever the check runs in. The check wins over the solution.
    expect(lay.slice(lay.indexOf("sandbox:1"))).toEqual([
      "sandbox:1",
      "node",
      "/opt/daedalyze/script-lay.mjs",
      "/opt/dz-run",
      "/work",
      "packages/api",
      "/opt/dz-solution",
      "/opt/dz-files",
    ]);
    expect(check.slice(check.indexOf("--entrypoint"))).toEqual([
      "--entrypoint",
      "sh",
      "mine:2",
      "-ec",
      "cd x\nnpm test",
    ]);
    expect(pairs(check, "-w")).toEqual(["/work/packages/api"]);
    expect(pairs(check, "--cpus")).toEqual(["2"]);
    expect(pairs(check, "-e")).toEqual([
      "HOME=/home/dz",
      "CI=1",
      "npm_config_offline=true",
      "EVAL_MODE=fast",
    ]);
    expect(readdirSync(base)).toEqual([]);
  });

  it("hands no variable of this process over, neither by name nor to docker", async () => {
    const d = fake();
    await run(d.exec);
    expect(d.calls.every((c) => c.options?.env === undefined)).toBe(true);
    for (const args of [d.created("lay"), d.created("check")])
      expect(pairs(args, "-e").every((v) => v?.includes("="))).toBe(true);
    expect(d.created("check").slice(-3)).toEqual(["sandbox:1", "-ec", "npm test"]);
  });

  it("tells a command that ends with 125 from a container that did not start", async () => {
    const exited = await run(fake({ check: { state: { ExitCode: 125 } } }).exec);
    expect(exited).toMatchObject({ end: "exited", exitCode: 125 });
    const missing = await run(
      fake({ check: { create: "Error response from daemon: No such image: mine:2\n" } }).exec,
    );
    expect(missing).toMatchObject({
      end: "not-started",
      error: "Error response from daemon: No such image: mine:2",
    });
    const noShell = await run(
      fake({
        check: { state: { Status: "created", ExitCode: 127, Error: 'exec: "sh": not found' } },
      }).exec,
    );
    expect(noShell).toMatchObject({ end: "not-started", error: 'exec: "sh": not found' });
  });

  it("starts no command when the files could not be laid", async () => {
    const cases: [Fake, Partial<ScriptResult>][] = [
      [{ state: { ExitCode: 3 } }, { end: "no-cwd" }],
      [
        {
          state: { ExitCode: 1 },
          stderr: "node:fs\n\nError: ENOSPC: no\u001b[31m space\n    at x\n",
        },
        { end: "not-laid", error: "Error: ENOSPC: no [31m space" },
      ],
      [{ state: { ExitCode: 137, OOMKilled: true } }, { end: "not-laid", error: "out of memory" }],
      [{ create: "Error: no such image" }, { end: "not-laid", error: "Error: no such image" }],
    ];
    for (const [lay, expected] of cases) {
      const d = fake({ lay });
      expect(await run(d.exec)).toMatchObject(expected);
      expect(d.created("check")).toEqual([]);
      expect(d.verbs().at(-1)).toBe("rm dz-lay");
    }
    const d = fake();
    expect(await run(d.exec, script({ run: "a", files: "other" }))).toMatchObject({
      end: "not-laid",
      error: "no copy of other",
    });
    expect(d.calls).toEqual([]);
  });

  it("reports a missing docker instead of throwing", async () => {
    const exec: DockerExec = async () => {
      throw new Error("docker is not installed or not on PATH");
    };
    expect(await run(exec)).toMatchObject({
      end: "not-laid",
      error: "docker is not installed or not on PATH",
    });
  });

  it("is stopped by the user in every phase, and removes what it made", async () => {
    for (const phase of ["lay", "check"]) {
      const controller = new AbortController();
      const d = fake({ [phase]: { during: () => controller.abort(), state: { ExitCode: 137 } } });
      const base = dir();
      const result = await run(
        d.exec,
        undefined,
        { signal: controller.signal },
        { tempBase: base },
      );
      expect(result).toMatchObject({ end: "stopped", tail: "" });
      expect(d.verbs().slice(-4)).toEqual([
        `start dz-${phase}`,
        `kill dz-${phase}`,
        `inspect dz-${phase}`,
        `rm dz-${phase}`,
      ]);
      expect(readdirSync(base)).toEqual([]);
    }
    const d = fake();
    expect(await run(d.exec, undefined, { signal: AbortSignal.abort() })).toMatchObject({
      end: "stopped",
    });
    expect(d.calls).toEqual([]);
  });
});

describe("one container", () => {
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const lasting = (ms: number) => ({
    StartedAt: "2026-12-28T10:00:00Z",
    FinishedAt: new Date(Date.UTC(2026, 11, 28, 10, 0, 0, ms)).toISOString(),
  });

  it("is killed by name when its time is over", async () => {
    let kills = 0;
    let gone = () => {};
    const d = fake({
      x: {
        during: () =>
          new Promise<void>((r) => {
            gone = r;
          }),
        state: { ExitCode: 137, ...lasting(25) },
      },
    });
    const exec: DockerExec = (args, options) => {
      // The first one comes too early.
      if (args[0] === "kill" && ++kills > 1) gone();
      return d.exec(args, options);
    };
    const end = await runContainer(exec, "dz-x-1", ["img"], { timeoutMs: 20 });
    expect(end).toMatchObject({ started: true, timedOut: true, aborted: false, exitCode: 137 });
    expect(kills).toBe(2);
    expect(d.calls.at(-1)?.args).toEqual(["rm", "-f", "-v", "dz-x-1"]);
  });

  it("does not blame the command when docker used up the time", async () => {
    const d = fake({ x: { during: () => wait(40), state: { ExitCode: 137, ...lasting(1) } } });
    expect(await runContainer(d.exec, "dz-x-1", ["img"], { timeoutMs: 20 })).toMatchObject({
      started: false,
      error: "the container took too long to start",
    });
  });

  it("keeps the result of a command that was done just before", async () => {
    const d = fake({ x: { during: () => wait(40), state: lasting(19) } });
    expect(await runContainer(d.exec, "dz-x-1", ["img"], { timeoutMs: 20 })).toMatchObject({
      started: true,
      timedOut: false,
      exitCode: 0,
    });
  });

  it("is removed, and not started, when it is stopped while it is created", async () => {
    const controller = new AbortController();
    const d = fake();
    const exec: DockerExec = (args, options) => {
      if (args[0] === "create") controller.abort();
      return d.exec(args, options);
    };
    expect(
      await runContainer(exec, "dz-x-1", ["img"], { signal: controller.signal }),
    ).toMatchObject({ started: false, aborted: true });
    expect(d.verbs()).toEqual(["create dz-x", "rm dz-x"]);
  });

  it("keeps the end of a long output, without half a character", () => {
    const tail = outputTail(10);
    for (let i = 0; i < 10_000; i++) tail.take(Buffer.from(`${i % 10}`));
    expect(tail.text()).toBe("0123456789");
    tail.take(Buffer.from(`${"я".repeat(4)}abc`));
    expect(tail.text()).toBe("яяяabc");
    const short = outputTail(10);
    short.take(Buffer.from("ok"));
    expect(short.text()).toBe("ok");
  });
});

describe("verdict of a check", () => {
  const g = script({ run: "npm test", cwd: "packages/api" });
  const of = (over: Partial<ScriptResult>) => {
    const o = scriptOutcome(
      { end: "exited", exitCode: null, outOfMemory: false, durationMs: 2340, tail: "", ...over },
      g,
      "2g",
    );
    return `${o.verdict}: ${o.detail}`;
  };

  it("decides whenever the command ran, whatever it ended with", () => {
    expect(of({ exitCode: 0 })).toBe("pass: exit 0 in 2.3 s");
    expect(of({ exitCode: 0, outOfMemory: true })).toBe("pass: exit 0 in 2.3 s");
    expect(of({ exitCode: 1 })).toBe("fail: exit 1 in 2.3 s");
    expect(of({ exitCode: 125 })).toBe("fail: exit 125 in 2.3 s");
    expect(of({ exitCode: 126 })).toBe("fail: exit 126: command cannot be executed");
    expect(of({ exitCode: 127 })).toBe("fail: exit 127: command not found");
    expect(of({ exitCode: 1, outOfMemory: true })).toBe("fail: exit 1, out of memory (limit 2g)");
    expect(of({ end: "timeout", exitCode: 137 })).toBe("fail: no result in 60 s");
    expect(of({ end: "no-cwd" })).toBe("fail: no directory packages/api after the run");
  });

  it("is unknown when docker or the user is the reason", () => {
    expect(of({ end: "stopped" })).toBe("unknown: stopped");
    expect(of({ end: "not-started", error: "no such image" })).toBe(
      "unknown: the container did not start: no such image",
    );
    expect(of({ end: "not-laid", error: "disk full" })).toBe(
      "unknown: the check files could not be laid: disk full",
    );
  });

  it("finds every command once, also under not", () => {
    const graders = [
      { script: "a", name: "first" },
      { skill_invoked: "x" },
      { not: { not: { script: "b" } } },
      { script: "a", weight: 2 },
      { script: { run: "a", cwd: "x" } },
    ].map(parse);
    expect(scriptGraders(graders).map((s) => [s.run, s.cwd])).toEqual([
      ["a", "."],
      ["b", "."],
      ["a", "x"],
    ]);
  });
});
