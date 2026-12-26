import {
  asStringList,
  type Place,
  type RuleEffect,
  ruleDigest,
  type SessionDefaults,
} from "@daedalyze/adapter-kit";
import type { Layer } from "@daedalyze/ir";
import { type Json, jsonOf, type Source } from "./common.ts";

/** Settings of a repository, weakest first. */
const FILES: readonly [file: string, layer: Layer, own: boolean][] = [
  [".claude/settings.json", "project", false],
  [".claude/settings.local.json", "local", false],
  [".github/copilot/settings.json", "project", true],
  [".github/copilot/settings.local.json", "local", true],
];
const USER_FILE = ".copilot/settings.json";
const MANAGED_FILE = "managed-settings.json";

/** Lists that name what is off add up over the user and the repository. */
type OffList = "disabledSkills" | "disabledMcpServers";
/** Directories a repository names for itself. */
type RepoList =
  "skillDirectories" | "agentDirectories" | "instructionDirectories" | "hookDirectories";
type UserList = "skillDirectories" | "ignoredSkillsLocations";

export type SettingsFile = Source & { data: Json; place: Place };

export interface Settings {
  /** Weakest first: the user, the repository, the organization. */
  files: SettingsFile[];
  managed: Json;
  /**
   * Switched off by the repository. The documentation gives this setting to the
   * user too, but 1.0.129 runs the hooks all the same (see `test/reality`).
   */
  disableAllHooks: boolean;
  off(key: OffList): string[];
  repo(key: RepoList): string[];
  user(key: UserList): string[];
}

const FROM_REPOSITORY = new Set([
  ".github/copilot/settings.json",
  ".github/copilot/settings.local.json",
]);

/**
 * What a session starts with (`copilot config --repo` of 1.0.129 names what a
 * repository may set: the model and `deniedUrls`, no mode and no permission).
 * What a person has approved is in `permissions-config.json`, which stays closed.
 */
export function defaultsOf({ files }: Settings): SessionDefaults {
  const own = files.filter(
    ({ file, layer }) => (layer !== "project" && layer !== "local") || FROM_REPOSITORY.has(file),
  );
  const user = own.filter(({ layer }) => layer === "user");
  const setting = (name: string, from: readonly SettingsFile[]) => {
    const found = from.findLast(({ data }) => typeof data[name] === "string");
    return found ? [{ name, value: found.data[name] as string, layer: found.layer }] : [];
  };
  const urls = (key: string, effect: RuleEffect, from: readonly SettingsFile[]) =>
    from.flatMap(({ data, layer }) =>
      (asStringList(data[key]) ?? []).map((url) => ({ effect, digest: ruleDigest(url), layer })),
    );
  return {
    settings: [
      ...setting("model", own),
      ...setting("defaultPermissionMode", user),
      ...setting("defaultMode", user),
    ],
    rules: [...urls("allowedUrls", "allow", user), ...urls("deniedUrls", "deny", own)],
    partial: true,
  };
}

/**
 * Those of the repository are read from its root, wherever the session starts.
 * Of the files of Claude Code there count the hooks, `disableAllHooks` and the
 * plugins; its settings of the user are not read.
 */
export async function readSettings(
  places: { repo: Place; home: Place | null; managed: Place | null },
  layers: readonly Layer[],
): Promise<Settings> {
  const files: SettingsFile[] = [];
  const add = async (place: Place, rel: string, layer: Layer): Promise<Json | null> => {
    const text = await place.read(rel);
    const data = text === null ? null : jsonOf(text);
    if (text === null || data === null) return null;
    files.push({ file: place.show(rel), text, layer, data, place });
    return data;
  };
  const user = places.home && (await add(places.home, USER_FILE, "user"));
  const own: Json[] = [];
  const switches: boolean[] = [];
  for (const [file, layer, isOwn] of FILES) {
    const data = layers.includes(layer) ? await add(places.repo, file, layer) : null;
    if (!data) continue;
    if (isOwn) own.push(data);
    if (typeof data.disableAllHooks === "boolean") switches.push(data.disableAllHooks);
  }
  const managed = places.managed && (await add(places.managed, MANAGED_FILE, "managed"));
  const union = (from: readonly (Json | null)[], key: string) => [
    ...new Set(from.flatMap((data) => asStringList(data?.[key]) ?? [])),
  ];
  return {
    files,
    managed: managed ?? {},
    disableAllHooks: switches.at(-1) ?? false,
    off: (key) => union([user, ...own], key),
    repo: (key) => union(own, key),
    user: (key) => union([user], key),
  };
}
