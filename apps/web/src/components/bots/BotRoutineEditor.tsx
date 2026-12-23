import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import type { Bot, BotRoutine, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PlayIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { AnimatedHeight } from "../AnimatedHeight";
import { DateTimeField, TimeField } from "../DateTimeField";
import { IntervalField, QuickPicks, WeekdaysField } from "../ScheduleFields";
import { toDateTimeLocalValue } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { PromptBox, PromptBoxBar, PromptBoxName, PromptBoxText } from "../ui/prompt-box";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { BotRoutineClock } from "./BotRoutineClock";
import type { BotRoutineIdea } from "./botRoutineCatalog";
import {
  draftFromRoutine,
  EVERY_WEEKDAY,
  isFinishedRoutine,
  newRoutineDraft,
  routineName,
  sameSchedule,
  scheduleFromDraft,
  upcomingMorning,
  WORKWEEK,
  type RoutineDraft,
} from "./botRoutines.logic";
import { botToneStyle } from "./BotMessage";
import { useScheduleLabel } from "./BotRoutines";
import { useServerClockNote } from "./useServerTimeZone";
import { Segmented } from "../Segmented";

const WEEKEND: ReadonlyArray<number> = [0, 6];

function reportFailure(title: string, result: unknown) {
  if (isAtomCommandInterrupted(result as never)) return;
  const error = squashAtomCommandFailure(result as never);
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : undefined,
  });
}

function sameDays(a: ReadonlySet<number>, b: ReadonlyArray<number>): boolean {
  return a.size === b.length && b.every((day) => a.has(day));
}

