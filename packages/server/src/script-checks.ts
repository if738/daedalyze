/** The commands of `script` graders for a person, the same in the terminal and on the Tests screen. */
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import {
  type LoadedScenario,
  listCheckFiles,
  redact,
  type ScriptResult,
  scriptKey,
  scriptUses,
  type TriedScript,
} from "@daedalyze/runner";
import type { PlannedCheck } from "./protocol.ts";
import type { Sandbox } from "./sandbox.ts";
import { plainText } from "./visible.ts";

/** Every command of the scenarios once. */
export async function plannedChecks(
  scenarios: Iterable<LoadedScenario>,
  root: string,
): Promise<PlannedCheck[]> {
  const out = new Map<string, PlannedCheck>();
  for (const { scenario } of new Set(scenarios)) {
    const solution = scenario.solution !== undefined;
    for (const { grader, script } of scriptUses(scenario.graders)) {
      const known = out.get(scriptKey(script));
      if (known) {
        known.solution &&= solution;
        continue;
      }
      const name = grader.name ?? script.name;
      const listed =
        script.files === undefined ? undefined : await listCheckFiles(root, script.files, "files");
      out.set(scriptKey(script), {
        ...(name !== undefined ? { name } : {}),
        run: script.run,
        cwd: script.cwd,
        timeoutSeconds: script.timeout_seconds,
        ...(script.image !== undefined ? { image: script.image } : {}),
        ...(script.files !== undefined && listed && "files" in listed
          ? { files: { dir: script.files, count: listed.files.length } }
          : {}),
        solution,
      });
    }
  }
  return [...out.values()];
}

/** What is missing for the commands, or null. */
export const missingImagesText = ({ missingImages }: Pick<Sandbox, "missingImages">) =>
  missingImages.length === 0
    ? null
    : `the checks need ${missingImages.length === 1 ? "an image" : "images"} that this machine does not have: ${missingImages.join(", ")}; build or pull ${missingImages.length === 1 ? "it" : "them"} first`;

const MAX_LINE = 300;

/** The last lines a command wrote, without secrets, paths of the user and control characters. */
export function outputLines(result: ScriptResult, count: number, root: string): string[] {
  return redact(stripVTControlCharacters(result.tail), { root, home: homedir() })
    .text.split("\n")
    .map(plainText)
    .filter((line) => line !== "")
    .map((line) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line))
    .slice(-count);
}

/** Lines of output that explain a check which did not pass where it was tried. */
export const FEW_LINES = 5;

/** The attempt whose output explains the outcome; undefined when there is nothing to explain. */
export const tellingAttempt = (t: TriedScript): TriedScript["untouched"] | undefined =>
  t.solved && t.solved.verdict !== "pass"
    ? t.solved
    : t.untouched.verdict !== "pass"
      ? t.untouched
      : undefined;

const MAX_NAMED = 3;

/**
 * Why no run is started: the checks that could not decide any, or null. It
 * names them, because a comment on a pull request shows nothing but this; what
 * the commands wrote is not in it.
 */
export function brokenChecksText(tried: readonly TriedScript[]): string | null {
  const broken = tried.filter((t) => t.level === "error");
  if (broken.length === 0) return null;
  const named = broken.slice(0, MAX_NAMED).map((t) => {
    const { dataset, scenario } = t.scenario;
    const why = t.notes.find((n) => n.level === "error")?.text ?? "";
    return plainText(`"${t.label}" of ${dataset}/${scenario.name}: ${why}`);
  });
  const more = broken.length - named.length;
  return `${broken.length} check${broken.length === 1 ? "" : "s"} cannot grade the runs, so no run was started. ${named.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}
