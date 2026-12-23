import { workflowStepTime } from "@stego-dev/client-runtime/workflows";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  WorkflowStep,
} from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon, FileCode2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import ChatMarkdown from "../ChatMarkdown";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { BotAvatar } from "./BotAvatar";
import { WorkElapsed } from "./BotLiveTurn";
import { botToneStyle } from "./BotMessage";
import { SwarmJobMark } from "./BotSwarmPhase";
import { latestBotWords } from "./BotsHome.logic";
import { compactBotPreviewText } from "./BotStatus.logic";
import {
  swarmModelLabel,
  swarmWorkerAccount,
  type SwarmChains,
  type SwarmPools,
} from "./botSwarmModels";
import { isIdleSwarmJob, type SwarmJobView, type SwarmRunView } from "./botSwarmRun.logic";
import { swarmWorkerFace } from "./botSwarmWorkers";
import { useSwarmJobWord } from "./useSwarmWords";

/** A kind of worker the master may hand a job to, as the owner named it. */
export interface SwarmJobRoute {
  readonly id: string;
  readonly label: string;
  readonly model: Parameters<typeof swarmModelLabel>[0];
}

/** The thread behind a step: what the worker says right now, and on which account it runs. */
function useWorkerThread(step: WorkflowStep | null, environmentId: EnvironmentId) {
  const threadEnvironmentId = (step?.environmentId as EnvironmentId | null) ?? environmentId;
  const shell = useQuietThreadShell(
    step?.threadId == null
      ? null
      : { environmentId: threadEnvironmentId, threadId: step.threadId as ThreadId },
  );
  const settings = useEnvironmentSettings(threadEnvironmentId);
  return { shell, settings, environmentId: threadEnvironmentId };
}

export function useOpenSwarmThread(environmentId: EnvironmentId) {
  const navigate = useNavigate();
  return (step: WorkflowStep) => {
    if (step.threadId === null) return;
    void navigate({
      to: "/threads/$environmentId/$threadId",
      params: { environmentId: step.environmentId ?? environmentId, threadId: step.threadId },
    });
  };
}

function workerAccount(thread: ReturnType<typeof useWorkerThread>) {
  const { shell, settings } = thread;
  return shell === null || !shell.providerInstanceId
    ? null
    : swarmWorkerAccount(
        shell.providerInstanceId,
        shell.modelSelection?.poolId,
        settings?.providerInstances ?? {},
        settings?.providerPools ?? {},
      );
}

function AccountIcon({ thread }: { readonly thread: ReturnType<typeof useWorkerThread> }) {
  const account = workerAccount(thread);
  return account === null ? null : (
    <ProviderInstanceIcon
      driverKind={account.driverKind}
      displayName={account.displayName}
      accentColor={account.accentColor}
      className="size-3.5 max-sm:hidden"
      iconClassName="size-3.5"
    />
  );
}

/** The account a worker runs on, and how it got there when that was not the plain way. */
function WorkerAccount({
  thread,
  botModelInstanceId,
}: {
  readonly thread: ReturnType<typeof useWorkerThread>;
  readonly botModelInstanceId: ProviderInstanceId | null;
}) {
  const gt = useGT();
  const { shell } = thread;
  const account = workerAccount(thread);
  if (shell === null || account === null) return null;
  const selection = shell.modelSelection;
  const hop =
    selection?.chainHopIndex !== undefined && selection.chainHopIndex > 0
      ? selection.chainHopIndex + 1
      : null;
  const switched = selection !== undefined && selection.instanceId !== shell.providerInstanceId;
  const spread =
    selection?.poolId !== undefined &&
    botModelInstanceId !== null &&
    shell.providerInstanceId !== botModelInstanceId;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <Badge variant="outline" size="sm" className="max-w-full">
        <ProviderInstanceIcon
          driverKind={account.driverKind}
          displayName={account.displayName}
          accentColor={account.accentColor}
          className="size-3.5"
          iconClassName="size-3.5"
        />
        <span className="truncate">{account.displayName}</span>
      </Badge>
      {hop === null ? null : (
        <Badge variant="warning" size="sm">
          <span className="tabular-nums">{gt`Hop #${{ number: hop }}`}</span>
        </Badge>
      )}
      {switched || spread ? (
        <Badge variant="info" size="sm">
          {selection?.poolId !== undefined ? <T>Pool routed</T> : <T>Auto-switched</T>}
        </Badge>
      ) : null}
    </span>
  );
}

function Detail({ title, children }: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h5 className="text-2xs font-medium text-muted-foreground">{title}</h5>
      {children}
    </div>
  );
}

