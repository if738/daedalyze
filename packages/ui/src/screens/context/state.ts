/**
 * State of the Context screen that outlives one agent: the items switched off
 * in a what-if (shared with the item page), the view of the items and the
 * scale of the capacity bar. Nothing here touches the disk or the config.
 */
import { create } from "zustand";

export type ItemsView = "cards" | "list" | "treemap";
export type BarMode = "items" | "first";

export interface LoadoutState {
  /** Node ids switched off in the what-if. */
  off: ReadonlySet<string>;
  view: ItemsView;
  bar: BarMode;
  toggleOff(nodeId: string): void;
  setOff(nodeIds: Iterable<string>, off: boolean): void;
  resetOff(): void;
  setView(view: ItemsView): void;
  setBar(bar: BarMode): void;
}

export const useLoadout = create<LoadoutState>((set) => ({
  off: new Set(),
  view: "cards",
  bar: "items",
  toggleOff: (nodeId) =>
    set((s) => {
      const off = new Set(s.off);
      if (off.has(nodeId)) off.delete(nodeId);
      else off.add(nodeId);
      return { off };
    }),
  setOff: (nodeIds, value) =>
    set((s) => {
      const off = new Set(s.off);
      for (const id of nodeIds) {
        if (value) off.add(id);
        else off.delete(id);
      }
      return { off };
    }),
  resetOff: () => set({ off: new Set() }),
  setView: (view) => set({ view }),
  setBar: (bar) => set({ bar }),
}));

/** Puts the state back to its start (tests). */
export function resetLoadout(): void {
  useLoadout.setState({ off: new Set(), view: "cards", bar: "items" });
}
