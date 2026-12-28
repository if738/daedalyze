import { randomBytes } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import {
  type DockerExec,
  dockerExec,
  errorLine,
  hostUser,
  runContainer,
  SANDBOX_HOME,
  SANDBOX_MEMORY,
  SANDBOX_WORKDIR,
} from "./docker.ts";
import type { GraderOutcome } from "./grade.ts";
import { type Grader, type ScriptGrader, scriptKey } from "./scenario.ts";
import { LAY_NO_CWD } from "./script-lay.ts";
import { removeTemp } from "./temp.ts";

/**
 * Commands that check the result of a run (`script` graders). Each one gets
 * two short containers, without network and credentials:
 * 1. one lays a fresh copy of the result, and the files of the check over it,
 *    into an empty directory of the host;
 * 2. the other runs the command there.
 * So the exit code of the second belongs to the command alone. The host never
 * reads or copies the result itself: the agent may have left links in it.
 */

// ---------- files of a check ----------

/** What a check or a solution may bring: it is copied for every command. */
const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;

/** One file of a check or a solution. */
export interface CheckFile {
  /** Relative to the directory, POSIX. */
  path: string;
  size: number;
}

/**
 * The files of a `files` or `solution` directory, or what is wrong with it.
 * Links are refused, also on the way to the directory: the files are laid over
 * the result in a container, where a link would lead somewhere else, and a
 * link must not bring a file from outside the repository into it. Unlike the
 * parsers, this skips no directory: a check may bring its own `node_modules`.
 */
export async function listCheckFiles(
  root: string,
  dir: string,
  field: "files" | "solution",
): Promise<{ files: CheckFile[] } | { problem: string }> {
  const rel = posix.normalize(dir.replace(/\\/g, "/")).replace(/\/$/, "");
  const link = (path: string) => ({ problem: `check files cannot be links: ${path}` });
  const parts = rel.split("/");
  for (let n = 1; n <= parts.length; n++) {
    const path = parts.slice(0, n).join("/");
    const found = await lstat(join(root, path)).catch(() => null);
    if (!found) {
      const what = field === "files" ? "check" : "solution";
      return { problem: `${what} directory ${dir} does not exist` };
    }
    if (found.isSymbolicLink()) return link(path);
    if (!found.isDirectory()) return { problem: `${field} must be a directory` };
  }

  const files: CheckFile[] = [];
  let bytes = 0;
  const open = [""];
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    let entries: Dirent[];
    try {
      entries = await readdir(join(root, rel, at), { withFileTypes: true });
    } catch (error) {
      return { problem: `cannot read ${posix.join(rel, at)}: ${(error as Error).message}` };
    }
    for (const entry of entries) {
      const path = posix.join(at, entry.name);
      const shown = posix.join(rel, path);
      if (entry.isSymbolicLink()) return link(shown);
      if (entry.isDirectory()) {
        open.push(path);
        continue;
      }
      // Reading a pipe would wait for ever.
      if (!entry.isFile()) return { problem: `not a regular file: ${shown}` };
      const { size } = await lstat(join(root, rel, path));
      bytes += size;
      files.push({ path, size });
      if (files.length > MAX_FILES || bytes > MAX_BYTES)
        return { problem: "the check files are too large (limit 500 files, 20 MB)" };
    }
  }
  return { files: files.sort((a, b) => a.path.localeCompare(b.path, "en")) };
}

// ---------- running ----------

/** Lays out a copy at most this long; a result of normal size takes a second or two. */
const LAY_TIMEOUT_MS = 120_000;
const TAIL_BYTES = 64 * 1024;
const RESULT = "/opt/dz-run";
const SOLUTION = "/opt/dz-solution";
const FILES = "/opt/dz-files";

export interface ScriptRequest {
  grader: ScriptGrader;
  /** The finished working copy. Only the container reads it. */
  workdir: string;
  /** The scenario's `EVAL_*` variables. */
  env: Readonly<Record<string, string>>;
  /** Copy of the solution, laid under the check files; only when the checks are tried. */
  solution?: string;
  signal?: AbortSignal;
}

