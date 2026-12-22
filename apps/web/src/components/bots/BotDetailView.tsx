import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@stego-dev/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  BOT_PLAN_MAX_LENGTH,
  DEFAULT_BOT_PURPOSE,
  type Bot,
  type BotRoutineId,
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
  MessageSquareIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PencilIcon,
  SettingsIcon,
  WaypointsIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";

import { BotConversation } from "./BotConversation";
import { BotLookAroundScanCard } from "./BotLookAroundPage";
import { BotRoutineSummary } from "./BotRoutineSummary";
import { BotSettingsSheet } from "./BotSettingsSheet";
import { BotSwarmPanel } from "./BotSwarmPanel";
import { BotWorkPanel } from "./BotWorkPanel";
import {
  newSwarmIdempotencyKey,
  readBotDetailSurface,
  recordSwarmRunId,
  rememberBotDetailSurface,
  rememberSelectedSwarmRunId,
} from "./masterSwarm.logic";
import { RightPanelSheet } from "../RightPanelSheet";
import { usePanelAnimationSettings } from "~/panelAnimations";
import { readWorktreeBaseBranch } from "~/worktreeRepositoryChoiceStore";

import { isElectron } from "~/env";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import {
  botActivity,
  botRuntimeWaits,
  botStandaloneScanShells,
  botComposerDraftKey,
  botComposerParentKey,
  botComposerReplyKey,
  getBotDraft,
  getBotKind,
  groupBotTasks,
  pendingBotRequests,
  patchBotDraft,
} from "~/state/bots";
import { workspaceRelativeFilePath } from "@stego-dev/shared/path";
import { rememberLastBotId, type BotsSearch } from "./BotsPage";
import {
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShells,
  useThreadShell,
} from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { poolAvailabilitySummary } from "~/providerPools";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { toastManager } from "../ui/toast";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { BotComposer } from "./BotComposer";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import type { BotTaskEnqueueInput } from "@stego-dev/contracts";
import { BotAvatar } from "./BotAvatar";
import { BotCharacterPicker } from "./BotCharacterPicker";
import { CreateBotDialog } from "./CreateBotDialog";
import { BotModelPicker } from "./BotModelPicker";
import { botCharacter } from "./botCharacters";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

function readRememberedSwarmBaseRef(environmentId: string, botId: string): string {
  try {
    return (
      localStorage.getItem(`t3code:bots:swarm-baseref:${environmentId}:${botId}`)?.trim() ?? ""
    );
  } catch {
    return "";
  }
}

function reportBotActionFailure(result: AtomCommandResult<unknown, unknown>, fallback: string) {
  if (isAtomCommandInterrupted(result)) return;
  if (result._tag !== "Failure") return;
  const failure = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title: failure instanceof Error ? failure.message : fallback,
  });
}

const INLINE_WORK_PANEL_MIN_WIDTH = 280;
const INLINE_WORK_PANEL_MAX_WIDTH = 448;
const INLINE_WORK_PANEL_CHAT_MIN_WIDTH = 400;
const INLINE_WORK_PANEL_LAYOUT_MIN_WIDTH =
  INLINE_WORK_PANEL_MIN_WIDTH + INLINE_WORK_PANEL_CHAT_MIN_WIDTH;
const INLINE_WORK_PANEL_WIDTH_RATIO = 0.34;

