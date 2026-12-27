import { isDeepStrictEqual } from "node:util";
import {
  asString,
  editFrontmatter,
  globList,
  type MetadataChange,
  type TextEdit,
} from "@daedalyze/adapter-kit";
import { headerOf } from "./common.ts";

/**
 * Edits of a header that Cursor reads line by line. `globs: **\/*.ts` is what the
 * documentation shows and no valid YAML, so the editor of the kit refuses such a
 * header. Here only the lines of one key change, and the result is read again:
 * when anything else would read differently, nothing is written.
 */

const FENCED = /^---\n((?:[\s\S]*?\n)?)---[ \t]*(?=\n|$)/;
/** What belongs to the key above it: a list, a longer text. */
const CONTINUES = /^(?:[ \t]+\S|-(?:\s|$))/;

type Value = string | boolean | null;

/** Order of the keys of a rule, as the documentation has it. */
const ORDER = ["name", "description", "globs", "alwaysApply"];

const isWanted = (key: string, now: unknown, value: Value): boolean => {
  if (value === null) return now === undefined;
  if (typeof value === "boolean") return now === value;
  return key === "globs"
    ? isDeepStrictEqual(globList(now), globList(value))
    : asString(now)?.trim() === value;
};

/** How a value may stand after its key. */
function forms(value: string | boolean): string[] {
  if (typeof value === "boolean") return [String(value)];
  return [
    value,
    ...(/["\\]/.test(value) ? [] : [`"${value}"`]),
    ...(value.includes("'") ? [] : [`'${value}'`]),
  ];
}

/** Sets or deletes one key; `null` deletes it. A header without keys stays: without one a rule does not load. */
export function editHeader(text: string, key: string, value: Value): TextEdit {
  if (text.startsWith("\uFEFF")) return { cannot: "its file starts with a byte order mark" };
  const before = headerOf(text);
  if (isWanted(key, before.data[key], value)) return text;
  if (typeof value === "string" && /[\r\n]/.test(value))
    return { cannot: `${key} has a line break, and Cursor reads this header line by line` };

  const fenced = FENCED.exec(text);
  if (before.present !== (fenced !== null)) return { cannot: "its header cannot be read" };
  const lines = (fenced?.[1] ?? "").split("\n").slice(0, -1);
  const isKey = (name: string) => (line: string) =>
    line.startsWith(name) && /^[ \t]*:/.test(line.slice(name.length));
  let at = lines.findIndex(isKey(key));
  let count = 0;
  if (at >= 0) {
    if (lines.findLastIndex(isKey(key)) !== at) return { cannot: `${key} is there twice` };
    count = 1;
    while (CONTINUES.test(lines[at + count] ?? "")) count++;
    // In a description that Cursor reads by lines a `#` is a character like any other.
    const plain = key === "description" && before.broken;
    if (!plain && lines.slice(at, at + count).some((line) => /\s#/.test(line)))
      return { cannot: `${key} has a comment inside` };
  } else {
    const later = ORDER.slice(ORDER.indexOf(key) + 1);
    at = ORDER.includes(key) ? lines.findIndex((l) => later.some((name) => isKey(name)(l))) : -1;
    if (at < 0) at = lines.length;
  }

  const { [key]: _old, ...others } = before.data;
  const rest = fenced ? text.slice(fenced[0].length) : `\n${text}`;
  const written = (line: string[]): string => {
    const all = [...lines.slice(0, at), ...line, ...lines.slice(at + count)];
    return `---\n${all.map((l) => `${l}\n`).join("")}---${rest}`;
  };
  const isRight = (after: string): boolean => {
    const read = headerOf(after);
    const { [key]: now, ...kept } = read.data;
    return (
      read.present &&
      read.body === before.body &&
      isWanted(key, now, value) &&
      isDeepStrictEqual(kept, others)
    );
  };
  const right = (value === null ? [[]] : forms(value).map((form) => [`${key}: ${form}`]))
    .map(written)
    .filter(isRight);
  // Patterns stand there as in the documentation; a text so that a reader of YAML takes it too.
  const best = key === "globs" ? undefined : right.find((after) => !headerOf(after).broken);
  return (
    best ??
    right[0] ?? { cannot: `${key} cannot be changed without touching the rest of the header` }
  );
}

/** For files that others read as YAML too: as YAML while it is valid, by lines where it is not. */
export function editShared(text: string, change: MetadataChange): TextEdit {
  const { key, value } = change;
  const header = headerOf(text);
  // The editor of the kit takes the fences away with the last key.
  const isLast = value === null && Object.keys(header.data).every((name) => name === key);
  if (!header.broken && !isLast) return editFrontmatter(text, change);
  return editHeader(
    text,
    key,
    value === null || typeof value === "string" ? value : value.join(", "),
  );
}
