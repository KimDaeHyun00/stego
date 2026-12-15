import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectionReplay from "../../orchestration-v2/testkit/ProjectionReplay.ts";
import { runMigrations } from "../Migrations.ts";

const updatedAt = "2026-09-01T00:00:00.000Z";
const thread = (id: string) => ({
  id,
  projectId: "project-1",
  title: id,
  providerInstanceId: "codex",
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  forkedFrom: null,
  createdAt: updatedAt,
  updatedAt,
  archivedAt: null,
  deletedAt: null,
});

const layer = it.layer(
  ProjectionReplay.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        EventStore.layer,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      ).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
  ),
);

layer("138_BotThreadOwnership", (it) => {
  it.effect("stamps bound threads and their creation events, leaves unbound threads alone", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 137 });

      for (const fixture of [thread("bound"), thread("unbound")]) {
        const payload = JSON.stringify(fixture);
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json
          ) VALUES (
            ${fixture.id}, 'project-1', ${fixture.title}, 'codex', 'full-access', 'default',
            ${updatedAt}, ${updatedAt}, ${payload}
          )
        `;
        yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
            actor_kind, payload_json, metadata_json, application_event_version
          ) VALUES (
            ${`event:${fixture.id}`}, 'thread', ${fixture.id}, 0, 'thread.created', ${updatedAt},
            'user', ${payload}, '{}', 2
          )
        `;
      }
      yield* sql`
        INSERT INTO bot_tasks (task_id, bot_id, ordinal, prompt, status, thread_id, created_at)
        VALUES ('task:1', 'bot:1', 1, 'do the thing', 'done', 'bound', ${updatedAt})
      `;

      assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 138 }), [
        [138, "BotThreadOwnership"],
      ]);

      const [boundRow] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = 'bound'
      `;
      assert.equal(JSON.parse(boundRow!.payload_json).botId, "bot:1");
      const [unboundRow] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = 'unbound'
      `;
      assert.equal(JSON.parse(unboundRow!.payload_json).botId, undefined);

      const [boundEvent] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event:bound'
      `;
      assert.equal(JSON.parse(boundEvent!.payload_json).botId, "bot:1");
      const [unboundEvent] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event:unbound'
      `;
      assert.equal(JSON.parse(unboundEvent!.payload_json).botId, undefined);

      // A replay reads the events back into projections; the stamp must survive it.
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      assert.isTrue((yield* maintenance.rebuild).valid);
      const [rebuilt] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = 'bound'
      `;
      assert.equal(JSON.parse(rebuilt!.payload_json).botId, "bot:1");
    }),
  );
});
