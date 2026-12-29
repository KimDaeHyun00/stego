// @effect-diagnostics nodeBuiltinImport:off - Workspace lease ownership is a machine-local SQLite/process boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  legacyOwnerStartedBeforeRecord,
  legacyOwnerStartTimeCommand,
} from "../legacyServerOwner.ts";
import { isProcessAlive } from "../serverRuntimeState.ts";

class WorkspaceLeaseConflictError extends Schema.TaggedError<WorkspaceLeaseConflictError>()(
  "WorkspaceLeaseConflictError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

// oxlint-disable-next-line stego/no-global-process-runtime -- Lease identity probes must match the real host kernel, not a provider test platform.
const hostPlatform = process.platform;

const sha256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

const errorCode = (cause: unknown) =>
  cause instanceof Error && "code" in cause && typeof cause.code === "string"
    ? cause.code
    : undefined;

const canonicalizeWorkspaceLeasePath = (target: string) => {
  const resolved = NodePath.resolve(target);
  const missing: Array<string> = [];
  let current = resolved;
  for (;;) {
    try {
      const real = NodeFS.realpathSync.native(current);
      const canonical = missing.length === 0 ? real : NodePath.join(real, ...missing);
      return hostPlatform === "win32" ? canonical.toLowerCase() : canonical;
    } catch (cause) {
      const code = errorCode(cause);
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw new WorkspaceLeaseConflictError({
          message: `Cannot canonicalize workspace lease path ${target}.`,
          cause,
        });
      }
      const stat = NodeFS.lstatSync(current, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) {
        throw new WorkspaceLeaseConflictError({
          message: `Cannot canonicalize workspace lease path ${target} because ${current} is a dangling link.`,
        });
      }
      const parent = NodePath.dirname(current);
      if (parent === current) {
        return hostPlatform === "win32" ? resolved.toLowerCase() : resolved;
      }
      missing.unshift(NodePath.basename(current));
      current = parent;
    }
  }
};

export interface WorkspaceLeaseOwnerIdentity {
  readonly pid: number;
  readonly processStartedAt: string;
}

export interface WorkspaceLeaseHost {
  readonly databasePath: string;
  readonly ownerPid: number;
  readonly ownerProcessStartedAt: string;
  /** False only when the recorded process is definitely dead or its PID was reused. */
  readonly ownerMightBeLive: (owner: WorkspaceLeaseOwnerIdentity) => Promise<boolean>;
  /** Waits for another process. */
  readonly sleep: (delay: Duration.Duration) => Effect.Effect<void>;
}

const processIsZombie = (pid: number) => {
  if (hostPlatform !== "linux") return false;
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    const closeParen = stat.lastIndexOf(")");
    const state = stat.slice(closeParen + 2).split(" ", 1)[0];
    return state === "Z" || state === "X" || state === "x";
  } catch {
    return false;
  }
};

const processStartOutput = (pid: number): Promise<string | undefined> => {
  const command = legacyOwnerStartTimeCommand(pid, hostPlatform, process.env);
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      command.command,
      [...command.args],
      {
        encoding: "utf8",
        env: { ...process.env, ...command.env },
        maxBuffer: 16_384,
        timeout: 2_000,
        windowsHide: true,
      },
      (error, stdout) => {
        resolve(error === null ? stdout : undefined);
      },
    );
  });
};

const makeOwnerMightBeLive = () => {
  let identityMatch: { readonly key: string; readonly until: number } | undefined;
  const identityMismatches = new Set<string>();
  return async (owner: WorkspaceLeaseOwnerIdentity): Promise<boolean> => {
    if (!isProcessAlive(owner.pid) || processIsZombie(owner.pid)) return false;
    const recordedAt = Date.parse(owner.processStartedAt);
    if (!Number.isFinite(recordedAt)) return true;
    const cacheKey = `${owner.pid}\0${owner.processStartedAt}`;
    if (identityMismatches.has(cacheKey)) return false;
    if (identityMatch?.key === cacheKey && identityMatch.until > performance.now()) return true;
    const output = await processStartOutput(owner.pid);
    if (!isProcessAlive(owner.pid) || processIsZombie(owner.pid)) return false;
    if (output === undefined) return true;
    const matches = legacyOwnerStartedBeforeRecord(output, recordedAt, hostPlatform);
    if (matches) identityMatch = { key: cacheKey, until: performance.now() + 5_000 };
    else identityMismatches.add(cacheKey);
    return matches;
  };
};

