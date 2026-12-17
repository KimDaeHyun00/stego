import { AuthOrchestrationOperateScope } from "@stego-dev/contracts";
import type { Bot, BotTask, EnvironmentId, ScopedThreadRef } from "@stego-dev/contracts";
import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { useGT } from "gt-react";
import {
  PaperclipIcon,
  ClipboardListIcon,
  PanelRightIcon,
  CornerDownRightIcon,
  InboxIcon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import { useAtomValue } from "@effect/atom-react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { serverEnvironment } from "~/state/server";
import { BotQuestionAttachments } from "./BotAttachments";
import { observeResize } from "~/lib/observeResize";
import { pendingBotRequests } from "~/state/bots";
import {
  useAssistantMessageText,
  useQuietThreadProjection,
  useTimelineVisibleTurnItems,
} from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { cn } from "~/lib/utils";
import { useClientSettings } from "~/hooks/useSettings";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import ChatMarkdown from "../ChatMarkdown";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

function RuntimeRequestCards({
  threadRef,
  taskId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly taskId: BotTask["id"];
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  // The quiet projection: permission prompts are structural, and streaming text would only
  // re-render this small card for nothing.
  const structure = useQuietThreadProjection(threadRef);
  // One bot thread hosts a serial queue of tasks; a request card belongs only to the run of the
  // task it was raised in. Nodes answer directly, paged turn items are the fallback.
  const projection = structure?.projection;
  const memberOfTask = taskRunMembership(taskId);
  const runIds = new Set(
    projection?.runs
      .filter(
        (run) =>
          memberOfTask(run.userMessageId) &&
          (run.status === "starting" ||
            run.status === "running" ||
            run.status === "waiting" ||
            run.status === "preparing"),
      )
      .map((run) => run.id),
  );
  const serverProjection = projection
    ? {
        ...projection,
        runtimeRequests: projection.runtimeRequests.filter((request) => {
          if (request.status !== "pending" || request.responseCapability.type !== "live")
            return false;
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

  return (
    <>
      {requests.pendingApprovals.map((approval) => (
        <section
          key={approval.requestId}
          className="self-start rounded-xl border border-warning/35 bg-warning-surface px-3 py-2.5"
        >
          <p className="text-xs font-medium text-warning-foreground">
            {gt`The bot is asking for permission`}
          </p>
          {approval.detail === undefined ? null : (
            <p className="mt-1 text-sm whitespace-pre-wrap text-foreground/90">{approval.detail}</p>
          )}
          {approval.reason === undefined ? null : (
            <p className="mt-1 text-xs text-muted-foreground">{approval.reason}</p>
          )}
          <div className="mt-2 flex items-center justify-end gap-2">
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
          className="flex min-w-0 flex-col gap-2 rounded-xl border border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (canOperate && !busy) requests.onAdvanceActivePendingUserInput();
          }}
        >
          <ComposerPendingUserInputPanel
            pendingUserInputs={requests.pendingUserInputs}
            cwd={undefined}
            threadRef={threadRef}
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

function BubbleAction({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: (event: { readonly currentTarget: HTMLButtonElement }) => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={cn(
        "mt-1.5 shrink-0 cursor-pointer rounded-md p-1 text-muted-foreground/60 outline-hidden",
        "max-sm:min-h-11 max-sm:min-w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        "opacity-0 transition-opacity motion-reduce:transition-none group-hover:opacity-100",
        "pointer-coarse:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        "hover:bg-muted hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function UserBubble({
  text,
  attachments,
  promotion,
  viewWork,
}: {
  readonly text: string;
  readonly attachments?: ReadonlyArray<{ readonly id: string; readonly name: string }> | undefined;
  readonly promotion?: { readonly label: string; readonly onPromote: () => void } | undefined;
  readonly viewWork?:
    | { readonly label: string; readonly onViewWork: (opener: HTMLButtonElement) => void }
    | undefined;
}) {
  if (text.trim().length === 0 && (attachments === undefined || attachments.length === 0))
    return null;
  return (
    <div className="group flex max-w-[85%] items-start gap-1.5 self-end">
      {viewWork !== undefined ? (
        <BubbleAction
          label={viewWork.label}
          onClick={(event) => viewWork.onViewWork(event.currentTarget)}
        >
          <PanelRightIcon className="size-3.5" aria-hidden />
        </BubbleAction>
      ) : null}
      {promotion !== undefined ? (
        <BubbleAction label={promotion.label} onClick={() => promotion.onPromote()}>
          <ClipboardListIcon className="size-3.5" aria-hidden />
        </BubbleAction>
      ) : null}
      <div
        className={cn(
          "min-w-0 rounded-2xl bg-muted px-3.5 py-2",
          "text-sm leading-relaxed whitespace-pre-wrap text-foreground",
        )}
      >
        {text}
        {attachments !== undefined && attachments.length > 0 ? (
          <span className="mt-1 flex flex-wrap gap-1">
            {attachments.map((attachment) => (
              <span
                key={attachment.id}
                className="inline-flex max-w-full items-center gap-1 rounded-md bg-background/60 px-1.5 py-0.5 text-xs text-muted-foreground"
              >
                <PaperclipIcon className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{attachment.name}</span>
              </span>
            ))}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function BotMarkdown({ text, streaming }: { readonly text: string; readonly streaming: boolean }) {
  if (text.trim().length === 0) return null;
  return (
    <div className="max-w-[85%] self-start text-sm leading-relaxed text-foreground/95">
      <ChatMarkdown
        text={text}
        previewMarkdownFences
        cwd={undefined}
        isStreaming={streaming}
        streamingId="bot-reply"
        lineBreaks
      />
    </div>
  );
}

function taskRunMembership(taskId: string) {
  const prefix = `bot-task-message:${taskId}`;
  return (userMessageId: string) =>
    userMessageId === prefix || userMessageId.startsWith(`${prefix}:`);
}

function StreamingChatReply({
  task,
  environmentId,
}: {
  readonly task: BotTask;
  readonly environmentId: EnvironmentId;
}) {
  const threadRef = task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId);
  const structure = useQuietThreadProjection(threadRef);
  const rows = useTimelineVisibleTurnItems(threadRef);
  // One bot thread hosts many tasks; only this task's own runs may stream into its bubble.
  const memberOfTask = taskRunMembership(task.id);
  const runIds = new Set(
    (structure?.projection.runs ?? [])
      .filter((run) => memberOfTask(run.userMessageId))
      .map((run) => run.id),
  );
  const lastAssistant = rows.findLast(
    (row) =>
      row.item.type === "assistant_message" &&
      "text" in row.item &&
      row.item.runId !== null &&
      runIds.has(row.item.runId),
  );
  if (threadRef === null || lastAssistant === undefined) return null;
  return (
    <StreamingChatText
      threadRef={threadRef}
      itemId={lastAssistant.item.id}
      fallbackText={(lastAssistant.item as { readonly text?: string }).text ?? ""}
    />
  );
}

function StreamingChatText({
  threadRef,
  itemId,
  fallbackText,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly itemId: string;
  readonly fallbackText: string;
}) {
  const liveText = useAssistantMessageText(threadRef, itemId as never);
  return <BotMarkdown text={liveText ?? fallbackText} streaming />;
}

function StatusLine({ children }: { readonly children: ReactNode }) {
  return <p className="self-start text-xs text-muted-foreground/80 italic">{children}</p>;
}

const PINNED_THRESHOLD_PX = 80;
// The reader's spot, remembered per bot: null means pinned to the newest message, a number is
// the exact scroll offset they left at. Returning to a bot restores precisely one of the two.
type ConversationScrollMemory = {
  readonly scrollTop: number | null;
  readonly centeredTaskId: string | null;
};
const scrollMemoryByConversation = new Map<string, ConversationScrollMemory>();

/**
 * Who a task line came from when the owner did not type it: a teammate's assignment, or the
 * completion report landing back. The caption links across to that bot's own copy of the work,
 * so the whole delegation chain stays one click wide.
 */
function TaskProvenance({
  task,
  roster,
  allTasks,
  environmentId,
}: {
  readonly task: BotTask;
  readonly roster: ReadonlyArray<Bot>;
  readonly allTasks: ReadonlyArray<BotTask>;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const link = (() => {
    if (task.delegatedByTaskId !== undefined) {
      const source = allTasks.find((candidate) => candidate.id === task.delegatedByTaskId);
      const delegator =
        source === undefined ? undefined : roster.find((bot) => bot.id === source.botId);
      if (source === undefined || delegator === undefined) return null;
      return {
        icon: "assign" as const,
        text: gt({ context: "bot task provenance" })`Assigned by ${{ name: delegator.name }}`,
        ariaLabel: gt`Open ${{ name: delegator.name }}'s work this was assigned from`,
        targetBotId: delegator.id,
        targetTaskId: source.id,
      };
    }
    if (task.reportForTaskId !== undefined) {
      const reported = allTasks.find((candidate) => candidate.id === task.reportForTaskId);
      const worker =
        reported === undefined ? undefined : roster.find((bot) => bot.id === reported.botId);
      if (reported === undefined || worker === undefined) return null;
      return {
        icon: "report" as const,
        text: gt({
          context: "bot task provenance",
        })`Completion report from ${{ name: worker.name }}`,
        ariaLabel: gt`Open ${{ name: worker.name }}'s work this report covers`,
        targetBotId: worker.id,
        targetTaskId: reported.id,
      };
    }
    return null;
  })();
  if (link === null) return null;
  return (
    <button
      type="button"
      aria-label={link.ariaLabel}
      onClick={() =>
        void navigate({
          to: "/bots",
          search: {
            environment: environmentId,
            bot: link.targetBotId,
            task: link.targetTaskId,
          },
        })
      }
      className="flex cursor-pointer items-center gap-1 self-end rounded-sm text-2xs font-medium text-muted-foreground/80 transition-colors motion-reduce:transition-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
    >
      {link.icon === "assign" ? (
        <CornerDownRightIcon className="size-3" aria-hidden />
      ) : (
        <InboxIcon className="size-3" aria-hidden />
      )}
      {link.text}
    </button>
  );
}

export function BotConversation({
  tasks,
  environmentId,
  botId,
  selectedTaskId = null,
  canReply = false,
  onReply,
  renderApprovalCard,
  onPromoteToTask,
  onViewWork,
  roster = [],
  allTasks = [],
}: {
  readonly tasks: ReadonlyArray<BotTask>;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  /** The environment's full roster and task snapshot, for naming who a delegated line came from. */
  readonly roster?: ReadonlyArray<Bot>;
  readonly allTasks?: ReadonlyArray<BotTask>;
  readonly selectedTaskId?: string | null;
  readonly canReply?: boolean;
  readonly onReply?: ((task: BotTask) => void) | undefined;
  readonly renderApprovalCard?: (task: BotTask) => ReactNode;
  readonly onPromoteToTask?: ((task: BotTask) => void) | undefined;
  readonly onViewWork?: ((task: BotTask, opener: HTMLButtonElement) => void) | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  // The reset time is the viewer's local time; naming the zone keeps it unambiguous —
  // same rule the thread timeline's failure rows follow.
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const conversationKey = JSON.stringify([environmentId, botId]);
  const memory = scrollMemoryByConversation.get(conversationKey);
  // Starts pinned: the first mount opens at the newest message, not the top of the backlog.
  const pinnedRef = useRef(memory?.scrollTop === undefined || memory.scrollTop === null);
  const centeredTaskRef = useRef<string | null>(memory?.centeredTaskId ?? null);

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- restores the DOM scroll position remembered outside React on mount
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const remembered = scrollMemoryByConversation.get(conversationKey)?.scrollTop;
    if (remembered === undefined || remembered === null) {
      node.scrollTop = node.scrollHeight;
    } else {
      node.scrollTop = remembered;
    }
  }, [conversationKey]);

  // Streaming updates grow the content; a pinned reader follows, a reading one keeps their place.
  // The viewport itself is observed too: a resizing window re-pins a reader at the end.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- keeps the DOM scroll position in step with streamed content growth
  useEffect(() => {
    const node = scrollRef.current;
    const content = contentRef.current;
    if (!node || !content) return;
    return observeResize([content, node], () => {
      if (pinnedRef.current) node.scrollTop = node.scrollHeight;
    });
  }, []);

  // The URL-selected row centers itself once per selection; coming back from Code with the same
  // task still selected leaves the restored reading position untouched.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- scrolls the DOM row named by the URL into view once per selection
  useEffect(() => {
    if (selectedTaskId === null) return;
    if (centeredTaskRef.current === selectedTaskId) return;
    const node = scrollRef.current;
    if (!node) return;
    const row = node.querySelector(`[data-bot-task-id="${CSS.escape(selectedTaskId)}"]`);
    if (!(row instanceof HTMLElement)) return;
    row.scrollIntoView({ block: "center" });
    centeredTaskRef.current = selectedTaskId;
    const current = scrollMemoryByConversation.get(conversationKey);
    scrollMemoryByConversation.set(conversationKey, {
      scrollTop: current?.scrollTop ?? null,
      centeredTaskId: selectedTaskId,
    });
  }, [selectedTaskId, conversationKey]);

  const unresolvedQuestions = new Set(
    pendingBotRequests(tasks)
      .filter((task) => task.status === "done" && task.outcome === "needs_input")
      .map((task) => task.id),
  );
  const failureClassLabels: Record<string, string> = {
    usage_limit: gt`Usage limit`,
    provider_error: gt`Provider error`,
    transport_error: gt`Connection error`,
    permission_error: gt`Permission error`,
    validation_error: gt`Validation error`,
  };
  return (
    <div
      ref={scrollRef}
      className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto"
      onScroll={(event) => {
        const node = event.currentTarget;
        const pinned = node.scrollHeight - node.scrollTop - node.clientHeight < PINNED_THRESHOLD_PX;
        pinnedRef.current = pinned;
        scrollMemoryByConversation.set(conversationKey, {
          scrollTop: pinned ? null : node.scrollTop,
          centeredTaskId: centeredTaskRef.current,
        });
      }}
    >
      <div
        ref={contentRef}
        className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-5 py-4 sm:px-6"
      >
        {tasks.map((task) => {
          const artifact = (() => {
            switch (task.status) {
              case "queued":
                return null;
              case "planning":
              case "active":
                return (
                  <>
                    {task.kind === "chat" ? (
                      <StreamingChatReply task={task} environmentId={environmentId} />
                    ) : null}
                    {task.threadId !== null ? (
                      <RuntimeRequestCards
                        key={task.threadId}
                        threadRef={scopeThreadRef(environmentId, task.threadId)}
                        taskId={task.id}
                      />
                    ) : null}
                  </>
                );
              case "awaiting_approval":
                return renderApprovalCard?.(task) ?? null;
              case "reviewing":
                // The writer's claims are already in; the verdict is not. Show both honestly:
                // the report stays visible, marked as still unconfirmed.
                return (
                  <>
                    {task.outcomeDetail !== null ? (
                      <BotMarkdown text={task.outcomeDetail.summary} streaming={false} />
                    ) : null}
                    <StatusLine>{gt`Being checked by a fresh reviewer.`}</StatusLine>
                  </>
                );
              case "done":
                if (task.kind === "chat") {
                  return task.replyExcerpt !== null ? (
                    <BotMarkdown text={task.replyExcerpt} streaming={false} />
                  ) : (
                    <StatusLine>{gt`Completed without a report.`}</StatusLine>
                  );
                }
                return (
                  <>
                    {task.outcomeDetail !== null ? (
                      <>
                        <BotMarkdown text={task.outcomeDetail.summary} streaming={false} />
                        {task.outcomeDetail.verification !== null ? (
                          <StatusLine>
                            {gt`Verified: ${{ detail: task.outcomeDetail.verification }}`}
                          </StatusLine>
                        ) : null}
                      </>
                    ) : task.outcome === "malformed_completion" ? (
                      <StatusLine>
                        {gt`Finished, but its completion report was malformed.`}
                      </StatusLine>
                    ) : task.outcome === "completed_unverified" ? (
                      <StatusLine>{gt`Finished without a verification report.`}</StatusLine>
                    ) : (
                      <StatusLine>{gt`Completed without a report.`}</StatusLine>
                    )}
                    {task.outcome === "needs_input" && unresolvedQuestions.has(task.id) ? (
                      <div className="flex items-center gap-2 self-start">
                        <StatusLine>{gt`Waiting for your answer.`}</StatusLine>
                        {canReply && onReply !== undefined ? (
                          <button
                            type="button"
                            onClick={() => onReply(task)}
                            className="cursor-pointer rounded-md border border-border/70 px-2 py-0.5 text-xs font-medium text-foreground transition-colors motion-reduce:transition-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-hidden"
                          >
                            {gt`Reply`}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                );
              case "failed":
                return (
                  <>
                    <StatusLine>
                      {task.outcomeDetail !== null
                        ? task.outcomeDetail.summary
                        : gt`This work failed.`}
                    </StatusLine>
                    {task.failureDetail !== null ? (
                      <>
                        <StatusLine>
                          {failureClassLabels[task.failureDetail.class] ?? gt`Error`}
                          {": "}
                          {task.failureDetail.code === "bot_plan_missing"
                            ? gt`The bot did not return a usable plan. No execution was started.`
                            : task.failureDetail.message}
                        </StatusLine>
                        {task.failureDetail.class === "usage_limit" &&
                        task.failureDetail.resetAt != null ? (
                          <StatusLine>
                            {gt`Retry after ${{
                              resetTime: `${formatUpcomingTimestamp(task.failureDetail.resetAt, timestampFormat, undefined, timeZone)} (${timeZone})`,
                            }}.`}
                          </StatusLine>
                        ) : null}
                      </>
                    ) : null}
                  </>
                );
              case "cancelled":
                return <StatusLine>{gt`Cancelled.`}</StatusLine>;
            }
          })();
          return (
            <div
              key={task.id}
              className={
                selectedTaskId === task.id
                  ? "flex min-w-0 flex-col gap-3 rounded-xl ring-2 ring-stego-cobalt/50"
                  : "flex min-w-0 flex-col gap-3 rounded-xl"
              }
              data-bot-task-id={task.id}
            >
              <TaskProvenance
                task={task}
                roster={roster}
                allTasks={allTasks}
                environmentId={environmentId}
              />
              <UserBubble
                text={task.prompt}
                attachments={task.attachments}
                viewWork={
                  task.kind === "task" && onViewWork !== undefined
                    ? {
                        label: gt`View work detail`,
                        onViewWork: (opener) => onViewWork(task, opener),
                      }
                    : undefined
                }
                promotion={
                  task.kind === "chat" && onPromoteToTask !== undefined
                    ? {
                        label: gt`Send this as work`,
                        onPromote: () => onPromoteToTask(task),
                      }
                    : undefined
                }
              />
              {artifact}
            </div>
          );
        })}
      </div>
    </div>
  );
}
