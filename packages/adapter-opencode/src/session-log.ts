import { posix } from "node:path";
import {
  asObject,
  digestOf,
  type JsonObject,
  type RunName,
  shellReadPaths,
  utf8Size,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { VENDOR } from "./common.ts";
import type { MessageRow, PartRow, SessionRow, Tree } from "./database.ts";

/**
 * Turns the rows of a session into trace events. A row is reduced to facts as
 * soon as it is read, so the texts of tools do not stay in memory; the events
 * are made from the facts of all rows, as a row says neither the turn it
 * belongs to nor the subagent. OpenCode changes rows while a call goes on: the
 * new facts of a row replace the old ones.
 *
 * Privacy: tool arguments and results are reduced to sizes and digests; only
 * names, file paths and error messages of the session are kept.
 */

const MAIN = "main";

type Fields = JsonObject & { type: TraceEvent["type"] };

/** Something a row says, at a time. */
interface Fact {
  at: number;
  /** Names it among all of the session, also when the row is read again. */
  key: string;
  event?: Fields;
  /** What a call was asked to do. */
  text?: string;
  /** A part of what the user typed; those of one message have the same `key`. */
  prompt?: string;
  /** Tokens of a model call, written at the end: it began before the calls of the same `step`. */
  step?: string;
  /** The model call that wrote a summary: what it read is not the context of the session. */
  summary?: boolean;
  /** A subagent was started, or gave its result. */
  child?: { id: string; agent?: string; name?: string; callId: string };
  returned?: { id: string; callId?: string };
  /** The context was summarised. Version 1 has the reason in the message `asked`. */
  compacted?: { trigger?: string; asked?: string };
}

/** An event with what a follower needs to send it. */
export interface Told {
  key: string;
  event: TraceEvent;
  text?: string;
  run?: RunName;
}

export interface TypedPrompt {
  turn: number;
  ts: string;
  text: string;
}

const obj = asObject;
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const int = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : undefined;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const iso = (at: number): string => new Date(at).toISOString();
const absolute = (path: string, dir: string): string =>
  /^(?:~|[A-Za-z]:)?[/\\]/.test(path)
    ? path
    : posix.join(dir.replace(/\\/g, "/"), path.replace(/\\/g, "/"));

/** Version 1 calls the shell bash. */
const SHELLS = ["shell", "bash"];
const PATCHES = ["patch", "apply_patch"];
const SUBAGENTS = ["subagent", "task"];

/** The argument that says what a call was asked to do. */
const INPUT_TEXT = new Map([
  ...SHELLS.map((tool) => [tool, "command"] as const),
  ...SUBAGENTS.map((tool) => [tool, "description"] as const),
  ["grep", "pattern"],
  ["glob", "pattern"],
  ["webfetch", "url"],
  ["websearch", "query"],
  ["execute", "code"],
]);

/** How version 1 says that a call was not allowed; version 2 has a type for it. */
const REFUSED = /^The user (?:rejected permission|has specified a rule which prevents you)/;
/** The result of a subagent of version 1 that worked in the background. */
const TASK_RESULT = /^<task id="([^"]+)" state="(?:completed|error)">/;

/** The name of an MCP server as OpenCode puts it before those of its tools. */
const inToolName = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, "_");

/** A call of a tool, in the words of both versions. */
interface Call {
  id: string;
  message: string;
  tool: string;
  status: string;
  input: JsonObject;
  output: string;
  refused: boolean;
  metadata: JsonObject;
  start: number;
  end: number;
}

function callOf({ id, message, created, updated, data }: PartRow): Call | undefined {
  const tool = str(data.tool) ?? str(data.name);
  const state = obj(data.state);
  const status = str(state?.status);
  // Before that the arguments are still being written.
  if (!tool || !state || !status || !["running", "completed", "error"].includes(status))
    return undefined;
  const time = { ...obj(data.time), ...obj(state.time) };
  const error = obj(state.error);
  const said = list(state.content).flatMap((item) => str(obj(item)?.text) ?? []);
  return {
    id,
    message,
    tool,
    status,
    input: obj(state.input) ?? {},
    output: str(state.output) ?? str(state.error) ?? str(error?.message) ?? said.join("\n"),
    refused: error?.type === "permission.rejected" || REFUSED.test(str(state.error) ?? ""),
    metadata: obj(state.metadata) ?? {},
    start: int(time.start) ?? int(time.ran) ?? int(time.created) ?? created,
    end: int(time.end) ?? int(time.completed) ?? updated,
  };
}

