import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { RepoRef } from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { describe, expect, it, onTestFinished } from "vitest";
import { adapter } from "../src/index.ts";
import { database, insert, putConfig, type Rows, recorded, temporary } from "./sessions.ts";

const VERSIONS = [1, 2] as const;
type Version = (typeof VERSIONS)[number];
const SESSIONS = { 1: "session", 2: "session_v2" } as const;
const MESSAGES = { 1: "message", 2: "session_message" } as const;
const PARTS = { 1: "part", 2: "session_part" } as const;

/** The recorded rows as if the repository was at `root`, and everything `ms` later. */
function rowsIn(version: Version, root: string, ms = 0): Rows {
  const text = JSON.stringify(recorded(version)).replaceAll(
    "/home/u/code/shop",
    root.replace(/\\/g, "/"),
  );
  return JSON.parse(text, (key, value) =>
    ms && typeof value === "number" && value > 1_700_000_000_000 ? value + ms : value,
  ) as Rows;
}

function setup() {
  const base = temporary();
  const homeDir = join(base, "home");
  const root = join(base, "repo");
  const dir = join(homeDir, ".local", "share", "opencode");
  putConfig(root);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "opencode.db");
  return { base, dir, file, root, repo: { root, homeDir } satisfies RepoRef };
}

function open(file: string, ...sets: Rows[]): DatabaseSync {
  const db = database(file, ...sets);
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  return db;
}

const sources = async (repo: RepoRef) => (await adapter.traceSources?.(repo)) ?? [];

async function eventsOf(repo: RepoRef, at = 0): Promise<TraceEvent[]> {
  const source = (await sources(repo))[at];
  const events: TraceEvent[] = [];
  if (source) for await (const e of adapter.importTrace?.(source) ?? []) events.push(e);
  return events;
}

const now = () => Date.now();
/** Milliseconds that make the last recorded row one of just now. */
const toNow = (version: Version) =>
  now() -
  Math.max(
    ...Object.values(recorded(version)).flatMap((rows) => rows.map((r) => Number(r.time_updated))),
  );

