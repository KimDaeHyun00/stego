import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { turnItemDetailRevision } from "@stego-dev/client-runtime/work-log/item-detail";
import type {
  BotRoutineId,
  BotTask,
  EnvironmentId,
  OrchestrationV2TurnItem,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, MessageSquarePlusIcon, XIcon } from "lucide-react";
import { useId, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { toolCallDiff } from "~/lib/toolCallDiff";
import { useTurnItemDetail } from "~/state/queries";
import { useQuietThreadProjection } from "~/state/entities";
import type { BotsSearch } from "./BotsPage";
import { BotRoutineSummary } from "./BotRoutineSummary";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { MiddleTruncate } from "../ui/middle-truncate";

type Panel = NonNullable<BotsSearch["panel"]>;

type FileChangeSummary = {
  readonly fileName: string;
  readonly additions: number;
  readonly deletions: number;
};

const sectionHeadingClass =
  "text-2xs font-medium tracking-wide text-muted-foreground uppercase wrap-anywhere";

function taskRunMembership(taskId: string) {
  const prefix = `bot-task-message:${taskId}`;
  return (userMessageId: string) =>
    userMessageId === prefix || userMessageId.startsWith(`${prefix}:`);
}

function useTaskFileChanges(task: BotTask, environmentId: EnvironmentId) {
  const threadRef = task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId);
  const structure = useQuietThreadProjection(threadRef);
  if (structure === null) return { structure: null, fileChanges: [], items: [] };
  const memberOfTask = taskRunMembership(task.id);
  const runIds = new Set(
    structure.projection.runs.filter((run) => memberOfTask(run.userMessageId)).map((run) => run.id),
  );
  const items = structure.projection.turnItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { type: "file_change" }> =>
      item.type === "file_change" && item.runId !== null && runIds.has(item.runId),
  );
  const byFile = new Map<string, { additions: number; deletions: number }>();
  for (const item of items) {
    const existing = byFile.get(item.fileName) ?? { additions: 0, deletions: 0 };
    existing.additions += item.additions ?? 0;
    existing.deletions += item.deletions ?? 0;
    byFile.set(item.fileName, existing);
  }
  return {
    structure,
    items,
    fileChanges: [...byFile.entries()].map(([fileName, counts]) => ({ fileName, ...counts })),
  };
}

/** One changed file's recorded patch, selectable so the owner can quote exact lines as feedback. */
function FilePatchReview({
  task,
  item,
  environmentId,
  onFeedbackSelection,
}: {
  readonly task: BotTask;
  readonly item: Extract<OrchestrationV2TurnItem, { type: "file_change" }>;
  readonly environmentId: EnvironmentId;
  readonly onFeedbackSelection: (fileName: string, selectedLines: string) => void;
}) {
  const gt = useGT();
  const detail = useTurnItemDetail(
    task.threadId === null
      ? null
      : {
          environmentId,
          threadId: task.threadId,
          itemId: item.id,
          revision: turnItemDetailRevision(item),
        },
  );
  const [pendingSelection, setPendingSelection] = useState<string | null>(null);
  const fetched = detail.data?.item;
  const source = fetched?.type === "file_change" ? fetched : item;
  const diff = toolCallDiff(source);
  const patchText = diff.patch ?? "";

  if (detail.isPending && fetched === undefined) {
    return (
      <p className="mt-2 text-xs leading-5 text-muted-foreground">{gt`Loading the change…`}</p>
    );
  }
  if (patchText.trim() === "") {
    return (
      <p className="mt-2 text-xs leading-5 text-muted-foreground">
        <T>No recorded patch for this file.</T>
      </p>
    );
  }
  return (
    <div className="relative mt-2 min-w-0">
      {pendingSelection !== null && pendingSelection.trim().length > 0 ? (
        <div className="sticky top-0 z-10 flex min-w-0 justify-end pb-1">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-auto min-h-7 max-w-full whitespace-normal wrap-anywhere"
            onClick={() => {
              onFeedbackSelection(item.fileName, pendingSelection);
              setPendingSelection(null);
              window.getSelection()?.removeAllRanges();
            }}
          >
            <MessageSquarePlusIcon aria-hidden />
            <T>Draft feedback about the selected lines</T>
          </Button>
        </div>
      ) : null}
      <pre
        className="max-h-96 min-w-0 max-w-full overflow-auto overscroll-contain rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-2xs leading-4 whitespace-pre text-foreground/85"
        onMouseUp={(event) => {
          // Both endpoints must live in the patch: a selection that started or ended outside
          // would quote the panel's chrome or the conversation as if it were diff text.
          const selection = window.getSelection();
          if (
            selection === null ||
            selection.anchorNode === null ||
            selection.focusNode === null ||
            !event.currentTarget.contains(selection.anchorNode) ||
            !event.currentTarget.contains(selection.focusNode)
          ) {
            setPendingSelection(null);
            return;
          }
          const text = selection.toString();
          setPendingSelection(text.trim().length > 0 ? text : null);
        }}
      >
        {patchText}
      </pre>
    </div>
  );
}

