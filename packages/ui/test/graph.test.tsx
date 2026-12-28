// @vitest-environment happy-dom
import type {
  GraphLayout,
  LayoutParams,
  StructureItem,
  StructureLink,
  StructureResult,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { linkStart, refusal } from "../src/screens/graph/connect.ts";
import { along, squeeze } from "../src/screens/graph/draw.ts";
import {
  around,
  blob,
  edgeOf,
  within as inside,
  lineUp,
  strandsOf,
  strandText,
  type Tag,
} from "../src/screens/graph/GraphCanvas.tsx";
import {
  ancestors,
  buildTree,
  bundled,
  frontier,
  type GKey,
  type GroupKey,
  initialExpansion,
  shownLinks,
} from "../src/screens/graph/hierarchy.ts";
import { GraphScreen } from "../src/screens/graph/index.tsx";
import { useLayout } from "../src/screens/graph/layoutState.ts";
import { relationOfType } from "../src/screens/graph/links.ts";
import { LABEL_H, ROW_H, Simulation, seed, sunflower } from "../src/screens/graph/sim.ts";
import { useNew } from "../src/shell/newState.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

afterEach(() => {
  cleanup();
  resetUi();
  useLayout.setState({ moved: {}, local: {} });
});

const data = () => recorded<StructureResult>("structure/get");
/** The arrow that opens and closes a group in the outline. */
const arrowOf = (tree: HTMLElement, name: string) =>
  within(tree)
    .getByRole("treeitem", { name: new RegExp(`^${name}, `) })
    .querySelector("[data-toggle]") as HTMLElement;
const treeOf = (s: StructureResult, ghosts = false) =>
  buildTree(
    ghosts ? s : { ...s, agents: s.agents.filter((a) => !a.ghost) },
    (i) => i.name,
    (a) => a.agent ?? "Main agent",
  );

/** A harness with many documents in folders, a few skills and links between them. */
function big(docs: number, skills = 10): StructureResult {
  const items: StructureItem[] = [];
  const links: StructureLink[] = [];
  const folders = ["api", "db", "ui"];
  for (let i = 0; i < docs; i++) {
    items.push({
      nodeId: `x:document:project:${i}`,
      kind: "document",
      name: `doc-${i}`,
      vendor: "x",
      layer: "project",
      load: "instructed",
      file: `.ai/knowledge/${folders[i % 3]}/${i % 2 ? "deep/" : ""}doc-${i}.md`,
      tokens: 10,
    });
    if (i > 0) {
      links.push({
        type: "references",
        from: { node: `x:document:project:${i - 1}` },
        to: { node: `x:document:project:${i}` },
      });
    }
  }
  for (let i = 0; i < skills; i++) {
    items.push({
      nodeId: `x:skill:project:s${i}`,
      kind: "skill",
      name: `s${i}`,
      vendor: "x",
      layer: "project",
      load: "on-invoke",
      file: `.ai/skills/s${i}/SKILL.md`,
      tokens: 50,
    });
    links.push({
      type: "canInvoke",
      from: { agent: "x:main" },
      to: { node: `x:skill:project:s${i}` },
      part: "metadata",
      origin: "computed",
    });
  }
  links.push({
    type: "loads",
    from: { agent: "x:main" },
    to: { node: "x:document:project:0" },
    part: "full",
    origin: "computed",
  });
  return {
    vendors: ["x"],
    agents: [{ key: "x:main", vendor: "x", agent: null, total: 100, unknown: 0 }],
    items,
    links,
    sessions: {},
  };
}

describe("graph hierarchy", () => {
  it("groups the harness by vendor, then kind, in the order of kinds", () => {
    const t = treeOf(data());
    expect(t.roots).toEqual(["g:claude-code", "g:codex"]);
    expect(t.groups.get("g:claude-code")?.children).toEqual([
      "g:claude-code/agent",
      "g:claude-code/command",
      "g:claude-code/skill",
      "g:claude-code/instruction",
      "g:claude-code/mcpServer",
      "g:claude-code/hook",
    ]);
    expect(t.leaves.size).toBe(16);
    expect(t.groups.get("g:claude-code")?.leaves).toBe(9);
    // With the agents known only from the logs.
    const usage = treeOf(data(), true);
    expect(usage.leaves.size).toBe(18);
    const agents = usage.groups.get("g:claude-code/agent");
    expect(agents?.children).toContain("a:claude-code:agent:sidechain");
    // Agent runs and component uses add up apart.
    expect(agents).toMatchObject({ runs: 5, uses: 0 });
    expect(usage.groups.get("g:claude-code/command")).toMatchObject({ runs: 0, uses: 2 });
  });

  it("folds many files into folders below their shared prefix", () => {
    const t = treeOf(big(300));
    const docs = t.groups.get("g:x/document");
    expect(docs?.children).toEqual(["g:x/document/api", "g:x/document/db", "g:x/document/ui"]);
    expect(t.groups.get("g:x/document/api")?.children[0]).toBe("g:x/document/api/deep");
    expect(t.groups.get("g:x/document/api")?.leaves).toBe(100);
    // A folder with one file is that file.
    expect(t.groups.get("g:x/skill")?.children).toHaveLength(10);
    expect(t.groups.get("g:x/skill")?.children.every((c) => c.startsWith("n:"))).toBe(true);
    expect(ancestors(t, "n:x:document:project:1")).toEqual([
      "g:x",
      "g:x/document",
      "g:x/document/db",
      "g:x/document/db/deep",
    ]);
  });

  it("opens the groups breadth first within a budget of shown nodes", () => {
    const t = treeOf(big(300));
    const open = initialExpansion(t);
    expect([...open].sort()).toEqual(["g:x", "g:x/agent", "g:x/document", "g:x/skill"]);
    const shown = frontier(t, open);
    expect(shown).toHaveLength(14);
    expect(shown).toContain("g:x/document/api");
    // Nothing opened: the roots alone.
    expect(frontier(t, new Set())).toEqual(["g:x"]);
  });

  it("adds up the links of closed groups into one line per pair", () => {
    const t = treeOf(big(300));
    const shown = frontier(t, initialExpansion(t));
    const links = shownLinks(t, shown);
    const refs = links.filter((l) => l.strands.names?.types.references);
    // Each of the 299 references crosses folders: three lines carry them all.
    expect(refs).toHaveLength(3);
    expect(refs.reduce((n, l) => n + l.count, 0)).toBe(299);
    expect(links.find((l) => l.from === "a:x:main" && l.strands.set?.types.loads)?.to).toBe(
      "g:x/document/api",
    );
    expect(links.filter((l) => l.strands.can?.types.canInvoke)).toHaveLength(10);
    // Links inside one shown node vanish; hidden types go.
    const closed = frontier(t, new Set<GroupKey>(["g:x"]));
    const few = shownLinks(t, closed, new Set(["canInvoke"]));
    expect(few).toEqual([
      expect.objectContaining({ from: "g:x/agent", to: "g:x/document", count: 1 }),
    ]);
  });

  it("tells used links from the ones of the config and the possible ones", () => {
    const t = treeOf(data());
    const all = frontier(t, new Set(t.groups.keys()));
    const between = (links: ReturnType<typeof shownLinks>, to: string) =>
      links.find((l) => l.from === "a:claude-code:main" && l.to === to)?.strands;
    const links = shownLinks(t, all);
    // Delegated to twice: used, whatever the config calls the link.
    expect(between(links, "a:claude-code:agent:code-reviewer")).toEqual({
      used: { types: { canDelegate: 1 }, count: 1, uses: 2, assumed: false },
    });
    expect(between(links, "n:claude-code:instruction:project:CLAUDE.md")?.set?.count).toBe(1);
    // A command only the logs link to its agent.
    const command = "n:claude-code:command:project:release-notes";
    expect(between(links, command)?.used).toMatchObject({ types: { used: 1 }, uses: 2 });
    // With the used links hidden, what the config says of them is left.
    const config = shownLinks(t, all, new Set(["used"]));
    expect(config.some((l) => l.strands.used)).toBe(false);
    expect(between(config, "a:claude-code:agent:code-reviewer")?.can?.count).toBe(1);
    expect(between(config, command)).toBeUndefined();
    // A closed group keeps a strand per relation.
    const folded = shownLinks(t, frontier(t, new Set<GroupKey>(["g:codex", "g:codex/agent"])));
    const skill = folded.filter((l) => l.to === "g:codex/skill");
    expect(skill.map((l) => Object.keys(l.strands))).toEqual(
      expect.arrayContaining([["used"], ["can"]]),
    );
  });

  it("folds the links into a crowded group to one line, and keeps the few", () => {
    const tree = treeOf(big(60));
    const every = new Set(tree.groups.keys());
    const links = shownLinks(tree, frontier(tree, every));
    const skills = [...tree.groups.keys()].find((k) => k.endsWith("/skill")) as GroupKey;
    const crowd = (key: GKey) =>
      ancestors(tree, key).includes(skills) ? skills : (undefined as GroupKey | undefined);
    const { rest, folded } = bundled(links, crowd);
    expect(folded).toHaveLength(10);
    expect(rest.filter((l) => l.to === skills)).toEqual([
      {
        from: "a:x:main",
        to: skills,
        strands: { can: { types: { canInvoke: 10 }, count: 10, uses: 0, assumed: false } },
        count: 10,
      },
    ]);
    // Nothing is lost: every link is drawn or stands in such a line.
    expect(rest.length - 1 + folded.length).toBe(links.length);
    expect(bundled(links, () => undefined)).toEqual({ rest: links, folded: [] });
  });

  it("draws many links within one crowded group only at the node in focus", () => {
    const link = (i: number) => ({
      from: `n:a${i}` as GKey,
      to: `n:a${i + 1}` as GKey,
      strands: { names: { types: { references: 1 }, count: 1, uses: 0, assumed: false } },
      count: 1,
    });
    const within = (n: number) =>
      bundled(
        Array.from({ length: n }, (_, i) => link(i)),
        () => "g:x/document" as GroupKey,
      );
    expect(within(3)).toMatchObject({ rest: { length: 3 }, folded: { length: 0 } });
    expect(within(20)).toMatchObject({ rest: { length: 0 }, folded: { length: 20 } });
  });

  it("shortens a name in the middle", () => {
    expect(squeeze("strategies-note-12", 9)).toBe("stra…e-12");
    expect(squeeze("short", 9)).toBe("short");
  });

  it("tells what is loaded at start from what a file only names", () => {
    expect(relationOfType("loads")).toBe("set");
    for (const type of ["references", "contains", "matches", "overrides", "scopedTo"] as const)
      expect(relationOfType(type)).toBe("names");
  });

  it("runs the links between two open groups through one place", () => {
    const at = { a: [0, 0], b: [0, 60], c: [0, 120], d: [600, 0], e: [600, 60], f: [600, 120] };
    const sim = new Simulation();
    sim.set(
      Object.entries(at).map(([key, [x = 0, y = 0]]) => ({ key, r: 10, x, y, vx: 0, vy: 0 })),
      [],
    );
    const area = (key: string, x: number) => ({
      key: key as GroupKey,
      label: key,
      outline: blob(
        [0, 60, 120].map((y) => ({ x, y, r: 10 })),
        20,
      ),
      x,
      below: x,
      top: -40,
      bottom: 160,
      left: x - 60,
      right: x + 60,
    });
    const link = (from: string, to: string) => ({
      from: from as GKey,
      to: to as GKey,
      strands: { names: { types: { references: 1 }, count: 1, uses: 0, assumed: false } },
      count: 1,
    });
    const drawn = (pairs: [string, string][]) => {
      const links = pairs.map(([from, to]) => link(from, to));
      const nodes = Object.keys(at).map((key) => ({
        key: key as GKey,
        cluster: (key < "d" ? "g:x/skill" : "g:x/document") as GroupKey,
        label: key,
        kind: "document",
        r: 10,
        group: false,
      }));
      const s = {
        sim,
        view: { x: 0, y: 0, k: 1 },
        areas: [area("g:x/skill", 0), area("g:x/document", 600)],
        props: { nodes },
        crowds: { rest: links },
      };
      return strandsOf(s as unknown as Parameters<typeof strandsOf>[0], links);
    };
    const many = drawn([
      ["a", "d"],
      ["b", "e"],
      ["c", "f"],
    ]);
    // One place to leave the one area, one to enter the other.
    expect(new Set(many.map((st) => JSON.stringify([st.c, st.d]))).size).toBe(1);
    expect(many[0]?.d).toBeDefined();
    // Two links, or links within one group, go their own way.
    const two: [string, string][] = [
      ["a", "d"],
      ["b", "e"],
    ];
    expect(drawn(two).some((st) => st.d)).toBe(false);
    const own: [string, string][] = [
      ["a", "b"],
      ["b", "c"],
      ["c", "a"],
    ];
    expect(drawn(own).some((st) => st.d)).toBe(false);
  });

  it("leads a line around a list, on the side with fewer nodes", () => {
    const list = { x0: -200, x1: 200, y0: -100, y1: 100 };
    const line = (y: number) => ({
      a: { x: -300, y },
      c: { x: -100, y },
      d: { x: 100, y },
      b: { x: 300, y },
    });
    const crosses = (way: Parameters<typeof along>[0]) =>
      Array.from({ length: 99 }, (_, i) => along(way, (i + 1) / 100)).some(
        (p) => p.x > -200 && p.x < 200 && p.y > -100 && p.y < 100,
      );
    // One that crosses nothing stays as it is.
    const clear = line(150);
    expect(around(clear, [list], [])).toBe(clear);
    expect(crosses(line(40))).toBe(true);
    const below = around(line(40), [list], []);
    expect(crosses(below)).toBe(false);
    expect(along(below, 0.5).y).toBeGreaterThan(100);
    // A row of nodes in the way makes the longer side the better one.
    const nodes = Array.from({ length: 40 }, (_, i) => ({ x: i * 20 - 400, y: 160, r: 60 }));
    const above = around(line(40), [list], nodes);
    expect(crosses(above)).toBe(false);
    expect(along(above, 0.5).y).toBeLessThan(-100);
  });

  it("puts the tags at the edge beside each other, and counts the ones without room", () => {
    const tags = (n: number, side: Tag["side"]): Tag[] =>
      Array.from({ length: n }, (_, i) => ({
        key: `n:${i}` as GKey,
        text: `n${i}`,
        side,
        relation: "can",
        x: 200,
        y: 200,
        wide: 100,
      }));
    expect(lineUp([], 0, 400)).toEqual([]);
    for (const [side, axis, long] of [
      ["left", "y", 24],
      ["top", "x", 0],
    ] as const) {
      const few = lineUp(tags(3, side), 8, 400).sort((a, b) => a[axis] - b[axis]);
      expect(few).toHaveLength(3);
      const all = lineUp(tags(30, side), 8, 400).sort((a, b) => a[axis] - b[axis]);
      const keys = all.filter((t) => t.key);
      expect(all.find((t) => !t.key)?.text).toBe(`${30 - keys.length} more`);
      for (const list of [few, all]) {
        for (const [i, t] of list.entries()) {
          const end = t[axis] + (long || t.wide);
          expect(t[axis]).toBeGreaterThanOrEqual(8);
          expect(end).toBeLessThanOrEqual(list[i + 1]?.[axis] ?? 400);
        }
      }
    }
  });

  it("says what a line is", () => {
    const strand = { types: { canInvoke: 3, used: 1 }, count: 4, uses: 5, assumed: false };
    expect(strandText("used", strand)).toBe("Used 5 times · can invoke (3)");
    expect(strandText("can", { types: { canDelegate: 1 }, count: 1, uses: 0, assumed: true })).toBe(
      "Can delegate · the vendor docs do not say for sure",
    );
  });
});

describe("graph layout", () => {
  it("settles to finite positions without overlaps", () => {
    const sim = new Simulation();
    const nodes = Array.from({ length: 40 }, (_, i) => {
      const at = seed(`n${i}`, { x: 0, y: 0 }, 30);
      return { key: `n${i}`, r: 6 + (i % 5) * 3, ...at, vx: 0, vy: 0, cluster: `c${i % 4}` };
    });
    const links = nodes.slice(1).map((n, i) => ({ source: `n${i}`, target: n.key, strength: 1 }));
    sim.set(nodes, links);
    sim.settle(600);
    for (const n of sim.nodes) {
      expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true);
    }
    for (let i = 0; i < sim.nodes.length; i++) {
      for (let j = i + 1; j < sim.nodes.length; j++) {
        const a = sim.nodes[i];
        const b = sim.nodes[j];
        if (!a || !b) continue;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan((a.r + b.r) * 0.8);
      }
    }
    expect(sim.running).toBe(false);
  });

  it("keeps the labels of the nodes apart", () => {
    const sim = new Simulation();
    sim.set(
      Array.from({ length: 24 }, (_, i) => {
        const at = seed(`n${i}`, { x: 0, y: 0 }, 60);
        return { key: `n${i}`, r: 12, hw: 60, ...at, vx: 0, vy: 0, cluster: "c" };
      }),
      [],
    );
    sim.settle(600);
    for (const [i, a] of sim.nodes.entries()) {
      for (const b of sim.nodes.slice(i + 1)) {
        const apart = Math.abs(a.x - b.x) > 115 || Math.abs(a.y - b.y) > 24 + LABEL_H - 4;
        expect(apart, `${a.key} ${b.key}`).toBe(true);
      }
    }
  });

  it("draws the area of a group as a soft curve around its members", () => {
    const circles = [
      { x: 500, y: 300, r: 20 },
      { x: 700, y: 300, r: 20 },
      { x: 600, y: 420, r: 40 },
    ];
    const outline = blob(circles, 10);
    for (const c of circles) {
      for (let i = 0; i < 12; i++) {
        const angle = (i / 12) * Math.PI * 2;
        expect(inside(outline, c.x + Math.cos(angle) * c.r, c.y + Math.sin(angle) * c.r)).toBe(
          true,
        );
      }
    }
    expect(inside(outline, 500, 440)).toBe(false);
    // No corner: the curve turns a little at every point.
    const turns = outline.map((p, i) => {
      const q = outline[(i + 1) % outline.length] ?? p;
      const r = outline[(i + 2) % outline.length] ?? p;
      const turn = Math.atan2(r.y - q.y, r.x - q.x) - Math.atan2(q.y - p.y, q.x - p.x);
      return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
    });
    expect(Math.max(...turns)).toBeLessThan(0.2);
  });

  it("keeps the groups apart, also when links cross between them", () => {
    const sim = new Simulation();
    const nodes = Array.from({ length: 24 }, (_, i) => {
      const at = seed(`n${i}`, { x: 0, y: 0 }, 80);
      const vendor = `v${i % 2}`;
      return { key: `n${i}`, r: 12, ...at, vx: 0, vy: 0, cluster: `${vendor}/k`, outer: [vendor] };
    });
    const links = nodes.slice(1).map((n) => ({ source: "n0", target: n.key, strength: 1 }));
    sim.set(nodes, links);
    sim.settle(600);
    const [a, b] = ["v0", "v1"].map((v) =>
      blob(
        sim.nodes.filter((n) => n.outer?.includes(v)),
        0,
      ),
    );
    expect(sim.nodes.filter((n) => inside(a ?? [], n.x, n.y))).toHaveLength(12);
    expect(sim.nodes.filter((n) => inside(b ?? [], n.x, n.y))).toHaveLength(12);
  });

  it("leaves the other groups as they are when a big one opens beside them", () => {
    const sim = new Simulation();
    const node = (key: string, cluster: string, at: { x: number; y: number }) => ({
      ...{ key, r: 14, hw: 40, cluster, outer: [cluster.split("/")[0] ?? ""] },
      ...{ x: at.x, y: at.y, vx: 0, vy: 0 },
    });
    const others = Array.from({ length: 10 }, (_, i) =>
      node(`o${i}`, i < 5 ? "a/k" : "b/k", seed(`o${i}`, { x: i < 5 ? 300 : -300, y: 0 }, 80)),
    );
    const size = (cluster: string) => {
      const of = sim.nodes.filter((n) => n.cluster === cluster);
      return Math.max(...of.flatMap((n) => of.map((m) => Math.hypot(n.x - m.x, n.y - m.y))));
    };
    const show = (docs: number) => {
      const nodes = [
        ...others,
        ...Array.from({ length: docs }, (_, i) =>
          node(`d${i}`, "c/docs", sunflower(i, { x: 0, y: 300 }, 46)),
        ),
      ];
      // One file of each other group points at every document: two hubs.
      const links = nodes.slice(10).flatMap((n) => [
        { source: "o0", target: n.key, strength: 0.5 },
        { source: "o5", target: n.key, strength: 0.5 },
      ]);
      sim.set(nodes, links);
      sim.reheat(0.5);
      sim.settle(999);
    };
    show(3);
    const before = [size("a/k"), size("b/k")];
    show(250);
    for (const [i, cluster] of ["a/k", "b/k"].entries())
      expect(size(cluster)).toBeLessThan((before[i] ?? 0) * 1.3);
    // About as big as what is in it.
    expect(size("c/docs")).toBeLessThan(2600);
  });

  it("opens a group around a node that somebody put somewhere", () => {
    const sim = new Simulation();
    const nodes = Array.from({ length: 12 }, (_, i) => ({
      ...{ key: `n${i}`, r: 12, cluster: "g", outer: ["v"], vx: 0, vy: 0 },
      ...(i === 0
        ? { x: 2000, y: 900, fixed: true }
        : { ...seed(`n${i}`, { x: 0, y: 0 }, 60), fresh: true }),
    }));
    sim.set(nodes, []);
    sim.settle(999);
    expect(sim.get("n0")).toMatchObject({ x: 2000, y: 900 });
    for (const n of sim.nodes) expect(Math.hypot(n.x - 2000, n.y - 900)).toBeLessThan(500);
  });

  /** Two groups: a list of rows, and a few nodes. */
  const lists = (rows: number, few = 6) => {
    const sim = new Simulation();
    const node = (key: string, cluster: string, more: object, i: number) => ({
      ...{ key, r: 10, cluster, outer: ["v"], x: i, y: 0, vx: 0, vy: 0, fresh: true, ...more },
    });
    sim.set(
      [
        ...Array.from({ length: rows }, (_, i) => node(`r${i}`, "v/list", { row: 200 }, i)),
        ...Array.from({ length: few }, (_, i) => node(`n${i}`, "v/few", { hw: 40 }, 900 + i)),
      ],
      [],
    );
    sim.settle(999);
    return sim;
  };
  const spots = (sim: Simulation) =>
    new Map(sim.nodes.map((n) => [n.key, `${Math.round(n.x)} ${Math.round(n.y)}`]));
  const movedSince = (sim: Simulation, was: Map<string, string>) =>
    [...spots(sim)].filter(([key, at]) => was.get(key) !== at).map(([key]) => key);
  /** Drags a node over these points and lets it go at the last one, as the canvas does. */
  const drag = (sim: Simulation, key: string, ...way: { x: number; y: number }[]) => {
    const n = sim.get(key);
    if (!n) throw new Error(key);
    n.fixed = true;
    sim.hold(key);
    for (const at of way) {
      Object.assign(n, { x: at.x, y: at.y });
      sim.makeRoom(key);
      sim.settle(200);
    }
    sim.drop();
    sim.settle(200);
  };

  it("stands the nodes of a big group in columns, in their order", () => {
    const sim = lists(60);
    const rows = sim.nodes.filter((n) => n.row);
    const columns = [...new Set(rows.map((n) => Math.round(n.x)))];
    expect(columns.length).toBeGreaterThan(1);
    // Down a column every row is a line further, and in the next it starts at the top again.
    for (const [i, n] of rows.slice(1).entries()) {
      const up = rows[i];
      if (!up) continue;
      if (Math.abs(n.x - up.x) < 1) expect(n.y - up.y).toBeCloseTo(ROW_H, 0);
      else expect(n.x - up.x).toBeGreaterThan(200);
    }
    // Nothing else stands among them.
    const [x0, x1] = [Math.min(...columns), Math.max(...columns) + 200];
    const ys = rows.map((n) => n.y);
    for (const n of sim.nodes.filter((n) => !n.row))
      expect(n.x > x0 && n.x < x1 && n.y > Math.min(...ys) && n.y < Math.max(...ys)).toBe(false);
  });

  it("moves only the dragged node and what it lies on", () => {
    const sim = lists(0, 8);
    const was = spots(sim);
    const target = sim.get("n5");
    if (!target) throw new Error("n5");
    // Past everything into the empty.
    drag(sim, "n0", { x: target.x, y: target.y }, { x: target.x + 3000, y: target.y });
    expect(movedSince(sim, was)).toEqual(["n0"]);
    // Onto another one.
    drag(sim, "n0", { x: target.x + 2, y: target.y });
    expect(movedSince(sim, was)).toContain("n5");
    for (const n of sim.nodes) {
      if (n.key === "n0") continue;
      const held = sim.get("n0");
      if (held) expect(Math.hypot(n.x - held.x, n.y - held.y)).toBeGreaterThan(20);
    }
  });

  it("swaps the row under a dragged one into the cell it left", () => {
    const sim = lists(40);
    const was = spots(sim);
    const at = sim.get("r30");
    if (!at) throw new Error("r30");
    drag(sim, "r3", { x: at.x, y: at.y });
    expect(movedSince(sim, was)).toEqual(["r3", "r30"]);
    expect(spots(sim).get("r30")).toBe(was.get("r3"));
    // The list stays also when the layout runs again.
    sim.reheat(0.5);
    sim.settle(999);
    const rows = movedSince(sim, was).filter((key) => key.startsWith("r"));
    expect(rows).toEqual(["r3", "r30"]);
  });

  it("grows an opened group in its place, and moves only what it grows over", () => {
    const node = (key: string, x: number, y: number, cluster?: string) => ({
      key,
      r: 12,
      hw: 20,
      x,
      y,
      vx: 0,
      vy: 0,
      ...(cluster ? { cluster } : {}),
    });
    const sim = new Simulation();
    const others = [node("near", 60, 0), node("far", 900, 0), node("off", 0, -900)];
    sim.set([node("g", 0, 0), ...others], [{ source: "far", target: "near", strength: 1 }]);
    sim.alpha = 0;
    const was = spots(sim);
    const inside = Array.from({ length: 8 }, (_, i) => {
      const angle = (i / 8) * Math.PI * 2;
      return node(`i${i}`, Math.cos(angle) * 20, Math.sin(angle) * 20, "g");
    });
    sim.set([...inside, ...sim.nodes.filter((n) => n.key !== "g")], []);
    sim.reheat(0.5, new Set(inside.map((n) => n.key)));
    sim.settle(999);
    expect(movedSince(sim, was).filter((key) => was.has(key))).toEqual(["near"]);
    const middle = (axis: "x" | "y") =>
      inside.reduce((sum, n) => sum + (sim.get(n.key)?.[axis] ?? 0), 0) / inside.length;
    expect(Math.hypot(middle("x"), middle("y"))).toBeLessThan(25);
    for (const n of inside) {
      const [a, b] = [sim.get(n.key), sim.get("near")];
      expect(Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.y ?? 0) - (b?.y ?? 0))).toBeGreaterThan(24);
    }
    // Closed again: everything goes back to its place.
    sim.set([node("g", 0, 0), ...sim.nodes.filter((n) => !n.cluster)], []);
    sim.goBack(new Map([["near", { x: 60, y: 0 }]]));
    sim.settle(999);
    expect(movedSince(sim, was)).toEqual([]);
  });

  it("does not move anything when only the links change", () => {
    const sim = new Simulation();
    const nodes = ["a", "b", "c"].map((key, i) => ({
      key,
      r: 12,
      x: i * 200,
      y: 0,
      vx: 0,
      vy: 0,
    }));
    sim.set(nodes, []);
    sim.alpha = 0;
    const was = spots(sim);
    sim.set(nodes, [{ source: "a", target: "c", strength: 1 }]);
    sim.reheat(0.1, new Set());
    sim.settle(999);
    expect(movedSince(sim, was)).toEqual([]);
  });

  it("ends a line to an open group at its rim", () => {
    const outline = blob([{ x: 0, y: 0, r: 50 }], 0);
    const edge = edgeOf(outline, { x: 0, y: 0 }, { x: 300, y: 0 });
    expect(edge.x).toBeCloseTo(50, 0);
    expect(edge.y).toBeCloseTo(0, 0);
  });

  it("starts from the same positions every time", () => {
    expect(seed("a", { x: 5, y: 5 }, 10)).toEqual(seed("a", { x: 5, y: 5 }, 10));
    expect(seed("a", { x: 0, y: 0 }, 10)).not.toEqual(seed("b", { x: 0, y: 0 }, 10));
  });
});

