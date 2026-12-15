import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { turnItemDetailRevision } from "@stego-dev/client-runtime/work-log/item-detail";
import type { BotTask, EnvironmentId, OrchestrationV2TurnItem } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { XIcon, MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { toolCallDiff } from "~/lib/toolCallDiff";
import { useTurnItemDetail } from "~/state/queries";
import { useQuietThreadProjection } from "~/state/entities";
import type { BotsSearch } from "./BotsPage";
import { Button } from "../ui/button";

type Panel = NonNullable<BotsSearch["panel"]>;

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
    return <p className="mt-2 text-xs text-muted-foreground">{gt`Loading the change…`}</p>;
  }
  if (patchText.trim() === "") {
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        <T>No recorded patch for this file.</T>
      </p>
    );
  }
  return (
    <div className="relative mt-2">
      {pendingSelection !== null && pendingSelection.trim().length > 0 ? (
        <div className="sticky top-0 z-10 flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="xs"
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
        className="max-h-96 overflow-auto rounded-md border border-border/60 bg-muted/30 p-2 font-mono text-2xs whitespace-pre-wrap text-foreground/85"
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
}: {
  readonly task: BotTask;
  readonly environmentId: EnvironmentId;
  readonly panel: Panel;
  readonly onPanelChange: (panel: Panel) => void;
  readonly onClose: () => void;
  /** Appends a feedback starter to the bot's composer draft and moves focus there. */
  readonly onFeedback: (fileName: string, selectedLines?: string) => void;
}) {
  const gt = useGT();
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
      case "done":
        return gt({ context: "bot task status" })`Done`;
      case "failed":
        return gt({ context: "bot task status" })`Failed`;
      case "cancelled":
        return gt({ context: "bot task status" })`Cancelled`;
    }
  })();
  const { structure, items, fileChanges } = useTaskFileChanges(task, environmentId);

  const tabButton = (value: Panel, label: string) => (
    <button
      key={value}
      type="button"
      role="tab"
      aria-selected={panel === value}
      onClick={() => onPanelChange(value)}
      className={cn(
        "min-w-0 flex-1 cursor-pointer rounded-md px-2 py-1 text-xs font-medium outline-hidden ring-ring transition-colors motion-reduce:transition-none",
        "focus-visible:ring-2 focus-visible:ring-inset",
        panel === value
          ? "bg-background text-foreground shadow-xs"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5">
        <div
          role="tablist"
          aria-label={gt`Work panel sections`}
          className="flex min-w-0 flex-1 items-center gap-0.5 rounded-lg border border-border/60 bg-muted/40 p-0.5"
        >
          {tabButton("work", gt({ context: "work panel tab" })`Work`)}
          {tabButton("changes", gt({ context: "work panel tab" })`Changes`)}
          {tabButton("activity", gt({ context: "work panel tab" })`Activity`)}
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={gt`Close work panel`}>
          <XIcon className="size-4" aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {panel === "work" ? (
          <>
            <p className="text-xs text-muted-foreground">
              {gt`Status`}: {statusText}
              {task.kind === "chat" ? ` · ${gt({ context: "bot composer mode" })`Chat`}` : ""}
            </p>
            <p className="mt-2 line-clamp-3 text-sm whitespace-pre-wrap text-foreground/90">
              {task.prompt}
            </p>
            {task.plan !== null ? (
              <>
                <h3 className="mt-4 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  <T context="work panel">Plan</T>
                </h3>
                <p className="mt-2 text-xs whitespace-pre-wrap text-foreground/80">{task.plan}</p>
              </>
            ) : (
              <p className="mt-4 text-xs text-muted-foreground">
                <T>No plan recorded for this work.</T>
              </p>
            )}
          </>
        ) : null}

        {panel === "changes" ? (
          <>
            {structure === null ? (
              <p className="mt-2 text-xs text-muted-foreground">
                <T>Execution detail has not loaded yet.</T>
              </p>
            ) : fileChanges.length === 0 ? (
              <p className="mt-2 text-xs text-muted-foreground">
                <T>No file changes recorded for this work.</T>
              </p>
            ) : (
              <ul className="mt-1 flex flex-col gap-1">
                {fileChanges.map((change) => {
                  const isOpen = openFile === change.fileName;
                  const item = items.find((candidate) => candidate.fileName === change.fileName);
                  return (
                    <li key={change.fileName} className="flex flex-col gap-1 text-xs">
                      <div className="flex items-baseline gap-2">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => setOpenFile(isOpen ? null : change.fileName)}
                          className="min-w-0 flex-1 cursor-pointer truncate rounded-sm text-left font-mono text-foreground/85 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
                        >
                          {change.fileName}
                        </button>
                        {change.additions > 0 ? (
                          <span className="shrink-0 text-diff-addition">+{change.additions}</span>
                        ) : null}
                        {change.deletions > 0 ? (
                          <span className="shrink-0 text-diff-deletion">-{change.deletions}</span>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => onFeedback(change.fileName)}
                          aria-label={gt`Draft feedback about ${{ file: change.fileName }}`}
                          className="shrink-0 cursor-pointer rounded-sm p-0.5 text-muted-foreground/60 transition-colors motion-reduce:transition-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
                        >
                          <MessageSquarePlusIcon className="size-3.5" aria-hidden />
                        </button>
                      </div>
                      {isOpen && item !== undefined ? (
                        <FilePatchReview
                          task={task}
                          item={item}
                          environmentId={environmentId}
                          onFeedbackSelection={(fileName, selectedLines) =>
                            onFeedback(fileName, selectedLines)
                          }
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : null}

        {panel === "activity" ? (
          <>
            {task.outcomeDetail !== null ? (
              <>
                <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  <T>Report</T>
                </h3>
                <p className="mt-2 text-xs whitespace-pre-wrap text-foreground/80">
                  {task.outcomeDetail.summary}
                </p>
                {task.outcomeDetail.verification !== null ? (
                  <p className="mt-2 text-xs whitespace-pre-wrap text-muted-foreground">
                    {task.outcomeDetail.verification}
                  </p>
                ) : null}
              </>
            ) : null}
            {task.failureDetail !== null ? (
              <>
                <h3 className="mt-4 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  <T>Diagnostics</T>
                </h3>
                <p className="mt-2 text-xs whitespace-pre-wrap text-error">
                  {task.failureDetail.message}
                </p>
              </>
            ) : null}
            {task.outcomeDetail === null && task.failureDetail === null ? (
              <p className="text-xs text-muted-foreground">
                <T>No report or diagnostics recorded for this work.</T>
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
