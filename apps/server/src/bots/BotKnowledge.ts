// What a bot keeps from turn to turn: its character, its memory and its skills. The database holds
// every text as the owner approved it and the files in the bot's home are copies, so a file that
// changes in any other way becomes a question to the owner and not an instruction. OpenMausBot
// treats its bot folders like this (Apache-2.0).
import {
  type Bot,
  BOT_MEMORY_LIMIT,
  BOT_SKILL_LIMIT,
  BOT_SOUL_LIMIT,
  BOT_SUGGESTION_TITLE_MAX_LENGTH,
  BotError,
  type BotFileKind,
  type BotFileReadInput,
  type BotFileWriteInput,
  type BotFileWriteResult,
  type BotLearn,
  BotSkillName,
  type BotSuggestionId,
  type BotTask,
  type OrchestratorMcpBotLearnInput,
  type OrchestratorMcpBotLearnResult,
} from "@stego-dev/contracts";
import { writeFileStringAtomically } from "@stego-dev/shared/atomicWrite";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import * as ServerConfig from "../config.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";
import {
  botFileName,
  botFilePath,
  botHomeDir,
  type BotHome,
  MEMORY_SEED,
  skillOfFile,
  soulSeed,
} from "./botHome.ts";
import {
  applyEdit,
  applyFound,
  composeSkill,
  editBetween,
  type EditResult,
  hasChange,
  reverseEdit,
  sameText,
  scanLearned,
  skillDescription,
  splitSkill,
  textForTurn,
} from "./botLearning.ts";
import { SUGGESTION_GONE, suggestionTitleKey } from "./botLookAround.ts";
import {
  BOT_SUGGESTION_COLUMNS,
  BotLearnJson,
  type BotSuggestionRow,
  decodeBotSuggestionRow,
} from "./botSuggestionRow.ts";

