/**
 * Santa: the night before the holidays in a village in the snow.
 *
 * A component is: a thing of the holidays: a present for a tool, each in paper of its own, a snow globe for a server, a
 * bauble for a skill, a bell for a hook, a drum for a command, a list for an instruction, a
 * letter for a document. An agent is an elf; the main one is Santa in a wreath of fir.
 * No call on a link: a string of lights that is off. A running call: the string is on, and
 * reindeer pull sleighs with presents along it to the component.
 * An answer has just come: the string glows and goes out.
 * Not called yet, called, works: frozen and under snow; in full colour; in a warm light and
 * moving: the bell rings, the snow in the globe whirls, the lid of the present jumps.
 * A compaction: a blizzard tears the pages out of the list of Santa and rolls them into a
 * snowball; it bursts, and he goes on.
 * Ground: snow at night, and it snows while the session works. Above the graph the sky with
 * northern lights, spruces, houses and the big tree. All of it moves with the graph.
 * Sound: a music box over sleigh bells. Whoever works adds its own: small hammers, the large bell,
 * a drummer, a quill, elves that hum. At a compaction the wind howls, and Santa laughs after it
 * (`sound/score.ts`).
 */
import type { Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
  type Curve,
  curveWay,
  dice,
  heading,
  Layers,
  type Link,
  type Look,
  light,
  mix,
  onGround,
  onMap,
  putUnder,
  rgba,
  type Scene,
  type Squeeze,
  signals,
  TURN,
  type Way,
} from "./look.ts";

type Ctx = CanvasRenderingContext2D;

const SNOW = "#f4f9ff";
const SHADE = "#bcd0ea";
const ICE = "#7d97bd";
const NIGHT = "#2b4672";
const DEEP = "#0c1629";
const RED = "#d8323c";
const GOLD = "#ffcf5c";
const CREAM = "#fff3d9";
const WOOD = "#8a5836";
const FIR = "#1f7a4c";
/** The bulbs of every string of lights, in this order. */
const BULBS = ["#ff5a5f", "#ffd257", "#4fe08a", "#5cb8ff"] as const;
const SKINS = ["#ffd9b8", "#e8b186", "#b87a50", "#85553a"] as const;
const HAIRS = ["#c8642c", "#5a3420", "#e8c56a", "#2a1f1c"] as const;
const HATS = ["#2f9e5b", "#1f8f8a", "#5a9e2f", "#3a7fc4"] as const;

/** Smaller than this on the screen, only what tells the state is drawn. */
const TINY = 13;
/** The size of a tile of the snow. */
const TILE = 900;

// ---------- small shapes ----------

function box(ctx: Ctx, fill: string, x: number, y: number, w: number, h: number, round = 0): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, round);
  ctx.fill();
}

function oval(ctx: Ctx, fill: string, x: number, y: number, rx: number, ry = rx, turn = 0): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(rx, 0), Math.max(ry, 0), turn, 0, TURN);
  ctx.fill();
}

function shape(ctx: Ctx, fill: string, points: readonly number[]): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i] ?? 0, points[i + 1] ?? 0);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, wide: number, points: readonly number[]): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = wide;
  ctx.beginPath();
  for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i] ?? 0, points[i + 1] ?? 0);
  ctx.stroke();
}

function arc(
  ctx: Ctx,
  color: string,
  wide: number,
  [x, y, r]: readonly [number, number, number],
  from: number,
  to: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = wide;
  ctx.beginPath();
  ctx.arc(x, y, r, from, to);
  ctx.stroke();
}

/** A star with four thin points. */
function spark(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const [a, far] = [(i / 8) * TURN, i % 2 ? r * 0.24 : r];
    ctx.lineTo(x + Math.cos(a) * far, y + Math.sin(a) * far);
  }
  ctx.closePath();
  ctx.fill();
}

const part = (t: number, from: number, to: number): number =>
  Math.min(Math.max((t - from) / (to - from), 0), 1);
const soft = (t: number): number => t * t * (3 - 2 * t);
const wrap = (v: number, by: number): number => ((v % by) + by) % by;
const pick = <T>(list: readonly [T, ...T[]], luck: number): T =>
  list[Math.floor(luck * list.length)] ?? list[0];

// ---------- the components, in units of them: from -1 to 1 both ways ----------

/** What is needed to draw a thing. */
interface Thing {
  ctx: Ctx;
  color: string;
  works: boolean;
  /** Its own time: stops with the work. */
  t: number;
  /** A colour as it is now: pale in the frost, a little darker at rest. */
  c: (color: string) => string;
  /** A number of its own. */
  seed: number;
}

const WHITE = "#ffffff";
/** Ink on paper and on snow. */
const inkOf = (color: string): string => mix(color, DEEP, 0.55);

/** The colour of the icon that is drawn over a thing. */
type Draw = (thing: Thing) => string;

function bow(ctx: Ctx, x: number, y: number, s: number, color: string): void {
  for (const side of [-1, 1]) {
    oval(ctx, color, x + side * s * 0.62, y - s * 0.16, s * 0.6, s * 0.34, side * -0.45);
    oval(
      ctx,
      mix(color, DEEP, 0.35),
      x + side * s * 0.6,
      y - s * 0.15,
      s * 0.3,
      s * 0.13,
      side * -0.45,
    );
  }
  oval(ctx, mix(color, WHITE, 0.25), x, y, s * 0.24);
}

type Paper = readonly [paper: string, ribbon: string];

/** Paper and ribbon: tools are many, and no two presents under a tree look the same. */
const PAPERS: readonly [Paper, ...Paper[]] = [
  ["#c93440", "#ffcf5c"],
  ["#2a8a58", "#ff6b6b"],
  ["#3b6fd0", "#fff3d9"],
  ["#8a4fc0", "#ffcf5c"],
  ["#c8611f", "#fff3d9"],
  ["#17808c", "#ffcf5c"],
];

const present: Draw = ({ ctx, works, t, c, seed }) => {
  const [color, ribbon] = pick(PAPERS, dice(seed, 5));
  const jump = works ? Math.abs(Math.sin(t / 210)) * 0.13 : 0;
  box(ctx, c(color), -0.8, -0.5, 1.6, 1.36, 0.08);
  box(ctx, c(mix(color, DEEP, 0.25)), 0.62, -0.5, 0.18, 1.36, 0.06);
  box(ctx, c(ribbon), -0.72, -0.5, 0.17, 1.36);
  if (jump > 0) box(ctx, "#fff2b8", -0.76, -0.56 - jump, 1.52, 0.12 + jump);
  ctx.save();
  ctx.translate(0, -jump);
  ctx.rotate(jump * 0.35);
  box(ctx, c(mix(color, WHITE, 0.28)), -0.9, -0.72, 1.8, 0.27, 0.07);
  box(ctx, c(ribbon), -0.72, -0.72, 0.17, 0.27);
  bow(ctx, -0.42, -0.79, 0.31, c(ribbon));
  ctx.restore();
  return WHITE;
};

const globe: Draw = ({ ctx, color, works, t, c, seed }) => {
  shape(ctx, c(WOOD), [-0.62, 0.62, 0.62, 0.62, 0.8, 1, -0.8, 1]);
  box(ctx, c(GOLD), -0.66, 0.58, 1.32, 0.12, 0.05);
  oval(ctx, c(mix(color, DEEP, 0.3)), 0, -0.14, 0.84);
  oval(ctx, c(mix(color, WHITE, 0.1)), 0, -0.2, 0.74, 0.7);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, -0.14, 0.8, 0, TURN);
  ctx.clip();
  oval(ctx, c(SNOW), -0.2, 0.72, 0.9, 0.32);
  oval(ctx, c(SHADE), 0.5, 0.74, 0.6, 0.26);
  // The snow lies on the ground of the globe, and whirls while the server works.
  for (let i = 0; i < 16; i++) {
    const far = 0.52 + 0.24 * dice(i, seed);
    const a = dice(i, seed, 2) * TURN + (t / 520) * (1.5 - far);
    const [x, y] = works
      ? [Math.cos(a) * far, -0.14 + Math.sin(a) * far * 0.92]
      : [(dice(i, seed) - 0.5) * 1.1, 0.4 + 0.12 * dice(i, seed, 3)];
    oval(ctx, c(WHITE), x, y, 0.035 + 0.03 * dice(i, seed, 4));
  }
  ctx.restore();
  arc(ctx, c("#e6f4ff"), 0.05, [0, -0.14, 0.82], 0, TURN);
  arc(ctx, c(WHITE), 0.08, [0, -0.14, 0.66], Math.PI * 1.08, Math.PI * 1.36);
  return WHITE;
};

