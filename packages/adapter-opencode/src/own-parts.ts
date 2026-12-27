import { fieldsOutsideIR, type HarnessAdapter, matchesIn } from "@daedalyze/adapter-kit";

/** Fields that hold the text, which goes along by itself. */
const TEXT = ["prompt", "system", "template"];

/** What OpenCode puts into the text of a command: arguments, output of a command, files. */
const IN_COMMANDS = [
  /\$(?:ARGUMENTS\b|[1-9]\d*)/g,
  /!`[^`\n]+`/g,
  /(?<![\w`])@(?:~\/|\.{1,2}\/)?[\w-][\w./-]*\.\w+\b/g,
];

/**
 * What of a component only OpenCode understands. The rights and the mode of an
 * agent matter most: without them it may do more elsewhere.
 */
export const ownParts: NonNullable<HarnessAdapter["ownParts"]> = (node, text) => {
  const weaker = node.ext?.mergedFields;
  // Agents of other tools are subagents anyway.
  const isSubagent = node.kind === "agent" && node.ext?.mode === "subagent";
  return {
    fields: [
      ...fieldsOutsideIR(node, TEXT),
      // The names of tools are a map here, which the IR has no place for.
      ...(node.kind === "agent" && isMap(node.raw, "tools") ? ["tools"] : []),
      ...(Array.isArray(weaker) ? weaker.map(String) : []),
    ].filter((field) => field !== "mode" || !isSubagent),
    syntax: node.kind === "command" ? matchesIn(text, IN_COMMANDS) : [],
  };
};

const isMap = (raw: unknown, key: string): boolean =>
  typeof raw === "object" && raw !== null && key in raw;
