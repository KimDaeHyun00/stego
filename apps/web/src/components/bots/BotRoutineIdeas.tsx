import type { EnvironmentId } from "@stego-dev/contracts";
import { T, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";

import { BOT_ROUTINE_IDEAS, type BotRoutineIdea } from "./botRoutineCatalog";
import { useScheduleLabel } from "./BotRoutines";

/** Routines worth having. Colors follow the text around them: this sits in the sidebar too. */
export function BotRoutineIdeas({
  environmentId,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly onPick: (idea: BotRoutineIdea) => void;
}) {
  const messages = useMessages();
  const scheduleText = useScheduleLabel(environmentId);
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <h3 className="px-1 text-xs font-medium opacity-70">
        <T context="heading over example routines">Ideas</T>
      </h3>
      <ul className="flex min-w-0 flex-col">
        {BOT_ROUTINE_IDEAS.map((idea) => (
          <li key={idea.id} className="list-none">
            <button
              type="button"
              onClick={() => onPick(idea)}
              className="group/idea flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-1 py-1.5 text-start outline-hidden transition-[background-color,padding] duration-150 hover:bg-current/5 hover:px-2 focus-visible:px-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm leading-5">{messages(idea.name)}</span>
                <span className="truncate text-xs leading-4.5 opacity-70">
                  {scheduleText({
                    type: "fixed_time",
                    timeOfDay: idea.timeOfDay,
                    weekdays: [...idea.weekdays],
                  })}
                </span>
              </span>
              <PlusIcon
                aria-hidden
                className="size-3.5 shrink-0 opacity-50 transition-opacity duration-150 group-hover/idea:opacity-100 motion-reduce:transition-none"
              />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