function inlineWorkPanelWidth(containerWidth: number) {
  const preferredWidth = Math.max(
    INLINE_WORK_PANEL_MIN_WIDTH,
    Math.round(containerWidth * INLINE_WORK_PANEL_WIDTH_RATIO),
  );
  return Math.min(
    INLINE_WORK_PANEL_MAX_WIDTH,
    containerWidth - INLINE_WORK_PANEL_CHAT_MIN_WIDTH,
    preferredWidth,
  );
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
    <li className="flex items-center gap-2 px-1.5 py-2">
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
    <div className="flex items-center gap-2 px-1.5 py-2">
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
    <section className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2">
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
                {plan.length === 0 ? (
                  gt`The bot did not return a usable plan. No execution was started.`
                ) : (
                  <T>Plan ready for approval</T>
                )}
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
            <p className="mt-2 max-h-56 overflow-y-auto border-l border-warning/30 py-1 pr-1 pl-3 text-xs whitespace-pre-wrap text-foreground/85">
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
          ) : (
            <span className="shrink-0 text-2xs text-muted-foreground/80">{statusLabel}</span>
          )}
        </div>
        {receipt !== null ? (
          <CollapsiblePanel animate={false}>
            <div className="mt-2 ms-6 flex flex-col gap-2 border-l border-border/60 py-1 pr-1 pl-3 text-xs text-muted-foreground">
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

function SwarmWorkflowsDisabled({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "enable workflows",
    reportFailure: false,
  });
  const [enabling, setEnabling] = useState(false);
  const settingsLink = (
    <Link to="/settings/labs" search={{ machine: environmentId }} hash="workflows-beta" />
  );

  const handleEnableWorkflows = async () => {
    if (!canWriteSettings || enabling) return;
    setEnabling(true);
    const settled = await settlePromise(() =>
      updateSettings({
        environmentId,
        input: { patch: { workflowsEnabled: true } },
      }),
    );
    setEnabling(false);
    if (settled._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not turn on Workflows.`,
      });
      return;
    }
    if (settled.value._tag !== "Success") {
      reportBotActionFailure(settled.value, gt`Could not turn on Workflows.`);
    }
  };

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 py-8 sm:px-6">
      <Empty size="compact" className="flex-none">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <WaypointsIcon />
          </EmptyMedia>
          <EmptyTitle>
            <T>Turn on Workflows to use Swarm</T>
          </EmptyTitle>
          <EmptyDescription>
            {canWriteSettings ? (
              <T>
                Master Swarm runs on Stego&apos;s background workflow engine to plan tasks, run
                multiple agents in parallel, and resume across steps. It is currently off for this
                server.
              </T>
            ) : (
              <T>
                Master Swarm runs on Stego&apos;s background workflow engine to plan tasks, run
                multiple agents in parallel, and resume across steps. Turn it on in Settings → Labs
                → Workflows.
              </T>
            )}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {canWriteSettings ? (
              <Button
                size="sm-touch"
                disabled={enabling}
                onClick={() => void handleEnableWorkflows()}
              >
                {enabling ? <Spinner size="xs" /> : <WaypointsIcon aria-hidden />}
                {enabling ? <T>Turning on Workflows…</T> : <T>Turn on Workflows</T>}
              </Button>
            ) : null}
            <Button variant="outline" size="sm-touch" render={settingsLink}>
              <SettingsIcon aria-hidden />
              <T>Open Workflows settings</T>
            </Button>
          </div>
        </EmptyContent>
      </Empty>
    </div>
  );
}

function SwarmWorkflowsLoading() {
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 py-8 text-center"
    >
      <Spinner size="sm" />
      <p className="text-sm text-muted-foreground">
        <T>Loading workflow settings…</T>
      </p>
    </div>
  );
}

function surfaceTabClassName(active: boolean) {
  return cn(
    "relative flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-8 sm:min-w-0 sm:px-2.5",
    active ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:text-foreground",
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
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/bots" });
  const selectedTaskId = search.task ?? null;
  const openPanel = search.panel ?? null;
  const detailLayoutRef = useRef<HTMLDivElement | null>(null);
  const [detailLayoutWidth, setDetailLayoutWidth] = useState<number | null>(null);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- measures the detail container so the work panel layout follows its real width rather than the viewport
  useLayoutEffect(() => {
    const detailLayout = detailLayoutRef.current;
    if (detailLayout === null) return;
    const measure = () => setDetailLayoutWidth(detailLayout.clientWidth);
    measure();
    return observeResize(detailLayout, measure);
  }, []);
  const isInlinePanel =
    detailLayoutWidth !== null && detailLayoutWidth >= INLINE_WORK_PANEL_LAYOUT_MIN_WIDTH;
  const inlinePanelWidth =
    detailLayoutWidth === null
      ? INLINE_WORK_PANEL_MIN_WIDTH
      : inlineWorkPanelWidth(detailLayoutWidth);
  const [replyTarget, setReplyTarget] = useState<BotTask | null>(null);
  const [copyDialogOpen, setCopyDialogOpen] = useState(false);
  const [selectedRoutineId, setSelectedRoutineId] = useState<BotRoutineId | null>(null);
  const headerWorkButtonRef = useRef<HTMLButtonElement | null>(null);
  const workPanelOpenerRef = useRef<HTMLButtonElement | null>(null);
  const restoreWorkPanelFocusRef = useRef(false);
  // Feedback moves focus to the composer itself, so closing the panel must not yank it back.
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const [savingModel, setSavingModel] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [interruptingId, setInterruptingId] = useState<string | null>(null);
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const isMaster = bot.role === "master";
  // Chat stays the default surface; the swarm control surface is an explicit, remembered pick.
  const [surface, setSurface] = useState<"chat" | "swarm">(
    () => readBotDetailSurface(environmentId, bot.id) ?? "chat",
  );
  const swarmSurface = isMaster && surface === "swarm";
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
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "enable workflows",
    reportFailure: false,
  });
  const startMasterSwarm = useAtomCommand(serverEnvironment.startMasterSwarm, {
    label: "master swarm start",
    reportFailure: false,
  });
  const canOperate = useAtomValue(serverEnvironment.enqueueBotTask.permissionAtom(environmentId));
  const canStartMasterSwarm = useAtomValue(
    serverEnvironment.startMasterSwarm.permissionAtom(environmentId),
  );
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [optimisticWorkflowsEnabledConfig, setOptimisticWorkflowsEnabledConfig] = useState<
    typeof serverConfig | null
  >(null);
  const workflowsEnabledForView =
    serverConfig?.settings.workflowsEnabled === true ||
    (serverConfig != null && serverConfig === optimisticWorkflowsEnabledConfig);
  const repliesEnabled = serverConfig?.environment.capabilities.botTaskReplies === true;
  const canReply = canOperate && repliesEnabled && bot.archivedAt === null;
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
  // A pinned pool can quietly lose every account it had: the warning names the exact state —
  // disabled, failover off, or an exhausted roster — and the picker is the way out.
  const poolId = bot.modelSelection?.poolId;
  const pool = poolId === undefined ? undefined : (modelSettings.providerPools ?? {})[poolId];
  const poolStatesQuery = useEnvironmentQuery(
    pool !== undefined ? serverEnvironment.providerPoolStates({ environmentId, input: {} }) : null,
  );
  const poolState = poolStatesQuery.data?.pools.find((row) => row.poolId === poolId);
  const availability = pool !== undefined ? poolAvailabilitySummary(pool, poolState) : null;
  const poolWarning =
    pool === undefined
      ? null
      : !pool.enabled
        ? ("disabled" as const)
        : pool.autoFailover === false
          ? ("failover-off" as const)
          : availability !== null &&
              availability.total > 0 &&
              availability.total === pool.memberInstanceIds.length &&
              availability.eligible === 0
            ? ("exhausted" as const)
            : null;
  const setModel = async (selection: typeof bot.modelSelection) => {
    // The composer's model pick must not race a send: the lock releases only when the server acks.
    setSavingModel(true);
    const result = await updateBot({
      environmentId,
      input: { id: bot.id, modelSelection: selection },
    }).finally(() => setSavingModel(false));
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not update the model.`);
    }
  };
  const tasksQuery = useEnvironmentQuery(serverEnvironment.botsLive({ environmentId, input: {} }));
  const archived = bot.archivedAt !== null;
  const canUpdateBot =
    useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId)) && !archived;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);
  // Name and purpose edit in place in the header, as a thread title does; only one at a time.
  const [editingIdentity, setEditingIdentity] = useState<"name" | "purpose" | null>(null);
  if (editingIdentity !== null && !canUpdateBot) {
    setEditingIdentity(null);
  }
  const startIdentityEdit = (field: "name" | "purpose") => {
    if (!canUpdateBot) return;
    setEditingIdentity(field);
  };
  const commitIdentityEdit = async (field: "name" | "purpose", rawValue: string) => {
    setEditingIdentity(null);
    const trimmed = rawValue.trim();
    const original = field === "name" ? bot.name : bot.purpose;
    if (trimmed === original) return;
    if (field === "name" && trimmed.length === 0) {
      toastManager.add({ type: "warning", title: gt`Bot name cannot be empty` });
      return;
    }
    const result = await updateBot({
      environmentId,
      input: field === "name" ? { id: bot.id, name: trimmed } : { id: bot.id, purpose: trimmed },
    });
    if (result._tag !== "Success") {
      reportBotActionFailure(
        result,
        field === "name" ? gt`Could not rename the bot.` : gt`Could not update the purpose.`,
      );
    }
  };
  const identityEditKeyDown = (
    field: "name" | "purpose",
    event: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void commitIdentityEdit(field, event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setEditingIdentity(null);
    }
  };
  const botTasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.botId === bot.id);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- remembers the last opened bot per environment for bare /bots visits
  useEffect(() => {
    rememberLastBotId(environmentId, bot.id);
  }, [environmentId, bot.id]);
  // Opening pushes a new address; switching tabs or closing replaces it, so only the initial
  // open becomes a back stop.
  const openPanelForTask = (taskId: string, panel: NonNullable<BotsSearch["panel"]>) => {
    void navigate({
      to: "/bots",
      search: { environment: environmentId, bot: bot.id, task: taskId, panel },
    });
  };
  const changePanel = (panel: NonNullable<BotsSearch["panel"]>) => {
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: bot.id,
        ...(selectedTaskId !== null ? { task: selectedTaskId } : {}),
        panel,
      },
      replace: true,
    });
  };
  const closePanel = () => {
    setSelectedRoutineId(null);
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: bot.id,
        ...(selectedTaskId !== null ? { task: selectedTaskId } : {}),
      },
      replace: true,
    });
  };
  const pickSurface = (next: "chat" | "swarm") => {
    setSurface(next);
    rememberBotDetailSurface(environmentId, bot.id, next);
    if (next === "swarm" && (openPanel !== null || search.settings === true)) closePanel();
  };
  // Settings and the work panel never share the screen: opening one navigates the other away,
  // and closePanel's search drops both params, so it closes whichever surface is open.
  const navigateToSettings = () => {
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: bot.id,
        ...(selectedTaskId !== null ? { task: selectedTaskId } : {}),
        settings: true,
      },
    });
  };
  const openSettings = () => {
    setSelectedRoutineId(null);
    navigateToSettings();
  };
  const openRoutineSettings = (id: BotRoutineId) => {
    setSelectedRoutineId(id);
    navigateToSettings();
  };
  // A question answered anywhere — here or on another device — is no longer answerable. The
  // target is never silently dropped: the draft survives aimed at a visibly closed door until
  // the owner cancels, because re-targeting it as a normal message would send the wrong words
  // to the wrong place.
  const replyTargetOpen =
    replyTarget !== null && pendingBotRequests(botTasks).some((task) => task.id === replyTarget.id);
  const groups = groupBotTasks(botTasks);
  const { actives, queued } = groups;
  const finished = groups.finished.filter((task) => task.kind === "task");

  // The running turn's account and model, read from the thread shell — the server's actual
  // decision, never an assumption about what the bot would use.
  const runningTask = actives.find((task) => task.threadId !== null) ?? null;
  const { durationMs: workPanelAnimationMs } = usePanelAnimationSettings();
  // The panel inspects tracked work. The URL's selected task wins; without one the header opens
  // the running task or the latest work item. Chat-only bots never grow files or diagnostics.
  const workTasks = botTasks.filter((task) => task.kind !== "chat");
  const urlSelectedTask =
    selectedTaskId !== null ? (workTasks.find((task) => task.id === selectedTaskId) ?? null) : null;
  const latestWorkTask =
    workTasks.reduce(
      (best, task) => (best === null || task.ordinal > best.ordinal ? task : best),
      null as BotTask | null,
    ) ?? null;
  const headerTask =
    runningTask !== null && runningTask.kind !== "chat" ? runningTask : latestWorkTask;
  // A URL naming chat or foreign work is not a silent invitation to inspect whatever ran
  // latest: only a selection that actually resolves opens the panel.
  const panelTask =
    openPanel !== null ? (selectedTaskId !== null ? urlSelectedTask : headerTask) : null;
  const runningShell = useThreadShell(
    runningTask?.threadId != null ? { environmentId, threadId: runningTask.threadId } : null,
  );
  const allShells = useQuietThreadShells();
  const waitShells = runningShell !== null ? [...allShells, runningShell] : allShells;
  const activity = botActivity(botTasks, botRuntimeWaits(waitShells, environmentId), bot.id);
  const waitingScanShells = botStandaloneScanShells(
    allShells,
    tasksQuery.data?.tasks ?? [],
    environmentId,
    { botId: bot.id, includeInactive: false },
  ).filter((shell) => shell.hasPendingApprovals || shell.hasPendingUserInput);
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

  // True only on the server's accept: the composer clears its draft on true and keeps it on false.
  const send = async (input: BotTaskEnqueueInput): Promise<boolean> => {
    const result = await enqueueTask({ environmentId, input });
    if (result._tag === "Success") return true;
    reportBotActionFailure(result, gt`Could not hand the task to ${{ bot: bot.name }}.`);
    return false;
  };

  const startSwarmFromChat = async (goal: string): Promise<boolean> => {
    const trimmedGoal = goal.trim();
    if (trimmedGoal.length === 0) {
      toastManager.add({
        type: "warning",
        title: gt`Add a goal after /swarm to start a swarm.`,
      });
      return false;
    }
    if (archived) {
      toastManager.add({
        type: "warning",
        title: gt`This bot is archived. Unarchive it to hand the swarm work.`,
      });
      return false;
    }
    if (!isMaster) {
      toastManager.add({
        type: "warning",
        title: gt`Only a master bot can start a swarm.`,
      });
      return false;
    }
    if (!canStartMasterSwarm) {
      toastManager.add({
        type: "warning",
        title: gt`You do not have permission to start a swarm on this environment.`,
      });
      return false;
    }
    if (workspaceProject === undefined || workspaceProject.isScratch === true) {
      toastManager.add({
        type: "warning",
        title: gt`This bot is not bound to a project, so the swarm has nowhere to work.`,
      });
      return false;
    }
    if (!providersLoaded) {
      toastManager.add({
        type: "info",
        title: gt`Still loading available models. Try again in a moment.`,
      });
      return false;
    }
    if (noModelsConnected) {
      toastManager.add({
        type: "warning",
        title: gt`No models are connected, so the swarm cannot run yet.`,
      });
      return false;
    }
    if (bot.modelSelection === null || bot.modelSelection === undefined) {
      toastManager.add({
        type: "warning",
        title: gt`The master bot needs a model selection. Pick a model, account pool, or fallback chain for this bot first.`,
      });
      return false;
    }
    if (serverConfig == null) {
      toastManager.add({
        type: "info",
        title: gt`Loading workflow settings…`,
      });
      return false;
    }
    if (!workflowsEnabledForView) {
      if (!canWriteSettings) {
        toastManager.add({
          type: "warning",
          title: gt`Workflows are off on this server.`,
          description: gt`You do not have permission to turn on Workflows. Ask an admin to enable Settings → Labs → Workflows.`,
        });
        return false;
      }
      const enabledSettled = await settlePromise(() =>
        updateSettings({
          environmentId,
          input: { patch: { workflowsEnabled: true } },
        }),
      );
      if (enabledSettled._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not turn on Workflows.`,
        });
        return false;
      }
      if (enabledSettled.value._tag !== "Success") {
        reportBotActionFailure(enabledSettled.value, gt`Could not turn on Workflows.`);
        return false;
      }
      setOptimisticWorkflowsEnabledConfig(serverConfig);
    }
    const baseRef =
      readRememberedSwarmBaseRef(environmentId, bot.id) ||
      readWorktreeBaseBranch(workspaceProject).trim() ||
      "HEAD";
    const startedSettled = await settlePromise(() =>
      startMasterSwarm({
        environmentId,
        input: {
          botId: bot.id,
          request: trimmedGoal,
          baseRef,
          idempotencyKey: newSwarmIdempotencyKey(),
        },
      }),
    );
    if (startedSettled._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not start the swarm.`,
      });
      return false;
    }
    if (startedSettled.value._tag !== "Success") {
      reportBotActionFailure(startedSettled.value, gt`Could not start the swarm.`);
      return false;
    }
    const runId = startedSettled.value.value?.runId;
    if (typeof runId === "string" && runId.length > 0) {
      recordSwarmRunId(environmentId, bot.id, runId);
      rememberSelectedSwarmRunId(environmentId, bot.id, runId);
    }
    pickSurface("swarm");
    return true;
  };

  // Promotion of a chat message reuses the server-side attachments of the source chat task, so
  // nothing is claimed twice or silently dropped.
  const promoteToTask = async (task: BotTask) => {
    if (archived) return;
    const result = await enqueueTask({
      environmentId,
      input: {
        botId: bot.id,
        prompt: task.prompt,
        kind: "task",
        sourceChatTaskId: task.id,
      },
    });
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not hand the task to ${{ bot: bot.name }}.`);
    }
  };

  // File feedback lands in the active kind's draft and never sends itself; the panel closes
  // because the composer is where the sentence gets finished.
  const onFeedback = (fileName: string, selectedLines?: string) => {
    const parentKey = botComposerParentKey(environmentId, bot.id);
    const key =
      replyTarget !== null
        ? botComposerReplyKey(environmentId, bot.id, replyTarget.id)
        : botComposerDraftKey(environmentId, bot.id, getBotKind(parentKey));
    const file = workspaceRelativeFilePath(fileName, workspaceProject?.workspaceRoot) ?? fileName;
    const starter =
      selectedLines !== undefined && selectedLines.trim().length > 0
        ? `${gt`Regarding ${{ file }}: `}
${selectedLines}
`
        : gt`Regarding ${{ file }}: `;
    const base = getBotDraft(key).text.trimEnd();
    patchBotDraft(key, {
      text:
        base === ""
          ? starter
          : `${base}
${starter}`,
      cursor: base === "" ? starter.length : base.length + 1 + starter.length,
    });
    if (openPanel !== null) closePanel();
    requestAnimationFrame(() => editorRef.current?.focusAtEnd());
  };

  const closePanelWithFocusRestore = () => {
    restoreWorkPanelFocusRef.current = true;
    closePanel();
  };

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- restores DOM focus only after the router has committed the panel close
  useEffect(() => {
    if (openPanel !== null || !restoreWorkPanelFocusRef.current) return;
    restoreWorkPanelFocusRef.current = false;
    const opener = workPanelOpenerRef.current;
    workPanelOpenerRef.current = null;
    const fallback = headerWorkButtonRef.current;
    const target = opener !== null && opener.isConnected ? opener : fallback;
    if (target === null || !target.isConnected) return;
    const frame = requestAnimationFrame(() => {
      if (target.isConnected) target.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [openPanel]);

  // Esc closes the inline panel unless the keystroke belongs to a menu, a modal or an IME.
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- subscribes a window key listener while the panel is open
  useEffect(() => {
    if (openPanel === null || !isInlinePanel) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) {
        return;
      }
      // A dialog above the panel — the copy dialog, a confirmation — owns Escape first.
      if (document.querySelector('[role="dialog"]') !== null) return;
      closePanelWithFocusRestore();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openPanel, isInlinePanel, closePanelWithFocusRestore]);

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

  const setMaster = async (next: boolean) => {
    const result = await updateBot({
      environmentId,
      input: { id: bot.id, role: next ? "master" : "teammate" },
    });
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not update the team role.`);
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

  const selectAvatar = async (avatarHue: number) => {
    if (savingAvatar || !canUpdateBot) return;
    if (botCharacter(bot.avatarHue).hue === avatarHue) {
      setPickerOpen(false);
      return;
    }
    setSavingAvatar(true);
    const result = await updateBot({ environmentId, input: { id: bot.id, avatarHue } });
    setSavingAvatar(false);
    if (result._tag === "Success") setPickerOpen(false);
    else reportBotActionFailure(result, gt`Could not change the bot character.`);
  };

  const workspaceLabel =
    workspaceProject !== undefined && workspaceProject.isScratch !== true
      ? workspaceProject.title
      : gt`Personal workspace`;
  const activityLabel = archived
    ? gt({ context: "sidebar section, archived bots" })`Archived`
    : activity.pending !== null
      ? activity.pending.status === "awaiting_approval" || activity.pendingPermission
        ? gt`Waiting on approval`
        : gt`Answer needed`
      : activity.pendingPermission || activity.needsApproval
        ? gt`Waiting on approval`
        : activity.standaloneWait !== null
          ? gt`Answer needed`
          : activity.working
            ? gt`Working`
            : queued.length > 0
              ? gt`In line`
              : null;
  const activityTone = archived
    ? "muted"
    : activity.pending !== null || activity.needsApproval || activity.standaloneWait !== null
      ? "warning"
      : activityLabel !== null
        ? "primary"
        : "muted";

  const avatar = (
    <BotAvatar
      hue={bot.avatarHue}
      activity={activity}
      switched={runningSwitchedAccount}
      still={archived}
      className="size-7"
    />
  );

  return (
    <div
      ref={detailLayoutRef}
      data-bot-detail-layout=""
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      <div data-bot-detail-main="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header
          className={cn(
            "surface-glass flex h-10 min-h-10 shrink-0 items-center gap-2 px-3 sm:px-4",
            !isMaster && "border-b border-border/60",
            !isElectron && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
          )}
        >
          {canUpdateBot ? (
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger
                render={
                  <Button variant="ghost" size="icon-sm" aria-label={gt`Change bot character`} />
                }
              >
                {avatar}
              </PopoverTrigger>
              <PopoverPopup
                align="start"
                padding="compact"
                width="md"
                initialFocus={false}
                className="max-h-(--available-height) overflow-y-auto"
                aria-label={gt`Bot character`}
              >
                <BotCharacterPicker
                  hue={bot.avatarHue}
                  onSelect={(next) => void selectAvatar(next)}
                  disabled={savingAvatar}
                  preview
                />
              </PopoverPopup>
            </Popover>
          ) : (
            avatar
          )}
          <div className="min-w-0 flex-1">
            {editingIdentity === "name" ? (
              <input
                autoFocus
                dir="auto"
                aria-label={gt`Bot name`}
                className="w-full min-w-0 rounded-sm bg-transparent text-sm leading-5 font-semibold text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
                defaultValue={bot.name}
                onBlur={(event) => void commitIdentityEdit("name", event.currentTarget.value)}
                onFocus={(event) => event.currentTarget.select()}
                onKeyDown={(event) => identityEditKeyDown("name", event)}
              />
            ) : canUpdateBot ? (
              <button
                type="button"
                aria-label={gt`Rename bot`}
                onClick={() => startIdentityEdit("name")}
                className="group/bot-name -mx-1 inline-flex max-w-full cursor-text items-center gap-1.5 rounded-sm px-1 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <h1 className="min-w-0 truncate text-sm leading-5 font-semibold text-foreground">
                  {bot.name}
                </h1>
                <PencilIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/bot-name:opacity-100 group-focus-visible/bot-name:opacity-100"
                />
              </button>
            ) : (
              <h1 className="min-w-0 truncate text-sm leading-5 font-semibold text-foreground">
                {bot.name}
              </h1>
            )}
            <p className="min-w-0 truncate text-xs leading-4 text-muted-foreground">
              {/* The default purpose is an agent instruction, not owner-written copy — never a subtitle. */}
              {editingIdentity === "purpose" || activityLabel === null ? null : (
                <>
                  <span
                    className={cn(
                      "font-medium",
                      activityTone === "warning"
                        ? "text-warning"
                        : activityTone === "primary"
                          ? "text-primary"
                          : "text-muted-foreground",
                    )}
                  >
                    {activityLabel}
                  </span>
                  {" · "}
                </>
              )}
              {editingIdentity === "purpose" ? (
                <input
                  autoFocus
                  dir="auto"
                  aria-label={gt`Bot purpose`}
                  placeholder={gt`What this bot is for`}
                  className="w-full min-w-0 rounded-sm bg-transparent text-xs text-muted-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
                  defaultValue={bot.purpose}
                  onBlur={(event) => void commitIdentityEdit("purpose", event.currentTarget.value)}
                  onFocus={(event) => event.currentTarget.select()}
                  onKeyDown={(event) => identityEditKeyDown("purpose", event)}
                />
              ) : bot.purpose === DEFAULT_BOT_PURPOSE ? null : canUpdateBot ? (
                <>
                  <button
                    type="button"
                    aria-label={gt`Edit purpose`}
                    onClick={() => startIdentityEdit("purpose")}
                    className="inline-block max-w-full cursor-text truncate rounded-sm text-left align-bottom focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {bot.purpose}
                  </button>
                  {" · "}
                </>
              ) : (
                <>
                  {bot.purpose}
                  {" · "}
                </>
              )}
              {editingIdentity === "purpose" ? null : workspaceLabel}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {headerTask !== null ? (
              <Button
                ref={headerWorkButtonRef}
                variant={openPanel !== null ? "secondary" : "ghost-muted"}
                size="icon-sm"
                aria-label={gt`View work detail`}
                aria-pressed={openPanel !== null}
                onClick={() => {
                  if (openPanel !== null) closePanel();
                  else {
                    workPanelOpenerRef.current = headerWorkButtonRef.current;
                    openPanelForTask((urlSelectedTask ?? headerTask).id, "work");
                  }
                }}
              >
                <PanelRightIcon className="size-4" />
              </Button>
            ) : null}
            <Button
              variant={search.settings === true ? "secondary" : "ghost-muted"}
              size="icon-sm"
              aria-label={gt`Bot settings`}
              aria-pressed={search.settings === true}
              onClick={() => {
                if (search.settings === true) closePanel();
                else openSettings();
              }}
            >
              <SettingsIcon className="size-4" />
            </Button>
            <Menu>
              <MenuTrigger
                render={
                  <Button variant="ghost-muted" size="icon-sm" aria-label={gt`Bot actions`} />
                }
              >
                <MoreHorizontalIcon className="size-4" />
              </MenuTrigger>
              <MenuPopup align="end">
                {runningShell !== null ? (
                  <>
                    <MenuGroup>
                      <MenuGroupLabel className="max-w-64 whitespace-normal">
                        {gt`Running on ${{
                          instance: runningInstance?.displayName ?? runningShell.providerInstanceId,
                        }} · ${{ model: runningShell.modelSelection.model }}`}
                        {runningSwitchedAccount ? (
                          <>
                            {" · "}
                            {gt`account switched`}
                          </>
                        ) : null}
                      </MenuGroupLabel>
                    </MenuGroup>
                    <MenuSeparator />
                  </>
                ) : null}
                <MenuItem onClick={() => startIdentityEdit("name")} disabled={!canUpdateBot}>
                  <PencilIcon aria-hidden />
                  <T>Rename bot</T>
                </MenuItem>
                <MenuItem onClick={() => startIdentityEdit("purpose")} disabled={!canUpdateBot}>
                  <PencilIcon aria-hidden />
                  <T>Edit purpose</T>
                </MenuItem>
                <MenuItem onClick={openSettings}>
                  <SettingsIcon aria-hidden />
                  <T>Bot settings</T>
                </MenuItem>
                <MenuSeparator />
                <MenuCheckboxItem
                  variant="switch"
                  checked={bot.planGate}
                  onCheckedChange={(checked) => void setPlanGate(checked === true)}
                >
                  <T>Require plan approval</T>
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  variant="switch"
                  checked={bot.role === "master"}
                  onCheckedChange={(checked) => void setMaster(checked === true)}
                >
                  <T>Master: coordinates the team</T>
                </MenuCheckboxItem>
                <MenuSeparator />
                <MenuItem onClick={() => setCopyDialogOpen(true)}>
                  <T>Copy to another project</T>
                </MenuItem>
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
        </header>

        {isMaster || (!swarmSurface && finished.length > 0) ? (
          <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-1 border-b border-border/60 px-3 py-1">
            {isMaster ? (
              <div role="group" aria-label={gt`Bot surface`} className="flex items-center gap-1">
                <button
                  type="button"
                  aria-pressed={surface === "swarm"}
                  onClick={() => pickSurface("swarm")}
                  className={surfaceTabClassName(surface === "swarm")}
                >
                  <WaypointsIcon aria-hidden className="size-3.5" />
                  <T>Swarm</T>
                </button>
                <button
                  type="button"
                  aria-pressed={surface === "chat"}
                  onClick={() => pickSurface("chat")}
                  className={surfaceTabClassName(surface === "chat")}
                >
                  <MessageSquareIcon aria-hidden className="size-3.5" />
                  <T>Chat</T>
                </button>
              </div>
            ) : null}
            {!swarmSurface && finished.length > 0 ? (
              <div className="ms-auto min-w-0 max-w-full">
                <CollapsibleSectionHeader
                  variant="panel"
                  expanded={historyExpanded}
                  onClick={() => setHistoryExpanded((value) => !value)}
                  accessory={<span className="font-normal tabular-nums">{finished.length}</span>}
                >
                  {gt({ context: "bot detail section" })`History`}
                </CollapsibleSectionHeader>
              </div>
            ) : null}
          </div>
        ) : null}
        {swarmSurface ? (
          serverConfig == null ? (
            <SwarmWorkflowsLoading />
          ) : workflowsEnabledForView ? (
            <BotSwarmPanel
              bot={bot}
              environmentId={environmentId}
              workspaceProject={workspaceProject}
              canOperate={canStartMasterSwarm}
              providersLoaded={providersLoaded}
              noModelsConnected={noModelsConnected}
            />
          ) : (
            <SwarmWorkflowsDisabled environmentId={environmentId} />
          )
        ) : (
          <>
            {historyExpanded && finished.length > 0 ? (
              <div className="shrink-0 px-3 sm:px-5">
                <ul className="flex max-h-64 flex-col divide-y divide-border/50 overflow-y-auto">
                  {finished.map((task) => (
                    <FinishedTaskRow key={task.id} task={task} />
                  ))}
                </ul>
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
                botId={bot.id}
                roster={tasksQuery.data?.bots ?? []}
                allTasks={tasksQuery.data?.tasks ?? []}
                selectedTaskId={selectedTaskId}
                canReply={canReply}
                onReply={(task) => {
                  setReplyTarget(task);
                  if (openPanel !== null) closePanel();
                  requestAnimationFrame(() => editorRef.current?.focusAtEnd());
                }}
                onPromoteToTask={(task) => void promoteToTask(task)}
                onViewWork={(task, opener) => {
                  workPanelOpenerRef.current = opener;
                  openPanelForTask(task.id, "work");
                }}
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
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 sm:px-6">
                <BotAvatar
                  hue={bot.avatarHue}
                  activity={activity}
                  still={archived}
                  className="size-16"
                  large
                />
                <p className="text-center text-sm text-muted-foreground">
                  {archived ? (
                    <T>This bot is archived. Unarchive it to hand it work.</T>
                  ) : (
                    gt`No work yet. Send ${{ bot: bot.name }} its first task below.`
                  )}
                </p>
                <div className="w-full max-w-md empty:hidden">
                  <BotRoutineSummary
                    environmentId={environmentId}
                    botId={bot.id}
                    onOpenRoutine={openRoutineSettings}
                  />
                </div>
              </div>
            )}

            <div className="shrink-0 px-3 pt-2 pb-3 sm:px-5 sm:pb-4">
              <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
                {archived ? (
                  <p className="border-l border-border/70 px-3 py-1 text-xs leading-5 text-muted-foreground">
                    <T>
                      This bot is archived. Unarchive it from the menu to continue the conversation.
                    </T>
                  </p>
                ) : !canOperate ? (
                  <p className="border-l border-border/70 px-3 py-1 text-xs leading-5 text-muted-foreground">
                    <T>You do not have permission to run bots on this environment.</T>
                  </p>
                ) : noModelsConnected ? (
                  <p className="border-l border-border/70 px-3 py-1 text-xs leading-5 text-muted-foreground">
                    <T>
                      No models are connected, so this bot cannot run yet. Connect or enable a
                      provider in settings, then send.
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
                {!archived && poolWarning !== null ? (
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-l border-warning/50 px-3 py-1 text-xs leading-5 text-warning-foreground">
                    <span className="min-w-0">
                      {poolWarning === "disabled" ? (
                        <T>Disabled</T>
                      ) : poolWarning === "failover-off" ? (
                        <>
                          <T>Auto-switch on limit</T>
                          {": "}
                          <T>Disabled</T>
                        </>
                      ) : (
                        gt`${{ eligible: availability?.eligible ?? 0 }} of ${{ total: availability?.total ?? 0 }} accounts available`
                      )}
                    </span>
                    <BotModelPicker
                      environmentId={environmentId}
                      projectId={bot.projectId}
                      value={bot.modelSelection}
                      disabled={!canUpdateBot || savingModel}
                      onChange={(selection) => void setModel(selection)}
                    />
                  </p>
                ) : null}
                {waitingScanShells.map((shell) => (
                  <BotLookAroundScanCard
                    key={shell.id}
                    environmentId={environmentId}
                    shell={shell}
                  />
                ))}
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
                <BotComposer
                  bot={bot}
                  environmentId={environmentId}
                  cwd={
                    workspaceProject !== undefined && workspaceProject.isScratch !== true
                      ? (workspaceProject.workspaceRoot ?? null)
                      : null
                  }
                  disabled={
                    !canOperate || archived || !providersLoaded || noModelsConnected || savingModel
                  }
                  canSetModel={canUpdateBot}
                  onSetModel={setModel}
                  onSend={send}
                  onStartSwarm={isMaster ? startSwarmFromChat : undefined}
                  editorRef={editorRef}
                  replyTo={replyTarget}
                  replyStale={replyTarget !== null && !replyTargetOpen}
                  onCancelReply={() => setReplyTarget(null)}
                />
              </div>
            </div>
          </>
        )}
      </div>
      {openPanel !== null && panelTask !== null && detailLayoutWidth !== null ? (
        isInlinePanel ? (
          <aside
            data-bot-work-panel=""
            className="flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden border-l border-border/60"
            style={{ width: inlinePanelWidth }}
          >
            <BotWorkPanel
              task={panelTask}
              environmentId={environmentId}
              panel={openPanel}
              onPanelChange={changePanel}
              onClose={closePanelWithFocusRestore}
              onFeedback={onFeedback}
              onOpenRoutine={openRoutineSettings}
            />
          </aside>
        ) : (
          <RightPanelSheet
            animationDurationMs={workPanelAnimationMs}
            open
            onClose={closePanelWithFocusRestore}
          >
            <BotWorkPanel
              task={panelTask}
              environmentId={environmentId}
              panel={openPanel}
              onPanelChange={changePanel}
              onClose={closePanelWithFocusRestore}
              onFeedback={onFeedback}
              onOpenRoutine={openRoutineSettings}
            />
          </RightPanelSheet>
        )
      ) : null}
      {search.settings === true ? (
        <BotSettingsSheet
          key={`${environmentId}:${bot.id}`}
          environmentId={environmentId}
          bot={bot}
          initialRoutineId={selectedRoutineId ?? undefined}
          open
          onClose={closePanel}
          animationDurationMs={workPanelAnimationMs}
        />
      ) : null}
      {copyDialogOpen ? (
        <CreateBotDialog
          environmentId={environmentId}
          existingBots={tasksQuery.data?.bots ?? [bot]}
          template={bot}
          onCreated={(created) => {
            setCopyDialogOpen(false);
            void navigate({
              to: "/bots",
              search: { environment: environmentId, bot: created.id },
            });
          }}
          onClose={() => setCopyDialogOpen(false)}
        />
      ) : null}
    </div>
  );
}
