import {
  type Addition,
  addToJson,
  type CreateRun,
  type HarnessAdapter,
  hookEventName,
  isRecord,
  type Json,
  join,
  jsonOf,
  launchDirOf,
  type NewServerSpec,
  type RepoRef,
  type RunFacts,
  sharedHook,
  sharedServer,
  type TextEdit,
} from "@daedalyze/adapter-kit";
import { EVENTS, HOOK_FILE, OF_CLAUDE } from "./hooks.ts";
import { SERVER_FILE } from "./servers.ts";

/**
 * New hooks and MCP servers, after the documentation of December 2026: hooks in
 * `.cursor/hooks.json` under Cursor's own names of the events, servers in
 * `.cursor/mcp.json`, both of the opened folder. No running Cursor has read them.
 */

const TOOLS = ["Shell", "Read", "Write", "Grep", "Delete", "Task"];

/** What a matcher is tested against; an event that is not here has nothing to match. */
const MATCHED: Record<string, readonly string[]> = {
  preToolUse: TOOLS,
  postToolUse: TOOLS,
  postToolUseFailure: TOOLS,
  // The text of the command, of which there is no list.
  beforeShellExecution: [],
  afterShellExecution: [],
  beforeReadFile: ["Read"],
  afterFileEdit: ["Write"],
  // The type of the subagent.
  subagentStart: [],
  subagentStop: [],
};

/** Names of Claude Code, which the common events have, for the events of Cursor. */
const NAMES: Record<string, string> = {
  ...OF_CLAUDE,
  SubagentStart: "subagentStart",
  PostToolUseFailure: "postToolUseFailure",
};
/** Events that mean the same to others. At the rest a script is told something else than there. */
const SHARED = new Set([...Object.values(OF_CLAUDE), "subagentStart"]);

export const runs: RunFacts = {
  hookTools: (event) => MATCHED[OF_CLAUDE[event] ?? event] ?? [],
  rights: {
    hook: "Cursor runs hooks of a project without asking, with all rights of your account. On Windows it starts them with PowerShell.",
    program:
      "Its documentation names no sandbox for servers, so count on all rights of your account.",
    address: "What its tools are called with is sent to this address.",
  },
};

/** What Cursor fills in besides the environment. */
const OF_CURSOR = /^(?:userHome|workspaceFolder|workspaceFolderBasename|pathSeparator|\/)$/;
const REFERENCE = /\$\{([^}]*)\}/g;

/** `${NAME}` of the others is `${env:NAME}` here. Null when there is no counterpart. */
function forCursor(text: string): string | null {
  let known = true;
  const written = text.replace(REFERENCE, (whole, name: string) => {
    if (name.startsWith("env:") || OF_CURSOR.test(name)) return whole;
    known &&= /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
    return `\${env:${name}}`;
  });
  return known ? written : null;
}

function serverEntry(server: NewServerSpec): object | { cannot: string } {
  const strange: string[] = [];
  const own = (text: string): string => {
    const written = forCursor(text);
    if (written === null) strange.push(text);
    return written ?? text;
  };
  const entry: Json =
    "url" in server
      ? {
          url: own(server.url),
          ...(server.bearerVar
            ? { headers: { Authorization: `Bearer \${env:${server.bearerVar}}` } }
            : {}),
        }
      : {
          type: "stdio",
          command: own(server.command),
          ...(server.args?.length ? { args: server.args.map(own) } : {}),
          ...(server.envVars?.length || Object.keys(server.env ?? {}).length > 0
            ? {
                env: Object.fromEntries([
                  ...(server.envVars ?? []).map((name) => [name, `\${env:${name}}`]),
                  ...Object.entries(server.env ?? {}).map(([name, value]) => [name, own(value)]),
                ]),
              }
            : {}),
        };
  return strange.length > 0
    ? { cannot: "a variable is filled in from the environment only by its name, without a default" }
    : entry;
}

export function add(op: CreateRun, repo: RepoRef): Addition | { cannot: string } {
  if (op.layer === "local") return { cannot: "Cursor has no local layer for it" };
  const launch = launchDirOf(repo);
  if (op.kind === "mcpServer") {
    const entry = serverEntry(op.server);
    if ("cannot" in entry) return entry as { cannot: string };
    return {
      file: join(launch, SERVER_FILE),
      edit: (text) => addToJson(text, ["mcpServers", op.name], entry),
    };
  }
  const name = hookEventName(op.event);
  const event = NAMES[name] ?? (Object.hasOwn(EVENTS, name) ? name : undefined);
  if (event === undefined) return { cannot: `Cursor has no event ${op.event}` };
  if (op.matcher !== undefined && !MATCHED[event])
    return { cannot: `there is nothing a matcher could tell apart at ${event}` };
  const hook = {
    command: op.command,
    ...(op.matcher === undefined ? {} : { matcher: op.matcher }),
  };
  return {
    file: join(launch, HOOK_FILE),
    edit: (text) => {
      const versioned = withVersion(text);
      return typeof versioned === "string"
        ? addToJson(versioned, ["hooks", event], hook, { append: true, start: { version: 1 } })
        : versioned;
    },
  };
}

/** Cursor requires it. */
function withVersion(text: string): TextEdit {
  const data = text.trim() === "" ? null : jsonOf(text);
  return data && data.version === undefined ? addToJson(text, ["version"], 1) : text;
}

/** For another vendor, with `${NAME}` as they write a variable. */
export const asRun: NonNullable<HarnessAdapter["asRun"]> = (node) => {
  const raw = isRecord(node.raw) ? node.raw : {};
  if (node.kind === "mcpServer") {
    let own = false;
    const shared = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(shared);
      if (isRecord(value))
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shared(item)]));
      if (typeof value !== "string") return value;
      return value.replace(REFERENCE, (whole, name: string) => {
        const variable = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(name)?.[1];
        if (variable) return `\${${variable}}`;
        own ||= name.startsWith("env:") || OF_CURSOR.test(name);
        return whole;
      });
    };
    const entry = shared(raw) as Json;
    if (own) return { cannot: "it has a variable that only Cursor fills in, such as the folder" };
    return sharedServer(node.name, entry, {
      envFile: "it takes more variables from this file, and the copy does not get them",
      auth: "it signs in with an account of its own; do that anew in the other tool",
    });
  }
  const event = OF_CLAUDE[node.rawEvent] ?? node.rawEvent;
  if (!SHARED.has(event))
    return { cannot: `at ${node.rawEvent} Cursor tells a script something of its own` };
  const { matcher: _, ...hook } = raw;
  const shared = sharedHook(
    { ...node, raw: hook },
    {
      reasons: {
        failClosed: "with it a hook that fails blocks the call; the copy may let it through",
        loop_limit:
          "it limits how often the hook may send the agent on; the copy has no such limit",
      },
    },
  );
  if ("left" in shared && shared.run.kind === "hook" && /CURSOR_/.test(shared.run.command))
    shared.left.push({
      what: "a variable CURSOR_…",
      reason: "only Cursor sets it; in the copy it is empty",
    });
  return shared;
};
