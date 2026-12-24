import type { EnvironmentId } from "@stego-dev/contracts";
import { T, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { HomeHorizon } from "../HomeBackdrop";
import { useCanAddChief } from "~/state/bots";
import { StartPage } from "../StartPage";
import { ChoiceCard } from "../ui/choice-card";
import { BotAvatar } from "./BotAvatar";
import { BotTeamFaces, OWN_BOT } from "./BotRecipeList";
import {
  BOT_RECIPES,
  BOT_TEAM_RECIPES,
  CHIEF_RECIPE,
  MASTER_RECIPE,
  type BotRecipe,
} from "./botRecipes";
import { BotRoutineClock } from "./BotRoutineClock";
import { useScheduleLabel } from "./BotRoutines";

function Section({ title, children }: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <h2 className="px-1 text-xs font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

function CardText({ name, line }: { readonly name: ReactNode; readonly line: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate font-medium">{name}</span>
      <span className="text-xs leading-4.5 text-pretty text-muted-foreground">{line}</span>
    </span>
  );
}

const faceClassName =
  "flex shrink-0 transition-[scale] duration-350 ease-spring-pop motion-safe:group-hover/choice:scale-110 motion-safe:group-focus-visible/choice:scale-110 motion-reduce:transition-none";

function RecipeCard({
  environmentId,
  recipe,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly recipe: BotRecipe;
  readonly onPick: () => void;
}) {
  const resolve = useMessages();
  const scheduleText = useScheduleLabel(environmentId);
  // Only a time it keeps from the start. The others get theirs once they have been seen at work.
  const schedule =
    recipe.routine?.on === true
      ? {
          type: "fixed_time" as const,
          timeOfDay: recipe.routine.timeOfDay,
          weekdays: [...recipe.routine.weekdays],
        }
      : null;
  return (
    <ChoiceCard onClick={onPick} className="items-start">
      <span className={faceClassName}>
        <BotAvatar hue={recipe.avatarHue} still className="size-11" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <CardText name={resolve(recipe.name)} line={resolve(recipe.line)} />
        {schedule === null ? null : (
          <span className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            <BotRoutineClock schedule={schedule} className="size-3.5" />
            {scheduleText(schedule)}
          </span>
        )}
      </span>
    </ChoiceCard>
  );
}

/** Where bots begin: who could join first, one by one or as a team. */
export function BotsFirstRun({
  environmentId,
  onStart,
}: {
  readonly environmentId: EnvironmentId;
  /** Opens the creation dialog on a recommended bot, a team, or an empty form. */
  readonly onStart: (id: string) => void;
}) {
  const resolve = useMessages();
  const offersChief = useCanAddChief(environmentId, []);
  return (
    <StartPage>
      <div className="isolate mx-auto flex w-full max-w-4xl flex-col gap-8 px-3 pt-8 pb-12 sm:px-5 sm:pt-14">
        <header className="flex flex-col items-center gap-4 text-center">
          <div className="relative">
            <HomeHorizon underfoot="90%" />
            <BotAvatar
              hue={(offersChief ? CHIEF_RECIPE : MASTER_RECIPE).avatarHue}
              large
              className="size-24"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <h1 className="text-xl leading-8 font-medium tracking-tight text-balance text-foreground sm:text-2xl sm:leading-9">
              <T>Pick your first bot</T>
            </h1>
            <p className="max-w-lg text-sm leading-6 text-pretty text-muted-foreground">
              <T>
                A bot is a teammate with one job. Pick one, change anything you like, then send it
                its first task.
              </T>
            </p>
          </div>
        </header>
        <Section title={<T>Start with one bot</T>}>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {BOT_RECIPES.filter((recipe) => offersChief || recipe !== CHIEF_RECIPE).map(
              (recipe) => (
                <RecipeCard
                  key={recipe.id}
                  environmentId={environmentId}
                  recipe={recipe}
                  onPick={() => onStart(recipe.id)}
                />
              ),
            )}
            <button
              type="button"
              onClick={() => onStart(OWN_BOT)}
              className="flex min-w-0 cursor-pointer items-start gap-3 rounded-xl border border-dashed border-foreground/20 px-3 py-2.5 text-start text-sm outline-hidden transition-colors duration-150 hover:border-foreground/35 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
            >
              <span className="flex size-11 shrink-0 items-center justify-center text-icon-muted">
                <PlusIcon aria-hidden className="size-5" />
              </span>
              <CardText
                name={<T>Make your own</T>}
                line={<T>Say in your own words what it should do</T>}
              />
            </button>
          </div>
        </Section>
        <Section title={<T>Or start with a team</T>}>
          <div className="grid gap-2 sm:grid-cols-3">
            {BOT_TEAM_RECIPES.map((team) => (
              <ChoiceCard
                key={team.id}
                onClick={() => onStart(team.id)}
                className="flex-col items-start"
              >
                <span className={faceClassName}>
                  <BotTeamFaces team={team} withMaster className="size-10" />
                </span>
                <CardText name={resolve(team.name)} line={resolve(team.line)} />
              </ChoiceCard>
            ))}
          </div>
        </Section>
      </div>
    </StartPage>
  );
}
