import { ProviderOptionSelections } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { buildSwarmPlan, type SwarmPlan, type SwarmPlanInput } from "../harness/SwarmPlan.ts";
import { swarm, type SwarmJobOutcome, type SwarmResult } from "./swarm.ts";
import { step, stop, tags, title, workflow } from "./workflow.ts";
import { agent, ask } from "./workflowAgent.ts";
import {
  type SwarmIntegrationJob,
  SwarmIntegrationResult,
  WorkflowAgents,
} from "./WorkflowAgents.ts";

export const MASTER_SWARM_WORKFLOW = "stego-master-swarm";
export const MASTER_SWARM_V1_VERSION = 1;
export const MASTER_SWARM_VERSION = 2;

const ModelInput = Schema.Struct({
  instanceId: Schema.String,
  model: Schema.String,
  options: Schema.optionalKey(ProviderOptionSelections),
});

/** The fixed start input of the trusted master-swarm workflow. */
export const MasterSwarmWorkflowInput = Schema.Struct({
  botId: Schema.String,
  botName: Schema.String,
  request: Schema.String,
  project: Schema.String,
  baseRef: Schema.String,
  model: ModelInput,
});
export type MasterSwarmWorkflowInput = typeof MasterSwarmWorkflowInput.Type;

const PlannerJob = Schema.Struct({
  id: Schema.String,
  instruction: Schema.String,
  paths: Schema.Array(Schema.String),
  acceptanceCriteria: Schema.Array(Schema.String),
  dependsOn: Schema.optionalKey(Schema.Array(Schema.String)),
});

const PlannerPlan = Schema.Struct({
  concurrency: Schema.Int,
  jobs: Schema.Array(PlannerJob),
});

const ValidatedJob = Schema.Struct({
  id: Schema.String,
  instruction: Schema.String,
  paths: Schema.Array(Schema.String),
  acceptanceCriteria: Schema.Array(Schema.String),
  dependsOn: Schema.Array(Schema.String),
});

/** The canonical planner output after `buildSwarmPlan` has accepted and normalized it. */
const ValidatedPlanInput = Schema.Struct({
  concurrency: Schema.Int,
  jobs: Schema.Array(ValidatedJob),
});

const canonicalInput = (plan: SwarmPlan): SwarmPlanInput => ({
  concurrency: plan.concurrency,
  jobs: plan.jobs.map((job) => ({
    id: job.id,
    instruction: job.instruction,
    paths: [...job.paths],
    acceptanceCriteria: [...job.acceptanceCriteria],
    dependsOn: [...job.dependsOn],
  })),
});

const json = (value: string) => JSON.stringify(value);

const fenced = (value: string) => {
  let longest = 0;
  for (const match of value.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}text\n${value}\n${fence}`;
};

const list = (values: ReadonlyArray<string>) =>
  values.length === 0 ? ["  - none"] : values.map((value) => `  - ${json(value)}`);

const modelOptions = (input: MasterSwarmWorkflowInput) =>
  input.model.options === undefined ? "default" : JSON.stringify(input.model.options);

/** Markdown the existing question cards render, with every fact needed for an informed approval. */
const planPreview = (input: MasterSwarmWorkflowInput, plan: SwarmPlan, autoIntegrate: boolean) => {
  const lines = [
    "## Master swarm plan",
    "",
    `**Bot:** ${json(input.botName)} (${json(input.botId)})`,
    `**Project:** ${json(input.project)}`,
    `**Base ref:** ${json(input.baseRef)}`,
    `**Model:** ${json(input.model.instanceId)} / ${json(input.model.model)}`,
    `**Model options:** ${modelOptions(input)}`,
    `**Concurrency:** ${plan.concurrency}`,
    "",
    "**Request:**",
    "",
    fenced(input.request),
    "",
    autoIntegrate
      ? "After approval, workers start in separate worktrees from this base ref. When every worker succeeds, the server creates one local integration branch and merges only each job's owned paths. It never pushes and never changes the source checkout, base branch, index, or worker worktrees. If any worker fails or is blocked, nothing is integrated."
      : "Workers start in separate worktrees from this base ref. Their work is not merged automatically.",
  ];
  plan.waves.forEach((wave, index) => {
    lines.push("", `### Wave ${index + 1}`);
    for (const job of wave) {
      lines.push(
        "",
        `#### Job ${json(job.id)}`,
        "",
        `- Depends on: ${job.dependsOn.length === 0 ? "none" : job.dependsOn.map(json).join(", ")}`,
        "- Owned paths:",
        ...list(job.paths),
        "- Acceptance criteria:",
        ...list(job.acceptanceCriteria),
        "- Instruction:",
        "",
        fenced(job.instruction),
      );
    }
  });
  return lines.join("\n");
};

