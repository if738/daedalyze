import { createHash } from "node:crypto";
import type { TraceEvent } from "@daedalyze/ir";
import { orderEvents } from "./trace.ts";

/**
 * A session as OpenTelemetry spans, in the JSON encoding of OTLP: agents, model
 * calls and tool calls are spans, everything else is an event on the span it
 * belongs to. The OpenTelemetry SDK is not used: it traces what runs now, with
 * random ids, and this is a log of what ran.
 *
 * Names follow the GenAI semantic conventions; what they have no name for is
 * under `daedalyze.`. Nothing is made up: a call whose end is not logged is a
 * span without a length. Paths, commands and messages stay out.
 */

/** Release of github.com/open-telemetry/semantic-conventions-genai the names are from. */
export const GEN_AI_CONVENTIONS = "0.1.0";

type AnyValue = { stringValue: string } | { intValue: string } | { boolValue: boolean };
interface KeyValue {
  key: string;
  value: AnyValue;
}
interface OtlpEvent {
  timeUnixNano: string;
  name: string;
  attributes: KeyValue[];
}
export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  /** 1: internal, 3: client. */
  kind: 1 | 3;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: KeyValue[];
  events: OtlpEvent[];
  status: { code: 0 | 2 };
}
/** An `ExportTraceServiceRequest`. */
export interface OtlpTraces {
  resourceSpans: {
    resource: { attributes: KeyValue[] };
    scopeSpans: {
      scope: { name: string; version: string; attributes: KeyValue[] };
      spans: OtlpSpan[];
    }[];
  }[];
}

type Of<T extends TraceEvent["type"]> = Extract<TraceEvent, { type: T }>;
type Attributes = Record<string, string | number | boolean | undefined>;

const idOf = (bytes: number, parts: readonly unknown[]): string =>
  createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, bytes * 2);

const nano = (ms: number): string => (BigInt(Math.round(ms)) * 1_000_000n).toString();

const attributesOf = (given: Attributes): KeyValue[] =>
  Object.entries(given).flatMap(([key, value]): KeyValue[] => {
    if (value === undefined) return [];
    if (typeof value === "string") return [{ key, value: { stringValue: value } }];
    if (typeof value === "boolean") return [{ key, value: { boolValue: value } }];
    return [{ key, value: { intValue: String(Math.round(value)) } }];
  });

interface Draft {
  id: string;
  parent?: Draft;
  name: string;
  kind: 1 | 3;
  start: number;
  end: number;
  attributes: Attributes;
  events: { at: number; name: string; attributes: Attributes }[];
}

const FAILED = "error.type";
const keyOf = (...parts: unknown[]): string => JSON.stringify(parts);

