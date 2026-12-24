import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as DatabaseMaintenance from "./DatabaseMaintenance.ts";
import * as DatabaseStorage from "./DatabaseStorage.ts";
import * as Sqlite from "./Sqlite.ts";

const freePages = Effect.map(
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`,
  ),
  (rows) => rows[0]?.freelist_count ?? 0,
);

const storageLayer = <E>(
  config: Layer.Layer<ServerConfig.ServerConfig, E, FileSystem.FileSystem | Path.Path>,
) =>
  DatabaseStorage.layer.pipe(
    Layer.provide(ProjectionMaintenance.layer),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(config),
    Layer.provide(NodeServices.layer),
  );

const testConfig = ServerConfig.layerTest(process.cwd(), { prefix: "database-storage-" });

it.effect("a new database returns freed pages online without losing data", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* DatabaseStorage.DatabaseStorage;
    assert.deepEqual(yield* sql`PRAGMA auto_vacuum`, [{ auto_vacuum: 2 }]);
    yield* sql`CREATE TABLE retained (value TEXT)`;
    yield* sql`INSERT INTO retained VALUES ('keep')`;
    yield* sql`CREATE TABLE discarded (value BLOB)`;
    yield* sql`INSERT INTO discarded VALUES (zeroblob(6291456))`;
    yield* sql`DROP TABLE discarded`;
    const before = yield* freePages;
    assert.isAbove(before, 1024);
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    using unsafeSpy = vi.spyOn(sql, "unsafe");
    yield* storage.reclaim.pipe(Effect.withTracer(tracer), Effect.withTracerEnabled(true));
    assert.equal(before - (yield* freePages), 1024);
    assert.lengthOf(spans, 1);
    assert.deepEqual(
      spans.map((span) => span.name),
      ["DatabaseStorage.reclaim"],
    );
    assert.equal(spans[0]?.attributes.get("db.reclaimed_pages"), 1024);
    // 1024 pages must be reclaimed in 16 chunks of 64 (not 1024 single-page calls).
    const chunkCalls = unsafeSpy.mock.calls.filter(
      ([statement]) => statement === "PRAGMA incremental_vacuum(64)",
    );
    assert.equal(chunkCalls.length, 16);
    yield* storage.reclaim;
    assert.equal(yield* freePages, 0);
    assert.deepEqual(yield* sql`SELECT value FROM retained`, [{ value: "keep" }]);
  }).pipe(Effect.provide(storageLayer(testConfig))),
);

it.effect("frees 64 pages in a single incremental_vacuum(64) call via executeValues", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE chunk_discard (value BLOB)`;
    yield* sql`INSERT INTO chunk_discard VALUES (zeroblob(1048576))`;
    yield* sql`DROP TABLE chunk_discard`;
    const before = yield* freePages;
    assert.isAtLeast(before, 128);

    const rows = yield* sql.unsafe("PRAGMA incremental_vacuum(64)").values;
    const after = yield* freePages;
    assert.equal(rows.length, 64);
    assert.equal(before - after, 64);
  }).pipe(Effect.provide(storageLayer(testConfig))),
);

