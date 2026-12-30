import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";
import * as NodeWorkerThreads from "node:worker_threads";

import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { identity } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Scheduler from "effect/Scheduler";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Client from "effect/sql/SqlClient";
import type { Borrower, Connection } from "effect/sql/SqlConnection";
import { SqlError, classifySqliteError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";

import * as HostProcess from "./HostProcess.ts";

const ATTR_DB_SYSTEM_NAME = "db.system.name";

export interface SqliteClientConfig {
  readonly filename: string;
  readonly readonly?: boolean | undefined;
  readonly spanAttributes?: Record<string, unknown> | undefined;
  /** Ignored for in-memory databases, which cannot share a second connection. */
  readonly readerWorker?: boolean | undefined;
  /** Runs the writer and WAL checkpoints off the event loop. Ignored for in-memory databases. */
  readonly writerWorker?: boolean | undefined;
  /** PRAGMA statements applied when each reader worker opens the database. */
  readonly readerPragmas?: ReadonlyArray<string> | undefined;
  /** PRAGMA statements applied when the writer worker opens the database. */
  readonly writerPragmas?: ReadonlyArray<string> | undefined;
  /** Minimum reader workers kept warm during idle scale-down (default: 1). */
  readonly minWarmReaders?: number | undefined;
  /** Idle duration before excess reader workers are closed (default: 60s). */
  readonly readerIdleTimeout?: Duration.Input | undefined;
  /** Idle duration before active workers run PRAGMA shrink_memory once (default: 30s). */
  readonly shrinkMemoryIdleTimeout?: Duration.Input | undefined;
  /** WAL size limit in bytes applied to the checkpoint worker (default: 128 MiB). */
  readonly journalSizeLimitBytes?: number | undefined;
  /** Idle WAL size threshold in bytes above which the checkpoint worker attempts a non-blocking TRUNCATE (default: 32 MiB). */
  readonly truncateWalThresholdBytes?: number | undefined;
}

export interface ShrinkMemoryOptions {
  /** When true (e.g. under active memory pressure), also closes idle warm readers. */
  readonly aggressive?: boolean | undefined;
}

const shrinkMemoryHandlers = new WeakMap<
  Client.SqlClient,
  (options?: ShrinkMemoryOptions) => Effect.Effect<void>
>();

/**
 * Releases cached SQLite pages across active workers (`PRAGMA shrink_memory`) and immediately
 * retires idle excess reader workers (or all idle readers when `aggressive: true`).
 */
export const shrinkMemory = (
  options?: ShrinkMemoryOptions,
): Effect.Effect<void, never, Client.SqlClient> =>
  Effect.flatMap(Client.SqlClient, (sql) => {
    const handler = shrinkMemoryHandlers.get(sql);
    return handler !== undefined ? handler(options) : Effect.void;
  });

// SqlClient masks transaction acquisition, so readOnly carries the caller's interruption policy.
const ReadOnly = Context.Reference<typeof Effect.interruptible | undefined>(
  "@stego-dev/shared/nodeSqliteClient/ReadOnly",
  { defaultValue: () => undefined },
);

/** Wrap the whole transaction; existing write transactions retain the writer, and writes on the reader fail as readonly. */
export const readOnly = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.uninterruptibleMask((restore) =>
    restore(Effect.provideService(effect, ReadOnly, restore)),
  );

interface Acquired {
  readonly connection: "writer" | "reader";
  readonly lockWaitMs: number;
}

interface ConnectionOwner {
  readonly fiberId: number;
  readonly name: string;
  readonly traceId?: string;
  readonly spanId?: string;
}

const connectionOwner = (fiber: Fiber.Fiber<unknown, unknown>): ConnectionOwner => {
  const current = Context.getOrUndefined(fiber.context, Tracer.ParentSpan);
  if (current?._tag !== "Span") return { fiberId: fiber.id, name: "untraced" };
  let span: Tracer.Span = current;
  while (span.name === "sqlite" || span.name === "sql.transaction") {
    const parent: Tracer.AnySpan | undefined = Option.getOrUndefined(span.parent);
    if (parent?._tag !== "Span") break;
    span = parent;
  }
  return { fiberId: fiber.id, name: span.name, traceId: span.traceId, spanId: span.spanId };
};

const annotateAcquired = (
  fiber: Fiber.Fiber<unknown, unknown>,
  acquired: Acquired | undefined,
  ownerAtWaitStart?: ConnectionOwner,
) => {
  const span = Context.getOrUndefined(fiber.context, Tracer.ParentSpan);
  if (span?._tag !== "Span" || acquired === undefined) return;
  span.attribute("db.connection", acquired.connection);
  span.attribute("db.lock_wait_ms", acquired.lockWaitMs);
  if (ownerAtWaitStart !== undefined) {
    span.attribute("db.lock_owner_at_start.fiber_id", ownerAtWaitStart.fiberId);
    span.attribute("db.lock_owner_at_start.name", ownerAtWaitStart.name);
    if (ownerAtWaitStart.traceId !== undefined) {
      span.attribute("db.lock_owner_at_start.trace_id", ownerAtWaitStart.traceId);
    }
    if (ownerAtWaitStart.spanId !== undefined) {
      span.attribute("db.lock_owner_at_start.span_id", ownerAtWaitStart.spanId);
    }
  }
};

const TransactionAcquire = Context.Reference<
  | {
      acquired?: Acquired;
      ownerAtWaitStart: ConnectionOwner | undefined;
      restore: typeof Effect.interruptible | undefined;
    }
  | undefined
>("@stego-dev/shared/nodeSqliteClient/TransactionAcquire", { defaultValue: () => undefined });

export class UnsupportedNodeSqliteVersionError extends Schema.TaggedError<UnsupportedNodeSqliteVersionError>()(
  "UnsupportedNodeSqliteVersionError",
  {
    nodeVersion: Schema.String,
    requirement: Schema.String,
  },
) {
  override get message(): string {
    return `Node.js ${this.nodeVersion} is missing required node:sqlite APIs. Upgrade to ${this.requirement}.`;
  }
}

export class UnsupportedNodeSqliteOperationError extends Schema.TaggedError<UnsupportedNodeSqliteOperationError>()(
  "UnsupportedNodeSqliteOperationError",
  {},
) {
  override get message(): string {
    return "Node SQLite does not support executeStream.";
  }
}

const checkNodeSqliteCompat = Effect.fn("checkNodeSqliteCompat")(function () {
  const parts = process.versions.node.split(".").map(Number);
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  const supported = (major === 22 && minor >= 16) || (major === 23 && minor >= 11) || major >= 24;

  if (!supported) {
    return Effect.die(
      new UnsupportedNodeSqliteVersionError({
        nodeVersion: process.versions.node,
        requirement: "Node.js >=22.16, >=23.11, or >=24",
      }),
    );
  }
  return Effect.void;
});

// node:sqlite supplies errcode; classifySqliteError expects errno.
const classifyError = (cause: unknown, message: string, operation: string) => {
  if (
    Predicate.hasProperty(cause, "errcode") &&
    typeof cause.errcode === "number" &&
    !Predicate.hasProperty(cause, "errno")
  ) {
    Object.assign(cause, { errno: cause.errcode });
  }
  return classifySqliteError(cause, { message, operation });
};

// SQLite retains text/blob bindings until rebind or finalization; node:sqlite cannot clear them.
const LARGE_BINDING_SIZE = 64 * 1024;

const isBlob = (value: unknown): value is ArrayBufferView | ArrayBufferLike =>
  ArrayBuffer.isView(value) || NodeUtil.types.isAnyArrayBuffer(value);

const bindingSize = (value: unknown): number => {
  if (typeof value === "string") {
    return value.length;
  }
  return isBlob(value) ? value.byteLength : 0;
};

const hasLargeBinding = (params: ReadonlyArray<unknown>): boolean => {
  try {
    let size = 0;
    for (const param of params) {
      if (
        (typeof param === "object" || typeof param === "function") &&
        param !== null &&
        !isBlob(param)
      ) {
        // Named parameters may be callable objects; read data properties only to avoid invoking getters twice.
        for (const property of Object.values(Object.getOwnPropertyDescriptors(param))) {
          if (!property.enumerable) continue;
          if (!("value" in property)) return true;
          size += bindingSize(property.value);
        }
      } else {
        size += bindingSize(param);
      }
    }
    return size > LARGE_BINDING_SIZE;
  } catch {
    return true;
  }
};

// A reader refuses a database outside WAL mode with this code; retrying cannot change that.
const NOT_WAL = "ERR_SQLITE_NOT_WAL";

// PRAGMA incremental_vacuum(N) reports zero result columns yet yields one SQLITE_ROW per freed page.
// Calling statement.run() only steps once (freeing 1 page), so it must run through all()/iterate().
const INCREMENTAL_VACUUM_RE = /^\s*PRAGMA\s+(?:[A-Za-z0-9_]+\.)?incremental_vacuum\b/i;

const DEFAULT_READER_PRAGMAS: ReadonlyArray<string> = [
  "PRAGMA temp_store = MEMORY;",
  "PRAGMA cache_size = -8000;",
  "PRAGMA mmap_size = 0;",
];
const WINDOWS_MMAP_ZERO_PRAGMA = "PRAGMA mmap_size = 0;";
const MMAP_PRAGMA_RE = /^\s*PRAGMA\s+(?:[A-Za-z0-9_]+\.)?mmap_size\b/i;

const resolveWorkerPragmas = (
  role: "reader" | "writer",
  configured: ReadonlyArray<string> | undefined,
  platform: NodeJS.Platform,
): ReadonlyArray<string> => {
  const base = configured ?? (role === "reader" ? DEFAULT_READER_PRAGMAS : []);
  if (platform !== "win32") {
    return base;
  }
  // Windows locks memory-mapped database files against VACUUM/unlink; force mmap_size = 0.
  const withoutMmap = base.filter((pragma) => !MMAP_PRAGMA_RE.test(pragma));
  return role === "reader" || configured !== undefined
    ? [...withoutMmap, WINDOWS_MMAP_ZERO_PRAGMA]
    : withoutMmap;
};

// Inline worker source also runs in bundles and single-executable builds without module files.
const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const received = workerData.received;
const isIncrementalVacuum = /^\\s*PRAGMA\\s+(?:[A-Za-z0-9_]+\\.)?incremental_vacuum\\b/i;
const describe = (error) => ({
  message: String(error && error.message ? error.message : error),
  code: error && error.code,
  errcode: error && error.errcode,
  errstr: error && error.errstr,
});
let db;
try {
  // A read-only open cannot be undone by SQL, unlike PRAGMA query_only.
  const next = new DatabaseSync(workerData.filename, {
    readOnly: workerData.readOnly,
    allowExtension: workerData.allowExtension,
  });
  next.exec("PRAGMA busy_timeout = 5000;");
  // Reads the header, so a file that is not a database fails here rather than on first use.
  const mode = String(next.prepare("PRAGMA journal_mode").get().journal_mode).toLowerCase();
  // Without WAL a reader's shared lock blocks the writer's commits, so refuse.
  if (workerData.requireWal && mode !== "wal") {
    throw Object.assign(new Error("database uses journal_mode " + mode + ", not wal"), { code: ${JSON.stringify(NOT_WAL)} });
  }
  if (Array.isArray(workerData.pragmas)) {
    for (const pragma of workerData.pragmas) {
      next.exec(pragma);
    }
  }
  db = next;
  parentPort.postMessage({ type: "ready" });
} catch (error) {
  parentPort.postMessage({ type: "unavailable", ...describe(error) });
}
const statements = new Map();
const prepare = (sql, cached) => {
  if (!cached) return db.prepare(sql);
  let statement = statements.get(sql);
  if (statement === undefined) {
    statement = db.prepare(sql);
    if (statements.size >= workerData.prepareCacheSize) statements.delete(statements.keys().next().value);
  } else {
    statements.delete(sql);
  }
  statements.set(sql, statement);
  return statement;
};
parentPort.on("message", (request) => {
  if (request.type === "close") {
    // Closing lets SQLite checkpoint and remove the WAL, which terminating would skip.
    try {
      if (db !== undefined) db.close();
    } catch {}
    parentPort.close();
    return;
  }
  if (request.type === "shrink_memory") {
    try {
      if (db !== undefined) db.exec("PRAGMA shrink_memory;");
      parentPort.postMessage({ id: request.id, rows: [] });
    } catch (error) {
      parentPort.postMessage({ id: request.id, error: { operation: "execute", ...describe(error) } });
    }
    return;
  }
  const { id, sql, params, cached, values, raw, safeIntegers, savepoints } = request;
  let operation = "open";
  let iterator;
  try {
    if (db === undefined) throw new Error("database connection is unavailable");
    operation = "execute";
    for (const savepoint of savepoints) db.exec(savepoint);
    operation = "prepare";
    const statement = prepare(sql, cached);
    operation = "execute";
    statement.setReadBigInts(safeIntegers);
    if (statement.columns().length > 0 || (!raw && isIncrementalVacuum.test(sql))) {
      statement.setReturnArrays(values);
      let rows = [];
      let bytes = 0;
      let pendingBatch = false;
      iterator = statement.iterate(...params);
      for (const row of iterator) {
        let rowBytes = 0;
        for (const key in row) {
          const value = row[key];
          rowBytes += typeof value === "string" ? value.length * 2
            : ArrayBuffer.isView(value) ? value.byteLength : 8;
        }
        if (rows.length > 0 && (rows.length >= 16384 || bytes + rowBytes > 8 * 1024 * 1024)) {
          // Build the next batch during receipt, but allow only one unacknowledged message.
          if (pendingBatch) Atomics.wait(received, 0, 0);
          Atomics.store(received, 0, 0);
          parentPort.postMessage({ id, rows, more: true });
          rows = [];
          bytes = 0;
          pendingBatch = true;
        }
        rows.push(row);
        bytes += rowBytes;
      }
      if (pendingBatch) Atomics.wait(received, 0, 0);
      parentPort.postMessage({ id, rows });
    } else {
      // A discarded result is read as BigInt: see the same line in the in-process client.
      if (!raw) statement.setReadBigInts(true);
      const result = statement.run(...params);
      parentPort.postMessage({ id, rows: raw ? result : [] });
    }
  } catch (error) {
    // A step that throws leaves its statement active; an active write blocks every later COMMIT.
    try {
      iterator?.return();
    } catch {}
    // A failed iterator can report its previous SQLite error when the statement is reused.
    statements.delete(sql);
    parentPort.postMessage({ id, error: { operation, ...describe(error) } });
  }
});
`;

interface WorkerRequest {
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
  readonly cached: boolean;
  readonly values: boolean;
  readonly raw: boolean;
}

interface WorkerFailure {
  readonly message: string;
  readonly code?: unknown;
  readonly errcode?: unknown;
  readonly errstr?: unknown;
}

type WorkerStartup =
  | { readonly type: "ready" }
  | ({ readonly type: "unavailable" } & WorkerFailure);

type WorkerReply =
  | { readonly id: number; readonly rows: ReadonlyArray<any>; readonly more?: boolean }
  | {
      readonly id: number;
      readonly error: WorkerFailure & { readonly operation: "open" | "prepare" | "execute" };
    };

const workerFailureMessages = {
  open: "Failed to open database",
  prepare: "Failed to prepare statement",
  execute: "Failed to execute statement",
} as const;

const failed = (cause: unknown, message: string, operation: string) =>
  new SqlError({ reason: classifyError(cause, message, operation) });

const failedWith = (
  { message, code, errcode, errstr }: WorkerFailure,
  operation: keyof typeof workerFailureMessages,
) =>
  failed(
    Object.assign(new Error(message), { code, errcode, errstr }),
    workerFailureMessages[operation],
    operation,
  );

// Read-transaction cleanup succeeds after worker exit because it can no longer change anything.
const endsReadTransaction = (sql: string) => /^\s*ROLLBACK\b|^\s*COMMIT\b/i.test(sql);

// WAL readers run concurrently; one worker serialized every read behind the slowest transaction.
const READER_POOL_SIZE = 4;
const DEFAULT_MIN_WARM_READERS = 1;
const DEFAULT_READER_IDLE_TIMEOUT = Duration.seconds(60);
const DEFAULT_SHRINK_MEMORY_IDLE_TIMEOUT = Duration.seconds(30);
const READER_STARTUP_TIMEOUT = Duration.seconds(10);
const READER_RETRY_DELAY = Duration.seconds(1);
const READER_RETRY_MAX_DELAY = Duration.minutes(1);
const WORKER_GRACEFUL_CLOSE_TIMEOUT_MS = 2_000;

interface WorkerConnectionHandle {
  readonly acquire: Effect.Effect<Connection, SqlError>;
  readonly isOpen: () => boolean;
  readonly shrinkMemory: Effect.Effect<void>;
  readonly closeIdle: Effect.Effect<void>;
}

// Bind transactions to one worker; fail after its exit instead of resuming outside the transaction on a replacement.
const makeWorkerConnection = Effect.fnUntraced(function* (options: {
  readonly filename: string;
  readonly role: "reader" | "writer";
  readonly readOnly: boolean;
  readonly pragmas?: ReadonlyArray<string> | undefined;
  readonly onReply?: () => void;
}): Effect.fn.Return<WorkerConnectionHandle, never, Scope.Scope> {
  const label = options.role === "reader" ? "Database reader" : "Database writer";
  const readOnly = options.readOnly;
  const pragmas = options.pragmas ?? [];
  // Reuse one 4-byte SharedArrayBuffer per serialized Semaphore(1) slot instead of allocating per query.
  const received = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  let current:
    | {
        readonly worker: NodeWorkerThreads.Worker;
        readonly connection: Connection;
        readonly started: Promise<WorkerStartup>;
        ready: boolean;
        readonly pendingCount: () => number;
        readonly shrinkMemory: Effect.Effect<void>;
      }
    | undefined;
  let nextRequestId = 0;
  // Materialize nested savepoints with the next statement; empty jobs need no worker round trip.
  const pendingSavepoints: string[] = [];
  // A replacement writer would lose the pragmas callers set on it, such as foreign_keys.
  let writerStopped: string | undefined;

  const start = () => {
    Atomics.store(received, 0, 0);
    const worker = new NodeWorkerThreads.Worker(workerSource, {
      eval: true,
      workerData: {
        filename: options.filename,
        readOnly,
        requireWal: options.role === "reader",
        allowExtension: false,
        prepareCacheSize: 200,
        ...(pragmas.length > 0 ? { pragmas } : {}),
        received,
      },
    });
    let announce: (startup: WorkerStartup) => void = () => {};
    const started = new Promise<WorkerStartup>((resolve) => {
      announce = resolve;
    });
    let stoppedMessage: string | undefined;
    const pending = new Map<
      number,
      {
        readonly endsTransaction: boolean;
        readonly notifyReply: boolean;
        cancelled: boolean;
        readonly rows: Array<unknown>;
        readonly resume: (reply: WorkerReply) => void;
      }
    >();
    const stop = (message: string) => {
      stoppedMessage = message;
      if (options.role === "writer") writerStopped = message;
      announce({ type: "unavailable", message });
      if (current?.worker === worker) current = undefined;
      for (const [id, request] of pending) {
        request.resume(
          request.endsTransaction
            ? { id, rows: [] }
            : { id, error: { operation: "execute", message } },
        );
      }
      pending.clear();
    };
    worker.on("message", (reply: WorkerReply | WorkerStartup) => {
      if ("type" in reply) {
        if (reply.type === "ready" && current?.worker === worker) {
          current.ready = true;
        }
        announce(reply);
        if (pending.size === 0) worker.unref();
        return;
      }
      const request = pending.get(reply.id);
      if (request === undefined) return;
      if ("rows" in reply && reply.more) {
        if (!request.cancelled) {
          for (const row of reply.rows) request.rows.push(row);
        }
        Atomics.store(received, 0, 1);
        Atomics.notify(received, 0);
        return;
      }
      pending.delete(reply.id);
      if (pending.size === 0) worker.unref();
      if (request.notifyReply) options.onReply?.();
      if (request.cancelled) return;
      if ("rows" in reply && request.rows.length > 0) {
        for (const row of reply.rows) request.rows.push(row);
        request.resume({ id: reply.id, rows: request.rows });
      } else {
        request.resume(reply);
      }
    });
    worker.on("error", (cause) => stop(`${label} failed: ${cause.message}`));
    worker.on("exit", (code) => stop(`${label} exited with code ${code}`));

    const request = (input: WorkerRequest) =>
      Effect.withFiber<ReadonlyArray<any>, SqlError>((fiber) => {
        // A COMMIT that never reached a writer must fail; only its ROLLBACK is moot.
        const endsTransaction = readOnly
          ? endsReadTransaction(input.sql)
          : /^\s*ROLLBACK\b/i.test(input.sql);
        if (stoppedMessage !== undefined) {
          return endsTransaction
            ? Effect.succeed([])
            : Effect.fail(failedWith({ message: stoppedMessage }, "execute"));
        }
        const safeIntegers = Boolean(Context.get(fiber.context, Client.SafeIntegers));
        const reply = Effect.callback<ReadonlyArray<any>, SqlError>((resume) => {
          const id = nextRequestId++;
          const pendingRequest = {
            endsTransaction,
            notifyReply: true,
            cancelled: false,
            rows: [] as Array<unknown>,
            resume: (reply: WorkerReply) =>
              resume(
                "rows" in reply
                  ? Effect.succeed(reply.rows)
                  : Effect.fail(failedWith(reply.error, reply.error.operation)),
              ),
          };
          pending.set(id, pendingRequest);
          if (pending.size === 1) worker.ref();
          const cached = input.cached && !hasLargeBinding(input.params);
          const message = {
            id,
            safeIntegers,
            ...input,
            cached,
            savepoints: [...pendingSavepoints],
          };
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
          worker.postMessage(message);
          // An unsent savepoint must stay queued, or its rollback would target an older sibling's.
          pendingSavepoints.length = 0;
          return Effect.sync(() => {
            // Keep the pending entry so batched replies still wake Atomics.wait without accumulating rows.
            pendingRequest.cancelled = true;
            pendingRequest.rows.length = 0;
          });
        });
        // A posted write runs to the end, as it did on the event loop; the caller and its lock
        // must not move on while the worker is still applying it. Reads stay cancellable.
        return options.role === "writer" ? Effect.uninterruptible(reply) : reply;
      });

    const shrinkWorker = Effect.callback<void>((resume) => {
      if (stoppedMessage !== undefined) {
        resume(Effect.void);
        return;
      }
      const id = nextRequestId++;
      const pendingRequest = {
        endsTransaction: true,
        notifyReply: false,
        cancelled: false,
        rows: [] as Array<unknown>,
        resume: () => resume(Effect.void),
      };
      pending.set(id, pendingRequest);
      if (pending.size === 1) worker.ref();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      worker.postMessage({ type: "shrink_memory", id });
      return Effect.sync(() => {
        pendingRequest.cancelled = true;
      });
    });

    const connection = identity<Connection>({
      execute(sql, params, rowTransform) {
        const effect = request({ sql, params, cached: true, values: false, raw: false });
        return rowTransform ? Effect.map(effect, rowTransform) : effect;
      },
      executeRaw(sql, params) {
        return request({ sql, params, cached: true, values: false, raw: true });
      },
      executeValues(sql, params) {
        return request({ sql, params, cached: true, values: true, raw: false });
      },
      executeValuesUnprepared(sql, params) {
        return request({ sql, params: params ?? [], cached: false, values: true, raw: false });
      },
      executeUnprepared(sql, params, rowTransform) {
        // Read snapshots need deferred BEGIN; readonly connections reject IMMEDIATE and EXCLUSIVE.
        const statement = readOnly && /^\s*BEGIN\b/i.test(sql) ? "BEGIN" : sql;
        const effect = Effect.suspend(() => {
          if (!readOnly && /^SAVEPOINT effect_sql_\d+$/.test(statement)) {
            pendingSavepoints.push(statement);
            return Effect.succeed([]);
          }
          const rollback = /^ROLLBACK TO SAVEPOINT (effect_sql_\d+)$/.exec(statement);
          if (rollback !== null) {
            const pending = pendingSavepoints.lastIndexOf(`SAVEPOINT ${rollback[1]}`);
            if (pending !== -1) {
              pendingSavepoints.splice(pending);
              return Effect.succeed([]);
            }
          }
          if (statement === "COMMIT" || statement === "ROLLBACK") pendingSavepoints.length = 0;
          return request({
            sql: statement,
            params: params ?? [],
            cached: false,
            values: false,
            raw: false,
          });
        });
        return rowTransform ? Effect.map(effect, rowTransform) : effect;
      },
      executeStream(_sql, _params) {
        return Stream.die(new UnsupportedNodeSqliteOperationError());
      },
    });
    current = {
      worker,
      connection,
      started,
      ready: false,
      pendingCount: () => pending.size,
      shrinkMemory: shrinkWorker,
    };
    return current;
  };

  const closeWorkerGracefully = (worker: NodeWorkerThreads.Worker) =>
    Effect.callback<void>((resume) => {
      const finish = () => resume(Effect.void);
      worker.once("exit", finish);
      worker.ref();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      worker.postMessage({ type: "close" });
      return Effect.sync(() => {
        worker.off("exit", finish);
      });
    }).pipe(
      Effect.timeoutOption(Duration.millis(WORKER_GRACEFUL_CLOSE_TIMEOUT_MS)),
      Effect.flatMap((closed) =>
        Option.isSome(closed)
          ? Effect.void
          : Effect.promise(() => worker.terminate()).pipe(Effect.asVoid),
      ),
    );

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      const open = current;
      if (open === undefined) return;
      current = undefined;
      if (options.role === "writer") {
        await new Promise<void>((resolve) => {
          open.worker.once("exit", () => resolve());
          open.worker.ref();
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
          open.worker.postMessage({ type: "close" });
        });
      }
      await open.worker.terminate();
    }),
  );

  const retire = (worker: NodeWorkerThreads.Worker) => {
    if (current?.worker === worker) current = undefined;
    void worker.terminate();
  };

  const acquire = Effect.suspend((): Effect.Effect<Connection, SqlError> => {
    if (current === undefined && writerStopped !== undefined) {
      return Effect.fail(failedWith({ message: writerStopped }, "execute"));
    }
    let entry: NonNullable<typeof current>;
    try {
      entry = current ?? start();
    } catch (cause) {
      return Effect.fail(failed(cause, workerFailureMessages.open, "open"));
    }
    const started = Effect.promise(() => entry.started);
    return Effect.flatMap(
      Effect.withFiber((fiber) => {
        const restore = Context.get(fiber.context, ReadOnly) ?? identity;
        // Readers fall back to the writer; the writer has no fallback, so a slow disk only delays it.
        return restore(
          options.role === "reader"
            ? Effect.timeoutOption(started, READER_STARTUP_TIMEOUT)
            : Effect.asSome(started),
        );
      }),
      (startup): Effect.Effect<Connection, SqlError> => {
        const outcome = Option.getOrUndefined(startup);
        if (outcome?.type === "ready") {
          // A late ready event must not hand out a worker retired by another acquire timeout.
          return current === entry
            ? Effect.succeed(entry.connection)
            : Effect.fail(failedWith({ message: `${label} stopped while starting` }, "open"));
        }
        retire(entry.worker);
        return Effect.fail(
          failedWith(
            outcome ?? {
              message: `${label} did not open the database within ${Duration.toMillis(READER_STARTUP_TIMEOUT)} ms`,
            },
            "open",
          ),
        );
      },
    );
  });

  const shrinkMemory = Effect.suspend(() => {
    const open = current;
    if (open === undefined || !open.ready || open.pendingCount() > 0) {
      return Effect.void;
    }
    return open.shrinkMemory;
  });

  const closeIdle = Effect.suspend(() => {
    const open = current;
    if (open === undefined || !open.ready || open.pendingCount() > 0) {
      return Effect.void;
    }
    current = undefined;
    return closeWorkerGracefully(open.worker);
  });

  return {
    acquire,
    isOpen: () => current !== undefined && current.ready,
    shrinkMemory,
    closeIdle,
  };
});

const startFailure = (error: SqlError) => {
  const cause = error.reason.cause;
  return {
    reason: cause instanceof Error ? cause.message : error.message,
    permanent: Predicate.hasProperty(cause, "code") && cause.code === NOT_WAL,
  };
};

// A reader that cannot start turns off the whole pool, so routing never picks a dead slot, until
// one background retry starts it again.
const makeReader = Effect.fnUntraced(function* (
  filename: string,
  pool: { unavailable: boolean },
  pragmas: ReadonlyArray<string>,
) {
  const handle = yield* makeWorkerConnection({
    filename,
    role: "reader",
    readOnly: true,
    pragmas,
  });
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<never>();

  const recover = (delay: Duration.Duration): Effect.Effect<void> =>
    Effect.sleep(delay).pipe(
      Effect.andThen(handle.acquire),
      Effect.matchEffect({
        onSuccess: () =>
          Effect.suspend(() => {
            pool.unavailable = false;
            return Effect.logInfo(
              "SQLite reader worker available again; reads use the reader workers",
            );
          }),
        onFailure: (error) => {
          const { reason, permanent } = startFailure(error);
          return permanent
            ? Effect.logInfo(
                "SQLite reader worker retries stopped permanently; reads use the writer",
                { reason },
              )
            : recover(Duration.min(Duration.times(delay, 2), READER_RETRY_MAX_DELAY));
        },
      }),
    );

  const acquire = Effect.suspend((): Effect.Effect<Connection | undefined> =>
    pool.unavailable
      ? Effect.undefined
      : handle.acquire.pipe(
          Effect.map((connection) => (pool.unavailable ? undefined : connection)),
          Effect.catch((error) => {
            if (pool.unavailable) return Effect.undefined;
            pool.unavailable = true;
            const { reason, permanent } = startFailure(error);
            // Pool state belongs to the client: never log or retry with the failed read's services.
            return Effect.logWarning("SQLite reader worker unavailable; reads use the writer", {
              reason,
            }).pipe(
              Effect.andThen(
                permanent ? Effect.void : Effect.forkIn(recover(READER_RETRY_DELAY), scope),
              ),
              Effect.updateContext((_: Context.Context<never>) => context),
              Effect.as(undefined),
            );
          }),
        ),
  );

  return {
    acquire,
    isOpen: handle.isOpen,
    shrinkMemory: handle.shrinkMemory,
    closeIdle: handle.closeIdle,
  };
});

// A checkpoint copies WAL pages into the database and syncs it. On the writer's thread every
// write would wait for that sync, so a second connection checkpoints beside the writes.
const CHECKPOINT_FRAMES = 1000;
const CHECKPOINT_IDLE_MS = 100;
// If checkpoints fall behind constant writes, the writer checkpoints itself, delaying writes only.
const WRITER_BACKSTOP_FRAMES = 10_000;
const DEFAULT_JOURNAL_SIZE_LIMIT_BYTES = 128 * 1024 * 1024;
const DEFAULT_TRUNCATE_WAL_THRESHOLD_BYTES = 32 * 1024 * 1024;

const checkpointWorkerSource = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const walPath = workerData.filename + "-wal";
const readWalSize = () => {
  try {
    return fs.statSync(walPath).size;
  } catch {
    return 0;
  }
};
let db;
let frames;
let passive;
let truncate;
let idle;
const check = (force) => {
  if (db === undefined) {
    db = new DatabaseSync(workerData.filename);
    db.exec("PRAGMA busy_timeout = 5000;");
    // macOS requires F_FULLFSYNC to flush the drive cache.
    db.exec("PRAGMA checkpoint_fullfsync = ON;");
    db.exec("PRAGMA journal_size_limit = " + workerData.journalSizeLimitBytes + ";");
    frames = db.prepare("PRAGMA wal_checkpoint(NOOP)");
    passive = db.prepare("PRAGMA wal_checkpoint(PASSIVE)");
    truncate = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)");
  }
  const before = frames.get();
  let state = before;
  if (state.log - state.checkpointed >= workerData.frames || (force && state.log > state.checkpointed)) {
    passive.get();
    state = frames.get();
  }
  let truncated = false;
  const walSize = workerData.truncateWalThresholdBytes > 0 ? readWalSize() : 0;
  if (
    force &&
    state.log === state.checkpointed &&
    workerData.truncateWalThresholdBytes > 0 &&
    walSize > workerData.truncateWalThresholdBytes
  ) {
    // Non-blocking best-effort TRUNCATE: avoid contending up to 5s against active writers/readers.
    db.exec("PRAGMA busy_timeout = 0;");
    try {
      const outcome = truncate.get();
      truncated = outcome !== undefined && outcome.busy === 0;
    } finally {
      db.exec("PRAGMA busy_timeout = 5000;");
    }
    state = frames.get();
  }
  // The WAL restarts only once every frame is checkpointed, so catch up when writes pause.
  // A reader pinning the WAL stops progress; the next write retries instead of a timer loop.
  const progressed = !force || state.checkpointed > before.checkpointed;
  const needsIdleCatchup = state.log > state.checkpointed && progressed;
  const needsIdleTruncate =
    !force &&
    state.log === state.checkpointed &&
    workerData.truncateWalThresholdBytes > 0 &&
    walSize > workerData.truncateWalThresholdBytes;
  if (needsIdleCatchup || needsIdleTruncate) {
    idle = setTimeout(() => run(true), workerData.idleMs);
  }
  parentPort.postMessage({ type: "checked", log: state.log, checkpointed: state.checkpointed, truncated });
};
const run = (force) => {
  clearTimeout(idle);
  try {
    check(force);
  } catch (error) {
    parentPort.postMessage({ type: "failed", message: String(error && error.message ? error.message : error) });
  }
};
parentPort.on("message", (message) => {
  if (message && typeof message === "object" && message.type === "shrink_memory") {
    try {
      if (db !== undefined) db.exec("PRAGMA shrink_memory;");
    } catch {}
    parentPort.postMessage({ type: "shrunk", id: message.id });
    return;
  }
  run(false);
});
`;

const sqliteVersion = () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  try {
    return String(db.prepare("SELECT sqlite_version() AS version").get()?.version);
  } finally {
    db.close();
  }
};

