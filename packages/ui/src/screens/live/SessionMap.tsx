/**
 * The running sessions as islands: who works, who needs the user, and who was left, at one
 * glance. The canvas only paints; every island is a button with its words under it, so the
 * map works with the keyboard and a screen reader as the list does.
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { calm } from "../graph/draw.ts";
import { hash01 } from "../graph/sim.ts";
import { Archipelago, type Isle, isMoving, type Placed } from "./archipelago.ts";

export interface MapIsle extends Isle {
  title: string;
  /** What it does, and since when. */
  state: string;
  facts: string;
  /** What a click does, when it is not to open the session here. */
  hint?: string;
  onOpen(): void;
}

export function SessionMap({ isles }: { isles: readonly MapIsle[] }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(isles);
  current.current = isles;
  const redraw = useRef(() => {});

  useEffect(() => {
    const [cv, root] = [canvas.current, box.current];
    const ctx = cv?.getContext?.("2d");
    if (!cv || !root || !ctx) return;
    const world = new Archipelago();
    let frame = 0;
    const paint = (now: number) => {
      frame = 0;
      const still = calm();
      const size = { w: root.clientWidth, h: root.clientHeight };
      if (size.w === 0 || size.h === 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const [w, h] = [Math.round(size.w * dpr), Math.round(size.h * dpr)];
      if (cv.width !== w || cv.height !== h) [cv.width, cv.height] = [w, h];
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      world.draw(ctx, size, placesOf(root, current.current), now, still);
      if (!still && current.current.some((s) => isMoving(s.mood))) ask();
    };
    const ask = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    redraw.current = ask;
    const seen = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(ask);
    seen?.observe(root);
    ask();
    return () => {
      seen?.disconnect();
      cancelAnimationFrame(frame);
      redraw.current = () => {};
    };
  }, []);
  // Without a dependency: other sessions, or one of them in another state.
  useLayoutEffect(() => redraw.current());

  return (
    <div className="lv-map" ref={box}>
      <canvas ref={canvas} />
      <ul aria-label="Running sessions">
        {isles.map((s) => (
          <li key={s.key} style={{ translate: `0 ${Math.round((hash01(s.key) - 0.5) * 36)}px` }}>
            <button type="button" className="lv-isle" title={s.hint} onClick={s.onOpen}>
              <span className="lv-isle-land" data-isle={s.key} aria-hidden="true" />
              <span className="lv-isle-words" data-mood={s.mood}>
                <b>{s.title}</b>
                <span>{s.state}</span>
                {s.facts && <small>{s.facts}</small>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Where the page has put the islands: the canvas follows the layout, not the other way round. */
function placesOf(root: HTMLElement, isles: readonly Isle[]): Placed[] {
  const from = root.getBoundingClientRect();
  const rooms = new Map(
    [...root.querySelectorAll<HTMLElement>("[data-isle]")].map((el) => [el.dataset.isle, el]),
  );
  return isles.flatMap(({ key, mood }) => {
    const at = rooms.get(key)?.getBoundingClientRect();
    if (!at) return [];
    return [
      {
        key,
        mood,
        x: at.left - from.left + at.width / 2,
        y: at.top - from.top + at.height / 2,
        w: at.width,
        h: at.height,
      },
    ];
  });
}
