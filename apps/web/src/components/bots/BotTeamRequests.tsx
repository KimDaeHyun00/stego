import type { Bot, BotId, BotSuggestion, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentLiveSwarms } from "~/state/liveSwarms";
import { InlineButton } from "../ui/button";
import { BotAvatar } from "./BotAvatar";
import { BotHireCard } from "./BotHireCard";
import { HomeAttentionRow, HomeSection, HomeSwarmRow } from "./BotHomeCards";
import { HomeRows, type HomeTarget } from "./BotHomeWork";
import { BotLearnCard } from "./BotLearnCard";
import { BotRequestCards } from "./BotRequestCards";
import { buildHomeBoard, type HomeSwarm } from "./BotsHome.logic";
import { useBotMenu } from "./useBotMenu";
import { useBotProjectName } from "./useBotProjectName";
import { useBotTaskMenu } from "./useBotTaskMenu";

/**
 * What the other bots wait for, in the master's chat: its owner talks to nobody else, so nothing
 * may be stuck out of sight. Whatever can be settled is settled here, the rest leads to its bot.
 * Below it, the swarms its captains have at work.
 */
export function BotTeamRequests({
  environmentId,
  chief,
  bots,
  tasks,
  suggestions,
  canDecide,
  renderPlan,
}: {
  readonly environmentId: EnvironmentId;
  readonly chief: Bot;
  readonly bots: ReadonlyArray<Bot>;
  readonly tasks: ReadonlyArray<BotTask>;
  readonly suggestions: ReadonlyArray<BotSuggestion>;
  readonly canDecide: boolean;
  readonly renderPlan: (task: BotTask) => ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const shells = useQuietThreadShells();
  const swarms = useEnvironmentLiveSwarms(environmentId);
  const projectName = useBotProjectName(environmentId);
  const openBotMenu = useBotMenu(environmentId);
  const { openMenu: openTaskMenu } = useBotTaskMenu(environmentId);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const board = buildHomeBoard({
    bots,
    tasks,
    suggestions,
    shells,
    swarms,
    environmentId,
  });
  // Its own plans and questions stand in the conversation already. The one that waits longest is
  // first, and what no work waits for is last.
  const rows = board.attention
    .filter((row) => row.kind === "hire" || row.kind === "learn" || row.botId !== chief.id)
    .toReversed()
    .toSorted((left, right) => Number(left.kind === "learn") - Number(right.kind === "learn"));
  const atWork = board.working.filter((row) => row.kind === "swarm");
  if (rows.length === 0 && atWork.length === 0) return null;

  const open = (botId: BotId, target: HomeTarget = {}) =>
    void navigate({ to: "/bots", search: { environment: environmentId, bot: botId, ...target } });
  const swarmRow = (row: HomeSwarm) => {
    const bot = bots.find((candidate) => candidate.id === row.botId);
    return bot === undefined ? null : (
      <HomeSwarmRow
        row={row}
        bot={bot}
        nowMs={nowMs}
        environmentId={environmentId}
        onOpen={() => open(bot.id, { swarm: row.swarm.id })}
      />
    );
  };

  const needsYou =
    rows.length === 0 ? null : (
      <HomeSection title={gt`Needs you`} count={rows.length}>
        <ul className="flex min-w-0 flex-col gap-2">
          {rows.map((row) => {
            const bot = bots.find((candidate) => candidate.id === row.botId);
            if (bot === undefined) return null;
            if (row.kind === "hire") {
              return (
                <li key={row.key} className="list-none">
                  <BotHireCard
                    environmentId={environmentId}
                    request={row.request}
                    bot={bot}
                    bots={bots}
                    canDecide={canDecide}
                  />
                </li>
              );
            }
            if (row.kind === "learn") {
              return (
                <li key={row.key} className="list-none">
                  <BotLearnCard
                    environmentId={environmentId}
                    request={row.request}
                    bot={bot}
                    canDecide={canDecide}
                  />
                </li>
              );
            }
            if (row.kind === "swarm") {
              return (
                <li key={row.key} className="list-none">
                  {swarmRow(row)}
                </li>
              );
            }
            const { task } = row;
            const target = task === null ? {} : { task: task.id };
            const plain = (
              <HomeAttentionRow
                row={row}
                bot={bot}
                nowMs={nowMs}
                onOpen={() => open(bot.id, target)}
                onContextMenu={(event) =>
                  task === null ? openBotMenu(bot, event) : openTaskMenu(task, event)
                }
              />
            );
            const card =
              task === null || row.kind === "question" ? null : row.kind === "plan" ? (
                renderPlan(task)
              ) : task.threadId === null ? null : (
                <BotRequestCards
                  threadRef={scopeThreadRef(environmentId, task.threadId)}
                  botName={bot.name}
                  taskId={task.id}
                  fallback={plain}
                />
              );
            return (
              <li key={row.key} className="flex list-none flex-col gap-1.5">
                {card === null ? (
                  plain
                ) : (
                  <>
                    <span className="flex min-w-0 px-2 text-xs">
                      <InlineButton
                        tone="muted"
                        className="max-w-full"
                        onClick={() => open(bot.id, target)}
                      >
                        <BotAvatar hue={bot.avatarHue} still className="me-1 size-4.5" />
                        <span className="min-w-0 truncate">
                          {`${bot.name} · ${projectName(bot.projectId)}`}
                        </span>
                        <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
                      </InlineButton>
                    </span>
                    {card}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </HomeSection>
    );
  return (
    <div className="flex max-h-[min(28rem,45dvh)] min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain">
      {needsYou}
      {atWork.length === 0 ? null : (
        <HomeSection title={gt`Swarms at work`} count={atWork.length}>
          <HomeRows rows={atWork} rowKey={(row) => row.key} renderRow={swarmRow} />
        </HomeSection>
      )}
    </div>
  );
}
