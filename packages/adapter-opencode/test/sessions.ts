import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { onTestFinished } from "vitest";

/** The sessions recorded by `scripts/opencode-sessions.ts`: rows by table. */
export type Rows = Record<string, Record<string, unknown>[]>;
type Value = string | number | null;

export const FIXTURE = fileURLToPath(new URL("../../../fixtures/traces/opencode", import.meta.url));

export const recorded = (version: 1 | 2): Rows =>
  JSON.parse(readFileSync(join(FIXTURE, "project", `v${version}.json`), "utf8")) as Rows;

const cellOf = (value: unknown): Value =>
  value !== null && typeof value === "object" ? JSON.stringify(value) : ((value ?? null) as Value);

/** Adds rows, or puts them in place of those with the same id. */
export function insert(db: DatabaseSync, rows: Rows): void {
  for (const [table, all] of Object.entries(rows))
    for (const row of all) {
      const names = Object.keys(row);
      db.prepare(
        `INSERT OR REPLACE INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      ).run(...Object.values(row).map(cellOf));
    }
}

/** A database with the tables of the recorded rows, and with those that nobody may read. */
export function database(file: string, ...sets: Rows[]): DatabaseSync {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  for (const [table, all] of sets.flatMap((rows) => Object.entries(rows))) {
    const names = [...new Set(all.flatMap((row) => Object.keys(row)))].map((name) =>
      /^(?:time_|seq$|ordinal$)/.test(name) ? `${name} INTEGER` : name,
    );
    const key = table === "session_part" ? "message_id, ordinal" : "id";
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (${names.join(", ")}, PRIMARY KEY (${key}))`);
  }
  db.exec("CREATE TABLE credential (id, value)");
  db.exec("INSERT INTO credential VALUES ('c', 'secret token')");
  return db;
}

export function temporary(): string {
  const dir = mkdtempSync(join(tmpdir(), "dz-opencode-db-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** A repository that has the servers of the recorded sessions. */
export function putConfig(dir: string): void {
  const server = { type: "local", command: ["x"] };
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "opencode.json"),
    JSON.stringify({ mcp: { alpha: server, beta: server } }),
  );
}
