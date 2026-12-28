import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Ablation, applyAblation } from "./ablation.ts";
import type { LoadedScenario } from "./dataset.ts";
import { type DockerExec, dockerExec, SANDBOX_MEMORY } from "./docker.ts";
import { type GraderOutcome, grade } from "./grade.ts";
import { type Grader, graderLabel, type ScriptGrader, scriptKey } from "./scenario.ts";
import {
  dockerScripts,
  listCheckFiles,
  type ScriptResult,
  type ScriptRunner,
  scriptGraders,
  scriptOutcome,
  scriptUses,
} from "./script.ts";
import { removeTemp } from "./temp.ts";
import { prepareWorkspace } from "./workspace.ts";

/**
 * Before anything is paid for, the commands of `script` graders are tried
 * without the agent: on the untouched code, on the solution of the scenario,
 * and on the starting copy of every other side of a comparison. A broken check
 * fails in every run and on both sides, and looks like a result.
 */

// ---------- snapshot ----------

export interface PreparedScripts {
  run: ScriptRunner;
  /** `scriptKey` → digest of the command, its files and its image. */
  digests: ReadonlyMap<string, string>;
  /** Memory limit of a command, for the texts. */
  memory: string;
  /** Copy of a `solution` directory. */
  solutionOf(dir: string): string | undefined;
  dispose(): Promise<void>;
}

export interface PrepareScriptsOptions {
  root: string;
  /** The sandbox image. */
  image: string;
  exec?: DockerExec;
  tempBase?: string;
  user?: string;
  memory?: string;
  cpus?: number;
}

/** Id of an image on this machine, or null when it is not there. */
export async function imageId(
  image: string,
  exec: DockerExec = dockerExec,
): Promise<string | null> {
  const found = await exec(["image", "inspect", "--format", "{{.Id}}", image]);
  return found.code === 0 ? found.stdout.trim() : null;
}