interface CheckpointWorkerHandle {
  readonly notifyWrite: () => void;
  readonly shrinkMemory: Effect.Effect<void>;
}

// Returns the writer's per-statement notification and shrink handle, or undefined when the writer checkpoints alone.
const startCheckpointWorker = Effect.fnUntraced(function* (options: {
  readonly filename: string;
  readonly journalSizeLimitBytes: number;
  readonly truncateWalThresholdBytes: number;
}): Effect.fn.Return<CheckpointWorkerHandle | undefined, never, Scope.Scope> {
  const warn = (reason: string) =>
    Effect.logWarning("SQLite checkpoint worker unavailable; the writer checkpoints its own WAL", {
      reason,
    });
  const version = sqliteVersion();
  const [major = 0, minor = 0] = version.split(".").map(Number);
  // Older SQLite treats NOOP as PASSIVE, so counting frames would checkpoint on every write.
  if (major < 3 || (major === 3 && minor < 51)) {
    yield* warn(`SQLite ${version} has no NOOP checkpoint`);
    return undefined;
  }
  const started = Result.try(
    () =>
      new NodeWorkerThreads.Worker(checkpointWorkerSource, {
        eval: true,
        workerData: {
          filename: options.filename,
          frames: CHECKPOINT_FRAMES,
          idleMs: CHECKPOINT_IDLE_MS,
          journalSizeLimitBytes: options.journalSizeLimitBytes,
          truncateWalThresholdBytes: options.truncateWalThresholdBytes,
        },
      }),
  );
  if (Result.isFailure(started)) {
    yield* warn(String(started.failure));
    return undefined;
  }
  const worker = started.success;
  worker.unref();
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  let stopped = false;
  let nextShrinkId = 0;
  const pendingShrinks = new Map<number, () => void>();
  const resolvePendingShrinks = () => {
    for (const resume of pendingShrinks.values()) resume();
    pendingShrinks.clear();
  };
  const stop = (reason: string) => {
    if (stopped) return;
    stopped = true;
    resolvePendingShrinks();
    void worker.terminate();
    runFork(warn(reason));
  };
  worker.on(
    "message",
    (message: { readonly type?: unknown; readonly message?: unknown; readonly id?: unknown }) => {
      if (message?.type === "failed") {
        stop(String(message.message));
        return;
      }
      if (message?.type === "shrunk" && typeof message.id === "number") {
        const resume = pendingShrinks.get(message.id);
        if (resume !== undefined) {
          pendingShrinks.delete(message.id);
          if (pendingShrinks.size === 0) worker.unref();
          resume();
        }
      }
    },
  );
  worker.on("error", (cause) => stop(cause.message));
  worker.on("exit", (code) => stop(`exited with code ${code}`));
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => {
      stopped = true;
      resolvePendingShrinks();
      return worker.terminate();
    }),
  );
  let scheduled = false;
  const notifyWrite = () => {
    if (stopped || scheduled) return;
    scheduled = true;
    // One check per event-loop turn is enough, however many statements finished in it.
    setImmediate(() => {
      scheduled = false;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      if (!stopped) worker.postMessage(0);
    });
  };
  const shrinkMemory = Effect.callback<void>((resume) => {
    if (stopped) {
      resume(Effect.void);
      return;
    }
    const id = nextShrinkId++;
    pendingShrinks.set(id, () => resume(Effect.void));
    if (pendingShrinks.size === 1) worker.ref();
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
    worker.postMessage({ type: "shrink_memory", id });
    return Effect.sync(() => {
      pendingShrinks.delete(id);
      if (pendingShrinks.size === 0) worker.unref();
    });
  });
  return { notifyWrite, shrinkMemory };
});