describe("places of the nodes", () => {
  const CLAUDE = "g:claude-code";
  const withLayout = (saved?: GraphLayout, skipped: string[] = []) => {
    const transport = fakeTransport({
      "structure/get": () => ({ ...data(), ...(saved ? { layout: saved } : {}) }),
      "structure/layout": (p) => {
        const { nodes } = p as LayoutParams;
        const kept = { ...saved, ...nodes };
        return {
          layout: Object.fromEntries(
            Object.entries(kept).filter(([key, to]) => to && !skipped.includes(key)),
          ),
          skipped,
        };
      },
    });
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />, transport);
    return () => transport.requests.filter((r) => r.method === "structure/layout");
  };
  const pick = async () => {
    const tree = await screen.findByRole("navigation", { name: "Outline" });
    fireEvent.click(within(tree).getByRole("treeitem", { name: /^Claude Code/ }));
    // An open group is an area, not a node.
    expect(screen.queryByText("Place in the graph")).toBeNull();
    click("Close group");
  };
  const button = (name: string) => screen.queryByRole("button", { name });
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

  it("moves a node with buttons, and saves only when asked", async () => {
    const sent = withLayout({ [CLAUDE]: { x: 100, y: 50 } });
    await pick();
    expect(button("Save layout")).toBeNull();
    click("Move Claude Code left");
    click("Move Claude Code down");
    expect(screen.getByText("Claude Code stands at 60, 90")).toBeTruthy();
    expect(sent()).toEqual([]);
    click("Save layout");
    await screen.findByText("Layout saved");
    expect(sent()[0]?.params).toEqual({ nodes: { [CLAUDE]: { x: 60, y: 90 } } });
    expect(button("Save layout")).toBeNull();
    expect(screen.getByText("Claude Code stands at 60, 90")).toBeTruthy();
    // Back where it was: nothing to save.
    click("Move Claude Code right");
    click("Move Claude Code left");
    expect(button("Save layout")).toBeNull();
  });

  it("lets a node go, one or all", async () => {
    const sent = withLayout({ [CLAUDE]: { x: 1, y: 1 }, "g:codex": { x: 2, y: 2 } });
    await pick();
    click("Let it float");
    expect(screen.getByText("The graph places Claude Code")).toBeTruthy();
    click("Reset");
    // Taken back while it is fresh, then done again.
    click("Undo the reset");
    expect(button("Undo the reset")).toBeNull();
    click("Reset");
    click("Save layout");
    await screen.findByText("Layout saved");
    expect(sent()[0]?.params).toEqual({ nodes: { [CLAUDE]: null, "g:codex": null } });
  });

  it("keeps the place of what cannot be saved for this page, and says so", async () => {
    withLayout(undefined, [CLAUDE]);
    await pick();
    click("Move Claude Code up");
    click("Save layout");
    expect(await screen.findByText(/1 node left out: not from a file of this/)).toBeTruthy();
    expect(button("Save layout")).toBeNull();
    expect(button("Let it float")).toBeTruthy();
  });
});

