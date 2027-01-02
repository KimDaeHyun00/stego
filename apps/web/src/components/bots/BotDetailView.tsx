import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@stego-dev/client-runtime/state/context-window";
import { settlePromise } from "@stego-dev/client-runtime/state/runtime";
import { deriveWorkspaceMutationId } from "@stego-dev/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  resolveEffectiveAutoCompactWindow,
  type Bot,
  type BotRoutine,
  type BotRoutineId,
  type BotTask,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { workspaceRelativeFilePath } from "@stego-dev/shared/path";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { SettingsIcon, WaypointsIcon } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";

import { isElectron } from "~/env";
import { PREVIEW_PANEL_MIN_WIDTH } from "~/hooks/usePreviewPanelInlineSize";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { observeResize } from "~/lib/observeResize";
import { cn, newMessageId } from "~/lib/utils";
import { usePanelAnimationSettings, usePanelPresence } from "~/panelAnimations";
import {
  botPanelRef,
  hostRightPanel,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import {
  botActivity,
  botComposerDraftKey,
  botComposerParentKey,
  botComposerReplyKey,
  botRuntimeWaits,
  botStandaloneScanShells,
  getBotDraft,
  getBotKind,
  groupBotTasks,
  openBotRequests,
  openHireRequests,
  openLearnRequests,
  patchBotDraft,
  setBotKind,
  useBotOutgoing,
} from "~/state/bots";
import { useMarkBotRepliesSeen } from "~/state/botReplies";
import { useBotSwarmSignals, useHasLiveSwarms } from "~/state/liveSwarms";
import {
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShells,
  useThreadShell,
} from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { readWorktreeBaseBranch } from "~/worktreeRepositoryChoiceStore";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { useKeptPageSearch } from "../KeptPage";
import { dockFloatingPreviewInPanel } from "../preview/agentOpenedPreviews";
import { RightPanelSheet } from "../RightPanelSheet";
import { useSwarmFromChat } from "../swarm/useStartLiveSwarm";
import { Button, InlineButton } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { BotComposer } from "./BotComposer";
import { ChildThreadApprovals } from "../chat/ChildThreadApprovals";
import { hasAvailableCompactionProvider } from "../chat/compaction.logic";
import { WaitingWorkRule } from "../workRules/WorkRuleCard";
import { BotCodeHostNotice } from "./BotCodeHostNotice";
import { BotComposerNotice } from "./BotComposerNotice";
import { BotConversation, type BotConversationHandle } from "./BotConversation";
import {
  answeredTask,
  buildBotConversation,
  firstWorkPanel,
  taskRuns,
  wasTakenBack,
} from "./BotConversation.logic";
import { BotConversationIntro } from "./BotConversationIntro";
import { BotDetailHeader, reportBotActionFailure, type BotSurface } from "./BotDetailHeader";
import { BotEmptyConversation } from "./BotEmptyConversation";
import { BotFilesContext, BotTaskFiles } from "./BotFiles";
import { BotHireCard } from "./BotHireCard";
import type { BotFileKey } from "./botKnowledge.logic";
import { BotLearnCard, BotLearnedLine } from "./BotLearnCard";
import { BotLookAroundScanCard } from "./BotLookAroundScanCard";
import { BotModelPicker } from "./BotModelPicker";
import { BotPlanCard } from "./BotPlanCard";
import { BotPoolNotice } from "./BotPoolNotice";
import { BotQueueDock } from "./BotQueueDock";
import { recipeOfBot } from "./botRecipes";
import { BotRequestCards } from "./BotRequestCards";
import { BotRightPanel } from "./BotRightPanel";
import { BotRoutineOffer } from "./BotRoutineOffer";
import { BotRoutineSummary } from "./BotRoutineSummary";
import { BotSettingsSheet } from "./BotSettingsSheet";
import { BotSwarmPanel } from "./BotSwarmPanel";
import { BotTeamRequests } from "./BotTeamRequests";
import { BotWorkPanel } from "./BotWorkPanel";
import { rememberLastBotId, type BotsSearch } from "./BotsPage";
import { CreateBotDialog } from "./CreateBotDialog";
import {
  newSwarmIdempotencyKey,
  readBotDetailSurface,
  recordSwarmRunId,
  rememberBotDetailSurface,
  rememberSelectedSwarmRunId,
} from "./masterSwarm.logic";
import { useBotDelivery } from "./useBotDelivery";
import { useBotProjectName } from "./useBotProjectName";
import { useBotProviders } from "./useBotProviders";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The routine that a bot's settings open on, when the chat of another bot leads there. */
    botRoutineId?: BotRoutineId;
  }
}

function readRememberedSwarmBaseRef(environmentId: string, botId: string): string {
  try {
    return (
      localStorage.getItem(`t3code:bots:swarm-baseref:${environmentId}:${botId}`)?.trim() ?? ""
    );
  } catch {
    return "";
  }
}

const WORK_PANELS = ["work", "changes", "activity"] as const;

const STOP_DOUBLE_CLICK_MS = 500;

const INLINE_WORK_PANEL_MIN_WIDTH = 280;
const INLINE_WORK_PANEL_MAX_WIDTH = 448;
const INLINE_WORK_PANEL_CHAT_MIN_WIDTH = 400;
const INLINE_WORK_PANEL_LAYOUT_MIN_WIDTH =
  INLINE_WORK_PANEL_MIN_WIDTH + INLINE_WORK_PANEL_CHAT_MIN_WIDTH;
