import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@stego-dev/client-runtime/state/runtime";
import {
  BOT_PLAN_MAX_LENGTH,
  DEFAULT_BOT_PURPOSE,
  type Bot,
  type BotTask,
  type CompletionOutcome,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleStopIcon,
  CircleXIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  SendIcon,
} from "lucide-react";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";

import { BotConversation } from "./BotConversation";
import { BotWorkPanel } from "./BotWorkPanel";
import { RightPanelSheet } from "../RightPanelSheet";
import { usePanelAnimationSettings } from "~/panelAnimations";

import { cn } from "~/lib/utils";
import { groupBotTasks, useBotComposerDraft, useBotComposerKind } from "~/state/bots";
import { useProjects, useQuietThreadProjection, useThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { getCustomModelOptionsByInstance } from "~/modelSelection";
import { createModelSelection } from "@stego-dev/shared/model";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { toastManager } from "../ui/toast";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { BotAvatar } from "./BotAvatar";

function reportBotActionFailure(result: AtomCommandResult<unknown, unknown>, fallback: string) {
  if (isAtomCommandInterrupted(result)) return;
  if (result._tag !== "Failure") return;
  const failure = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title: failure instanceof Error ? failure.message : fallback,
  });
}

function QueuedTaskRow({
  task,
  onCancel,
  cancelling,
}: {
  readonly task: BotTask;
  readonly onCancel: (task: BotTask) => void;
  readonly cancelling: boolean;
}) {
  const gt = useGT();
  return (
    <li className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-sm text-foreground/90">{task.prompt}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={gt`Cancel queued task`}
        disabled={cancelling}
        onClick={() => onCancel(task)}
      >
        <CircleXIcon className="size-3.5" />
      </Button>
    </li>
  );
}

function ActiveTaskRow({
  task,
  onInterrupt,
  interrupting,
}: {
  readonly task: BotTask;
  readonly onInterrupt: (task: BotTask) => void;
  readonly interrupting: boolean;
}) {
  const gt = useGT();
  return (
    <div className="flex items-center gap-2 rounded-lg border border-stego-cobalt/30 bg-stego-cobalt/5 px-3 py-2">
      <Spinner size="sm" tone="muted" />
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">
        {task.status === "planning"
          ? gt`Planning ${{ prompt: task.prompt }}`
          : gt`Working on ${{ prompt: task.prompt }}`}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={gt`Stop this work`}
        disabled={interrupting || task.threadId === null}
        onClick={() => onInterrupt(task)}
      >
        <CircleStopIcon className="size-3.5" />
      </Button>
    </div>
  );
}

function AwaitingApprovalTaskRow({
  task,
  approving,
  rejecting,
  onApprove,
  onReject,
}: {
  readonly task: BotTask;
  readonly approving: boolean;
  readonly rejecting: boolean;
  readonly onApprove: (task: BotTask, editedPlan: string | undefined) => void;
  readonly onReject: (task: BotTask) => void;
}) {
  const gt = useGT();
  const plan = task.plan ?? "";
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editedPlan, setEditedPlan] = useState(plan);
  const busy = approving || rejecting;
  const trimmedEdit = editedPlan.trim();
  const planChanged = trimmedEdit !== plan;

  return (
    <section className="rounded-xl border border-warning/35 bg-warning-surface px-3 py-2.5">
      <Collapsible open={expanded} onOpenChange={setExpanded}>
        <div className="flex items-center gap-2">
          <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {expanded ? (
              <ChevronDownIcon className="size-3.5 shrink-0 text-warning-foreground" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0 text-warning-foreground" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-foreground">
                <T>Plan ready for approval</T>
              </span>
              <span className="block truncate text-xs text-muted-foreground">{task.prompt}</span>
            </span>
          </CollapsibleTrigger>
        </div>
        <CollapsiblePanel animate={false}>
          {editing ? (
            <Textarea
              value={editedPlan}
              onChange={(event) => setEditedPlan(event.target.value)}
              aria-label={gt`Edit plan`}
              rows={10}
              maxLength={BOT_PLAN_MAX_LENGTH}
              className="mt-2"
            />
          ) : (
            <p className="mt-2 max-h-56 overflow-y-auto rounded-md bg-background/55 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
              {plan}
            </p>
          )}
        </CollapsiblePanel>
      </Collapsible>
      {!expanded && plan.length > 0 ? (
        <p className="mt-1.5 line-clamp-2 text-xs whitespace-pre-wrap text-muted-foreground">
          {plan}
        </p>
      ) : null}
      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
        {editing ? (
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => {
              setEditing(false);
              setEditedPlan(plan);
            }}
          >
            <T>Discard edits</T>
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="xs"
            disabled={busy || plan.length === 0}
            onClick={() => {
              setExpanded(true);
              setEditing(true);
            }}
          >
            <T>Edit plan</T>
          </Button>
        )}
        <Button
          variant="destructive-outline"
          size="xs"
          disabled={busy}
          onClick={() => onReject(task)}
        >
          {rejecting ? <Spinner size="sm" /> : null}
          <T>Reject</T>
        </Button>
        <Button
          size="xs"
          disabled={busy || plan.length === 0 || (editing && trimmedEdit.length === 0)}
          onClick={() => onApprove(task, editing && planChanged ? trimmedEdit : undefined)}
        >
          {approving ? <Spinner size="sm" /> : null}
          <T>Approve plan</T>
        </Button>
      </div>
    </section>
  );
}

