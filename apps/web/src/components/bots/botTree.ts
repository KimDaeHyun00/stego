import type { Bot, BotRole } from "@stego-dev/contracts";

const RANK = { chief: 0, master: 1, teammate: 2 } as const satisfies Record<BotRole, number>;

/** The master, then project after project, each with its captain in front. */
export function inTreeOrder(bots: ReadonlyArray<Bot>): ReadonlyArray<Bot> {
  const projects = [
    ...new Set(bots.flatMap((bot) => (bot.role === "chief" ? [] : [bot.projectId]))),
  ];
  const place = (bot: Bot) => (bot.role === "chief" ? -1 : projects.indexOf(bot.projectId));
  return bots.toSorted((a, b) => place(a) - place(b) || RANK[a.role] - RANK[b.role]);
}

/** Whoever is right below the master, each captain with their bots. Without one, a bot is by itself. */
export function botTeams(bots: ReadonlyArray<Bot>): ReadonlyArray<{
  readonly lead: Bot;
  readonly reports: ReadonlyArray<Bot>;
}> {
  const below = inTreeOrder(bots).filter((bot) => bot.role !== "chief");
  const captains = new Map(
    below.flatMap((bot) => (bot.role === "master" ? [[bot.projectId, bot.id] as const] : [])),
  );
  return below.flatMap((lead) => {
    const captain = captains.get(lead.projectId);
    if (captain === undefined) return [{ lead, reports: [] }];
    if (captain !== lead.id) return [];
    return [
      {
        lead,
        reports: below.filter((bot) => bot.projectId === lead.projectId && bot.id !== captain),
      },
    ];
  });
}