describe("links drawn by hand", () => {
  const vendorOf = (key: string) => key.split(":")[0] ?? "";
  const agent = (key: string, more: object = {}) => {
    const name = key.split(":")[2] ?? null;
    const nodeId = name && `${vendorOf(key)}:agent:project:${name}`;
    return {
      ...{ key, vendor: vendorOf(key), agent: name, total: 1, unknown: 0 },
      ...(nodeId ? { nodeId, file: `${name}.md` } : {}),
      ...more,
    };
  };
  const item = (nodeId: string) => {
    const [vendor = "", kind = "", layer = "", name = ""] = nodeId.split(":");
    return { nodeId, vendor, kind, layer, name, load: "on-invoke", file: `${name}.md`, tokens: 1 };
  };
  const tree = treeOf({
    vendors: ["claude-code", "codex"],
    agents: [
      agent("claude-code:main"),
      agent("claude-code:agent:planner"),
      agent("claude-code:agent:builder"),
      agent("claude-code:agent:Explore", { nodeId: undefined, file: undefined }),
      agent("codex:agent:planner"),
    ],
    items: [
      item("claude-code:skill:project:ship"),
      item("claude-code:skill:user:mine"),
      item("claude-code:hook:project:check"),
    ],
    links: [
      {
        type: "asks",
        from: { node: "claude-code:skill:project:ship" },
        to: { agent: "claude-code:agent:planner" },
        asked: {
          ...{ file: "ship.md", line: 5, quote: "1. Start the agent `planner`: plan." },
          ...{ step: { number: 1, task: "plan" }, can: "yes", reason: "it may" },
        },
      },
    ],
    sessions: {},
  } as unknown as StructureResult);
  const SHIP = "n:claude-code:skill:project:ship";
  const PLANNER = "a:claude-code:agent:planner";
  const BUILDER = "a:claude-code:agent:builder";

  it("goes to an agent of the same vendor, and is a new step or the one that is there", () => {
    const from = { id: "claude-code:skill:project:ship", kind: "skill", name: "ship" };
    expect(linkStart(tree, SHIP, BUILDER)).toEqual({ from, to: "builder" });
    expect(linkStart(tree, SHIP, PLANNER)).toEqual({
      from,
      step: { to: "planner", number: 1, task: "plan" },
    });
    expect(linkStart(tree, PLANNER, BUILDER)?.from.kind).toBe("agent");
  });

  it("says why nothing else can take it", () => {
    const why = (from: string, to: string) => {
      expect(linkStart(tree, from as never, to as never)).toBeUndefined();
      return refusal(tree, from as never, to as never);
    };
    expect(why(SHIP, "n:claude-code:hook:project:check")).toMatch(/Only an agent/);
    expect(why(SHIP, "a:claude-code:main")).toMatch(/main agent starts/);
    expect(why(SHIP, "a:claude-code:agent:Explore")).toMatch(/no file here/);
    expect(why(SHIP, "a:codex:agent:planner")).toBe("Claude Code cannot start an agent of Codex");
    expect(why(SHIP, "g:claude-code/agent")).toMatch(/Open the group/);
    expect(why(PLANNER, PLANNER)).toMatch(/to itself/);
    expect(why("n:claude-code:skill:user:mine", PLANNER)).toMatch(/not in this repository/);
  });
});

