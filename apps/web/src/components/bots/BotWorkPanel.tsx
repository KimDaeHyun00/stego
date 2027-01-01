import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { Bot, BotRoutineId, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, XIcon } from "lucide-react";
import { useId } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BotRoutineSummary } from "./BotRoutineSummary";
import { SegmentedTabs } from "../Segmented";
import type { BotsSearch } from "./BotsPage";
import { botToneStyle, enableMotionAfterPaint } from "./BotMessage";
import { BotWorkChanges, useBotFileChanges } from "./BotWorkChanges";
import { BotWorkSteps } from "./BotWorkSteps";
import { BotWorkSummary } from "./BotWorkSummary";

type Panel = NonNullable<BotsSearch["panel"]>;

/**
 * Everything about one piece of work that would crowd the conversation: what was asked and what
 * came of it, the files it changed, and each step as it happens.
 */
export function BotWorkPanel({
  bot,
  task,
  allTasks = [],
  environmentId,
  workspaceRoot,
  waitingOnOwner = false,
  inline = false,
  panel,
  onPanelChange,
  onClose,
  onFeedback,
  onOpenRoutine,
}: {
  readonly bot: Bot;
  readonly task: BotTask;
  /** The environment's tasks, for naming a review after the work it checked. */
  readonly allTasks?: ReadonlyArray<BotTask> | undefined;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot?: string | undefined;
  readonly waitingOnOwner?: boolean;
  /** Beside the chat, where its header is also the window's title bar. */
  readonly inline?: boolean;
  readonly panel: Panel;
  readonly onPanelChange: (panel: Panel) => void;
  readonly onClose: () => void;
  /** Appends a feedback starter to the bot's composer draft and moves focus there. */
  readonly onFeedback: (fileName: string, selectedLines?: string) => void;
  readonly onOpenRoutine: (id: BotRoutineId) => void;
}) {
  const gt = useGT();
  const id = useId();
  const changes = useBotFileChanges(task, environmentId);
  const closeLabel = gt`Close work panel`;
  return (
    <div
      className={cn(
        "bot-tone @container flex min-h-0 min-w-0 flex-1 flex-col",
        !inline && "bg-card text-card-foreground",
      )}
      style={botToneStyle(bot.avatarHue)}
    >
      <header
        className={cn(
          "flex shrink-0 items-center gap-1.5 border-b border-border/60 px-2.5",
          inline ? "min-h-(--workspace-topbar-height)" : "min-h-13",
          inline && isElectron && "drag-region wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <SegmentedTabs
          label={gt`Work panel sections`}
          idPrefix={id}
          value={panel}
          onChange={onPanelChange}
          size="sm"
          className="flex-1"
          tabs={[
            { value: "work", label: gt({ context: "work panel tab" })`Work` },
            {
              value: "changes",
              label: gt({ context: "work panel tab" })`Changes`,
              count: changes.files.length,
            },
            { value: "activity", label: gt({ context: "work panel tab" })`Activity` },
          ]}
        />
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-sm"
              onClick={onClose}
              aria-label={closeLabel}
            />
          }
          label={closeLabel}
        >
          <XIcon aria-hidden />
        </SharedTooltipTrigger>
      </header>
      <div
        key={`${task.id}:${panel}`}
        ref={enableMotionAfterPaint}
        role="tabpanel"
        id={`${id}-${panel}-panel`}
        aria-labelledby={`${id}-${panel}-tab`}
        className={cn(
          "min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain",
          // Reversed, the scroller rests at the newest step and stays there as steps are added.
          panel === "activity" && "flex flex-col-reverse",
        )}
      >
        <div
          className={cn("min-w-0 motion-safe:animate-step-in", panel === "activity" && "mb-auto")}
        >
          {panel === "work" ? (
            <BotWorkSummary
              task={task}
              allTasks={allTasks}
              changes={changes}
              environmentId={environmentId}
              waitingOnOwner={waitingOnOwner}
              onShowChanges={() => onPanelChange("changes")}
              onShowActivity={() => onPanelChange("activity")}
            >
              <BotRoutineSummary
                environmentId={environmentId}
                botId={task.botId}
                onOpenRoutine={onOpenRoutine}
              />
            </BotWorkSummary>
          ) : panel === "changes" ? (
            <BotWorkChanges
              task={task}
              changes={changes}
              environmentId={environmentId}
              workspaceRoot={workspaceRoot}
              onFeedback={onFeedback}
            />
          ) : (
            <BotWorkSteps
              bot={bot}
              task={task}
              environmentId={environmentId}
              workspaceRoot={workspaceRoot}
              waitingOnOwner={waitingOnOwner}
            />
          )}
        </div>
      </div>
      {panel === "activity" && task.threadId !== null ? (
        <footer className="flex shrink-0 justify-end border-t border-border/60 px-2.5 py-1.5">
          <Button
            variant="ghost-muted"
            size="xs"
            render={
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(scopeThreadRef(environmentId, task.threadId))}
              />
            }
          >
            <T>Open the full log</T>
            <ArrowUpRightIcon aria-hidden />
          </Button>
        </footer>
      ) : null}
    </div>
  );
}