export type ScriptEnd = "exited" | "timeout" | "no-cwd" | "stopped" | "not-started" | "not-laid";

export interface ScriptResult {
  end: ScriptEnd;
  exitCode: number | null;
  outOfMemory: boolean;
  /** Time of the command alone. */
  durationMs: number;
  /** Why it did not start or could not be laid. */
  error?: string;
  /** The last output of the command, stdout before stderr. In memory only, never stored. */
  tail: string;
}

/** Runs one check; Docker in the product, a fake in tests. Does not throw. */
export type ScriptRunner = (request: ScriptRequest) => Promise<ScriptResult>;

export interface DockerScriptsOptions {
  /** The sandbox image: lays the files, and runs commands without an image of their own. */
  image: string;
  /** Host directory with the copy of a `files` directory. */
  filesOf: (files: string) => string | undefined;
  exec?: DockerExec;
  tempBase?: string;
  /** `uid:gid` for the containers; the host user on POSIX hosts by default. */
  user?: string;
  memory?: string;
  cpus?: number;
}

export function dockerScripts(options: DockerScriptsOptions): ScriptRunner {
  const exec = options.exec ?? dockerExec;
  const user = options.user ?? hostUser();
  const locked = [
    ...["--pull", "never", "--network", "none", "--cap-drop", "ALL"],
    ...["--security-opt", "no-new-privileges"],
    ...(user ? ["--user", user] : []),
  ];
  const mount = (source: string, target: string, readonly = true) => [
    "--mount",
    `type=bind,source=${source},target=${target}${readonly ? ",readonly" : ""}`,
  ];

  return async ({ grader, workdir, env, solution, signal }) => {
    const none = (end: ScriptEnd, error?: string): ScriptResult => ({
      end,
      exitCode: null,
      outOfMemory: false,
      durationMs: 0,
      tail: "",
      ...(error !== undefined ? { error } : {}),
    });
    const files = grader.files === undefined ? undefined : options.filesOf(grader.files);
    if (grader.files !== undefined && files === undefined)
      return none("not-laid", `no copy of ${grader.files}`);
    const cwd = posix.normalize(grader.cwd.replace(/\\/g, "/"));
    const id = randomBytes(8).toString("hex");
    const signals = signal ? { signal } : {};

    let copy: string;
    try {
      copy = await mkdtemp(join(options.tempBase ?? tmpdir(), "dz-check-"));
    } catch (error) {
      return none("not-laid", (error as Error).message);
    }
    try {
      const layers = [
        ...(solution !== undefined ? [[solution, SOLUTION] as const] : []),
        ...(files !== undefined ? [[files, FILES] as const] : []),
      ];
      const laid = await runContainer(
        exec,
        `dz-lay-${id}`,
        [
          ...locked,
          ...["--pids-limit", "64", "--memory", "1g"],
          ...mount(workdir, RESULT),
          ...layers.flatMap(([source, target]) => mount(source, target)),
          ...mount(copy, SANDBOX_WORKDIR, false),
          options.image,
          ...["node", "/opt/daedalyze/script-lay.mjs", RESULT, SANDBOX_WORKDIR, cwd],
          ...layers.map(([, target]) => target),
        ],
        { ...signals, timeoutMs: LAY_TIMEOUT_MS, tailBytes: TAIL_BYTES },
      );
      if (laid.aborted) return none("stopped");
      if (laid.timedOut) return none("not-laid", `it took more than ${LAY_TIMEOUT_MS / 1000} s`);
      if (laid.exitCode === LAY_NO_CWD) return none("no-cwd");
      if (laid.exitCode !== 0)
        return none(
          "not-laid",
          laid.error ?? (laid.outOfMemory ? "out of memory" : errorLine(laid.stderr)),
        );

      const ran = await runContainer(
        exec,
        `dz-check-${id}`,
        [
          // The output is read as it comes; without this docker writes all of it to its own log too.
          ...["--init", "--log-driver", "none"],
          ...locked,
          ...["--pids-limit", "512", "--memory", options.memory ?? SANDBOX_MEMORY],
          ...(options.cpus ? ["--cpus", String(options.cpus)] : []),
          ...mount(copy, SANDBOX_WORKDIR, false),
          ...["--tmpfs", `${SANDBOX_HOME}:exec,mode=1777`],
          ...["-w", posix.join(SANDBOX_WORKDIR, cwd)],
          ...Object.entries({ HOME: SANDBOX_HOME, CI: "1", npm_config_offline: "true", ...env })
            // Never a name alone: docker would take its value from this process.
            .flatMap(([k, v]) => ["-e", `${k}=${v}`]),
          // An image may have an entry point of its own, which would take `sh` as an argument.
          ...["--entrypoint", "sh"],
          grader.image ?? options.image,
          ...["-ec", grader.run],
        ],
        { ...signals, timeoutMs: grader.timeout_seconds * 1000, tailBytes: TAIL_BYTES },
      );
      if (ran.aborted) return none("stopped");
      if (!ran.started) return none("not-started", ran.error);
      return {
        end: ran.timedOut ? "timeout" : "exited",
        exitCode: ran.exitCode,
        outOfMemory: ran.outOfMemory,
        durationMs: ran.durationMs,
        tail: [ran.stdout, ran.stderr]
          .map((text) => text.trimEnd())
          .filter((text) => text !== "")
          .join("\n"),
      };
    } finally {
      await removeTemp(copy);
    }
  };
}

