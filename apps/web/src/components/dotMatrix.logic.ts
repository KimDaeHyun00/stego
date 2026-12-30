/** What a dot-matrix mark can say. The first group moves until something changes. */
export type DotMatrixMark =
  | "working"
  | "thinking"
  | "writing"
  | "scanning"
  | "running"
  | "team"
  | "merging"
  | "connecting"
  | "queued"
  | "scheduled"
  | "approve"
  | "answer"
  | "paused"
  | "done"
  | "failed"
  | "problem"
  | "stopped"
  | "cancelled"
  /** Nothing to do for now: the one dot that the light of a working mark goes around. */
  | "resting"
  /** Its turn has not come: the field with no light in it. */
  | "idle";

const SIZE = 5;
const CENTER = 2;
/** A dot and the gap after it, in the 16 units a mark is wide. One unit is one pixel by default. */
const PITCH = 3;
const EDGE = 2;
/** A lit dot is a little larger than a dark one, the way a light looks. */
const DARK_DOT = 1.8;
const LIT_DOT = 2.5;
/** What joins two dots of a finished sign that touch only by their corners. */
const JOINT = 1.5;
const SHADES = 6;

/** How bright a dot is, from 0 to 1, `time` being how far the loop has come, from 0 to 1. */
type Level = (x: number, y: number, time: number) => number;

interface Drawing {
  readonly level: Level;
  /** The frames of a loop last 50ms each, or a multiple of it: see `BEAT_MS` in visibleAnimation.ts. */
  readonly frames: number;
  readonly ms: number;
  /** A drawing that plays once and stays on its last frame. */
  readonly once?: true;
  /** The frame that stands in for a loop where nothing may move. */
  readonly still?: number;
  /** How far down it sits, for a sign whose rows do not fill the field. */
  readonly drop?: number;
}

const fraction = (value: number) => value - Math.floor(value);

/** Where a dot sits clockwise around the center, from 0 at the top. */
const turnOf = (x: number, y: number) =>
  fraction(Math.atan2(x - CENTER, CENTER - y) / (2 * Math.PI));

/** Lit as the light passes, then fading over `length` of the loop. */
const trail = (since: number, length: number) => Math.max(0, 1 - since / length) ** 1.6;

/** A light that comes and goes, brightest in the middle of `length`. */
const swell = (since: number, length: number) =>
  since >= length ? 0 : Math.sin((since / length) * Math.PI) ** 2;

const glyph = (...rows: ReadonlyArray<string>) => {
  const order = new Map<number, number>();
  rows.forEach((row, y) => {
    [...row].forEach((dot, x) => {
      if (dot !== ".") order.set(y * SIZE + x, dot === "x" ? 0 : Number(dot));
    });
  });
  return (x: number, y: number) => (x < 0 || x >= SIZE ? null : (order.get(y * SIZE + x) ?? null));
};

/** Draws a glyph dot by dot, in the order its digits give, each dot flaring as it lands. */
function drawn(order: (x: number, y: number) => number | null, last: number): Drawing {
  const frames = last + 6;
  return {
    frames,
    ms: frames * 45,
    once: true,
    level: (x, y, time) => {
      const turn = order(x, y);
      if (turn === null) return 0;
      return Math.round(time * frames) >= turn ? 1 : 0;
    },
  };
}

const question = glyph(".xxx.", "...x.", "..x..", ".....", "..2..");
const beacon = glyph("..2..", ".212.", "21012", ".212.", "..2..");
const prompt = glyph("x....", ".x...", "..x..", ".x...", "x..22");
const bars = glyph(".x.x.", ".x.x.", ".x.x.", ".x.x.", ".x.x.");
const face = glyph(".xxx.", "x...x", "x...x", "x...x", ".xxx.");
const lines = [5, 3, 4, 5, 2] as const;
const branch = glyph("0...0", ".1.1.", "..2..", "..3..", "..4..");

/** Every dot goes on its own time, so the field reads as many things at once. */
const spark = (x: number, y: number) => fraction(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453);

