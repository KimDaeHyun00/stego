import * as NodeSqlite from "node:sqlite";
import type * as NodeWorkerThreads from "node:worker_threads";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";
import type * as Tracer from "effect/Tracer";
import { vi } from "vite-plus/test";

import * as HostProcess from "./HostProcess.ts";
import * as SqliteClient from "./nodeSqliteClient.ts";

const startedWorkers = vi.hoisted((): Array<NodeWorkerThreads.Worker> => []);
const workerExits = vi.hoisted(() => new WeakMap<NodeWorkerThreads.Worker, Promise<void>>());
const workerDataByWorker = vi.hoisted(
  () => new WeakMap<NodeWorkerThreads.Worker, Record<string, unknown> | undefined>(),
);
const silentWorkers = vi.hoisted(() => ({ on: false, readyOnTerminate: false }));
const failingWorkers = vi.hoisted(() => ({ message: undefined as string | undefined }));
const checkpointWorkers = vi.hoisted((): Array<NodeWorkerThreads.Worker> => []);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(
        ...((silentWorkers.on
          ? ["setInterval(() => {}, 1 << 30);", { eval: true }]
          : failingWorkers.message !== undefined
            ? [`throw new Error(${JSON.stringify(failingWorkers.message)});`, { eval: true }]
            : args) as ConstructorParameters<typeof actual.Worker>),
      );
      startedWorkers.push(this);
      workerExits.set(this, new Promise((resolve) => this.once("exit", () => resolve())));
      workerDataByWorker.set(this, args[1]?.workerData as Record<string, unknown> | undefined);
      if (args[1]?.workerData?.frames !== undefined) checkpointWorkers.push(this);
    }
    override terminate() {
      // A "ready" already queued when termination starts reaches the parent before "exit".
      if (silentWorkers.readyOnTerminate) this.emit("message", { type: "ready" });
      return super.terminate();
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

const withReaderClient = <A, E>(
  use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-reader-" });
    const filename = path.join(directory, "state.sqlite");
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL`;
      yield* sql`CREATE TABLE entries(name TEXT NOT NULL)`;
      yield* sql`INSERT INTO entries VALUES ('first')`;
      return yield* use(sql);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, readerWorker: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const countEntries = (sql: SqlClient.SqlClient) =>
  Effect.map(
    sql<{ count: number }>`SELECT COUNT(*) AS count FROM entries`,
    (rows) => rows[0]?.count,
  );

const layer = it.layer(SqliteClient.layer({ filename: ":memory:" }));

layer("NodeSqliteClient", (it) => {
  it.effect("retries preparing a query after the missing schema becomes available", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const select = sql<{ name: string }>`SELECT name FROM created_after_prepare_failure`;
      const error = yield* select.pipe(Effect.flip);
      assert.equal(error._tag, "SqlError");
      assert.equal(error.reason.operation, "prepare");

      yield* sql`CREATE TABLE created_after_prepare_failure(name TEXT NOT NULL)`;
      yield* sql`INSERT INTO created_after_prepare_failure VALUES ('recovered')`;
      assert.deepEqual(yield* select, [{ name: "recovered" }]);
      assert.deepEqual(yield* select.values, [["recovered"]]);
    }),
  );
});

const makeTempDatabase = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-transaction-" });
  const filename = path.join(directory, "state.sqlite");
  const other = yield* Effect.acquireRelease(
    Effect.sync(() => new NodeSqlite.DatabaseSync(filename)),
    (database) => Effect.sync(() => database.close()),
  );
  yield* Effect.sync(() => {
    other.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE counters(id INTEGER PRIMARY KEY, value INTEGER NOT NULL);
      INSERT INTO counters VALUES (1, 0);
    `);
  });
  return { filename, other };
});

