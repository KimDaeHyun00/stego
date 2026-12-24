import type { Bot, BotId, BotRole, ProjectId } from "@stego-dev/contracts";

import type { Box } from "../swarm/swarmLayout";

/** Who leads what is all there is to a bot's place, so this is what moves one. */
export interface BotMove {
  readonly id: BotId;
  readonly role: BotRole;
  readonly projectId?: ProjectId;
}

export interface BotDrop {
  /** Whom the dropped bot works for from then on, or trades places with. Null for a free place. */
  readonly partner: Bot | null;
  readonly joins: boolean;
  readonly moves: ReadonlyArray<BotMove>;
}

export const captainOf = (bots: ReadonlyArray<Bot>, projectId: ProjectId) =>
  bots.find((bot) => bot.role === "master" && bot.projectId === projectId);

/**
 * What it means to drop `bot` on the card of `onto`, or with null on the free place of the master.
 * Undefined where it means nothing. `bots` are the ones that work, without the archived ones.
 * That the cards show where one can go while it is dragged is taken from dabeng/OrgChart (MIT).
 */
export function dropOf(bots: ReadonlyArray<Bot>, bot: Bot, onto: Bot | null): BotDrop | undefined {
  const trade = (up: Bot, role: BotRole): BotDrop => ({
    partner: onto,
    joins: false,
    moves: [{ id: up.id, role }],
  });
  if (onto === null || onto.role === "chief") {
    return bot.role === "chief" ? undefined : trade(bot, "chief");
  }
  if (onto.id === bot.id) return undefined;
  const captain = captainOf(bots, onto.projectId);
  const lead = captain ?? onto;
  if (bot.role === "chief") return lead.id === onto.id ? trade(onto, "chief") : undefined;
  if (captain !== undefined && bot.projectId === onto.projectId) {
    if (captain.id === onto.id) return trade(bot, "master");
    return captain.id === bot.id ? trade(onto, "master") : undefined;
  }
  return {
    partner: lead,
    joins: true,
    moves: [
      ...(bot.projectId === onto.projectId
        ? []
        : [{ id: bot.id, role: "teammate", projectId: onto.projectId } as const]),
      ...(captain === undefined ? [{ id: onto.id, role: "master" } as const] : []),
    ],
  };
}

/** The card that `box` lies on most, once it covers a good part of one. */
export function cardUnder(cards: Iterable<readonly [string, Box]>, box: Box): string | null {
  let under: string | null = null;
  let most = 0.25;
  for (const [id, card] of cards) {
    const width = Math.min(box.x + box.width, card.x + card.width) - Math.max(box.x, card.x);
    const height = Math.min(box.y + box.height, card.y + card.height) - Math.max(box.y, card.y);
    const covered =
      (Math.max(0, width) * Math.max(0, height)) /
      Math.min(box.width * box.height, card.width * card.height);
    if (covered > most) {
      under = id;
      most = covered;
    }
  }
  return under;
}
