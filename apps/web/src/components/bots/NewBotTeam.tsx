import type { EnvironmentId } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { Checkbox } from "../ui/checkbox";
import { Toggle } from "../ui/toggle";
import { BotAvatar } from "./BotAvatar";
import type { BotTeamRecipe } from "./botRecipes";
import { BotRoutineClock } from "./BotRoutineClock";
import { useScheduleLabel } from "./BotRoutines";
import type { NewBot, NewBotChange } from "./newBot";
import {
  NewBotWorkspaceControls,
  NewBotWorkspaceNote,
  type NewBotWorkspace,
} from "./NewBotWorkspace";

/** Several bots to be. Each can stay out, and each keeps its own time. */
export function NewBotTeam({
  environmentId,
  team,
  bots,
  workspace,
  disabled,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly team: BotTeamRecipe;
  readonly bots: ReadonlyArray<NewBot>;
  readonly workspace: NewBotWorkspace;
  readonly disabled: boolean;
  readonly onChange: (id: string, change: NewBotChange) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const scheduleText = useScheduleLabel(environmentId);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-0.5 pe-8">
        <h3 className="text-base leading-6 font-medium text-foreground">{resolve(team.name)}</h3>
        <p className="text-sm leading-6 text-pretty text-muted-foreground">{resolve(team.line)}</p>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="glass-panel overflow-hidden rounded-xl">
          <ul className="flex flex-col divide-y divide-border/60">
            {bots.map((bot) => {
              const routine = bot.recipe?.routine;
              const schedule =
                routine === undefined
                  ? null
                  : {
                      type: "fixed_time" as const,
                      timeOfDay: routine.timeOfDay,
                      weekdays: [...routine.weekdays],
                    };
              return (
                <li key={bot.id} className="flex min-w-0 flex-wrap items-center gap-x-2 pe-3">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 py-2.5 ps-3 has-data-disabled:cursor-not-allowed">
                    <Checkbox
                      aria-label={bot.name}
                      checked={bot.joins}
                      disabled={disabled}
                      onCheckedChange={(joins) => onChange(bot.id, { joins })}
                    />
                    <span
                      className={cn(
                        "flex transition-[opacity,scale] duration-350 ease-spring-pop motion-reduce:transition-none",
                        !bot.joins && "scale-90 opacity-50",
                      )}
                    >
                      <BotAvatar hue={bot.avatarHue} still={!bot.joins} className="size-10" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm leading-5 font-medium text-foreground">
                        {bot.name}
                      </span>
                      <span className="block text-xs leading-4.5 text-pretty text-muted-foreground">
                        {bot.recipe === null ? null : resolve(bot.recipe.line)}
                      </span>
                    </span>
                  </label>
                  {schedule === null ? null : (
                    <Toggle
                      size="chip"
                      variant="outline"
                      pressed={bot.routineOn}
                      disabled={disabled || !bot.joins}
                      aria-label={gt`${{ bot: bot.name }} starts by itself: ${{ schedule: scheduleText(schedule) }}`}
                      onPressedChange={(routineOn) => onChange(bot.id, { routineOn })}
                    >
                      <BotRoutineClock schedule={schedule} className="size-3.5" />
                      {scheduleText(schedule)}
                    </Toggle>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex min-w-0 flex-wrap items-center gap-1 border-t border-border/60 p-1">
            <NewBotWorkspaceControls environmentId={environmentId} workspace={workspace} />
          </div>
        </div>
        <NewBotWorkspaceNote workspace={workspace} holdsUp />
      </div>
      <p className="px-1 text-xs leading-5 text-pretty text-muted-foreground">
        <T>
          Give the captain a goal and it hands the pieces to the others. A lit time means the bot
          starts by itself then; turn on the others once you have seen them work.
        </T>
      </p>
    </div>
  );
}
