#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off -- A plain drawing tool that only writes picture files.
/**
 * Draws the app icon, Stego in white on a badge, for the desktop app, the web app and the pages.
 * Each size is made of whole pixels, so no taskbar shows it blurred, and the small ones have a
 * simpler figure of their own. Run `node scripts/draw-app-icons.ts` after a change.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { BRAND_ASSET_PATHS, resolveWebIconOverrides } from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

type Rgb = readonly [red: number, green: number, blue: number];
interface Badge {
  readonly top: Rgb;
  readonly bottom: Rgb;
}
interface Shape {
  /** Corner radius as a share of the badge; 0 where the system cuts the corners itself. */
  readonly radius?: number;
  /** Empty pixels around the badge, with a soft shadow in them. */
  readonly inset?: number;
}

const COBALT: Badge = { top: [85, 133, 255], bottom: [42, 92, 230] };
const NIGHT: Badge = { top: [139, 108, 255], bottom: [84, 52, 214] };
const OBSIDIAN: Badge = { top: [58, 64, 84], bottom: [27, 30, 39] };

/** From the most to the least detailed. */
const FIGURES = [
  [
    "..........#.............",
    ".........###............",
    ".....#..#####..#........",
    "....###.#####.###.......",
    "#...###.#####.###..#....",
    ".#..###..###..###.###...",
    "#.#..#########.#..###...",
    ".##################.....",
    "..####################..",
    "...####################.",
    "....################.###",
    ".....###################",
    ".....#############..###.",
    ".....####.###.####......",
    ".....###..##..###.......",
    ".....###..##..###.......",
  ],
  [
    "........#..........",
    "...#...###...#.....",
    "..###.#####.###....",
    "..###.#####.###....",
    "#..#...###...#.....",
    ".#.###########.....",
    "#.#############....",
    ".################..",
    "..############.###.",
    "...################",
    "...############.##.",
    "...###.###.###.....",
    "...##..##..##......",
    "...##..##..##......",
  ],
  [
    ".......#........",
    "..#...###...#...",
    ".###.#####.###..",
    ".###.#####.###..",
    "..#...###...#...",
    "#.###########...",
    ".#############..",
    "..##########.##.",
    "...#############",
    "...##.##.##.....",
    "...##.##.##.....",
  ],
  [
    ".....#.......",
    ".##.###.##...",
    ".##.###.##...",
    "#..#####.....",
    ".#########...",
    ".###########.",
    "..########.##",
    "..###########",
    "..##.##.##...",
    "..##.##.##...",
  ],
] as const;

/** The most detailed figure that fills the badge in whole pixels, and where it stands. */
function placeFigure(size: number) {
  for (const rows of FIGURES) {
    const width = rows[0].length;
    const scale = Math.floor((size * 0.82) / width);
    if (scale * width < size * 0.7) continue;
    return {
      rows,
      scale,
      left: Math.floor((size - width * scale) / 2),
      top: Math.floor((size - rows.length * scale) / 2),
    };
  }
  throw new Error(`No figure fits an icon of ${size} pixels.`);
}

const share = (value: number) => Math.min(1, Math.max(0, value));

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const framed = Buffer.alloc(body.length + 8);
  framed.writeUInt32BE(data.length, 0);
  body.copy(framed, 4);
  framed.writeUInt32BE(NodeZlib.crc32(body), body.length + 4);
  return framed;
}

