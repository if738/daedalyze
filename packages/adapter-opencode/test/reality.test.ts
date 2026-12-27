import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ContextPoint } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import { nodeText, SourceReader } from "../../engine/src/content.ts";
import { adapter } from "../src/index.ts";
import { CASES, type Case, filled, instructionMarks, isFor } from "./reality/cases.ts";

const recorded = JSON.parse(
  readFileSync(new URL("./reality/recorded.json", import.meta.url), "utf8"),
) as Record<string, Record<string, string[]>>;
const base = mkdtempSync(join(tmpdir(), "dz-opencode-reality-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function put(dir: string, files: Record<string, string> = {}): void {
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(filled(files, { node: "node", mcp: "mcp" }))) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

/** What the context has at one point, in the words of `recorded.json`. */
async function context(ir: HarnessIR, reader: SourceReader, at: ContextPoint): Promise<string[]> {
  const nodes = new Map(ir.nodes.map((n) => [n.id, n]));
  const marks: string[] = [];
  for (const { nodeId, part } of adapter.resolveContext(ir, at)) {
    const node = nodes.get(nodeId) as IRNode;
    if (node.kind === "mcpServer")
      marks.push(
        part === "name" ? `server ${node.name}` : `tool ${node.name}_${node.args?.at(-1)}`,
      );
    else if (part === "full")
      marks.push(...instructionMarks((await nodeText(node, part, reader)) ?? ""));
    else if (node.kind === "skill" || node.kind === "agent") {
      const about = node.description ? `: ${node.description}` : "";
      // The descriptions of built-in agents are not known here.
      if (about || !node.ext?.builtIn) marks.push(`${node.kind} ${node.name}${about}`);
    }
  }
  return [...new Set(marks)];
}

async function computed(example: Case, version: 1 | 2): Promise<string[]> {
  const home = mkdtempSync(join(base, "case-"));
  const root = join(home, "code/repo");
  put(home, example.home);
  put(root, {
    ...example.files,
    ".daedalyze/config.yaml": `versions:\n  opencode: ${version}\n`,
  });
  put(join(home, "etc"), example.managed);
  const repo = {
    root,
    homeDir: home,
    managedDirs: { opencode: join(home, "etc") },
    ...(example.launch ? { launchDir: example.launch } : {}),
  };
  const ir = await adapter.parse(repo, ["managed", "user", "project", "local"]);
  const reader = new SourceReader(repo);
  const { view, agent } = example;
  const start = await context(ir, reader, { phase: "session-start" });
  const later = view ? await context(ir, reader, { phase: "file-access", path: view }) : [];
  const ofAgent = agent ? await context(ir, reader, { phase: "session-start", agent }) : [];
  return [
    ...start,
    ...later.map((m) => `on view: ${m}`),
    ...ofAgent.map((m) => `subagent: ${m}`),
  ].sort();
}

describe.each(Object.keys(recorded))("context as in OpenCode %s", (release) => {
  const version = release.startsWith("1.") ? 1 : 2;
  const cases = CASES.filter((c) => isFor(c, version));

  it("has a record of every case", () => {
    expect(Object.keys(recorded[release] ?? {})).toEqual(cases.map((c) => c.name));
  });

  it.each(cases.map((c) => [c.name, c] as const))("%s", async (name, example) => {
    // In the list of subagents an agent finds itself too; that line is not counted.
    const itself = `subagent: agent ${example.agent}`;
    const real = (recorded[release]?.[name] ?? []).filter(
      (mark) => !(example.agent && mark.startsWith(itself)),
    );
    expect(await computed(example, version)).toEqual(real.sort());
  });
});
