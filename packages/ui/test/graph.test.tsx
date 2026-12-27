// @vitest-environment happy-dom
import type {
  GraphLayout,
  LayoutParams,
  StructureItem,
  StructureLink,
  StructureResult,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { linkStart, refusal } from "../src/screens/graph/connect.ts";
import { blob, within as inside, strandText } from "../src/screens/graph/GraphCanvas.tsx";
import {
  ancestors,
  buildTree,
  frontier,
  type GKey,
  type GroupKey,
  initialExpansion,
  shownLinks,
} from "../src/screens/graph/hierarchy.ts";
import { GraphScreen } from "../src/screens/graph/index.tsx";
import { useLayout } from "../src/screens/graph/layoutState.ts";
import { LABEL_H, Simulation, seed } from "../src/screens/graph/sim.ts";
import { useNew } from "../src/shell/newState.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

afterEach(() => {
  cleanup();
  resetUi();
  useLayout.setState({ moved: {}, local: {} });
});

const data = () => recorded<StructureResult>("structure/get");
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
    const refs = links.filter((l) => l.strands.set?.types.references);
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
    fireEvent.click(within(tree).getByRole("button", { name: /^Claude Code/ }));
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
    expect(count()).toBe("16 nodes of 16 items · 17 links");
    const toggle = within(tree).getByRole("button", { name: "Close Claude Code" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(count()).toBe("8 nodes of 16 items · 7 links");
    expect(within(tree).getByRole("button", { name: "Open Claude Code" })).toBeTruthy();
    expect(within(tree).queryByRole("button", { name: /^code-reviewer/ })).toBeNull();
    // Selecting a group shows what is inside it and opens it from there.
    fireEvent.click(within(tree).getByRole("button", { name: /^Claude Code/ }));
    const details = screen.getByRole("complementary", { name: "Details of Claude Code" });
    expect(within(details).getByText("9 items")).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: "Open group" }));
    expect(count()).toBe("16 nodes of 16 items · 17 links");
  });

  it("shows the links of a component and walks to the other end", async () => {
    useUi.getState().showScreen("structure");
    renderWith(<GraphScreen />);
    const tree = await outline();
    fireEvent.click(within(tree).getByRole("button", { name: /^code-reviewer/ }));
    const details = screen.getByRole("complementary", { name: "Details of code-reviewer" });
    expect(within(details).getByText("Subagent")).toBeTruthy();
    expect(within(details).getByRole("heading", { name: /^Takes work from/ })).toBeTruthy();
    expect(within(details).getByRole("heading", { name: /^Loads at start/ })).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: "CLAUDE.md" }));
    expect(screen.getByRole("complementary", { name: "Details of CLAUDE.md" })).toBeTruthy();
    // Esc lets go.
    fireEvent.keyDown(screen.getByRole("complementary"), { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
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
    expect(count()).toBe("16 nodes of 16 items · 14 links");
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
