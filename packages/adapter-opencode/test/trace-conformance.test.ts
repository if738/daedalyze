import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { traceConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { afterAll } from "vitest";
import { adapter } from "../src/index.ts";
import { database, FIXTURE, insert, putConfig, recorded } from "./sessions.ts";

const dir = mkdtempSync(join(tmpdir(), "dz-opencode-traces-"));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

traceConformanceSuite(adapter, {
  fixture: FIXTURE,
  prepare: () => {
    putConfig(dir);
    for (const version of [1, 2] as const) {
      const rows = recorded(version);
      const db = database(join(dir, `opencode-v${version}.db`), rows);
      insert(db, rows);
      db.close();
    }
    return dir;
  },
  privateText: [
    "private",
    "SUBTASK",
    "exit 3",
    "curl",
    "Types first",
    "Push the tag",
    "Objective",
    "tools.alpha",
    "secret token",
  ],
});
