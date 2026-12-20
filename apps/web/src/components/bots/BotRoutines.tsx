import type { Bot, BotRoutine, BotRoutineSchedule, EnvironmentId } from "@stego-dev/contracts";
import { BotRoutineId } from "@stego-dev/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import {
  CalendarClockIcon,
  CircleCheckIcon,
  ClockIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useEnvironmentQuery } from "~/state/query";
import { useClientSettings } from "~/hooks/useSettings";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  scheduleLabel,
  weekdayShortLabel,
  toDateTimeLocalValue,
} from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_SHORT = [
  msg({ context: "two-letter Sunday" })`Su`,
  msg({ context: "two-letter Monday" })`Mo`,
  msg({ context: "two-letter Tuesday" })`Tu`,
  msg({ context: "two-letter Wednesday" })`We`,
  msg({ context: "two-letter Thursday" })`Th`,
  msg({ context: "two-letter Friday" })`Fr`,
  msg({ context: "two-letter Saturday" })`Sa`,
] as const;

type Frequency = "daily" | "weekdays" | "custom" | "interval" | "once";

interface RoutineDraft {
  readonly name: string;
  readonly instruction: string;
  readonly enabled: boolean;
  readonly frequency: Frequency;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlySet<number>;
  readonly intervalMinutes: string;
  /** Local date and time as a `datetime-local` input value. */
  readonly runAt: string;
}

function defaultRunAt(): string {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return toDateTimeLocalValue(tomorrow);
}

const EMPTY_DRAFT: RoutineDraft = {
  name: "",
  instruction: "",
  enabled: true,
  frequency: "daily",
  timeOfDay: "09:00",
  weekdays: new Set([1, 2, 3, 4, 5]),
  intervalMinutes: "60",
  runAt: "",
};

function draftFromRoutine(routine: BotRoutine): RoutineDraft {
  const schedule = routine.schedule;
  if (schedule.type === "interval") {
    return {
      ...EMPTY_DRAFT,
      name: routine.name,
      instruction: routine.instruction,
      enabled: routine.enabled,
      frequency: "interval",
      intervalMinutes: String(schedule.everyMs / 60_000),
    };
  }
  if (schedule.type === "once") {
    const date = new Date(schedule.runAt);
    return {
      ...EMPTY_DRAFT,
      name: routine.name,
      instruction: routine.instruction,
      enabled: routine.enabled,
      frequency: "once",
      runAt: Number.isNaN(date.getTime()) ? "" : toDateTimeLocalValue(date),
    };
  }
  const days = new Set(schedule.weekdays ?? []);
  const frequency: Frequency =
    days.size === 0 || days.size === 7
      ? "daily"
      : days.size === 5 && [1, 2, 3, 4, 5].every((day) => days.has(day))
        ? "weekdays"
        : "custom";
  return {
    ...EMPTY_DRAFT,
    name: routine.name,
    instruction: routine.instruction,
    enabled: routine.enabled,
    frequency,
    timeOfDay: schedule.timeOfDay,
    weekdays: frequency === "custom" ? days : new Set([1, 2, 3, 4, 5]),
  };
}

function scheduleFromDraft(draft: RoutineDraft): BotRoutineSchedule | null {
  if (draft.frequency === "interval") {
    const minutes = Number(draft.intervalMinutes);
    if (!Number.isFinite(minutes) || minutes < 1) return null;
    return { type: "interval", everyMs: Math.round(minutes * 60_000) };
  }
  if (draft.frequency === "once") {
    if (draft.runAt === "") return null;
    const date = new Date(draft.runAt);
    if (Number.isNaN(date.getTime())) return null;
    return { type: "once", runAt: date.toISOString() };
  }
  if (!/^\d{2}:\d{2}$/.test(draft.timeOfDay)) return null;
  if (draft.frequency === "daily") return { type: "fixed_time", timeOfDay: draft.timeOfDay };
  const weekdays =
    draft.frequency === "weekdays"
      ? [1, 2, 3, 4, 5]
      : [...draft.weekdays].toSorted((a, b) => a - b);
  if (weekdays.length === 0) return null;
  return { type: "fixed_time", timeOfDay: draft.timeOfDay, weekdays };
}

