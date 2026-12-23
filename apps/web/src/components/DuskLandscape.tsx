import { useId, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";

import "./DuskLandscape.css";

type Point = readonly [number, number];
type ContourTone = "lit" | "mid" | "shadow";
type DotPathGroups<Tone extends string> = Record<Tone, string[]>;
type ContourPaths = DotPathGroups<ContourTone>;
type SunTone = "core" | "mid" | "edge";
type SunDotPaths = DotPathGroups<SunTone>;

const WIDTH = 1200;
const HEIGHT = 170;
const SUN_SIZE = 160;
const SUN_CENTER = SUN_SIZE / 2;
const SUN_RADIUS = 76;
const CONTOUR_TONES = ["lit", "mid", "shadow"] as const;
const SUN_TONES = ["core", "mid", "edge"] as const;
const DOT_RADII = [0.3, 0.48, 0.7, 0.96, 1.28, 1.7] as const;

const FAR_RIDGE_POINTS: readonly Point[] = [
  [-40, 134],
  [0, 130],
  [45, 128],
  [90, 124],
  [140, 118],
  [185, 112],
  [230, 109],
  [280, 114],
  [330, 108],
  [380, 101],
  [430, 106],
  [470, 112],
  [520, 116],
  [570, 112],
  [620, 118],
  [670, 122],
  [720, 117],
  [770, 121],
  [820, 126],
  [880, 130],
  [940, 127],
  [1000, 132],
  [1060, 135],
  [1120, 136],
  [1180, 139],
  [1240, 138],
];

const MID_RIDGE_POINTS: readonly Point[] = [
  [-40, 151],
  [0, 146],
  [35, 142],
  [70, 136],
  [105, 129],
  [140, 121],
  [170, 114],
  [198, 106],
  [228, 98],
  [256, 90],
  [282, 82],
  [306, 80],
  [326, 70],
  [348, 82],
  [372, 86],
  [396, 84],
  [428, 68],
  [452, 84],
  [478, 91],
  [508, 97],
  [536, 91],
  [566, 78],
  [592, 93],
  [620, 104],
  [650, 112],
  [690, 116],
  [724, 111],
  [758, 104],
  [790, 111],
  [820, 120],
  [850, 113],
  [878, 92],
  [905, 107],
  [930, 116],
  [960, 126],
  [990, 130],
  [1025, 134],
  [1065, 139],
  [1105, 136],
  [1145, 141],
  [1180, 145],
  [1240, 148],
];

const NEAR_RIDGE_POINTS: readonly Point[] = [
  [-40, 153],
  [0, 149],
  [40, 147],
  [80, 142],
  [120, 145],
  [160, 137],
  [200, 141],
  [240, 135],
  [280, 139],
  [320, 132],
  [360, 137],
  [400, 133],
  [440, 140],
  [480, 145],
  [520, 139],
  [560, 134],
  [600, 141],
  [640, 145],
  [680, 139],
  [720, 136],
  [760, 142],
  [800, 146],
  [840, 140],
  [880, 137],
  [920, 144],
  [960, 148],
  [1000, 143],
  [1040, 140],
  [1080, 146],
  [1120, 149],
  [1160, 146],
  [1200, 150],
  [1240, 151],
];

const SHORE_POINTS: readonly Point[] = [
  [-40, 148],
  [0, 147],
  [80, 146],
  [160, 148],
  [240, 147],
  [320, 149],
  [400, 147],
  [480, 149],
  [560, 148],
  [640, 150],
  [720, 148],
  [800, 149],
  [880, 148],
  [960, 150],
  [1040, 148],
  [1120, 149],
  [1200, 147],
  [1240, 148],
];

const MID_SPUR_LINES: readonly (readonly Point[])[] = [
  [
    [326, 72],
    [300, 98],
    [280, 128],
    [260, 158],
  ],
  [
    [326, 72],
    [366, 94],
    [410, 126],
    [452, 160],
  ],
  [
    [428, 70],
    [452, 101],
    [472, 134],
    [492, 166],
  ],
  [
    [536, 90],
    [558, 114],
    [580, 142],
    [600, 166],
  ],
  [
    [620, 106],
    [650, 124],
    [690, 146],
    [724, 166],
  ],
  [
    [758, 106],
    [776, 126],
    [790, 148],
    [820, 166],
  ],
  [
    [878, 98],
    [886, 124],
    [910, 154],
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
  const rounded = Math.round(value * 10) / 10;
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

function emptyDotBuckets() {
  return Array.from({ length: DOT_RADII.length }, () => "");
}

function emptyContourPaths(): ContourPaths {
  return { lit: emptyDotBuckets(), mid: emptyDotBuckets(), shadow: emptyDotBuckets() };
}

function emptySunPaths(): SunDotPaths {
  return { core: emptyDotBuckets(), mid: emptyDotBuckets(), edge: emptyDotBuckets() };
}

function radiusBucketIndex(radius: number) {
  let nearest = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < DOT_RADII.length; index += 1) {
    const bucketRadius = DOT_RADII[index];
    if (bucketRadius === undefined) continue;
    const distance = Math.abs(radius - bucketRadius);
    if (distance < nearestDistance) {
      nearest = index;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function appendDot<Tone extends string>(
  paths: DotPathGroups<Tone>,
  tone: Tone,
  x: number,
  y: number,
  radius: number,
) {
  const bucket = radiusBucketIndex(radius);
  paths[tone][bucket] = `${paths[tone][bucket] ?? ""}M${num(x)} ${num(y)}h0.1`;
}

function baseSurfaceAt(points: readonly Point[], x: number) {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return 0;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1];
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    if (!start || !end || x > end[0]) continue;
    const amount = (x - start[0]) / Math.max(1, end[0] - start[0]);
    return start[1] + (end[1] - start[1]) * amount;
  }
  return last[1];
}

function cragNoise(x: number, seed: number) {
  return (
    Math.sin(x * 0.031 + seed * 0.73) * 1.55 +
    Math.sin(x * 0.083 + seed * 1.37) * 0.9 +
    Math.sin(x * 0.197 + seed * 2.11) * 0.48 +
    Math.sin(x * 0.313 + seed * 2.71) * 0.22
  );
}

function surfaceAt(points: readonly Point[], x: number, seed: number, roughness: number) {
  return baseSurfaceAt(points, x) + cragNoise(x, seed) * roughness;
}

function ridgePath(points: readonly Point[], baseline: number, seed: number, roughness: number) {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return "";
  const step = 7;
  let d = `M${num(first[0])} ${num(surfaceAt(points, first[0], seed, roughness))}`;
  for (let x = first[0] + step; x < last[0]; x += step) {
    d += `L${num(x)} ${num(surfaceAt(points, x, seed, roughness))}`;
  }
  d += `L${num(last[0])} ${num(surfaceAt(points, last[0], seed, roughness))}`;
  return `${d}L${num(last[0])} ${num(baseline)}L${num(first[0])} ${num(baseline)}Z`;
}

function contourDots(
  points: readonly Point[],
  seed: number,
  pitch: number,
  roughness: number,
): ContourPaths {
  const paths = emptyContourPaths();
  const count = Math.ceil(WIDTH / pitch);
  for (let index = 0; index <= count; index += 1) {
    const jitterX = (hash01(seed, index, 0, 1) - 0.5) * pitch * 0.34;
    const x = index * pitch + jitterX;
    if (x < 0 || x > WIDTH) continue;
    const surface = surfaceAt(points, x, seed, roughness);
    const slope =
      (surfaceAt(points, x + 4, seed, roughness) - surfaceAt(points, x - 4, seed, roughness)) / 8;
    const hash = hash01(seed, index, 0, 2);
    if (hash < 0.17) continue;
    const prominence = clamp((142 - surface) / 88, 0, 1);
    const litAmount = clamp(0.48 + slope * 1.5 + prominence * 0.2, 0, 1);
    const radius = 0.34 + hash01(seed, index, 0, 3) * 0.32 + prominence * 0.17;
    const jitterY = (hash01(seed, index, 0, 4) - 0.5) * 0.7;
    const tone: ContourTone = litAmount > 0.66 ? "lit" : litAmount > 0.38 ? "mid" : "shadow";
    appendDot(paths, tone, x, surface + jitterY, radius);
    if (hash01(seed, index, 0, 5) > 0.72) {
      appendDot(
        paths,
        "shadow",
        x + pitch * 0.24,
        surface + 3.1 + hash01(seed, index, 0, 6) * 2.4,
        0.24 + hash01(seed, index, 0, 7) * 0.24,
      );
    }
  }
  return paths;
}

function ridgeDots(
  points: readonly Point[],
  baseline: number,
  seed: number,
  pitch: number,
  roughness: number,
): ContourPaths {
  const paths = emptyContourPaths();
  const rowStep = pitch * 0.866;
  const firstY = Math.min(...points.map((point) => point[1])) - 7;
  const rows = Math.ceil((baseline - firstY) / rowStep);
  const columns = Math.ceil(WIDTH / pitch);
  for (let row = 0; row <= rows; row += 1) {
    const offset = row % 2 === 0 ? 0 : pitch / 2;
    for (let column = 0; column <= columns; column += 1) {
      const x = column * pitch + offset + (hash01(seed, column, row, 1) - 0.5) * pitch * 0.24;
      const y = firstY + row * rowStep + (hash01(seed, column, row, 2) - 0.5) * pitch * 0.18;
      if (x < 0 || x > WIDTH) continue;
      const surface = surfaceAt(points, x, seed, roughness);
      if (y < surface || y > baseline) continue;
      const depth = y - surface;
      const relief = baseline - surface;
      if (relief <= 0) continue;
      const slope =
        (surfaceAt(points, x + 4, seed, roughness) - surfaceAt(points, x - 4, seed, roughness)) / 8;
      const tracedX = x - depth * slope * 1.6;
      const tracedSlope =
        (surfaceAt(points, tracedX + 4, seed, roughness) -
          surfaceAt(points, tracedX - 4, seed, roughness)) /
        8;
      const facetNoise =
        Math.sin(x * 0.017 + y * 0.041 + seed * 0.41) * 0.15 +
        Math.sin((x * 1.7 + y * 2.3) * 0.037 + seed * 0.67) * 0.13;
      const face = clamp(0.5 + (slope * 0.55 + tracedSlope * 0.45) * 3.1 + facetNoise, 0, 1);
      const contourBoost = 1 - clamp(depth / 20, 0, 1);
      const reliefAmount = clamp(relief / 92, 0, 1);
      const depthFade = 1 - clamp(depth / 96, 0, 1) * 0.18;
      const grain = hash01(seed, column, row, 3);
      const exposure = clamp(
        (0.22 + face * 0.48 + contourBoost * 0.16 + reliefAmount * 0.12 + grain * 0.15) * depthFade,
        0,
        1,
      );
      if (hash01(seed, column, row, 4) > 0.08 + exposure * 0.56) continue;
      const radius =
        0.2 + Math.pow(exposure, 0.82) * pitch * 0.22 + (hash01(seed, column, row, 5) - 0.5) * 0.1;
      const tone: ContourTone = exposure > 0.67 ? "lit" : exposure > 0.43 ? "mid" : "shadow";
      appendDot(paths, tone, x, y, Math.max(0.2, radius));
    }
  }
  return paths;
}

function spurDots(lines: readonly (readonly Point[])[], seed: number): ContourPaths {
  const paths = emptyContourPaths();
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (!line) continue;
    for (let segmentIndex = 1; segmentIndex < line.length; segmentIndex += 1) {
      const start = line[segmentIndex - 1];
      const end = line[segmentIndex];
      if (!start || !end) continue;
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      const length = Math.hypot(dx, dy);
      const steps = Math.max(1, Math.floor(length / 4.1));
      for (let step = 0; step <= steps; step += 1) {
        const amount = step / steps;
        const hash = hash01(seed, lineIndex * 97 + segmentIndex, step, 1);
        if (hash < 0.3) continue;
        const x =
          start[0] +
          dx * amount +
          (hash01(seed, lineIndex * 97 + segmentIndex, step, 2) - 0.5) * 1.8;
        const y =
          start[1] +
          dy * amount +
          (hash01(seed, lineIndex * 97 + segmentIndex, step, 3) - 0.5) * 1.4;
        const depth = clamp((y - 58) / 108, 0, 1);
        const radius = 0.28 + (1 - depth) * 0.3 + hash01(seed, lineIndex, step, 4) * 0.18;
        const tone: ContourTone = lineIndex % 2 === 0 ? "shadow" : depth < 0.5 ? "lit" : "mid";
        appendDot(paths, tone, x, y, radius);
      }
    }
  }
  return paths;
}

function sunDots(): SunDotPaths {
  const paths = emptySunPaths();
  const pitch = 4.35;
  const rowStep = pitch * 0.866;
  const rows = Math.ceil(SUN_SIZE / rowStep);
  for (let row = 0; row <= rows; row += 1) {
    const offset = row % 2 === 0 ? 0 : pitch / 2;
    for (let column = 0; column <= Math.ceil(SUN_SIZE / pitch); column += 1) {
      const x = column * pitch + offset + (hash01(613, column, row, 1) - 0.5) * 0.42;
      const y = row * rowStep + (hash01(613, column, row, 2) - 0.5) * 0.42;
      const distance = Math.hypot(x - SUN_CENTER, y - SUN_CENTER);
      if (distance > SUN_RADIUS) continue;
      const radial = distance / SUN_RADIUS;
      const radialInk = Math.pow(1 - radial, 0.62);
      const lowerFade = 1 - smoothstep(0.52, 1, y / SUN_SIZE) * 0.3;
      const intensity = clamp((0.34 + radialInk * 0.66) * lowerFade, 0, 1);
      if (hash01(613, column, row, 4) > 0.58 + intensity * 0.38) continue;
      const radius = 0.26 + intensity * 1.26 + hash01(613, column, row, 5) * 0.08;
      const tone: SunTone = radial < 0.5 ? "core" : radial < 0.82 ? "mid" : "edge";
      appendDot(paths, tone, x, y, radius);
    }
  }
  return paths;
}

type DuskArtwork = {
  readonly farRidgePath: string;
  readonly midRidgePath: string;
  readonly nearRidgePath: string;
  readonly shorePath: string;
  readonly farDots: ContourPaths;
  readonly midDots: ContourPaths;
  readonly nearDots: ContourPaths;
  readonly shoreDots: ContourPaths;
  readonly farContour: ContourPaths;
  readonly midContour: ContourPaths;
  readonly nearContour: ContourPaths;
  readonly shoreContour: ContourPaths;
  readonly midSpurDots: ContourPaths;
  readonly sunDots: SunDotPaths;
};

function createDuskArtwork(): DuskArtwork {
  return {
    farRidgePath: ridgePath(FAR_RIDGE_POINTS, 158, 271, 0.55),
    midRidgePath: ridgePath(MID_RIDGE_POINTS, 166, 307, 1.15),
    nearRidgePath: ridgePath(NEAR_RIDGE_POINTS, 170, 331, 0.75),
    shorePath: ridgePath(SHORE_POINTS, 170, 353, 0.12),
    farDots: ridgeDots(FAR_RIDGE_POINTS, 158, 271, 5.2, 0.55),
    midDots: ridgeDots(MID_RIDGE_POINTS, 166, 307, 4.9, 1.15),
    nearDots: ridgeDots(NEAR_RIDGE_POINTS, 170, 331, 5.3, 0.75),
    shoreDots: ridgeDots(SHORE_POINTS, 170, 353, 4.7, 0.12),
    farContour: contourDots(FAR_RIDGE_POINTS, 271, 4.1, 0.55),
    midContour: contourDots(MID_RIDGE_POINTS, 307, 3.7, 1.15),
    nearContour: contourDots(NEAR_RIDGE_POINTS, 331, 4, 0.75),
    shoreContour: contourDots(SHORE_POINTS, 353, 3.35, 0.12),
    midSpurDots: spurDots(MID_SPUR_LINES, 397),
    sunDots: sunDots(),
  };
}

function DuskDotPattern({
  id,
  tone,
  pitch,
  radius,
  secondaryRadius,
}: {
  readonly id: string;
  readonly tone: string;
  readonly pitch: number;
  readonly radius: number;
  readonly secondaryRadius: number;
}) {
  const rowStep = pitch * 0.866;
  return (
    <pattern id={id} width={num(pitch * 2)} height={num(rowStep * 2)} patternUnits="userSpaceOnUse">
      <circle data-dusk-fill={tone} cx={num(pitch * 0.5)} cy={num(rowStep * 0.5)} r={num(radius)} />
      <circle
        data-dusk-fill={tone}
        cx={num(pitch * 1.5)}
        cy={num(rowStep * 1.5)}
        r={num(secondaryRadius)}
      />
    </pattern>
  );
}

function DotStrokePaths<Tone extends string>({
  paths,
  prefix,
  tones,
  opacity,
  toneOpacities,
}: {
  readonly paths: DotPathGroups<Tone>;
  readonly prefix: string;
  readonly tones: readonly Tone[];
  readonly opacity: number;
  readonly toneOpacities?: Partial<Record<Tone, number>>;
}) {
  return (
    <>
      {tones.flatMap((tone) =>
        paths[tone].map((d, bucket) => {
          const radius = DOT_RADII[bucket];
          return d && radius !== undefined ? (
            <path
              key={`${tone}-${radius}`}
              data-dusk-stroke={`${prefix}-${tone}`}
              d={d}
              fill="none"
              opacity={toneOpacities?.[tone] ?? opacity}
              strokeLinecap="round"
              strokeWidth={radius * 2}
            />
          ) : null;
        }),
      )}
    </>
  );
}

function ContourDotPaths({
  paths,
  prefix,
  opacity,
}: {
  readonly paths: ContourPaths;
  readonly prefix: "far" | "mid" | "near" | "shore";
  readonly opacity: number;
}) {
  return <DotStrokePaths paths={paths} prefix={prefix} tones={CONTOUR_TONES} opacity={opacity} />;
}

function DuskLandscape() {
  const idPrefix = useId().replaceAll(":", "");
  const [artwork] = useState(createDuskArtwork);
  const {
    farRidgePath,
    midRidgePath,
    nearRidgePath,
    shorePath,
    farDots,
    midDots,
    nearDots,
    shoreDots,
    farContour,
    midContour,
    nearContour,
    shoreContour,
    midSpurDots,
    sunDots: sunDotPaths,
  } = artwork;
  const hazeId = `${idPrefix}-dusk-haze`;
  const sunMistId = `${idPrefix}-dusk-sun-mist`;
  const shoreClipId = `${idPrefix}-dusk-shore-clip`;
  const shoreDotsId = `${idPrefix}-dusk-shore-dots`;

  return (
    <div aria-hidden="true" data-stego-dusk-art="">
      <div data-dusk-sun="">
        <svg
          fill="none"
          shapeRendering="geometricPrecision"
          viewBox={`0 0 ${SUN_SIZE} ${SUN_SIZE}`}
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <radialGradient id={sunMistId} cx="50%" cy="50%" r="50%">
              <stop data-dusk-stop="sun-mist" offset="0" stopOpacity="0.34" />
              <stop data-dusk-stop="sun-mist" offset="0.58" stopOpacity="0.18" />
              <stop data-dusk-stop="sun-mist" offset="1" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="80" cy="80" r="79" fill={`url(#${sunMistId})`} />
          <DotStrokePaths
            paths={sunDotPaths}
            prefix="sun"
            tones={SUN_TONES}
            opacity={0.9}
            toneOpacities={{ core: 0.94, mid: 0.9, edge: 0.82 }}
          />
        </svg>
      </div>

      <svg
        data-dusk-scene=""
        fill="none"
        preserveAspectRatio="none"
        shapeRendering="geometricPrecision"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <linearGradient id={hazeId} x1="0" y1="0" x2="0" y2="170" gradientUnits="userSpaceOnUse">
            <stop data-dusk-stop="haze-clear" offset="0" stopOpacity="0" />
            <stop data-dusk-stop="haze-azure" offset="0.66" stopOpacity="0.24" />
            <stop data-dusk-stop="haze-low" offset="1" stopOpacity="0.1" />
          </linearGradient>
          <DuskDotPattern
            id={shoreDotsId}
            tone="shore-lit"
            pitch={3.75}
            radius={0.52}
            secondaryRadius={0.36}
          />
          <clipPath id={shoreClipId}>
            <path d={shorePath} />
          </clipPath>
        </defs>

        <rect width={WIDTH} height={HEIGHT} fill={`url(#${hazeId})`} />

        <g>
          <path data-dusk-fill="far-ground" d={farRidgePath} opacity="0.72" />
          <ContourDotPaths paths={farDots} prefix="far" opacity={0.86} />
          <ContourDotPaths paths={farContour} prefix="far" opacity={0.7} />
        </g>

        <g>
          <path data-dusk-fill="mid-ground" d={midRidgePath} opacity="0.84" />
          <ContourDotPaths paths={midDots} prefix="mid" opacity={0.92} />
          <ContourDotPaths paths={midSpurDots} prefix="mid" opacity={0.56} />
          <ContourDotPaths paths={midContour} prefix="mid" opacity={0.82} />
        </g>

        <g>
          <path data-dusk-fill="near-ground" d={nearRidgePath} opacity="0.9" />
          <ContourDotPaths paths={nearDots} prefix="near" opacity={0.84} />
          <ContourDotPaths paths={nearContour} prefix="near" opacity={0.68} />
        </g>

        <g>
          <path data-dusk-fill="shore-ground" d={shorePath} opacity="0.94" />
          <g clipPath={`url(#${shoreClipId})`}>
            <rect
              x="0"
              y="145"
              width={WIDTH}
              height="25"
              fill={`url(#${shoreDotsId})`}
              opacity="0.5"
            />
          </g>
          <ContourDotPaths paths={shoreDots} prefix="shore" opacity={0.62} />
          <ContourDotPaths paths={shoreContour} prefix="shore" opacity={0.66} />
        </g>
      </svg>
    </div>
  );
}

/** The landscape behind a start page, for those who turned it on. */
export function DuskBackdrop() {
  return useClientSettings((settings) => settings.duskLandscape) ? <DuskLandscape /> : null;
}
