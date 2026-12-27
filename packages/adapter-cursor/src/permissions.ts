import {
  type ForbiddenGrant,
  type ForbiddenGrants,
  homePlace,
  isRecord,
  type Json,
  join,
  jsonOf,
  type LayerSet,
  launchDirOf,
  type RepoRef,
  rangeOfJson,
  repoPlace,
  ruleDigest,
  type SessionDefaults,
  wildcardsMeet,
} from "@daedalyze/adapter-kit";
import type { Layer } from "@daedalyze/ir";

/**
 * What the files of Cursor say about permissions (documentation of December
 * 2026, not compared with a running Cursor):
 * - `.cursor/permissions.json` of the opened folder and of the home; their lists add
 *   up. `terminalAllowlist` and `mcpAllowlist` name what runs without a question.
 *   There is no list of what is forbidden, so these files can give a permission and
 *   never settle that there is none.
 * - The lists count only with a Run Mode, which is set in the app or by the team;
 *   with "Run Everything" nothing is asked, whatever they say. Lists of the
 *   app and of a team are in no file either.
 * - `autoRun` holds sentences for a model that judges the calls. They are not read.
 * - `sandbox.json` in the same places, the one of the folder first:
 *   `insecure_none` switches the sandbox off.
 * - The settings of `cursor-agent` (`cli.json`) are no longer documented and
 *   not those of the editor, so they are left out.
 */
const PERMISSIONS = ".cursor/permissions.json";
const SANDBOX = ".cursor/sandbox.json";
const LISTS = ["terminalAllowlist", "mcpAllowlist"] as const;

interface SettingsFile {
  file: string;
  text: string;
  data: Json;
  layer: Layer;
}

/** The files of this name, that of the home first. */
async function filesOf(repo: RepoRef, layers: LayerSet, rel: string): Promise<SettingsFile[]> {
  const found: SettingsFile[] = [];
  for (const [place, path] of [
    [layers.includes("user") ? homePlace(repo) : null, rel],
    [layers.includes("project") ? repoPlace(repo) : null, join(launchDirOf(repo), rel)],
  ] as const) {
    const text = place && (await place.read(path));
    const data = text ? jsonOf(text) : null;
    if (place && text && data)
      found.push({ file: place.show(path), text, data, layer: place.layer });
  }
  return found;
}

interface Entry {
  list: (typeof LISTS)[number];
  value: string;
  at: SettingsFile;
  index: number;
}

const entriesOf = (files: readonly SettingsFile[]): Entry[] =>
  files.flatMap((at) =>
    LISTS.flatMap((list) => {
      const values = at.data[list];
      return (Array.isArray(values) ? values : []).flatMap((value: unknown, index) =>
        typeof value === "string" && value.trim() !== "" ? [{ list, value, at, index }] : [],
      );
    }),
  );

/** Under this name an exception of a policy knows an entry: `terminalAllowlist: npm install`. */
const digestOf = ({ list, value }: Entry): string => ruleDigest(`${list}: ${value}`);

/** Texts of the commands an entry takes in: `git` is also `git status`, `npm:install*` is `npm install x`. */
function commandsOf(entry: string): string[] {
  const [, base, args = ""] = /^([^\s:]+):(.*)$/s.exec(entry) ?? [];
  if (base === undefined) return [entry, `${entry} *`];
  return [`${base} ${args}`, `${base} ${args} *`, ...(/^\**$/.test(args) ? [base] : [])];
}

/** `Bash(git push *)`, also `Shell(...)`, as Cursor calls its tool. */
function commandOf(pattern: string): string[] | undefined {
  const [whole, what = "*"] = /^(?:Bash|Shell)(?:\((.*)\))?$/s.exec(pattern) ?? [];
  if (whole === undefined) return undefined;
  const command = what.trim().replace(/:\*$/, " *").trim() || "*";
  return command.endsWith(" *") ? [command, command.slice(0, -2)] : [command];
}

/** `mcp__server__tool` as `server:tool`. */
function toolOf(pattern: string): string | undefined {
  const [, server, tool = "*"] = /^mcp__(.+?)(?:__(.+))?$/s.exec(pattern) ?? [];
  if (server !== undefined) return `${server}:${tool}`.toLowerCase();
  return pattern === "mcp__*" ? "*:*" : undefined;
}

const isGranted = (entry: Entry, pattern: string): boolean => {
  if (entry.list === "terminalAllowlist")
    return (commandOf(pattern) ?? []).some((wanted) =>
      commandsOf(entry.value.trim()).some((given) => wildcardsMeet(given, wanted)),
    );
  const tool = toolOf(pattern);
  return (
    tool !== undefined &&
    entry.value.includes(":") &&
    wildcardsMeet(entry.value.trim().toLowerCase(), tool)
  );
};

