import type { ContextSummary } from "@daedalyze/server/protocol";
import { create } from "zustand";

/** The agent whose limit is set, and its size now. */
export type LimitStart = Pick<ContextSummary, "vendor" | "agent" | "total"> & {
  /** The limit there is. */
  threshold?: { warn?: number; fail?: number };
};

interface LimitState {
  /** Set while the dialog is open. */
  start?: LimitStart;
  open(start: LimitStart): void;
  close(): void;
}

/** The dialog that sets a token limit, opened from Context and "Getting started". */
export const useLimit = create<LimitState>((set) => ({
  open: (start) => set({ start }),
  close: () => set({ start: undefined }),
}));