const make = Effect.fn("makeWithDatabase")(function* (
  options: SqliteClientConfig,
  onOpen?: (db: NodeSqlite.DatabaseSync) => void,
): Effect.fn.Return<Client.SqlClient, SqlError, Scope.Scope | Reactivity.Reactivity> {
  yield* checkNodeSqliteCompat();

  const compiler = Statement.makeCompilerSqlite();
  const isFileDatabase = options.filename !== ":memory:" && options.filename !== "";

  const makeConnection = Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const db = yield* Effect.try({
      try: () =>
        new NodeSqlite.DatabaseSync(options.filename, {
          readOnly: options.readonly ?? false,
          allowExtension: false,
        }),
      catch: (cause) =>
        new SqlError({
          reason: classifyError(cause, "Failed to open database", "open"),
        }),
    });
    yield* Scope.addFinalizer(
      scope,
      Effect.try({
        try: () => db.close(),
        catch: (cause) =>
          new SqlError({
            reason: classifyError(cause, "Failed to close database", "close"),
          }),
      }).pipe(Effect.orDie),
    );
    onOpen?.(db);
    const statementReaderCache = new WeakMap<NodeSqlite.StatementSync, boolean>();
    const hasRows = (statement: NodeSqlite.StatementSync): boolean => {
      const cached = statementReaderCache.get(statement);
      if (cached !== undefined) {
        return cached;
      }
      const value = statement.columns().length > 0;
      statementReaderCache.set(statement, value);
      return value;
    };

    const prepare = (sql: string) =>
      Effect.try({
        try: () => db.prepare(sql),
        catch: (cause) =>
          new SqlError({
            reason: classifyError(cause, "Failed to prepare statement", "prepare"),
          }),
      });

    const prepareCache = yield* Cache.makeWith(prepare, {
      capacity: 200,
      // A transient prepare failure must not outlive the lock or missing schema.
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(10) : Duration.zero),
    });

    const statementFor = (sql: string, params: ReadonlyArray<unknown>) =>
      hasLargeBinding(params) ? prepare(sql) : Cache.get(prepareCache, sql);

    const runStatement = (
      statement: NodeSqlite.StatementSync,
      sql: string,
      params: ReadonlyArray<unknown>,
      mode: "rows" | "raw" | "values" = "rows",
    ) =>
      Effect.withFiber<ReadonlyArray<any>, SqlError>((fiber) => {
        let arrays = false;
        let result: Exit.Exit<ReadonlyArray<unknown>, SqlError>;
        try {
          statement.setReadBigInts(Boolean(Context.get(fiber.context, Client.SafeIntegers)));
          if (hasRows(statement) || (mode !== "raw" && INCREMENTAL_VACUUM_RE.test(sql))) {
            arrays = mode === "values";
            if (arrays) statement.setReturnArrays(true);
            result = Exit.succeed(statement.all(...(params as any)));
          } else {
            // `run` reports the connection's last insert rowid even for BEGIN. One above 2^53
            // throws on conversion after the statement already took effect, so a discarded
            // result is read as BigInt.
            if (mode !== "raw") statement.setReadBigInts(true);
            const value = statement.run(...(params as any));
            result = Exit.succeed(
              mode === "raw" ? (value as unknown as ReadonlyArray<unknown>) : [],
            );
          }
        } catch (cause) {
          result = Exit.fail(
            new SqlError({
              reason: classifyError(cause, "Failed to execute statement", "execute"),
            }),
          );
        }
        if (arrays) {
          try {
            statement.setReturnArrays(false);
          } catch (cause) {
            return Exit.die(
              new SqlError({
                reason: classifyError(
                  cause,
                  "Failed to reset statement result mode",
                  "resetResultMode",
                ),
              }),
            );
          }
        }
        return result;
      });

    const run = (sql: string, params: ReadonlyArray<unknown>, raw = false) =>
      Effect.flatMap(statementFor(sql, params), (statement) =>
        runStatement(statement, sql, params, raw ? "raw" : "rows"),
      );
    const runValues = (sql: string, params: ReadonlyArray<unknown>) =>
      Effect.flatMap(statementFor(sql, params), (statement) =>
        runStatement(statement, sql, params, "values"),
      );

    const connection = identity<Connection>({
      execute(sql, params, rowTransform) {
        return rowTransform ? Effect.map(run(sql, params), rowTransform) : run(sql, params);
      },
      executeRaw(sql, params) {
        return run(sql, params, true);
      },
      executeValues(sql, params) {
        return runValues(sql, params);
      },
      executeValuesUnprepared(sql, params) {
        return Effect.flatMap(prepare(sql), (statement) =>
          runStatement(statement, sql, params ?? [], "values"),
        );
      },
      executeUnprepared(sql, params, rowTransform) {
        const effect = prepare(sql).pipe(
          Effect.flatMap((statement) => runStatement(statement, sql, params ?? [])),
        );
        return rowTransform ? Effect.map(effect, rowTransform) : effect;
      },
      executeStream(_sql, _params) {
        return Stream.die(new UnsupportedNodeSqliteOperationError());
      },
    });
    const shrinkInProcessMemory = Effect.sync(() => {
      try {
        db.exec("PRAGMA shrink_memory;");
      } catch {}
    });
    return { connection, shrinkMemory: shrinkInProcessMemory };
  });

  const clientScope = yield* Effect.scope;
  const clientClock = yield* Clock.Clock;
  const platform = yield* HostProcess.Platform;
  const clientContext = Context.omit(Tracer.ParentSpan)(yield* Effect.context<never>());
  const minWarmReaders = Math.max(
    0,
    Math.min(READER_POOL_SIZE, Math.floor(options.minWarmReaders ?? DEFAULT_MIN_WARM_READERS)),
  );
  const shrinkIdleNanos = Duration.toNanosUnsafe(
    options.shrinkMemoryIdleTimeout !== undefined
      ? Duration.fromInputUnsafe(options.shrinkMemoryIdleTimeout)
      : DEFAULT_SHRINK_MEMORY_IDLE_TIMEOUT,
  );
  const readerIdleNanos = Duration.toNanosUnsafe(
    options.readerIdleTimeout !== undefined
      ? Duration.fromInputUnsafe(options.readerIdleTimeout)
      : DEFAULT_READER_IDLE_TIMEOUT,
  );
  const journalSizeLimitBytes = Math.max(
    0,
    Math.floor(options.journalSizeLimitBytes ?? DEFAULT_JOURNAL_SIZE_LIMIT_BYTES),
  );
  const truncateWalThresholdBytes = Math.max(
    0,
    Math.floor(options.truncateWalThresholdBytes ?? DEFAULT_TRUNCATE_WAL_THRESHOLD_BYTES),
  );
  const readerPragmas = resolveWorkerPragmas("reader", options.readerPragmas, platform);
  const writerPragmas = resolveWorkerPragmas("writer", options.writerPragmas, platform);

  interface IdleSlotTracker {
    dirtyForShrink: boolean;
    lastActivityNanos: bigint;
    timerActive: boolean;
    inUse: boolean;
    generation: number;
  }

  interface IdleSlot {
    readonly canScaleDown: boolean;
    readonly isOpen: () => boolean;
    readonly shrinkMemory: Effect.Effect<void>;
    readonly closeIdle: Effect.Effect<void>;
    readonly tryRunIdle: (action: Effect.Effect<void>) => Effect.Effect<boolean>;
    readonly tracker: IdleSlotTracker;
  }

  const makeIdleTracker = (): IdleSlotTracker => ({
    dirtyForShrink: false,
    lastActivityNanos: 0n,
    timerActive: false,
    inUse: false,
    generation: 0,
  });

  // Background maintenance fiber; omitting parent span avoids extending caller traces across idle windows.
  const runIdleMaintenance = Effect.fnUntraced(
    function* (slot: IdleSlot): Effect.fn.Return<void> {
      while (true) {
        const { tracker } = slot;
        const seenGeneration = tracker.generation;
        if (!slot.isOpen()) {
          if (tracker.generation === seenGeneration) {
            tracker.timerActive = false;
            return;
          }
          continue;
        }
        const wantShrink = tracker.dirtyForShrink && shrinkIdleNanos > 0n;
        const wantScaleDown = slot.canScaleDown && readerIdleNanos > 0n;
        if (!wantShrink && !wantScaleDown) {
          if (tracker.generation === seenGeneration) {
            tracker.timerActive = false;
            return;
          }
          continue;
        }
        const now = yield* Clock.monotonicTimeNanos;
        const elapsed = now - tracker.lastActivityNanos;

        if (wantScaleDown && elapsed >= readerIdleNanos) {
          if (tracker.inUse) {
            if (tracker.generation === seenGeneration) {
              tracker.timerActive = false;
              return;
            }
            continue;
          }
          const ran = yield* slot.tryRunIdle(
            Effect.suspend(() => {
              if (!slot.isOpen()) return Effect.void;
              const recheckNow = clientClock.monotonicTimeNanosUnsafe();
              if (recheckNow - tracker.lastActivityNanos < readerIdleNanos) return Effect.void;
              tracker.dirtyForShrink = false;
              return slot.closeIdle;
            }),
          );
          if (!ran) {
            if (tracker.generation === seenGeneration) {
              tracker.timerActive = false;
              return;
            }
            continue;
          }
          if (!slot.isOpen()) {
            if (tracker.generation === seenGeneration) {
              tracker.timerActive = false;
              return;
            }
          }
          continue;
        }

        if (wantShrink && elapsed >= shrinkIdleNanos) {
          if (tracker.inUse) {
            if (tracker.generation === seenGeneration) {
              tracker.timerActive = false;
              return;
            }
            continue;
          }
          const ran = yield* slot.tryRunIdle(
            Effect.suspend(() => {
              if (!slot.isOpen() || !tracker.dirtyForShrink) return Effect.void;
              const recheckNow = clientClock.monotonicTimeNanosUnsafe();
              if (recheckNow - tracker.lastActivityNanos < shrinkIdleNanos) return Effect.void;
              tracker.dirtyForShrink = false;
              return slot.shrinkMemory;
            }),
          );
          if (!ran) {
            if (tracker.generation === seenGeneration) {
              tracker.timerActive = false;
              return;
            }
          }
          continue;
        }

        const nextDelayNanos =
          wantShrink && wantScaleDown
            ? shrinkIdleNanos < readerIdleNanos
              ? shrinkIdleNanos - elapsed
              : readerIdleNanos - elapsed
            : wantShrink
              ? shrinkIdleNanos - elapsed
              : readerIdleNanos - elapsed;
        if (nextDelayNanos > 0n) {
          yield* Effect.sleep(Duration.nanos(nextDelayNanos));
        }
      }
    },
    (effect, slot) =>
      effect.pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            slot.tracker.timerActive = false;
          }),
        ),
        Effect.updateContext((_: Context.Context<never>) => clientContext),
      ),
  );

  const scheduleIdleMaintenance = (slot: IdleSlot): Effect.Effect<void> =>
    Effect.suspend(() => {
      const { tracker } = slot;
      if (tracker.timerActive || !slot.isOpen()) return Effect.void;
      const wantShrink = tracker.dirtyForShrink && shrinkIdleNanos > 0n;
      const wantScaleDown = slot.canScaleDown && readerIdleNanos > 0n;
      if (!wantShrink && !wantScaleDown) return Effect.void;
      tracker.timerActive = true;
      return Effect.forkIn(runIdleMaintenance(slot), clientScope, { startImmediately: true }).pipe(
        Effect.asVoid,
      );
    });

  const semaphore = yield* Semaphore.make(1);
  const writerWorker = options.writerWorker === true && isFileDatabase;
  let checkpointHandle: CheckpointWorkerHandle | undefined;
  const writerWorkerHandle = writerWorker
    ? yield* makeWorkerConnection({
        filename: options.filename,
        role: "writer",
        readOnly: options.readonly ?? false,
        pragmas: writerPragmas,
        onReply: () => checkpointHandle?.notifyWrite(),
      })
    : undefined;
  const inProcessWriter = writerWorkerHandle === undefined ? yield* makeConnection : undefined;
  const writerConnection: Effect.Effect<Connection, SqlError> =
    writerWorkerHandle !== undefined
      ? writerWorkerHandle.acquire
      : Effect.succeed(inProcessWriter!.connection);
  // Opening now fails the layer for a file that is not a database, not its first query.
  const opened = yield* writerConnection;
  // Started after the writer, so it stops first and the writer's close can checkpoint.
  if (writerWorker && options.readonly !== true) {
    checkpointHandle = yield* startCheckpointWorker({
      filename: options.filename,
      journalSizeLimitBytes,
      truncateWalThresholdBytes,
    });
    if (checkpointHandle !== undefined) {
      yield* opened.executeUnprepared(
        `PRAGMA wal_autocheckpoint = ${WRITER_BACKSTOP_FRAMES}`,
        [],
        undefined,
      );
    }
  }
  const writerIdleSlot: IdleSlot | undefined =
    writerWorkerHandle !== undefined
      ? {
          canScaleDown: false,
          isOpen: writerWorkerHandle.isOpen,
          shrinkMemory: writerWorkerHandle.shrinkMemory,
          closeIdle: Effect.void,
          tryRunIdle: (action) =>
            semaphore.withPermitsIfAvailable(1)(action).pipe(Effect.map(Option.isSome)),
          tracker: makeIdleTracker(),
        }
      : undefined;
  const readerPool = { unavailable: false };
  interface ReaderSlot {
    readonly index: number;
    readonly acquire: Effect.Effect<Connection | undefined>;
    readonly isOpen: () => boolean;
    readonly shrinkMemory: Effect.Effect<void>;
    readonly closeIdle: Effect.Effect<void>;
    readonly lock: Semaphore.Semaphore;
    claimed: boolean;
    readonly tracker: IdleSlotTracker;
    idleSlot?: IdleSlot;
  }

  const readers: Array<ReaderSlot> =
    options.readerWorker && isFileDatabase
      ? yield* Effect.forEach(Array.from({ length: READER_POOL_SIZE }), (_unused, index) =>
          Effect.map(
            Effect.all([
              makeReader(options.filename, readerPool, readerPragmas),
              Semaphore.make(1),
            ]),
            ([reader, lock]): ReaderSlot => ({
              index,
              acquire: reader.acquire,
              isOpen: reader.isOpen,
              shrinkMemory: reader.shrinkMemory,
              closeIdle: reader.closeIdle,
              lock,
              claimed: false,
              tracker: makeIdleTracker(),
            }),
          ),
        )
      : [];
  // One permit per slot, so a queued read waits for any reader, not one it picked while all were busy.
  const readerAdmission = yield* Semaphore.make(readers.length);

  const tryWithIdleReaderSlot = (
    slot: ReaderSlot,
    action: Effect.Effect<void>,
  ): Effect.Effect<boolean> =>
    Effect.uninterruptible(
      readerAdmission
        .withPermitsIfAvailable(1)(
          Effect.suspend(() => {
            if (slot.claimed) return Effect.succeed(false);
            slot.claimed = true;
            return slot.lock
              .withPermitsIfAvailable(1)(action)
              .pipe(
                Effect.map(Option.isSome),
                Effect.ensuring(
                  Effect.sync(() => {
                    slot.claimed = false;
                  }),
                ),
              );
          }),
        )
        .pipe(Effect.map(Option.getOrElse(() => false))),
    );

  for (const slot of readers) {
    slot.idleSlot = {
      canScaleDown: slot.index >= minWarmReaders,
      isOpen: slot.isOpen,
      shrinkMemory: slot.shrinkMemory,
      closeIdle: slot.closeIdle,
      tryRunIdle: (action) => tryWithIdleReaderSlot(slot, action),
      tracker: slot.tracker,
    };
  }

  interface Target {
    readonly name: Acquired["connection"];
    readonly lock: Semaphore.Semaphore;
    readonly connection: Connection;
    readonly idleSlot: IdleSlot | undefined;
  }
  const writer = Effect.map(writerConnection, (connection): Target => ({
    name: "writer",
    lock: semaphore,
    connection,
    idleSlot: writerIdleSlot,
  }));
  let activeWriter: ConnectionOwner | undefined;
  // Callers must run route uninterruptibly and pass `claimed` a finalizer that runs `release` once.
  // Waits use the caller's `restore`, not readOnly's, which may have been captured outside a mask.
  const route = (
    claimed: (release: Effect.Effect<void>) => Effect.Effect<void>,
    restore: typeof Effect.interruptible,
  ) =>
    Effect.withFiber((fiber): Effect.Effect<Target, SqlError> => {
      if (readers.length === 0 || readerPool.unavailable || !Context.get(fiber.context, ReadOnly)) {
        return writer;
      }
      const claim = Effect.andThen(
        restore(readerAdmission.take(1)),
        Effect.suspend(() => {
          // Holding a permit leaves a slot idle; the lowest wins, so idle slots never start a worker.
          const reader = readers.find((slot) => !slot.claimed)!;
          reader.claimed = true;
          const release = Effect.andThen(
            Effect.sync(() => {
              reader.claimed = false;
            }),
            readerAdmission.release(1),
          );
          return Effect.as(claimed(release), reader);
        }),
      );
      return Effect.flatMap(
        // A scheduler yield after taking the permit must not precede its release finalizer.
        Effect.provideService(claim, Scheduler.PreventSchedulerYield, true),
        (reader) =>
          Effect.flatMap(
            Effect.provideService(reader.acquire, ReadOnly, restore),
            (readerConnection) =>
              readerConnection === undefined
                ? writer
                : Effect.succeed<Target>({
                    name: "reader",
                    lock: reader.lock,
                    connection: readerConnection,
                    idleSlot: reader.idleSlot,
                  }),
          ),
      );
    });

  const markIdle = (slot: IdleSlot | undefined, clock: Clock.Clock) => {
    if (slot === undefined) return;
    slot.tracker.inUse = false;
    slot.tracker.dirtyForShrink = true;
    slot.tracker.lastActivityNanos = clock.monotonicTimeNanosUnsafe();
    slot.tracker.generation++;
  };

  const acquired = (
    target: { readonly name: Acquired["connection"] },
    clock: Clock.Clock,
    start: bigint,
  ): Acquired => ({
    connection: target.name,
    lockWaitMs: Number((clock.monotonicTimeNanosUnsafe() - start) / 1000n) / 1000,
  });

  const borrower: Borrower = (use) =>
    Effect.uninterruptibleMask((restore) => {
      let release: Effect.Effect<void> = Effect.void;
      const claimed = (next: Effect.Effect<void>) =>
        Effect.sync(() => {
          release = next;
        });
      // Started before routing, so lock wait includes waiting for reader admission.
      return Effect.withFiber((fiber) => {
        const start = fiber.getRef(Clock.Clock).monotonicTimeNanosUnsafe();
        return Effect.flatMap(route(claimed, restore), (target) =>
          restore(borrowTarget(target, use, start)),
        );
      }).pipe(Effect.ensuring(Effect.suspend(() => release)));
    });
  const borrowTarget = <A, E, R>(
    target: Target,
    use: (connection: Connection) => Effect.Effect<A, E, R>,
    start: bigint,
  ): Effect.Effect<A, E, R> =>
    Effect.withFiber((fiber) => {
      const clock = fiber.getRef(Clock.Clock);
      const ownerAtWaitStart = target.name === "writer" ? activeWriter : undefined;
      const owner = target.name === "writer" ? connectionOwner(fiber) : undefined;
      const useConnection = Effect.suspend(() => {
        if (target.idleSlot !== undefined) target.idleSlot.tracker.inUse = true;
        if (target.name === "writer") activeWriter = owner;
        if (
          fiber.getRef(References.TracerEnabled) &&
          fiber.getRef(Statement.SpanPropagationEnabled)
        ) {
          annotateAcquired(fiber, acquired(target, clock, start), ownerAtWaitStart);
        }
        return use(target.connection);
      });
      const useOwnedConnection = Effect.onExit(useConnection, () =>
        Effect.sync(() => {
          if (target.name === "writer" && activeWriter === owner) activeWriter = undefined;
          markIdle(target.idleSlot, clock);
        }),
      );
      return target.lock
        .withPermits(1)(useOwnedConnection)
        .pipe(
          Effect.ensuring(
            target.idleSlot !== undefined ? scheduleIdleMaintenance(target.idleSlot) : Effect.void,
          ),
        );
    });
  const claimedUntilScopeCloses = (release: Effect.Effect<void>) =>
    Effect.withFiber((fiber) =>
      Scope.addFinalizer(Context.getUnsafe(fiber.context, Scope.Scope), release),
    );
  // Started before routing, so lock wait includes waiting for reader admission.
  const transactionAcquirer = Effect.uninterruptibleMask((maskRestore) =>
    Effect.withFiber((fiber) => {
      const start = fiber.getRef(Clock.Clock).monotonicTimeNanosUnsafe();
      const pending = fiber.getRef(TransactionAcquire);
      const restore = pending?.restore ?? maskRestore;
      return Effect.flatMap(route(claimedUntilScopeCloses, restore), (target) => {
        const scope = Context.getUnsafe(fiber.context, Scope.Scope);
        const clock = fiber.getRef(Clock.Clock);
        const ownerAtWaitStart = target.name === "writer" ? activeWriter : undefined;
        const owner = target.name === "writer" ? connectionOwner(fiber) : undefined;
        const acquire = Effect.tap(restore(target.lock.take(1)), () => {
          if (target.idleSlot !== undefined) target.idleSlot.tracker.inUse = true;
          if (target.name === "writer") activeWriter = owner;
          if (pending !== undefined) {
            pending.acquired = acquired(target, clock, start);
            pending.ownerAtWaitStart = ownerAtWaitStart;
          }
          return Scope.addFinalizer(
            scope,
            Effect.sync(() => {
              if (target.name === "writer" && activeWriter === owner) activeWriter = undefined;
              markIdle(target.idleSlot, clock);
            }).pipe(
              Effect.andThen(target.lock.release(1)),
              Effect.andThen(
                target.idleSlot !== undefined
                  ? scheduleIdleMaintenance(target.idleSlot)
                  : Effect.void,
              ),
            ),
          );
        });
        return Effect.as(
          // A scheduler yield after taking the permit must not precede its release finalizer.
          Effect.provideService(acquire, Scheduler.PreventSchedulerYield, true),
          target.connection,
        );
      });
    }),
  );

  // Called inside MemoryPressureTrimmer and compaction hooks; keep untraced to avoid noisy sub-spans.
  const shrinkClientMemory = Effect.fnUntraced(
    function* (shrinkOptions?: ShrinkMemoryOptions): Effect.fn.Return<void> {
      const keepWarmReaders = shrinkOptions?.aggressive === true ? 0 : minWarmReaders;
      // 1. Writer: shrink cached pages without contending with active transactions.
      if (writerIdleSlot !== undefined) {
        yield* writerIdleSlot.tryRunIdle(
          Effect.suspend(() => {
            if (!writerIdleSlot.isOpen()) return Effect.void;
            writerIdleSlot.tracker.dirtyForShrink = false;
            return writerIdleSlot.shrinkMemory;
          }),
        );
      } else if (inProcessWriter !== undefined) {
        yield* semaphore.withPermitsIfAvailable(1)(inProcessWriter.shrinkMemory);
      }
      // 2. Readers: immediately retire excess idle readers; shrink remaining warm readers.
      yield* Effect.forEach(
        readers,
        (reader) => {
          const idleSlot = reader.idleSlot;
          if (idleSlot === undefined) return Effect.void;
          return idleSlot.tryRunIdle(
            Effect.suspend(() => {
              if (!idleSlot.isOpen()) return Effect.void;
              reader.tracker.dirtyForShrink = false;
              return reader.index >= keepWarmReaders ? idleSlot.closeIdle : idleSlot.shrinkMemory;
            }),
          );
        },
        { concurrency: "unbounded", discard: true },
      );
      // 3. Checkpoint worker: shrink cached pages as well.
      if (checkpointHandle !== undefined) {
        yield* checkpointHandle.shrinkMemory;
      }
    },
    (effect) => effect.pipe(Effect.ignore),
  );

  const client = yield* Client.make({
    driver: "node:sqlite",
    acquirer: transactionAcquirer,
    borrower,
    compiler,
    transactionAcquirer,
    // BEGIN IMMEDIATE avoids read-then-write SQLITE_BUSY_SNAPSHOT, which busy_timeout cannot resolve.
    beginTransaction: options.readonly === true ? "BEGIN" : "BEGIN IMMEDIATE",
    spanAttributes: [
      ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
      [ATTR_DB_SYSTEM_NAME, "sqlite"],
    ],
  });
  const withTransaction = client.withTransaction;
  const wrappedClient = Object.assign(client, {
    withTransaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.uninterruptibleMask((restore) => {
        // SqlClient masks setup; acquisition must preserve the caller's interruptibility.
        const pending: {
          acquired?: Acquired;
          ownerAtWaitStart: ConnectionOwner | undefined;
          restore: typeof Effect.interruptible | undefined;
        } = {
          ownerAtWaitStart: undefined,
          restore,
        };
        const body = Effect.withFiber<A, E, R>((fiber) => {
          annotateAcquired(fiber, pending.acquired, pending.ownerAtWaitStart);
          pending.restore = undefined;
          return effect;
        });
        return restore(
          withTransaction(body).pipe(Effect.provideService(TransactionAcquire, pending)),
        );
      }),
  });
  shrinkMemoryHandlers.set(wrappedClient, shrinkClientMemory);
  return wrappedClient;
});

