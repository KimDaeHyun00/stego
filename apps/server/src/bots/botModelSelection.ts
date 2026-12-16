// Which account a bot's run rides when the bot carries no override: the project default, then
// the server-wide fallback chain. Shared by the dispatcher (tasks) and the look-around runner
// (scans) so both resolve the same bot to the same model.
import { BotError, type Bot, type BotId } from "@stego-dev/contracts";
import { resolveProjectSettings } from "@stego-dev/shared/projectSettings";
import { fallbackTextGenerationModelSelection } from "@stego-dev/shared/serverSettings";
import { resolveProviderInstanceEnabled } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";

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
  const selection = resolveProjectSettings(settings, bot.projectId, project.value).settings
    .defaultModelSelection;
  if (selection !== null) {
    return selection;
  }
  const fallback = fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, driver) =>
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    { defaultModelSelection: settings.defaultModelSelection },
  );
  if (fallback === null) {
    return yield* botError(
      "This bot has no model override and no enabled provider has a default model.",
      { botId: bot.id },
    );
  }
  return fallback;
});
