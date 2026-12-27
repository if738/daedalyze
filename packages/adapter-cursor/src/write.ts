import {
  type CreateFile,
  type EditField,
  type EditValue,
  editBody,
  editFrontmatter,
  type FieldPlace,
  fieldsOutsideIR,
  globList,
  type HarnessAdapter,
  isPlainName,
  isRecord,
  isSkillName,
  join,
  launchDirOf,
  type MetadataChange,
  markdownComponent,
  patchEdits,
  placeOf,
  type Removal,
  type TextEdit,
} from "@daedalyze/adapter-kit";
import type { HookNode, IRNode } from "@daedalyze/ir";
import { headerOf, VENDOR } from "./common.ts";
import { editHeader, editShared } from "./header.ts";
import { RULE_DIR } from "./instructions.ts";
import { add } from "./runs.ts";

/**
 * Changes of a Cursor harness, after the documentation of December 2026. No
 * running Cursor has read the result. New components go into `.cursor/`; what
 * Cursor takes from other tools is changed where it stands, for them as well.
 */

type Cannot = { cannot: string };
type JsonPath = Extract<Removal, { json: unknown }>["json"];

/** A rule, with the directory `.cursor` is in. */
const RULE = /^(?:(.+)\/)?\.cursor\/rules\/.+\.mdc$/;
/** Files Cursor reads as they are. It does not search hidden directories for them. */
const WHOLE = /^(?:[^./][^/]*\/)*(?:AGENTS|CLAUDE)\.md$/;
const SKILL_BASE = /^(?:(.+)\/)?\.(?:cursor|claude|codex|grok|agents)\/skills\//;

/** What stands for "it reads and changes nothing" in the list of tools; Cursor has no other limit. */
export const READ_TOOLS = ["Read", "Grep"];

/** Its name ends in the position: `.<entry>` directly under the event, `.<group>.<hook>` in a group. */
function hookPath({ name, rawEvent }: HookNode): JsonPath | null {
  const [, entry, hook] = /\.(\d+)(?:\.(\d+))?$/.exec(name) ?? [];
  if (entry === undefined) return null;
  const at = ["hooks", rawEvent, Number(entry)];
  return hook === undefined ? at : [...at, "hooks", Number(hook)];
}

function removal(node: IRNode): Removal | Cannot {
  switch (node.kind) {
    case "instruction":
    case "agent":
    case "command":
      return "file";
    case "rule":
      return "lines";
    case "skill":
      // One right in the folder of the skills would take all others with it.
      return /\/skills\/SKILL\.md$/.test(node.source.file) ? "file" : "dir";
    case "hook": {
      const path = hookPath(node);
      return path ? { json: path } : { cannot: "its place in the file is not known" };
    }
    case "mcpServer":
      return { json: ["mcpServers", node.name] };
    default:
      return { cannot: `removing a ${node.kind} is not supported yet` };
  }
}

function text(node: IRNode): "lines" | "body" | Cannot {
  switch (node.kind) {
    case "rule":
      return "lines";
    case "instruction":
    case "skill":
    case "agent":
    case "command":
      return "body";
    default:
      return { cannot: `a ${node.kind} has no text` };
  }
}

/** Patterns as they stand in a file of this directory; the IR has them from the root. */
function pathsIn(owner: string, paths: readonly string[]): string[] | Cannot {
  if (owner === "") return [...paths];
  const outside = paths.some((path) => !path.startsWith(`${owner}/`));
  return outside
    ? { cannot: `its paths are always inside ${owner}/` }
    : paths.map((path) => path.slice(owner.length + 1));
}

/** The directory a component is limited to by its place; "" for one that counts everywhere. */
const nestedIn = (owner: string, launch: string): string =>
  owner !== "" && placeOf(owner, launch) === "below" ? owner : "";

/** A key of the header of a rule, by the editor that goes line by line. */
const rulePlace = (key: string, edit: (text: string) => TextEdit): FieldPlace => ({ key, edit });

/** `globs` counts only without `alwaysApply`, so the two change together. */
function limitedTo(text: string, paths: readonly string[] | null): TextEdit {
  const { data } = headerOf(text);
  // Whether it loads by its description or a mention is not about paths.
  if (paths === null && globList(data.globs).length === 0) return text;
  const globs = editHeader(text, "globs", paths === null ? null : paths.join(", "));
  return typeof globs === "string" ? editHeader(globs, "alwaysApply", paths === null) : globs;
}

