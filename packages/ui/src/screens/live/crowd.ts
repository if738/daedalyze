/**
 * The map of running sessions in the world of a look: every session is a main agent, drawn
 * as the look draws one, over the scenery of the look. Blocks has a world of its own for the
 * map (archipelago.ts). The rule of the looks holds: an agent moves while its session works,
 * the scenery while any of them does. A beacon and a sign say the rest, the same in every look.
 */
import { icon, type Point } from "../graph/draw.ts";
import { hash01 } from "../graph/sim.ts";
import { isCalling, type Mood, type Placed, type World } from "./archipelago.ts";
import type { LiveColors } from "./LiveCanvas.tsx";
import { type Drop, type Look, light, type Size, TURN } from "./looks/look.ts";
import { LAMP, lamp, rings } from "./marks.ts";

/** Only a beacon blinks, maybe for hours. */
const BEACON_MS = 80;
/** The scenery starts and stops this softly. */
const SOFT_MS = 400;
/** Colours that tell the agents apart, and the step to another one when one is taken. */
const TINTS = 12;
const STEP = 5;
/** Radius of an agent with marks of their own size. */
const USUAL = 58;

const SIGNS: Partial<Record<Mood, string>> = {
  permission: "!",
  answer: "?",
  asks: "!",
  turn: "✓",
  left: "zz",
};

type Ctx = CanvasRenderingContext2D;

/** An agent in its place, in pixels from the middle of the canvas. */
interface Member extends Point {
  key: string;
  mood: Mood;
  r: number;
  color: string;
}

export class Crowd implements World {
  private readonly look: Look | undefined;
  private readonly colors: LiveColors;
  /** How long each session has worked while the map was open. */
  private readonly spins = new Map<string, number>();
  private readonly tints = new Map<string, number>();
  private last: number | undefined;
  private busy: number | undefined;
  private flow = 0;

  constructor(look: Look | undefined, colors: LiveColors) {
    this.look = look;
    this.colors = colors;
  }

  draw(
    ctx: Ctx,
    size: Size,
    places: readonly Placed[],
    now: number,
    still: boolean,
  ): number | undefined {
    const passed = this.last === undefined || still ? 0 : Math.min(now - this.last, 100);
    this.last = now;
    const to = places.some((s) => s.mood === "works") ? 1 : 0;
    const was = still ? to : (this.busy ?? to);
    this.busy =
      to > was ? Math.min(was + passed / SOFT_MS, 1) : Math.max(was - passed / SOFT_MS, 0);
    this.flow += passed * this.busy;

    this.tint(places);
    const members = places.map((s) => this.member(s, size));
    ctx.clearRect(0, 0, size.w, size.h);
    ctx.save();
    ctx.translate(size.w / 2, size.h / 2);
    ctx.lineCap = "round";
    for (const m of members) {
      if (m.mood === "works") this.spins.set(m.key, (this.spins.get(m.key) ?? 0) + passed);
      this.agent(ctx, m);
    }
    this.look?.take?.(ctx, size);
    for (const m of members) this.marks(ctx, m, now, still);
    ctx.restore();
    this.under(ctx, size, members);
    if (still) return undefined;
    if (to > 0 || this.busy > 0) return 0;
    return places.some((s) => isCalling(s.mood)) ? BEACON_MS : undefined;
  }

  /** The colour of a session comes from its id; a taken one is given twice only when none is left. */
  private tint(places: readonly Placed[]): void {
    const keys = new Set(places.map((s) => s.key));
    for (const key of this.tints.keys()) if (!keys.has(key)) this.tints.delete(key);
    for (const key of keys) {
      if (this.tints.has(key)) continue;
      const taken = new Set(this.tints.values());
      const first = Math.floor(hash01(key) * TINTS);
      const free = Array.from({ length: TINTS }, (_, i) => (first + i * STEP) % TINTS);
      this.tints.set(key, free.find((tint) => !taken.has(tint)) ?? first);
    }
  }

  private member({ key, mood, x, y, w, h }: Placed, size: Size): Member {
    const tint = this.tints.get(key) ?? 0;
    return {
      key,
      mood,
      x: x - size.w / 2,
      // The beacon stands over it.
      y: y - size.h / 2 + h * 0.07,
      r: Math.min(w * 0.2, h * 0.27, 84),
      color: this.colors.of({ kind: "agent", tint }),
    };
  }