const drawings: Record<DotMatrixMark, Drawing> = {
  // A light sweeps clockwise around a steady center.
  working: {
    frames: 32,
    ms: 1600,
    still: 0,
    level: (x, y, time) =>
      x === CENTER && y === CENTER ? 0.55 : trail(fraction(time - turnOf(x, y)), 0.52),
  },
  // A wave crosses from corner to corner, then rests.
  thinking: {
    frames: 38,
    ms: 1900,
    still: 17,
    level: (x, y, time) => swell(fraction(time - (x + y) * 0.07), 0.44),
  },
  // Lines are written, one after the other.
  writing: {
    frames: 25,
    ms: 2500,
    still: 20,
    level: (x, y, time) => {
      if (x >= lines[y]!) return 0;
      const place = lines.slice(0, y).reduce<number>((sum, length) => sum + length, 0) + x;
      const at = time * 25;
      if (at < place) return 0;
      if (at < place + 1) return 1;
      return at > 22 ? 0.25 : 0.72;
    },
  },
  // A bar reads across and back.
  scanning: {
    frames: 40,
    ms: 2000,
    still: 10,
    level: (x, _y, time) => {
      const place = (1 - Math.cos(time * 2 * Math.PI)) * 2;
      return Math.max(0, 1 - Math.abs(place - x) / 1.5) ** 1.3;
    },
  },
  // A prompt with its cursor blinking.
  running: {
    frames: 12,
    ms: 1200,
    still: 0,
    level: (x, y, time) => {
      const part = prompt(x, y);
      if (part === null) return 0;
      return part === 0 ? 0.85 : time < 0.55 ? 1 : 0.12;
    },
  },
  // Many small lights, each on its own time.
  team: {
    frames: 44,
    ms: 2200,
    still: 14,
    level: (x, y, time) =>
      Math.max(
        swell(fraction(time - spark(x, y)), 0.3),
        swell(fraction(time - spark(y + 3, x + 7)), 0.24),
      ),
  },
  // Two branches run into one.
  merging: {
    frames: 30,
    ms: 1500,
    still: 13,
    level: (x, y, time) => {
      const place = branch(x, y);
      return place === null ? 0 : 0.3 + 0.7 * trail(fraction(time - place * 0.12), 0.5);
    },
  },
  // Rings leave the center, which stays lit so the field never goes dark between two of them.
  connecting: {
    frames: 36,
    ms: 1800,
    still: 11,
    level: (x, y, time) =>
      Math.max(
        x === CENTER && y === CENTER ? 0.55 : 0,
        swell(fraction(time - Math.hypot(x - CENTER, y - CENTER) * 0.16), 0.4),
      ),
  },
  // Three dots take turns, then wait.
  queued: {
    frames: 44,
    ms: 2200,
    still: 0,
    level: (x, y, time) =>
      y === CENTER && x % 2 === 0 ? 0.38 + 0.62 * swell(fraction(time - (x / 2) * 0.13), 0.34) : 0,
  },
  // A clock, its hand going around.
  scheduled: {
    frames: 8,
    ms: 8000,
    still: 1,
    level: (x, y, time) => {
      if (face(x, y) !== null) return 0.45;
      if (x === CENTER && y === CENTER) return 1;
      if (Math.abs(x - CENTER) > 1 || Math.abs(y - CENTER) > 1) return 0;
      return Math.round(turnOf(x, y) * 8) % 8 === Math.round(time * 8) % 8 ? 1 : 0;
    },
  },
  // A light that swells until someone looks.
  approve: {
    frames: 36,
    ms: 1800,
    still: 14,
    level: (x, y, time) => {
      const ring = beacon(x, y);
      if (ring === null) return 0;
      return ring === 0 ? 1 : 0.18 + 0.82 * swell(fraction(time - ring * 0.09), 0.56);
    },
  },
  // A question, its point blinking.
  answer: {
    frames: 18,
    ms: 1800,
    still: 0,
    level: (x, y, time) => {
      const part = question(x, y);
      if (part === null) return 0;
      return part === 0 ? 1 - 0.3 * swell(time, 1) : 1 - 0.85 * swell(time, 1);
    },
  },
  paused: {
    frames: 13,
    ms: 2600,
    still: 0,
    level: (x, y, time) => (bars(x, y) === null ? 0 : 1 - 0.5 * swell(time, 1)),
  },
  done: { ...drawn(glyph("....5", "...4.", "1.3..", ".2...", "....."), 5), drop: 1 },
  failed: drawn(glyph("2...2", ".1.1.", "..0..", ".1.1.", "2...2"), 2),
  problem: drawn(glyph("..0..", "..1..", "..2..", ".....", "..4.."), 4),
  stopped: drawn(glyph(".....", ".xxx.", ".xxx.", ".xxx.", "....."), 0),
  cancelled: drawn(glyph(".....", ".....", ".012.", ".....", "....."), 2),
  resting: {
    frames: 1,
    ms: 0,
    once: true,
    level: (x, y) => (x === CENTER && y === CENTER ? 0.5 : 0),
  },
  idle: { frames: 1, ms: 0, once: true, level: () => 0.2 },
};

