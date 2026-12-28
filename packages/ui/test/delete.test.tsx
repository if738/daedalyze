// @vitest-environment happy-dom
import type { EditParams, EditPreview, Method, StructureResult } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { useLayout } from "../src/screens/graph/layoutState.ts";
import { keepReason, useDelete } from "../src/shell/deleteState.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

const ID = "d".repeat(64);
const BUILDER = "claude-code:agent:project:builder";
const SHIP = "claude-code:skill:project:ship";
const COPY = "codex:skill:project:ship";
const creates = [
  { vendor: "claude-code", kinds: ["skill", "agent"], here: true },
  { vendor: "codex", kinds: ["skill", "agent"], here: true },
];

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  resetUi();
  useDelete.setState({ start: undefined });
  useLayout.setState({ moved: {}, local: {} });
});

const skill = (vendor: string, name: string, file: string, layer = "project") => ({
  nodeId: `${vendor}:skill:${layer}:${name}`,
  kind: "skill" as const,
  name,
  vendor,
  layer: layer as "project",
  load: "on-invoke" as const,
  file,
  tokens: 10,
});
const structure = (): StructureResult => ({
  vendors: ["claude-code", "codex"],
  agents: [
    { key: "claude-code:main", vendor: "claude-code", agent: null, total: 10, unknown: 0 },
    {
      key: "claude-code:agent:builder",
      vendor: "claude-code",
      agent: "builder",
      nodeId: BUILDER,
      file: ".claude/agents/builder.md",
      total: 10,
      unknown: 0,
    },
  ],
  items: [
    {
      ...skill("claude-code", "ship", ".claude/skills/ship/SKILL.md"),
      usage: { uses: 5, sessions: 2 } as never,
    },
    skill("codex", "ship", ".agents/skills/ship/SKILL.md"),
    skill("claude-code", "mine", "~/.claude/skills/mine/SKILL.md", "user"),
  ],
  links: [
    {
      type: "asks",
      from: { node: SHIP },
      to: { agent: "claude-code:agent:builder" },
      asked: {
        file: ".claude/skills/ship/SKILL.md",
        line: 11,
        quote: "1. Start the agent `builder`: build.",
        step: { number: 1 },
        can: "yes",
        reason: "it may",
      },
    },
  ],
  sessions: { "claude-code": 2 },
});
const preview = (ids: string[], git: "committed" | "untracked" = "committed"): EditPreview => ({
  id: ID,
  files: ids.map((id) => ({
    file: `${id}.md`,
    change: "deleted",
    diff: "--- a\n+++ b\n@@ -1,1 +0,0 @@\n-x\n",
    git,
  })),
  components: { added: [], removed: ids.map((id) => ({ id, kind: "skill", name: "ship" })) },
  findings: { added: [], fixed: [] },
  budget: { counter: null, contexts: [] },
});
const removed = (params: unknown): string[] =>
  "ops" in (params as EditParams)
    ? (params as { ops: { op: string; id: string }[] }).ops.map((op) => {
        expect(op.op).toBe("remove");
        return op.id;
      })
    : [];

function open(more: Partial<Record<Method, (params: unknown) => unknown>> = {}) {
  const gone = new Set<string>();
  const transport = fakeTransport({
    initialize: () => ({ ...recorded<object>("initialize"), creates }),
    "structure/get": () => {
      const s = structure();
      return { ...s, items: s.items.filter((i) => !gone.has(i.nodeId)) };
    },
    "edit/preview": (params) => ({ preview: preview(removed(params)) }),
    "edit/apply": (params) => {
      for (const id of removed(params)) gone.add(id);
      return { files: ["x"] };
    },
    ...more,
  });
  useUi.getState().showScreen("structure");
  renderWith(<App />, transport);
  const sent = (method: Method) =>
    transport.requests.filter((r) => r.method === method).map((r) => removed(r.params));
  return { transport, sent };
}
const pick = async (name: string, at = 0) => {
  const outline = await screen.findByRole("navigation", { name: "Outline" });
  fireEvent.click(within(outline).getAllByRole("treeitem", { name })[at] as HTMLElement);
  return screen.findByRole("complementary", { name: `Details of ${name}` });
};
const confirm = async () => {
  const dialog = screen.getByRole("dialog");
  const button = within(dialog).getByRole("button", { name: "Delete" });
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};

