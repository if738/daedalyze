import {
  asString,
  isOutsideRepo,
  isRecord,
  type Json,
  makeUnique,
  markNotLoaded,
  nodeId,
  overrideChain,
  rangeOfJson,
  redactServer,
  type SourceDiagnostic,
} from "@daedalyze/adapter-kit";
import type { Edge, McpServerNode } from "@daedalyze/ir";
import { merged, VENDOR, type Version } from "./common.ts";
import type { Doc } from "./config.ts";

/**
 * MCP servers as OpenCode finds them (code of 2.6.7 and 1.19.6, compared with
 * both, see `test/reality`): `mcp.<name>` and `mcp.servers.<name>` of the config.
 * `.mcp.json` of other tools is not read.
 * - Version 2: the strongest file that has a server gives all of it. The model
 *   gets its name and searches for its tools when it needs one, unless the
 *   server says `codemode: false`.
 * - Version 1: the files go together key by key, so `{ "enabled": false }` alone
 *   switches a server off. All definitions are in the context.
 */
export async function serversOf(
  docs: readonly Doc[],
  version: Version,
): Promise<{ nodes: McpServerNode[]; edges: Edge[]; diagnostics: SourceDiagnostic[] }> {
  const diagnostics: SourceDiagnostic[] = [];
  const byName = new Map<string, { doc: Doc; path: string[]; entry: Json }[]>();
  const report = (doc: Doc, path: string[], message: string, recommendation: string) => {
    const { file, text } = doc.source;
    if (isOutsideRepo(file)) return;
    diagnostics.push({
      code: "invalid-metadata",
      vendor: VENDOR,
      message: `MCP server ${path.at(-1)} of ${file}: ${message}`,
      recommendation,
      source: { file, range: rangeOfJson(text, path) },
    });
  };
  for (const doc of docs)
    for (const [name, { path, entry }] of inDoc(doc.data, version)) {
      const onlySwitch = Object.keys(entry).every((key) => key === "enabled");
      if (version === 2 && onlySwitch)
        report(
          doc,
          path,
          "OpenCode 2 leaves out an entry that has nothing but enabled",
          "Repeat the whole entry here, with disabled: true to switch the server off.",
        );
      else if (version === 2 && !isWhole(entry)) report(doc, path, ...NOT_WHOLE);
      else byName.set(name, [...(byName.get(name) ?? []), { doc, path, entry }]);
    }

  const nodes: McpServerNode[] = [];
  const edges: Edge[] = [];
  for (const [name, all] of byName) {
    const sum =
      version === 1
        ? all.reduce<Json>((weak, { entry }) => merged(weak, entry), {})
        : (all.at(-1)?.entry ?? {});
    const last = all.at(-1);
    if (last && !isWhole(sum)) {
      if (Object.keys(sum).some((key) => key !== "enabled"))
        report(last.doc, last.path, ...NOT_WHOLE);
      continue;
    }
    // Files outside the repository often hold keys.
    const isOutside = all.some(({ doc }) => isOutsideRepo(doc.source.file));
    const chain = all.toReversed().map(({ doc, path, entry }, i) => {
      const { layer, file, text } = doc.source;
      const values = i === 0 ? sum : entry;
      const node = serverNode(name, isOutside ? shapeOf(values) : values, version);
      return {
        ...node,
        id: nodeId(VENDOR, "mcpServer", layer, name),
        layer,
        source: { file, range: rangeOfJson(text, path) },
        ...(version === 1 && i === 0 && all.length > 1
          ? { ext: { ...node.ext, mergedFrom: all.map((part) => part.doc.source.file) } }
          : {}),
      };
    });
    makeUnique(chain);
    edges.push(...overrideChain(chain));
    const [winner] = chain;
    if (winner && isOff(sum)) markNotLoaded(winner, "disabled");
    nodes.push(...chain);
  }
  return { nodes, edges, diagnostics };
}

const NOT_WHOLE = [
  'it needs "type": "local" with a command as a list, or "type": "remote" with a url',
  "Complete the entry.",
] as const;

const isWhole = ({ type, command, url }: Json): boolean =>
  type === "local"
    ? Array.isArray(command) && command.every((part) => typeof part === "string")
    : type === "remote" && typeof url === "string";

const isOff = ({ enabled, disabled }: Json): boolean =>
  disabled === undefined ? enabled === false : disabled === true;

/** `servers` is the table of servers, unless it looks like a server of that name. */
const isServer = (value: Json): boolean =>
  ["type", "enabled"].some((key) => value[key] !== undefined && !isRecord(value[key]));

/** The servers of a config, and where each one is. */
export function inDoc(
  { mcp }: Json,
  version: Version,
): Map<string, { path: string[]; entry: Json }> {
  const old = new Map<string, { path: string[]; entry: Json }>();
  const native = new Map<string, { path: string[]; entry: Json }>();
  if (!isRecord(mcp)) return old;
  for (const [name, entry] of Object.entries(mcp)) {
    if (!isRecord(entry)) continue;
    if (name === "servers" && !isServer(entry)) {
      for (const [key, server] of Object.entries(entry))
        if (isRecord(server)) native.set(key, { path: ["mcp", name, key], entry: server });
    } else if (name !== "timeout" || isServer(entry)) old.set(name, { path: ["mcp", name], entry });
  }
  return new Map(version === 2 ? [...old, ...native] : [...native, ...old]);
}

const REFERENCE = /^(?:Bearer )?\{env:[^}]+\}$/;

/** A server of a config outside the repository without what may be a secret. */
function shapeOf(entry: Json): Json {
  const [command, ...args] = Array.isArray(entry.command) ? entry.command : [];
  const { environment, headers } = entry;
  const safe = redactServer({ ...entry, command, args, env: environment });
  const withReferences = (shown: unknown, real: unknown) =>
    isRecord(shown) && isRecord(real)
      ? Object.fromEntries(
          Object.entries(shown).map(([key, value]) => {
            const own = real[key];
            return [key, typeof own === "string" && REFERENCE.test(own) ? own : value];
          }),
        )
      : undefined;
  const maps = {
    environment: withReferences(safe.env, environment),
    headers: withReferences(safe.headers, headers),
  };
  return {
    ...(safe.type ? { type: safe.type } : {}),
    ...(safe.command ? { command: [safe.command, ...(safe.args as unknown[])] } : {}),
    ...(safe.url ? { url: safe.url } : {}),
    ...Object.fromEntries(Object.entries(maps).filter(([, value]) => value)),
    ...Object.fromEntries(
      ["enabled", "disabled", "codemode"].flatMap((key) =>
        typeof entry[key] === "boolean" ? [[key, entry[key]]] : [],
      ),
    ),
  };
}

function serverNode(
  name: string,
  raw: Json,
  version: Version,
): Omit<McpServerNode, "id" | "layer" | "source"> {
  const [command, ...args] = Array.isArray(raw.command)
    ? raw.command.filter((part): part is string => typeof part === "string")
    : [];
  const url = asString(raw.url);
  return {
    kind: "mcpServer",
    name,
    vendor: VENDOR,
    load: "always",
    raw,
    transport: command ? "stdio" : url ? "http" : "unknown",
    ...(command ? { command } : {}),
    ...(args.length > 0 ? { args } : {}),
    ...(url ? { url } : {}),
    // Only its name is in the context.
    ...(version === 2 && raw.codemode !== false ? { ext: { codemode: true } } : {}),
  };
}