const leaseOwnerScope = () => {
  if (typeof process.getuid === "function") return `uid:${process.getuid()}`;
  return `user:${NodeOS.userInfo().username}`;
};

const defaultWorkspaceLeaseDatabasePath = () =>
  NodePath.join(
    NodeOS.tmpdir(),
    `stego-workspace-leases-${sha256(`${hostPlatform}:${leaseOwnerScope()}`).slice(0, 16)}`,
    "workspace-leases.sqlite",
  );

const makeWorkspaceLeaseHost = (
  databasePath = defaultWorkspaceLeaseDatabasePath(),
): WorkspaceLeaseHost => ({
  databasePath,
  ownerPid: process.pid,
  ownerProcessStartedAt: DateTime.formatIso(DateTime.makeUnsafe(performance.timeOrigin)),
  ownerMightBeLive: makeOwnerMightBeLive(),
  // Every server and test run on this machine shares the database, and those move on in real time.
  // On a test clock that nobody advances, a busy database would hang the test and its cleanup.
  sleep: (delay) =>
    Effect.provideService(Effect.sleep(delay), Clock.Clock, Clock.Clock.defaultValue()),
});

const decodeStoredWorkspaceLeaseRow = Schema.decodeUnknownSync(
  Schema.Struct({
    lease_key: Schema.String,
    owner_token: Schema.String,
    pid: Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))),
    process_started_at: Schema.String,
    acquired_at: Schema.String,
  }),
);
type StoredWorkspaceLease = ReturnType<typeof decodeStoredWorkspaceLeaseRow>;

const decodeStoredLease = (row: unknown, leaseKey: string, databasePath: string) => {
  try {
    const decoded = decodeStoredWorkspaceLeaseRow(row);
    if (decoded.lease_key !== leaseKey) throw new Error("lease key mismatch");
    return decoded;
  } catch (cause) {
    throw new WorkspaceLeaseConflictError({
      message: `Cannot trust the workspace lease record in ${databasePath}; leaving it in place.`,
      cause,
    });
  }
};

const isSqliteBusy = (cause: unknown) =>
  cause instanceof Error &&
  (("errcode" in cause && cause.errcode === 5) ||
    ("code" in cause && cause.code === "SQLITE_BUSY"));

interface LeaseDatabaseHandle {
  readonly db: NodeSqlite.DatabaseSync;
  readonly identity: {
    readonly dev: bigint;
    readonly ino: bigint;
  };
}

type TransactionResult<A> =
  | { readonly type: "completed"; readonly value: A }
  | { readonly type: "busy" };

type LeaseDeleteResult =
  | { readonly type: "deleted" }
  | { readonly type: "missing" }
  | { readonly type: "busy" };

const releaseRetryDelays: ReadonlyArray<Duration.Duration> = [
  Duration.millis(50),
  Duration.millis(100),
  Duration.millis(200),
  Duration.millis(400),
];

type AcquisitionResult =
  | { readonly type: "acquired"; readonly ownerToken: string }
  | { readonly type: "retry" };

type VacancyInspection =
  | { readonly type: "held" }
  | { readonly type: "retry" }
  | {
      readonly type: "vacant";
      readonly snapshot: StoredWorkspaceLease | undefined;
      readonly acquiredAt: string;
    };

export interface AcquiredWorkspaceLease {
  readonly ownerToken: string;
  readonly release: Effect.Effect<void>;
}

