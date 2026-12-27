/**
 * The graph on a canvas, in the Obsidian look: round nodes with the icon of
 * their kind, a force layout, zoom with the wheel, pan by dragging the
 * background, drag a node to move it: it stays there, and the rest of the
 * layout works around it. The arrow at the rim of a node that can hand work
 * on is dragged to an agent, and a node dropped on the bin is to be deleted. The colour and the stroke of a link
 * tell how certain it is: used in the sessions, set by the config, or only
 * possible. Hover lights a node with its links and dims the rest; over a
 * link a tip says what it is. A click selects; a double click opens a group
 * (or a component's page); a double click inside the area of an open group
 * closes it. Colours come from the --dz-* tokens and follow the theme. The
 * canvas is decorative for assistive technology: the outline and the table
 * carry the same facts.
 */
import { useEffect, useRef } from "react";
import { plural } from "../../format.ts";
import { Icon } from "../../ui/icons.tsx";
import { useWheel } from "../../ui/useWheel.ts";
import {
  along,
  aspectOf,
  type Colors,
  calm,
  clip,
  glow,
  icon,
  label,
  MAX_ZOOM,
  MIN_ZOOM,
  type Point,
  readColors,
  transparent,
} from "./draw.ts";
import type { GKey, GroupKey, ShownLink, Strand } from "./hierarchy.ts";
import { neighbours } from "./hierarchy.ts";
import { useLayout } from "./layoutState.ts";
import { LINK_META, LINK_ORDER, RELATIONS, type Relation } from "./links.ts";
import { LABEL_H, type SimNode, Simulation, seed } from "./sim.ts";

export interface DrawNode {
  key: GKey;
  label: string;
  kind: string;
  r: number;
  group: boolean;
  /** Leaves under a group, shown inside it. */
  count?: number;
  /** Group of the node among the shown ones. */
  cluster?: GroupKey;
  /** The groups around `cluster`, nearest first. */
  outer?: GroupKey[];
  /** The main agent: filled. */
  main?: boolean;
}

export interface Halo {
  key: GroupKey;
  label: string;
  kind?: string;
  members: GKey[];
}

/** Something new is dragged from the shelf: whose parts of the graph can take it, and where it is. */
export interface Landing {
  over: boolean;
  /** The vendor under it. */
  vendor?: string;
  vendors: readonly string[];
}

interface Props {
  nodes: DrawNode[];
  links: ShownLink[];
  halos: Halo[];
  selected: GKey | undefined;
  /**
   * Where a node that appears starts: amid the nodes `inside` it that were
   * shown (a group that closed), else at the first of its ancestors `near`
   * that was shown, nearest first (a group that opened).
   */
  origin: (key: GKey) => { inside: GKey[]; near: GKey[] };
  onSelect: (key: GKey | undefined) => void;
  onOpen: (key: GKey) => void;
  onClose: (group: GroupKey) => void;
  /** Nodes that somebody put somewhere: the layout works around them. */
  places: ReadonlyMap<string, Point>;
  onMove: (key: GKey, to: Point) => void;
  /** Whether a link can be drawn from a node, and why one to another node cannot. */
  linksFrom: (key: GKey) => boolean;
  refuses: (from: GKey, to: GKey) => string | undefined;
  onConnect: (from: GKey, to: GKey) => void;
  /** Whether a node can be dropped on the bin, which shows while such a node is dragged. */
  deletes: (key: GKey) => boolean;
  onDelete: (key: GKey) => void;
  /** Changes when the view should fit everything again. */
  fit: number;
  landing?: Landing | undefined;
  /**
   * What the nodes are made from. When it is another one, the data were refreshed and
   * the user did nothing: the view stays where they moved it.
   */
  source?: unknown;
}

/** The radius of the arrow that a link is drawn from, in pixels of the screen. */
const HANDLE = 8;