const bauble: Draw = ({ ctx, color, works, t, c }) => {
  ctx.translate(0, -1);
  if (works) ctx.rotate(Math.sin(t / 260) * 0.17);
  ctx.translate(0, 1);
  arc(ctx, c(GOLD), 0.06, [0, -0.93, 0.09], 0, TURN);
  oval(ctx, c(mix(color, DEEP, 0.3)), 0, 0.12, 0.85);
  oval(ctx, c(color), -0.05, 0.06, 0.77);
  // Two bands, above and below the icon.
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0.12, 0.85, 0, TURN);
  ctx.clip();
  for (const y of [-0.5, 0.68]) {
    ctx.strokeStyle = c(CREAM);
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    for (let i = 0; i <= 12; i++) ctx.lineTo(-0.9 + i * 0.15, y + (i % 2 ? 0.07 : -0.05));
    ctx.stroke();
  }
  ctx.restore();
  box(ctx, c(GOLD), -0.19, -0.86, 0.38, 0.18, 0.04);
  const glide = works ? Math.sin(t / 260) * 0.25 : 0;
  arc(ctx, c(WHITE), 0.09, [0, 0.12, 0.68], Math.PI * 1.06 + glide, Math.PI * 1.24 + glide);
  return WHITE;
};

const bell: Draw = ({ ctx, color, works, t, c }) => {
  const swing = works ? Math.sin(t / 130) : 0;
  ctx.translate(0, -0.9);
  ctx.rotate(swing * 0.24);
  ctx.translate(0, 0.9);
  oval(ctx, c(mix(GOLD, WOOD, 0.4)), swing * -0.22, 0.8, 0.17);
  const cup = (fill: string, by: number) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(-0.84 * by, 0.68);
    ctx.bezierCurveTo(-0.5 * by, 0.4, -0.72 * by, -0.72, 0, -0.76);
    ctx.bezierCurveTo(0.72 * by, -0.72, 0.5 * by, 0.4, 0.84 * by, 0.68);
    ctx.closePath();
    ctx.fill();
  };
  cup(c(mix(color, DEEP, 0.28)), 1);
  ctx.save();
  ctx.translate(-0.06, 0);
  cup(c(color), 0.88);
  ctx.restore();
  box(ctx, c(GOLD), -0.9, 0.58, 1.8, 0.17, 0.08);
  // Holly.
  for (const side of [-1, 1]) oval(ctx, c(FIR), side * 0.27, -0.79, 0.27, 0.12, side * 0.35);
  for (const [x, y] of [
    [-0.09, -0.76],
    [0.09, -0.76],
    [0, -0.89],
  ] as const)
    oval(ctx, c(RED), x, y, 0.1);
  return WHITE;
};

const drum: Draw = ({ ctx, color, works, t, c }) => {
  box(ctx, c(color), -0.8, -0.44, 1.6, 1.24, 0.1);
  oval(ctx, c(color), 0, 0.8, 0.8, 0.16);
  for (const side of [-1, 1]) line(ctx, c(CREAM), 0.06, [side * 0.78, -0.3, side * 0.56, 0.74]);
  for (const side of [-1, 1]) line(ctx, c(CREAM), 0.06, [side * 0.5, -0.3, side * 0.76, 0.7]);
  ctx.lineCap = "butt";
  for (const [y, far] of [
    [0.78, 0.17],
    [-0.42, 0.17],
  ] as const) {
    ctx.strokeStyle = c(GOLD);
    ctx.lineWidth = 0.14;
    ctx.beginPath();
    ctx.ellipse(0, y, 0.82, far, 0, 0, Math.PI);
    ctx.stroke();
  }
  oval(ctx, c(CREAM), 0, -0.48, 0.84, 0.2);
  ctx.lineCap = "round";
  for (const side of [-1, 1]) {
    const up = works ? Math.max(Math.sin(t / 95 + (side > 0 ? Math.PI : 0)), 0) * 0.26 : 0;
    line(ctx, c(WOOD), 0.08, [side * 0.92, -0.86 - up * 0.3, side * 0.2, -0.54 - up]);
    oval(ctx, c(RED), side * 0.2, -0.54 - up, 0.09);
  }
  return WHITE;
};

/** The list: who was good this year. */
const list: Draw = ({ ctx, color, works, t, c }) => {
  box(ctx, c(CREAM), -0.64, -0.84, 1.28, 1.7);
  box(ctx, c(mix(CREAM, WOOD, 0.25)), 0.5, -0.84, 0.14, 1.7);
  for (const y of [-0.62, 0.6]) line(ctx, c(mix(CREAM, WOOD, 0.55)), 0.06, [-0.46, y, 0.3, y]);
  for (const y of [-0.98, 0.76]) {
    box(ctx, c(color), -0.78, y, 1.56, 0.23, 0.11);
    for (const x of [-0.88, 0.76]) box(ctx, c(GOLD), x, y + 0.04, 0.12, 0.15, 0.05);
  }
  if (works) {
    // A quill writes the next line.
    const x = -0.42 + 0.7 * ((t / 1300) % 1);
    const y = 0.6 + Math.sin(t / 60) * 0.035;
    line(ctx, inkOf(color), 0.08, [-0.46, 0.6, x, 0.6]);
    shape(ctx, WHITE, [x, y, x + 0.24, y - 0.2, x + 0.7, y - 0.34, x + 0.42, y - 0.06]);
    line(ctx, SHADE, 0.04, [x, y, x + 0.62, y - 0.28]);
  }
  return inkOf(color);
};

const letter: Draw = ({ ctx, color, works, t, c }) => {
  const out = works ? 0.5 - 0.5 * Math.cos(t / 420) : 0;
  if (works) {
    shape(ctx, mix(color, DEEP, 0.2), [-0.94, -0.5, 0, -1.04, 0.94, -0.5]);
    box(ctx, WHITE, -0.7, -0.52 - out * 0.42, 1.4, 0.8, 0.04);
    for (const y of [-0.38, -0.24])
      line(ctx, SHADE, 0.05, [-0.5, y - out * 0.42, 0.5, y - out * 0.42]);
  }
  box(ctx, c(color), -0.96, -0.56, 1.92, 1.32, 0.08);
  box(ctx, c(CREAM), -0.85, -0.45, 1.7, 1.1, 0.04);
  // Stripes of the air mail in the edge.
  ctx.lineCap = "butt";
  for (let i = 0; i < 9; i++) {
    const x = -0.84 + i * 0.2;
    for (const y of [-0.56, 0.65])
      shape(ctx, c(i % 2 ? SNOW : RED), [
        x,
        y,
        x + 0.12,
        y,
        x + 0.08,
        y + 0.11,
        x - 0.04,
        y + 0.11,
      ]);
  }
  ctx.lineCap = "round";
  const fold = c(mix(CREAM, WOOD, 0.3));
  if (!works) line(ctx, fold, 0.05, [-0.82, -0.42, -0.42, -0.12]);
  if (!works) line(ctx, fold, 0.05, [0.82, -0.42, 0.42, -0.12]);
  line(ctx, fold, 0.05, [-0.82, 0.62, -0.46, 0.34]);
  line(ctx, fold, 0.05, [0.82, 0.62, 0.46, 0.34]);
  return inkOf(color);
};

// ---------- the works around a session ----------

