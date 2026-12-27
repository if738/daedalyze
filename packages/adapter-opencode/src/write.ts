import { posix } from "node:path";
import {
  type CreateFile,
  type EditField,
  type EditValue,
  editFrontmatter,
  type FieldPlace,
  type HarnessAdapter,
  isPlainName,
  isRecord,
  isSkillName,
  type Json,
  jsonOf,
  type MetadataChange,
  markdownComponent,
  patchEdits,
  type Removal,
  type RepoRef,
  readConfig,
  readText,
  setInJson,
  type TextEdit,
  type TextPlace,
} from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { KEYS as AGENT_KEYS } from "./agents.ts";
import { KEYS as COMMAND_KEYS } from "./commands.ts";
import { VENDOR, type Version, versionOf } from "./common.ts";
import { toolsIn } from "./permissions.ts";
import { add } from "./runs.ts";
import { inDoc } from "./servers.ts";

type Cannot = { cannot: string };

const CONFIG = /\.jsonc?$/;
/** Directories of skills; a SKILL.md right in one has no directory of its own. */
const SKILL_ROOT = /(?:^|\/)skills?$/;

/** Where the components of config files are in them, by id. */
type Places = ReadonlyMap<string, string[]>;

async function placesOf(ir: HarnessIR, repo: RepoRef, version: Version): Promise<Places> {
  const files = new Map<string, Json | null>();
  const places = new Map<string, string[]>();
  for (const { id, kind, name, vendor, layer, source } of ir.nodes) {
    if (vendor !== VENDOR || layer !== "project" || !CONFIG.test(source.file)) continue;
    if (!files.has(source.file))
      files.set(source.file, jsonOf((await readText(repo.root, source.file)) ?? ""));
    const data = files.get(source.file);
    if (!data) continue;
    if (kind === "mcpServer") {
      const path = inDoc(data, version).get(name)?.path;
      if (path) places.set(id, path);
    } else if (kind === "agent" || kind === "command") {
      const keys = (kind === "agent" ? AGENT_KEYS : COMMAND_KEYS)[version];
      const key = keys.findLast((k) => {
        const table = data[k];
        return isRecord(table) && isRecord(table[name]);
      });
      if (key) places.set(id, [key, name]);
    }
  }
  return places;
}

const inJson =
  (path: readonly string[]) =>
  (text: string, { value }: MetadataChange): TextEdit =>
    setInJson(text, path, value);

/** What taking a component out means in the files of OpenCode. */
function removal(node: IRNode, places: Places): Removal | Cannot {
  const { kind, source } = node;
  const json = places.get(node.id);
  switch (kind) {
    case "instruction":
      return source.file.endsWith(".md")
        ? "file"
        : { cannot: "it is no Markdown file; take it out of instructions of the config" };
    case "rule":
      return "lines";
    case "skill":
      return posix.basename(source.file) === "SKILL.md" &&
        !SKILL_ROOT.test(posix.dirname(source.file))
        ? "dir"
        : "file";
    case "agent":
    case "command":
    case "mcpServer":
      if (json) return { json };
      return CONFIG.test(source.file) ? { cannot: "its place in the file is not known" } : "file";
    case "hook":
      return { cannot: "it is code of a plugin; change the plugin" };
    default:
      return { cannot: `removing a ${kind} is not supported yet` };
  }
}

function text(node: IRNode, places: Places): TextPlace | Cannot {
  const { kind, source, ext } = node;
  if (kind === "rule") return "lines";
  if (kind === "instruction")
    return source.file.endsWith(".md") ? "body" : { cannot: "it is no Markdown file" };
  if (kind !== "skill" && kind !== "agent" && kind !== "command")
    return { cannot: `a ${kind} has no text` };
  if (typeof ext?.textFile === "string" && ext.textFile !== source.file)
    return { cannot: `its text is in ${ext.textFile}; change it there` };
  if (!CONFIG.test(source.file)) return "body";
  const at = Array.isArray(ext?.textAt) ? ext.textAt.map(String) : undefined;
  const own = places.get(node.id);
  const path = at ?? (own && [...own, kind === "agent" ? "prompt" : "template"]);
  return path
    ? { key: path.at(-1) ?? "", edit: inJson(path) }
    : { cannot: "its place in the file is not known" };
}

/** The tools an agent may use, as rules: all others are denied. Both versions read this form. */
const onlyTools = (tools: readonly string[]) =>
  Object.fromEntries([["*", "deny"], ...tools.map((tool) => [tool, "allow"])]);

const RULES = ["permission", "permissions", "tools"];
/** With one of these in its header version 2 no longer looks at `permission`. */
const NATIVE = ["permissions", "request", "system", "disabled"];

