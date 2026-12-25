import type { Bot, BotId, BotLearn } from "@stego-dev/contracts";
import type * as Path from "effect/Path";

/** Bot homes live under the server state directory, keyed by the filesystem-safe bot id. */
export const botHomeDir = (baseDir: string, botId: BotId, path: Path.Path): string =>
  path.join(baseDir, "bots", botId.replaceAll(":", "-"));

export const botFileName = { soul: "SOUL.md", memory: "MEMORY.md" } as const;

const SKILL_FILE = /^skills\/([^/]+)\/SKILL\.md$/;

/** Where in its home a bot keeps a text; `bot_files` knows it by this. */
export const botFilePath = ({ file, skill = "" }: Pick<BotLearn, "file" | "skill">): string =>
  file === "skill" ? `skills/${skill}/SKILL.md` : botFileName[file];

/** The skill a file belongs to, if it is one's. */
export const skillOfFile = (file: string): string | undefined => SKILL_FILE.exec(file)?.[1];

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
export const soulSeed = ({ name, purpose }: Pick<Bot, "name" | "purpose">): string =>
  `# ${name}\n\n${purpose}\n`;

/** What a new MEMORY.md holds. */
export const MEMORY_SEED = "# MEMORY.md\n\n";