it.effect.each([false, true])("batches worker results without losing rows (reader=%s)", (reader) =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const route = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        reader ? effect.pipe(SqliteClient.readOnly) : effect;
      yield* route(sql`SELECT 1`);
      const worker = startedWorkers
        .filter((candidate) => !checkpointWorkers.includes(candidate))
        .at(-1)!;
      const batches: Array<ReadonlyArray<unknown>> = [];
      const record = (reply: { rows?: ReadonlyArray<unknown> }) => {
        if (Array.isArray(reply.rows) && reply.rows.length > 0) batches.push(reply.rows);
      };
      worker.prependListener("message", record);
      yield* Effect.gen(function* () {
        const text = "x".repeat(16 * 1024);
        const query = sql<{ n: number; text: string }>`
          WITH RECURSIVE sequence(n) AS (
            SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < 300
          ) SELECT n, ${text} AS text FROM sequence
        `;
        const rows = yield* reader ? route(query.values) : query;
        assert.equal(rows.length, 300);
        for (const [index, row] of rows.entries()) {
          assert.deepEqual(row, reader ? [index + 1, text] : { n: index + 1, text });
        }
        assert.isAbove(batches.length, 1);
        for (const batch of batches) {
          assert.isAtMost(batch.length, 16_384);
          assert.isAtMost(batch.length * text.length * 2, 8 * 1024 * 1024);
        }
        batches.length = 0;
        const narrow = sql<{ n: number }>`
          WITH RECURSIVE sequence(n) AS (
            SELECT 1 UNION ALL SELECT n + 1 FROM sequence WHERE n < 10000
          ) SELECT n FROM sequence
        `;
        const narrowRows = yield* reader ? route(narrow.values) : narrow;
        assert.equal(narrowRows.length, 10_000);
        assert.deepEqual(narrowRows.at(-1), reader ? [10_000] : { n: 10_000 });
        assert.equal(batches.length, 1);
      }).pipe(Effect.ensuring(Effect.sync(() => worker.off("message", record))));
    }).pipe(
      Effect.provide(SqliteClient.layer({ filename, writerWorker: true, readerWorker: true })),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("coalesces savepoints with queries and preserves nested rollback", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const worker = startedWorkers.filter((entry) => !checkpointWorkers.includes(entry)).at(-1)!;
      using messages = vi.spyOn(worker, "postMessage");
      yield* sql.withTransaction(
        Effect.forEach(Array.from({ length: 53 }), () => sql.withTransaction(Effect.void)),
      );
      assert.equal(messages.mock.calls.length, 2);

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE counters SET value = 1 WHERE id = 1`;
          const failure = yield* sql
            .withTransaction(
              sql`UPDATE counters SET value = 2 WHERE id = 1`.pipe(
                Effect.andThen(Effect.fail("bad update")),
              ),
            )
            .pipe(Effect.flip);
          assert.equal(failure, "bad update");
          const sent = messages.mock.calls.length;
          assert.equal(
            yield* sql.withTransaction(Effect.fail("empty update")).pipe(Effect.flip),
            "empty update",
          );
          assert.equal(messages.mock.calls.length, sent);
          assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`, [{ value: 1 }]);
          assert.deepEqual(messages.mock.calls.at(-1)?.[0].savepoints, []);
          yield* sql.withTransaction(
            sql
              .withTransaction(
                sql`UPDATE counters SET value = 3 WHERE id = 1`.pipe(
                  Effect.andThen(Effect.fail("nested update")),
                ),
              )
              .pipe(Effect.flip),
          );
          assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`, [{ value: 1 }]);

          yield* sql.withTransaction(sql`UPDATE counters SET value = 4 WHERE id = 1`);
          yield* sql`UPDATE counters SET value = 5 WHERE id = 1`;
          const unsent = yield* sql
            .withTransaction(sql.unsafe("SELECT ?", [Symbol("uncloneable")]))
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(unsent));
        }),
      );
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`, [{ value: 5 }]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, writerWorker: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("reuses a worker query after an iterator constraint failure", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE unique_entries(name TEXT UNIQUE)`;
      const insert = (name: string) =>
        sql<{ name: string }>`INSERT INTO unique_entries VALUES (${name}) RETURNING name`;
      yield* insert("first");
      const error = yield* insert("first").pipe(Effect.flip);
      assert.equal(error.reason._tag, "UniqueViolation");
      assert.deepEqual(yield* insert("second"), [{ name: "second" }]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, writerWorker: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("commits on the worker writer after a returning write timed out on a lock", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA busy_timeout = 0`;
      yield* Effect.sync(() => other.exec("BEGIN IMMEDIATE"));
      const error = yield* sql`UPDATE counters SET value = 1 WHERE id = 1 RETURNING value`.pipe(
        Effect.flip,
      );
      assert.equal(error.reason._tag, "LockTimeoutError");
      yield* Effect.sync(() => other.exec("COMMIT"));

      yield* sql.withTransaction(sql`UPDATE counters SET value = 2 WHERE id = 1`);
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[2]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, writerWorker: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps another connection from committing between a transaction's read and write", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const [row] = yield* sql<{ readonly value: number }>`
            SELECT value FROM counters WHERE id = 1
          `;
          // Deferred BEGIN permits a competing commit, causing SQLITE_BUSY_SNAPSHOT that no timeout can resolve.
          yield* Effect.sync(() =>
            assert.throws(
              () => other.exec("UPDATE counters SET value = value + 1 WHERE id = 1"),
              /database is locked/,
            ),
          );
          yield* sql`UPDATE counters SET value = ${(row?.value ?? 0) + 10} WHERE id = 1`;
        }),
      );
      yield* Effect.sync(() => other.exec("UPDATE counters SET value = value + 1 WHERE id = 1"));
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[11]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename })));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("lets the event loop run while a write waits for another connection's lock", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA busy_timeout = 5000`;
      yield* Effect.sync(() => other.exec("BEGIN IMMEDIATE"));
      const write = yield* Effect.forkChild(
        sql`UPDATE counters SET value = value + 1 WHERE id = 1`,
        { startImmediately: true },
      );
      // A writer on the event loop sleeps in SQLite's busy handler here, so this commit
      // cannot run until that write has already timed out.
      yield* eventLoopTurn;
      yield* Effect.sync(() => other.exec("UPDATE counters SET value = 10 WHERE id = 1; COMMIT"));
      yield* Fiber.join(write);
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[11]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, writerWorker: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("finishes a write already sent to the writer before its caller is interrupted", () =>
  Effect.gen(function* () {
    const { filename, other } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA busy_timeout = 5000`;
      yield* Effect.sync(() => other.exec("BEGIN IMMEDIATE"));
      const write = yield* Effect.forkChild(
        sql`UPDATE counters SET value = value + 1 WHERE id = 1`,
        { startImmediately: true },
      );
      yield* eventLoopTurn;
      const interrupted = yield* Effect.forkChild(Fiber.interrupt(write), {
        startImmediately: true,
      });
      yield* eventLoopTurn;
      // The write is waiting in the worker for the lock, so the interrupt has to wait too.
      assert.isUndefined(interrupted.pollUnsafe());
      yield* Effect.sync(() => other.exec("COMMIT"));
      yield* Fiber.join(interrupted);
      assert.deepEqual(yield* sql`SELECT value FROM counters WHERE id = 1`.values, [[1]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, writerWorker: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("lets the writer commit while a read-only transaction is open", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const snapshotTaken = yield* Deferred.make<void>();
      const writer = yield* Effect.forkChild(
        Deferred.await(snapshotTaken).pipe(
          Effect.andThen(sql`INSERT INTO entries VALUES ('second')`),
        ),
      );
      const counts = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const before = yield* countEntries(sql);
            yield* Deferred.succeed(snapshotTaken, undefined);
            // Holding the writer lock here would deadlock this join.
            yield* Fiber.join(writer);
            const after = yield* countEntries(sql);
            return { before, after };
          }),
        )
        .pipe(SqliteClient.readOnly);

      assert.deepEqual(counts, { before: 1, after: 1 });
      assert.equal(yield* countEntries(sql).pipe(SqliteClient.readOnly), 2);
    }),
  ),
);

it.effect("serves another read while a read-only transaction is open", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<void>();
      const other = yield* Effect.forkChild(
        Deferred.await(opened).pipe(Effect.andThen(countEntries(sql).pipe(SqliteClient.readOnly))),
      );
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* countEntries(sql);
            yield* Deferred.succeed(opened, undefined);
            // One shared reader would make this join wait on the transaction forever.
            assert.equal(yield* Fiber.join(other), 1);
          }),
        )
        .pipe(SqliteClient.readOnly);
    }),
  ),
);

it.effect("gives a queued read the first reader that frees up", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const holders = yield* Effect.forEach([0, 1, 2, 3], () =>
        Effect.gen(function* () {
          const held = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const fiber = yield* sql
            .withTransaction(
              countEntries(sql).pipe(
                Effect.andThen(Deferred.succeed(held, undefined)),
                Effect.andThen(Deferred.await(release)),
              ),
            )
            .pipe(SqliteClient.readOnly, Effect.forkChild);
          yield* Deferred.await(held);
          return { fiber, release };
        }),
      );
      const cancelled = yield* Effect.uninterruptibleMask((restore) =>
        SqliteClient.readOnly(restore(sql.withTransaction(countEntries(sql)))),
      ).pipe((effect) => Effect.forkChild(effect, { startImmediately: true }));
      yield* Fiber.interrupt(cancelled);
      const cancelledRead = yield* Effect.uninterruptibleMask((restore) =>
        SqliteClient.readOnly(restore(countEntries(sql))),
      ).pipe((effect) => Effect.forkChild(effect, { startImmediately: true }));
      yield* Fiber.interrupt(cancelledRead);
      const queuedSpan = yield* Deferred.make<Tracer.Span>();
      const observeQueued: Statement.Transformer = (statement, _sql, _fiber, span) =>
        Deferred.succeed(queuedSpan, span).pipe(Effect.as(statement));
      const queued = yield* countEntries(sql).pipe(
        Effect.provideService(Statement.CurrentTransformer, observeQueued),
        Effect.provideService(Statement.SpanPropagationEnabled, true),
        SqliteClient.readOnly,
        (effect) => Effect.forkChild(effect, { startImmediately: true }),
      );
      // Masked read-only work keeps its cancellation pending and still runs once a reader frees up.
      let maskedRan = 0;
      const maskedRuns = yield* Effect.forEach(
        [
          Effect.scoped(
            Effect.flatMap(sql.reserve, (connection) =>
              connection.executeUnprepared("SELECT 1", [], undefined),
            ),
          ).pipe(Effect.asVoid),
          sql.withTransaction(countEntries(sql)).pipe(Effect.asVoid),
        ],
        (effect) =>
          effect.pipe(
            Effect.andThen(Effect.sync(() => maskedRan++)),
            Effect.uninterruptible,
            SqliteClient.readOnly,
            (masked) => Effect.forkChild(masked, { startImmediately: true }),
          ),
      );
      const interrupting = yield* Effect.forEach(maskedRuns, (fiber) =>
        Effect.forkChild(Fiber.interrupt(fiber), { startImmediately: true }),
      );
      yield* TestClock.adjust("1 second");
      yield* Deferred.succeed(holders[1]!.release, undefined);
      yield* Fiber.join(holders[1]!.fiber);
      // Pinned to the first reader it saw, this read would wait for that reader's transaction.
      assert.equal(yield* Fiber.join(queued), 1);
      assert.equal((yield* Deferred.await(queuedSpan)).attributes.get("db.lock_wait_ms"), 1000);
      for (const { fiber, release } of [holders[0]!, holders[2]!, holders[3]!]) {
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(fiber);
      }
      yield* Effect.forEach(interrupting, Fiber.join);
      assert.equal(maskedRan, 2);
    }),
  ),
);

// regression: #19226 read-only transactions run on the separate reader connection
it.effect("rejects a write in a read-only transaction", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const error = yield* sql
        .withTransaction(sql`INSERT INTO entries VALUES ('blocked')`)
        .pipe(SqliteClient.readOnly, Effect.flip);

      assert.equal(error._tag, "SqlError");
      assert.include(String(error.reason.cause), "readonly database");
      assert.equal(yield* countEntries(sql), 1);
    }),
  ),
);

it.effect("keeps read-only work inside a write transaction on the writer", () =>
  withReaderClient((sql) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT INTO entries VALUES ('uncommitted')`;
        const count = yield* sql.withTransaction(countEntries(sql)).pipe(SqliteClient.readOnly);
        assert.equal(count, 2);
      }),
    ),
  ),
);

