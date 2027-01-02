// Routines are recurring instructions to one bot, set up by its owner or by a bot. The service
// keeps the schedule bookkeeping and, when a slot comes due, enqueues the instruction into the
// bot's own task queue — the run then rides the serial slot, plan gate, model freeze, and
// completion receipts like any assigned work.
import {
  BotError,
  BotId,
  BotRoutineId,
  type BotRoutineDeleteInput,
  type BotRoutineDeleteResult,
  type BotRoutineMutationResult,
  type BotRoutineRunNowInput,
  type BotRoutineSchedule,
  type BotRoutineSetEnabledInput,
  type BotRoutineUpsertInput,
  type BotTaskId,
} from "@stego-dev/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as FileSystem from "effect/FileSystem";

import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { isSameSchedule, nextScheduledRunAt } from "../scheduledTasks/Schedule.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as BotService from "./BotService.ts";
import * as BotChangeEvents from "./BotChangeEvents.ts";
import {
  BOT_ROUTINE_COLUMNS,
  decodeBotRoutineRow,
  encodeRoutineScheduleJson,
  routineTaskPrefix,
  type BotRoutineRow,
} from "./botRoutineRow.ts";

export class BotRoutineService extends Context.Service<
  BotRoutineService,
  {
    /** `changedIn` is the turn of the bot that saves this; without it the owner does. */
    readonly upsert: (
      input: BotRoutineUpsertInput,
      changedIn?: BotTaskId,
    ) => Effect.Effect<BotRoutineMutationResult, BotError>;
    readonly setEnabled: (
      input: BotRoutineSetEnabledInput,
    ) => Effect.Effect<BotRoutineMutationResult, BotError>;
    readonly delete: (
      input: BotRoutineDeleteInput,
    ) => Effect.Effect<BotRoutineDeleteResult, BotError>;
    /** A test fire: enqueues the instruction now without touching the schedule bookkeeping. */
    readonly runNow: (
      input: BotRoutineRunNowInput,
    ) => Effect.Effect<
      BotRoutineMutationResult,
      BotError,
      FileSystem.FileSystem | ServerConfig.ServerConfig | DocumentText.DocumentText
    >;
    /** The scheduler entrypoint, on the interface so tests can drive a tick directly.
     *  Fires enqueue into bot_tasks, so like enqueueTask it needs the attachment machinery's
     *  ambient services even when no run carries attachments. */
    readonly runDueRoutines: () => Effect.Effect<
      void,
      BotError,
      FileSystem.FileSystem | ServerConfig.ServerConfig | DocumentText.DocumentText
    >;
  }
>()("stego/bots/BotRoutineService") {}

function describeCause(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  return squashed instanceof Error ? squashed.message : String(squashed);
}

