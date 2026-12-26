import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { dispatch, ErrorCodes, HarnessService, LAYOUT_FILE } from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-layout-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

let n = 0;
let root = "";
let service: HarnessService;
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const skill = (name: string) =>
  put(
    `.claude/skills/${name}/SKILL.md`,
    `---\nname: ${name}\ndescription: Does ${name}\n---\nDo it.\n`,
  );
beforeEach(() => {
  const base = join(tmp, String(n++));
  root = join(base, "repo");
  put("CLAUDE.md", "- Be brief.\n");
  skill("ship");
  skill("old");
  put(".claude/agents/planner.md", "---\nname: planner\ndescription: Plans\n---\nPlan.\n");
  put("../home/.claude/skills/mine/SKILL.md", "---\nname: mine\ndescription: Mine\n---\nMine.\n");
  service = new HarnessService({
    path: root,
    user: true,
    home: join(base, "home"),
    store: ":memory:",
  });
});
afterEach(() => service.close());

const file = () => readFileSync(join(root, LAYOUT_FILE), "utf8");
const SHIP = "n:claude-code:skill:project:ship";
const OLD = "n:claude-code:skill:project:old";
const PLANNER = "a:claude-code:agent:planner";

describe("the layout of the graph", () => {
  it("is a line for each node in the order of the keys, so a move changes one line", async () => {
    expect((await service.structure()).layout).toBeUndefined();
    await service.saveLayout({
      nodes: { [SHIP]: { x: 10.4, y: -20.6 }, "g:claude-code/skill": { x: 1, y: 2 } },
    });
    await service.saveLayout({
      nodes: { [PLANNER]: { x: 5, y: 5 }, "a:claude-code:main": { x: 0, y: 0 } },
    });
    expect(file()).toBe(`{
  "version": 1,
  "nodes": {
    "a:claude-code:agent:planner": [5, 5],
    "a:claude-code:main": [0, 0],
    "g:claude-code/skill": [1, 2],
    "n:claude-code:skill:project:ship": [10, -21]
  }
}
`);
    const before = file().split("\n");
    await service.saveLayout({ nodes: { [SHIP]: { x: 11, y: -21 } } });
    expect(
      file()
        .split("\n")
        .filter((line, i) => line !== before[i]),
    ).toHaveLength(1);
    expect((await service.structure()).layout?.[SHIP]).toEqual({ x: 11, y: -21 });
  });

  it("forgets what is let go and what the repository no longer has", async () => {
    await service.saveLayout({
      nodes: { [SHIP]: { x: 1, y: 1 }, [OLD]: { x: 2, y: 2 }, [PLANNER]: { x: 3, y: 3 } },
    });
    rmSync(join(root, ".claude/skills/old"), { recursive: true });
    await service.reload();
    const { layout } = await service.saveLayout({ nodes: { [SHIP]: null } });
    expect(Object.keys(layout)).toEqual([PLANNER]);
    // The last place takes the file with it.
    await service.saveLayout({ nodes: { [PLANNER]: null } });
    expect(existsSync(join(root, LAYOUT_FILE))).toBe(false);
  });

  it("names nothing of the home directory, and nothing it does not know", async () => {
    const mine = (await service.structure()).items.find((i) => i.name === "mine");
    expect(mine).toBeDefined();
    const keys = [
      `n:${mine?.nodeId}`,
      "n:x:skill:project:y",
      "g:codex",
      "g:claude-code/skill/mine",
    ];
    const { skipped } = await service.saveLayout({
      nodes: Object.fromEntries(keys.map((key) => [key, { x: 1, y: 1 }])),
    });
    expect(skipped).toEqual(keys);
    expect(existsSync(join(root, LAYOUT_FILE))).toBe(false);
  });

  it("does not overwrite a file it cannot read", async () => {
    put(LAYOUT_FILE, "<<<<<<< HEAD\n{}\n");
    const { layout, layoutProblem } = await service.structure();
    expect(layout).toBeUndefined();
    expect(layoutProblem).toContain("is not understood");
    await expect(service.saveLayout({ nodes: { [SHIP]: { x: 1, y: 1 } } })).rejects.toThrow(
      "Repair or delete it first",
    );
    expect(file()).toContain("<<<<<<<");
  });

  it("takes only numbers of a screen, and does not change the harness", async () => {
    const context = { signal: new AbortController().signal, notify: () => {} };
    for (const nodes of [{ [SHIP]: { x: 1e9, y: 0 } }, { [SHIP]: { x: "1", y: 0 } }, { z: null }])
      await expect(
        dispatch(service, "structure/layout", { nodes }, context as never),
      ).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    const before = JSON.stringify((await service.structure()).items);
    await service.saveLayout({ nodes: { [SHIP]: { x: 1, y: 1 } } });
    await service.reload();
    expect(JSON.stringify((await service.structure()).items)).toBe(before);
  });
});
