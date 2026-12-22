import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@stego-dev/client-runtime/state/runtime";
import {
  buildWorkflowFeed,
  buildWorkflowTimeline,
  readWorkflowQuestion,
  workflowRunNow,
  workflowRunState,
  workflowStepTime,
  type WorkflowRunNode,
  type WorkflowRunTone,
} from "@stego-dev/client-runtime/workflows";
import { secondTick } from "@stego-dev/client-runtime/clock";
import type { EnvironmentProject } from "@stego-dev/client-runtime/state/models";
import {
  EnvironmentId,
  ThreadId,
  type Bot,
  type ProviderDriverKind,
  type ProviderFailoverChainConfig,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderPoolConfig,
  type ProviderPoolId,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowStep,
} from "@stego-dev/contracts";
import { formatModelSlugName } from "@stego-dev/shared/model";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  CheckIcon,
  CircleStopIcon,
  CopyIcon,
  ExternalLinkIcon,
  ListTreeIcon,
  PlayIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";

import { requestConfirmDialog } from "../../confirmDialog";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { poolDisplayName } from "~/providerPools";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useNowMinute } from "../../hooks/useNowMinute";
import ChatMarkdown from "../ChatMarkdown";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { WorkflowRunDiagram } from "../workflows/WorkflowRunDiagram";
import {
  MASTER_SWARM_APPROVE_ASK,
  isMasterSwarmRunOfBot,
  masterSwarmDisplayTitle,
  masterSwarmQuestionBotId,
  masterSwarmRunsOfBot,
  masterSwarmStepRole,
  newSwarmIdempotencyKey,
  readRecordedSwarmRunIds,
  readSelectedSwarmRunId,
  readSwarmPlanData,
  readSwarmRunIntegration,
  readSwarmRunJobCounts,
  readSwarmRunResult,
  type SwarmIntegrationView,
  type SwarmPlanDataView,
  type SwarmPlanModelView,
  type SwarmRunJobCounts,
  recordSwarmRunId,
  rememberSelectedSwarmRunId,
  swarmJobIdFromStepName,
} from "./masterSwarm.logic";

// List and detail share one row below this width; side by side above it.
const SWARM_WIDE_LAYOUT_MIN_WIDTH = 640;

const never = () => () => {};
const noTick = () => 0;

function useNowMs(): number {
  return Date.parse(`${useNowMinute()}:00.000Z`);
}

/** The clock a run is told by: to the second while it is under way, to the minute after. */
function useRunNowMs(live: boolean): number {
  const minute = useNowMs();
  const second = useSyncExternalStore(
    live ? secondTick.subscribe : never,
    live ? secondTick.getSnapshot : noTick,
    live ? secondTick.getSnapshot : noTick,
  );
  return live ? second : minute;
}

// The thread list's own colours for the same states, so a run reads like a thread does.
const RUN_TONE_DOT: Record<WorkflowRunTone, string> = {
  input: "border-warning bg-warning",
  failed: "border-destructive bg-destructive",
  working: "border-info bg-info",
  quiet: "border-muted-foreground/50 bg-background",
  done: "border-transparent bg-muted-foreground/45",
};

function swarmJobCountsSummary(counts: SwarmRunJobCounts, gt: ReturnType<typeof useGT>): string {
  const parts = [gt`${{ done: counts.done }} of ${{ total: counts.total }} jobs done`];
  if (counts.failed > 0) parts.push(gt`${{ count: counts.failed }} failed`);
  if (counts.blocked > 0) parts.push(gt`${{ count: counts.blocked }} blocked`);
  return parts.join(" · ");
}

function swarmRunTone(
  base: WorkflowRunTone,
  counts: SwarmRunJobCounts | null,
  integration: SwarmIntegrationView | null = null,
): WorkflowRunTone {
  if (counts !== null && counts.failed > 0) return "failed";
  if (integration?.status === "conflict" || integration?.status === "blocked") return "input";
  if (counts !== null && counts.blocked > 0) return "input";
  return base;
}

function swarmIntegrationListSummary(
  integration: SwarmIntegrationView,
  gt: ReturnType<typeof useGT>,
): string {
  switch (integration.status) {
    case "merged":
      return gt`integration merged`;
    case "unchanged":
      return gt`integration unchanged`;
    case "blocked":
      return gt`integration blocked`;
    case "conflict":
      return swarmIntegrationPathsLabel(integration, gt);
  }
}

function reportSwarmFailure(result: AtomCommandResult<unknown, unknown>, fallback: string) {
  if (isAtomCommandInterrupted(result)) return;
  if (result._tag !== "Failure") return;
  const failure = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title: failure instanceof Error ? failure.message : fallback,
  });
}

/** Why the composer cannot start a swarm, in the order a person would ask about them. */
type SwarmComposerBlock =
  | "archived"
  | "permission"
  | "project"
  | "models-loading"
  | "no-models"
  | "model-selection";

function swarmComposerBlock(input: {
  readonly archived: boolean;
  readonly canOperate: boolean;
  readonly hasProject: boolean;
  readonly providersLoaded: boolean;
  readonly noModelsConnected: boolean;
  readonly modelSelection: Bot["modelSelection"];
}): SwarmComposerBlock | null {
  if (input.archived) return "archived";
  if (!input.canOperate) return "permission";
  if (!input.hasProject) return "project";
  if (!input.providersLoaded) return "models-loading";
  if (input.noModelsConnected) return "no-models";
  if (input.modelSelection === null || input.modelSelection === undefined) {
    return "model-selection";
  }
  return null;
}

function resolvePoolLabel(
  poolId: string,
  pools: Readonly<Record<string, ProviderPoolConfig>>,
): string {
  const pool = pools[poolId];
  return pool !== undefined ? poolDisplayName(poolId as ProviderPoolId, pool) : poolId;
}

function resolveFailoverChainLabel(
  chainId: string,
  chains: Readonly<Record<string, ProviderFailoverChainConfig>>,
): string {
  const displayName = chains[chainId]?.displayName?.trim();
  return displayName ? displayName : chainId;
}

function formatSwarmModelTargetLabel(
  model:
    | Pick<SwarmPlanModelView, "model" | "poolId" | "chainId">
    | Bot["modelSelection"]
    | null
    | undefined,
  pools: Readonly<Record<string, ProviderPoolConfig>>,
  chains: Readonly<Record<string, ProviderFailoverChainConfig>>,
): string | null {
  if (model === null || model === undefined) return null;
  const modelName = formatModelSlugName(model.model);
  if (model.chainId !== undefined) {
    const chainName = resolveFailoverChainLabel(model.chainId, chains);
    if (model.poolId !== undefined) {
      return `${chainName} · ${resolvePoolLabel(model.poolId, pools)} · ${modelName}`;
    }
    return `${chainName} · ${modelName}`;
  }
  if (model.poolId !== undefined) {
    return `${resolvePoolLabel(model.poolId, pools)} · ${modelName}`;
  }
  return modelName;
}

