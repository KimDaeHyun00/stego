// The reply an empty message box offers to the last answer of a thread or a bot. It is written once
// for an answer, and only for one that somebody looks at.
import type { SuggestedReply, SuggestedReplyInput } from "@stego-dev/contracts";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { botProse } from "../bots/botProse.ts";
import { OWNER_TASK_CONDITION } from "../bots/ownerTask.ts";
import {
  messageSearchText,
  nonPlaceholderMessageCondition,
} from "../orchestration-v2/messageSearchIndex.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import {
  CONTINUING_RUN_CONDITION,
  OWN_MESSAGE_CONDITION,
  OWN_THREAD_CONDITION,
} from "../workRecord/ownMessage.ts";
import { suggestedReply, suggestedReplyPrompt, type Exchange } from "./suggestedReplyText.ts";

export class SuggestedReplies extends Context.Service<
  SuggestedReplies,
  {
    /** Null when nothing is worth offering, and where nobody waits for a reply. */
    readonly suggest: (input: SuggestedReplyInput) => Effect.Effect<SuggestedReply>;
  }
>()("stego/suggestedReply/SuggestedReplies") {}

const EXCHANGES_READ = 12;
/** Passing through a conversation on the way to another one costs no request. */
const STAYS_FOR = Duration.millis(700);
/** An older conversation is opened to read it again. */
const RECENT = Duration.days(3);
/** A model that is down stays down a while. */
const PAUSE_AFTER_FAILURE = Duration.minutes(10);
const ANSWERS_KEPT = 200;
const WRITTEN_AT_ONCE = 2;

/** Newest first. Only the first one can still be replied to. */
interface ExchangeRow extends Exchange {
  readonly id: string;
  readonly begun_at: string;
  /** The answer is complete, and nobody works on for it. */
  readonly is_over: number;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const scope = yield* Effect.scope;
  const turns = yield* Semaphore.make(WRITTEN_AT_ONCE);
  const offers = new Map<string, Deferred.Deferred<SuggestedReply>>();
  let pausedUntil = 0;

  const readThread = (threadId: string) => sql<ExchangeRow>`
    SELECT
      run.run_id AS id,
      run.requested_at AS begun_at,
      -- A waiting run has answered and only saves its checkpoint.
      run.status IN ('completed', 'waiting') AND NOT EXISTS (
        SELECT 1
        FROM orchestration_v2_projection_subagents AS helper
        WHERE helper.thread_id = run.thread_id
          AND helper.run_id = run.run_id
          AND helper.status IN ('pending', 'running', 'waiting')
      ) AS is_over,
      CASE WHEN NOT (${sql.literal(CONTINUING_RUN_CONDITION)}) THEN (
        SELECT string_agg(${messageSearchText(sql)}, char(10) ORDER BY messages.created_at, messages.message_id)
        FROM orchestration_v2_projection_messages AS messages
        WHERE messages.run_id = run.run_id
          AND ${sql.literal(OWN_MESSAGE_CONDITION)}
          AND ${nonPlaceholderMessageCondition(sql)}
      ) END AS asked,
      (
        SELECT json_extract(answer.payload_json, '$.text')
        FROM orchestration_v2_projection_messages AS answer
        WHERE answer.run_id = run.run_id
          AND answer.role = 'assistant'
          AND answer.streaming = 0
          AND trim(json_extract(answer.payload_json, '$.text')) <> ''
        ORDER BY answer.created_at DESC, answer.message_id DESC
        LIMIT 1
      ) AS answer
    FROM orchestration_v2_projection_runs AS run
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
    WHERE run.thread_id = ${threadId}
      AND run.status <> 'rolled_back'
      AND NOT (run.status = 'cancelled' AND json_extract(run.payload_json, '$.startedAt') IS NULL)
      AND ${sql.literal(OWN_THREAD_CONDITION)}
    ORDER BY run.ordinal DESC
    LIMIT ${EXCHANGES_READ}
  `;

