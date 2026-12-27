/**
 * Links drawn by hand: from a component whose text can ask for an agent, to
 * that agent. Drawing one opens the dialog of "Hand work to…"; nothing is
 * written before its preview.
 */

import { vendorLabel } from "../../labels.ts";
import type { HandOffStart } from "../../shell/handOffState.ts";
import { endKey, type GKey, type Leaf, type LeafKey, type Tree } from "./hierarchy.ts";

/** What can hand work on: the skills, commands and agents that the repository holds. */
export function handsFrom(leaf: Leaf | undefined): HandOffStart["from"] | undefined {
  const id = leaf?.agent?.nodeId ?? leaf?.item?.nodeId;
  const [, kind = "", layer = ""] = id?.split(":") ?? [];
  if (!leaf || !id || !["skill", "command", "agent"].includes(kind)) return undefined;
  if (layer !== "project" && layer !== "local") return undefined;
  return { id, kind, name: leaf.agent?.agent ?? leaf.item?.name ?? leaf.name };
}

const leafAt = (tree: Tree, key: GKey): Leaf | undefined => tree.leaves.get(key as LeafKey);

/** Why no link can go from one node to another; undefined when it can. */
export function refusal(tree: Tree, from: GKey, to: GKey): string | undefined {
  const source = leafAt(tree, from);
  if (!source || !handsFrom(source)) return "Its text is not in this repository";
  if (tree.groups.has(to as never)) return "Open the group and pick an agent";
  const target = leafAt(tree, to);
  if (from === to) return "An agent does not hand work to itself";
  if (!target?.agent) return "Only an agent takes work";
  if (target.agent.agent === null) return "The main agent starts the others, it takes no work";
  if (!target.agent.nodeId || target.agent.ghost) return "This agent has no file here";
  if (source.vendor !== target.vendor)
    return `${vendorLabel(source.vendor)} cannot start an agent of ${vendorLabel(target.vendor)}`;
  return undefined;
}

/** What the dialog starts with: the step that is there already, else a new one. */
export function linkStart(tree: Tree, from: GKey, to: GKey): HandOffStart | undefined {
  const source = handsFrom(leafAt(tree, from));
  const name = leafAt(tree, to)?.agent?.agent;
  if (!source || !name || refusal(tree, from, to)) return undefined;
  const step = tree.links.find(
    (l) => l.asked?.step && endKey(l.from) === from && endKey(l.to) === to,
  )?.asked?.step;
  return step ? { from: source, step: { to: name, ...step } } : { from: source, to: name };
}