const IN_THE_APP = "Settings > Agents > Approvals & Execution";
const BY_TEAM = "a team can set it for everyone in its dashboard";

/** Why the files leave it open; undefined for a form that means nothing to Cursor. */
function openOf(pattern: string): { reason: string; recommendation: string } | undefined {
  if (commandOf(pattern) || toolOf(pattern) || /^Web(?:Fetch|Search)\b/.test(pattern))
    return {
      reason:
        "what cursor runs without asking is up to the Run Mode, which is set in the app and in no file",
      recommendation: `Everyone can look under ${IN_THE_APP}; ${BY_TEAM}.`,
    };
  if (/^(?:Read|Grep|Glob)\b/.test(pattern))
    return {
      reason:
        "cursor reads files without asking, except those in .cursorignore, which is not read here",
      recommendation:
        "Name the files in .cursorignore. Commands in the terminal and MCP tools can still reach them.",
    };
  if (/^(?:Edit|Write|NotebookEdit)\b/.test(pattern))
    return {
      reason:
        "cursor changes files of the workspace without asking, except for settings, and no file here says otherwise",
      recommendation: "A hook at preToolUse can refuse the call.",
    };
  return undefined;
}

export async function forbiddenGrants(
  repo: RepoRef,
  layers: LayerSet,
  denied: readonly string[],
): Promise<ForbiddenGrants> {
  const entries = entriesOf(await filesOf(repo, layers, PERMISSIONS));
  const sandbox = (await filesOf(repo, layers, SANDBOX)).findLast(({ data }) => data.type);
  const out: Required<ForbiddenGrants> = { grants: [], unread: [], unsure: [] };
  for (const written of denied) {
    const pattern = written.trim();
    if (pattern === "insecure_none") {
      if (sandbox?.data.type === pattern)
        out.grants.push({
          denied: written,
          by: "mode",
          digest: ruleDigest(`type: ${pattern}`),
          source: { file: sandbox.file, range: rangeOfJson(sandbox.text, ["type"]) },
          settledBy: "A policy for the sandbox that the team sets in its dashboard",
        });
      else
        out.unsure.push({
          denied: written,
          reason: "whether commands run in a sandbox is also set in the app",
          recommendation: `Everyone can look under ${IN_THE_APP}; ${BY_TEAM}.`,
        });
      continue;
    }
    const grants = entries
      .filter((entry) => isGranted(entry, pattern))
      .map(
        (entry): ForbiddenGrant => ({
          denied: written,
          by: "rule",
          digest: digestOf(entry),
          source: {
            file: entry.at.file,
            range: rangeOfJson(entry.at.text, [entry.list, entry.index]),
          },
          settledBy: "A list that the team sets in its dashboard",
        }),
      );
    out.grants.push(...grants);
    if (grants.length > 0) continue;
    const open = openOf(pattern);
    if (open) out.unsure.push({ denied: written, ...open });
    else out.unread.push(written);
  }
  return out;
}

/** What the files say of a session. The Run Mode, the model and the lists of the app are not in them. */
export async function sessionDefaults(repo: RepoRef, layers: LayerSet): Promise<SessionDefaults> {
  const sandboxes = await filesOf(repo, layers, SANDBOX);
  const settings: SessionDefaults["settings"] = [];
  for (const name of ["type", "readBoundary"]) {
    const found = sandboxes.findLast(({ data }) => typeof data[name] === "string");
    if (found)
      settings.push({
        name: `sandbox ${name}`,
        value: String(found.data[name]),
        layer: found.layer,
      });
  }
  const networks = sandboxes.flatMap(({ data, layer }) =>
    isRecord(data.networkPolicy) ? [{ policy: data.networkPolicy, layer }] : [],
  );
  // `deny` of one file wins.
  const network =
    networks.findLast(({ policy }) => policy.default === "deny") ??
    networks.findLast(({ policy }) => policy.default === "allow");
  if (network)
    settings.push({
      name: "sandbox networkPolicy",
      value: String(network.policy.default),
      layer: network.layer,
    });
  const hosts = (effect: "allow" | "deny") =>
    networks.flatMap(({ policy, layer }) => {
      const list = policy[effect];
      return (Array.isArray(list) ? list : [])
        .filter((host) => typeof host === "string")
        .map((host) => ({ effect, digest: ruleDigest(`networkPolicy: ${host}`), layer }));
    });
  return {
    settings,
    rules: [
      ...entriesOf(await filesOf(repo, layers, PERMISSIONS)).map((entry) => ({
        effect: "allow" as const,
        digest: digestOf(entry),
        layer: entry.at.layer,
      })),
      ...hosts("allow"),
      ...hosts("deny"),
    ],
    partial: true,
  };
}
