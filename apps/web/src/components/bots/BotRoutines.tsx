import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import type {
  Bot,
  BotRoutine,
  BotRoutineId,
  BotRoutineSchedule,
  EnvironmentId,
} from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";

import { useClientSettings } from "~/hooks/useSettings";
import { useListMotion } from "~/hooks/useListMotion";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { botToneStyle } from "./BotMessage";
import { BotRoutineClock } from "./BotRoutineClock";
import { BotRoutineIdeas } from "./BotRoutineIdeas";
import type { BotRoutineIdea } from "./botRoutineCatalog";
import { isFinishedRoutine, routineAgenda } from "./botRoutines.logic";
import { useServerTimeZone } from "./useServerTimeZone";

/** Says a schedule in the reader's language, such as "Weekdays at 9:00", by the server's clock. */
export function useScheduleLabel(
  environmentId: EnvironmentId,
): (schedule: BotRoutineSchedule) => string {
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const timeZone = useServerTimeZone(environmentId);
  return (schedule) => scheduleLabel(schedule, timestampFormat, timeZone, undefined, messages);
}

/** What a routine's second line says: whether it is resting, went wrong, or when it is next. */
export function useRoutineStatus(): (
  routine: BotRoutine,
  nowMs: number,
) => { readonly tone: "default" | "error"; readonly label: string } {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (routine, nowMs) => {
    if (isFinishedRoutine(routine)) {
      return {
        tone: "default",
        label: gt({ context: "a one-off routine that already ran" })`Done`,
      };
    }
    if (routine.lastRunStatus === "failed") {
      return { tone: "error", label: gt`Last run did not start` };
    }
    if (!routine.enabled) return { tone: "default", label: gt`Paused` };
    if (routine.nextRunAt === null) return { tone: "default", label: gt`Not scheduled` };
    const time = formatUpcomingTimestamp(
      routine.nextRunAt,
      timestampFormat,
      nowMs,
      undefined,
      messages,
    );
    return { tone: "default", label: gt`Next run ${{ time }}` };
  };
}

/** Switches a routine on or off, and says so when that did not work. */
export function useRoutineToggle(
  environmentId: EnvironmentId,
): (routine: BotRoutine, enabled: boolean) => Promise<void> {
  const gt = useGT();
  const setEnabled = useAtomCommand(serverEnvironment.setBotRoutineEnabled, {
    label: "bot routine set enabled",
    reportFailure: false,
  });
  return async ({ id }, enabled) => {
    const result = await setEnabled({ environmentId, input: { id, enabled } });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not update the routine.`,
      description: error instanceof Error ? error.message : undefined,
    });
  };
}

export function RoutineCard({
  environmentId,
  routine,
  owner,
  nowMs,
  disabled,
  onOpen,
  onToggle,
}: {
  readonly environmentId: EnvironmentId;
  readonly routine: BotRoutine;
  /** The bot that runs it, where the place does not say so. */
  readonly owner?: Bot | undefined;
  readonly nowMs: number;
  readonly disabled: boolean;
  readonly onOpen: () => void;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const scheduleText = useScheduleLabel(environmentId)(routine.schedule);
  const status = useRoutineStatus()(routine, nowMs);
  const resting = !routine.enabled || isFinishedRoutine(routine);
  return (
    <div className="relative flex min-w-0 items-center rounded-lg transition-colors hover:bg-foreground/4 motion-reduce:transition-none">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-lg py-2 ps-2 pe-2 text-start outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <BotRoutineClock
          schedule={routine.schedule}
          className={cn(
            "size-4 translate-y-0.5 transition-opacity duration-300 motion-reduce:transition-none",
            resting && "opacity-50",
          )}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "truncate text-sm leading-5",
              resting ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {routine.name}
          </span>
          <span className="flex min-w-0 items-center gap-1 text-xs leading-4.5 text-muted-foreground">
            {owner === undefined ? null : (
              <BotAvatar hue={owner.avatarHue} still className="size-4" />
            )}
            <span className="truncate">
              {owner === undefined ? scheduleText : `${owner.name} · ${scheduleText}`}
            </span>
          </span>
          <span
            className={cn(
              "truncate text-xs leading-4.5",
              status.tone === "error" ? "text-error-foreground" : "text-muted-foreground",
            )}
          >
            {status.label}
          </span>
        </span>
      </button>
      <span className="flex shrink-0 pe-2">
        <Switch
          aria-label={gt`Enable ${routine.name}`}
          checked={routine.enabled}
          disabled={disabled}
          onCheckedChange={onToggle}
        />
      </span>
    </div>
  );
}

/** Everything one bot does on its own clock, the next one first. */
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
  readonly onCreate: (idea?: BotRoutineIdea) => void;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const query = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const toggle = useRoutineToggle(environmentId);
  const routines = routineAgenda(
    (query.data?.routines ?? [])
      .filter((routine) => routine.botId === bot.id)
      .map((routine) => ({ routine })),
    nowMs,
  ).flatMap((group) => group.items.map((item) => item.routine));
  const attachListMotion = useListMotion(routines.map((routine) => routine.id).join());

  return (
    <div
      style={botToneStyle(bot.avatarHue)}
      className="bot-tone scrollbar-gutter-both flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-3"
    >
      {query.isPending && query.data === null ? (
        <div role="status" aria-label={gt`Loading routines`} className="flex flex-col gap-2">
          <Skeleton shape="card" className="h-19" />
          <Skeleton shape="card" className="h-19" />
        </div>
      ) : routines.length === 0 ? (
        <>
          <div className="flex flex-col items-center gap-1 px-4 pt-4 pb-2 text-center">
            <BotAvatar hue={bot.avatarHue} large className="size-14" />
            <p className="pt-2 text-sm font-medium text-foreground">
              <T>Set it once. Wake up to it done.</T>
            </p>
            <p className="text-xs leading-5 text-pretty text-muted-foreground">
              {gt`${{ bot: bot.name }} can work on its own clock: every morning, every hour, or once at a time you pick.`}
            </p>
          </div>
          {editable ? <BotRoutineIdeas environmentId={environmentId} onPick={onCreate} /> : null}
        </>
      ) : (
        <ul ref={attachListMotion} className="relative flex flex-col gap-0.5">
          {routines.map((routine) => (
            <li key={routine.id} className="list-none">
              <RoutineCard
                environmentId={environmentId}
                routine={routine}
                nowMs={nowMs}
                disabled={!editable}
                onOpen={() => onOpenEditor(routine.id)}
                onToggle={(enabled) => void toggle(routine, enabled)}
              />
            </li>
          ))}
        </ul>
      )}
      {editable ? (
        <Button variant="outline" onClick={() => onCreate()}>
          <PlusIcon aria-hidden />
          <T>New routine</T>
        </Button>
      ) : null}
    </div>
  );
}
