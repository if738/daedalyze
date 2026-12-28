/** The commands of `script` graders at the terminal: in the plan, tried before the runs, and their output. */
import {
  attemptOf,
  type DockerExec,
  type PlannedRun,
  type PreparedScripts,
  prepareScripts,
  type ScriptResult,
  type ScriptStart,
  scriptKey,
  scriptUses,
  type TriedScript,
  tryScripts,
} from "@daedalyze/runner";
import {
  brokenChecksText,
  FEW_LINES,
  outputLines,
  type PlannedCheck,
  type Sandbox,
  tellingAttempt,
} from "@daedalyze/server";
import { pad } from "./common.ts";
import { UsageError } from "./harness.ts";
import { plural } from "./page.ts";
import { cut, plainText } from "./style.ts";

// ---------- the plan ----------

/** `alone`: they are tried only, no run of an agent follows. */
export function checksText(checks: readonly PlannedCheck[], alone = false): string {
  if (checks.length === 0) return "";
  const out = [
    `checks: ${plural(checks.length, "command")}${alone ? "" : " on the results of the runs"}, in containers without network or keys`,
  ];
  for (const c of checks) {
    const about = [
      ...(c.image !== undefined ? [`image ${c.image}`] : []),
      ...(c.files ? [`${plural(c.files.count, "file")} of ${plainText(c.files.dir)}`] : []),
      ...(c.cwd !== "." ? [`in ${plainText(c.cwd)}`] : []),
      `at most ${c.timeoutSeconds} s`,
      ...(c.solution ? ["has a solution"] : []),
    ];
    const what = c.name === undefined ? "script " : `${plainText(c.name)}: `;
    out.push(`  ${what}${cut(plainText(c.run), 200)} (${about.join(", ")})`);
  }
  out.push(
    alone
      ? "  tried on copies of the repository, without an agent: this costs nothing"
      : "  tried first without the agent, before a run is paid for",
  );
  return `${out.join("\n")}\n`;
}

// ---------- output of a command ----------

const MANY = 20;

/** `--show-output`: the end of what a failed check wrote in a run of the agent. */
export function runOutputText(
  run: PlannedRun,
  key: string,
  result: ScriptResult,
  memory: string,
  root: string,
): string {
  const failed = scriptUses(run.scenario.scenario.graders)
    .filter(({ script }) => scriptKey(script) === key)
    .find(({ grader, script }) => attemptOf(grader, script, result, memory).verdict === "fail");
  if (!failed) return "";
  const lines = outputLines(result, MANY, root);
  const { dataset, scenario } = run.scenario;
  const what = plainText(failed.grader.name ?? failed.script.name ?? failed.script.run);
  const where = `${dataset}/${scenario.name} ${run.vendor} #${run.index}`;
  return lines.length === 0
    ? `  no output of ${cut(what, 60)}, ${where}\n`
    : `  output of ${cut(what, 60)}, ${where}:\n${lines.map((l) => `    ${l}\n`).join("")}`;
}

// ---------- trying ----------

const VERB = { pass: "passes", fail: "fails", unknown: "is not decided" } as const;

/** What the attempts showed, in a few words. */
function fate(t: TriedScript, arm: string | undefined): string {
  if (arm !== undefined) return `${VERB[t.untouched.verdict]} ${arm}`;
  const [first] = t.notes;
  if (!t.solved && first?.level === "error") return `error: ${first.text}`;
  const before = `${VERB[t.untouched.verdict]} before the work`;
  if (t.solved) return `${before}, ${VERB[t.solved.verdict]} on the solution`;
  return t.untouched.verdict === "fail" ? `${before}; not shown that it can pass` : before;
}

export interface CheckRun {
  root: string;
  starts: readonly ScriptStart[];
  sandbox: Sandbox;
  exec: DockerExec;
  signal: AbortSignal;
  /** Gets a line or more as each check is done. */
  tell: (text: string) => void;
  /** 20 lines of output instead of 5, also of the checks that pass. */
  showOutput?: boolean | undefined;
  armText?: (arm: { id: string; label: string }) => string;
}

export interface CheckedScripts {
  scripts: PreparedScripts;
  tried: TriedScript[];
}

/** Copies the files of the checks and tries every command without the agent. */
export async function checkScripts(options: CheckRun): Promise<CheckedScripts> {
  const { root, starts, exec, signal, tell } = options;
  const armText = options.armText ?? ((arm) => `without ${arm.label}`);
  const arms = new Map(starts.flatMap((s) => (s.arm ? [[s.arm.id, armText(s.arm)]] : [])));
  const scenarios = [...new Set(starts.map((s) => s.scenario))];
  const named = scenarios.map((s) => plainText(s.scenario.name));
  const labels = scenarios.flatMap((s) =>
    scriptUses(s.scenario.graders).map(({ grader, script }) =>
      plainText(grader.name ?? script.name ?? `script ${script.run}`),
    ),
  );
  const width = (texts: string[], max: number) =>
    Math.min(max, Math.max(0, ...texts.map((t) => t.length)));
  const [nameWidth, labelWidth] = [width(named, 30), width(labels, 40)];

  const scripts = await prepareScripts(scenarios, {
    root,
    image: options.sandbox.image.tag,
    exec,
  });
  try {
    const tried = await tryScripts(starts, scripts, {
      root,
      armText,
      signal,
      onTried: (t) => {
        const arm = t.arm === undefined ? undefined : arms.get(t.arm);
        const said = fate(t, arm);
        const out = [
          `  ${pad(cut(plainText(t.scenario.scenario.name), nameWidth), nameWidth)}  ${pad(cut(plainText(t.label), labelWidth), labelWidth)}  ${said}  ${(t.untouched.result.durationMs / 1000).toFixed(1)} s`,
          ...t.notes
            .filter((n) => said !== `error: ${n.text}`)
            .map((n) => `      ${n.level}: ${n.text}`),
        ];
        const shown = options.showOutput ? (tellingAttempt(t) ?? t.untouched) : tellingAttempt(t);
        // Another side is explained only where it differs.
        if (shown && (arm === undefined || t.notes.length > 0))
          for (const line of outputLines(shown.result, options.showOutput ? MANY : FEW_LINES, root))
            out.push(`        ${line}`);
        tell(`${out.join("\n")}\n`);
      },
    });
    if (tried.some((t) => !t.arm && !t.solved && t.level === "ok"))
      tell("  a solution in a scenario shows, before it is paid for, that its checks can pass\n");
    return { scripts, tried };
  } catch (error) {
    await scripts.dispose();
    if (signal.aborted) throw new UsageError("stopped before a run was started");
    throw error;
  }
}

/** The same before paid runs: throws when a check could not decide any of them. */
export async function checkBeforeRuns(options: CheckRun): Promise<PreparedScripts> {
  options.tell("trying the checks without the agent:\n");
  const { scripts, tried } = await checkScripts(options);
  const broken = brokenChecksText(tried);
  if (broken) {
    await scripts.dispose();
    throw new UsageError(broken);
  }
  return scripts;
}
