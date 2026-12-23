import { workflowAgentSummary, workflowAnswer } from "@stego-dev/client-runtime/workflows";
import type { WorkflowRun, WorkflowStep } from "@stego-dev/contracts";

import {
  MASTER_SWARM_APPROVE_ASK,
  readSwarmPlanData,
  readSwarmRunIntegration,
  readSwarmRunJobCounts,
  readSwarmRunResult,
  swarmJobIdFromStepName,
  type SwarmIntegrationView,
  type SwarmPlanDataView,
  type SwarmPlanJobView,
} from "./masterSwarm.logic";

/** Where a run stands, in the words its owner would use for it. */
export type SwarmPhase =
  | "planning"
  | "asking"
  | "working"
  | "reviewing"
  | "merging"
  | "paused"
  | "done"
  | "problem"
  /** It ran to its end, and what is known here does not say how it went. */
  | "finished"
  | "stopped"
  | "cancelled";

const reviewStep = /^(?:candidate|review|correct)\//;

function phaseOfStep(step: { readonly name: string; readonly status: string }): SwarmPhase {
  const { name } = step;
  if (name === "plan" || name === "validate-plan") return "planning";
  if (name === MASTER_SWARM_APPROVE_ASK) return step.status === "running" ? "asking" : "working";
  if (name === "integrate") return "merging";
  return reviewStep.test(name) ? "reviewing" : "working";
}

/** The step a run is on, from what a list knows about it: no list carries a run's steps. */
export function swarmCurrentStep(
  run: Pick<WorkflowRun, "detail" | "progress">,
): { readonly name: string; readonly status: string } | null {
  const step = run.progress?.step;
  if (step != null) return step;
  const name = run.detail?.replace(/^(?:agent|sleep|queue) /, "").trim() ?? "";
  return name === "" ? null : { name, status: "running" };
}

export function swarmPhase(
  run: Pick<WorkflowRun, "status" | "detail" | "progress" | "result">,
  asking: boolean,
): SwarmPhase {
  switch (run.status) {
    case "paused":
      return "paused";
    case "stopped":
    case "skipped":
      return "stopped";
    case "cancelled":
      return "cancelled";
    case "completed": {
      const counts = readSwarmRunJobCounts(run.result);
      const integration = readSwarmRunIntegration(run.result)?.status;
      const unfinished =
        counts === null ? (run.progress?.failed ?? 0) : counts.failed + counts.blocked;
      if (unfinished > 0 || integration === "conflict" || integration === "blocked") {
        return "problem";
      }
      // A list carries a long result as its first line alone, which leaves the outcome out.
      return counts === null ? "finished" : "done";
    }
    case "running":
    case "waiting": {
      if (asking) return "asking";
      const step = swarmCurrentStep(run);
      return step === null ? "planning" : phaseOfStep(step);
    }
  }
}

/** The server ends a run with these sentences when nothing was built. */
const REJECTED_PLAN = /^the swarm plan was rejected(?:: (.+))?$/s;
const INVALID_PLAN = /^planner returned an invalid swarm plan(?:: (.+))?$/s;

export type SwarmEnding =
  | { readonly kind: "rejected" | "invalid-plan"; readonly reason: string | null }
  | { readonly kind: "unanswered" }
  | { readonly kind: "other"; readonly reason: string };

/** Why a run ended before any work was done. Null when it says nothing about it. */
export function swarmEnding(run: Pick<WorkflowRun, "detail">): SwarmEnding | null {
  const detail = run.detail?.trim() ?? "";
  if (detail === "") return null;
  const rejected = REJECTED_PLAN.exec(detail);
  if (rejected !== null) return { kind: "rejected", reason: rejected[1]?.trim() ?? null };
  const invalid = INVALID_PLAN.exec(detail);
  if (invalid !== null) return { kind: "invalid-plan", reason: invalid[1]?.trim() ?? null };
  if (detail === "the swarm plan was not approved") return { kind: "unanswered" };
  return { kind: "other", reason: detail };
}

const pathKey = (path: string) => path.toLowerCase();
const pathsMeet = (left: string, right: string) => {
  const a = pathKey(left);
  const b = pathKey(right);
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
};

