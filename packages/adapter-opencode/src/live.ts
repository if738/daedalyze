import { stat } from "node:fs/promises";
import {
  asObject,
  type FollowBatch,
  type FollowOptions,
  type JsonObject,
  type LiveSession,
  type RepoRef,
  type TraceFollower,
  type TraceSource,
} from "@daedalyze/adapter-kit";
import { type Database, databasesOf, type State, type Tree, withDatabase } from "./database.ts";
import { SessionLog } from "./session-log.ts";
import { readInto, revisionOf, sourceOf } from "./trace.ts";

/**
 * Running sessions of OpenCode, and following them in its database.
 *
 * Nothing says which sessions are open: one that was written to a moment ago is
 * taken for running, and one with unfinished work for longer. Version 2 notes
 * when a session began to work and when it stopped; in version 1 its last
 * message tells. That a session waits for a permission is not written by either,
 * a question of the model is a call of a tool like any other.
 */

/** A session written to this recently is running. */
const RECENT_MS = 2 * 60_000;
/** One in the middle of its work may be quiet for long, or its OpenCode was killed. */
const RECENT_BUSY_MS = 30 * 60_000;
/** The title of a session that has none yet. */
const NO_TITLE = /^(?:New|Child) session - \d/;

/** Sessions that did not change for this long are not looked at. */
const DAY_MS = 24 * 60 * 60_000;

/** Whether the model or a tool is at work, by the last message of version 1. */
function isAtWork(message: JsonObject | undefined): boolean {
  if (!message || message.error) return false;
  const done = asObject(message.time)?.completed !== undefined;
  return message.role === "user" || !done || message.finish === "tool-calls";
}

function statusOf(db: Database, tree: Tree): Pick<LiveSession, "status" | "waitingFor"> {
  const ends = tree.sessions.map((session) => ({ session, ...db.end(tree, session.id) }));
  const atWork = ends.filter(({ session: { busy = 0, idle = -1 }, message }) =>
    tree.version === 2 ? busy > idle : isAtWork(message),
  );
  if (atWork.length === 0) return { status: "idle" };
  return atWork.some(({ running }) => running.includes("question"))
    ? { status: "waiting", waitingFor: "answer" }
    : { status: "busy" };
}

/** Running sessions of the repository, newest first. */
export async function liveSessions(
  repo: RepoRef,
  mcpServers: () => Promise<readonly string[]>,
): Promise<LiveSession[]> {
  const now = Date.now();
  const found: { file: string; tree: Tree; state: State; session: LiveSession }[] = [];
  for (const file of await databasesOf(repo)) {
    const some = await withDatabase(file, (db) =>
      db.trees(repo.root, now - DAY_MS).flatMap((tree) => {
        const [root] = tree.sessions;
        const state = db.state(tree);
        const quiet = now - state.updated;
        if (!root || root.archived || quiet > RECENT_BUSY_MS) return [];
        const status = statusOf(db, tree);
        if (quiet > RECENT_MS && status.status === "idle") return [];
        const { title, version } = root;
        const session: LiveSession = {
          sessionId: root.id,
          cwd: root.directory,
          ...status,
          ...(title && !NO_TITLE.test(title) ? { name: title } : {}),
          startedAt: new Date(root.created).toISOString(),
          ...(version ? { vendorVersion: version } : {}),
          via: "log",
        };
        return [{ file, tree, state, session }];
      }),
    ).catch(() => []);
    found.push(...some);
  }
  if (found.length === 0) return [];
  const servers = await mcpServers();
  return found
    .map(({ file, tree, state, session }) =>
      state.messages > 0 ? { ...session, source: sourceOf(file, tree, state, servers) } : session,
    )
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
}

// ---------- following ----------

/** Longest time a change may go unseen if the files do not show it. */
const LOOK_MS = 1000;
/** Rows get their time before they are written, so one may come after a later one. */
const LATE_MS = 5000;
/** Reads in a row that may fail: the file can change while it is opened. */
const FAILURES = 5;

/** Says that the files of a database were written to. */
async function marksOf(file: string): Promise<string> {
  const marks = await Promise.all(
    [file, `${file}-wal`].map(async (path) => {
      const info = await stat(path).catch(() => null);
      return info ? `${info.size}:${info.mtimeMs}` : "";
    }),
  );
  return marks.join("|");
}

class SessionFollower implements TraceFollower {
  private log: SessionLog | undefined;
  private marks = "";
  private lookedAt = 0;
  private state: State = { messages: 0, parts: 0, updated: 0 };
  private failures = 0;
  /** What was sent, by the key of the event. */
  private readonly sent = new Map<string, { seq: number; told: string }>();

  constructor(
    private readonly source: TraceSource,
    private readonly sessionId: string,
    private readonly options: FollowOptions,
  ) {}

  async poll(): Promise<FollowBatch> {
    const none = { reset: false, events: [] };
    const marks = await marksOf(this.source.path);
    if (marks === this.marks && Date.now() - this.lookedAt < LOOK_MS) return none;
    let changed: boolean;
    try {
      changed = await withDatabase(this.source.path, (db) => this.read(db));
      this.failures = 0;
    } catch (error) {
      if (++this.failures >= FAILURES) throw error;
      return none;
    }
    this.marks = marks;
    this.lookedAt = Date.now();
    return changed && this.log ? this.batch(this.log) : none;
  }

  /** Takes in what is new; whether there was any. */
  private read(db: Database): boolean {
    const tree = db.treeOf(this.sessionId);
    if (!tree) return false;
    const state = db.state(tree);
    if (this.log && revisionOf(state) === revisionOf(this.state)) return false;
    const since = this.state.updated - LATE_MS;
    this.state = state;
    if (this.log?.tree.version === tree.version) {
      readInto(this.log, db, tree, since);
      if (this.log.size === state.messages + state.parts) return true;
    }
    // The first time, or something was taken back.
    this.log = readInto(new SessionLog(tree, this.source.mcpServers), db, tree);
    return true;
  }

  private batch(log: SessionLog): FollowBatch {
    const { told } = log.events();
    const keys = new Set(told.map(({ key }) => key));
    const reset = [...this.sent.keys()].some((key) => !keys.has(key));
    if (reset) this.sent.clear();
    const events: FollowBatch["events"] = [];
    for (const { key, event, text, run } of told) {
      const more = {
        ...(text && this.options.texts ? { text } : {}),
        ...(run ? { run } : {}),
      };
      const now = JSON.stringify([event, more]);
      const known = this.sent.get(key);
      if (known?.told === now) continue;
      const seq = known?.seq ?? this.sent.size;
      this.sent.set(key, { seq, told: now });
      events.push({ seq, event, ...more });
    }
    return { reset, events: events.sort((a, b) => a.seq - b.seq) };
  }
}

/** Follows a session in the database while OpenCode writes to it. */
export function followTrace(source: TraceSource, options: FollowOptions = {}): TraceFollower {
  if (!source.sessionId) throw new Error("followTrace needs the session id");
  return new SessionFollower(source, source.sessionId, options);
}
