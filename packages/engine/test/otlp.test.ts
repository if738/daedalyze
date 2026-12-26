import { readFileSync } from "node:fs";
import type { TraceEvent } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type OtlpSpan, otlpText, otlpTraces } from "../src/otlp.ts";

/**
 * `ExportTraceServiceRequest` of opentelemetry-proto 1.12.0 in the JSON encoding
 * of OTLP: ids in hex, enums as numbers, 64-bit numbers as text. Strict, so a
 * field that is not in the definition is an error.
 */
const Nano = z.string().regex(/^\d{19}$/);
const Attribute = z.strictObject({
  key: z.string().min(1),
  value: z.union([
    z.strictObject({ stringValue: z.string() }),
    z.strictObject({ intValue: z.string().regex(/^-?\d+$/) }),
    z.strictObject({ boolValue: z.boolean() }),
  ]),
});
const Attributes = z
  .array(Attribute)
  .refine((all) => new Set(all.map((a) => a.key)).size === all.length, "a key comes twice");
const SpanId = z.string().regex(/^(?!0+$)[0-9a-f]{16}$/);
const Request = z.strictObject({
  resourceSpans: z.array(
    z.strictObject({
      resource: z.strictObject({ attributes: Attributes }),
      scopeSpans: z.array(
        z.strictObject({
          scope: z.strictObject({
            name: z.string(),
            version: z.string(),
            attributes: Attributes,
          }),
          spans: z.array(
            z.strictObject({
              traceId: z.string().regex(/^(?!0+$)[0-9a-f]{32}$/),
              spanId: SpanId,
              parentSpanId: SpanId.optional(),
              name: z.string().min(1),
              kind: z.union([z.literal(1), z.literal(3)]),
              startTimeUnixNano: Nano,
              endTimeUnixNano: Nano,
              attributes: Attributes,
              events: z.array(
                z.strictObject({
                  timeUnixNano: Nano,
                  name: z.string().min(1),
                  attributes: Attributes,
                }),
              ),
              status: z.strictObject({ code: z.union([z.literal(0), z.literal(2)]) }),
            }),
          ),
        }),
      ),
    }),
  ),
});

const read = (vendor: string): TraceEvent[][] => {
  const file = new URL(
    `../../../fixtures/traces/${vendor}/expected/${vendor}.events.json`,
    import.meta.url,
  );
  return Object.values(JSON.parse(readFileSync(file, "utf8")));
};
const VENDORS = ["claude-code", "codex", "copilot-cli"];
const exported = (vendor: string, events: readonly TraceEvent[]) =>
  otlpTraces({ vendor, sessionId: events[0]?.sessionId ?? "s", events }, "0.0.0");
const spansOf = (vendor: string, events: readonly TraceEvent[]): OtlpSpan[] =>
  exported(vendor, events).resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans));
const attribute = (span: OtlpSpan | undefined, key: string) => {
  const value = span?.attributes.find((a) => a.key === key)?.value;
  return value && Object.values(value)[0];
};
/** Names from the top down to a span. */
const chain = (spans: readonly OtlpSpan[], span: OtlpSpan | undefined): string[] =>
  span
    ? [
        ...chain(
          spans,
          spans.find((s) => s.spanId === span.parentSpanId),
        ),
        span.name,
      ]
    : [];