describe("sessions of OpenCode", () => {
  it.each(VERSIONS)("finds those of the repository only (version %i)", async (version) => {
    const { repo, root, file, dir } = setup();
    const rows = rowsIn(version, join(root, "packages", "a"));
    const db = open(file, rows);
    insert(db, rows);
    const [first] = rows[SESSIONS[version]] ?? [];
    insert(db, { [SESSIONS[version]]: [{ ...first, id: "ses_other", directory: join(dir, "x") }] });
    insert(db, { [SESSIONS[version]]: [{ ...first, id: "ses_empty", directory: root }] });
    db.close();
    expect((await sources(repo)).map((s) => s.sessionId)).toEqual([first?.id]);
    expect(await eventsOf({ ...repo, root: join(root, "packages", "b") })).toEqual([]);
    // Nothing was made next to the database of the user.
    expect(readdirSync(dir)).toEqual(["opencode.db"]);
  });

  it("changes the revision with the session and with no other", async () => {
    const { repo, root, file } = setup();
    const rows = rowsIn(2, root);
    const db = open(file, rows);
    insert(db, rows);
    const revision = async () => (await sources(repo))[0]?.revision;
    const before = await revision();
    expect(before).toBeDefined();
    const [message] = rows.session_message ?? [];
    insert(db, { session_message: [{ ...message, id: "msg_o", session_id: "ses_o" }] });
    expect(await revision()).toBe(before);
    db.exec("UPDATE session_part SET time_updated = time_updated + 60000 WHERE call_id = 'call_2'");
    expect(await revision()).not.toBe(before);
  });

  it("takes a session version 2 took over once, from the version that went on with it", async () => {
    const { repo, root, file } = setup();
    const old = rowsIn(1, root);
    const id = String(old.session?.[0]?.id);
    const text = JSON.stringify(rowsIn(2, root));
    const own = JSON.parse(text.replaceAll(String(recorded(2).session_v2?.[0]?.id), id)) as Rows;
    const db = open(file, old, own);
    insert(db, old);
    insert(db, own);
    const versions = async () => [
      (await sources(repo)).length,
      (await eventsOf(repo)).flatMap((e) => (e.type === "session.start" ? e.vendorVersion : [])),
    ];
    db.exec("UPDATE session SET time_updated = 1000");
    expect(await versions()).toEqual([1, ["2.6.7"]]);
    db.exec("UPDATE session SET time_updated = (SELECT max(time_updated) + 1 FROM session_v2)");
    expect(await versions()).toEqual([1, ["1.19.6"]]);
  });

  it("names a server only when the config has it", async () => {
    const { repo, root, file } = setup();
    const rows = rowsIn(1, root);
    const db = open(file, rows);
    insert(db, rows);
    const servers = (events: TraceEvent[]) =>
      events.flatMap((e) => (e.type === "mcp.call" ? `${e.server}/${e.tool}` : []));
    expect(servers(await eventsOf(repo))).toEqual(["beta/toolb"]);
    const [source] = await sources(repo);
    const events: TraceEvent[] = [];
    if (source)
      for await (const e of adapter.importTrace?.({ ...source, mcpServers: ["other"] }) ?? [])
        events.push(e);
    expect(servers(events)).toEqual([]);
  });

  it("reads what a session in the background, a stop and a command of the user leave", async () => {
    const { repo, root, file } = setup();
    const at = 1_798_409_700_000;
    const session = { id: "ses_a", parent_id: null, directory: root, version: "1.19.6" };
    const time = { time_created: at, time_updated: at };
    const message = (id: string, ms: number, data: object) => ({
      id,
      session_id: "ses_a",
      time_created: at + ms,
      time_updated: at + ms,
      data,
    });
    const part = (id: string, of: string, ms: number, data: object) => ({
      ...message(id, ms, data),
      message_id: of,
    });
    const rows: Rows = {
      session: [
        { ...session, ...time },
        { ...session, id: "ses_b", parent_id: "ses_a", agent: "scout", ...time },
      ],
      message: [
        message("m1", 1, { role: "user" }),
        message("m2", 2, { role: "assistant", modelID: "m", time: { created: 2 } }),
        message("m3", 9, { role: "user" }),
        message("m4", 10, {
          role: "assistant",
          modelID: "m",
          time: { completed: at + 12 },
          error: { name: "MessageAbortedError", data: { message: "Aborted" } },
        }),
      ],
      part: [
        part("p1", "m1", 1, { type: "text", text: "one" }),
        part("p2", "m1", 1, { type: "text", text: "a file", synthetic: true }),
        part("p3", "m1", 1, { type: "text", text: "two" }),
        part("p4", "m2", 3, {
          type: "tool",
          tool: "task",
          state: {
            status: "completed",
            input: { subagent_type: "scout", description: "Look" },
            output: "started",
            metadata: { sessionId: "ses_b", background: true },
            time: { start: at + 3, end: at + 4 },
          },
        }),
        part("p5", "m2", 5, { type: "tool", tool: "bash", state: { status: "pending" } }),
        part("p6", "m3", 9, {
          type: "text",
          synthetic: true,
          text: '<task id="ses_b" state="completed">\nx</task>',
        }),
      ],
    };
    const db = open(file, rows);
    insert(db, rows);
    const events = await eventsOf(repo);
    expect(events.map((e) => [e.type, e.turn])).toEqual([
      ["session.start", undefined],
      ["prompt.submitted", 1],
      ["tool.call", 1],
      ["agent.spawned", 1],
      ["tool.result", 1],
      ["agent.returned", 1],
      ["error", 1],
      ["session.end", undefined],
    ]);
    expect(events[1]).toMatchObject({ bytes: "one\ntwo".length });
    expect(events[6]).toMatchObject({ errorType: "MessageAbortedError", message: "Aborted" });
    const [source] = await sources(repo);
    const prompts = [];
    if (source) for await (const p of adapter.minePrompts?.(source) ?? []) prompts.push(p.text);
    expect(prompts).toEqual(["one\ntwo"]);
  });
});

