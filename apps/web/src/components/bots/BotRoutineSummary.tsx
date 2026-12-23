import type { BotId, BotRoutineId, EnvironmentId } from "@stego-dev/contracts";
import { T } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { BotRoutineClock } from "./BotRoutineClock";
import { useRoutineStatus, useScheduleLabel } from "./BotRoutines";
import { isFinishedRoutine } from "./botRoutines.logic";

/** The bot's routines beside its work, each one a step away from its editor. */
export function BotRoutineSummary({
  environmentId,
  botId,
  onOpenRoutine,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly onOpenRoutine: (id: BotRoutineId) => void;
}) {
  const scheduleText = useScheduleLabel(environmentId);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const routineStatus = useRoutineStatus();
  const query = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const routines = (query.data?.routines ?? []).filter((routine) => routine.botId === botId);
  if (routines.length === 0) return null;

  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">
        <T>Routines</T>
      </h3>
      <ul className="flex min-w-0 flex-col divide-y divide-border/60 overflow-hidden glass-panel rounded-xl">
        {routines.map((routine) => {
          const status = routineStatus(routine, nowMs);
          const resting = !routine.enabled || isFinishedRoutine(routine);
          return (
            <li key={routine.id} className="min-w-0 list-none">
              <button
                type="button"
                onClick={() => onOpenRoutine(routine.id)}
                className="group/routine flex w-full min-w-0 cursor-pointer items-center gap-2.5 px-3 py-2 text-start outline-hidden transition-colors hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
              >
                <BotRoutineClock
                  schedule={routine.schedule}
                  className={cn("size-4", resting && "opacity-50")}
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
                  <span className="line-clamp-2 text-xs leading-4.5 wrap-anywhere text-muted-foreground">
                    {scheduleText(routine.schedule)}
                    {" · "}
                    <span className={cn(status.tone === "error" && "text-error-foreground")}>
                      {status.label}
                    </span>
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/routine:translate-x-0.5 motion-reduce:transition-none"
                />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
