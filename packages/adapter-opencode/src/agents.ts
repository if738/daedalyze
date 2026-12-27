import {
  asString,
  type Base,
  countLines,
  type HarnessAdapter,
  isRecord,
  type Json,
  join,
  leavesRepo,
  makeUnique,
  markNotLoaded,
  nodeId,
  type OnUnread,
  overrideChain,
  type Place,
  placeOfDir,
  rangeOfJson,
} from "@daedalyze/adapter-kit";
import type { AgentNode, Edge, IRNode } from "@daedalyze/ir";
import { headerOf, isOptional, VENDOR, type Version } from "./common.ts";
import type { Config, Doc } from "./config.ts";
import { isDenied, type Rule, rulesIn, toolsIn } from "./permissions.ts";

/**
 * Agents as OpenCode finds them (code of 2.6.7 and 1.19.6, compared with both,
 * see `test/reality`): the Markdown files below `agent/` and `agents/` of the
 * config directories, those right in `mode/` and `modes/`, and `agent`, `mode`
 * and `agents` of the config. All definitions of a name go together, the
 * stronger one field by field; a file always brings the text. An agent of the
 * same name as a built-in one changes that one.
 * - Without a `mode` a new agent is `primary` in version 2, so the model is not
 *   offered it, and `all` in version 1.
 * - `.claude/agents` is not read.
 */
const AGENT_DIRS = ["agent", "agents"] as const;
const MODE_DIRS = ["mode", "modes"] as const;
const MODES = ["subagent", "primary", "all"];

/** Built-in agents and their modes. */
export const BUILT_IN: Readonly<Record<string, { mode: string; hidden?: true }>> = {
  build: { mode: "primary" },
  plan: { mode: "primary" },
  general: { mode: "subagent" },
  explore: { mode: "subagent" },
  compaction: { mode: "primary", hidden: true },
  title: { mode: "primary", hidden: true },
  summary: { mode: "primary", hidden: true },
};

interface Definition {
  node: AgentNode;
  data: Json;
  /** The mode its directory or key sets. */
  mode?: "primary";
  /** Where its text is, if it brings one; `empty`: it brings an empty one. */
  text?: { file?: string; at?: (string | number)[]; empty?: true };
}

const NATIVE = ["permissions", "request", "system", "disabled"];
const KNOWN_2 = new Set([
  ...["name", "variant", "model", "request", "system", "description", "mode", "hidden"],
  ...["color", "steps", "disabled", "permissions"],
]);

/** Whether OpenCode takes the values; one bad value makes it leave out the whole definition. */
function isValid(data: Json, version: Version, inFile: boolean): boolean {
  const keys = Object.keys(data);
  // Version 2 reads a file with keys it does not know by the rules of version 1.
  const isOld =
    version === 1 || (keys.some((k) => !KNOWN_2.has(k)) && !keys.some((k) => NATIVE.includes(k)));
  const isModel =
    isOptional(data, "model", "string") || (!(inFile && isOld) && isRecord(data.model));
  const areTools =
    data.tools === undefined ||
    !isOld ||
    (isRecord(data.tools) && Object.values(data.tools).every((on) => typeof on === "boolean"));
  return (
    isModel &&
    areTools &&
    (data.mode === undefined || MODES.includes(String(data.mode))) &&
    ["description", "prompt", "system"].every((key) => isOptional(data, key, "string")) &&
    ["hidden", "disable", "disabled"].every((key) => isOptional(data, key, "boolean"))
  );
}

/** Of an agent outside the repository; others, such as `request`, may hold keys. */
const SHOWN = new Set([
  ...["name", "description", "mode", "model", "variant", "hidden", "disable", "disabled", "color"],
  ...["steps", "maxSteps", "tools", "permission", "permissions", "prompt", "system"],
  ...["temperature", "top_p"],
]);

/** Fields of a definition that the node shows whatever file they are from. */
const IN_THE_NODE = new Set(["name", "description", "model", "prompt", "system"]);

