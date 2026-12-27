import {
  CONFIG_FILE,
  changedLines,
  type FileEdit,
  type RepoRef,
  readText,
  withConfigValue,
} from "@daedalyze/adapter-kit";
import type { LimitParams } from "./protocol.ts";

/** Where the config keeps the limit of an agent; the main one is that of every vendor. */
const pathOf = (agent: string | null): string[] =>
  agent === null
    ? ["budgets", "always_loaded_tokens"]
    : ["budgets", "per_agent", agent, "always_loaded_tokens"];

/** The edit of the config that sets the token limit of an agent. Reads the file, writes nothing. */
export async function limitEdits(
  repo: RepoRef,
  { agent, warn, fail }: LimitParams,
): Promise<FileEdit[] | { cannot: string }> {
  if (warn === undefined && fail === undefined) return { cannot: "a limit needs a number" };
  if (warn !== undefined && fail !== undefined && fail <= warn)
    return { cannot: "the fail limit has to be above the warn limit" };
  const before = (await readText(repo.root, CONFIG_FILE))?.replace(/\r\n/g, "\n") ?? null;
  const after = withConfigValue(before, pathOf(agent), {
    ...(warn === undefined ? {} : { warn }),
    ...(fail === undefined ? {} : { fail }),
  });
  if (typeof after !== "string") return after;
  if (before === null) return [{ file: CONFIG_FILE, create: after }];
  const edit = changedLines(CONFIG_FILE, before, after);
  return edit ? [edit] : [];
}
