import {
  CONFIG_FILE,
  ConfigError,
  type DaedalyzeConfig,
  isRecord,
  type Json,
  parseFrontmatter,
} from "@daedalyze/adapter-kit";

export const VENDOR = "opencode";

/**
 * Two versions of OpenCode are in use, `opencode-ai` (1) and `@opencode/cli`
 * (2). They read the same files and load them in different ways, and no file
 * tells which of them a repository is used with.
 */
export type Version = 1 | 2;

/** `versions.opencode` of the config; the newer one by default. */
export function versionOf({ versions }: DaedalyzeConfig): Version {
  const value = versions[VENDOR];
  if (value === undefined) return 2;
  const [major] = String(value).split(".");
  if (major !== "1" && major !== "2")
    throw new ConfigError(CONFIG_FILE, `versions.${VENDOR}: takes 1 or 2, not "${value}"`);
  return major === "1" ? 1 : 2;
}

export interface Header {
  data: Json;
  body: string;
  /** The file starts with a header, whether or not it can be read. */
  present: boolean;
  /** There is a header that OpenCode cannot read either. */
  broken: boolean;
}

const isUnread = (data: Json, yaml: string): boolean =>
  Object.keys(data).length === 0 && /^\s*[^#\s]/m.test(yaml);

/**
 * The header of a skill, an agent or a command. Where YAML refuses it, OpenCode
 * reads values with a colon or a leading `[tag]` once more as plain text.
 */
export function headerOf(text: string): Header {
  const first = parseFrontmatter(text);
  const present = first.bodyStartLine > 1;
  if (!isUnread(first.data, first.yaml))
    return { data: first.data, body: first.body, present, broken: false };
  const lines = first.yaml.split(/\r?\n/).flatMap((line) => {
    const [, key, rest = ""] = /^([A-Za-z_]\w*)\s*:\s*(.*)$/.exec(line) ?? [];
    const value = rest.trim();
    const isPlain = /^[^"'[{]/.test(value) && value.includes(":");
    const isTagged = /^(?:\[[^\]]*\]|\{[^}]*\})\s*[^\s#]/.test(value);
    return key && (isPlain || isTagged) ? [`${key}: |-`, `  ${value}`] : [line];
  });
  const { data } = parseFrontmatter(`---\n${lines.join("\n")}\n---\n`);
  return { data, body: first.body, present, broken: isUnread(data, first.yaml) };
}

/** Whether `key` is absent or one of these types. */
export const isOptional = (data: Json, key: string, ...types: string[]): boolean =>
  data[key] === undefined || types.includes(typeof data[key]);

export const merged = (weak: Json, strong: Json): Json => {
  const all = { ...weak };
  for (const [key, value] of Object.entries(strong)) {
    const old = all[key];
    all[key] = isRecord(old) && isRecord(value) ? merged(old, value) : value;
  }
  return all;
};