function field(
  node: Pick<IRNode, "id" | "kind" | "source" | "raw">,
  name: EditField,
  value: EditValue | null,
  places: Places,
): FieldPlace | Cannot {
  const { kind, source, raw } = node;
  const header = isRecord(raw) ? raw : {};
  const own = places.get(node.id);
  if (CONFIG.test(source.file) && !own) return { cannot: "its place in the file is not known" };
  const at = (key: string, more: Partial<FieldPlace> = {}): FieldPlace => ({
    key,
    edit: own ? inJson([...own, key]) : editFrontmatter,
    ...more,
  });
  switch (name) {
    case "description":
      if (
        value === null &&
        kind === "skill" &&
        posix.basename(source.file) !== "SKILL.md" &&
        Object.keys(header).length === 1
      )
        return { cannot: "a skill in a file of its own is none without a header" };
      return kind === "agent" || kind === "skill" || kind === "command"
        ? at("description")
        : { cannot: `a ${kind} has no description` };
    case "model":
      if (kind !== "agent") return { cannot: "only agents have a model" };
      if (typeof value === "string" && !/^[^/\s]+\/\S+$/.test(value))
        return { cannot: "OpenCode names a model with its provider: anthropic/claude-opus-5-6" };
      return at("model");
    case "tools": {
      if (kind !== "agent") return { cannot: "only agents have a list of tools" };
      const rules = RULES.filter((key) => header[key] !== undefined);
      if (rules.length === 0 && value === null) return at("permission", { value: null });
      const [key = "permission"] = rules;
      if (key !== "permission" || rules.length > 1 || (rules.length === 1 && !toolsIn(header)))
        return {
          cannot: `it has rules of its own under ${rules.join(" and ")}; change them in the file`,
        };
      if (NATIVE.some((k) => header[k] !== undefined))
        return { cannot: "it is written in the form of version 2; add permissions to the file" };
      return at(key, { value: value === null ? null : onlyTools(value as readonly string[]) });
    }
    case "paths":
      return {
        cannot: "OpenCode cannot limit it to paths; put it into the AGENTS.md of a directory",
      };
  }
}

/** Order of the keys in a new file. */
const FIELDS = ["description", "model", "tools", "paths"] as const;

function create(op: CreateFile): { file: string; text: TextEdit } | Cannot {
  const { kind, name, layer, text, fields = {} } = op;
  if (layer === "local") return { cannot: "OpenCode has no local layer for it" };
  let file = name;
  const metadata: MetadataChange[] = [];
  if (kind === "instruction") {
    // As in the IR, the name of an instruction is its path.
    if (posix.basename(name) !== "AGENTS.md")
      return { cannot: "OpenCode reads AGENTS.md of a directory; name it by such a path" };
  } else {
    if (kind === "skill" ? !isSkillName(name) : !isPlainName(name))
      return { cannot: "the name must be a word of letters, digits and hyphens" };
    if (kind !== "command" && !fields.description)
      return { cannot: "it needs a description, by which it is chosen" };
    // Version 1 does not load a skill without it.
    if (kind === "skill") metadata.push({ key: "name", value: name });
    file = kind === "skill" ? `.opencode/skills/${name}/SKILL.md` : `.opencode/${kind}s/${name}.md`;
  }
  const node = { id: "", kind, source: { file, range: [1, 1] as [number, number] }, raw: {} };
  for (const key of FIELDS) {
    const value = fields[key];
    if (value === undefined) continue;
    const place = field(node, key, value, new Map());
    if ("cannot" in place) return place;
    metadata.push({ ...place, value: place.value ?? value });
    // Without it version 2 takes the agent for one that only a person may choose.
    if (kind === "agent" && key === "description")
      metadata.push({ key: "mode", value: "subagent" });
  }
  return { file, text: markdownComponent(metadata, text) };
}

/** AGENTS.md of a directory; nothing in OpenCode is bound to path patterns. */
export const instructionFile: NonNullable<HarnessAdapter["instructionFile"]> = ({ dir, paths }) =>
  paths
    ? { cannot: "OpenCode has no instructions for path patterns, only an AGENTS.md of a directory" }
    : `${dir ? `${dir}/` : ""}AGENTS.md`;

export const write: NonNullable<HarnessAdapter["write"]> = async (ir, patch, repo) => {
  const version = versionOf(await readConfig(repo.root));
  const places = await placesOf(ir, repo, version);
  return patchEdits(ir, patch, repo, {
    vendor: VENDOR,
    remove: (node) => removal(node, places),
    text: (node) => text(node, places),
    field: (node, name, value) => field(node, name, value, places),
    create,
    add: (op) => add(op, repo),
  });
};
