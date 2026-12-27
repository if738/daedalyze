import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CONFIG_FILE,
  ConfigError,
  leavesRepo,
  parseConfig,
  parseFrontmatter,
  type RepoRef,
  readText,
  walk,
} from "@daedalyze/adapter-kit";
import { isSeq, parseDocument, stringify } from "yaml";
import { customSources, type EntityKind, isHomeRoot } from "./config.ts";
import { isTemplate, rootOf } from "./files.ts";

/**
 * Harnesses that no source of the config describes: where they are, and the
 * entry that describes one. The entry is worked out from the names of the
 * directories and files; people can refine it afterwards.
 */

/** Directories other tools own; their adapters, if any, read them. */
const KNOWN_DIRS = new Set([
  ".agents",
  ".claude",
  ".cline",
  ".clinerules",
  ".codex",
  ".continue",
  ".cursor",
  ".daedalyze",
  ".gemini",
  ".git",
  ".github",
  ".opencode",
  ".roo",
  ".vscode",
  ".windsurf",
]);

/** What the directories of a harness hold, by their usual names. */
const KIND_OF_DIR: Readonly<Record<string, EntityKind>> = {
  agents: "agent",
  commands: "command",
  instructions: "instruction",
  policies: "instruction",
  prompts: "command",
  rules: "instruction",
  skills: "skill",
};

/** Directories without a dot that are a harness when they hold such directories, at the root only. */
const PLAIN_DIRS = new Set(["ai", "agentic", "harness"]);

/** Files of tests and examples describe no harness of the repository. */
const SAMPLES = /^(?:fixtures?|testdata|tests?|__tests__|__fixtures__|examples?|samples?)$/i;
/** How deep a directory of its own harness is looked for: `apps/team/web/.ai`. */
const MAX_DEPTH = 3;

const MARKDOWN = /\.mdc?$/i;
const README = /(?:^|\/)readme\.mdc?$/i;
const SKILL_FILE = /(?:^|\/)SKILL\.md$/;

/** `dir` is `.` for directories such as `skills/` that lie at the root of the repository itself. */
export interface Undeclared {
  dir: string;
  /** Names of the directories in it that say so. */
  holds: string[];
  /** One of its files. */
  example: string;
}

/**
 * Directories such as `.ai/` with agents or skills that no source reads, in the
 * root and in the packages of a monorepo. A plain `ai/` counts in the root only:
 * deeper it is more likely the code of an application.
 */
export async function undeclared(
  repo: RepoRef,
  roots: readonly string[],
  read: ReadonlySet<string>,
): Promise<Undeclared[]> {
  /** The likely harness directory a path is in, with the part of the path below it. */
  const place = (path: string): { dir: string; below: string[] } | undefined => {
    const parts = path.split("/");
    const i = parts.findIndex(
      (name, n) => name.startsWith(".") || (n === 0 && PLAIN_DIRS.has(name)),
    );
    return i < 0 ? undefined : { dir: parts.slice(0, i + 1).join("/"), below: parts.slice(i + 1) };
  };
  const enter = (path: string): boolean => {
    const parts = path.split("/");
    const at = place(path);
    if (!at) return parts.length <= MAX_DEPTH && !SAMPLES.test(parts.at(-1) ?? "");
    if (KNOWN_DIRS.has(posix.basename(at.dir))) return false;
    return at.below[0] === undefined || Object.hasOwn(KIND_OF_DIR, at.below[0]);
  };
  const byDir = new Map<string, string[]>();
  const files = await walk(
    repo.root,
    "",
    (path) => MARKDOWN.test(path) && (place(path)?.below.length ?? 0) > 1,
    enter,
  );
  for (const file of files) {
    const dir = place(file)?.dir;
    if (dir) byDir.set(dir, [...(byDir.get(dir) ?? []), file]);
  }
  const found = [...byDir].flatMap(([dir, inDir]): Undeclared[] => {
    const inside = (path: string) => path === dir || path.startsWith(`${dir}/`);
    if (roots.some(inside) || [...read].some(inside)) return [];
    const holds = [...new Set(inDir.map((file) => place(file)?.below[0] ?? ""))];
    return [{ dir, holds, example: inDir[0] as string }];
  });
  const atRoot = (await rootFiles(repo)).filter((file) => !read.has(file));
  const [example] = atRoot;
  if (example && !roots.includes(""))
    found.push({
      dir: ".",
      holds: [...new Set(atRoot.map((file) => file.split("/")[0] as string))],
      example,
    });
  return found;
}