export const layer = (config: SqliteClientConfig): Layer.Layer<Client.SqlClient, SqlError> =>
  Layer.effect(Client.SqlClient, make(config)).pipe(Layer.provide(Reactivity.layer));

// Node ships these methods ahead of the SQLite types used by this package.
type SnapshotDatabase = NodeSqlite.DatabaseSync & {
  serialize(): Uint8Array;
  deserialize(data: Uint8Array): void;
};
const supportsSnapshots = (db: NodeSqlite.DatabaseSync): db is SnapshotDatabase =>
  "serialize" in db &&
  typeof db.serialize === "function" &&
  "deserialize" in db &&
  typeof db.deserialize === "function";

/**
 * A private in-memory database for each scope. The first one keeps a copy of what `setup` made
 * and later ones start from it. `setup` runs on every connection, so it must be safe to repeat.
 */
export const layerMemory = <E, R>(setup: Layer.Layer<never, E, R>) => {
  let image: Uint8Array | undefined;
  return Layer.suspend(() => {
    let fresh: SnapshotDatabase | undefined;
    const open = make({ filename: ":memory:" }, (db) => {
      if (!supportsSnapshots(db)) return;
      if (image) db.deserialize(image);
      else fresh = db;
    });
    const client = Layer.effect(Client.SqlClient, open).pipe(Layer.provide(Reactivity.layer));
    // Pragmas belong to the connection, so a restored database needs `setup` too.
    return Layer.provideMerge(setup, client).pipe(
      Layer.tap(() =>
        Effect.sync(() => {
          if (fresh) image ??= fresh.serialize();
        }),
      ),
    );
  });
};
