import {
  AuthOrchestrationOperateScope,
  type Bot,
  type BotId,
  type BotSuggestion,
  type BotTask,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { botActivity, botRuntimeWaits } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { botSwarmSignals, useEnvironmentLiveSwarms } from "~/state/liveSwarms";
import { useEnvironmentScopeDenied } from "~/state/session";
import { HomeHorizon } from "../HomeBackdrop";
import { LoadingNote } from "../LoadingNote";
import { StartPage } from "../StartPage";
import { StegoFigure } from "../StegoFigure";
import { InlineButton } from "../ui/button";
import { BotHomeComposer } from "./BotHomeComposer";
import { BotHomeSuggestions } from "./BotHomeSuggestions";
import { BotHomeUsage } from "./BotHomeUsage";
import { BotHomeWork, type HomeTarget } from "./BotHomeWork";
import { botLine } from "./botRecipes";
import { buildHomeBoard } from "./BotsHome.logic";
import { readLastBotId, rememberLastBotId } from "./BotsPage";
import { BotTeamPicker } from "./BotTeamPicker";
import { rememberBotDetailSurface } from "./masterSwarm.logic";

const columnClassName =
  "isolate mx-auto flex w-full max-w-3xl flex-col gap-8 px-3 pt-8 pb-10 sm:px-5 sm:pt-20";
const headlineClassName =
  "max-w-full text-xl leading-8 font-medium tracking-tight text-balance wrap-anywhere text-foreground sm:text-2xl sm:leading-9";

/** The home while its team is not known yet. Stego keeps the team's place once that takes a moment. */
export function BotsHomeWaiting() {
  return (
    <StartPage aria-busy="true">
      <div className={columnClassName}>
        <div className="flex min-w-0 flex-col items-center gap-3">
          <div className="relative h-13 w-full">
            <HomeHorizon underfoot="90%">
              <div className="absolute inset-x-0 bottom-1/10 flex animate-late-in justify-center">
                <StegoFigure busy />
              </div>
            </HomeHorizon>
          </div>
          <LoadingNote />
        </div>
      </div>
    </StartPage>
  );
}

/**
 * The bots mode landing: who to talk to, one composer to hand work to any of them, and everything
 * they are holding as plain rows. The URL owns navigation: a home address simply has no bot, and
 * every row deep-links into the owning bot's conversation.
 */
export function BotsHome({
  environmentId,
  bots,
  tasks,
  suggestions,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly Bot[];
  readonly tasks: readonly BotTask[];
  readonly suggestions: readonly BotSuggestion[];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const shells = useQuietThreadShells();
  const swarms = useEnvironmentLiveSwarms(environmentId);

  const team = bots
    .filter((bot) => bot.archivedAt === null)
    .toSorted((a, b) => (a.role === "master" ? 0 : 1) - (b.role === "master" ? 0 : 1));
  const teamIds = new Set(team.map((bot) => bot.id));
  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const waits = botRuntimeWaits(shells, environmentId);
  const swarmSignals = botSwarmSignals(swarms);
  const activityByBotId = new Map(
    team.map(
      (bot) =>
        [
          bot.id,
          botActivity(
            tasks.filter((task) => task.botId === bot.id),
            waits,
            bot.id,
            swarmSignals.get(bot.id),
          ),
        ] as const,
    ),
  );
  const board = buildHomeBoard({ bots, tasks, shells, swarms, environmentId });

  const [chosenBotId, setChosenBotId] = useState(() => readLastBotId(environmentId));
  const picked = team.find((bot) => bot.id === chosenBotId) ?? team[0] ?? null;
  const pickedLine = picked === null ? null : botLine(picked, resolve);

  const openBot = (botId: BotId, target: HomeTarget = {}) => {
    void navigate({ to: "/bots", search: { environment: environmentId, bot: botId, ...target } });
  };

  return (
    <StartPage data-bots-home="">
      <div className={columnClassName}>
        <div className="flex min-w-0 flex-col gap-5">
          <header className="flex min-w-0 flex-col items-center gap-3 text-center">
            <div className="relative w-full">
              <HomeHorizon underfoot="90%" />
              <BotTeamPicker
                bots={team}
                activityByBotId={activityByBotId}
                pickedBotId={picked?.id ?? null}
                onPick={(botId) => {
                  setChosenBotId(botId);
                  rememberLastBotId(environmentId, botId);
                }}
                onCreate={
                  readOnly
                    ? undefined
                    : () =>
                        void navigate({
                          to: "/bots",
                          search: { environment: environmentId, create: true },
                          replace: true,
                        })
                }
              />
            </div>
            {picked === null ? (
              <div className="flex flex-col gap-1.5">
                <h1 className={headlineClassName}>
                  <T>No bots on the team</T>
                </h1>
                <p className="text-sm leading-6 text-pretty text-muted-foreground">
                  <T>No active bots. Unarchive one or create a new bot to assign work.</T>
                </p>
              </div>
            ) : (
              <div
                key={picked.id}
                className="flex max-w-full min-w-0 flex-col items-center gap-1 motion-safe:animate-label-in"
              >
                <h1 className={headlineClassName}>
                  {gt`What should ${{ bot: picked.name }} work on?`}
                </h1>
                <p className="flex max-w-full min-w-0 items-baseline gap-2 text-sm leading-6 text-muted-foreground">
                  {pickedLine === null ? null : (
                    <>
                      <span className="min-w-0 truncate">{pickedLine}</span>
                      <span aria-hidden>·</span>
                    </>
                  )}
                  <InlineButton className="group/open-chat" onClick={() => openBot(picked.id)}>
                    <T>Open the chat</T>
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3.5 text-muted-foreground transition-transform duration-150 group-hover/open-chat:translate-x-0.5 motion-reduce:transition-none"
                    />
                  </InlineButton>
                </p>
              </div>
            )}
          </header>
          {picked === null ? null : (
            <BotHomeComposer
              bot={picked}
              environmentId={environmentId}
              latestOrdinal={tasks.reduce(
                (latest, task) =>
                  task.botId === picked.id ? Math.max(latest, task.ordinal) : latest,
                0,
              )}
              onSent={() => {
                // The message belongs to the conversation, whichever surface was open last.
                if (picked.role === "master") {
                  rememberBotDetailSurface(environmentId, picked.id, "chat");
                }
                openBot(picked.id);
              }}
              onSwarmStarted={(swarm) => openBot(picked.id, { swarm: swarm.id })}
            />
          )}
        </div>

        <BotHomeWork
          board={board}
          botsById={botsById}
          allTasks={tasks}
          environmentId={environmentId}
          onOpen={openBot}
        >
          <BotHomeSuggestions
            environmentId={environmentId}
            suggestions={suggestions}
            botsById={botsById}
            activeBotIds={teamIds}
          />
        </BotHomeWork>
        <BotHomeUsage environmentId={environmentId} botsById={botsById} activeBotIds={teamIds} />
      </div>
    </StartPage>
  );
}