/** The schedule summary row and editor caption share one phrasing, reused from the task settings. */
function useRoutineScheduleLabel(schedule: BotRoutineSchedule): string {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return scheduleLabel(schedule, timestampFormat);
}

function reportFailure(title: string, result: unknown) {
  if (isAtomCommandInterrupted(result as never)) return;
  const error = squashAtomCommandFailure(result as never);
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : undefined,
  });
}

function RoutineRow({
  routine,
  disabled,
  onOpen,
  onToggle,
}: {
  readonly routine: BotRoutine;
  readonly disabled: boolean;
  readonly onOpen: () => void;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const summary = useRoutineScheduleLabel(routine.schedule);
  const finished = routine.schedule.type === "once" && routine.nextRunAt === null;
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        {finished ? (
          <CircleCheckIcon aria-hidden className="size-4" />
        ) : (
          <ClockIcon aria-hidden className="size-4" />
        )}
      </span>
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-hidden"
      >
        <span className="block truncate text-sm font-medium text-foreground">{routine.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {finished ? gt`Done · ${summary}` : summary}
        </span>
      </button>
      <Switch
        aria-label={gt`Enable ${routine.name}`}
        checked={routine.enabled}
        disabled={disabled}
        onCheckedChange={onToggle}
      />
    </div>
  );
}

export function BotRoutinesListPage({
  environmentId,
  bot,
  editable,
  onOpenEditor,
  onCreate,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly editable: boolean;
  readonly onOpenEditor: (id: BotRoutineId) => void;
  readonly onCreate: () => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const setEnabledCommand = useAtomCommand(serverEnvironment.setBotRoutineEnabled, {
    label: "bot routine set enabled",
    reportFailure: false,
  });
  const routines = (query.data?.routines ?? []).filter((routine) => routine.botId === bot.id);

  const toggle = async (routine: BotRoutine, enabled: boolean) => {
    const result = await setEnabledCommand({
      environmentId,
      input: { id: routine.id, enabled },
    });
    if (result._tag !== "Success") {
      reportFailure(gt`Could not update the routine.`, result);
    }
  };

  return (
    <div className="scrollbar-gutter-both flex-1 overflow-y-auto px-4 py-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-xs leading-relaxed text-muted-foreground">
          <T>Recurring instructions the bot runs on a schedule, in its own queue.</T>
        </p>
        {editable ? (
          <Button size="sm" variant="outline" onClick={onCreate}>
            <PlusIcon aria-hidden className="size-3.5" />
            <T>New routine</T>
          </Button>
        ) : null}
      </div>
      {query.isPending && query.data === null ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          <T>Loading…</T>
        </p>
      ) : routines.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/60 px-4 py-8 text-center">
          <CalendarClockIcon aria-hidden className="mx-auto size-5 text-muted-foreground/60" />
          <p className="mt-2 text-sm font-medium text-foreground">
            <T>No routines yet.</T>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            <T>Set it once. Wake up to it done.</T>
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border/60 rounded-xl border border-border/60">
          {routines.map((routine) => (
            <RoutineRow
              key={routine.id}
              routine={routine}
              disabled={!editable}
              onOpen={() => onOpenEditor(routine.id)}
              onToggle={(enabled) => void toggle(routine, enabled)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ScheduleFields({
  draft,
  setDraft,
  disabled,
}: {
  readonly draft: RoutineDraft;
  readonly setDraft: (patch: (current: RoutineDraft) => RoutineDraft) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={draft.frequency}
          disabled={disabled}
          onValueChange={(value) =>
            setDraft((current) => ({ ...current, frequency: value as Frequency }))
          }
        >
          <SelectTrigger size="sm" aria-label={gt`Frequency`} className="w-36">
            <SelectValue>
              {draft.frequency === "daily"
                ? gt`Every day`
                : draft.frequency === "weekdays"
                  ? gt`Weekdays`
                  : draft.frequency === "custom"
                    ? gt`Custom days`
                    : draft.frequency === "interval"
                      ? gt`Interval`
                      : gt`Once`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="daily">{gt`Every day`}</SelectItem>
            <SelectItem value="weekdays">{gt`Weekdays`}</SelectItem>
            <SelectItem value="custom">{gt`Custom days`}</SelectItem>
            <SelectItem value="interval">{gt`Interval`}</SelectItem>
            <SelectItem value="once">{gt`Once`}</SelectItem>
          </SelectPopup>
        </Select>
        {draft.frequency === "once" ? (
          <>
            <span className="text-xs text-muted-foreground">
              <T context="connects the frequency and the date, as in Once on May 3">on</T>
            </span>
            <Input
              type="datetime-local"
              aria-label={gt`Run date and time`}
              nativeInput
              className="w-56"
              value={draft.runAt}
              disabled={disabled}
              onChange={(event) => {
                const runAt = event.currentTarget.value;
                setDraft((current) => ({ ...current, runAt }));
              }}
            />
          </>
        ) : draft.frequency === "interval" ? (
          <>
            <span className="text-xs text-muted-foreground">
              <T context="connects the frequency and the interval, as in Interval every 60 minutes">
                every
              </T>
            </span>
            <Input
              type="number"
              aria-label={gt`Interval in minutes`}
              nativeInput
              min={1}
              step="any"
              className="w-24"
              value={draft.intervalMinutes}
              disabled={disabled}
              onChange={(event) => {
                const intervalMinutes = event.currentTarget.value;
                setDraft((current) => ({ ...current, intervalMinutes }));
              }}
            />
            <span className="text-xs text-muted-foreground">
              <T>minutes</T>
            </span>
          </>
        ) : (
          <>
            <span className="text-xs text-muted-foreground">
              <T context="connects the frequency and the time, as in Every day at 9:00">at</T>
            </span>
            <Input
              type="time"
              aria-label={gt`Run time`}
              nativeInput
              className="w-44 max-w-full shrink-0"
              value={draft.timeOfDay}
              disabled={disabled}
              onChange={(event) => {
                const timeOfDay = event.currentTarget.value;
                setDraft((current) => ({ ...current, timeOfDay }));
              }}
            />
          </>
        )}
      </div>
      {draft.frequency === "custom" ? (
        <ToggleGroup
          multiple
          variant="outline"
          size="sm"
          aria-label={gt`Days to run`}
          value={[...draft.weekdays].map(String)}
          onValueChange={(values) => {
            if (values.length === 0) return;
            setDraft((current) => ({ ...current, weekdays: new Set(values.map(Number)) }));
          }}
        >
          {WEEKDAY_ORDER.map((day) => (
            <Toggle key={day} value={String(day)} aria-label={weekdayShortLabel(day, locale)}>
              {messages(WEEKDAY_SHORT[day])}
            </Toggle>
          ))}
        </ToggleGroup>
      ) : null}
    </div>
  );
}

export function BotRoutineEditorPage({
  environmentId,
  bot,
  routine,
  editable,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  /** Null creates; a routine edits. */
  readonly routine: BotRoutine | null;
  readonly editable: boolean;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const upsertRoutine = useAtomCommand(serverEnvironment.upsertBotRoutine, {
    label: "bot routine upsert",
    reportFailure: false,
  });
  const deleteRoutine = useAtomCommand(serverEnvironment.deleteBotRoutine, {
    label: "bot routine delete",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runBotRoutineNow, {
    label: "bot routine run now",
    reportFailure: false,
  });
  const [draft, setDraftState] = useState<RoutineDraft>(() =>
    routine === null ? { ...EMPTY_DRAFT, runAt: defaultRunAt() } : draftFromRoutine(routine),
  );
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [testingRun, setTestingRun] = useState(false);
  const setDraft = (patch: (current: RoutineDraft) => RoutineDraft) =>
    setDraftState((current) => patch(current));

  const schedule = scheduleFromDraft(draft);
  const complete = draft.name.trim() !== "" && draft.instruction.trim() !== "" && schedule !== null;
  const nextRunDate =
    routine === null || routine.nextRunAt === null || !routine.enabled
      ? null
      : new Date(routine.nextRunAt);
  const nextRunLabel =
    nextRunDate !== null && Number.isNaN(nextRunDate.getTime()) ? null : nextRunDate;

  const save = async () => {
    if (!complete || schedule === null || saving) return;
    setSaving(true);
    const result = await upsertRoutine({
      environmentId,
      input: {
        ...(routine === null ? {} : { id: routine.id }),
        botId: bot.id,
        name: draft.name.trim(),
        instruction: draft.instruction.trim(),
        enabled: draft.enabled,
        schedule,
      },
    });
    setSaving(false);
    if (result._tag !== "Success") {
      reportFailure(gt`Could not save the routine.`, result);
      return;
    }
    onDone();
  };

  const remove = async () => {
    if (routine === null) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    const result = await deleteRoutine({ environmentId, input: { id: routine.id } });
    if (result._tag !== "Success") {
      reportFailure(gt`Could not delete the routine.`, result);
      return;
    }
    onDone();
  };

  const testRun = async () => {
    if (routine === null || testingRun) return;
    setTestingRun(true);
    const result = await runNow({ environmentId, input: { id: routine.id } });
    setTestingRun(false);
    if (result._tag !== "Success") {
      reportFailure(gt`Could not run the routine.`, result);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Queued a run`,
      description: gt`The instruction is in ${bot.name}'s queue.`,
    });
  };

  return (
    <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
      <div className="flex items-center gap-2">
        {routine !== null ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={!editable || testingRun}
              onClick={() => void testRun()}
            >
              <PlayIcon aria-hidden className="size-3.5" />
              {testingRun ? gt`Queuing…` : gt`Test run`}
            </Button>
            <span className="flex-1" />
            <Button
              size="sm"
              variant={confirmingDelete ? "destructive" : "ghost"}
              disabled={!editable}
              onClick={() => void remove()}
            >
              <TrashIcon aria-hidden className="size-3.5" />
              {confirmingDelete ? gt`Confirm delete` : gt`Delete`}
            </Button>
          </>
        ) : null}
      </div>

      <div>
        <label
          htmlFor="bot-routine-name"
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          <T>Name</T>
        </label>
        <Input
          id="bot-routine-name"
          dir="auto"
          value={draft.name}
          disabled={!editable}
          placeholder={gt`Morning brief`}
          onChange={(event) => {
            const name = event.currentTarget.value;
            setDraft((current) => ({ ...current, name }));
          }}
        />
      </div>

      <div>
        <span className="mb-1 block text-xs font-medium text-muted-foreground">
          <T>When to run</T>
        </span>
        <div className="rounded-xl border border-border/60 px-3 py-3">
          <ScheduleFields draft={draft} setDraft={setDraft} disabled={!editable} />
          {nextRunLabel !== null ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {gt`Next run ${nextRunLabel.toLocaleString()}`}
            </p>
          ) : null}
          {routine !== null && routine.lastRunStatus === "failed" && routine.lastRunError ? (
            <p className="mt-2 text-xs text-destructive">{routine.lastRunError}</p>
          ) : null}
        </div>
      </div>

      <div>
        <label
          htmlFor="bot-routine-instruction"
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          <T>Instruction</T>
        </label>
        <Textarea
          id="bot-routine-instruction"
          dir="auto"
          rows={4}
          value={draft.instruction}
          disabled={!editable}
          placeholder={gt`Describe what this bot should do.`}
          onChange={(event) => {
            const instruction = event.currentTarget.value;
            setDraft((current) => ({ ...current, instruction }));
          }}
        />
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          <T>
            Runs enter the bot's queue like assigned work, so a plan-gated bot still waits for
            approval.
          </T>
        </p>
      </div>

      <div className="flex items-center gap-3">
        <Switch
          id="bot-routine-enabled"
          checked={draft.enabled}
          disabled={!editable}
          onCheckedChange={(checked) => setDraft((current) => ({ ...current, enabled: checked }))}
        />
        <label htmlFor="bot-routine-enabled" className="text-sm text-foreground">
          {draft.enabled ? gt`Active` : gt`Paused`}
        </label>
      </div>

      {editable ? (
        <div className="flex justify-end gap-2 pb-2">
          <Button size="sm" onClick={() => void save()} disabled={!complete || saving}>
            {saving ? gt`Saving…` : gt`Save`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