/** What it waits for, or why it never got its turn, in terms of the jobs around it. */
function useStandingText(jobs: ReadonlyArray<SwarmJobView>): (job: SwarmJobView) => string | null {
  const gt = useGT();
  const byId = new Map(jobs.map((job) => [job.id, job]));
  return (job) => {
    const inputs = job.plan?.dependsOn ?? [];
    const named = (states: ReadonlyArray<SwarmJobView["state"]>) =>
      inputs
        .filter((id) => {
          const state = byId.get(id)?.state;
          return state !== undefined && states.includes(state);
        })
        .join(", ");
    switch (job.state) {
      case "planned":
        return inputs.length === 0
          ? gt({ context: "a swarm job that depends on no other job" })`Can start right away`
          : gt`after ${{ depends: inputs.join(", ") }}`;
      case "waiting": {
        const open = named(["waiting", "working", "held"]);
        return open === "" ? gt`Next in line` : gt`Waits for ${{ jobs: open }}`;
      }
      case "blocked": {
        const broken = named(["failed", "blocked"]);
        return broken === "" ? job.text : gt`Could not start: ${{ jobs: broken }} did not finish`;
      }
      case "held":
        return gt`Goes on when the swarm does`;
      case "cut":
        return gt`Stopped before it finished`;
      case "dropped":
        return gt`The swarm ended before its turn`;
      case "working":
      case "done":
      case "failed":
        return null;
    }
  };
}

