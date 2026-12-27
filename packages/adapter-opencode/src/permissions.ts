import { isRecord, type Json, wildcard } from "@daedalyze/adapter-kit";

/**
 * Permission rules, of which the last one that fits counts. Version 1 writes
 * them as `permission: { <tool>: <effect> | { <pattern>: <effect> } }`, before
 * that as `tools: { <tool>: boolean }`; version 2 as a list of
 * `{ action, resource, effect }`. Used here only for what they take out of the
 * context: skills and subagents an agent is not offered.
 */
export interface Rule {
  action: string;
  resource: string;
  effect: string;
}

const actionOf = (name: string): string => {
  if (name === "write" || name === "patch" || name === "apply_patch") return "edit";
  if (name === "task") return "subagent";
  return name === "bash" ? "shell" : name;
};

export function rulesIn({ tools, permission, permissions }: Json): Rule[] {
  const rules: Rule[] = [];
  const add = (action: string, resource: string, effect: unknown) => {
    if (typeof effect === "string") rules.push({ action: actionOf(action), resource, effect });
  };
  if (isRecord(tools))
    for (const [tool, on] of Object.entries(tools))
      if (typeof on === "boolean") add(tool, "*", on ? "allow" : "deny");
  if (typeof permission === "string") add("*", "*", permission);
  else if (isRecord(permission))
    for (const [action, rule] of Object.entries(permission))
      if (isRecord(rule))
        for (const [resource, effect] of Object.entries(rule)) add(action, resource, effect);
      else add(action, "*", rule);
  if (Array.isArray(permissions))
    for (const rule of permissions)
      if (isRecord(rule) && typeof rule.action === "string" && typeof rule.resource === "string")
        add(rule.action, rule.resource, rule.effect);
  return rules;
}

export const isDenied = (
  rules: readonly Rule[],
  action: "skill" | "subagent",
  name: string,
): boolean =>
  rules.findLast((rule) => wildcard(rule.action, action) && wildcard(rule.resource, name))
    ?.effect === "deny";