function resolveWorkerAccount(
  instanceId: ProviderInstanceId,
  poolId: ProviderPoolId | undefined,
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  pools: Readonly<Record<string, ProviderPoolConfig>>,
): {
  readonly displayName: string;
  readonly driverKind: ProviderDriverKind;
  readonly accentColor?: string | undefined;
} {
  const instance = Object.hasOwn(instances, instanceId) ? instances[instanceId] : undefined;
  const poolDriver =
    poolId !== undefined && Object.hasOwn(pools, poolId) ? pools[poolId]?.driver : undefined;
  const displayName = instance?.displayName?.trim() || String(instanceId);
  const driverKind =
    instance?.driver ?? poolDriver ?? (instanceId as unknown as ProviderDriverKind);
  return {
    displayName,
    driverKind,
    ...(instance?.accentColor !== undefined ? { accentColor: instance.accentColor } : {}),
  };
}

const EMPTY_SWARM_JOB_ACCOUNT_COUNT_ATOM = Atom.make(0).pipe(
  Atom.withLabel("web-swarm-job-account-count:empty"),
);

// Reads only already-loaded client thread shells so the summary triggers zero extra RPCs or polling.
const swarmJobAccountCountAtom = Atom.family((serializedRefs: string) =>
  Atom.make((get) => {
    const entries = JSON.parse(serializedRefs) as ReadonlyArray<readonly [string, string]>;
    const instanceIds = new Set<string>();
    for (const [envId, threadId] of entries) {
      const shell = get(
        environmentThreadShells.quietThreadShellAtom({
          environmentId: EnvironmentId.make(envId),
          threadId: ThreadId.make(threadId),
        }),
      );
      if (shell?.providerInstanceId) {
        instanceIds.add(shell.providerInstanceId);
      }
    }
    return instanceIds.size;
  }).pipe(Atom.withLabel(`web-swarm-job-account-count:${serializedRefs}`)),
);

/**
 * The master bot's control surface in place of its chat: a compact list of the swarm runs that
 * are provably its own, the run under inspection, and the composer that hands the swarm a new
 * natural-language request. Everything a person can act on is live workflow data — a count, a
 * state or a link this surface cannot prove is simply not shown.
 */
