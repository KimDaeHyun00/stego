import type { Bot, BotId, BotSuggestion, BotTask, EnvironmentId } from "@stego-dev/contracts";

import { botActivity, botRuntimeWaits, type BotActivity } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useBotSwarmSignals } from "~/state/liveSwarms";

/** What each bot does or waits for right now. */
export function useBotActivities({
  environmentId,
  bots,
  tasks,
  suggestions,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Bot>;
  readonly tasks: ReadonlyArray<BotTask>;
  readonly suggestions: ReadonlyArray<BotSuggestion>;
}): ReadonlyMap<BotId, BotActivity> {
  const waits = botRuntimeWaits(useQuietThreadShells(), environmentId);
  const swarms = useBotSwarmSignals(environmentId);
  return new Map(
    bots.map((bot) => [
      bot.id,
      botActivity(
        tasks.filter((task) => task.botId === bot.id),
        waits,
        bot.id,
        swarms.get(bot.id),
        suggestions,
      ),
    ]),
  );
}
