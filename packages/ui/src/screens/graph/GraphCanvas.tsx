/**
 * The graph on a canvas, in the Obsidian look: round nodes with the icon of
 * their kind, a force layout, zoom with the wheel, pan by dragging the
 * background, drag a node to move it: it stays there, and the rest of the
 * layout works around it. The arrow at the rim of a node that can hand work
 * on is dragged to an agent, and a node dropped on the bin is to be deleted. The colour and the stroke of a link
 * tell how certain it is: used in the sessions, loaded at start, named in a file, or only
 * possible. The links between two open groups run together like a cable. Hover lights a node with its links and dims the rest; over a
 * link a tip says what it is. A click selects; a double click opens a group
 * (or a component's page); a double click inside the area of an open group
 * closes it. Many links into one open group are drawn as one line until a
 * node at their end is in focus, and its nodes stand in a list with their
 * names beside them. A node that is dragged moves only what it lies on. The view moves only to show what was just
 * opened or picked, and never on its own. Where a link of the node in focus leaves the
 * screen, a tag at the edge names its other end; a click goes there. Colours come from the --dz-* tokens and follow the theme. The
 * canvas is decorative for assistive technology: the outline and the table
 * carry the same facts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { plural } from "../../format.ts";
import { Icon } from "../../ui/icons.tsx";
import { useWheel } from "../../ui/useWheel.ts";
import {
  along,
  aspectOf,
  type Colors,
  calm,
  glow,
  icon,
  label,
  MAX_ZOOM,
  MIN_ZOOM,
  type Point,
  readColors,
  squeeze,
  transparent,
} from "./draw.ts";
import type { GKey, GroupKey, ShownLink, Strand } from "./hierarchy.ts";
import { bundled, CROWD, neighbours } from "./hierarchy.ts";
import { useLayout } from "./layoutState.ts";
import { LINK_META, LINK_ORDER, RELATIONS, type Relation } from "./links.ts";
import { LABEL_H, ROW_H, type SimNode, Simulation, seed, sunflower } from "./sim.ts";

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
  /** One of the many in its group: a row of a list, with the name beside it. */
  row?: boolean;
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
  /** To the other end of a link that leaves the screen. */
  onGo: (key: GKey) => void;
  onClose: (group: GroupKey) => void;
  /** Nodes that somebody put somewhere: the layout works around them. */
  places: ReadonlyMap<string, Point>;
  onMove: (key: GKey, to: Point) => void;
  /** Whether a link can be drawn from a node, and why one to another node cannot. */
  linksFrom: (key: GKey) => boolean;
  refuses: (from: GKey, to: GKey) => string | undefined;
  onConnect: (from: GKey, to: GKey) => void;
  /** A link begins to be drawn. */
  onDraw: () => void;
  /** Whether a node can be dropped on the bin, which shows while such a node is dragged. */
  deletes: (key: GKey) => boolean;
  onDelete: (key: GKey) => void;
  /** The nodes that answer the filter, and the closed groups with such inside: the rest dims. */
  found?: ReadonlySet<GKey> | undefined;
  /** Changes when the view should fit everything again. */
  fit: number;
  /** A step closer or farther, around the middle; a new object for every step. */
  zoom?: { by: number } | undefined;
  /** The nodes that were just opened or picked: the view moves as little as shows them. */
  aim?: Aim | undefined;
  landing?: Landing | undefined;
  /**
   * What the nodes are made from. When it is another one, the data were refreshed and
   * the user did nothing: the view stays where they moved it.
   */
  source?: unknown;
}

/** A new object for every request, also for the same nodes. */
export interface Aim {
  keys: readonly GKey[];
}

/** More nodes than this are looked at from afar. */
const FAR = 80;

/** The radius of the arrow that a link is drawn from, in pixels of the screen. */
const HANDLE = 10;

/** How long the dots run along the used links of a node in focus: motion that goes on by itself ends within 5 s. */
const FLOW_MS = 4800;