/** Digest of files: their paths, whether they can be run, and their bytes. */
async function contentDigest(dir: string, paths: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const path of paths) {
    const file = join(dir, path);
    const bytes = await readFile(file);
    const runnable = ((await stat(file)).mode & 0o100) !== 0;
    hash.update(JSON.stringify([path, runnable, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}

/**
 * Digest of what the scenarios only point at: the files of their checks, their
 * solutions and their own images. With the scenarios themselves it says
 * whether the checks are the ones that a person has seen. Copies nothing.
 */
export async function referencesDigest(
  scenarios: readonly LoadedScenario[],
  { root, exec = dockerExec }: Pick<PrepareScriptsOptions, "root" | "exec">,
): Promise<string> {
  const found = new Map<string, string | null>();
  const add = async (key: string, value: () => Promise<string | null>) => {
    if (!found.has(key)) found.set(key, await value());
  };
  const dir = async (path: string, field: "files" | "solution") =>
    add(`${field}:${path}`, async () => {
      const listed = await listCheckFiles(root, path, field);
      return "problem" in listed
        ? listed.problem
        : contentDigest(
            join(root, path),
            listed.files.map((f) => f.path),
          );
    });
  for (const { scenario } of scenarios) {
    if (scenario.solution !== undefined) await dir(scenario.solution, "solution");
    for (const { files, image } of scriptGraders(scenario.graders)) {
      if (files !== undefined) await dir(files, "files");
      if (image !== undefined) await add(`image:${image}`, () => imageId(image, exec));
    }
  }
  return createHash("sha256")
    .update(JSON.stringify([...found].sort()))
    .digest("hex");
}

/**
 * Copies the files of the checks and the solutions, so that an edit in the
 * middle of a batch does not change the conditions for the rest of its runs.
 */
export async function prepareScripts(
  scenarios: readonly LoadedScenario[],
  options: PrepareScriptsOptions,
): Promise<PreparedScripts> {
  const exec = options.exec ?? dockerExec;
  const memory = options.memory ?? SANDBOX_MEMORY;
  const base = await mkdtemp(join(options.tempBase ?? tmpdir(), "dz-checks-"));
  try {
    const copies = new Map<string, string>();
    /** Digest of the contents of each `files` directory. */
    const contents = new Map<string, string>();
    const copy = async (dir: string, field: "files" | "solution") => {
      const key = `${field}:${dir}`;
      if (copies.has(key)) return;
      const listed = await listCheckFiles(options.root, dir, field);
      if ("problem" in listed) throw new Error(listed.problem);
      const to = join(base, String(copies.size));
      await mkdir(to);
      const paths = listed.files.map((f) => f.path);
      for (const path of paths) {
        const target = join(to, path);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(join(options.root, dir, path), target);
      }
      copies.set(key, to);
      contents.set(key, await contentDigest(to, paths));
    };

    const images = new Map<string, string>();
    const digests = new Map<string, string>();
    for (const { scenario } of scenarios) {
      if (scenario.solution !== undefined) await copy(scenario.solution, "solution");
      for (const s of scriptGraders(scenario.graders)) {
        if (s.files !== undefined) await copy(s.files, "files");
        // The tag of the sandbox image is a digest already.
        let id = options.image;
        if (s.image !== undefined) {
          const known = images.get(s.image) ?? (await imageId(s.image, exec));
          if (known === null) throw new Error(`there is no image ${s.image} on this machine`);
          images.set(s.image, known);
          id = known;
        }
        digests.set(
          scriptKey(s),
          createHash("sha256")
            .update(
              JSON.stringify([
                scriptKey(s),
                s.files === undefined ? null : contents.get(`files:${s.files}`),
                id,
              ]),
            )
            .digest("hex")
            .slice(0, 12),
        );
      }
    }
    return {
      run: dockerScripts({ ...options, memory, filesOf: (dir) => copies.get(`files:${dir}`) }),
      digests,
      memory,
      solutionOf: (dir) => copies.get(`solution:${dir}`),
      dispose: () => removeTemp(base),
    };
  } catch (error) {
    await removeTemp(base);
    throw error;
  }
}

// ---------- trying ----------

/** A scenario on one side of a comparison; without an arm on the harness as it is. */
export interface ScriptStart {
  scenario: LoadedScenario;
  arm?: Ablation;
}

/** One command on one copy, and what its grader makes of it. */
export interface Attempt {
  result: ScriptResult;
  verdict: GraderOutcome["verdict"];
  detail: string;
}

/** What the grader makes of the result of its command: the other way round under `not`. */
export function attemptOf(
  grader: Grader,
  script: ScriptGrader,
  result: ScriptResult,
  memory: string,
): Attempt {
  const outcome = scriptOutcome(result, script, memory);
  const { verdict, detail } = grade(grader, {
    events: [],
    scripts: new Map([[scriptKey(script), outcome]]),
  });
  return { result, verdict, detail };
}

export interface TriedScript {
  scenario: LoadedScenario;
  /** Label of the grader. */
  label: string;
  /** Id of the arm; absent for the harness as it is. */
  arm?: string;
  untouched: Attempt;
  /** Only where the scenario has a solution, and the command can run at all. */
  solved?: Attempt;
  /** The worst of the notes. */
  level: "ok" | "warn" | "error";
  notes: { level: "warn" | "error"; text: string }[];
}

type Note = TriedScript["notes"][number];

/** Commands that the image has not: no run of the agent can change that. */
const cannotRun = ({ end, exitCode }: ScriptResult): boolean =>
  end === "exited" && (exitCode === 126 || exitCode === 127);

const failedToStart = ({ end }: ScriptResult): boolean =>
  end === "not-started" || end === "not-laid";

/** What a command shows on the untouched code; the texts of the preflight. */
function untouchedNotes(script: ScriptGrader, tried: Attempt, memory: string): Note[] {
  const { result, verdict, detail } = tried;
  if (failedToStart(result)) return [{ level: "error", text: detail }];
  if (cannotRun(result))
    return [
      {
        level: "error",
        text: `${detail}; for a file that the agent has to write: test -x <file> && <file>`,
      },
    ];
  const out: string[] = [];
  if (result.end === "timeout")
    out.push(`hit its limit on the untouched code (${script.timeout_seconds} s)`);
  else if (result.outOfMemory && result.exitCode !== 0)
    out.push(`hit its limit on the untouched code (${memory} of memory)`);
  else if (result.end === "no-cwd")
    out.push(`no directory ${script.cwd} yet: right only if the agent has to create it`);
  else if (result.durationMs > script.timeout_seconds * 500)
    out.push(
      `took ${Math.round(result.durationMs / 1000)} of ${script.timeout_seconds} s on its own; runs in parallel are slower`,
    );
  if (verdict === "pass")
    out.push("passes before the agent did anything: it only guards against breakage");
  return out.map((text) => ({ level: "warn", text }));
}

const VERB = { pass: "passes", fail: "fails", unknown: "is not decided" } as const;

/** Whether another side starts from something else, so that its runs would differ without the agent. */
function armNotes(own: Attempt, other: Attempt, armText: string): Note[] {
  if (failedToStart(other.result)) return [{ level: "error", text: other.detail }];
  const stuck = (a: Attempt) => cannotRun(a.result) || a.result.end === "no-cwd";
  if (own.verdict === other.verdict && stuck(own) === stuck(other)) return [];
  return [
    {
      level: "warn",
      text: `already differs without the agent: ${VERB[other.verdict]} ${armText} (${other.detail}), ${VERB[own.verdict]} as it is (${own.detail})`,
    },
  ];
}

export interface TryOptions {
  root: string;
  /** "without skill deploy", "before the change": how an arm is called in a note. */
  armText?: (arm: Ablation) => string;
  /** Parent directory of the working copies. */
  workBase?: string;
  signal?: AbortSignal;
  /** Called as each check is done. */
  onTried?: (tried: TriedScript) => void;
}

/**
 * Tries the commands of the scenarios one after another, so that their times
 * are those of the commands alone. The same command on the same copy runs
 * once. Throws when the user stops it.
 */
export async function tryScripts(
  starts: readonly ScriptStart[],
  scripts: Pick<PreparedScripts, "run" | "memory" | "solutionOf">,
  options: TryOptions,
): Promise<TriedScript[]> {
  const { signal } = options;
  const done = new Map<string, ScriptResult>();
  const own = new Map<string, Attempt>();
  const out: TriedScript[] = [];
  const armText = options.armText ?? ((arm: Ablation) => `without ${arm.label}`);

  // One copy at a time, the sides as they are first: the others are compared with them.
  const copies = new Map<string, ScriptStart[]>();
  for (const start of [...starts].sort((a, b) => Number(!!a.arm) - Number(!!b.arm))) {
    if (scriptUses(start.scenario.scenario.graders).length === 0) continue;
    const key = JSON.stringify([start.arm?.id ?? null, start.scenario.scenario.fixture ?? null]);
    copies.set(key, [...(copies.get(key) ?? []), start]);
  }

  for (const [copyKey, group] of copies) {
    const { arm, scenario: any } = group[0] as ScriptStart;
    const { fixture } = any.scenario;
    signal?.throwIfAborted();
    const ws = await prepareWorkspace(arm?.root ?? options.root, {
      ...(fixture ? { fixture, fixtureRoot: options.root } : {}),
      ...(options.workBase ? { base: options.workBase } : {}),
    });
    try {
      if (arm) await applyAblation(ws.dir, arm);
      for (const { scenario: loaded } of group) {
        const { scenario } = loaded;
        const attempt = async (
          grader: Grader,
          script: ScriptGrader,
          solution?: string,
        ): Promise<Attempt> => {
          const key = JSON.stringify([
            copyKey,
            scriptKey(script),
            Object.entries(scenario.env).sort(),
            solution ?? null,
          ]);
          let result = done.get(key);
          if (!result) {
            signal?.throwIfAborted();
            result = await scripts.run({
              grader: script,
              workdir: ws.dir,
              env: scenario.env,
              ...(solution !== undefined ? { solution } : {}),
              ...(signal ? { signal } : {}),
            });
            signal?.throwIfAborted();
            done.set(key, result);
          }
          return attemptOf(grader, script, result, scripts.memory);
        };

        for (const [i, { grader, script }] of scriptUses(scenario.graders).entries()) {
          const untouched = await attempt(grader, script);
          const place = JSON.stringify([loaded.file, i]);
          const base = arm ? own.get(place) : undefined;
          let notes: Note[];
          let solved: Attempt | undefined;
          if (arm) notes = base ? armNotes(base, untouched, armText(arm)) : [];
          else {
            own.set(place, untouched);
            notes = untouchedNotes(script, untouched, scripts.memory);
            const solution =
              scenario.solution === undefined ? undefined : scripts.solutionOf(scenario.solution);
            if (solution !== undefined && !notes.some((n) => n.level === "error")) {
              solved = await attempt(grader, script, solution);
              if (solved.verdict !== "pass")
                notes.push({
                  level: "error",
                  text: `does not pass on the solution of its own scenario (${solved.detail})`,
                });
            }
          }
          const tried: TriedScript = {
            scenario: loaded,
            label: graderLabel(grader),
            ...(arm ? { arm: arm.id } : {}),
            untouched,
            ...(solved ? { solved } : {}),
            level: notes.some((n) => n.level === "error")
              ? "error"
              : notes.length > 0
                ? "warn"
                : "ok",
            notes,
          };
          out.push(tried);
          options.onTried?.(tried);
        }
      }
    } finally {
      await ws.dispose();
    }
  }
  return out;
}
