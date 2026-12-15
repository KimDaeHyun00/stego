// Bots are durable agents a user names, binds to a project and feeds prompts. Enqueueing wakes the
// dispatcher synchronously so the mutation returns the task's dispatch state, while turn completion
// and later queue progress stay in the dispatcher.
import {
  Bot,
  BotError,
  BotId,
  BotTask,
  BotTaskId,
  CompletionReceipt,
  OrchestrationV2ProviderFailure,
  DEFAULT_BOT_PURPOSE,
  type BotCreateInput,
  type BotListResult,
  BotSubscriptionSnapshot,
  type BotMutationResult,
  type BotTaskApproveInput,
  type BotTaskCancelInput,
  type BotTaskEnqueueInput,
  type BotTaskListInput,
  type BotTaskListResult,
  type BotTaskMutationResult,
  type BotTaskRejectInput,
  type BotUpdateInput,
  ModelSelection,
} from "@stego-dev/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as BotDispatcher from "./BotDispatcher.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";

export class BotService extends Context.Service<
  BotService,
  {
    readonly list: () => Effect.Effect<BotListResult, BotError>;
    /** The roster and every task, re-read after each committed write to the bots tables. */
    readonly subscribe: () => Stream.Stream<BotSubscriptionSnapshot, BotError>;
    readonly create: (input: BotCreateInput) => Effect.Effect<BotMutationResult, BotError>;
    readonly update: (input: BotUpdateInput) => Effect.Effect<BotMutationResult, BotError>;
    readonly listTasks: (input: BotTaskListInput) => Effect.Effect<BotTaskListResult, BotError>;
    readonly enqueueTask: (
      input: BotTaskEnqueueInput,
    ) => Effect.Effect<BotTaskMutationResult, BotError>;
    readonly cancelTask: (
      input: BotTaskCancelInput,
    ) => Effect.Effect<BotTaskMutationResult, BotError>;
    readonly approveTask: (
      input: BotTaskApproveInput,
    ) => Effect.Effect<BotTaskMutationResult, BotError>;
    readonly rejectTask: (
      input: BotTaskRejectInput,
    ) => Effect.Effect<BotTaskMutationResult, BotError>;
  }
>()("stego/bots/BotService") {}

