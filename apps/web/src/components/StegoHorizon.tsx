import { useId, useSyncExternalStore } from "react";

import { DuskLandscape } from "./DuskLandscape";
import "./StegoHorizon.css";

export type StegoHorizonVariant = "hero" | "banner" | "strip";

type Point = readonly [number, number];
type CubicSegment = readonly [Point, Point, Point, Point];
type Tone = "navy" | "azure" | "sky" | "ice" | "frost" | "glint";
type DotPaths = Record<Tone, string>;

type CometSpec = {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly headRadius: number;
  readonly bloomLength: number;
  readonly tailLength: number;
  readonly pitch: number;
  readonly seed: number;
  readonly toneShift: number;
};

type CompiledComet = {
  readonly spec: CometSpec;
  readonly headPath: string;
  readonly tailPath: string;
  readonly tailHighlightPath: string;
  readonly dots: DotPaths;
};

type WaveArtwork = {
  readonly regionPath: string;
  readonly linePath: string;
  readonly dots: DotPaths;
};

const TONES = ["navy", "azure", "sky", "ice", "frost", "glint"] as const;

const HERO_WIDTH = 1200;
const HERO_HEIGHT = 900;
const BANNER_WIDTH = 960;
const BANNER_HEIGHT = 240;
const STRIP_WIDTH = 480;
const STRIP_HEIGHT = 104;

const HERO_COMET_SPECS: readonly CometSpec[] = [
  {
    x: 48,
    y: 820,
    angle: -38,
    headRadius: 27,
    bloomLength: 132,
    tailLength: 268,
    pitch: 4.35,
    seed: 17,
    toneShift: -0.08,
  },
  {
    x: 158,
    y: 884,
    angle: -38,
    headRadius: 18,
    bloomLength: 108,
    tailLength: 238,
    pitch: 4.2,
    seed: 29,
    toneShift: 0.02,
  },
  {
    x: 132,
    y: 742,
    angle: -38,
    headRadius: 13,
    bloomLength: 88,
    tailLength: 176,
    pitch: 4,
    seed: 43,
    toneShift: -0.02,
  },
  {
    x: -18,
    y: 900,
    angle: -38,
    headRadius: 15,
    bloomLength: 94,
    tailLength: 204,
    pitch: 4.1,
    seed: 59,
    toneShift: 0.07,
  },
  {
    x: 984,
    y: 282,
    angle: -38,
    headRadius: 25,
    bloomLength: 126,
    tailLength: 262,
    pitch: 4.35,
    seed: 71,
    toneShift: 0.1,
  },
  {
    x: 910,
    y: 164,
    angle: -38,
    headRadius: 18,
    bloomLength: 104,
    tailLength: 232,
    pitch: 4.2,
    seed: 83,
    toneShift: 0.04,
  },
  {
    x: 1088,
    y: 334,
    angle: -38,
    headRadius: 15,
    bloomLength: 94,
    tailLength: 216,
    pitch: 4.05,
    seed: 97,
    toneShift: 0.15,
  },
  {
    x: 962,
    y: 92,
    angle: -38,
    headRadius: 11,
    bloomLength: 76,
    tailLength: 164,
    pitch: 3.9,
    seed: 109,
    toneShift: 0.12,
  },
];

const NARROW_HERO_COMET_SPECS: readonly CometSpec[] = [
  {
    x: 370,
    y: 850,
    angle: -38,
    headRadius: 17,
    bloomLength: 104,
    tailLength: 190,
    pitch: 4.15,
    seed: 127,
    toneShift: -0.04,
  },
  {
    x: 382,
    y: 735,
    angle: -38,
    headRadius: 10,
    bloomLength: 72,
    tailLength: 132,
    pitch: 3.95,
    seed: 139,
    toneShift: 0.03,
  },
  {
    x: 452,
    y: 910,
    angle: -38,
    headRadius: 12,
    bloomLength: 82,
    tailLength: 170,
    pitch: 4,
    seed: 151,
    toneShift: 0.08,
  },
  {
    x: 804,
    y: 238,
    angle: -38,
    headRadius: 16,
    bloomLength: 102,
    tailLength: 200,
    pitch: 4.15,
    seed: 163,
    toneShift: 0.1,
  },
  {
    x: 734,
    y: 150,
    angle: -38,
    headRadius: 12,
    bloomLength: 84,
    tailLength: 172,
    pitch: 4,
    seed: 173,
    toneShift: 0.06,
  },
  {
    x: 820,
    y: 82,
    angle: -38,
    headRadius: 9,
    bloomLength: 64,
    tailLength: 120,
    pitch: 3.85,
    seed: 181,
    toneShift: 0.14,
  },
];