function outcomeBadgeVariant(outcome: CompletionOutcome) {
  switch (outcome) {
    case "verified":
      return "success" as const;
    case "completed_unverified":
      return "warning" as const;
    case "failed":
    case "malformed_completion":
      return "error" as const;
    case "cancelled":
      return "secondary" as const;
    case "needs_input":
      return "info" as const;
  }
}

function FinishedTaskRow({ task }: { readonly task: BotTask }) {
  const gt = useGT();
  const [receiptExpanded, setReceiptExpanded] = useState(false);
  const statusLabel =
    task.status === "done"
      ? gt({ context: "bot task status" })`Done`
      : task.status === "failed"
        ? gt({ context: "bot task status" })`Failed`
        : gt({ context: "bot task status" })`Cancelled`;
  const outcomeLabel =
    task.outcome === null
      ? null
      : task.outcome === "verified"
        ? gt({ context: "bot task outcome" })`Verified`
        : task.outcome === "completed_unverified"
          ? gt({ context: "bot task outcome" })`Unverified`
          : task.outcome === "failed"
            ? gt({ context: "bot task outcome" })`Failed`
            : task.outcome === "cancelled"
              ? gt({ context: "bot task outcome" })`Cancelled`
              : task.outcome === "needs_input"
                ? gt({ context: "bot task outcome" })`Needs input`
                : gt({ context: "bot task outcome" })`Malformed receipt`;
  const receipt = task.outcomeDetail;
  const receiptSummary =
    receipt?.summary ??
    (task.outcome === "completed_unverified"
      ? gt`Completed without a receipt.`
      : task.outcome === "malformed_completion"
        ? gt`The completion receipt was malformed.`
        : null);
  const promptAndSummary = (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm text-muted-foreground">{task.prompt}</span>
      {receiptSummary !== null ? (
        <span className="block truncate text-xs text-muted-foreground/75">{receiptSummary}</span>
      ) : null}
    </span>
  );
  return (
    <li className="px-3 py-1.5">
      <Collapsible open={receiptExpanded} onOpenChange={setReceiptExpanded}>
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              task.status === "done" && "bg-stego-fringe-mint",
              task.status === "failed" && "bg-destructive",
              task.status === "cancelled" && "bg-muted-foreground/40",
            )}
          />
          {receipt !== null ? (
            <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              {receiptExpanded ? (
                <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground/70" />
              ) : (
                <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground/70" />
              )}
              {promptAndSummary}
            </CollapsibleTrigger>
          ) : (
            promptAndSummary
          )}
          {outcomeLabel !== null && task.outcome !== null ? (
            <Badge size="sm" variant={outcomeBadgeVariant(task.outcome)}>
              {outcomeLabel}
            </Badge>
          ) : null}
          <span className="shrink-0 text-2xs text-muted-foreground/80">{statusLabel}</span>
        </div>
        {receipt !== null ? (
          <CollapsiblePanel animate={false}>
            <div className="mt-2 ms-6 flex flex-col gap-2 rounded-md bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
              <p className="whitespace-pre-wrap text-foreground/85">{receipt.summary}</p>
              {receipt.verification !== null ? (
                <p className="whitespace-pre-wrap">
                  <span className="font-medium text-foreground/85">
                    <T>Verification</T>
                  </span>{" "}
                  {receipt.verification}
                </p>
              ) : null}
              {receipt.remainingRisks !== null ? (
                <p className="whitespace-pre-wrap">
                  <span className="font-medium text-foreground/85">
                    <T>Remaining risks</T>
                  </span>{" "}
                  {receipt.remainingRisks}
                </p>
              ) : null}
            </div>
          </CollapsiblePanel>
        ) : null}
      </Collapsible>
    </li>
  );
}

