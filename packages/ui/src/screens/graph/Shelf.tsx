import { type PointerEvent, useEffect, useRef, useState } from "react";
import { KIND_HINT, madeInText, madeLabel } from "../../shell/kinds.ts";
import { useNew } from "../../shell/newState.ts";
import { storedSwitch, storeSwitch } from "../../store.ts";
import { Icon, KindIcon, kindStyle } from "../../ui/index.ts";
import type { Place } from "./layoutState.ts";

/** What can be created from Structure, in the order of the shelf. */
export const ADDED = ["agent", "skill", "command", "instruction", "hook", "mcpServer"] as const;
export type AddKind = (typeof ADDED)[number];

export const addText = (kind: AddKind): string => `Add ${madeInText(kind)}`;

/** Less is a click with an unsteady hand. */
const SLACK = 6;

interface Drops {
  draggable: boolean;
  /** What a drop at this point of the window would do; undefined where it does nothing. */
  over: (kind: AddKind, at: Place) => string | undefined;
  /** The tile is dragged over this point, or no longer. */
  onDrag: (kind: AddKind, at: Place | undefined) => void;
  onAdd: (kind: AddKind) => void;
  onDrop: (kind: AddKind, at: Place) => void;
}

const SHELF_KEY = "daedalyze.structure.add";

/**
 * The shelf beside the graph: a tile for each kind of component, to drag onto it or to click.
 * It folds to its heading and leaves its room to the outline; the browser remembers that.
 */
export function Shelf(props: Drops) {
  const [open, setOpen] = useState(() => storedSwitch(SHELF_KEY, true));
  const heading = (
    <h2 id="dz-gshelf">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          storeSwitch(SHELF_KEY, !open);
          setOpen(!open);
        }}
      >
        Add
        <Icon name="forward" size={12} />
      </button>
    </h2>
  );
  if (!open)
    return (
      <section className="dz-gshelf" aria-labelledby="dz-gshelf">
        {heading}
      </section>
    );
  return (
    <section className="dz-gshelf" aria-labelledby="dz-gshelf">
      {heading}
      <p>{props.draggable ? "Drag onto the graph, or click" : "Click to create"}</p>
      <div className="dz-gtiles">
        {ADDED.map((kind) => (
          <Tile key={kind} kind={kind} {...props} />
        ))}
      </div>
      <button
        type="button"
        className="dz-link dz-textbtn"
        title={KIND_HINT.workflow}
        onClick={() => useNew.getState().open({ kind: "workflow" })}
      >
        Start from a workflow…
      </button>
    </section>
  );
}

/**
 * A tile. Pointer events, not the drag and drop of the browser: that one does not
 * start from a button everywhere, and the webview of an IDE keeps it for files.
 */
function Tile({ kind, draggable, over, onDrag, onAdd, onDrop }: Drops & { kind: AddKind }) {
  const from = useRef<Place>(undefined);
  /** The click that ends a drag is none. */
  const dragged = useRef(false);
  const [at, setAt] = useState<Place>();
  const move = (to: Place | undefined) => {
    setAt(to);
    onDrag(kind, to);
  };
  const stop = () => {
    from.current = undefined;
    if (at) move(undefined);
  };
  const cancel = useRef(stop);
  cancel.current = stop;
  const dragging = at !== undefined;
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      cancel.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dragging]);
  const point = (e: PointerEvent): Place => ({ x: e.clientX, y: e.clientY });
  const says = at && over(kind, at);
  return (
    <>
      <button
        type="button"
        className="dz-gtile dz-motion"
        style={kindStyle(kind)}
        aria-label={addText(kind)}
        title={KIND_HINT[kind]}
        data-dragged={dragging ? "" : undefined}
        data-draggable={draggable ? "" : undefined}
        onPointerDown={(e) => {
          dragged.current = false;
          // A finger scrolls the page; it taps the tile.
          if (!draggable || e.button !== 0 || e.pointerType === "touch") return;
          from.current = point(e);
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!from.current) return;
          const to = point(e);
          if (!dragging && Math.hypot(to.x - from.current.x, to.y - from.current.y) < SLACK) return;
          dragged.current = true;
          move(to);
        }}
        onPointerUp={(e) => {
          const drop = dragging && from.current ? point(e) : undefined;
          stop();
          if (drop && over(kind, drop) !== undefined) onDrop(kind, drop);
        }}
        onPointerCancel={stop}
        onClick={() => {
          if (!dragged.current) onAdd(kind);
          dragged.current = false;
        }}
      >
        <KindIcon kind={kind} size={18} />
        {madeLabel(kind)}
      </button>
      {at && (
        <span
          className="dz-gghost"
          aria-hidden="true"
          data-over={says === undefined ? undefined : ""}
          style={{ ...kindStyle(kind), transform: `translate(${at.x}px, ${at.y}px)` }}
        >
          <i>
            <KindIcon kind={kind} size={20} />
          </i>
          <b>{says ?? "Drop it on the graph"}</b>
        </span>
      )}
    </>
  );
}
