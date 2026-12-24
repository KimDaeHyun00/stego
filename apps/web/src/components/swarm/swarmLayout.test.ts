import { LIVE_SWARM_LEAD, LIVE_SWARM_OWNER } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { swarmLayout, type Box, type Side } from "./swarmLayout";

/** The sizes of the groups, then how many are in none. */
const teams: ReadonlyArray<readonly [groups: ReadonlyArray<number>, alone: number]> = [
  [[], 0],
  [[], 3],
  [[3, 2], 0],
  [[3, 3, 2], 0],
  [[2, 4], 2],
  [[1, 9], 0],
  [[5, 5, 5, 5, 5, 5], 0],
];
const panes = [
  { width: 856, height: 580 },
  { width: 508, height: 580 },
  { width: 360, height: 420 },
];

const overlap = (one: Box, other: Box) =>
  one.x < other.x + other.width &&
  other.x < one.x + one.width &&
  one.y < other.y + other.height &&
  other.y < one.y + one.height;

const middleOf = (box: Box, side: Side) => ({
  x: side === "left" ? box.x : side === "right" ? box.x + box.width : box.x + box.width / 2,
  y: side === "top" ? box.y : side === "bottom" ? box.y + box.height : box.y + box.height / 2,
});

function layOut([sizes, alone]: (typeof teams)[number], pane: (typeof panes)[number]) {
  const groups = sizes.map((_, position) => ({
    id: `g${position}`,
    name: "",
    about: "",
    position,
  }));
  const members = [
    { handle: LIVE_SWARM_LEAD, groupId: null },
    ...sizes.flatMap((size, group) =>
      Array.from({ length: size }, (_, index) => ({
        handle: `m${group}-${index}`,
        groupId: `g${group}`,
      })),
    ),
    ...Array.from({ length: alone }, (_, index) => ({ handle: `a${index}`, groupId: null })),
  ];
  return { members, layout: swarmLayout({ members, groups, ...pane }) };
}

describe("swarmLayout", () => {
  it.each(teams.flatMap((team) => panes.map((pane) => [team, pane] as const)))(
    "gives everyone a place of their own: %j in %j",
    (team, pane) => {
      const { layout, members } = layOut(team, pane);
      const cards = [...layout.cards.values()];
      expect(layout.cards.size).toBe(members.length + 1);
      for (const [index, card] of cards.entries())
        for (const other of cards.slice(index + 1)) expect(overlap(card, other)).toBe(false);
      for (const [index, frame] of layout.frames.entries()) {
        for (const other of layout.frames.slice(index + 1))
          expect(overlap(frame, other)).toBe(false);
        for (const { groupId, handle } of members)
          expect(overlap(frame, layout.cards.get(handle)!)).toBe(groupId === frame.group.id);
      }
    },
  );

  it.each(teams.flatMap((team) => panes.map((pane) => [team, pane] as const)))(
    "draws each line from one card to the other: %j in %j",
    (team, pane) => {
      const { layout, members } = layOut(team, pane);
      const handles = [LIVE_SWARM_OWNER, ...members.map((member) => member.handle)];
      for (const from of handles)
        for (const to of handles) {
          if (from === to) continue;
          const { path, sides } = layout.way(from, to)!;
          const numbers = path.match(/-?\d+(?:\.\d+)?/gu)!.map(Number);
          // Words for a group's member are drawn to the group they stand in.
          const boxOf = (handle: string) => {
            const group = members.find((member) => member.handle === handle)?.groupId;
            const chart = [from, to].some(
              (one) => one === LIVE_SWARM_LEAD || one === LIVE_SWARM_OWNER,
            );
            return (
              (chart && layout.frames.find((frame) => frame.group.id === group)) ||
              layout.cards.get(handle)!
            );
          };
          expect({ x: numbers[0], y: numbers[1] }).toEqual(middleOf(boxOf(from), sides[0]));
          expect({ x: numbers.at(-2), y: numbers.at(-1) }).toEqual(middleOf(boxOf(to), sides[1]));
        }
    },
  );
});
