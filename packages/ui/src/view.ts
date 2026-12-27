/**
 * How a screen is looked at (its filters, its table instead of its chart) as a part of the place, so
 * a reload, a link and "Back" find it again. Only what differs from the start is in the address.
 */
import { useEffect, useMemo, useRef } from "react";
import { useUi } from "./store.ts";

/** One choice of a screen. A value that is not among `values` (an old or mistyped link) is the start. */
export function useViewChoice<T extends string>(
  key: string,
  initial: T,
  values?: readonly T[],
): [T, (value: T) => void] {
  const said = useUi((s) => s.view?.[key]);
  const known = said !== undefined && (!values || (values as readonly string[]).includes(said));
  return [
    known ? (said as T) : initial,
    (value) => useUi.getState().setView({ [key]: value === initial ? undefined : value }),
  ];
}

/** Several of a list, such as kinds; none at the start. */
export function useViewSet<T extends string>(
  key: string,
): [ReadonlySet<T>, (values: ReadonlySet<T>) => void] {
  const said = useUi((s) => s.view?.[key]);
  const set = useMemo(() => new Set((said ? said.split(",") : []) as T[]), [said]);
  return [set, (values) => useUi.getState().setView({ [key]: [...values].join(",") || undefined })];
}

/**
 * For choices that outlive the screen in a store of their own: the address follows them, and what a
 * link says goes into the store.
 */
export function useViewOf(
  shown: Readonly<Record<string, string | undefined>>,
  apply: (view: Readonly<Record<string, string | undefined>>) => void,
): void {
  const view = useUi((s) => s.view);
  const pick = (from: Readonly<Record<string, string | undefined>> | undefined) =>
    JSON.stringify(Object.keys(shown).map((key) => from?.[key] ?? null));
  const said = pick(view);
  const own = pick(shown);
  const settled = useRef<string>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when one of the two sides changes
  useEffect(() => {
    if (said !== settled.current && Object.keys(shown).some((key) => view?.[key])) {
      settled.current = said;
      apply(view ?? {});
      return;
    }
    settled.current = own;
    if (own !== said) useUi.getState().setView(shown);
  }, [said, own]);
}
