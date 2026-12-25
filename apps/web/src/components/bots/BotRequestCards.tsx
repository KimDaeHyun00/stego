import { useAtomValue } from "@effect/atom-react";
import type { ThreadStructure } from "@stego-dev/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@stego-dev/contracts";
import type { BotTask, ScopedThreadRef } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { use, useRef, type ReactNode } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { cn } from "~/lib/utils";
import type { PendingApproval } from "~/session-logic";
import { useQuietThreadProjection } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { DotMatrix } from "../DotMatrix";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { BotQuestionAttachments } from "./BotAttachments";
import { taskRuns } from "./BotConversation.logic";
import { BotFilesContext } from "./BotFiles";
import { arriveClassName } from "./BotMessage";

/** Engines file web and app tools under "command" too, so only the tool's own step tells the act. */
function RequestTitle({
  approval: { requestId, requestKind },
  botName,
  turnItems,
}: {
  readonly approval: PendingApproval;
  readonly botName: string;
  readonly turnItems: ThreadStructure["turnItems"];
}) {
  const gt = useGT();
  const nativeId = turnItems.find(
    (item) => item.type === "approval_request" && item.requestId === requestId,
  )?.nativeItemRef?.nativeId;
  const tool =
    nativeId == null
      ? undefined
      : turnItems.find(
          (item) => item.type !== "approval_request" && item.nativeItemRef?.nativeId === nativeId,
        )?.type;
  if (requestKind === "file-change") return gt`${{ bot: botName }} wants to change files`;
  if (requestKind === "command" && tool === "command_execution") {
    return gt`${{ bot: botName }} wants to run a command`;
  }
  if (requestKind === "file-read" && tool !== undefined && tool !== "web_search") {
    return gt`${{ bot: botName }} wants to read a file`;
  }
  return gt`${{ bot: botName }} needs your permission`;
}

