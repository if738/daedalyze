import { formatNumber } from "../format.ts";
import { kindLabel } from "../labels.ts";
import type { CapacitySegment } from "./CapacityBar.tsx";

/** An item below this share of the scale is too narrow to be told apart, or hit with the pointer. */
const SMALL = 0.015;
/** More segments than this do not fit a narrow panel, however even they are. */
const MOST = 24;
/** So many of one kind are still shown one by one. */
const FEW = 3;

/** Several items of one kind drawn as one segment. */
export interface Fold extends CapacitySegment {
  items: CapacitySegment[];
}
export const isFold = (s: CapacitySegment | Fold): s is Fold => "items" in s;

const foldOf = (items: CapacitySegment[]): Fold => {
  const first = items[0] as CapacitySegment;
  const { kind, dead, off } = first;
  const unknown = first.tokens === null;
  const tokens = unknown ? null : items.reduce((sum, s) => sum + (s.tokens ?? 0), 0);
  const names = items.slice(0, 6).map((s) => s.label);
  const kinds = new Set(items.map((s) => s.kind));
  const what = `${items.length} ${kinds.size === 1 ? kindLabel(kind, { plural: true }).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()) : "items"}`;
  return {
    id: `fold:${unknown ? "unknown" : kind}${dead ? ":dead" : ""}${off ? ":off" : ""}`,
    label: what,
    kind,
    tokens,
    ...(dead ? { dead } : {}),
    ...(off ? { off } : {}),
    items,
    title: `${what}, ${unknown ? "size unknown" : `${formatNumber(tokens ?? 0)} tok together`}: ${names.join(", ")}${items.length > names.length ? ` and ${items.length - names.length} more` : ""}`,
  };
};

/**
 * What the bar draws: the large items by themselves, the small ones as one segment per kind, dead
 * weight and switched-off ones apart. With a hundred skills every item had a width it does not
 * have, and most of them stood outside the bar.
 */
export function foldSegments(
  segments: readonly CapacitySegment[],
  scale: number,
): { known: (CapacitySegment | Fold)[]; unknown: (CapacitySegment | Fold)[] } {
  const known = segments.filter((s) => s.tokens !== null);
  const unknown = segments.filter((s) => s.tokens === null);
  const ranked = [...known].sort((a, b) => (b.tokens ?? 0) - (a.tokens ?? 0));
  const small = new Set(
    ranked.filter((s, i) => !s.base && ((s.tokens ?? 0) / scale < SMALL || i >= MOST)),
  );
  const groups = new Map<string, CapacitySegment[]>();
  for (const s of small) {
    const key = `${s.kind}:${!!s.dead}:${!!s.off}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const folds: Fold[] = [];
  for (const items of groups.values()) {
    if (items.length <= FEW) continue;
    folds.push(foldOf(items));
    for (const s of items) small.delete(s);
  }
  const folded = new Set(folds.flatMap((f) => f.items));
  const drawn: (CapacitySegment | Fold)[] = known.filter((s) => !folded.has(s));
  for (const fold of folds) {
    // In the order of the sizes, like the items; the base of the vendor stays last.
    const at = drawn.findIndex((s) => s.base || (s.tokens ?? 0) < (fold.tokens ?? 0));
    drawn.splice(at < 0 ? drawn.length : at, 0, fold);
  }
  return { known: drawn, unknown: unknown.length > FEW ? [foldOf(unknown)] : unknown };
}