describe("the shelf", () => {
  const ground = (under?: GKey) =>
    act(() =>
      useLayout.setState({ groundAt: ({ x, y }) => (x > 100 ? { x, y, under } : undefined) }),
    );
  const show = async () => {
    const creates = [{ vendor: "claude-code", kinds: ["hook"], here: true }];
    const transport = fakeTransport({
      "structure/get": data,
      initialize: () => ({ creates }),
    });
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />, transport);
    await screen.findByRole("navigation", { name: "Outline" });
    await waitFor(() =>
      expect(transport.requests.some((r) => r.method === "initialize")).toBe(true),
    );
    return screen.getByRole("button", { name: "Add hook" });
  };
  afterEach(() => useNew.setState({ start: undefined }));
  const drag = (button: HTMLElement, x: number) => {
    fireEvent.pointerDown(button, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(button, { clientX: x, clientY: 50 });
  };
  const landing = () => document.querySelector<HTMLElement>(".dz-gcanvas")?.dataset.landing;
  const drop = (button: HTMLElement, x: number) => {
    fireEvent.pointerUp(button, { clientX: x, clientY: 50 });
    fireEvent.click(button);
  };

  it("creates for the vendor it is dropped on", async () => {
    const button = await show();
    ground("g:claude-code");
    drag(button, 200);
    expect(screen.getByText("Add hook for Claude Code")).toBeTruthy();
    expect(landing()).toBe("over");
    drop(button, 200);
    expect(useNew.getState().start).toMatchObject({ kind: "hook", vendors: ["claude-code"] });
    expect(screen.queryByText("Add hook for Claude Code")).toBeNull();
    expect(landing()).toBeUndefined();
  });

  it("does not promise a vendor for an instruction: its path says for whom it is", async () => {
    await show();
    ground("g:claude-code");
    const tile = screen.getByRole("button", { name: "Add instruction" });
    drag(tile, 200);
    drop(tile, 200);
    expect(useNew.getState().start).toMatchObject({ kind: "instruction" });
    expect(useNew.getState().start?.vendors).toBeUndefined();
  });

  it("does nothing beside the graph or after Escape, and a click still works", async () => {
    const button = await show();
    ground();
    drag(button, 50);
    expect(screen.getByText("Drop it on the graph")).toBeTruthy();
    // The graph says where it can go before the pointer is there.
    expect(landing()).toBe("wait");
    drop(button, 50);
    expect(useNew.getState().start).toBeUndefined();
    drag(button, 200);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(landing()).toBeUndefined();
    drop(button, 200);
    expect(useNew.getState().start).toBeUndefined();
    fireEvent.click(button);
    expect(useNew.getState().start).toMatchObject({ kind: "hook" });
    expect(useNew.getState().start?.vendors).toBeUndefined();
  });
});