function modelOf(model: unknown): string | undefined {
  if (!isRecord(model)) return asString(model);
  const [provider, name] = [asString(model.providerID), asString(model.model)];
  return provider && name ? `${provider}/${name}` : undefined;
}

export interface Agents {
  nodes: AgentNode[];
  edges: Edge[];
  /** The permission rules of the main agent and of each one defined here. */
  rules: { main: Rule[]; of: Map<string, Rule[]> };
}

export async function agentsOf(
  config: Config,
  version: Version,
  places: { repo: Place; home: Place | null },
  onUnread: OnUnread,
): Promise<Agents> {
  const byName = new Map<string, Definition[]>();
  const unread: AgentNode[] = [];

  const define = (
    name: string,
    { layer }: Place,
    source: IRNode["source"],
    data: Json,
    more: Pick<Definition, "mode" | "text"> & { isRead: boolean; inFile: boolean },
  ) => {
    const node: AgentNode = {
      id: nodeId(VENDOR, "agent", layer, name),
      kind: "agent",
      name,
      vendor: VENDOR,
      layer,
      source,
      load: "on-invoke",
      raw:
        layer === "project"
          ? data
          : Object.fromEntries(Object.entries(data).filter(([key]) => SHOWN.has(key))),
    };
    if (!more.isRead || !isValid(data, version, more.inFile)) {
      markNotLoaded(node, "no-metadata");
      const description = asString(data.description);
      unread.push({ ...node, ...(description ? { description } : {}) });
      return;
    }
    const { mode, text } = more;
    byName.set(name, [
      ...(byName.get(name) ?? []),
      { node, data, ...(mode ? { mode } : {}), ...(text ? { text } : {}) },
    ]);
  };

  for (const entry of config.entries) {
    if ("doc" in entry) await ofDoc(entry.doc, version, places, define);
    else await ofDir(entry.dir, version, onUnread, define);
  }

  const chainOf = (all: readonly Definition[]) => all.map(({ node }) => node).toReversed();
  // The strongest first, so that it keeps the plain id.
  const nodes = [...[...byName.values()].flatMap(chainOf), ...unread];
  makeUnique(nodes);

  const docRules = config.docs.flatMap(({ data }) => rulesIn(data));
  const rules: Agents["rules"] = { main: docRules, of: new Map() };
  const edges: Edge[] = [];
  const depth = depthOf(config.docs, version);
  const preferred = asString(
    config.docs.findLast(({ data }) => asString(data.default_agent))?.data.default_agent,
  );
  const inForce = new Map<string, { node: AgentNode; mode: string; hidden: boolean }>();
  for (const [name, all] of byName) {
    const off = ({ data }: Definition) => data.disabled === true || data.disable === true;
    // Version 2 removes an agent there and then; what follows starts it afresh.
    const start = version === 2 ? all.findLastIndex(off) + 1 : 0;
    const parts = all.slice(start);
    const data = parts.reduce<Json>((sum, part) => ({ ...sum, ...part.data }), {});
    const winner = (all.at(-1) as Definition).node;
    edges.push(...overrideChain(chainOf(all)));
    const own = parts.flatMap((part) => rulesIn(part.data));

    if (parts.length === 0 || (version === 1 && (data.disable ?? data.disabled) === true)) {
      markNotLoaded(winner, "disabled");
      continue;
    }
    rules.of.set(name, [...docRules, ...own]);
    const builtIn = version === 2 && start > 0 ? undefined : BUILT_IN[name];
    const mode =
      parts.reduce<string | undefined>(
        (found, part) => part.mode ?? asString(part.data.mode) ?? found,
        undefined,
      ) ??
      builtIn?.mode ??
      (version === 2 ? "primary" : "all");
    const hidden = data.hidden === undefined ? builtIn?.hidden === true : data.hidden === true;
    const description = asString(data.description);
    const model = modelOf(data.model);
    if (description) winner.description = description;
    if (model) winner.model = model;
    const limits = parts.filter((part) => rulesIn(part.data).length > 0);
    const tools = limits.length === 1 && limits[0] ? toolsIn(limits[0].data) : undefined;
    if (tools) winner.tools = tools;
    // Version 1 offers a subagent the others only when a rule speaks of them.
    const hearsNone =
      version === 1 &&
      mode !== "primary" &&
      ![...docRules, ...own].some((rule) => rule.action === "subagent");
    const from = parts.findLast((part) => part.text);
    const hasText = from?.text !== undefined && !from.text.empty;
    const isPrimary = mode === "primary";
    const ofWeaker = Object.keys(data).filter(
      (key) => !(key in (parts.at(-1) as Definition).data) && !IN_THE_NODE.has(key),
    );
    winner.ext = {
      ...winner.ext,
      mode,
      ...(data.mode === undefined && !parts.some((p) => p.mode) && !builtIn
        ? { modeByDefault: true }
        : {}),
      ...(builtIn ? { builtIn: true } : {}),
      ...(isPrimary
        ? { notListed: "primary" }
        : hidden && version === 2
          ? { notListed: "hidden" }
          : {}),
      ...(hearsNone ? { hearsNone: true } : {}),
      ...(mode === "subagent" && (hearsNone || depth <= 1) ? { startsNone: true } : {}),
      ...(hasText ? {} : { noText: true }),
      ...(hasText && from.text?.at ? { textAt: from.text.at } : {}),
      ...(hasText && (from.text?.file || from.node !== winner)
        ? { textFile: from.text?.file ?? from.node.source.file }
        : {}),
      ...(parts.length > 1 ? { mergedFrom: parts.map((part) => part.node.source.file) } : {}),
      ...(ofWeaker.length > 0 ? { mergedFields: ofWeaker } : {}),
    };
    inForce.set(name, { node: winner, mode, hidden });
  }

  const chosen = preferred === undefined ? undefined : inForce.get(preferred);
  const isMain = chosen && chosen.mode !== "subagent" && !chosen.hidden;
  const mainName =
    isMain || (preferred && !chosen && BUILT_IN[preferred]?.mode === "primary")
      ? (preferred as string)
      : "build";
  const main = inForce.get(mainName)?.node;
  if (main) {
    main.ext = { ...main.ext, main: true };
    if (!main.ext.noText) main.load = "always";
  }
  rules.main = rules.of.get(mainName) ?? docRules;
  return { nodes, edges, rules };
}

