import { BotId, ProjectId, type Bot, type BotRole } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { cardUnder, dropOf } from "./botPlaces";

const bot = (id: string, project: string, role: BotRole = "teammate") =>
  ({ id: BotId.make(id), projectId: ProjectId.make(project), role }) as Bot;

const bots = [
  bot("master", "scratch", "chief"),
  bot("shop", "shop", "master"),
  bot("shop-ui", "shop"),
  bot("shop-api", "shop"),
  bot("admin", "admin", "master"),
  bot("admin-ui", "admin"),
  bot("notes", "notes"),
  bot("diary", "notes"),
];
const named = (id: string) => bots.find((one) => one.id === id)!;

describe("dropOf", () => {
  it.each([
    // The master's place, free or taken.
    ["shop-ui", null, "takes null", ["shop-ui chief"]],
    ["shop", "master", "trades with master", ["shop chief"]],
    // Within a team, only its captain's place is worth a move.
    ["shop-ui", "shop", "trades with shop", ["shop-ui master"]],
    ["shop", "shop-ui", "trades with shop-ui", ["shop-ui master"]],
    // Into another team, wherever it is dropped there.
    ["shop-ui", "admin", "joins admin", ["shop-ui teammate admin"]],
    ["shop", "admin-ui", "joins admin", ["shop teammate admin"]],
    // Onto a bot by itself, which then has a team.
    ["shop", "notes", "joins notes", ["shop teammate notes", "notes master"]],
    ["diary", "notes", "joins notes", ["notes master"]],
    // The master trades with whoever is right below it.
    ["master", "shop", "trades with shop", ["shop chief"]],
    ["master", "notes", "trades with notes", ["notes chief"]],
  ])("%s on %s: %s", (moved, onto, says, moves) => {
    const drop = dropOf(bots, named(moved), onto === null ? null : named(onto))!;
    const partner = drop.partner?.id ?? null;
    expect(
      partner === null ? "takes null" : `${drop.joins ? "joins" : "trades with"} ${partner}`,
    ).toBe(says);
    expect(
      drop.moves.map(({ id, projectId, role }) => [id, role, projectId].filter(Boolean).join(" ")),
    ).toEqual(moves);
  });

  it.each([
    ["shop-ui", "shop-ui"],
    ["shop-ui", "shop-api"],
    ["master", "shop-ui"],
    ["master", null],
  ])("%s on %s means nothing", (moved, onto) => {
    expect(dropOf(bots, named(moved), onto === null ? null : named(onto))).toBeUndefined();
  });
});

it("finds the card that lies below most of another one", () => {
  const cards = [
    ["left", { x: 0, y: 0, width: 100, height: 50 }],
    ["right", { x: 110, y: 0, width: 100, height: 50 }],
  ] as const;
  const at = (x: number, y = 0) => cardUnder(cards, { x, y, width: 100, height: 50 });
  expect([at(10), at(50), at(70), at(10, 40), at(400)]).toEqual([
    "left",
    "left",
    "right",
    null,
    null,
  ]);
});