it.effect("fails a read-only transaction whose reader stops, then starts a new reader", () =>
  withReaderClient((sql) =>
    Effect.gen(function* () {
      const startedBefore = startedWorkers.length;
      const error = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* countEntries(sql);
            yield* Effect.promise(() => startedWorkers.at(-1)!.terminate());
            return yield* countEntries(sql);
          }),
        )
        .pipe(SqliteClient.readOnly, Effect.flip);

      assert.equal(error._tag, "SqlError");
      assert.include(String(error.reason.cause), "Database reader exited");
      assert.equal(yield* countEntries(sql).pipe(SqliteClient.readOnly), 1);
      assert.equal(startedWorkers.length, startedBefore + 2);
    }),
  ),
);

const withLogLines = <A, E, R>(
  use: (lines: Queue.Queue<ReadonlyArray<unknown>>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const lines = yield* Queue.unbounded<ReadonlyArray<unknown>>();
    const logger = Logger.make(({ logLevel, message }) => {
      Queue.offerUnsafe(lines, [logLevel, ...(message as ReadonlyArray<unknown>)]);
    });
    return yield* use(lines).pipe(
      Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
    );
  });

const readConnection = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const spans: Array<Tracer.Span> = [];
    const observe: Statement.Transformer = (statement, _sql, _fiber, span) =>
      Effect.sync(() => {
        spans.push(span);
        return statement;
      });
    const count = yield* countEntries(sql).pipe(
      SqliteClient.readOnly,
      Effect.provideService(Statement.CurrentTransformer, observe),
      Effect.provideService(Statement.SpanPropagationEnabled, true),
    );
    return { count, connection: spans.map((span) => span.attributes.get("db.connection")) };
  });

