// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeWorkerThreads from "node:worker_threads";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const workerData = vi.hoisted((): Array<unknown> => []);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      workerData.push(args[1]?.workerData);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

it.effect(
  "starts each memory database at the migration head without the previous user's writes",
  () =>
    Effect.gen(function* () {
      const inFreshDatabase = Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const head = yield* sql<{
          readonly id: number;
        }>`SELECT MAX(migration_id) AS id FROM effect_sql_migrations`;
        assert.equal(head[0]?.id, migrationManifest.at(-1)?.[0]);
        // The copy holds no connection settings; only the set-up can put this one back.
        const settings = yield* sql<{ readonly temp_store: number }>`PRAGMA temp_store`;
        assert.equal(settings[0]?.temp_store, 2);

        // A reused connection or a copy taken at teardown would fail the next CREATE.
        yield* sql`CREATE TABLE private_to_this_scope (id INTEGER PRIMARY KEY)`;
      }).pipe(Effect.provide(SqlitePersistence.layerMemory));

      yield* inFreshDatabase;
      yield* inFreshDatabase;
    }),
);

it.effect("upgrades an existing database on a read-write worker connection", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-upgrade-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* runMigrations({ toMigrationInclusive: 81 });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    const startedBefore = workerData.length;

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        rows.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      const [writerCache] = yield* sql<{ readonly cache_size: number }>`PRAGMA cache_size`;
      assert.equal(writerCache?.cache_size, -16000);
      const [readerTempStore] = yield* sql<{ readonly temp_store: number }>`PRAGMA temp_store`.pipe(
        NodeSqliteClient.readOnly,
      );
      const [readerCache] = yield* sql<{ readonly cache_size: number }>`PRAGMA cache_size`.pipe(
        NodeSqliteClient.readOnly,
      );
      const [readerMmap] = yield* sql<{ readonly mmap_size: number }>`PRAGMA mmap_size`.pipe(
        NodeSqliteClient.readOnly,
      );
      assert.equal(readerTempStore?.temp_store, 2);
      assert.equal(readerCache?.cache_size, -8000);
      assert.equal(readerMmap?.mmap_size, 0);
    }).pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
    );
    const started = workerData.slice(startedBefore) as Array<Record<string, unknown>>;
    const writer = started.find((entry) => entry.readOnly === false);
    assert.isDefined(writer);
    assert.deepInclude(writer!, {
      filename: dbPath,
      readOnly: false,
      requireWal: false,
      allowExtension: false,
      prepareCacheSize: 200,
    });
    assert.instanceOf(writer!.received, Int32Array);
    assert.instanceOf((writer!.received as Int32Array).buffer, SharedArrayBuffer);
    assert.equal((writer!.received as Int32Array).buffer.byteLength, 4);

    const reader = started.find((entry) => entry.readOnly === true);
    assert.isDefined(reader);
    assert.deepEqual(reader!.pragmas, [
      "PRAGMA temp_store = MEMORY;",
      "PRAGMA cache_size = -8000;",
      "PRAGMA mmap_size = 0;",
    ]);

    const checkpointer = started.find((entry) => entry.frames !== undefined);
    assert.isDefined(checkpointer);
    assert.equal(checkpointer!.journalSizeLimitBytes, 128 * 1024 * 1024);
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

const ownStegoHome = Effect.fn(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  // An empty home, so no boot service installed on this machine is read.
  const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  yield* ServerOwnership.acquireServerOwnership(serverRuntimeStatePath).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
});

const migrateTo = (toMigrationInclusive?: number) =>
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    yield* runMigrations({ toMigrationInclusive }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
  });

const latestRecordedMigrationId = Effect.gen(function* () {
  const { dbPath } = yield* ServerConfig.ServerConfig;
  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly id: number }>`
      SELECT MAX(migration_id) AS id FROM effect_sql_migrations
    `;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
  return rows[0]?.id;
});

const layerStegoHome = ServerConfig.layerTest(process.cwd(), { prefix: "t3-sqlite-cli-" });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("layerCliConfig", (it) => {
  it.effect("does not migrate a Stego home a running server owns", () =>
    Effect.gen(function* () {
      const recorded = Math.max(...migrationManifest.map(([id]) => id)) - 1;
      yield* migrateTo(recorded);
      yield* ownStegoHome();

      const opened = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.result,
      );

      assert.equal(yield* latestRecordedMigrationId, recorded);
      assert.equal(opened._tag, "Failure");
      if (opened._tag === "Failure") {
        assert.instanceOf(opened.failure, SqlitePersistence.ServerOwnsDatabaseError);
      }
    }).pipe(Effect.scoped, Effect.provide(layerStegoHome)),
  );

  it.effect("opens a current Stego home while a running server owns it", () =>
    Effect.gen(function* () {
      yield* migrateTo();
      yield* ownStegoHome();

      yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerCliConfig));
    }).pipe(Effect.scoped, Effect.provide(layerStegoHome)),
  );
});
