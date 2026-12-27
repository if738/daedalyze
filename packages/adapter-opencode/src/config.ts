import {
  type Base,
  type JsonAt,
  join,
  jsonOf,
  launchPathOf,
  type Place,
} from "@daedalyze/adapter-kit";
import type { Version } from "./common.ts";

/**
 * Configuration of OpenCode, as the code of 2.6.7 and 1.19.6 loads it. A file
 * is `opencode.json` or `opencode.jsonc`, the latter is the stronger one of a
 * directory; a config directory also holds agents, commands, skills and
 * plugins. From the weakest:
 * - Version 2: `~/.config/opencode`, the files from the farthest directory to
 *   the launch directory, `.opencode/` in the same order, the directory of the
 *   organization. It searches above the repository too, up to the root of the disk.
 * - Version 1: the file of `~/.config/opencode`, the files from the root of the
 *   repository to the launch directory, then the contents of
 *   `~/.config/opencode`, `.opencode/` from the launch directory up, so that the
 *   one of the root wins, `~/.opencode`, and the files of the organization.
 */
export const GLOBAL_DIR = ".config/opencode";
export const DIR = ".opencode";
export const FILES = ["opencode.json", "opencode.jsonc"] as const;

export interface Places {
  repo: Place | null;
  home: Place | null;
  managed: Place | null;
}

/** A config file, and the directory its relative paths start from. */
export interface Doc extends JsonAt {
  base: Base;
  /** The path of the file in its place. */
  rel: string;
}

export type Entry = { doc: Doc } | { dir: Base };

export interface Config {
  /** The weakest first. */
  entries: Entry[];
  /** The files of the entries, in the same order. */
  docs: Doc[];
  /** Files that are not JSON. */
  broken: { file: string; base: Base }[];
}

/**
 * The launch directory and those above it, the closest first. Above the
 * repository only those of the home are known, and only version 2 looks there.
 */
export function upwards({ repo, home }: Places, root: string, launch: string, version: Version) {
  const inRepo: Base[] = repo
    ? launchPathOf(launch).map((dir): Base => ({ place: repo, dir }))
    : [];
  const above = version === 2 ? home?.within(root) : null;
  const outside: Base[] =
    home && above
      ? launchPathOf(above)
          .slice(0, -1)
          .map((dir): Base => ({ place: home, dir }))
      : [];
  return [...outside, ...inRepo].toReversed();
}

export async function configOf(
  places: Places,
  root: string,
  launch: string,
  version: Version,
): Promise<Config> {
  const { home, managed } = places;
  const entries: Entry[] = [];
  const broken: Config["broken"] = [];
  const read = async (base: Base, names: readonly string[] = FILES) => {
    for (const name of names) {
      const { place } = base;
      const rel = join(base.dir, name);
      const text = await place.read(rel);
      if (text === null) continue;
      const file = place.show(rel);
      const data = jsonOf(text);
      if (data)
        entries.push({
          doc: { source: { file, text, layer: place.layer }, data, path: [], base, rel },
        });
      else if (text.trim() !== "") broken.push({ file, base });
    }
  };
  const directory = async (base: Base) => {
    if ((await base.place.list(base.dir)).length === 0) return;
    await read(base);
    entries.push({ dir: base });
  };
  const global: Base | null = home && { place: home, dir: GLOBAL_DIR };
  const far = upwards(places, root, launch, version).toReversed();
  const own = far.map(({ place, dir }): Base => ({ place, dir: join(dir, DIR) }));

  if (version === 2) {
    if (global) await directory(global);
    for (const base of far) await read(base);
    for (const base of own) await directory(base);
    if (managed) await directory({ place: managed, dir: "" });
  } else {
    if (global) await read(global, ["config.json", ...FILES]);
    for (const base of far) await read(base);
    if (global) entries.push({ dir: global });
    for (const base of own.toReversed()) await directory(base);
    if (home) await directory({ place: home, dir: DIR });
    if (managed) await read({ place: managed, dir: "" });
  }
  const docs = entries.flatMap((entry) => ("doc" in entry ? [entry.doc] : []));
  return { entries, docs, broken };
}

/** Config directories, the weakest first. */
export const dirsOf = ({ entries }: Config): Base[] =>
  entries.flatMap((entry) => ("dir" in entry ? [entry.dir] : []));

export const isUrl = (text: string): boolean => /^https?:\/\//i.test(text);
