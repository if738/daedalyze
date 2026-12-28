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
import { afterEach, describe, expect, it } from "vitest";
import {
  type Ablation,
  type DockerExec,
  loadDataset,
  prepareScripts,
  type ScriptRequest,
  type ScriptResult,
  type ScriptRunner,
  type TryOptions,
  tryScripts,
} from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-try-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}
const scenario = (graders: string, extra = "") => `prompt: p\n${extra}expect:\n${graders}`;
const load = async (root: string) => {
  const { scenarios, diagnostics } = await loadDataset(root);
  expect(diagnostics).toEqual([]);
  return scenarios;
};

const result = (over: Partial<ScriptResult> = {}): ScriptResult => ({
  end: "exited",
  exitCode: 0,
  outOfMemory: false,
  durationMs: 1000,
  tail: "",
  ...over,
});

const images: DockerExec = async (args) =>
  args.at(-1) === "gone:1"
    ? { code: 1, stdout: "", stderr: "" }
    : { code: 0, stdout: `sha256:${args.at(-1)}\n`, stderr: "" };

describe("copies of the checks", () => {
  const FILES = {
    ".daedalyze/scenarios/a.yaml": scenario(
      "  - script: { run: t, files: .daedalyze/checks/a }\n  - not: { script: { run: t2, image: mine:1 } }\n",
      "solution: .daedalyze/solutions/a\n",
    ),
    ".daedalyze/checks/a/deep/t.js": "one",
    ".daedalyze/solutions/a/s.js": "solution",
  };

  it("stay as they were when the files are edited, and are removed at the end", async () => {
    const root = repo(FILES);
    const base = repo({});
    const prepared = await prepareScripts(await load(root), {
      root,
      image: "sandbox:1",
      exec: images,
      tempBase: base,
    });
    writeFileSync(join(root, ".daedalyze/solutions/a/s.js"), "edited");
    const copy = prepared.solutionOf(".daedalyze/solutions/a") as string;
    expect(readFileSync(join(copy, "s.js"), "utf8")).toBe("solution");
    expect(prepared.digests.size).toBe(2);
    await prepared.dispose();
    expect(readdirSync(base)).toEqual([]);
  });

  it("have another digest for another file, image or command, and the same for the same", async () => {
    const digests = async (over: Record<string, string> = {}, image = "sandbox:1") => {
      const root = repo({ ...FILES, ...over });
      const p = await prepareScripts(await load(root), { root, image, exec: images });
      await p.dispose();
      return [...p.digests.values()];
    };
    const [files, own] = await digests();
    expect(files).toMatch(/^[0-9a-f]{12}$/);
    expect(await digests()).toEqual([files, own]);
    const [edited, same] = await digests({ ".daedalyze/checks/a/deep/t.js": "two" });
    expect(edited).not.toBe(files);
    expect(same).toBe(own);
    // The second command has an image of its own.
    const [other, still] = await digests({}, "sandbox:2");
    expect(other).not.toBe(files);
    expect(still).toBe(own);
  });

  it("are not made without the image or the files", async () => {
    const base = repo({});
    const tryIt = async (over: Record<string, string>, remove?: string) => {
      const root = repo({ ...FILES, ...over });
      const scenarios = await load(root);
      if (remove) rmSync(join(root, remove), { recursive: true });
      return prepareScripts(scenarios, { root, image: "s", exec: images, tempBase: base });
    };
    await expect(
      tryIt({
        ".daedalyze/scenarios/a.yaml": scenario("  - script: { run: t, image: 'gone:1' }\n"),
      }),
    ).rejects.toThrow("there is no image gone:1 on this machine");
    await expect(tryIt({}, ".daedalyze/checks")).rejects.toThrow("does not exist");
    expect(readdirSync(base)).toEqual([]);
  });
});

