import { useAtomValue } from "@effect/atom-react";
import { workflowStepTime } from "@stego-dev/client-runtime/workflows";
import {
  EnvironmentId,
  ThreadId,
  type Bot,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowStep,
} from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { Atom } from "effect/reactivity";
import { T, part, plural, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, CircleStopIcon, PlayIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { useQuietThreadShell } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { environmentThreadShells } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestConfirmDialog } from "../../confirmDialog";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import type { BotFace } from "./BotAvatar";
import { reportBotActionFailure } from "./BotDetailHeader";
import { WorkElapsed } from "./BotLiveTurn";
import { botToneStyle, enableMotionAfterPaint } from "./BotMessage";
import { BotSwarmJobs } from "./BotSwarmJobs";
import { BotSwarmLog } from "./BotSwarmLog";
import { BotSwarmMap, type SwarmMapWorker } from "./BotSwarmMap";
import { SwarmPhaseMark, SwarmPhaseWord } from "./BotSwarmPhase";
import { SwarmDecisionBar, SwarmPlanBrief, SwarmQuestionText } from "./BotSwarmPlan";
import { BotSwarmResult } from "./BotSwarmResult";
import { BotSwarmStages } from "./BotSwarmStages";
import { latestBotWords } from "./BotsHome.logic";
import { compactBotPreviewText } from "./BotStatus.logic";
import {
  swarmEnding,
  swarmMapShape,
  swarmRunView,
  type SwarmPhase,
  type SwarmRunView,
} from "./botSwarmRun.logic";
import { swarmWorkerHue } from "./botSwarmWorkers";
import {
  MASTER_SWARM_APPROVE_ASK,
  masterSwarmDisplayTitle,
  readRememberedSwarmPlan,
  readSwarmPlanData,
  swarmJobIdFromStepName,
} from "./masterSwarm.logic";
import { useSwarmEndingText, useSwarmPhaseWord } from "./useSwarmWords";

const masterFaces: Record<SwarmPhase, BotFace> = {
  planning: "thinking",
  asking: "asking",
  working: "working",
  reviewing: "thinking",
  merging: "working",
  paused: "blocked",
  done: "happy",
  problem: "asking",
  finished: "idle",
  stopped: "idle",
  cancelled: "idle",
};

const NO_ACCOUNTS_ATOM = Atom.make(0).pipe(Atom.withLabel("web-swarm-job-account-count:empty"));

// Reads only already-loaded client thread shells so the summary triggers zero extra RPCs or polling.
const swarmJobAccountCountAtom = Atom.family((serializedRefs: string) =>
  Atom.make((get) => {
    const refs = JSON.parse(serializedRefs) as ReadonlyArray<readonly [string, string]>;
    const accounts = new Set<string>();
    for (const [environment, thread] of refs) {
      const shell = get(
        environmentThreadShells.quietThreadShellAtom({
          environmentId: EnvironmentId.make(environment),
          threadId: ThreadId.make(thread),
        }),
      );
      if (shell?.providerInstanceId) accounts.add(shell.providerInstanceId);
    }
    return accounts.size;
  }).pipe(Atom.withLabel(`web-swarm-job-account-count:${serializedRefs}`)),
);

function useAccountCount(steps: ReadonlyArray<WorkflowStep>, environmentId: EnvironmentId): number {
  const refs = [
    ...new Set(
      steps.flatMap((step) =>
        step.threadId === null || swarmJobIdFromStepName(step.name) === null
          ? []
          : [JSON.stringify([step.environmentId ?? environmentId, step.threadId])],
      ),
    ),
  ].toSorted();
  return useAtomValue(
    refs.length === 0 ? NO_ACCOUNTS_ATOM : swarmJobAccountCountAtom(`[${refs.join(",")}]`),
  );
}

