import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { turnItemDetailRevision } from "@stego-dev/client-runtime/work-log/item-detail";
import type { BotTask, EnvironmentId, OrchestrationV2TurnItem } from "@stego-dev/contracts";
import { workspaceRelativeFilePath } from "@stego-dev/shared/path";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, FileDiffIcon, MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";

import { useTheme } from "~/hooks/useTheme";
import { toolCallDiff } from "~/lib/toolCallDiff";
import { cn } from "~/lib/utils";
import { useQuietThreadProjection } from "~/state/entities";
import { useTurnItemDetail } from "~/state/queries";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { Button, InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Spinner } from "../ui/spinner";
import { taskHelpers, taskRuns } from "./BotConversation.logic";
import { arriveClassName } from "./BotMessage";
import { BotWorkEmpty } from "./BotWorkEmpty";

type FileChangeItem = Extract<OrchestrationV2TurnItem, { type: "file_change" }>;

type BotFileChange = {
  readonly fileName: string;
  readonly additions: number;
  readonly deletions: number;
  readonly item: FileChangeItem;
};

export type BotFileChanges = {
  /** False until the thread that did the work has loaded. */
  readonly loaded: boolean;
  readonly files: ReadonlyArray<BotFileChange>;
  readonly additions: number;
  readonly deletions: number;
  /** Helpers did part of the work, in threads of their own. */
  readonly helped: boolean;
};

/**
 * The files one task changed. A serial thread is shared by many tasks, so changes are matched
 * through the runs the task itself started.
 */
export function useBotFileChanges(task: BotTask, environmentId: EnvironmentId): BotFileChanges {
  const structure = useQuietThreadProjection(
    task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId),
  );
  if (structure === null) {
    return { loaded: false, files: [], additions: 0, deletions: 0, helped: false };
  }
  const runIds = new Set(
    taskRuns(structure.projection.runs, task.id, structure.projection.messages).map(
      (run) => run.id,
    ),
  );
  const byFile = new Map<string, BotFileChange>();
  let additions = 0;
  let deletions = 0;
  for (const item of structure.projection.turnItems) {
    if (item.type !== "file_change" || item.runId === null || !runIds.has(item.runId)) continue;
    const existing = byFile.get(item.fileName);
    additions += item.additions ?? 0;
    deletions += item.deletions ?? 0;
    byFile.set(item.fileName, {
      fileName: item.fileName,
      additions: (existing?.additions ?? 0) + (item.additions ?? 0),
      deletions: (existing?.deletions ?? 0) + (item.deletions ?? 0),
      item: existing?.item ?? item,
    });
  }
  return {
    loaded: true,
    files: [...byFile.values()],
    additions,
    deletions,
    helped: taskHelpers(structure.projection, task.id).length > 0,
  };
}

export function useChangedFilesLabel(count: number): string {
  const gt = useGT();
  return gt`${plural(
    { count },
    {
      one: part`${{ count }} file changed`,
      other: part`${{ count }} files changed`,
    },
  )}`;
}

/** Lines added and removed, for the providers that record them. */
export function ChangeCounts({
  additions,
  deletions,
  className,
}: {
  readonly additions: number;
  readonly deletions: number;
  readonly className?: string;
}) {
  if (additions + deletions === 0) return null;
  return (
    <DiffStatLabel
      additions={additions}
      deletions={deletions}
      layout="inline"
      className={cn("shrink-0", className)}
    />
  );
}

const PATCH_LINES_AT_FIRST = 400;

export function patchLineClassName(line: string): string {
  if (line.startsWith("@@")) return "bg-foreground/4 text-muted-foreground";
  if (line.startsWith("+")) return "bg-diff-addition/12 text-foreground";
  if (line.startsWith("-")) return "bg-diff-deletion/12 text-foreground";
  return "text-secondary-label";
}

