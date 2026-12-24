import { describe, expect, it } from "vite-plus/test";

import type { Box } from "../swarm/swarmLayout";
import { botChartLayout } from "./botChartLayout";

const panes = [
  { width: 1_100, height: 720 },
  { width: 360, height: 560 },
];
/** How many bots each captain leads. */
const companies: ReadonlyArray<ReadonlyArray<number>> = [
  [],
  [0, 0, 0],
  [3, 2, 4],
  [1, 12],
  [0, 5, 2, 9, 1, 4, 0, 3],
];

const inside = ({ x, y }: { x: number; y: number }, box: Box) =>
  x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;

describe("botChartLayout", () => {
  // Adapted from Paperclip's test of its org chart layout (MIT).
  it.each(
    companies.flatMap((company) =>
      panes.flatMap((pane) => ["chief", null].map((chief) => [company, pane, chief] as const)),
    ),
  )("keeps cards apart and lines off them: %j in %j", (company, pane, chief) => {
    const teams = company.map((bots, team) => ({
      id: `c${team}`,
      reports: Array.from({ length: bots }, (_, bot) => `b${team}-${bot}`),
    }));
    const { cards, lines } = botChartLayout({ ...pane, chief, teams });
    const boxes = [...cards.values()];
    expect(cards.size).toBe(
      1 + Number(chief !== null) + teams.length + teams.flatMap((team) => team.reports).length,
    );
    expect(lines.map((line) => line.to)).toEqual([...cards.keys()].slice(1));
    for (const [index, one] of boxes.entries())
      for (const other of boxes.slice(index + 1))
        expect(
          one.x + one.width <= other.x ||
            other.x + other.width <= one.x ||
            one.y + one.height <= other.y ||
            other.y + other.height <= one.y,
        ).toBe(true);
    for (const { path } of lines) {
      const numbers = path.match(/-?\d+(?:\.\d+)?/gu)!.map(Number);
      const points = numbers.flatMap((x, index) =>
        index % 2 === 0 ? [{ x, y: numbers[index + 1]! }] : [],
      );
      for (const [index, to] of points.entries()) {
        const from = points[index - 1] ?? to;
        for (let step = 0; step <= 20; step += 1) {
          const at = {
            x: from.x + ((to.x - from.x) * step) / 20,
            y: from.y + ((to.y - from.y) * step) / 20,
          };
          expect(boxes.some((box) => inside(at, box))).toBe(false);
        }
      }
    }
  });
});