export interface DotMatrixStrip {
  /** Every frame of the mark side by side, as a CSS image to use as a mask. */
  readonly image: string;
  readonly frames: number;
  readonly ms: number;
  readonly loops: boolean;
  /** The frame to show where nothing moves. */
  readonly still: number;
}

const cells = Array.from({ length: SIZE * SIZE }, (_, index) => ({
  x: index % SIZE,
  y: Math.floor(index / SIZE),
}));

const dotAt = (x: number, y: number, frame = 0) =>
  `M${frame * 16 + EDGE + x * PITCH} ${EDGE + y * PITCH}h0`;

/** The dots under every frame of a mark that moves, so it reads as a field with lights in it. */
const darkField = `<pattern id="d" width="16" height="16" patternUnits="userSpaceOnUse"><path stroke-width="${DARK_DOT}" stroke-opacity=".17" d="${cells
  .map(({ x, y }) => dotAt(x, y))
  .join("")}"/></pattern><path stroke="none" fill="url(#d)" d="M0 0h9999v16H0z"/>`;

const after = [
  [1, 0],
  [0, 1],
  [1, 1],
  [-1, 1],
] as const;

/** Joins the lit dots that lie next to each other, so a finished mark reads as one plain sign. */
function joints(lit: (x: number, y: number) => boolean, frame: number) {
  let straight = "";
  let slanted = "";
  for (const { x, y } of cells) {
    if (!lit(x, y)) continue;
    for (const [right, down] of after) {
      if (!lit(x + right, y + down)) continue;
      const line = `M${frame * 16 + EDGE + x * PITCH} ${EDGE + y * PITCH}l${right * PITCH} ${down * PITCH}`;
      if (right === 0 || down === 0) straight += line;
      else slanted += line;
    }
  }
  return { straight, slanted };
}

const strips = new Map<DotMatrixMark, DotMatrixStrip>();

/** The frames of a mark, drawn the first time it is asked for. */
export function dotMatrixStrip(mark: DotMatrixMark): DotMatrixStrip {
  const known = strips.get(mark);
  if (known !== undefined) return known;
  const { level, frames, ms, once = false, still = frames - 1, drop = 0 } = drawings[mark];
  const shades = Array.from({ length: SHADES }, () => "");
  let slants = "";
  for (let frame = 0; frame < frames; frame += 1) {
    for (const { x, y } of cells) {
      const shade = Math.round(Math.min(1, level(x, y, frame / frames)) * SHADES);
      if (shade > 0) shades[shade - 1] += dotAt(x, y, frame);
    }
    if (once) {
      const { straight, slanted } = joints((x, y) => level(x, y, frame / frames) === 1, frame);
      shades[SHADES - 1] += straight;
      slants += slanted;
    }
  }
  const lights = shades.map((dots, index) =>
    dots === "" ? "" : `<path stroke-opacity="${((index + 1) / SHADES).toFixed(2)}" d="${dots}"/>`,
  );
  const art = [
    once ? "" : darkField,
    ...lights,
    slants === "" ? "" : `<path stroke-width="${JOINT}" d="${slants}"/>`,
  ].join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${-drop} ${frames * 16} 16" preserveAspectRatio="none" fill="none" stroke="#000" stroke-width="${LIT_DOT}" stroke-linecap="round">${art}</svg>`;
  const strip: DotMatrixStrip = {
    image: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    frames,
    ms,
    loops: !once,
    still,
  };
  strips.set(mark, strip);
  return strip;
}
