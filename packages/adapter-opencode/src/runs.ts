import {
  type Addition,
  addToJson,
  type CreateRun,
  type HarnessAdapter,
  isRecord,
  type Json,
  join,
  jsonOf,
  launchDirOf,
  type NewServerSpec,
  type RepoRef,
  type RunFacts,
  readText,
  sharedServer,
} from "@daedalyze/adapter-kit";
import { DIR, FILES } from "./config.ts";

/**
 * New MCP servers, in the form both versions read: `mcp.<name>` of a config, the
 * command and its arguments as one list, variables as `{env:NAME}`. Hooks are code of
 * a plugin, and none is written here.
 */
const HOOKS =
  "a hook of OpenCode is code of a plugin, and Daedalyze writes no code; add it to a file of .opencode/plugins by hand";

export const runs: RunFacts = {
  hookTools: () => [],
  rights: {
    hook: "It is code of a plugin and runs in the process of OpenCode, with all rights of your account.",
    program:
      "OpenCode starts it without asking and without a sandbox, with all rights of your account.",
    address:
      "What its tools are called with is sent to this address. OpenCode connects without asking.",
  },
};

const reference = (name: string) => `{env:${name}}`;

export function entryOf(server: NewServerSpec): object {
  if ("url" in server) {
    const { url, bearerVar } = server;
    const headers = bearerVar && { Authorization: `Bearer ${reference(bearerVar)}` };
    return { type: "remote", url, ...(headers ? { headers } : {}) };
  }
  const { command, args = [], env = {}, envVars = [] } = server;
  const environment = {
    ...Object.fromEntries(envVars.map((name) => [name, reference(name)])),
    ...env,
  };
  return {
    type: "local",
    command: [command, ...args],
    ...(Object.keys(environment).length > 0 ? { environment } : {}),
  };
}

export async function add(op: CreateRun, repo: RepoRef): Promise<Addition | { cannot: string }> {
  if (op.layer === "local") return { cannot: "OpenCode has no local layer for it" };
  if (op.kind === "hook") return { cannot: HOOKS };
  if (op.name === "servers" || op.name === "timeout")
    return { cannot: `${op.name} means something else there; choose another name` };
  const launch = launchDirOf(repo);
  // The file that is there, the stronger one first; else a new one.
  let file = join(launch, FILES[0]);
  let data: Json | null = null;
  for (const rel of [
    ...FILES.toReversed(),
    ...FILES.toReversed().map((name) => `${DIR}/${name}`),
  ]) {
    const text = await readText(repo.root, join(launch, rel));
    if (text === null) continue;
    file = join(launch, rel);
    data = jsonOf(text);
    break;
  }
  // The table of version 2, where the file has one.
  const servers = isRecord(data?.mcp) ? data.mcp.servers : undefined;
  const isTable = isRecord(servers) && Object.values(servers).every(isRecord);
  return {
    file,
    edit: (text) =>
      addToJson(text, ["mcp", ...(isTable ? ["servers"] : []), op.name], entryOf(op.server), {
        start: { $schema: "https://opencode.ai/config.json" },
      }),
  };
}

const VARIABLE = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
const FILE = /\{file:[^}]+\}/;

/** `{env:NAME}` in the spelling the other vendors share. */
const shared = (value: unknown): unknown => {
  if (typeof value === "string") return value.replace(VARIABLE, (_, name) => `\${${name}}`);
  if (Array.isArray(value)) return value.map(shared);
  return isRecord(value)
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shared(item)]))
    : value;
};

/** For another vendor. */
export const asRun: NonNullable<HarnessAdapter["asRun"]> = (node) => {
  if (node.kind === "hook") return { cannot: "it is code of a plugin of OpenCode" };
  const { type, enabled: _, disabled: __, environment, ...entry } = node.raw as Json;
  if (FILE.test(JSON.stringify(node.raw)))
    return { cannot: "it takes a value from a file with {file:…}, which only OpenCode does" };
  const [command, ...args] = Array.isArray(entry.command) ? entry.command : [];
  return sharedServer(
    node.name,
    {
      ...(shared(entry) as Json),
      type: type === "remote" ? "http" : "stdio",
      ...(type === "remote" ? {} : { command: shared(command), args: shared(args) }),
      ...(environment === undefined ? {} : { env: shared(environment) }),
    },
    {
      oauth: "how it signs in is set up again with the other vendor",
      codemode: "whether the tools are in the context at start is up to the other vendor",
    },
  );
};
