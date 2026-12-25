// @vitest-environment happy-dom
/** The map of running sessions: what an island says, and that it moves only while something happens. */
import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import { Archipelago, heights, type Mood } from "../src/screens/live/archipelago.ts";
import { countText, moodOf, roughly, sessionsOf } from "../src/screens/live/isles.ts";
import { forget } from "../src/shell/host.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

const VENDOR = "claude-code";
const ID = "1b6f0c52-3d1e-4a7b-9c40-5e2a7d9f1a01";
const FAR = "8e04d7a3-52c9-4f16-b1de-0c7a93f65b02";
const MIN = 60_000;
const session = (more: Partial<LiveSessionInfo> = {}): LiveSessionInfo => ({
  vendor: VENDOR,
  sessionId: ID,
  cwd: "/w/basic",
  running: true,
  status: "busy",
  startedAt: "2026-12-25T10:00:00.000Z",
  via: "registry",
  started: true,
  ...more,
});

/** What a canvas is told for one frame of a world with one island. */
function frame(world: Archipelago, mood: Mood, now: number, still = false): string {
  const told: string[] = [];
  const state: Record<string, unknown> = { globalAlpha: 1 };
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy(state, {
    get: (_, name: string) =>
      name in state
        ? state[name]
        : (...args: unknown[]) => {
            told.push(`${name}(${args.map((a) => (typeof a === "object" ? "·" : a)).join()})`);
            return name.startsWith("create") ? gradient : undefined;
          },
    set: (_, name: string, value) => {
      state[name] = value;
      told.push(`${name} = ${typeof value === "object" ? "·" : value}`);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  const isle = { key: "k", mood, x: 200, y: 150, w: 372, h: 236 };
  world.draw(ctx, { w: 400, h: 300 }, [isle], now, still);
  return told.join("\n");
}

describe("An island", () => {
  const moves = (mood: Mood, still = false): boolean => {
    const world = new Archipelago();
    frame(world, mood, 1000, still);
    return frame(world, mood, 1090, still) !== frame(world, mood, 1180, still);
  };

  it("moves only while its session works or is stopped until the user answers", () => {
    const moods: Mood[] = ["works", "permission", "answer", "asks", "turn", "left", "runs"];
    expect(moods.filter((mood) => moves(mood))).toEqual(["works", "permission", "answer", "asks"]);
    expect(moods.filter((mood) => moves(mood, true))).toEqual([]);
  });

  it("looks different in every state, with reduced motion too", () => {
    const moods: Mood[] = ["works", "permission", "answer", "turn", "left", "runs"];
    const drawn = moods.map((mood) => frame(new Archipelago(), mood, 1000, true));
    expect(new Set(drawn).size).toBe(moods.length);
  });

  it("has the same shape every time, and room for what stands on it", () => {
    expect(heights("a")).toEqual(heights("a"));
    expect(heights("a")).not.toEqual(heights("b"));
    for (const key of ["a", "b", ID, FAR])
      for (const [i, j] of [
        [2, 8],
        [8, 2],
        [7, 7],
      ] as const)
        expect(heights(key)[i]?.[j]).toBe(3);
  });
});

describe("What an island says", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  const ago = (min: number) => new Date(now - min * MIN).toISOString();

  it("is in the mood of its session", () => {
    const mood = (more: Partial<LiveSessionInfo>) => moodOf(session(more), now);
    expect(mood({})).toBe("works");
    expect(mood({ status: "waiting", waitingFor: "permission" })).toBe("permission");
    expect(mood({ status: "waiting", waitingFor: "answer" })).toBe("answer");
    expect(mood({ status: "waiting" })).toBe("asks");
    expect(mood({ status: "idle", since: ago(59) })).toBe("turn");
    expect(mood({ status: "idle", since: ago(60) })).toBe("left");
    // The vendor does not say since when: no guess.
    expect(mood({ status: "idle" })).toBe("turn");
    expect(mood({ status: "idle", started: false })).toBe("runs");
    expect(mood({ status: "unknown" })).toBe("runs");
  });

  it("tells a time roughly, and how many sessions are in which state", () => {
    expect([0.5, 1, 59, 60, 47 * 60, 48 * 60].map((min) => roughly(min * MIN))).toEqual([
      "",
      "1 min",
      "59 min",
      "1 h",
      "47 h",
      "2 days",
    ]);
    expect(roughly(Number.NaN)).toBe("");
    expect(countText(["works", "works", "answer", "left", "turn", "runs"])).toBe(
      "1 needs you now, 2 work, 2 wait for the next prompt",
    );
    expect(countText(["runs"])).toBe("");
  });

  it("takes sessions of the page around it only in the right shape", () => {
    expect(sessionsOf("all", VENDOR)).toEqual([]);
    const sent = [
      { id: "../../etc", name: "x" },
      null,
      { id: ID, name: `  A\n${"b".repeat(200)}`, status: "sleeping", since: "yesterday", cwd: 7 },
      { id: FAR, name: "Far", status: "waiting", waitingFor: "money", since: "2026-12-25T10:00Z" },
    ];
    const [odd, far, ...rest] = sessionsOf(sent, VENDOR);
    expect(rest).toEqual([]);
    expect(odd).toMatchObject({ sessionId: ID, status: "unknown", cwd: "" });
    expect(odd?.name).toHaveLength(120);
    expect(odd).not.toHaveProperty("since");
    expect(far).toMatchObject({ waitingFor: "other", since: "2026-12-25T10:00:00.000Z" });
  });
});

describe("The map of running sessions", () => {
  const parent = { postMessage: vi.fn() };
  const say = (data: unknown) =>
    act(() => {
      const event = new MessageEvent("message", { data, origin: "http://127.0.0.1:9000" });
      Object.defineProperty(event, "source", { value: parent });
      window.dispatchEvent(event);
    });
  const open = (own = true) => {
    const since = new Date(Date.now() - 5 * MIN - 1000).toISOString();
    const sessions = [
      session({ sessionId: "young", name: "Ship it", startedAt: "2026-12-25T11:00:00.000Z" }),
      session({ name: "Fix it", status: "waiting", waitingFor: "permission", since }),
    ];
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [] }),
      "live/list": () => ({ cursor: "1", vendors: [VENDOR], sessions: own ? sessions : [] }),
      "live/events": () => new Promise(() => {}),
    });
    act(() => useUi.getState().showLive());
    renderWith(<App />, fake);
  };
  const isles = () =>
    within(screen.getByRole("list", { name: "Running sessions" }))
      .getAllByRole("button")
      .map((b) => b.textContent);
  const toMap = async () => fireEvent.click(await screen.findByRole("radio", { name: "Map" }));

  beforeEach(() => {
    resetUi();
    localStorage.clear();
    parent.postMessage.mockClear();
  });
  afterEach(() => {
    cleanup();
    forget();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("is chosen once, says what each session does and opens one", async () => {
    open();
    await toMap();
    expect(localStorage.getItem("daedalyze.live.view")).toBe("map");
    // The oldest first: a new island does not move the others.
    expect(isles()).toEqual(["Fix itneeds your permission · 5 min", "Ship itworking"]);
    screen.getByText("1 needs you now, 1 works");
    cleanup();
    open();
    await screen.findByText("Fix it");
    fireEvent.click(screen.getByRole("button", { name: /^Fix it/ }));
    expect(useUi.getState().live).toEqual({ vendor: VENDOR, sessionId: ID });
  });

  it("has the sessions only the page around it knows, and asks it for their terminal", async () => {
    vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
    open();
    await toMap();
    const sessions = [
      { id: ID, name: "Fix it", status: "busy", cwd: "/w/basic" },
      { id: FAR, name: "Far away", status: "idle", cwd: "/other", startedAt: "2026-12-26T00:00Z" },
    ];
    say({ type: "live:sessions", sessions });
    // It cannot show a terminal: a click would do nothing.
    expect(isles()).toHaveLength(2);
    say({ type: "live:host", terminal: true });
    expect(isles()).toHaveLength(3);
    expect(isles()[2]).toBe("Far awaywaiting for you/other");
    fireEvent.click(screen.getByRole("button", { name: /^Far away/ }));
    expect(useUi.getState().live).toBeUndefined();
    expect(parent.postMessage.mock.calls.map(([m]) => m)).toContainEqual({
      type: "live:terminal",
      session: FAR,
    });
  });

  it("is there for them too when nothing runs in this repository", async () => {
    vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
    open(false);
    await screen.findByText(/^Start Claude Code/);
    expect(screen.queryByRole("radio", { name: "Map" })).toBeNull();
    say({ type: "live:host", terminal: true });
    say({ type: "live:sessions", sessions: [{ id: FAR, name: "Far away", status: "busy" }] });
    await toMap();
    expect(isles()).toEqual(["Far awayworking"]);
  });
});
