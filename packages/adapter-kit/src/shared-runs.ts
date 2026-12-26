import type { HookNode } from "@daedalyze/ir";
import type { LeftOut, NewServerSpec, SharedRun } from "./adapter.ts";
import { namesSecret } from "./redact.ts";

/**
 * Hooks and MCP servers in the words of a `create` operation, for carrying them
 * over to another vendor. No value that may be a secret gets into a reason.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const LEFT = {
  limit: "it limits the tools of the server; the copy offers all of them",
  cwd: "it starts in this directory; the copy starts where the session does",
} as const;

/** What of an entry is neither known nor has a reason of its own. */
const others = (
  raw: Record<string, unknown>,
  known: readonly string[],
  reasons: Readonly<Record<string, string>>,
): LeftOut[] =>
  Object.keys(raw)
    .filter((key) => !known.includes(key))
    .map((what) => ({ what, ...(reasons[what] ? { reason: reasons[what] } : {}) }));

/** `reasons`: why it matters that a field of the entry is lost, where that is not plain. */
export function sharedHook(
  node: HookNode,
  {
    event = node.rawEvent,
    reasons = {},
  }: { event?: string; reasons?: Record<string, string> } = {},
): SharedRun {
  const raw = isRecord(node.raw) ? node.raw : {};
  if (node.handler.type !== "command") return { cannot: "it is no command" };
  if (Array.isArray(raw.args) && raw.args.length > 0)
    return { cannot: "its arguments are a list, which only its vendor starts without a shell" };
  // Every vendor takes these for all.
  const all = !node.matcher || node.matcher === "*" || node.matcher === ".*";
  return {
    run: {
      kind: "hook",
      event: node.event === "other" ? event : node.event,
      ...(all ? {} : { matcher: node.matcher }),
      command: node.handler.command,
    },
    left: others(raw, ["type", "command", "args"], { cwd: LEFT.cwd, ...reasons }),
  };
}

const VARIABLE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const BEARER = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/i;

/**
 * The other way round than `mcpServersEntry`: a server from an entry of
 * `mcpServers`. An adapter with another format brings it into this one first.
 */
export function sharedServer(
  name: string,
  entry: Record<string, unknown>,
  reasons: Record<string, string> = {},
): SharedRun {
  const { type, command, url } = entry;
  if (type === "sse") return { cannot: "it speaks SSE, and new servers are written for HTTP only" };
  if (type !== undefined && !["stdio", "local", "http", "streamable-http"].includes(String(type)))
    return { cannot: `its type ${String(type)} is not known` };
  const why = { cwd: LEFT.cwd, ...reasons };
  const result = (server: NewServerSpec, left: LeftOut[]): SharedRun => ({
    run: { kind: "mcpServer", name, server },
    left,
  });
  if (typeof command === "string") {
    const args = Array.isArray(entry.args) ? entry.args : [];
    if (!args.every((arg) => typeof arg === "string"))
      return { cannot: "one of its arguments is no text" };
    const env: Record<string, string> = {};
    const envVars: string[] = [];
    for (const [key, value] of Object.entries(isRecord(entry.env) ? entry.env : {}))
      if (VARIABLE.exec(String(value))?.[1] === key) envVars.push(key);
      else env[key] = String(value);
    return result(
      {
        command,
        ...(args.length > 0 ? { args } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(envVars.length > 0 ? { envVars } : {}),
      },
      others(entry, ["type", "command", "args", "env"], why),
    );
  }
  if (typeof url !== "string") return { cannot: "it has neither a command nor an address" };
  let bearerVar: string | undefined;
  const left: LeftOut[] = [];
  for (const [header, given] of Object.entries(isRecord(entry.headers) ? entry.headers : {})) {
    const value = String(given);
    const bearer = /^authorization$/i.test(header) ? BEARER.exec(value)?.[1] : undefined;
    if (bearer) bearerVar = bearer;
    else if (namesSecret(header) && !value.includes("${"))
      return {
        cannot: `its header ${header} has what looks like a secret, and none is written into a file. Keep it in an environment variable, and name that in the header`,
      };
    else
      left.push({
        what: `header ${header}`,
        reason: "of the headers only a bearer token from a variable is carried over",
      });
  }
  left.push(...others(entry, ["type", "url", "headers"], why));
  return result({ url, ...(bearerVar ? { bearerVar } : {}) }, left);
}