/** How deep subagents may start others. */
function depthOf(docs: readonly Doc[], version: Version): number {
  const values = docs.flatMap(({ data }) => {
    const nested = isRecord(data.experimental) ? data.experimental.subagent_depth : undefined;
    const value = version === 1 ? (data.subagent_depth ?? nested) : nested;
    return typeof value === "number" ? [value] : [];
  });
  return values.at(-1) ?? version;
}

type Define = (
  name: string,
  place: Place,
  source: IRNode["source"],
  data: Json,
  more: Pick<Definition, "mode" | "text"> & { isRead: boolean; inFile: boolean },
) => void;

async function ofDir(
  { place, dir }: Base,
  version: Version,
  onUnread: OnUnread,
  define: Define,
): Promise<void> {
  for (const kind of [...AGENT_DIRS, ...MODE_DIRS]) {
    const base = join(dir, kind);
    const isMode = kind.startsWith("mode");
    for (const rel of await place.files(base, place.layer === "project" ? onUnread : undefined)) {
      const path = rel.slice(base.length + 1);
      if (!path.endsWith(".md") || (isMode && path.includes("/"))) continue;
      const text = await place.read(rel);
      if (text === null || (version === 2 && text === "")) continue;
      const { data, body, broken } = headerOf(text);
      define(
        asString(data.name) ?? path.slice(0, -".md".length),
        place,
        { file: place.show(rel), range: [1, countLines(text)] },
        data,
        {
          isRead: !broken,
          inFile: true,
          text: body.trim() === "" ? { empty: true } : {},
          ...(isMode ? { mode: "primary" as const } : {}),
        },
      );
    }
  }
}

