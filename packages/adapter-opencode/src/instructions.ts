import { posix } from "node:path";
import {
  type Base,
  countLines,
  isOutsideRepo,
  join,
  launchPathOf,
  markNotLoaded,
  nodeId,
  type Place,
  parseFrontmatter,
  pathMatcher,
  placeOf,
  type RuleOptions,
  rangeOfJson,
  rulesOf,
  type SourceDiagnostic,
  walk,
} from "@daedalyze/adapter-kit";
import type { Edge, InstructionNode, IRNode } from "@daedalyze/ir";
import { VENDOR, type Version } from "./common.ts";
import { type Doc, GLOBAL_DIR, isUrl } from "./config.ts";

/**
 * Instructions as OpenCode finds them (code of 2.6.7 and 1.19.6, compared with
 * both, see `test/reality`):
 * - Of the user: `~/.config/opencode/AGENTS.md`, or `~/.claude/CLAUDE.md` where
 *   there is none.
 * - Version 2: in every directory from the launch directory up to the home,
 *   above the repository too, AGENTS.md, or CLAUDE.md where there is none. A file
 *   over 512 KB is left out.
 * - Version 1: from the launch directory up to the root of the repository all
 *   AGENTS.md; CLAUDE.md only where there is no AGENTS.md on the whole way, and
 *   CONTEXT.md only without both.
 * - Those of another directory come with the first file that is read in it. In
 *   version 1 the directory has to be below the launch directory.
 * - What `instructions` of the config names. A relative pattern is looked for in
 *   the launch directory and those above it, wherever the config is. An
 *   address is not opened here.
 * - `@file` in them stays as it is written; nothing is imported.
 */
const NAMES = { 1: ["AGENTS.md", "CLAUDE.md", "CONTEXT.md"], 2: ["AGENTS.md", "CLAUDE.md"] };
const MAX_BYTES = 512 * 1024;

export async function instructionsOf(
  places: { repo: Place | null; home: Place | null },
  /** The launch directory and those above it, the closest first. */
  up: readonly Base[],
  docs: readonly Doc[],
  launch: string,
  { version, rules }: { version: Version; rules: RuleOptions },
): Promise<{ nodes: IRNode[]; edges: Edge[]; diagnostics: SourceDiagnostic[] }> {
  const { repo, home } = places;
  const names = NAMES[version];
  const nodes: IRNode[] = [];
  const edges: Edge[] = [];
  const diagnostics: SourceDiagnostic[] = [];
  const taken = new Set<string>();

  /** `below`: the directory whose files bring it in. */
  const add = async (place: Place, rel: string, below?: string): Promise<boolean> => {
    const file = place.show(rel);
    if (taken.has(file)) return true;
    const text = await place.read(rel);
    if (text === null) return false;
    taken.add(file);
    const node: InstructionNode = {
      id: nodeId(VENDOR, "instruction", place.layer, file),
      kind: "instruction",
      name: file,
      vendor: VENDOR,
      layer: place.layer,
      source: { file, range: [1, countLines(text)] },
      load: below === undefined ? "always" : "conditional",
      ...(below === undefined ? {} : { scope: { paths: [`${below}/**`] } }),
      raw: parseFrontmatter(text).data,
    };
    if (version === 2 && Buffer.byteLength(text) > MAX_BYTES) markNotLoaded(node, "too-large");
    const { body, bodyStartLine } = parseFrontmatter(text);
    const found = rulesOf(node, body, bodyStartLine, rules);
    if (node.scope) for (const rule of found.nodes) rule.scope = node.scope;
    nodes.push(node, ...found.nodes);
    edges.push(...found.edges);
    return true;
  };
  const addFirst = async (files: readonly { place: Place; rel: string }[], below?: string) => {
    for (const { place, rel } of files) if (await add(place, rel, below)) return true;
    return false;
  };

  if (home)
    await addFirst([
      { place: home, rel: `${GLOBAL_DIR}/AGENTS.md` },
      { place: home, rel: ".claude/CLAUDE.md" },
    ]);

  const here = (name: string) => up.map(({ place, dir }) => ({ place, rel: join(dir, name) }));
  if (version === 2) {
    for (const { place, dir } of up)
      await addFirst(names.map((name) => ({ place, rel: join(dir, name) })));
  } else {
    for (const name of names) {
      let found = false;
      for (const { place, rel } of here(name)) found = (await add(place, rel)) || found;
      if (found) break;
    }
  }

  // Before those of other directories: a file it names loads at start.
  const seen = new Set<string>();
  for (const doc of docs) {
    const { data, source } = doc;
    if (!Array.isArray(data.instructions)) continue;
    for (const [i, pattern] of data.instructions.entries()) {
      if (typeof pattern !== "string" || isUrl(pattern) || seen.has(pattern)) continue;
      seen.add(pattern);
      const at = { file: source.file, range: rangeOfJson(source.text, ["instructions", i]) };
      const found = await filesOf(pattern, places, launch, version);
      if (found === "home") {
        diagnostics.push({
          code: "home-not-read",
          vendor: VENDOR,
          message: `instructions of ${source.file}: ${pattern} is in the home directory, which is not read`,
          recommendation: "Add --user to count it.",
          source: at,
        });
        continue;
      }
      for (const { place, rel } of found ?? []) await add(place, rel);
      if (found?.length === 0 && !isOutsideRepo(source.file))
        diagnostics.push({
          code: "nothing-matched",
          vendor: VENDOR,
          message: `instructions of ${source.file}: no file matches ${pattern}`,
          recommendation:
            "Fix the path. A relative one starts in the launch directory and those above it, not in the directory of the config.",
          source: at,
        });
    }
  }

  if (repo) {
    const byDir = new Map<string, Set<string>>();
    for (const path of await walk(repo.root, "", (_, name) => names.includes(name))) {
      const dir = path.includes("/") ? posix.dirname(path) : "";
      byDir.set(dir, (byDir.get(dir) ?? new Set()).add(posix.basename(path)));
    }
    for (const [dir, files] of byDir) {
      const where = placeOf(dir, launch);
      if (where === "on-path" || (where === "aside" && version === 1)) continue;
      const name = names.find((n) => files.has(n));
      if (name) await add(repo, join(dir, name), dir);
    }
  }

  // The rules of a file go with it.
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const { from, to } of edges) {
    const [file, rule] = [byId.get(from), byId.get(to)];
    if (file && rule) rule.load = file.load;
  }
  return { nodes, edges, diagnostics };
}