export function BotSwarmPanel({
  bot,
  environmentId,
  workspaceProject,
  canOperate,
  providersLoaded,
  noModelsConnected,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly workspaceProject: EnvironmentProject | undefined;
  readonly canOperate: boolean;
  readonly providersLoaded: boolean;
  readonly noModelsConnected: boolean;
}) {
  const archived = bot.archivedAt !== null;
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));

  // The runs this client can prove are this bot's. The recorded ids are read fresh each render:
  // every write — a started swarm, a verified approval — already re-renders through the live
  // subscription or the handler that caused it, so no state mirror is needed.
  const recordedIds = readRecordedSwarmRunIds(environmentId, bot.id);
  const questions = live.data?.questions ?? [];
  const provenRunIds = new Set<string>();
  for (const question of questions) {
    if (masterSwarmQuestionBotId(question) === bot.id) provenRunIds.add(question.runId);
  }
  const provenKey = [...provenRunIds].sort().join("\n");
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- keeps localStorage in step with the approvals the live subscription verifies, so a proven run stays this bot's after its question closes
  useEffect(() => {
    for (const runId of provenKey.split("\n")) {
      if (runId !== "") recordSwarmRunId(environmentId, bot.id, runId);
    }
  }, [provenKey, environmentId, bot.id]);

  const runs = masterSwarmRunsOfBot(live.data?.runs ?? [], bot.id, recordedIds, provenRunIds);

  // Selection keeps across live updates and remounts, scoped to this bot on this environment.
  const [pickedRunId, setPickedRunId] = useState<string | null>(() =>
    readSelectedSwarmRunId(environmentId, bot.id),
  );
  const [drilled, setDrilled] = useState(false);
  const selectRun = (runId: string) => {
    setPickedRunId(runId);
    rememberSelectedSwarmRunId(environmentId, bot.id, runId);
    setDrilled(true);
  };

  // Wide layouts pin the list beside the detail; narrow ones drill into the detail and back.
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- measures the surface so list and detail follow its real width rather than the viewport
  useLayoutEffect(() => {
    const layout = layoutRef.current;
    if (layout === null) return;
    const measure = () => setLayoutWidth(layout.clientWidth);
    measure();
    return observeResize(layout, measure);
  }, []);
  const wide = layoutWidth !== null && layoutWidth >= SWARM_WIDE_LAYOUT_MIN_WIDTH;

  const selectedRunId = pickedRunId ?? (wide ? (runs[0]?.runId ?? null) : null);
  const detailQuery = useEnvironmentQuery(
    selectedRunId === null
      ? null
      : serverEnvironment.workflowRun({ environmentId, input: { runId: selectedRunId } }),
  );
  // A detail answer is shown only while it still proves this bot's ownership: the run row it
  // returns is checked with the same strict rule as the list, never trusted for its id alone.
  const detailRun = detailQuery.data?.run ?? null;
  const detailOwned =
    detailRun !== null &&
    (isMasterSwarmRunOfBot(detailRun, bot.id, recordedIds) || provenRunIds.has(detailRun.runId));
  const selectedRow = runs.find((run) => run.runId === selectedRunId) ?? null;
  const shownRun = detailOwned ? detailRun : selectedRow;

  const onStarted = (runId: string) => {
    recordSwarmRunId(environmentId, bot.id, runId);
    selectRun(runId);
  };

  const composerBlock = swarmComposerBlock({
    archived,
    canOperate,
    hasProject: workspaceProject !== undefined,
    providersLoaded,
    noModelsConnected,
    modelSelection: bot.modelSelection,
  });

  const listVisible = wide || !drilled || selectedRunId === null;
  const detailVisible = wide || (drilled && selectedRunId !== null);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SwarmComposer
        bot={bot}
        environmentId={environmentId}
        workspaceProject={workspaceProject}
        block={composerBlock}
        onStarted={onStarted}
      />
      <div ref={layoutRef} className="flex min-h-0 flex-1">
        {listVisible ? (
          <div
            className={cn(
              "flex min-h-0 flex-col overflow-y-auto",
              wide ? "w-60 shrink-0 border-r border-border/60" : "flex-1",
            )}
          >
            <SwarmRunList
              runs={runs}
              questions={questions}
              botName={bot.name}
              selectedRunId={selectedRunId}
              loading={live.isPending && live.data === null}
              error={live.error}
              onRetry={live.refresh}
              onSelect={selectRun}
            />
          </div>
        ) : null}
        {detailVisible ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
            {selectedRunId === null ? (
              <div className="flex min-h-0 flex-1 items-center justify-center px-5 py-10">
                <p className="max-w-64 text-center text-sm text-muted-foreground">
                  {runs.length === 0 ? (
                    <T>
                      No swarm runs yet. Describe the work above and the master bot plans it for the
                      team.
                    </T>
                  ) : (
                    <T>Pick a run to read its plan, jobs and evidence.</T>
                  )}
                </p>
              </div>
            ) : (
              <SwarmRunDetail
                key={selectedRunId}
                environmentId={environmentId}
                botName={bot.name}
                botModelInstanceId={bot.modelSelection?.instanceId ?? null}
                row={shownRun}
                detail={detailQuery}
                owned={detailOwned || detailRun === null}
                questions={questions.filter((question) => question.runId === selectedRunId)}
                canOperate={canOperate}
                narrow={!wide}
                onBack={() => setDrilled(false)}
              />
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

const baseRefKey = (environmentId: string, botId: string) =>
  `t3code:bots:swarm-baseref:${environmentId}:${botId}`;

function readRememberedBaseRef(environmentId: string, botId: string): string {
  try {
    return localStorage.getItem(baseRefKey(environmentId, botId)) ?? "";
  } catch {
    return "";
  }
}

function rememberBaseRef(environmentId: string, botId: string, baseRef: string) {
  try {
    localStorage.setItem(baseRefKey(environmentId, botId), baseRef);
  } catch {}
}

/**
 * The new-request composer: what the swarm should do in the owner's words, plus the base ref
 * every worker worktree starts from — explicit, because a wrong guess branches the wrong truth.
 */
function SwarmComposer({
  bot,
  environmentId,
  workspaceProject,
  block,
  onStarted,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly workspaceProject: EnvironmentProject | undefined;
  readonly block: SwarmComposerBlock | null;
  readonly onStarted: (runId: string) => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const pools = settings?.providerPools ?? {};
  const chains = settings?.providerFailoverChains ?? {};
  const [request, setRequest] = useState("");
  const [baseRef, setBaseRef] = useState(() => readRememberedBaseRef(environmentId, bot.id));
  // One key per draft attempt: a retry of the same send reuses it, so the server never starts
  // the same request twice; a successful or edited send never does.
  const idempotencyKey = useRef<string | null>(null);
  const [sending, setSending] = useState(false);
  const startSwarm = useAtomCommand(serverEnvironment.startMasterSwarm, {
    label: "master swarm start",
    reportFailure: false,
  });

  const trimmedRequest = request.trim();
  const trimmedBaseRef = baseRef.trim();
  const ready = trimmedRequest !== "" && trimmedBaseRef !== "";
  const disabled = block !== null || sending;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || disabled) return;
    if (idempotencyKey.current === null) idempotencyKey.current = newSwarmIdempotencyKey();
    setSending(true);
    const result = await startSwarm({
      environmentId,
      input: {
        botId: bot.id,
        request: trimmedRequest,
        baseRef: trimmedBaseRef,
        idempotencyKey: idempotencyKey.current,
      },
    }).finally(() => setSending(false));
    if (result._tag === "Success") {
      rememberBaseRef(environmentId, bot.id, trimmedBaseRef);
      setRequest("");
      idempotencyKey.current = null;
      onStarted(result.value.runId);
      return;
    }
    reportSwarmFailure(result, gt`Could not start the swarm.`);
  };

  const modelLabel = formatSwarmModelTargetLabel(bot.modelSelection, pools, chains);

  return (
    <form
      aria-label={gt`New swarm request`}
      className="shrink-0 border-b border-border/60 px-3 py-2.5 sm:px-4"
      onSubmit={(event) => void submit(event)}
    >
      <div className="flex flex-col gap-2">
        <Textarea
          value={request}
          onChange={(event) => {
            setRequest(event.target.value);
            idempotencyKey.current = null;
          }}
          rows={2}
          disabled={sending}
          placeholder={gt`Describe the work to split across the team…`}
          className="min-h-0 resize-none"
          aria-label={gt`Swarm request`}
        />
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <Input
            value={baseRef}
            onChange={(event) => {
              setBaseRef(event.target.value);
              idempotencyKey.current = null;
            }}
            disabled={sending}
            placeholder={gt`origin/main`}
            aria-label={gt`Base ref`}
            font="mono"
            className="w-32 min-w-28 flex-1 max-sm:order-1 max-sm:w-full max-sm:flex-none sm:w-40 sm:flex-none"
          />
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground max-sm:order-2">
            {workspaceProject !== undefined ? workspaceProject.title : null}
            {workspaceProject !== undefined && modelLabel !== null ? " · " : null}
            {modelLabel}
          </span>
          <Button
            type="submit"
            disabled={!ready || disabled}
            className="ml-auto max-sm:order-3 max-sm:min-h-11 max-sm:min-w-11"
          >
            {sending ? <Spinner size="xs" /> : <PlayIcon />}
            <T>Start swarm</T>
          </Button>
        </div>
        {block !== null && block !== "models-loading" ? (
          <p className="text-xs text-muted-foreground" role="note">
            {block === "archived" ? (
              <T>This bot is archived. Unarchive it to hand the swarm work.</T>
            ) : block === "permission" ? (
              <T>You do not have permission to run bots on this environment.</T>
            ) : block === "project" ? (
              <T>This bot is not bound to a project, so the swarm has nowhere to work.</T>
            ) : block === "no-models" ? (
              <T>
                No models are connected, so the swarm cannot run yet. Connect or enable a provider
                in settings.
              </T>
            ) : block === "model-selection" ? (
              <T>
                The master bot needs a model selection. Pick a model, account pool, or fallback
                chain for this bot first.
              </T>
            ) : null}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** The bot's runs, newest first, each one line of truth: state, progress, when it last moved. */
function SwarmRunList({
  runs,
  questions,
  botName,
  selectedRunId,
  loading,
  error,
  onRetry,
  onSelect,
}: {
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly botName: string;
  readonly selectedRunId: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly onSelect: (runId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = useNowMs();
  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center py-10">
        <Spinner size="sm" />
      </div>
    );
  }
  if (error !== null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-10">
        <p className="text-center text-sm text-destructive" role="alert">
          {error}
        </p>
        <Button type="button" size="sm-touch" variant="outline" onClick={onRetry}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }
  if (runs.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 py-10">
        <p className="max-w-64 text-center text-sm text-muted-foreground">
          <T>No swarm runs yet.</T>
        </p>
      </div>
    );
  }
  return (
    <ol className="flex flex-col divide-y divide-border/50">
      {runs.map((run) => {
        const node: WorkflowRunNode = {
          run,
          children: [],
          questions: questions.filter((question) => question.runId === run.runId),
        };
        const state = workflowRunState(node, m);
        const resultCounts = run.status === "completed" ? readSwarmRunJobCounts(run.result) : null;
        const integration = run.status === "completed" ? readSwarmRunIntegration(run.result) : null;
        const completedSummary: Array<string> = [];
        if (resultCounts !== null) completedSummary.push(swarmJobCountsSummary(resultCounts, gt));
        if (integration !== null)
          completedSummary.push(swarmIntegrationListSummary(integration, gt));
        const now =
          run.status === "completed"
            ? completedSummary.length === 0
              ? gt`Finished`
              : completedSummary.join(" · ")
            : workflowRunNow(node, m);
        const selected = run.runId === selectedRunId;
        const title = masterSwarmDisplayTitle(run.title, botName);
        const progress = run.progress;
        const showStepProgress =
          progress !== null && progress !== undefined && resultCounts === null;
        return (
          <li key={run.runId}>
            <button
              type="button"
              aria-current={selected ? "true" : undefined}
              onClick={() => onSelect(run.runId)}
              className={cn(
                "flex w-full flex-col gap-0.5 px-3 py-2.5 text-left transition-colors",
                selected ? "bg-accent/60" : "hover:bg-accent/35",
              )}
            >
              <span className="flex items-start gap-2">
                <span
                  aria-hidden
                  className={cn(
                    "mt-1.5 size-2 shrink-0 rounded-full border",
                    RUN_TONE_DOT[swarmRunTone(state.tone, resultCounts, integration)],
                  )}
                />
                <span className="min-w-0 flex-1 line-clamp-2 text-sm leading-5 font-medium break-words">
                  {title}
                </span>
                <span className="mt-0.5 shrink-0 text-2xs text-muted-foreground tabular-nums">
                  {formatRelativeTimeLabel(run.updatedAt, nowMs)}
                </span>
              </span>
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pl-4 text-xs text-muted-foreground">
                <span className="shrink-0">{state.word}</span>
                {showStepProgress ? (
                  <span className="tabular-nums">
                    {"· "}
                    {gt`${{ done: progress.done }} done`}
                    {progress.failed > 0 ? gt` · ${{ failed: progress.failed }} failed` : null}
                  </span>
                ) : null}
                {now !== state.word ? (
                  <span className="min-w-0">
                    {"· "}
                    {now}
                  </span>
                ) : null}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

type DetailQuery = {
  readonly data: {
    readonly run: WorkflowRun;
    readonly steps: ReadonlyArray<WorkflowStep>;
  } | null;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly refresh: () => void;
};

/** One run under inspection: its approval while it waits, its real step graph, its jobs' evidence. */
function SwarmRunDetail({
  environmentId,
  botName,
  botModelInstanceId,
  row,
  detail,
  owned,
  questions,
  canOperate,
  narrow,
  onBack,
}: {
  readonly environmentId: EnvironmentId;
  readonly botName: string;
  readonly botModelInstanceId: ProviderInstanceId | null;
  readonly row: WorkflowRun | null;
  readonly detail: DetailQuery;
  readonly owned: boolean;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly canOperate: boolean;
  readonly narrow: boolean;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const run = detail.data?.run ?? row;
  const steps = detail.data?.steps;
  const ended = run?.endedAt != null;
  const nowMs = useRunNowMs(!(ended ?? true));
  const [focusStep, setFocusStep] = useState<string | null>(null);
  const jobSteps = (steps ?? []).filter(
    (stepEntry) => swarmJobIdFromStepName(stepEntry.name) !== null,
  );
  const jobThreadRefs: Array<readonly [string, string]> = [];
  if (owned && run !== null) {
    const seenJobThreadKeys = new Set<string>();
    for (const stepEntry of jobSteps) {
      if (stepEntry.threadId === null) continue;
      const stepEnvId = stepEntry.environmentId ?? environmentId;
      const key = `${stepEnvId}\u0000${stepEntry.threadId}`;
      if (seenJobThreadKeys.has(key)) continue;
      seenJobThreadKeys.add(key);
      jobThreadRefs.push([stepEnvId, stepEntry.threadId]);
    }
    jobThreadRefs.sort(
      (left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]),
    );
  }
  const workerAccountCount = useAtomValue(
    jobThreadRefs.length === 0
      ? EMPTY_SWARM_JOB_ACCOUNT_COUNT_ATOM
      : swarmJobAccountCountAtom(JSON.stringify(jobThreadRefs)),
  );

  if (!owned) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-5 py-10">
        <p className="max-w-72 text-center text-sm text-muted-foreground">
          <T>This run could not be verified as one of this bot's swarms, so it stays closed.</T>
        </p>
        {narrow ? (
          <Button type="button" size="sm-touch" variant="outline" onClick={onBack}>
            <ArrowLeftIcon />
            <T>Back to runs</T>
          </Button>
        ) : null}
      </div>
    );
  }
  if (run === null || (detail.isPending && detail.data === null)) {
    return (
      <div className="flex flex-1 items-center justify-center py-10">
        <Spinner size="sm" />
      </div>
    );
  }
  if (detail.error !== null && detail.data === null) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-10">
        <p className="text-center text-sm text-destructive" role="alert">
          {detail.error}
        </p>
        <Button type="button" size="sm-touch" variant="outline" onClick={detail.refresh}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }

  const node: WorkflowRunNode = { run, children: [], questions };
  const state = workflowRunState(node, m);
  const feed =
    steps === undefined
      ? null
      : buildWorkflowFeed(buildWorkflowTimeline({ run, steps, children: [], nowMs }));
  const beats = (feed ?? []).flatMap((feedRow) =>
    feedRow.kind === "quick" ? [] : feedRow.kind === "together" ? feedRow.beats : [feedRow],
  );
  const loose = questions.filter(
    (question) =>
      !beats.some(
        (beat) => beat.kind === "ask" && beat.status === "running" && beat.name === question.name,
      ),
  );
  const diagramKeys = new Set(beats.map((beat) => `step:${beat.name}`));
  const focus = focusStep !== null && diagramKeys.has(focusStep) ? focusStep : null;

  // Real counts: the planner's accepted plan says how many jobs there are; the dispatch's own
  // steps say how far it got. A number the run has not produced yet is simply not claimed.
  const planStep = (steps ?? []).find(
    (stepEntry) => stepEntry.name === "plan" && stepEntry.status === "completed",
  );
  const planned = planStep !== undefined ? readSwarmPlanData(planStep.result) : null;
  const plannedTotalJobs = planned !== null && planned.jobs.length > 0 ? planned.jobs.length : null;
  const resultCounts = run.status === "completed" ? readSwarmRunJobCounts(run.result) : null;
  const integration = run.status === "completed" ? readSwarmRunIntegration(run.result) : null;
  const totalJobs = resultCounts?.total ?? plannedTotalJobs;
  const jobsDone =
    resultCounts?.done ?? jobSteps.filter((stepEntry) => stepEntry.status === "completed").length;
  const jobsFailed =
    resultCounts?.failed ?? jobSteps.filter((stepEntry) => stepEntry.status === "failed").length;
  const jobsRunning =
    resultCounts !== null
      ? 0
      : jobSteps.filter((stepEntry) => stepEntry.status === "running").length;
  const jobsPending =
    resultCounts !== null || plannedTotalJobs === null
      ? 0
      : Math.max(0, plannedTotalJobs - jobSteps.length);
  const jobsBlocked = resultCounts?.blocked ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 px-3 py-3 sm:px-4">
        <div className="flex items-start gap-2">
          {narrow ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={gt`Back to runs`}
              onClick={onBack}
              className="shrink-0 max-sm:size-11"
            >
              <ArrowLeftIcon />
            </Button>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="text-sm font-medium break-words">
              {masterSwarmDisplayTitle(run.title, botName)}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-2 rounded-full border",
                    RUN_TONE_DOT[swarmRunTone(state.tone, resultCounts, integration)],
                  )}
                />
                {state.word}
              </span>
              <span className="tabular-nums">
                {"· "}
                {formatRelativeTimeLabel(run.startedAt, nowMs)}
              </span>
              {totalJobs !== null ? (
                <span className="tabular-nums">
                  {"· "}
                  {gt`${{ done: jobsDone }} of ${{ total: totalJobs }} jobs done`}
                  {jobsRunning > 0 ? gt` · ${{ count: jobsRunning }} running` : null}
                  {jobsPending > 0 ? gt` · ${{ count: jobsPending }} pending` : null}
                  {jobsFailed > 0 ? gt` · ${{ count: jobsFailed }} failed` : null}
                  {jobsBlocked > 0 ? gt` · ${{ count: jobsBlocked }} blocked` : null}
                </span>
              ) : null}
              {workerAccountCount >= 2 ? (
                <span className="tabular-nums">
                  {"· "}
                  {gt`across ${{ count: workerAccountCount }} accounts`}
                </span>
              ) : null}
            </div>
          </div>
          <SwarmRunActions environmentId={environmentId} run={run} canOperate={canOperate} />
        </div>

        {questions.map((question) => (
          <SwarmApprovalCard
            key={question.name}
            environmentId={environmentId}
            question={question}
            pending
            canAnswer={canOperate}
          />
        ))}

        {feed !== null && beats.length > 0 ? (
          <div className="rounded-lg border border-border/60 px-2 py-2">
            <WorkflowRunDiagram
              rows={feed}
              loose={loose}
              questions={questions.map((question) => question.name)}
              focus={focus}
              current={null}
              live={!ended}
              nowMs={nowMs}
              onPick={(key) => {
                setFocusStep(key);
                if (key.startsWith("step:")) {
                  document
                    .getElementById(`swarm-step-${key.slice("step:".length)}`)
                    ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
                }
              }}
            />
          </div>
        ) : null}

        {steps !== undefined && steps.length > 0 ? (
          <ol className="flex flex-col divide-y divide-border/50 rounded-lg border border-border/60">
            {steps.map((stepEntry) => (
              <SwarmStepRow
                key={stepEntry.name}
                environmentId={environmentId}
                botModelInstanceId={botModelInstanceId}
                step={stepEntry}
                nowMs={nowMs}
                highlighted={focus === `step:${stepEntry.name}`}
              />
            ))}
          </ol>
        ) : null}

        {run.status === "completed" || run.endedAt !== null ? (
          <>
            <SwarmIntegrationOutcome integration={integration} />
            <SwarmRunOutcome run={run} />
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Stop and resume, where the run's own state says they apply. */
function SwarmRunActions({
  environmentId,
  run,
  canOperate,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const cancel = useAtomCommand(serverEnvironment.cancelWorkflowRun, {
    label: "master swarm cancel",
    reportFailure: false,
  });
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    label: "master swarm resume",
    reportFailure: false,
  });
  const canCancel = useAtomValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId));
  const canResume = useAtomValue(serverEnvironment.resumeWorkflowRun.permissionAtom(environmentId));

  const target = { environmentId, input: { runId: run.runId } };
  const active = run.status === "running" || run.status === "waiting";

  const stopRun = async () => {
    if (busy) return;
    setBusy(true);
    const confirmed = await (requestConfirmDialog(
      gt`Stop ${{ title: run.title }}? Its agents stop and the run cannot be resumed.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) {
      setBusy(false);
      return;
    }
    const result = await cancel(target);
    setBusy(false);
    reportSwarmFailure(result, gt`Could not stop the run`);
  };
  const resumeRun = async () => {
    if (busy) return;
    setBusy(true);
    const result = await resume(target);
    setBusy(false);
    reportSwarmFailure(result, gt`Could not resume the run`);
  };

  if (active && canCancel && canOperate) {
    return (
      <Button
        type="button"
        size="sm-touch"
        variant="outline"
        disabled={busy || run.retired}
        onClick={() => void stopRun()}
        className="shrink-0"
      >
        {busy ? <Spinner size="xs" /> : <CircleStopIcon />}
        <T>Stop</T>
      </Button>
    );
  }
  if (run.status === "paused" && canResume && canOperate) {
    return (
      <Button
        type="button"
        size="sm-touch"
        variant="outline"
        disabled={busy || run.retired}
        onClick={() => void resumeRun()}
        className="shrink-0"
      >
        {busy ? <Spinner size="xs" /> : <PlayIcon />}
        <T>Resume</T>
      </Button>
    );
  }
  return null;
}

function SwarmPlanFact({
  label,
  children,
}: {
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 min-w-0 text-xs break-words text-foreground">{children}</dd>
    </div>
  );
}

function SwarmAutoIntegrateApprovalDisclosure() {
  return (
    <p
      role="note"
      className="rounded-md border border-warning/50 bg-warning-surface/60 px-2.5 py-1.5 text-xs leading-5 break-words text-warning-foreground"
    >
      <T>
        Approving this plan creates one new local integration branch after all workers succeed. The
        server never changes the source checkout, base branch, index, or worker worktrees, and never
        pushes. Conflicts are kept for manual review.
      </T>
    </p>
  );
}

function SwarmPlanModelValue({
  model,
  pools,
  chains,
}: {
  readonly model: SwarmPlanModelView;
  readonly pools: Readonly<Record<string, ProviderPoolConfig>>;
  readonly chains: Readonly<Record<string, ProviderFailoverChainConfig>>;
}) {
  const gt = useGT();
  const chainLabel =
    model.chainId !== undefined ? resolveFailoverChainLabel(model.chainId, chains) : null;
  const poolLabel = model.poolId !== undefined ? resolvePoolLabel(model.poolId, pools) : null;

  if (chainLabel === null && poolLabel === null) {
    return (
      <span className="font-mono break-words">
        {model.instanceId}
        {" / "}
        {model.model}
      </span>
    );
  }

  const routeParts: Array<string> = [];
  if (chainLabel !== null) {
    routeParts.push(gt`Fallback chain: ${{ name: chainLabel }}`);
  }
  if (poolLabel !== null) {
    routeParts.push(gt`Pool: ${{ name: poolLabel }}`);
  }

  return (
    <span className="flex min-w-0 flex-col gap-0.5 break-words">
      <span>{routeParts.join(" · ")}</span>
      <span className="font-mono text-muted-foreground break-words">
        {model.instanceId}
        {" / "}
        {model.model}
      </span>
    </span>
  );
}

function SwarmPlanApprovalData({
  environmentId,
  plan,
}: {
  readonly environmentId: EnvironmentId;
  readonly plan: Extract<SwarmPlanDataView, { complete: true }>;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const pools = settings?.providerPools ?? {};
  const chains = settings?.providerFailoverChains ?? {};
  const jobsById = new Map(plan.jobs.map((job) => [job.id, job]));
  const workerRoutes = plan.workerRoutes ?? [];
  const workerRoutesById = new Map(workerRoutes.map((route) => [route.id, route]));
  const usedRouteIds = new Set(
    plan.jobs.flatMap((job) => (job.route !== undefined ? [job.route] : [])),
  );
  const usedRoutes = workerRoutes.filter((route) => usedRouteIds.has(route.id));
  const summaryRoutes = usedRoutes.length > 0 ? usedRoutes : workerRoutes;
  const modelOptions = plan.model.options
    .map((option) => `${option.id}: ${option.value}`)
    .join(", ");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="min-w-0">
        <h4 className="text-xs font-medium text-muted-foreground">
          <T>Request</T>
        </h4>
        <p className="mt-1 text-sm break-words whitespace-pre-wrap">{plan.request}</p>
      </div>
      <dl className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-2 rounded-md border border-border/60 bg-background/60 px-2.5 py-2 sm:grid-cols-2">
        <SwarmPlanFact label={<T>Project</T>}>{plan.project}</SwarmPlanFact>
        <SwarmPlanFact label={<T>Base ref</T>}>
          <span className="font-mono break-all">{plan.baseRef}</span>
        </SwarmPlanFact>
        <SwarmPlanFact label={<T>Model</T>}>
          <SwarmPlanModelValue model={plan.model} pools={pools} chains={chains} />
        </SwarmPlanFact>
        {plan.reviewModel ? (
          <SwarmPlanFact label={<T>Review model</T>}>
            <SwarmPlanModelValue model={plan.reviewModel} pools={pools} chains={chains} />
          </SwarmPlanFact>
        ) : null}
        <SwarmPlanFact label={<T>Model options</T>}>
          {modelOptions === "" ? <T>Default</T> : modelOptions}
        </SwarmPlanFact>
        <SwarmPlanFact label={<T>Concurrency</T>}>{plan.concurrency}</SwarmPlanFact>
        {summaryRoutes.length > 0 ? (
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-2xs text-muted-foreground">
              <T>Worker routes</T>
            </dt>
            <dd className="mt-1 min-w-0">
              <ul className="flex min-w-0 flex-col gap-1 text-xs text-foreground">
                {summaryRoutes.map((route) => {
                  const targetLabel = formatSwarmModelTargetLabel(route.model, pools, chains);
                  return (
                    <li
                      key={route.id}
                      className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5"
                    >
                      <Badge variant="outline" size="sm" className="max-w-full">
                        <span className="truncate">{route.label}</span>
                      </Badge>
                      {targetLabel !== null ? (
                        <span className="min-w-0 break-words text-muted-foreground">
                          {targetLabel}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </dd>
          </div>
        ) : null}
      </dl>
      {plan.autoIntegrate ? (
        <SwarmAutoIntegrateApprovalDisclosure />
      ) : (
        <p className="rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5 text-xs break-words text-muted-foreground">
          <T>
            Workers start in separate worktrees from this base ref. Their work is not merged
            automatically.
          </T>
        </p>
      )}
      <ol className="flex min-w-0 flex-col gap-2.5">
        {plan.waves.map((wave, waveIndex) => (
          <li key={wave.join("\n")} className="flex min-w-0 flex-col gap-1.5">
            <h4 className="text-xs font-medium text-muted-foreground">
              {gt`Wave ${{ number: waveIndex + 1 }}`}
            </h4>
            <ol className="flex min-w-0 flex-col gap-1.5">
              {wave.map((jobId) => {
                const job = jobsById.get(jobId);
                if (job === undefined) return null;
                const matchedRoute =
                  job.route !== undefined ? workerRoutesById.get(job.route) : undefined;
                const routeLabel =
                  job.route !== undefined ? (matchedRoute?.label ?? job.route) : null;
                const jobModel = job.model ?? matchedRoute?.model ?? null;
                const jobModelLabel = formatSwarmModelTargetLabel(jobModel, pools, chains);
                return (
                  <li
                    key={jobId}
                    className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 bg-background/60 px-2.5 py-2"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="min-w-0 text-xs font-medium break-words">{job.id}</span>
                        <span className="text-2xs break-words text-muted-foreground">
                          {job.dependsOn.length > 0 ? (
                            gt`after ${{ depends: job.dependsOn.join(", ") }}`
                          ) : (
                            <T>no dependencies</T>
                          )}
                        </span>
                      </div>
                      {routeLabel !== null || jobModelLabel !== null ? (
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          {routeLabel !== null ? (
                            <Badge variant="secondary" size="sm" className="max-w-full">
                              <span className="truncate">{routeLabel}</span>
                            </Badge>
                          ) : null}
                          {jobModelLabel !== null ? (
                            <span className="min-w-0 text-2xs break-words text-muted-foreground">
                              {jobModelLabel}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                    <div className="min-w-0">
                      <h5 className="text-2xs font-medium text-muted-foreground">
                        <T>Instruction</T>
                      </h5>
                      <p className="mt-0.5 text-xs leading-5 break-words whitespace-pre-wrap">
                        {job.instruction}
                      </p>
                    </div>
                    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="min-w-0">
                        <h5 className="text-2xs font-medium text-muted-foreground">
                          <T>Owned paths</T>
                        </h5>
                        <ul className="mt-0.5 flex flex-col gap-0.5 text-xs text-muted-foreground">
                          {job.paths.map((path) => (
                            <li key={path} className="font-mono break-all">
                              {path}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="min-w-0">
                        <h5 className="text-2xs font-medium text-muted-foreground">
                          <T>Acceptance criteria</T>
                        </h5>
                        <ul className="mt-0.5 flex list-disc flex-col gap-0.5 pl-4 text-xs leading-5 break-words text-muted-foreground">
                          {job.acceptanceCriteria.map((criterion) => (
                            <li key={criterion}>{criterion}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * The approval the run waits on: the request as it was made, the plan as the planner wrote it,
 * and the approve/reject the ask declares — actionable only while the question is still open.
 */
function SwarmApprovalCard({
  environmentId,
  question,
  pending,
  canAnswer,
}: {
  readonly environmentId: EnvironmentId;
  readonly question: WorkflowQuestion;
  readonly pending: boolean;
  readonly canAnswer: boolean;
}) {
  const gt = useGT();
  const view = readWorkflowQuestion(question);
  const questionRequest =
    typeof question.request === "object" && question.request !== null
      ? (question.request as Readonly<Record<string, unknown>>)
      : null;
  const plan = readSwarmPlanData(questionRequest?.data);
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "master swarm answer",
    reportFailure: false,
  });
  const permitted = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(environmentId),
  );
  const [answering, setAnswering] = useState<string | null>(null);

  const choose = async (choice: string) => {
    if (answering !== null) return;
    setAnswering(choice);
    const result = await answer({
      environmentId,
      input: { runId: question.runId, name: question.name, choice },
    }).finally(() => setAnswering(null));
    reportSwarmFailure(result, gt`Could not send the answer`);
  };

  const actionable = pending && canAnswer && permitted && answering === null;
  const isPlanApproval = question.name === MASTER_SWARM_APPROVE_ASK;
  const completePlan = isPlanApproval && plan !== null && plan.complete === true ? plan : null;
  const title = isPlanApproval ? gt`Plan approval` : view.title;

  return (
    <section
      aria-label={title}
      className="flex flex-col gap-2.5 rounded-lg border border-warning/50 bg-warning-surface/40 px-3 py-2.5"
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full border border-warning bg-warning"
        />
        <h3 className="min-w-0 flex-1 text-sm font-medium break-words">
          {isPlanApproval ? <T>Plan approval</T> : view.title}
        </h3>
      </div>
      {completePlan !== null ? (
        <SwarmPlanApprovalData environmentId={environmentId} plan={completePlan} />
      ) : null}
      {completePlan === null && view.body !== null ? (
        <div className="text-sm break-words [&_pre]:overflow-x-auto">
          <ChatMarkdown text={view.body} cwd={undefined} />
        </div>
      ) : null}
      {completePlan === null && plan?.fallbackJson !== null && plan?.fallbackJson !== undefined ? (
        <pre className="overflow-x-auto rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5 font-mono text-xs break-words whitespace-pre-wrap">
          {plan.fallbackJson}
        </pre>
      ) : null}
      {completePlan === null && plan?.autoIntegrate === true ? (
        <SwarmAutoIntegrateApprovalDisclosure />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {view.choices.map((choice) => {
          const approve = choice.value === "approve";
          const reject = choice.value === "reject";
          const label = approve ? gt`Approve` : reject ? gt`Reject` : choice.value;
          return (
            <Button
              key={choice.value}
              type="button"
              size="sm-touch"
              variant={approve ? "default" : reject ? "destructive-outline" : "outline"}
              disabled={!actionable}
              onClick={() => void choose(choice.value)}
            >
              {answering === choice.value ? (
                <Spinner size="xs" />
              ) : approve ? (
                <CheckIcon />
              ) : reject ? (
                <XIcon />
              ) : null}
              {label}
              {choice.description !== null && choice.description !== choice.value
                ? `, ${choice.description}`
                : null}
            </Button>
          );
        })}
        {!canAnswer || !permitted ? (
          <span className="text-xs text-muted-foreground">
            <T>You do not have permission to answer.</T>
          </span>
        ) : null}
      </div>
    </section>
  );
}

/** One step of the run as a row: what it is, how long it took, and where its evidence lives. */
function SwarmStepRow({
  environmentId,
  botModelInstanceId,
  step,
  nowMs,
  highlighted,
}: {
  readonly environmentId: EnvironmentId;
  readonly botModelInstanceId: ProviderInstanceId | null;
  readonly step: WorkflowStep;
  readonly nowMs: number;
  readonly highlighted: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const navigate = useNavigate();
  const stepEnvId =
    step.environmentId !== null ? (step.environmentId as EnvironmentId) : environmentId;
  const shell = useQuietThreadShell(
    step.threadId !== null
      ? { environmentId: stepEnvId, threadId: step.threadId as ThreadId }
      : null,
  );
  const settings = useEnvironmentSettings(stepEnvId);
  const role = masterSwarmStepRole(step.name);
  const jobId = swarmJobIdFromStepName(step.name);
  const running = step.status === "running";
  const startMs = Date.parse(step.startedAt);
  const endMs = step.endedAt === null ? nowMs : Date.parse(step.endedAt);
  const duration = workflowStepTime(Math.max(0, endMs - startMs), m, locale);

  const workerAccount =
    shell !== null && shell.providerInstanceId
      ? resolveWorkerAccount(
          shell.providerInstanceId,
          shell.modelSelection?.poolId,
          settings?.providerInstances ?? {},
          settings?.providerPools ?? {},
        )
      : null;
  const chainHopNumber =
    shell?.modelSelection?.chainHopIndex !== undefined && shell.modelSelection.chainHopIndex > 0
      ? shell.modelSelection.chainHopIndex + 1
      : null;
  const instanceDiverged =
    shell !== null &&
    shell.modelSelection !== undefined &&
    shell.modelSelection.instanceId !== shell.providerInstanceId;
  const poolDistributed =
    shell !== null &&
    shell.modelSelection?.poolId !== undefined &&
    botModelInstanceId !== null &&
    shell.providerInstanceId !== botModelInstanceId;
  const routedStatus =
    instanceDiverged || poolDistributed
      ? shell?.modelSelection?.poolId !== undefined
        ? "pool"
        : "failover"
      : null;

  const label =
    role === "planner"
      ? gt`Planner`
      : role === "validation"
        ? gt`Plan validation`
        : role === "approval"
          ? gt`Plan approval`
          : role === "dispatch"
            ? gt`Dispatch`
            : role === "job" && jobId !== null
              ? jobId
              : step.name;

  const dot =
    step.status === "failed"
      ? RUN_TONE_DOT.failed
      : running
        ? RUN_TONE_DOT.working
        : RUN_TONE_DOT.done;

  const openEvidence = () => {
    if (step.threadId === null) return;
    void navigate({
      to: "/threads/$environmentId/$threadId",
      params: {
        environmentId: step.environmentId ?? environmentId,
        threadId: step.threadId,
      },
    });
  };

  return (
    <li
      id={`swarm-step-${step.name}`}
      className={cn("flex flex-col gap-1 px-3 py-2", highlighted ? "bg-accent/50" : undefined)}
    >
      <div className="flex items-center gap-2">
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full border", dot)} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium break-words">{label}</span>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{duration}</span>
        {step.attempts > 1 ? (
          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {gt`try ${{ attempts: step.attempts }}`}
          </span>
        ) : null}
        {step.threadId !== null ? (
          <Button
            type="button"
            size="sm-touch"
            variant="ghost"
            onClick={openEvidence}
            aria-label={gt`Evidence for ${{ step: label }}`}
            className="shrink-0"
          >
            <ExternalLinkIcon />
            <T>Evidence</T>
          </Button>
        ) : null}
      </div>
      {workerAccount !== null ? (
        <div className="flex flex-wrap items-center gap-1.5 pl-4">
          <Badge variant="outline" size="sm" className="max-w-full">
            <ProviderInstanceIcon
              driverKind={workerAccount.driverKind}
              displayName={workerAccount.displayName}
              accentColor={workerAccount.accentColor}
              className="size-3.5"
              iconClassName="size-3.5"
            />
            <span className="truncate">{workerAccount.displayName}</span>
          </Badge>
          {chainHopNumber !== null ? (
            <Badge variant="warning" size="sm">
              <span className="tabular-nums">{gt`Hop #${{ number: chainHopNumber }}`}</span>
            </Badge>
          ) : null}
          {routedStatus === "pool" ? (
            <Badge variant="info" size="sm">
              <T>Pool routed</T>
            </Badge>
          ) : routedStatus === "failover" ? (
            <Badge variant="info" size="sm">
              <T>Auto-switched</T>
            </Badge>
          ) : null}
        </div>
      ) : null}
      {step.status === "failed" && step.detail !== null ? (
        <p className="pl-4 text-xs break-words text-destructive" role="alert">
          {step.detail}
        </p>
      ) : null}
      {step.said !== null && step.status === "completed" ? (
        <p className="pl-4 text-xs break-words text-muted-foreground">{step.said}</p>
      ) : null}
    </li>
  );
}

function swarmIntegrationPathsLabel(
  integration: SwarmIntegrationView,
  gt: ReturnType<typeof useGT>,
): string {
  const count = integration.paths.length;
  switch (integration.status) {
    case "merged":
      return count === 1 ? gt`1 integrated path` : gt`${{ count }} integrated paths`;
    case "conflict":
      return count === 1 ? gt`1 conflicting path` : gt`${{ count }} conflicting paths`;
    case "blocked":
    case "unchanged":
      return count === 1 ? gt`1 related path` : gt`${{ count }} related paths`;
  }
}

function swarmIntegrationCopy(
  integration: SwarmIntegrationView,
  gt: ReturnType<typeof useGT>,
): {
  readonly badge: string;
  readonly badgeVariant: "success" | "info" | "warning" | "error";
  readonly status: string;
  readonly guidance: string;
} {
  switch (integration.status) {
    case "merged":
      return {
        badge: gt`Merged`,
        badgeVariant: "success",
        status: gt`Worker changes were combined into one new local integration branch. Nothing was pushed, and the base branch and source checkout were not changed.`,
        guidance: gt`Review the branch and its commit, then merge or push it yourself when ready.`,
      };
    case "unchanged":
      return {
        badge: gt`Unchanged`,
        badgeVariant: "info",
        status: gt`No worker changes differed from the approved base, so no integration branch was created.`,
        guidance: gt`If you expected changes, inspect the job evidence before starting another swarm.`,
      };
    case "conflict":
      return {
        badge: gt`Conflict`,
        badgeVariant: "warning",
        status: gt`Overlapping or unresolved worker changes stopped automatic integration. The conflicted paths are kept for manual review; nothing was merged.`,
        guidance: gt`Resolve the listed paths in the worker worktrees, then integrate them manually or start a corrected swarm.`,
      };
    case "blocked":
      return {
        badge: gt`Blocked`,
        badgeVariant: "error",
        status: gt`Integration did not run, so no integration commit was created.`,
        guidance: gt`Fix the cause shown here or review the failed job evidence, then integrate manually or start a new swarm.`,
      };
  }
}

function SwarmIntegrationCopyValue({
  kind,
  label,
  value,
  copyLabel,
  copiedLabel,
}: {
  readonly kind: "branch" | "commit";
  readonly label: ReactNode;
  readonly value: string;
  readonly copyLabel: string;
  readonly copiedLabel: string;
}) {
  const gt = useGT();
  const target =
    kind === "branch"
      ? {
          target: "integration branch",
          unavailableMessage: msg("Clipboard API is unavailable while copying integration branch."),
          failureMessage: msg("Failed to copy integration branch to the clipboard."),
        }
      : {
          target: "integration commit",
          unavailableMessage: msg("Clipboard API is unavailable while copying integration commit."),
          failureMessage: msg("Failed to copy integration commit to the clipboard."),
        };
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target,
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy the integration value.`,
        description: error.message,
      });
    },
  });

  return (
    <div className="min-w-0">
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 font-mono text-xs break-all whitespace-pre-wrap">
          {value}
        </span>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={isCopied ? copiedLabel : copyLabel}
          onClick={() => copyToClipboard(value)}
          className="shrink-0"
        >
          {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
        </Button>
      </dd>
    </div>
  );
}

function SwarmIntegrationOutcome({
  integration,
}: {
  readonly integration: SwarmIntegrationView | null;
}) {
  const gt = useGT();
  if (integration === null) return null;
  const copy = swarmIntegrationCopy(integration, gt);
  const branch =
    integration.branch !== null && integration.branch !== "" ? integration.branch : null;
  const commit =
    integration.commit !== null && integration.commit !== "" ? integration.commit : null;
  const reason =
    integration.reason !== null && integration.reason.trim() !== "" ? integration.reason : null;

  return (
    <section className="flex flex-col gap-2 rounded-lg border border-border/60 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ListTreeIcon className="size-3.5" />
          <T>Integration</T>
        </h3>
        <Badge variant={copy.badgeVariant} size="sm">
          {copy.badge}
        </Badge>
      </div>
      <p className="text-xs leading-5 break-words text-muted-foreground">{copy.status}</p>
      {reason !== null ? (
        <p
          role={
            integration.status === "conflict" || integration.status === "blocked"
              ? "alert"
              : undefined
          }
          className="rounded-md border border-border/60 bg-background/60 px-2 py-1.5 text-xs leading-5 break-words whitespace-pre-wrap text-foreground"
        >
          {reason}
        </p>
      ) : null}
      {branch !== null || commit !== null ? (
        <dl className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-2 rounded-md border border-border/60 bg-background/60 px-2.5 py-2 sm:grid-cols-2">
          {branch !== null ? (
            <SwarmIntegrationCopyValue
              kind="branch"
              label={<T>Branch</T>}
              value={branch}
              copyLabel={gt`Copy integration branch`}
              copiedLabel={gt`Copied integration branch`}
            />
          ) : null}
          {commit !== null ? (
            <SwarmIntegrationCopyValue
              kind="commit"
              label={<T>Commit</T>}
              value={commit}
              copyLabel={gt`Copy integration commit`}
              copiedLabel={gt`Copied integration commit`}
            />
          ) : null}
        </dl>
      ) : null}
      {integration.paths.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <h4 className="text-2xs font-medium text-muted-foreground">
            {swarmIntegrationPathsLabel(integration, gt)}
          </h4>
          <ul className="flex max-h-36 flex-col gap-1 overflow-y-auto rounded-md border border-border/60 bg-background/60 px-2 py-1.5">
            {integration.paths.map((path) => (
              <li
                key={path}
                className="font-mono text-xs break-all whitespace-pre-wrap text-foreground"
              >
                {path}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-xs leading-5 break-words text-muted-foreground">
        {gt`Next step: ${{ action: copy.guidance }}`}
      </p>
    </section>
  );
}

/** What a finished run left behind: each job's outcome as the swarm itself reported it. */
function SwarmRunOutcome({ run }: { readonly run: WorkflowRun }) {
  const gt = useGT();
  const outcomes = readSwarmRunResult(run.result);
  const detail = run.detail;
  if (outcomes.length === 0 && (detail === null || detail === "")) return null;
  return (
    <section className="flex flex-col gap-1.5 rounded-lg border border-border/60 px-3 py-2.5">
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <ListTreeIcon className="size-3.5" />
        <T>Outcome</T>
      </h3>
      {detail !== null && detail !== "" ? (
        <p className="text-xs break-words text-muted-foreground">{detail}</p>
      ) : null}
      {outcomes.length > 0 ? (
        <ol className="flex flex-col gap-1">
          {outcomes.map((outcome) => {
            const label =
              outcome.outcome === "done"
                ? gt`done`
                : outcome.outcome === "failed"
                  ? gt`failed`
                  : gt`blocked`;
            return (
              <li key={outcome.id} className="flex items-start gap-2 text-xs">
                <span
                  aria-hidden
                  className={cn(
                    "mt-1 size-2 shrink-0 rounded-full border",
                    outcome.outcome === "done"
                      ? RUN_TONE_DOT.done
                      : outcome.outcome === "failed"
                        ? RUN_TONE_DOT.failed
                        : RUN_TONE_DOT.quiet,
                  )}
                />
                <span className="min-w-0 flex-1 break-words">
                  <span className="font-medium">{outcome.id}</span>
                  <span className="text-muted-foreground">
                    {" · "}
                    {label}
                  </span>
                  {outcome.text !== null ? (
                    <span className="text-muted-foreground">
                      {": "}
                      {outcome.text}
                    </span>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}