it.effect(
  "pauses background reclaim wakeups when freelist_count is 0 and resumes on notifySpaceFreed or compaction",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      // Record a recent compaction so the 6-hour compaction loop stays asleep during the idle check.
      yield* fs.makeDirectory(path.dirname(config.dbPath), { recursive: true });
      yield* fs.writeFileString(
        path.join(path.dirname(config.dbPath), "compacted-at-v2"),
        String(yield* Clock.currentTimeMillis),
      );

      let queryCount = 0;
      const countingSqliteLayer = Layer.effect(
        SqlClient.SqlClient,
        Effect.map(
          SqlClient.SqlClient,
          (base) =>
            new Proxy(base, {
              apply(target, thisArg, argArray) {
                queryCount += 1;
                return Reflect.apply(
                  target as (...args: Array<unknown>) => unknown,
                  thisArg,
                  argArray,
                );
              },
              get(target, prop, receiver) {
                if (prop === "unsafe") {
                  return (...args: Array<unknown>) => {
                    queryCount += 1;
                    return (target.unsafe as (...a: Array<unknown>) => unknown)(...args);
                  };
                }
                return Reflect.get(target, prop, receiver);
              },
            }),
        ),
      ).pipe(Layer.provide(Sqlite.layerMemory));

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const storage = yield* DatabaseStorage.DatabaseStorage;
        // Let the initial startup publishStatus + freelist check settle.
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.equal(yield* freePages, 0);

        queryCount = 0;
        // 5 minutes of idle time with freelist_count === 0 must trigger zero background SQL wakeups.
        yield* TestClock.adjust("5 minutes");
        assert.equal(queryCount, 0);

        // Creating free pages keeps the loop parked until notifySpaceFreed fires.
        yield* sql`CREATE TABLE bg_discard (value BLOB)`;
        yield* sql`INSERT INTO bg_discard VALUES (zeroblob(524288))`;
        yield* sql`DROP TABLE bg_discard`;
        const freedBefore = yield* freePages;
        assert.isAbove(freedBefore, 0);

        queryCount = 0;
        yield* TestClock.adjust("2 minutes");
        assert.equal(queryCount, 0);

        yield* storage.notifySpaceFreed;
        yield* TestClock.adjust("1 minute");
        assert.equal(yield* freePages, 0);

        // Once freelist drains back to 0, background wakeups stop again.
        queryCount = 0;
        yield* TestClock.adjust("5 minutes");
        assert.equal(queryCount, 0);
      }).pipe(
        Effect.provide(
          DatabaseStorage.layer.pipe(
            Layer.provide(ProjectionMaintenance.layer),
            Layer.provideMerge(countingSqliteLayer),
          ),
        ),
      );

      // Compaction that deletes rows must also automatically wake the reclaim loop.
      yield* fs.remove(path.join(path.dirname(config.dbPath), "compacted-at-v2"), { force: true });
      yield* Effect.gen(function* () {
        const storage = yield* DatabaseStorage.DatabaseStorage;
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.equal(yield* freePages, 0);
        // At t = 1m compaction runs, frees pages, and wakes the reclaim loop.
        yield* TestClock.adjust("1 minute");
        // Wait for compaction's publishStatus to observe the newly freed pages.
        yield* storage.status.pipe(
          Stream.filter((status) => status !== null && status.reclaimableBytes > 0),
          Stream.runHead,
        );
        assert.isAbove(yield* freePages, 0);
        // At t = 2m the awakened reclaim loop drains the freed pages back to 0.
        yield* TestClock.adjust("1 minute");
        assert.equal(yield* freePages, 0);
      }).pipe(
        Effect.provide(
          DatabaseStorage.layer.pipe(
            Layer.provide(
              Layer.effect(
                ProjectionMaintenance.ProjectionMaintenanceV2,
                Effect.gen(function* () {
                  const sql = yield* SqlClient.SqlClient;
                  return ProjectionMaintenance.ProjectionMaintenanceV2.of({
                    pruneEventStore: () =>
                      Effect.gen(function* () {
                        yield* sql`CREATE TABLE compact_discard (value BLOB)`;
                        yield* sql`INSERT INTO compact_discard VALUES (zeroblob(524288))`;
                        yield* sql`DROP TABLE compact_discard`;
                        return {
                          deletedEventCount: 10,
                          deletedReceiptCount: 0,
                          purgedRowCount: 0,
                          reclaimableBytes: 524288,
                        };
                      }).pipe(Effect.orDie),
                    purgeDeletedThread: () => Effect.succeed(0),
                  });
                }),
              ),
            ),
            Layer.provideMerge(Layer.fresh(Sqlite.layerMemory)),
          ),
        ),
      );
    }).pipe(Effect.provide(testConfig.pipe(Layer.provideMerge(NodeServices.layer)))),
);

// NONE is a database from before automatic shrinking, which the repair converts.
const reclaimLayer = (
  restart: Effect.Effect<void> | null,
  autoVacuum: "NONE" | "FULL" | "INCREMENTAL" = "NONE",
) =>
  DatabaseStorage.layer.pipe(
    Layer.provide(ProjectionMaintenance.layer),
    Layer.provide(Layer.succeed(DatabaseStorage.ServerRestart, restart)),
    Layer.provide(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql.unsafe(`PRAGMA auto_vacuum = ${autoVacuum}`);
          yield* sql`VACUUM`;
        }),
      ).pipe(Layer.provideMerge(Sqlite.layerMemory)),
    ),
  );

it.effect(
  "a reclaim from Settings saves its request, then restarts the server after replying",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const files = DatabaseMaintenance.reclaimFiles(path, config.dbPath);
      const request = Effect.flatMap(
        DatabaseStorage.DatabaseStorage,
        (storage) => storage.requestReclaim,
      );
      const restarted = yield* Deferred.make<void>();
      const restart = Deferred.succeed(restarted, undefined).pipe(Effect.asVoid);

      // Nothing starts a server run by hand again, so it keeps pointing at the command.
      const unsupervised = yield* request.pipe(Effect.flip, Effect.provide(reclaimLayer(null)));
      assert.equal(unsupervised._tag, "DatabaseReclaimError");
      // A database that already shrinks on its own (or a stale dialog after another client's
      // repair) has nothing to reclaim, so it must not restart.
      for (const autoVacuum of ["FULL", "INCREMENTAL"] as const) {
        const refused = yield* request.pipe(
          Effect.flip,
          Effect.provide(reclaimLayer(restart, autoVacuum)),
        );
        assert.equal(refused._tag, "DatabaseReclaimError", autoVacuum);
      }
      assert.isFalse(yield* fs.exists(files.request));

      yield* fs.writeFileString(files.failure, "an earlier failure");
      yield* Effect.gen(function* () {
        const storage = yield* DatabaseStorage.DatabaseStorage;
        const shownFailure = storage.status.pipe(
          Stream.filter((status) => status !== null),
          Stream.runHead,
          Effect.map((status) => Option.getOrThrow(status)?.reclaimFailure),
        );
        assert.equal(yield* shownFailure, "an earlier failure");
        yield* storage.requestReclaim;
        // The retry clears it at once, so Settings shows the restart, not the old failure.
        assert.isUndefined(yield* shownFailure);
      }).pipe(Effect.provide(reclaimLayer(restart)));
      assert.isTrue(yield* fs.exists(files.request));
      assert.isFalse(yield* fs.exists(files.failure));
      assert.isFalse(yield* Deferred.isDone(restarted), "the reply must go out before the restart");
      yield* TestClock.adjust(500);
      yield* Deferred.await(restarted);
    }).pipe(Effect.provide(testConfig.pipe(Layer.provideMerge(NodeServices.layer)))),
);