const BANNER_WAVE_SEGMENTS: readonly CubicSegment[] = [
  [
    [382, -8],
    [470, 4],
    [492, 74],
    [580, 78],
  ],
  [
    [580, 78],
    [664, 82],
    [680, 18],
    [758, 26],
  ],
  [
    [758, 26],
    [838, 34],
    [878, 128],
    [960, 164],
  ],
];

const STRIP_WAVE_SEGMENTS: readonly CubicSegment[] = [
  [
    [196, -6],
    [250, 2],
    [262, 38],
    [314, 40],
  ],
  [
    [314, 40],
    [360, 42],
    [370, 12],
    [408, 16],
  ],
  [
    [408, 16],
    [442, 20],
    [456, 58],
    [480, 72],
  ],
];

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function smoothstep(edge0: number, edge1: number, value: number) {
  const amount = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return amount * amount * (3 - 2 * amount);
}

function num(value: number) {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : `${rounded}`;
}

function hash01(seed: number, x: number, y: number, salt = 0) {
  let h = Math.imul(seed + 0x9e3779b9, 0x85ebca6b);
  h ^= Math.imul(x + 0xc2b2ae35 + salt * 101, 0x27d4eb2f);
  h ^= Math.imul(y + 0x165667b1 - salt * 57, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function emptyDotPaths(): DotPaths {
  return {
    navy: "",
    azure: "",
    sky: "",
    ice: "",
    frost: "",
    glint: "",
  };
}

function circlePath(cx: number, cy: number, radiusValue: number) {
  const radius = num(radiusValue);
  const diameter = num(radiusValue * 2);
  const negativeDiameter = num(-radiusValue * 2);
  return `M${num(cx - radiusValue)} ${num(cy)}a${radius} ${radius} 0 1 0 ${diameter} 0a${radius} ${radius} 0 1 0 ${negativeDiameter} 0`;
}

function cometHalfHeight(spec: CometSpec, x: number) {
  if (x < 0) return Math.sqrt(Math.max(0, spec.headRadius * spec.headRadius - x * x));
  const amount = smoothstep(0, 1, clamp(x / spec.bloomLength, 0, 1));
  return spec.headRadius * (1 - 0.74 * amount);
}

function toneForWave(value: number): Tone {
  if (value < 0.24) return "navy";
  if (value < 0.46) return "azure";
  if (value < 0.68) return "sky";
  if (value < 0.87) return "ice";
  return "frost";
}

function cometTone(axial: number, centerRatio: number, hash: number, toneShift: number): Tone {
  if (hash > 0.955 && centerRatio > 0.42 && axial < 0.78) return "glint";
  const value = clamp(axial + toneShift + (hash - 0.5) * 0.16, 0, 1);
  if (value < 0.15) return "navy";
  if (value < 0.3) return "azure";
  if (value < 0.5) return "sky";
  if (value < 0.74) return "ice";
  return "frost";
}

function cometDots(spec: CometSpec): DotPaths {
  const paths = emptyDotPaths();
  const rowStep = spec.pitch * 0.866;
  const rowCount = Math.ceil((spec.headRadius * 1.2) / rowStep) + 2;
  const firstColumn = Math.floor((-spec.headRadius - spec.pitch) / spec.pitch);
  const lastColumn = Math.ceil((spec.bloomLength + spec.pitch) / spec.pitch);

  for (let row = -rowCount; row <= rowCount; row += 1) {
    const offset = row % 2 === 0 ? 0 : spec.pitch / 2;
    for (let column = firstColumn; column <= lastColumn; column += 1) {
      const jitterX = (hash01(spec.seed, column, row, 1) - 0.5) * spec.pitch * 0.16;
      const jitterY = (hash01(spec.seed, column, row, 2) - 0.5) * spec.pitch * 0.16;
      const x = column * spec.pitch + offset + jitterX;
      const y = row * rowStep + jitterY;
      if (x < -spec.headRadius || x > spec.bloomLength) continue;
      const halfHeight = cometHalfHeight(spec, x);
      if (halfHeight <= 0 || Math.abs(y) > halfHeight * 0.94) continue;

      const axial = clamp((x + spec.headRadius) / (spec.bloomLength + spec.headRadius), 0, 1);
      const centerRatio = clamp(1 - Math.abs(y) / halfHeight, 0, 1);
      const breakup = smoothstep(0.56, 0.98, axial);
      const breakupHash = hash01(spec.seed, column, row, 3);
      if (breakupHash < breakup * 0.38) continue;

      const density = clamp((1 - axial * 0.68) * (0.5 + centerRatio * 0.5), 0, 1);
      const radius = 0.44 + (spec.pitch * 0.52 - 0.44) * density;
      const tone = cometTone(axial, centerRatio, hash01(spec.seed, column, row, 4), spec.toneShift);
      paths[tone] += circlePath(x, y, radius);
    }
  }

  return paths;
}

function taperedHeadPath(spec: CometSpec) {
  const steps = 28;
  const top: Point[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const x = -spec.headRadius + ((spec.bloomLength + spec.headRadius) * index) / steps;
    top.push([x, -cometHalfHeight(spec, x)]);
  }

  const first = top[0];
  if (!first) return "";
  let d = `M${num(first[0])} ${num(first[1])}`;
  for (const [x, y] of top.slice(1)) {
    d += `L${num(x)} ${num(y)}`;
  }
  for (let index = top.length - 1; index >= 0; index -= 1) {
    const point = top[index];
    if (!point) continue;
    d += `L${num(point[0])} ${num(-point[1])}`;
  }
  return `${d}Z`;
}

function tailPath(spec: CometSpec) {
  const start = spec.bloomLength * 0.46;
  const end = spec.tailLength;
  const width = Math.max(2.2, spec.headRadius * 0.42);
  const span = end - start;
  return [
    `M${num(start)} ${num(-width / 2)}`,
    `C${num(start + span * 0.28)} ${num(-width * 0.34)} ${num(end - span * 0.15)} ${num(
      -width * 0.07,
    )} ${num(end)} 0`,
    `C${num(end - span * 0.15)} ${num(width * 0.07)} ${num(start + span * 0.28)} ${num(
      width * 0.34,
    )} ${num(start)} ${num(width / 2)}`,
    `Q${num(start - width * 0.32)} 0 ${num(start)} ${num(-width / 2)}Z`,
  ].join("");
}

function tailHighlightPath(spec: CometSpec) {
  const start = spec.bloomLength * 0.58;
  const end = spec.tailLength * 0.86;
  const span = end - start;
  return `M${num(start)} 0C${num(start + span * 0.36)} ${num(-spec.headRadius * 0.025)} ${num(
    end - span * 0.24,
  )} ${num(spec.headRadius * 0.018)} ${num(end)} 0`;
}

function compileComet(spec: CometSpec): CompiledComet {
  return {
    spec,
    headPath: taperedHeadPath(spec),
    tailPath: tailPath(spec),
    tailHighlightPath: tailHighlightPath(spec),
    dots: cometDots(spec),
  };
}

const HERO_COMETS = HERO_COMET_SPECS.map(compileComet);
const NARROW_HERO_COMETS = NARROW_HERO_COMET_SPECS.map(compileComet);

function cubicPoint(segment: CubicSegment, amount: number): Point {
  const [p0, p1, p2, p3] = segment;
  const inverse = 1 - amount;
  const a = inverse * inverse * inverse;
  const b = 3 * inverse * inverse * amount;
  const c = 3 * inverse * amount * amount;
  const d = amount * amount * amount;
  return [
    a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
    a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
  ];
}

function sampleBoundary(segments: readonly CubicSegment[]) {
  const points: Point[] = [];
  for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
    const segment = segments[segmentIndex];
    if (!segment) continue;
    const steps = 30;
    for (let step = segmentIndex === 0 ? 0 : 1; step <= steps; step += 1) {
      points.push(cubicPoint(segment, step / steps));
    }
  }
  return points;
}

function cubicLinePath(segments: readonly CubicSegment[]) {
  const firstSegment = segments[0];
  const first = firstSegment?.[0];
  if (!first) return "";
  let d = `M${num(first[0])} ${num(first[1])}`;
  for (const segment of segments) {
    const [, control1, control2, end] = segment;
    d += `C${num(control1[0])} ${num(control1[1])} ${num(control2[0])} ${num(control2[1])} ${num(
      end[0],
    )} ${num(end[1])}`;
  }
  return d;
}

function waveRegionPath(segments: readonly CubicSegment[], width: number) {
  const firstSegment = segments[0];
  const first = firstSegment?.[0];
  if (!first) return "";
  return `${cubicLinePath(segments)}L${num(width)} 0L${num(first[0])} 0Z`;
}

function pointInPolygon(x: number, y: number, polygon: readonly Point[]) {
  let inside = false;
  for (
    let index = 0, previous = polygon.length - 1;
    index < polygon.length;
    previous = index, index += 1
  ) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    if (!currentPoint || !previousPoint) continue;
    const crosses =
      currentPoint[1] > y !== previousPoint[1] > y &&
      x <
        ((previousPoint[0] - currentPoint[0]) * (y - currentPoint[1])) /
          (previousPoint[1] - currentPoint[1]) +
          currentPoint[0];
    if (crosses) inside = !inside;
  }
  return inside;
}