/** The controls for one way of repeating. Only one is there at a time. */
function ScheduleFields({
  draft,
  onChange,
  disabled,
}: {
  readonly draft: RoutineDraft;
  readonly onChange: (patch: Partial<RoutineDraft>) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const [openedAt] = useState(() => Date.now());
  if (draft.mode === "interval") {
    return (
      <IntervalField
        value={draft.intervalMinutes}
        disabled={disabled}
        onChange={(intervalMinutes) => onChange({ intervalMinutes })}
      />
    );
  }
  if (draft.mode === "once") {
    return (
      <>
        <QuickPicks
          label={gt`Run date and time`}
          choices={[
            {
              key: "hour",
              label: gt`In an hour`,
              value: toDateTimeLocalValue(new Date(openedAt + 3_600_000)),
            },
            { key: "tomorrow", label: gt`Tomorrow morning`, value: upcomingMorning(openedAt) },
            { key: "monday", label: gt`Monday morning`, value: upcomingMorning(openedAt, 1) },
          ]}
          isPicked={(runAt) => draft.runAt === runAt}
          disabled={disabled}
          onPick={(runAt) => onChange({ runAt })}
        />
        <DateTimeField
          size="sm"
          label={gt`Run date and time`}
          value={draft.runAt}
          disabled={disabled}
          onChange={(runAt) => onChange({ runAt })}
        />
      </>
    );
  }
  return (
    <>
      <WeekdaysField
        value={draft.weekdays}
        disabled={disabled}
        onChange={(weekdays) => onChange({ weekdays })}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <QuickPicks
          label={gt`Frequency`}
          choices={[
            { key: "daily", label: gt`Every day`, value: EVERY_WEEKDAY },
            { key: "weekdays", label: gt`Weekdays`, value: WORKWEEK },
            { key: "weekend", label: gt`Weekends`, value: WEEKEND },
          ]}
          isPicked={(days) => sameDays(draft.weekdays, days)}
          disabled={disabled}
          onPick={(days) => onChange({ weekdays: new Set(days) })}
        />
        <TimeField
          size="sm"
          className="w-full sm:w-32"
          aria-label={gt`Run time`}
          value={draft.timeOfDay}
          disabled={disabled}
          onChange={(timeOfDay) => onChange({ timeOfDay })}
        />
      </div>
    </>
  );
}

/** What the draft adds up to, said the way the list will say it, and whether it is on. */
function RoutineSummary({
  environmentId,
  draft,
  routine,
  disabled,
  onEnabledChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly draft: RoutineDraft;
  readonly routine: BotRoutine | null;
  readonly disabled: boolean;
  readonly onEnabledChange: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const schedule = scheduleFromDraft(draft);
  const scheduleText = useScheduleLabel(environmentId);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const sentence =
    schedule !== null
      ? scheduleText(schedule)
      : draft.mode === "days" && draft.weekdays.size === 0
        ? gt`Pick at least one day`
        : gt`Pick when it runs`;
  const saved =
    routine !== null && schedule !== null && sameSchedule(routine.schedule, schedule)
      ? routine
      : null;
  const missed = schedule?.type === "once" && Date.parse(schedule.runAt) <= nowMs;
  const detail = !draft.enabled
    ? gt`Paused`
    : saved !== null && isFinishedRoutine(saved)
      ? gt({ context: "a one-off routine that already ran" })`Done`
      : missed
        ? gt`That time has passed, so pick a later one`
        : saved === null
          ? routine === null
            ? gt`Starts once you create it`
            : gt`Save to apply the new time`
          : saved.nextRunAt === null || !saved.enabled
            ? gt`Save to turn it on`
            : gt`Next run ${{ time: formatUpcomingTimestamp(saved.nextRunAt, timestampFormat, undefined, undefined, messages) }}`;
  return (
    <div className="flex min-w-0 items-center gap-3 px-3 py-2.5">
      <BotRoutineClock
        schedule={schedule}
        className={cn(
          "transition-opacity duration-300 motion-reduce:transition-none",
          !draft.enabled && "opacity-50",
        )}
      />
      <div aria-live="polite" className="flex min-w-0 flex-1 flex-col">
        <span
          key={sentence}
          className="text-sm leading-5 font-medium text-pretty text-foreground motion-safe:animate-label-in"
        >
          {sentence}
        </span>
        <span key={detail} className="text-xs leading-4.5 text-muted-foreground">
          {detail}
        </span>
      </div>
      <Switch
        aria-label={gt({ context: "switch, whether a routine runs" })`Active`}
        checked={draft.enabled}
        disabled={disabled}
        onCheckedChange={onEnabledChange}
      />
    </div>
  );
}

/** One routine: what the bot should do, when, and what to call it. */
export function BotRoutineEditorPage({
  environmentId,
  bot,
  routine,
  idea,
  editable,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  /** Null creates; a routine edits. */
  readonly routine: BotRoutine | null;
  /** Fills a new routine, to be changed or kept as it is. */
  readonly idea?: BotRoutineIdea | undefined;
  readonly editable: boolean;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const clockNote = useServerClockNote(environmentId);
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
  const [draft, setDraft] = useState<RoutineDraft>(() =>
    routine !== null
      ? draftFromRoutine(routine, Date.now())
      : newRoutineDraft(
          Date.now(),
          idea === undefined
            ? {}
            : {
                name: messages(idea.name),
                instruction: messages(idea.instruction),
                timeOfDay: idea.timeOfDay,
                weekdays: new Set(idea.weekdays),
              },
        ),
  );
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [testingRun, setTestingRun] = useState(false);
  const change = (patch: Partial<RoutineDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));

  const schedule = scheduleFromDraft(draft);
  const name = routineName(draft);
  const complete = draft.instruction.trim() !== "" && schedule !== null;

  const save = async () => {
    if (!complete || schedule === null || saving) return;
    setSaving(true);
    const result = await upsertRoutine({
      environmentId,
      input: {
        ...(routine === null ? {} : { id: routine.id }),
        botId: bot.id,
        name,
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
    <form
      style={botToneStyle(bot.avatarHue)}
      className="bot-tone flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4">
        {routine !== null && routine.lastRunStatus === "failed" && routine.lastRunError ? (
          <p className="glass-panel rounded-xl px-3 py-2.5 text-xs leading-5 wrap-anywhere text-secondary-label">
            <span className="text-error-foreground">
              <T>The last run did not start.</T>
            </span>{" "}
            {routine.lastRunError}
          </p>
        ) : null}
        <div className="flex min-w-0 flex-col gap-2">
          <PromptBox>
            <PromptBoxName
              dir="auto"
              aria-label={gt`Name`}
              value={draft.name}
              disabled={!editable}
              placeholder={gt`Name`}
              onChange={(event) => change({ name: event.currentTarget.value })}
            />
            <PromptBoxText
              aria-label={gt`What should ${{ bot: bot.name }} do?`}
              rows={5}
              value={draft.instruction}
              disabled={!editable}
              placeholder={gt`Describe what this bot should do.`}
              onChange={(event) => change({ instruction: event.currentTarget.value })}
            />
            {routine === null || !editable ? null : (
              <PromptBoxBar className="justify-end">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={testingRun}
                  onClick={() => void testRun()}
                >
                  <PlayIcon aria-hidden />
                  {testingRun ? gt`Queuing…` : gt`Test run`}
                </Button>
              </PromptBoxBar>
            )}
          </PromptBox>
          <p className="px-1 text-xs leading-5 text-muted-foreground">
            {bot.planGate ? (
              <T>Each run joins the bot's queue and waits for you to approve its plan.</T>
            ) : (
              <T>Each run joins the bot's queue like work you hand it yourself.</T>
            )}
          </p>
        </div>
        <section
          aria-label={gt`When to run`}
          className="glass-panel flex min-w-0 shrink-0 flex-col rounded-xl"
        >
          <RoutineSummary
            environmentId={environmentId}
            draft={draft}
            routine={routine}
            disabled={!editable}
            onEnabledChange={(enabled) => change({ enabled })}
          />
          <div className="flex min-w-0 flex-col gap-2 border-t border-border/60 p-3">
            <Segmented
              label={gt`When to run`}
              value={draft.mode}
              options={[
                { value: "days", label: gt({ context: "routine runs on chosen weekdays" })`Days` },
                {
                  value: "interval",
                  label: gt({ context: "routine runs again after a while" })`Interval`,
                },
                { value: "once", label: gt({ context: "routine runs one time" })`Once` },
              ]}
              onChange={(mode) => {
                if (editable) change({ mode });
              }}
            />
            <AnimatedHeight>
              <div
                key={draft.mode}
                className="flex flex-col gap-2 pt-1 transition-opacity duration-300 starting:opacity-0 motion-reduce:transition-none"
              >
                <ScheduleFields draft={draft} onChange={change} disabled={!editable} />
                {draft.mode === "days" && clockNote !== null ? (
                  <p className="text-xs leading-5 text-muted-foreground">{clockNote}</p>
                ) : null}
              </div>
            </AnimatedHeight>
          </div>
        </section>
      </div>
      {editable ? (
        <footer className="flex shrink-0 items-center gap-2 border-t border-border/60 px-4 py-3">
          {routine === null ? null : (
            <Button
              size="sm"
              variant={confirmingDelete ? "destructive" : "ghost-destructive"}
              onClick={() => void remove()}
              onBlur={() => setConfirmingDelete(false)}
            >
              <Trash2Icon aria-hidden />
              {confirmingDelete ? gt`Confirm delete` : gt`Delete`}
            </Button>
          )}
          <Button size="sm" variant="outline" className="ms-auto" onClick={onDone}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" size="sm" disabled={!complete || saving}>
            {saving ? <Spinner size="sm" /> : null}
            {routine === null ? gt`Create routine` : saving ? gt`Saving…` : gt`Save`}
          </Button>
        </footer>
      ) : null}
    </form>
  );
}
