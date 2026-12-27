import { create } from "zustand";
import type { QueueRow } from "./queueModel.ts";

interface FixState {
  /** The row whose fix is open in the preview. */
  row?: QueueRow;
  /** Id of the row whose fix was written last, for the focus to move on once it is gone. */
  written?: string;
  open(row: QueueRow): void;
  close(written?: boolean): void;
}

/** The one preview of a fix, opened from the Fix queue or the component page. */
export const useFix = create<FixState>((set, get) => ({
  open: (row) => set({ row, written: undefined }),
  close: (written = false) => set({ row: undefined, written: written ? get().row?.id : undefined }),
}));

type Fix = NonNullable<QueueRow["findings"][number]["fixes"]>[number];

/**
 * A component goes with the fix, and with most kinds its file. A rule is a line of a file that stays.
 */
export const deletes = (fix: Fix | undefined): boolean =>
  fix?.patch.ops.some((op) => op.op === "remove" && op.id.split(":")[1] !== "rule") ?? false;

/** The fixes of all findings of a row. */
export const fixesOf = (row: QueueRow) => row.findings.flatMap((f) => f.fixes ?? []);