const door: Draw = ({ ctx, color, works, t, c }) => {
  const arch = (fill: string, half: number, top: number) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(-half, 0.94);
    ctx.lineTo(-half, top + half);
    ctx.arc(0, top + half, half, Math.PI, 0);
    ctx.lineTo(half, 0.94);
    ctx.closePath();
    ctx.fill();
  };
  arch(c("#8b95a8"), 0.86, -0.92);
  arch(works && Math.floor(t / 420) % 2 === 0 ? "#fff0b0" : c(DEEP), 0.72, -0.78);
  arch(c(color), 0.65, -0.71);
  for (const x of [-0.34, 0.34]) line(ctx, c(mix(color, DEEP, 0.25)), 0.04, [x, 0.52, x, 0.9]);
  oval(ctx, c(GOLD), 0.5, 0.3, 0.08);
  box(ctx, c(SNOW), -0.92, 0.88, 1.84, 0.14, 0.07);
  return WHITE;
};

const sleigh: Draw = ({ ctx, color, works, t, c }) => {
  if (works) ctx.rotate(Math.sin(t / 170) * 0.09);
  bow(ctx, -0.34, -0.72, 0.22, c(GOLD));
  box(ctx, c(BULBS[2]), -0.68, -0.68, 0.66, 0.5, 0.05);
  box(ctx, c(BULBS[3]), 0, -0.56, 0.42, 0.4, 0.05);
  ctx.fillStyle = c(color);
  ctx.beginPath();
  ctx.moveTo(-0.96, -0.6);
  ctx.quadraticCurveTo(-0.8, -0.3, -0.5, -0.32);
  ctx.lineTo(0.46, -0.32);
  ctx.quadraticCurveTo(0.72, -0.34, 0.74, -0.62);
  ctx.quadraticCurveTo(1.04, -0.5, 0.94, -0.06);
  ctx.quadraticCurveTo(0.84, 0.52, 0.4, 0.54);
  ctx.lineTo(-0.5, 0.54);
  ctx.quadraticCurveTo(-0.96, 0.46, -0.96, -0.6);
  ctx.fill();
  ctx.strokeStyle = c(GOLD);
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  ctx.moveTo(-0.9, 0.86);
  ctx.lineTo(0.66, 0.86);
  ctx.quadraticCurveTo(1.02, 0.84, 0.98, 0.5);
  ctx.moveTo(-0.44, 0.54);
  ctx.lineTo(-0.44, 0.86);
  ctx.moveTo(0.36, 0.54);
  ctx.lineTo(0.36, 0.86);
  ctx.stroke();
  return WHITE;
};

/** Puffs that rise from a chimney or a mug. */
function steam({ ctx, t }: Thing, x: number, y: number, wide: number): void {
  const before = ctx.globalAlpha;
  for (let i = 0; i < 3; i++) {
    const up = (t / 1500 + i / 3) % 1;
    ctx.globalAlpha = before * 0.8 * (1 - up);
    oval(ctx, SNOW, x + Math.sin(up * 6 + i) * wide, y - up * 0.3, 0.06 + up * 0.1);
  }
  ctx.globalAlpha = before;
}

/** A workshop of gingerbread. */
const cookies: Draw = (thing) => {
  const { ctx, color, works, c } = thing;
  const dough = "#a8632f";
  box(ctx, c(RED), 0.42, -0.86, 0.2, 0.5);
  if (works) steam(thing, 0.52, -0.82, 0.06);
  box(ctx, c(dough), -0.7, -0.48, 1.4, 1.4, 0.04);
  box(ctx, c(mix(dough, DEEP, 0.3)), 0.52, -0.48, 0.18, 1.4);
  oval(ctx, c(color), 0, 0.04, 0.54);
  shape(ctx, c(color), [-0.98, -0.38, 0, -1, 0.98, -0.38]);
  line(ctx, c(SNOW), 0.13, [-0.96, -0.38, 0, -0.98, 0.96, -0.38]);
  for (const x of [-0.56, 0, 0.4]) oval(ctx, works ? GOLD : c(CREAM), x, 0.76, 0.08);
  return WHITE;
};

/** A rocket of the new year. */
const rocket: Draw = ({ ctx, color, works, t, c, seed }) => {
  if (works) {
    ctx.translate(Math.sin(t / 34) * 0.03, -0.05);
    for (let i = 0; i < 9; i++) {
      const fall = (t / 520 + i / 9) % 1;
      ctx.fillStyle = BULBS[i % 4] ?? GOLD;
      spark(
        ctx,
        (dice(i, seed) - 0.5) * (0.3 + fall * 1.3),
        0.7 + fall * 0.34,
        0.15 * (1.2 - fall),
      );
    }
  }
  line(ctx, c(WOOD), 0.09, [0.3, 0.3, 0.3, 1.04]);
  box(ctx, c(color), -0.5, -0.5, 1, 1.18, 0.06);
  for (const y of [-0.5, 0.52]) box(ctx, c(GOLD), -0.54, y, 1.08, 0.16, 0.03);
  shape(ctx, c(RED), [-0.62, -0.48, 0, -1.06, 0.62, -0.48]);
  return WHITE;
};

const igloo: Draw = ({ ctx, color, works, t, c }) => {
  const wave = works ? Math.sin(t / 150) * 0.08 : 0;
  line(ctx, c(WOOD), 0.06, [0, -0.6, 0, -1.04]);
  shape(ctx, c(color), [0, -1.04, 0.44, -0.92 + wave, 0, -0.76]);
  const dome = () => {
    ctx.beginPath();
    ctx.ellipse(0, 0.76, 0.98, 1.4, 0, Math.PI, TURN);
    ctx.closePath();
  };
  ctx.fillStyle = c("#dcebfa");
  dome();
  ctx.fill();
  ctx.save();
  dome();
  ctx.clip();
  const seam = c("#a9c3e2");
  for (const y of [-0.3, 0.42]) line(ctx, seam, 0.05, [-1, y, 1, y]);
  for (const x of [-0.3, 0.3]) line(ctx, seam, 0.05, [x, -0.7, x, -0.3]);
  for (const x of [-0.74, 0.74]) line(ctx, seam, 0.05, [x, -0.3, x, 0.42]);
  for (const x of [-0.52, 0.52]) line(ctx, seam, 0.05, [x, 0.42, x, 0.8]);
  ctx.restore();
  ctx.fillStyle = works ? GOLD : c(mix(color, DEEP, 0.4));
  ctx.beginPath();
  ctx.arc(0, 0.78, 0.27, Math.PI, 0);
  ctx.fill();
  box(ctx, c(SNOW), -1.02, 0.74, 2.04, 0.18, 0.09);
  return inkOf(color);
};

