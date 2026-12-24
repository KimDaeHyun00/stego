import { BotId, ProjectId, type Bot, type BotRole } from "@stego-dev/contracts";
import { expect, it } from "vite-plus/test";

import { botTeams, inTreeOrder } from "./botTree";

const bot = (id: string, project: string, role: BotRole = "teammate") =>
  ({ id: BotId.make(id), projectId: ProjectId.make(project), role }) as Bot;

const bots = [
  bot("shop-ui", "shop"),
  bot("admin-captain", "admin", "master"),
  bot("shop-captain", "shop", "master"),
  bot("master", "scratch", "chief"),
  bot("admin-api", "admin"),
  bot("notes", "scratch"),
];

it("puts the master first, then each project with its captain in front", () => {
  expect(inTreeOrder(bots).map((one) => one.id)).toEqual([
    "master",
    "shop-captain",
    "shop-ui",
    "admin-captain",
    "admin-api",
    "notes",
  ]);
});

it("hangs each bot below its captain, or right below the master without one", () => {
  expect(
    botTeams(bots).map(({ lead, reports }) => [lead.id, ...reports.map((one) => one.id)]),
  ).toEqual([["shop-captain", "shop-ui"], ["admin-captain", "admin-api"], ["notes"]]);
});