/**
 * Skills and agents right at the root of the repository. The names are common in
 * applications too, so the files have to say what they are: a `SKILL.md`, or
 * an agent with a description.
 */
async function rootFiles(repo: RepoRef): Promise<string[]> {
  const skills = await walk(repo.root, "skills", (path) => SKILL_FILE.test(path));
  const agents: string[] = [];
  for (const file of await walk(
    repo.root,
    "agents",
    (path) => MARKDOWN.test(path) && !README.test(path),
    () => false,
  )) {
    const { data } = parseFrontmatter((await readText(repo.root, file)) ?? "");
    if (typeof data?.description === "string") agents.push(file);
  }
  return [...agents, ...skills];
}

type Cannot = { cannot: string };
interface Spec {
  files: string[];
  exclude?: string[];
}
type Entities = Partial<Record<EntityKind, Spec>>;

/** Which files of a directory are what; `files` are relative to it. */
function entitiesOf(files: readonly string[]): Entities {
  const entities: Entities = {};
  const add = (kind: EntityKind, glob: string, exclude: readonly string[]) => {
    const spec = entities[kind] ?? { files: [] };
    entities[kind] = spec;
    spec.files.push(glob);
    const all = [...new Set([...(spec.exclude ?? []), ...exclude])];
    if (all.length > 0) spec.exclude = all;
  };
  const rest: string[] = [];
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const [first = "", ...below] = file.split("/");
    if (below.length === 0 || !Object.hasOwn(KIND_OF_DIR, first)) rest.push(file);
    else groups.set(first, [...(groups.get(first) ?? []), file]);
  }
  for (const [dir, all] of groups) {
    const kind = KIND_OF_DIR[dir] as EntityKind;
    const skills = kind === "skill" ? all.filter((file) => SKILL_FILE.test(file)) : [];
    if (skills.length > 0) add(kind, `${dir}/**/SKILL.md`, []);
    // Next to a SKILL.md are the files the skill refers to, not skills.
    const own = skills.length > 0 ? all.filter((file) => file.split("/").length === 2) : all;
    const named = own.filter((file) => !README.test(file));
    if (named.length === 0) continue;
    const deep = named.some((file) => file.split("/").length > 2);
    const readme = own.find((file) => README.test(file));
    const under = `${dir}/${deep ? "**/" : ""}`;
    add(kind, `${under}${patternOf(named)}`, readmes(readme, under));
  }
  const skills = rest.filter((file) => SKILL_FILE.test(file));
  if (skills.length > 0) add("skill", "**/SKILL.md", []);
  const documents = rest.filter((file) => !README.test(file) && !SKILL_FILE.test(file));
  if (documents.length > 0) {
    const readme = files.find((file) => README.test(file));
    add("document", `**/${patternOf(documents)}`, [
      ...(groups.has("skills") ? ["skills/**"] : []),
      ...readmes(readme, "**/"),
    ]);
  }
  return entities;
}

/** `*.md`, or with `.mdc` when there are such files. */
const patternOf = (files: readonly string[]): string => {
  const mdc = files.filter((file) => /\.mdc$/i.test(file)).length;
  return mdc === 0 ? "*.md" : mdc === files.length ? "*.mdc" : "*.{md,mdc}";
};

/** The pattern that leaves out READMEs, written as the one that is there. */
const readmes = (found: string | undefined, prefix: string): string[] =>
  found ? [`${prefix}${posix.basename(found)}`] : [];

