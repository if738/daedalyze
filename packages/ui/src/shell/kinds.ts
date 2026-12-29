import { NEW_KINDS, type NewKind } from "@daedalyze/server/protocol";
import { kindLabel } from "../labels.ts";

/** What can be made: one component, a workflow of several agents, or the description of files that are there. */
export type MadeKind = NewKind | "workflow" | "source";

export const MADE_KINDS: readonly MadeKind[] = [...NEW_KINDS, "workflow", "source"];

export const madeLabel = (kind: MadeKind): string =>
  kind === "workflow" ? "Workflow" : kind === "source" ? "Custom harness" : kindLabel(kind);

/** `skill`, `MCP server`: the name inside a sentence. */
export const madeInText = (kind: MadeKind): string =>
  kind === "mcpServer" ? madeLabel(kind) : madeLabel(kind).toLowerCase();

/** The icon of a kind; a workflow has that of the Structure screen. */
export const madeIcon = (kind: MadeKind): string =>
  kind === "workflow" ? "structure" : kind === "source" ? "document" : kind;

/** What each is for, for somebody who has not made one yet. */
export const KIND_HINT: Record<MadeKind, string> = {
  skill: "Instructions for one kind of task. The model opens them when the task fits.",
  agent: "A helper with a context of its own that takes over a part of the work.",
  command: "A prompt that you start yourself, as /name.",
  instruction: "What the agents should always know about this repository, such as CLAUDE.md.",
  hook: "A command that runs by itself at an event, such as before a tool call.",
  mcpServer: "A server that gives the agents more tools.",
  workflow: "Several agents that share one task, with scenarios to test them.",
  source:
    "A harness you already have in a layout of your own, such as .ai/ or core/ and mcp/. The config will say what is in it.",
};