function distanceToSegmentSquared(x: number, y: number, start: Point, end: Point) {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const amount =
    lengthSquared === 0
      ? 0
      : clamp(((x - start[0]) * dx + (y - start[1]) * dy) / lengthSquared, 0, 1);
  const px = start[0] + dx * amount;
  const py = start[1] + dy * amount;
  return (x - px) * (x - px) + (y - py) * (y - py);
}

function distanceToPolyline(x: number, y: number, points: readonly Point[]) {
  let minimum = Number.POSITIVE_INFINITY;
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (!start || !end) continue;
    minimum = Math.min(minimum, distanceToSegmentSquared(x, y, start, end));
  }
  return Math.sqrt(minimum);
}

function waveDots(
  segments: readonly CubicSegment[],
  width: number,
  height: number,
  pitch: number,
  seed: number,
  toneShift: number,
): DotPaths {
  const boundary = sampleBoundary(segments);
  const first = boundary[0];
  if (!first) return emptyDotPaths();
  const polygon = [...boundary, [width, 0] as Point, [first[0], 0] as Point];
  const paths = emptyDotPaths();
  const rowStep = pitch * 0.866;
  const rowCount = Math.ceil(height / rowStep) + 1;
  const firstColumn = Math.floor((first[0] - pitch) / pitch);
  const lastColumn = Math.ceil((width + pitch) / pitch);

  for (let row = 0; row <= rowCount; row += 1) {
    const offset = row % 2 === 0 ? 0 : pitch / 2;
    for (let column = firstColumn; column <= lastColumn; column += 1) {
      const jitterX = (hash01(seed, column, row, 11) - 0.5) * pitch * 0.12;
      const jitterY = (hash01(seed, column, row, 12) - 0.5) * pitch * 0.12;
      const x = column * pitch + offset + jitterX;
      const y = row * rowStep + jitterY;
      if (!pointInPolygon(x, y, polygon)) continue;
      const distance = distanceToPolyline(x, y, boundary);
      if (distance < 4 && hash01(seed, column, row, 13) < 0.24) continue;

      const depth = clamp(distance / 58, 0, 1);
      const radius = 0.42 + (pitch * 0.56 - 0.42) * Math.pow(depth, 0.72);
      const horizontal = clamp((x - first[0]) / Math.max(1, width - first[0]), 0, 1);
      const vertical = clamp(1 - y / Math.max(1, height * 0.78), 0, 1);
      const hash = hash01(seed, column, row, 14);
      const colorValue = clamp(
        horizontal * 0.68 + vertical * 0.32 + (hash - 0.5) * 0.11 + toneShift,
        0,
        1,
      );
      const tone =
        hash01(seed, column, row, 15) > 0.962 && depth > 0.34 ? "glint" : toneForWave(colorValue);
      paths[tone] += circlePath(x, y, radius);
    }
  }

  return paths;
}