/** One changed file's recorded patch, selectable so the owner can quote exact lines as feedback. */
function FilePatch({
  task,
  item,
  environmentId,
  onQuote,
}: {
  readonly task: BotTask;
  readonly item: FileChangeItem;
  readonly environmentId: EnvironmentId;
  readonly onQuote: (selectedLines: string) => void;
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
  const [selection, setSelection] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const fetched = detail.data?.item;
  if (detail.isPending && fetched === undefined) {
    return (
      <p className="flex min-w-0 items-center gap-2 py-1 text-xs leading-5 text-muted-foreground">
        <Spinner size="sm" />
        {gt`Loading the change…`}
      </p>
    );
  }
  const patch = toolCallDiff(fetched?.type === "file_change" ? fetched : item).patch ?? "";
  if (patch.trim() === "") {
    return (
      <p className="py-1 text-xs leading-5 text-muted-foreground">
        <T>No recorded patch for this file.</T>
      </p>
    );
  }
  const everyLine = patch.replace(/\n$/, "").split("\n");
  // The row already names the file, so the patch starts at its first hunk.
  const firstHunk = everyLine.findIndex((line) => line.startsWith("@@"));
  const lines = firstHunk <= 0 ? everyLine : everyLine.slice(firstHunk);
  const shown = showAll ? lines : lines.slice(0, PATCH_LINES_AT_FIRST);
  const hidden = lines.length - shown.length;
  return (
    <div className="relative min-w-0">
      {selection === null ? null : (
        <div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex justify-end">
          <span className="pointer-events-auto motion-safe:animate-step-in">
            <Button
              size="xs"
              onClick={() => {
                onQuote(selection);
                setSelection(null);
                window.getSelection()?.removeAllRanges();
              }}
            >
              <MessageSquarePlusIcon aria-hidden />
              <T>Quote in the chat</T>
            </Button>
          </span>
        </div>
      )}
      <pre
        className="max-h-96 min-w-0 overflow-auto overscroll-contain rounded-lg border border-border/60 bg-background py-1 font-mono text-2xs leading-5 whitespace-pre"
        onMouseUp={(event) => {
          // Both endpoints must live in the patch: a selection that started or ended outside
          // would quote the panel's chrome or the conversation as if it were diff text.
          const current = window.getSelection();
          const inside =
            current !== null &&
            current.anchorNode !== null &&
            current.focusNode !== null &&
            event.currentTarget.contains(current.anchorNode) &&
            event.currentTarget.contains(current.focusNode);
          const text = inside ? current.toString() : "";
          setSelection(text.trim().length > 0 ? text : null);
        }}
      >
        <code className="block w-max min-w-full">
          {shown.map((line, index) => (
            <span
              // oxlint-disable-next-line react/no-array-index-key -- a patch's lines never move, and equal lines are common
              key={index}
              className={cn("block min-h-5 px-2.5", patchLineClassName(line))}
            >
              {line}
            </span>
          ))}
        </code>
      </pre>
      {hidden === 0 ? null : (
        <span className="mt-1.5 block text-xs">
          <InlineButton tone="muted" onClick={() => setShowAll(true)}>
            {gt`${plural(
              { count: hidden },
              {
                one: part`Show ${{ count: hidden }} more line`,
                other: part`Show ${{ count: hidden }} more lines`,
              },
            )}`}
          </InlineButton>
        </span>
      )}
    </div>
  );
}

function FileRow({
  task,
  change,
  environmentId,
  workspaceRoot,
  open,
  onOpenChange,
  onFeedback,
}: {
  readonly task: BotTask;
  readonly change: BotFileChange;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onFeedback: (fileName: string, selectedLines?: string) => void;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const name = workspaceRelativeFilePath(change.fileName, workspaceRoot) ?? change.fileName;
  return (
    <li className={cn("min-w-0 starting:translate-y-2", arriveClassName)}>
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <div className="group/file flex min-w-0 items-center rounded-lg pe-1 transition-colors hover:bg-foreground/5 motion-reduce:transition-none">
          <CollapsibleTrigger className="group/trigger flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-start text-xs text-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none group-data-panel-open/trigger:rotate-90"
            />
            <PierreEntryIcon pathValue={name} kind="file" theme={resolvedTheme} />
            <MiddleTruncate value={name} className="flex-1" />
            <ChangeCounts {...change} className="text-2xs" />
          </CollapsibleTrigger>
          <span className="opacity-0 transition-opacity group-focus-within/file:opacity-100 group-hover/file:opacity-100 motion-reduce:transition-none pointer-coarse:opacity-100">
            <Button
              variant="ghost-muted"
              size="icon-xs"
              onClick={() => onFeedback(change.fileName)}
              aria-label={gt`Draft feedback about ${{ file: name }}`}
            >
              <MessageSquarePlusIcon aria-hidden />
            </Button>
          </span>
        </div>
        <CollapsiblePanel>
          <div className="min-w-0 px-2 pt-1 pb-3">
            <FilePatch
              task={task}
              item={change.item}
              environmentId={environmentId}
              onQuote={(selectedLines) => onFeedback(change.fileName, selectedLines)}
            />
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}

/** What the work did to the project, file by file. */
export function BotWorkChanges({
  task,
  changes,
  environmentId,
  workspaceRoot,
  onFeedback,
}: {
  readonly task: BotTask;
  readonly changes: BotFileChanges;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly onFeedback: (fileName: string, selectedLines?: string) => void;
}) {
  const [openFile, setOpenFile] = useState<string | null>(null);
  const label = useChangedFilesLabel(changes.files.length);
  if (!changes.loaded && task.threadId !== null) {
    return (
      <BotWorkEmpty icon={<Spinner size="sm" />}>
        <T>Execution detail has not loaded yet.</T>
      </BotWorkEmpty>
    );
  }
  if (changes.files.length === 0) {
    return (
      <BotWorkEmpty icon={<FileDiffIcon aria-hidden />}>
        {changes.helped ? (
          <T>The bot changed no files itself. What its helpers changed is on their own pages.</T>
        ) : (
          <T>No file changes recorded for this work.</T>
        )}
      </BotWorkEmpty>
    );
  }
  const total = changes.additions + changes.deletions;
  return (
    <div className="flex min-w-0 flex-col gap-3 px-2 py-4">
      <div className="flex min-w-0 flex-col gap-2 px-2">
        <div className="flex min-w-0 items-baseline justify-between gap-2">
          <h3 className="truncate text-sm font-medium text-foreground">{label}</h3>
          <ChangeCounts {...changes} className="text-xs" />
        </div>
        {total === 0 ? null : (
          <span aria-hidden className="flex h-1 gap-0.5 overflow-hidden rounded-full">
            <span
              className="origin-left rounded-full bg-diff-addition transition-[scale] duration-600 ease-drawer motion-reduce:transition-none starting:scale-x-0"
              style={{ width: `${(changes.additions / total) * 100}%` }}
            />
            <span
              className="origin-right rounded-full bg-diff-deletion transition-[scale] duration-600 ease-drawer motion-reduce:transition-none starting:scale-x-0"
              style={{ width: `${(changes.deletions / total) * 100}%` }}
            />
          </span>
        )}
      </div>
      <ul className="flex min-w-0 flex-col gap-0.5">
        {changes.files.map((change) => (
          <FileRow
            key={change.fileName}
            task={task}
            change={change}
            environmentId={environmentId}
            workspaceRoot={workspaceRoot}
            open={openFile === change.fileName}
            onOpenChange={(open) => setOpenFile(open ? change.fileName : null)}
            onFeedback={onFeedback}
          />
        ))}
      </ul>
    </div>
  );
}