describe("running sessions of OpenCode", () => {
  const live = async (repo: RepoRef) => (await adapter.liveSessions?.(repo)) ?? [];

  it.each(VERSIONS)("lists one written to just now (version %i)", async (version) => {
    const { repo, root, file } = setup();
    const rows = rowsIn(version, root, toNow(version));
    const db = open(file, rows);
    insert(db, rows);
    const [session] = await live(repo);
    expect(session).toMatchObject({
      status: "idle",
      name: "private answer",
      via: "log",
      source: { path: file, mcpServers: ["alpha", "beta"] },
    });
    expect(await live({ ...repo, root: join(root, "elsewhere") })).toEqual([]);
    db.exec(
      `UPDATE ${SESSIONS[version]} SET time_updated = 0, title = 'New session - 2026-12-28T00:00:00Z'`,
    );
    expect(await live(repo)).toEqual([]);
  });

  it.each(VERSIONS)("keeps one that is at work for longer (version %i)", async (version) => {
    const { repo, root, file } = setup();
    const rows = rowsIn(version, root, toNow(version) - 10 * 60_000);
    const db = open(file, rows);
    insert(db, rows);
    expect(await live(repo)).toEqual([]);
    const later = now() - 9 * 60_000;
    const [root0] = rows[SESSIONS[version]] ?? [];
    const session_id = root0?.id;
    const time = { time_created: later, time_updated: later };
    const running = (tool: string) => ({
      type: "tool",
      tool,
      name: tool,
      state: { status: "running", input: {} },
    });
    const put = (tool: string) =>
      insert(db, {
        [SESSIONS[version]]: [{ ...root0, ...(version === 2 ? { time_busy: later } : {}) }],
        [MESSAGES[version]]: [
          {
            id: "msg_z",
            session_id,
            ...time,
            ...(version === 2 ? { type: "assistant", seq: 999 } : {}),
            data: { role: "assistant", time: { created: later } },
          },
        ],
        [PARTS[version]]: [
          {
            message_id: "msg_z",
            session_id,
            ...time,
            ...(version === 2 ? { ordinal: 0, type: "tool" } : { id: "prt_z" }),
            data: running(tool),
          },
        ],
      });
    put("bash");
    expect((await live(repo)).map((s) => s.status)).toEqual(["busy"]);
    put("question");
    expect(await live(repo)).toMatchObject([{ status: "waiting", waitingFor: "answer" }]);
    db.exec(`UPDATE ${SESSIONS[version]} SET time_archived = 1`);
    expect(await live(repo)).toEqual([]);
  });

  it.each(VERSIONS)(
    "follows a growing session to the events of the import (%i)",
    async (version) => {
      const { repo, root, file } = setup();
      const rows = rowsIn(version, root, toNow(version));
      const db = open(file, rows);
      db.exec("PRAGMA journal_mode = WAL");
      insert(db, { [SESSIONS[version]]: rows[SESSIONS[version]]?.slice(0, 1) ?? [] });
      const [child] = rows[SESSIONS[version]]?.slice(1) ?? [];
      const follower = adapter.followTrace?.({
        path: file,
        sessionId: String(rows[SESSIONS[version]]?.[0]?.id),
        files: [file],
        mcpServers: ["alpha", "beta"],
      });
      const seen = new Map<number, TraceEvent>();
      const names: unknown[] = [];
      let resets = 0;
      const poll = async () => {
        const batch = await follower?.poll();
        if (batch?.reset) {
          resets++;
          seen.clear();
        }
        for (const item of batch?.events ?? []) {
          expect(item).not.toHaveProperty("text");
          if (item.run) names.push(item.run.name);
          seen.set(item.seq, item.event);
        }
      };
      await poll();
      const steps = [MESSAGES[version], PARTS[version]]
        .flatMap((table) => (rows[table] ?? []).map((row) => ({ table, row })))
        .sort((a, b) => Number(a.row.time_created) - Number(b.row.time_created));
      for (const { table, row } of steps) {
        if (row.session_id === child?.id)
          insert(db, { [SESSIONS[version]]: [child as object] } as Rows);
        const data = row.data as { type?: string; state?: { input: object } };
        // A call is there before its result.
        if (data.state)
          insert(db, {
            [table]: [
              { ...row, data: { ...data, state: { status: "running", input: data.state.input } } },
            ],
          });
        await poll();
        insert(db, { [table]: [{ ...row, time_updated: now() }] });
        await poll();
      }
      const plain = (events: TraceEvent[]) =>
        events
          .filter((e) => e.type !== "session.end")
          .map((e) => JSON.stringify(e))
          .sort();
      expect(plain([...seen.values()])).toEqual(plain(await eventsOf(repo)));
      expect(resets).toBe(0);
      expect(names).toContain("private title");

      // Taken back: the client starts over.
      const last = steps.findLast(({ row }) => (row.data as { state?: object }).state)?.row;
      db.exec(`DELETE FROM ${PARTS[version]} WHERE message_id = '${last?.message_id}'`);
      await new Promise((done) => setTimeout(done, 5));
      await poll();
      expect(resets).toBe(1);
      expect(plain([...seen.values()])).toEqual(plain(await eventsOf(repo)));
    },
  );

  it("gives the text of calls when it is asked for", async () => {
    const { repo, root, file } = setup();
    const rows = rowsIn(2, root);
    const db = open(file, rows);
    insert(db, rows);
    const [source] = await sources(repo);
    const batch = source && (await adapter.followTrace?.(source, { texts: true }).poll());
    expect(batch?.events.flatMap((e) => e.text ?? [])).toContain("exit 3");
  });
});
