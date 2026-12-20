import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { WorkflowRunsSnapshot } from "@stego-dev/contracts";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowSkippedRunsMigration from "../persistence/Migrations/113_WorkflowSkippedRuns.ts";
import WorkflowRunTagsMigration from "../persistence/Migrations/115_WorkflowRunTags.ts";
import WorkflowMailSenderMigration from "../persistence/Migrations/117_WorkflowMailSender.ts";
import WorkflowPoolsMigration from "../persistence/Migrations/118_WorkflowPools.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import WorkflowOpenedRunReceiptsMigration from "../persistence/Migrations/122_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndexMigration from "../persistence/Migrations/123_WorkflowRunTagIndex.ts";
import WorkflowRunResultPreviewsMigration from "../persistence/Migrations/131_WorkflowRunResultPreviews.ts";
import { MASTER_SWARM_VERSION, MASTER_SWARM_WORKFLOW, builtinWorkflows } from "./masterSwarm.ts";
import type { WorkflowDefinition } from "./workflow.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import * as Workflows from "./Workflows.ts";

const setup = Effect.fnUntraced(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-master-swarm-runtime-" });
  const directory = path.join(home, "workflows");
  const at = (name: string) => path.join(directory, name);
  yield* fileSystem.makeDirectory(directory);
  const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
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
  const made = WorkflowRuntime.make(
    Effect.succeed((definitions: ReadonlyArray<WorkflowDefinition>) =>
      WorkflowEngine.layer(definitions).pipe(
        Layer.provide(
          Layer.succeed(
            WorkflowAgents,
            WorkflowAgents.of({
              start: (input) =>
                Effect.succeed({ threadId: `thread-${input.key}`, turnId: input.key }),
              result: () => Effect.never,
              interrupt: () => Effect.succeed("stopped" as const),
            }),
          ),
        ),
        Layer.provide(database),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
    directory,
    Effect.succeed(true),
    builtinWorkflows,
  );
  return { at, directory, fileSystem, made, runtime: Layer.effectContext(made) };
});

const shadow = (version: number) =>
  `T3.workflow(${JSON.stringify(MASTER_SWARM_WORKFLOW)}, { version: ${version}, payload: Schema.Struct({}) }, () => Effect.void);\n`;

const ordinary =
  'T3.workflow("ordinary", { version: 1, payload: Schema.Struct({}) }, () => Effect.void);\n';

const masterInput = {
  botId: "bot:master",
  botName: "Master",
  request: "Split the migration.",
  project: "project-one",
  baseRef: "main",
  model: { instanceId: "test-instance", model: "test-model" },
};

const masterSummary = (snapshot: WorkflowRunsSnapshot) =>
  snapshot.workflows.filter((workflow) => workflow.name === MASTER_SWARM_WORKFLOW);

it.effect("the runtime registers the trusted builtin without any user definition file", () =>
  Effect.gen(function* () {
    const { runtime } = yield* setup();
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const snapshot = Option.getOrThrow(
        yield* Stream.runHead(Workflows.wholeLists(workflows.watch)),
      );
      assert.deepStrictEqual(masterSummary(snapshot), [
        {
          name: MASTER_SWARM_WORKFLOW,
          version: MASTER_SWARM_VERSION,
          triggers: [],
          asks: [{ kind: "master-swarm-plan", label: "Master swarm plan approval" }],
        },
      ]);
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("user definitions cannot shadow or replace the trusted builtin at any version", () =>
  Effect.gen(function* () {
    const { at, fileSystem, runtime } = yield* setup();
    yield* fileSystem.writeFileString(at("shadow.ts"), shadow(MASTER_SWARM_VERSION + 1));
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const snapshot = Option.getOrThrow(
        yield* Stream.runHead(Workflows.wholeLists(workflows.watch)),
      );
      assert.deepStrictEqual(masterSummary(snapshot), [
        {
          name: MASTER_SWARM_WORKFLOW,
          version: MASTER_SWARM_VERSION,
          triggers: [],
          asks: [{ kind: "master-swarm-plan", label: "Master swarm plan approval" }],
        },
      ]);

      const read = yield* definitions.read;
      const file = read.files.find((candidate) => candidate.name === "shadow.ts");
      assert.deepStrictEqual(file?.workflows, []);
      assert.include(file?.problems[0]?.message ?? "", "trusted built-in workflow");
      assert.include(read.problem ?? "", `${MASTER_SWARM_WORKFLOW} is a trusted built-in workflow`);

      const saved = yield* definitions.save("other.ts", shadow(MASTER_SWARM_VERSION));
      assert.isFalse(saved.changed);
      assert.include(saved.problems[0]?.message ?? "", "trusted built-in workflow");
      assert.isFalse(yield* fileSystem.exists(at("other.ts")));
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an unfinished builtin run does not block removal of unrelated user workflows", () =>
  Effect.gen(function* () {
    const { at, fileSystem, runtime } = yield* setup();
    yield* fileSystem.writeFileString(at("ordinary.ts"), ordinary);
    yield* Effect.gen(function* () {
      const workflows = yield* Workflows.Workflows;
      const definitions = yield* WorkflowRuntime.WorkflowDefinitions;
      const run = yield* workflows.start(MASTER_SWARM_WORKFLOW, masterInput, {
        idempotencyKey: "unfinished-builtin",
        version: MASTER_SWARM_VERSION,
      });
      yield* workflows.waitFor(run.runId, (current) => current.status === "waiting");
      assert.deepStrictEqual(yield* definitions.remove("ordinary.ts"), {
        changed: true,
        problems: [],
      });
      assert.isFalse(yield* fileSystem.exists(at("ordinary.ts")));
    }).pipe(
      Effect.provide(runtime),
      Effect.scoped,
      Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("the trusted builtin stays behind the workflows-enabled gate", () =>
  Effect.gen(function* () {
    const { directory, made } = yield* setup();
    yield* Effect.gen(function* () {
      const { turn, context } = yield* WorkflowRuntime.gate(made, directory);
      const workflows = Context.get(context, Workflows.Workflows);
      const start = workflows.start(MASTER_SWARM_WORKFLOW, masterInput, {
        idempotencyKey: "gated-builtin",
        version: MASTER_SWARM_VERSION,
      });
      assert.equal((yield* Effect.flip(start)).message, Workflows.OFF);
      yield* turn(true);
      const snapshot = Option.getOrThrow(
        yield* Stream.runHead(Workflows.wholeLists(workflows.watch)),
      );
      assert.lengthOf(masterSummary(snapshot), 1);
      yield* turn(false);
      assert.equal((yield* Effect.flip(workflows.list())).message, Workflows.OFF);
    }).pipe(Effect.scoped, Effect.raceFirst(Effect.forever(TestClock.adjust("1 second"))));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
