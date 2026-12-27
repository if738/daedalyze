/**
 * Where the user put nodes of the graph, on top of the saved layout
 * (`.daedalyze/layout.json`). It outlives the screen, not the page.
 */
import type { GraphLayout, LayoutParams, LayoutSaved } from "@daedalyze/server/protocol";
import { create } from "zustand";
import type { GKey } from "./hierarchy.ts";

export interface Place {
  x: number;
  y: number;
}

type Moves = LayoutParams["nodes"];

interface LayoutState {
  /** Not saved yet; `null`: let go. */
  moved: Moves;
  /** Not for the repository, such as a component of the home directory: they hold in this page. */
  local: GraphLayout;
  /** Where the canvas shows a node now, for moving one that nobody has put anywhere. */
  whereIs?: (key: GKey) => Place | undefined;
  /** The place in the graph under a point of the window, and the node or open group there. */
  groundAt?: (at: Place) => (Place & { under?: GKey }) | undefined;
  move(key: GKey, to: Place): void;
  release(keys: readonly string[], saved: GraphLayout | undefined): void;
  written(nodes: Moves, result: LayoutSaved): void;
  /** The nodes are gone: nothing about them is left to save. */
  forget(keys: readonly string[]): void;
}

const without = <T>(all: Record<string, T>, keys: readonly string[]): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([key]) => !keys.includes(key)));

export const useLayout = create<LayoutState>((set) => ({
  forget: (keys) => set((s) => ({ moved: without(s.moved, keys), local: without(s.local, keys) })),
  moved: {},
  local: {},
  move: (key, to) => set((s) => ({ moved: { ...s.moved, [key]: to } })),
  release: (keys, saved = {}) =>
    set((s) => ({
      local: without(s.local, keys),
      moved: {
        ...without(s.moved, keys),
        ...Object.fromEntries(keys.filter((key) => key in saved).map((key) => [key, null])),
      },
    })),
  written: (nodes, { skipped }) =>
    set((s) => ({
      // What was moved again meanwhile is still to be saved.
      moved: Object.fromEntries(Object.entries(s.moved).filter(([key, to]) => nodes[key] !== to)),
      local: {
        ...s.local,
        ...Object.fromEntries(
          skipped.flatMap((key) => (nodes[key] ? [[key, nodes[key] as Place] as const] : [])),
        ),
      },
    })),
}));

/** Every node that somebody put somewhere: saved, for this page only, or not saved yet. */
export function placesOf(
  saved: GraphLayout | undefined,
  local: GraphLayout,
  moved: Moves,
): ReadonlyMap<string, Place> {
  const all = { ...saved, ...local, ...moved };
  return new Map(
    Object.entries(all).flatMap(([key, to]) => (to === null ? [] : [[key, to] as const])),
  );
}

/** What saving would change. */
export function changesOf(saved: GraphLayout = {}, moved: Moves): Moves {
  return Object.fromEntries(
    Object.entries(moved).filter(([key, to]) => {
      const was = saved[key];
      return to === null ? was !== undefined : was?.x !== to.x || was.y !== to.y;
    }),
  );
}
