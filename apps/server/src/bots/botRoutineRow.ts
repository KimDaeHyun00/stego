// Row shape and decode for bot_routines, shared by BotRoutineService (writes) and BotService
// (subscription snapshots) so the two never drift on what a stored routine means. The snapshot
// reader cannot depend on the routine service — the service depends on it for enqueueing.
import { BotError, BotRoutine, type BotRoutineId } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface BotRoutineRow {
  readonly routine_id: string;
  readonly bot_id: string;
  readonly name: string;
  readonly instruction: string;
  readonly enabled: number;
  readonly schedule_json: string;
  readonly next_run_at: string | null;
  readonly last_run_at: string | null;
  readonly last_run_status: string;
  readonly last_run_error: string | null;
  readonly run_count: number;
  readonly changed_in_task_id: string | null;
  readonly written_by_bot: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export const BOT_ROUTINE_COLUMNS = `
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
`;

/** A routine's runs carry its id in their own, which is how the next one finds them. */
export const routineTaskPrefix = (id: BotRoutineId) => `bot-task:${id}:`;

/**
 * The routine a task is a run of, as the field of a task that leaves out what is not there. Read
 * from the id because the column `routine_id` is empty for runs from before it was added.
 */
export const routineOfTask = (taskId: string): { readonly routineId?: string } => {
  const routineId = /^bot-task:(bot-routine:[^:]+):/.exec(taskId)?.[1];
  return routineId === undefined ? {} : { routineId };
};

const decodeRoutine = Schema.decodeUnknownEffect(BotRoutine);
const RoutineScheduleJson = Schema.fromJsonString(BotRoutine.fields.schedule);
const decodeRoutineScheduleJson = Schema.decodeUnknownEffect(RoutineScheduleJson);
// Encoding a validated schedule is total; the stringify inside cannot throw for one.
export const encodeRoutineScheduleJson = Schema.encodeSync(RoutineScheduleJson);

export const decodeBotRoutineRow = Effect.fnUntraced(
  function* (row: BotRoutineRow) {
    return yield* decodeRoutine({
      id: row.routine_id,
      botId: row.bot_id,
      name: row.name,
      instruction: row.instruction,
      enabled: row.enabled !== 0,
      schedule: yield* decodeRoutineScheduleJson(row.schedule_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      lastRunStatus: row.last_run_status,
      lastRunError: row.last_run_error,
      runCount: row.run_count,
      ...(row.changed_in_task_id === null ? {} : { changedInTaskId: row.changed_in_task_id }),
      ...(row.written_by_bot === 0 ? {} : { writtenByBot: true }),
    });
  },
  (effect, _row) =>
    effect.pipe(
      Effect.mapError(
        (cause) => new BotError({ message: "Could not decode bot routine row.", cause }),
      ),
    ),
);