function FileChangeRow({
  task,
  change,
  item,
  environmentId,
  open,
  onOpenChange,
  onFeedback,
}: {
  readonly task: BotTask;
  readonly change: FileChangeSummary;
  readonly item: Extract<OrchestrationV2TurnItem, { type: "file_change" }> | undefined;
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onFeedback: (fileName: string, selectedLines?: string) => void;
}) {
  const gt = useGT();
  return (
    <li className="min-w-0">
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <div className="flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 transition-colors motion-reduce:transition-none hover:bg-accent/45">
          <CollapsibleTrigger className="group flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm px-1 py-1 text-left font-mono text-xs leading-5 text-foreground/85 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none group-data-panel-open:rotate-90"
            />
            <MiddleTruncate value={change.fileName} className="min-w-0 flex-1" />
          </CollapsibleTrigger>
          <div className="flex shrink-0 items-center gap-1.5 px-0.5 text-xs tabular-nums">
            {change.additions > 0 ? (
              <span className="text-diff-addition">+{change.additions}</span>
            ) : null}
            {change.deletions > 0 ? (
              <span className="text-diff-deletion">-{change.deletions}</span>
            ) : null}
            <Button
              variant="ghost-muted"
              size="icon-xs"
              onClick={() => onFeedback(change.fileName)}
              aria-label={gt`Draft feedback about ${{ file: change.fileName }}`}
            >
              <MessageSquarePlusIcon className="size-3.5" aria-hidden />
            </Button>
          </div>
        </div>
        <CollapsiblePanel animate={false}>
          {item !== undefined ? (
            <div className="min-w-0 ps-7 pe-1 pb-2">
              <FilePatchReview
                task={task}
                item={item}
                environmentId={environmentId}
                onFeedbackSelection={(fileName, selectedLines) =>
                  onFeedback(fileName, selectedLines)
                }
              />
            </div>
          ) : null}
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}

function statusBadgeVariant(status: BotTask["status"]) {
  switch (status) {
    case "queued":
      return "secondary" as const;
    case "planning":
      return "info" as const;
    case "active":
      return "info" as const;
    case "awaiting_approval":
      return "warning" as const;
    case "reviewing":
      return "info" as const;
    case "done":
      return "success" as const;
    case "failed":
      return "error" as const;
    case "cancelled":
      return "secondary" as const;
  }
}

/**
 * The work panel is where execution detail lives: plan, changed files and diagnostics belong
 * here rather than in the conversation. It reads the task's own execution thread — correlated
 * through the deterministic bot-task message ids — so a serial thread shared by many tasks still
 * attributes every file change to the task whose run produced it.
 */
export function BotWorkPanel({
  task,
  environmentId,
  panel,
  onPanelChange,
  onClose,
  onFeedback,
  onOpenRoutine,
}: {
  readonly task: BotTask;
  readonly environmentId: EnvironmentId;
  readonly panel: Panel;
  readonly onPanelChange: (panel: Panel) => void;
  readonly onClose: () => void;
  /** Appends a feedback starter to the bot's composer draft and moves focus there. */
  readonly onFeedback: (fileName: string, selectedLines?: string) => void;
  readonly onOpenRoutine: (id: BotRoutineId) => void;
}) {
  const gt = useGT();
  const tabBaseId = useId();
  const [openFile, setOpenFile] = useState<string | null>(null);
  const statusText = (() => {
    switch (task.status) {
      case "queued":
        return gt({ context: "bot task status" })`Queued`;
      case "planning":
        return gt({ context: "bot task status" })`Planning`;
      case "active":
        return gt({ context: "bot task status" })`Working`;
      case "awaiting_approval":
        return gt({ context: "bot task status" })`Awaiting approval`;
      case "reviewing":
        return gt({ context: "bot task status" })`In review`;
      case "done":
        return gt({ context: "bot task status" })`Done`;
      case "failed":
        return gt({ context: "bot task status" })`Failed`;
      case "cancelled":
        return gt({ context: "bot task status" })`Cancelled`;
    }
  })();
  const { structure, items, fileChanges } = useTaskFileChanges(task, environmentId);

  const onTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return;
    }
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const tabs = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    const currentIndex = tabs.findIndex((tab) => tab === event.target);
    if (currentIndex < 0) return;
    event.preventDefault();
    const horizontalOffset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (currentIndex + horizontalOffset + tabs.length) % tabs.length;
    const nextTab = tabs[nextIndex];
    if (nextTab === undefined) return;
    nextTab.focus();
    const value = nextTab.dataset.panel;
    if (value === "work" || value === "changes" || value === "activity") {
      onPanelChange(value);
    }
  };

  const tabButton = (value: Panel, label: string) => {
    const selected = panel === value;
    return (
      <button
        key={value}
        id={`${tabBaseId}-${value}-tab`}
        type="button"
        role="tab"
        aria-selected={selected}
        aria-controls={`${tabBaseId}-${value}-panel`}
        tabIndex={selected ? 0 : -1}
        data-panel={value}
        onClick={() => onPanelChange(value)}
        className={cn(
          "line-clamp-2 min-h-6 min-w-0 flex-1 basis-0 cursor-pointer overflow-hidden rounded-md px-1.5 py-0.5 text-center text-xs leading-4 font-medium whitespace-normal wrap-anywhere outline-hidden ring-ring transition-colors motion-reduce:transition-none",
          "focus-visible:ring-2 focus-visible:ring-inset",
          selected
            ? "bg-background text-foreground shadow-xs"
            : "text-muted-foreground hover:bg-background/55 hover:text-foreground",
        )}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-w-0 items-center gap-1.5 border-b border-border/60 px-2 py-2">
        <div
          role="tablist"
          aria-label={gt`Work panel sections`}
          className="flex min-w-0 flex-1 items-stretch gap-0.5 rounded-lg border border-border/60 bg-muted/40 p-0.5"
          onKeyDown={onTabListKeyDown}
        >
          {tabButton("work", gt({ context: "work panel tab" })`Work`)}
          {tabButton("changes", gt({ context: "work panel tab" })`Changes`)}
          {tabButton("activity", gt({ context: "work panel tab" })`Activity`)}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          onClick={onClose}
          aria-label={gt`Close work panel`}
        >
          <XIcon className="size-4" aria-hidden />
        </Button>
      </div>
      <div
        key={panel}
        role="tabpanel"
        id={`${tabBaseId}-${panel}-panel`}
        aria-labelledby={`${tabBaseId}-${panel}-tab`}
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
      >
        {panel === "work" ? (
          <div className="flex min-w-0 flex-col">
            <div className="min-w-0 border-b border-border/60 px-3 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  {gt`Status`}
                </span>
                <Badge
                  size="sm"
                  variant={statusBadgeVariant(task.status)}
                  className="h-auto min-h-4 max-w-full shrink whitespace-normal wrap-anywhere"
                >
                  {statusText}
                </Badge>
                {task.kind === "chat" ? (
                  <span className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
                    {gt({ context: "bot composer mode" })`Chat`}
                  </span>
                ) : null}
              </div>
              <div className="mt-2 grid min-w-0 gap-2">
                <p className="min-w-0 text-sm leading-5 whitespace-pre-wrap wrap-anywhere text-foreground/90">
                  {task.prompt}
                </p>
                <BotRoutineSummary
                  environmentId={environmentId}
                  botId={task.botId}
                  onOpenRoutine={onOpenRoutine}
                />
              </div>
            </div>
            <section className="min-w-0 px-3 py-3">
              <h3 className={sectionHeadingClass}>
                <T context="work panel">Plan</T>
              </h3>
              {task.plan !== null ? (
                <div className="mt-2 min-w-0 border-s border-border/70 ps-3">
                  <p className="text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-foreground/80">
                    {task.plan}
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-xs leading-5 wrap-anywhere text-muted-foreground">
                  <T>No plan recorded for this work.</T>
                </p>
              )}
            </section>
          </div>
        ) : null}

        {panel === "changes" ? (
          <div className="min-w-0 px-2 py-2">
            {structure === null ? (
              <p className="px-2 py-4 text-xs leading-5 wrap-anywhere text-muted-foreground">
                <T>Execution detail has not loaded yet.</T>
              </p>
            ) : fileChanges.length === 0 ? (
              <p className="px-2 py-4 text-xs leading-5 wrap-anywhere text-muted-foreground">
                <T>No file changes recorded for this work.</T>
              </p>
            ) : (
              <ul className="flex min-w-0 flex-col divide-y divide-border/50">
                {fileChanges.map((change) => {
                  const isOpen = openFile === change.fileName;
                  const item = items.find((candidate) => candidate.fileName === change.fileName);
                  return (
                    <FileChangeRow
                      key={change.fileName}
                      task={task}
                      change={change}
                      item={item}
                      environmentId={environmentId}
                      open={isOpen}
                      onOpenChange={(nextOpen) => setOpenFile(nextOpen ? change.fileName : null)}
                      onFeedback={onFeedback}
                    />
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}

        {panel === "activity" ? (
          <div className="flex min-w-0 flex-col">
            {task.outcomeDetail !== null ? (
              <section className="min-w-0 border-b border-border/60 px-3 py-3 last:border-b-0">
                <h3 className={sectionHeadingClass}>
                  <T>Report</T>
                </h3>
                <p className="mt-2 text-sm leading-5 whitespace-pre-wrap wrap-anywhere text-foreground/85">
                  {task.outcomeDetail.summary}
                </p>
                {task.outcomeDetail.verification !== null ? (
                  <p className="mt-2 border-s border-border/70 ps-3 text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                    {task.outcomeDetail.verification}
                  </p>
                ) : null}
              </section>
            ) : null}
            {task.failureDetail !== null ? (
              <section className="min-w-0 border-b border-border/60 px-3 py-3 last:border-b-0">
                <h3 className={sectionHeadingClass}>
                  <T>Diagnostics</T>
                </h3>
                <p className="mt-2 border-s border-error/40 ps-3 text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-error">
                  {task.failureDetail.message}
                </p>
              </section>
            ) : null}
            {task.outcomeDetail === null && task.failureDetail === null ? (
              <p className="px-3 py-4 text-xs leading-5 wrap-anywhere text-muted-foreground">
                <T>No report or diagnostics recorded for this work.</T>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