/** A mug of cocoa. */
const mug: Draw = (thing) => {
  const { ctx, color, works, c } = thing;
  if (works) steam(thing, -0.1, -0.72, 0.12);
  // A stick of sugar.
  ctx.lineCap = "round";
  for (const [tone, dash] of [
    [SNOW, []],
    [RED, [0.09, 0.13]],
  ] as const) {
    ctx.setLineDash([...dash]);
    if (dash.length) ctx.lineCap = "butt";
    ctx.strokeStyle = c(tone);
    ctx.lineWidth = 0.12;
    ctx.beginPath();
    ctx.moveTo(0.2, -0.3);
    ctx.lineTo(0.3, -0.78);
    ctx.arc(0.47, -0.78, 0.17, Math.PI, TURN * 0.98);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  arc(ctx, c(mix(color, DEEP, 0.2)), 0.17, [0.62, 0.2, 0.28], -Math.PI / 2, Math.PI / 2);
  box(ctx, c(color), -0.74, -0.5, 1.4, 1.42, 0.2);
  box(ctx, c(mix(color, DEEP, 0.25)), 0.46, -0.44, 0.2, 1.3, 0.1);
  for (const [x, y, s] of [
    [-0.52, -0.52, 0.21],
    [-0.16, -0.58, 0.25],
    [0.24, -0.52, 0.2],
    [0.5, -0.48, 0.15],
  ] as const)
    oval(ctx, c(SNOW), x, y, s, s * 0.8);
  return WHITE;
};

const THINGS: Record<string, Draw> = {
  tool: present,
  mcpServer: globe,
  skill: bauble,
  hook: bell,
  command: drum,
  instruction: list,
  document: letter,
  approval: door,
  push: sleigh,
  build: cookies,
  deploy: rocket,
  pod: igloo,
  test: mug,
};

/** Where the snow lies on a thing nobody called yet: the middle, the height, half as wide. */
const ROOFS: Record<string, readonly [number, number, number]> = {
  tool: [0.1, -0.7, 0.76],
  mcpServer: [0, -0.86, 0.5],
  skill: [0, -0.68, 0.48],
  hook: [0, -0.8, 0.46],
  command: [0, -0.56, 0.8],
  instruction: [0, -0.92, 0.74],
  document: [0, -0.55, 0.9],
  approval: [0, -0.84, 0.54],
  push: [-0.3, -0.66, 0.5],
  build: [0, -0.86, 0.4],
  deploy: [0, -0.8, 0.34],
  pod: [0, -0.62, 0.42],
  test: [-0.06, -0.62, 0.66],
};

/** Snow on top of a thing, and a drift at its foot. */
function snowed(ctx: Ctx, [x, y, half]: readonly [number, number, number]): void {
  oval(ctx, SHADE, x, y + 0.05, half, 0.15);
  for (const [dx, up, s] of [
    [-0.55, 0, 0.42],
    [0, 0.06, 0.56],
    [0.52, 0.01, 0.44],
  ] as const)
    oval(ctx, SNOW, x + dx * half, y - up, half * s, 0.17);
  oval(ctx, SHADE, 0.2, 0.92, 0.78, 0.17);
  oval(ctx, SNOW, -0.22, 0.93, 0.74, 0.19);
}

// ---------- the agents ----------

/** Eyes: they look around at work, look at you at rest, and are shut before the first call. */
function eyes(
  { ctx, works, t, c }: Thing,
  y: number,
  apart: number,
  s: number,
  awake: boolean,
): void {
  const wink = works && t % 2600 > 2460;
  const look = works ? Math.sin(t / 700) * s * 0.5 : 0;
  for (const side of [-1, 1]) {
    const x = side * apart;
    if (!awake || wink) arc(ctx, c("#4a2c22"), s * 0.5, [x, y - s * 0.3, s], 0.3, Math.PI - 0.3);
    else {
      oval(ctx, c("#2a1a18"), x + look, y, s * 0.9, s * 1.15);
      oval(ctx, c(WHITE), x + look + s * 0.3, y - s * 0.4, s * 0.32);
    }
  }
}

/** A ring of fir with berries and lights; the lights run round while he works. */
function wreath({ ctx, works, t, c }: Thing, fine: boolean): void {
  arc(ctx, c("#155236"), 0.26, [0, 0, 0.92], 0, TURN);
  if (fine) {
    ctx.lineCap = "round";
    for (const [tone, off, wide] of [
      ["#1b6a43", 0, 0.07],
      ["#2f9a5f", 0.5, 0.05],
    ] as const) {
      ctx.strokeStyle = c(tone);
      ctx.lineWidth = wide;
      ctx.beginPath();
      for (let i = 0; i < 44; i++) {
        const a = ((i + off) / 44) * TURN;
        for (const [far, lean] of [
          [1.05, 0.13],
          [0.81, 0.13],
        ] as const) {
          ctx.moveTo(Math.cos(a) * 0.93, Math.sin(a) * 0.93);
          ctx.lineTo(Math.cos(a + lean) * far, Math.sin(a + lean) * far);
        }
      }
      ctx.stroke();
    }
  }
  const step = Math.floor(t / 230);
  for (let i = 0; i < 16; i++) {
    const a = ((i + 0.5) / 16) * TURN;
    const [x, y] = [Math.cos(a) * 0.93, Math.sin(a) * 0.93];
    const tone = BULBS[i % 4] ?? GOLD;
    const on = works && (i + 64 - (step % 4)) % 4 < 2;
    if (on) light(ctx, { x, y }, 0.24, tone, 0.9);
    oval(ctx, on ? mix(tone, WHITE, 0.45) : c(mix(tone, DEEP, works ? 0.3 : 0.12)), x, y, 0.066);
  }
}

function santa(thing: Thing, awake: boolean, fine: boolean): void {
  const { ctx, works, t, c } = thing;
  const laugh = works ? Math.sin(t / 150) * 0.018 : 0;
  oval(ctx, c(works ? "#3b5f9c" : "#2b4675"), 0, 0, 0.9);
  if (works) light(ctx, { x: 0, y: -0.1 }, 0.88, GOLD, 0.75, 0.6);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.9, 0, TURN);
  ctx.clip();
  // The coat.
  oval(ctx, c(mix(RED, DEEP, 0.18)), 0, 1.02, 0.84, 0.6);
  oval(ctx, c(RED), -0.05, 1.04, 0.76, 0.58);
  ctx.restore();
  ctx.save();
  ctx.translate(0, laugh);
  // The beard, all around the face.
  const beard = (fill: string, by: number) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(-0.5, -0.24);
    ctx.bezierCurveTo(-0.76, 0.02, -0.7, 0.34, -0.56 * by, 0.46);
    ctx.quadraticCurveTo(-0.52, 0.66, -0.3, 0.66);
    ctx.quadraticCurveTo(-0.18, 0.86, 0, 0.84 * by);
    ctx.quadraticCurveTo(0.18, 0.86, 0.3, 0.66);
    ctx.quadraticCurveTo(0.52, 0.66, 0.56 * by, 0.46);
    ctx.bezierCurveTo(0.7, 0.34, 0.76, 0.02, 0.5, -0.24);
    ctx.closePath();
    ctx.fill();
  };
  beard(c("#c9d8ee"), 1);
  ctx.save();
  ctx.scale(0.94, 0.95);
  beard(c("#fbfdff"), 1);
  ctx.restore();
  const skin = "#ffcfae";
  oval(ctx, c(skin), 0, -0.05, 0.42, 0.34);
  for (const side of [-1, 1]) oval(ctx, c("#ff9d8c"), side * 0.27, 0.08, 0.12, 0.09);
  eyes(thing, -0.08, 0.17, 0.065, awake);
  if (fine)
    for (const side of [-1, 1])
      oval(ctx, c(WHITE), side * 0.18, -0.21 - Math.abs(laugh), 0.12, 0.045, side * 0.2);
  // The mouth is under the moustache: he laughs at work.
  if (works) oval(ctx, "#8c2a2a", 0, 0.32, 0.12, 0.07 + laugh * 2);
  for (const side of [-1, 1]) {
    oval(ctx, c("#dfe9f7"), side * 0.19, 0.22, 0.24, 0.11, side * 0.32);
    oval(ctx, c(WHITE), side * 0.18, 0.19, 0.23, 0.1, side * 0.32);
  }
  oval(ctx, c("#f58a78"), 0, 0.08, 0.105, 0.09);
  // The hat: its tip hangs over on one side and swings.
  const swing = works ? Math.sin(t / 300) * 0.05 : 0;
  const tip = { x: 0.68 + swing * 0.5, y: -0.36 + swing };
  ctx.fillStyle = c(RED);
  ctx.beginPath();
  ctx.moveTo(-0.5, -0.34);
  ctx.bezierCurveTo(-0.44, -0.86, -0.02, -1.08, 0.34, -0.9);
  ctx.bezierCurveTo(0.58, -0.78, 0.72, -0.6, tip.x + 0.06, tip.y);
  ctx.lineTo(tip.x - 0.09, tip.y);
  ctx.quadraticCurveTo(0.52, -0.58, 0.44, -0.6);
  ctx.lineTo(0.5, -0.34);
  ctx.closePath();
  ctx.fill();
  if (fine) {
    ctx.strokeStyle = c(mix(RED, DEEP, 0.35));
    ctx.lineWidth = 0.04;
    ctx.beginPath();
    ctx.moveTo(0.44, -0.6);
    ctx.quadraticCurveTo(0.36, -0.74, 0.14, -0.76);
    ctx.stroke();
  }
  box(ctx, c("#d3e0f2"), -0.58, -0.43, 1.16, 0.22, 0.11);
  box(ctx, c(WHITE), -0.58, -0.46, 1.16, 0.2, 0.1);
  oval(ctx, c("#d3e0f2"), tip.x, tip.y + 0.05, 0.135);
  oval(ctx, c(WHITE), tip.x - 0.01, tip.y + 0.03, 0.12);
  ctx.restore();
}

