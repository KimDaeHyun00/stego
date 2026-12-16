import type { BotId, BotRoutine, BotRoutineId, EnvironmentId } from "@stego-dev/contracts";
import { T } from "gt-react";
import { RepeatIcon } from "lucide-react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

function finishedOneOff(routine: BotRoutine): boolean {
  return routine.schedule.type === "once" && routine.nextRunAt === null;
}

function RoutineSummaryRow({
  routine,
  schedule,
  onOpen,
}: {
  readonly routine: BotRoutine;
  readonly schedule: string;
  readonly onOpen: () => void;
}) {
  const subdued = !routine.enabled || finishedOneOff(routine);
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          onClick={onOpen}
          className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-3 py-2 text-left outline-hidden transition-colors motion-reduce:transition-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={
        <span className="block max-w-64">
          <span className="block font-medium">{routine.name}</span>
          <span className="mt-0.5 block text-muted-foreground">{schedule}</span>
        </span>
      }
    >
      <RepeatIcon
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          subdued ? "text-muted-foreground/50" : "text-muted-foreground",
        )}
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-sm font-medium",
            subdued ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {routine.name}
        </span>
        <span
          className={cn(
            "mt-0.5 line-clamp-2 break-words text-xs leading-4",
            subdued ? "text-muted-foreground/60" : "text-muted-foreground",
          )}
        >
          {schedule}
        </span>
      </span>
    </SharedTooltipTrigger>
  );
}

export function BotRoutineSummary({
  environmentId,
  botId,
  onOpenRoutine,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly onOpenRoutine: (id: BotRoutineId) => void;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const query = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const routines = (query.data?.routines ?? []).filter((routine) => routine.botId === botId);

  if (routines.length === 0) return null;

  return (
    <section className="w-full min-w-0 overflow-hidden rounded-xl bg-muted/35">
      <h3 className="px-3 pb-1 pt-2.5 text-xs font-medium text-muted-foreground">
        <T>Routines</T>
      </h3>
      <ul className="pb-1">
        {routines.map((routine, index) => (
          <li key={routine.id} className="min-w-0">
            {index > 0 ? <div aria-hidden className="ml-10 mr-3 h-px bg-border/60" /> : null}
            <RoutineSummaryRow
              routine={routine}
              schedule={scheduleLabel(routine.schedule, timestampFormat)}
              onOpen={() => onOpenRoutine(routine.id)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