function routineError(message: string, input?: { cause?: unknown }) {
  return new BotError({
    message,
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const bots = yield* BotService.BotService;
  const changeEvents = yield* BotChangeEvents.BotChangeEvents;
  const scheduler = yield* Scheduler.Scheduler;

  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));
  const zonedNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);
  const newUuid = (message: string) =>
    random.uuidV4().pipe(Effect.mapError((cause) => routineError(message, { cause })));

  /** Wall-clock slots resolve in the server's zone, matching scheduled tasks. */
  const computeNextRunAt = (
    schedule: BotRoutineSchedule,
    enabled: boolean,
    from: DateTime.DateTime,
  ): string | null => {
    if (!enabled) return null;
    // Decoded intervals can overflow DateTime; unrepresentable occurrences have no next run.
    try {
      const next = nextScheduledRunAt(schedule, from);
      return next !== null && Number.isFinite(DateTime.toEpochMillis(next))
        ? DateTime.formatIso(DateTime.toUtc(next))
        : null;
    } catch {
      return null;
    }
  };

  const loadRow = Effect.fn("BotRoutineService.loadRow")(function* (id: BotRoutineId) {
    const rows = yield* sql<BotRoutineRow>`
      SELECT ${sql.literal(BOT_ROUTINE_COLUMNS)}
      FROM bot_routines
      WHERE routine_id = ${id}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => routineError("Could not load bot routine.", { cause })),
    );
    const row = rows[0];
    if (row === undefined) {
      return yield* routineError("Routine not found.");
    }
    return row;
  });

  const loadRoutine = Effect.fn("BotRoutineService.loadRoutine")(function* (id: BotRoutineId) {
    return yield* decodeBotRoutineRow(yield* loadRow(id));
  });

  const requireActiveBot = Effect.fn("BotRoutineService.requireActiveBot")(function* (
    botId: BotId,
  ) {
    const { bots: roster } = yield* bots.list();
    const bot = roster.find((entry) => entry.id === botId);
    if (bot === undefined) {
      return yield* routineError("Bot not found.");
    }
    if (bot.archivedAt !== null) {
      return yield* routineError("This bot is archived. Unarchive it to schedule routines.");
    }
    return bot;
  });

  const upsert: BotRoutineService["Service"]["upsert"] = Effect.fn("BotRoutineService.upsert")(
    function* (input, changedIn) {
      yield* requireActiveBot(input.botId);
      const now = yield* isoNow;
      const zoned = yield* zonedNow;
      const scheduleJson = encodeRoutineScheduleJson(input.schedule);
      const existingRow =
        input.id === undefined
          ? undefined
          : yield* sql<BotRoutineRow>`
              SELECT ${sql.literal(BOT_ROUTINE_COLUMNS)}
              FROM bot_routines
              WHERE routine_id = ${input.id}
            `.pipe(
              NodeSqliteClient.readOnly,
              Effect.mapError((cause) => routineError("Could not load bot routine.", { cause })),
            );
      const existing = existingRow?.[0];
      if (input.id !== undefined && existing === undefined) {
        return yield* routineError("Routine not found.");
      }
      if (existing !== undefined && existing.bot_id !== input.botId) {
        return yield* routineError("A routine cannot move to another bot.");
      }
      // A past one-time schedule can never fire, so saving one is a mistake — but only when
      // the schedule itself is new or edited, or the routine would already sit with no next run.
      const scheduleEdited =
        existing === undefined || !isSameSchedule(existingSchedule(existing), input.schedule);
      if (input.enabled && input.schedule.type === "once" && scheduleEdited) {
        const runAt = DateTime.make(input.schedule.runAt);
        if (
          Option.isNone(runAt) ||
          DateTime.toEpochMillis(runAt.value) <= DateTime.toEpochMillis(zoned)
        ) {
          return yield* routineError("A one-time routine needs a future date and time.");
        }
      }
      const reschedule = scheduleEdited || existing.enabled !== (input.enabled ? 1 : 0);
      const nextRunAt = reschedule
        ? computeNextRunAt(input.schedule, input.enabled, zoned)
        : existing.next_run_at;

      const changedInTaskId = changedIn ?? existing?.changed_in_task_id ?? null;
      const writtenByBot =
        existing?.instruction === input.instruction
          ? existing.written_by_bot
          : changedIn === undefined
            ? 0
            : 1;

      const id =
        input.id ??
        BotRoutineId.make(`bot-routine:${yield* newUuid("Could not generate routine id.")}`);
      if (existing === undefined) {
        yield* sql`
          INSERT INTO bot_routines (
            routine_id,
            bot_id,
            name,
            instruction,
            enabled,
            schedule_json,
            next_run_at,
            last_run_at,
            last_run_status,
            last_run_error,
            run_count,
            changed_in_task_id,
            written_by_bot,
            created_at,
            updated_at
          ) VALUES (
            ${id},
            ${input.botId},
            ${input.name},
            ${input.instruction},
            ${input.enabled ? 1 : 0},
            ${scheduleJson},
            ${nextRunAt},
            ${null},
            ${"never"},
            ${null},
            ${0},
            ${changedInTaskId},
            ${writtenByBot},
            ${now},
            ${now}
          )
        `.pipe(Effect.mapError((cause) => routineError("Could not save bot routine.", { cause })));
      } else {
        yield* sql`
          UPDATE bot_routines
          SET
            name = ${input.name},
            instruction = ${input.instruction},
            enabled = ${input.enabled ? 1 : 0},
            schedule_json = ${scheduleJson},
            next_run_at = ${nextRunAt},
            changed_in_task_id = ${changedInTaskId},
            written_by_bot = ${writtenByBot},
            updated_at = ${now}
          WHERE routine_id = ${id}
        `.pipe(Effect.mapError((cause) => routineError("Could not save bot routine.", { cause })));
      }
      const routine = yield* loadRoutine(id);
      yield* changeEvents.notify;
      return { routine } satisfies BotRoutineMutationResult;
    },
  );

  /** The stored schedule of an existing row, or an interval impossible to match when corrupt. */
  function existingSchedule(row: BotRoutineRow): BotRoutineSchedule {
    try {
      return JSON.parse(row.schedule_json) as BotRoutineSchedule;
    } catch {
      return { type: "interval", everyMs: -1 } as unknown as BotRoutineSchedule;
    }
  }

  const setEnabled: BotRoutineService["Service"]["setEnabled"] = Effect.fn(
    "BotRoutineService.setEnabled",
  )(function* (input) {
    const row = yield* loadRow(input.id);
    const routine = yield* decodeBotRoutineRow(row);
    if ((row.enabled !== 0) === input.enabled) {
      return { routine } satisfies BotRoutineMutationResult;
    }
    if (input.enabled) {
      yield* requireActiveBot(routine.botId);
    }
    const zoned = yield* zonedNow;
    const now = yield* isoNow;
    // Re-enabling starts the count from now: the slots that passed while paused stay unrun,
    // which is what paused means. Disabling keeps no due instant at all.
    const nextRunAt = computeNextRunAt(routine.schedule, input.enabled, zoned);
    yield* sql`
      UPDATE bot_routines
      SET enabled = ${input.enabled ? 1 : 0}, next_run_at = ${nextRunAt}, updated_at = ${now}
      WHERE routine_id = ${input.id}
    `.pipe(Effect.mapError((cause) => routineError("Could not update bot routine.", { cause })));
    const refreshed = yield* loadRoutine(input.id);
    yield* changeEvents.notify;
    return { routine: refreshed } satisfies BotRoutineMutationResult;
  });

  const deleteRoutine: BotRoutineService["Service"]["delete"] = Effect.fn(
    "BotRoutineService.delete",
  )(function* (input) {
    yield* loadRow(input.id);
    yield* sql`DELETE FROM bot_routines WHERE routine_id = ${input.id}`.pipe(
      Effect.mapError((cause) => routineError("Could not delete bot routine.", { cause })),
    );
    yield* changeEvents.notify;
    return { id: input.id } satisfies BotRoutineDeleteResult;
  });

  // The server owns one scheduler. Manual fires share its gate across the check and enqueue.
  const fireGate = Semaphore.makeUnsafe(1);
  const hasUnfinishedRun = (id: BotRoutineId) =>
    sql`
      SELECT 1 FROM bot_tasks
      WHERE task_id GLOB ${routineTaskPrefix(id) + "*"}
        AND status NOT IN ('done', 'failed', 'cancelled')
      LIMIT 1
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError((cause) =>
        routineError("Could not check the previous routine run.", { cause }),
      ),
    );

  const runNow: BotRoutineService["Service"]["runNow"] = Effect.fn("BotRoutineService.runNow")(
    function* (input) {
      const routine = yield* loadRoutine(input.id);
      yield* requireActiveBot(routine.botId);
      if (yield* hasUnfinishedRun(routine.id)) {
        return yield* routineError("This routine already has an unfinished task.");
      }
      yield* bots.enqueueTask({
        routineId: routine.id,
        botId: routine.botId,
        prompt: routine.instruction,
        kind: "task",
      });
      return { routine } satisfies BotRoutineMutationResult;
    },
    fireGate.withPermits(1),
  );

  /**
   * One due fire: advance the schedule and enqueue as one uninterruptible region, so only a
   * hard kill can strand the run between the two — and then in the safe direction, because the
   * enqueue went first. Archived bots skip silently: archiving is the owner's off switch.
   */
  const fireRoutine = Effect.fn("BotRoutineService.fireRoutine")(function* (row: BotRoutineRow) {
    const routine = yield* decodeBotRoutineRow(row);
    const zoned = yield* zonedNow;
    const now = yield* isoNow;
    const nextRunAt = computeNextRunAt(routine.schedule, true, zoned);
    const { bots: roster } = yield* bots.list();
    const bot = roster.find((entry) => entry.id === routine.botId);
    if (bot === undefined || bot.archivedAt !== null || (yield* hasUnfinishedRun(routine.id))) {
      yield* sql`
        UPDATE bot_routines SET next_run_at = ${nextRunAt}, updated_at = ${now}
        WHERE routine_id = ${routine.id}
      `.pipe(Effect.mapError((cause) => routineError("Could not advance bot routine.", { cause })));
      yield* changeEvents.notify;
      return;
    }
    yield* Effect.gen(function* () {
      const enqueueExit = yield* Effect.exit(
        bots.enqueueTask({
          botId: routine.botId,
          prompt: routine.instruction,
          kind: "task",
          routineId: routine.id,
        }),
      );
      const failed = Exit.isFailure(enqueueExit);
      yield* sql`
        UPDATE bot_routines
        SET
          next_run_at = ${nextRunAt},
          last_run_at = ${now},
          last_run_status = ${failed ? "failed" : "succeeded"},
          last_run_error = ${failed ? describeCause(enqueueExit.cause) : null},
          run_count = run_count + 1,
          updated_at = ${now}
        WHERE routine_id = ${routine.id}
      `.pipe(
        Effect.mapError((cause) => routineError("Could not record bot routine run.", { cause })),
      );
    }).pipe(Effect.uninterruptible);
    yield* changeEvents.notify;
  });

  const runDueRoutines = Effect.fn("BotRoutineService.runDueRoutines")(function* () {
    const now = yield* isoNow;
    // Skip the row scan entirely when nothing is due, the common case by far.
    const dueMarkers = yield* sql<{ readonly next_run_at: string | null }>`
      SELECT MIN(next_run_at) AS next_run_at
      FROM bot_routines
      WHERE enabled = 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => routineError("Could not scan bot routines.", { cause })),
    );
    const soonest = dueMarkers[0]?.next_run_at ?? null;
    if (soonest === null || soonest > now) return;
    const rows = yield* sql<BotRoutineRow>`
      SELECT ${sql.literal(BOT_ROUTINE_COLUMNS)}
      FROM bot_routines
      WHERE enabled = 1 AND next_run_at <= ${now}
      ORDER BY next_run_at ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => routineError("Could not scan bot routines.", { cause })),
    );
    for (const row of rows) {
      // One bad routine must not hold back the rest of the due set.
      yield* fireRoutine(row).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Bot routine fire failed", { routineId: row.routine_id, error }),
        ),
      );
    }
  }, fireGate.withPermits(1));

  yield* scheduler.register("bot-routines", runDueRoutines());

  return BotRoutineService.of({
    upsert,
    setEnabled,
    delete: deleteRoutine,
    runNow,
    runDueRoutines,
  });
});

export const layer = Layer.effect(BotRoutineService, make);