function elf(thing: Thing, awake: boolean, fine: boolean): void {
  const { ctx, color, works, t, c, seed } = thing;
  const skin = pick(SKINS, dice(seed, 1));
  const hair = pick(HAIRS, dice(seed, 2));
  const hat = pick(HATS, dice(seed, 3));
  // A ring like a stick of sugar.
  oval(ctx, c(works ? "#47689f" : "#2b4675"), 0, 0, 0.9);
  if (works) light(ctx, { x: 0, y: 0 }, 0.88, GOLD, 0.7, 0.6);
  arc(ctx, c(SNOW), 0.15, [0, 0, 0.93], 0, TURN);
  ctx.lineCap = "butt";
  ctx.strokeStyle = c(color);
  ctx.lineWidth = 0.15;
  ctx.setLineDash([TURN * 0.0465, TURN * 0.0465]);
  ctx.lineDashOffset = works ? -t / 1500 : 0;
  ctx.beginPath();
  ctx.arc(0, 0, 0.93, 0, TURN);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;
  ctx.lineCap = "round";
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.86, 0, TURN);
  ctx.clip();
  oval(ctx, c(hat), 0, 0.98, 0.62, 0.46);
  for (let i = -2; i <= 2; i++)
    shape(ctx, c(RED), [i * 0.2 - 0.12, 0.52, i * 0.2 + 0.12, 0.52, i * 0.2, 0.74]);
  ctx.restore();
  const nod = works ? Math.sin(t / 190) * 0.03 : 0;
  ctx.save();
  ctx.translate(0, nod);
  // Ears, long and pointed.
  for (const side of [-1, 1]) {
    shape(ctx, c(skin), [side * 0.34, -0.08, side * 0.82, -0.26, side * 0.36, 0.24]);
    shape(ctx, c(mix(skin, RED, 0.3)), [side * 0.4, 0, side * 0.68, -0.16, side * 0.4, 0.14]);
  }
  oval(ctx, c(skin), 0, 0.12, 0.45, 0.43);
  if (fine)
    for (const side of [-1, 1]) oval(ctx, c(hair), side * 0.34, -0.12, 0.13, 0.17, side * 0.4);
  for (const side of [-1, 1]) oval(ctx, c(mix(skin, RED, 0.35)), side * 0.28, 0.24, 0.1, 0.07);
  eyes(thing, 0.09, 0.18, 0.075, awake);
  oval(ctx, c(mix(skin, RED, 0.25)), 0, 0.2, 0.05);
  arc(ctx, c("#7a3a30"), 0.045, [0, 0.24, 0.14], 0.45, Math.PI - 0.45);
  // The hat, with a bell at its tip.
  const swing = works ? Math.sin(t / 240) * 0.06 : 0;
  ctx.fillStyle = c(hat);
  ctx.beginPath();
  ctx.moveTo(-0.46, -0.14);
  ctx.quadraticCurveTo(-0.34, -0.66, 0.1, -0.84);
  ctx.quadraticCurveTo(0.36, -0.9, 0.52 + swing, -0.64);
  ctx.quadraticCurveTo(0.3, -0.7, 0.46, -0.14);
  ctx.closePath();
  ctx.fill();
  box(ctx, c(RED), -0.5, -0.26, 1, 0.18, 0.08);
  oval(ctx, c(GOLD), 0.53 + swing, -0.6, 0.1);
  ctx.restore();
}

// ---------- on the links ----------

/** A reindeer pulls a sleigh with presents; `step` is where its legs are. */
function team(ctx: Ctx, at: Point, turn: number, px: number, color: string, step: number): void {
  const left = Math.cos(turn) < 0;
  // It climbs and dives with the string, but never stands on its head.
  const lean = Math.max(Math.min(left ? Math.PI - wrap(turn, TURN) : turn, 0.6), -0.6);
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.scale(left ? -px : px, px);
  ctx.rotate(lean);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const draw = (rim: number) => {
    const c = (tone: string) => (rim ? DEEP : tone);
    // The reins, the runners and the box.
    line(ctx, c(GOLD), 1 + rim, [-4, -5, 8, -7]);
    ctx.strokeStyle = c(GOLD);
    ctx.lineWidth = 1.4 + rim;
    ctx.beginPath();
    ctx.moveTo(-18, 0);
    ctx.lineTo(-5, 0);
    ctx.quadraticCurveTo(-1.5, -0.4, -2, -3.4);
    ctx.stroke();
    box(ctx, c(BULBS[2]), -15 - rim / 2, -13 - rim / 2, 5 + rim, 6 + rim, 0.6);
    box(ctx, c(GOLD), -10 - rim / 2, -11.4 - rim / 2, 4 + rim, 5 + rim, 0.6);
    ctx.fillStyle = c(color);
    ctx.strokeStyle = c(color);
    ctx.lineWidth = rim;
    ctx.beginPath();
    ctx.moveTo(-19, -10);
    ctx.lineTo(-16, -8);
    ctx.lineTo(-6, -7.6);
    ctx.lineTo(-3, -10.4);
    ctx.quadraticCurveTo(-1.6, -2, -7, -1.8);
    ctx.lineTo(-15, -1.8);
    ctx.quadraticCurveTo(-19, -3, -19, -10);
    ctx.fill();
    if (rim) ctx.stroke();
    // The reindeer.
    const fur = c("#c98a55");
    for (const [x, by] of [
      [8, 1],
      [9, -1],
      [14, -1],
      [15, 1],
    ] as const)
      line(ctx, fur, 1.5 + rim, [x, -5, x + by * step * 2.6, 0]);
    line(ctx, fur, 4.4 + rim, [9, -7, 14, -7]);
    line(ctx, fur, 2.6 + rim, [14.4, -7.6, 17, -12]);
    line(ctx, fur, 3.2 + rim, [17, -12.4, 19.4, -11.8]);
    line(ctx, c("#f1d9a8"), 1 + rim, [16.6, -14, 15, -18, 12.8, -19]);
    line(ctx, c("#f1d9a8"), 1 + rim, [17.4, -14, 18.4, -17.6, 20.4, -19]);
    oval(ctx, c("#ff4a4a"), 21, -11.6, 1.3 + rim / 2);
  };
  draw(2.4);
  draw(0);
  ctx.restore();
}

export class Santa implements Look {
  readonly room = 1;
  readonly head = 0.19;
  readonly own = { bg: NIGHT, fg: "#ffffff", fg2: "#dbe7f7", muted: "#b9cbe4", dark: true };
  readonly squeezeMs = 4600;
  private readonly layers = new Layers();
  private tile: HTMLCanvasElement | undefined;
  private pictures: Pictures | undefined;
  private readonly tones = new Map<string, string>();