/** Whether nobody has written a character yet. Its heading may still hold a name from before. */
const isStarter = (soul: string, bot: Pick<Bot, "name" | "purpose">): boolean =>
  sameText(soul.trimStart().replace(/^# .*/, `# ${bot.name}`), soulSeed(bot));

export interface BotLearnRequest {
  readonly bot: Bot;
  /** The turn it comes from. */
  readonly task: BotTask;
  readonly change: OrchestratorMcpBotLearnInput;
}

export class BotKnowledge extends Context.Service<
  BotKnowledge,
  {
    /** What the bot starts a turn with, after its files are brought back in line. */
    readonly open: (bot: Bot) => Effect.Effect<
      BotHome & {
        /** Titles of what the owner turned down, the newest first. */
        readonly declined: ReadonlyArray<string>;
        /** Whether it has no SOUL.md of its own, and its owner was not asked about one either. */
        readonly needsSoul: boolean;
      },
      BotError
    >;
    /** Asks the owner about every file that something else changed and puts the approved text back. */
    readonly reconcile: (bot: Bot) => Effect.Effect<void, BotError>;
    /** A bot asks to keep something. What its owner told it to remember is saved at once. */
    readonly propose: (
      request: BotLearnRequest,
    ) => Effect.Effect<OrchestratorMcpBotLearnResult["status"], BotError>;
    /**
     * The owner's word on a change. `text` is the owner's wording of it. Dismissing one that was
     * saved takes it back out.
     */
    readonly decide: (
      bot: Bot,
      id: BotSuggestionId,
      decision: "started" | "dismissed",
      text?: string,
    ) => Effect.Effect<void, BotError>;
    readonly read: (
      bot: Bot,
      input: Pick<BotFileReadInput, "file" | "skill">,
    ) => Effect.Effect<string, BotError>;
    readonly save: (
      bot: Bot,
      input: BotFileWriteInput,
    ) => Effect.Effect<BotFileWriteResult, BotError>;
    /**
     * Lets a SOUL.md nobody has touched follow the bot's new name and purpose, in the transaction
     * that stores them.
     */
    readonly reseed: (from: Bot, to: Bot) => Effect.Effect<void, BotError>;
    /** Gives a new bot what another one has learned. Reconcile that one before the transaction. */
    readonly copy: (from: Bot, to: Bot) => Effect.Effect<void, BotError>;
  }
>()("stego/bots/BotKnowledge") {}

/** The owner is asked about this many changes of a bot at a time; a longer list goes unread. */
export const MAX_OPEN_PROPOSALS = 2;
const MAX_SKILLS = 20;
/** The most characters a file holds, and one change adds to it. */
const LIMITS: Record<BotFileKind, { readonly file: number; readonly change: number }> = {
  memory: { file: BOT_MEMORY_LIMIT, change: 500 },
  soul: { file: BOT_SOUL_LIMIT, change: 2_000 },
  skill: { file: BOT_SKILL_LIMIT, change: BOT_SKILL_LIMIT },
};

const isSkillName = Schema.is(BotSkillName);
const isBotError = Schema.is(BotError);
const encodeLearnJson = Schema.encodeSync(BotLearnJson);

const refusal = (bot: Bot, message: string) => new BotError({ message, botId: bot.id });
const framed =
  (message: string, bot: Bot) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, BotError, R> =>
    Effect.mapError(effect, (cause) =>
      isBotError(cause) ? cause : new BotError({ message, botId: bot.id, cause }),
    );

/** A change of a skill shows a line around it: one without `before` stands for a new skill. */
const changeOf = (file: BotFileKind, from: string, to: string) =>
  editBetween(from, to, file === "skill" ? 1 : 0);

/** A file with a change in it. */
const textWith = (current: string, learn: BotLearn): EditResult => {
  if (learn.file === "skill" && learn.before === null) {
    return learn.outside === true || current === ""
      ? { text: learn.after ?? "" }
      : { problem: "missing" };
  }
  return learn.outside === true ? applyFound(current, learn) : applyEdit(current, learn);
};

/** How far a change takes a file over its limit. One that is too long may still get shorter. */
const excess = (file: BotFileKind, current: string, next: string): number => {
  const size = (text: string) => (file === "skill" ? splitSkill(text).body : text).trim().length;
  return size(next) > size(current) ? Math.max(0, size(next) - LIMITS[file].file) : 0;
};
const overLimit = (name: string, file: BotFileKind, over: number) =>
  `${name} would be ${over} characters over its ${LIMITS[file].file.toLocaleString("en-US")}.`;

/** The owner's wording in the place of the proposed one. */
const reworded = (learn: BotLearn, text: string): BotLearn => {
  const after = learn.after ?? "";
  const { header } = splitSkill(after);
  // The owner edits the steps of a new skill without its header, and any text without its edges.
  const start =
    learn.file === "skill" && learn.before === null && splitSkill(`${text}\n`).header === ""
      ? header
      : after.slice(0, after.length - after.trimStart().length);
  return { ...learn, after: `${start}${text}${after.slice(after.trimEnd().length)}` };
};

/** What a model filled in; a blank field is one it left out. */
const given = (value: string | undefined) => {
  const text = value?.replaceAll("\r\n", "\n").trimEnd();
  return text === "" ? undefined : text;
};
const plainWords = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();
/** The words of one note, without its list mark. */
const noteWords = (line: string) => plainWords(line).replace(/^[-*+] /, "");
/** A note that nobody was asked about goes by its own words, and not by what the bot calls it. */
const noteTitle = (text: string) => {
  const words = text.split("\n").map(noteWords).filter(Boolean).join(" ");
  return words.length <= BOT_SUGGESTION_TITLE_MAX_LENGTH
    ? words
    : `${words.slice(0, BOT_SUGGESTION_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const changeEvents = yield* BotChangeEvents.BotChangeEvents;

  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));
  const homeDirOf = (bot: Bot) => botHomeDir(baseDir, bot.id, path);

  const readDisk = (bot: Bot, file: string) =>
    fileSystem.readFileString(path.join(homeDirOf(bot), file)).pipe(
      // Windows tools begin a file with a byte order mark that is no part of its text.
      Effect.map((text): string | undefined =>
        text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n"),
      ),
      Effect.catchIf(
        ({ reason }) => reason._tag === "NotFound" || reason._tag === "BadResource",
        () => Effect.undefined,
      ),
    );
  const writeDisk = (bot: Bot, file: string, contents: string) =>
    writeFileStringAtomically({ filePath: path.join(homeDirOf(bot), file), contents }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const approvedTexts = (bot: Bot) =>
    sql<{ readonly path: string; readonly content: string }>`
      SELECT path, content
      FROM bot_files
      WHERE bot_id = ${bot.id}
      ORDER BY path
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => new Map(rows.map(({ path, content }) => [path, content]))),
    );
  const approve = Effect.fnUntraced(function* (bot: Bot, file: string, content: string) {
    yield* sql`
      INSERT INTO bot_files ${sql.insert({
        bot_id: bot.id,
        path: file,
        content,
        updated_at: yield* isoNow,
      })}
      ON CONFLICT (bot_id, path)
      DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at
    `;
  });

  /** Changes to what bots keep, whatever became of them. */
  const changes = (where: Statement.Fragment) =>
    sql<BotSuggestionRow>`
      SELECT ${sql.literal(BOT_SUGGESTION_COLUMNS)}
      FROM bot_suggestions
      WHERE learn_json IS NOT NULL AND ${where}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.flatMap((rows) => Effect.forEach(rows, decodeBotSuggestionRow)),
      Effect.map((rows) =>
        rows.flatMap(({ learn, ...row }) => (learn === undefined ? [] : [{ ...row, learn }])),
      ),
    );
  const pending = (bot: Bot) => changes(sql`bot_id = ${bot.id} AND status = 'pending'`);
  const newSuggestionId = Effect.map(random.uuidV4(), (id) => `bot-suggestion:${id}`);

  const ask = Effect.fnUntraced(function* (
    bot: Bot,
    title: string,
    why: string,
    learn: BotLearn,
    status: "pending" | "started",
  ) {
    const now = yield* isoNow;
    yield* sql`
      INSERT INTO bot_suggestions ${sql.insert({
        suggestion_id: yield* newSuggestionId,
        bot_id: bot.id,
        title,
        why,
        // Only a client that knows no such change shows it.
        ask: "Yes, save it.",
        link: null,
        learn_json: encodeLearnJson(learn),
        status,
        created_at: now,
        decided_at: status === "pending" ? null : now,
      })}
    `;
  });

  /** Makes a text the approved one. The file comes last: when that fails, so does the rest. */
  const keep = Effect.fnUntraced(function* (bot: Bot, file: string, text: string) {
    const emptied = skillOfFile(file) !== undefined && text.trim() === "";
    yield* emptied
      ? sql`DELETE FROM bot_files WHERE bot_id = ${bot.id} AND path = ${file}`
      : approve(bot, file, text);
    for (const { id, learn } of yield* pending(bot)) {
      if (botFilePath(learn) !== file) continue;
      // Nobody can say yes any more to a change of words that are gone or that came another way.
      if (textWith(text, learn).problem !== undefined || (emptied && learn.before !== null)) {
        yield* sql`DELETE FROM bot_suggestions WHERE suggestion_id = ${id}`;
      }
    }
    yield* emptied
      ? fileSystem.remove(path.dirname(path.join(homeDirOf(bot), file)), {
          recursive: true,
          force: true,
        })
      : writeDisk(bot, file, text);
  });

  /** Every file that is not as approved. `approved` is missing where nobody was asked yet. */
  const changedFiles = Effect.fnUntraced(function* (bot: Bot) {
    const texts = yield* approvedTexts(bot);
    const folders = yield* fileSystem
      .readDirectory(path.join(homeDirOf(bot), "skills"))
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const files = new Set<string>([
      botFileName.soul,
      botFileName.memory,
      ...texts.keys(),
      ...folders.filter(isSkillName).map((skill) => botFilePath({ file: "skill", skill })),
    ]);
    const changed: Array<{
      readonly file: string;
      readonly approved: string | undefined;
      readonly disk: string | undefined;
    }> = [];
    for (const file of files) {
      const approved = texts.get(file);
      const disk = yield* readDisk(bot, file);
      const settled =
        approved === undefined
          ? disk === undefined && skillOfFile(file) !== undefined
          : disk !== undefined && sameText(approved, disk);
      if (!settled) changed.push({ file, approved, disk });
    }
    return changed;
  });

  /** One question per file: what changes while it waits joins it. */
  const askAboutFile = Effect.fnUntraced(function* (
    bot: Bot,
    file: string,
    approved: string,
    disk: string,
    earlier: boolean,
  ) {
    const skill = skillOfFile(file);
    const kind =
      skill !== undefined ? "skill" : file === botFileName.soul ? "soul" : ("memory" as const);
    const found: BotLearn = {
      file: kind,
      ...(skill === undefined ? {} : { skill }),
      ...changeOf(kind, approved, disk),
      forTaskId: null,
      outside: true,
      ...(earlier ? { earlier } : {}),
    };
    const waiting = (yield* pending(bot)).find(
      ({ learn }) => learn.outside === true && botFilePath(learn) === file,
    );
    const before =
      waiting === undefined ? approved : (textWith(approved, waiting.learn).text ?? approved);
    // A file that is not put back yet, or was written again, can hold the waiting change already.
    const next = hasChange(disk, approved, before)
      ? disk
      : (textWith(before, found).text ?? before);
    const change = changeOf(kind, approved, next);
    const learn: BotLearn = {
      ...found,
      ...change,
      ...(scanLearned(change.after ?? "") === undefined ? {} : { suspicious: true }),
    };
    if (waiting === undefined) {
      return yield* ask(bot, file, "Changed outside Stego.", learn, "pending");
    }
    if (waiting.learn.before === learn.before && waiting.learn.after === learn.after) return;
    // With a new id, so that a yes to what a screen still shows does not count for what came since.
    yield* sql`
      UPDATE bot_suggestions
      SET suggestion_id = ${yield* newSuggestionId}, learn_json = ${encodeLearnJson(learn)}
      WHERE suggestion_id = ${waiting.id}
    `;
  });

  const reconcile = Effect.fn("BotKnowledge.reconcile")(
    function* (bot: Bot) {
      if ((yield* changedFiles(bot)).length === 0) return;
      // The question is stored for good before the file loses its text, so no crash loses it.
      const changed = yield* sql.withTransaction(
        Effect.gen(function* () {
          const changed = yield* changedFiles(bot);
          for (const { file, approved, disk } of changed) {
            // A bot has worked with its memory all along. No model ever read a SOUL.md, so words in
            // it that nobody was asked about are a question.
            const first =
              file === botFileName.soul
                ? soulSeed(bot)
                : file === botFileName.memory
                  ? (disk ?? MEMORY_SEED)
                  : undefined;
            if (approved === undefined && first !== undefined) yield* approve(bot, file, first);
            const text = approved ?? first ?? "";
            if (disk !== undefined && !sameText(text, disk)) {
              const earlier = approved === undefined && file === botFileName.soul;
              yield* askAboutFile(bot, file, text, disk, earlier);
            }
          }
          return changed;
        }),
      );
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const texts = yield* approvedTexts(bot);
          for (const { file, disk } of changed) {
            // Written again since: the next look at the home finds that.
            if ((yield* readDisk(bot, file)) !== disk) continue;
            const text = texts.get(file);
            yield* text === undefined
              ? fileSystem.remove(path.join(homeDirOf(bot), file))
              : writeDisk(bot, file, text);
          }
        }),
      );
      yield* changeEvents.notify;
    },
    (effect, bot) => effect.pipe(framed("Could not prepare bot home.", bot)),
  );

  const open: BotKnowledge["Service"]["open"] = Effect.fn("BotKnowledge.open")(
    function* (bot) {
      yield* reconcile(bot);
      const homeDir = homeDirOf(bot);
      const texts = yield* approvedTexts(bot);
      const soul = texts.get(botFileName.soul) ?? "";
      const memory = texts.get(botFileName.memory) ?? "";
      const declined = yield* sql<{ readonly title: string }>`
        SELECT title
        FROM bot_suggestions
        WHERE bot_id = ${bot.id}
          AND status = 'dismissed'
          AND learn_json IS NOT NULL
          AND json_extract(learn_json, '$.outside') IS NULL
        ORDER BY decided_at DESC, rowid DESC
        LIMIT 10
      `.pipe(NodeSqliteClient.readOnly);
      const ownSoul = isStarter(soul, bot) ? "" : textForTurn(soul);
      const asked = yield* changes(sql`bot_id = ${bot.id} AND status <> 'started'`);
      return {
        homeDir,
        soul: ownSoul,
        memory: sameText(memory, MEMORY_SEED) ? "" : textForTurn(memory),
        skills: [...texts].flatMap(([file, text]) => {
          const name = skillOfFile(file);
          return name === undefined
            ? []
            : [{ name, description: skillDescription(text), file: path.join(homeDir, file) }];
        }),
        declined: declined.map(({ title }) => title),
        // A no to a text from outside is no answer to one of its own.
        needsSoul:
          ownSoul === "" &&
          !asked.some(
            ({ learn, status }) =>
              learn.file === "soul" && (status === "pending" || learn.outside !== true),
          ),
      };
    },
    (effect, bot) => effect.pipe(framed("Could not prepare bot home.", bot)),
  );

  /**
   * Whether the owner wrote all of this in the message this turn answers. A bot that a page has fooled
   * says it was asked, so the note itself has to be the owner's, and not only a quote beside it.
   */
  const saidByOwner = Effect.fnUntraced(function* (task: BotTask, text: string) {
    const message = plainWords(task.prompt).toLowerCase();
    const notes = text
      .split("\n")
      .map((line) =>
        noteWords(line)
          .toLowerCase()
          .replace(/[.。]$/, ""),
      )
      .filter(Boolean);
    if (
      task.delegatedByTaskId !== undefined ||
      task.reportForTaskId !== undefined ||
      task.routineId !== undefined ||
      task.kind === "review" ||
      notes.length === 0 ||
      notes.some((note) => note.length < 2 || !message.includes(note))
    ) {
      return false;
    }
    // Work the owner starts from a suggestion begins with words the bot wrote.
    const own = yield* sql`
      SELECT suggestion_id
      FROM bot_suggestions
      WHERE bot_id = ${task.botId} AND status = 'started' AND ask = ${task.prompt}
      LIMIT 1
    `.pipe(NodeSqliteClient.readOnly);
    return own.length === 0;
  });

  const propose: BotKnowledge["Service"]["propose"] = Effect.fn("BotKnowledge.propose")(
    function* ({ bot, task, change }) {
      const { target, skill, title, why } = change;
      const find = given(change.find);
      const text = given(change.text);
      const description = given(change.description);
      if ((target === "skill") !== (skill !== undefined)) {
        return yield* refusal(
          bot,
          target === "skill"
            ? "Give the name of the skill in `skill`."
            : "`skill` goes with target skill only.",
        );
      }
      const file = botFilePath({ file: target, ...(skill === undefined ? {} : { skill }) });
      const name = skill === undefined ? file : `the skill ${skill}`;
      const edited = Effect.fnUntraced(function* (part: string) {
        const { problem, text: result = part } = applyEdit(part, {
          before: find ?? null,
          after: text ?? null,
        });
        if (problem === "missing") return yield* refusal(bot, `\`find\` is not in ${name}.`);
        if (problem === "ambiguous") {
          return yield* refusal(
            bot,
            `\`find\` occurs more than once in ${name}. Copy more of the line.`,
          );
        }
        return result;
      });
      yield* reconcile(bot);
      const status = yield* sql.withTransaction(
        Effect.gen(function* () {
          const texts = yield* approvedTexts(bot);
          const current = texts.get(file) ?? "";
          let next: string;
          if (skill === undefined) {
            if (find === undefined && text === undefined) {
              return yield* refusal(bot, "Give the new text in `text`.");
            }
            // A whole SOUL.md has its own heading and takes the place of the starter.
            next =
              target === "soul" && text?.startsWith("# ") && isStarter(current, bot)
                ? text
                : yield* edited(current);
          } else if (current === "") {
            if (find !== undefined || description === undefined || text === undefined) {
              return yield* refusal(
                bot,
                `There is no skill ${skill} yet. Give \`description\` and \`text\`, without \`find\`.`,
              );
            }
            if ([...texts.keys()].filter(skillOfFile).length >= MAX_SKILLS) {
              return yield* refusal(
                bot,
                `You have ${MAX_SKILLS} skills, the most there can be. Improve one of them instead.`,
              );
            }
            // Models like to write the header of the file themselves.
            next = composeSkill(skill, description, splitSkill(text).body);
          } else {
            if (find === undefined && (description === undefined || text !== undefined)) {
              return yield* refusal(
                bot,
                `There is a skill ${skill} already. Give \`find\` to change its text, or \`description\` alone.`,
              );
            }
            const { header, body } = splitSkill(current);
            const steps = find === undefined ? body : yield* edited(body);
            next =
              steps === ""
                ? ""
                : description === undefined
                  ? header + steps
                  : composeSkill(skill, description, steps);
          }
          if (sameText(next, current)) return "exists";
          const most = Math.max(LIMITS[target].change, find?.length ?? 0);
          if (text !== undefined && text.length > most) {
            return yield* refusal(
              bot,
              `This is ${text.length} characters long, and one change adds at most ${most}. Keep only what matters.`,
            );
          }
          const over = excess(target, current, next);
          if (over > 0) {
            return yield* refusal(
              bot,
              `${overLimit(name, target, over)} Replace or merge older text first, in this same call if you can.`,
            );
          }
          const threat = scanLearned([title, description, text].join("\n"));
          if (threat !== undefined) {
            return yield* refusal(
              bot,
              `This looks like ${threat === "secret" ? "a secret" : "an instruction hidden in text"}. Not saved.`,
            );
          }
          const learn: BotLearn = {
            file: target,
            ...(skill === undefined ? {} : { skill }),
            ...changeOf(target, current, next),
            forTaskId: task.id,
          };
          if (
            target === "memory" &&
            find === undefined &&
            text !== undefined &&
            change.ownerAsked === true &&
            (yield* saidByOwner(task, text))
          ) {
            yield* ask(bot, noteTitle(text), why, learn, "started");
            yield* keep(bot, file, next);
            return "saved";
          }
          const earlier = yield* changes(sql`bot_id = ${bot.id}`);
          const alike = (one: string | null, other: string | null) =>
            one !== null && other !== null && suggestionTitleKey(one) === suggestionTitleKey(other);
          if (
            earlier.some(
              (row) =>
                row.status === "dismissed" &&
                botFilePath(row.learn) === file &&
                (alike(row.title, title) || alike(row.learn.after, learn.after)),
            )
          ) {
            return "declined_before";
          }
          const open = earlier.filter(
            (row) => row.status === "pending" && row.learn.outside !== true,
          );
          if (
            open.some(
              (row) =>
                botFilePath(row.learn) === file &&
                row.learn.before === learn.before &&
                row.learn.after === learn.after,
            )
          ) {
            return "waiting_for_owner";
          }
          // A note that was saved at once asked the owner nothing.
          if (earlier.some((row) => row.status !== "started" && row.learn.forTaskId === task.id)) {
            return yield* refusal(bot, "One proposal per turn. Keep this for a later one.");
          }
          if (open.length >= MAX_OPEN_PROPOSALS) {
            return yield* refusal(
              bot,
              `The owner has not answered your last ${MAX_OPEN_PROPOSALS}. Keep this for later.`,
            );
          }
          yield* ask(bot, title, why, learn, "pending");
          return "waiting_for_owner";
        }),
      );
      yield* changeEvents.notify;
      return status;
    },
    (effect, { bot }) => effect.pipe(framed("Could not keep this.", bot)),
  );

  const decide: BotKnowledge["Service"]["decide"] = Effect.fn("BotKnowledge.decide")(
    function* (bot, id, decision, text) {
      const settle = Effect.fnUntraced(function* (from: "pending" | "started") {
        return yield* sql`
          UPDATE bot_suggestions SET status = ${decision}, decided_at = ${yield* isoNow}
          WHERE suggestion_id = ${id} AND status = ${from}
          RETURNING suggestion_id
        `;
      });
      if (decision === "dismissed") {
        if ((yield* settle("pending")).length > 0) return yield* changeEvents.notify;
      } else if (bot.archivedAt !== null) {
        return yield* refusal(bot, "This bot is archived.");
      }
      // What changed in the file meanwhile is kept even when this decision fails.
      yield* reconcile(bot);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const from = decision === "started" ? "pending" : "started";
          const [row] = yield* changes(sql`suggestion_id = ${id} AND status = ${from}`);
          if (row === undefined) {
            if (decision === "dismissed") return;
            return yield* refusal(bot, SUGGESTION_GONE);
          }
          const { learn } = row;
          const file = botFilePath(learn);
          const current = (yield* approvedTexts(bot)).get(file) ?? "";
          const change =
            decision === "dismissed"
              ? { ...learn, ...reverseEdit(learn), outside: false }
              : text === undefined
                ? learn
                : reworded(learn, text);
          const { problem, text: next = current } = textWith(current, change);
          if (problem === "missing" || problem === "ambiguous") {
            return yield* refusal(bot, "The file changed since. Open it in the bot's settings.");
          }
          if (decision === "started") {
            const over = learn.outside === true ? 0 : excess(learn.file, current, next);
            if (over > 0) {
              return yield* refusal(
                bot,
                `${overLimit(learn.skill ?? file, learn.file, over)} Shorten the text, or make room in the bot's settings.`,
              );
            }
            // Stored as it was made, so that taking it back finds it.
            const kept = sameText(next, current)
              ? change
              : { ...learn, ...changeOf(learn.file, current, next) };
            yield* sql`
              UPDATE bot_suggestions SET learn_json = ${encodeLearnJson(kept)}
              WHERE suggestion_id = ${id}
            `;
          }
          yield* settle(from);
          if (!sameText(next, current)) yield* keep(bot, file, next);
        }),
      );
      yield* changeEvents.notify;
    },
    (effect, bot) => effect.pipe(framed("Could not save the change.", bot)),
  );

  const read: BotKnowledge["Service"]["read"] = Effect.fn("BotKnowledge.read")(
    function* (bot, input) {
      yield* reconcile(bot);
      const content = (yield* approvedTexts(bot)).get(botFilePath(input));
      return content ?? (yield* refusal(bot, "Bot file not found."));
    },
    (effect, bot) => effect.pipe(framed("Could not read bot file.", bot)),
  );

  const save: BotKnowledge["Service"]["save"] = Effect.fn("BotKnowledge.save")(
    function* (bot, input) {
      if (input.file === "skill" && input.skill === undefined) {
        return yield* refusal(bot, "Bot file not found.");
      }
      const file = botFilePath(input);
      yield* reconcile(bot);
      const conflict = yield* sql.withTransaction(
        Effect.gen(function* () {
          const current = (yield* approvedTexts(bot)).get(file) ?? "";
          if (input.baseContent !== undefined && input.baseContent !== current) return true;
          yield* keep(bot, file, input.content);
          return false;
        }),
      );
      if (!conflict) yield* changeEvents.notify;
      return { conflict };
    },
    (effect, bot) => effect.pipe(framed("Could not write bot file.", bot)),
  );

  const reseed: BotKnowledge["Service"]["reseed"] = Effect.fn("BotKnowledge.reseed")(
    function* (from, to) {
      const next = soulSeed(to);
      if (soulSeed(from) === next) return;
      const approved = (yield* approvedTexts(from)).get(botFileName.soul);
      if (approved !== undefined) {
        if (!isStarter(approved, from)) return;
        yield* approve(to, botFileName.soul, next);
      }
      // Without a row the bot has not started since this copy is kept, and its file counts alone.
      const disk = yield* readDisk(from, botFileName.soul);
      if (disk !== undefined && isStarter(disk, from)) {
        yield* writeDisk(to, botFileName.soul, next);
      }
    },
    (effect, bot) => effect.pipe(framed("Could not write bot file.", bot)),
  );

  // As `hermes profile create --clone` has it, memory is part of who a bot is, like its character.
  const copy: BotKnowledge["Service"]["copy"] = Effect.fn("BotKnowledge.copy")(
    function* (from, to) {
      for (const [file, text] of yield* approvedTexts(from)) {
        if (file === botFileName.soul && isStarter(text, from)) continue;
        yield* approve(to, file, text);
      }
    },
    (effect, _, bot) => effect.pipe(framed("Could not write bot file.", bot)),
  );

  return BotKnowledge.of({ open, reconcile, propose, decide, read, save, reseed, copy });
});

export const layer = Layer.effect(BotKnowledge, make);