describe("trying the checks", () => {
  /** Tries the scenarios with commands that end as told. */
  async function attempt(
    files: Record<string, string>,
    run: (request: ScriptRequest) => Partial<ScriptResult>,
    options: { arms?: Ablation[] } & Partial<TryOptions> = {},
  ) {
    const root = repo(files);
    const requests: ScriptRequest[] = [];
    const runner: ScriptRunner = async (request) => {
      requests.push(request);
      return result(run(request));
    };
    const scenarios = await load(root);
    const { arms = [], ...rest } = options;
    const tried = await tryScripts(
      // The sides come in any order.
      [...arms.map((arm) => ({ arm })), {}].flatMap((side) =>
        scenarios.map((s) => ({ scenario: s, ...side })),
      ),
      { run: runner, memory: "4g", solutionOf: (dir) => `/copy/${dir}` },
      { root, ...rest },
    );
    const lines = tried.map(
      (t) => `${t.level} ${t.label}: ${t.notes.map((n) => `${n.level} ${n.text}`).join("; ")}`,
    );
    return { tried, lines, requests };
  }
  const one = (yaml: string, extra = "") => ({
    ".daedalyze/scenarios/a.yaml": scenario(yaml, extra),
  });

  it("says what each end on the untouched code means", async () => {
    const ends: [Partial<ScriptResult>, string][] = [
      [{ exitCode: 1 }, "ok script t: "],
      [
        {},
        "warn script t: warn passes before the agent did anything: it only guards against breakage",
      ],
      [
        { exitCode: 127 },
        "error script t: error exit 127: command not found; for a file that the agent has to write: test -x <file> && <file>",
      ],
      [
        { exitCode: 126 },
        "error script t: error exit 126: command cannot be executed; for a file that the agent has to write: test -x <file> && <file>",
      ],
      [
        { end: "not-started", exitCode: null, error: "no such image" },
        "error script t: error the container did not start: no such image",
      ],
      [
        { end: "not-laid", exitCode: null, error: "disk full" },
        "error script t: error the check files could not be laid: disk full",
      ],
      [
        { end: "timeout", exitCode: 137 },
        "warn script t: warn hit its limit on the untouched code (60 s)",
      ],
      [
        { exitCode: 1, outOfMemory: true },
        "warn script t: warn hit its limit on the untouched code (4g of memory)",
      ],
      [
        { end: "no-cwd", exitCode: null },
        "warn script t: warn no directory . yet: right only if the agent has to create it",
      ],
      [
        { exitCode: 1, durationMs: 41_000 },
        "warn script t: warn took 41 of 60 s on its own; runs in parallel are slower",
      ],
    ];
    for (const [end, line] of ends)
      expect((await attempt(one("  - script: t\n"), () => end)).lines).toEqual([line]);
  });

  it("looks at the grader, not at the exit code: under not it is the other way round", async () => {
    const yaml = "  - not: { script: t }\n";
    expect((await attempt(one(yaml), () => ({ exitCode: 1 }))).lines[0]).toMatch(
      /^warn .*passes before the agent did anything/,
    );
    expect((await attempt(one(yaml), () => ({}))).lines).toEqual(["ok not script t: "]);
    // A command that is not there would pass every run.
    expect((await attempt(one(yaml), () => ({ exitCode: 127 }))).lines[0]).toMatch(/^error /);
  });

  it("wants the solution to pass, and tries it only where the command runs", async () => {
    const files = one("  - script: t\n", "solution: s\n");
    const good = await attempt(files, (r) => ({ exitCode: r.solution ? 0 : 1 }));
    expect(good.lines).toEqual(["ok script t: "]);
    expect(good.tried[0]?.solved?.verdict).toBe("pass");
    expect(good.requests.map((r) => r.solution)).toEqual([undefined, "/copy/s"]);
    // Exit code 1 is also what a broken check gives.
    expect((await attempt(files, () => ({ exitCode: 1 }))).lines).toEqual([
      "error script t: error does not pass on the solution of its own scenario (exit 1 in 1.0 s)",
    ]);
    const missing = await attempt(files, () => ({ exitCode: 127 }));
    expect(missing.requests).toHaveLength(1);
  });

  it("runs a command once per starting copy, variables and solution", async () => {
    const yaml = "  - script: t\n  - not: { script: t }\n    name: other\n";
    const { requests, tried } = await attempt(
      {
        ".daedalyze/scenarios/a.yaml": scenario(yaml),
        ".daedalyze/scenarios/b.yaml": scenario(yaml),
        ".daedalyze/scenarios/c.yaml": scenario(yaml, "fixture: fixtures/c\n"),
        ".daedalyze/scenarios/d.yaml": scenario(yaml, "env: { EVAL_X: '1' }\n"),
        "fixtures/c/new.txt": "x",
      },
      () => ({ exitCode: 1 }),
    );
    expect(requests).toHaveLength(3);
    expect(tried).toHaveLength(8);
  });

  it("starts from what a run starts from, and leaves the repository alone", async () => {
    const seen: string[][] = [];
    const base = repo({});
    const { requests } = await attempt(
      { ...one("  - script: t\n", "fixture: f\n"), "f/new.txt": "x", "src/a.js": "x" },
      ({ workdir }) => {
        seen.push(readdirSync(workdir).sort());
        return { exitCode: 1 };
      },
      { workBase: base },
    );
    expect(seen).toEqual([["f", "new.txt", "src"]]);
    expect(existsSync(requests[0]?.workdir ?? "")).toBe(false);
    expect(readdirSync(base)).toEqual([]);
  });

  it("warns when another side differs without the agent, on its own starting copy", async () => {
    const old = repo({ "old.txt": "x" });
    const arm = (id: string, over: Partial<Ablation>): Ablation => ({
      id,
      vendor: "v",
      label: id,
      edits: [],
      removed: new Set(),
      mcpOff: [],
      ...over,
    });
    const arms = [
      arm("skill x", { edits: [{ file: "tool.sh", delete: true }] }),
      arm("same", {}),
      arm("base", { root: old }),
    ];
    const { tried } = await attempt(
      { ...one("  - script: t\n", "solution: s\n"), "tool.sh": "x" },
      ({ workdir }) =>
        existsSync(join(workdir, "old.txt"))
          ? { exitCode: 127 }
          : { exitCode: existsSync(join(workdir, "tool.sh")) ? 0 : 1 },
      { arms, armText: (a) => (a.root ? "before the change" : `without ${a.label}`) },
    );
    expect(tried.map((t) => [t.arm, t.level, t.notes.map((n) => n.text).join()])).toEqual([
      [undefined, "warn", expect.stringContaining("passes before the agent")],
      [
        "skill x",
        "warn",
        "already differs without the agent: fails without skill x (exit 1 in 1.0 s), passes as it is (exit 0 in 1.0 s)",
      ],
      ["same", "ok", ""],
      [
        "base",
        "warn",
        "already differs without the agent: fails before the change (exit 127: command not found), passes as it is (exit 0 in 1.0 s)",
      ],
    ]);
    // The solution is tried on the harness as it is only.
    expect(tried.map((t) => t.solved !== undefined)).toEqual([true, false, false, false]);
  });

  it("warns when a command is missing on one side, though both fail", async () => {
    const { lines } = await attempt(
      { ...one("  - script: t\n") },
      ({ workdir }) => ({ exitCode: existsSync(join(workdir, "old.txt")) ? 127 : 1 }),
      {
        arms: [
          {
            id: "base",
            vendor: "v",
            label: "base",
            edits: [],
            removed: new Set(),
            mcpOff: [],
            root: repo({ "old.txt": "x" }),
          },
        ],
      },
    );
    expect(lines[1]).toMatch(/^warn .*fails without base \(exit 127.*fails as it is \(exit 1 /);
  });

  it("stops when the user does, and removes the copy", async () => {
    const controller = new AbortController();
    const base = repo({});
    await expect(
      attempt(
        one("  - script: t\n  - script: t2\n"),
        () => {
          controller.abort();
          return { end: "stopped", exitCode: null };
        },
        { signal: controller.signal, workBase: base },
      ),
    ).rejects.toThrow();
    expect(readdirSync(base)).toEqual([]);
  });
});