/** An id of its own for a source: `.ai` → `ai`, `apps/web/.ai` → `apps-web-ai`. */
function idOf(dir: string, taken: ReadonlySet<string>): string {
  const plain = dir
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = plain || "own";
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** The path as it is written into the config, or why there can be no source. */
function rootFor(dir: string): string | Cannot {
  const path = dir.trim().replace(/\\/g, "/");
  if (path === "") return { cannot: "name a directory" };
  if (isHomeRoot(path))
    return {
      cannot: `${path} is in your home directory; write its entry into ${CONFIG_FILE} by hand`,
    };
  if (/^(?:\/|[a-z]:)/i.test(path)) return { cannot: "name it from the root of the repository" };
  return posix.normalize(path).replace(/\/$/, "") || ".";
}

/** The text of the entry, and what it says once it is read. */
interface Entry {
  data: { adapter: "custom"; id: string; root: string; entities: Entities };
  lines: string[];
}

function entryFor(id: string, root: string, entities: Entities): Entry {
  const list = (values: readonly string[]) =>
    `[${values.map((v) => JSON.stringify(v)).join(", ")}]`;
  return {
    data: { adapter: "custom", id, root, entities },
    lines: [
      "- adapter: custom",
      `  id: ${stringify(id).trimEnd()}`,
      `  root: ${stringify(root, { lineWidth: 0 }).trimEnd()}`,
      "  entities:",
      ...Object.entries(entities).flatMap(([kind, { files, exclude }]) => [
        `    ${kind}:`,
        `      files: ${list(files)}`,
        ...(exclude ? [`      exclude: ${list(exclude)}`] : []),
      ]),
    ],
  };
}

const HEAD = `# What Daedalyze reads besides the files of the vendors:
# https://github.com/naruhin/daedalyze/blob/main/docs/custom-harness.md
`;

/** The config with one more source; the rest of its text stays as it is. */
function withSource(text: string, { data, lines }: Entry): string | Cannot {
  const byHand = {
    cannot: `${CONFIG_FILE} is written in a way that cannot be added to; do it by hand`,
  };
  const block = (indent: string) => lines.map((line) => `${indent}${line}\n`).join("");
  const doc = parseDocument(text);
  if (doc.errors.length > 0) return { cannot: `${CONFIG_FILE} is not valid YAML` };
  const before = (doc.toJS() ?? {}) as { sources?: unknown };
  const list = doc.get("sources", true);
  let after: string;
  if (before.sources === undefined) {
    const kept = text === "" ? HEAD : text.endsWith("\n") ? text : `${text}\n`;
    after = `${kept}${text.trim() === "" ? "" : "\n"}sources:\n${block("  ")}`;
  } else if (isSeq(list) && !list.flow && list.range) {
    const [start, end] = list.range;
    const indent = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
    if (indent.trim() !== "") return byHand;
    const at = text[end - 1] === "\n" ? end : text.indexOf("\n", end) + 1 || text.length;
    const head = text.slice(0, at);
    after = `${head}${head.endsWith("\n") ? "" : "\n"}${block(indent)}${text.slice(at)}`;
  } else return byHand;

  const read = parseDocument(after);
  const sources = [...(Array.isArray(before.sources) ? before.sources : []), data];
  if (read.errors.length > 0 || !isDeepStrictEqual(read.toJS(), { ...before, sources }))
    return byHand;
  return after;
}

/**
 * The config with an entry for a directory. `text` is the config so far, `null`
 * without one; `taken` are ids that already mean somebody else.
 */
export async function describeDirectory(
  repo: RepoRef,
  text: string | null,
  dir: string,
  taken: readonly string[],
): Promise<string | Cannot> {
  const root = rootFor(dir);
  if (typeof root !== "string") return root;
  if (root === ".." || root.startsWith("../") || (await leavesRepo(repo.root, root)))
    return { cannot: `${root} is outside the repository` };

  let sources: ReturnType<typeof customSources>;
  try {
    sources = text === null ? [] : customSources(parseConfig(text));
  } catch (error) {
    if (error instanceof ConfigError) return { cannot: error.message };
    throw error;
  }
  const same = sources.find((source) => rootOf(source) === (root === "." ? "" : root));
  if (same) return { cannot: `source ${same.id} describes ${root} already` };

  const files =
    root === "."
      ? await rootFiles(repo)
      : (await walk(repo.root, root, (path) => MARKDOWN.test(path)))
          .map((file) => file.slice(root.length + 1))
          .filter((file) => !isTemplate(file));
  const entities = entitiesOf(files);
  if (Object.keys(entities).length === 0)
    return {
      cannot:
        root === "."
          ? "there are no skills or agents at the root of the repository"
          : `there are no Markdown files in ${root}/ that could be a harness`,
    };
  const ids = new Set([...taken, ...sources.map((source) => source.id)]);
  return withSource(text ?? "", entryFor(idOf(root, ids), root, entities));
}