export function GraphCanvas(props: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const bin = useRef<HTMLDivElement>(null);
  // Everything the loop reads lives in refs: renders only hand over new props.
  const state = useRef({
    sim: new Simulation(),
    positions: new Map<string, { x: number; y: number }>(),
    view: { x: 0, y: 0, k: 1 },
    size: { w: 800, h: 520 },
    hover: undefined as GKey | undefined,
    /** The strand under the pointer. */
    link: undefined as string | undefined,
    /** The lit nodes, kept while they fade, and how far the rest is dimmed: 0..1. */
    lit: undefined as Set<GKey> | undefined,
    dim: 0,
    drag: undefined as
      | { kind: "node"; key: string; moved: number; from: Point; bin?: boolean }
      | { kind: "pan"; x: number; y: number; moved: number }
      /** A new link: its loose end, the node there, and the nodes that would take it. */
      | { kind: "link"; key: GKey; x: number; y: number; to?: GKey; takes: Set<GKey> }
      | undefined,
    colors: undefined as Colors | undefined,
    frame: 0,
    fitted: false,
    measured: false,
    pendingFit: false,
    /** After a group opens or closes, the view follows the layout until the user moves it. */
    follow: false,
    /** The user panned, zoomed or dragged since the last fit: a resize keeps their view. */
    moved: false,
    /** Of the last layout: the data, and which nodes and links it had. */
    source: props.source,
    shape: "",
    props,
  });
  state.current.props = props;

  // Hand the shown nodes and links to the layout, keeping known positions.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the shown set decides
  useEffect(() => {
    const s = state.current;
    const { nodes, links, origin } = props;
    const shownBefore = new Map(s.sim.nodes.map((n) => [n.key, n]));
    const next: SimNode[] = nodes.map((n) => {
      const put = props.places.get(n.key);
      const known = put ?? shownBefore.get(n.key) ?? s.positions.get(n.key);
      let at = known;
      if (!at) {
        const posOf = (k: string) => shownBefore.get(k) ?? s.positions.get(k);
        const where = origin(n.key);
        let from = where.inside.map(posOf).filter(Boolean) as { x: number; y: number }[];
        if (from.length === 0) {
          const near = where.near.map(posOf).find(Boolean);
          from = near ? [near] : [];
        }
        const centre = from.length
          ? {
              x: from.reduce((a, p) => a + p.x, 0) / from.length,
              y: from.reduce((a, p) => a + p.y, 0) / from.length,
            }
          : { x: 0, y: 0 };
        at = seed(n.key, centre, from.length ? 40 + n.r * 2 : 220);
      }
      const old = shownBefore.get(n.key);
      return {
        key: n.key,
        ...(n.cluster ? { cluster: n.cluster } : {}),
        ...(n.outer?.length ? { outer: n.outer } : {}),
        r: n.r,
        hw: labelWidth(n) / 2,
        x: at.x,
        y: at.y,
        vx: old?.vx ?? 0,
        vy: old?.vy ?? 0,
        ...(put ? { fixed: true } : {}),
      };
    });
    const degree = new Map<string, number>();
    for (const l of links) {
      degree.set(l.from, (degree.get(l.from) ?? 0) + 1);
      degree.set(l.to, (degree.get(l.to) ?? 0) + 1);
    }
    s.sim.set(
      next,
      links.map((l) => ({
        source: l.from,
        target: l.to,
        strength: 1 / Math.max(1, Math.min(degree.get(l.from) ?? 1, degree.get(l.to) ?? 1)),
      })),
    );
    if (!s.fitted) {
      // The first layout settles before it is shown, then fits the view.
      if (s.measured) s.sim.aspect = aspectOf(s.size);
      s.sim.alpha = 1;
      s.sim.settle(220);
      if (s.measured) fitView(s);
      else s.pendingFit = true;
      s.fitted = true;
    }
    const shape = JSON.stringify([nodes.map((n) => n.key), links.map((l) => [l.from, l.to])]);
    const refreshed = s.source !== props.source;
    const same = s.shape === shape;
    s.source = props.source;
    s.shape = shape;
    if (refreshed && same) {
      wake();
      return;
    }
    // A group opened or closed: the view follows the new layout.
    if (!refreshed || !s.moved) {
      s.follow = true;
      s.moved = false;
    }
    s.sim.reheat(0.5);
    wake();
  }, [props.nodes, props.links]);

  // A node was put somewhere, or let go: the others make room.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the places decide
  useEffect(() => {
    const s = state.current;
    let changed = false;
    for (const n of s.sim.nodes) {
      if (s.drag?.kind === "node" && s.drag.key === n.key) continue;
      const put = props.places.get(n.key);
      if (!!put === !!n.fixed && (!put || (put.x === n.x && put.y === n.y))) continue;
      changed = true;
      n.fixed = put !== undefined;
      if (put) Object.assign(n, put);
    }
    if (!changed) return;
    s.sim.reheat(0.25);
    wake();
  }, [props.places]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new fit request
  useEffect(() => {
    const s = state.current;
    if (props.fit > 0) {
      s.moved = false;
      fitView(s);
      wake();
    }
  }, [props.fit]);

  // Selection and halos only need a new frame.
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw on these
  useEffect(() => wake(), [props.selected, props.halos, props.landing]);

  // Size, theme and the loop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: set up once
  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const s = state.current;
    s.colors = readColors(el);
    useLayout.setState({
      whereIs: (key) => {
        const n = s.sim.get(key);
        return n && { x: n.x, y: n.y };
      },
      groundAt: ({ x, y }) => {
        const r = cv.getBoundingClientRect();
        if (x < r.left || x > r.right || y < r.top || y > r.bottom) return undefined;
        const at = toWorld({ clientX: x, clientY: y });
        const under = hit(at.x, at.y) ?? haloAt(at.x, at.y);
        return { x: at.x, y: at.y, ...(under ? { under } : {}) };
      },
    });
    const measure = () => {
      const w = Math.max(el.clientWidth, 200);
      const h = Math.max(el.clientHeight, 200);
      s.size = { w, h };
      s.sim.aspect = aspectOf(s.size);
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
      const first = !s.measured;
      s.measured = true;
      if (s.pendingFit) {
        // Settled before the size was known: once more in the shape of the canvas.
        s.sim.alpha = 1;
        s.sim.settle(220);
      }
      if (s.pendingFit || (!first && !s.moved)) {
        fitView(s);
        s.pendingFit = false;
      }
      wake();
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    ro?.observe(el);
    // The theme lives in attributes of <html> and <body> (VS Code sets classes and styles).
    const mo =
      typeof MutationObserver === "undefined"
        ? undefined
        : new MutationObserver(() => {
            s.colors = readColors(el);
            wake();
          });
    mo?.observe(document.documentElement, { attributes: true });
    mo?.observe(document.body, { attributes: true });
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      cancelAnimationFrame(s.frame);
      s.frame = 0;
      useLayout.setState({ whereIs: undefined, groundAt: undefined });
    };
  }, []);

  function wake() {
    const s = state.current;
    if (s.frame || typeof requestAnimationFrame === "undefined") return;
    s.frame = requestAnimationFrame(loop);
  }

  function loop() {
    const s = state.current;
    s.frame = 0;
    if (s.sim.running) {
      s.sim.tick();
      s.sim.tick();
      if (s.follow) {
        const to = fitted(s);
        if (to) {
          s.view.x += (to.x - s.view.x) * 0.12;
          s.view.y += (to.y - s.view.y) * 0.12;
          s.view.k += (to.k - s.view.k) * 0.12;
        }
      }
    } else s.follow = false;
    for (const n of s.sim.nodes) s.positions.set(n.key, { x: n.x, y: n.y });
    // The rest dims and comes back softly.
    const pulled = s.drag?.kind === "link" ? s.drag : undefined;
    const focus = pulled?.key ?? s.hover ?? s.props.selected;
    // An open group in focus stands for what is shown of it.
    const heart = focus
      ? new Set(s.props.halos.find((hl) => hl.key === focus)?.members ?? [focus])
      : undefined;
    // While a link is drawn, whoever would take it.
    if (pulled) s.lit = new Set([pulled.key, ...pulled.takes]);
    else if (heart) s.lit = neighbours(s.props.links, heart);
    const to = focus ? 1 : 0;
    s.dim = calm() || Math.abs(to - s.dim) < 0.02 ? to : s.dim + (to - s.dim) * 0.22;
    if (s.dim === 0) s.lit = undefined;
    const flowing = draw(focus, heart);
    if (s.sim.running || s.drag || s.dim !== to || flowing) s.frame = requestAnimationFrame(loop);
  }

  /** Draws a frame; true while something in it moves by itself. */
  function draw(focus: GKey | undefined, heart: ReadonlySet<GKey> | undefined): boolean {
    const s = state.current;
    const cv = canvas.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx || !s.colors) return false;
    const c = s.colors;
    const { nodes, halos, selected } = s.props;
    const { w, h } = s.size;
    const { x, y, k } = s.view;
    const dpr = window.devicePixelRatio || 1;
    const px = 1 / k;
    const { lit } = s;
    /** An alpha of something off the lit part, on its way down to `to`. */
    const fade = (from: number, to: number) => from + (to - from) * s.dim;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // A dot grid that moves with the view: it shows the pan and the zoom.
    let step = 28 * k;
    while (step < 20) step *= 2;
    while (step > 44) step /= 2;
    ctx.fillStyle = c.dot;
    ctx.globalAlpha = 0.9;
    const mod = (v: number) => ((v % step) + step) % step;
    for (let gx = mod(w / 2 + x); gx < w; gx += step) {
      for (let gy = mod(h / 2 + y); gy < h; gy += step) ctx.fillRect(gx - 0.5, gy - 0.5, 1, 1);
    }
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (w / 2 + x), dpr * (h / 2 + y));
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // While something new is dragged here, the vendors that can take it.
    const { landing } = s.props;
    const landsOn = (key: GKey) => !!landing?.vendors.some((v) => key === `g:${v}`);
    const under = landing?.vendor && `g:${landing.vendor}`;

    // Areas of the open groups, outermost first.
    const areas = areasOf(s, halos);
    for (const area of areas) {
      const color = area.kind ? c.kind(area.kind) : c.muted;
      ctx.beginPath();
      // Through the middles of the sides, so that the corners are soft.
      const n = area.outline.length;
      for (let i = 0; i <= n; i++) {
        const p = area.outline[i % n] as Point;
        const q = area.outline[(i + 1) % n] as Point;
        const mx = (p.x + q.x) / 2;
        const my = (p.y + q.y) / 2;
        if (i === 0) ctx.moveTo(mx, my);
        else ctx.quadraticCurveTo(p.x, p.y, mx, my);
      }
      ctx.closePath();
      ctx.globalAlpha = fade(area.kind ? 0.08 : 0.05, 0.03);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = fade(0.16, 0.08);
      ctx.strokeStyle = color;
      ctx.lineWidth = px;
      ctx.stroke();
      if (landsOn(area.key)) {
        const here = area.key === under;
        if (here) {
          ctx.globalAlpha = 0.07;
          ctx.fillStyle = c.accent;
          ctx.fill();
        }
        ctx.globalAlpha = here ? 1 : 0.5;
        ctx.strokeStyle = here ? c.accent : c.fg2;
        ctx.lineWidth = (here ? 2 : 1.25) * px;
        ctx.setLineDash(here ? [] : [6 * px, 5 * px]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Links: the least certain first, the used ones on top.
    const strands = strandsOf(s);
    // A crowd of links thins out, so that the nodes and the used links stand out.
    const many = Math.min(1, Math.max(0.3, (70 / strands.length) ** 0.8));
    let flowing = false;
    for (const st of strands) {
      const on = !!heart && (heart.has(st.link.from) || heart.has(st.link.to));
      const over = st.key === s.link;
      const color = c.link[st.relation];
      const base = (st.relation === "used" ? 0.95 : 0.7 * many) * (st.strand.assumed ? 0.65 : 1);
      ctx.globalAlpha = over ? 1 : on ? fade(base, 1) : fade(base, 0.07);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      const thin = st.relation === "used" || on || over ? 1 : Math.max(many, 0.7);
      const width = strandWidth(st.relation, st.strand) * thin * (over ? 1.3 : 1);
      // The head: slim, notched at the back; the line ends in the notch.
      const angle = Math.atan2(st.b.y - st.c.y, st.b.x - st.c.x);
      const size = (6.5 + width) * px;
      const back = (along: number, side: number) => ({
        x: st.b.x - Math.cos(angle) * size * along - Math.sin(angle) * size * side,
        y: st.b.y - Math.sin(angle) * size * along + Math.cos(angle) * size * side,
      });
      const notch = back(0.72, 0);
      // The line comes in softly and is full where it points: no need to
      // search for its direction. A crowd is drawn plain.
      const clear = strands.length <= 200 ? transparent(ctx, color, 0.25) : undefined;
      if (clear) {
        const run = ctx.createLinearGradient(st.a.x, st.a.y, st.b.x, st.b.y);
        run.addColorStop(0, clear);
        run.addColorStop(0.65, color);
        ctx.strokeStyle = run;
      }
      ctx.lineWidth = width * px;
      ctx.setLineDash(
        st.strand.assumed
          ? [0.1 * px, (width + 3) * px]
          : st.relation === "can"
            ? // Work that goes to another agent: a dash and a dot, as in the legend.
              Object.keys(st.strand.types).every((t) => t === "canDelegate")
              ? [7 * px, 4 * px, 0.1 * px, 4 * px]
              : [4 * px, 4.5 * px]
            : st.relation === "asked"
              ? [11 * px, 4 * px]
              : [],
      );
      ctx.beginPath();
      ctx.moveTo(st.a.x, st.a.y);
      ctx.quadraticCurveTo(st.c.x, st.c.y, notch.x, notch.y);
      ctx.stroke();
      ctx.setLineDash([]);
      const [l, r] = [back(1, 0.42), back(1, -0.42)];
      ctx.beginPath();
      ctx.moveTo(st.b.x, st.b.y);
      ctx.lineTo(l.x, l.y);
      ctx.lineTo(notch.x, notch.y);
      ctx.lineTo(r.x, r.y);
      ctx.closePath();
      ctx.fill();
      // Calls run along the used links of the node in focus.
      if (on && st.relation === "used" && !calm()) {
        flowing = true;
        const t0 = (performance.now() / 1600) % 1;
        ctx.fillStyle = c.bg;
        for (const t of [t0, (t0 + 0.5) % 1]) {
          const p = along(st, t);
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(width * 0.32, 1) * px, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Nodes and labels.
    for (const n of nodes) {
      const p = s.sim.get(n.key);
      if (!p) continue;
      const off = !!lit && !lit.has(n.key);
      const alpha = off ? fade(1, 0.16) : 1;
      const color = c.kind(n.kind);
      // Too small for its icon a node is a plain dot.
      const small = n.r * k < 7;
      const disc = (r: number) => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      };
      // A crowd stays plain, and so does what is dimmed.
      if (nodes.length <= 150 && !small && !off) {
        const near = n.key === focus || n.key === selected;
        ctx.globalAlpha = 1;
        glow(ctx, { x: p.x, y: p.y, r: n.r }, color, c.glow * (near ? 2 : n.main ? 1.5 : 1));
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = c.bg;
      disc(n.r + 2 * px);
      ctx.fill();
      ctx.globalAlpha = alpha * (n.main || small ? 1 : n.group ? 0.22 : 0.14);
      ctx.fillStyle = color;
      disc(n.r);
      ctx.fill();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = (n.group ? 2 : 1.5) * px;
      ctx.stroke();
      if (n.group) {
        // A second ring: there is more inside.
        ctx.globalAlpha = alpha * 0.35;
        ctx.lineWidth = 1.5 * px;
        disc(n.r + 4 * px);
        ctx.stroke();
      }
      if (landsOn(n.key)) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = n.key === under ? c.accent : c.fg2;
        ctx.lineWidth = (n.key === under ? 2.5 : 1.25) * px;
        ctx.setLineDash(n.key === under ? [] : [5 * px, 4 * px]);
        disc(n.r + 9 * px);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (n.key === selected) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = c.accent;
        ctx.lineWidth = 2.5 * px;
        disc(n.r + (n.group ? 8 : 5) * px);
        ctx.stroke();
      }
      ctx.globalAlpha = alpha;
      const counted = n.group && n.count !== undefined && n.r * k >= 16;
      if (!small) {
        const size = counted ? n.r * 0.72 : n.r * 1.15;
        icon(ctx, n.kind, p.x, p.y - (counted ? n.r * 0.3 : 0), size, n.main ? c.bg : color);
      }
      if (counted) {
        ctx.fillStyle = c.fg;
        ctx.font = `600 ${Math.min(n.r * 0.5, 15 * px)}px ${c.font}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(n.count), p.x, p.y + n.r * 0.42);
        ctx.textBaseline = "alphabetic";
      }
    }
    const taken: { x0: number; x1: number; y0: number; y1: number }[] = [];
    // Labels after every node, so that none is covered. Few nodes: all of
    // them; many: labels come with the zoom, the hover and the selection.
    for (const n of nodes) {
      const p = s.sim.get(n.key);
      if (!p) continue;
      const off = !!lit && !lit.has(n.key);
      const labelled =
        n.group ||
        k >= (nodes.length <= 30 ? 0.45 : 0.8) ||
        (!!focus && !off) ||
        n.key === selected;
      if (!labelled) continue;
      ctx.globalAlpha = off ? fade(1, 0.2) : 1;
      ctx.fillStyle = n.group || n.main || n.key === focus ? c.fg : c.fg2;
      ctx.font = labelFont(n, px, c.font);
      ctx.textAlign = "center";
      const y = p.y + n.r + (n.group ? 18 : 15) * px;
      const half = ctx.measureText(clip(n.label)).width / 2;
      taken.push({ x0: p.x - half, x1: p.x + half, y0: y - 11 * px, y1: y + 3 * px });
      label(ctx, clip(n.label), p.x, y, c.bg, px);
    }
    // Names of the areas, above them, or below where a label already stands.
    for (const area of areas) {
      ctx.font = `600 ${11.5 * px}px ${c.font}`;
      ctx.textAlign = "center";
      const half = ctx.measureText(area.label).width / 2;
      const box = (top: number, x: number) => ({
        x0: x - half,
        x1: x + half,
        y0: top - 11 * px,
        y1: top + 3 * px,
      });
      const clash = (b: ReturnType<typeof box>) =>
        taken.some((t) => b.x0 < t.x1 && t.x0 < b.x1 && b.y0 < t.y1 && t.y0 < b.y1);
      const above = area.top - 6 * px;
      const below = area.bottom + 15 * px;
      const under = clash(box(above, area.x)) && !clash(box(below, area.below));
      const [at, x] = under ? [below, area.below] : [above, area.x];
      taken.push(box(at, x));
      ctx.globalAlpha = fade(1, 0.35);
      ctx.fillStyle = area.kind ? c.fg2 : c.fg;
      label(ctx, area.label, x, at, c.bg, px);
    }
    ctx.globalAlpha = 1;
    drawHandles(ctx, c, px);
    return flowing;
  }

  /** The arrows that links are drawn from, and the link that is being drawn. */
  function drawHandles(ctx: CanvasRenderingContext2D, c: Colors, px: number) {
    const s = state.current;
    const { drag } = s;
    if (drag?.kind === "link") {
      const from = s.sim.get(drag.key);
      if (!from) return;
      const to = drag.to && s.sim.get(drag.to);
      const takes = !!drag.to && drag.takes.has(drag.to);
      const color = drag.to && !takes ? c.muted : c.link.asked;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 2 * px;
      // Long dashes, like every link that a text asks for.
      ctx.setLineDash([11 * px, 4 * px]);
      const angle = Math.atan2(drag.y - from.y, drag.x - from.x);
      ctx.beginPath();
      ctx.moveTo(from.x + Math.cos(angle) * from.r, from.y + Math.sin(angle) * from.r);
      ctx.lineTo(drag.x, drag.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(drag.x, drag.y, 4 * px, 0, Math.PI * 2);
      ctx.fill();
      if (to && takes) {
        ctx.beginPath();
        ctx.arc(to.x, to.y, to.r + 6 * px, 0, Math.PI * 2);
        ctx.stroke();
      }
      return;
    }
    if (drag) return;
    for (const { x, y } of handlesOf()) {
      ctx.beginPath();
      ctx.arc(x, y, HANDLE * px, 0, Math.PI * 2);
      ctx.fillStyle = c.link.asked;
      ctx.fill();
      ctx.strokeStyle = c.bg;
      ctx.lineWidth = 1.8 * px;
      const a = 3.5 * px;
      ctx.beginPath();
      ctx.moveTo(x - a, y);
      ctx.lineTo(x + a, y);
      ctx.moveTo(x + a * 0.1, y - a * 0.9);
      ctx.lineTo(x + a, y);
      ctx.lineTo(x + a * 0.1, y + a * 0.9);
      ctx.stroke();
    }
  }

  // ---------- pointer ----------

  /** The arrow stands at the upper right of the node under the pointer and of the selected one. */
  function handlesOf(): { key: GKey; x: number; y: number }[] {
    const s = state.current;
    return [...new Set([s.hover, s.props.selected])].flatMap((key) => {
      const n = key && s.sim.get(key);
      if (!n || !s.props.linksFrom(key)) return [];
      const d = (n.r + (HANDLE + 5) / s.view.k) * Math.SQRT1_2;
      return [{ key, x: n.x + d, y: n.y - d }];
    });
  }
  const handleAt = (wx: number, wy: number): GKey | undefined => {
    const { k } = state.current.view;
    return handlesOf().find((h) => Math.hypot(h.x - wx, h.y - wy) * k <= HANDLE + 3)?.key;
  };

  const toWorld = (ev: { clientX: number; clientY: number }) => {
    const s = state.current;
    const rect = canvas.current?.getBoundingClientRect();
    const sx = ev.clientX - (rect?.left ?? 0);
    const sy = ev.clientY - (rect?.top ?? 0);
    return {
      sx,
      sy,
      x: (sx - s.size.w / 2 - s.view.x) / s.view.k,
      y: (sy - s.size.h / 2 - s.view.y) / s.view.k,
    };
  };
  const hit = (wx: number, wy: number): GKey | undefined => {
    const s = state.current;
    const slack = 4 / s.view.k;
    let best: { key: GKey; d: number } | undefined;
    for (const n of s.props.nodes) {
      const p = s.sim.get(n.key);
      if (!p) continue;
      const d = Math.hypot(p.x - wx, p.y - wy);
      if (d <= n.r + slack && (!best || d < best.d)) best = { key: n.key, d };
    }
    return best?.key;
  };
  const haloAt = (wx: number, wy: number): GroupKey | undefined => {
    const s = state.current;
    // The innermost area comes last.
    return areasOf(s, s.props.halos)
      .filter((area) => within(area.outline, wx, wy))
      .at(-1)?.key;
  };
  /** The strand within a few pixels of a point. */
  const strandAt = (wx: number, wy: number): DrawnStrand | undefined => {
    const s = state.current;
    let best: { st: DrawnStrand; d: number } | undefined;
    for (const st of strandsOf(s)) {
      let from = st.a;
      for (let i = 1; i <= 12; i++) {
        const to = along(st, i / 12);
        const d = segmentDistance(wx, wy, from, to);
        if (d * s.view.k <= 6 && (!best || d <= best.d)) best = { st, d };
        from = to;
      }
    }
    return best?.st;
  };
  /** Shows what a strand is next to the pointer; without one hides the tip. */
  const showTip = (st: DrawnStrand | undefined, sx = 0, sy = 0) => {
    const el = tip.current;
    if (!el) return;
    el.hidden = !st;
    if (!st) return;
    const { from, to } = st.link;
    fillTip(el, from, to, strandText(st.relation, st.strand), st.relation, sx, sy);
  };
  const fillTip = (
    el: HTMLDivElement,
    from: GKey,
    to: GKey,
    text: string,
    relation: Relation,
    sx: number,
    sy: number,
  ) => {
    const s = state.current;
    const name = (key: GKey) => s.props.nodes.find((n) => n.key === key)?.label ?? "";
    const [ends, what] = el.children;
    el.hidden = false;
    if (ends) ends.textContent = `${name(from)} → ${name(to)}`;
    if (what) what.textContent = text;
    el.dataset.relation = relation;
    const left = Math.min(sx + 14, s.size.w - el.offsetWidth - 8);
    const top = sy + 16 + el.offsetHeight > s.size.h ? sy - el.offsetHeight - 10 : sy + 16;
    el.style.transform = `translate(${Math.max(left, 8)}px, ${top}px)`;
  };

  /** Shows the bin, lit under the pointer; without a place hides it. Returns whether the pointer is there. */
  const showBin = (at: { clientX: number; clientY: number } | undefined): boolean => {
    const el = bin.current;
    if (!el) return false;
    el.hidden = !at;
    const r = at && el.getBoundingClientRect();
    const over =
      !!at &&
      !!r &&
      at.clientX >= r.left &&
      at.clientX <= r.right &&
      at.clientY >= r.top &&
      at.clientY <= r.bottom;
    el.toggleAttribute("data-over", over);
    return over;
  };

  useWheel(canvas, (e) => {
    const s = state.current;
    const at = toWorld(e);
    s.follow = false;
    s.moved = true;
    const k = Math.min(Math.max(s.view.k * Math.exp(-e.deltaY * 0.0015), MIN_ZOOM), MAX_ZOOM);
    // Zoom around the pointer: the world point under it stays there.
    s.view.x = at.sx - s.size.w / 2 - at.x * k;
    s.view.y = at.sy - s.size.h / 2 - at.y * k;
    s.view.k = k;
    wake();
  });

  return (
    <div
      className="dz-gcanvas"
      ref={wrap}
      aria-hidden="true"
      data-landing={props.landing ? (props.landing.over ? "over" : "wait") : undefined}
    >
      <canvas
        ref={canvas}
        onPointerDown={(e) => {
          const s = state.current;
          const at = toWorld(e);
          const key = hit(at.x, at.y);
          const handle = handleAt(at.x, at.y);
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          s.link = undefined;
          showTip(undefined);
          if (handle) {
            const takes = s.props.nodes
              .map((n) => n.key)
              .filter((to) => s.props.refuses(handle, to) === undefined);
            s.drag = { kind: "link", key: handle, x: at.x, y: at.y, takes: new Set(takes) };
          } else if (key) {
            const n = s.sim.get(key);
            if (n) n.fixed = true;
            s.drag = { kind: "node", key, moved: 0, from: { x: n?.x ?? at.x, y: n?.y ?? at.y } };
          } else s.drag = { kind: "pan", x: e.clientX, y: e.clientY, moved: 0 };
          wake();
        }}
        onPointerMove={(e) => {
          const s = state.current;
          const at = toWorld(e);
          if (s.drag?.kind === "node") {
            const n = s.sim.get(s.drag.key);
            if (n) {
              s.drag.moved += Math.hypot(n.x - at.x, n.y - at.y) * s.view.k;
              n.x = at.x;
              n.y = at.y;
              if (s.drag.moved > 3) {
                s.sim.reheat(0.25);
                if (s.props.deletes(s.drag.key as GKey)) s.drag.bin = showBin(e);
              }
            }
            wake();
            return;
          }
          if (s.drag?.kind === "link") {
            const { key: from, takes } = s.drag;
            const over = hit(at.x, at.y);
            const to = over === from ? undefined : over;
            s.drag = { kind: "link", key: from, x: at.x, y: at.y, takes, ...(to ? { to } : {}) };
            const el = tip.current;
            if (el && to)
              fillTip(
                el,
                from,
                to,
                s.props.refuses(from, to) ?? "Hand work on: shows the change first",
                "asked",
                at.sx,
                at.sy,
              );
            else showTip(undefined);
            wake();
            return;
          }
          if (s.drag?.kind === "pan") {
            s.view.x += e.clientX - s.drag.x;
            s.view.y += e.clientY - s.drag.y;
            s.drag.moved += Math.abs(e.clientX - s.drag.x) + Math.abs(e.clientY - s.drag.y);
            if (s.drag.moved > 3) {
              s.follow = false;
              s.moved = true;
            }
            s.drag.x = e.clientX;
            s.drag.y = e.clientY;
            wake();
            return;
          }
          const handle = handleAt(at.x, at.y);
          const key = handle ?? hit(at.x, at.y);
          if (canvas.current)
            canvas.current.style.cursor = handle ? "crosshair" : key ? "pointer" : "grab";
          if (key !== s.hover) {
            s.hover = key;
            wake();
          }
          const st = key ? undefined : strandAt(at.x, at.y);
          showTip(st, at.sx, at.sy);
          if (st?.key !== s.link) {
            s.link = st?.key;
            wake();
          }
        }}
        onPointerUp={() => {
          const s = state.current;
          const drag = s.drag;
          s.drag = undefined;
          if (drag?.kind === "node") {
            const n = s.sim.get(drag.key);
            showBin(undefined);
            if (drag.bin) {
              // Back to where it was: the dialog may be closed again.
              if (n) Object.assign(n, drag.from, { fixed: s.props.places.has(drag.key) });
              s.props.onDelete(drag.key as GKey);
            } else if (drag.moved > 3) {
              s.moved = true;
              s.follow = false;
              if (n) s.props.onMove(drag.key as GKey, { x: Math.round(n.x), y: Math.round(n.y) });
            } else {
              if (n) n.fixed = s.props.places.has(drag.key);
              s.props.onSelect(drag.key as GKey);
            }
          } else if (drag?.kind === "link") {
            showTip(undefined);
            if (drag.to) s.props.onConnect(drag.key, drag.to);
          } else if (drag?.kind === "pan" && drag.moved <= 3) s.props.onSelect(undefined);
          wake();
        }}
        onPointerCancel={() => {
          const s = state.current;
          const n = s.drag?.kind === "node" ? s.sim.get(s.drag.key) : undefined;
          if (n) n.fixed = s.props.places.has(n.key);
          s.drag = undefined;
          showTip(undefined);
          showBin(undefined);
          wake();
        }}
        onPointerLeave={() => {
          const s = state.current;
          showTip(undefined);
          if ((s.hover || s.link) && !s.drag) {
            s.hover = undefined;
            s.link = undefined;
            wake();
          }
        }}
        onDoubleClick={(e) => {
          const s = state.current;
          const at = toWorld(e);
          const key = hit(at.x, at.y);
          if (key) s.props.onOpen(key);
          else {
            const halo = haloAt(at.x, at.y);
            if (halo) s.props.onClose(halo);
          }
        }}
      />
      <div className="dz-gtip" ref={tip} hidden>
        <span />
        <span />
      </div>
      <div className="dz-gbin" ref={bin} hidden>
        <Icon name="bin" size={18} /> Drop here to delete
      </div>
    </div>
  );
}

type Shown = { sim: Simulation; view: { x: number; y: number; k: number }; props: Props };
// ---------- links ----------

interface DrawnStrand {
  key: string;
  link: ShownLink;
  relation: Relation;
  strand: Strand;
  /** Start, control point and end of the curve, at the rims of the nodes. */
  a: Point;
  c: Point;
  b: Point;
}

/** Every strand as a curve; the strands of one pair bend apart. */
function strandsOf(s: Shown): DrawnStrand[] {
  const gap = 4 / s.view.k;
  const few = s.props.links.length <= 120;
  return RELATIONS.flatMap((relation) =>
    s.props.links.flatMap((link): DrawnStrand[] => {
      const strand = link.strands[relation];
      const from = s.sim.get(link.from);
      const to = s.sim.get(link.to);
      if (!strand || !from || !to) return [];
      const rank = RELATIONS.filter((r) => link.strands[r]).indexOf(relation);
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const d = Math.hypot(dx, dy) || 1;
      const arc = Math.min(d * 0.12, 40);
      const bent = (bend: number) => ({
        x: (from.x + to.x) / 2 - (dy / d) * bend,
        y: (from.y + to.y) / 2 + (dx / d) * bend,
      });
      let c = bent(arc + rank * Math.min(d * 0.2, 44));
      if (few && rank === 0) {
        // Around the nodes in between: a line behind one reads as its own.
        const clear = [arc, -arc, arc * 3, -arc * 3].map(bent).find((via) =>
          s.sim.nodes.every(
            (n) =>
              n === from ||
              n === to ||
              [0.25, 0.4, 0.5, 0.6, 0.75].every((t) => {
                const p = along({ a: from, c: via, b: to }, t);
                return Math.hypot(p.x - n.x, p.y - n.y) > n.r + 5;
              }),
          ),
        );
        if (clear) c = clear;
      }
      const rim = (n: SimNode, space: number, end: boolean) => {
        const l = Math.hypot(c.x - n.x, c.y - n.y) || 1;
        const ux = (c.x - n.x) / l;
        const uy = (c.y - n.y) / l;
        // The head of a link from below stands under the label, not behind it.
        const under =
          end && uy > 0.6
            ? Math.min((n.r + LABEL_H) / uy, ((n.hw ?? 0) + 6) / Math.max(Math.abs(ux), 0.01))
            : 0;
        const r = Math.max(n.r, Math.min(under, l * 0.8)) + space;
        return { x: n.x + ux * r, y: n.y + uy * r };
      };
      return [
        {
          key: `${link.from}\u0000${link.to}\u0000${relation}`,
          link,
          relation,
          strand,
          a: rim(from, gap / 2, false),
          c,
          b: rim(to, gap, true),
        },
      ];
    }),
  );
}

function segmentDistance(x: number, y: number, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1);
  const u = Math.min(Math.max(t, 0), 1);
  return Math.hypot(x - a.x - dx * u, y - a.y - dy * u);
}

/** Width in screen px: grows with the uses, or slowly with the links behind it. */
function strandWidth(relation: Relation, strand: Strand): number {
  if (relation === "used") return Math.min(1.5 + Math.log10(strand.uses) * 0.5, 2.6);
  return Math.min(1.1 + Math.log10(strand.count) * 0.3, 1.8);
}

/** What a strand is, in words. */
export function strandText(relation: Relation, strand: Strand): string {
  const types = LINK_ORDER.filter((t) => t !== "used" && strand.types[t]).map((t) => {
    const n = strand.types[t] ?? 0;
    return n > 1 ? `${LINK_META[t].label.toLowerCase()} (${n})` : LINK_META[t].label.toLowerCase();
  });
  if (relation === "used") types.unshift(`used ${plural(strand.uses, "time")}`);
  if (relation === "asked")
    types.push(strand.assumed ? "it may not work" : "the model can leave it out");
  else if (strand.assumed) types.push("the vendor docs do not say for sure");
  const text = types.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ---------- areas of the open groups ----------

interface Area {
  key: GroupKey;
  label: string;
  kind?: string;
  outline: Point[];
  /** Where its top and its lowest point are across, for the name. */
  x: number;
  below: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Directions in which the reach of an area is taken. */
const TURN = Array.from({ length: 60 }, (_, i) => {
  const angle = (i / 60) * Math.PI * 2;
  return { x: Math.cos(angle), y: Math.sin(angle) };
});
/** Weights over the neighbouring directions, a bell reaching 60° to each side. */
const BELL = (() => {
  const raw = Array.from({ length: 21 }, (_, i) => Math.exp(-(((i - 10) / 6) ** 2)));
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((v) => v / sum);
})();

/**
 * A soft closed curve around circles, with no straight side and no corner.
 * How far the circles reach in each direction describes their convex hull;
 * averaged over the neighbouring directions it describes a rounder one,
 * which then grows until everything is inside again.
 */
export function blob(
  circles: readonly { x: number; y: number; r: number }[],
  pad: number,
): Point[] {
  const n = TURN.length;
  const at = (list: readonly number[], i: number) => list[(i + n) % n] as number;
  const reach = TURN.map((u) => Math.max(...circles.map((c) => c.x * u.x + c.y * u.y + c.r)));
  // Around its own middle: the average of a shape far from the origin would drift.
  const middle = {
    x: (at(reach, 0) - at(reach, n / 2)) / 2,
    y: (at(reach, n / 4) - at(reach, (n * 3) / 4)) / 2,
  };
  const own = TURN.map((u, i) => at(reach, i) - middle.x * u.x - middle.y * u.y);
  const soft = own.map((_, i) => BELL.reduce((sum, w, k) => sum + w * at(own, i + k - 10), 0));
  const grow = Math.max(0, ...own.map((v, i) => v - at(soft, i))) + pad;
  const out = soft.map((v) => v + grow);
  const step = (Math.PI * 4) / n;
  return TURN.map((u, i) => {
    const slope = (at(out, i + 1) - at(out, i - 1)) / step;
    return {
      x: middle.x + at(out, i) * u.x - slope * u.y,
      y: middle.y + at(out, i) * u.y + slope * u.x,
    };
  });
}

/**
 * The areas of the open groups: around the shown members with their labels,
 * and around the areas inside. Outermost first.
 */
function areasOf(s: { sim: Simulation; props: Props }, halos: readonly Halo[]): Area[] {
  const out: Area[] = [];
  const inner = [...halos].sort((a, b) => b.key.split("/").length - a.key.split("/").length);
  for (const halo of inner) {
    const members = halo.members.map((m) => s.sim.get(m)).filter(Boolean) as SimNode[];
    if (members.length < 2) continue;
    const circles = members.flatMap((n) => {
      const half = Math.max((n.hw ?? 0) - 8, 0);
      const y = n.y + n.r + 8;
      return [
        { x: n.x, y: n.y, r: n.r + 4 },
        { x: n.x - half, y, r: 8 },
        { x: n.x + half, y, r: 8 },
      ];
    });
    // The outline of an area inside counts as points of this one, with room for its name.
    for (const child of out) {
      if (child.key.startsWith(`${halo.key}/`)) {
        circles.push(...child.outline.map((p) => ({ ...p, r: 4 })));
        circles.push({ x: child.x, y: child.top - 10, r: 8 });
      }
    }
    const outline = blob(circles, 10);
    const xs = outline.map((p) => p.x);
    const ys = outline.map((p) => p.y);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    out.push({
      key: halo.key,
      label: halo.label,
      ...(halo.kind ? { kind: halo.kind } : {}),
      outline,
      x: outline[ys.indexOf(top)]?.x ?? 0,
      below: outline[ys.indexOf(bottom)]?.x ?? 0,
      top,
      bottom,
      left: Math.min(...xs),
      right: Math.max(...xs),
    });
  }
  return out.reverse();
}

/** Whether a point lies in a convex outline. */
export function within(outline: readonly Point[], x: number, y: number): boolean {
  return outline.every((a, i) => {
    const b = outline[(i + 1) % outline.length] as Point;
    return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0;
  });
}

// ---------- view ----------

/** Pan and zoom so every node is in view. */
function fitView(s: Shown & { size: { w: number; h: number } }) {
  const to = fitted(s);
  if (to) s.view = to;
}

/** The view that shows every node with its label, and the areas with their names. */
function fitted(s: Shown & { size: { w: number; h: number } }) {
  const boxes = [
    ...s.sim.nodes.map((n) => {
      const half = Math.max(n.r, n.hw ?? 0);
      return { x0: n.x - half, x1: n.x + half, y0: n.y - n.r, y1: n.y + n.r + LABEL_H };
    }),
    ...areasOf(s, s.props.halos).map((a) => ({
      x0: a.left,
      x1: a.right,
      y0: a.top - LABEL_H,
      y1: a.bottom,
    })),
  ];
  if (boxes.length === 0) return undefined;
  const minX = Math.min(...boxes.map((b) => b.x0));
  const maxX = Math.max(...boxes.map((b) => b.x1));
  const minY = Math.min(...boxes.map((b) => b.y0));
  const maxY = Math.max(...boxes.map((b) => b.y1));
  const pad = 20;
  const fit = Math.min(
    (s.size.w - pad * 2) / Math.max(maxX - minX, 1),
    (s.size.h - pad * 2) / Math.max(maxY - minY, 1),
    1.4,
  );
  const k = Math.max(fit, MIN_ZOOM);
  return { x: -((minX + maxX) / 2) * k, y: -((minY + maxY) / 2) * k, k };
}

// ---------- labels ----------

const labelFont = (n: DrawNode, px: number, family: string) =>
  `${n.group || n.main ? "600 " : ""}${(n.group ? 13 : 12) * px}px ${family}`;

/** About how wide the label of a node is at zoom 1. */
const labelWidth = (n: DrawNode) => clip(n.label).length * (n.group || n.main ? 7 : 6.1);
