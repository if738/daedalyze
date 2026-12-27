import {
  asObject,
  type MinedPrompt,
  type RepoRef,
  type TraceSource,
  type TraceSourceOptions,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { VENDOR } from "./common.ts";
import { type Database, databasesOf, type State, type Tree, withDatabase } from "./database.ts";
import { SessionLog } from "./session-log.ts";

/**
 * Import of OpenCode sessions, as 1.19.6 and 2.6.7 keep them. A session and
 * those of its subagents are one, told apart by the path of the agent.
 *
 * Hooks are the code of plugins, and nothing says that one ran.
 */

/** Names the state of a session: many share one file, so its size and time say nothing. */
export const revisionOf = ({ messages, parts, updated }: State): string =>
  [messages, parts, updated].join(".");

/** The source of a session in a database. */
export const sourceOf = (
  file: string,
  tree: Tree,
  state: State,
  mcpServers: readonly string[],
): TraceSource => ({
  path: file,
  sessionId: tree.sessions[0]?.id ?? "",
  files: [file],
  revision: revisionOf(state),
  ...(mcpServers.length > 0 ? { mcpServers } : {}),
});

/** Sessions that were started in the repository or below it. */
export async function traceSources(
  repo: RepoRef,
  mcpServers: readonly string[],
  { from }: TraceSourceOptions = {},
): Promise<TraceSource[]> {
  const found: TraceSource[] = [];
  for (const file of await databasesOf(repo, from)) {
    // One that cannot be read has no sessions for us, as with any other log.
    const sources = await withDatabase(file, (db) =>
      db
        .trees(from ? undefined : repo.root)
        .map((tree) => ({ tree, state: db.state(tree) }))
        // Nothing has been asked in it.
        .filter(({ state }) => state.messages > 0)
        .map(({ tree, state }) => sourceOf(file, tree, state, mcpServers)),
    ).catch(() => []);
    found.push(...sources);
  }
  return found;
}

/** Reads into a log what was written at `since` or later. */
export function readInto(log: SessionLog, db: Database, tree: Tree, since = 0): SessionLog {
  log.know(tree.sessions);
  for (const { id } of tree.sessions) {
    for (const row of db.messages(tree.version, id, since)) log.message(row);
    for (const row of db.parts(tree.version, id, since)) log.part(row);
  }
  return log;
}

const logOf = ({ path, sessionId, mcpServers }: TraceSource): Promise<SessionLog | undefined> =>
  withDatabase(path, (db) => {
    const tree = sessionId ? db.treeOf(sessionId) : undefined;
    return tree && readInto(new SessionLog(tree, mcpServers), db, tree);
  });

/** Events of one session, those of its subagents between them. */
export async function* importTrace(source: TraceSource): AsyncIterable<TraceEvent> {
  const events = (await logOf(source))?.events().told.map(({ event }) => event) ?? [];
  const last = events.at(-1);
  if (!last) return;
  yield* events;
  yield {
    sessionId: last.sessionId,
    vendor: VENDOR,
    origin: "observed",
    refs: [],
    ts: last.ts,
    agentPath: events[0]?.agentPath ?? [],
    type: "session.end",
  };
}

/** Prompts the user typed; tasks of subagents and notices of OpenCode are none. */
export async function* minePrompts(source: TraceSource): AsyncIterable<MinedPrompt> {
  const { sessionId } = source;
  if (!sessionId) return;
  for (const prompt of (await logOf(source))?.events().prompts ?? [])
    yield { sessionId, ...prompt };
}

/**
 * Tool inputs and the cost of a headless run, for the graders. They stay in
 * memory; `importTrace` keeps digests only.
 */
export const runDetails = ({
  path,
  sessionId = "",
}: TraceSource): Promise<{ toolInputs: Map<string, unknown>; costUsd: number }> =>
  withDatabase(path, (db) => {
    const toolInputs = new Map<string, unknown>();
    let costUsd = 0;
    const tree = db.treeOf(sessionId);
    for (const { id } of tree?.sessions ?? []) {
      for (const { data } of db.messages(tree?.version ?? 2, id))
        if (typeof data.cost === "number") costUsd += data.cost;
      for (const part of db.parts(tree?.version ?? 2, id)) {
        const input = asObject(asObject(part.data)?.state)?.input;
        if (input !== undefined) toolInputs.set(part.id, input);
      }
    }
    return { toolInputs, costUsd };
  });
