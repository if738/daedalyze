import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  asObject,
  homeDiskPath,
  isPathUnder,
  type JsonObject,
  type RepoRef,
} from "@daedalyze/adapter-kit";
import type { Version } from "./common.ts";

/**
 * The database OpenCode keeps its sessions in, `opencode.db` in its data
 * directory. All sessions of a machine share it, and both versions do: 1 writes
 * the tables `session`, `message` and `part`, 2 writes `session_v2`,
 * `session_message` and `session_part` and takes over what 1 left there.
 *
 * The file also holds tokens and keys. Only the tables above are read, of them
 * only the columns named here, and of other directories only where a session ran.
 */

/** Where OpenCode keeps its data, relative to the home. */
export const DATA_DIR = ".local/share/opencode";
const DATABASE = /^opencode(?:-[\w.-]+)?\.db$/;

const TABLES = {
  1: { session: "session", message: "message", part: "part", only: "" },
  // Of the parts of an answer the calls of tools are enough.
  2: {
    session: "session_v2",
    message: "session_message",
    part: "session_part",
    only: " AND type = 'tool'",
  },
} as const;

/** The databases there are: each channel of OpenCode has its own. */
export async function databasesOf(repo: RepoRef, from?: string): Promise<string[]> {
  if (from && DATABASE.test(basename(from))) return existsSync(from) ? [resolve(from)] : [];
  const dir = from ?? homeDiskPath(repo, DATA_DIR);
  const names = await readdir(dir).catch(() => []);
  const found = names.filter((name) => DATABASE.test(name)).map((name) => join(dir, name));
  // A variable of this machine says nothing about a home that was given.
  const own = from || !repo.movedHome ? undefined : process.env.OPENCODE_DB;
  if (own && own !== ":memory:") {
    const file = isAbsolute(own) ? own : join(dir, own);
    if (existsSync(file) && !found.includes(file)) found.push(file);
  }
  return found.sort();
}

/**
 * Opens a database without changing anything on disk. Even a reader makes
 * `-wal` and `-shm` files, unless the file is declared immutable; that is right
 * only while no OpenCode has it open, and then those two files are not there.
 */
async function openReadOnly(file: string): Promise<DatabaseSync> {
  const { DatabaseSync } = await import("node:sqlite");
  const url = pathToFileURL(file);
  if (!existsSync(`${file}-wal`) || !existsSync(`${file}-shm`))
    url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true });
}

/** Opens a database for as long as `use` takes, and shows it one state of it. */
export async function withDatabase<T>(file: string, use: (db: Database) => T): Promise<T> {
  const db = await openReadOnly(file);
  try {
    db.exec("PRAGMA busy_timeout = 1000; BEGIN");
    return use(new Database(db));
  } finally {
    db.close();
  }
}

/** A session, in the words of version 2. Times are in milliseconds. */
export interface SessionRow {
  id: string;
  parent?: string;
  directory: string;
  title?: string;
  /** The version of OpenCode that made it. */
  version?: string;
  agent?: string;
  created: number;
  updated: number;
  busy?: number;
  idle?: number;
  archived: boolean;
}

/** A session a person started, with those of its subagents after it. */
export interface Tree {
  version: Version;
  sessions: SessionRow[];
}

export interface MessageRow {
  id: string;
  session: string;
  /** Version 1 keeps the type of a message as the `role` in its data. */
  type?: string;
  created: number;
  updated: number;
  data: JsonObject;
}

export interface PartRow {
  id: string;
  message: string;
  session: string;
  created: number;
  updated: number;
  data: JsonObject;
}

/** How much there is of a tree, and when it changed last. */
export interface State {
  messages: number;
  parts: number;
  updated: number;
}

type Row = Record<string, unknown>;
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const number = (value: unknown): number => (typeof value === "number" ? value : 0);

function dataOf(value: unknown): JsonObject {
  try {
    return asObject(JSON.parse(String(value))) ?? {};
  } catch {
    return {};
  }
}

export class Database {
  private readonly columns = new Map<string, Set<string>>();

  constructor(private readonly db: DatabaseSync) {}

  /** Columns of a table; none when this OpenCode has no such table. */
  private columnsOf(table: string): Set<string> {
    let known = this.columns.get(table);
    if (!known) {
      const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      known = new Set(rows.map(({ name }) => name));
      this.columns.set(table, known);
    }
    return known;
  }

  private sessions(version: Version, where: string, ...values: string[]): SessionRow[] {
    const table = TABLES[version].session;
    const known = this.columnsOf(table);
    if (known.size === 0) return [];
    const wanted = [
      "id",
      "parent_id",
      "directory",
      "title",
      "version",
      "agent",
      "time_created",
      "time_updated",
      "time_busy",
      "time_idle",
      "time_archived",
    ].filter((name) => known.has(name));
    const rows = this.db
      .prepare(`SELECT ${wanted.join(", ")} FROM ${table} WHERE ${where}`)
      .all(...values) as Row[];
    return rows.map((row): SessionRow => {
      const parent = text(row.parent_id);
      const title = text(row.title);
      const made = text(row.version);
      const agent = text(row.agent);
      return {
        id: String(row.id),
        ...(parent ? { parent } : {}),
        directory: String(row.directory),
        ...(title ? { title } : {}),
        ...(made ? { version: made } : {}),
        ...(agent ? { agent } : {}),
        created: number(row.time_created),
        updated: number(row.time_updated),
        ...(row.time_busy ? { busy: number(row.time_busy) } : {}),
        ...(row.time_idle ? { idle: number(row.time_idle) } : {}),
        archived: !!row.time_archived,
      };
    });
  }

