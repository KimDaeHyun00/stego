import type * as NodeOS from "node:os";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BOT_LOOK_AROUND_DEFAULT,
  BotId,
  type Bot,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  type WorkflowStartMasterSwarmInput,
} from "@stego-dev/contracts";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { beforeEach, vi } from "vite-plus/test";

import * as BotService from "../bots/BotService.ts";
import { startMasterSwarm } from "../bots/MasterSwarmService.ts";
import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import {
  MASTER_SWARM_V1_VERSION,
  MASTER_SWARM_VERSION,
  MASTER_SWARM_WORKFLOW,
  masterSwarmWorkflow,
  masterSwarmWorkflowV1,
} from "./masterSwarm.ts";
import type { WorkflowDefinition } from "./workflow.ts";
import {
  type AgentResult,
  type SwarmIntegrationInput,
  type SwarmIntegrationResult,
  WorkflowAgentError,
  WorkflowAgents,
} from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import { unavailable, WorkflowForge } from "./WorkflowForge.ts";
import * as Workflows from "./Workflows.ts";
import * as WorkflowStore from "./WorkflowStore.ts";

const host = vi.hoisted(() => ({
  totalmem: 8 * 1024 ** 3,
  freemem: 4 * 1024 ** 3,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOS>();
  return {
    ...actual,
    totalmem: () => host.totalmem,
    freemem: () => host.freemem,
    cpus: () => [],
  };
});

const GiB = 1024 ** 3;

beforeEach(() => {
  host.totalmem = 8 * GiB;
  host.freemem = 4 * GiB;
});

type Started = Parameters<WorkflowAgents["Service"]["start"]>[0];

const fakeAgents = (withIntegration = true) => {
  const turns = new Map<
    string,
    {
      readonly started: Deferred.Deferred<Started>;
      readonly ended: Deferred.Deferred<AgentResult>;
      readonly resultEvents: Array<Deferred.Deferred<void>>;
      resultCount: number;
    }
  >();
  const starts: Array<Started> = [];
  const resultCalls: Array<string> = [];
  const interrupted: Array<{
    readonly threadId: string;
    readonly environment?: string | undefined;
    readonly turnId?: string | undefined;
  }> = [];
  const integrations: Array<SwarmIntegrationInput> = [];
  let integrationResult: SwarmIntegrationResult | undefined;
  let integrationFailure: string | undefined;
  let threads = 0;
  const turn = (key: string) => {
    const known = turns.get(key);
    if (known !== undefined) return known;
    const made = {
      started: Deferred.makeUnsafe<Started>(),
      ended: Deferred.makeUnsafe<AgentResult>(),
      resultEvents: [] as Array<Deferred.Deferred<void>>,
      resultCount: 0,
    };
    turns.set(key, made);
    return made;
  };
  const resultEvent = (key: string, index: number) => {
    const entry = turn(key);
    while (entry.resultEvents.length <= index) {
      entry.resultEvents.push(Deferred.makeUnsafe<void>());
    }
    return entry.resultEvents[index]!;
  };
  return {
    starts,
    resultCalls,
    interrupted,
    integrations,
    integrationResult: (result: SwarmIntegrationResult) => {
      integrationResult = result;
    },
    failIntegration: (reason: string) => {
      integrationFailure = reason;
    },
    service: WorkflowAgents.of({
      start: (input) =>
        Effect.gen(function* () {
          if (yield* SqlClient.SafeIntegers) {
            return yield* new WorkflowAgentError({ reason: "SafeIntegers leaked into a step" });
          }
          starts.push(input);
          yield* Deferred.succeed(turn(input.key).started, input);
          return {
            threadId: input.thread ?? `thread-${++threads}`,
            turnId: input.key,
            ...(input.environment === undefined ? {} : { environment: input.environment }),
          };
        }),
      result: (started) =>
        Effect.gen(function* () {
          resultCalls.push(started.turnId);
          const entry = turn(started.turnId);
          const event = resultEvent(started.turnId, entry.resultCount);
          entry.resultCount += 1;
          yield* Deferred.succeed(event, undefined);
          return yield* Deferred.await(entry.ended);
        }),
      interrupt: (thread) =>
        Effect.gen(function* () {
          if (yield* SqlClient.SafeIntegers) {
            return yield* new WorkflowAgentError({ reason: "SafeIntegers leaked into a stop" });
          }
          interrupted.push(thread);
          const ended =
            thread.turnId !== undefined && turns.has(thread.turnId)
              ? yield* Deferred.isDone(turns.get(thread.turnId)!.ended)
              : false;
          return ended ? ("ended" as const) : ("stopped" as const);
        }),
      ...(withIntegration
        ? {
            previewSwarm: () =>
              Effect.succeed({
                status: "candidate" as const,
                fingerprint: "reviewed-tree",
                patch: "+changed",
              }),
            integrateSwarm: (input: SwarmIntegrationInput) =>
              Effect.gen(function* () {
                if (yield* SqlClient.SafeIntegers) {
                  return yield* new WorkflowAgentError({
                    reason: "SafeIntegers leaked into integration",
                  });
                }
                integrations.push({
                  ...input,
                  jobs: input.jobs.map((job) => ({ ...job, paths: [...job.paths] })),
                });
                if (integrationFailure !== undefined) {
                  return yield* new WorkflowAgentError({ reason: integrationFailure });
                }
                return (
                  integrationResult ?? {
                    status: "merged" as const,
                    branch: "swarm-integration",
                    commit: "integration-commit",
                    paths: input.jobs.flatMap((job) => [...job.paths]),
                    reason: null,
                  }
                );
              }),
          }
        : {}),
    }),
    started: (runId: string, key: string) => Deferred.await(turn(`${runId}/${key}`).started),
    resultCall: (runId: string, key: string, call: number) =>
      Deferred.await(resultEvent(`${runId}/${key}`, call - 1)),
    end: (runId: string, key: string, result: Partial<AgentResult>) =>
      Deferred.succeed(turn(`${runId}/${key}`).ended, {
        ending: "completed" as const,
        detail: "",
        reply: "",
        ...result,
      }),
    startCount: (runId: string, key: string) =>
      starts.filter((input) => input.key === `${runId}/${key}`).length,
  };
};

const harness = Effect.fnUntraced(function* (withIntegration = true) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-master-swarm-" });
  const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
  yield* Effect.provide(
    Effect.andThen(WorkflowsMigration, WorkflowSkippedRunsMigration).pipe(
      Effect.andThen(WorkflowRunTagsMigration),
      Effect.andThen(WorkflowMailSenderMigration),
      Effect.andThen(WorkflowPoolsMigration),
      Effect.andThen(WorkflowRunSubjectMigration),
      Effect.andThen(WorkflowOpenedRunReceiptsMigration),
      Effect.andThen(WorkflowRunTagIndexMigration),
      Effect.andThen(WorkflowRunResultPreviewsMigration),
    ),
    database,
  );
  const agents = fakeAgents(withIntegration);
  const stores: Array<WorkflowStore.WorkflowStore["Service"]> = [];
  const storeLayer = Layer.effect(
    WorkflowStore.WorkflowStore,
    Effect.tap(WorkflowStore.make, (store) =>
      Effect.sync(() => {
        stores.push(store);
      }),
    ),
  );
  const engineOf = (registered: ReadonlyArray<WorkflowDefinition>) =>
    WorkflowEngine.layer(registered, storeLayer).pipe(
      Layer.provide(Layer.succeed(WorkflowAgents, agents.service)),
      Layer.provide(Layer.succeed(WorkflowForge, unavailable)),
      Layer.provide(database),
      Layer.provide(NodeCrypto.layer),
    );
  const clock = yield* Latch.make(true);
  const boot = <A, E>(
    use: Effect.Effect<A, E, Workflows.Workflows>,
    registered: ReadonlyArray<WorkflowDefinition>,
  ) =>
    Effect.raceFirst(
      Effect.scoped(Effect.provide(use, engineOf(registered))),
      Effect.forever(Effect.andThen(clock.await, TestClock.adjust("1 second"))),
    );
  const workflowStore = () => {
    const store = stores.at(-1);
    if (store === undefined) throw new Error("the workflow store is not built yet");
    return store;
  };
  return { agents, boot, workflowStore };
});