const INLINE_WORK_PANEL_WIDTH_RATIO = 0.34;
const INLINE_FILES_LAYOUT_MIN_WIDTH = PREVIEW_PANEL_MIN_WIDTH + INLINE_WORK_PANEL_CHAT_MIN_WIDTH;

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
                Swarms run on Stego&apos;s background workflow engine to plan tasks, run multiple
                agents in parallel, and resume across steps. It is currently off for this server.
              </T>
            ) : (
              <T>
                Swarms run on Stego&apos;s background workflow engine to plan tasks, run multiple
                agents in parallel, and resume across steps. Turn it on in Settings → Labs →
                Workflows.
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

/**
 * The chat metaphor: the composer is the only way to hand work over, what waits for the bot sits
 * right above it, and everything the two said to each other is one conversation.
 */
export function BotDetailView({
  bot,
  environmentId,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const search = useKeptPageSearch("/_chat/bots");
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
  // Files, pictures and web pages share the right side with the work panel, and cover it while open.
  const panelRef = botPanelRef(environmentId, bot.id);
  const filesPanel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, panelRef),
  );
  const filesOpen = filesPanel.isOpen;
  const filesMaximized = filesOpen && filesPanel.maximized === true;
  const filesSheet = !filesMaximized && (detailLayoutWidth ?? 0) < INLINE_FILES_LAYOUT_MIN_WIDTH;
  const filesInline = filesOpen && !filesSheet;
  const closeFiles = () => useRightPanelStore.getState().close(panelRef);
  const [replyTarget, setReplyTarget] = useState<BotTask | null>(null);
  const [copyDialogOpen, setCopyDialogOpen] = useState(false);
  if (search.action === "copy" && !copyDialogOpen) setCopyDialogOpen(true);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- takes a started action out of the address at once: Back would start it again, and a modal over the page owns the address
  useEffect(() => {
    if (search.action === undefined) return;
    void navigate({ to: "/bots", search: { ...search, action: undefined }, replace: true });
  }, [navigate, search]);
  const [selectedRoutineId, setSelectedRoutineId] = useState<BotRoutineId | null>(
    () => router.state.location.state.botRoutineId ?? null,
  );
  const [selectedFile, setSelectedFile] = useState<BotFileKey | null>(null);
  const headerWorkButtonRef = useRef<HTMLButtonElement | null>(null);
  const workPanelOpenerRef = useRef<HTMLButtonElement | null>(null);
  const restoreWorkPanelFocusRef = useRef(false);
  // Feedback moves focus to the composer itself, so closing the panel must not yank it back.
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const [savingModel, setSavingModel] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [interruptingId, setInterruptingId] = useState<string | null>(null);
  const [compactingContext, setCompactingContext] = useState(false);
  const [resettingContext, setResettingContext] = useState(false);
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const archiveThreadCommand = useOrchestrationCommand(threadEnvironment.archive, {
    reportFailure: false,
  });
  const environmentSettings = useEnvironmentSettings(environmentId);
  const [decision, setDecision] = useState<{
    readonly taskId: string;
    readonly kind: "approve" | "reject";
  } | null>(null);
  const isMaster = bot.role === "master";
  // Chat stays the default surface; the swarm control surface is an explicit, remembered pick.
  const [surface, setSurface] = useState<BotSurface>(
    () => readBotDetailSurface(environmentId, bot.id) ?? "chat",
  );
  // A swarm in the address shows without changing that pick, so Back leads to where it came from.
  const askedSwarm = search.swarm ?? null;
  const askedMember = search.member ?? null;
  const swarmSurface = isMaster && (surface === "swarm" || askedSwarm !== null);
  const enqueueTask = useAtomCommand(serverEnvironment.enqueueBotTask, {
    label: "bot task enqueue",
    reportFailure: false,
  });
  const cancelTask = useAtomCommand(serverEnvironment.cancelBotTask, {
    label: "bot task cancel",
    reportFailure: false,
  });
  const stopBot = useAtomCommand(serverEnvironment.stopBot, {
    label: "bot stop",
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
  const runRoutineNow = useAtomCommand(serverEnvironment.runBotRoutineNow, {
    label: "bot routine run again",
    reportFailure: false,
  });
  const startMasterSwarm = useAtomCommand(serverEnvironment.startMasterSwarm, {
    label: "master swarm start",
    reportFailure: false,
  });
  const canOperate = useAtomValue(serverEnvironment.enqueueBotTask.permissionAtom(environmentId));
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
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
  const liveSwarms = serverConfig?.environment.capabilities.liveSwarms === true;
  const hasLiveSwarms = useHasLiveSwarms(environmentId, bot.id);
  const swarmSignal = useBotSwarmSignals(environmentId).get(bot.id);
  const repliesEnabled = serverConfig?.environment.capabilities.botTaskReplies === true;
  const stopsWork = serverConfig?.environment.capabilities.botStop === true;
  const canReply = canOperate && repliesEnabled && bot.archivedAt === null;
  const workspaceProject = useProjects().find(
    (project) => project.environmentId === environmentId && project.id === bot.projectId,
  );
  const {
    loaded: providersLoaded,
    entries: instanceEntries,
    noneConnected: noModelsConnected,
  } = useBotProviders(environmentId, bot.projectId);
  const poolId = bot.modelSelection?.poolId;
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
  const botTasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.botId === bot.id);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- remembers the last opened bot per environment for bare /bots visits
  useEffect(() => {
    rememberLastBotId(environmentId, bot.id);
  }, [environmentId, bot.id]);
  // Opening pushes a new address; switching tabs or closing replaces it, so only the initial
  // open becomes a back stop.
  const inspectTask = (task: BotTask) => {
    closeFiles();
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: bot.id,
        task: task.id,
        panel: firstWorkPanel(task),
      },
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
  /** The page underneath: the swarm the address names, or else the conversation. */
  const pageSearch = {
    environment: environmentId,
    bot: bot.id,
    ...(selectedTaskId !== null ? { task: selectedTaskId } : {}),
    ...(askedSwarm !== null ? { swarm: askedSwarm } : {}),
    ...(askedMember !== null ? { member: askedMember } : {}),
  };
  const closePanel = () => {
    setSelectedRoutineId(null);
    setSelectedFile(null);
    void navigate({ to: "/bots", search: pageSearch, replace: true });
  };
  const pickSurface = (next: BotSurface) => {
    setSurface(next);
    rememberBotDetailSurface(environmentId, bot.id, next);
    if (askedSwarm !== null) {
      const { swarm: _swarm, member: _member, ...rest } = pageSearch;
      void navigate({ to: "/bots", search: rest, replace: true });
    } else if (next === "swarm" && (openPanel !== null || search.settings === true)) closePanel();
  };
  const openSwarm = (swarm: string, member: string | null = null) => {
    rememberSelectedSwarmRunId(environmentId, bot.id, swarm);
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: bot.id,
        swarm,
        ...(member === null ? {} : { member }),
      },
      // Going through the swarms of a list or the people of one swarm is one visit to them.
      replace: swarmSurface && (askedMember !== null || member === null),
    });
  };
  const askSwarm = (swarm: string | null, member: string | null) => {
    if (swarm !== null) openSwarm(swarm, member);
    else if (askedSwarm !== null) pickSurface("swarm");
  };
  const startLiveSwarm = useSwarmFromChat({
    bot,
    environmentId,
    onStarted: (swarm) => openSwarm(swarm.id),
  });
  // Settings and the work panel never share the screen: opening one navigates the other away,
  // and closePanel's search drops both params, so it closes whichever surface is open.
  const navigateToSettings = () => {
    closeFiles();
    void navigate({
      to: "/bots",
      search: { ...pageSearch, settings: true },
    });
  };
  const openSettings = () => {
    setSelectedRoutineId(null);
    setSelectedFile(null);
    navigateToSettings();
  };
  const openRoutineSettings = (id: BotRoutineId) => {
    setSelectedRoutineId(id);
    setSelectedFile(null);
    navigateToSettings();
  };
  const openRoutine = (routine: BotRoutine) => {
    if (routine.botId === bot.id) return openRoutineSettings(routine.id);
    void navigate({
      to: "/bots",
      search: { environment: environmentId, bot: routine.botId, settings: true },
      state: { botRoutineId: routine.id },
    });
  };
  const openFileSettings = (file: BotFileKey) => {
    setSelectedRoutineId(null);
    setSelectedFile(file);
    navigateToSettings();
  };
  const parentKey = botComposerParentKey(environmentId, bot.id);
  const outgoing = useBotOutgoing(parentKey);
  const conversation = buildBotConversation(
    botTasks,
    outgoing,
    archived,
    tasksQuery.data?.joined?.filter((task) => task.botId === bot.id),
  );
  const conversationRef = useRef<BotConversationHandle | null>(null);
  const delivery = useBotDelivery({
    environmentId,
    botId: bot.id,
    latestOrdinal: botTasks.reduce((latest, task) => Math.max(latest, task.ordinal), 0),
  });
  // A question answered anywhere — here or on another device — is no longer answerable. The
  // target is never silently dropped: the draft survives aimed at a visibly closed door until
  // the owner cancels, because re-targeting it as a normal message would send the wrong words
  // to the wrong place.
  const waitingRequests = openBotRequests(botTasks);
  const replyTargetOpen =
    replyTarget !== null && waitingRequests.some((task) => task.id === replyTarget.id);
  const groups = groupBotTasks(botTasks);
  const { actives } = groups;
  const occupying = actives[0] ?? null;
  // Between two turns nothing runs for an instant, and Stop must not blink away for it.
  const stoppable = occupying ?? conversation.starting;
  const finished = groups.finished.filter((task) => task.kind === "task" && !wasTakenBack(task));

  // The running turn's account and model, read from the thread shell — the server's actual
  // decision, never an assumption about what the bot would use.
  const runningTask = actives.find((task) => task.threadId !== null) ?? null;
  const { active: panelMotion, durationMs: workPanelAnimationMs } = usePanelAnimationSettings();
  useMarkBotRepliesSeen(environmentId, bot.id, botTasks, !swarmSurface);

  // The panel inspects the turn the URL names, be it work or chat. Without one the header opens the
  // running task or the latest work item, so it offers nothing for a bot that only chatted.
  const workTasks = botTasks.filter((task) => task.kind !== "chat");
  const urlSelectedTask =
    selectedTaskId !== null ? (botTasks.find((task) => task.id === selectedTaskId) ?? null) : null;
  const latestWorkTask = workTasks.reduce<BotTask | null>(
    (best, task) =>
      wasTakenBack(task) || (best !== null && task.ordinal <= best.ordinal) ? best : task,
    null,
  );
  const headerTask =
    runningTask !== null && runningTask.kind !== "chat" ? runningTask : latestWorkTask;
  // A URL naming foreign work is not a silent invitation to inspect whatever ran latest: only a
  // selection that actually resolves opens the panel.
  const panelTask =
    openPanel !== null ? (selectedTaskId !== null ? urlSelectedTask : headerTask) : null;
  // What the panel showed stays in it while it slides shut. A plain string, because the hook takes
  // any new identity for a new value.
  const workKey =
    openPanel === null || panelTask === null || filesOpen ? null : `${openPanel}:${panelTask.id}`;
  const { value: shownWorkKey } = usePanelPresence(
    workKey !== null,
    workKey,
    panelMotion,
    bot.id,
    workPanelAnimationMs,
  );
  const shownPanel = WORK_PANELS.find((panel) => shownWorkKey?.startsWith(`${panel}:`)) ?? null;
  const shownTask =
    shownPanel === null
      ? null
      : (botTasks.find((task) => shownWorkKey === `${shownPanel}:${task.id}`) ?? null);
  const runningShell = useThreadShell(
    runningTask?.threadId != null ? { environmentId, threadId: runningTask.threadId } : null,
  );
  const allShells = useQuietThreadShells();
  const waitShells = runningShell !== null ? [...allShells, runningShell] : allShells;
  const activity = botActivity(
    botTasks,
    botRuntimeWaits(waitShells, environmentId),
    bot.id,
    swarmSignal,
    tasksQuery.data?.suggestions,
  );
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
  const latestContextTask =
    runningTask ??
    botTasks
      .filter((task) => task.kind !== "review" && task.threadId !== null)
      .reduce<BotTask | null>(
        (latest, task) => (latest === null || task.ordinal > latest.ordinal ? task : latest),
        null,
      );
  const contextThreadId = latestContextTask?.threadId ?? null;
  const fileThreadRef =
    contextThreadId === null ? panelRef : scopeThreadRef(environmentId, contextThreadId);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- registers this page's panel as the one where the files and links of the bot's thread open
  useEffect(() => hostRightPanel(fileThreadRef, panelRef), [fileThreadRef, panelRef]);
  const contextShell = useThreadShell(
    contextThreadId !== null ? { environmentId, threadId: contextThreadId } : null,
  );
  const contextProjection = useQuietThreadProjection(
    contextThreadId !== null ? { environmentId, threadId: contextThreadId } : null,
  );
  const workspaceMutationId =
    contextProjection === null
      ? null
      : deriveWorkspaceMutationId(contextProjection.projection.visibleTurnItems, null);
  const contextThreadActive = contextShell !== null && contextShell.archivedAt === null;
  const contextActiveProviderThread =
    contextProjection !== null
      ? (contextProjection.projection.providerThreads.find(
          (providerThread) =>
            providerThread.id === contextProjection.projection.thread.activeProviderThreadId,
        ) ?? null)
      : null;
  const botContextWindow =
    contextThreadActive && contextProjection !== null
      ? deriveLatestContextWindowSnapshot(
          contextProjection.projection.visibleTurnItems,
          latestProviderTurnTokenUsage(
            contextProjection.projection.providerTurns,
            contextProjection.projection,
            contextActiveProviderThread,
          ),
          contextActiveProviderThread,
        )
      : null;
  const contextProviderEntry =
    contextShell !== null
      ? (instanceEntries.find((entry) => entry.instanceId === contextShell.providerInstanceId) ??
        null)
      : null;
  const botEffectiveAutoCompact = resolveEffectiveAutoCompactWindow(
    contextShell?.modelSelection ?? bot.modelSelection,
    environmentSettings,
    contextShell?.providerInstanceId ?? bot.modelSelection?.instanceId ?? null,
  );
  const botCompactionRunning =
    compactingContext ||
    (contextProjection?.projection.visibleTurnItems.some(
      ({ item }) =>
        item.type === "compaction" &&
        item.status === "running" &&
        (contextActiveProviderThread === null ||
          item.providerThreadId === contextActiveProviderThread.id),
    ) ??
      false);
  // "Account switched" is a fact about the run chain, never a guess: only when the active run
  // continues an earlier one and the accounts actually differ. A same-account resume after a
  // reset wait says nothing.
  const runningSwitchedAccount = (() => {
    if (runningProjection === null || runningTask === null) return false;
    const runs = taskRuns(
      runningProjection.projection.runs,
      runningTask.id,
      runningProjection.projection.messages,
    );
    const activeRun =
      runs.find((run) => run.status === "running" || run.status === "queued") ?? runs.at(-1);
    if (activeRun?.usageLimitContinuationOfRunId == null) return false;
    const prior = runningProjection.projection.runs.find(
      (run) => run.id === activeRun.usageLimitContinuationOfRunId,
    );
    return prior !== undefined && prior.providerInstanceId !== activeRun.providerInstanceId;
  })();

  /** The same on a server that does not know live swarms yet. */
  const startSwarmFromChat = async (
    goal: string,
    files: ReturnType<typeof getBotDraft>["attachments"],
  ): Promise<boolean> => {
    const trimmedGoal = goal.trim();
    if (files.length > 0) {
      toastManager.add({
        type: "warning",
        title: gt`A swarm on this server takes no files. Remove them to start it.`,
      });
      return false;
    }
    if (trimmedGoal.length === 0) {
      toastManager.add({
        type: "warning",
        title: gt`Add a goal after /stgswarm to start a swarm.`,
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
        title: gt`Only a captain can start a swarm.`,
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
        title: gt`The captain needs a model selection. Pick a model, account pool, or fallback chain for this bot first.`,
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
      return;
    }
    conversationRef.current?.scrollToEnd();
  };

  const focusComposer = () => {
    requestAnimationFrame(() => editorRef.current?.focusAtEnd());
  };

  // File feedback lands in the active kind's draft and never sends itself; the panel closes
  // because the composer is where the sentence gets finished.
  const onFeedback = (fileName: string, selectedLines?: string) => {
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
    focusComposer();
  };

  /** A starter fills the composer and never sends itself: it is a first line to finish. */
  const pickStarter = (prompt: string, kind = getBotKind(parentKey)) => {
    setBotKind(parentKey, kind);
    patchBotDraft(botComposerDraftKey(environmentId, bot.id, kind), {
      text: prompt,
      cursor: prompt.length,
    });
    focusComposer();
  };

  const openFinished = (task: BotTask) => {
    if (surface === "swarm") {
      setSurface("chat");
      rememberBotDetailSurface(environmentId, bot.id, "chat");
    }
    // The address may name this task already, and then nothing else would move.
    conversationRef.current?.showTask(task.id);
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: bot.id,
        task: task.id,
        ...(openPanel !== null ? { panel: openPanel } : {}),
      },
    });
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
    if (openPanel === null || !isInlinePanel || filesOpen) return;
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
  }, [openPanel, isInlinePanel, filesOpen, closePanelWithFocusRestore]);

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
    if (interruptingId !== null || (task.threadId === null && !stopsWork)) return;
    setInterruptingId(task.id);
    const [result] = await Promise.all([
      stopsWork
        ? stopBot({ environmentId, input: { id: bot.id, taskId: task.id } })
        : task.threadId === null
          ? null
          : interruptThreadTurn({ environmentId, input: { threadId: task.threadId } }),
      // The next message in line starts at once; a double click must not stop that one too.
      new Promise((resolve) => setTimeout(resolve, STOP_DOUBLE_CLICK_MS)),
    ]);
    setInterruptingId(null);
    if (result !== null && result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not stop the work.`);
    }
  };
  const stop = (task: BotTask) => {
    void (task.status === "queued" && !stopsWork ? cancel(task) : interrupt(task));
  };
  const stopAll = async () => {
    const result = await stopBot({ environmentId, input: { id: bot.id } });
    reportBotActionFailure(result, gt`Could not stop the work.`);
  };

  // A decision that went through keeps its card busy until the task's new status arrives.
  const approve = async (task: BotTask, editedPlan: string | undefined) => {
    if (decision?.taskId === task.id) return;
    setDecision({ taskId: task.id, kind: "approve" });
    const result = await approveTask({
      environmentId,
      input: { id: task.id, ...(editedPlan === undefined ? {} : { plan: editedPlan }) },
    });
    if (result._tag !== "Success") {
      setDecision(null);
      reportBotActionFailure(result, gt`Could not approve the plan.`);
    }
  };

  const reject = async (task: BotTask) => {
    if (decision?.taskId === task.id) return;
    setDecision({ taskId: task.id, kind: "reject" });
    const result = await rejectTask({ environmentId, input: { id: task.id } });
    if (result._tag !== "Success") {
      setDecision(null);
      reportBotActionFailure(result, gt`Could not reject the plan.`);
    }
  };

  const projectName = useBotProjectName(environmentId);
  const workspaceLabel = bot.role === "chief" ? gt`All projects` : projectName(bot.projectId);
  const workspaceRoot =
    workspaceProject !== undefined && workspaceProject.isScratch !== true
      ? (workspaceProject.workspaceRoot ?? undefined)
      : undefined;
  const canWrite = canOperate && !archived;
  const botThreadSupportsCompaction =
    contextProviderEntry !== null &&
    hasAvailableCompactionProvider({
      providers: instanceEntries,
      driverKind: contextProviderEntry.driverKind,
      instanceId: contextProviderEntry.instanceId,
      lockedInstanceId: contextProviderEntry.instanceId,
    });
  const canCompactBotContext =
    canWrite &&
    occupying === null &&
    contextThreadId !== null &&
    contextThreadActive &&
    botThreadSupportsCompaction &&
    !botCompactionRunning &&
    !resettingContext;
  const canResetBotContext =
    canWrite &&
    occupying === null &&
    contextThreadId !== null &&
    contextThreadActive &&
    !botCompactionRunning &&
    !resettingContext;

  const compactBotContext = async () => {
    if (!canCompactBotContext || contextThreadId === null || contextShell === null) return;
    setCompactingContext(true);
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: contextThreadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: "/compact",
          attachments: [],
        },
        modelSelection: contextShell.modelSelection,
        runtimeMode: contextShell.runtimeMode,
        interactionMode: contextShell.interactionMode,
      },
    });
    setCompactingContext(false);
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not compact the bot's context.`);
    }
  };

  const resetBotContext = async () => {
    if (!canResetBotContext || contextThreadId === null) return;
    setResettingContext(true);
    const result = await archiveThreadCommand({
      environmentId,
      input: { threadId: contextThreadId },
    });
    setResettingContext(false);
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not start a fresh context.`);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Started a fresh context`,
      description: gt`The next message to ${{ bot: bot.name }} will open a clean thread.`,
    });
  };
  /** A routine runs again as one: what a bot wrote there must not turn into the owner's words. */
  const tryAgain = async (task: BotTask) => {
    if (task.routineId === undefined) return delivery.askAgain(task);
    const result = await runRoutineNow({ environmentId, input: { id: task.routineId } });
    reportBotActionFailure(result, gt`Could not run the routine.`);
  };
  const renderPlan = (task: BotTask) => (
    <BotPlanCard
      task={task}
      deciding={decision?.taskId === task.id ? decision.kind : null}
      canDecide={canOperate}
      onApprove={(next, editedPlan) => void approve(next, editedPlan)}
      onReject={(next) => void reject(next)}
    />
  );
  const suggestions = tasksQuery.data?.suggestions ?? [];
  const hireRequests = openHireRequests(suggestions).filter((request) => request.botId === bot.id);
  const learnRequests = openLearnRequests(suggestions).filter(({ botId }) => botId === bot.id);
  const learnRequest = learnRequests[0];
  const learned = tasksQuery.data?.learned ?? [];
  const renderLearned = (task: BotTask) => {
    const lines = learned.flatMap((entry) =>
      entry.learn?.forTaskId === task.id
        ? [
            <BotLearnedLine
              key={entry.id}
              environmentId={environmentId}
              entry={entry}
              onOpen={openFileSettings}
            />,
          ]
        : [],
    );
    return lines.length === 0 ? null : lines;
  };
  const recipe = recipeOfBot(bot, messages);
  const inlinePanelOpen = workKey !== null && isInlinePanel;

  const workPanel =
    shownPanel === null || shownTask === null || detailLayoutWidth === null ? null : (
      <BotTaskFiles environmentId={environmentId} threadId={shownTask.threadId}>
        <BotWorkPanel
          bot={bot}
          task={shownTask}
          allTasks={tasksQuery.data?.tasks}
          environmentId={environmentId}
          workspaceRoot={workspaceRoot}
          waitingOnOwner={waitingRequests.some((task) => task.id === shownTask.id)}
          inline={isInlinePanel}
          panel={shownPanel}
          onPanelChange={changePanel}
          onClose={closePanelWithFocusRestore}
          onFeedback={onFeedback}
          onOpenRoutine={openRoutineSettings}
        />
      </BotTaskFiles>
    );

  const page = (
    <div
      ref={detailLayoutRef}
      data-bot-detail-layout=""
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      <div
        data-bot-detail-main=""
        inert={filesMaximized}
        className={cn(
          "flex min-h-0 min-w-0 flex-col overflow-hidden",
          filesMaximized ? "w-0 flex-none" : "flex-1",
        )}
      >
        <BotDetailHeader
          bot={bot}
          environmentId={environmentId}
          activity={activity}
          workingSince={occupying?.startedAt ?? null}
          switchedAccount={runningSwitchedAccount}
          runningOn={
            runningShell === null
              ? null
              : {
                  instance: runningInstance?.displayName ?? runningShell.providerInstanceId,
                  model: runningShell.modelSelection.model,
                }
          }
          workspaceLabel={workspaceLabel}
          surface={swarmSurface ? "swarm" : "chat"}
          onPickSurface={
            !isMaster
              ? null
              : (next) => {
                  if (next !== (swarmSurface ? "swarm" : "chat")) pickSurface(next);
                }
          }
          finished={finished}
          allTasks={tasksQuery.data?.tasks ?? []}
          onOpenFinished={openFinished}
          workOpen={headerTask === null || swarmSurface ? null : openPanel !== null && !filesOpen}
          workButtonRef={headerWorkButtonRef}
          onToggleWork={() => {
            if (openPanel !== null && filesOpen) closeFiles();
            else if (openPanel !== null) closePanel();
            else if (headerTask !== null) {
              workPanelOpenerRef.current = headerWorkButtonRef.current;
              inspectTask(urlSelectedTask ?? headerTask);
            }
          }}
          onToggleFiles={
            filesInline
              ? null
              : () => {
                  useRightPanelStore.getState().toggleVisibility(panelRef);
                  dockFloatingPreviewInPanel(panelRef);
                }
          }
          settingsOpen={search.settings === true}
          onToggleSettings={() => {
            if (search.settings === true) closePanel();
            else openSettings();
          }}
          onOpenSettings={openSettings}
          onCopyBot={() => setCopyDialogOpen(true)}
          reserveWindowControls={isElectron && !inlinePanelOpen && !filesInline}
        />
        {swarmSurface ? (
          serverConfig == null ? (
            <SwarmWorkflowsLoading />
          ) : workflowsEnabledForView || liveSwarms ? (
            <BotSwarmPanel
              bot={bot}
              environmentId={environmentId}
              workspaceProject={workspaceProject}
              workspaceLabel={workspaceLabel}
              workspaceRoot={workspaceRoot}
              liveSwarms={liveSwarms}
              workflows={workflowsEnabledForView}
              workflowsOff={<SwarmWorkflowsDisabled environmentId={environmentId} />}
              canOperate={canStartMasterSwarm}
              providersLoaded={providersLoaded}
              noModelsConnected={noModelsConnected}
              asked={askedSwarm}
              askedMember={askedMember}
              onAsk={askSwarm}
            />
          ) : (
            <SwarmWorkflowsDisabled environmentId={environmentId} />
          )
        ) : (
          <div className="chat-pane flex min-h-0 flex-1 flex-col">
            {tasksQuery.isPending && tasksQuery.data === null ? (
              <div className="flex min-h-0 flex-1 items-center justify-center px-5 sm:px-6">
                <Spinner size="sm" />
              </div>
            ) : conversation.items.length > 0 ||
              conversation.waiting.length > 0 ||
              hasLiveSwarms ? (
              <BotConversation
                ref={conversationRef}
                bot={bot}
                conversation={conversation}
                tasks={botTasks}
                environmentId={environmentId}
                activity={activity}
                roster={tasksQuery.data?.bots ?? []}
                allTasks={tasksQuery.data?.tasks ?? []}
                routines={tasksQuery.data?.routines ?? []}
                selectedTaskId={selectedTaskId}
                canReply={canReply}
                onReply={(task) => {
                  setReplyTarget(task);
                  if (openPanel !== null) closePanel();
                  focusComposer();
                }}
                onRetry={canWrite ? (task) => void tryAgain(task) : undefined}
                onStop={canOperate ? stop : undefined}
                stoppingTaskId={interruptingId ?? cancellingId}
                onPromoteToTask={canWrite ? (task) => void promoteToTask(task) : undefined}
                onViewWork={(task, opener) => {
                  workPanelOpenerRef.current = opener;
                  inspectTask(task);
                }}
                onOpenSwarm={openSwarm}
                onRetrySend={delivery.retry}
                onEditUnsent={(message) => {
                  const question = waitingRequests.find(
                    (task) => task.id === message.replyToTaskId,
                  );
                  delivery.editUnsent(message, question !== undefined);
                  setReplyTarget(question ?? null);
                  focusComposer();
                }}
                onDiscardUnsent={delivery.discard}
                renderPlan={renderPlan}
                renderLearned={renderLearned}
                onOpenRoutine={openRoutine}
              >
                <BotConversationIntro bot={bot} />
              </BotConversation>
            ) : (
              <BotEmptyConversation
                environmentId={environmentId}
                bot={bot}
                activity={activity}
                canWrite={canWrite}
                onPickStarter={pickStarter}
              >
                <BotRoutineSummary
                  environmentId={environmentId}
                  botId={bot.id}
                  onOpenRoutine={openRoutineSettings}
                />
              </BotEmptyConversation>
            )}

            <div className="shrink-0 px-3 pt-1 pb-3 sm:px-5 sm:pb-4">
              <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2">
                {archived ? (
                  <BotComposerNotice>
                    <T>
                      This bot is archived. Unarchive it from the menu to continue the conversation.
                    </T>
                  </BotComposerNotice>
                ) : readOnly ? (
                  <BotComposerNotice>
                    <T>You do not have permission to run bots on this environment.</T>
                  </BotComposerNotice>
                ) : noModelsConnected ? (
                  <BotComposerNotice>
                    <T>
                      No models are connected, so this bot cannot run yet. Connect or enable a
                      provider in settings, then send.
                    </T>{" "}
                    <InlineButton
                      onClick={() =>
                        void navigate({ to: "/settings/providers", search: { environmentId } })
                      }
                    >
                      <T>Open provider settings</T>
                    </InlineButton>
                  </BotComposerNotice>
                ) : null}
                {!archived && workspaceProject !== undefined && recipe?.readsCodeHost === true ? (
                  <BotCodeHostNotice environmentId={environmentId} project={workspaceProject} />
                ) : null}
                {!archived && poolId !== undefined ? (
                  <BotPoolNotice
                    environmentId={environmentId}
                    poolId={poolId}
                    picker={
                      <BotModelPicker
                        framed
                        popupSide="top"
                        environmentId={environmentId}
                        projectId={bot.projectId}
                        value={bot.modelSelection}
                        disabled={!canUpdateBot || savingModel}
                        onChange={(selection) => void setModel(selection)}
                      />
                    }
                  />
                ) : null}
                {waitingScanShells.map((shell) => (
                  <BotLookAroundScanCard
                    key={shell.id}
                    environmentId={environmentId}
                    botName={bot.name}
                    shell={shell}
                  />
                ))}
                {/* No running turn shows these: a helper can go on after its turn is over. */}
                {activity.standaloneWaits.map(({ id }) => {
                  const threadRef = scopeThreadRef(environmentId, id);
                  return (
                    <Fragment key={id}>
                      {waitingScanShells.some((shell) => shell.id === id) ? null : (
                        <BotRequestCards threadRef={threadRef} botName={bot.name} taskId={null} />
                      )}
                      <ChildThreadApprovals threadRef={threadRef} />
                    </Fragment>
                  );
                })}
                {archived ? null : bot.role === "chief" ? (
                  <BotTeamRequests
                    environmentId={environmentId}
                    chief={bot}
                    bots={tasksQuery.data?.bots ?? []}
                    tasks={tasksQuery.data?.tasks ?? []}
                    suggestions={suggestions}
                    canDecide={canOperate}
                    renderPlan={renderPlan}
                  />
                ) : hireRequests.length === 0 ? null : (
                  <div className="flex max-h-[min(28rem,45dvh)] min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain">
                    {hireRequests.map((request) => (
                      <BotHireCard
                        key={request.id}
                        environmentId={environmentId}
                        request={request}
                        bot={bot}
                        bots={tasksQuery.data?.bots ?? []}
                        canDecide={canOperate}
                      />
                    ))}
                  </div>
                )}
                {/* One at a time, so that they never push the conversation away. */}
                {archived || bot.role === "chief" || learnRequest === undefined ? null : (
                  <BotLearnCard
                    key={learnRequest.id}
                    environmentId={environmentId}
                    request={learnRequest}
                    bot={bot}
                    canDecide={canOperate}
                    count={learnRequests.length}
                  />
                )}
                {archived || (bot.role !== "chief" && learnRequest !== undefined) ? null : (
                  <WaitingWorkRule environmentId={environmentId} saidIn={{ botId: bot.id }} />
                )}
                {canWrite ? (
                  <BotRoutineOffer
                    environmentId={environmentId}
                    bot={bot}
                    routines={tasksQuery.data?.routines ?? []}
                    tasks={botTasks}
                  />
                ) : null}
                <BotQueueDock
                  waiting={conversation.waiting}
                  botName={bot.name}
                  onHold={archived}
                  environmentId={environmentId}
                  cancellingId={cancellingId}
                  onCancel={canOperate ? (task) => void cancel(task) : undefined}
                  onStopAll={canOperate && stopsWork ? () => void stopAll() : undefined}
                />
                <BotComposer
                  bot={bot}
                  environmentId={environmentId}
                  opensWork={
                    !contextThreadActive && occupying === null && conversation.waiting.length === 0
                  }
                  // After a reset the next message starts a thread that knows nothing of the answer.
                  answeredTask={
                    contextThreadActive
                      ? answeredTask(conversation, tasksQuery.data?.tasks ?? [])
                      : null
                  }
                  cwd={workspaceRoot ?? null}
                  disabled={
                    !canOperate || archived || !providersLoaded || noModelsConnected || savingModel
                  }
                  canSetModel={canUpdateBot}
                  onSetModel={setModel}
                  onSend={(message) => {
                    delivery.send(message);
                    conversationRef.current?.scrollToEnd();
                  }}
                  onStartSwarm={
                    !isMaster ? undefined : liveSwarms ? startLiveSwarm : startSwarmFromChat
                  }
                  contextWindow={botContextWindow}
                  effectiveAutoCompactLimit={botEffectiveAutoCompact}
                  canCompact={canCompactBotContext}
                  compacting={botCompactionRunning}
                  onCompact={() => void compactBotContext()}
                  canResetContext={canResetBotContext}
                  resettingContext={resettingContext}
                  onResetContext={() => void resetBotContext()}
                  // Its Stop says that it stops for as long as this work is there, while the one of
                  // the next work has to sit out the double click.
                  runningTask={
                    canOperate &&
                    (interruptingId === null || interruptingId === stoppable?.id) &&
                    cancellingId !== stoppable?.id
                      ? stoppable
                      : null
                  }
                  onStop={stop}
                  editorRef={editorRef}
                  replyTo={replyTarget}
                  replyStale={replyTarget !== null && !replyTargetOpen}
                  onCancelReply={() => setReplyTarget(null)}
                />
              </div>
            </div>
          </div>
        )}
      </div>
      {workPanel === null ? null : isInlinePanel ? (
        <aside
          data-bot-work-panel=""
          inert={!inlinePanelOpen}
          className="flex min-h-0 min-w-0 shrink-0 justify-end overflow-clip border-l border-border/60 [[data-panel-animations=true]_&]:transition-[width] [[data-panel-animations=true]_&]:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:ease-out [[data-panel-animations=true]_&]:starting:w-0!"
          style={{ width: inlinePanelOpen ? inlinePanelWidth : 0 }}
        >
          {/* It keeps its full width, so sliding uncovers it instead of rewrapping its text. */}
          <div
            className="flex min-h-0 shrink-0 flex-col"
            style={{ width: Math.max(0, inlinePanelWidth - 1) }}
          >
            {workPanel}
          </div>
        </aside>
      ) : (
        <RightPanelSheet
          animationDurationMs={workPanelAnimationMs}
          open={workKey !== null}
          onClose={closePanelWithFocusRestore}
        >
          {workPanel}
        </RightPanelSheet>
      )}
      {detailLayoutWidth === null ? null : (
        <BotRightPanel
          panelRef={panelRef}
          fileThreadRef={fileThreadRef}
          project={workspaceProject ?? null}
          sheet={filesSheet}
          maximized={filesMaximized}
          workspaceMutationId={workspaceMutationId}
        />
      )}
      {search.settings === true ? (
        <BotSettingsSheet
          key={`${environmentId}:${bot.id}`}
          environmentId={environmentId}
          bot={bot}
          initialRoutineId={selectedRoutineId ?? undefined}
          initialFile={selectedFile ?? undefined}
          startsOnName={search.action === "rename"}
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
  return (
    <BotFilesContext value={{ threadRef: fileThreadRef, cwd: workspaceProject?.workspaceRoot }}>
      {page}
    </BotFilesContext>
  );
}