function buildWave(
  segments: readonly CubicSegment[],
  width: number,
  height: number,
  pitch: number,
  seed: number,
  toneShift: number,
): WaveArtwork {
  return {
    regionPath: waveRegionPath(segments, width),
    linePath: cubicLinePath(segments),
    dots: waveDots(segments, width, height, pitch, seed, toneShift),
  };
}

const BANNER_WAVE = buildWave(BANNER_WAVE_SEGMENTS, BANNER_WIDTH, BANNER_HEIGHT, 4.7, 131, 0);
const STRIP_WAVE = buildWave(STRIP_WAVE_SEGMENTS, STRIP_WIDTH, STRIP_HEIGHT, 4.7, 149, 0.03);

function CometArt({ comet, tailId }: { readonly comet: CompiledComet; readonly tailId: string }) {
  const { spec } = comet;
  return (
    <g transform={`translate(${spec.x} ${spec.y}) rotate(${spec.angle})`}>
      <path data-sh-fill="comet-mist" d={comet.headPath} opacity="0.2" />
      <path d={comet.tailPath} fill={`url(#${tailId})`} opacity="0.96" />
      {TONES.map((tone) =>
        comet.dots[tone] ? (
          <path key={tone} data-sh-fill={`comet-${tone}`} d={comet.dots[tone]} opacity="0.94" />
        ) : null,
      )}
      <path
        data-sh-stroke="comet-contour"
        d={comet.headPath}
        fill="none"
        opacity="0.2"
        strokeWidth="0.8"
      />
      <path
        data-sh-stroke="comet-glint"
        d={comet.tailHighlightPath}
        fill="none"
        opacity="0.44"
        strokeLinecap="round"
        strokeWidth="0.75"
      />
    </g>
  );
}