/**
 * Which jobs start together, as the server decides it (`buildWaves` in its SwarmPlan): what a job
 * depends on goes first, no two jobs that share a path run at once, and no wave is larger than
 * the plan allows. The approval carries the server's own answer; a run past it does not.
 */
function swarmWaves(
  jobs: ReadonlyArray<Pick<SwarmPlanJobView, "id" | "paths" | "dependsOn">>,
  concurrency: number | null,
): ReadonlyArray<ReadonlyArray<string>> {
  const known = new Set(jobs.map((job) => job.id));
  const placed = new Set<string>();
  const waves: Array<ReadonlyArray<string>> = [];
  let left = [...jobs];
  while (left.length > 0) {
    const wave: Array<(typeof jobs)[number]> = [];
    for (const job of left) {
      if (concurrency !== null && wave.length >= concurrency) break;
      const ready = job.dependsOn.every((id) => placed.has(id) || !known.has(id));
      const clear = !wave.some((other) =>
        other.paths.some((path) => job.paths.some((own) => pathsMeet(path, own))),
      );
      if (ready && clear) wave.push(job);
    }
    // A cycle cannot come from the server; if one ever does, what is left still gets drawn.
    const taken = wave.length === 0 ? left : wave;
    for (const job of taken) placed.add(job.id);
    waves.push(taken.map((job) => job.id));
    left = left.filter((job) => !placed.has(job.id));
  }
  return waves;
}

export type SwarmJobState =
  /** Written down, but the plan is not approved yet. */
  | "planned"
  | "waiting"
  | "working"
  /** It was at work when the run paused, and goes on with it. */
  | "held"
  | "done"
  | "failed"
  | "blocked"
  /** The run ended while it was at work. */
  | "cut"
  /** The run ended before its turn came. */
  | "dropped";

/** Nobody works on it and nothing has come of it: it waits, or never had its turn. */
export const isIdleSwarmJob = (state: SwarmJobState): boolean =>
  state === "planned" ||
  state === "waiting" ||
  state === "held" ||
  state === "cut" ||
  state === "dropped";

export interface SwarmJobView {
  readonly id: string;
  readonly plan: SwarmPlanJobView | null;
  readonly state: SwarmJobState;
  readonly step: WorkflowStep | null;
  /** When what it is doing now began, while it works. */
  readonly since: string | null;
  /** Its closing words, or why it failed or never started. */
  readonly text: string | null;
  /** The review sent it back and it is fixing what was found. */
  readonly correcting: boolean;
}

export type SwarmStageId = "plan" | "approve" | "work" | "review" | "merge";
export type SwarmStageState =
  | "todo"
  | "active"
  | "asking"
  | "paused"
  | "done"
  | "failed"
  | "declined"
  | "stopped";

