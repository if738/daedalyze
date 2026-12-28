import { type Analysis, analyseDirectories } from "@daedalyze/adapter-custom";
import { type IRPatch, readOnce, type WriteRefusal } from "@daedalyze/adapter-kit";
import { type HarnessOptions, loadHarness } from "./host.ts";

/** What a harness of one's own in these directories holds, and the change of the config that describes it. */
export function describePlan(
  options: HarnessOptions,
  dirs: readonly string[],
): Promise<(Analysis & { patch: IRPatch }) | { refused: WriteRefusal[] }> {
  return readOnce(async () => {
    const analysis = await analyseDirectories((await loadHarness(options)).repo, dirs);
    return "cannot" in analysis
      ? { refused: [{ op: 0, reason: analysis.cannot }] }
      : { ...analysis, patch: { ops: [{ op: "describe", dirs: [...dirs] }] } };
  });
}
