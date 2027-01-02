import { BotTaskId, MessageId, type RunId, type ThreadId } from "@stego-dev/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const BOT_TASK_MESSAGE_PREFIX = "bot-task-message:";

/** The message a bot's task is sent as. Each phase and each round of a review has its own. */
export const botTaskMessageId = (taskId: BotTaskId, suffix: string): MessageId =>
  MessageId.make(`${BOT_TASK_MESSAGE_PREFIX}${taskId}${suffix}`);

export const isBotTaskMessageId = (messageId: MessageId): boolean =>
  messageId.startsWith(BOT_TASK_MESSAGE_PREFIX);

export class BotTaskInputStoreError extends Schema.TaggedError<BotTaskInputStoreError>()(
  "BotTaskInputStoreError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface BotTaskInputStoreShape {
  /**
   * Records the exact model input for one bot dispatch before the message is sent. The first write
   * wins: one accepted message must mean one immutable input across every retry and recovery replay.
   */
  readonly put: (input: {
    readonly messageId: MessageId;
    readonly taskId: BotTaskId;
    readonly phase: "plan" | "execute";
    readonly renderedInput: string;
  }) => Effect.Effect<void, BotTaskInputStoreError>;
  /** The stored model input for a message the bot dispatcher sent, if this message is one. */
  readonly forMessage: (
    messageId: MessageId,
  ) => Effect.Effect<string | undefined, BotTaskInputStoreError>;
  /**
   * The stored input a run still works by: its own message's, or else the last one before it in the
   * thread, because a swarm hands a member its rules only once.
   */
  readonly forRun: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) => Effect.Effect<string | undefined, BotTaskInputStoreError>;
  /** Every message id a bot dispatch owns, for excluding them from slash-command classification. */
  readonly ownedMessageIds: () => Effect.Effect<ReadonlySet<string>, BotTaskInputStoreError>;
}

export class BotTaskInputStore extends Context.Service<BotTaskInputStore, BotTaskInputStoreShape>()(
  "stego/bots/BotTaskInputs/BotTaskInputStore",
) {}

export const layer: Layer.Layer<BotTaskInputStore, never, SqlClient.SqlClient> = Layer.effect(
  BotTaskInputStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));
    const storeError = (message: string) => (cause: unknown) =>
      new BotTaskInputStoreError({ message, cause });

    const put: BotTaskInputStoreShape["put"] = Effect.fnUntraced(function* (input) {
      const now = yield* isoNow;
      yield* sql`
        INSERT INTO bot_task_inputs (message_id, task_id, phase, rendered_input, created_at)
        VALUES (${input.messageId}, ${input.taskId}, ${input.phase}, ${input.renderedInput}, ${now})
        ON CONFLICT (message_id) DO NOTHING
      `.pipe(Effect.mapError(storeError("Could not store bot task input.")));
    });

    const forMessage: BotTaskInputStoreShape["forMessage"] = Effect.fnUntraced(
      function* (messageId) {
        const rows = yield* sql<{ readonly rendered_input: string }>`
        SELECT rendered_input
        FROM bot_task_inputs
        WHERE message_id = ${messageId}
        LIMIT 1
      `.pipe(Effect.mapError(storeError("Could not load bot task input.")));
        return rows[0]?.rendered_input;
      },
    );

    const forRun: BotTaskInputStoreShape["forRun"] = Effect.fnUntraced(function* ({
      runId,
      threadId,
    }) {
      const rows = yield* sql<{ readonly rendered_input: string }>`
          SELECT input.rendered_input
          FROM orchestration_v2_projection_runs AS run
          INNER JOIN bot_task_inputs AS input
            ON input.message_id = json_extract(run.payload_json, '$.userMessageId')
          WHERE run.thread_id = ${threadId}
            AND run.ordinal <= (
              SELECT ordinal FROM orchestration_v2_projection_runs WHERE run_id = ${runId}
            )
          ORDER BY run.ordinal DESC
          LIMIT 1
        `.pipe(Effect.mapError(storeError("Could not load the input a bot works by.")));
      return rows[0]?.rendered_input;
    });

    const ownedMessageIds: BotTaskInputStoreShape["ownedMessageIds"] = Effect.fnUntraced(
      function* () {
        const rows = yield* sql<{ readonly message_id: string }>`
          SELECT message_id
          FROM bot_task_inputs
        `.pipe(Effect.mapError(storeError("Could not list bot task input messages.")));
        return new Set(rows.map((row) => row.message_id));
      },
    );

    return BotTaskInputStore.of({ put, forMessage, forRun, ownedMessageIds });
  }),
);