const withWorkers = <A, E, R>(
  mode: { readonly failWith?: string; readonly silent?: boolean },
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      failingWorkers.message = mode.failWith;
      silentWorkers.on = mode.silent ?? false;
    }),
    () => effect,
    () =>
      Effect.sync(() => {
        failingWorkers.message = undefined;
        silentWorkers.on = false;
      }),
  );

const unavailableWarning = "SQLite reader worker unavailable; reads use the writer";

it.effect.each([
  {
    failure: "a crash",
    workers: { failWith: "reader start failed" },
    startup: Duration.zero,
    reason: "Database reader failed: reader start failed",
  },
  {
    failure: "a startup timeout",
    workers: { silent: true },
    startup: Duration.seconds(10),
    reason: "Database reader did not open the database within 10000 ms",
  },
])(
  "reads on the writer after $failure until a retry starts the reader again",
  ({ workers, startup, reason }) =>
    withLogLines((lines) =>
      withReaderClient((sql) =>
        Effect.gen(function* () {
          const failed = yield* withWorkers(
            workers,
            Effect.gen(function* () {
              const read = yield* Effect.forkChild(readConnection(sql), {
                startImmediately: true,
              });
              yield* TestClock.adjust(startup);
              return yield* Fiber.join(read);
            }),
          );
          assert.deepEqual(failed, { count: 1, connection: ["writer"] });
          const startedBefore = startedWorkers.length;
          assert.deepEqual(yield* readConnection(sql), { count: 1, connection: ["writer"] });
          assert.equal(startedWorkers.length, startedBefore);
          assert.deepEqual(yield* Queue.take(lines), ["Warn", unavailableWarning, { reason }]);

          yield* TestClock.adjust("1 second");
          assert.equal(startedWorkers.length, startedBefore + 1);
          assert.deepEqual(yield* Queue.take(lines), [
            "Info",
            "SQLite reader worker available again; reads use the reader workers",
          ]);
          assert.deepEqual(yield* readConnection(sql), { count: 1, connection: ["reader"] });
          assert.equal(Queue.sizeUnsafe(lines), 0);
        }),
      ),
    ),
);

