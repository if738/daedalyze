// @vitest-environment happy-dom
/**
 * While a call runs for minutes the Live canvas leaves out frames of a fast display. It has
 * to leave out the same number every time: uneven gaps are seen as a stutter.
 */
import type { StructureResult } from "@daedalyze/server/protocol";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveCanvas } from "../src/screens/live/LiveCanvas.tsx";
import { type LookName, makeLook } from "../src/screens/live/looks/index.ts";
import type { Body } from "../src/screens/live/looks/look.ts";
import { tabby } from "../src/screens/live/looks/tabby.ts";
import { LiveModel } from "../src/screens/live/model.ts";
import { paceOf } from "../src/screens/live/stage.ts";
import { recorded } from "./fake.tsx";

vi.mock("../src/screens/live/looks/tabby.ts", async (load) => {
  const real = await load<typeof import("../src/screens/live/looks/tabby.ts")>();
  return { ...real, tabby: vi.fn(real.tabby) };
});

let time = 0;
/** What a frame of the canvas costs. */
let cost = 0;
let drawn: number[] = [];
let asked: FrameRequestCallback[] = [];

/** The display shows `count` frames. */
function display(hz: number, count: number): void {
  for (let i = 0; i < count; i++) {
    time += 1000 / hz;
    const start = time;
    for (const run of asked.splice(0)) run(start);
    time = start;
  }
}

beforeEach(() => {
  [time, cost, drawn, asked] = [1000, 0, [], []];
  vi.stubGlobal("Path2D", class {});
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => asked.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    const canvas = this;
    const state: Record<string, unknown> = { canvas, globalAlpha: 1 };
    const answers: Record<string, (...args: never[]) => unknown> = {
      clearRect: () => {
        if (!canvas.isConnected) return;
        drawn.push(time);
        time += cost;
      },
      measureText: (text: string) => ({ width: text.length * 50 }),
      getImageData: () => ({ data: [120, 130, 140, 255] }),
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      createPattern: () => null,
    };
    const gradient = { addColorStop: () => undefined };
    return new Proxy(state, {
      get: (_, name: string) =>
        state[name] ?? answers[name] ?? (() => (name.startsWith("create") ? gradient : undefined)),
      set: (_, name: string, value) => {
        state[name] = value;
        return true;
      },
    }) as never;
  } as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Frames of the display between two drawn ones, while the main agent only thinks. */
function gaps(look: LookName, hz: number, ms = 0): number[] {
  const model = new LiveModel(recorded<StructureResult>("structure/get"), "claude-code");
  const session = { running: true, status: "busy" };
  const feed = { model, session, clock: () => 0, onEffects: () => () => undefined };
  render(
    <LiveCanvas
      feed={feed as never}
      selected={undefined}
      look={look}
      onSelect={() => undefined}
      onOpen={() => undefined}
    />,
  );
  cost = ms;
  display(hz, hz * 20);
  drawn = [];
  display(hz, hz);
  return [
    ...new Set(
      drawn.slice(1).map((at, i) => Math.round(((at - (drawn[i] as number)) * hz) / 1000)),
    ),
  ];
}

describe("The pace of Live while a call runs", () => {
  it.each([
    [60, 1],
    [120, 2],
    [144, 2],
    [165, 2],
    [240, 3],
  ])("is even on a display of %i Hz", (hz, every) => {
    expect(gaps("classic", hz)).toEqual([every]);
    cleanup();
    expect(gaps("metro", hz)).toEqual([every]);
  });

  it("is even on a slow computer too, and leaves it half of the time", () => {
    expect(gaps("metro", 60, 12)).toEqual([2]);
  });

  it("stays when the cost of a frame changes a little, and follows a real change", () => {
    const pace = paceOf(8, 0);
    expect(pace).toBeGreaterThanOrEqual(16);
    expect(paceOf(8.6, pace)).toBe(pace);
    expect(paceOf(7.4, pace)).toBe(pace);
    expect(paceOf(12, pace)).toBeGreaterThanOrEqual(24);
    expect(paceOf(1, pace)).toBeLessThan(10);
    // Also from just above the pace of a fast computer.
    expect(paceOf(1, 13)).toBeLessThan(10);
  });
});

it("OIIA computes a cat once, whatever its rim is and however often the look is chosen", () => {
  const ctx = document.createElement("canvas").getContext("2d");
  const show = (color: string) =>
    makeLook("oiia")?.body({
      ...{ ctx, p: { x: 9, y: 9 }, r: 20, key: "k", kind: "tool", main: false, uses: 1 },
      ...{ lit: 1, alpha: 1, active: false, spin: 0, now: 0, px: 1, color },
    } as unknown as Body);
  show("#ff0000");
  const before = vi.mocked(tabby).mock.calls.length;
  show("#00ff00");
  show("#0000ff");
  expect(vi.mocked(tabby).mock.calls.length).toBe(before);
});