  /** A string of lights hangs through a little. */
  way({ a, b, c }: Curve): Way {
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    return curveWay({ a, b, c: { x: c.x, y: c.y + long * 0.1 } });
  }

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    const gap = 13 * px;
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    way.trace(ctx);
    if (open || warm > 0) {
      // All of the string is in the light of its bulbs.
      ctx.globalAlpha = open ? 0.34 : 0.26 * warm;
      ctx.strokeStyle = open ? mix(to, GOLD, 0.35) : GOLD;
      ctx.lineWidth = width + (open ? 15 : 9) * px;
      ctx.stroke();
    }
    ctx.globalAlpha = open ? 1 : Math.max(alpha * 0.9, 0.7 * warm);
    ctx.strokeStyle = open ? mix(to, WHITE, 0.3) : "#6f9c92";
    ctx.lineWidth = open ? Math.max(width, 2.4 * px) : Math.max(width * 0.5, 1.2 * px);
    ctx.stroke();
    if (!open) {
      // The bulbs are off: all of them in one stroke, dots with a gap between.
      ctx.strokeStyle = "#9fb6d6";
      ctx.lineWidth = 3.6 * px;
      ctx.setLineDash([0.01 * px, gap]);
      ctx.stroke();
    }
    if (open || warm > 0) {
      // Every fourth one has the same colour; the colours run to the component.
      const step = open && !still ? Math.floor(now / 170) % 4 : 0;
      ctx.globalAlpha = open ? 1 : warm;
      ctx.setLineDash([0.01 * px, gap * 4]);
      BULBS.forEach((tone, i) => {
        ctx.lineDashOffset = -((i + step) % 4) * gap;
        ctx.strokeStyle = open ? mix(tone, WHITE, 0.25) : mix(tone, GOLD, 0.4);
        ctx.lineWidth = (open ? 6.4 : 4.6) * px;
        ctx.stroke();
      });
      ctx.lineDashOffset = 0;
    }
    ctx.setLineDash([]);
    if (!open) return;
    ctx.globalAlpha = 1;
    const count = Math.min(Math.max(Math.round(way.long / (120 * px)), 1), 5);
    const rides = still
      ? Array.from({ length: count }, (_, i) => (i + 0.5) / count)
      : signals(way, now, 0.13, 120).slice(0, count);
    for (const t of rides) {
      const p = way.at(t);
      light(ctx, p, 26 * px, GOLD, 0.5);
      // What glitters behind the sleigh.
      ctx.fillStyle = "#fff3c4";
      for (let i = 1; i < 4; i++) {
        const back = way.at(Math.max(t - ((16 + i * 8) * px) / Math.max(way.long, 1), 0));
        const off = (dice(i, 3) - 0.5) * 9 * px;
        spark(ctx, back.x + off, back.y - 5 * px + off, (4.6 - i) * px);
      }
      const run = still ? 0.8 : Math.sin(now / 75 + t * 30);
      team(ctx, { x: p.x, y: p.y + 3 * px }, heading(way, t), px * 1.15, to, run);
    }
  }

  body({
    ctx,
    p,
    r,
    key,
    kind,
    main,
    color,
    lit,
    alpha,
    active,
    spin,
    px,
  }: Body): string | undefined {
    const size = r / px;
    // In steps, so that every colour is mixed only once.
    const frost = active ? 0 : Math.round((1 - lit) * 6) / 6;
    const c = (tone: string): string => {
      if (active) return tone;
      const id = `${tone}${frost}`;
      let own = this.tones.get(id);
      if (!own) {
        own = mix(mix(tone, NIGHT, 0.14), ICE, 0.72 * frost);
        this.tones.set(id, own);
      }
      return own;
    };
    const thing: Thing = { ctx, color, works: active, t: spin, c, seed: hash01(key) * 97 };
    const agent = kind === "agent";
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(r, r);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalAlpha = Math.min(alpha * (active ? 1 : 1.25), 1);
    // Its shadow on the snow, or its light.
    if (active) light(ctx, { x: 0, y: 0 }, 1.5, "#ffe08a", 0.75, 0.6);
    else oval(ctx, rgba(DEEP, 0.45), 0.05, 0.94, 0.86, 0.17);
    ctx.save();
    let ink: string | undefined;
    if (main) {
      wreath(thing, size > TINY);
      santa(thing, lit > 0.5 || active, size > TINY);
    } else if (agent) elf(thing, lit > 0.5 || active, size > TINY);
    else ink = (THINGS[kind] ?? present)(thing);
    ctx.restore();
    if (frost > 0) {
      const before = ctx.globalAlpha;
      ctx.globalAlpha = before * frost;
      if (!agent) snowed(ctx, ROOFS[kind] ?? [0, -0.7, 0.7]);
      else oval(ctx, SNOW, -0.1, 0.92, 0.62, 0.17);
      ctx.globalAlpha = before;
    }
    if (active) {
      ctx.fillStyle = "#fffbe0";
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TURN + 0.5;
        const s = Math.max(Math.sin(spin / 260 + i * 2.4), 0);
        spark(ctx, Math.cos(a) * 1.02, Math.sin(a) * 1.02, 0.2 * s);
      }
    }
    ctx.restore();
    return ink === WHITE && !active ? mix(WHITE, ICE, 0.35 * frost) : ink;
  }

  /** A blizzard takes the pages of his list and rolls them into a snowball. */
  squeeze({ ctx, key, p, r, t, px }: Squeeze): void {
    const seed = hash01(key) * 40;
    const wind = soft(part(t, 0, 0.14)) * (1 - soft(part(t, 0.7, 0.8)));
    const ball = soft(part(t, 0.3, 0.68)) * (t < 0.74 ? 1 : 0);
    const burst = part(t, 0.74, 1);
    const reach = r + 95 * px;
    ctx.save();
    ctx.lineCap = "round";
    // The wind goes round him, closer and closer.
    for (let i = 0; i < 9; i++) {
      const close = 1 - 0.55 * soft(part(t, 0.2, 0.7));
      const far = r + (24 + 74 * dice(i, seed)) * px * close;
      const from = dice(i, seed, 2) * TURN + t * (20 + 9 * dice(i, seed, 3));
      ctx.globalAlpha = wind * (0.3 + 0.35 * dice(i, seed, 4));
      arc(ctx, SNOW, (2 + 3.4 * dice(i, 5)) * px, [p.x, p.y, far], from, from + 0.9);
    }
    for (let i = 0; i < 46; i++) {
      const way = wrap(dice(i, seed, 6) + t * 3.4, 1);
      const a = dice(i, seed, 7) * TURN + way * 4;
      const far = reach - (reach - r * 0.5) * way;
      ctx.globalAlpha = wind * Math.min(way * 5, 1) * 0.95;
      oval(
        ctx,
        SNOW,
        p.x + Math.cos(a) * far,
        p.y + Math.sin(a) * far,
        (1.4 + 2 * dice(i, 8)) * px,
      );
    }
    // The snowball grows over him while the pages fly into it.
    if (ball > 0) {
      ctx.globalAlpha = 0.94;
      const s = r * 1.12 * ball;
      oval(ctx, SHADE, p.x, p.y, s);
      oval(ctx, SNOW, p.x - s * 0.08, p.y - s * 0.09, s * 0.89);
      for (let i = 0; i < 6; i++) {
        const a = dice(i, seed, 9) * TURN + t * 5;
        const far = s * 0.6 * dice(i, seed, 10);
        page(ctx, p.x + Math.cos(a) * far, p.y + Math.sin(a) * far, a, s / 24, 0.55);
      }
    }
    for (let i = 0; i < 14; i++) {
      const go = part(t, 0.06 + 0.025 * i, 0.32 + 0.027 * i);
      if (go <= 0 || go >= 1) continue;
      // Out of his hands, round with the wind, and back into the ball.
      const far = r * 0.4 + Math.sin(go * Math.PI) * (r * 0.6 + (40 + 34 * dice(i, seed, 11)) * px);
      const a = dice(i, seed, 12) * TURN + go * 5.4;
      page(ctx, p.x + Math.cos(a) * far, p.y + Math.sin(a) * far, a * 2, 1.35 * px, 1);
    }
    if (burst > 0 && burst < 1) {
      const out = 1 - (1 - burst) ** 3;
      ctx.globalAlpha = (1 - burst) * 0.8;
      arc(ctx, SNOW, 9 * px * (1 - burst), [p.x, p.y, r + 70 * px * out], 0, TURN);
      for (let i = 0; i < 30; i++) {
        const a = (i / 30) * TURN + dice(i, seed, 13) * 0.4;
        const far = r * 0.7 + (r * 0.4 + 100 * px * dice(i, seed, 14)) * out;
        ctx.globalAlpha = 1 - burst;
        oval(
          ctx,
          i % 3 ? SNOW : SHADE,
          p.x + Math.cos(a) * far,
          p.y + Math.sin(a) * far + 34 * burst * burst * px,
          (2 + 5 * dice(i, seed, 15)) * px,
        );
      }
    }
    ctx.restore();
  }

  under(scene: Scene): void {
    const { ctx, size, view, drops, now, busy } = scene;
    const ground = this.layers.once("snow", size, 600, "snow", ({ ctx: s, cv }) => {
      s.fillStyle = NIGHT;
      s.fillRect(0, 0, cv.width, cv.height);
    });
    const layer = this.layers.get("scene", size, 2000);
    if (!layer || !ground) return;
    onGround(layer, ground);
    const { ctx: s, cv } = layer;
    const { x0, x1, y0, y1 } = onMap(layer, scene);
    this.tile ??= drifts();
    this.pictures ??= paintPictures();
    const pattern = s.createPattern(this.tile, "repeat");
    if (pattern && typeof DOMMatrix !== "undefined") {
      // From far away the drifts are as large as from near: they start again at a doubling.
      const k = 2 ** Math.round(-Math.log2(view.k));
      pattern.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
      s.fillStyle = pattern;
      s.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    s.setTransform(1, 0, 0, 1, 0, 0);
    const scale = cv.width / size.w;
    const [w, h] = [cv.width, cv.height];
    for (const drop of drops)
      light(
        s,
        { x: drop.x * scale, y: drop.y * scale },
        165 * scale,
        mix(drop.color, GOLD, 0.6),
        0.36,
      );
    const g = s.createRadialGradient(w / 2, h / 2, h * 0.35, w / 2, h / 2, Math.hypot(w, h) / 2);
    g.addColorStop(0, rgba(DEEP, 0.2 * (1 - busy)));
    g.addColorStop(1, rgba(DEEP, 0.36));
    s.fillStyle = g;
    s.fillRect(0, 0, w, h);
    if (scene.top !== undefined) {
      onMap(layer, scene);
      const at = (scene.main.x - size.w / 2 - view.x) / view.k;
      if (scene.top > y0)
        village(s, { x0, x1, y0, y1: scene.top }, view.k, at, scene, this.pictures);
      s.setTransform(1, 0, 0, 1, 0, 0);
      s.globalAlpha = 1;
    }
    // It snows while the session works, and the flakes hang in the air while it waits.
    s.fillStyle = SNOW;
    for (let i = 0; i < 230; i++) {
      const near = dice(i, 31);
      const fall = now * (0.014 + 0.03 * near);
      const sway = Math.sin(now / 1500 + i) * 9;
      const x = wrap(dice(i, 32) * size.w * 1.1 + view.x + sway - fall * 0.25, size.w + 20) - 10;
      const y = wrap(dice(i, 33) * size.h * 1.1 + view.y + fall, size.h + 20) - 10;
      s.globalAlpha = (0.16 + 0.5 * near) * (0.45 + 0.55 * busy);
      s.beginPath();
      s.arc(x * scale, y * scale, (0.7 + 1.7 * near) * scale, 0, TURN);
      s.fill();
    }
    s.globalAlpha = 1;
    putUnder(ctx, cv);
  }
}

