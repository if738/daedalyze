// @vitest-environment happy-dom
/** Clearing the Fix queue with the mouse: a row, a group, and taking both back. */
import type { Finding } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FixQueue } from "../src/shell/FixQueue.tsx";
import { worstLevel } from "../src/shell/queueModel.ts";
import { useQueueState } from "../src/shell/queueState.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

beforeEach(() => {
  localStorage.clear();
  useQueueState.setState({ dismissed: new Set(), before: undefined, scope: "all", order: "tiers" });
});
afterEach(() => {
  cleanup();
  resetUi();
});

const lint = (name: string, level: Finding["level"] = "warn"): Finding => ({
  source: "lint",
  code: `x/${name}`,
  level,
  message: `${name} is wrong`,
  nodeId: `claude-code:skill:project:${name}`,
});
const show = async (...findings: Finding[]) => {
  renderWith(
    <FixQueue />,
    fakeTransport({
      "findings/list": () => ({ findings, counts: { error: 0, warn: findings.length, info: 0 } }),
    }),
  );
  return screen.findAllByRole("article");
};
const rows = () => screen.queryAllByRole("article").length;

describe("Fix queue", () => {
  it("dismisses one row with its button, and undoes it", async () => {
    const [first] = await show(lint("a"), lint("b"));
    fireEvent.click(within(first as HTMLElement).getByRole("button", { name: /^Dismiss/ }));
    expect(rows()).toBe(1);
    act(() => useQueueState.getState().undo());
    expect(rows()).toBe(2);
  });

  it("dismisses a whole group, and takes Restore all back too", async () => {
    await show(lint("a"), lint("b"), lint("c"));
    fireEvent.click(screen.getByRole("button", { name: /^Dismiss all/ }));
    expect(rows()).toBe(0);
    act(() => useQueueState.getState().restoreAll());
    expect(rows()).toBe(3);
    act(() => useQueueState.getState().undo());
    expect(rows()).toBe(0);
  });

  it("puts an error before the warnings of its group", async () => {
    const [first] = await show(lint("a"), lint("z", "error"));
    expect(first?.textContent).toContain("z is wrong");
  });

  it("explains the button of a fix only when there is one", async () => {
    await show(lint("a"));
    expect(screen.queryByText(/show the change to the file/i)).toBeNull();
  });

  it("knows the worst level of its rows", () => {
    expect(worstLevel([])).toBe("ok");
    expect(worstLevel([{ level: "warn" }, { level: "error" }] as never)).toBe("error");
    expect(worstLevel([{ level: "info" }, { level: "warn" }] as never)).toBe("warn");
  });
});
