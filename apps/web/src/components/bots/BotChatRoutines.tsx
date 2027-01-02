import { useAtomValue } from "@effect/atom-react";
import type { Bot, BotRoutine, EnvironmentId } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { arriveClassName } from "./BotMessage";
import { BotRoutineClock } from "./BotRoutineClock";
import { RoutineCard, useRoutineToggle } from "./BotRoutines";

/** What a bot set up or changed in one turn. It counts already; the switch is the way back. */
export function BotTurnRoutines({
  environmentId,
  bot,
  routines,
  roster,
  onOpen,
  className,
}: {
  readonly environmentId: EnvironmentId;
  /** The one that talks here. Another bot's routine says whose it is. */
  readonly bot: Bot;
  readonly routines: ReadonlyArray<BotRoutine>;
  readonly roster: ReadonlyArray<Bot>;
  readonly onOpen: (routine: BotRoutine) => void;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const toggle = useRoutineToggle(environmentId);
  const canWrite = useAtomValue(
    serverEnvironment.setBotRoutineEnabled.permissionAtom(environmentId),
  );
  return (
    <ul
      aria-label={gt`Routines`}
      className={cn(
        "flex w-full max-w-md min-w-0 flex-col gap-0.5 glass-panel rounded-xl p-1 starting:translate-y-2",
        arriveClassName,
        className,
      )}
    >
      {routines.map((routine) => (
        <li key={routine.id} className="min-w-0 list-none">
          <RoutineCard
            environmentId={environmentId}
            routine={routine}
            owner={
              routine.botId === bot.id ? undefined : roster.find(({ id }) => id === routine.botId)
            }
            nowMs={nowMs}
            disabled={!canWrite}
            onOpen={() => onOpen(routine)}
            onToggle={(enabled) => void toggle(routine, enabled)}
          />
        </li>
      ))}
    </ul>
  );
}

/** The routine that started a turn, as the way to it. One that is gone leaves only the word. */
export function BotRoutineSource({
  routine,
  onOpen,
}: {
  readonly routine: BotRoutine | undefined;
  readonly onOpen: ((routine: BotRoutine) => void) | undefined;
}) {
  const gt = useGT();
  const label = (
    <>
      <BotRoutineClock schedule={routine?.schedule ?? null} className="size-3.5" />
      <span className="truncate">
        {routine?.name ?? gt({ context: "a routine that is gone started this" })`Routine`}
      </span>
    </>
  );
  if (routine === undefined || onOpen === undefined) {
    return (
      <span className="flex max-w-full items-center gap-1.5 px-1 text-xs text-muted-foreground">
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      aria-label={gt`Open the routine ${{ name: routine.name }}`}
      onClick={() => onOpen(routine)}
      className="group/source flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {label}
      <ChevronRightIcon
        aria-hidden
        className="size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none group-hover/source:translate-x-0.5"
      />
    </button>
  );
}