function botError(message: string, input?: { botId?: BotId; taskId?: BotTaskId; cause?: unknown }) {
  return new BotError({
    message,
    ...(input?.botId === undefined ? {} : { botId: input.botId }),
    ...(input?.taskId === undefined ? {} : { taskId: input.taskId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

interface BotRow {
  readonly bot_id: string;
  readonly name: string;
  readonly purpose: string;
  readonly avatar_seed: string;
  readonly avatar_hue: number;
  readonly project_id: string;
  readonly model_selection_json: string | null;
  readonly plan_gate: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly archived_at: string | null;
}

interface BotTaskRow {
  readonly task_id: string;
  readonly bot_id: string;
  readonly ordinal: number;
  readonly prompt: string;
  readonly status: string;
  readonly thread_id: string | null;
  readonly plan_text: string | null;
  readonly outcome: string | null;
  readonly outcome_detail_json: string | null;
  readonly kind: string;
  readonly reply_excerpt: string | null;
  readonly failure_detail: string | null;
  readonly created_at: string;
  readonly completed_at: string | null;
}

const decodeBot = Schema.decodeUnknownEffect(Bot);
const decodeBotTask = Schema.decodeUnknownEffect(BotTask);
const ModelSelectionJson = Schema.fromJsonString(ModelSelection);
const CompletionReceiptJson = Schema.fromJsonString(CompletionReceipt);
const ProviderFailureJson = Schema.fromJsonString(OrchestrationV2ProviderFailure);
const decodeProviderFailureJson = Schema.decodeUnknownEffect(ProviderFailureJson);
const decodeCompletionReceiptJson = Schema.decodeUnknownEffect(CompletionReceiptJson);
const decodeModelSelectionJson = Schema.decodeUnknownEffect(ModelSelectionJson);
// Encoding a decoded selection is total; the stringify inside cannot throw for one.
const encodeModelSelectionJson = Schema.encodeSync(ModelSelectionJson);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const dispatcher = yield* BotDispatcher.BotDispatcher;
  const changeEvents = yield* BotChangeEvents.BotChangeEvents;

  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));

  const newUuid = (message: string) =>
    random.uuidV4().pipe(Effect.mapError((cause) => botError(message, { cause })));

  // Row decodes run per row inside list and lookup operations that already own the span.
  const decodeBotRow = Effect.fnUntraced(
    function* (row: BotRow) {
      const modelSelection =
        row.model_selection_json === null
          ? null
          : yield* decodeModelSelectionJson(row.model_selection_json);
      return yield* decodeBot({
        id: row.bot_id,
        name: row.name,
        purpose: row.purpose,
        avatarSeed: row.avatar_seed,
        avatarHue: row.avatar_hue,
        projectId: row.project_id,
        modelSelection,
        planGate: row.plan_gate !== 0,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        archivedAt: row.archived_at,
      });
    },
    (effect, row) =>
      effect.pipe(
        Effect.mapError((cause) =>
          botError("Could not decode bot row.", { botId: BotId.make(row.bot_id), cause }),
        ),
      ),
  );

  const decodeTaskRow = Effect.fnUntraced(
    function* (row: BotTaskRow) {
      const outcomeDetail =
        row.outcome_detail_json === null
          ? null
          : yield* decodeCompletionReceiptJson(row.outcome_detail_json);
      return yield* decodeBotTask({
        id: row.task_id,
        botId: row.bot_id,
        ordinal: row.ordinal,
        prompt: row.prompt,
        status: row.status,
        threadId: row.thread_id,
        plan: row.plan_text,
        outcome: row.outcome,
        outcomeDetail,
        kind: row.kind,
        replyExcerpt: row.reply_excerpt,
        failureDetail:
          row.failure_detail === null ? null : yield* decodeProviderFailureJson(row.failure_detail),
        createdAt: row.created_at,
        completedAt: row.completed_at,
      });
    },
    (effect, row) =>
      effect.pipe(
        Effect.mapError((cause) =>
          botError("Could not decode bot task row.", {
            taskId: BotTaskId.make(row.task_id),
            cause,
          }),
        ),
      ),
  );

  const findBotRow = Effect.fn("BotService.findBotRow")(function* (id: BotId) {
    const rows = yield* sql<BotRow>`
      SELECT
        bot_id,
        name,
        purpose,
        avatar_seed,
        avatar_hue,
        project_id,
        model_selection_json,
        plan_gate,
        created_at,
        updated_at,
        archived_at
      FROM bots
      WHERE bot_id = ${id}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load bot.", { botId: id, cause })),
    );
    return rows[0];
  });

  const loadBot = Effect.fn("BotService.loadBot")(function* (id: BotId) {
    const row = yield* findBotRow(id);
    if (row === undefined) {
      return yield* botError("Bot not found.", { botId: id });
    }
    return yield* decodeBotRow(row);
  });

  const list: BotService["Service"]["list"] = Effect.fn("BotService.list")(function* () {
    const rows = yield* sql<BotRow>`
      SELECT
        bot_id,
        name,
        purpose,
        avatar_seed,
        avatar_hue,
        project_id,
        model_selection_json,
        plan_gate,
        created_at,
        updated_at,
        archived_at
      FROM bots
      -- A roster reads as a team: first hired first, and the order never moves under the pointer.
      ORDER BY created_at ASC, bot_id ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not list bots.", { cause })),
    );
    const bots = yield* Effect.forEach(rows, decodeBotRow, { concurrency: 1 });
    return { bots } satisfies BotListResult;
  });

  const create: BotService["Service"]["create"] = Effect.fn("BotService.create")(function* (input) {
    const projectId =
      input.projectId ??
      (yield* managedFolders.ensureScratchProject.pipe(
        // Scratch errors are built for the user, so their messages carry through.
        Effect.mapError((cause) => botError(cause.message, { cause })),
      )).projectId;
    const id = BotId.make(`bot:${yield* newUuid("Could not generate bot id.")}`);
    const avatarSeedBytes = yield* random
      .randomBytes(8)
      .pipe(Effect.mapError((cause) => botError("Could not generate bot avatar.", { cause })));
    const avatarHue = yield* Random.nextIntBetween(0, 359);
    const now = yield* isoNow;
    const bot: Bot = {
      id,
      name: input.name.trim(),
      purpose:
        input.purpose !== undefined && input.purpose.trim().length > 0
          ? input.purpose.trim()
          : DEFAULT_BOT_PURPOSE,
      avatarSeed: Buffer.from(avatarSeedBytes).toString("hex"),
      avatarHue,
      projectId,
      modelSelection: input.modelSelection ?? null,
      planGate: input.planGate ?? false,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    yield* sql`
      INSERT INTO bots ${sql.insert({
        bot_id: bot.id,
        name: bot.name,
        purpose: bot.purpose,
        avatar_seed: bot.avatarSeed,
        avatar_hue: bot.avatarHue,
        project_id: bot.projectId,
        model_selection_json:
          bot.modelSelection === null ? null : encodeModelSelectionJson(bot.modelSelection),
        plan_gate: bot.planGate ? 1 : 0,
        created_at: bot.createdAt,
        updated_at: bot.updatedAt,
        archived_at: null,
      })}
    `.pipe(Effect.mapError((cause) => botError("Could not save bot.", { botId: bot.id, cause })));
    yield* changeEvents.notify;
    return { bot } satisfies BotMutationResult;
  });

  const update: BotService["Service"]["update"] = Effect.fn("BotService.update")(function* (input) {
    const existing = yield* loadBot(input.id);
    const now = yield* isoNow;
    const archivedAt =
      input.archived === undefined
        ? existing.archivedAt
        : input.archived
          ? (existing.archivedAt ?? now)
          : null;
    const bot: Bot = {
      ...existing,
      name: input.name ?? existing.name,
      purpose:
        input.purpose === undefined
          ? existing.purpose
          : input.purpose.trim().length > 0
            ? input.purpose.trim()
            : DEFAULT_BOT_PURPOSE,
      modelSelection:
        input.modelSelection === undefined ? existing.modelSelection : input.modelSelection,
      planGate: input.planGate ?? existing.planGate,
      updatedAt: now,
      archivedAt,
    };
    const rows = yield* sql<{ readonly bot_id: string }>`
      UPDATE bots
      SET name = ${bot.name},
          purpose = ${bot.purpose},
          model_selection_json = ${bot.modelSelection === null ? null : encodeModelSelectionJson(bot.modelSelection)},
          plan_gate = ${bot.planGate ? 1 : 0},
          updated_at = ${bot.updatedAt},
          archived_at = ${bot.archivedAt}
      WHERE bot_id = ${bot.id}
      RETURNING bot_id
    `.pipe(Effect.mapError((cause) => botError("Could not save bot.", { botId: bot.id, cause })));
    if (rows.length === 0) {
      // The bot was deleted between the read and the write.
      return yield* botError("Bot not found.", { botId: bot.id });
    }
    if (existing.archivedAt !== null && bot.archivedAt === null) {
      yield* dispatcher.wake(bot.id);
    }
    yield* changeEvents.notify;
    return { bot } satisfies BotMutationResult;
  });

  const listTasks: BotService["Service"]["listTasks"] = Effect.fn("BotService.listTasks")(
    function* (input) {
      const rows = yield* sql<BotTaskRow>`
        SELECT
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          created_at,
          completed_at
        FROM bot_tasks
        WHERE ${input.botId ?? null} IS NULL OR bot_id = ${input.botId ?? null}
        ORDER BY bot_id ASC, ordinal ASC
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError(
            "Could not list bot tasks.",
            input.botId === undefined ? { cause } : { botId: input.botId, cause },
          ),
        ),
      );
      const tasks = yield* Effect.forEach(rows, decodeTaskRow, { concurrency: 1 });
      return { tasks } satisfies BotTaskListResult;
    },
  );

  const loadTask = Effect.fn("BotService.loadTask")(function* (id: BotTaskId) {
    const rows = yield* sql<BotTaskRow>`
      SELECT
        task_id,
        bot_id,
        ordinal,
        prompt,
        status,
        thread_id,
        plan_text,
        outcome,
        outcome_detail_json,
        kind,
        reply_excerpt,
          failure_detail,
        created_at,
        completed_at
      FROM bot_tasks
      WHERE task_id = ${id}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => botError("Could not load bot task.", { taskId: id, cause })),
    );
    const row = rows[0];
    if (row === undefined) return yield* botError("Bot task not found.", { taskId: id });
    return yield* decodeTaskRow(row);
  });

  const enqueueTask: BotService["Service"]["enqueueTask"] = Effect.fn("BotService.enqueueTask")(
    function* (input) {
      const bot = yield* loadBot(input.botId);
      if (bot.archivedAt !== null) {
        return yield* botError("This bot is archived. Unarchive it to queue work.", {
          botId: bot.id,
        });
      }
      const now = yield* isoNow;
      const id = BotTaskId.make(`bot-task:${yield* newUuid("Could not generate bot task id.")}`);
      // The insert reads the next ordinal in the same statement, so two enqueues cannot share one.
      const rows = yield* sql<BotTaskRow>`
        INSERT INTO bot_tasks (
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          created_at,
          completed_at
        )
        SELECT
          ${id},
          ${input.botId},
          COALESCE(MAX(ordinal), 0) + 1,
          ${input.prompt},
          'queued',
          NULL,
          NULL,
          NULL,
          NULL,
          ${input.kind ?? "task"},
          NULL,
          ${now},
          NULL
        FROM bot_tasks
        WHERE bot_id = ${input.botId}
        RETURNING
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          created_at,
          completed_at
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not queue bot task.", { botId: input.botId, cause }),
        ),
      );
      const row = rows[0];
      if (row === undefined) {
        return yield* botError("Could not queue bot task.", { botId: input.botId });
      }
      yield* dispatcher.wake(input.botId);
      const refreshedRows = yield* sql<BotTaskRow>`
        SELECT
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          created_at,
          completed_at
        FROM bot_tasks
        WHERE task_id = ${id}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not load bot task.", { botId: input.botId, taskId: id, cause }),
        ),
      );
      const task = yield* decodeTaskRow(refreshedRows[0] ?? row);
      yield* changeEvents.notify;
      return { task } satisfies BotTaskMutationResult;
    },
  );

  const cancelTask: BotService["Service"]["cancelTask"] = Effect.fn("BotService.cancelTask")(
    function* (input) {
      const now = yield* isoNow;
      // Only a queued task cancels; the guard is in the write so a race cannot end a started one.
      const rows = yield* sql<BotTaskRow>`
        UPDATE bot_tasks
        SET status = 'cancelled',
            outcome = 'cancelled',
            completed_at = ${now}
        WHERE task_id = ${input.id}
          AND status = 'queued'
        RETURNING
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          created_at,
          completed_at
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not cancel bot task.", { taskId: input.id, cause }),
        ),
      );
      const row = rows[0];
      if (row !== undefined) {
        const task = yield* decodeTaskRow(row);
        // Cancellation can remove the head of a queue that was not running yet.
        yield* dispatcher.wake(task.botId);
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }
      const existing = yield* sql<BotTaskRow>`
        SELECT
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          created_at,
          completed_at
        FROM bot_tasks
        WHERE task_id = ${input.id}
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) =>
          botError("Could not load bot task.", { taskId: input.id, cause }),
        ),
      );
      const existingRow = existing[0];
      if (existingRow === undefined) {
        return yield* botError("Bot task not found.", { taskId: input.id });
      }
      const task = yield* decodeTaskRow(existingRow);
      // Cancelling a cancelled task is a no-op so retries and double clicks are safe.
      if (task.status === "cancelled") {
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }
      return yield* botError("Only a queued task can be cancelled.", {
        botId: task.botId,
        taskId: task.id,
      });
    },
  );

  const approveTask: BotService["Service"]["approveTask"] = Effect.fn("BotService.approveTask")(
    function* (input) {
      // The status guard is the compare-and-swap: racing approvals or a reject cannot both move
      // the task, and the plan edit lands in the same write as the approval it belongs to.
      const rows = yield* sql<BotTaskRow>`
        UPDATE bot_tasks
        SET status = 'active',
            plan_text = COALESCE(${input.plan ?? null}, plan_text)
        WHERE task_id = ${input.id}
          AND status = 'awaiting_approval'
        RETURNING
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          created_at,
          completed_at
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not approve bot task plan.", { taskId: input.id, cause }),
        ),
      );
      const row = rows[0];
      if (row !== undefined) {
        const approved = yield* decodeTaskRow(row);
        yield* dispatcher.wake(approved.botId);
        return { task: yield* loadTask(input.id) } satisfies BotTaskMutationResult;
      }

      const task = yield* loadTask(input.id);
      const approvalConsumed =
        (task.status === "active" || task.status === "done" || task.status === "failed") &&
        task.plan !== null;
      if (approvalConsumed && (input.plan === undefined || input.plan === task.plan)) {
        // Retrying the same approval after its response was lost is safe; a different edit is not.
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }
      return yield* botError("Only a task awaiting approval can be approved.", {
        botId: task.botId,
        taskId: task.id,
      });
    },
  );

  const rejectTask: BotService["Service"]["rejectTask"] = Effect.fn("BotService.rejectTask")(
    function* (input) {
      const now = yield* isoNow;
      const rows = yield* sql<BotTaskRow>`
        UPDATE bot_tasks
        SET status = 'cancelled',
            outcome = 'cancelled',
            completed_at = ${now}
        WHERE task_id = ${input.id}
          AND status = 'awaiting_approval'
        RETURNING
          task_id,
          bot_id,
          ordinal,
          prompt,
          status,
          thread_id,
          plan_text,
          outcome,
          outcome_detail_json,
          kind,
          reply_excerpt,
          failure_detail,
          created_at,
          completed_at
      `.pipe(
        Effect.mapError((cause) =>
          botError("Could not reject bot task plan.", { taskId: input.id, cause }),
        ),
      );
      const row = rows[0];
      if (row !== undefined) {
        const task = yield* decodeTaskRow(row);
        yield* dispatcher.wake(task.botId);
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }

      const task = yield* loadTask(input.id);
      // Rejecting an already rejected plan is a no-op; rejecting started work would rewrite history.
      if (task.status === "cancelled") {
        yield* changeEvents.notify;
        return { task } satisfies BotTaskMutationResult;
      }
      return yield* botError("Only a task awaiting approval can be rejected.", {
        botId: task.botId,
        taskId: task.id,
      });
    },
  );

  const subscribe: BotService["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a write landing mid-read is not missed.
        const changes = yield* changeEvents.subscribe;
        const snapshot = Effect.map(
          Effect.all({ bots: list(), tasks: listTasks({}) }),
          ({ bots, tasks }) => ({ bots: bots.bots, tasks: tasks.tasks }),
        );
        return Stream.concat(
          Stream.fromEffect(snapshot),
          Stream.mapEffect(changes, () => snapshot),
        );
      }),
    );

  return BotService.of({
    list,
    subscribe,
    create,
    update,
    listTasks,
    enqueueTask,
    cancelTask,
    approveTask,
    rejectTask,
  });
});

export const layer = Layer.effect(BotService, make);