export interface SwarmStage {
  readonly id: SwarmStageId;
  readonly state: SwarmStageState;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

export interface SwarmRunView {
  readonly phase: SwarmPhase;
  readonly stages: ReadonlyArray<SwarmStage>;
  /** In the order the plan lists them, which is the order they are preferred in. */
  readonly jobs: ReadonlyArray<SwarmJobView>;
  /** `jobs` is every job of the run. Without its plan, only those that started are known. */
  readonly whole: boolean;
  readonly waves: ReadonlyArray<ReadonlyArray<string>>;
  readonly concurrency: number | null;
  readonly integration: SwarmIntegrationView | null;
  /** This version of the swarm brings the workers' branches together by itself. */
  readonly integrates: boolean;
  readonly counts: Readonly<Record<SwarmJobState, number>>;
}

type AcceptedPlan = Pick<SwarmPlanDataView, "jobs" | "concurrency" | "waves"> & {
  /** Null when this copy of the plan does not say. */
  readonly reviewed: boolean | null;
};

function acceptedPlan(
  steps: ReadonlyArray<WorkflowStep>,
  asked: SwarmPlanDataView | null,
): AcceptedPlan | null {
  if (asked !== null && asked.jobs.length > 0) {
    return { ...asked, reviewed: asked.complete ? asked.reviewModel !== undefined : null };
  }
  for (const name of ["validate-plan", "plan"]) {
    const step = steps.find((entry) => entry.name === name && entry.status === "completed");
    const plan = step === undefined ? null : readSwarmPlanData(step.result);
    if (plan !== null && plan.jobs.length > 0) return { ...plan, reviewed: null };
  }
  return null;
}

/** What an agent said in closing. A result too long to keep is stored as cut JSON, not as words. */
export const swarmStepWords = (step: WorkflowStep): string | null =>
  typeof step.result === "string" && step.result.startsWith("{")
    ? step.said
    : workflowAgentSummary(step).said;

/** Stopping a run closes its open steps as failures with this one word. */
const isCutStep = (step: WorkflowStep) => step.status === "failed" && step.detail === "cancelled";

function jobViews(input: {
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly plan: AcceptedPlan | null;
  /** The jobs in the order they start. */
  readonly order: ReadonlyArray<string>;
  readonly asking: boolean;
}): ReadonlyArray<SwarmJobView> {
  const { run, steps, plan } = input;
  const stepOf = new Map<string, WorkflowStep>();
  const correcting = new Map<string, WorkflowStep>();
  for (const step of steps) {
    const id = swarmJobIdFromStepName(step.name);
    if (id !== null) stepOf.set(id, step);
    if (step.status === "running" && step.name.startsWith("correct/")) {
      const fixing = swarmJobIdFromStepName(`dispatch/job/${step.name.slice("correct/".length)}`);
      if (fixing !== null) correcting.set(fixing, step);
    }
  }
  const outcomes = new Map(
    (run.status === "completed" ? readSwarmRunResult(run.result) : []).map((job) => [job.id, job]),
  );
  const planOf = new Map((plan?.jobs ?? []).map((job) => [job.id, job]));
  const ids = new Set([...planOf.keys(), ...stepOf.keys(), ...outcomes.keys()]);
  const views = new Map<string, SwarmJobView>();
  // A plan may list a job before the one it waits for, so each is settled in the order they start.
  for (const id of new Set([...input.order.filter((id) => ids.has(id)), ...ids])) {
    const step = stepOf.get(id) ?? null;
    const correction = correcting.get(id);
    const outcome = outcomes.get(id);
    const jobPlan = planOf.get(id) ?? null;
    const held = (jobPlan?.dependsOn ?? []).some((dependency) => {
      const state = views.get(dependency)?.state;
      return state === "failed" || state === "blocked";
    });
    const state: SwarmJobState =
      outcome !== undefined
        ? outcome.outcome
        : correction !== undefined || step?.status === "running"
          ? run.endedAt !== null
            ? "cut"
            : run.status === "paused"
              ? "held"
              : "working"
          : step?.status === "completed"
            ? "done"
            : step?.status === "failed"
              ? run.endedAt !== null && isCutStep(step)
                ? "cut"
                : "failed"
              : held
                ? "blocked"
                : run.endedAt !== null
                  ? "dropped"
                  : input.asking
                    ? "planned"
                    : "waiting";
    views.set(id, {
      id,
      plan: jobPlan,
      state,
      step,
      since: state === "working" ? ((correction ?? step)?.startedAt ?? null) : null,
      text:
        outcome?.text ??
        (step === null ? null : state === "failed" ? step.detail : swarmStepWords(step)),
      correcting: correction !== undefined,
    });
  }
  return [...ids].map((id) => views.get(id)!);
}

function span(steps: ReadonlyArray<WorkflowStep>): Pick<SwarmStage, "startedAt" | "endedAt"> {
  const [first] = steps;
  if (first === undefined) return { startedAt: null, endedAt: null };
  const ended = steps.every((step) => step.endedAt !== null);
  return {
    startedAt: first.startedAt,
    endedAt: ended
      ? steps.reduce(
          (latest, step) => (step.endedAt! > latest ? step.endedAt! : latest),
          first.endedAt!,
        )
      : null,
  };
}

function stageViews(input: {
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly phase: SwarmPhase;
  /** The phase, or the one a paused run stopped in. */
  readonly at: SwarmPhase;
  readonly jobs: ReadonlyArray<SwarmJobView>;
  readonly integration: SwarmIntegrationView | null;
  readonly integrates: boolean;
  readonly reviewed: boolean;
}): ReadonlyArray<SwarmStage> {
  const { run, steps, phase, at, jobs, integration } = input;
  const named = (name: string) => steps.find((step) => step.name === name) ?? null;
  const planning = steps.filter((step) => step.name === "plan" || step.name === "validate-plan");
  const approve = named(MASTER_SWARM_APPROVE_ASK);
  const jobSteps = steps.filter((step) => swarmJobIdFromStepName(step.name) !== null);
  const reviews = steps.filter((step) => reviewStep.test(step.name));
  const merge = named("integrate");
  const started = jobSteps.length > 0 || jobs.some((job) => job.state === "done");
  const approved =
    started ||
    (approve?.status === "completed" && workflowAnswer(approve.result)?.choice === "approve");
  const broken = jobs.some((job) => job.state === "failed" || job.state === "blocked");
  const settled =
    run.status === "completed" || (jobs.length > 0 && jobs.every((job) => job.state === "done"));
  const over = run.endedAt !== null;
  const broke = (step: WorkflowStep) => step.status === "failed" && !(over && isCutStep(step));
  const cut = (step: WorkflowStep) => over && (step.status === "running" || isCutStep(step));
  const here = (failed: boolean): SwarmStageState =>
    phase !== "paused" ? "active" : failed ? "failed" : "paused";

  const plan: SwarmStageState = planning.some(broke)
    ? "failed"
    : approve !== null || approved || at === "asking"
      ? "done"
      : !over
        ? here(false)
        : planning.some(cut)
          ? "stopped"
          : "todo";
  const approval: SwarmStageState =
    phase === "asking"
      ? "asking"
      : approved
        ? "done"
        : at === "asking"
          ? here(false)
          : approve !== null && over
            ? cut(approve)
              ? "stopped"
              : "declined"
            : "todo";
  const work: SwarmStageState = !approved
    ? "todo"
    : at === "working"
      ? here(broken)
      : broken
        ? "failed"
        : at === "reviewing" || at === "merging" || settled
          ? "done"
          : over
            ? "stopped"
            : "todo";
  const review: SwarmStageState =
    at === "reviewing"
      ? here(reviews.some(broke))
      : reviews.length === 0
        ? "todo"
        : integration?.status === "blocked"
          ? "failed"
          : reviews.some(cut)
            ? "stopped"
            : "done";
  const merged: SwarmStageState =
    at === "merging"
      ? here(merge !== null && broke(merge))
      : integration === null
        ? merge !== null && cut(merge)
          ? "stopped"
          : "todo"
        : integration.status === "conflict"
          ? "asking"
          : integration.status === "blocked"
            ? broken || review === "failed"
              ? "todo"
              : "failed"
            : "done";

  return [
    { id: "plan", state: plan, ...span(planning) },
    { id: "approve", state: approval, ...span(approve === null ? [] : [approve]) },
    { id: "work", state: work, ...span(jobSteps) },
    ...(reviews.length > 0 || input.reviewed || phase === "reviewing"
      ? [{ id: "review" as const, state: review, ...span(reviews) }]
      : []),
    ...(input.integrates
      ? [{ id: "merge" as const, state: merged, ...span(merge === null ? [] : [merge]) }]
      : []),
  ];
}

/** One run as its owner reads it: which stage it is in, who does what, and what came of it. */
export function swarmRunView(input: {
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly asking: boolean;
  /** The plan of the approval, when it is open or this client saw it. */
  readonly asked: SwarmPlanDataView | null;
  /** The bot has its swarms reviewed, which stands in for a plan that does not say. */
  readonly reviewGate: boolean;
}): SwarmRunView {
  const { run, steps, asking } = input;
  const plan = acceptedPlan(steps, input.asked);
  const running = steps.findLast((step) => step.status === "running" && step.kind !== "queue");
  const latest = running ?? steps.findLast((step) => step.kind !== "queue");
  const phase = swarmPhase(
    latest === undefined ? run : { ...run, progress: { done: 0, failed: 0, step: latest } },
    asking,
  );
  const planned = plan?.jobs ?? [];
  const laidOut =
    plan !== null && plan.waves.length > 0
      ? plan.waves
      : swarmWaves(planned, plan?.concurrency ?? null);
  const jobs = jobViews({ run, steps, plan, order: laidOut.flat(), asking });
  const integration = run.status === "completed" ? readSwarmRunIntegration(run.result) : null;
  const integrates = run.version >= 2;
  const extra = jobs.filter((job) => job.plan === null).map((job) => job.id);
  const counts: Record<SwarmJobState, number> = {
    planned: 0,
    waiting: 0,
    working: 0,
    held: 0,
    done: 0,
    failed: 0,
    blocked: 0,
    cut: 0,
    dropped: 0,
  };
  for (const job of jobs) counts[job.state] += 1;
  return {
    phase,
    stages: stageViews({
      run,
      steps,
      phase,
      at: phase !== "paused" ? phase : latest === undefined ? "planning" : phaseOfStep(latest),
      jobs,
      integration,
      integrates,
      reviewed: plan?.reviewed ?? (input.reviewGate && run.endedAt === null),
    }),
    jobs,
    whole:
      plan !== null || (run.status === "completed" && readSwarmRunJobCounts(run.result) !== null),
    waves: extra.length === 0 ? laidOut : [...laidOut, extra],
    concurrency: plan?.concurrency ?? null,
    integration,
    integrates,
    counts,
  };
}

export type SwarmMapNodeKey = "plan" | "merge" | `job:${string}`;

export interface SwarmMapShape {
  readonly columns: number;
  readonly rows: number;
  /** Column and row of each node's cell; a row can fall between two so a column sits centered. */
  readonly cells: ReadonlyMap<SwarmMapNodeKey, { readonly column: number; readonly row: number }>;
  readonly edges: ReadonlyArray<{ readonly from: SwarmMapNodeKey; readonly to: SwarmMapNodeKey }>;
}

export const swarmJobNode = (id: string): SwarmMapNodeKey => `job:${id}`;

/** Where everyone stands: the planner first, a column per wave, and the merge last. */
export function swarmMapShape(
  waves: ReadonlyArray<ReadonlyArray<string>>,
  dependencies: ReadonlyMap<string, ReadonlyArray<string>>,
  integrates: boolean,
): SwarmMapShape {
  const rows = Math.max(1, ...waves.map((wave) => wave.length));
  const cells = new Map<SwarmMapNodeKey, { readonly column: number; readonly row: number }>();
  const middle = (rows - 1) / 2;
  cells.set("plan", { column: 0, row: middle });
  const known = new Set(waves.flat());
  const inputs = (id: string) => (dependencies.get(id) ?? []).filter((other) => known.has(other));
  waves.forEach((wave, index) => {
    // A job stands level with what it waits for, which keeps the lines between them from crossing.
    const level = (id: string) => {
      const from = inputs(id).map((other) => cells.get(swarmJobNode(other))?.row ?? middle);
      return from.length === 0 ? middle : from.reduce((sum, row) => sum + row, 0) / from.length;
    };
    const ordered = wave
      .map((id, place) => ({ id, place, level: level(id) }))
      .toSorted((left, right) => left.level - right.level || left.place - right.place);
    const top = (rows - wave.length) / 2;
    ordered.forEach(({ id }, place) => {
      cells.set(swarmJobNode(id), { column: index + 1, row: top + place });
    });
  });
  const feeds = new Set(waves.flat().flatMap(inputs));
  const edges: Array<{ readonly from: SwarmMapNodeKey; readonly to: SwarmMapNodeKey }> = [];
  for (const id of waves.flat()) {
    const from = inputs(id);
    if (from.length === 0) edges.push({ from: "plan", to: swarmJobNode(id) });
    for (const other of from) edges.push({ from: swarmJobNode(other), to: swarmJobNode(id) });
    if (integrates && !feeds.has(id)) edges.push({ from: swarmJobNode(id), to: "merge" });
  }
  if (integrates) cells.set("merge", { column: waves.length + 1, row: middle });
  return { columns: waves.length + (integrates ? 2 : 1), rows, cells, edges };
}