/**
 * The chat metaphor: the composer is the only way to hand work over, what waits for the bot is a
 * FIFO strip right above it, and what the bot already finished collapses into history.
 */
export function BotDetailView({
  bot,
  environmentId,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const [draft, setDraft] = useBotComposerDraft(`${environmentId}
${bot.id}`);
  const [composerKind, setComposerKind] = useBotComposerKind(`${environmentId}
${bot.id}`);
  const [sending, setSending] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [interruptingId, setInterruptingId] = useState<string | null>(null);
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const enqueueTask = useAtomCommand(serverEnvironment.enqueueBotTask, {
    label: "bot task enqueue",
    reportFailure: false,
  });
  const cancelTask = useAtomCommand(serverEnvironment.cancelBotTask, {
    label: "bot task cancel",
    reportFailure: false,
  });
  const approveTask = useAtomCommand(serverEnvironment.approveBotTask, {
    label: "bot task approve",
    reportFailure: false,
  });
  const rejectTask = useAtomCommand(serverEnvironment.rejectBotTask, {
    label: "bot task reject",
    reportFailure: false,
  });
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot update",
    reportFailure: false,
  });
  const canOperate = useAtomValue(serverEnvironment.enqueueBotTask.permissionAtom(environmentId));
  const workspaceProject = useProjects().find(
    (project) => project.environmentId === environmentId && project.id === bot.projectId,
  );
  const modelSettings = useEnvironmentSettings(environmentId);
  const modelProvidersValue = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const modelProviders = modelProvidersValue ?? EMPTY_SERVER_PROVIDERS;
  // Undefined means the providers frame has not arrived yet — an empty list only means "no
  // models" once the server has actually answered, otherwise the banner flashes on every load.
  const providersLoaded = modelProvidersValue !== undefined;
  const instanceEntries = providerInstanceEntriesFor(modelProviders, modelSettings, bot.projectId);
  const noModelsConnected = providersLoaded && instanceEntries.length === 0;
  const activeInstanceId = bot.modelSelection?.instanceId ?? instanceEntries[0]?.instanceId ?? null;
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    modelSettings,
    modelProviders,
    activeInstanceId,
    bot.modelSelection?.model ?? null,
  );

  const setModel = async (selection: typeof bot.modelSelection) => {
    const result = await updateBot({
      environmentId,
      input: { id: bot.id, modelSelection: selection },
    });
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not update the model.`);
    }
  };
  // The subscription frame carries dispatcher progress (claims, approvals, completions) the
  // moment it commits — no polling; mutations republish server-side as well.
  const navigate = useNavigate();
  const tasksQuery = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const archived = bot.archivedAt !== null;
  const botTasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.botId === bot.id);
  const groups = groupBotTasks(botTasks);
  const { actives, queued } = groups;
  const finished = groups.finished.filter((task) => task.kind === "task");

  // The running turn's account and model, read from the thread shell — the server's actual
  // decision, never an assumption about what the bot would use.
  const runningTask = actives.find((task) => task.threadId !== null) ?? null;
  const [workPanelOpen, setWorkPanelOpen] = useState(false);
  const { durationMs: workPanelAnimationMs } = usePanelAnimationSettings();
  // The panel inspects tracked work: the running task when there is one, otherwise the latest
  // work-item task. Chat-only bots never grow files or diagnostics, so they never show it.
  const workTasks = botTasks.filter((task) => task.kind !== "chat");
  const panelTask =
    runningTask !== null && runningTask.kind !== "chat"
      ? runningTask
      : (workTasks.reduce(
          (best, task) => (best === null || task.ordinal > best.ordinal ? task : best),
          null as BotTask | null,
        ) ?? null);
  const runningShell = useThreadShell(
    runningTask?.threadId != null ? { environmentId, threadId: runningTask.threadId } : null,
  );
  const runningInstance =
    runningShell !== null
      ? (instanceEntries.find((entry) => entry.instanceId === runningShell.providerInstanceId) ??
        null)
      : null;
  const runningProjection = useQuietThreadProjection(
    runningTask?.threadId != null ? { environmentId, threadId: runningTask.threadId } : null,
  );
  // "Account switched" is a fact about the run chain, never a guess: only when the active run
  // continues an earlier one and the accounts actually differ. A same-account resume after a
  // reset wait says nothing.
  const runningSwitchedAccount = (() => {
    if (runningProjection === null || runningTask === null) return false;
    const prefix = `bot-task-message:${runningTask.id}`;
    const runs = runningProjection.projection.runs.filter((run) =>
      run.userMessageId.startsWith(prefix),
    );
    const activeRun =
      runs.find((run) => run.status === "running" || run.status === "queued") ?? runs.at(-1);
    if (activeRun?.usageLimitContinuationOfRunId == null) return false;
    const prior = runningProjection.projection.runs.find(
      (run) => run.id === activeRun.usageLimitContinuationOfRunId,
    );
    return prior !== undefined && prior.providerInstanceId !== activeRun.providerInstanceId;
  })();

  const send = async () => {
    const prompt = draft.trim();
    if (prompt.length === 0 || sending || archived) return;
    setSending(true);
    const result = await enqueueTask({
      environmentId,
      input: { botId: bot.id, prompt, kind: composerKind },
    });
    setSending(false);
    if (result._tag === "Success") {
      setDraft("");
      return;
    }
    reportBotActionFailure(result, gt`Could not hand the task to ${{ bot: bot.name }}.`);
  };

  const promoteToTask = async (prompt: string) => {
    if (archived) return;
    const result = await enqueueTask({
      environmentId,
      input: { botId: bot.id, prompt, kind: "task" },
    });
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not hand the task to ${{ bot: bot.name }}.`);
    }
  };

  const cancel = async (task: BotTask) => {
    if (cancellingId !== null) return;
    setCancellingId(task.id);
    const result = await cancelTask({ environmentId, input: { id: task.id } });
    setCancellingId(null);
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not cancel the task.`);
    }
  };

  const interrupt = async (task: BotTask) => {
    if (interruptingId !== null || task.threadId === null) return;
    setInterruptingId(task.id);
    const result = await interruptThreadTurn({ environmentId, input: { threadId: task.threadId } });
    setInterruptingId(null);
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not stop the work.`);
    }
  };

  const approve = async (task: BotTask, editedPlan: string | undefined) => {
    if (approvingId !== null || rejectingId !== null) return;
    setApprovingId(task.id);
    const result = await approveTask({
      environmentId,
      input: { id: task.id, ...(editedPlan === undefined ? {} : { plan: editedPlan }) },
    });
    setApprovingId(null);
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not approve the plan.`);
    }
  };

  const reject = async (task: BotTask) => {
    if (approvingId !== null || rejectingId !== null) return;
    setRejectingId(task.id);
    const result = await rejectTask({ environmentId, input: { id: task.id } });
    setRejectingId(null);
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not reject the plan.`);
    }
  };

  const setPlanGate = async (next: boolean) => {
    const result = await updateBot({ environmentId, input: { id: bot.id, planGate: next } });
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not update plan approval.`);
    }
  };

  const setArchived = async (next: boolean) => {
    const result = await updateBot({ environmentId, input: { id: bot.id, archived: next } });
    if (result._tag !== "Success") {
      reportBotActionFailure(
        result,
        next ? gt`Could not archive the bot.` : gt`Could not unarchive the bot.`,
      );
    }
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 px-5 pt-5 pb-3 sm:px-6">
          <BotAvatar bot={bot} className="size-9" textClassName="text-base" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-semibold text-foreground">{bot.name}</h1>
            <p className="truncate text-xs text-muted-foreground">
              {/* The default purpose is an agent instruction, not owner-written copy — never a subtitle. */}
              {bot.purpose === DEFAULT_BOT_PURPOSE ? null : (
                <>
                  {bot.purpose}
                  {" · "}
                </>
              )}
              {workspaceProject !== undefined && workspaceProject.isScratch !== true
                ? workspaceProject.title
                : gt`Personal workspace`}
            </p>
            {runningShell !== null ? (
              <p className="truncate text-xs text-muted-foreground/80">
                {gt`Running on ${{
                  instance: runningInstance?.displayName ?? runningShell.providerInstanceId,
                }} · ${{ model: runningShell.modelSelection.model }}`}
                {runningSwitchedAccount ? (
                  <>
                    {" · "}
                    {gt`account switched`}
                  </>
                ) : null}
              </p>
            ) : null}
          </div>
          {panelTask !== null ? (
            <Button
              variant={workPanelOpen ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label={gt`View work detail`}
              aria-pressed={workPanelOpen}
              onClick={() => setWorkPanelOpen((open) => !open)}
            >
              <PanelRightIcon className="size-4" />
            </Button>
          ) : null}
          <Menu>
            <MenuTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label={gt`Bot actions`} />}
            >
              <MoreHorizontalIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuCheckboxItem
                variant="switch"
                checked={bot.planGate}
                onCheckedChange={(checked) => void setPlanGate(checked === true)}
              >
                <T>Require plan approval</T>
              </MenuCheckboxItem>
              <MenuSeparator />
              {archived ? (
                <MenuItem onClick={() => void setArchived(false)}>
                  <ArchiveRestoreIcon aria-hidden />
                  <T>Unarchive bot</T>
                </MenuItem>
              ) : (
                <MenuItem onClick={() => void setArchived(true)}>
                  <ArchiveIcon aria-hidden />
                  <T>Archive bot</T>
                </MenuItem>
              )}
            </MenuPopup>
          </Menu>
        </div>

        {finished.length > 0 ? (
          <div className="shrink-0 px-5 sm:px-6">
            <CollapsibleSectionHeader
              variant="panel"
              expanded={historyExpanded}
              onClick={() => setHistoryExpanded((value) => !value)}
              accessory={<span className="font-normal tabular-nums">{finished.length}</span>}
            >
              {gt({ context: "bot detail section" })`History`}
            </CollapsibleSectionHeader>
            {historyExpanded ? (
              <ul className="flex max-h-64 flex-col divide-y divide-border/50 overflow-y-auto">
                {finished.map((task) => (
                  <FinishedTaskRow key={task.id} task={task} />
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {tasksQuery.isPending && tasksQuery.data === null ? (
          <div className="flex min-h-0 flex-1 items-center justify-center px-5 sm:px-6">
            <Spinner size="sm" />
          </div>
        ) : botTasks.length > 0 ? (
          <BotConversation
            tasks={botTasks}
            environmentId={environmentId}
            onPromoteToTask={(prompt) => void promoteToTask(prompt)}
            renderApprovalCard={(task) => (
              <div className="self-stretch">
                <AwaitingApprovalTaskRow
                  task={task}
                  approving={approvingId === task.id}
                  rejecting={rejectingId === task.id}
                  onApprove={(next, editedPlan) => void approve(next, editedPlan)}
                  onReject={(next) => void reject(next)}
                />
              </div>
            )}
          />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center px-5 sm:px-6">
            <p className="text-center text-sm text-muted-foreground">
              {archived ? (
                <T>This bot is archived. Unarchive it to hand it work.</T>
              ) : (
                gt`No work yet. Send ${{ bot: bot.name }} its first task below.`
              )}
            </p>
          </div>
        )}

        <div className="shrink-0 px-5 pb-5 sm:px-6">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
            {archived ? (
              <p className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <T>
                  This bot is archived. Unarchive it from the menu to continue the conversation.
                </T>
              </p>
            ) : !canOperate ? (
              <p className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <T>You do not have permission to run bots on this environment.</T>
              </p>
            ) : noModelsConnected ? (
              <p className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <T>
                  No models are connected, so this bot cannot run yet. Connect or enable a provider
                  in settings, then send.
                </T>{" "}
                <button
                  type="button"
                  className="font-medium text-foreground underline underline-offset-2"
                  onClick={() =>
                    void navigate({ to: "/settings/providers", search: { environmentId } })
                  }
                >
                  <T>Open provider settings</T>
                </button>
              </p>
            ) : null}
            {actives.map((task) => (
              <ActiveTaskRow
                key={task.id}
                task={task}
                onInterrupt={interrupt}
                interrupting={interruptingId === task.id}
              />
            ))}
            {queued.length > 0 ? (
              <ul className="flex flex-col gap-1.5">
                {queued.map((task) => (
                  <QueuedTaskRow
                    key={task.id}
                    task={task}
                    cancelling={cancellingId === task.id}
                    onCancel={(next) => void cancel(next)}
                  />
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label={gt({ context: "bot composer mode" })`Message or task`}
                className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-muted/40 p-0.5"
              >
                {(
                  [
                    ["chat", gt({ context: "bot composer mode" })`Chat`],
                    ["task", gt({ context: "bot composer mode" })`Task`],
                  ] as const
                ).map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={composerKind === kind}
                    onClick={() => setComposerKind(kind)}
                    className={cn(
                      "h-6 rounded-md px-2.5 text-xs font-medium outline-hidden ring-ring transition-colors motion-reduce:transition-none pointer-coarse:h-11 pointer-coarse:px-4",
                      "focus-visible:ring-2 focus-visible:ring-inset",
                      composerKind === kind
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {activeInstanceId !== null && !archived && canOperate ? (
                <span className="flex items-center gap-2">
                  <ProviderModelPicker
                    environmentId={environmentId}
                    activeInstanceId={activeInstanceId}
                    model={bot.modelSelection?.model ?? ""}
                    lockedProvider={null}
                    instanceEntries={instanceEntries}
                    modelOptionsByInstance={modelOptionsByInstance}
                    isComposerOwned={false}
                    compact
                    {...(bot.modelSelection === null ? { triggerLabel: gt`Automatic` } : {})}
                    onInstanceModelChange={(instanceId, model, selection) => {
                      const next = createModelSelection(instanceId, model);
                      void setModel(
                        selection?.poolId === undefined
                          ? next
                          : { ...next, poolId: selection.poolId },
                      );
                    }}
                  />
                  {bot.modelSelection !== null ? (
                    <button
                      type="button"
                      className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                      onClick={() => void setModel(null)}
                    >
                      <T>Use automatic</T>
                    </button>
                  ) : null}
                </span>
              ) : null}
            </div>
            <form
              className="flex items-end gap-2 rounded-xl border border-input bg-background shadow-xs/5 has-focus-visible:border-ring has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring/24 dark:bg-input/32"
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <Textarea
                unstyled
                id="bot-composer-input"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={gt`Message ${{ bot: bot.name }}`}
                aria-label={gt`Message ${{ bot: bot.name }}`}
                rows={1}
                disabled={archived || !canOperate || noModelsConnected}
                className="max-h-40 flex-1"
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing &&
                    event.keyCode !== 229
                  ) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <Button
                type="submit"
                size="icon-sm"
                className="m-1.5 shrink-0"
                disabled={
                  draft.trim().length === 0 ||
                  sending ||
                  archived ||
                  !canOperate ||
                  noModelsConnected
                }
                aria-label={composerKind === "chat" ? gt`Send message` : gt`Send task`}
              >
                {sending ? <Spinner size="sm" /> : <SendIcon className="size-4" />}
              </Button>
            </form>
          </div>
        </div>
        {workPanelOpen && panelTask !== null ? (
          <aside className="hidden w-80 shrink-0 border-l border-border/60 lg:flex lg:flex-col">
            <BotWorkPanel
              task={panelTask}
              environmentId={environmentId}
              onClose={() => setWorkPanelOpen(false)}
            />
          </aside>
        ) : null}
        {workPanelOpen && panelTask !== null ? (
          <div className="lg:hidden">
            <RightPanelSheet
              animationDurationMs={workPanelAnimationMs}
              open
              onClose={() => setWorkPanelOpen(false)}
            >
              <BotWorkPanel
                task={panelTask}
                environmentId={environmentId}
                onClose={() => setWorkPanelOpen(false)}
              />
            </RightPanelSheet>
          </div>
        ) : null}
      </div>
    </div>
  );
}