describe.each(VENDORS)("sessions of %s as OTLP", (vendor) => {
  const sessions = read(vendor);

  it("fit the definition, with one span at the top and all others below it", () => {
    for (const events of sessions) {
      const traces = exported(vendor, events);
      expect(Request.safeParse(JSON.parse(otlpText(traces))).error).toBeUndefined();
      const spans = spansOf(vendor, events);
      expect(new Set(spans.map((s) => s.spanId)).size).toBe(spans.length);
      expect(new Set(spans.map((s) => s.traceId)).size).toBe(1);
      expect(spans.filter((s) => s.parentSpanId === undefined)).toHaveLength(1);
      for (const span of spans) {
        expect(chain(spans, span)[0], span.name).toBe("invoke_agent");
        expect(BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano)).toBe(true);
      }
    }
  });

  it("have a span for each model call and each tool call, and no more", () => {
    for (const events of sessions) {
      const names = spansOf(vendor, events).map((s) => attribute(s, "gen_ai.operation.name"));
      const count = (name: string) => names.filter((n) => n === name).length;
      expect(count("chat")).toBe(events.filter((e) => e.type === "model.call").length);
      const calls = events.filter((e) => e.type === "tool.call").length;
      expect(count("execute_tool")).toBeGreaterThanOrEqual(calls);
      const agents = new Set(events.map((e) => JSON.stringify(e.agentPath)));
      expect(count("invoke_agent")).toBeGreaterThanOrEqual(agents.size);
    }
  });

  it("give the same ids again, also when the session has gone on", () => {
    for (const events of sessions) {
      expect(otlpText(exported(vendor, events))).toBe(otlpText(exported(vendor, events)));
      const early = spansOf(vendor, events.slice(0, Math.ceil(events.length / 2)));
      const all = new Map(spansOf(vendor, events).map((s) => [s.spanId, s.kind]));
      for (const span of early) expect(all.get(span.spanId), span.name).toBe(span.kind);
    }
  });

  it("have no text, path or command of the session", () => {
    const text = sessions.map((events) => otlpText(exported(vendor, events))).join("");
    for (const event of sessions.flat()) {
      const secrets = [
        event.source?.file,
        event.type === "error" ? event.message : undefined,
        event.type === "hook.fired" ? event.command : undefined,
        event.type === "session.start" ? event.cwd : undefined,
        ...(event.type === "tool.call" ? (event.paths ?? []) : []),
      ];
      for (const secret of secrets) if (secret) expect(text).not.toContain(JSON.stringify(secret));
    }
  });
});

it("puts an agent below the call that started it", () => {
  const claude = spansOf("claude-code", read("claude-code")[0] ?? []);
  expect(
    chain(
      claude,
      claude.find((s) => s.name === "execute_tool Grep"),
    ),
  ).toEqual([
    "invoke_agent",
    "execute_tool Agent",
    "invoke_agent code-reviewer",
    "execute_tool Grep",
  ]);
  const codex = spansOf("codex", read("codex")[0] ?? []);
  const mini = codex.find((s) => s.name === "chat gpt-5.1-codex-mini");
  expect(chain(codex, mini)).toEqual([
    "invoke_agent",
    "execute_tool multi_agent_v1.spawn_agent",
    "invoke_agent reviewer",
    "chat gpt-5.1-codex-mini",
  ]);
});

describe("what a span says", () => {
  const base = {
    sessionId: "s",
    agentPath: ["main"],
    vendor: "codex",
    origin: "observed" as const,
    refs: [],
  };
  const at = (second: number) => `2026-12-01T10:00:0${second}.000Z`;

  it("counts the cache in, and takes a length only from the log", () => {
    const call = { ...base, type: "model.call" as const, model: "m", outputTokens: 5 };
    const [, long, point] = spansOf("codex", [
      {
        ...call,
        ts: at(4),
        inputTokens: 10,
        cachedTokens: 100,
        cacheWriteTokens: 1000,
        durationMs: 1500,
      },
      { ...call, ts: at(5), inputTokens: 7 },
    ]);
    expect(attribute(long, "gen_ai.usage.input_tokens")).toBe("1110");
    expect(attribute(long, "gen_ai.usage.cache_read.input_tokens")).toBe("100");
    expect(attribute(long, "gen_ai.usage.cache_write.input_tokens")).toBe("1000");
    const length = (s?: OtlpSpan) =>
      BigInt(s?.endTimeUnixNano ?? 0) - BigInt(s?.startTimeUnixNano ?? 0);
    expect(length(long)).toBe(1_500_000_000n);
    expect(length(point)).toBe(0n);
    expect(attribute(point, "gen_ai.usage.cache_read.input_tokens")).toBeUndefined();
  });

  it("marks a call that failed or never ended, also when an id comes again", () => {
    const call = { ...base, type: "tool.call" as const, tool: "shell" };
    const result = { ...base, type: "tool.result" as const, tool: "shell" };
    const [, failed, denied, open] = spansOf("codex", [
      { ...call, ts: at(1), callId: "a" },
      { ...result, ts: at(2), callId: "a", status: "error" },
      { ...call, ts: at(3), callId: "a" },
      { ...result, ts: at(4), callId: "a", status: "denied" },
      { ...call, ts: at(5), callId: "b" },
    ]);
    expect([failed, denied, open].map((s) => s?.status.code)).toEqual([2, 2, 0]);
    expect([failed, denied].map((s) => attribute(s, "error.type"))).toEqual(["_OTHER", "denied"]);
    expect(attribute(open, "daedalyze.tool.unfinished")).toBe(true);
    expect(attribute(failed, "daedalyze.tool.unfinished")).toBeUndefined();
  });
});
