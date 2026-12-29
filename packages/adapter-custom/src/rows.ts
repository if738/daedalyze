import { posix } from "node:path";
import picomatch from "picomatch";
import { MARKDOWN, markdownPattern, SKILL_FILE, type Spec, type Specs } from "./analyse.ts";
import { ENTITY_KINDS, type EntityKind } from "./config.ts";
import type { Claimed } from "./files.ts";

/**
 * What was found, one line for each pattern, and the corrections of a person:
 * another kind for the files of a line, or none. The names of directories are a
 * guess, and Markdown in a directory of an unusual name can be anything.
 */

/** Kinds that a Markdown file can be. */
const TEXT_KINDS: readonly EntityKind[] = ["agent", "skill", "command", "instruction", "document"];
/** Documents are shown by directory, unless there are so many of them that nobody would read the list. */
const MAX_DIRS = 20;

/** The line -> the kind its files get, or `none` to leave them out. */
export type Corrections = Readonly<Record<string, string>>;
const LEFT_OUT = "none";

export interface Row {
  /** Names the line in the corrections. */
  id: string;
  /** The pattern, relative to the root of the source. */
  files: string;
  kind: EntityKind;
  /** Kinds it can be; the only one for files whose fields say it. */
  choices: readonly EntityKind[];
  /** Files that are read through the pattern. */
  count: number;
  /** One of them. */
  example: string;
}

/** A line with the files that are its own. */
export interface OwnRow extends Row {
  spec: Spec;
  rels: string[];
}

const keyOf = ({ files, format, entries }: Pick<Spec, "files" | "format" | "entries">): string =>
  JSON.stringify([files, format, entries]);

/** The spec that a claimed file was read with: the parser has a copy of it. */
export const specOf = (specs: Specs, { kind, spec }: Claimed): Spec | undefined =>
  specs.of(kind).find((own) => keyOf(own) === keyOf(spec));

/** `team/**` + `/*.md` by the directories directly below: `team/*.md`, `team/roles/**` + `/*.md`. */
function byDirectory(pattern: string, rels: readonly string[]): [string, string[]][] {
  const at = pattern.indexOf("**/");
  if (at < 0) return [[pattern, [...rels]]];
  const prefix = pattern.slice(0, at);
  const dirs = new Map<string, string[]>();
  for (const rel of rels) {
    const [first = "", ...rest] = rel.slice(prefix.length).split("/");
    const dir = rest.length > 0 ? first : "";
    dirs.set(dir, [...(dirs.get(dir) ?? []), rel]);
  }
  const odd = [...dirs.keys()].some((dir) => /[\\[\](){}!*?+@]/.test(dir));
  if (odd || dirs.size > MAX_DIRS) return [[pattern, [...rels]]];
  return [...dirs].map(([dir, own]) => [
    `${prefix}${dir === "" ? "" : `${dir}/**/`}${markdownPattern(own)}`,
    own,
  ]);
}

export function rowsOf(specs: Specs, claimed: readonly Claimed[]): OwnRow[] {
  const rows: OwnRow[] = [];
  for (const kind of ENTITY_KINDS)
    for (const spec of specs.of(kind)) {
      const free = new Set(
        claimed.filter((entry) => specOf(specs, entry) === spec).map(({ rel }) => rel),
      );
      for (const pattern of spec.files) {
        const fits = picomatch(pattern, { dot: true });
        const own = [...free].filter((rel) => fits(rel));
        for (const rel of own) free.delete(rel);
        if (own.length === 0) continue;
        const parts = kind === "document" ? byDirectory(pattern, own) : [[pattern, own] as const];
        for (const [files, rels] of parts)
          rows.push({
            id: `${kind}:${files}${spec.entries ? `#${spec.entries}` : ""}`,
            files,
            kind,
            choices: rels.every((rel) => MARKDOWN.test(rel)) ? TEXT_KINDS : [kind],
            count: rels.length,
            example: rels[0] as string,
            spec,
            rels: [...rels],
          });
      }
    }
  return rows;
}

/**
 * Gives the files of the corrected lines another kind. A file goes to the first
 * kind whose patterns match it, so patterns that would now take the files of
 * another line leave them out. `claim` reads the specs as the parser will.
 */
export function correct(
  specs: Specs,
  rows: readonly OwnRow[],
  corrections: Corrections,
  claim: () => readonly Claimed[],
): { cannot: string } | undefined {
  const changed: { kind: EntityKind | typeof LEFT_OUT; row: OwnRow }[] = [];
  for (const [id, wish] of Object.entries(corrections)) {
    const row = rows.find((r) => r.id === id);
    if (!row) return { cannot: `the files have changed: there is no line ${id} any more` };
    const kind = wish === LEFT_OUT ? wish : row.choices.find((choice) => choice === wish);
    if (!kind) return { cannot: `${row.files} cannot be read as ${wish}` };
    if (kind !== row.kind) changed.push({ kind, row });
  }
  if (changed.length === 0) return undefined;
  const wanted = new Map<string, { kind: EntityKind | typeof LEFT_OUT; files: string }>();
  for (const { kind, files, rels } of rows)
    for (const rel of rels) if (MARKDOWN.test(rel)) wanted.set(rel, { kind, files });
  /** What was left out before, such as READMEs and the files next to a skill, stays so. */
  const before = [...new Set(rows.flatMap(({ spec }) => spec.exclude ?? []))];
  for (const { kind, row } of changed) {
    specs.drop(row.spec, row.files);
    if (kind !== LEFT_OUT) specs.add(kind, { files: [row.files] });
    for (const rel of row.rels) if (MARKDOWN.test(rel)) wanted.set(rel, { kind, files: row.files });
  }
  // Leaving one pattern out can only take files away from a kind, so this ends.
  for (;;) {
    const wrong = claim().find(
      ({ rel, kind, spec }) =>
        MARKDOWN.test(rel) && spec.entries === undefined && wanted.get(rel)?.kind !== kind,
    );
    const spec = wrong && specOf(specs, wrong);
    if (!wrong || !spec) break;
    const { rel, kind } = wrong;
    const own = [...wanted].filter(([, want]) => want.kind === kind).map(([file]) => file);
    const owner = wanted.get(rel);
    const candidates = [
      ...(owner ? [owner.files] : []),
      ...before.filter((pattern) => picomatch(pattern, { dot: true })(rel)),
      ...(SKILL_FILE.test(rel)
        ? []
        : [`${posix.dirname(rel)}/${posix.extname(rel) === ".mdc" ? "*.mdc" : "*.md"}`]),
    ];
    const fair = candidates.find((pattern) => {
      const fits = picomatch(pattern, { dot: true });
      return fits(rel) && !own.some((file) => fits(file));
    });
    spec.exclude = [...(spec.exclude ?? []), fair ?? rel];
  }
  // A pattern whose files are all somebody else's now would be reported as one that finds nothing.
  const used = rowsOf(specs, claim());
  for (const kind of ENTITY_KINDS)
    for (const spec of specs.of(kind))
      for (const pattern of spec.files) {
        const fits = picomatch(pattern, { dot: true });
        if (!used.some((row) => row.spec === spec && row.rels.some((rel) => fits(rel))))
          specs.drop(spec, pattern);
      }
  return undefined;
}
