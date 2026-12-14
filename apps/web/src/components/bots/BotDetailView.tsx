import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@stego-dev/client-runtime/state/runtime";
import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import {
  BOT_PLAN_MAX_LENGTH,
  type Bot,
  type BotTask,
  type CompletionOutcome,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleXIcon,
  MoreHorizontalIcon,
  SendIcon,
} from "lucide-react";
import { useState } from "react";

import { buildThreadRouteParams } from "~/threadRoutes";
import { BotConversation } from "./BotConversation";
import { LIVE_REFRESH_MIN_INTERVAL_MS, useLiveRefresh } from "~/hooks/useLiveRefresh";
import { cn } from "~/lib/utils";
import { groupBotTasks } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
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

function taskThreadLink(bot: Bot, environmentId: EnvironmentId, task: BotTask) {
  if (task.threadId === null) return null;
  return {
    to: "/$environmentId/$threadId" as const,
    params: buildThreadRouteParams(scopeThreadRef(environmentId, task.threadId)),
  };
}

function QueuedTaskRow({
  bot,
  environmentId,
  task,
  onCancel,
  cancelling,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly task: BotTask;
  readonly onCancel: (task: BotTask) => void;
  readonly cancelling: boolean;
}) {
  const gt = useGT();
  const link = taskThreadLink(bot, environmentId, task);
  return (
    <li className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-sm text-foreground/90">{task.prompt}</span>
      {link !== null ? (
        <Link
          {...link}
          className="shrink-0 text-xs font-medium text-primary underline-offset-2 hover:underline"
        >
          <T>Open thread</T>
        </Link>
      ) : null}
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
  bot,
  environmentId,
  task,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly task: BotTask;
}) {
  const gt = useGT();
  const link = taskThreadLink(bot, environmentId, task);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-stego-cobalt/30 bg-stego-cobalt/5 px-3 py-2">
      <Spinner size="sm" tone="muted" />
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">
        {task.status === "planning"
          ? gt`Planning ${{ prompt: task.prompt }}`
          : gt`Working on ${{ prompt: task.prompt }}`}
      </span>
      {link !== null ? (
        <Link
          {...link}
          className="shrink-0 text-xs font-medium text-primary underline-offset-2 hover:underline"
        >
          <T>Open thread</T>
        </Link>
      ) : null}
    </div>
  );
}

function AwaitingApprovalTaskRow({
  bot,
  environmentId,
  task,
  approving,
  rejecting,
  onApprove,
  onReject,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly task: BotTask;
  readonly approving: boolean;
  readonly rejecting: boolean;
  readonly onApprove: (task: BotTask, editedPlan: string | undefined) => void;
  readonly onReject: (task: BotTask) => void;
}) {
  const gt = useGT();
  const link = taskThreadLink(bot, environmentId, task);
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
          {link !== null ? (
            <Link
              {...link}
              className="shrink-0 text-xs font-medium text-primary underline-offset-2 hover:underline"
            >
              <T>Open thread</T>
            </Link>
          ) : null}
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

function FinishedTaskRow({
  bot,
  environmentId,
  task,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly task: BotTask;
}) {
  const gt = useGT();
  const link = taskThreadLink(bot, environmentId, task);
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
          {link !== null ? (
            <Link
              {...link}
              className="shrink-0 text-xs font-medium text-primary underline-offset-2 hover:underline"
            >
              <T>Open thread</T>
            </Link>
          ) : null}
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
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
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
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.botTasks({ environmentId, input: { botId: bot.id } }),
  );
  useLiveRefresh(
    () => {
      if (!tasksQuery.isPending) tasksQuery.refresh();
    },
    { key: `bot-detail:${bot.id}`, intervalMs: LIVE_REFRESH_MIN_INTERVAL_MS },
  );
  const archived = bot.archivedAt !== null;
  const { awaitingApproval, actives, queued, finished } = groupBotTasks(
    tasksQuery.data?.tasks ?? [],
  );
  const latestThreadId =
    (tasksQuery.data?.tasks ?? []).findLast((task) => task.threadId !== null)?.threadId ?? null;
  const conversationRef =
    latestThreadId === null ? null : scopeThreadRef(environmentId, latestThreadId);

  const send = async () => {
    const prompt = draft.trim();
    if (prompt.length === 0 || sending || archived) return;
    setSending(true);
    const result = await enqueueTask({ environmentId, input: { botId: bot.id, prompt } });
    setSending(false);
    if (result._tag === "Success") {
      setDraft("");
      return;
    }
    reportBotActionFailure(result, gt`Could not hand the task to ${{ bot: bot.name }}.`);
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
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 px-5 pt-5 pb-3 sm:px-6">
        <BotAvatar bot={bot} className="size-9" textClassName="text-base" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold text-foreground">{bot.name}</h1>
          <p className="truncate text-xs text-muted-foreground">{bot.purpose}</p>
        </div>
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
                <FinishedTaskRow
                  key={task.id}
                  bot={bot}
                  environmentId={environmentId}
                  task={task}
                />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {conversationRef !== null ? (
        <BotConversation threadRef={conversationRef} />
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
          {awaitingApproval.map((task) => (
            <AwaitingApprovalTaskRow
              key={task.id}
              bot={bot}
              environmentId={environmentId}
              task={task}
              approving={approvingId === task.id}
              rejecting={rejectingId === task.id}
              onApprove={(next, editedPlan) => void approve(next, editedPlan)}
              onReject={(next) => void reject(next)}
            />
          ))}
          {actives.map((task) => (
            <ActiveTaskRow key={task.id} bot={bot} environmentId={environmentId} task={task} />
          ))}
          {queued.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {queued.map((task) => (
                <QueuedTaskRow
                  key={task.id}
                  bot={bot}
                  environmentId={environmentId}
                  task={task}
                  cancelling={cancellingId === task.id}
                  onCancel={(next) => void cancel(next)}
                />
              ))}
            </ul>
          ) : null}
          <form
            className="flex items-end gap-2 rounded-xl border border-input bg-background shadow-xs/5 has-focus-visible:border-ring has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring/24 dark:bg-input/32"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <Textarea
              unstyled
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={gt`Message ${{ bot: bot.name }}`}
              aria-label={gt`Message ${{ bot: bot.name }}`}
              rows={1}
              disabled={archived || !canOperate}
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
              disabled={draft.trim().length === 0 || sending || archived || !canOperate}
              aria-label={gt`Send task`}
            >
              {sending ? <Spinner size="sm" /> : <SendIcon className="size-4" />}
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}
