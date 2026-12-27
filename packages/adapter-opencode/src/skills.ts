import { posix } from "node:path";
import {
  asString,
  type Base,
  countLines,
  isOutsideRepo,
  isRecord,
  type Json,
  join,
  linkTarget,
  makeUnique,
  markNotLoaded,
  nodeId,
  type OnUnread,
  overrideChain,
  type Place,
  placeOfDir,
  rangeOfJson,
  type SourceDiagnostic,
} from "@daedalyze/adapter-kit";
import type { Edge, SkillNode } from "@daedalyze/ir";
import { headerOf, isOptional, VENDOR, type Version } from "./common.ts";
import { type Doc, isUrl } from "./config.ts";

/**
 * Skills as OpenCode finds them (code of 2.6.7 and 1.19.6, compared with both,
 * see `test/reality`): below `skills/` of `.claude` and `.agents` in the home
 * and from the launch directory up, below `skill/` and `skills/` of the config
 * directories, and in the directories `skills` of the config names.
 * - Version 2: a skill is called by its directory, `name` is only shown. A
 *   Markdown file right in the directory of skills is one too. Of one name the
 *   last place in this order wins. It is listed when it has a description and
 *   the model may start it.
 * - Version 1: a skill is called by its `name` and does not load without one.
 *   All files are read at once, so of one name any may win, a different one
 *   with every start.
 * - Those below the launch directory are never found, and an address is not
 *   opened here.
 */
export const SHARED_DIRS = [".claude/skills", ".agents/skills"] as const;
export const SKILL_DIRS = ["skill", "skills"] as const;
const MAX_DEPTH = 6;
const NOT_SEARCHED = /^(?:\..*|node_modules|venv|__pycache__)$/;

/** Directories of skills, the weakest first. */
export function skillBases(
  { repo, home }: { repo: Place | null; home: Place | null },
  up: readonly Base[],
  dirs: readonly Base[],
  docs: readonly Doc[],
  launch: string,
  version: Version,
): { bases: Base[]; diagnostics: SourceDiagnostic[] } {
  const diagnostics: SourceDiagnostic[] = [];
  const bases: Base[] = [];
  const add = (base: Base) => {
    if (!bases.some((b) => b.place === base.place && b.dir === base.dir)) bases.push(base);
  };
  for (const name of SHARED_DIRS) {
    if (home) add({ place: home, dir: name });
    for (const { place, dir } of up.toReversed()) add({ place, dir: join(dir, name) });
  }
  for (const { place, dir } of dirs)
    for (const name of SKILL_DIRS) add({ place, dir: join(dir, name) });
  const named = docs.flatMap(({ data, source }) => {
    const paths = isRecord(data.skills) ? data.skills.paths : data.skills;
    return Array.isArray(paths) ? [{ data, source, paths }] : [];
  });
  // In version 1 the list of the strongest file replaces the others.
  for (const { data, source, paths } of version === 1 ? named.slice(-1) : named) {
    if (!repo) continue;
    for (const [i, path] of paths.entries()) {
      if (typeof path !== "string" || isUrl(path)) continue;
      // Relative to the launch directory, wherever the config is.
      const base = placeOfDir(path, { place: repo, dir: launch }, repo, home);
      if (base) add(base);
      else if (path.startsWith("~/"))
        diagnostics.push({
          code: "home-not-read",
          vendor: VENDOR,
          message: `skills of ${source.file}: ${path} is in the home directory, which is not read`,
          recommendation: "Add --user to count them.",
          source: {
            file: source.file,
            range: rangeOfJson(source.text, [
              "skills",
              ...(isRecord(data.skills) ? ["paths"] : []),
              i,
            ]),
          },
        });
    }
  }
  return { bases, diagnostics };
}