it.effect("finishes masked database cleanup after its caller is interrupted", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE cleanup_writes(value INTEGER PRIMARY KEY)`;
    const entered = yield* Deferred.make<void>();
    const work = yield* Effect.forkChild(
      Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() =>
          Effect.gen(function* () {
            yield* sql`INSERT INTO cleanup_writes VALUES (1)`;
            yield* sql.withTransaction(sql`INSERT INTO cleanup_writes VALUES (2)`);
          }),
        ),
      ),
      { startImmediately: true },
    );
    yield* Deferred.await(entered);
    yield* Fiber.interrupt(work);
    assert.deepEqual(yield* sql`SELECT value FROM cleanup_writes ORDER BY value`.values, [
      [1],
      [2],
    ]);
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
);

// oxlint-disable-next-line stego/no-real-time-wait-in-tests -- a zero-delay macrotask boundary that lets the worker's queued messages land, not a wait for time
const eventLoopTurn = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));

// An idle worker stays claimed until it answers its shrink, and a read then takes another worker.
// Listen before the clock moves, on a worker with nothing else to answer.
const nextReply = (worker: NodeWorkerThreads.Worker) => {
  const replied = new Promise<void>((resolve) => worker.once("message", () => resolve()));
  return Effect.promise(() => replied).pipe(Effect.andThen(eventLoopTurn));
};

it.effect.each([
  { reservation: false, masked: false },
  { reservation: false, masked: true },
])(
  "preserves caller cancellation while waiting (reservation=$reservation, masked=$masked)",
  ({ reservation, masked }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE entries(value INTEGER)`;
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const holder = yield* Effect.forkChild(
        sql.withTransaction(
          Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
        ),
        { startImmediately: true },
      );
      yield* Deferred.await(held);
      const entered = yield* Deferred.make<void>();
      const body = sql`INSERT INTO entries VALUES (1)`.pipe(
        Effect.andThen(Deferred.succeed(entered, undefined)),
      );
      const acquire = reservation
        ? Effect.scoped(
            Effect.gen(function* () {
              const connection = yield* sql.reserve;
              yield* connection.executeUnprepared("INSERT INTO entries VALUES (1)", [], undefined);
              yield* Deferred.succeed(entered, undefined);
            }),
          )
        : sql.withTransaction(body);
      const waiter = yield* Effect.forkChild(masked ? Effect.uninterruptible(acquire) : acquire, {
        startImmediately: true,
      });
      const cancelled = yield* Effect.forkChild(Fiber.interrupt(waiter), {
        startImmediately: true,
      });
      yield* Effect.gen(function* () {
        yield* eventLoopTurn;
        assert.equal(cancelled.pollUnsafe() !== undefined, !masked);
        assert.isFalse(yield* Deferred.isDone(entered));
      }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
      yield* Fiber.join(holder);
      yield* Fiber.join(cancelled);
      assert.equal(yield* Deferred.isDone(entered), masked);
      yield* sql.withTransaction(sql`INSERT INTO entries VALUES (2)`);
      assert.deepEqual(
        yield* sql`SELECT value FROM entries ORDER BY value`.values,
        masked ? [[1], [2]] : [[2]],
      );
    }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" }))),
);

