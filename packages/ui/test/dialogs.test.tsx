// @vitest-environment happy-dom
/** What the dialogs that write have in common, the limit of an agent, and the keys behind them. */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { LimitDialog } from "../src/shell/LimitDialog.tsx";
import { useLimit } from "../src/shell/limitState.ts";
import { NewDialog } from "../src/shell/NewDialog.tsx";
import { useNew } from "../src/shell/newState.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

const NODE = "claude-code:skill:project:security-checklist";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  resetUi();
  useNew.setState({ start: undefined });
  useLimit.getState().close();
});

const field = (label: RegExp) =>
  screen.getByLabelText<HTMLInputElement>(label, {
    selector: "select, textarea, input:not([type=radio])",
  });
const type = (label: RegExp, value: string) => fireEvent.input(field(label), { target: { value } });
const pressEscape = () => fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("leaving a form", () => {
  const open = async () => {
    renderWith(<NewDialog />);
    act(() => useNew.getState().open({ kind: "skill" }));
    return screen.findByRole("dialog", { name: "New skill" });
  };

  it("closes at once while nothing is typed", async () => {
    await open();
    pressEscape();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("asks before it throws away what was typed", async () => {
    await open();
    type(/^Name/, "deploy");
    field(/^Name/).focus();
    pressEscape();
    const question = await screen.findByRole("alertdialog");
    expect(question.textContent).toContain("lose what you typed");
    press("Keep editing");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(field(/^Name/).value).toBe("deploy");
    expect(document.activeElement).toBe(field(/^Name/));
    pressEscape();
    await screen.findByRole("alertdialog");
    press("Discard");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("does not ask on Cancel", async () => {
    await open();
    type(/^Name/, "deploy");
    press("Cancel");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the name and the description when the kind changes", async () => {
    await open();
    fireEvent.change(field(/^Name/), { target: { value: "deploy" } });
    fireEvent.change(field(/^When to use it/), { target: { value: "On a release" } });
    fireEvent.click(await screen.findByRole("radio", { name: "Agent" }));
    await screen.findByRole("dialog", { name: "New agent" });
    expect(field(/^Name/).value).toBe("deploy");
    expect(field(/^When/).value).toBe("On a release");
  });
});

describe("the token limit of an agent", () => {
  const preview = {
    preview: {
      id: "c".repeat(64),
      files: [
        {
          file: ".daedalyze/config.yaml",
          change: "created",
          diff: "--- /dev/null\n+++ b/x\n@@ -0,0 +1,1 @@\n+budgets:\n",
        },
      ],
      components: { added: [], removed: [] },
      findings: { added: [], fixed: [] },
      budget: { counter: null, contexts: [] },
    },
  };
  const start = { vendor: "claude-code", agent: null, total: 195 };

  it("is proposed, shown as a change of the config, and written", async () => {
    const transport = fakeTransport({
      "edit/preview": () => preview,
      "edit/apply": () => ({ files: [".daedalyze/config.yaml"] }),
    });
    renderWith(<LimitDialog />, transport);
    act(() => useLimit.getState().open(start));
    const dialog = await screen.findByRole("dialog", { name: "Token limit of the main agent" });
    expect([field(/^Warn above/).value, field(/^Fail above/).value]).toEqual(["500", "1000"]);
    fireEvent.change(field(/^Warn above/), { target: { value: "12 000" } });
    fireEvent.change(field(/^Fail above/), { target: { value: "15,000" } });
    press("Show the change");
    await waitFor(() => expect(dialog.textContent).toContain("+budgets:"));
    const write = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Write" });
    await waitFor(() => expect(write.disabled).toBe(false));
    fireEvent.click(write);
    await waitFor(() => expect(useLimit.getState().start).toBeUndefined());
    const limit = { agent: null, warn: 12_000, fail: 15_000 };
    expect(transport.requests).toContainEqual({ method: "edit/preview", params: { limit } });
    expect(transport.requests).toContainEqual({
      method: "edit/apply",
      params: { limit, id: preview.preview.id },
    });
  });

  it("says at the field what is wrong", async () => {
    const transport = fakeTransport({ "edit/preview": () => preview });
    renderWith(<LimitDialog />, transport);
    act(() => useLimit.getState().open(start));
    await screen.findByRole("dialog");
    const wrong = (label: RegExp, text: RegExp) => {
      press("Show the change");
      expect(document.activeElement).toBe(field(label));
      expect(field(label).getAttribute("aria-invalid")).toBe("true");
      const said = field(label).getAttribute("aria-describedby")?.split(" ") ?? [];
      expect(said.map((id) => document.getElementById(id)?.textContent).join(" ")).toMatch(text);
    };
    fireEvent.change(field(/^Fail above/), { target: { value: "400" } });
    wrong(/^Fail above/, /above Warn/);
    fireEvent.change(field(/^Warn above/), { target: { value: "much" } });
    wrong(/^Warn above/, /whole number/);
    fireEvent.change(field(/^Warn above/), { target: { value: "" } });
    fireEvent.change(field(/^Fail above/), { target: { value: "" } });
    wrong(/^Warn above/, /one of the two/);
    expect(transport.requests.some((r) => r.method === "edit/preview")).toBe(false);
  });
});

describe("the page around the screens", () => {
  it("keeps the keys of the app away from an open dialog", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    act(() => useLimit.getState().open({ vendor: "claude-code", agent: null, total: 195 }));
    await screen.findByRole("dialog");
    fireEvent.keyDown(window, { key: "3", code: "Digit3", altKey: true });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(useUi.getState()).toMatchObject({ route: "context", palette: { open: false } });
  });

  it("names the page after what is open", async () => {
    renderWith(<App />);
    await waitFor(() => expect(document.title).toBe("Context · Daedalyze"));
    act(() => useUi.getState().showNode(NODE));
    await waitFor(() => expect(document.title).toBe("security-checklist · Daedalyze"));
  });

  it("lets the keyboard skip the bar", async () => {
    renderWith(<App />);
    await screen.findByText("/w/basic");
    press("Skip to content");
    expect(document.getElementById("dz-main")?.contains(document.activeElement)).toBe(true);
  });
});