/** The spans of one session. `tool` is the version of Daedalyze that writes them. */
export function otlpTraces(
  session: { vendor: string; sessionId: string; events: readonly TraceEvent[] },
  tool: string,
): OtlpTraces {
  const { vendor, sessionId } = session;
  const events = orderEvents(session.events.filter((e) => Number.isFinite(Date.parse(e.ts))));
  const start = events.find((e): e is Of<"session.start"> => e.type === "session.start");
  const first = Date.parse(events[0]?.ts ?? "") || 0;
  const drafts: Draft[] = [];
  /** The id is made of what the span is about, so that the same session gives the same ids. */
  const add = (about: readonly unknown[], draft: Omit<Draft, "id" | "events">): Draft => {
    const made = { ...draft, id: idOf(8, [vendor, sessionId, ...about]), events: [] };
    drafts.push(made);
    return made;
  };
  const counts = new Map<string, number>();
  const nth = (...what: unknown[]): number => {
    const n = counts.get(keyOf(what)) ?? 0;
    counts.set(keyOf(what), n + 1);
    return n;
  };

  const root = add(["agent"], {
    name: "invoke_agent",
    kind: 1,
    start: first,
    end: first,
    attributes: {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.conversation.id": sessionId,
      "gen_ai.request.model": start?.model,
    },
  });
  const spawned = new Map(
    events.flatMap((e) => (e.type === "agent.spawned" && e.agentId ? [[e.agentId, e]] : [])),
  );
  /** Calls by agent and call id; the last one, where an id comes again. */
  const calls = new Map<string, Draft>();
  const agents = new Map<string, Draft>();
  /** The call that started an agent, by the agent's id. */
  const callers = new Map<string, { path: readonly string[]; call: Draft }>();

  function agentAt(path: readonly string[], at: number): Draft {
    if (path.length <= 1) return root;
    const known = agents.get(keyOf(path));
    if (known) return known;
    const last = path.at(-1) ?? "";
    const hash = last.indexOf("#");
    const agentId = hash < 0 ? undefined : last.slice(hash + 1);
    const name =
      (agentId && spawned.get(agentId)?.agent) || (hash < 0 ? last : last.slice(0, hash));
    const agent = add(["agent", path], {
      parent: agentAt(path.slice(0, -1), at),
      name: `invoke_agent ${name}`,
      kind: 1,
      start: at,
      end: at,
      attributes: {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": name,
        "gen_ai.agent.id": agentId,
        "gen_ai.conversation.id": sessionId,
      },
    });
    agents.set(keyOf(path), agent);
    return agent;
  }

  for (const event of events) {
    const at = Date.parse(event.ts);
    // The vendor logs a call of the model, and a result, when it is over.
    const length = "durationMs" in event ? (event.durationMs ?? 0) : 0;
    const path = event.agentPath;
    const agent = agentAt(path, at);
    const callId = "callId" in event ? event.callId : undefined;
    const call = callId === undefined ? undefined : calls.get(keyOf(path, callId));
    const isWork = event.type === "model.call" || (event.type === "tool.result" && !call);
    for (const span of [root, agent]) {
      span.start = Math.min(span.start, isWork ? at - length : at);
      span.end = Math.max(span.end, at);
    }
    const common: Attributes = {
      "gen_ai.conversation.id": sessionId,
      "gen_ai.agent.name": agent.attributes["gen_ai.agent.name"],
    };
    const note = (attributes: Attributes) =>
      (call ?? agent).events.push({ at, name: `daedalyze.${event.type}`, attributes });

    switch (event.type) {
      case "session.start":
      case "session.end":
        break;
      case "model.call": {
        const { inputTokens, cachedTokens = 0, cacheWriteTokens = 0 } = event;
        add(["model", path, nth("model", path)], {
          parent: agent,
          name: `chat ${event.model}`,
          kind: 3,
          start: at - length,
          end: at,
          attributes: {
            "gen_ai.operation.name": "chat",
            "gen_ai.request.model": event.model,
            ...common,
            // The conventions count the cache in, the events keep it apart.
            "gen_ai.usage.input_tokens": inputTokens + cachedTokens + cacheWriteTokens,
            "gen_ai.usage.output_tokens": event.outputTokens,
            "gen_ai.usage.cache_read.input_tokens": cachedTokens || undefined,
            "gen_ai.usage.cache_write.input_tokens": cacheWriteTokens || undefined,
          },
        });
        break;
      }
      case "tool.call":
      case "tool.result": {
        const isCall = event.type === "tool.call";
        let span = isCall ? undefined : call;
        if (!span) {
          span = add(["tool", path, event.callId, nth("tool", path, event.callId)], {
            parent: agent,
            name: `execute_tool ${event.tool}`,
            kind: 1,
            start: isCall ? at : at - length,
            end: at,
            attributes: {
              "gen_ai.operation.name": "execute_tool",
              "gen_ai.tool.name": event.tool,
              "gen_ai.tool.call.id": event.callId,
              ...common,
            },
          });
          calls.set(keyOf(path, event.callId), span);
        }
        if (event.type === "tool.call") {
          span.attributes["daedalyze.tool.unfinished"] = true;
          break;
        }
        span.end = Math.max(span.start, at);
        span.attributes["daedalyze.tool.unfinished"] = undefined;
        span.attributes["daedalyze.tool.result.bytes"] = event.resultBytes;
        span.attributes["daedalyze.tool.result.tokens"] = event.resultTokens;
        if (event.status !== "ok")
          span.attributes[FAILED] = event.status === "denied" ? "denied" : "_OTHER";
        break;
      }
      case "agent.spawned":
        if (!call) {
          note({ "gen_ai.transfer.target.name": event.agent });
          break;
        }
        call.attributes["gen_ai.transfer.target.name"] = event.agent;
        if (event.agentId) callers.set(event.agentId, { path, call });
        break;
      case "agent.returned":
        note({
          "gen_ai.transfer.target.name": event.agent,
          "daedalyze.agent.returned_tokens": event.returnedTokens,
          "daedalyze.agent.total_tokens": event.totalTokens,
          "daedalyze.duration_ms": event.durationMs,
        });
        break;
      case "skill.invoked":
        if (call) {
          call.attributes["gen_ai.skill.name"] = event.skill;
          call.name = `execute_tool ${call.attributes["gen_ai.tool.name"]} ${event.skill}`;
        } else note({ "gen_ai.skill.name": event.skill, "daedalyze.skill.by": event.by });
        break;
      case "mcp.call":
        if (call) call.attributes["daedalyze.mcp.server"] = event.server;
        else note({ "daedalyze.mcp.server": event.server, "gen_ai.tool.name": event.tool });
        break;
      case "hook.fired":
        note({
          "daedalyze.hook.event": event.rawEvent,
          "daedalyze.hook.decision": event.decision,
          "daedalyze.hook.exit_code": event.exitCode,
          "daedalyze.duration_ms": event.durationMs,
        });
        break;
      case "prompt.submitted":
        note({ "daedalyze.prompt.bytes": event.bytes, "daedalyze.prompt.tokens": event.tokens });
        break;
      case "instruction.loaded":
        note({ "daedalyze.instruction.reason": event.reason });
        break;
      case "context.compacted":
        note({
          "daedalyze.context.tokens_before": event.tokensBefore,
          "daedalyze.context.tokens_after": event.tokensAfter,
          "daedalyze.context.trigger": event.trigger,
        });
        break;
      case "permission.requested":
        note({
          "gen_ai.tool.name": event.tool,
          "daedalyze.permission.decision": event.decision,
        });
        break;
      case "error":
        // The message may hold anything.
        note({ [FAILED]: event.errorType });
    }
  }

  // Only now: the log of an agent may be read, or be dated, before the call that started it.
  for (const [key, agent] of agents) {
    const path = (JSON.parse(key) as [string[]])[0];
    const caller = callers.get(String(agent.attributes["gen_ai.agent.id"]));
    if (caller && keyOf(caller.path) === keyOf(path.slice(0, -1))) agent.parent = caller.call;
  }

  const traceId = idOf(16, [vendor, sessionId]);
  const spans = drafts.map(
    (d): OtlpSpan => ({
      traceId,
      spanId: d.id,
      ...(d.parent ? { parentSpanId: d.parent.id } : {}),
      name: d.name,
      kind: d.kind,
      startTimeUnixNano: nano(d.start),
      endTimeUnixNano: nano(d.end),
      attributes: attributesOf(d.attributes),
      events: d.events.map((e) => ({
        timeUnixNano: nano(e.at),
        name: e.name,
        attributes: attributesOf(e.attributes),
      })),
      status: { code: d.attributes[FAILED] === undefined ? 0 : 2 },
    }),
  );
  return {
    resourceSpans: [
      {
        resource: {
          attributes: attributesOf({
            "service.name": vendor,
            "service.version": start?.vendorVersion,
          }),
        },
        scopeSpans: [
          {
            scope: {
              name: "daedalyze",
              version: tool,
              attributes: attributesOf({ "daedalyze.gen_ai_conventions": GEN_AI_CONVENTIONS }),
            },
            spans,
          },
        ],
      },
    ],
  };
}

/** On one line: the file receiver of the OpenTelemetry Collector reads a request a line. */
export const otlpText = (traces: OtlpTraces): string => `${JSON.stringify(traces)}\n`;