// ---------- verdict ----------

/** Graders of a scenario that run a command, each with the `script` in it: itself, or under `not`. */
export function scriptUses(graders: readonly Grader[]): { grader: Grader; script: ScriptGrader }[] {
  return graders.flatMap((grader) => {
    let script = grader;
    while (script.type === "not") script = script.grader;
    return script.type === "script" ? [{ grader, script }] : [];
  });
}

/** Distinct commands by `scriptKey`: each runs once, however many graders ask for it. */
export function scriptGraders(graders: readonly Grader[]): ScriptGrader[] {
  const out = new Map<string, ScriptGrader>();
  for (const { script } of scriptUses(graders))
    if (!out.has(scriptKey(script))) out.set(scriptKey(script), script);
  return [...out.values()];
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Verdict on a run of the agent. A command that started always decides, also
 * when it hangs, is out of memory or is not found: the check was tried before
 * the runs, so the cause is what the agent did. As "unknown" such a run would
 * leave the statistics, and code that breaks everything would look better
 * than it is.
 */
export function scriptOutcome(
  result: ScriptResult,
  grader: ScriptGrader,
  memory: string = SANDBOX_MEMORY,
): GraderOutcome {
  const { end, exitCode } = result;
  switch (end) {
    case "stopped":
      return { verdict: "unknown", detail: "stopped" };
    case "not-started":
      return { verdict: "unknown", detail: `the container did not start: ${result.error ?? "?"}` };
    case "not-laid":
      return {
        verdict: "unknown",
        detail: `the check files could not be laid: ${result.error ?? "?"}`,
      };
    case "no-cwd":
      return { verdict: "fail", detail: `no directory ${grader.cwd} after the run` };
    case "timeout":
      return { verdict: "fail", detail: `no result in ${grader.timeout_seconds} s` };
    case "exited": {
      if (exitCode === 0)
        return { verdict: "pass", detail: `exit 0 in ${seconds(result.durationMs)}` };
      const why = result.outOfMemory
        ? `, out of memory (limit ${memory})`
        : exitCode === 127
          ? ": command not found"
          : exitCode === 126
            ? ": command cannot be executed"
            : ` in ${seconds(result.durationMs)}`;
      return { verdict: "fail", detail: `exit ${exitCode}${why}` };
    }
  }
}