function field(
  node: Pick<IRNode, "kind" | "source" | "raw" | "ext">,
  name: EditField,
  value: EditValue | null,
  launch: string,
): FieldPlace | Cannot {
  const { kind, source, raw, ext } = node;
  const { file } = source;
  const header = isRecord(raw) ? raw : {};
  const rule = kind === "instruction" ? RULE.exec(file) : null;
  switch (name) {
    case "description":
      if (rule) {
        if (value === null && ext?.applies === "described")
          return {
            cannot: "by its description the model chooses this rule; limit it to paths first",
          };
        return rulePlace("description", (text) =>
          editHeader(text, "description", value as string | null),
        );
      }
      if (kind === "skill" && value === null && header["disable-model-invocation"] !== true)
        return { cannot: "a skill needs a description to be loaded" };
      if (kind === "command") return { key: "description", edit: commandEdit };
      return kind === "agent" || kind === "skill"
        ? { key: "description", edit: editShared }
        : {
            cannot: `a ${kind === "instruction" ? "file read as a whole" : kind} has no description`,
          };
    case "model":
      return kind === "agent"
        ? { key: "model", edit: editShared }
        : { cannot: "only agents have a model" };
    case "tools": {
      if (kind !== "agent") return { cannot: "only agents have a list of tools" };
      if (!/(?:^|\/)\.cursor\/agents\//.test(file))
        return { cannot: "Cursor does not say what a list of tools of another vendor means to it" };
      const readOnly =
        Array.isArray(value) &&
        value.length === READ_TOOLS.length &&
        READ_TOOLS.every((tool) => value.includes(tool));
      if (value !== null && !readOnly)
        return {
          cannot: `Cursor has no list of tools for an agent, only readonly: ${READ_TOOLS.join(", ")} stands for it`,
        };
      return rulePlace("readonly", (text) => editHeader(text, "readonly", readOnly ? true : null));
    }
    case "paths": {
      const base = rule ?? (kind === "skill" ? SKILL_BASE.exec(file) : null);
      if (!base)
        return {
          cannot:
            kind === "instruction" && file.includes(`${RULE_DIR}/`)
              ? "a rule has to end in .mdc"
              : "only rules of .cursor/rules and skills can be limited to paths",
        };
      const own = Array.isArray(value) ? pathsIn(nestedIn(base[1] ?? "", launch), value) : null;
      if (own && "cannot" in own) return own;
      if (rule) return rulePlace("globs", (text) => limitedTo(text, own));
      const key = header.paths === undefined && header.globs !== undefined ? "globs" : "paths";
      return { key, edit: editShared, value: own };
    }
  }
}

/** A command needs no header, so the fences go with its last key. */
const commandEdit = (text: string, change: MetadataChange): TextEdit =>
  headerOf(text).broken ? editShared(text, change) : editFrontmatter(text, change);

/** A rule: with paths for those files, with a description alone for the model to choose, else for all. */
function newRule(
  text: string,
  { description, paths }: { description?: string; paths?: readonly string[] },
): TextEdit {
  let file: TextEdit = "";
  for (const [key, value] of [
    ["description", description],
    ["globs", paths?.join(", ")],
    ["alwaysApply", !paths && !description],
  ] as const) {
    if (value === undefined) continue;
    file = editHeader(file, key, value);
    if (typeof file !== "string") return file;
  }
  return editBody(file, text);
}

function create(op: CreateFile, launch: string): { file: string; text: TextEdit } | Cannot {
  const { kind, name, layer, text, fields = {} } = op;
  if (layer === "local") return { cannot: "Cursor has no local layer for it" };
  if (kind === "instruction") {
    // As in the IR, the name of an instruction is its path.
    const [isRule, owner = ""] = RULE.exec(name) ?? [];
    if (isRule === undefined) {
      if (!WHOLE.test(name))
        return {
          cannot: `Cursor reads AGENTS.md and ${RULE_DIR}/**/*.mdc; name it by such a path`,
        };
      return Object.keys(fields).length > 0
        ? { cannot: `Cursor reads no header in it; only rules of ${RULE_DIR} have fields` }
        : { file: name, text: markdownComponent([], text) };
    }
    const wrong = (["model", "tools"] as const).find((key) => fields[key] !== undefined);
    if (wrong) return { cannot: `a rule has no ${wrong}` };
    const { description, paths: given } = fields as { description?: string; paths?: string[] };
    const paths = given && pathsIn(nestedIn(owner, launch), given);
    if (paths && "cannot" in paths) return paths;
    return {
      file: name,
      text: newRule(text, { ...(description ? { description } : {}), ...(paths ? { paths } : {}) }),
    };
  }
  if (kind === "skill" ? !isSkillName(name) : !isPlainName(name))
    return {
      cannot:
        kind === "skill"
          ? "the name must be of lower-case letters, digits and hyphens"
          : "the name must be a word of letters, digits and hyphens",
    };
  if (kind !== "command" && !fields.description)
    return { cannot: "it needs a description, by which it is chosen" };
  const file = join(
    launch,
    kind === "skill" ? `.cursor/skills/${name}/SKILL.md` : `.cursor/${kind}s/${name}.md`,
  );
  const node = { kind, source: { file, range: [1, 1] as [number, number] }, raw: {} };
  let made: TextEdit = markdownComponent(
    kind === "command" ? [] : [{ key: "name", value: name }],
    "",
  );
  for (const key of ["description", "model", "tools", "paths"] as const) {
    const value = fields[key];
    if (value === undefined) continue;
    const place = field(node, key, value, launch);
    if ("cannot" in place) return place;
    if (typeof made !== "string") break;
    made = place.edit(made, { key: place.key, value: place.value ?? value });
  }
  return { file, text: typeof made === "string" ? editBody(made, text) : made };
}

/** AGENTS.md of a directory, which others read too, or a rule of Cursor's own. */
export const instructionFile: NonNullable<HarnessAdapter["instructionFile"]> = ({
  dir,
  name,
  paths,
}) => (dir && !paths ? `${dir}/AGENTS.md` : `${RULE_DIR}/${name}.mdc`);

export const ownParts: NonNullable<HarnessAdapter["ownParts"]> = (node) => {
  const { raw } = node;
  const own = fieldsOutsideIR(node, ["globs", ...(node.kind === "skill" ? ["paths"] : [])]);
  // What it says otherwise, the IR has as the way the rule loads.
  const plain = isRecord(raw) && typeof raw.alwaysApply === "boolean" ? ["alwaysApply"] : [];
  return { fields: own.filter((key) => !plain.includes(key)), syntax: [] };
};

export const write: NonNullable<HarnessAdapter["write"]> = (ir, patch, repo) => {
  const launch = launchDirOf(repo);
  return patchEdits(ir, patch, repo, {
    vendor: VENDOR,
    remove: removal,
    text,
    field: (node, name, value) => field(node, name, value, launch),
    create: (op) => create(op, launch),
    add: (op) => add(op, repo),
  });
};