function WaveDots({ dots, prefix }: { readonly dots: DotPaths; readonly prefix: string }) {
  return (
    <>
      {TONES.map((tone) =>
        dots[tone] ? (
          <path key={tone} data-sh-fill={`${prefix}-${tone}`} d={dots[tone]} opacity="0.95" />
        ) : null,
      )}
    </>
  );
}

function WaveArt({
  artwork,
  clipId,
  prefix,
}: {
  readonly artwork: WaveArtwork;
  readonly clipId: string;
  readonly prefix: string;
}) {
  return (
    <g clipPath={`url(#${clipId})`}>
      <g data-sh-density="detail">
        <WaveDots dots={artwork.dots} prefix={prefix} />
      </g>
      <path
        data-sh-stroke="wave-ice"
        d={artwork.linePath}
        fill="none"
        opacity="0.3"
        strokeLinecap="round"
        strokeWidth="7"
        transform="translate(8 -5)"
      />
      <path
        data-sh-stroke="wave-sky"
        d={artwork.linePath}
        fill="none"
        opacity="0.76"
        strokeLinecap="round"
        strokeWidth="2.2"
      />
      <path
        data-sh-stroke="wave-glint"
        d={artwork.linePath}
        fill="none"
        opacity="0.62"
        strokeLinecap="round"
        strokeWidth="0.9"
        transform="translate(-4 4)"
      />
    </g>
  );
}

function HeroArt({ idPrefix }: { readonly idPrefix: string }) {
  const skyId = `${idPrefix}-hero-sky`;
  const veilId = `${idPrefix}-hero-veil`;
  const tailId = `${idPrefix}-hero-tail`;

  return (
    <svg
      data-stego-horizon-art=""
      fill="none"
      preserveAspectRatio="xMidYMax slice"
      shapeRendering="geometricPrecision"
      viewBox={`0 0 ${HERO_WIDTH} ${HERO_HEIGHT}`}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={skyId} x1="0" y1="0" x2="0" y2="900" gradientUnits="userSpaceOnUse">
          <stop data-sh-stop="sky-top" offset="0" />
          <stop data-sh-stop="sky-mid" offset="0.56" />
          <stop data-sh-stop="sky-low" offset="1" />
        </linearGradient>
        <radialGradient
          id={veilId}
          cx="0"
          cy="0"
          r="1"
          gradientTransform="translate(600 438) scale(438 316)"
          gradientUnits="userSpaceOnUse"
        >
          <stop data-sh-stop="veil" offset="0" stopOpacity="0.96" />
          <stop data-sh-stop="veil" offset="0.58" stopOpacity="0.82" />
          <stop data-sh-stop="veil" offset="1" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={tailId} x1="0" y1="0" x2="1" y2="0">
          <stop data-sh-stop="comet-navy" offset="0" />
          <stop data-sh-stop="comet-azure" offset="0.34" />
          <stop data-sh-stop="comet-sky" offset="0.64" />
          <stop data-sh-stop="comet-ice" offset="0.88" />
          <stop data-sh-stop="comet-frost" offset="1" />
        </linearGradient>
      </defs>

      <rect width="1200" height="900" fill={`url(#${skyId})`} />
      <g data-sh-density="detail">
        {HERO_COMETS.map((comet) => (
          <CometArt comet={comet} key={comet.spec.seed} tailId={tailId} />
        ))}
        <g data-sh-width="narrow">
          {NARROW_HERO_COMETS.map((comet) => (
            <CometArt comet={comet} key={comet.spec.seed} tailId={tailId} />
          ))}
        </g>
      </g>
      <rect width="1200" height="900" fill={`url(#${veilId})`} />
    </svg>
  );
}