const untilStoreChange = <A, E, R>(
  store: WorkflowStore.WorkflowStore["Service"],
  runIds: ReadonlyArray<string>,
  check: Effect.Effect<A | undefined, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      const changes = yield* PubSub.subscribe(store.changes);
      while (true) {
        const result = yield* check;
        if (result !== undefined) return result;
        yield* Effect.repeat(PubSub.take(changes), {
          until: (changed) => runIds.includes(changed),
        });
      }
    }),
  );

const waitForQuestion = (
  store: WorkflowStore.WorkflowStore["Service"],
  workflows: Workflows.Workflows["Service"],
  runId: string,
  name: string,
) =>
  untilStoreChange(
    store,
    [runId],
    Effect.map(workflows.questions, (questions) =>
      questions.find((question) => question.runId === runId && question.name === name),
    ),
  );

const waitForStepStatus = (
  store: WorkflowStore.WorkflowStore["Service"],
  runId: string,
  name: string,
  stepStatus: string,
) =>
  untilStoreChange(
    store,
    [runId],
    Effect.map(store.steps(runId), (steps) => {
      const step = steps.find((candidate) => candidate.name === name);
      return step?.status === stepStatus ? step : undefined;
    }),
  );

const waitForStepThread = (
  store: WorkflowStore.WorkflowStore["Service"],
  runId: string,
  name: string,
) =>
  untilStoreChange(
    store,
    [runId],
    Effect.map(store.steps(runId), (steps) => {
      const step = steps.find((candidate) => candidate.name === name);
      return step?.thread_id === null || step === undefined ? undefined : step;
    }),
  );

