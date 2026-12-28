/**
 * A small force layout for the graph (the Obsidian look): nodes repel each
 * other, links pull like springs, siblings of one group gather around their
 * centre, everything drifts gently to the origin, and nodes never overlap.
 * The forces act within a group; to the outside a group is one body, so its
 * size depends on what is in it and not on how much is open elsewhere.
 * The rows of a big group stand in a list, in columns, and move as one.
 * Positions live in a map that outlives the shown set, so expanding or
 * collapsing a group moves only what changed. Deterministic: start
 * positions come from a hash of the key. Pure; no DOM.
 */

export interface SimNode {
  key: string;
  /** Group the node belongs to among the shown ones; siblings gather. */
  cluster?: string;
  /** The groups around that one, nearest first; they hold together more loosely. */
  outer?: string[];
  r: number;
  /** Half the width of the label under the node: labels keep apart too. */
  hw?: number;
  /** Height of that label, when it has more than one line. */
  lh?: number;
  /**
   * A row in the list of a group with many nodes: how far its cell reaches to the right of the
   * circle, with the name in it.
   */
  row?: number;
  /** The line of the list that the row stands on, set by the layout. */
  line?: number;
  /** It appears with this `set`: nobody has seen it anywhere yet. */
  fresh?: boolean;
  /** Radius of what stands around the circle; others keep out of it. */
  halo?: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Held by the pointer: does not move. */
  fixed?: boolean;
}

export interface SimLink {
  source: string;
  target: string;
  /** 0..1: how hard the spring pulls. */
  strength: number;
}

/** Height of the label under a node. */
export const LABEL_H = 20;

/** Height of a line in the list of a big group. */
export const ROW_H = 32;

/** Below this the layout is at rest. */
const REST = 0.004;

/** How hard at most what gave way is drawn back to its place. */
const BACK = 12;

interface At {
  x: number;
  y: number;
}

