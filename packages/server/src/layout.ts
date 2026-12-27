/**
 * Where people put the nodes of the Structure graph: `.daedalyze/layout.json`,
 * a file of the repository, so that a team sees one picture. It says nothing
 * to any vendor. It names only components of the repository, never those of
 * the home directory of whoever saves it.
 */
import { posix } from "node:path";
import { isOutsideRepo, readText, writeChanges } from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";
import { z } from "zod";
import type { Harness } from "./host.ts";
import type { LayoutParams, LayoutSaved, NodePlace } from "./protocol.ts";

export const LAYOUT_FILE = ".daedalyze/layout.json";

/** Far more than fits a screen; a number beyond it is a mistake. */
const FAR = 1_000_000;
const Coordinate = z.number().min(-FAR).max(FAR);
export const LayoutKey = z
  .string()
  .max(1_000)
  .regex(/^[agn]:./);
export const Place = z.strictObject({ x: Coordinate, y: Coordinate });

const LayoutFile = z.object({
  version: z.literal(1),
  nodes: z.record(LayoutKey, z.tuple([Coordinate, Coordinate])),
});

export class LayoutError extends Error {}

interface Read {
  /** The text of the file; null without one. */
  text: string | null;
  places: Map<string, NodePlace>;
  /** Why the file is not understood; then `places` is empty. */
  problem?: string;
}

export async function readLayout(root: string): Promise<Read> {
  const text = await readText(root, LAYOUT_FILE);
  if (text === null) return { text, places: new Map() };
  try {
    const { nodes } = LayoutFile.parse(JSON.parse(text));
    return {
      text,
      places: new Map(Object.entries(nodes).map(([key, [x, y]]) => [key, { x, y }])),
    };
  } catch {
    return {
      text,
      places: new Map(),
      problem: `${LAYOUT_FILE} is not understood: a merge may have left marks in it, or a newer version wrote it`,
    };
  }
}

/** One node in a line, in the order of the keys: moving a node changes one line. */
export function layoutText(places: ReadonlyMap<string, NodePlace>): string {
  const lines = [...places]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, { x, y }]) => `    ${JSON.stringify(key)}: [${x}, ${y}]`);
  return `{\n  "version": 1,\n  "nodes": {\n${lines.join(",\n")}\n  }\n}\n`;
}

/** Tells the keys of the graph that stand for something the files of the repository hold. */
function ownKeys(harness: Harness): (key: string) => boolean {
  const own = harness.ir.nodes.filter(
    (n: IRNode) => (n.layer === "project" || n.layer === "plugin") && !isOutsideRepo(n.source.file),
  );
  const ids = new Set(own.map((n) => `n:${n.id}`));
  const agents = new Set(
    own.filter((n) => n.kind === "agent").map((n) => `a:${n.vendor}:agent:${n.name}`),
  );
  const vendors = new Set(harness.ir.vendors);
  const folders = new Map<string, Set<string>>();
  for (const n of own) {
    const key = `${n.vendor}/${n.kind}`;
    const dirs = folders.get(key) ?? new Set();
    dirs.add(`/${posix.dirname(n.source.file)}/`);
    folders.set(key, dirs);
  }
  return (key) => {
    if (key.startsWith("n:")) return ids.has(key);
    if (key.startsWith("a:"))
      return agents.has(key) || [...vendors].some((v) => key === `a:${v}:main`);
    const [vendor = "", kind, ...path] = key.slice(2).split("/");
    if (kind === undefined) return vendors.has(vendor);
    const dirs = folders.get(`${vendor}/${kind}`);
    // The group of the main agents has no file of its own.
    if (path.length === 0) return dirs !== undefined || (kind === "agent" && vendors.has(vendor));
    const inside = `/${path.join("/")}/`;
    return [...(dirs ?? [])].some((dir) => dir.includes(inside));
  };
}

/** Takes the moves over into the file, and drops what the repository no longer has. */
export async function saveLayout(harness: Harness, { nodes }: LayoutParams): Promise<LayoutSaved> {
  const { root } = harness.repo;
  const { text, places, problem } = await readLayout(root);
  if (problem) throw new LayoutError(`${problem}. Repair or delete it first`);
  const isOwn = ownKeys(harness);
  const skipped: string[] = [];
  for (const [key, place] of Object.entries(nodes)) {
    if (place === null) places.delete(key);
    else if (isOwn(key)) places.set(key, { x: Math.round(place.x), y: Math.round(place.y) });
    else skipped.push(key);
  }
  for (const key of places.keys()) if (!isOwn(key)) places.delete(key);
  const after = places.size > 0 ? layoutText(places) : null;
  // Without a place the file has no use.
  if (after !== text)
    await writeChanges(root, [{ file: LAYOUT_FILE, target: LAYOUT_FILE, before: text, after }]);
  return { layout: Object.fromEntries(places), skipped };
}