  /** Ids of the sessions a person started, by where they ran and when they changed last. */
  private rootsIn(
    version: Version,
    root: string | undefined,
    since: number,
  ): { id: string; updated: number }[] {
    const table = TABLES[version].session;
    if (this.columnsOf(table).size === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT id, directory, time_updated FROM ${table} WHERE parent_id IS NULL AND time_updated >= ?`,
      )
      .all(since) as Row[];
    return rows
      .filter((row) => root === undefined || isPathUnder(String(row.directory), root))
      .map((row) => ({ id: String(row.id), updated: number(row.time_updated) }));
  }

  /**
   * The sessions started in `root` or below it, oldest first; all of them without
   * `root`. One that version 2 took over is in the tables of both. It counts as
   * one of version 2 unless version 1 went on with it after that.
   */
  trees(root?: string, since = 0): Tree[] {
    const old = new Map(this.rootsIn(1, root, since).map(({ id, updated }) => [id, updated]));
    const roots = this.rootsIn(2, root, since).filter(({ id, updated }) => {
      if ((old.get(id) ?? 0) > updated) return false;
      old.delete(id);
      return true;
    });
    return [
      ...[...old.keys()].map((id) => this.tree(1, id)),
      ...roots.map(({ id }) => this.tree(2, id)),
    ]
      .filter((tree) => tree.sessions.length > 0)
      .sort((a, b) => (a.sessions[0]?.created ?? 0) - (b.sessions[0]?.created ?? 0));
  }

  /** One session by its id. */
  treeOf(id: string): Tree | undefined {
    const [old] = this.sessions(1, "id = ?", id);
    const [own] = this.sessions(2, "id = ?", id);
    if (!old && !own) return undefined;
    return this.tree(own && own.updated >= (old?.updated ?? 0) ? 2 : 1, id);
  }

  private tree(version: Version, id: string): Tree {
    const sessions = this.sessions(version, "id = ?", id);
    // Parents before their subagents. The list grows while it is gone through.
    for (const { id: parent } of sessions)
      sessions.push(...this.sessions(version, "parent_id = ? ORDER BY time_created, id", parent));
    return { version, sessions };
  }

  state({ version, sessions }: Tree): State {
    const { message, part, only } = TABLES[version];
    const all = { messages: 0, parts: 0, updated: 0 };
    const count = (table: string, which: string, id: string): number => {
      const row = this.db
        .prepare(
          `SELECT count(*) AS n, max(time_updated) AS at FROM ${table} WHERE session_id = ?${which}`,
        )
        .get(id) as Row;
      all.updated = Math.max(all.updated, number(row.at));
      return number(row.n);
    };
    for (const { id, updated, busy = 0, idle = 0 } of sessions) {
      all.messages += count(message, "", id);
      all.parts += count(part, only, id);
      all.updated = Math.max(all.updated, updated, busy, idle);
    }
    return all;
  }

  /** Messages of a session written or changed at `since` or later, in their order. */
  *messages(version: Version, session: string, since = 0): Iterable<MessageRow> {
    const type = version === 2 ? "type, " : "";
    const order = version === 2 ? "seq" : "time_created, id";
    const rows = this.db
      .prepare(
        `SELECT id, ${type}time_created, time_updated, data FROM ${TABLES[version].message} WHERE session_id = ? AND time_updated >= ? ORDER BY ${order}`,
      )
      .iterate(session, since) as Iterable<Row>;
    for (const row of rows) {
      const kind = text(row.type);
      yield {
        id: String(row.id),
        session,
        ...(kind ? { type: kind } : {}),
        created: number(row.time_created),
        updated: number(row.time_updated),
        data: dataOf(row.data),
      };
    }
  }

  /** The last message of a session, of version 2 the last answer, and the calls that go on in it, by tool. */
  end({ version }: Tree, session: string): { message?: JsonObject; running: string[] } {
    const { message, part, only } = TABLES[version];
    const where = version === 2 ? "AND type = 'assistant' ORDER BY seq" : "ORDER BY time_created";
    const row = this.db
      .prepare(`SELECT id, data FROM ${message} WHERE session_id = ? ${where} DESC LIMIT 1`)
      .get(session) as Row | undefined;
    if (!row) return { running: [] };
    const parts = this.db
      .prepare(`SELECT data FROM ${part} WHERE message_id = ?${only}`)
      .all(String(row.id)) as Row[];
    return {
      message: dataOf(row.data),
      running: parts.flatMap((item) => {
        const data = dataOf(item.data);
        const tool = text(data.tool) ?? text(data.name);
        return tool && asObject(data.state)?.status === "running" ? [tool] : [];
      }),
    };
  }

  /** Parts of the messages of a session; of version 2 only the calls of tools. */
  *parts(version: Version, session: string, since = 0): Iterable<PartRow> {
    const { part, only } = TABLES[version];
    const [id, order] =
      version === 2
        ? (["message_id || '/' || ordinal", "message_id, ordinal"] as const)
        : (["id", "message_id, id"] as const);
    const rows = this.db
      .prepare(
        `SELECT ${id} AS id, message_id, time_created, time_updated, data FROM ${part} WHERE session_id = ? AND time_updated >= ?${only} ORDER BY ${order}`,
      )
      .iterate(session, since) as Iterable<Row>;
    for (const row of rows)
      yield {
        id: String(row.id),
        message: String(row.message_id),
        session,
        created: number(row.time_created),
        updated: number(row.time_updated),
        data: dataOf(row.data),
      };
  }
}
