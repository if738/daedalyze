import { CONFIG_FILE, type HarnessAdapter, isOutsideRepo } from "@daedalyze/adapter-kit";
import { ADAPTERS, type Harness, homeRef } from "./host.ts";
import type { UsedVendor } from "./protocol.ts";

const reads = (adapter: HarnessAdapter) => Boolean(adapter.traceSources && adapter.importTrace);

/**
 * Vendors with sessions of this repository whose files do not show it. Only said,
 * never counted in: logs are of one machine, and the harness is the same on all.
 */
export async function usedVendors(harness: Harness): Promise<UsedVendor[]> {
  const here = new Set(harness.parts.map((part) => part.adapter.id));
  const repo = { ...harness.repo, ...homeRef(harness.repo.homeDir) };
  const found = await Promise.all(
    ADAPTERS.filter((adapter) => reads(adapter) && !here.has(adapter.id)).map(
      async (adapter): Promise<UsedVendor> => ({
        vendor: adapter.id,
        // Logs that cannot be read show nothing, and are no reason to stop.
        sessions: (await adapter.traceSources?.(repo, {}).catch(() => []))?.length ?? 0,
        files: harness.apart.find((part) => part.adapter.id === adapter.id)?.files ?? [],
      }),
    ),
  );
  return found.filter(({ sessions }) => sessions > 0);
}

/** `Reads AGENTS.md of another vendor`, and where its own settings are, when those are of the user. */
export function borrowedText(files: readonly string[]): string {
  const own = files.filter(isOutsideRepo);
  const others = files.filter((file) => !isOutsideRepo(file));
  return [
    ...(own.length > 0 ? [`set up in ${own.join(", ")}`] : []),
    ...(others.length > 0 ? [`reads ${others.join(", ")} of another vendor`] : []),
  ].join("; ");
}

/** What the sessions of a vendor say that its files do not, as sentences. */
export function usedText({ vendor, sessions, files }: UsedVendor, name = vendor): string {
  const used = `${name} was used here (${sessions} session${sessions === 1 ? "" : "s"})`;
  return files.length === 0
    ? `${used}, but it loads no file of this repository.`
    : `${used}. To count it in, add usedBy: [${vendor}] to ${CONFIG_FILE}.`;
}