async function skillFiles(
  { place, dir: base }: Base,
  version: Version,
  onUnread: OnUnread,
): Promise<string[]> {
  const files: string[] = [];
  const visit = async (dir: string, depth: number): Promise<void> => {
    const entries: { name: string; isDirectory: boolean }[] = [];
    for (const entry of await place.list(dir)) {
      if (NOT_SEARCHED.test(entry.name)) continue;
      const target = entry.isDirectory ? null : await linkTarget(place.root, join(dir, entry.name));
      if (typeof target !== "string")
        entries.push({ ...entry, isDirectory: entry.isDirectory || target?.isDirectory === true });
      else if (place.layer === "project") onUnread(join(dir, entry.name), target);
    }
    const isSkill = entries.some((e) => !e.isDirectory && e.name === "SKILL.md");
    if (isSkill) files.push(join(dir, "SKILL.md"));
    if (isSkill && version === 2) return;
    if (depth === 0 && version === 2)
      for (const { name, isDirectory } of entries)
        if (!isDirectory && name.endsWith(".md")) files.push(join(dir, name));
    // Version 1 has no limit; one stands here against links that lead back.
    if (depth < (version === 2 ? MAX_DEPTH : 16))
      for (const { name, isDirectory } of entries)
        if (isDirectory) await visit(join(dir, name), depth + 1);
  };
  await visit(base, 0);
  return files;
}

/** Why the model does not see a skill or an agent in its list, in `ext.notListed`. */
export type NotListed = "no-description" | "by-user-only" | "primary" | "hidden";

const booleanOf = (value: unknown): boolean | undefined => {
  const text = String(value).trim().toLowerCase();
  if (["true", "yes", "on", "1"].includes(text)) return true;
  return ["false", "no", "off", "0"].includes(text) ? false : undefined;
};

function notListed(data: Json, version: Version): NotListed | null {
  if (typeof data.description !== "string") return "no-description";
  if (version === 1) return null;
  const metadata = isRecord(data.metadata) ? data.metadata : {};
  const starts =
    booleanOf(metadata["opencode/autoinvoke"]) ??
    booleanOf(data["disable-model-invocation"]) !== true;
  return starts ? null : "by-user-only";
}

export async function skillsOf(
  bases: readonly Base[],
  version: Version,
  onUnread: OnUnread,
): Promise<{ nodes: SkillNode[]; edges: Edge[]; diagnostics: SourceDiagnostic[] }> {
  const nodes: SkillNode[] = [];
  const byName = new Map<string, SkillNode[]>();
  const seen = new Set<string>();
  for (const base of bases) {
    const { place, dir } = base;
    for (const rel of await skillFiles(base, version, onUnread)) {
      const file = place.show(rel);
      const text = seen.has(file) ? null : await place.read(rel);
      if (text === null) continue;
      seen.add(file);
      const { data, present, broken } = headerOf(text);
      const isFlat = posix.dirname(rel) === dir && !rel.endsWith("/SKILL.md");
      // A README next to the skills.
      if (isFlat && !present) continue;
      const byPlace = isFlat
        ? posix.basename(rel, ".md")
        : posix.basename(posix.dirname(rel)) || rel;
      const name = version === 1 ? (asString(data.name) ?? byPlace) : byPlace;
      const description = asString(data.description);
      const hidden = notListed(data, version);
      const node: SkillNode = {
        id: nodeId(VENDOR, "skill", place.layer, name),
        kind: "skill",
        name,
        vendor: VENDOR,
        layer: place.layer,
        source: { file, range: [1, countLines(text)] },
        load: "on-invoke",
        raw: data,
        ...(description ? { description } : {}),
        ...(hidden ? { ext: { notListed: hidden } } : {}),
      };
      nodes.push(node);
      if (
        broken ||
        !isOptional(data, "description", "string") ||
        (version === 1 ? typeof data.name !== "string" : !isOptional(data, "name", "string"))
      )
        markNotLoaded(node, "no-metadata");
      else byName.set(name, [...(byName.get(name) ?? []), node]);
    }
  }
  // The strongest first, so that it keeps the plain id.
  makeUnique(nodes.toReversed());
  const diagnostics: SourceDiagnostic[] = [];
  const edges = [...byName.values()].flatMap((group) => {
    const chain = overrideChain(group.toReversed());
    const winner = group.at(-1);
    if (version === 1 && winner && group.length > 1) {
      for (const node of group) node.ext = { ...node.ext, winner: "random" };
      if (group.some((node) => !isOutsideRepo(node.source.file)))
        diagnostics.push({
          code: "invalid-metadata",
          level: "warn",
          vendor: VENDOR,
          nodeId: winner.id,
          message: `${group.length} skills are called ${winner.name}, and OpenCode 1 loads any of them, a different one from start to start: ${group.map((n) => n.source.file).join(", ")}`,
          recommendation: "Keep one of them, or give them different names.",
          source: winner.source,
        });
    }
    return chain;
  });
  return { nodes, edges, diagnostics };
}