export function GraphCanvas(props: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const bin = useRef<HTMLDivElement>(null);
  // Everything the loop reads lives in refs: renders only hand over new props.
  const crowds = useMemo(() => {
    const members = new Map<GroupKey, number>();
    for (const { cluster } of props.nodes)
      if (cluster) members.set(cluster, (members.get(cluster) ?? 0) + 1);
    const areas = new Set(props.halos.map((h) => h.key));
    const home = new Map(props.nodes.map((n) => [n.key, n.cluster]));
    return bundled(props.links, (key) => {
      const g = home.get(key);
      return g && areas.has(g) && (members.get(g) ?? 0) > CROWD ? g : undefined;
    });
  }, [props.nodes, props.links, props.halos]);
  // How far a row reaches: room for the longest name of its list, also from a little afar.
  const reaches = useMemo(() => {
    const out = new Map<GroupKey, number>();
    for (const n of props.nodes)
      if (n.row && n.cluster)
        out.set(n.cluster, Math.max(out.get(n.cluster) ?? 0, NAME_X + labelWidth(n) * 1.7));
    return out;
  }, [props.nodes]);
  // The graph as it was left, when there is one.
  const [kept] = useState(() => useLayout.getState().kept);
  const state = useRef({
    sim: kept?.sim ?? new Simulation(),
    positions: kept?.positions ?? new Map<string, { x: number; y: number }>(),
    view: kept?.view ?? { x: 0, y: 0, k: 1 },
    size: kept?.size ?? { w: 800, h: 520 },
    hover: undefined as GKey | undefined,
    /** The row whose name is under the pointer, and where the names of the rows are. */
    read: undefined as GKey | undefined,
    names: [] as (Box & { key: GKey })[],
    /** The tags at the edge of the screen, in its pixels. */
    tags: [] as Tag[],
    /** The node whose used links the dots run along, and since when. */
    flow: undefined as { key: GKey; at: number } | undefined,
    /** The strand under the pointer. */
    link: undefined as string | undefined,
    /** The lit nodes, kept while they fade, and how far the rest is dimmed: 0..1. */
    lit: undefined as Set<GKey> | undefined,
    dim: 0,
    drag: undefined as
      | { kind: "node"; key: string; moved: number; from: Point; bin?: boolean }
      /** From the name of a row: without a move it is a click on that. */
      | {
          kind: "pan";
          x: number;
          y: number;
          moved: number;
          key?: GKey | undefined;
          go?: GKey | undefined;
        }
      /** A new link: its loose end, the node there, and the nodes that would take it. */
      | { kind: "link"; key: GKey; x: number; y: number; to?: GKey; takes: Set<GKey> }
      /** Two fingers: how far apart they are, and the point between them. */
      | { kind: "pinch"; d: number; x: number; y: number }
      | undefined,
    /** The pointers that are down. */
    touches: new Map<number, Point>(),
    colors: undefined as Colors | undefined,
    frame: 0,
    fitted: kept !== undefined,
    measured: kept !== undefined,
    pendingFit: false,
    /** What the view keeps in sight while the layout moves, until the user moves the view. */
    follow: undefined as Follow | undefined,
    /** How much of the right side the details cover, where they lie over the graph. */
    cover: 0,
    /** The view is no longer the whole graph: it stays as it is until asked to fit. */
    moved: kept?.moved ?? false,
    /** The areas of the open groups in the last frame. */
    areas: [] as Area[],
    /** The groups that were opened, to be undone from the last one on when they close. */
    opened: [] as Opened[],
    /** Moves of the view by the user: after one the view does not go back by itself. */
    hands: 0,
    /** The group that just closed took the view back. */
    back: false,
    /** The aim that is done with. */
    aim: props.aim,
    /** The request to fit that is done with. */
    fit: props.fit,
    /** Of the last layout: the data, and which nodes and links it had. */
    source: kept ? kept.source : props.source,
    shape: kept?.shape ?? "",
    props,
    crowds,
  });
  state.current.props = props;
  state.current.crowds = crowds;

  // Hand the shown nodes and links to the layout, keeping known positions.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the shown set decides
  useEffect(() => {
    const s = state.current;
    const { nodes, links, origin } = props;
    const shownBefore = new Map(s.sim.nodes.map((n) => [n.key, n]));
    /** How many appear beside each other in one group, and how many of them have a place by now. */
    const fresh = new Map<string, { all: number; placed: number }>();
    for (const n of nodes) {
      if (!n.cluster || props.places.has(n.key) || shownBefore.has(n.key)) continue;
      const f = fresh.get(n.cluster);
      if (f) f.all++;
      else fresh.set(n.cluster, { all: 1, placed: 0 });
    }
    // One group opened or closed; anything else that changes is not to be undone.
    const now = new Set(nodes.map((n) => n.key));
    const gone = [...shownBefore.keys()].filter((key) => !now.has(key as GKey));
    const came = nodes.filter((n) => !shownBefore.has(n.key));
    const closed = came.filter((n) => origin(n.key).inside.some((k) => shownBefore.has(k)));
    const [opening] = gone.length === 1 && s.source === props.source ? gone : [];
    const opens =
      opening !== undefined &&
      came.length > 0 &&
      came.every((n) => origin(n.key).near.includes(opening as GKey));
    const undo = closed.length === 1 && came.length === 1 ? undone(s.opened, came[0]?.key) : -1;
    const before = s.opened[undo];
    if (opens)
      s.opened.push({
        key: opening as GKey,
        at: new Map(s.sim.nodes.map((n) => [n.key, { x: n.x, y: n.y }])),
        view: { ...s.view, x: s.view.x + s.size.w / 2 },
        moved: s.moved,
        hands: s.hands,
      });
    else if (undo >= 0) s.opened.length = undo;
    else if (came.length + gone.length > 0) s.opened = [];
    const far = nodes.length > FAR;
    const next: SimNode[] = nodes.map((n) => {
      const put = props.places.get(n.key);
      const shut = closed.includes(n);
      const known = put ?? shownBefore.get(n.key) ?? (shut ? undefined : s.positions.get(n.key));
      let at: Point | undefined = known;
      if (!at) {
        const posOf = (k: string) => shownBefore.get(k) ?? s.positions.get(k);
        const where = origin(n.key);
        const inside = shut ? where.inside.map((k) => shownBefore.get(k)) : where.inside.map(posOf);
        let from = inside.filter(Boolean) as { x: number; y: number }[];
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
        const f = n.cluster ? fresh.get(n.cluster) : undefined;
        at = shut
          ? centre
          : f && f.all > CROWD && from.length
            ? sunflower(f.placed++, centre, 46)
            : seed(n.key, centre, from.length ? 40 + n.r * 2 : 220);
      }
      const old = shownBefore.get(n.key);
      const row = n.row && n.cluster && reaches.get(n.cluster);
      return {
        key: n.key,
        ...(n.cluster ? { cluster: n.cluster } : {}),
        ...(n.outer?.length ? { outer: n.outer } : {}),
        r: n.r,
        // A big graph is seen from afar, where the names keep their size: more room for them.
        ...(row ? { row } : { hw: (labelWidth(n) / 2) * (n.group && far ? 1.5 : 1) }),
        ...(known ? {} : { fresh: true }),
        ...(n.group && far ? { lh: LABEL_H * 2 } : {}),
        x: at.x,
        y: at.y,
        vx: old?.vx ?? 0,
        vy: old?.vy ?? 0,
        ...(put ? { fixed: true } : {}),
      };
    });
    // An opened group stands around the place of its circle, also when it was elsewhere before.
    const circle = opens ? shownBefore.get(opening as string) : undefined;
    const inside = next.filter((n) => !n.fixed && !shownBefore.has(n.key));
    if (circle && inside.length > 0) {
      const mean = (axis: "x" | "y") => inside.reduce((sum, n) => sum + n[axis], 0) / inside.length;
      const [dx, dy] = [circle.x - mean("x"), circle.y - mean("y")];
      for (const n of inside) {
        n.x += dx;
        n.y += dy;
      }
    }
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
    // Nothing new to lay out: a refresh, or the way back to the graph.
    if (same) {
      wake();
      return;
    }
    // The view stays. Only the whole graph stays whole when the data change, and a
    // filter that leaves nothing in sight shows what there is.
    if (!same && (refreshed ? !s.moved : !inSight(s))) s.follow = "all";
    // What was there stays, as far as nothing grows over it.
    const old = nodes.some((n) => shownBefore.has(n.key));
    const looking = new Set<string>(came.filter((n) => !closed.includes(n)).map((n) => n.key));
    if (before) {
      s.sim.goBack(before.at, calm());
      if (s.hands === before.hands) {
        s.back = true;
        s.follow = { view: { ...before.view, x: before.view.x - s.size.w / 2 } };
        s.moved = before.moved;
      }
    } else if (!old) s.sim.reheat(0.5);
    // Other links, or fewer nodes, take no room.
    else if (came.length > 0) s.sim.reheat(looking.size > 0 ? 0.5 : 0.1, looking);
    wake();
  }, [props.nodes, props.links]);

  // A node was put somewhere, or let go.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the places decide
  useEffect(() => {
    const s = state.current;
    const changed: SimNode[] = [];
    for (const n of s.sim.nodes) {
      if (s.drag?.kind === "node" && s.drag.key === n.key) continue;
      const put = props.places.get(n.key);
      if (!!put === !!n.fixed && (!put || (put.x === n.x && put.y === n.y))) continue;
      changed.push(n);
      n.fixed = put !== undefined;
      if (put) Object.assign(n, put);
    }
    const [one] = changed;
    if (!one) return;
    // Only what the node lies on gives way; one that is let go finds its place among all.
    s.opened = [];
    if (changed.length === 1 && one.fixed) s.sim.makeRoom(one.key, calm());
    else if (changed.length === 1) s.sim.reheat(0.25, new Set([one.key]));
    else s.sim.reheat(0.25);
    wake();
  }, [props.places]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new fit request
  useEffect(() => {
    const s = state.current;
    if (props.fit !== s.fit) {
      s.fit = props.fit;
      s.hands++;
      s.moved = false;
      s.follow = "all";
      if (!s.sim.running) fitView(s);
      wake();
    }
  }, [props.fit]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new aim
  useEffect(() => {
    const s = state.current;
    if (!props.aim || props.aim === s.aim) return;
    s.aim = props.aim;
    if (s.back) {
      s.back = false;
      return;
    }
    s.follow = { keys: props.aim.keys };
    s.moved = true;
    wake();
  }, [props.aim]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new step
  useEffect(() => {
    const s = state.current;
    if (!props.zoom) return;
    // Steps in a row add up, also while the view is still on its way.
    const from = typeof s.follow === "object" && "view" in s.follow ? s.follow.view : s.view;
    const k = Math.min(Math.max(from.k * props.zoom.by, MIN_ZOOM), MAX_ZOOM);
    const by = k / from.k;
    const middle = -s.cover / 2;
    s.follow = { view: { x: middle + (from.x - middle) * by, y: from.y * by, k } };
    s.hands++;
    s.moved = true;
    wake();
  }, [props.zoom]);

  // Selection and halos only need a new frame. What is picked comes out from under the details.
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw on these
  useEffect(() => {
    const s = state.current;
    const { selected } = props;
    s.cover = covered(wrap.current);
    if (s.cover > 0 && selected && s.sim.get(selected) && !s.follow)
      s.follow = { keys: [selected] };
    wake();
  }, [props.selected, props.halos, props.landing, props.found]);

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
      const was = s.size;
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
      const { selected } = s.props;
      s.cover = covered(el);
      if (s.pendingFit || (!first && !s.moved && !selected)) {
        fitView(s);
        s.pendingFit = false;
      } else if (!first) {
        // The details open beside the graph: what is drawn stays where it is on the
        // screen, and what they are about stays in sight.
        s.view.x += (was.w - w) / 2;
        s.view.y += (was.h - h) / 2;
        if (selected && s.sim.get(selected) && !s.follow) s.follow = { keys: [selected] };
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
      const { sim, positions, view, size, moved, source, shape } = s;
      sim.drop();
      useLayout.setState({
        whereIs: undefined,
        groundAt: undefined,
        kept: { sim, positions, view, size, moved, source, shape },
      });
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
    }
    if (s.follow && !steer(s) && !s.sim.running) s.follow = undefined;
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
    else if (s.props.found) s.lit = new Set(s.props.found);
    // What the pointer is on stands out most. A selection stays for long: the rest stays readable.
    const to = pulled || s.hover ? 1 : focus ? 0.62 : s.props.found ? 0.8 : 0;
    s.dim = calm() || Math.abs(to - s.dim) < 0.02 ? to : s.dim + (to - s.dim) * 0.22;
    if (s.dim === 0) s.lit = undefined;
    const flowing = draw(focus, heart);
    if (s.sim.running || s.follow || s.drag || s.dim !== to || flowing)
      s.frame = requestAnimationFrame(loop);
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
    s.areas = areas;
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
      ctx.globalAlpha = fade(area.kind ? 0.09 : 0.05, 0.03);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = fade(0.32, 0.14);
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
    const strands = strandsOf(s, drawnLinks(focus));
    // A crowd of links thins out, so that the nodes and the used links stand out.
    const many = Math.min(1, Math.max(0.45, (70 / strands.length) ** 0.8));
    let flowing = false;
    if (s.flow?.key !== focus) s.flow = focus && { key: focus, at: performance.now() };
    const ran = s.flow ? performance.now() - s.flow.at : 0;
    for (const st of strands) {
      const on =
        !!heart && [st.link.from, st.link.to].some((end) => end === focus || heart.has(end));
      const over = st.key === s.link;
      const color = c.link[st.relation];
      const base = (st.relation === "used" ? 0.95 : 0.88 * many) * (st.strand.assumed ? 0.88 : 1);
      ctx.globalAlpha = over ? 1 : on ? fade(base, 1) : fade(base, 0.07);
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      const thin = st.relation === "used" || on || over ? 1 : Math.max(many, 0.7);
      const width = strandWidth(st.relation, st.strand) * thin * (over ? 1.3 : 1);
      // The head: slim, notched at the back; the line ends in the notch.
      const last = st.d ?? st.c;
      const angle = Math.atan2(st.b.y - last.y, st.b.x - last.x);
      const size = (6.5 + width) * px;
      const back = (along: number, side: number) => ({
        x: st.b.x - Math.cos(angle) * size * along - Math.sin(angle) * size * side,
        y: st.b.y - Math.sin(angle) * size * along + Math.cos(angle) * size * side,
      });
      // A link that only names something has an open head, and its line runs to the tip.
      const open = st.relation === "names";
      const notch = open ? st.b : back(0.72, 0);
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
      if (st.d) ctx.bezierCurveTo(st.c.x, st.c.y, st.d.x, st.d.y, notch.x, notch.y);
      else ctx.quadraticCurveTo(st.c.x, st.c.y, notch.x, notch.y);
      ctx.stroke();
      ctx.setLineDash([]);
      const [l, r] = [back(1, 0.42), back(1, -0.42)];
      ctx.beginPath();
      if (open) {
        ctx.strokeStyle = color;
        ctx.moveTo(l.x, l.y);
        ctx.lineTo(st.b.x, st.b.y);
        ctx.lineTo(r.x, r.y);
        ctx.stroke();
      } else {
        ctx.moveTo(st.b.x, st.b.y);
        ctx.lineTo(l.x, l.y);
        ctx.lineTo(notch.x, notch.y);
        ctx.lineTo(r.x, r.y);
        ctx.closePath();
        ctx.fill();
      }
      // Calls run along the used links of the node in focus.
      if (on && st.relation === "used" && !calm() && ran < FLOW_MS) {
        flowing = true;
        const t0 = (ran / 1600) % 1;
        ctx.globalAlpha = Math.min(1, (FLOW_MS - ran) / 400);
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
      const small = (n.row ? ROW_R : n.r) * k < 7;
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
      const counted = n.group && n.count !== undefined && n.r * k >= 18;
      if (!small) {
        const size = counted ? n.r * 0.72 : n.r * 1.15;
        icon(ctx, n.kind, p.x, p.y - (counted ? n.r * 0.3 : 0), size, n.main ? c.bg : color);
      }
      if (counted) {
        ctx.fillStyle = c.fg;
        ctx.font = `600 ${Math.min(Math.max(n.r * 0.5, 11 * px), 15 * px)}px ${c.font}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(n.count), p.x, p.y + n.r * 0.42);
        ctx.textBaseline = "alphabetic";
      }
    }
    drawRows(ctx, c, focus, drawLabels(ctx, c, areas, focus));
    ctx.globalAlpha = 1;
    drawHandles(ctx, c, px);
    s.tags = s.drag && s.drag.kind !== "pan" ? [] : tagsOf(ctx, focus, strands);
    if (s.tags.length > 0) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawTags(ctx, c);
    }
    return flowing;
  }

  /**
   * The names, after every node, so that none is covered. Where they do not
   * all fit, as on a map: the one in focus, then the groups, the areas, and
   * the single nodes; the rest comes with the zoom and the hover.
   */
  function drawLabels(
    ctx: CanvasRenderingContext2D,
    c: Colors,
    areas: readonly Area[],
    focus: GKey | undefined,
  ): Box[] {
    const s = state.current;
    const { nodes, selected, landing, found } = s.props;
    const some = !!focus || !!found;
    const { w, h } = s.size;
    const { x: vx, y: vy, k } = s.view;
    const px = 1 / k;
    const { lit } = s;
    const taken: Box[] = [];
    const seen: Box = {
      x0: (-w / 2 - vx) / k,
      x1: (w / 2 - vx) / k,
      y0: (-h / 2 - vy) / k,
      y1: (h / 2 - vy) / k,
    };
    const free = (b: Box) => !taken.some((t) => cross(b, t));
    const rims = nodes.flatMap(({ key, r }) => {
      const p = s.sim.get(key);
      return p ? [{ key, x0: p.x - r, x1: p.x + r, y0: p.y - r, y1: p.y + r }] : [];
    });
    /** Whether a name there would lie on a node other than its own. */
    const onNode = (b: Box, own?: string) => rims.some((n) => n.key !== own && cross(n, b));
    const boxAt = (x: number, y: number, half: number): Box => ({
      x0: x - half,
      x1: x + half,
      y0: y - 11 * px,
      y1: y + 3 * px,
    });
    ctx.textAlign = "center";
    const off = (n: DrawNode) => !!lit && !lit.has(n.key);
    const rank = (n: DrawNode) =>
      n.key === focus || n.key === selected ? 0 : n.group || n.main ? 1 : 3;
    const name = (n: DrawNode) => {
      const p = s.sim.get(n.key);
      if (!p) return;
      const text = squeeze(n.label, NAME_MAX);
      ctx.font = labelFont(n, px, c.font);
      const half = ctx.measureText(text).width / 2;
      let y = p.y + n.r + (n.group ? 18 : 15) * px;
      let box = boxAt(p.x, y, half);
      if (!cross(box, seen)) return;
      const crowded = rank(n) > 0 && !free(box);
      if (n.group && (crowded || onNode(box, n.key))) {
        // Above it, where the name would lie on something below.
        const over = p.y - n.r - 10 * px;
        const there = boxAt(p.x, over, half);
        if (free(there) && (crowded || !onNode(there, n.key))) {
          y = over;
          box = there;
        } else if (crowded) return;
      } else if (crowded) return;
      taken.push(box);
      ctx.globalAlpha = off(n) ? 1 - 0.8 * s.dim : 1;
      ctx.fillStyle = n.group || n.main || n.key === focus ? c.fg : c.fg2;
      label(ctx, text, p.x, y, c.bg, px);
    };
    const named = (at: number) => nodes.filter((n) => !n.row && rank(n) === at);
    for (const n of named(0)) name(n);
    for (const n of named(1).sort((a, b) => (b.count ?? 0) - (a.count ?? 0))) name(n);
    // Names of the areas, above them, or below where a label already stands.
    for (const area of areas) {
      ctx.font = `600 ${11.5 * px}px ${c.font}`;
      const half = ctx.measureText(area.label).width / 2;
      const spots = [
        { x: area.x, y: area.top - 6 * px },
        { x: area.below, y: area.bottom + 15 * px },
      ];
      const spot =
        spots.find(({ x, y }) => free(boxAt(x, y, half)) && !onNode(boxAt(x, y, half))) ??
        spots.find(({ x, y }) => free(boxAt(x, y, half))) ??
        (area.key === selected || landing ? spots[0] : undefined);
      if (!spot) continue;
      taken.push(boxAt(spot.x, spot.y, half));
      ctx.globalAlpha = 1 - 0.65 * s.dim;
      ctx.fillStyle = area.kind ? c.fg2 : c.fg;
      label(ctx, area.label, spot.x, spot.y, c.bg, px);
    }
    const labels = [...taken];
    // A name of a single node does not lie on another node either.
    if (k < 0.45 && !some) return labels;
    for (const box of rims) if (cross(box, seen)) taken.push(box);
    const single = named(3);
    if (some) for (const n of single) if (!off(n)) name(n);
    if (k >= 0.45) for (const n of single) if (!some || off(n)) name(n);
    return labels;
  }

  /**
   * The names of the rows, beside them. From afar they are cut in the
   * middle, then stand at every second line, every third, and so on. Whole
   * is the one in focus or under the pointer.
   */
  function drawRows(
    ctx: CanvasRenderingContext2D,
    c: Colors,
    focus: GKey | undefined,
    labels: readonly Box[],
  ) {
    const s = state.current;
    const { nodes, selected, found } = s.props;
    const { w, h } = s.size;
    const { x: vx, y: vy, k } = s.view;
    const px = 1 / k;
    const every = Math.ceil(13 / (ROW_H * k));
    s.names = [];
    ctx.textAlign = "left";
    const whole = (n: DrawNode) => n.key === focus || n.key === selected || n.key === s.read;
    const name = (n: DrawNode) => {
      const p = s.sim.get(n.key);
      if (!p?.row) return;
      const own = whole(n);
      const asked = !!found?.has(n.key);
      if (!own && !asked && (p.line ?? 0) % every > 0) return;
      const x = p.x + n.r + 6 * px;
      const room = p.x + p.row - x;
      if (!own && room * k < 24) return;
      const [sx, sy] = [x * k + vx + w / 2, p.y * k + vy + h / 2];
      if (sx > w || sx + room * k < 0 || sy < -10 || sy > h + 10) return;
      ctx.font = labelFont(n, px, c.font);
      let text = n.label;
      let wide = ctx.measureText(text).width;
      if (!own && wide > room) {
        text = squeeze(text, Math.max(3, Math.floor((text.length * room) / wide)));
        wide = Math.min(ctx.measureText(text).width, room);
      }
      const box = { key: n.key, x0: x - 6 * px, x1: x + wide, y0: p.y - 8 * px, y1: p.y + 8 * px };
      if (own) {
        // Over what stands beside it.
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = c.bg;
        ctx.fillRect(x - 2 * px, box.y0, wide + 4 * px, 16 * px);
      } else if (labels.some((t) => cross(t, box))) return;
      // What the filter found goes first, on whatever line it stands.
      else if (found && every > 1 && s.names.some((t) => cross(t, box))) return;
      s.names.push(box);
      ctx.globalAlpha = s.lit && !s.lit.has(n.key) ? 1 - 0.8 * s.dim : 1;
      ctx.fillStyle = own ? c.fg : c.fg2;
      label(ctx, text, x, p.y + 4 * px, c.bg, px);
    };
    const rows = nodes.filter((n) => n.row);
    if (found) for (const n of rows) if (!whole(n) && found.has(n.key)) name(n);
    for (const n of rows) if (!whole(n) && !found?.has(n.key)) name(n);
    for (const n of rows) if (whole(n)) name(n);
  }

  /** The links as they are drawn: in crowds, but one by one at the node in focus. */
  function drawnLinks(focus: GKey | undefined): readonly ShownLink[] {
    const { rest, folded } = state.current.crowds;
    if (!focus || folded.length === 0) return rest;
    const at = (l: ShownLink) => l.from === focus || l.to === focus;
    const own = folded.filter(at);
    if (own.length === 0) return rest;
    // The line to an area gives way to what it stands for.
    const area = (key: GKey) => key.startsWith("g:") && !state.current.sim.get(key);
    return [...rest.filter((l) => !at(l) || !(area(l.from) || area(l.to))), ...own];
  }

  /**
   * Where the links of the node in focus leave the screen: the names of the ends that are
   * not on it, each at the edge where its line crosses that.
   */
  function tagsOf(
    ctx: CanvasRenderingContext2D,
    focus: GKey | undefined,
    strands: readonly DrawnStrand[],
  ): Tag[] {
    const s = state.current;
    const from = focus && s.sim.get(focus);
    if (!from) return [];
    const { x: vx, y: vy, k } = s.view;
    const [w, h] = [s.size.w - s.cover, s.size.h];
    const onScreen = (p: Point) => ({ x: p.x * k + vx + s.size.w / 2, y: p.y * k + vy + h / 2 });
    const f = onScreen(from);
    const off = (p: Point) => p.x < 0 || p.x > w || p.y < 0 || p.y > h;
    if (off(f)) return [];
    ctx.font = `12px ${s.colors?.font}`;
    const sides: Record<Tag["side"], Tag[]> = { left: [], right: [], top: [], bottom: [] };
    const seen = new Set<GKey>();
    // The most certain link to an end comes last.
    for (const st of strands.toReversed()) {
      const l = st.link;
      const key = l.from === focus ? l.to : l.to === focus ? l.from : undefined;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const node = s.sim.get(key);
      const area = node ? undefined : s.areas.find((a) => a.key === key);
      const at = node ?? (area && { x: area.x, y: (area.top + area.bottom) / 2 });
      if (!at) continue;
      const p = onScreen(at);
      const [rx, ry] = area
        ? [((area.right - area.left) / 2) * k, ((area.bottom - area.top) / 2) * k]
        : [0, 0];
      if (p.x + rx > 0 && p.x - rx < w && p.y + ry > 0 && p.y - ry < h) continue;
      // Along the line from the node in focus, to the first point past an edge.
      const steps = Array.from({ length: 41 }, (_, i) => i / 40);
      const way = (l.from === focus ? steps : steps.reverse()).map((u) => onScreen(along(st, u)));
      const q = way.find(off) ?? p;
      const past = { left: -q.x, right: q.x - w, top: -q.y, bottom: q.y - h };
      const [side] = (Object.keys(past) as Tag["side"][]).sort((m, n) => past[n] - past[m]);
      if (!side) continue;
      const text = squeeze(nameOf(key), NAME_MAX);
      const wide = ctx.measureText(text).width + 30;
      sides[side].push({ key, text, side, relation: st.relation, x: q.x, y: q.y, wide });
    }
    // The upper and lower edge go through the corners; the zoom keeps the lower right one.
    const [top, low] = [sides.top, sides.bottom].map((of) => (of.length > 0 ? 12 + TAG_H : 8));
    return [
      ...lineUp(sides.left, top ?? 8, h - (low ?? 8)),
      ...lineUp(sides.right, top ?? 8, h - 124),
      ...lineUp(sides.top, 8, w - 8),
      ...lineUp(sides.bottom, 8, w - 56),
    ].map((tag) => ({
      ...tag,
      ...(tag.side === "left" ? { x: 8 } : tag.side === "right" ? { x: w - 8 - tag.wide } : {}),
      ...(tag.side === "top" ? { y: 8 } : tag.side === "bottom" ? { y: h - 8 - TAG_H } : {}),
    }));
  }

  function drawTags(ctx: CanvasRenderingContext2D, c: Colors) {
    ctx.font = `12px ${c.font}`;
    ctx.textAlign = "left";
    ctx.lineWidth = 1;
    for (const { key, text, side, relation, x, y, wide } of state.current.tags) {
      const color = key ? c.link[relation] : c.muted;
      ctx.beginPath();
      ctx.roundRect(x + 0.5, y + 0.5, wide - 1, TAG_H - 1, 6);
      ctx.fillStyle = c.bg;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.fillStyle = c.fg;
      ctx.fillText(text, x + (key && side === "left" ? 21 : 9), y + 16);
      if (!key) continue;
      // Points the way.
      const turn = { right: 0, bottom: 1, left: 2, top: 3 }[side] * (Math.PI / 2);
      ctx.save();
      ctx.translate(x + (side === "left" ? 11 : wide - 11), y + TAG_H / 2);
      ctx.rotate(turn);
      ctx.beginPath();
      ctx.moveTo(-2, -4);
      ctx.lineTo(2, 0);
      ctx.lineTo(-2, 4);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    }
  }
  const tagAt = (sx: number, sy: number): GKey | undefined =>
    state.current.tags.find(
      (t) => sx >= t.x && sx <= t.x + t.wide && sy >= t.y && sy <= t.y + TAG_H,
    )?.key;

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
    let best: { key: GKey; d: number } | undefined;
    for (const n of s.props.nodes) {
      const p = s.sim.get(n.key);
      if (!p) continue;
      // From the rim: of two that are near, the one whose circle is nearer. A small one is easier to hit than it looks.
      const d = (Math.hypot(p.x - wx, p.y - wy) - n.r) * s.view.k;
      if (d <= Math.max(4, 12 - n.r * s.view.k) && (!best || d < best.d)) best = { key: n.key, d };
    }
    return best?.key;
  };
  /** The row whose name is at a point. */
  const nameAt = (wx: number, wy: number): GKey | undefined =>
    state.current.names.findLast((b) => wx >= b.x0 && wx <= b.x1 && wy >= b.y0 && wy <= b.y1)?.key;
  const haloAt = (wx: number, wy: number): GroupKey | undefined => {
    const s = state.current;
    // The innermost area comes last.
    return s.areas.filter((area) => within(area.outline, wx, wy)).at(-1)?.key;
  };
  /** The strand within a few pixels of a point. */
  const strandAt = (wx: number, wy: number): DrawnStrand | undefined => {
    const s = state.current;
    let best: { st: DrawnStrand; d: number } | undefined;
    for (const st of strandsOf(s, drawnLinks(s.props.selected))) {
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
  const nameOf = (key: GKey): string => {
    const { nodes, halos } = state.current.props;
    return (nodes.find((n) => n.key === key) ?? halos.find((hl) => hl.key === key))?.label ?? "";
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
    el.dataset.relation = relation;
    sayTip(el, `${nameOf(from)} → ${nameOf(to)}`, text, sx, sy);
  };
  const sayTip = (el: HTMLDivElement, head: string, text: string, sx: number, sy: number) => {
    const s = state.current;
    const [first, second] = el.children;
    el.hidden = false;
    if (first) first.textContent = head;
    if (second) second.textContent = text;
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

  /** Zooms so that the world point under `from` comes under `to`. */
  const zoomAt = (from: { clientX: number; clientY: number }, by: number, to = from) => {
    const s = state.current;
    const at = toWorld(from);
    const { sx, sy } = toWorld(to);
    s.follow = undefined;
    s.hands++;
    s.moved = true;
    const k = Math.min(Math.max(s.view.k * by, MIN_ZOOM), MAX_ZOOM);
    s.view = { x: sx - s.size.w / 2 - at.x * k, y: sy - s.size.h / 2 - at.y * k, k };
    wake();
  };
  // Two fingers on a touchpad come as a wheel with Ctrl, in small steps.
  useWheel(canvas, (e) => zoomAt(e, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))));

  /** Ends a drag as if it had not been. */
  const giveUp = () => {
    const s = state.current;
    if (s.drag?.kind === "node") {
      const n = s.sim.get(s.drag.key);
      if (n) Object.assign(n, s.drag.from, { fixed: s.props.places.has(n.key) });
    }
    s.drag = undefined;
    s.sim.drop(true);
    showTip(undefined);
    showBin(undefined);
    wake();
  };
  // Escape lets go of what is being dragged. Before the screen hears it: that lets go of the selection.
  const cancel = useRef(giveUp);
  cancel.current = giveUp;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { drag } = state.current;
      if (e.key !== "Escape" || (drag?.kind !== "node" && drag?.kind !== "link")) return;
      e.preventDefault();
      cancel.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  /** The two fingers that are down: how far apart, and the point between them. */
  const fingers = () => {
    const [a, b] = [...state.current.touches.values()];
    if (!a || !b) return undefined;
    return {
      d: Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1),
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
    };
  };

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
          s.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const two = fingers();
          if (two) {
            giveUp();
            s.drag = { kind: "pinch", ...two };
            return;
          }
          const go = tagAt(at.sx, at.sy);
          if (go) s.drag = { kind: "pan", x: e.clientX, y: e.clientY, moved: 0, go };
          else if (handle) {
            const takes = s.props.nodes
              .map((n) => n.key)
              .filter((to) => s.props.refuses(handle, to) === undefined);
            s.drag = { kind: "link", key: handle, x: at.x, y: at.y, takes: new Set(takes) };
            s.props.onDraw();
          } else if (key) {
            const n = s.sim.get(key);
            if (n) n.fixed = true;
            s.sim.hold(key);
            s.drag = { kind: "node", key, moved: 0, from: { x: n?.x ?? at.x, y: n?.y ?? at.y } };
          } else {
            const name = nameAt(at.x, at.y);
            s.drag = { kind: "pan", x: e.clientX, y: e.clientY, moved: 0, key: name };
          }
          wake();
        }}
        onPointerMove={(e) => {
          const s = state.current;
          if (s.touches.has(e.pointerId))
            s.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (s.drag?.kind === "pinch") {
            const now = fingers();
            if (!now) return;
            const { d, x, y } = s.drag;
            zoomAt({ clientX: x, clientY: y }, now.d / d, { clientX: now.x, clientY: now.y });
            s.drag = { kind: "pinch", ...now };
            return;
          }
          const at = toWorld(e);
          if (s.drag?.kind === "node") {
            const n = s.sim.get(s.drag.key);
            if (n) {
              s.drag.moved += Math.hypot(n.x - at.x, n.y - at.y) * s.view.k;
              n.x = at.x;
              n.y = at.y;
              if (s.drag.moved > 3) {
                s.sim.makeRoom(s.drag.key, calm());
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
              s.follow = undefined;
              s.hands++;
              s.moved = true;
            }
            s.drag.x = e.clientX;
            s.drag.y = e.clientY;
            wake();
            return;
          }
          const go = tagAt(at.sx, at.sy);
          const handle = go ? undefined : handleAt(at.x, at.y);
          const key = go ? s.hover : (handle ?? hit(at.x, at.y));
          const read = key || go ? undefined : nameAt(at.x, at.y);
          if (canvas.current)
            canvas.current.style.cursor = handle
              ? "crosshair"
              : key || read || go
                ? "pointer"
                : "grab";
          if (key !== s.hover || read !== s.read) {
            s.hover = key;
            s.read = read;
            wake();
          }
          const st = key || read || go ? undefined : strandAt(at.x, at.y);
          showTip(st, at.sx, at.sy);
          if (handle && tip.current)
            sayTip(
              tip.current,
              "Drag to an agent",
              "It is asked to take work from here",
              at.sx,
              at.sy,
            );
          if (st?.key !== s.link) {
            s.link = st?.key;
            wake();
          }
        }}
        onPointerUp={(e) => {
          const s = state.current;
          s.touches.delete(e.pointerId);
          const drag = s.drag;
          s.drag = undefined;
          s.sim.drop(drag?.kind === "node" && drag.bin === true);
          if (drag?.kind === "node") {
            const n = s.sim.get(drag.key);
            showBin(undefined);
            if (drag.bin) {
              // Back to where it was: the dialog may be closed again.
              if (n) Object.assign(n, drag.from, { fixed: s.props.places.has(drag.key) });
              s.props.onDelete(drag.key as GKey);
            } else if (drag.moved > 3) {
              s.moved = true;
              s.follow = undefined;
              if (n) s.props.onMove(drag.key as GKey, { x: Math.round(n.x), y: Math.round(n.y) });
            } else {
              if (n) n.fixed = s.props.places.has(drag.key);
              s.props.onSelect(drag.key as GKey);
            }
          } else if (drag?.kind === "link") {
            showTip(undefined);
            if (drag.to) s.props.onConnect(drag.key, drag.to);
          } else if (drag?.kind === "pan" && drag.moved <= 3) {
            if (drag.go) s.props.onGo(drag.go);
            else s.props.onSelect(drag.key);
          }
          wake();
        }}
        onPointerCancel={(e) => {
          state.current.touches.delete(e.pointerId);
          giveUp();
        }}
        onPointerLeave={() => {
          const s = state.current;
          showTip(undefined);
          if ((s.hover || s.read || s.link) && !s.drag) {
            s.hover = undefined;
            s.read = undefined;
            s.link = undefined;
            wake();
          }
        }}
        onDoubleClick={(e) => {
          const s = state.current;
          const at = toWorld(e);
          if (tagAt(at.sx, at.sy)) return;
          const key = hit(at.x, at.y) ?? nameAt(at.x, at.y);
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

/** What the graph looked like before a group was opened. */
interface Opened {
  key: GKey;
  at: Map<string, Point>;
  /** Its `x` is from the left edge: the details may open or close meanwhile. */
  view: { x: number; y: number; k: number };
  moved: boolean;
  hands: number;
}

/** Which opening a closing group undoes: its own, when only groups inside it were opened since. */
function undone(opened: readonly Opened[], key: GKey | undefined): number {
  const at = opened.findLastIndex((o) => o.key === key);
  return opened.slice(at + 1).every((o) => o.key.startsWith(`${key}/`)) ? at : -1;
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
const cross = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

type Shown = {
  sim: Simulation;
  view: { x: number; y: number; k: number };
  areas: readonly Area[];
  props: Props;
  crowds: { rest: readonly ShownLink[] };
};

// ---------- tags at the edge of the screen ----------

/** Names an end of a link that is not on the screen. The last of too many has no `key`. */
export interface Tag extends Point {
  key?: GKey;
  text: string;
  side: "left" | "right" | "top" | "bottom";
  relation: Relation;
  wide: number;
}
const TAG_H = 24;

/** Puts the tags of one side beside each other between two ends of it, near where each belongs. */
export function lineUp(tags: readonly Tag[], from: number, to: number): Tag[] {
  const [first] = tags;
  if (!first) return [];
  const axis = first.side === "left" || first.side === "right" ? "y" : "x";
  const long = (t: Tag) => (axis === "y" ? TAG_H : t.wide) + 4;
  const room = Math.min(to - from, axis === "y" ? (TAG_H + 4) * 8 : Number.POSITIVE_INFINITY);
  const kept: Tag[] = [];
  let used = 0;
  for (const t of tags) {
    if (used + long(t) > room - (kept.length + 1 < tags.length ? 80 : 0)) break;
    kept.push(t);
    used += long(t);
  }
  kept.sort((a, b) => a[axis] - b[axis]);
  if (kept.length < tags.length) {
    const { side, relation, x, y } = kept.at(-1) ?? first;
    const text = `${tags.length - kept.length} more`;
    kept.push({ text, side, relation, x, y, wide: 58 });
  }
  // Each as near to its place as the ones before it allow; then back from the far end.
  const out = kept.map((t) => ({ ...t, [axis]: t[axis] - long(t) / 2 }));
  let least = from;
  for (const t of out) {
    t[axis] = Math.max(t[axis], least);
    least = t[axis] + long(t);
  }
  let most = to;
  for (const t of out.reverse()) {
    t[axis] = Math.min(t[axis], most - long(t));
    most = t[axis];
  }
  return out;
}

// ---------- links ----------

interface DrawnStrand {
  key: string;
  link: ShownLink;
  relation: Relation;
  strand: Strand;
  /** Start, control point and end of the curve, at the rims of the nodes; `d` is a second control point. */
  a: Point;
  c: Point;
  d?: Point;
  b: Point;
}

/** An end of a link: a node, or the area of an open group. */
type End = Point & { r: number; hw?: number; outline?: readonly Point[] };

/** This many links between two open groups go together through the space between their areas. */
const TOGETHER = 3;

/**
 * The way between the areas of two open groups that share many links: they leave the one
 * and enter the other at one place, like the wires of a cable. `undefined` for the rest.
 */
function cables(s: Shown): (from: GKey, to: GKey) => [Point, Point] | undefined {
  if (s.areas.length < 2) return () => undefined;
  const areas = new Map(s.areas.map((a) => [a.key, a]));
  const home = new Map(s.props.nodes.map((n) => [n.key, [n.cluster, ...(n.outer ?? [])]]));
  /** The areas around an end, outermost first. */
  const around = (key: GKey): Area[] =>
    home.has(key)
      ? (home.get(key) ?? []).flatMap((g) => (g && areas.get(g)) ?? []).reverse()
      : s.areas.filter((a) => key === a.key || key.startsWith(`${a.key}/`));
  const known = new Map<GKey, Area[]>();
  const ends = (key: GKey) => {
    const list = known.get(key) ?? around(key);
    known.set(key, list);
    return list;
  };
  /** The two areas that a link goes between, inside the innermost one around both. */
  const between = (from: GKey, to: GKey): [Area, Area] | undefined => {
    const [a, b] = [ends(from), ends(to)];
    let i = 0;
    while (a[i] && a[i] === b[i]) i++;
    const [x, y] = [a[i], b[i]];
    return x && y ? [x, y] : undefined;
  };
  // Counted over what is drawn at rest: a cable does not come and go with the pointer.
  const counts = new Map<string, number>();
  const id = (x: Area, y: Area) => [x.key, y.key].sort().join("\u0000");
  for (const l of s.crowds.rest) {
    const pair = between(l.from, l.to);
    if (pair) counts.set(id(...pair), (counts.get(id(...pair)) ?? 0) + 1);
  }
  const middle = (a: Area) => ({ x: (a.left + a.right) / 2, y: (a.top + a.bottom) / 2 });
  return (from, to) => {
    const pair = between(from, to);
    if (!pair || (counts.get(id(...pair)) ?? 0) < TOGETHER) return undefined;
    const [x, y] = [middle(pair[0]), middle(pair[1])];
    if (within(pair[0].outline, y.x, y.y) || within(pair[1].outline, x.x, x.y)) return undefined;
    return [edgeOf(pair[0].outline, x, y), edgeOf(pair[1].outline, y, x)];
  };
}

/** The lists of the open groups, with the names in them: only a line of their own goes in. */
function listsOf(s: Shown): (Box & { key: GKey })[] {
  const out = new Map<string, Box & { key: GKey }>();
  for (const n of s.sim.nodes) {
    // A row that somebody took out of its list does not make it bigger.
    if (n.row === undefined || n.fixed || !n.cluster) continue;
    const b = out.get(n.cluster);
    const own = {
      x0: n.x - n.r - 6,
      x1: n.x + n.row,
      y0: n.y - ROW_H / 2,
      y1: n.y + ROW_H / 2,
    };
    if (!b) out.set(n.cluster, { key: n.cluster as GKey, ...own });
    else {
      b.x0 = Math.min(b.x0, own.x0);
      b.x1 = Math.max(b.x1, own.x1);
      b.y0 = Math.min(b.y0, own.y0);
      b.y1 = Math.max(b.y1, own.y1);
    }
  }
  return [...out.values()];
}

const inBox = (b: Box, p: Point) => p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1;

/** Whether a straight line from one point to another touches a box. */
function touches(q: Box, a: Point, b: Point): boolean {
  let [from, to] = [0, 1];
  for (const [at, way, low, high] of [
    [a.x, b.x - a.x, q.x0, q.x1],
    [a.y, b.y - a.y, q.y0, q.y1],
  ] as const) {
    if (Math.abs(way) < 1e-9) {
      if (at <= low || at >= high) return false;
      continue;
    }
    const [s, t] = [(low - at) / way, (high - at) / way];
    from = Math.max(from, Math.min(s, t));
    to = Math.min(to, Math.max(s, t));
  }
  return from < to;
}

/** Points of a line that are looked at for what it crosses. */
const STEPS = Array.from({ length: 23 }, (_, i) => (i + 1) / 24);

type Curve = { a: Point; c: Point; d: Point; b: Point };

/** The curve from `a` to `b` through one point, or through two in this order. */
function through(a: Point, b: Point, p: Point, q: Point = p): Curve {
  const at = (axis: "x" | "y") => {
    const [s, e, u, v] = [a[axis], b[axis], p[axis], q[axis]];
    // Through one point it is there half way, through two at a third and two thirds.
    if (p === q) {
      const mid = 2 * u - (s + e) / 2;
      return [s + (mid - s) / 1.5, e + (mid - e) / 1.5] as const;
    }
    return [(-5 * s + 18 * u - 9 * v + 2 * e) / 6, (2 * s - 9 * u + 18 * v - 5 * e) / 6] as const;
  };
  const [x, y] = [at("x"), at("y")];
  return { a, c: { x: x[0], y: y[0] }, d: { x: x[1], y: y[1] }, b };
}

/**
 * The curve led past the corners of the boxes that it crosses: the shortest way that is clear
 * of all of them and runs into few nodes. As it was, when it crosses none or there is no way.
 */
export function around(
  way: Curve,
  boxes: readonly Box[],
  nodes: readonly (Point & { r: number })[],
): Curve {
  const pointsOf = (w: Curve) => [w.a, ...STEPS.map((t) => along(w, t)), w.b];
  const crossed = (points: readonly Point[]) =>
    boxes.filter((q) => points.some((p, i) => i > 0 && touches(q, points[i - 1] as Point, p)));
  const { a, b } = way;
  const met = crossed(pointsOf(way));
  if (met.length === 0) return way;
  // Several in the way are gone around as one.
  const all = {
    x0: Math.min(...met.map((q) => q.x0)),
    x1: Math.max(...met.map((q) => q.x1)),
    y0: Math.min(...met.map((q) => q.y0)),
    y1: Math.max(...met.map((q) => q.y1)),
  };
  let best: { way: Curve; cost: number } | undefined;
  for (const pad of [10, 40, 90, 160]) {
    const [x0, x1, y0, y1] = [all.x0 - pad, all.x1 + pad, all.y0 - pad, all.y1 + pad];
    const corners = [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ] as const;
    const ways = corners.flatMap((p, i) => {
      const next = corners[(i + 1) % 4] as Point;
      return [through(a, b, p), through(a, b, p, next), through(a, b, next, p)];
    });
    for (const one of ways) {
      const points = pointsOf(one);
      if (crossed(points).length > 0) continue;
      const long = points.reduce((sum, p, i) => {
        const before = points[i - 1];
        return before ? sum + Math.hypot(p.x - before.x, p.y - before.y) : 0;
      }, 0);
      const hits = nodes.filter((n) =>
        points.some((p) => Math.hypot(p.x - n.x, p.y - n.y) < n.r + 4),
      ).length;
      const cost = long + hits * DETOUR;
      if (!best || cost < best.cost) best = { way: one, cost };
    }
  }
  return best?.way ?? way;
}

/** How much longer a way may be to run into one node less. */
const DETOUR = 90;

/** Every strand as a curve; the strands of one pair bend apart, and none crosses the names of a list. */
export function strandsOf(s: Shown, links: readonly ShownLink[]): DrawnStrand[] {
  const gap = 4 / s.view.k;
  const few = links.length * s.sim.nodes.length <= 8000;
  const areas = new Map(
    s.areas.map((a): [GKey, End] => [
      a.key,
      { x: (a.left + a.right) / 2, y: (a.top + a.bottom) / 2, r: 0, outline: a.outline },
    ]),
  );
  const endOf = (key: GKey): End | undefined => s.sim.get(key) ?? areas.get(key);
  const cable = cables(s);
  const lists = listsOf(s);
  const loose = lists.length > 0 ? s.sim.nodes.filter((n) => n.row === undefined) : [];
  return RELATIONS.flatMap((relation) =>
    links.flatMap((link): DrawnStrand[] => {
      const strand = link.strands[relation];
      const from = endOf(link.from);
      const to = endOf(link.to);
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
      const way = cable(link.from, link.to);
      let into: Point | undefined;
      if (way) {
        // Beside each other by relation, also those that go the other way.
        const [p, q] = way;
        const long = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        const turn = link.from < link.to ? 1 : -1;
        const aside = ((RELATIONS.indexOf(relation) - 2) * 7 * turn) / Math.max(s.view.k, 0.5);
        const [ax, ay] = [(-(q.y - p.y) / long) * aside, ((q.x - p.x) / long) * aside];
        c = { x: p.x + ax, y: p.y + ay };
        into = { x: q.x + ax, y: q.y + ay };
      } else if (few && rank === 0 && !from.outline && !to.outline) {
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
      const [start, stop] = [
        from.outline ? edgeOf(from.outline, from, c) : from,
        to.outline ? edgeOf(to.outline, to, into ?? c) : to,
      ];
      const others = lists.filter(
        (l) => l.key !== link.from && l.key !== link.to && !inBox(l, start) && !inBox(l, stop),
      );
      if (others.length > 0) {
        const third = (p: Point) => ({ x: p.x + (c.x - p.x) / 1.5, y: p.y + (c.y - p.y) / 1.5 });
        const way = into
          ? { a: start, c, d: into, b: stop }
          : { a: start, c: third(start), d: third(stop), b: stop };
        const free = around(
          way,
          others,
          loose.filter((n) => n !== from && n !== to),
        );
        if (free !== way) {
          c = free.c;
          into = free.d;
        }
      }
      const rim = (n: End, space: number, end: boolean) => {
        const via = (end && into) || c;
        if (n.outline) return edgeOf(n.outline, n, via);
        const l = Math.hypot(via.x - n.x, via.y - n.y) || 1;
        const ux = (via.x - n.x) / l;
        const uy = (via.y - n.y) / l;
        // The head of a link from below stands under the label, not behind it.
        const under =
          end && uy > 0.6
            ? Math.min(
                (n.r + Math.min(LABEL_H, 20 / s.view.k)) / uy,
                Math.min((n.hw ?? 0) + 6, ((n.hw ?? 0) + 6) / s.view.k) /
                  Math.max(Math.abs(ux), 0.01),
              )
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
          ...(into ? { d: into } : {}),
          b: rim(to, gap, true),
        },
      ];
    }),
  );
}

/** Where the way from a point inside a convex outline to one outside crosses it. */
export function edgeOf(outline: readonly Point[], from: Point, to: Point): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length] as Point;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const det = dx * ey - dy * ex;
    if (Math.abs(det) < 1e-9) continue;
    const t = ((a.x - from.x) * ey - (a.y - from.y) * ex) / det;
    const u = ((a.x - from.x) * dy - (a.y - from.y) * dx) / det;
    if (t >= 0 && u >= 0 && u <= 1) return { x: from.x + dx * t, y: from.y + dy * t };
  }
  return from;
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
  if (relation === "set") return Math.min(1.7 + Math.log10(strand.count) * 0.3, 2.3);
  return Math.min(1.2 + Math.log10(strand.count) * 0.3, 1.8);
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
      if (n.row !== undefined)
        return [
          { x: n.x, y: n.y, r: n.r + 4 },
          { x: n.x + n.row - 10, y: n.y, r: 10 },
        ];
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

/** Whether some node is on the screen. */
function inSight(s: Shown & { size: { w: number; h: number } }): boolean {
  const { x, y, k } = s.view;
  return s.sim.nodes.some(
    (n) => Math.abs(n.x * k + x) < s.size.w / 2 && Math.abs(n.y * k + y) < s.size.h / 2,
  );
}

/** What the view goes to: the whole graph, some of its nodes, or a view. */
type Follow =
  "all" | { keys: readonly GKey[]; at?: Point } | { view: { x: number; y: number; k: number } };

/** How much of the right side of the graph the details lie over; they do on a middle width. */
function covered(el: HTMLElement | null): number {
  const details = el?.closest(".dz-gbody")?.querySelector(".dz-sdetails");
  if (!el || !details) return 0;
  const [r, d] = [el.getBoundingClientRect(), details.getBoundingClientRect()];
  return d.left < r.right && d.left > r.left && d.top < r.bottom ? r.right - d.left : 0;
}

/** Room around the nodes in view, in pixels of the screen: their rims, labels and the area's name. */
const ROOM = 48;

/**
 * Moves the view a step towards what it follows; false when it is there.
 * What was opened stays where it was on the screen, as far as all of it can
 * be seen there; the zoom changes only when it does not fit, and never in.
 */
function steer(
  s: Shown & {
    size: { w: number; h: number };
    cover: number;
    follow: Follow | undefined;
  },
): boolean {
  const { view, follow, cover } = s;
  const size = { w: s.size.w - cover, h: s.size.h };
  if (!follow) return false;
  const pace = calm() ? 1 : 0.16;
  if (follow === "all" || "view" in follow) {
    const to = follow === "all" ? fitted(s) : follow.view;
    if (!to) return false;
    const far =
      Math.hypot(to.x - view.x, to.y - view.y) > 0.5 || Math.abs(to.k / view.k - 1) > 1e-3;
    view.x += (to.x - view.x) * pace;
    view.y += (to.y - view.y) * pace;
    view.k += (to.k - view.k) * pace;
    return far && pace < 1;
  }
  const nodes = follow.keys.map((key) => s.sim.get(key)).filter(Boolean) as SimNode[];
  if (nodes.length === 0) return false;
  // The name of a single one may reach past the room there is around it.
  const half = (n: SimNode) =>
    nodes.length > 1 ? n.r : Math.max(n.r, ((n.hw ?? 0) + 12 - ROOM) / view.k);
  const x0 = Math.min(...nodes.map((n) => n.x - half(n)));
  const x1 = Math.max(...nodes.map((n) => n.x + (n.row ?? half(n))));
  const y0 = Math.min(...nodes.map((n) => n.y - n.r));
  const y1 = Math.max(...nodes.map((n) => n.y + n.r));
  const c = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  const now = { x: view.x + c.x * view.k, y: view.y + c.y * view.k };
  follow.at ??= now;
  const fit = Math.min(
    (size.w - ROOM * 2) / Math.max(x1 - x0, 1),
    (size.h - ROOM * 2) / Math.max(y1 - y0, 1),
  );
  const k = Math.min(view.k, Math.max(fit, MIN_ZOOM));
  const inside = (at: number, half: number, room: number) =>
    Math.min(Math.max(at, -Math.max(room - half, 0)), Math.max(room - half, 0));
  const to = {
    x: inside(follow.at.x + cover / 2, ((x1 - x0) / 2) * k, size.w / 2 - ROOM) - cover / 2,
    y: inside(follow.at.y, ((y1 - y0) / 2) * k, size.h / 2 - ROOM),
  };
  const far = Math.hypot(to.x - now.x, to.y - now.y) > 0.5 || Math.abs(k / view.k - 1) > 1e-3;
  view.k += (k - view.k) * pace;
  view.x = now.x + (to.x - now.x) * pace - c.x * view.k;
  view.y = now.y + (to.y - now.y) * pace - c.y * view.k;
  return far && pace < 1;
}

/** Pan and zoom so every node is in view. */
function fitView(s: Shown & { size: { w: number; h: number }; cover: number }) {
  const to = fitted(s);
  if (to) s.view = to;
}

/** The view that shows every node with its label, and the areas with their names. */
function fitted(s: Shown & { size: { w: number; h: number }; cover: number }) {
  const boxes = [
    ...s.sim.nodes.map((n) => {
      const half = Math.max(n.r, n.hw ?? 0);
      return { x0: n.x - half, x1: n.x + (n.row ?? half), y0: n.y - n.r, y1: n.y + n.r + LABEL_H };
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
    (s.size.w - s.cover - pad * 2) / Math.max(maxX - minX, 1),
    (s.size.h - pad * 2) / Math.max(maxY - minY, 1),
    1.4,
  );
  const k = Math.max(fit, MIN_ZOOM);
  return { x: -((minX + maxX) / 2) * k - s.cover / 2, y: -((minY + maxY) / 2) * k, k };
}

// ---------- labels ----------

const labelFont = (n: DrawNode, px: number, family: string) =>
  `${n.group || n.main ? "600 " : ""}${(n.group ? 13 : 12) * px}px ${family}`;

/** Letters of a name on the graph; a longer one is cut in the middle. */
const NAME_MAX = 28;

/** The radius by which all rows change from dots to icons together. */
const ROW_R = 12;

/** Where the name of a row starts, from the middle of its circle. */
const NAME_X = 22;

/** About how wide the label of a node is at zoom 1. */
const labelWidth = (n: DrawNode) =>
  Math.min(n.label.length, NAME_MAX) * (n.group || n.main ? 7 : 6.1);
