import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { BotTask, EnvironmentId } from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, FileDiffIcon } from "lucide-react";
import type { ReactNode } from "react";

import { DotMatrix } from "../DotMatrix";
import { isLiveTask, taskDurationMs, taskTitle } from "./BotConversation.logic";
import { useBotFailureText } from "./BotFailure";
import { BotLiveActivity, useBotLiveTurn } from "./BotLiveTurn";
import { FoldingText, MessageTime } from "./BotMessage";
import { BotOutcomeMark, useBotOutcome } from "./BotOutcome";
import { BotPlanText } from "./BotPlanCard";
import { ReceiptDetail, useBotReportNote } from "./BotTurnReceipt";
import { ChangeCounts, useChangedFilesLabel, type BotFileChanges } from "./BotWorkChanges";

function Section({ title, children }: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function WorkStatus({
  task,
  waitingOnOwner,
  environmentId,
  workspaceRoot,
  onShowActivity,
}: {
  readonly task: BotTask;
  readonly waitingOnOwner: boolean;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly onShowActivity: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const running = isLiveTask(task) && task.status !== "queued";
  const turn = useBotLiveTurn(
    running ? task : null,
    running && task.threadId !== null ? scopeThreadRef(environmentId, task.threadId) : null,
    workspaceRoot,
  );
  const outcome = useBotOutcome(task, waitingOnOwner);
  if (running) {
    return (
      <BotLiveActivity
        live={turn}
        planning={task.status === "planning"}
        startedAt={task.startedAt}
        environmentId={environmentId}
        onOpen={onShowActivity}
      />
    );
  }
  if (outcome === null) {
    const planReady = task.status === "awaiting_approval";
    const reviewing = task.status === "reviewing";
    return (
      <>
        <DotMatrix mark={planReady ? "approve" : reviewing ? "scanning" : "queued"} />
        <span className={planReady ? "text-warning-foreground" : "text-secondary-label"}>
          {planReady
            ? gt`Plan ready for approval`
            : reviewing
              ? gt`Being checked by a fresh reviewer.`
              : gt({ context: "bot task status" })`Queued`}
        </span>
      </>
    );
  }
  const durationMs = taskDurationMs(task);
  return (
    <>
      <BotOutcomeMark tone={outcome.tone} />
      <span className="text-foreground">{outcome.label}</span>
      {durationMs === null ? null : (
        <span className="text-muted-foreground tabular-nums">
          {formatDuration(durationMs, messages)}
        </span>
      )}
    </>
  );
}

/** One piece of work at a glance: what was asked, where it stands, and what came of it. */
export function BotWorkSummary({
  task,
  allTasks,
  changes,
  environmentId,
  workspaceRoot,
  waitingOnOwner,
  onShowChanges,
  onShowActivity,
  children,
}: {
  readonly task: BotTask;
  readonly allTasks: ReadonlyArray<BotTask>;
  readonly changes: BotFileChanges;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly waitingOnOwner: boolean;
  readonly onShowChanges: () => void;
  readonly onShowActivity: () => void;
  readonly children?: ReactNode;
}) {
  const changedFiles = useChangedFilesLabel(changes.files.length);
  const failure = useBotFailureText(task);
  const note = useBotReportNote(task);
  const report = task.outcomeDetail;
  return (
    <div className="flex min-w-0 flex-col gap-5 px-4 py-4">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-h-5 min-w-0 items-center gap-2 text-xs">
          <WorkStatus
            task={task}
            waitingOnOwner={waitingOnOwner}
            environmentId={environmentId}
            workspaceRoot={workspaceRoot}
            onShowActivity={onShowActivity}
          />
          <MessageTime
            at={task.completedAt ?? task.startedAt ?? task.createdAt}
            className="ms-auto"
          />
        </div>
        <div className="text-sm leading-relaxed text-foreground">
          <FoldingText text={taskTitle(task, allTasks)} />
        </div>
      </div>
      {failure === null ? null : (
        <p className="glass-panel rounded-xl px-3 py-2.5 text-xs leading-5 wrap-anywhere text-foreground">
          {failure}
        </p>
      )}
      {changes.files.length === 0 ? null : (
        <button
          type="button"
          onClick={onShowChanges}
          className="group/changes flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 glass-panel rounded-xl px-3 text-start text-xs outline-hidden transition-colors hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
        >
          <FileDiffIcon aria-hidden className="size-4 shrink-0 text-icon-muted" />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {changedFiles}
          </span>
          <ChangeCounts additions={changes.additions} deletions={changes.deletions} />
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/changes:translate-x-0.5 motion-reduce:transition-none"
          />
        </button>
      )}
      {task.plan === null ? null : (
        <Section title={<T context="work panel">Plan</T>}>
          <BotPlanText plan={task.plan} />
        </Section>
      )}
      {report === null && note === null ? null : (
        <Section title={<T>Report</T>}>
          {note === null ? null : <p className="text-xs leading-5 text-muted-foreground">{note}</p>}
          {report === null ? null : (
            <>
              <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
                {report.summary}
              </p>
              {report.verification === null && report.remainingRisks == null ? null : (
                <dl className="flex min-w-0 flex-col gap-3 text-xs">
                  {report.verification === null ? null : (
                    <ReceiptDetail title={<T>Verification</T>}>{report.verification}</ReceiptDetail>
                  )}
                  {report.remainingRisks == null ? null : (
                    <ReceiptDetail title={<T>Remaining risks</T>}>
                      {report.remainingRisks}
                    </ReceiptDetail>
                  )}
                </dl>
              )}
            </>
          )}
        </Section>
      )}
      {children}
    </div>
  );
}
