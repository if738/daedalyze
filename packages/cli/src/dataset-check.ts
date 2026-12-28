/** `dataset check`: tries the commands of the scenarios without an agent. Costs nothing. */
import {
  dockerExec,
  ensureImage,
  type TriedScript,
  usesScript,
  validateDataset,
} from "@daedalyze/runner";
import {
  missingImagesText,
  outputLines,
  plannedChecks,
  prepareSandbox,
  type RunHooks,
} from "@daedalyze/server";
import type { Command } from "commander";
import { type CommonOptions, EXIT, harnessOptions, type IO, json, withCommon } from "./common.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { confirm } from "./model.ts";
import { plural, program } from "./page.ts";
import { checkScripts, checksText } from "./script-checks.ts";

function checkJson(t: TriedScript, root: string) {
  const attempt = ({ result, verdict, detail }: TriedScript["untouched"]) => ({
    verdict,
    detail,
    end: result.end,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    output: outputLines(result, 20, root),
  });
  return {
    dataset: t.scenario.dataset,
    scenario: t.scenario.scenario.name,
    label: t.label,
    level: t.level,
    notes: t.notes,
    untouched: attempt(t.untouched),
    solution: t.solved ? attempt(t.solved) : null,
  };
}

export function registerDatasetCheckCommand(
  dataset: Command,
  io: IO,
  onExit: (code: number) => void,
  hooks: Pick<RunHooks, "sandbox"> = {},
): void {
  withCommon(
    dataset
      .command("check")
      .description(
        "try the commands of script graders in Docker, without an agent: on the code as it is and on each scenario's solution",
      ),
    ["text", "json"],
  )
    .option("--scenario <names...>", "only these scenarios (name or dataset/name)")
    .option("--show-output", "20 lines of output instead of 5, also of the checks that pass")
    .option("--yes", "start without asking for confirmation")
    .action(
      async (
        path: string,
        options: CommonOptions & { scenario?: string[]; showOutput?: boolean; yes?: boolean },
      ) => {
        const harness = await loadHarness(harnessOptions(path, options));
        const { root } = harness.repo;
        const found = await validateDataset({ root, ir: harness.ir });
        const errors = found.diagnostics.filter((d) => d.level === "error").length;
        if (errors > 0)
          throw new UsageError(
            `${plural(errors, "error")} in the scenarios; see ${program()} dataset validate`,
          );
        const scenarios = pickScenarios(found.scenarios, options.scenario).filter((s) =>
          s.scenario.graders.some(usesScript),
        );
        const text = options.format === "text";
        if (scenarios.length === 0) {
          if (text) io.stdout("no scenario has a script grader, so there is nothing to try\n");
          else io.stdout(json({ checks: [] }));
          onExit(EXIT.ok);
          return;
        }
        const exec = hooks.sandbox?.exec ?? dockerExec;
        const sandbox = await prepareSandbox({ runs: [] }, hooks.sandbox ?? {}, [], scenarios);
        if (!sandbox || sandbox.docker === null)
          throw new UsageError("the checks need Docker; start Docker and try again");
        const missing = missingImagesText(sandbox);
        if (missing) throw new UsageError(missing);
        io.stderr(checksText(await plannedChecks(scenarios, root), true));
        if (!options.yes && !(await confirm("run these commands? [y/N] ")))
          throw new UsageError("not started: confirm with --yes, or answer y");

        const controller = new AbortController();
        const stop = () => controller.abort();
        process.once("SIGINT", stop);
        try {
          if (!sandbox.imageReady) {
            io.stderr(`building ${sandbox.image.tag}; the first build takes a few minutes\n`);
            await ensureImage(sandbox.image, { exec, signal: controller.signal });
          }
          const { scripts, tried } = await checkScripts({
            root,
            starts: scenarios.map((scenario) => ({ scenario })),
            sandbox,
            exec,
            signal: controller.signal,
            tell: text ? io.stdout : () => {},
            showOutput: options.showOutput,
          });
          await scripts.dispose();
          if (!text) io.stdout(json({ checks: tried.map((t) => checkJson(t, root)) }));
          onExit(tried.some((t) => t.level === "error") ? EXIT.findings : EXIT.ok);
        } finally {
          process.removeListener("SIGINT", stop);
        }
      },
    );
}

/** The scenarios of `--scenario`, each by its name or dataset/name; all without it. */
export function pickScenarios<T extends { dataset: string; scenario: { name: string } }>(
  scenarios: readonly T[],
  wanted: readonly string[] | undefined,
): T[] {
  if (!wanted) return [...scenarios];
  const is = (s: T, name: string) =>
    s.scenario.name === name || `${s.dataset}/${s.scenario.name}` === name;
  const unknown = wanted.filter((w) => !scenarios.some((s) => is(s, w)));
  if (unknown.length > 0) throw new UsageError(`no scenario ${unknown.join(", ")}`);
  return scenarios.filter((s) => wanted.some((w) => is(s, w)));
}