function pathsOf({ tool, input, metadata }: Call, dir: string): string[] {
  const from = absolute(str(input.workdir) ?? ".", dir);
  const command = SHELLS.includes(tool) ? str(input.command) : undefined;
  if (command) return shellReadPaths(command).map((path) => absolute(path, from));
  const named = PATCHES.includes(tool)
    ? list(metadata.files).flatMap((item) => {
        const file = obj(item);
        return [file?.filePath, file?.movePath, file?.file].flatMap((path) => str(path) ?? []);
      })
    : [str(input.filePath) ?? str(input.path)].flatMap((path) => path ?? []);
  return named.map((path) => absolute(path, dir));
}

export class SessionLog {
  private readonly sessions = new Map<string, SessionRow>();
  /** Facts by row, those of one session together. */
  private readonly facts = new Map<string, Map<string, Fact[]>>();
  /** What the parts of a message have to know of it. */
  private readonly messages = new Map<
    string,
    { user: boolean; model: string; summary: boolean; created: number }
  >();
  /** The names of MCP servers, longest first: `a_b` before `a`. */
  private readonly servers: { name: string; prefix: string }[];

  constructor(
    readonly tree: Tree,
    servers: readonly string[] = [],
  ) {
    this.servers = servers
      .map((name) => ({ name, prefix: inToolName(name) }))
      .sort((a, b) => b.prefix.length - a.prefix.length);
    this.know(tree.sessions);
  }

  /** The sessions of the tree as they are now; one of a new subagent may have come. */
  know(sessions: readonly SessionRow[]): void {
    for (const session of sessions) this.sessions.set(session.id, session);
  }

  /** How many rows it has read, each counted once. */
  get size(): number {
    return [...this.facts.values()].reduce((sum, rows) => sum + rows.size, 0);
  }

  private keep(session: string, row: string, facts: Fact[]): void {
    let rows = this.facts.get(session);
    if (!rows) {
      rows = new Map();
      this.facts.set(session, rows);
    }
    rows.set(row, facts);
  }

  // ---------- rows ----------

  message(row: MessageRow): void {
    this.keep(
      row.session,
      row.id,
      this.tree.version === 1 ? this.oldMessage(row) : this.newMessage(row),
    );
  }

  part(row: PartRow): void {
    const call = callOf(row);
    const facts = call
      ? this.call(call, row.session)
      : this.tree.version === 1
        ? this.oldPart(row)
        : [];
    this.keep(row.session, row.id, facts);
  }

  private error(row: MessageRow, at: number, error: JsonObject | undefined): Fact[] {
    if (!error) return [];
    const message = str(error.message) ?? str(obj(error.data)?.message) ?? "";
    return [
      {
        at,
        key: `${row.id}:error`,
        event: {
          type: "error",
          errorType: str(error.type) ?? str(error.name) ?? "session",
          message: message.slice(0, 300),
        },
      },
    ];
  }

  /** OpenCode counts cached tokens and those of reasoning apart; the schema keeps the latter in the output. */
  private modelCall(
    key: string,
    at: number,
    model: string,
    tokens: JsonObject | undefined,
    more: { step?: string; summary?: boolean; durationMs?: number } = {},
  ): Fact[] {
    const cache = obj(tokens?.cache);
    const inputTokens = int(tokens?.input) ?? 0;
    const outputTokens = (int(tokens?.output) ?? 0) + (int(tokens?.reasoning) ?? 0);
    const cachedTokens = int(cache?.read) ?? 0;
    const cacheWriteTokens = int(cache?.write) ?? 0;
    // One that was stopped has no numbers.
    if (inputTokens + outputTokens + cachedTokens + cacheWriteTokens === 0) return [];
    const { durationMs, ...rest } = more;
    return [
      {
        at,
        key: `${key}:model`,
        event: {
          type: "model.call",
          model,
          inputTokens,
          outputTokens,
          cachedTokens,
          cacheWriteTokens,
          ...(durationMs === undefined ? {} : { durationMs }),
        },
        ...rest,
      },
    ];
  }

