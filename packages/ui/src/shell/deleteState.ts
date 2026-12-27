import { type Creates, NEW_KINDS } from "@daedalyze/server/protocol";
import { create } from "zustand";
import { kindLabel, vendorLabel } from "../labels.ts";

/** The component to delete. */
export interface DeleteStart {
  id: string;
  kind: string;
  /** Its name on the screen. */
  name: string;
  vendor: string;
  /** Called with the ids of all components that are gone. */
  onDeleted?: (ids: string[]) => void;
}

interface DeleteState {
  /** Set while the dialog is open. */
  start?: DeleteStart;
  open(start: DeleteStart): void;
  close(): void;
}

/** The dialog that deletes a component, opened from Structure and the page of the component. */
export const useDelete = create<DeleteState>((set) => ({
  open: (start) => set({ start }),
  close: () => set({ start: undefined }),
}));

const KINDS: readonly string[] = [...NEW_KINDS, "rule"];

/** `skill`, `MCP server`: a kind inside a sentence. */
export const kindInText = (kind: string): string =>
  kind === "mcpServer" ? kindLabel(kind) : kindLabel(kind).toLowerCase();

/**
 * Why a component cannot be deleted from here; undefined when it can. The adapter has the
 * last word: what it refuses is said in the dialog.
 */
export function keepReason(
  { id, file }: { id: string; file: string | undefined },
  creates: readonly Creates[],
): string | undefined {
  const [vendor = "", kind = "", layer = ""] = id.split(":");
  if (layer === "plugin") return "It comes with a plugin: remove the plugin instead.";
  if ((layer !== "project" && layer !== "local") || file?.startsWith("~/"))
    return "It is outside this repository, so it cannot be deleted from here.";
  if (!creates.some((c) => c.vendor === vendor))
    return `Files of ${vendorLabel(vendor)} are only read here: delete it by hand.`;
  if (!KINDS.includes(kind)) return `A ${kindInText(kind)} cannot be deleted from here.`;
  return undefined;
}
