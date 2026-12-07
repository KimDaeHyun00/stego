import type { SVGProps } from "react";

const STEGO_MARK_ROWS = [
  "........................",
  "........................",
  "........................",
  "...........#............",
  "..........###...........",
  ".......#..###..#........",
  "......###.###.###.......",
  "......###.###.###.......",
  ".......#########.###....",
  "......################..",
  "....################.##.",
  "..####################..",
  "################.###....",
  "..####.########.........",
  "...###.##....##.........",
  ".......##....##.........",
  ".......##....##.........",
  ".......##....##.........",
  ".......##....##.........",
  "......####..####........",
  "........................",
  "........................",
  "........................",
  "........................",
] as const;

const STEGO_ART_ROWS = [
  "................................................",
  "................................................",
  "................................................",
  "................................................",
  ".........................++.....................",
  "....................++...++.....................",
  "....................++...++.....................",
  "...................++++.++++..++................",
  ".........#.....##..+##+.###+..##................",
  "........##.....#+..##+#+##+####+#...............",
  "........##....++####+####+#+##+##...####+#......",
  ".......##.....+###++####+####+#+###########.....",
  "..##..###....+####+###++####+####+#+####..#.....",
  "..#######.....############+############+#####...",
  "...#######..#####+############+############+#...",
  "...##################+############+##########...",
  "...######################+############+.........",
  "....#####..#####+############+########..........",
  "....#####..#########+############+####..........",
  ".....####...##########################..........",
  "......###.....####################.###..........",
  ".......##.......################...###..........",
  "........##........####.....####....###..........",
  ".........#........####.....####...######........",
  "..................####.....####...######........",
  "..................####....######..######........",
  ".................######...######................",
  ".................######...######................",
  ".................######.........................",
  "................................................",
  "................................................",
  "................................................",
] as const;

function pixelRuns(rows: readonly string[], characters: string) {
  const result: Array<readonly [number, number, number]> = [];
  for (const [y, row] of rows.entries()) {
    let x = 0;
    while (x < row.length) {
      if (!characters.includes(row[x] ?? ".")) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < row.length && characters.includes(row[x] ?? ".")) {
        x += 1;
      }
      result.push([start, y, x - start]);
    }
  }
  return result;
}

const STEGO_MARK_RUNS = pixelRuns(STEGO_MARK_ROWS, "#+");
const STEGO_ART_RUNS = pixelRuns(STEGO_ART_ROWS, "#+");
const STEGO_ART_HIGHLIGHT_RUNS = pixelRuns(STEGO_ART_ROWS, "+");

function PixelRects({ runs }: { readonly runs: ReadonlyArray<readonly [number, number, number]> }) {
  return (
    <>
      {runs.map(([x, y, width]) => (
        <rect key={`${x}:${y}:${width}`} x={x} y={y} width={width} height={1} />
      ))}
    </>
  );
}

export function StegoMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      aria-hidden="true"
      fill="currentColor"
      shapeRendering="crispEdges"
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <PixelRects runs={STEGO_MARK_RUNS} />
    </svg>
  );
}

export function StegoPixelArtwork({
  compact = false,
  className,
}: {
  readonly compact?: boolean;
  readonly className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={`${compact ? "h-16" : "h-32"} w-auto${className ? ` ${className}` : ""}`}
      shapeRendering="crispEdges"
      viewBox="0 0 48 32"
      xmlns="http://www.w3.org/2000/svg"
    >
      <g fill="var(--color-stego-fringe-red)" opacity="0.28" transform="translate(-1.2 0)">
        <PixelRects runs={STEGO_ART_RUNS} />
      </g>
      <g fill="var(--color-stego-fringe-mint)" opacity="0.24" transform="translate(1.2 0)">
        <PixelRects runs={STEGO_ART_RUNS} />
      </g>
      <g fill="var(--color-stego-cobalt)">
        <PixelRects runs={STEGO_ART_RUNS} />
      </g>
      <g fill="var(--color-stego-highlight)" opacity="0.95">
        <PixelRects runs={STEGO_ART_HIGHLIGHT_RUNS} />
      </g>
    </svg>
  );
}