it.effect("keeps writes moving while an outside reader pins the WAL, then trims the WAL", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-pinned-wal-" });
    const filename = path.join(directory, "state.sqlite");
    // Stands in for `sqlite3 statev2.sqlite` or a backup script reading the database.
    const outside = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeSqlite.DatabaseSync(filename)),
      (db) =>
        Effect.sync(() => {
          if (db.isTransaction) db.exec("COMMIT");
          db.close();
        }),
    );
    outside.exec("PRAGMA journal_mode = WAL; CREATE TABLE blobs(data BLOB NOT NULL)");
    const walSize = fs.stat(`${filename}-wal`).pipe(
      Effect.map((info) => Number(info.size)),
      Effect.orDie,
    );
    const limit = 8 * 1024 * 1024;
    const payload = new Uint8Array(1024 * 1024).fill(7);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe(`PRAGMA journal_size_limit = ${limit}`);
      yield* sql`INSERT INTO blobs VALUES (${payload})`;
      outside.exec("BEGIN");
      outside.prepare("SELECT COUNT(*) FROM blobs").get();
      for (let write = 0; write < 24; write++) yield* sql`INSERT INTO blobs VALUES (${payload})`;
      assert.isAbove(yield* walSize, limit);
      outside.exec("COMMIT");
      const checkpointer = checkpointWorkers.at(-1)!;
      const caughtUp = Effect.callback<void>((resume) => {
        const onMessage = (message: { type?: unknown; log?: unknown; checkpointed?: unknown }) => {
          if (
            message?.type === "checked" &&
            typeof message.log === "number" &&
            message.log > 0 &&
            message.log === message.checkpointed
          ) {
            resume(Effect.void);
          }
        };
        checkpointer.on("message", onMessage);
        checkpointer.ref();
        return Effect.sync(() => {
          checkpointer.off("message", onMessage);
          checkpointer.unref();
        });
      });
      // The worker checkpoints the released frames; the next write restarts the WAL at the limit.
      yield* Effect.all([caughtUp, sql`DELETE FROM blobs WHERE rowid = 1`], { concurrency: 2 });
      yield* sql`DELETE FROM blobs WHERE rowid = 2`;
      assert.isAtMost(yield* walSize, limit);
      assert.deepEqual(yield* sql`SELECT COUNT(*) FROM blobs`.values, [[23]]);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, writerWorker: true })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("applies reader PRAGMAs and forces mmap_size = 0 on Windows", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [tempStore] = yield* sql<{ readonly temp_store: number }>`PRAGMA temp_store`.pipe(
        SqliteClient.readOnly,
      );
      const [cacheSize] = yield* sql<{ readonly cache_size: number }>`PRAGMA cache_size`.pipe(
        SqliteClient.readOnly,
      );
      const [mmapSize] = yield* sql<{ readonly mmap_size: number }>`PRAGMA mmap_size`.pipe(
        SqliteClient.readOnly,
      );
      assert.equal(tempStore?.temp_store, 2);
      assert.equal(cacheSize?.cache_size, -8000);
      assert.equal(mmapSize?.mmap_size, 0);
    }).pipe(Effect.provide(SqliteClient.layer({ filename, readerWorker: true })));

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const [mmapSize] = yield* sql<{ readonly mmap_size: number }>`PRAGMA mmap_size`.pipe(
        SqliteClient.readOnly,
      );
      const [cacheSize] = yield* sql<{ readonly cache_size: number }>`PRAGMA cache_size`.pipe(
        SqliteClient.readOnly,
      );
      assert.equal(cacheSize?.cache_size, -4000);
      assert.equal(mmapSize?.mmap_size, 0);
    }).pipe(
      Effect.provide(
        SqliteClient.layer({
          filename,
          readerWorker: true,
          readerPragmas: [
            "PRAGMA temp_store = MEMORY;",
            "PRAGMA cache_size = -4000;",
            "PRAGMA mmap_size = 67108864;",
          ],
        }),
      ),
      Effect.provideService(HostProcess.Platform, "win32"),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("reuses one SharedArrayBuffer(4) per worker slot without per-query allocations", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SELECT 1`.pipe(SqliteClient.readOnly);
      const nonCheckpoint = startedWorkers.filter(
        (candidate) => !checkpointWorkers.includes(candidate),
      );
      const reader = nonCheckpoint.at(-1)!;
      const writer = nonCheckpoint.at(-2)!;
      for (const worker of [writer, reader]) {
        const data = workerDataByWorker.get(worker);
        assert.instanceOf(data?.received, Int32Array);
        const received = data?.received as Int32Array;
        assert.instanceOf(received.buffer, SharedArrayBuffer);
        assert.equal(received.buffer.byteLength, 4);
      }

      using readerMessages = vi.spyOn(reader, "postMessage");
      using writerMessages = vi.spyOn(writer, "postMessage");
      for (let i = 0; i < 5; i++) {
        yield* sql`SELECT ${i} AS n`.pipe(SqliteClient.readOnly);
        yield* sql`UPDATE counters SET value = ${i} WHERE id = 1`;
      }
      assert.isAtLeast(readerMessages.mock.calls.length, 5);
      assert.isAtLeast(writerMessages.mock.calls.length, 5);
      for (const [message] of [...readerMessages.mock.calls, ...writerMessages.mock.calls]) {
        assert.notProperty(message as Record<string, unknown>, "received");
      }
    }).pipe(
      Effect.provide(SqliteClient.layer({ filename, writerWorker: true, readerWorker: true })),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "runs PRAGMA shrink_memory once after 30s idle without repeating until new activity",
  () =>
    Effect.gen(function* () {
      const { filename } = yield* makeTempDatabase;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`SELECT value FROM counters WHERE id = 1`.pipe(SqliteClient.readOnly);
        const nonCheckpoint = startedWorkers.filter(
          (candidate) => !checkpointWorkers.includes(candidate),
        );
        const reader = nonCheckpoint.at(-1)!;
        const writer = nonCheckpoint.at(-2)!;
        using writerMessages = vi.spyOn(writer, "postMessage");
        using readerMessages = vi.spyOn(reader, "postMessage");
        const countShrinks = (spy: {
          readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> };
        }) =>
          spy.mock.calls.filter(
            ([payload]) =>
              typeof payload === "object" &&
              payload !== null &&
              (payload as { type?: unknown }).type === "shrink_memory",
          ).length;

        yield* sql`UPDATE counters SET value = 1 WHERE id = 1`;
        yield* sql`SELECT value FROM counters WHERE id = 1`.pipe(SqliteClient.readOnly);

        yield* TestClock.adjust("29 seconds");
        assert.equal(countShrinks(writerMessages), 0);
        assert.equal(countShrinks(readerMessages), 0);

        const firstShrinks = [nextReply(writer), nextReply(reader)];
        yield* TestClock.adjust("1 second");
        yield* Effect.all(firstShrinks);
        assert.equal(countShrinks(writerMessages), 1);
        assert.equal(countShrinks(readerMessages), 1);

        // No duplicate shrink_memory while staying idle.
        yield* TestClock.adjust("2 minutes");
        yield* eventLoopTurn;
        assert.equal(countShrinks(writerMessages), 1);
        assert.equal(countShrinks(readerMessages), 1);

        // New activity re-arms the 30s idle shrink once.
        yield* sql`UPDATE counters SET value = 2 WHERE id = 1`;
        yield* sql`SELECT value FROM counters WHERE id = 1`.pipe(SqliteClient.readOnly);
        const secondShrinks = [nextReply(writer), nextReply(reader)];
        yield* TestClock.adjust("30 seconds");
        yield* Effect.all(secondShrinks);
        assert.equal(countShrinks(writerMessages), 2);
        assert.equal(countShrinks(readerMessages), 2);
      }).pipe(
        Effect.provide(SqliteClient.layer({ filename, writerWorker: true, readerWorker: true })),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "scales down excess idle readers after 60s while keeping minWarmReaders = 1 warm and respawning on demand",
  () =>
    withReaderClient((sql) =>
      Effect.gen(function* () {
        const beforeStart = startedWorkers.length;
        const openHolders = (count: number) =>
          Effect.forEach(Array.from({ length: count }), () =>
            Effect.gen(function* () {
              const held = yield* Deferred.make<void>();
              const release = yield* Deferred.make<void>();
              const fiber = yield* sql
                .withTransaction(
                  countEntries(sql).pipe(
                    Effect.andThen(Deferred.succeed(held, undefined)),
                    Effect.andThen(Deferred.await(release)),
                  ),
                )
                .pipe(SqliteClient.readOnly, Effect.forkChild);
              yield* Deferred.await(held);
              return { fiber, release };
            }),
          );

        const holders = yield* openHolders(3);
        const poolWorkers = startedWorkers.slice(beforeStart);
        assert.lengthOf(poolWorkers, 3);
        const [warmReader, excessReader1, excessReader2] = poolWorkers as [
          NodeWorkerThreads.Worker,
          NodeWorkerThreads.Worker,
          NodeWorkerThreads.Worker,
        ];
        const excess1Received = workerDataByWorker.get(excessReader1)?.received;
        assert.instanceOf(excess1Received, Int32Array);
        const excess1Buffer = (excess1Received as Int32Array).buffer;

        // Release slot 0 and slot 2 while keeping slot 1 inside an open transaction.
        yield* Deferred.succeed(holders[0]!.release, undefined);
        yield* Deferred.succeed(holders[2]!.release, undefined);
        yield* Fiber.join(holders[0]!.fiber);
        yield* Fiber.join(holders[2]!.fiber);

        // After 60s: slot 2 closes, slot 0 stays warm, slot 1 stays alive because of its open transaction.
        const warmShrink = nextReply(warmReader);
        yield* TestClock.adjust("60 seconds");
        yield* Effect.promise(() => workerExits.get(excessReader2)!);
        yield* warmShrink;
        const startedAfterFirstScaleDown = startedWorkers.length;

        // Slot 1's open transaction still finishes cleanly and closes 60s after it ends.
        yield* Deferred.succeed(holders[1]!.release, undefined);
        yield* Fiber.join(holders[1]!.fiber);
        yield* TestClock.adjust("60 seconds");
        yield* Effect.promise(() => workerExits.get(excessReader1)!);

        // Warm reader (slot 0) serves a read without spawning any new worker.
        assert.equal(yield* countEntries(sql).pipe(SqliteClient.readOnly), 1);
        assert.equal(startedWorkers.length, startedAfterFirstScaleDown);

        // Another burst of 3 concurrent reads respawns the retired excess readers and reuses slot SAB.
        const secondBurst = yield* openHolders(3);
        assert.equal(startedWorkers.length, startedAfterFirstScaleDown + 2);
        const respawnedExcess1 = startedWorkers[startedAfterFirstScaleDown]!;
        const respawnedReceived = workerDataByWorker.get(respawnedExcess1)?.received;
        assert.instanceOf(respawnedReceived, Int32Array);
        assert.strictEqual((respawnedReceived as Int32Array).buffer, excess1Buffer);
        for (const holder of secondBurst) {
          yield* Deferred.succeed(holder.release, undefined);
          yield* Fiber.join(holder.fiber);
        }
      }),
    ),
);

it.effect("shrinkMemory immediately retires idle excess readers and shrinks active workers", () =>
  Effect.gen(function* () {
    const { filename } = yield* makeTempDatabase;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const beforeReaders = startedWorkers.length;
      const holders = yield* Effect.forEach([0, 1, 2], () =>
        Effect.gen(function* () {
          const held = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const fiber = yield* sql
            .withTransaction(
              sql`SELECT value FROM counters WHERE id = 1`.pipe(
                Effect.andThen(Deferred.succeed(held, undefined)),
                Effect.andThen(Deferred.await(release)),
              ),
            )
            .pipe(SqliteClient.readOnly, Effect.forkChild);
          yield* Deferred.await(held);
          return { fiber, release };
        }),
      );
      for (const holder of holders) {
        yield* Deferred.succeed(holder.release, undefined);
        yield* Fiber.join(holder.fiber);
      }
      const readerWorkers = startedWorkers.slice(beforeReaders);
      assert.lengthOf(readerWorkers, 3);
      const [warmReader, excess1, excess2] = readerWorkers as [
        NodeWorkerThreads.Worker,
        NodeWorkerThreads.Worker,
        NodeWorkerThreads.Worker,
      ];
      const writer = startedWorkers
        .filter((candidate) => !checkpointWorkers.includes(candidate))
        .at(-4)!;
      const checkpointer = checkpointWorkers.at(-1)!;
      using writerSpy = vi.spyOn(writer, "postMessage");
      using warmReaderSpy = vi.spyOn(warmReader, "postMessage");
      using checkpointSpy = vi.spyOn(checkpointer, "postMessage");

      yield* SqliteClient.shrinkMemory();
      yield* Effect.promise(() =>
        Promise.all([workerExits.get(excess1)!, workerExits.get(excess2)!]),
      );
      const hasShrink = (spy: {
        readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> };
      }) =>
        spy.mock.calls.some(
          ([payload]) =>
            typeof payload === "object" &&
            payload !== null &&
            (payload as { type?: unknown }).type === "shrink_memory",
        );
      assert.isTrue(hasShrink(writerSpy));
      assert.isTrue(hasShrink(warmReaderSpy));
      assert.isTrue(hasShrink(checkpointSpy));

      // Warm reader still serves reads without spawning a new worker.
      const beforeWarmRead = startedWorkers.length;
      assert.deepEqual(
        yield* sql`SELECT value FROM counters WHERE id = 1`.pipe(SqliteClient.readOnly),
        [{ value: 0 }],
      );
      assert.equal(startedWorkers.length, beforeWarmRead);

      // Aggressive shrinkMemory also retires the warm reader, which respawns on the next read.
      yield* SqliteClient.shrinkMemory({ aggressive: true });
      yield* Effect.promise(() => workerExits.get(warmReader)!);
      assert.deepEqual(
        yield* sql`SELECT value FROM counters WHERE id = 1`.pipe(SqliteClient.readOnly),
        [{ value: 0 }],
      );
      assert.equal(startedWorkers.length, beforeWarmRead + 1);
    }).pipe(
      Effect.provide(SqliteClient.layer({ filename, writerWorker: true, readerWorker: true })),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "checkpointWorker applies journal_size_limit and performs non-blocking idle TRUNCATE above threshold",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-truncate-wal-" });
      const filename = path.join(directory, "state.sqlite");
      const outside = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(filename)),
        (db) =>
          Effect.sync(() => {
            if (db.isTransaction) db.exec("COMMIT");
            db.close();
          }),
      );
      outside.exec("PRAGMA journal_mode = WAL; CREATE TABLE blobs(data BLOB NOT NULL)");
      const walSize = fs.stat(`${filename}-wal`).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => 0),
      );
      const threshold = 512 * 1024;
      const payload = new Uint8Array(512 * 1024).fill(9);

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const checkpointer = checkpointWorkers.at(-1)!;
        assert.equal(
          workerDataByWorker.get(checkpointer)?.journalSizeLimitBytes,
          128 * 1024 * 1024,
        );

        const nextChecked = (
          predicate: (msg: { log?: number; checkpointed?: number; truncated?: boolean }) => boolean,
        ) =>
          Effect.callback<{ log?: number; checkpointed?: number; truncated?: boolean }>(
            (resume) => {
              const onMessage = (message: {
                type?: unknown;
                log?: number;
                checkpointed?: number;
                truncated?: boolean;
              }) => {
                if (message?.type === "checked" && predicate(message)) {
                  resume(Effect.succeed(message));
                }
              };
              checkpointer.on("message", onMessage);
              checkpointer.ref();
              return Effect.sync(() => {
                checkpointer.off("message", onMessage);
                checkpointer.unref();
              });
            },
          );

        // Pin the WAL with an active reader; idle TRUNCATE must yield immediately (busy_timeout = 0)
        // instead of stalling for 5 seconds.
        yield* sql`INSERT INTO blobs VALUES (${payload})`;
        outside.exec("BEGIN");
        outside.prepare("SELECT COUNT(*) FROM blobs").get();
        const pinnedCheck = nextChecked((msg) => msg.truncated === false);
        yield* sql`INSERT INTO blobs VALUES (${payload})`;
        yield* sql`INSERT INTO blobs VALUES (${payload})`;
        assert.isAbove(yield* walSize, threshold);
        const pinnedResult = yield* pinnedCheck;
        assert.isFalse(pinnedResult.truncated);

        // Once the reader releases the WAL, the next idle checkpoint truncates the WAL to 0 bytes.
        outside.exec("COMMIT");
        const truncatedCheck = nextChecked((msg) => msg.truncated === true);
        yield* sql`DELETE FROM blobs WHERE rowid = 1`;
        const truncatedResult = yield* truncatedCheck;
        assert.isTrue(truncatedResult.truncated);
        assert.equal(yield* walSize, 0);
      }).pipe(
        Effect.provide(
          SqliteClient.layer({
            filename,
            writerWorker: true,
            truncateWalThresholdBytes: threshold,
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([false, true])(
  "consumes all rows for PRAGMA incremental_vacuum(64) so one call frees 64 pages (writerWorker=%s)",
  (writerWorker) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-inc-vac-" });
      const filename = writerWorker ? path.join(directory, "state.sqlite") : ":memory:";
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA auto_vacuum = INCREMENTAL`;
        yield* sql`CREATE TABLE waste(data BLOB NOT NULL)`;
        yield* sql`INSERT INTO waste VALUES (zeroblob(1048576))`;
        yield* sql`DROP TABLE waste`;
        const [beforeRow] = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        const before = beforeRow?.freelist_count ?? 0;
        assert.isAtLeast(before, 128);

        const rows = yield* sql.unsafe("PRAGMA incremental_vacuum(64)").values;
        const [afterRow] = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
        const after = afterRow?.freelist_count ?? 0;
        assert.equal(rows.length, 64);
        assert.equal(before - after, 64);
      }).pipe(Effect.provide(SqliteClient.layer({ filename, writerWorker })));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