function BannerArt({ idPrefix }: { readonly idPrefix: string }) {
  const skyId = `${idPrefix}-banner-sky`;
  const clearId = `${idPrefix}-banner-clear`;
  const clipId = `${idPrefix}-banner-wave-clip`;

  return (
    <svg
      data-stego-horizon-art=""
      fill="none"
      preserveAspectRatio="xMaxYMid slice"
      shapeRendering="geometricPrecision"
      viewBox={`0 0 ${BANNER_WIDTH} ${BANNER_HEIGHT}`}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={skyId} x1="0" y1="0" x2="0" y2="240" gradientUnits="userSpaceOnUse">
          <stop data-sh-stop="sky-top" offset="0" />
          <stop data-sh-stop="sky-mid" offset="0.54" />
          <stop data-sh-stop="sky-low" offset="1" />
        </linearGradient>
        <linearGradient id={clearId} x1="0" y1="0" x2="960" y2="0" gradientUnits="userSpaceOnUse">
          <stop data-sh-stop="veil" offset="0" stopOpacity="0.99" />
          <stop data-sh-stop="veil" offset="0.48" stopOpacity="0.94" />
          <stop data-sh-stop="veil" offset="0.66" stopOpacity="0.48" />
          <stop data-sh-stop="veil" offset="0.8" stopOpacity="0" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={BANNER_WAVE.regionPath} />
        </clipPath>
      </defs>

      <rect width="960" height="240" fill={`url(#${skyId})`} />
      <WaveArt artwork={BANNER_WAVE} clipId={clipId} prefix="wave" />
      <rect width="960" height="240" fill={`url(#${clearId})`} />
    </svg>
  );
}

function StripArt({ idPrefix }: { readonly idPrefix: string }) {
  const skyId = `${idPrefix}-strip-sky`;
  const clearId = `${idPrefix}-strip-clear`;
  const clipId = `${idPrefix}-strip-wave-clip`;

  return (
    <svg
      data-stego-horizon-art=""
      fill="none"
      preserveAspectRatio="xMaxYMid slice"
      shapeRendering="geometricPrecision"
      viewBox={`0 0 ${STRIP_WIDTH} ${STRIP_HEIGHT}`}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={skyId} x1="0" y1="0" x2="0" y2="104" gradientUnits="userSpaceOnUse">
          <stop data-sh-stop="sky-top" offset="0" />
          <stop data-sh-stop="sky-mid" offset="0.56" />
          <stop data-sh-stop="sky-low" offset="1" />
        </linearGradient>
        <linearGradient id={clearId} x1="0" y1="0" x2="480" y2="0" gradientUnits="userSpaceOnUse">
          <stop data-sh-stop="veil" offset="0" stopOpacity="0.99" />
          <stop data-sh-stop="veil" offset="0.5" stopOpacity="0.94" />
          <stop data-sh-stop="veil" offset="0.72" stopOpacity="0" />
        </linearGradient>
        <clipPath id={clipId}>
          <path d={STRIP_WAVE.regionPath} />
        </clipPath>
      </defs>

      <rect width="480" height="104" fill={`url(#${skyId})`} />
      <WaveArt artwork={STRIP_WAVE} clipId={clipId} prefix="wave" />
      <rect width="480" height="104" fill={`url(#${clearId})`} />
    </svg>
  );
}

function readStegoDuskEnabled(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.stegoDusk === "true";
}

function subscribeToStegoDuskEnabled(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-stego-dusk"],
  });
  return () => observer.disconnect();
}

function HeroHorizonArt({ idPrefix }: { readonly idPrefix: string }) {
  const duskEnabled = useSyncExternalStore(
    subscribeToStegoDuskEnabled,
    readStegoDuskEnabled,
    readStegoDuskEnabled,
  );
  return duskEnabled ? <DuskLandscape /> : <HeroArt idPrefix={idPrefix} />;
}

export function StegoHorizon({ variant }: { readonly variant: StegoHorizonVariant }) {
  const idPrefix = useId().replaceAll(":", "");

  return (
    <div aria-hidden="true" data-stego-horizon={variant}>
      {variant === "hero" ? (
        <HeroHorizonArt idPrefix={idPrefix} />
      ) : variant === "banner" ? (
        <BannerArt idPrefix={idPrefix} />
      ) : (
        <StripArt idPrefix={idPrefix} />
      )}
    </div>
  );
}
