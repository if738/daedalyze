# 2026-12-27: export of a session to OTLP

## What changed

- `dz trace export <id> --out <file>` writes an imported session as OTLP in JSON: `otlpTraces` in `packages/engine/src/otlp.ts`.
- Agents, model calls and tool calls are spans, everything else is an event on a span. A subagent is below the call that started it.

## How checked

- Tests with the sessions in `fixtures/traces` of Claude Code, Codex and Copilot CLI: a strict schema after opentelemetry-proto 1.12.0, one span at the
  top, nesting, the same ids from a second export and from a session that has gone on, no path, command or message in the file.
- Once by hand: all 12 exports read with the official Python definitions (`opentelemetry-proto` 1.46.2), which refuse unknown fields; also a large real
  session.
- Not opened in Langfuse, Phoenix or another tool: that needs an account or a server.

## Decisions

- The GenAI conventions have moved to a repository of their own. The names are from its release 0.1.0, not from the older ones in
  semantic-conventions: for example `cache_write` where it was `cache_creation`.
- The OpenTelemetry SDK named in the specification is not used. It has random ids and live clocks, and a dependency would be there for one JSON object.
- `gen_ai.provider.name` is required by the conventions and left out: no log names it, and a guess by the name of the model is wrong for Bedrock.
- A model call without a logged duration has no length. The time since the event before it would count waiting as work.
- Paths stay out, though the store has them: the file is made to be loaded somewhere else.

## Left

- Sending to a server (OTLP over HTTP) is not planned: Daedalyze has no network use of its own there. The Collector can read the file.
