import type { Bot, BotId, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import type { MouseEvent, ReactNode } from "react";

import { useListMotion } from "~/hooks/useListMotion";
import { useNowMinute } from "~/hooks/useNowMinute";
import { taskTitle } from "./BotConversation.logic";
import {
  HomeAttentionRow,
  HomeFinishedRow,
  HomeQueuedRow,
  HomeRequestRow,
  HomeSection,
  HomeSwarmRow,
  HomeWorkingRow,
} from "./BotHomeCards";
import type { HomeBoard, HomeSwarm } from "./BotsHome.logic";
import { useBotMenu } from "./useBotMenu";
import { useBotTaskMenu } from "./useBotTaskMenu";

/** Rows glide when one joins or leaves, so nothing under a pointer jumps unseen. */
export function HomeRows<T>({
  rows,
  rowKey,
  renderRow,
}: {
  readonly rows: ReadonlyArray<T>;
  readonly rowKey: (row: T) => string;
  readonly renderRow: (row: T) => ReactNode;
}) {
  const attachListMotion = useListMotion(rows.map(rowKey).join("\n"));
  return (
    <ul ref={attachListMotion} className="relative flex min-w-0 flex-col">
      {rows.map((row) => (
        <li key={rowKey(row)} className="flex min-w-0 list-none">
          {renderRow(row)}
        </li>
      ))}
    </ul>
  );
}

/** What a row is about, as the address of its bot names it. Nothing for the bot alone. */
export type HomeTarget = { readonly task?: string; readonly swarm?: string };

const taskTarget = (task: BotTask | null): HomeTarget => (task === null ? {} : { task: task.id });

/** What the team is holding, most urgent first: decisions, live work, the line, then results. */
export function BotHomeWork({
  board,
  botsById,
  allTasks,
  environmentId,
  onOpen,
  children,
}: {
  readonly board: HomeBoard;
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly allTasks: ReadonlyArray<BotTask>;
  readonly environmentId: EnvironmentId;
  readonly onOpen: (botId: BotId, target: HomeTarget) => void;
  /** Suggested work, between what is running and what is done. */
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const { openMenu: openTaskMenu } = useBotTaskMenu(environmentId);
  const openBotMenu = useBotMenu(environmentId);
  const known = <T extends { readonly botId: BotId }>(rows: ReadonlyArray<T>) =>
    rows.filter((row) => botsById.has(row.botId));
  const attention = known(board.attention);
  const working = known(board.working);
  const queued = known(board.queued);
  const finished = known(board.finished);
  /** What a row's task offers, or its bot where the row is about no task. */
  const menuOf = (botId: BotId, task: BotTask | null | undefined) => (event: MouseEvent) =>
    task ? openTaskMenu(task, event) : openBotMenu(botsById.get(botId)!, event);
  const swarmRow = (row: HomeSwarm) => (
    <HomeSwarmRow
      row={row}
      bot={botsById.get(row.botId)!}
      nowMs={nowMs}
      environmentId={environmentId}
      onOpen={() => onOpen(row.botId, { swarm: row.swarm.id })}
    />
  );
  return (
    <>
      {attention.length === 0 ? null : (
        <HomeSection title={gt`Needs you`} count={attention.length}>
          <HomeRows
            rows={attention}
            rowKey={(row) => row.key}
            renderRow={(row) =>
              row.kind === "swarm" ? (
                swarmRow(row)
              ) : row.kind === "hire" || row.kind === "learn" ? (
                <HomeRequestRow
                  row={row}
                  bot={botsById.get(row.botId)!}
                  nowMs={nowMs}
                  onOpen={() => onOpen(row.botId, {})}
                  onContextMenu={menuOf(
                    row.botId,
                    allTasks.find(
                      (task) =>
                        task.id ===
                        (row.kind === "hire" ? row.request.hire : row.request.learn).forTaskId,
                    ),
                  )}
                />
              ) : (
                <HomeAttentionRow
                  row={row}
                  bot={botsById.get(row.botId)!}
                  nowMs={nowMs}
                  onOpen={() => onOpen(row.botId, taskTarget(row.task))}
                  onContextMenu={menuOf(row.botId, row.task)}
                />
              )
            }
          />
        </HomeSection>
      )}
      {working.length === 0 ? null : (
        <HomeSection title={gt`In progress`} count={working.length}>
          <HomeRows
            rows={working}
            rowKey={(row) => row.key}
            renderRow={(row) =>
              row.kind === "swarm" ? (
                swarmRow(row)
              ) : (
                <HomeWorkingRow
                  row={row}
                  bot={botsById.get(row.botId)!}
                  environmentId={environmentId}
                  onOpen={() => onOpen(row.botId, taskTarget(row.task))}
                  onContextMenu={menuOf(row.botId, row.task)}
                />
              )
            }
          />
        </HomeSection>
      )}
      {queued.length === 0 ? null : (
        <HomeSection title={gt`Queued`} count={queued.length}>
          <HomeRows
            rows={queued}
            rowKey={(task) => task.id}
            renderRow={(task) => (
              <HomeQueuedRow
                bot={botsById.get(task.botId)!}
                task={task}
                title={taskTitle(task, allTasks)}
                onOpen={() => onOpen(task.botId, taskTarget(task))}
                onContextMenu={menuOf(task.botId, task)}
              />
            )}
          />
        </HomeSection>
      )}
      {children}
      {finished.length === 0 ? null : (
        <HomeSection title={gt`Recently finished`}>
          <HomeRows
            rows={finished}
            rowKey={(row) => row.key}
            renderRow={(row) =>
              row.kind === "swarm" ? (
                swarmRow(row)
              ) : (
                <HomeFinishedRow
                  bot={botsById.get(row.botId)!}
                  task={row.task}
                  title={taskTitle(row.task, allTasks)}
                  nowMs={nowMs}
                  onOpen={() => onOpen(row.botId, taskTarget(row.task))}
                  onContextMenu={menuOf(row.botId, row.task)}
                />
              )
            }
          />
        </HomeSection>
      )}
    </>
  );
}