  private agent(ctx: Ctx, m: Member): void {
    const { key, r, color, mood } = m;
    const spin = this.spins.get(key) ?? 0;
    const active = mood === "works";
    const alpha = mood === "left" ? 0.75 : 1;
    if (active) light(ctx, m, r * 2.3, color, 0.32 + 0.1 * Math.sin(spin / 420));
    const body = { ctx, p: m, r, key, color, active, spin, alpha, px: 1, tones: this.colors };
    const ink = this.look
      ? this.look.body({
          ...body,
          kind: "agent",
          main: true,
          uses: 0,
          // Nearly as one that has not been called yet: without its lights.
          lit: mood === "left" ? 0.3 : 1,
          failed: false,
          now: spin,
          sun: { x: 0, y: 0 },
        })
      : plain(body);
    ctx.globalCompositeOperation = "source-over";
    ctx.setLineDash([]);
    ctx.globalAlpha = alpha;
    if (ink) icon(ctx, "agent", m.x, m.y, r * 0.8, ink);
    ctx.globalAlpha = 1;
  }

  /** What every look says in the same way. */
  private marks(ctx: Ctx, m: Member, now: number, still: boolean): void {
    const { colors: c } = this;
    const u = m.r / USUAL;
    const tone = isCalling(m.mood) ? c.warn : m.mood === "turn" ? c.ok : c.muted;
    if (isCalling(m.mood)) {
      const signal = { ctx, tone, u: u * 1.25, now, still };
      rings(signal, m, m.r * 1.12);
      lamp(signal, { x: m.x, y: m.y - m.r * 1.15 - LAMP.h * u * 1.25 }, c.fg2);
    }
    if (m.mood === "works") {
      // Not every look moves its agent much: two arcs run around it in all of them.
      const turn = (this.spins.get(m.key) ?? 0) / 520;
      ctx.strokeStyle = m.color;
      ctx.lineWidth = 3.4 * u;
      for (const from of [turn, turn + Math.PI]) {
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.r * 1.26, from, from + 0.95);
        ctx.stroke();
      }
    }
    const text = SIGNS[m.mood];
    if (!text) return;
    const at = { x: m.x + m.r * 0.95, y: m.y - m.r * 0.8 };
    ctx.beginPath();
    ctx.arc(at.x, at.y, 15 * u, 0, TURN);
    ctx.fillStyle = c.bg;
    ctx.fill();
    ctx.lineWidth = 2.4 * u;
    ctx.strokeStyle = tone;
    ctx.stroke();
    ctx.fillStyle = tone;
    ctx.font = `800 ${(text.length > 1 ? 15 : 20) * u}px ${c.font}`;
    ctx.textAlign = "center";
    ctx.fillText(text, at.x, at.y + (text.length > 1 ? 4.5 : 7) * u);
  }

  private under(ctx: Ctx, size: Size, members: readonly Member[]): void {
    const { colors: c, look } = this;
    if (!look) return;
    const seen = (m: Member): Drop => ({
      x: m.x + size.w / 2,
      y: m.y + size.h / 2,
      color: m.color,
      key: m.key,
    });
    const working = members.filter((m) => m.mood === "works");
    const first = working[0] ?? members[0];
    look.under({
      ctx,
      size,
      view: { x: 0, y: 0, k: 1 },
      tones: c,
      lights: ["agent", "mcpServer", "instruction", "skill", "hook"].map(c.kind),
      drops: working.map(seen),
      main: first ? seen(first) : { x: size.w / 2, y: size.h / 2 },
      top: look.head ? Math.min(...members.map((m) => m.y - m.r * 1.4)) : undefined,
      now: this.flow,
      busy: this.busy ?? 0,
      // Not known of a session that is not open.
      fill: 0,
    });
  }
}

/** The agent of the look Classic, which the canvas of a session draws itself. */
function plain(b: {
  ctx: Ctx;
  p: Point;
  r: number;
  color: string;
  alpha: number;
  tones: LiveColors;
}): string {
  const { ctx, p, r, color, alpha } = b;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TURN);
  ctx.fillStyle = b.tones.bg;
  ctx.fill();
  ctx.globalAlpha = alpha * 0.24;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.4;
  ctx.stroke();
  return color;
}