/** Stop and resume, where the run's own state says they apply. */
function RunActions({
  run,
  environmentId,
  canOperate,
}: {
  readonly run: WorkflowRun;
  readonly environmentId: EnvironmentId;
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

  const stopRun = async () => {
    if (busy) return;
    setBusy(true);
    const confirmed = await (requestConfirmDialog(
      gt`Stop ${{ title: run.title }}? Its agents stop and the run cannot be resumed.`,
      { variant: "destructive", confirmLabel: gt`Stop` },
    ) ?? Promise.resolve(false));
    if (!confirmed) {
      setBusy(false);
      return;
    }
    const result = await cancel(target);
    setBusy(false);
    reportBotActionFailure(result, gt`Could not stop the run`);
  };
  const resumeRun = async () => {
    if (busy) return;
    setBusy(true);
    const result = await resume(target);
    setBusy(false);
    reportBotActionFailure(result, gt`Could not resume the run`);
  };

  if (!canOperate) return null;
  if ((run.status === "running" || run.status === "waiting") && canCancel) {
    return (
      <Button
        size="sm-touch"
        variant="outline"
        disabled={busy || run.retired}
        onClick={() => void stopRun()}
      >
        {busy ? <Spinner size="xs" /> : <CircleStopIcon />}
        <T>Stop</T>
      </Button>
    );
  }
  if (run.status === "paused" && canResume) {
    return (
      <Button size="sm-touch" disabled={busy || run.retired} onClick={() => void resumeRun()}>
        {busy ? <Spinner size="xs" /> : <PlayIcon />}
        <T>Resume</T>
      </Button>
    );
  }
  return null;
}

/** What a paused run waits for: its owner, or a moment at which it tries again by itself. */
function usePausedNext(): (run: WorkflowRun, nowMs: number) => string {
  const gt = useGT();
  const messages = useMessages();
  return (run, nowMs) => {
    if (run.retired) return gt`cannot go on until its workflow version is registered again`;
    const resumes = run.resumesAt === null ? Number.NaN : Date.parse(run.resumesAt);
    if (!Number.isFinite(resumes)) return gt`waits for you to resume it`;
    return resumes > nowMs
      ? gt`tries again by itself in ${{ duration: formatDuration(resumes - nowMs, messages) }}`
      : gt`about to try again by itself`;
  };
}

/** A run that ended early or hangs says why before anything else on its page. */
function Notice({
  phase,
  text,
  next,
}: {
  readonly phase: SwarmPhase;
  readonly text: string | null;
  readonly next: string | null;
}) {
  const gt = useGT();
  const title =
    phase === "paused"
      ? gt`The swarm is paused`
      : phase === "cancelled"
        ? gt`You stopped this swarm`
        : phase === "problem"
          ? gt`Not everything got done`
          : gt`This swarm ended early`;
  return (
    <section className="flex min-w-0 items-start gap-2.5 glass-panel rounded-xl px-3.5 py-3">
      <SwarmPhaseMark phase={phase} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <h3 className="text-sm leading-5 font-medium text-foreground">
          {title}
          {next === null ? null : (
            <span className="font-normal text-muted-foreground"> · {next}</span>
          )}
        </h3>
        {text === null ? null : (
          <p
            role={phase === "paused" || phase === "problem" ? "alert" : undefined}
            className="mt-0.5 text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground"
          >
            {text}
          </p>
        )}
      </div>
    </section>
  );
}

/** The planner's latest words while there is no plan to draw yet. */
function PlanningWords({
  step,
  environmentId,
}: {
  readonly step: WorkflowStep | null;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(
    step?.threadId == null
      ? null
      : {
          environmentId: (step.environmentId as EnvironmentId | null) ?? environmentId,
          threadId: step.threadId as ThreadId,
        },
  );
  const words =
    compactBotPreviewText(latestBotWords(shell, step?.startedAt ?? null)) ??
    gt`Reading the project and splitting the work into jobs`;
  return (
    <p className="flex min-w-0 items-center gap-2 text-xs leading-5 text-muted-foreground">
      <DotMatrix mark="writing" />
      <span key={words} className="line-clamp-2 min-w-0 motion-safe:animate-label-in">
        {words}
      </span>
    </p>
  );
}

function useCountsLine(): (view: SwarmRunView) => string {
  const gt = useGT();
  return ({ counts, jobs, phase, waves, whole }) => {
    if (phase === "asking") {
      const planned = gt`${plural(
        { count: jobs.length },
        {
          one: part`${{ count: jobs.length }} job`,
          other: part`${{ count: jobs.length }} jobs`,
        },
      )}`;
      return waves.length < 2
        ? planned
        : gt`${{ jobs: planned }}, in ${plural(
            { count: waves.length },
            {
              one: part`${{ count: waves.length }} wave`,
              other: part`${{ count: waves.length }} waves`,
            },
          )}`;
    }
    return [
      whole
        ? gt`${{ done: counts.done }} of ${{ total: jobs.length }} jobs done`
        : gt`${plural(
            { count: counts.done },
            {
              one: part`${{ count: counts.done }} job done`,
              other: part`${{ count: counts.done }} jobs done`,
            },
          )}`,
      counts.working > 0 ? gt` · ${{ count: counts.working }} running` : "",
      counts.held > 0 ? gt` · ${{ count: counts.held }} paused` : "",
      counts.waiting > 0 ? gt` · ${{ count: counts.waiting }} pending` : "",
      counts.failed > 0 ? gt` · ${{ count: counts.failed }} failed` : "",
      counts.blocked > 0 ? gt` · ${{ count: counts.blocked }} blocked` : "",
      counts.cut > 0 ? gt` · ${{ count: counts.cut }} stopped` : "",
    ].join("");
  };
}

/** While the planner thinks, three empty places stand where the team will be. */
const GHOSTS: ReadonlyArray<SwarmMapWorker> = ["1", "2", "3"].map((id) => ({
  id,
  hue: 0,
  state: "planned",
  since: null,
  took: null,
  ghost: true,
}));

/** The frame every state of the run page shares, so a run that loads does not jump. */
export function SwarmRunFrame({
  narrow,
  onBack,
  heading,
  children,
}: {
  readonly narrow: boolean;
  readonly onBack: () => void;
  readonly heading?: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {narrow || heading !== undefined ? (
        <header className="flex shrink-0 items-start gap-1.5 border-b border-border/60 px-4 py-3 sm:px-6">
          {narrow ? (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Back to runs`}
              onClick={onBack}
              className="-ms-2"
            >
              <ArrowLeftIcon />
            </Button>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col gap-3">{heading}</div>
        </header>
      ) : null}
      {children}
    </div>
  );
}

/**
 * One swarm, told as it happens: the team on its map, who does what underneath, and once it is
 * over what it left behind. While the plan waits, the decision stays at the bottom edge.
 */
export function BotSwarmRun({
  bot,
  environmentId,
  run,
  steps,
  questions,
  canOperate,
  narrow,
  onBack,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  /** Null until the run's steps have been read. */
  readonly steps: ReadonlyArray<WorkflowStep> | null;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly canOperate: boolean;
  readonly narrow: boolean;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const phaseWord = useSwarmPhaseWord();
  const endingText = useSwarmEndingText();
  const countsLine = useCountsLine();
  const pausedNext = usePausedNext();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  // Only what the owner opened or closed by hand; everything else follows the phase.
  const [openJobs, setOpenJobs] = useState<ReadonlyMap<string, boolean>>(new Map());
  const known = steps ?? [];
  const accounts = useAccountCount(known, environmentId);

  const question = questions[0] ?? null;
  const asked =
    question === null
      ? null
      : readSwarmPlanData((question.request as { readonly data?: unknown } | null)?.data);
  // The approval takes its plan with it when it closes, so the page holds on to what it said.
  const [approval, setApproval] = useState(() => readRememberedSwarmPlan(run.runId));
  if (approval === null && asked !== null && asked.jobs.length > 0) setApproval(asked);
  const view = swarmRunView({
    run,
    steps: known,
    asking: question !== null,
    asked: asked ?? approval,
    reviewGate: bot.reviewGate,
  });
  const { phase } = view;
  const isPlan = question?.name === MASTER_SWARM_APPROVE_ASK;
  const plan = isPlan && asked?.complete === true ? asked : null;
  const orderOf = new Map(view.waves.flat().map((id, index) => [id, index]));
  const hueOf = (id: string) => swarmWorkerHue(orderOf.get(id) ?? 0, bot.avatarHue);
  const planning = phase === "planning" && view.jobs.length === 0;
  const waves = planning ? [GHOSTS.map((ghost) => ghost.id)] : view.waves;
  const shape = swarmMapShape(
    waves,
    new Map(view.jobs.map((job) => [job.id, job.plan?.dependsOn ?? []])),
    view.integrates,
  );
  const workers = planning
    ? GHOSTS
    : view.jobs.map((job): SwarmMapWorker => {
        const { step } = job;
        return {
          id: job.id,
          hue: hueOf(job.id),
          state: job.state,
          since: job.since,
          took:
            step === null || step.endedAt === null
              ? null
              : workflowStepTime(
                  Math.max(0, Date.parse(step.endedAt) - Date.parse(step.startedAt)),
                  messages,
                  locale,
                ),
        };
      });
  const ending = swarmEnding(run);
  const halted = phase === "paused" || phase === "stopped" || phase === "cancelled";
  const notice = halted
    ? ending !== null
      ? endingText(ending)
      : phase === "paused"
        ? null
        : gt`Nothing more will happen in it.`
    : phase === "problem"
      ? countsLine(view)
      : null;
  const ended = run.endedAt !== null;

  const setJobOpen = (id: string, open: boolean) =>
    setOpenJobs((current) => new Map(current).set(id, open));
  const isOpen = (id: string) => openJobs.get(id) ?? plan !== null;
  const pick = (id: string) => {
    setPickedId(id);
    setJobOpen(id, true);
    contentRef.current?.querySelector(`[id="${CSS.escape(`swarm-job-${id}`)}"]`)?.scrollIntoView({
      block: "nearest",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  };

  return (
    <SwarmRunFrame
      narrow={narrow}
      onBack={onBack}
      heading={
        <>
          <div className="flex min-w-0 items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="line-clamp-2 text-base leading-6 font-medium text-pretty wrap-anywhere text-foreground">
                {masterSwarmDisplayTitle(run.title, bot.name)}
              </h2>
              <p
                style={botToneStyle(bot.avatarHue)}
                className="bot-tone mt-0.5 flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
              >
                <SwarmPhaseMark phase={phase} />
                <SwarmPhaseWord key={phase} phase={phase}>
                  {phaseWord(phase)}
                </SwarmPhaseWord>
                {ended ? (
                  <>
                    <span className="tabular-nums">
                      {workflowStepTime(
                        Math.max(0, Date.parse(run.endedAt!) - Date.parse(run.startedAt)),
                        messages,
                        locale,
                      )}
                    </span>
                    <span className="tabular-nums">
                      {formatRelativeTimeLabel(run.endedAt!, nowMs)}
                    </span>
                  </>
                ) : (
                  <WorkElapsed startedAt={run.startedAt} environmentId={environmentId} />
                )}
                {accounts < 2 ? null : (
                  <span className="tabular-nums">{gt`across ${{ count: accounts }} accounts`}</span>
                )}
              </p>
            </div>
            <RunActions run={run} environmentId={environmentId} canOperate={canOperate} />
          </div>
          <div
            ref={enableMotionAfterPaint}
            style={botToneStyle(bot.avatarHue)}
            className="bot-tone"
          >
            <BotSwarmStages stages={view.stages} environmentId={environmentId} />
          </div>
        </>
      }
    >
      <div
        ref={enableMotionAfterPaint}
        style={botToneStyle(bot.avatarHue)}
        className="bot-tone scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
      >
        <div
          ref={contentRef}
          className="@container/swarm mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-5 px-4 py-5 sm:px-6"
        >
          {!halted && (phase !== "problem" || view.integration !== null) ? null : (
            <Notice
              phase={phase}
              text={notice}
              next={phase === "paused" ? pausedNext(run, nowMs) : null}
            />
          )}
          {view.integration === null ? null : <BotSwarmResult integration={view.integration} />}
          <section className="flex min-w-0 flex-col gap-3">
            <BotSwarmMap
              shape={shape}
              workers={workers}
              masterHue={bot.avatarHue}
              masterFace={masterFaces[phase]}
              masterLabel={bot.name}
              merge={view.stages.find((stage) => stage.id === "merge")?.state ?? "todo"}
              pickedId={pickedId}
              environmentId={environmentId}
              onPick={planning ? undefined : pick}
            />
            {planning ? (
              <PlanningWords
                step={known.findLast((step) => step.name === "plan") ?? null}
                environmentId={environmentId}
              />
            ) : view.jobs.length === 0 ? null : (
              <p className="text-xs leading-5 text-muted-foreground tabular-nums">
                {countsLine(view)}
              </p>
            )}
          </section>
          {plan === null ? (
            question === null ? null : (
              <SwarmQuestionText question={question} plan={isPlan ? asked : null} />
            )
          ) : (
            <SwarmPlanBrief environmentId={environmentId} plan={plan} />
          )}
          {view.jobs.length === 0 ? null : (
            <BotSwarmJobs
              view={view}
              hueOf={hueOf}
              environmentId={environmentId}
              botModelInstanceId={bot.modelSelection?.instanceId ?? null}
              routes={
                (approval?.complete === true ? approval.workerRoutes : undefined) ??
                (bot.swarmRoutes ?? []).map(({ id, label, modelSelection }) => ({
                  id,
                  label,
                  model: modelSelection,
                }))
              }
              isOpen={isOpen}
              onOpenChange={setJobOpen}
            />
          )}
          <BotSwarmLog steps={known} environmentId={environmentId} />
        </div>
      </div>
      <SwarmDecisionBar environmentId={environmentId} question={question} canAnswer={canOperate} />
    </SwarmRunFrame>
  );
}