  /** Version 1: a message has a role, and all it says is in its parts. */
  private oldMessage(row: MessageRow): Fact[] {
    const { id, created, updated, data } = row;
    const summary = data.summary === true;
    this.messages.set(id, {
      user: data.role === "user",
      model: str(data.modelID) ?? "unknown",
      summary,
      created,
    });
    if (data.role !== "assistant") return [];
    const end = int(obj(data.time)?.completed);
    const facts = this.error(row, end ?? updated, obj(data.error));
    const asked = str(data.parentID);
    if (summary && end !== undefined && facts.length === 0)
      facts.push({
        at: end,
        key: `${id}:compacted`,
        compacted: asked ? { asked } : {},
      });
    return facts;
  }

  private oldPart({ id, message: of, created, data }: PartRow): Fact[] {
    const message = this.messages.get(of);
    if (!message) return [];
    if (data.type === "step-finish")
      return this.modelCall(id, created, message.model, obj(data.tokens), {
        step: of,
        summary: message.summary,
      });
    if (!message.user) return [];
    if (data.type === "compaction")
      return [
        {
          at: created,
          key: `${of}:asked`,
          compacted: { trigger: data.auto === true ? "auto" : "manual" },
        },
      ];
    const text = str(data.text);
    if (data.type !== "text" || !text || data.ignored === true) return [];
    // What OpenCode says in place of the user.
    if (data.synthetic === true) {
      const child = TASK_RESULT.exec(text)?.[1];
      return child ? [{ at: created, key: `${id}:returned`, returned: { id: child } }] : [];
    }
    return [{ at: message.created, key: `${of}:prompt`, prompt: text }];
  }

  /** Version 2: a message has a type, and only the parts of an answer stand apart. */
  private newMessage(row: MessageRow): Fact[] {
    const { id, created, updated, data, type } = row;
    const model = str(obj(data.model)?.id) ?? "unknown";
    switch (type) {
      case "user":
        return [
          { at: created, key: `${id}:prompt`, prompt: str(data.text) ?? "" },
          // Skills the user put into the prompt.
          ...list(data.skills).flatMap((item, i): Fact[] => {
            const skill = str(obj(item)?.name);
            if (!skill) return [];
            return [
              {
                at: created,
                key: `${id}:skill:${i}`,
                event: { type: "skill.invoked", skill, by: "user" },
              },
            ];
          }),
        ];
      case "skill": {
        const skill = str(data.name) ?? str(data.skill);
        if (!skill) return [];
        return [
          { at: created, key: `${id}:skill`, event: { type: "skill.invoked", skill, by: "user" } },
        ];
      }
      case "assistant": {
        const time = obj(data.time);
        const end = int(time?.streamed) ?? int(time?.completed) ?? updated;
        return [
          ...this.modelCall(id, end, model, obj(data.tokens), {
            step: id,
            durationMs: Math.max(0, end - created),
          }),
          ...this.error(row, int(time?.completed) ?? end, obj(data.error)),
        ];
      }
      case "synthetic": {
        const metadata = obj(data.metadata);
        const child = metadata?.source === "subagent" ? str(metadata.childID) : undefined;
        if (child) return [{ at: created, key: `${id}:returned`, returned: { id: child } }];
        return this.loaded(id, created, obj(metadata?.instruction)?.paths);
      }
      case "compaction": {
        if (data.status === "failed") return this.error(row, created, obj(data.error));
        if (data.status !== "completed") return [];
        const trigger = str(data.reason);
        return [
          ...this.modelCall(id, created, model, obj(data.tokens), { summary: true }),
          { at: created, key: `${id}:compacted`, compacted: trigger ? { trigger } : {} },
        ];
      }
      default:
        return [];
    }
  }

  /** Instructions of a directory, which OpenCode adds once a file in it is read. */
  private loaded(id: string, at: number, paths: unknown): Fact[] {
    return list(paths).flatMap((path, i): Fact[] => {
      const file = str(path);
      if (!file) return [];
      return [
        {
          at,
          key: `${id}:loaded:${i}`,
          event: { type: "instruction.loaded", reason: "lazy-path", file },
        },
      ];
    });
  }

