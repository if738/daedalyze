import { type ContextPoint, defaultResolveContext, type LoadedItem } from "@daedalyze/adapter-kit";
import type { AgentNode, HarnessIR, IRNode } from "@daedalyze/ir";
import { isDeniedTo } from "./agents.ts";

const byId = (a: LoadedItem, b: LoadedItem): number =>
  a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;

const isDenied = (node: IRNode, agent: AgentNode | undefined): boolean =>
  agent ? isDeniedTo(node, agent.name) : node.ext?.deniedToMain === true;

function atStart(
  node: IRNode,
  agent: AgentNode | undefined,
): Pick<LoadedItem, "part" | "reason"> | null {
  if (node.load === "never") return null;
  switch (node.kind) {
    case "instruction":
      return node.load === "always" ? { part: "full", reason: "loaded at start" } : null;
    case "skill":
      return node.ext?.notListed || isDenied(node, agent)
        ? null
        : { part: "metadata", reason: "name and description are listed for selection" };
    case "agent":
      return node.ext?.notListed || agent?.ext?.hearsNone || isDenied(node, agent)
        ? null
        : { part: "metadata", reason: "description shown when choosing a subagent" };
    case "mcpServer":
      return node.ext?.codemode
        ? { part: "name", reason: "only the server is named; the model searches for its tools" }
        : { part: "full", reason: "tool definitions are loaded at start" };
    default:
      return null;
  }
}

/**
 * Context semantics of OpenCode (code of 2.6.7 and 1.19.6, compared with
 * recorded requests of both, see `test/reality`):
 *
 * - Main agent at start: the instructions in full, the text of the agent when the
 *   config gives it one, skills and subagents by name and description unless its
 *   permissions deny them. Version 2 gives of an MCP server only its name. Commands are the user's alone.
 * - Reading a file: the instructions of its directory and those above it.
 * - Subagent: its own text and the same instructions, skills and servers. It is
 *   also told of the subagents, in version 1 only when a permission rule speaks of
 *   them. The line that names itself in that list is not counted.
 */
export function resolveContext(ir: HarnessIR, at: ContextPoint): LoadedItem[] {
  const agent = ir.nodes.find(
    (node): node is AgentNode =>
      node.kind === "agent" && node.name === at.agent && node.load !== "never",
  );
  if (at.agent !== undefined && !agent) return [];
  if (at.phase !== "session-start") {
    const byNode = new Map(ir.nodes.map((node) => [node.id, node]));
    return defaultResolveContext(ir, at).filter(({ nodeId }) => {
      const node = byNode.get(nodeId);
      return node && node.load !== "never" && !(node.kind === "skill" && isDenied(node, agent));
    });
  }
  const own = agent ?? ir.nodes.find((node) => node.kind === "agent" && node.ext?.main === true);
  const items = ir.nodes.flatMap((node): LoadedItem[] => {
    if (node.id === own?.id)
      return node.ext?.noText || node.load === "never"
        ? []
        : [
            {
              nodeId: node.id,
              part: "full",
              reason: agent ? "instructions of the agent" : "instructions of the main agent",
              origin: "computed",
            },
          ];
    const item = atStart(node, agent);
    return item ? [{ nodeId: node.id, ...item, origin: "computed" }] : [];
  });
  return items.sort(byId);
}
