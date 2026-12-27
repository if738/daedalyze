import {
  asString,
  type Base,
  countLines,
  isRecord,
  type Json,
  join,
  makeUnique,
  markNotLoaded,
  nodeId,
  type OnUnread,
  overrideChain,
  type Place,
  rangeOfJson,
} from "@daedalyze/adapter-kit";
import type { CommandNode, Edge, IRNode } from "@daedalyze/ir";
import { headerOf, isOptional, VENDOR, type Version } from "./common.ts";
import type { Config, Doc } from "./config.ts";

/**
 * Commands as OpenCode finds them (code of 2.6.7 and 1.19.6): the Markdown
 * files below `command/` and `commands/` of the config directories, and `command`
 * and `commands` of the config. They are the user's alone: the model hears of
 * none. Of one name the last place wins.
 */
const COMMAND_DIRS = ["command", "commands"] as const;
/** The keys that define commands; of a name under both the last one counts. */
export const KEYS = { 1: ["commands", "command"], 2: ["command", "commands"] };

const isValid = (data: Json, version: Version, inFile: boolean): boolean =>
  ["description", "agent"].every((key) => isOptional(data, key, "string")) &&
  ["subtask", "subagent"].every((key) => isOptional(data, key, "boolean")) &&
  (isOptional(data, "model", "string") || (isRecord(data.model) && !(version === 1 && inFile)));

export async function commandsOf(
  config: Config,
  version: Version,
  onUnread: OnUnread,
): Promise<{ nodes: CommandNode[]; edges: Edge[] }> {
  const nodes: CommandNode[] = [];
  const byName = new Map<string, CommandNode[]>();
  const add = (
    name: string,
    { layer }: Place,
    source: IRNode["source"],
    data: Json,
    isUsable: boolean,
    textAt?: string[],
  ) => {
    const description = asString(data.description);
    const node: CommandNode = {
      id: nodeId(VENDOR, "command", layer, name),
      kind: "command",
      name,
      vendor: VENDOR,
      layer,
      source,
      load: "on-invoke",
      raw: data,
      ...(description ? { description } : {}),
      ...(textAt ? { ext: { textAt } } : {}),
    };
    nodes.push(node);
    if (isUsable) byName.set(name, [...(byName.get(name) ?? []), node]);
    else markNotLoaded(node, "no-metadata");
  };

  const ofDoc = ({ source, data, base }: Doc) => {
    const found = new Map<string, { key: string; value: Json }>();
    for (const key of KEYS[version]) {
      const commands = data[key];
      if (!isRecord(commands)) continue;
      for (const [name, value] of Object.entries(commands))
        if (isRecord(value)) found.set(name, { key, value });
    }
    for (const [name, { key, value }] of found)
      add(
        name,
        base.place,
        { file: source.file, range: rangeOfJson(source.text, [key, name]) },
        value,
        typeof value.template === "string" && isValid(value, version, false),
        [key, name, "template"],
      );
  };
  const ofDir = async ({ place, dir }: Base) => {
    for (const kind of COMMAND_DIRS) {
      const base = join(dir, kind);
      for (const rel of await place.files(base, place.layer === "project" ? onUnread : undefined)) {
        const text = rel.endsWith(".md") ? await place.read(rel) : null;
        if (text === null) continue;
        const { data, broken } = headerOf(text);
        const path = rel.slice(base.length + 1, -".md".length);
        add(
          version === 1 ? (asString(data.name) ?? path) : path,
          place,
          { file: place.show(rel), range: [1, countLines(text)] },
          data,
          !broken && isValid(data, version, true),
        );
      }
    }
  };
  for (const entry of config.entries)
    if ("doc" in entry) ofDoc(entry.doc);
    else await ofDir(entry.dir);

  nodes.reverse();
  makeUnique(nodes);
  return {
    nodes,
    edges: [...byName.values()].flatMap((group) => overrideChain(group.toReversed())),
  };
}