describe("deleting a component", () => {
  it("shows what follows before the files, and deletes only on the button", async () => {
    const { sent } = open();
    const details = await pick("ship");
    fireEvent.click(await within(details).findByRole("button", { name: "Delete…" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete skill ship?" });
    expect(await within(dialog).findByText(/Used 5 times in 2 imported sessions/)).toBeTruthy();
    const undo = await within(dialog).findByText(/git can bring it back/);
    const file = dialog.querySelector(".dz-diff") as HTMLElement;
    expect(undo.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sent("edit/preview")).toEqual([[SHIP]]);
    expect(sent("edit/apply")).toEqual([]);
    await confirm();
    expect(sent("edit/apply")).toEqual([[SHIP]]);
    expect(screen.getByText("Deleted: skill ship")).toBeTruthy();
  });

  it("deletes the same one of another vendor only when asked", async () => {
    const { sent } = open();
    await pick("ship");
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    const also = await screen.findByRole("checkbox", { name: /Delete it for Codex too/ });
    expect(also).toHaveProperty("checked", false);
    fireEvent.click(also);
    await waitFor(() => expect(sent("edit/preview").at(-1)).toEqual([SHIP, COPY]));
    await confirm();
    expect(sent("edit/apply")).toEqual([[SHIP, COPY]]);
  });

  it("names a text that still hands work to the agent", async () => {
    open();
    await pick("builder");
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    const needs = await screen.findByRole("list", { name: "Who needs it" });
    expect(needs.textContent).toContain("skill ship still points to it");
    expect(needs.textContent).toContain(".claude/skills/ship/SKILL.md:11");
  });

  it("warns when git cannot bring it back", async () => {
    open({
      "edit/preview": (params) => ({ preview: preview(removed(params), "untracked") }),
    });
    await pick("ship");
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    expect(await screen.findByText(/git cannot undo this edit/)).toBeTruthy();
    expect(screen.queryByText(/git can bring it back/)).toBeNull();
  });

  it("opens with the Delete key, but not from a field or with nothing selected", async () => {
    open();
    await screen.findByRole("navigation", { name: "Outline" });
    fireEvent.keyDown(document.body, { key: "Delete" });
    expect(useDelete.getState().start).toBeUndefined();
    await pick("ship");
    await screen.findByRole("button", { name: "Delete…" });
    const input = document.body.appendChild(document.createElement("input"));
    fireEvent.keyDown(input, { key: "Delete" });
    input.remove();
    expect(useDelete.getState().start).toBeUndefined();
    fireEvent.keyDown(document.body, { key: "Delete" });
    expect(await screen.findByRole("dialog", { name: "Delete skill ship?" })).toBeTruthy();
  });

  it("forgets the place of what is gone", async () => {
    open();
    await pick("ship");
    act(() => {
      useLayout.getState().move(`n:${SHIP}`, { x: 1, y: 2 });
      useLayout.getState().move("a:claude-code:main", { x: 3, y: 4 });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    await screen.findByRole("dialog");
    await confirm();
    expect(useLayout.getState().moved).toEqual({ "a:claude-code:main": { x: 3, y: 4 } });
  });

  it("says why one from the home directory stays", async () => {
    open();
    const details = await pick("mine");
    expect(await within(details).findByText(/outside this repository/)).toBeTruthy();
    expect(within(details).queryByRole("button", { name: "Delete…" })).toBeNull();
  });

  it("leaves the page of a component that is gone", async () => {
    const node = recorded<{ node: { id: string } }>("component/get").node.id;
    open();
    act(() => useUi.getState().showNode(node));
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    await screen.findByRole("dialog");
    await confirm();
    await waitFor(() => expect(useUi.getState().route).toBe("structure"));
  });

  it("knows what the adapters can delete", () => {
    const why = (id: string, file = "x.md") => keepReason({ id, file }, creates as never);
    expect(why(SHIP)).toBeUndefined();
    expect(why("claude-code:mcpServer:local:db", "~/.claude.json")).toMatch(/outside/);
    expect(why("claude-code:skill:plugin:p")).toMatch(/plugin/);
    expect(why("cursor:skill:project:ship")).toMatch(/only read/);
    expect(why("claude-code:document:project:a.md")).toMatch(/cannot be deleted/);
  });
});
