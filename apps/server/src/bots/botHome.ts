import type { Bot, BotId } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Bot homes live under the server state directory, keyed by the filesystem-safe bot id. */
export const botHomeDir = (baseDir: string, botId: BotId, path: Path.Path): string =>
  path.join(baseDir, "bots", botId.replaceAll(":", "-"));

export const botFileName = { soul: "SOUL.md", memory: "MEMORY.md" } as const;

/** What a bot brings to every turn, as its owner approved it. */
export interface BotHome {
  readonly homeDir: string;
  /** SOUL.md; blank while it only repeats the bot's name and purpose. */
  readonly soul: string;
  readonly memory: string;
  readonly skills: ReadonlyArray<{
    readonly name: string;
    readonly description: string;
    /** Where the bot reads the whole of it. */
    readonly file: string;
  }>;
}

/** What a new SOUL.md holds. */
const soulSeed = (bot: Bot) => `# ${bot.name}\n\n${bot.purpose}\n`;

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
  const homeDir = botHomeDir(baseDir, bot.id, path);
  yield* fileSystem.makeDirectory(homeDir, { recursive: true });
  const soulPath = path.join(homeDir, botFileName.soul);
  if (!(yield* fileSystem.exists(soulPath))) {
    yield* fileSystem.writeFileString(soulPath, soulSeed(bot));
  }
  const memoryPath = path.join(homeDir, botFileName.memory);
  if (!(yield* fileSystem.exists(memoryPath))) {
    yield* fileSystem.writeFileString(memoryPath, "# MEMORY.md\n\n");
  }
  return homeDir;
});

/** What a bot keeps is background for its turn, not the turn itself. */
const FILE_LIMIT = 8_000;
const forTurn = (content: string) =>
  content.length <= FILE_LIMIT ? content : `${content.slice(0, FILE_LIMIT)}\n\n[truncated]`;

/** The bot's home with as much of its files as a turn starts with. */
export const readBotHome = Effect.fn("readBotHome")(function* (baseDir: string, bot: Bot) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = yield* ensureBotHomeFiles(baseDir, bot);
  const soul = yield* fileSystem.readFileString(path.join(homeDir, botFileName.soul));
  const memory = yield* fileSystem.readFileString(path.join(homeDir, botFileName.memory));
  return {
    homeDir,
    soul: soul.trim() === soulSeed(bot).trim() ? "" : forTurn(soul.trim()),
    memory: forTurn(memory),
    skills: [],
  } satisfies BotHome;
});