/** A page of the list. */
function page(ctx: Ctx, x: number, y: number, turn: number, s: number, alpha: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(s, s);
  ctx.globalAlpha = alpha;
  box(ctx, "#7c93b8", -5, -6.4, 10.4, 13.2, 1);
  box(ctx, CREAM, -4.6, -6, 9.2, 12, 0.8);
  for (const at of [-3, -0.4, 2.2]) line(ctx, RED, 1, [-2.6, at, 2.6, at]);
  ctx.restore();
}

/** Snow at night with soft drifts; it fits to itself on all sides. */
function drifts(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = TILE;
  cv.height = TILE;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  ctx.fillStyle = NIGHT;
  ctx.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < 16; i++) {
    const [x, y] = [dice(i, 41) * TILE, dice(i, 42) * TILE];
    const r = 90 + 130 * dice(i, 43);
    for (const dx of [-TILE, 0, TILE])
      for (const dy of [-TILE, 0, TILE]) {
        ctx.save();
        ctx.translate(x + dx, y + dy);
        ctx.scale(1, 0.36);
        // A light back, and its shadow below.
        light(ctx, { x: 0, y: r * 0.55 }, r, DEEP, 0.26, 0.5);
        light(ctx, { x: 0, y: 0 }, r, "#7ea3dc", 0.3, 0.5);
        ctx.restore();
      }
  }
  return cv;
}

/** The edge of the land against the sky. */
const hill = (x: number, z: number): number =>
  (Math.sin(x / z / 118) * 6 + Math.sin(x / z / 47 + 2) * 2.6) * z;

/** A spruce in the snow: `s` is its height. */
function spruce(ctx: Ctx, x: number, y: number, s: number, tone: string, snow: string): void {
  box(ctx, "#2a1c18", x - s * 0.04, y - s * 0.12, s * 0.08, s * 0.14);
  for (let i = 0; i < 3; i++) {
    const [top, foot, half] = [
      y - s * (0.52 + i * 0.24),
      y - s * (0.08 + i * 0.25),
      s * (0.32 - i * 0.075),
    ];
    shape(ctx, tone, [
      x,
      top,
      x + half,
      foot,
      x + half * 0.4,
      foot - s * 0.03,
      x,
      foot + s * 0.02,
      x - half * 0.4,
      foot - s * 0.03,
      x - half,
      foot,
    ]);
    shape(ctx, snow, [
      x,
      top,
      x + half * 0.5,
      foot - s * 0.21,
      x + half * 0.16,
      foot - s * 0.25,
      x - half * 0.1,
      foot - s * 0.18,
      x - half * 0.5,
      foot - s * 0.2,
    ]);
  }
}

const AURORA = ["#2fe39a", "#3fb6ff", "#a56bff"] as const;

/** What stands in the village many times: painted once for a look. */
interface Pictures {
  curtains: HTMLCanvasElement[];
  far: HTMLCanvasElement;
  near: HTMLCanvasElement;
}

function picture(w: number, h: number, paint: (ctx: Ctx) => void): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext("2d");
  if (ctx) paint(ctx);
  return cv;
}

function paintPictures(): Pictures {
  const tree = (tone: string, snow: string) =>
    picture(96, 128, (ctx) => spruce(ctx, 48, 122, 118, tone, snow));
  return {
    curtains: AURORA.map((tone) =>
      picture(4, 96, (ctx) => {
        const g = ctx.createLinearGradient(0, 0, 0, 96);
        g.addColorStop(0, rgba(tone, 0));
        g.addColorStop(0.8, rgba(tone, 0.34));
        g.addColorStop(1, rgba(tone, 0));
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 4, 96);
      }),
    ),
    far: tree("#1a3a4d", "#6f90bd"),
    near: tree("#1d5a4a", "#d9e6f6"),
  };
}

/** Puts the picture of a spruce with its foot at a place. */
function stand(ctx: Ctx, cv: HTMLCanvasElement, x: number, y: number, s: number): void {
  const k = s / 118;
  ctx.drawImage(cv, x - 48 * k, y - 122 * k, 96 * k, 128 * k);
}

/** A house with snow on its roof; its windows are lit, and it smokes while the session works. */
function cottage(
  ctx: Ctx,
  x: number,
  y: number,
  z: number,
  i: number,
  now: number,
  busy: number,
): void {
  const [w, h] = [(26 + 10 * dice(i, 51)) * z, (13 + 4 * dice(i, 52)) * z];
  const wall = pick(["#6b3a34", "#5a4636", "#3f4f6b"], dice(i, 53));
  const chimney = x + w * 0.24;
  box(ctx, "#4a3030", chimney - 2 * z, y - h - 15 * z, 4.4 * z, 11 * z);
  box(ctx, SNOW, chimney - 2.6 * z, y - h - 16 * z, 5.6 * z, 2 * z, z);
  const before = ctx.globalAlpha;
  for (let n = 0; n < 4; n++) {
    const up = (now / 5200 + n / 4 + dice(i, 54)) % 1;
    ctx.globalAlpha = before * 0.34 * busy * Math.sin(up * Math.PI);
    oval(
      ctx,
      "#c4d3ea",
      chimney + (up * 9 + Math.sin(up * 7 + i) * 2) * z,
      y - h - (18 + up * 24) * z,
      (2 + up * 4) * z,
    );
  }
  ctx.globalAlpha = before;
  box(ctx, wall, x - w / 2, y - h, w, h + 3 * z);
  shape(ctx, "#a9c0de", [
    x - w * 0.62,
    y - h + 2 * z,
    x,
    y - h - 13 * z,
    x + w * 0.62,
    y - h + 2 * z,
  ]);
  shape(ctx, SNOW, [
    x - w * 0.62,
    y - h + z,
    x,
    y - h - 14.4 * z,
    x + w * 0.4,
    y - h - 3.6 * z,
    x,
    y - h - 5 * z,
  ]);
  for (const side of [-1, 1]) {
    const at = x + side * w * 0.25;
    light(ctx, { x: at, y: y - h * 0.5 }, 13 * z, GOLD, 0.5);
    box(ctx, "#ffdf8a", at - 2.6 * z, y - h * 0.72, 5.2 * z, 5.4 * z, 0.6 * z);
    line(ctx, wall, 0.9 * z, [at, y - h * 0.72, at, y - h * 0.72 + 5.4 * z]);
  }
}