  private call(call: Call, session: string): Fact[] {
    const { id, message, tool, status, input, metadata, start, end, refused } = call;
    const callId = id;
    const facts: Fact[] = [];
    const add = (at: number, name: string, event: Fields, text?: string) =>
      facts.push({ at, key: `${id}:${name}`, event, ...(text ? { text } : {}) });
    const paths = pathsOf(call, this.sessions.get(session)?.directory ?? "");
    add(
      start,
      "call",
      {
        type: "tool.call",
        callId,
        tool,
        inputDigest: digestOf(input),
        ...(paths.length > 0 ? { paths } : {}),
      },
      str(input[INPUT_TEXT.get(tool) ?? ""]),
    );
    for (const fact of facts) fact.step = message;

    const own = this.servers.find(({ prefix }) => tool.startsWith(`${prefix}_`));
    if (own && !refused)
      add(start, "mcp", {
        type: "mcp.call",
        server: own.name,
        tool: tool.slice(own.prefix.length + 1),
        callId,
      });
    // Version 2 has its model write a script that calls the tools of servers.
    for (const [i, item] of (tool === "execute" ? list(metadata.toolCalls) : []).entries()) {
      const name = str(obj(item)?.tool) ?? "";
      const dot = name.indexOf(".");
      const server = name.slice(0, dot);
      if (dot <= 0) continue;
      add(start, `mcp:${i}`, {
        type: "mcp.call",
        server: this.servers.find(({ prefix }) => prefix === server)?.name ?? server,
        tool: name.slice(dot + 1),
        callId,
      });
    }
    if (tool === "skill" && status === "completed") {
      const skill = str(metadata.name) ?? str(input.name) ?? str(input.id);
      if (skill) add(start, "skill", { type: "skill.invoked", skill, by: "model", callId });
    }
    const child = SUBAGENTS.includes(tool)
      ? (str(metadata.sessionId) ?? str(metadata.sessionID))
      : undefined;
    if (child) {
      const agent = str(input.subagent_type) ?? str(input.agent);
      const name = str(input.description);
      facts.push({
        at: start,
        key: `${id}:child`,
        child: { id: child, callId, ...(agent ? { agent } : {}), ...(name ? { name } : {}) },
      });
    }
    if (status === "running") return facts;

    facts.push(...this.loaded(id, end, tool === "read" ? metadata.loaded : undefined));
    // A command that fails is a success of the tool.
    const failed = status === "error" || !!int(metadata.exit);
    add(end, "result", {
      type: "tool.result",
      callId,
      tool,
      status: refused ? "denied" : failed ? "error" : "ok",
      resultBytes: utf8Size(call.output),
      durationMs: Math.max(0, end - start),
    });
    // Version 1 waits for a subagent, unless it is sent to the background.
    if (child && tool === "task" && metadata.background !== true)
      facts.push({ at: end, key: `${id}:returned`, returned: { id: child, callId } });
    return facts;
  }

  // ---------- events ----------

