import { isRecord, type Json, wildcard } from "@daedalyze/adapter-kit";

/**
 * Permission rules, of which the last one that fits counts. Version 1 writes
 * them as `permission: { <tool>: <effect> | { <pattern>: <effect> } }`, before
 * that as `tools: { <tool>: boolean }`; version 2 as a list of
 * `{ action, resource, effect }`. They decide which skills and subagents an agent
 * is offered, and what a policy finds, see `grants.ts`.
 */
export interface Rule {
  action: string;
  resource: string;
  effect: string;
  /** Where it is in its config or header. */
  path: (string | number)[];
}

export const actionOf = (name: string): string => {
  if (name === "write" || name === "patch" || name === "apply_patch") return "edit";
  if (name === "task") return "subagent";
  return name === "bash" ? "shell" : name;
};

export function rulesIn({ tools, permission, permissions }: Json): Rule[] {
  const rules: Rule[] = [];
  const add = (action: string, resource: string, effect: unknown, path: Rule["path"]) => {
    if (typeof effect === "string")
      rules.push({ action: actionOf(action), resource, effect, path });
  };
  if (isRecord(tools))
    for (const [tool, on] of Object.entries(tools))
      if (typeof on === "boolean") add(tool, "*", on ? "allow" : "deny", ["tools", tool]);
  if (typeof permission === "string") add("*", "*", permission, ["permission"]);
  else if (isRecord(permission))
    for (const [action, rule] of Object.entries(permission))
      if (isRecord(rule))
        for (const [resource, effect] of Object.entries(rule))
          add(action, resource, effect, ["permission", action, resource]);
      else add(action, "*", rule, ["permission", action]);
  if (Array.isArray(permissions))
    for (const [i, rule] of permissions.entries())
      if (isRecord(rule) && typeof rule.action === "string" && typeof rule.resource === "string")
        add(rule.action, rule.resource, rule.effect, ["permissions", i]);
  return rules;
}

/**
 * The tools of an agent that may use nothing else: its rules deny all and then
 * allow these. Undefined for rules of any other form.
 */
export function toolsIn({ tools, permission, permissions }: Json): string[] | undefined {
  const forms: [action: string, effect: unknown][][] = [];
  if (isRecord(tools))
    forms.push(
      Object.entries(tools).map(([tool, on]) => [
        tool,
        on === true ? "allow" : on === false ? "deny" : on,
      ]),
    );
  if (isRecord(permission)) forms.push(Object.entries(permission));
  else if (permission !== undefined) return undefined;
  if (Array.isArray(permissions))
    forms.push(
      permissions.map((rule) =>
        isRecord(rule) && rule.resource === "*" ? [String(rule.action), rule.effect] : ["", null],
      ),
    );
  const [first, ...rest] = forms.length === 1 ? (forms[0] ?? []) : [];
  return first?.[0] === "*" && first[1] === "deny" && rest.every(([, effect]) => effect === "allow")
    ? rest.map(([action]) => action)
    : undefined;
}

export const isDenied = (
  rules: readonly Rule[],
  action: "skill" | "subagent",
  name: string,
): boolean =>
  rules.findLast((rule) => wildcard(rule.action, action) && wildcard(rule.resource, name))
    ?.effect === "deny";