const model = {
  instanceId: ProviderInstanceId.make("devin"),
  model: "swe-2-1-max",
  options: [{ id: "reasoning", value: "high" }],
} satisfies ModelSelection;

const masterBot: Bot = {
  id: BotId.make("bot:master"),
  name: "Master",
  purpose: "Coordinate the project",
  avatarSeed: "master",
  avatarHue: 20,
  projectId: ProjectId.make("project-one"),
  role: "master",
  modelSelection: model,
  reviewModelSelection: null,
  planGate: false,
  reviewGate: false,
  runtimeMode: "full-access",
  lookAround: BOT_LOOK_AROUND_DEFAULT,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
};

const koreanRequest = "마이그레이션을 서로 충돌하지 않는 독립 작업으로 나눠 주세요.";

const masterSwarmInput = {
  botId: masterBot.id,
  request: koreanRequest,
  baseRef: "main",
  idempotencyKey: "approve",
} satisfies WorkflowStartMasterSwarmInput;

const masterBotRoster = () =>
  Layer.mock(BotService.BotService)({
    list: () => Effect.succeed({ bots: [masterBot] }),
  });

const startInput = (request = "Split the migration into independent jobs.") => ({
  botId: "bot:master",
  botName: "Master",
  request,
  project: "project-one",
  baseRef: "main",
  model,
});

const plannedJob = (id: string, dependsOn: ReadonlyArray<string> = []) => ({
  id,
  instruction: `Implement ${id}.`,
  paths: [`./src/${id}.ts`],
  acceptanceCriteria: [`${id} behaves as specified.`],
  ...(dependsOn.length === 0 ? {} : { dependsOn }),
});

const approvedPlan = {
  concurrency: 2,
  jobs: [plannedJob("one"), plannedJob("two", ["one"])],
};

const oneJobPlan = {
  concurrency: 1,
  jobs: [plannedJob("one")],
};

const asJson = (value: unknown) => value as Schema.Json;

const firstTurn = (id: string) => `dispatch/job/${encodeURIComponent(id)}/0`;

const status =
  (...statuses: ReadonlyArray<WorkflowStore.WorkflowRunStatus>) =>
  (run: { readonly status: WorkflowStore.WorkflowRunStatus }) =>
    statuses.includes(run.status);