export interface WorkspaceLeaseController {
  readonly acquire: (cwd: string) => Effect.Effect<AcquiredWorkspaceLease>;
  readonly withWorkspaceLease: <A, E, R>(
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly close: Effect.Effect<void>;
}

export const makeWorkspaceLease = (host: WorkspaceLeaseHost): WorkspaceLeaseController => {
  let databaseHandle: LeaseDatabaseHandle | undefined;
  const deferredReleases = new Map<string, Set<string>>();

  const openDatabase = (): LeaseDatabaseHandle => {
    NodeFS.mkdirSync(NodePath.dirname(host.databasePath), { recursive: true, mode: 0o700 });
    NodeFS.closeSync(NodeFS.openSync(host.databasePath, "a", 0o600));
    const before = NodeFS.statSync(host.databasePath, { bigint: true });
    const db = new NodeSqlite.DatabaseSync(host.databasePath, { timeout: 100 });
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS workspace_leases (
          lease_key TEXT PRIMARY KEY,
          owner_token TEXT NOT NULL,
          pid INTEGER NOT NULL,
          process_started_at TEXT NOT NULL,
          acquired_at TEXT NOT NULL
        ) WITHOUT ROWID
      `);
      const identity = NodeFS.statSync(host.databasePath, { bigint: true });
      if (before.dev !== identity.dev || before.ino !== identity.ino) {
        throw new WorkspaceLeaseConflictError({
          message: `Workspace lease database ${host.databasePath} was replaced while it opened; refusing to share the workspace.`,
        });
      }
      return { db, identity };
    } catch (cause) {
      db.close();
      throw cause;
    }
  };

  const database = () => {
    if (databaseHandle === undefined) {
      databaseHandle = openDatabase();
      return databaseHandle.db;
    }
    const current = NodeFS.statSync(host.databasePath, {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (
      current === undefined ||
      current.dev !== databaseHandle.identity.dev ||
      current.ino !== databaseHandle.identity.ino
    ) {
      throw new WorkspaceLeaseConflictError({
        message: `Workspace lease database ${host.databasePath} was deleted or replaced; refusing to share the workspace.`,
      });
    }
    return databaseHandle.db;
  };

  const readLease = (db: NodeSqlite.DatabaseSync, leaseKey: string) => {
    const row = db
      .prepare(
        `SELECT lease_key, owner_token, pid, process_started_at, acquired_at
         FROM workspace_leases WHERE lease_key = ?`,
      )
      .get(leaseKey);
    return row === undefined ? undefined : decodeStoredLease(row, leaseKey, host.databasePath);
  };

  const transact = <A>(
    db: NodeSqlite.DatabaseSync,
    run: (db: NodeSqlite.DatabaseSync) => A,
  ): TransactionResult<A> => {
    try {
      db.exec("BEGIN IMMEDIATE");
    } catch (cause) {
      if (isSqliteBusy(cause)) return { type: "busy" };
      throw cause;
    }
    try {
      const value = run(db);
      db.exec("COMMIT");
      return { type: "completed", value };
    } catch (cause) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // The original error decides whether this lease can be trusted.
      }
      if (isSqliteBusy(cause)) return { type: "busy" };
      throw cause;
    }
  };

  const sameLease = (a: StoredWorkspaceLease, b: StoredWorkspaceLease) =>
    a.lease_key === b.lease_key &&
    a.owner_token === b.owner_token &&
    a.pid === b.pid &&
    a.process_started_at === b.process_started_at &&
    a.acquired_at === b.acquired_at;

  const dbDeleteLease = (db: NodeSqlite.DatabaseSync, leaseKey: string, ownerToken: string) => {
    const result = db
      .prepare("DELETE FROM workspace_leases WHERE lease_key = ? AND owner_token = ?")
      .run(leaseKey, ownerToken);
    return Number(result.changes) > 0;
  };

  const deleteLease = (leaseKey: string, ownerToken: string): LeaseDeleteResult => {
    try {
      const result = transact(database(), (db) => dbDeleteLease(db, leaseKey, ownerToken));
      if (result.type === "busy") return { type: "busy" };
      return result.value ? { type: "deleted" } : { type: "missing" };
    } catch (cause) {
      if (isSqliteBusy(cause)) return { type: "busy" };
      throw cause;
    }
  };

  const rememberDeferredRelease = (leaseKey: string, ownerToken: string) => {
    const tokens = deferredReleases.get(leaseKey) ?? new Set<string>();
    tokens.add(ownerToken);
    deferredReleases.set(leaseKey, tokens);
  };

  const forgetDeferredRelease = (leaseKey: string, ownerToken: string) => {
    const tokens = deferredReleases.get(leaseKey);
    if (tokens === undefined) return;
    tokens.delete(ownerToken);
    if (tokens.size === 0) deferredReleases.delete(leaseKey);
  };

  const cleanupDeferredReleases = (leaseKey: string): Effect.Effect<void> =>
    Effect.sync(() => {
      const tokens = deferredReleases.get(leaseKey);
      if (tokens === undefined) return;
      for (const ownerToken of Array.from(tokens)) {
        if (deleteLease(leaseKey, ownerToken).type !== "busy") {
          forgetDeferredRelease(leaseKey, ownerToken);
        }
      }
    });

  const inspectVacancy = Effect.fnUntraced(function* (leaseKey: string) {
    const snapshot = yield* Effect.sync(() => {
      try {
        const row = readLease(database(), leaseKey);
        return { type: "read", row } as const;
      } catch (cause) {
        if (isSqliteBusy(cause)) return { type: "busy" } as const;
        throw cause;
      }
    });
    if (snapshot.type === "busy") return { type: "retry" } as const;

    const staleSnapshot = snapshot.row;
    if (staleSnapshot !== undefined) {
      const mightBeLive = yield* Effect.promise(() =>
        host
          .ownerMightBeLive({
            pid: staleSnapshot.pid,
            processStartedAt: staleSnapshot.process_started_at,
          })
          .catch(() => true),
      );
      if (mightBeLive) return { type: "held" } as const;
    }
    const acquiredAt = DateTime.formatIso(yield* DateTime.now);
    return { type: "vacant", snapshot: staleSnapshot, acquiredAt } as const;
  });

  const commitVacancy = (
    leaseKey: string,
    ownerToken: string,
    inspection: Extract<VacancyInspection, { readonly type: "vacant" }>,
    markAcquired: () => void,
  ): Effect.Effect<AcquisitionResult> =>
    Effect.sync(() => {
      try {
        const result = transact(database(), (db) => {
          const current = readLease(db, leaseKey);
          const sameVacancy =
            inspection.snapshot === undefined
              ? current === undefined
              : current !== undefined && sameLease(current, inspection.snapshot);
          if (!sameVacancy) return { type: "retry" } as const;
          if (current !== undefined) {
            dbDeleteLease(db, leaseKey, current.owner_token);
          }
          db.prepare(
            `INSERT INTO workspace_leases
                 (lease_key, owner_token, pid, process_started_at, acquired_at)
                 VALUES (?, ?, ?, ?, ?)`,
          ).run(
            leaseKey,
            ownerToken,
            host.ownerPid,
            host.ownerProcessStartedAt,
            inspection.acquiredAt,
          );
          return { type: "acquired", ownerToken } as const;
        });
        if (result.type === "busy") return { type: "retry" };
        if (result.value.type === "acquired") markAcquired();
        return result.value;
      } catch (cause) {
        if (isSqliteBusy(cause)) return { type: "retry" };
        throw cause;
      }
    });

  const releaseLease = (leaseKey: string, ownerToken: string): Effect.Effect<void> => {
    const attempt = (delays: ReadonlyArray<Duration.Duration>): Effect.Effect<void> =>
      Effect.suspend(() => {
        let result: LeaseDeleteResult;
        try {
          result = deleteLease(leaseKey, ownerToken);
        } catch (cause) {
          return Effect.logWarning(
            "Could not release a workspace lease; preserving its ownership record",
            {
              leaseKey,
              cause,
            },
          );
        }
        if (result.type !== "busy") {
          forgetDeferredRelease(leaseKey, ownerToken);
          if (result.type === "missing") {
            return Effect.logWarning(
              "Workspace lease ownership changed before release; preserving the foreign record",
              {
                leaseKey,
              },
            );
          }
          return Effect.void;
        }
        const delay = delays[0];
        if (delay !== undefined) {
          return host.sleep(delay).pipe(Effect.andThen(attempt(delays.slice(1))));
        }
        rememberDeferredRelease(leaseKey, ownerToken);
        return Effect.logWarning(
          "Could not release a workspace lease because the lease database stayed busy; deferred cleanup until reacquisition",
          {
            leaseKey,
          },
        );
      });
    return Effect.uninterruptible(attempt(releaseRetryDelays));
  };

  const acquire = (cwd: string): Effect.Effect<AcquiredWorkspaceLease> =>
    Effect.suspend(() => {
      const canonical = canonicalizeWorkspaceLeasePath(cwd);
      const leaseKey = sha256(canonical);
      const ownerToken = NodeCrypto.randomUUID();
      let tokenInserted = false;
      const loop = (): Effect.Effect<AcquiredWorkspaceLease> =>
        cleanupDeferredReleases(leaseKey).pipe(
          Effect.andThen(inspectVacancy(leaseKey)),
          Effect.flatMap((inspection) => {
            if (inspection.type !== "vacant") {
              return host.sleep(Duration.millis(250)).pipe(Effect.andThen(loop()));
            }
            return commitVacancy(leaseKey, ownerToken, inspection, () => {
              tokenInserted = true;
            }).pipe(
              Effect.flatMap((result) => {
                if (result.type !== "acquired") return loop();
                return Effect.succeed({
                  ownerToken: result.ownerToken,
                  release: releaseLease(leaseKey, result.ownerToken),
                });
              }),
            );
          }),
        );
      return loop().pipe(
        Effect.tap(() => Effect.yieldNow),
        Effect.onInterrupt(() =>
          tokenInserted ? releaseLease(leaseKey, ownerToken) : Effect.void,
        ),
      );
    });

  return {
    acquire,
    withWorkspaceLease: (cwd, effect) =>
      Effect.scoped(
        Effect.acquireRelease(acquire(cwd), (lease) => lease.release, {
          interruptible: true,
        }).pipe(Effect.andThen(effect)),
      ),
    close: Effect.sync(() => {
      if (databaseHandle === undefined) return;
      databaseHandle.db.close();
      databaseHandle = undefined;
    }),
  };
};

const persistentLease = makeWorkspaceLease(makeWorkspaceLeaseHost());

const leases = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();

export const withWorkspaceLease = <A, E, R>(
  cwd: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const canonical = canonicalizeWorkspaceLeasePath(cwd);
    const lease = leases.get(canonical) ?? { semaphore: Semaphore.makeUnsafe(1), users: 0 };
    leases.set(canonical, lease);
    lease.users++;
    return lease.semaphore.withPermit(persistentLease.withWorkspaceLease(canonical, effect)).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          lease.users--;
          if (lease.users === 0) leases.delete(canonical);
        }),
      ),
    );
  });

// A restore rewrites files under its directory, so it must exclude provider
// startup in any overlapping workspace: symlink aliases, parents, and children.
// Kept apart from withWorkspaceLease because that lease is non-reentrant and
// restores call Git work that leases the project root.
interface Reservation {
  readonly cwd: string;
  readonly kind: "restore" | "turn-start";
}

const reservations = new Set<Reservation>();
let reservationReleased = Deferred.makeUnsafe<void>();

// path.relative folds win32 drive-letter case and treats a POSIX backslash as
// part of a name, unlike a raw prefix check.
const contains = (path: Path.Path, parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
  );
};

const conflicts = (path: Path.Path, a: Reservation, b: Reservation) =>
  (a.kind === "restore" || b.kind === "restore") &&
  (contains(path, a.cwd, b.cwd) || contains(path, b.cwd, a.cwd));

const reserve = (path: Path.Path, reservation: Reservation): Effect.Effect<void> =>
  Effect.suspend(() => {
    for (const held of reservations) {
      if (conflicts(path, held, reservation)) {
        return Deferred.await(reservationReleased).pipe(Effect.andThen(reserve(path, reservation)));
      }
    }
    reservations.add(reservation);
    return Effect.void;
  });

const release = (reservation: Reservation) =>
  Effect.sync(() => {
    if (!reservations.delete(reservation)) return;
    const released = reservationReleased;
    reservationReleased = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(released, Effect.void);
  });

// A worktree removed by storage cleanup is recreated inside the reserved
// section, so resolve its nearest existing ancestor: a symlink alias above it
// must still canonicalize the same on both sides. Walks at most the path depth.
const canonicalize = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  target: string,
): Effect.Effect<string> =>
  fileSystem.realPath(target).pipe(
    Effect.catchReason("PlatformError", "NotFound", () => {
      const parent = path.dirname(target);
      return parent === target
        ? Effect.succeed(target)
        : canonicalize(fileSystem, path, parent).pipe(
            Effect.map((resolved) => path.join(resolved, path.basename(target))),
          );
    }),
    Effect.orDie,
  );

const withReservation =
  (kind: Reservation["kind"]) =>
  <A, E, R>(
    fileSystem: FileSystem.FileSystem,
    path: Path.Path,
    cwd: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    canonicalize(fileSystem, path, cwd).pipe(
      Effect.flatMap((canonical) => {
        const reservation: Reservation = { cwd: canonical, kind };
        return reserve(path, reservation).pipe(
          Effect.andThen(effect),
          Effect.ensuring(release(reservation)),
        );
      }),
    );

/** Exclusive over every overlapping workspace while checkpoint files are restored. */
export const withCheckpointRestoreReservation = withReservation("restore");

/** Waits out overlapping restores; turn startups never wait on each other. */
export const withTurnStartReservation = withReservation("turn-start");
