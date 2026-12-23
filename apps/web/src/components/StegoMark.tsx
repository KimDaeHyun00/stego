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

type PixelRun = readonly [x: number, y: number, width: number];

/** The painted pixels of a picture drawn in characters, as the longest possible rows. */
function pixelRuns(rows: readonly string[]) {
  const result: PixelRun[] = [];
  for (const [y, row] of rows.entries()) {
    const painted = (x: number) => row[x] === "#";
    let x = 0;
    while (x < row.length) {
      if (!painted(x)) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < row.length && painted(x)) {
        x += 1;
      }
      result.push([start, y, x - start]);
    }
  }
  return result;
}

/** The mark, one rectangle for each unbroken row of pixels. */
export const STEGO_MARK_RUNS = pixelRuns(STEGO_MARK_ROWS);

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
      {STEGO_MARK_RUNS.map(([x, y, width]) => (
        <rect key={`${x}:${y}`} x={x} y={y} width={width} height={1} />
      ))}
    </svg>
  );
}