const plannerBrief = (input: MasterSwarmWorkflowInput, autoIntegrate: boolean) =>
  [
    "Plan this master-bot request as independent implementation jobs for a worker swarm. Do not implement the work yourself.",
    "",
    "This run only reads. Inspect the repository and run read-only commands, but change nothing. You are in plan mode: anything you would change, describe in the plan instead. Do not edit files, do not run commands that change anything, and do not retry a refused command.",
    "",
    "Return one structured plan with 1 to 10 jobs. Input order is priority order.",
    "Every job needs a unique non-empty id, complete worker instructions, at least one owned repository-relative path, and at least one acceptance criterion the worker can check.",
    "Owned paths must be disjoint. If two pieces of work must edit the same file, or one needs the other's edits, keep them in one job.",
    "Use dependsOn only when a job must start after another job or needs its final reply as text. Dependencies do not copy or merge files between worktrees.",
    "Every worker starts in a fresh isolated worktree from the same base ref. Plan accordingly.",
    ...(autoIntegrate
      ? [
          "After every worker succeeds, the trusted server creates one local integration branch and merges only each job's owned paths into it. It never pushes and never changes the source checkout, base branch, index, or worker worktrees.",
          "Owned paths must cover every file the worker may change: only those paths are integrated.",
        ]
      : []),
    "Set concurrency to a positive integer no greater than the number of jobs.",
    "",
    `Master bot: ${input.botName} (${input.botId})`,
    `Base ref: ${input.baseRef}`,
    "",
    "Change request:",
    input.request,
  ].join("\n");

const approvalData = (
  input: MasterSwarmWorkflowInput,
  plan: SwarmPlan,
  body: string,
  version: number,
  autoIntegrate: boolean,
): Schema.Json => ({
  body,
  approvalVersion: version,
  autoIntegrate,
  bot: { id: input.botId, name: input.botName },
  request: input.request,
  project: input.project,
  baseRef: input.baseRef,
  model:
    input.model.options === undefined
      ? { instanceId: input.model.instanceId, model: input.model.model }
      : {
          instanceId: input.model.instanceId,
          model: input.model.model,
          options: input.model.options.map(({ id, value }) => ({ id, value })),
        },
  concurrency: plan.concurrency,
  jobs: plan.jobs.map((job) => ({
    id: job.id,
    instruction: job.instruction,
    paths: [...job.paths],
    acceptanceCriteria: [...job.acceptanceCriteria],
    dependsOn: [...job.dependsOn],
  })),
  waves: plan.waves.map((wave) => wave.map((job) => job.id)),
});

const blockedIntegration = (reason: string): SwarmIntegrationResult => ({
  status: "blocked",
  branch: null,
  commit: null,
  paths: [],
  reason,
});

type DoneJobOutcome = Extract<SwarmJobOutcome, { readonly outcome: "done" }>;

const integrateResult = (
  runId: string,
  input: MasterSwarmWorkflowInput,
  plan: SwarmPlan,
  result: SwarmResult,
  agents: WorkflowAgents["Service"],
) =>
  step.try(
    "integrate",
    { returns: SwarmIntegrationResult },
    Effect.gen(function* () {
      const incomplete = result.jobs.find((job) => job.outcome !== "done");
      if (incomplete !== undefined) {
        return blockedIntegration(
          `integration did not start because job ${json(incomplete.id)} ended as ${incomplete.outcome}: ${incomplete.reason}`,
        );
      }
      const integrateSwarm = agents.integrateSwarm;
      if (integrateSwarm === undefined) {
        return blockedIntegration(
          "integration did not start because this server cannot integrate swarms",
        );
      }
      const done = new Map<string, DoneJobOutcome>();
      for (const job of result.jobs) {
        if (job.outcome === "done") done.set(job.id, job);
      }
      const jobs: SwarmIntegrationJob[] = [];
      for (const planned of plan.jobs) {
        const outcome = done.get(planned.id);
        if (outcome === undefined) {
          return blockedIntegration(
            `integration did not start because job ${json(planned.id)} has no completed worker`,
          );
        }
        jobs.push({
          id: planned.id,
          paths: [...planned.paths],
          threadId: outcome.thread.threadId,
          ...(outcome.thread.environment === undefined
            ? {}
            : { environment: outcome.thread.environment }),
        });
      }
      return yield* integrateSwarm({
        runId,
        workflow: MASTER_SWARM_WORKFLOW,
        project: input.project,
        baseRef: input.baseRef,
        jobs,
      });
    }),
  );