/**
 * The village above the graph, from `y0` down to `y1`: northern lights over hills, spruces and
 * houses, and the big tree over Santa, whose lights run while the session works.
 */
function village(
  s: Ctx,
  { x0, x1, y0, y1 }: { x0: number; x1: number; y0: number; y1: number },
  k: number,
  middle: number,
  { now, busy }: Pick<Scene, "now" | "busy">,
  pictures: Pictures,
): void {
  // From far away its things are as large as from near: they grow at a doubling.
  const z = 2 ** Math.max(Math.round(-Math.log2(k)), 0);
  const land = (x: number) => y1 + hill(x, z);
  /** Everything that stands there, in its places. */
  const row = (step: number, draw: (x: number, i: number) => void) => {
    for (let i = Math.floor(x0 / step / z) - 1; i * step * z < x1 + step * z; i++)
      draw(i * step * z, i);
  };
  const step = 14 * z;
  const edge = () => {
    for (let x = Math.floor(x0 / step) * step; x < x1 + step; x += step) s.lineTo(x, land(x));
  };
  s.save();
  s.beginPath();
  s.moveTo(x0, y0);
  edge();
  s.lineTo(x1 + step, y0);
  s.closePath();
  s.clip();
  s.globalAlpha = 1;
  const sky = s.createLinearGradient(0, y1 - 230 * z, 0, y1 + 8 * z);
  sky.addColorStop(0, "#060d20");
  sky.addColorStop(0.6, "#12254a");
  sky.addColorStop(1, "#31508a");
  s.fillStyle = sky;
  s.fillRect(x0, y0, x1 - x0, y1 + 14 * z - y0);
  row(43, (x, i) => {
    s.globalAlpha = 0.3 + 0.6 * dice(i, 61);
    const y = y1 - (60 + 170 * dice(i, 62)) * z;
    oval(s, SNOW, x + dice(i, 63) * 40 * z, y, (0.6 + 0.6 * dice(i, 64)) * z);
  });
  // Northern lights: curtains that wave while the session works.
  s.globalCompositeOperation = "lighter";
  for (let n = 0; n < AURORA.length; n++)
    row(12, (x, i) => {
      const at = x / z;
      const wave =
        Math.sin(at / 130 + n * 2 + now / 5200) + 0.5 * Math.sin(at / 57 - now / 3900 + n);
      const seen = 0.5 + 0.5 * Math.sin(at / 210 + n * 2.4 + now / 8000);
      const foot = y1 - (62 + n * 17 + wave * 13) * z;
      const high = (48 + 24 * dice(i, n, 65)) * z;
      s.globalAlpha = seen;
      s.drawImage(pictures.curtains[n] as HTMLCanvasElement, x, foot - high, 12.4 * z, high);
    });
  s.globalCompositeOperation = "source-over";
  s.globalAlpha = 1;
  const moon = { x: middle + 250 * z, y: y1 - 88 * z };
  light(s, moon, 100 * z, "#fff4cf", 0.5);
  oval(s, "#fff6da", moon.x, moon.y, 17 * z);
  for (const [x, y, r] of [
    [-5, -4, 3.6],
    [5, 4, 4.4],
    [4, -8, 2.2],
  ] as const)
    oval(s, "#ece0b8", moon.x + x * z, moon.y + y * z, r * z);
  // Hills far away, then the wood behind the houses.
  for (const [tone, high, wide] of [
    ["#29447a", 30, 95],
    ["#20376a", 17, 61],
  ] as const) {
    s.fillStyle = tone;
    s.beginPath();
    s.moveTo(x0, y1 + 20 * z);
    for (let x = Math.floor(x0 / step) * step; x < x1 + step; x += step)
      s.lineTo(x, y1 - (high + Math.sin(x / z / wide) * 9 + Math.sin(x / z / wide / 0.37) * 4) * z);
    s.lineTo(x1 + step, y1 + 20 * z);
    s.closePath();
    s.fill();
  }
  row(23, (x, i) => {
    const at = x + dice(i, 71) * 14 * z;
    stand(s, pictures.far, at, land(at) + 3 * z, (24 + 16 * dice(i, 72)) * z);
  });
  row(150, (x, i) => {
    const at = x + dice(i, 73) * 70 * z;
    if (Math.abs(at - middle) > 52 * z) cottage(s, at, land(at) + z, z, i, now, busy);
  });
  row(67, (x, i) => {
    const at = x + dice(i, 74) * 40 * z;
    if (dice(i, 75) < 0.35 || Math.abs(at - middle) < 40 * z) return;
    stand(s, pictures.near, at, land(at) + 6 * z, (30 + 18 * dice(i, 76)) * z);
  });
  s.restore();
  // The edge of the snow.
  s.lineCap = "butt";
  s.beginPath();
  edge();
  s.strokeStyle = "#8fb0dc";
  s.lineWidth = 3 * z;
  s.stroke();
  bigTree(s, middle, land(middle) + 5 * z, z, now, busy);
}

/** The tree of the village, with a star on top. */
function bigTree(s: Ctx, x: number, y: number, z: number, now: number, busy: number): void {
  s.save();
  s.translate(x, y);
  s.scale(z, z);
  s.lineCap = "round";
  light(s, { x: 0, y: -44 }, 95, GOLD, 0.16 + 0.2 * busy);
  box(s, "#4a2f22", -4, -10, 8, 12);
  const steps = 5;
  for (let i = 0; i < steps; i++) {
    const [foot, half, top] = [-8 - i * 15, 34 - i * 6, -34 - i * 15];
    shape(s, "#0f4a34", [
      0,
      top,
      half,
      foot,
      half * 0.5,
      foot + 3,
      0,
      foot + 4,
      -half * 0.5,
      foot + 3,
      -half,
      foot,
    ]);
    shape(s, FIR, [0, top, half * 0.55, foot - 1, 0, foot + 1, -half * 0.5, foot, -half, foot - 1]);
    line(s, SNOW, 2, [-half, foot - 0.6, -half * 0.72, foot + 0.6]);
    line(s, SNOW, 2, [half, foot - 0.6, half * 0.72, foot + 0.6]);
  }
  const turn = Math.floor(now / 420);
  for (let i = 0; i < steps; i++) {
    const [foot, half] = [-11 - i * 15, 28 - i * 5.4];
    const count = 5 - Math.floor(i * 0.7);
    for (let n = 0; n < count; n++) {
      const u = count > 1 ? n / (count - 1) : 0.5;
      const at = { x: -half + 2 * half * u, y: foot + Math.sin(u * Math.PI) * 4 - (1 - u) * 3 };
      const tone = BULBS[(n + i) % 4] ?? GOLD;
      const on = busy > 0.5 && (n + i + turn) % 2 === 0;
      if (on) light(s, at, 8, tone, 0.9);
      oval(s, on ? mix(tone, WHITE, 0.4) : mix(tone, DEEP, 0.2), at.x, at.y, 1.9);
    }
  }
  light(s, { x: 0, y: -98 }, 26, GOLD, 0.45 + 0.45 * busy);
  s.fillStyle = "#ffe48f";
  s.beginPath();
  for (let i = 0; i < 10; i++) {
    const [a, far] = [(i / 10) * TURN - Math.PI / 2, i % 2 ? 3.4 : 8];
    s.lineTo(Math.cos(a) * far, -98 + Math.sin(a) * far);
  }
  s.closePath();
  s.fill();
  oval(s, "#8fb0dc", 0, 2, 22, 4);
  s.restore();
}