it.effect("startMasterSwarm uses v2 approval and integrates successful workers once", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const roster = masterBotRoster();
        const start = () => startMasterSwarm(masterSwarmInput).pipe(Effect.provide(roster));
        const run = yield* start();
        const duplicate = yield* start();
        assert.deepStrictEqual(duplicate, run);
        const planner = yield* agents.started(run.runId, "plan/0");
        assert.equal(agents.startCount(run.runId, "plan/0"), 1);
        assert.equal(planner.project, "project-one");
        assert.deepStrictEqual(planner.model, model);
        assert.deepStrictEqual(planner.launch?.workspace, { type: "worktree", baseRef: "main" });
        assert.equal(planner.launch?.runtimeMode, "approval-required");
        assert.equal(planner.launch?.interactionMode, "plan");
        const planningDetail = yield* workflows.get(run.runId);
        assert.deepStrictEqual(planningDetail.run.tags, ["bot:bot:master"]);
        assert.include(planner.prompt, "This run only reads");
        assert.include(planner.prompt, "Owned paths must be disjoint");
        assert.include(planner.prompt, "Dependencies do not copy or merge files");
        assert.include(planner.prompt, "only those paths are integrated");
        assert.include(planner.prompt, koreanRequest);

        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(approvedPlan),
        });
        const question = yield* waitForQuestion(
          workflowStore(),
          workflows,
          run.runId,
          "approve-plan",
        );
        const request = question.request as {
          readonly choices: ReadonlyArray<string>;
          readonly kind?: string;
          readonly data: {
            readonly body: string;
            readonly approvalVersion: number;
            readonly autoIntegrate: boolean;
            readonly model: {
              readonly instanceId: string;
              readonly model: string;
              readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }>;
            };
            readonly concurrency: number;
            readonly jobs: ReadonlyArray<{
              readonly id: string;
              readonly instruction: string;
              readonly paths: ReadonlyArray<string>;
              readonly acceptanceCriteria: ReadonlyArray<string>;
              readonly dependsOn: ReadonlyArray<string>;
            }>;
            readonly waves: ReadonlyArray<ReadonlyArray<string>>;
          };
        };
        assert.deepStrictEqual(request.choices, ["approve", "reject"]);
        assert.equal(request.kind, "master-swarm-plan");
        assert.equal(request.data.approvalVersion, MASTER_SWARM_VERSION);
        assert.isTrue(request.data.autoIntegrate);
        assert.deepStrictEqual(request.data.model, {
          instanceId: "devin",
          model: "swe-2-1-max",
          options: [{ id: "reasoning", value: "high" }],
        });
        assert.equal(request.data.concurrency, 2);
        assert.deepStrictEqual(request.data.waves, [["one"], ["two"]]);
        assert.deepStrictEqual(request.data.jobs, [
          {
            id: "one",
            instruction: "Implement one.",
            paths: ["src/one.ts"],
            acceptanceCriteria: ["one behaves as specified."],
            dependsOn: [],
          },
          {
            id: "two",
            instruction: "Implement two.",
            paths: ["src/two.ts"],
            acceptanceCriteria: ["two behaves as specified."],
            dependsOn: ["one"],
          },
        ]);
        assert.include(request.data.body, '**Project:** "project-one"');
        assert.include(request.data.body, "one local integration branch");
        assert.include(request.data.body, "never pushes");
        assert.include(request.data.body, "never changes the source checkout");
        assert.include(request.data.body, '**Base ref:** "main"');
        assert.include(request.data.body, '**Model:** "devin" / "swe-2-1-max"');
        assert.include(request.data.body, '**Model options:** [{"id":"reasoning","value":"high"}]');
        assert.include(request.data.body, koreanRequest);
        assert.include(request.data.body, "### Wave 1");
        assert.include(request.data.body, "### Wave 2");
        assert.include(request.data.body, '#### Job "one"');
        assert.include(request.data.body, '#### Job "two"');
        assert.include(request.data.body, '- Depends on: "one"');
        assert.include(request.data.body, '  - "src/two.ts"');
        assert.include(request.data.body, '  - "two behaves as specified."');
        assert.include(request.data.body, "Implement two.");
        assert.lengthOf(agents.integrations, 0);
        assert.equal(agents.startCount(run.runId, firstTurn("one")), 0);
        assert.equal(agents.startCount(run.runId, firstTurn("two")), 0);
        assert.isFalse(
          agents.starts.some((started) => started.key.startsWith(`${run.runId}/dispatch/`)),
        );

        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        const first = yield* agents.started(run.runId, firstTurn("one"));
        assert.equal(first.project, "project-one");
        assert.deepStrictEqual(first.model, model);
        assert.deepStrictEqual(first.launch?.workspace, { type: "worktree", baseRef: "main" });
        assert.include(first.prompt, "Implement one.");
        assert.include(first.prompt, "- src/one.ts");
        assert.include(first.prompt, "- one behaves as specified.");
        assert.notInclude(first.prompt, "- ./src/one.ts");
        assert.equal(agents.startCount(run.runId, firstTurn("two")), 0);
        const runningDetail = yield* workflows.get(run.runId);
        assert.equal(
          runningDetail.steps.find((step) => step.name === "dispatch/job/one")?.status,
          "running",
        );
        yield* agents.end(run.runId, firstTurn("one"), { reply: "one done" });

        const second = yield* agents.started(run.runId, firstTurn("two"));
        assert.equal(second.project, "project-one");
        assert.deepStrictEqual(second.model, model);
        assert.deepStrictEqual(second.launch?.workspace, { type: "worktree", baseRef: "main" });
        assert.include(second.prompt, "Implement two.");
        assert.include(second.prompt, "- src/two.ts");
        assert.include(second.prompt, "- two behaves as specified.");
        assert.include(second.prompt, 'BEGIN UNTRUSTED RESULT job "one"');
        assert.include(second.prompt, "one done");
        assert.lengthOf(agents.integrations, 0);
        yield* agents.end(run.runId, firstTurn("two"), { reply: "two done" });

        const done = yield* workflows.waitFor(run.runId, status("completed"));
        assert.equal(agents.startCount(run.runId, firstTurn("one")), 1);
        assert.equal(agents.startCount(run.runId, firstTurn("two")), 1);
        assert.lengthOf(agents.integrations, 1);
        const call = agents.integrations[0];
        assert.equal(call?.runId, run.runId);
        assert.equal(call?.workflow, MASTER_SWARM_WORKFLOW);
        assert.equal(call?.project, "project-one");
        assert.equal(call?.baseRef, "main");
        assert.deepStrictEqual(
          call?.jobs.map(({ id, paths }) => ({ id, paths })),
          [
            { id: "one", paths: ["src/one.ts"] },
            { id: "two", paths: ["src/two.ts"] },
          ],
        );
        assert.deepStrictEqual(
          call?.jobs.map(({ threadId }) => threadId),
          ["thread-2", "thread-3"],
        );
        const result = done.result as {
          readonly integration: SwarmIntegrationResult;
          readonly jobs: ReadonlyArray<{
            readonly id: string;
            readonly outcome: string;
            readonly value?: string;
          }>;
        };
        assert.deepStrictEqual(result.integration, {
          status: "merged",
          branch: "swarm-integration",
          commit: "integration-commit",
          paths: ["src/one.ts", "src/two.ts"],
          reason: null,
        });
        assert.deepStrictEqual(
          result.jobs.map(({ id, outcome, value }) => ({ id, outcome, value })),
          [
            { id: "one", outcome: "done", value: "one done" },
            { id: "two", outcome: "done", value: "two done" },
          ],
        );
        const detail = yield* workflows.get(run.runId);
        assert.deepStrictEqual(detail.run.tags, ["bot:bot:master"]);
        const integrateStep = detail.steps.find((step) => step.name === "integrate");
        assert.equal(integrateStep?.status, "completed");
        assert.equal(
          (integrateStep?.result as { readonly value?: SwarmIntegrationResult } | null)?.value
            ?.status,
          "merged",
        );
      }),
      [masterSwarmWorkflowV1, masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("v1 approval never integrates successful worker worktrees", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "legacy-v1",
          version: MASTER_SWARM_V1_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(oneJobPlan),
        });
        const question = yield* waitForQuestion(
          workflowStore(),
          workflows,
          run.runId,
          "approve-plan",
        );
        const request = question.request as {
          readonly data: {
            readonly approvalVersion: number;
            readonly autoIntegrate: boolean;
            readonly body: string;
          };
        };
        assert.equal(request.data.approvalVersion, MASTER_SWARM_V1_VERSION);
        assert.isFalse(request.data.autoIntegrate);
        assert.include(request.data.body, "Their work is not merged automatically.");
        assert.equal(agents.startCount(run.runId, firstTurn("one")), 0);

        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        yield* agents.started(run.runId, firstTurn("one"));
        yield* agents.end(run.runId, firstTurn("one"), { reply: "one done" });

        const done = yield* workflows.waitFor(run.runId, status("completed"));
        const result = done.result as {
          readonly integration: string;
          readonly jobs: ReadonlyArray<{
            readonly id: string;
            readonly outcome: string;
            readonly value?: string;
          }>;
        };
        assert.lengthOf(agents.integrations, 0);
        assert.equal(
          result.integration,
          "not started: review each worktree and resolve conflicts manually",
        );
        assert.deepStrictEqual(
          result.jobs.map(({ id, outcome, value }) => ({ id, outcome, value })),
          [{ id: "one", outcome: "done", value: "one done" }],
        );
        const detail = yield* workflows.get(run.runId);
        assert.isFalse(detail.steps.some((step) => step.name === "integrate"));
      }),
      [masterSwarmWorkflowV1, masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("review requires a new verdict after correcting only the rejected worker", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(
          MASTER_SWARM_WORKFLOW,
          { ...startInput(), reviewModel: model },
          { idempotencyKey: "review", version: MASTER_SWARM_VERSION },
        );
        const id = run.runId;
        yield* agents.started(id, "plan/0");
        yield* agents.end(id, "plan/0", { reply: "planned", output: asJson(approvedPlan) });
        yield* waitForQuestion(workflowStore(), workflows, id, "approve-plan");
        yield* workflows.answer(id, "approve-plan", { choice: "approve" });
        for (const name of ["one", "two"]) {
          yield* agents.started(id, firstTurn(name));
          yield* agents.end(id, firstTurn(name), { reply: name + " draft" });
        }
        const first = yield* agents.started(id, "review/1/0");
        assert.include(first.prompt, "+changed");
        yield* agents.end(id, "review/1/0", {
          reply: "reject",
          output: { approved: false, feedback: "fix one", repairJobs: ["one"] },
        });
        const fix = yield* agents.started(id, "correct/one/0");
        assert.isDefined(fix.thread);
        assert.include(fix.prompt, "fix one");
        yield* agents.end(id, "correct/one/0", { reply: "one corrected" });
        const second = yield* agents.started(id, "review/2/0");
        assert.isUndefined(second.thread);
        assert.include(second.prompt, "one corrected");
        assert.lengthOf(agents.integrations, 0);
        yield* agents.end(id, "review/2/0", {
          reply: "accepted",
          output: { approved: true, feedback: "passes", repairJobs: [] },
        });
        const done = yield* workflows.waitFor(id, status("completed"));
        assert.equal(
          (done.result as { jobs: Array<{ value: string }> }).jobs[0]?.value,
          "one corrected",
        );
        assert.equal(agents.integrations[0]?.reviewedCandidate, "reviewed-tree");
        assert.lengthOf(agents.integrations, 1);
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("v2 approval covers and performs local integration after every worker succeeds", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "integrate",
          version: MASTER_SWARM_VERSION,
        });
        const planner = yield* agents.started(run.runId, "plan/0");
        assert.include(planner.prompt, "only those paths are integrated");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(approvedPlan),
        });
        const question = yield* waitForQuestion(
          workflowStore(),
          workflows,
          run.runId,
          "approve-plan",
        );
        const request = question.request as {
          readonly data: {
            readonly approvalVersion: number;
            readonly autoIntegrate: boolean;
            readonly body: string;
          };
        };
        assert.equal(request.data.approvalVersion, MASTER_SWARM_VERSION);
        assert.isTrue(request.data.autoIntegrate);
        assert.include(request.data.body, "one local integration branch");
        assert.include(request.data.body, "never pushes");
        assert.include(request.data.body, "never changes the source checkout");
        assert.lengthOf(agents.integrations, 0);

        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        yield* agents.started(run.runId, firstTurn("one"));
        yield* agents.end(run.runId, firstTurn("one"), { reply: "one done" });
        yield* agents.started(run.runId, firstTurn("two"));
        assert.lengthOf(agents.integrations, 0);
        yield* agents.end(run.runId, firstTurn("two"), { reply: "two done" });

        const done = yield* workflows.waitFor(run.runId, status("completed"));
        assert.lengthOf(agents.integrations, 1);
        const call = agents.integrations[0];
        assert.equal(call?.runId, run.runId);
        assert.equal(call?.workflow, MASTER_SWARM_WORKFLOW);
        assert.equal(call?.project, "project-one");
        assert.equal(call?.baseRef, "main");
        assert.deepStrictEqual(
          call?.jobs.map(({ id, paths }) => ({ id, paths })),
          [
            { id: "one", paths: ["src/one.ts"] },
            { id: "two", paths: ["src/two.ts"] },
          ],
        );
        assert.deepStrictEqual(
          call?.jobs.map(({ threadId }) => threadId),
          ["thread-2", "thread-3"],
        );
        const result = done.result as {
          readonly integration: SwarmIntegrationResult;
          readonly jobs: ReadonlyArray<{ readonly outcome: string }>;
        };
        assert.deepStrictEqual(result.integration, {
          status: "merged",
          branch: "swarm-integration",
          commit: "integration-commit",
          paths: ["src/one.ts", "src/two.ts"],
          reason: null,
        });
        assert.deepStrictEqual(
          result.jobs.map(({ outcome }) => outcome),
          ["done", "done"],
        );
        const integrateStep = (yield* workflows.get(run.runId)).steps.find(
          (step) => step.name === "integrate",
        );
        assert.equal(integrateStep?.status, "completed");
        assert.equal(
          (integrateStep?.result as { readonly value?: SwarmIntegrationResult } | null)?.value
            ?.status,
          "merged",
        );
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("startMasterSwarm closes integration as blocked for failed and blocked workers", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* startMasterSwarm({
          ...masterSwarmInput,
          idempotencyKey: "blocked-integration",
        }).pipe(Effect.provide(masterBotRoster()));
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(approvedPlan),
        });
        yield* waitForQuestion(workflowStore(), workflows, run.runId, "approve-plan");
        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        yield* agents.started(run.runId, firstTurn("one"));
        yield* agents.end(run.runId, firstTurn("one"), {
          ending: "stopped",
          detail: "worker stopped in test",
        });

        const done = yield* workflows.waitFor(run.runId, status("completed"));
        const result = done.result as {
          readonly integration: SwarmIntegrationResult;
          readonly jobs: ReadonlyArray<{
            readonly id: string;
            readonly outcome: string;
            readonly reason?: string;
          }>;
        };
        assert.lengthOf(agents.integrations, 0);
        assert.equal(result.integration.status, "blocked");
        assert.isNull(result.integration.branch);
        assert.isNull(result.integration.commit);
        assert.deepStrictEqual(result.integration.paths, []);
        assert.include(result.integration.reason ?? "", 'job "one" ended as failed');
        assert.include(result.integration.reason ?? "", "worker stopped in test");
        assert.deepStrictEqual(
          result.jobs.map(({ id, outcome }) => ({ id, outcome })),
          [
            { id: "one", outcome: "failed" },
            { id: "two", outcome: "blocked" },
          ],
        );
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("missing integration capability closes the result as blocked", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness(false);
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "missing-integration",
          version: MASTER_SWARM_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(oneJobPlan),
        });
        yield* waitForQuestion(workflowStore(), workflows, run.runId, "approve-plan");
        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        yield* agents.started(run.runId, firstTurn("one"));
        yield* agents.end(run.runId, firstTurn("one"), { reply: "one done" });

        const done = yield* workflows.waitFor(run.runId, status("completed"));
        const result = done.result as { readonly integration: SwarmIntegrationResult };
        assert.equal(result.integration.status, "blocked");
        assert.include(result.integration.reason ?? "", "cannot integrate swarms");
        assert.isNull(result.integration.branch);
        assert.isNull(result.integration.commit);
        assert.deepStrictEqual(result.integration.paths, []);
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("integration conflicts are preserved in the completed result", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    agents.integrationResult({
      status: "conflict",
      branch: "swarm-integration",
      commit: null,
      paths: ["src/one.ts"],
      reason: "src/one.ts conflicts with the base ref",
    });
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "conflict-integration",
          version: MASTER_SWARM_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(oneJobPlan),
        });
        yield* waitForQuestion(workflowStore(), workflows, run.runId, "approve-plan");
        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        yield* agents.started(run.runId, firstTurn("one"));
        yield* agents.end(run.runId, firstTurn("one"), { reply: "one done" });

        const done = yield* workflows.waitFor(run.runId, status("completed"));
        const result = done.result as { readonly integration: SwarmIntegrationResult };
        assert.lengthOf(agents.integrations, 1);
        assert.deepStrictEqual(result.integration, {
          status: "conflict",
          branch: "swarm-integration",
          commit: null,
          paths: ["src/one.ts"],
          reason: "src/one.ts conflicts with the base ref",
        });
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("integration errors become structured blocked results", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    agents.failIntegration("bad base ref");
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "failed-integration",
          version: MASTER_SWARM_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(oneJobPlan),
        });
        yield* waitForQuestion(workflowStore(), workflows, run.runId, "approve-plan");
        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        yield* agents.started(run.runId, firstTurn("one"));
        yield* agents.end(run.runId, firstTurn("one"), { reply: "one done" });

        const done = yield* workflows.waitFor(run.runId, status("completed"));
        const result = done.result as { readonly integration: SwarmIntegrationResult };
        assert.lengthOf(agents.integrations, 1);
        assert.equal(result.integration.status, "blocked");
        assert.isNull(result.integration.branch);
        assert.isNull(result.integration.commit);
        assert.deepStrictEqual(result.integration.paths, []);
        assert.include(result.integration.reason ?? "", "integration failed");
        assert.include(result.integration.reason ?? "", "bad base ref");
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("cancelling during dispatch interrupts workers and never integrates", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "cancel-integration",
          version: MASTER_SWARM_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(oneJobPlan),
        });
        yield* waitForQuestion(workflowStore(), workflows, run.runId, "approve-plan");
        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        yield* agents.started(run.runId, firstTurn("one"));
        yield* waitForStepThread(workflowStore(), run.runId, "dispatch/job/one");
        yield* workflows.cancel(run.runId, "not needed");

        const detail = yield* workflows.get(run.runId);
        assert.equal(detail.run.status, "cancelled");
        assert.deepStrictEqual(
          agents.interrupted.map(({ turnId }) => turnId),
          [`${run.runId}/${firstTurn("one")}`],
        );
        assert.lengthOf(agents.integrations, 0);
        assert.isFalse(detail.steps.some((step) => step.name === "integrate"));
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("rejection stops the run before any worker dispatch", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "reject",
          version: MASTER_SWARM_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(oneJobPlan),
        });
        yield* waitForQuestion(workflowStore(), workflows, run.runId, "approve-plan");
        yield* workflows.answer(run.runId, "approve-plan", {
          choice: "reject",
          reason: "not independent enough",
        });
        const stopped = yield* workflows.waitFor(run.runId, status("stopped"));
        assert.equal(stopped.detail, "the swarm plan was rejected: not independent enough");
        assert.equal(agents.startCount(run.runId, firstTurn("one")), 0);
        assert.lengthOf(agents.starts, 1);
        const detail = yield* workflows.get(run.runId);
        assert.isFalse(detail.steps.some((step) => step.name.startsWith("dispatch/")));
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an invalid planner output stops before any approval question or dispatch", () =>
  Effect.gen(function* () {
    const { agents, boot } = yield* harness();
    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const invalidPlan = {
          concurrency: 1,
          jobs: [plannedJob("one"), plannedJob("two", ["missing"])],
        };
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "invalid",
          version: MASTER_SWARM_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(invalidPlan),
        });
        const stopped = yield* workflows.waitFor(run.runId, status("stopped"));
        assert.include(stopped.detail ?? "", "planner returned an invalid swarm plan");
        assert.include(stopped.detail ?? "", 'depends on unknown job "missing"');
        assert.equal(agents.startCount(run.runId, firstTurn("one")), 0);
        assert.equal(agents.startCount(run.runId, firstTurn("two")), 0);
        const detail = yield* workflows.get(run.runId);
        const validation = detail.steps.find((step) => step.name === "validate-plan");
        assert.equal(
          (validation?.result as { readonly outcome?: string } | null)?.outcome,
          "failed",
        );
        assert.isFalse(detail.steps.some((step) => step.name.startsWith("dispatch/")));
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("restart replays the validated plan and open approval without replanning", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    const first = yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "replay",
          version: MASTER_SWARM_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(oneJobPlan),
        });
        const question = yield* waitForQuestion(
          workflowStore(),
          workflows,
          run.runId,
          "approve-plan",
        );
        return { runId: run.runId, askedAt: question.askedAt };
      }),
      [masterSwarmWorkflow],
    );

    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        yield* workflows.sweep;
        const question = yield* waitForQuestion(
          workflowStore(),
          workflows,
          first.runId,
          "approve-plan",
        );
        assert.equal(question.askedAt, first.askedAt);
        assert.equal(agents.startCount(first.runId, "plan/0"), 1);
        yield* workflows.answer(first.runId, "approve-plan", { choice: "approve" });
        const worker = yield* agents.started(first.runId, firstTurn("one"));
        assert.include(worker.prompt, "- src/one.ts");
        assert.notInclude(worker.prompt, "- ./src/one.ts");
        assert.equal(agents.startCount(first.runId, firstTurn("one")), 1);
        yield* agents.end(first.runId, firstTurn("one"), { reply: "finished after restart" });
        const done = yield* workflows.waitFor(first.runId, status("completed"));
        const result = done.result as {
          readonly integration: SwarmIntegrationResult;
          readonly jobs: ReadonlyArray<{
            readonly id: string;
            readonly outcome: string;
            readonly value?: string;
          }>;
        };
        assert.deepStrictEqual(
          result.jobs.map(({ id, outcome, value }) => ({ id, outcome, value })),
          [{ id: "one", outcome: "done", value: "finished after restart" }],
        );
        assert.equal(result.integration.status, "merged");
        assert.lengthOf(agents.integrations, 1);
        assert.equal(agents.integrations[0]?.runId, first.runId);
        assert.equal(agents.startCount(first.runId, "plan/0"), 1);
        assert.equal(agents.startCount(first.runId, firstTurn("one")), 1);
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("restart replays a journaled integration without invoking it again", () =>
  Effect.gen(function* () {
    const { agents, boot, workflowStore } = yield* harness();
    const runId = yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, startInput(), {
          idempotencyKey: "integration-replay",
          version: MASTER_SWARM_VERSION,
        });
        yield* agents.started(run.runId, "plan/0");
        yield* agents.end(run.runId, "plan/0", {
          reply: "planned",
          output: asJson(oneJobPlan),
        });
        yield* waitForQuestion(workflowStore(), workflows, run.runId, "approve-plan");
        yield* workflows.answer(run.runId, "approve-plan", { choice: "approve" });
        yield* agents.started(run.runId, firstTurn("one"));
        yield* agents.end(run.runId, firstTurn("one"), { reply: "one done" });
        yield* waitForStepStatus(workflowStore(), run.runId, "integrate", "completed");
        assert.lengthOf(agents.integrations, 1);
        return run.runId;
      }),
      [masterSwarmWorkflow],
    );

    yield* boot(
      Effect.gen(function* () {
        const workflows = yield* Workflows.Workflows;
        yield* workflows.sweep;
        const done = yield* workflows.waitFor(runId, status("completed"));
        const result = done.result as { readonly integration: SwarmIntegrationResult };
        assert.equal(result.integration.status, "merged");
        assert.lengthOf(agents.integrations, 1);
        assert.equal(agents.startCount(runId, "plan/0"), 1);
        assert.equal(agents.startCount(runId, firstTurn("one")), 1);
      }),
      [masterSwarmWorkflow],
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
