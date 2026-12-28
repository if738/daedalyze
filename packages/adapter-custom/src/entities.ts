import { posix } from "node:path";
import { asString, countLines, parseFrontmatter } from "@daedalyze/adapter-kit";
import type { EntityKind, EntitySpec, LiftedField } from "./config.ts";
import { type DataPath, dataOf, fieldAt, isRecord, type LineRange, yamlData } from "./data.ts";
import type { Claimed } from "./files.ts";

/** One component as it is written: a whole file, or an entry of a list or map in it. */
export interface Entity {
  entry: Claimed;
  data: Record<string, unknown>;
  /** Name given by its place: the key of a map, the event of a hook. Absent for a whole file. */
  place?: string;
  /** The event a hook is listed under. */
  event?: string;
  matcher?: string;
  range: LineRange;
  /** False when the format has no positions, so `range` is the whole file. */
  precise: boolean;
  /** Prose of a Markdown file. */
  body: string;
  bodyStartLine: number;
  /** Lines of a value inside `data`. */
  locate(path: DataPath): LineRange | null;
}

export interface EntityProblem {
  code: "invalid-metadata" | "nothing-matched";
  reason: string;
  line: number;
  /** What to do about it, when that is not the usual. */
  recommendation?: string;
}

/** Where hooks and MCP servers are listed unless the config says otherwise. */
const DEFAULT_ENTRIES: Partial<Record<EntityKind, string>> = {
  hook: "hooks",
  mcpServer: "mcpServers",
};
/** The field that lists the entities of a file; undefined when the file is one entity. */
export const entriesOf = (kind: EntityKind, spec: EntitySpec): string | undefined =>
  spec.entries === false ? undefined : (spec.entries ?? DEFAULT_ENTRIES[kind]);

/** The value of an IR field, under the name the config maps it to. */
export const lifted = (entity: Pick<Entity, "entry" | "data">, field: LiftedField): unknown =>
  fieldAt(entity.data, entity.entry.spec.fields[field] ?? field)?.value;

/**
 * Instructions and documents in a data format are taken as opaque files, unless
 * the config says what to read from them.
 */
function readsData({ kind, spec }: Claimed): boolean {
  if (kind !== "instruction" && kind !== "document") return true;
  return (
    spec.format !== undefined ||
    entriesOf(kind, spec) !== undefined ||
    spec.rules !== undefined ||
    Object.keys(spec.fields).length + Object.keys(spec.edges).length > 0
  );
}

/** Hooks and MCP servers are nothing but fields, and so are the entries of a list. */
const needsData = ({ kind, spec }: Claimed): boolean =>
  kind === "hook" || kind === "mcpServer" || entriesOf(kind, spec) !== undefined;

