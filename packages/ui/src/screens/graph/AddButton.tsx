import { type PointerEvent, useEffect, useRef, useState } from "react";
import { KindIcon } from "../../ui/index.ts";
import type { Place } from "./layoutState.ts";

/** Less is a click with an unsteady hand. */
const SLACK = 6;

/**
 * A button that can also be dragged onto the graph. Pointer events, not the
 * drag and drop of the browser: that one does not start from a button
 * everywhere, and the webview of an IDE keeps it for files.
 */
export function AddButton({
  kind,
  text,
  draggable,
  over,
  onAdd,
  onDrop,
}: {
  kind: string;
  text: string;
  draggable: boolean;
  /** What a drop at this point of the window would do; undefined where it does nothing. */
  over: (at: Place) => string | undefined;
  onAdd: () => void;
  onDrop: (at: Place) => void;
}) {
  const from = useRef<Place>(undefined);
  /** The click that ends a drag is none. */
  const dragged = useRef(false);
  const [at, setAt] = useState<Place>();
  const stop = () => {
    from.current = undefined;
    setAt(undefined);
  };
  const dragging = at !== undefined;
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      from.current = undefined;
      setAt(undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dragging]);
  const point = (e: PointerEvent): Place => ({ x: e.clientX, y: e.clientY });
  return (
    <>
      <button
        type="button"
        className="dz-btn dz-motion dz-secondary"
        data-kind="secondary"
        data-size="sm"
        title={draggable ? "Click, or drag it onto the graph" : undefined}
        onPointerDown={(e) => {
          dragged.current = false;
          // A finger scrolls the page; it taps the button.
          if (!draggable || e.button !== 0 || e.pointerType === "touch") return;
          from.current = point(e);
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!from.current) return;
          const to = point(e);
          if (!dragging && Math.hypot(to.x - from.current.x, to.y - from.current.y) < SLACK) return;
          dragged.current = true;
          setAt(to);
        }}
        onPointerUp={(e) => {
          const drop = dragging && from.current ? point(e) : undefined;
          stop();
          if (drop && over(drop) !== undefined) onDrop(drop);
        }}
        onPointerCancel={stop}
        onClick={() => {
          if (!dragged.current) onAdd();
          dragged.current = false;
        }}
      >
        {text}
      </button>
      {at && (
        <span
          className="dz-gghost"
          aria-hidden="true"
          data-over={over(at) === undefined ? undefined : ""}
          style={{ transform: `translate(${at.x + 12}px, ${at.y + 10}px)` }}
        >
          <KindIcon kind={kind} size={15} />
          {over(at) ?? "Drop it on the graph"}
        </span>
      )}
    </>
  );
}