/** The keys that define agents; where a name stands under two, the last one counts. */
export const KEYS = { 1: ["agents", "agent", "mode"], 2: ["agent", "mode", "agents"] };

async function ofDoc(
  doc: Doc,
  version: Version,
  places: { repo: Place; home: Place | null },
  define: Define,
): Promise<void> {
  const { source, data, base } = doc;
  const found = new Map<string, { key: string; value: Json }>();
  for (const key of KEYS[version]) {
    const agents = data[key];
    if (!isRecord(agents)) continue;
    for (const [name, value] of Object.entries(agents))
      if (isRecord(value)) found.set(name, { key, value });
  }
  for (const [name, { key, value }] of found) {
    const field = asString(value.system) ? "system" : "prompt";
    const prompt = asString(value[field]);
    const file = prompt && (await namedFile(prompt, base, places));
    define(
      name,
      base.place,
      { file: source.file, range: rangeOfJson(source.text, [key, name]) },
      value,
      {
        isRead: true,
        inFile: false,
        ...(prompt ? { text: file ? { file } : { at: [key, name, field] } } : {}),
        ...(key === "mode" ? { mode: "primary" as const } : {}),
      },
    );
  }
}

/** The file `{file:./x.md}` stands for, as the IR writes it; undefined for any other text. */
async function namedFile(
  text: string,
  { place, dir }: Base,
  { repo, home }: { repo: Place; home: Place | null },
): Promise<string | undefined> {
  const [, path] = /^\{file:([^}]+)\}$/.exec(text) ?? [];
  const at = path && placeOfDir(path.trim(), { place, dir }, repo, home);
  if (!at || (at.place === repo && (await leavesRepo(repo.root, at.dir)))) return undefined;
  return (await at.place.read(at.dir)) === null ? undefined : at.place.show(at.dir);
}

/** Writes into `ext` of skills and agents to which agents they are not offered. */
export function noteDenied(nodes: readonly IRNode[], { main, of }: Agents["rules"]): void {
  for (const node of nodes) {
    if ((node.kind !== "skill" && node.kind !== "agent") || node.load === "never") continue;
    const action = node.kind === "skill" ? "skill" : "subagent";
    const deniedTo = [...of].flatMap(([name, rules]) =>
      isDenied(rules, action, node.name) ? [name] : [],
    );
    node.ext = {
      ...node.ext,
      ...(isDenied(main, action, node.name) ? { deniedToMain: true } : {}),
      ...(deniedTo.length > 0 ? { deniedTo: deniedTo.sort() } : {}),
    };
    if (Object.keys(node.ext).length === 0) delete node.ext;
  }
}

export const isDeniedTo = ({ ext }: IRNode, agent: string): boolean =>
  Array.isArray(ext?.deniedTo) && ext.deniedTo.includes(agent);

export const handsOn: NonNullable<HarnessAdapter["handsOn"]> = (from, to) => {
  if (to.ext?.notListed === "primary")
    return { can: "no", reason: "its mode is primary, and only a person can choose such an agent" };
  if (from.kind === "agent" && from.ext?.startsNone)
    return { can: "no", reason: "OpenCode does not let this subagent start another one" };
  if (from.kind === "agent" ? isDeniedTo(to, from.name) : to.ext?.deniedToMain)
    return {
      can: "no",
      reason: "the permissions deny it",
      ...(from.kind === "agent" && from.tools ? { tools: [...from.tools, "task"] } : {}),
    };
  return from.kind === "agent"
    ? { can: "yes", reason: "a subagent may start others, up to a limit of depth" }
    : { can: "yes", reason: "the main agent may start any subagent that its permissions allow" };
};