/** Permission prompts and questions the running turn is blocked on, answered in the conversation. */
export function BotRequestCards({
  threadRef,
  botName,
  taskId,
  framed = true,
  fallback,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly botName: string;
  /** Null takes every request in the thread, for a thread that is not a queue of tasks. */
  readonly taskId: BotTask["id"] | null;
  /** False inside a card that already draws the frame. */
  readonly framed?: boolean;
  /** Shown while the thread waits for something this list cannot show. */
  readonly fallback?: ReactNode;
}) {
  const gt = useGT();
  const files = use(BotFilesContext);
  const { environmentId, threadId } = threadRef;
  // The quiet projection: permission prompts are structural, and streaming text would only
  // re-render this small card for nothing.
  const structure = useQuietThreadProjection(threadRef);
  // One bot thread hosts a serial queue of tasks; a request card belongs only to the run of the
  // task it was raised in. Nodes answer directly, paged turn items are the fallback.
  const projection = structure?.projection;
  const runIds = new Set(
    (taskId === null ? [] : taskRuns(projection?.runs ?? [], taskId))
      .filter(
        (run) =>
          run.status === "starting" ||
          run.status === "running" ||
          run.status === "waiting" ||
          run.status === "preparing",
      )
      .map((run) => run.id),
  );
  const serverProjection = projection
    ? {
        ...projection,
        runtimeRequests: projection.runtimeRequests.filter((request) => {
          if (request.status !== "pending" || request.responseCapability.type !== "live")
            return false;
          if (taskId === null) return true;
          const runId =
            projection.nodes.find((node) => node.id === request.nodeId)?.runId ??
            projection.turnItems.findLast(
              (item) =>
                (item.type === "user_input_request" || item.type === "approval_request") &&
                item.requestId === request.id,
            )?.runId;
          return runId != null && runIds.has(runId);
        }),
      }
    : null;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supportsQuestionAttachments = serverConfig != null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const setComposerDraftPrompt = useComposerDraftStore((state) => state.setPrompt);
  const promptRef = useRef("");
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const requests = usePendingThreadRequests({
    environmentId,
    activeThreadId: threadId,
    serverProjection,
    supportsQuestionAttachments,
    composerDraftTarget: threadRef,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError: (_id, error) => {
      if (error) toastManager.add({ type: "error", title: error });
    },
  });
  const { activePendingUserInput: pending, activePendingIsResponding: busy } = requests;
  const {
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    activePendingProgress: progress,
    activePendingResolvedAnswers,
  } = usePendingUserInputDraft({
    environmentId,
    activeThreadId: threadId,
    activePendingUserInput: pending,
    supportsQuestionAttachments,
  });
  const question = progress?.activeQuestion;
  const asking = pending !== null && question !== undefined && progress !== null;

  if (requests.pendingApprovals.length === 0 && !asking) return fallback;
  return (
    <>
      {requests.pendingApprovals.map((approval) => (
        <section
          key={approval.requestId}
          className={cn(
            "w-full min-w-0 starting:translate-y-2",
            framed
              ? "max-w-2xl glass-panel rounded-xl px-3.5 py-3"
              : "border-t border-border/60 pt-2.5",
            arriveClassName,
          )}
        >
          <p className="flex items-center gap-2 text-xs font-medium text-foreground">
            <DotMatrix mark="approve" />
            <span className="min-w-0 wrap-anywhere">
              <RequestTitle
                approval={approval}
                botName={botName}
                turnItems={projection?.turnItems ?? []}
              />
            </span>
          </p>
          {approval.detail === undefined ? null : (
            <p className="mt-2 max-h-48 overflow-y-auto rounded-lg bg-foreground/4 px-2.5 py-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-foreground/90">
              {approval.detail}
            </p>
          )}
          {approval.reason === undefined ? null : (
            <p className="mt-1.5 text-xs text-muted-foreground">{approval.reason}</p>
          )}
          <div className="mt-2.5 flex items-center justify-end gap-2">
            <ComposerPendingApprovalActions
              requestId={approval.requestId}
              isResponding={requests.respondingRequestIds.includes(approval.requestId)}
              canRespond={canOperate && approval.responseCapability === "live"}
              options={approval.options}
              onRespondToApproval={requests.onRespondToApproval}
            />
          </div>
        </section>
      ))}
      {pending && question && progress ? (
        <form
          className={cn(
            "flex w-full min-w-0 flex-col gap-2 starting:translate-y-2",
            framed ? "max-w-2xl glass-panel rounded-xl p-3" : "border-t border-border/60 pt-2.5",
            arriveClassName,
          )}
          onSubmit={(event) => {
            event.preventDefault();
            if (canOperate && !busy) requests.onAdvanceActivePendingUserInput();
          }}
        >
          <ComposerPendingUserInputPanel
            pendingUserInputs={requests.pendingUserInputs}
            cwd={files?.cwd}
            threadRef={files?.threadRef}
            disabled={
              !canOperate ||
              busy ||
              Boolean(progress.customAnswer.trim()) ||
              (activePendingDraftAnswers[question.id]?.attachmentCount ?? 0) > 0 ||
              Boolean(activePendingDraftAnswers[question.id]?.attachmentsBlocked)
            }
            respondingRequestIds={busy ? [pending.requestId] : []}
            answers={activePendingDraftAnswers}
            questionIndex={activePendingQuestionIndex}
            onToggleOption={requests.onSelectActivePendingUserInputOption}
            onAdvance={requests.onAdvanceActivePendingUserInputStable}
            onDismiss={requests.onDismissUserInput}
          />
          {question.allowCustomAnswer !== false ? (
            <Textarea
              rows={2}
              aria-label={gt`Type your answer`}
              placeholder={gt`Type your answer`}
              disabled={!canOperate || busy}
              value={progress.customAnswer}
              onChange={(event) =>
                requests.onChangeActivePendingUserInputCustomAnswer(question.id, event.target.value)
              }
            />
          ) : null}
          {supportsQuestionAttachments && question.allowCustomAnswer !== false ? (
            <BotQuestionAttachments
              key={JSON.stringify([pending.requestId, question.id])}
              threadRef={threadRef}
              requestId={pending.requestId}
              questionId={question.id}
              questionIds={pending.questions.map((q) => q.id)}
              maxFileBytes={
                serverConfig?.environment.capabilities.fileAttachments?.maxUploadBytes ?? null
              }
              disabled={!canOperate || busy}
            />
          ) : null}
          <ComposerPrimaryActions
            compact
            canOperateThread={canOperate}
            pendingAction={{
              questionIndex: activePendingQuestionIndex,
              isLastQuestion: progress.isLastQuestion,
              canAdvance: progress.canAdvance,
              isResponding: busy,
              isComplete: Boolean(activePendingResolvedAnswers),
            }}
            onPreviousPendingQuestion={requests.onPreviousActivePendingUserInputQuestion}
            isRunning={false}
            canInterrupt={false}
            isSendBusy={busy}
            sendDisabledReason={null}
            isEnvironmentUnavailable={false}
            isPreparingWorktree={false}
            hasSendableContent={progress.canAdvance}
          />
        </form>
      ) : null}
    </>
  );
}