  const readBot = (botId: string) =>
    sql<ExchangeRow>`
      SELECT
        task.task_id AS id,
        task.created_at AS begun_at,
        task.status = 'done' AND NOT EXISTS (
          SELECT 1
          FROM bot_tasks AS part
          WHERE part.delegated_by_task_id = task.task_id
            AND part.status NOT IN ('done', 'failed', 'cancelled')
        ) AS is_over,
        CASE WHEN ${sql.literal(OWNER_TASK_CONDITION)} THEN task.prompt END AS asked,
        task.reply_excerpt AS answer
      FROM bot_tasks AS task
      JOIN bots AS bot ON bot.bot_id = task.bot_id
      WHERE task.bot_id = ${botId}
        AND task.kind <> 'review'
        -- Taken back before the bot read it. After a stopped one an earlier answer is behind them.
        AND NOT (task.status = 'cancelled' AND task.thread_id IS NULL)
        -- A later turn read it along with its own.
        AND task.joined_task_id IS NULL
        AND bot.deleted_at IS NULL
      ORDER BY task.ordinal DESC
      LIMIT ${EXCHANGES_READ}
    `.pipe(Effect.map((rows) => rows.map((row) => ({ ...row, answer: botProse(row.answer) }))));

  /** Undefined where no reply can be asked for, which may change; what was written is final. */
  const write = Effect.fn("SuggestedReplies.write")(
    function* (input: SuggestedReplyInput, id: string) {
      const rows = yield* (
        "runId" in input ? readThread(input.threadId) : readBot(input.botId)
      ).pipe(NodeSqliteClient.readOnly);
      const last = rows[0];
      const age = (yield* Clock.currentTimeMillis) - Date.parse(last?.begun_at ?? "");
      if (
        last?.id !== id ||
        last.is_over !== 1 ||
        last.answer === null ||
        age > Duration.toMillis(RECENT)
      ) {
        return undefined;
      }
      const { textGenerationModelSelection } = yield* serverSettings.getSettings;
      // Providers run in a working directory, and a reply must not read a checkout.
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "stego-suggested-reply-" });
      const { reply } = yield* textGeneration.generateSuggestedReply({
        cwd,
        modelSelection: textGenerationModelSelection,
        ...suggestedReplyPrompt(rows.toReversed()),
      });
      return suggestedReply(reply);
    },
    (writing) =>
      writing.pipe(
        Effect.scoped,
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            pausedUntil = (yield* Clock.currentTimeMillis) + Duration.toMillis(PAUSE_AFTER_FAILURE);
            yield* Effect.logWarning("could not suggest a reply", { cause });
            return undefined;
          }),
        ),
        turns.withPermits(1),
      ),
  );

  return SuggestedReplies.of({
    suggest: Effect.fn("SuggestedReplies.suggest")(function* (input) {
      const enabled = yield* serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.promptSuggestionsEnabled),
        Effect.orElseSucceed(() => false),
      );
      if (!enabled) return null;
      const id = "runId" in input ? input.runId : input.taskId;
      if (!offers.has(id)) yield* Effect.sleep(STAYS_FOR);
      const offered = offers.get(id);
      if (offered !== undefined) return yield* Deferred.await(offered);
      if ((yield* Clock.currentTimeMillis) < pausedUntil) return null;
      const offer = Deferred.makeUnsafe<SuggestedReply>();
      offers.set(id, offer);
      for (const oldest of offers.keys()) {
        if (offers.size <= ANSWERS_KEPT) break;
        offers.delete(oldest);
      }
      // Whoever asked may leave; the reply is there when they or another screen come back.
      yield* write(input, id).pipe(
        Effect.flatMap((written) => {
          if (written === undefined) offers.delete(id);
          return Deferred.succeed(offer, written ?? null);
        }),
        Effect.forkIn(scope),
      );
      return yield* Deferred.await(offer);
    }),
  });
});

export const layer = Layer.effect(SuggestedReplies, make);