/** The components a claimed file holds, and what of it could not be read. */
export function readEntities(
  entry: Claimed,
  raw: string,
): { entities: Entity[]; problems: EntityProblem[] } {
  // Some editors save a byte order mark, which would hide the frontmatter fence.
  const text = raw.replace(/^\uFEFF/, "");
  const whole: LineRange = [1, countLines(text)];
  const file = readsData(entry) ? dataOf(entry.file, text, entry.spec.format) : null;
  const matter = file ? null : parseFrontmatter(text);
  if (
    matter?.bodyStartLine === 1 &&
    needsData(entry) &&
    !/\.(?:mdc?|markdown)$/i.test(entry.file)
  ) {
    const extension = posix.extname(entry.file);
    const reason = `${extension ? `the extension ${extension}` : "a name without an extension"} does not say how to read it`;
    const recommendation =
      "Set `format` to `yaml`, `json` or `toml` if it is one of them, or narrow the glob.";
    return {
      entities: [],
      problems: [{ code: "nothing-matched", reason, recommendation, line: 1 }],
    };
  }
  // The YAML text of a frontmatter starts on line 2, after the opening fence.
  const data = file ?? yamlData(matter?.yaml ?? "", 2);
  const problems: EntityProblem[] = [];
  const problem = (code: EntityProblem["code"], reason: string, line = 1) =>
    problems.push({ code, reason, line });
  if (data.problem) problem("invalid-metadata", data.problem.reason, data.problem.line);

  const base = {
    entry,
    range: whole,
    precise: true,
    body: matter?.body ?? "",
    bodyStartLine: matter?.bodyStartLine ?? 1,
  };
  const where = entriesOf(entry.kind, entry.spec);
  if (where === undefined) {
    if (data.value !== undefined && data.value !== null && !isRecord(data.value)) {
      problem("invalid-metadata", "it is not a list of `field: value` pairs", file ? 1 : 2);
    }
    const fields = isRecord(data.value) ? data.value : {};
    const entity: Entity = { ...base, data: fields, locate: data.rangeOf };
    if (entry.kind === "hook") {
      entity.event = asString(lifted(entity, "event")) ?? "unknown";
      const matcher = asString(lifted(entity, "matcher"));
      if (matcher !== undefined) entity.matcher = matcher;
    }
    return { entities: [entity], problems };
  }

  if (data.problem) return { entities: [], problems };
  const list = where === "." ? { path: [], value: data.value } : fieldAt(data.value, where);
  if (!list || typeof list.value !== "object" || list.value === null) {
    problem("nothing-matched", `it has no list or map under \`${where}\``);
    return { entities: [], problems };
  }

  const items = entry.kind === "hook" ? hookItems(entry, list.value) : plainItems(list.value);
  const entities = items.flatMap((item): Entity[] => {
    const path = [...list.path, ...item.path];
    const range = data.rangeOf(path);
    if (!isRecord(item.value)) {
      const reason = `the entry ${item.path.join(".")} is not a set of fields and is skipped`;
      problem("invalid-metadata", reason, range?.[0]);
      return [];
    }
    return [
      {
        ...base,
        body: "",
        data: item.value,
        place: item.place,
        ...(item.event === undefined ? {} : { event: item.event }),
        ...(item.matcher === undefined ? {} : { matcher: item.matcher }),
        range: range ?? whole,
        precise: range !== null,
        locate: (inner) => data.rangeOf([...path, ...inner]),
      },
    ];
  });
  return { entities, problems };
}

interface Item {
  path: DataPath;
  value: unknown;
  place: string;
  event?: string;
  matcher?: string;
}

function plainItems(list: object): Item[] {
  return Array.isArray(list)
    ? list.map((value, i) => ({ path: [i], value, place: `${i + 1}` }))
    : Object.entries(list).map(([key, value]) => ({ path: [key], value, place: key }));
}

/**
 * Hooks are a list with the event in each entry, or a map `event -> entries`. An
 * entry is a command, a set of fields, or a group `{ matcher, hooks: [...] }`.
 */
function hookItems(entry: Claimed, list: object): Item[] {
  const named = (value: unknown, field: LiftedField): string | undefined =>
    asString(fieldAt(value, entry.spec.fields[field] ?? field)?.value);
  const commandField = entry.spec.fields.command ?? "command";
  const hook = (value: unknown, path: DataPath, event: string, at: string, group?: unknown) => {
    const fields = typeof value === "string" ? { [commandField]: value } : value;
    const matcher = named(fields, "matcher") ?? named(group, "matcher");
    return {
      path,
      value: fields,
      event,
      ...(matcher === undefined ? {} : { matcher }),
      place: `${event}:${matcher ?? "*"}:${at}`,
    };
  };
  if (Array.isArray(list)) {
    return list.map((value, i) => hook(value, [i], named(value, "event") ?? "unknown", `${i}`));
  }
  return Object.entries(list).flatMap(([event, groups]) => {
    const many = Array.isArray(groups);
    return (many ? groups : [groups]).flatMap((group: unknown, g: number) => {
      const path = many ? [event, g] : [event];
      return isRecord(group) && Array.isArray(group.hooks)
        ? group.hooks.map((value, h) =>
            hook(value, [...path, "hooks", h], event, `${g}.${h}`, group),
          )
        : [hook(group, path, event, `${g}`)];
    });
  });
}

/** A skill kept as `<name>/SKILL.md` is known by its directory. */
export const skillDir = (entry: Claimed): string | undefined => {
  const dir = posix.dirname(entry.file);
  return entry.kind === "skill" && /^skill\.md$/i.test(posix.basename(entry.file)) && dir !== "."
    ? dir
    : undefined;
};

const defaultName = (entry: Claimed): string => {
  const dir = skillDir(entry);
  return dir ? posix.basename(dir) : posix.basename(entry.rel, posix.extname(entry.rel));
};

/** The name written in the entity, or the one its place gives. */
export function nameOf(entity: Entity): string {
  const written = asString(lifted(entity, "name"));
  if (written) return written;
  if (entity.place === undefined) return defaultName(entity.entry);
  return asString(entity.data.id) ?? entity.place;
}
