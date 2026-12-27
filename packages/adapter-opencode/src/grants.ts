import {
  type ForbiddenGrant,
  type ForbiddenGrants,
  type Json,
  rangeOfJson,
  ruleDigest,
  type SessionDefaults,
  wildcard,
  wildcardsMeet,
} from "@daedalyze/adapter-kit";
import type { AgentNode, HarnessIR, Layer, SourceRef } from "@daedalyze/ir";
import { VENDOR } from "./common.ts";
import type { Doc } from "./config.ts";
import { actionOf, type Rule, rulesIn } from "./permissions.ts";

/**
 * Which permissions of a list OpenCode gives without asking (code of 2.6.7 and
 * 1.19.6):
 * - The last rule that fits decides, over all files and then the agent. `*` is any
 *   text, with slashes, and a last ` *` also takes the command without arguments.
 * - Without a rule everything is allowed. Only files called `*.env` or
 *   `*.env.*` are asked for, except `*.env.example`.
 * - A list names permissions as Claude Code does, `Bash(curl *)`; the names of
 *   OpenCode count too.
 * - Files outside the repository are up to `external_directory` as well, so
 *   nothing is said of them.
 *
 * Where two patterns may meet, they do. What settles one must cover all of it.
 */
const SETTLED_BY =
  'A rule with "deny" or "ask" for it under permission in opencode.json, after those that allow more: the last one that fits counts';

const ACTIONS: Readonly<Record<string, string>> = {
  powershell: "shell",
  multiedit: "edit",
  notebookedit: "edit",
  agent: "subagent",
};
const KNOWN = new Set([
  ...["shell", "read", "edit", "glob", "grep", "webfetch", "websearch", "subagent", "skill"],
  ...["todowrite", "question", "external_directory", "lsp", "list", "execute"],
]);

interface Wanted {
  action: string;
  /** Texts it stands for, with `*` for anything. */
  forms: string[];
}

