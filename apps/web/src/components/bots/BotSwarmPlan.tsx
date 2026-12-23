import { useAtomValue } from "@effect/atom-react";
import { readWorkflowQuestion } from "@stego-dev/client-runtime/workflows";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type WorkflowQuestion,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { GitBranchIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScopeDenied } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { DotMatrix } from "../DotMatrix";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { reportBotActionFailure } from "./BotDetailHeader";
import { FoldingText } from "./BotMessage";
import {
  swarmChainLabel,
  swarmModelLabel,
  swarmPoolLabel,
  type SwarmChains,
  type SwarmPools,
} from "./botSwarmModels";
import {
  MASTER_SWARM_APPROVE_ASK,
  type SwarmPlanDataView,
  type SwarmPlanModelView,
} from "./masterSwarm.logic";

function Fact({ label, children }: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-2xs leading-4 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-xs leading-5 wrap-anywhere text-foreground">{children}</dd>
    </div>
  );
}

function ModelFact({
  model,
  pools,
  chains,
}: {
  readonly model: SwarmPlanModelView;
  readonly pools: SwarmPools;
  readonly chains: SwarmChains;
}) {
  const gt = useGT();
  const route = [
    ...(model.chainId === undefined
      ? []
      : [gt`Fallback chain: ${{ name: swarmChainLabel(model.chainId, chains) }}`]),
    ...(model.poolId === undefined
      ? []
      : [gt`Pool: ${{ name: swarmPoolLabel(model.poolId, pools) }}`]),
  ];
  return (
    <span className="flex min-w-0 flex-col">
      {route.length === 0 ? null : <span>{route.join(" · ")}</span>}
      <span className={cn("font-mono", route.length > 0 && "text-muted-foreground")}>
        {`${model.instanceId} / ${model.model}`}
      </span>
    </span>
  );
}

/** What will happen to the branches, said before the owner agrees to it. */
function BranchPromise({ integrates }: { readonly integrates: boolean }) {
  return (
    <p
      role="note"
      className="flex min-w-0 gap-2 text-xs leading-5 text-pretty wrap-anywhere text-muted-foreground"
    >
      <GitBranchIcon aria-hidden className="mt-0.75 size-3.5 shrink-0 text-icon-muted" />
      <span className="min-w-0">
        {integrates ? (
          <T>
            Approving this plan creates one new local integration branch after all workers succeed.
            The server never changes the source checkout, base branch, index, or worker worktrees,
            and never pushes. Conflicts are kept for manual review.
          </T>
        ) : (
          <T>
            Workers start in separate worktrees from this base ref. Their work is not merged
            automatically.
          </T>
        )}
      </span>
    </p>
  );
}