  /** The events of all rows so far, in the order of time and without `session.end`. */
  events(): { told: Told[]; prompts: TypedPrompt[] } {
    const [root] = this.tree.sessions;
    if (!root) return { told: [], prompts: [] };
    const told: (Told & { at: number })[] = [];
    const prompts: TypedPrompt[] = [];
    /** The agents by their session, with the turn they were started in and when. */
    const agents = new Map<string, { name: string; path: string[]; turn?: number; at: number }>();
    agents.set(root.id, { name: MAIN, path: [MAIN], at: root.created });

    const tell = (
      { at, key, text }: Pick<Fact, "at" | "key" | "text">,
      agent: { path: string[]; turn?: number },
      event: Fields,
      run?: RunName,
    ) =>
      told.push({
        at,
        key,
        event: {
          sessionId: root.id,
          vendor: VENDOR,
          origin: "observed",
          refs: [],
          ts: iso(at),
          ...(agent.turn === undefined ? {} : { turn: agent.turn }),
          agentPath: agent.path,
          ...event,
        } as unknown as TraceEvent,
        ...(text ? { text } : {}),
        ...(run ? { run } : {}),
      });

    const sessions = [...this.sessions.values()];
    for (const session of sessions) {
      const agent = agents.get(session.id);
      if (!agent) continue;
      const facts = this.factsOf(session.id);
      const reasons = new Map(facts.map((fact) => [fact.key, fact.compacted?.trigger]));
      const children = sessions.filter(({ parent }) => parent === session.id);
      const start = (child: SessionRow, by?: Fact): void => {
        const known = agents.get(child.id);
        const name = known?.name ?? child.agent ?? by?.child?.agent ?? "agent";
        // One that is asked again works on in the same session; a new one is made
        // shortly before the call that starts it is written.
        const at = by ? Math.max(by.at, known ? 0 : child.created) : child.created;
        if (!known)
          agents.set(child.id, {
            name,
            path: [...agent.path, `${name}#${child.id}`],
            ...(agent.turn === undefined ? {} : { turn: agent.turn }),
            at,
          });
        const callId = by?.child?.callId;
        const run = by?.child?.name;
        tell(
          { at, key: known ? `${by?.key}:spawned` : `${child.id}:spawned` },
          agent,
          {
            type: "agent.spawned",
            agent: name,
            agentId: child.id,
            ...(callId ? { callId } : {}),
          },
          run ? { name: run } : undefined,
        );
      };

      /** Tokens the model had before it at its last call. */
      let context = 0;
      for (const fact of facts) {
        if (fact.prompt !== undefined && session === sessions[0]) {
          agent.turn = (agent.turn ?? 0) + 1;
          tell(fact, agent, { type: "prompt.submitted", bytes: utf8Size(fact.prompt) });
          prompts.push({ turn: agent.turn, ts: iso(fact.at), text: fact.prompt });
        }
        if (fact.event) tell(fact, agent, fact.event);
        if (fact.event?.type === "model.call" && !fact.summary) {
          const { inputTokens, outputTokens, cachedTokens, cacheWriteTokens } = fact.event;
          context = [inputTokens, outputTokens, cachedTokens, cacheWriteTokens]
            .map(Number)
            .reduce((sum, n) => sum + n, 0);
        }
        const child = fact.child && children.find(({ id }) => id === fact.child?.id);
        if (child) start(child, fact);
        if (fact.returned) {
          const from = agents.get(fact.returned.id);
          if (from)
            tell(fact, agent, {
              type: "agent.returned",
              agent: from.name,
              agentId: fact.returned.id,
              ...(fact.returned.callId ? { callId: fact.returned.callId } : {}),
              durationMs: Math.max(0, fact.at - from.at),
            });
        }
        if (fact.compacted && fact.event === undefined && !fact.key.endsWith(":asked")) {
          const trigger = fact.compacted.trigger ?? reasons.get(`${fact.compacted.asked}:asked`);
          tell(fact, agent, {
            type: "context.compacted",
            tokensBefore: context,
            ...(trigger === "auto" || trigger === "manual" ? { trigger } : {}),
          });
        }
      }
      // The call that started it may not say so yet.
      for (const child of children) if (!agents.has(child.id)) start(child);
    }

    const model = told.find(({ event }) => event.type === "model.call")?.event;
    const first = {
      type: "session.start" as const,
      from: "log",
      cwd: root.directory,
      ...(root.version ? { vendorVersion: root.version } : {}),
      ...(model?.type === "model.call" ? { model: model.model } : {}),
    };
    const rest = told.splice(0).sort((a, b) => a.at - b.at);
    tell({ at: root.created, key: "start" }, { path: [MAIN] }, first);
    return { told: [...told, ...rest], prompts };
  }

  /** What the rows of a session say, in the order of time. */
  private factsOf(session: string): Fact[] {
    const all = [...(this.facts.get(session)?.values() ?? [])].flat();
    const calls = new Map<string, number>();
    for (const { step, at, event } of all)
      if (step && event?.type === "tool.call") calls.set(step, Math.min(at, calls.get(step) ?? at));
    const facts: Fact[] = [];
    const typed = new Map<string, Fact>();
    for (const fact of all) {
      const known = fact.prompt === undefined ? undefined : typed.get(fact.key);
      if (known) {
        known.prompt = `${known.prompt}\n${fact.prompt}`;
        continue;
      }
      const copy = { ...fact };
      if (fact.prompt !== undefined) typed.set(fact.key, copy);
      // The tools of a step start while its answer is still being written.
      if (fact.step && fact.event?.type === "model.call")
        copy.at = Math.min(fact.at, calls.get(fact.step) ?? fact.at);
      facts.push(copy);
    }
    const rank = ({ event }: Fact) => (event?.type === "model.call" ? 0 : 1);
    return facts.sort((a, b) => a.at - b.at || rank(a) - rank(b));
  }
}