const masterSwarmBody = (version: number, autoIntegrate: boolean) =>
  Effect.fn(function* (payload: MasterSwarmWorkflowInput, run: { readonly id: string }) {
    yield* tags([`bot:${payload.botId}`]);
    const summary = payload.request.replace(/\s+/g, " ").trim();
    yield* title(
      `Master swarm for ${payload.botName}: ${summary.length <= 80 ? summary : `${summary.slice(0, 77)}...`}`,
    );

    const agents = yield* WorkflowAgents;
    const planned = yield* agent("plan", {
      project: payload.project,
      model: payload.model,
      timeout: "30 minutes",
      returns: PlannerPlan,
      workspace: { type: "worktree", baseRef: payload.baseRef },
      runtimeMode: "approval-required",
      interactionMode: "plan",
      title: `${MASTER_SWARM_WORKFLOW}: plan`,
      brief: plannerBrief(payload, autoIntegrate),
    });

    const validation = yield* step.try(
      "validate-plan",
      { returns: ValidatedPlanInput },
      Effect.sync(() => canonicalInput(buildSwarmPlan(planned.value))),
    );
    if (validation.outcome === "failed") {
      return yield* stop(`planner returned an invalid swarm plan: ${validation.reason}`);
    }

    // Pure and deterministic on replay: validation already accepted this exact canonical input.
    const plan = buildSwarmPlan(validation.value);
    const preview = planPreview(payload, plan, autoIntegrate);
    const approval = yield* ask("approve-plan", {
      title: `Approve ${plan.jobs.length} master-swarm ${plan.jobs.length === 1 ? "job" : "jobs"}?`,
      choices: ["approve", "reject"],
      kind: "master-swarm-plan",
      data: approvalData(payload, plan, preview, version, autoIntegrate),
    });
    if (Option.isNone(approval)) {
      return yield* stop("the swarm plan was not approved");
    }
    if (approval.value.choice !== "approve") {
      const reason = approval.value.reason?.trim();
      return yield* stop(`the swarm plan was rejected${reason ? `: ${reason}` : ""}`);
    }

    const result = yield* swarm("dispatch", {
      plan: validation.value,
      project: payload.project,
      model: payload.model,
      baseRef: payload.baseRef,
    });
    if (!autoIntegrate) {
      yield* Effect.logWarning(
        `${MASTER_SWARM_WORKFLOW}@${version} does not integrate worker worktrees; local integration requires version ${MASTER_SWARM_VERSION}.`,
      );
      return {
        jobs: result.jobs,
        integration: "not started: review each worktree and resolve conflicts manually",
      };
    }

    const integrated = yield* integrateResult(run.id, payload, plan, result, agents);
    return {
      jobs: result.jobs,
      integration:
        integrated.outcome === "done"
          ? integrated.value
          : blockedIntegration(`integration failed: ${integrated.reason}`),
    };
  });

/** Trusted built-in master-swarm orchestration. Users cannot edit or shadow this definition. */
export const masterSwarmWorkflowV1 = workflow(
  MASTER_SWARM_WORKFLOW,
  {
    version: MASTER_SWARM_V1_VERSION,
    payload: MasterSwarmWorkflowInput,
    asks: { "master-swarm-plan": "Master swarm plan approval" },
  },
  masterSwarmBody(MASTER_SWARM_V1_VERSION, false),
);

/** Trusted built-in master-swarm orchestration. Users cannot edit or shadow this definition. */
export const masterSwarmWorkflow = workflow(
  MASTER_SWARM_WORKFLOW,
  {
    version: MASTER_SWARM_VERSION,
    payload: MasterSwarmWorkflowInput,
    asks: { "master-swarm-plan": "Master swarm plan approval" },
  },
  masterSwarmBody(MASTER_SWARM_VERSION, true),
);

/** Trusted workflows registered by the server itself, ahead of every user definition file. */
export const builtinWorkflows = [masterSwarmWorkflowV1, masterSwarmWorkflow] as const;