/** What was asked for, and the settings every worker starts with. */
export function SwarmPlanBrief({
  environmentId,
  plan,
}: {
  readonly environmentId: EnvironmentId;
  readonly plan: Extract<SwarmPlanDataView, { complete: true }>;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const pools = settings?.providerPools ?? {};
  const chains = settings?.providerFailoverChains ?? {};
  const routes = plan.workerRoutes ?? [];
  const used = new Set(plan.jobs.flatMap((job) => (job.route === undefined ? [] : [job.route])));
  const usedRoutes = routes.filter((route) => used.has(route.id));
  const shownRoutes = usedRoutes.length > 0 ? usedRoutes : routes;
  const options = plan.model.options.map((option) => `${option.id}: ${option.value}`).join(", ");
  return (
    <section className="flex min-w-0 flex-col gap-3.5 glass-panel rounded-xl px-4 py-3.5">
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="text-2xs font-medium text-muted-foreground">
          <T>Request</T>
        </h3>
        <div className="text-sm leading-relaxed text-foreground">
          <FoldingText text={plan.request} />
        </div>
      </div>
      <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-2.5 @xl/swarm:grid-cols-3">
        <Fact label={<T>Project</T>}>{plan.project}</Fact>
        <Fact label={<T>Base ref</T>}>
          <span className="font-mono break-all">{plan.baseRef}</span>
        </Fact>
        <Fact label={<T>Concurrency</T>}>
          <span className="tabular-nums">{plan.concurrency}</span>
        </Fact>
        <Fact label={<T>Model</T>}>
          <ModelFact model={plan.model} pools={pools} chains={chains} />
        </Fact>
        {plan.reviewModel === undefined ? null : (
          <Fact label={<T>Review model</T>}>
            <ModelFact model={plan.reviewModel} pools={pools} chains={chains} />
          </Fact>
        )}
        <Fact label={<T>Model options</T>}>{options === "" ? <T>Default</T> : options}</Fact>
        {shownRoutes.length === 0 ? null : (
          <div className="col-span-full min-w-0">
            <dt className="text-2xs leading-4 text-muted-foreground">
              <T>Worker routes</T>
            </dt>
            <dd className="mt-1 min-w-0">
              <ul className="flex min-w-0 flex-col gap-1.5 text-xs">
                {shownRoutes.map((route) => (
                  <li
                    key={route.id}
                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
                  >
                    <Badge variant="secondary" size="sm" className="max-w-full">
                      <span className="truncate">{route.label}</span>
                    </Badge>
                    <span className="min-w-0 wrap-anywhere text-muted-foreground">
                      {swarmModelLabel(route.model, pools, chains)}
                    </span>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
      </dl>
      <BranchPromise integrates={plan.autoIntegrate} />
    </section>
  );
}

/** A question whose data is not a plan this screen can draw: it is shown as the workflow wrote it. */
export function SwarmQuestionText({
  question,
  plan,
}: {
  readonly question: WorkflowQuestion;
  readonly plan: SwarmPlanDataView | null;
}) {
  const view = readWorkflowQuestion(question);
  const fallback = plan?.fallbackJson ?? null;
  return (
    <section className="flex min-w-0 flex-col gap-3 glass-panel rounded-xl px-4 py-3.5">
      {view.body === null ? null : (
        <div className="min-w-0 text-sm leading-relaxed wrap-anywhere">
          <ChatMarkdown text={view.body} cwd={undefined} />
        </div>
      )}
      {fallback === null ? null : (
        <pre className="min-w-0 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere">
          {fallback}
        </pre>
      )}
      {plan?.autoIntegrate === true ? <BranchPromise integrates /> : null}
    </section>
  );
}

/**
 * The decision the run waits for. It stays at the bottom edge however long the plan above is, and
 * folds away once the answer is in.
 */
export function SwarmDecisionBar({
  environmentId,
  question,
  canAnswer,
}: {
  readonly environmentId: EnvironmentId;
  readonly question: WorkflowQuestion | null;
  readonly canAnswer: boolean;
}) {
  const gt = useGT();
  // What it showed stays in it while it folds.
  const [shown, setShown] = useState(question);
  if (question !== null && question !== shown) setShown(question);
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "master swarm answer",
    reportFailure: false,
  });
  const permitted = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(environmentId),
  );
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const [answering, setAnswering] = useState<string | null>(null);
  if (shown === null) return null;
  const view = readWorkflowQuestion(shown);
  const isPlan = shown.name === MASTER_SWARM_APPROVE_ASK;
  const title = isPlan ? gt`Plan approval` : view.title;
  const choose = async (choice: string) => {
    if (answering !== null) return;
    setAnswering(choice);
    const result = await answer({
      environmentId,
      input: { runId: shown.runId, name: shown.name, choice },
    }).finally(() => setAnswering(null));
    reportBotActionFailure(result, gt`Could not send the answer`);
  };
  const actionable = question !== null && canAnswer && permitted && answering === null;
  return (
    <section
      aria-label={title}
      data-open={question !== null || undefined}
      inert={question === null}
      className="grid shrink-0 grid-rows-[0fr] transition-[grid-template-rows] duration-400 ease-drawer data-open:grid-rows-[1fr] data-open:starting:grid-rows-[0fr] motion-reduce:transition-none"
    >
      <div className="min-h-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-border/60 bg-card px-4 py-3 sm:px-6">
          <div className="flex min-w-40 flex-1 items-start gap-2.5">
            <DotMatrix mark={isPlan ? "approve" : "answer"} className="mt-0.5" />
            <div className="min-w-0">
              <h3 className="text-sm leading-5 font-medium wrap-anywhere text-foreground">
                {title}
              </h3>
              <p className="text-xs leading-4.5 text-muted-foreground">
                {readOnly ? (
                  <T>You do not have permission to answer.</T>
                ) : isPlan ? (
                  <T>Nobody starts until you approve.</T>
                ) : (
                  <T>The swarm waits for your answer.</T>
                )}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:w-full max-sm:*:flex-1">
            {view.choices
              // The way forward sits last, where a thumb and a reading eye end up.
              .toSorted(
                (left, right) =>
                  Number(left.value === "approve") - Number(right.value === "approve"),
              )
              .map((choice) => {
                const approve = choice.value === "approve";
                const reject = choice.value === "reject";
                const label = approve ? gt`Approve` : reject ? gt`Reject` : choice.value;
                return (
                  <Button
                    key={choice.value}
                    size="sm-touch"
                    variant={approve ? "default" : "outline"}
                    disabled={!actionable}
                    onClick={() => void choose(choice.value)}
                  >
                    {answering === choice.value ? <Spinner size="xs" /> : null}
                    {label}
                    {choice.description !== null && choice.description !== choice.value
                      ? `, ${choice.description}`
                      : null}
                  </Button>
                );
              })}
          </div>
        </div>
      </div>
    </section>
  );
}