/** A number in [0, 1) from a string, the same every time. */
export function hash01(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/** A start position near `around`, spread by the key. */
export function seed(key: string, around: { x: number; y: number }, spread: number) {
  const angle = hash01(key) * Math.PI * 2;
  const dist = spread * (0.35 + 0.65 * hash01(`${key}#r`));
  return { x: around.x + Math.cos(angle) * dist, y: around.y + Math.sin(angle) * dist };
}

/**
 * A start position in the order of a sunflower: the `i`th of many around one
 * point. A big group that opens this way is nearly at rest from the start.
 */
export function sunflower(i: number, around: { x: number; y: number }, gap: number) {
  const angle = i * Math.PI * (3 - Math.sqrt(5));
  const dist = gap * Math.sqrt(i + 0.5);
  return { x: around.x + Math.cos(angle) * dist, y: around.y + Math.sin(angle) * dist };
}

/** A node, or a group with everything in it: the forces between groups move it as a whole. */
interface Body {
  key: string;
  node?: SimNode;
  parent?: Body;
  children: Body[];
  nodes: SimNode[];
  /** The rows of a big group: they stand in columns around the middle of the body. */
  list?: List;
  /** The lists in it, itself too. */
  lists: Body[];
  /** The circle around it. */
  x: number;
  y: number;
  r: number;
  /** Somebody put a node of it somewhere: it gathers there and gives way to nothing. */
  pinned: boolean;
  /** Where its parts gather. */
  home: At;
  /** While only some nodes look for their place: all of it does, or a part of it does. */
  free: boolean;
  grows: boolean;
}

interface List {
  columns: number;
  /** Lines in a column. */
  lines: number;
  /** Width of a column. */
  width: number;
  /** The cell of every row that nobody took out of the list. */
  cells: Map<SimNode, number>;
}

const bodyOf = (key = "", parent?: Body, node?: SimNode): Body => ({
  key,
  ...(node ? { node } : {}),
  ...(parent ? { parent } : {}),
  children: [],
  nodes: node ? [node] : [],
  lists: [],
  x: 0,
  y: 0,
  r: 0,
  pinned: false,
  home: { x: 0, y: 0 },
  free: true,
  grows: false,
});

/** A list wider than high, as the canvas is, down the first column and on in the next. */
function listOf(rows: readonly SimNode[]): List {
  const width = Math.max(...rows.map((n) => n.row ?? 0)) + ROW_H;
  const columns = Math.max(1, Math.round(Math.sqrt((rows.length * ROW_H * 1.5) / width)));
  return { columns, lines: Math.ceil(rows.length / columns), width, cells: new Map() };
}

/** Where the circle in a cell stands, from the middle of the list. */
const cellAt = ({ columns, lines, width }: List, cell: number): At => ({
  x: (Math.floor(cell / lines) - columns / 2) * width + ROW_H / 2,
  y: ((cell % lines) - (lines - 1) / 2) * ROW_H,
});

const centreOf = (all: readonly At[]): At => ({
  x: all.reduce((sum, n) => sum + n.x, 0) / all.length,
  y: all.reduce((sum, n) => sum + n.y, 0) / all.length,
});

/** How far apart the middles of two nodes must be. */
function clearance(a: SimNode, b: SimNode): number {
  // Out of a halo a node keeps with half its label too.
  const room = (n: SimNode, other: SimNode) =>
    n.halo ?? (other.halo === undefined ? n.r : Math.max(n.r, (n.hw ?? 0) * 0.6));
  return room(a, b) + room(b, a) + 12;
}
/** By how much two nodes and their labels overlap across, and down. */
const overlapX = (a: SimNode, b: SimNode, dx: number) =>
  Math.max(a.r, a.hw ?? 0) + Math.max(b.r, b.hw ?? 0) + 8 - Math.abs(dx);
const overlapY = (a: SimNode, b: SimNode, dy: number) =>
  a.r + b.r + ((dy > 0 ? a : b).lh ?? LABEL_H) + 6 - Math.abs(dy);

/** The way by which `b` gets off `a`, when it lies on it. */
function wayOff(a: SimNode, b: SimNode, dx: number, dy: number): At | undefined {
  if (a.hw && b.hw) {
    const x = overlapX(a, b, dx);
    const y = overlapY(a, b, dy);
    if (x > 0 && y > 0) return x < y ? { x: dx < 0 ? -x : x, y: 0 } : { x: 0, y: dy < 0 ? -y : y };
  }
  const d = Math.hypot(dx, dy) || 1e-3;
  const over = clearance(a, b) - d;
  return over > 0 ? { x: (dx / d) * over, y: (dy / d) * over } : undefined;
}

/** A row that stands in its list. */
const listed = (n: SimNode) => n.row !== undefined && !n.fixed;

export class Simulation {
  nodes: SimNode[] = [];
  links: SimLink[] = [];
  alpha = 1;
  /** Width by height of the area to fill. */
  aspect = 1;
  /** The node in the hand: its group does not run after it. */
  private held: string | undefined;
  /** Where the others were when it was taken. */
  private rest: Map<SimNode, At> | undefined;
  /** Nodes on their way out of the way of one that somebody moves, and back. */
  private aside = new Map<SimNode, At>();
  private byKey = new Map<string, SimNode>();
  private root = bodyOf();
  /** The nodes that look for their place; the others only give way. Without it, all of them. */
  private loose: ReadonlySet<string> | undefined;
  /** Where the others were: they go no farther than they have to. */
  private anchors = new Map<string, At>();
  /** Where the circles of the groups stood that are opening: they gather around that. */
  private seats = new Map<string, At>();
  /** What is in them. */
  private seated = new Set<SimNode>();
  /** Every group, the outer ones before the ones inside. */
  private groups: Body[] = [];
  /** Links between two nodes of one group. */
  private near: { a: SimNode; b: SimNode; strength: number; share: number }[] = [];
  /** One spring for all links between two groups, or a group and a node beside it. */
  private far: { a: Body; b: Body; strength: number }[] = [];
  /** What a node is linked to outside its group. */
  private abroad = new Map<SimNode, SimNode[]>();
  /** Where the groups gather in which somebody put a node somewhere. */
  private homes = new Map<string, At>();
  /** The middles of the lists. */
  private middles = new Map<string, At>();

  set(nodes: SimNode[], links: SimLink[]) {
    this.nodes = nodes;
    this.byKey = new Map(nodes.map((n) => [n.key, n]));
    this.links = links.filter((l) => this.byKey.has(l.source) && this.byKey.has(l.target));
    this.aside.clear();
    this.rest = undefined;
    this.nest();
    this.measure();
    for (const n of nodes) n.fresh = false;
  }

  /** Sorts the nodes into their groups, and the links into those within and between groups. */
  private nest() {
    this.root = bodyOf();
    this.groups = [];
    const groups = new Map<string, Body>();
    const own = new Map<SimNode, Body>();
    for (const n of this.nodes) {
      let at = this.root;
      const path = n.cluster ? [n.cluster, ...(n.outer ?? [])].reverse() : [];
      if (n.row !== undefined) path.push(`${n.cluster}\u0000list`);
      for (const key of path) {
        let g = groups.get(key);
        if (!g) {
          g = bodyOf(key, at);
          groups.set(key, g);
          at.children.push(g);
          this.groups.push(g);
        }
        g.nodes.push(n);
        at = g;
      }
      const body = bodyOf(n.key, at, n);
      at.children.push(body);
      own.set(n, body);
    }
    for (const g of this.groups) {
      if (g.nodes[0]?.row === undefined || !g.children[0]?.node) continue;
      g.list = listOf(g.nodes);
      for (let up: Body | undefined = g; up; up = up.parent) up.lists.push(g);
      const known = this.middles.get(g.key);
      if (known) {
        Object.assign(g, known);
        continue;
      }
      // Around where its rows are now.
      const list = g.list;
      const loose = g.nodes.flatMap((n, i) => {
        const cell = cellAt(list, i);
        return listed(n) ? [n.fresh ? n : { x: n.x - cell.x, y: n.y - cell.y }] : [];
      });
      Object.assign(g, centreOf(loose.length > 0 ? loose : g.nodes));
    }
    this.mark();
    for (const kept of [this.homes, this.middles])
      for (const key of kept.keys()) if (!groups.has(key)) kept.delete(key);
    const upFrom = (b: Body): Body[] => (b.parent ? [b, ...upFrom(b.parent)] : [b]);
    const degree = new Map<unknown, number>();
    const count = (key: unknown) => degree.set(key, (degree.get(key) ?? 0) + 1);
    const near: { a: SimNode; b: SimNode; strength: number }[] = [];
    const far = new Map<Body, Set<Body>>();
    this.abroad = new Map();
    for (const l of this.links) {
      const a = this.byKey.get(l.source) as SimNode;
      const b = this.byKey.get(l.target) as SimNode;
      if (a === b) continue;
      const [pa, pb] = [own.get(a)?.parent, own.get(b)?.parent];
      if (pa === pb) {
        // The rows of a list stand where they stand.
        if (pa?.list) continue;
        near.push({ a, b, strength: l.strength });
        count(a);
        count(b);
        continue;
      }
      for (const [n, other] of [
        [a, b],
        [b, a],
      ] as const) {
        if (n.row !== undefined) continue;
        const list = this.abroad.get(n);
        if (list) list.push(other);
        else this.abroad.set(n, [other]);
      }
      // The two parts of the innermost group around both.
      const over = upFrom(own.get(a) as Body);
      const under = upFrom(own.get(b) as Body);
      while (over.at(-2) === under.at(-2)) {
        over.pop();
        under.pop();
      }
      const [x, y] = [over.at(-2) as Body, under.at(-2) as Body];
      if (far.get(x)?.has(y) || far.get(y)?.has(x)) continue;
      far.set(x, (far.get(x) ?? new Set()).add(y));
      count(x);
      count(y);
    }
    this.near = near.map((l) => {
      const [da, db] = [degree.get(l.a) ?? 1, degree.get(l.b) ?? 1];
      // In a group a hub gives way less than what hangs on it: a hundred
      // springs that all move it would fling it around.
      return { ...l, share: l.a.cluster ? db / (da + db) : 0.5 };
    });
    this.far = [...far].flatMap(([a, list]) =>
      [...list].map((b) => ({
        a,
        b,
        // Across vendors a link hardly pulls, so that they stay apart.
        strength:
          (a.parent === this.root ? 0.06 : 0.3) /
          Math.min(degree.get(a) as number, degree.get(b) as number),
      })),
    );
  }

  get(key: string): SimNode | undefined {
    return this.byKey.get(key);
  }

  private mark(b = this.root) {
    for (const c of b.children) this.mark(c);
    const { loose } = this;
    const { node, children } = b;
    b.free = !loose || (node ? loose.has(node.key) : children.every((c) => c.free));
    b.grows = !!loose && (node ? loose.has(node.key) : children.some((c) => c.grows));
  }

  /**
   * Wakes the layout up after a change; `alpha` 1 is a full restart. With `loose` only these
   * nodes look for their place. The others stay, or move off what grows over them.
   */
  reheat(alpha = 0.6, loose?: ReadonlySet<string>) {
    // One that is still on its way as a whole goes on.
    const busy = this.alpha > REST;
    if (busy && !this.loose) loose = undefined;
    this.loose = busy && loose ? new Set([...(this.loose ?? []), ...loose]) : loose;
    this.mark();
    if (!busy || !this.loose) {
      this.anchors.clear();
      this.seats.clear();
    }
    for (const g of this.groups)
      if (this.loose && g.free && !g.parent?.free && !this.seats.has(g.key))
        this.seats.set(g.key, { x: g.x, y: g.y });
    this.seated = new Set(
      this.groups.flatMap((g) =>
        this.seats.has(g.key) ? g.nodes.filter((n) => this.moves(n)) : [],
      ),
    );
    if (this.loose)
      for (const n of this.nodes)
        if (!this.loose.has(n.key) && !this.anchors.has(n.key))
          this.anchors.set(n.key, { x: n.x, y: n.y });
    this.alpha = Math.max(this.alpha, alpha);
    this.aside.clear();
    this.rest = undefined;
  }

  get running(): boolean {
    return this.alpha > REST || this.aside.size > 0;
  }

  /** Takes a node into the hand. */
  hold(key: string) {
    this.held = key;
    this.rest = undefined;
  }

  /** Brings nodes back to where they were. */
  goBack(to: ReadonlyMap<string, At>, atOnce = false) {
    this.alpha = 0;
    this.send(
      new Map(
        [...to].flatMap(([key, at]) => {
          const n = this.byKey.get(key);
          return n ? [[n, at] as const] : [];
        }),
      ),
      atOnce,
    );
  }

  /** Lets it go; with `back` what made room for it returns. */
  drop(back = false) {
    if (back && this.rest) this.send(this.rest, false);
    this.held = undefined;
    this.rest = undefined;
  }

  /**
   * Makes room for a node that somebody moved, without the forces: what it
   * lies on moves off it, and what that comes to lie on; nothing else. While
   * the node is in the hand the others return when it has passed. A layout
   * that is still on its way makes room by itself.
   */
  makeRoom(key: string, atOnce = false) {
    const node = this.byKey.get(key);
    if (!node || this.alpha > REST) return;
    const rest =
      this.rest ?? new Map(this.nodes.map((n) => [n, this.aside.get(n) ?? { x: n.x, y: n.y }]));
    if (this.held) this.rest = rest;
    const to = new Map(rest);
    to.set(node, { x: node.x, y: node.y });
    this.measure();
    for (const g of this.root.lists)
      for (const n of g.nodes) if (listed(n)) to.set(n, this.cell(g, n));
    const moved = [node];
    let again = true;
    for (let pass = 0; again && pass < 30; pass++) {
      again = false;
      for (let i = 0; i < moved.length; i++) {
        const a = moved[i] as SimNode;
        const from = to.get(a) as At;
        for (const b of this.nodes) {
          if (b.fixed || b.row !== undefined) continue;
          // Who moved first stays: two of them would push each other for ever.
          const before = moved.indexOf(b);
          if (before >= 0 && before <= i) continue;
          const at = to.get(b) as At;
          const off = wayOff(a, b, at.x - from.x, at.y - from.y);
          if (!off) continue;
          to.set(b, { x: at.x + off.x, y: at.y + off.y });
          if (before < 0) moved.push(b);
          again = true;
        }
      }
    }
    this.send(to, atOnce);
  }

  private send(to: ReadonlyMap<SimNode, At>, atOnce: boolean) {
    this.aside.clear();
    for (const [n, at] of to) {
      if (n.fixed || Math.hypot(n.x - at.x, n.y - at.y) < 0.01) continue;
      if (atOnce) Object.assign(n, at);
      else this.aside.set(n, at);
    }
  }

  /** Where a row belongs. */
  private cell(g: Body, n: SimNode): At {
    const at = cellAt(g.list as List, g.list?.cells.get(n) ?? 0);
    return { x: g.x + at.x, y: g.y + at.y };
  }

  /**
   * Gives every row its cell, in their order. Where somebody put a node onto
   * a cell, its row takes a cell that is left free, so that the others stay.
   */
  private fill(g: Body) {
    const list = g.list as List;
    const pins = this.nodes.filter((n) => n.fixed);
    const covered = (cell: number) => {
      if (pins.length === 0) return false;
      const at = cellAt(list, cell);
      return pins.some((p) => {
        const x = p.x - g.x - at.x;
        const half = Math.max(p.r, p.hw ?? 0);
        // Dropped between two lines a row takes both, or the names would touch.
        const high = p.row === undefined ? p.r : ROW_H / 4;
        return (
          Math.abs(p.y - g.y - at.y) < ROW_H / 2 + high &&
          x - half < list.width - ROW_H &&
          x + (p.row ?? half) > -ROW_H / 2
        );
      });
    };
    const taken = new Set<number>();
    const out: SimNode[] = [];
    list.cells.clear();
    for (const [i, n] of g.nodes.entries()) {
      if (n.fixed) continue;
      if (covered(i)) out.push(n);
      else {
        list.cells.set(n, i);
        taken.add(i);
      }
    }
    let next = 0;
    for (const n of out) {
      while (taken.has(next) || covered(next)) next++;
      list.cells.set(n, next);
      taken.add(next);
    }
    for (const [n, cell] of list.cells) n.line = cell % list.lines;
  }

  /** Takes the circles around the groups, and where each of them gathers. */
  private measure() {
    // The inner ones first.
    for (const g of [this.root, ...this.groups].reverse()) {
      for (const c of g.children) {
        if (!c.node) continue;
        c.x = c.node.x;
        c.y = c.node.y;
        c.r = Math.max(c.node.r, (c.node.hw ?? 0) * 0.7) + 6;
        c.pinned = !!c.node.fixed;
      }
      if (g === this.root) continue;
      // What somebody took out of it does not make it bigger.
      const loose = g.nodes.filter((n) => !n.fixed);
      const own = loose.length > 0 ? loose : g.nodes;
      const [only] = g.children;
      if (g.list) {
        const { columns, lines, width } = g.list;
        g.r = Math.hypot(columns * width, lines * ROW_H) / 2;
      } else if (only?.list && g.children.length === 1) {
        g.x = only.x;
        g.y = only.y;
        g.r = only.r + 22;
      } else {
        Object.assign(g, centreOf(own));
        const reach = (n: SimNode) =>
          Math.max(
            Math.hypot(n.x - g.x, n.y - g.y) + Math.max(n.r, (n.hw ?? 0) * 0.7),
            Math.hypot(n.x + (n.row ?? 0) - g.x, n.y - g.y),
          );
        g.r = Math.max(...own.map(reach)) + 22;
      }
      const pins = g.nodes.filter((n) => n.fixed && n.key !== this.held);
      g.pinned = pins.length > 0;
      g.home = this.seats.get(g.key) ?? { x: g.x, y: g.y };
      if (g.pinned) {
        // A group that was there stays where it was; one that opens goes to what was put.
        const known = this.homes.get(g.key);
        if (known) g.home = known;
        else {
          if (loose.every((n) => n.fresh)) g.home = centreOf(pins);
          this.homes.set(g.key, g.home);
        }
      } else this.homes.delete(g.key);
      if (g.list) this.fill(g);
    }
  }

  /** One step. A layout at rest stays as it is. */
  tick() {
    if (!this.running) return;
    if (this.alpha <= REST && this.aside.size > 0) {
      this.stepAside();
      return;
    }
    const { nodes, root } = this;
    const alpha = this.alpha;
    this.measure();
    const push = (b: Body, x: number, y: number) => {
      // A group that has just opened stays where it was closed.
      if (b.pinned || !b.free || !(b.node || !b.parent || b.parent.free)) return;
      for (const n of b.nodes) {
        n.vx += x;
        n.vy += y;
      }
    };
    // Repulsion between every pair of one group. What is in different groups
    // does not meet: the groups push each other as wholes, so that a big one
    // that opens cannot tear the others apart.
    for (const { children, list } of [root, ...this.groups]) {
      if (list) continue;
      for (let i = 0; i < children.length; i++) {
        const a = children[i] as Body;
        for (let j = i + 1; j < children.length; j++) {
          const b = children[j] as Body;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 1e-6) {
            const [p, q] = [a.nodes[0]?.key ?? "", b.nodes[0]?.key ?? ""];
            dx = (hash01(p + q) - 0.5) * 0.1;
            dy = (hash01(q + p) - 0.5) * 0.1;
            d2 = dx * dx + dy * dy;
          }
          // Bigger ones push harder; the push fades with the square of the distance.
          const both = a.node && b.node;
          const size = both ? (a.node?.r ?? 0) + (b.node?.r ?? 0) : Math.min(a.r + b.r, 120);
          const f = ((-260 - 6 * size) * (both ? 1 : 1.6) * alpha) / Math.max(d2, 64);
          // The smaller one gives way.
          const share = both ? 1 : (2 * b.nodes.length) / (a.nodes.length + b.nodes.length);
          push(a, dx * f * share, dy * f * share);
          push(b, -dx * f * (2 - share), -dy * f * (2 - share));
        }
      }
    }
    // Springs.
    for (const { a, b, strength, share } of this.near) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = ((d - (70 + a.r + b.r)) / d) * strength * alpha;
      if (this.moves(a)) {
        a.vx += dx * f * share;
        a.vy += dy * f * share;
      }
      if (this.moves(b)) {
        b.vx -= dx * f * (1 - share);
        b.vy -= dy * f * (1 - share);
      }
    }
    for (const { a, b, strength } of this.far) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const f = ((d - (70 + a.r + b.r)) / d) * strength * alpha;
      const share = b.nodes.length / (a.nodes.length + b.nodes.length);
      push(a, dx * f * share, dy * f * share);
      push(b, -dx * f * (1 - share), -dy * f * (1 - share));
    }
    // A node leans to the side its links leave the group on, however many there are.
    for (const [n, others] of this.abroad) {
      if (!this.moves(n)) continue;
      let x = 0;
      let y = 0;
      for (const o of others) {
        const d = Math.hypot(o.x - n.x, o.y - n.y) || 1;
        x += (o.x - n.x) / d;
        y += (o.y - n.y) / d;
      }
      n.vx += (x / others.length) * 5 * alpha;
      n.vy += (y / others.length) * 5 * alpha;
    }
    // The parts of a group gather around its centre.
    for (const g of this.groups) {
      if (g.children.length < 2 || g.list) continue;
      // Beside groups the single nodes go around them and not into the middle.
      const mixed = g.children.some((c) => !c.node);
      for (const c of g.children) {
        const pull = (mixed ? 0.08 : 0.16) * alpha;
        push(c, (g.home.x - c.x) * pull, (g.home.y - c.y) * pull);
      }
    }
    // Gentle pull to the origin keeps loose parts in view; harder up and
    // down on a wide canvas, so that the layout takes its shape.
    for (const c of root.children) {
      push(c, (-c.x * 0.05 * alpha) / this.aspect, -c.y * 0.05 * alpha * this.aspect);
    }
    for (const node of nodes) {
      const to = !this.moves(node) && this.anchors.get(node.key);
      if (!to) continue;
      const [dx, dy] = [to.x - node.x, to.y - node.y];
      const f = Math.min(BACK * alpha, Math.hypot(dx, dy) * 0.1) / (Math.hypot(dx, dy) || 1);
      node.vx += dx * f;
      node.vy += dy * f;
    }
    for (const g of root.lists) this.stepList(g);
    for (const node of nodes) {
      if (node.fixed) {
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      if (listed(node)) continue;
      node.vx *= 0.6;
      node.vy *= 0.6;
      node.x += node.vx;
      node.y += node.vy;
    }
    this.part();
    this.partGroups();
    for (const g of root.lists) this.middles.set(g.key, { x: g.x, y: g.y });
    this.alpha *= 0.985;
  }

  private moves = (n: SimNode) => !this.loose || this.loose.has(n.key);

  private stepAside() {
    for (const [n, to] of this.aside) {
      const there = Math.hypot(to.x - n.x, to.y - n.y) < 0.4;
      n.x = there ? to.x : n.x + (to.x - n.x) * 0.2;
      n.y = there ? to.y : n.y + (to.y - n.y) * 0.2;
      if (there) this.aside.delete(n);
    }
  }

  /** A list goes as a whole where the forces push it, and its rows go to their cells. */
  private stepList(g: Body) {
    const one = g.nodes.find(listed);
    if (!one) return;
    const move = g.pinned
      ? { x: (g.home.x - g.x) * 0.1, y: (g.home.y - g.y) * 0.1 }
      : { x: one.vx * 0.6, y: one.vy * 0.6 };
    g.x += move.x;
    g.y += move.y;
    for (const n of g.nodes) {
      if (!listed(n)) continue;
      const to = this.cell(g, n);
      n.vx = move.x;
      n.vy = move.y;
      n.x += move.x + (to.x - move.x - n.x) * 0.12;
      n.y += move.y + (to.y - move.y - n.y) * 0.12;
    }
  }

  /**
   * Moves nodes that overlap apart: the circles, and the boxes around them
   * with their labels along the shorter way.
   */
  private part() {
    const { nodes } = this;
    const move = (a: SimNode, b: SimNode, x: number, y: number) => {
      // A group that opens stays, and what it grows over gives way.
      const [p, q] = [this.seated.has(a), this.seated.has(b)];
      const share = a.fixed ? 0 : b.fixed ? 1 : p === q ? 0.5 : p ? 0 : 1;
      if (!a.fixed) {
        a.x -= x * share * 0.7;
        a.y -= y * share * 0.7;
      }
      if (!b.fixed) {
        b.x += x * (1 - share) * 0.7;
        b.y += y * (1 - share) * 0.7;
      }
    };
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i] as SimNode;
      if (listed(a)) continue;
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j] as SimNode;
        if (listed(b)) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1e-3;
        const min = clearance(a, b);
        if (d < min) move(a, b, (dx / d) * (min - d), (dy / d) * (min - d));
        if (!a.hw || !b.hw) continue;
        const ox = overlapX(a, b, dx);
        const oy = overlapY(a, b, dy);
        if (ox <= 0 || oy <= 0) continue;
        if (ox < oy) move(a, b, dx < 0 ? -ox : ox, 0);
        else move(a, b, 0, dy < 0 ? -oy : oy);
      }
    }
  }

  /**
   * Moves whole groups apart, so that their areas do not cross: every group
   * is a circle around its nodes, and keeps clear of the other groups and
   * the loose nodes in the same enclosing group.
   */
  private partGroups() {
    if (this.groups.length === 0) return;
    this.measure();
    const shift = (b: Body, x: number, y: number) => {
      b.x += x;
      b.y += y;
      for (const g of b.lists) {
        if (g === b) continue;
        g.x += x;
        g.y += y;
      }
      for (const n of b.nodes) {
        if (n.fixed) continue;
        n.x += x;
        n.y += y;
      }
    };
    for (const { children, list } of [this.root, ...this.groups]) {
      if (list) continue;
      for (let i = 0; i < children.length; i++) {
        const a = children[i] as Body;
        for (let j = i + 1; j < children.length; j++) {
          const b = children[j] as Body;
          if ((a.node && b.node) || (a.pinned && b.pinned)) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 1e-3;
          const over = a.r + b.r - d;
          if (over <= 0) continue;
          // What somebody put there stays; else the smaller one gives way more. The
          // bigger one does too, or a node between two of them would be stuck.
          // While a group opens it stays, and what it grows over moves.
          const stays = (g: Body) => g.pinned || (g.grows && !g.node);
          const share = a.pinned
            ? 0
            : b.pinned
              ? 1
              : stays(a) !== stays(b)
                ? stays(a)
                  ? 0
                  : 1
                : b.r / (a.r + b.r);
          const f = (over * 0.3) / d;
          shift(a, -dx * f * share, -dy * f * share);
          shift(b, dx * f * (1 - share), dy * f * (1 - share));
        }
      }
    }
  }

  /** Steps until the layout settles or `max` steps passed. */
  settle(max = 300) {
    for (let i = 0; i < max && this.running; i++) this.tick();
  }
}
