// Which account a bot's run rides when the bot carries no override: the user's work rules, the
// project default, then the server-wide fallback chain. Shared by the dispatcher (tasks) and the
// look-around runner (scans) so both resolve the same bot to the same model.
import { BotError, type Bot, type BotId } from "@stego-dev/contracts";
import { inheritedModelSelection } from "@stego-dev/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import type * as AppliedWorkRules from "../workRules/AppliedWorkRules.ts";

function botError(message: string, input?: { botId?: BotId; cause?: unknown }) {
  return new BotError({
    message,
    ...(input?.botId === undefined ? {} : { botId: input.botId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

export const resolveBotModelSelection = Effect.fn("resolveBotModelSelection")(function* (
  bot: Bot,
  projects: ProjectService.ProjectService["Service"],
  settingsService: ServerSettings.ServerSettingsService["Service"],
  workRules: AppliedWorkRules.AppliedWorkRules["Service"],
  /** What the run is asked to do, which decides whether a rule about design holds. */
  prompt: string,
) {
  if (bot.modelSelection !== null) return bot.modelSelection;
  const project = yield* projects
    .getById(bot.projectId)
    .pipe(
      Effect.mapError((cause) => botError("Could not load bot project.", { botId: bot.id, cause })),
    );
  if (Option.isNone(project)) {
    return yield* botError("Bot project not found.", { botId: bot.id });
  }
  const settings = yield* settingsService.getSettings.pipe(
    Effect.mapError((cause) =>
      botError("Could not load server settings.", { botId: bot.id, cause }),
    ),
  );
  const selection = yield* workRules
    .modelFor({
      surface: "bot",
      prompt,
      projectId: bot.projectId,
      base: inheritedModelSelection(settings, bot.projectId, project.value),
    })
    .pipe(Effect.mapError((cause) => botError(cause.message, { botId: bot.id, cause })));
  if (selection === null) {
    return yield* botError(
      "This bot has no model override and no enabled provider has a default model.",
      { botId: bot.id },
    );
  }
  return selection;
});
