import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localCounter } from "@daedalyze/engine";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  budgetReports,
  HarnessService,
  knownSize,
  loadHarness,
  mcpSizesFile,
  readMcpSizes,
  saveMcpSizes,
  serverDigest,
  sizeOf,
} from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-sizes-"));
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});
let n = 0;
let root = "";
beforeEach(() => {
  root = join(tmp, String(n++));
  mkdirSync(join(root, ".daedalyze"), { recursive: true });
  vi.stubEnv("XDG_CACHE_HOME", join(root, "cache"));
  writeFileSync(
    join(root, ".mcp.json"),
    JSON.stringify({ mcpServers: { db: { ...server, alwaysLoad: true } } }),
  );
});

const server = { command: "db-server", args: ["--fast"] };
const counter = localCounter();
const answer = {
  tools: [{ name: "query", description: "Runs a query", inputSchema: { type: "object" } }],
  instructions: "Be kind.",
};
const measure = async () =>
  saveMcpSizes({ [serverDigest(root, server)]: await sizeOf(answer, [counter]) });

describe("sizes of MCP servers", () => {
  it("depend on the config and the repository, not on the order of its fields", () => {
    const a = serverDigest(root, { command: "x", env: { A: "1", B: "2" }, envVars: ["C", "D"] });
    expect(serverDigest(root, { command: "x", env: { B: "2", A: "1" }, envVars: ["D", "C"] })).toBe(
      a,
    );
    expect(
      serverDigest(tmp, { command: "x", env: { A: "1", B: "2" }, envVars: ["C", "D"] }),
    ).not.toBe(a);
    const url = { url: "https://example.com/mcp" };
    expect(serverDigest(root, url)).toBe(serverDigest(tmp, url));
  });

  it("are kept next to those of other servers; a broken file holds nothing", async () => {
    const at = new Date("2026-12-27T10:00:00Z");
    await saveMcpSizes({ one: await sizeOf(answer, [counter], at) });
    await saveMcpSizes({ two: await sizeOf({ tools: [] }, [counter], at) });
    const sizes = await readMcpSizes();
    expect(Object.keys(sizes)).toEqual(["one", "two"]);
    const full = knownSize(sizes, "one", counter.id, "full");
    expect(full).toMatchObject({ at: at.toISOString() });
    expect(knownSize(sizes, "one", counter.id, "name")?.tokens).toBeLessThan(full?.tokens ?? 0);
    // Counted for another model it is not known.
    expect(knownSize(sizes, "one", "anthropic:x", "full")).toBeUndefined();
    writeFileSync(mcpSizesFile(), "{");
    expect(await readMcpSizes()).toEqual({});
  });

  it("hold for another state of the same repository", async () => {
    await measure();
    const other = join(root, "other");
    mkdirSync(other);
    writeFileSync(join(other, ".mcp.json"), JSON.stringify({ mcpServers: { db: server } }));
    const harness = await loadHarness({ path: other });
    const tokens = async (measuredIn?: string) =>
      (await budgetReports(harness, measuredIn ? { measuredIn } : {}, counter))[0]?.report.lines[0]
        ?.tokens;
    expect(await tokens()).toBeNull();
    expect(await tokens(root)).toBeGreaterThan(0);
  });

  it("reach a running service, and a crossed limit names the server", async () => {
    writeFileSync(
      join(root, ".daedalyze/config.yaml"),
      "budgets:\n  mcp_schema_tokens_per_server: { warn: 5 }\n",
    );
    const service = new HarnessService({ path: root, store: ":memory:", counter });
    try {
      const line = async () =>
        (await service.context({ vendor: "claude-code" })).report.lines.find(
          (l) => l.kind === "mcpServer",
        );
      expect(await line()).toMatchObject({ tokens: null });
      await measure();
      expect(await line()).toMatchObject({ size: { origin: "observed" } });
      const found = (await service.findings()).findings.filter((f) => f.source === "budget");
      expect(found).toMatchObject([
        {
          code: "budget/mcp-schema",
          nodeId: "claude-code:mcpServer:project:db",
          location: { file: ".mcp.json" },
        },
      ]);
      expect(found[0]).not.toHaveProperty("agent");
    } finally {
      await service.close();
    }
  });
});