const isGlob = (text: string): boolean => /[*?[\]{}!()]/.test(text);

/**
 * The files a pattern of `instructions` stands for; `home`: they are in the home
 * directory, which is not read; null: they are where nothing is read.
 */
async function filesOf(
  pattern: string,
  { repo, home }: { repo: Place | null; home: Place | null },
  launch: string,
  version: Version,
): Promise<{ place: Place; rel: string }[] | "home" | null> {
  const inHome = pattern.startsWith("~/");
  if (inHome && !home) return "home";
  const isAbsolute = inHome || /^(?:[\\/]|[A-Za-z]:[\\/])/.test(pattern);
  const text = pattern.replaceAll("\\", "/");
  if (!isAbsolute) {
    if (!repo) return null;
    const found: { place: Place; rel: string }[] = [];
    for (const dir of launchPathOf(launch).toReversed()) {
      const rel = posix.normalize(join(dir, text));
      if (!rel.startsWith("../")) found.push(...(await matching(repo, rel)));
    }
    return found;
  }
  // The part in front of the first wildcard says where it is.
  const parts = text.split("/");
  const at = parts.findIndex(isGlob);
  // Version 1 takes only the last part for a pattern.
  if (version === 1 && at >= 0 && at < parts.length - 1) return [];
  const fixed = parts.slice(0, at < 0 ? parts.length : at).join("/");
  const rest = at < 0 ? "" : parts.slice(at).join("/");
  for (const place of [repo, home]) {
    const rel = inHome
      ? place === home
        ? posix.normalize(fixed.slice(2) || ".")
        : null
      : place?.within(fixed || "/");
    if (place && typeof rel === "string" && !rel.startsWith(".."))
      return matching(place, posix.join(rel === "." ? "" : rel, rest));
  }
  return null;
}

async function matching(place: Place, pattern: string): Promise<{ place: Place; rel: string }[]> {
  if (!isGlob(pattern))
    return (await place.read(pattern)) === null ? [] : [{ place, rel: pattern }];
  const parts = pattern.split("/");
  const dir = parts.slice(0, parts.findIndex(isGlob)).join("/");
  // Not the whole home for the sake of one pattern.
  if (place.layer === "user" && dir === "") return [];
  const isMatch = pathMatcher([pattern]);
  return (await place.files(dir)).filter(isMatch).map((rel) => ({ place, rel }));
}
