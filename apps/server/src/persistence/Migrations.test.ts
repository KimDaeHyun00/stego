import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@stego-dev/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@stego-dev/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { migrationManifest, runMigrations } from "./Migrations.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps,
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("backfills pre-receipt bot task outcomes without inventing receipts", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 134 });
      const now = "2026-01-01T00:00:00.000Z";
      yield* sql`
        INSERT INTO bots ${sql.insert({
          bot_id: "bot:migration",
          name: "Migration Ada",
          purpose: "Test migration backfill",
          avatar_seed: "seed",
          avatar_hue: 20,
          project_id: "project:migration",
          model_selection_json: null,
          created_at: now,
          updated_at: now,
          archived_at: null,
        })}
      `;
      yield* sql`
        INSERT INTO bot_tasks ${sql.insert([
          {
            task_id: "bot-task:done",
            bot_id: "bot:migration",
            ordinal: 1,
            prompt: "done",
            status: "done",
            thread_id: null,
            created_at: now,
            completed_at: now,
          },
          {
            task_id: "bot-task:failed",
            bot_id: "bot:migration",
            ordinal: 2,
            prompt: "failed",
            status: "failed",
            thread_id: null,
            created_at: now,
            completed_at: now,
          },
          {
            task_id: "bot-task:cancelled",
            bot_id: "bot:migration",
            ordinal: 3,
            prompt: "cancelled",
            status: "cancelled",
            thread_id: null,
            created_at: now,
            completed_at: now,
          },
          {
            task_id: "bot-task:queued",
            bot_id: "bot:migration",
            ordinal: 4,
            prompt: "queued",
            status: "queued",
            thread_id: null,
            created_at: now,
            completed_at: null,
          },
          {
            task_id: "bot-task:active",
            bot_id: "bot:migration",
            ordinal: 5,
            prompt: "active",
            status: "active",
            thread_id: null,
            created_at: now,
            completed_at: null,
          },
        ])}
      `;

      yield* runMigrations();

      const rows = yield* sql<{ readonly status: string; readonly outcome: string | null }>`
        SELECT status, outcome FROM bot_tasks ORDER BY ordinal
      `;
      assert.deepStrictEqual(rows, [
        { status: "done", outcome: "completed_unverified" },
        { status: "failed", outcome: "failed" },
        { status: "cancelled", outcome: "cancelled" },
        { status: "queued", outcome: null },
        { status: "active", outcome: null },
      ]);
      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(bot_tasks)`;
      assert.isTrue(columns.some((column) => column.name === "outcome_detail_json"));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the bot plan gate as opt-in and plans as nullable", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 135 });
      const now = "2026-01-01T00:00:00.000Z";
      yield* sql`
        INSERT INTO bots ${sql.insert({
          bot_id: "bot:plan-migration",
          name: "Migration Ada",
          purpose: "Test plan gate migration",
          avatar_seed: "seed",
          avatar_hue: 20,
          project_id: "project:migration",
          model_selection_json: null,
          created_at: now,
          updated_at: now,
          archived_at: null,
        })}
      `;
      yield* sql`
        INSERT INTO bot_tasks ${sql.insert({
          task_id: "bot-task:plan-migration",
          bot_id: "bot:plan-migration",
          ordinal: 1,
          prompt: "existing work",
          status: "queued",
          thread_id: null,
          created_at: now,
          completed_at: null,
        })}
      `;

      yield* runMigrations();

      const [bot] = yield* sql<{ readonly plan_gate: number }>`
        SELECT plan_gate FROM bots WHERE bot_id = 'bot:plan-migration'
      `;
      assert.strictEqual(bot?.plan_gate, 0);
      const [task] = yield* sql<{ readonly plan_text: string | null }>`
        SELECT plan_text FROM bot_tasks WHERE task_id = 'bot-task:plan-migration'
      `;
      assert.strictEqual(task?.plan_text, null);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the bot review model selection as a nullable override", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 148 });
      const now = "2026-01-01T00:00:00.000Z";
      yield* sql`
        INSERT INTO bots ${sql.insert({
          bot_id: "bot:review-model-migration",
          name: "Migration Ada",
          purpose: "Test review model migration",
          avatar_seed: "seed",
          avatar_hue: 20,
          project_id: "project:migration",
          model_selection_json: null,
          created_at: now,
          updated_at: now,
          archived_at: null,
        })}
      `;

      yield* runMigrations();

      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(bots)`;
      assert.isTrue(columns.some((column) => column.name === "review_model_selection_json"));
      const [bot] = yield* sql<{ readonly review_model_selection_json: string | null }>`
        SELECT review_model_selection_json FROM bots WHERE bot_id = 'bot:review-model-migration'
      `;
      assert.strictEqual(bot?.review_model_selection_json, null);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips image bytes stored before #49136 from tool rows with a viewedImagePath", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.isUndefined(source.data);
      assert.strictEqual(source.sizeBytes, 3072);
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