/** What a pattern of the policy means here; `outside`: a path that is not in the repository. */
function wantedOf(pattern: string): Wanted | "outside" | undefined {
  const [, tool = "", given] = /^([\w*-]+)(?:\((.*)\))?$/s.exec(pattern.trim()) ?? [];
  const what =
    given === undefined || /^\s*(?:\*{1,2}|:\*)?\s*$/.test(given) ? undefined : given.trim();
  if (tool.startsWith("mcp__")) {
    const [server = "", ...name] = tool.slice("mcp__".length).split("__");
    const plain = (text: string) => text.replace(/[^\w*-]/g, "_");
    return { action: `${plain(server)}_${plain(name.join("__")) || "*"}`, forms: ["*"] };
  }
  const name = tool.toLowerCase();
  const action = ACTIONS[name] ?? actionOf(name);
  if (!KNOWN.has(action)) return undefined;
  if (what === undefined) return { action, forms: ["*"] };
  if (action === "shell") return { action, forms: withRest(what.replace(/:\*$/, " *")) };
  if (action === "webfetch") {
    const [, site] = /^domain:(.+)$/.exec(what) ?? [];
    return {
      action,
      forms: site
        ? ["https", "http"].flatMap((s) => [`${s}://${site}`, `${s}://${site}/*`])
        : [what],
    };
  }
  // They are asked by what is searched for, not by where.
  if (action === "grep" || action === "glob") return undefined;
  if (action !== "read" && action !== "edit") return { action, forms: [what] };
  if (/^(?:\/\/|~|\$HOME|[A-Za-z]:)/.test(what)) return "outside";
  const path = what
    .replace(/^\.?\//, "")
    .replace(/\/$/, "/*")
    .replace(/\*{2,}/g, "*");
  // Without a slash it is a name in any directory.
  return { action, forms: path.includes("/") ? [path] : [path, `*/${path}`] };
}

const withRest = (text: string): string[] =>
  text.endsWith(" *") ? [text, text.slice(0, -2)] : [text];

interface Placed extends Rule {
  layer: Layer;
  source?: SourceRef;
  /** The agent whose own rule it is. */
  nodeId?: string;
}

const DEFAULTS: readonly Placed[] = [
  ["*", "*", "allow"],
  ["read", "*.env", "ask"],
  ["read", "*.env.*", "ask"],
  ["read", "*.env.example", "allow"],
].map(([action = "", resource = "", effect = ""]) => ({
  action,
  resource,
  effect,
  path: [],
  layer: "managed",
}));

/** The rule that lets some of it through; undefined when none does. */
function letBy(rules: readonly Placed[], { action, forms }: Wanted): Placed | undefined {
  for (const rule of [...DEFAULTS, ...rules].toReversed()) {
    const texts = withRest(rule.resource);
    // `?` is any one letter there.
    const loose = texts.map((text) => text.replaceAll("?", "*"));
    if (rule.effect === "allow") {
      const meets =
        wildcardsMeet(rule.action, action) &&
        forms.some((form) => loose.some((text) => wildcardsMeet(text, form)));
      if (meets) return rule;
    } else if (
      wildcard(rule.action, action) &&
      forms.every((form) => texts.some((text) => wildcard(text, form)))
    )
      return undefined;
  }
  return undefined;
}

const ofDocs = (docs: readonly Doc[]): Placed[] =>
  docs.flatMap(({ data, source: { file, text, layer } }) =>
    rulesIn(data).map((rule) => ({
      ...rule,
      layer,
      source: { file, range: rangeOfJson(text, rule.path) },
    })),
  );

/** The own rules of each agent, those of all its definitions, the weakest first. */
function ofAgents(ir: HarnessIR): Placed[][] {
  const agents = ir.nodes.filter((n): n is AgentNode => n.kind === "agent" && n.vendor === VENDOR);
  return agents.flatMap((agent) => {
    if (agent.ext?.notLoaded !== undefined) return [];
    const from = Array.isArray(agent.ext?.mergedFrom) ? agent.ext.mergedFrom : [];
    const parts = from.flatMap(
      (file) => agents.find((n) => n.name === agent.name && n.source.file === file) ?? [],
    );
    const rules = (parts.length > 0 ? parts : [agent]).flatMap(({ raw, layer, source, id }) =>
      rulesIn(raw as Json).map((rule) => ({ ...rule, layer, source, nodeId: id })),
    );
    return rules.length > 0 ? [rules] : [];
  });
}

const written = ({ action, resource }: Rule): string =>
  resource === "*" ? action : `${action}(${resource})`;

export function forbiddenGrants(
  ir: HarnessIR,
  docs: readonly Doc[],
  denied: readonly string[],
): ForbiddenGrants {
  const out: Required<ForbiddenGrants> = { grants: [], unread: [], unsure: [] };
  const main = ofDocs(docs);
  const agents = ofAgents(ir);
  // What only this machine has settles nothing for the others.
  const shared = (rules: readonly Placed[]) => rules.filter((rule) => rule.layer !== "user");
  for (const pattern of denied) {
    const wanted = wantedOf(pattern);
    if (wanted === undefined) {
      out.unread.push(pattern);
      continue;
    }
    if (wanted === "outside") {
      out.unsure.push({
        denied: pattern,
        reason:
          "files outside the repository are also up to external_directory, and where they are differs from machine to machine",
        recommendation:
          'Set "external_directory": "deny" or "ask" under permission in opencode.json.',
      });
      continue;
    }
    const found = new Map<string, ForbiddenGrant>();
    const report = (rule: Placed | undefined) => {
      // What an organization deploys is not up to the repository.
      if (!rule || (rule.layer === "managed" && rule.source)) return;
      const grant: ForbiddenGrant = rule.source
        ? {
            denied: pattern,
            by: "rule",
            digest: ruleDigest(written(rule)),
            source: rule.source,
            ...(rule.nodeId ? { nodeId: rule.nodeId } : {}),
            settledBy: SETTLED_BY,
          }
        : { denied: pattern, by: "default", digest: ruleDigest(pattern), settledBy: SETTLED_BY };
      found.set(JSON.stringify([grant.digest, grant.source]), grant);
    };
    report(letBy(shared(main), wanted));
    const own = letBy(main, wanted);
    if (own?.layer === "user") report(own);
    for (const rules of agents) {
      const all = [...main, ...rules];
      for (const rule of [letBy(shared(all), wanted), letBy(all, wanted)])
        if (rule?.nodeId) report(rule);
    }
    out.grants.push(...found.values());
  }
  return out;
}

const EFFECTS = ["allow", "ask", "deny"] as const;

/** What a session starts with, by the config files. */
export function sessionDefaults(docs: readonly Doc[]): SessionDefaults {
  const settings = ["model", "small_model", "default_agent", "permission"].flatMap((name) => {
    const doc = docs.findLast(({ data }) => typeof data[name] === "string");
    return doc ? [{ name, value: String(doc.data[name]), layer: doc.source.layer }] : [];
  });
  return {
    settings,
    rules: ofDocs(docs).flatMap((rule) => {
      const effect = EFFECTS.find((e) => e === rule.effect);
      return effect ? [{ effect, digest: ruleDigest(written(rule)), layer: rule.layer }] : [];
    }),
  };
}