function JobRow({
  job,
  hue,
  standing,
  environmentId,
  botModelInstanceId,
  route,
  pools,
  chains,
  open,
  onOpenChange,
}: {
  readonly job: SwarmJobView;
  readonly hue: number;
  readonly standing: string | null;
  readonly environmentId: EnvironmentId;
  readonly botModelInstanceId: ProviderInstanceId | null;
  readonly route: SwarmJobRoute | undefined;
  readonly pools: SwarmPools;
  readonly chains: SwarmChains;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const word = useSwarmJobWord()(job.state);
  const openThread = useOpenSwarmThread(environmentId);
  const thread = useWorkerThread(job.step, environmentId);
  const { step, plan, state } = job;
  const words =
    state === "working" ? compactBotPreviewText(latestBotWords(thread.shell, job.since)) : null;
  const line =
    state === "working"
      ? (words ??
        (job.correcting
          ? gt`Fixing what the review found`
          : gt({ context: "a swarm worker that has said nothing yet" })`On it`))
      : (standing ?? compactBotPreviewText(job.text));
  const took =
    step === null || step.endedAt === null
      ? null
      : workflowStepTime(
          Math.max(0, Date.parse(step.endedAt) - Date.parse(step.startedAt)),
          messages,
          locale,
        );
  const routeLabel = plan?.route === undefined ? null : (route?.label ?? plan.route);
  const modelLabel = swarmModelLabel(plan?.model ?? route?.model ?? null, pools, chains);
  return (
    <li
      id={`swarm-job-${job.id}`}
      style={botToneStyle(hue)}
      className="bot-tone scroll-mt-4 list-none"
    >
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <CollapsibleTrigger
          render={
            <button
              type="button"
              className="group/job flex min-h-13 w-full min-w-0 items-center gap-2.5 px-3 py-2 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
            />
          }
        >
          <span
            className={cn(
              "flex shrink-0 transition-[opacity,filter] duration-500 motion-reduce:transition-none",
              isIdleSwarmJob(state) && "opacity-55 grayscale-50",
            )}
          >
            <BotAvatar
              hue={hue}
              face={swarmWorkerFace(state)}
              still={state !== "working"}
              className="size-6"
            />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 truncate text-sm leading-5 font-medium text-foreground">
                {job.id}
              </span>
              {routeLabel === null ? null : (
                <Badge
                  variant="secondary"
                  size="sm"
                  className="max-w-32 shrink @max-[26rem]/swarm:hidden"
                >
                  <span className="truncate">{routeLabel}</span>
                </Badge>
              )}
            </span>
            <span className="flex min-h-4.5 min-w-0 items-center text-xs leading-4.5 text-muted-foreground">
              {line === null ? null : (
                <span
                  key={state === "working" ? line : state}
                  className={cn(
                    "min-w-0 truncate motion-safe:in-data-[motion=on]:animate-label-in",
                    state === "failed" && "text-error-foreground",
                  )}
                >
                  {line}
                </span>
              )}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2 text-2xs text-muted-foreground tabular-nums">
            <AccountIcon thread={thread} />
            {step !== null && step.attempts > 1 ? (
              <span className="max-sm:hidden">{gt`try ${{ attempts: step.attempts }}`}</span>
            ) : null}
            {job.since !== null ? (
              <WorkElapsed startedAt={job.since} environmentId={environmentId} inButton />
            ) : (
              took
            )}
            <SwarmJobMark state={state} />
            <span className="sr-only">{word}</span>
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 transition-transform duration-250 ease-drawer group-data-panel-open/job:rotate-180 motion-reduce:transition-none"
            />
          </span>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="flex min-w-0 flex-col gap-3.5 ps-11.5 pe-4 pt-1 pb-4 max-sm:ps-3">
            {job.text !== null && state !== "blocked" ? (
              <Detail title={state === "failed" ? <T>What went wrong</T> : <T>What it reported</T>}>
                {state === "failed" ? (
                  <p role="alert" className="text-xs leading-5 wrap-anywhere text-error-foreground">
                    {job.text}
                  </p>
                ) : (
                  <div className="text-sm leading-relaxed wrap-anywhere text-foreground/90">
                    <ChatMarkdown text={job.text} cwd={undefined} lineBreaks />
                  </div>
                )}
              </Detail>
            ) : null}
            {plan === null ? null : (
              <>
                <Detail title={<T>Instruction</T>}>
                  <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground/90">
                    {plan.instruction}
                  </p>
                </Detail>
                <div className="grid min-w-0 grid-cols-1 gap-3.5 sm:grid-cols-2">
                  {plan.acceptanceCriteria.length === 0 ? null : (
                    <Detail title={<T>Acceptance criteria</T>}>
                      <ul className="flex flex-col gap-1 text-xs leading-5 wrap-anywhere text-secondary-label">
                        {plan.acceptanceCriteria.map((criterion) => (
                          <li key={criterion} className="flex min-w-0 gap-2">
                            <span
                              aria-hidden
                              className="mt-2 size-1 shrink-0 rounded-full bg-foreground/35"
                            />
                            <span className="min-w-0">{criterion}</span>
                          </li>
                        ))}
                      </ul>
                    </Detail>
                  )}
                  {plan.paths.length === 0 ? null : (
                    <Detail title={<T>Owned paths</T>}>
                      <ul className="flex flex-col gap-1">
                        {plan.paths.map((path) => (
                          <li
                            key={path}
                            className="flex min-w-0 items-start gap-1.5 text-xs leading-5 text-secondary-label"
                          >
                            <FileCode2Icon
                              aria-hidden
                              className="mt-0.75 size-3.5 shrink-0 text-icon-muted"
                            />
                            <span className="min-w-0 font-mono break-all">{path}</span>
                          </li>
                        ))}
                      </ul>
                    </Detail>
                  )}
                </div>
              </>
            )}
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">
              {/* The closed row has no room for it on a phone. */}
              {routeLabel === null ? null : (
                <Badge
                  variant="secondary"
                  size="sm"
                  className="max-w-full @min-[26rem]/swarm:hidden"
                >
                  <span className="truncate">{routeLabel}</span>
                </Badge>
              )}
              {step === null ? (
                modelLabel === null ? null : (
                  <span className="min-w-0 text-xs wrap-anywhere text-muted-foreground">
                    {modelLabel}
                  </span>
                )
              ) : (
                <WorkerAccount thread={thread} botModelInstanceId={botModelInstanceId} />
              )}
              {step?.threadId == null ? null : (
                <Button
                  size="sm-touch"
                  variant="outline"
                  aria-label={gt`Evidence for ${{ step: job.id }}`}
                  onClick={() => openThread(step)}
                  className="ms-auto"
                >
                  <T>Open its thread</T>
                  <ArrowUpRightIcon />
                </Button>
              )}
            </div>
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}

/** Every job of the run, grouped by when it starts. While a plan waits for its owner all are open. */
export function BotSwarmJobs({
  view,
  hueOf,
  environmentId,
  botModelInstanceId,
  routes,
  isOpen,
  onOpenChange,
}: {
  readonly view: SwarmRunView;
  readonly hueOf: (jobId: string) => number;
  readonly environmentId: EnvironmentId;
  readonly botModelInstanceId: ProviderInstanceId | null;
  readonly routes: ReadonlyArray<SwarmJobRoute>;
  readonly isOpen: (jobId: string) => boolean;
  readonly onOpenChange: (jobId: string, open: boolean) => void;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const standingText = useStandingText(view.jobs);
  const byId = new Map(view.jobs.map((job) => [job.id, job]));
  const routeOf = new Map(routes.map((route) => [route.id, route]));
  return (
    <ol className="flex min-w-0 flex-col gap-4">
      {view.waves.map((wave, index) => (
        <li key={wave[0] ?? index} className="flex min-w-0 list-none flex-col gap-1.5">
          <h4 className="flex items-baseline gap-1.5 px-1 text-xs">
            <span className="text-foreground">{gt`Wave ${{ number: index + 1 }}`}</span>
            {wave.length < 2 ? null : (
              <span className="text-muted-foreground">
                {gt`${{ count: wave.length }} side by side`}
              </span>
            )}
          </h4>
          <ol className="flex min-w-0 flex-col divide-y divide-border/60 overflow-clip glass-panel rounded-xl">
            {wave.map((id) => {
              const job = byId.get(id);
              if (job === undefined) return null;
              return (
                <JobRow
                  key={id}
                  job={job}
                  hue={hueOf(id)}
                  standing={standingText(job)}
                  environmentId={environmentId}
                  botModelInstanceId={botModelInstanceId}
                  route={job.plan?.route === undefined ? undefined : routeOf.get(job.plan.route)}
                  pools={settings?.providerPools ?? {}}
                  chains={settings?.providerFailoverChains ?? {}}
                  open={isOpen(id)}
                  onOpenChange={(open) => onOpenChange(id, open)}
                />
              );
            })}
          </ol>
        </li>
      ))}
    </ol>
  );
}
