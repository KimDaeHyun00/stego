import type { Bot } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Bot homes live under the server state directory, keyed by the filesystem-safe bot id. */
const botHomeDir = (baseDir: string, bot: Bot, path: Path.Path): string =>
  path.join(baseDir, "bots", bot.id.replaceAll(":", "-"));

export const botFileName = { soul: "SOUL.md", memory: "MEMORY.md" } as const;

/**
 * Creates the bot home with its starter documents when missing. Never overwrites: both files
 * belong to the bot once written, and seeding races a first dispatch only in effect, not content.
 * Errors surface as the file system's own; callers frame them for their audience.
 */
export const ensureBotHomeFiles = Effect.fn("ensureBotHomeFiles")(function* (
  baseDir: string,
  bot: Bot,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = botHomeDir(baseDir, bot, path);
  yield* fileSystem.makeDirectory(homeDir, { recursive: true });
  const soulPath = path.join(homeDir, botFileName.soul);
  if (!(yield* fileSystem.exists(soulPath))) {
    yield* fileSystem.writeFileString(soulPath, `# ${bot.name}\n\n${bot.purpose}\n`);
  }
  const memoryPath = path.join(homeDir, botFileName.memory);
  if (!(yield* fileSystem.exists(memoryPath))) {
    yield* fileSystem.writeFileString(memoryPath, "# MEMORY.md\n\n");
  }
  return homeDir;
});
