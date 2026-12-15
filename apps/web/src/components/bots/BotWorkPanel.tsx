import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { BotTask, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { XIcon, FileDiffIcon, MessageSquarePlusIcon } from "lucide-react";

import { useBotComposerDraft } from "~/state/bots";
import { useQuietThreadProjection } from "~/state/entities";
import { Button } from "../ui/button";

/**
 * The work panel is where execution detail lives: the plan says task detail, changed files and
 * diagnostics belong here rather than in the conversation. It reads the task's own execution
 * thread — correlated through the deterministic bot-task message ids — so a serial thread shared
 * by many tasks still attributes every file change to the task whose run produced it.
 */
export function BotWorkPanel({
  task,
  environmentId,
  onClose,
}: {
  readonly task: BotTask;
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const gt = useGT();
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
  const threadRef = task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId);
  const structure = useQuietThreadProjection(threadRef);
  const [composerDraft, setComposerDraft] = useBotComposerDraft(`${environmentId}
${task.botId}`);

  // The plan's rule: feedback on a chosen change lands in the bot's composer as a draft and is
  // never sent automatically. The panel closes because the composer is where the sentence gets
  // finished — on narrow layouts the sheet would cover it.
  const startFeedback = (fileName: string) => {
    const starter = `Regarding ${fileName}: `;
    const base = composerDraft.trimEnd();
    setComposerDraft(
      base === ""
        ? starter
        : `${base}
${starter}`,
    );
    onClose();
    requestAnimationFrame(() => {
      document.getElementById("bot-composer-input")?.focus();
    });
  };

  const fileChanges = (() => {
    if (structure === null) return [];
    const prefix = `bot-task-message:${task.id}`;
    const runIds = new Set(
      structure.projection.runs
        .filter((run) => run.userMessageId.startsWith(prefix))
        .map((run) => run.id),
    );
    if (runIds.size === 0) return [];
    const byFile = new Map<string, { additions: number; deletions: number }>();
    for (const item of structure.projection.turnItems) {
      if (item.type !== "file_change" || item.runId === null || !runIds.has(item.runId)) continue;
      const existing = byFile.get(item.fileName) ?? { additions: 0, deletions: 0 };
      existing.additions += item.additions ?? 0;
      existing.deletions += item.deletions ?? 0;
      byFile.set(item.fileName, existing);
    }
    return [...byFile.entries()].map(([fileName, counts]) => ({ fileName, ...counts }));
  })();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5">
        <FileDiffIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
          <T>Work detail</T>
        </h2>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={gt`Close work panel`}>
          <XIcon className="size-4" aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <p className="text-xs text-muted-foreground">
          {gt`Status`}: {statusText}
          {task.kind === "chat" ? ` · ${gt({ context: "bot composer mode" })`Chat`}` : ""}
        </p>
        <p className="mt-2 line-clamp-3 text-sm whitespace-pre-wrap text-foreground/90">
          {task.prompt}
        </p>

        <h3 className="mt-4 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          <T>Changed files</T>
        </h3>
        {structure === null ? (
          <p className="mt-2 text-xs text-muted-foreground">
            <T>Execution detail has not loaded yet.</T>
          </p>
        ) : fileChanges.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            <T>No file changes recorded for this work.</T>
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1">
            {fileChanges.map((change) => (
              <li key={change.fileName} className="flex items-baseline gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate font-mono text-foreground/85">
                  {change.fileName}
                </span>
                {change.additions > 0 ? (
                  <span className="shrink-0 text-diff-addition">+{change.additions}</span>
                ) : null}
                {change.deletions > 0 ? (
                  <span className="shrink-0 text-diff-deletion">-{change.deletions}</span>
                ) : null}
                <button
                  type="button"
                  onClick={() => startFeedback(change.fileName)}
                  aria-label={gt`Draft feedback about ${{ file: change.fileName }}`}
                  className="shrink-0 cursor-pointer rounded-sm p-0.5 text-muted-foreground/60 transition-colors motion-reduce:transition-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
                >
                  <MessageSquarePlusIcon className="size-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}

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

        {task.plan !== null ? (
          <>
            <h3 className="mt-4 text-xs font-medium tracking-wide text-muted-foreground uppercase">
              <T context="work panel">Plan</T>
            </h3>
            <p className="mt-2 text-xs whitespace-pre-wrap text-foreground/80">{task.plan}</p>
          </>
        ) : null}
      </div>
    </div>
  );
}
