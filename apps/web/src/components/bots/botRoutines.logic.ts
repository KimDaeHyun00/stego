import type { BotRoutine, BotRoutineSchedule } from "@stego-dev/contracts";

import { toDateTimeLocalValue } from "../settings/scheduledTasksSettings.logic";

export const EVERY_WEEKDAY: ReadonlyArray<number> = [0, 1, 2, 3, 4, 5, 6];
export const WORKWEEK: ReadonlyArray<number> = [1, 2, 3, 4, 5];

export type RoutineMode = "days" | "interval" | "once";

export interface RoutineDraft {
  readonly name: string;
  readonly instruction: string;
  readonly enabled: boolean;
  readonly mode: RoutineMode;
  /** Local time as an `<input type="time">` value. */
  readonly timeOfDay: string;
  readonly weekdays: ReadonlySet<number>;
  readonly intervalMinutes: string;
  /** Local date and time as a `datetime-local` input value. */
  readonly runAt: string;
}

/** The next morning at nine, or the first one that falls on `weekday`. */
export function upcomingMorning(nowMs: number, weekday?: number): string {
  const date = new Date(nowMs);
  const daysAway = weekday === undefined ? 1 : (weekday - date.getDay() + 7) % 7 || 7;
  date.setDate(date.getDate() + daysAway);
  date.setHours(9, 0, 0, 0);
  return toDateTimeLocalValue(date);
}

export function newRoutineDraft(nowMs: number, patch: Partial<RoutineDraft> = {}): RoutineDraft {
  return {
    name: "",
    instruction: "",
    enabled: true,
    mode: "days",
    timeOfDay: "09:00",
    weekdays: new Set(WORKWEEK),
    intervalMinutes: "60",
    runAt: upcomingMorning(nowMs),
    ...patch,
  };
}

export function draftFromRoutine(routine: BotRoutine, nowMs: number): RoutineDraft {
  const { schedule } = routine;
  const base = newRoutineDraft(nowMs, {
    name: routine.name,
    instruction: routine.instruction,
    enabled: routine.enabled,
  });
  if (schedule.type === "interval") {
    return { ...base, mode: "interval", intervalMinutes: String(schedule.everyMs / 60_000) };
  }
  if (schedule.type === "once") {
    const date = new Date(schedule.runAt);
    return {
      ...base,
      mode: "once",
      runAt: Number.isNaN(date.getTime()) ? "" : toDateTimeLocalValue(date),
    };
  }
  const days = schedule.weekdays ?? [];
  return {
    ...base,
    mode: "days",
    timeOfDay: schedule.timeOfDay,
    weekdays: new Set(days.length === 0 ? EVERY_WEEKDAY : days),
  };
}

/** Null while the draft does not say when to run yet. */
export function scheduleFromDraft(draft: RoutineDraft): BotRoutineSchedule | null {
  if (draft.mode === "interval") {
    const minutes = Number(draft.intervalMinutes);
    if (!Number.isFinite(minutes) || minutes < 1) return null;
    return { type: "interval", everyMs: Math.round(minutes * 60_000) };
  }
  if (draft.mode === "once") {
    const date = new Date(draft.runAt);
    return Number.isNaN(date.getTime()) ? null : { type: "once", runAt: date.toISOString() };
  }
  if (!/^\d{2}:\d{2}$/.test(draft.timeOfDay) || draft.weekdays.size === 0) return null;
  return draft.weekdays.size === EVERY_WEEKDAY.length
    ? { type: "fixed_time", timeOfDay: draft.timeOfDay }
    : {
        type: "fixed_time",
        timeOfDay: draft.timeOfDay,
        weekdays: [...draft.weekdays].toSorted((a, b) => a - b),
      };
}

/** Whether two schedules run at the same times, however each one was written down. */
export function sameSchedule(a: BotRoutineSchedule, b: BotRoutineSchedule): boolean {
  if (a.type === "interval") return b.type === "interval" && a.everyMs === b.everyMs;
  if (a.type === "once") {
    return b.type === "once" && Date.parse(a.runAt) === Date.parse(b.runAt);
  }
  if (b.type !== "fixed_time" || a.timeOfDay !== b.timeOfDay) return false;
  const days = (weekdays: ReadonlyArray<number> | undefined) => {
    const set = new Set(weekdays ?? []);
    return (set.size === 0 ? EVERY_WEEKDAY : [...set].toSorted((x, y) => x - y)).join();
  };
  return days(a.weekdays) === days(b.weekdays);
}

/** A routine nobody named goes by how its instruction starts. */
export function routineName(draft: Pick<RoutineDraft, "name" | "instruction">): string {
  const named = draft.name.trim();
  if (named !== "") return named;
  const line = draft.instruction.trim().split("\n", 1)[0]?.trim() ?? "";
  return line.length <= 48 ? line : `${line.slice(0, 47).trimEnd()}…`;
}

/** A one-off that ran at its time. One that was switched off or failed to start still has not. */
export function isFinishedRoutine(routine: BotRoutine): boolean {
  const { schedule, lastRunAt } = routine;
  return (
    schedule.type === "once" &&
    routine.nextRunAt === null &&
    routine.lastRunStatus === "succeeded" &&
    lastRunAt !== null &&
    Date.parse(lastRunAt) >= Date.parse(schedule.runAt)
  );
}

export interface RoutineAgendaGroup<Item> {
  readonly key: string;
  /** When the first routine of the day runs; null for the groups that have no next run. */
  readonly at: string | null;
  readonly items: Item[];
}

/** Routines by the day they run next, then those that are paused, then one-offs that are done. */
export function routineAgenda<Item extends { readonly routine: BotRoutine }>(
  items: ReadonlyArray<Item>,
  nowMs: number,
): ReadonlyArray<RoutineAgendaGroup<Item>> {
  const today = new Date(nowMs).toDateString();
  const groups = new Map<string, RoutineAgendaGroup<Item>>();
  const add = (key: string, at: string | null, item: Item) => {
    const group = groups.get(key) ?? { key, at, items: [] };
    group.items.push(item);
    groups.set(key, group);
  };
  const byNextRun = items.toSorted(
    (a, b) =>
      (a.routine.nextRunAt ?? "~").localeCompare(b.routine.nextRunAt ?? "~") ||
      a.routine.name.localeCompare(b.routine.name),
  );
  const resting: Array<{ readonly key: "paused" | "finished"; readonly item: Item }> = [];
  for (const item of byNextRun) {
    const { routine } = item;
    if (isFinishedRoutine(routine)) resting.push({ key: "finished", item });
    else if (!routine.enabled || routine.nextRunAt === null) resting.push({ key: "paused", item });
    else {
      // A run that is due is about to happen, whatever day it was meant for.
      const due = Date.parse(routine.nextRunAt) <= nowMs;
      const day = due ? today : new Date(routine.nextRunAt).toDateString();
      add(day, due ? new Date(nowMs).toISOString() : routine.nextRunAt, item);
    }
  }
  for (const key of ["paused", "finished"] as const) {
    for (const entry of resting) if (entry.key === key) add(key, null, entry.item);
  }
  return [...groups.values()];
}
