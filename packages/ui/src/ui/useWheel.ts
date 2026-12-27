import { type RefObject, useEffect, useRef } from "react";

/**
 * The wheel over a drawing that it zooms. React listens to it passively, so there the page would
 * scroll away under the pointer at the same time.
 */
export function useWheel(target: RefObject<HTMLElement | null>, onWheel: (e: WheelEvent) => void) {
  const last = useRef(onWheel);
  last.current = onWheel;
  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const listen = (e: WheelEvent) => {
      e.preventDefault();
      last.current(e);
    };
    el.addEventListener("wheel", listen, { passive: false });
    return () => el.removeEventListener("wheel", listen);
  }, [target]);
}