function drawPng(size: number, badge: Badge, { radius = 0.21, inset = 0 }: Shape = {}) {
  const body = size - inset * 2;
  const figure = placeFigure(body);
  const corner = body * radius;
  /** How far a point is outside the badge, in pixels. */
  const outside = (x: number, y: number) => {
    const dx = Math.abs(x + 0.5 - size / 2) - body / 2 + corner;
    const dy = Math.abs(y + 0.5 - size / 2) - body / 2 + corner;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - corner;
  };
  const lines = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const down = share((y - inset) / (body - 1));
    for (let x = 0; x < size; x++) {
      const row = figure.rows[Math.floor((y - inset - figure.top) / figure.scale)];
      const painted = row?.[Math.floor((x - inset - figure.left) / figure.scale)] === "#";
      const cover = share(0.5 - outside(x, y));
      const shadow = inset === 0 ? 0 : 0.3 * share(1 - outside(x, y - 12) / 28) ** 2;
      const alpha = cover + shadow * (1 - cover);
      const at = y * (size * 4 + 1) + 1 + x * 4;
      for (const index of [0, 1, 2] as const) {
        const tone = badge.top[index] + (badge.bottom[index] - badge.top[index]) * down;
        lines[at + index] = alpha === 0 ? 0 : Math.round(((painted ? 255 : tone) * cover) / alpha);
      }
      lines[at + 3] = Math.round(alpha * 255);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(lines, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const drawIco = (sizes: ReadonlyArray<number>, badge: Badge) =>
  encodePngIco(sizes.map((size) => ({ size, contents: drawPng(size, badge) })));

function drawSvg(size: number, badge: Badge) {
  const { rows, scale, left, top } = placeFigure(size);
  const color = (rgb: Rgb) => `#${rgb.map((one) => one.toString(16).padStart(2, "0")).join("")}`;
  const path = rows
    .flatMap((row, y) =>
      [...row.matchAll(/#+/g)].map((run) => {
        const width = run[0].length * scale;
        return `M${left + run.index * scale} ${top + y * scale}h${width}v${scale}h-${width}z`;
      }),
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="Stego">
<linearGradient id="badge" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${color(badge.top)}"/><stop offset="1" stop-color="${color(badge.bottom)}"/></linearGradient>
<rect width="${size}" height="${size}" rx="${size * 0.21}" fill="url(#badge)"/>
<path fill="#fff" shape-rendering="crispEdges" d="${path}"/>
</svg>
`;
}

const root = NodePath.resolve(import.meta.dirname, "..");
function write(contents: Buffer | string, ...paths: ReadonlyArray<string>) {
  for (const path of paths) NodeFS.writeFileSync(NodePath.join(root, path), contents);
}

for (const [name, badge] of [
  ["production", COBALT],
  ["nightly", NIGHT],
  ["development", OBSIDIAN],
] as const) {
  const paths = {
    production: {
      mac: BRAND_ASSET_PATHS.productionMacIconPng,
      linux: BRAND_ASSET_PATHS.productionLinuxIconPng,
      windows: BRAND_ASSET_PATHS.productionWindowsIconIco,
    },
    nightly: {
      mac: BRAND_ASSET_PATHS.nightlyMacIconPng,
      linux: BRAND_ASSET_PATHS.nightlyLinuxIconPng,
      windows: BRAND_ASSET_PATHS.nightlyWindowsIconIco,
    },
    development: {
      mac: BRAND_ASSET_PATHS.developmentDesktopIconPng,
      linux: BRAND_ASSET_PATHS.developmentUniversalIconPng,
      windows: BRAND_ASSET_PATHS.developmentWindowsIconIco,
    },
  }[name];
  write(drawPng(1024, badge, { inset: 100 }), paths.mac);
  write(drawPng(1024, badge), paths.linux);
  write(drawIco(WINDOWS_ICON_SIZES, badge), paths.windows);
  // The checked-in web pictures are the production ones; a build swaps in those of its channel.
  for (const { sourceRelativePath: source, targetRelativePath: copy } of resolveWebIconOverrides(
    name,
    "apps/web/public",
  )) {
    const size = Number(/(\d+)\.png$/.exec(source)?.[1]);
    const icon = source.endsWith(".ico")
      ? drawIco([16, 32, 48], badge)
      : drawPng(size, badge, source.includes("apple-touch") ? { radius: 0 } : {});
    write(icon, source, ...(name === "production" ? [copy] : []));
  }
}

write(
  drawSvg(16, COBALT),
  "assets/brand/favicon.svg",
  "apps/web/public/favicon.svg",
  "apps/marketing/public/brand/favicon.svg",
);
write(
  drawSvg(128, COBALT),
  "assets/brand/logo-icon.svg",
  "assets/prod/logo.svg",
  "apps/marketing/public/brand/logo-icon.svg",
  "apps/desktop-tauri/frontend/stego-logo.svg",
);
write(drawIco([16, 32, 48], COBALT), "apps/docs/public/favicon.ico");
write(drawPng(180, COBALT, { radius: 0 }), "apps/docs/public/apple-touch-icon.png");
const tauri = "apps/desktop-tauri/src-tauri/icons";
write(drawPng(32, COBALT), `${tauri}/32x32.png`);
write(drawPng(128, COBALT), `${tauri}/128x128.png`);
write(drawPng(256, COBALT), `${tauri}/128x128@2x.png`);
write(drawPng(512, COBALT), `${tauri}/icon.png`);
write(drawIco(WINDOWS_ICON_SIZES, COBALT), `${tauri}/icon.ico`);