describe("graph screen", () => {
  it("offers a first file where there is nothing yet", async () => {
    useUi.getState().showScreen("structure");
    const empty = () => ({
      ...recorded<object>("structure/get"),
      items: [],
      agents: [],
      links: [],
    });
    renderWith(<GraphScreen />, fakeTransport({ "structure/get": empty }));
    fireEvent.click(await screen.findByRole("button", { name: "Create CLAUDE.md" }));
    expect(useNew.getState().start).toMatchObject({ kind: "instruction", name: "CLAUDE.md" });
    useNew.setState({ start: undefined });
  });

  const count = () => document.querySelector(".dz-mcount")?.textContent;
  const outline = () => screen.findByRole("navigation", { name: "Outline" });

  it("shows the groups in an outline that opens and closes them", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    const tree = await outline();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Structure");
    expect(count()).toBe("16 items as 16 nodes · 17 links");
    const group = within(tree).getByRole("treeitem", { name: "Claude Code, 9 items" });
    expect(group.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(arrowOf(tree, "Claude Code"));
    expect(count()).toBe("16 items as 8 nodes · 7 links");
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(within(tree).queryByRole("treeitem", { name: /^code-reviewer/ })).toBeNull();
    // Selecting a group shows what is inside it and opens it from there.
    fireEvent.click(within(tree).getByRole("treeitem", { name: /^Claude Code/ }));
    const details = screen.getByRole("complementary", { name: "Details of Claude Code" });
    expect(within(details).getByText("9 items")).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: "Open group" }));
    expect(count()).toBe("16 items as 16 nodes · 17 links");
  });

  it("shows the links of a component and walks to the other end", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    const tree = await outline();
    fireEvent.click(within(tree).getByRole("treeitem", { name: /^code-reviewer/ }));
    const details = screen.getByRole("complementary", { name: "Details of code-reviewer" });
    expect(within(details).getByText("Subagent")).toBeTruthy();
    expect(within(details).getByRole("heading", { name: /^Takes work from/ })).toBeTruthy();
    expect(within(details).getByRole("heading", { name: /^Loads at start/ })).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: "CLAUDE.md" }));
    expect(screen.getByRole("complementary", { name: "Details of CLAUDE.md" })).toBeTruthy();
    // Esc lets go, also when the focus is nowhere, as after a click on the graph.
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    const row = within(tree).getByRole("treeitem", { name: /^CLAUDE\.md/ });
    expect(document.activeElement).toBe(row);
    // So does Close, and the focus does not fall out of the page.
    fireEvent.click(row);
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    fireEvent.click(close);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("is as it was left after a visit to another screen", async () => {
    useUi.getState().showScreen("structure");
    const first = renderWith(<GraphScreen />);
    const tree = await outline();
    fireEvent.click(arrowOf(tree, "Codex"));
    fireEvent.click(within(tree).getByRole("treeitem", { name: /^code-reviewer/ }));
    const left = count();
    first.unmount();
    renderWith(<GraphScreen />);
    await outline();
    expect(count()).toBe(left);
    expect(screen.getByRole("complementary", { name: "Details of code-reviewer" })).toBeTruthy();
  });

  it("filters the outline by name or path and walks through what it found", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    const tree = await outline();
    // What is in a closed group is found too.
    fireEvent.click(arrowOf(tree, "Claude Code"));
    const field = within(tree).getByRole("searchbox", { name: "Filter by name or path" });
    fireEvent.change(field, { target: { value: "code-rev" } });
    expect(within(tree).getByRole("treeitem", { name: /^code-reviewer/ })).toBeTruthy();
    expect(within(tree).queryByRole("treeitem", { name: /^Codex/ })).toBeNull();
    // All of it is open: there is nothing to fold.
    expect(tree.querySelector("[data-toggle]")).toBeNull();
    // Enter opens its groups and picks it; Escape clears the field and keeps what is picked.
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("complementary", { name: "Details of code-reviewer" })).toBeTruthy();
    expect(count()).toBe("16 items as 16 nodes · 17 links");
    expect(within(tree).getByText("1 of 1")).toBeTruthy();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(within(tree).getByRole("treeitem", { name: /^Codex/ })).toBeTruthy();
    expect(screen.getByRole("complementary")).toBeTruthy();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.change(field, { target: { value: "nothing like this" } });
    expect(within(tree).getByText(/^No component/)).toBeTruthy();
  });

  it("is one stop of the Tab key, and the arrows walk through the outline", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    const tree = await outline();
    const rows = () => within(tree).getAllByRole("treeitem");
    const stops = () => rows().filter((r) => r.tabIndex === 0);
    expect(stops()).toHaveLength(1);
    const [vendor] = stops();
    vendor?.focus();
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement as HTMLElement, { key });
    const at = () => document.activeElement?.getAttribute("aria-label");
    const name = at();
    press("ArrowRight");
    expect(document.activeElement?.getAttribute("aria-level")).toBe("2");
    expect(stops()).toEqual([document.activeElement]);
    // Left: closes the group, then goes to the one around it.
    press("ArrowLeft");
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
    press("ArrowLeft");
    expect(at()).toBe(name);
    press("End");
    expect(document.activeElement).toBe(rows().at(-1));
    press("Home");
    expect(at()).toBe(name);
    press("Enter");
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("complementary")).toBeTruthy();
    // From the filter down into the list.
    const field = within(tree).getByRole("searchbox");
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(at()).toBe(name);
  });

  it("says why no link can be drawn from the main agent", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    const tree = await outline();
    fireEvent.click(within(tree).getAllByRole("treeitem", { name: "Main agent" })[0] as Element);
    expect(screen.getByText(/^The main agent has no file of its own/)).toBeTruthy();
    fireEvent.click(within(tree).getByRole("treeitem", { name: /^code-reviewer/ }));
    expect(screen.queryByText(/^The main agent has no file of its own/)).toBeNull();
  });

  it("filters and sorts a long table, and draws a part of it at first", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />, fakeTransport({ "structure/get": () => big(250) }));
    await outline();
    fireEvent.click(screen.getByRole("radio", { name: "Table" }));
    const names = () => screen.getAllByRole("rowheader").map((r) => r.textContent);
    expect(names()).toHaveLength(100);
    fireEvent.click(screen.getByRole("button", { name: /^Show 100 more of 2\d\d$/ }));
    expect(names()).toHaveLength(200);
    const field = screen.getByRole("searchbox", { name: "Filter by name or path" });
    fireEvent.change(field, { target: { value: "doc-24" } });
    expect(names()).toHaveLength(11);
    const by = () => screen.getByRole("columnheader", { name: "Component" });
    const sort = () => fireEvent.click(within(by()).getByRole("button"));
    sort();
    expect(by().getAttribute("aria-sort")).toBe("ascending");
    expect(names()[0]).toBe("doc-24");
    sort();
    expect(by().getAttribute("aria-sort")).toBe("descending");
    expect(names()[0]).toBe("doc-249");
    sort();
    expect(by().getAttribute("aria-sort")).toBe("none");
    fireEvent.change(field, { target: { value: "nothing like this" } });
    expect(screen.getByText(/^No component/)).toBeTruthy();
  });

  it("shows a component that another screen asks for", async () => {
    const item = data().agents.find((a) => a.agent === "code-reviewer");
    useLayout.setState({ wanted: item?.nodeId, filter: "old", expanded: new Set() });
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    await outline();
    expect(screen.getByRole("complementary", { name: "Details of code-reviewer" })).toBeTruthy();
    expect(useLayout.getState()).toMatchObject({ wanted: undefined, filter: "" });
  });

  it("lists the rest of a long group when asked", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />, fakeTransport({ "structure/get": () => big(4, 60) }));
    const tree = await outline();
    fireEvent.click(within(tree).getByRole("treeitem", { name: /^Skills/ }));
    const details = screen.getByRole("complementary");
    expect(within(details).queryByRole("button", { name: "s59" })).toBeNull();
    fireEvent.click(within(details).getByRole("button", { name: "Show 20 more" }));
    expect(within(details).getByRole("button", { name: "s59" })).toBeTruthy();
    expect(within(details).queryByRole("button", { name: /^Show \d+ more/ })).toBeNull();
  });

  it("takes back a reset that only closed groups", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    const tree = await outline();
    fireEvent.click(arrowOf(tree, "Claude Code"));
    const left = count();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(count()).not.toBe(left);
    fireEvent.click(screen.getByRole("button", { name: "Undo the reset" }));
    expect(count()).toBe(left);
  });

  it("folds the shelf to its heading and remembers it", async () => {
    onTestFinished(() => localStorage.clear());
    useUi.getState().showScreen("structure");
    const first = renderWith(<GraphScreen />);
    await outline();
    const tile = () => screen.queryByRole("button", { name: "Add skill" });
    expect(tile()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(tile()).toBeNull();
    first.unmount();
    renderWith(<GraphScreen />);
    await outline();
    expect(tile()).toBeNull();
  });

  it("scrolls the outline to what is picked, and not the page", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    const tree = await outline();
    const list = tree.querySelector(".dz-golist") as HTMLElement;
    const box = (top: number, height: number) => ({ top, height, bottom: top + height }) as DOMRect;
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      return this === list ? box(100, 200) : box(700 - list.scrollTop, 26);
    });
    onTestFinished(() => rects.mockRestore());
    fireEvent.click(within(tree).getByRole("treeitem", { name: /^code-reviewer/ }));
    const at = 700 - list.scrollTop;
    expect(at).toBeGreaterThan(100);
    expect(at + 26).toBeLessThanOrEqual(300);
    expect(document.scrollingElement?.scrollTop ?? 0).toBe(0);
  });

  it("filters the links with the legend of their strokes", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    await outline();
    const legend = screen.getByRole("group", { name: "Links shown" });
    expect(
      within(legend)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Used in sessions", "Loads at start", "Can invoke", "Can delegate"]);
    const used = within(legend).getByRole("button", { name: "Used in sessions" });
    fireEvent.click(used);
    expect(used.getAttribute("aria-pressed")).toBe("false");
    // The three links that only the logs know are gone.
    expect(count()).toBe("16 items as 16 nodes · 14 links");
  });

  it("lists the components of the config in a table, without the agents of the logs", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    await outline();
    fireEvent.click(screen.getByRole("radio", { name: "Table" }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(17);
    expect(within(table).getByRole("rowheader", { name: "release-notes" })).toBeTruthy();
    expect(within(table).queryByRole("rowheader", { name: "sidechain" })).toBeNull();
  });
});
