// @effect-diagnostics nodeBuiltinImport:off - synthetic lease fixtures use temporary Node paths and SQLite files.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@stego-dev/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  makeWorkspaceLease,
  withWorkspaceLease,
  type WorkspaceLeaseController,
  type WorkspaceLeaseOwnerIdentity,
} from "./workspaceLease.ts";

interface LeaseFixture {
  readonly root: string;
  readonly workspace: string;
  readonly otherWorkspace: string;
  readonly ownerStartedAt: (pid: number) => string;
  readonly probeCalls: Array<WorkspaceLeaseOwnerIdentity>;
  readonly live: Map<number, boolean>;
  readonly probeFailures: Set<number>;
  readonly controller: (pid: number) => WorkspaceLeaseController;
  readonly cleanup: Effect.Effect<void>;
}

const makeFixture = (): LeaseFixture => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-workspace-lease-test-"));
  const workspace = NodePath.join(root, "workspace");
  const otherWorkspace = NodePath.join(root, "other-workspace");
  NodeFS.mkdirSync(workspace, { recursive: true });
  NodeFS.mkdirSync(otherWorkspace, { recursive: true });
  const databasePath = NodePath.join(root, "leases.sqlite");
  const controllers: Array<WorkspaceLeaseController> = [];
  const probeCalls: Array<WorkspaceLeaseOwnerIdentity> = [];
  const live = new Map<number, boolean>();
  const probeFailures = new Set<number>();
  const ownerStartedAt = (pid: number) =>
    `2026-01-01T00:00:${String(pid % 60).padStart(2, "0")}.000Z`;
  const controller = (pid: number) => {
    const made = makeWorkspaceLease({
      databasePath,
      ownerPid: pid,
      ownerProcessStartedAt: ownerStartedAt(pid),
      ownerMightBeLive: (owner) => {
        probeCalls.push(owner);
        return probeFailures.has(owner.pid)
          ? Promise.reject(new Error("process start time unavailable"))
          : Promise.resolve(live.get(owner.pid) ?? true);
      },
      sleep: Effect.sleep,
    });
    controllers.push(made);
    return made;
  };
  return {
    root,
    workspace,
    otherWorkspace,
    ownerStartedAt,
    probeCalls,
    live,
    probeFailures,
    controller,
    cleanup: Effect.forEach(controllers, (controller) => controller.close, {
      discard: true,
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }),
      ),
      Effect.ignore,
    ),
  };
};

const withFixture = <A, E>(
  use: (fixture: LeaseFixture) => Effect.Effect<A, E>,
): Effect.Effect<A, E> => {
  const fixture = makeFixture();
  return use(fixture).pipe(Effect.ensuring(fixture.cleanup));
};

const leaseRowCount = (databasePath: string) =>
  Effect.sync(() => {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    try {
      const row = db.prepare("SELECT COUNT(*) AS count FROM workspace_leases").get() as {
        count: number;
      };
      return row.count;
    } finally {
      db.close();
    }
  });

const withSqliteWriteLock = <A, E>(
  databasePath: string,
  use: (releaseLock: () => void) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const db = new NodeSqlite.DatabaseSync(databasePath);
      db.exec("BEGIN IMMEDIATE");
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        db.exec("COMMIT");
      };
      return { db, release };
    }),
    ({ release }) => use(release),
    ({ db, release }) =>
      Effect.sync(() => {
        release();
        db.close();
      }),
  );

it.effect("serializes leases for symlink aliases of one canonical workspace", () =>
  withFixture(({ root, workspace, controller }) =>
    Effect.gen(function* () {
      const alias = NodePath.join(root, "workspace-alias");
      NodeFS.symlinkSync(workspace, alias, "junction");
      const leases = controller(101);
      const firstEntered = Deferred.makeUnsafe<void>();
      const releaseFirst = Deferred.makeUnsafe<void>();
      const secondEntered = Deferred.makeUnsafe<void>();
      const first = yield* leases
        .withWorkspaceLease(
          workspace,
          Deferred.succeed(firstEntered, undefined).pipe(
            Effect.andThen(Deferred.await(releaseFirst)),
          ),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(firstEntered);
      const second = yield* leases
        .withWorkspaceLease(alias, Deferred.succeed(secondEntered, undefined))
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(Duration.seconds(1));
      assert.isFalse(yield* Deferred.isDone(secondEntered));

      yield* Deferred.succeed(releaseFirst, undefined);
      yield* TestClock.adjust(Duration.millis(500));
      yield* Deferred.await(secondEntered);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
    }),
  ),
);

it.effect("does not serialize unrelated workspaces", () =>
  withFixture(({ workspace, otherWorkspace, controller }) =>
    Effect.gen(function* () {
      const leases = controller(101);
      const releaseFirst = Deferred.makeUnsafe<void>();
      const firstEntered = Deferred.makeUnsafe<void>();
      const secondEntered = Deferred.makeUnsafe<void>();
      const first = yield* leases
        .withWorkspaceLease(
          workspace,
          Deferred.succeed(firstEntered, undefined).pipe(
            Effect.andThen(Deferred.await(releaseFirst)),
          ),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(firstEntered);
      const second = yield* leases
        .withWorkspaceLease(otherWorkspace, Deferred.succeed(secondEntered, undefined))
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(Duration.seconds(1));
      assert.isTrue(yield* Deferred.isDone(secondEntered));

      yield* Deferred.succeed(releaseFirst, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
    }),
  ),
);

it.effect("waits for a live owner in another server process", () =>
  withFixture(({ workspace, controller }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const contender = controller(202);
      const held = yield* owner.acquire(workspace);
      const entered = Deferred.makeUnsafe<void>();
      const waiting = yield* contender
        .withWorkspaceLease(workspace, Deferred.succeed(entered, undefined))
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(Duration.seconds(1));
      assert.isFalse(yield* Deferred.isDone(entered));

      yield* held.release;
      yield* TestClock.adjust(Duration.millis(500));
      yield* Deferred.await(entered);
      yield* Fiber.join(waiting);
    }),
  ),
);

it.effect("reclaims a lease only after the recorded process identity is disproven", () =>
  withFixture(({ workspace, controller, live, probeCalls, ownerStartedAt }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const contender = controller(202);
      yield* owner.acquire(workspace);
      live.set(101, false);
      probeCalls.length = 0;
      const entered = Deferred.makeUnsafe<void>();
      const reclaiming = yield* contender
        .withWorkspaceLease(workspace, Deferred.succeed(entered, undefined))
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(Duration.millis(500));
      yield* Deferred.await(entered);
      yield* Fiber.join(reclaiming);
      assert.deepEqual(probeCalls[0], {
        pid: 101,
        processStartedAt: ownerStartedAt(101),
      });
    }),
  ),
);

it.effect("releases the machine lease when an interrupted effect closes its scope", () =>
  withFixture(({ workspace, controller }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const contender = controller(202);
      const entered = Deferred.makeUnsafe<void>();
      const first = yield* owner
        .withWorkspaceLease(
          workspace,
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        )
        .pipe(Effect.forkChild);
      yield* Deferred.await(entered);

      yield* Fiber.interrupt(first);
      const acquired = Deferred.makeUnsafe<void>();
      const second = yield* contender
        .withWorkspaceLease(workspace, Deferred.succeed(acquired, undefined))
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(Duration.millis(500));
      yield* Deferred.await(acquired);
      yield* Fiber.join(second);
    }),
  ),
);

it.effect("keeps waiting when the recorded process identity cannot be verified", () =>
  withFixture(({ workspace, controller, probeFailures }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const contender = controller(202);
      yield* owner.acquire(workspace);
      probeFailures.add(101);
      const entered = Deferred.makeUnsafe<void>();
      const waiting = yield* contender
        .withWorkspaceLease(workspace, Deferred.succeed(entered, undefined))
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(Duration.seconds(1));

      assert.isFalse(yield* Deferred.isDone(entered));
      yield* Fiber.interrupt(waiting);
    }),
  ),
);

it.effect("fails closed when a lease path traverses a dangling link", () =>
  withFixture(({ root, controller }) =>
    Effect.gen(function* () {
      const link = NodePath.join(root, "dangling-link");
      NodeFS.symlinkSync(NodePath.join(root, "missing-target"), link, "junction");

      const exit = yield* Effect.exit(
        controller(101).withWorkspaceLease(NodePath.join(link, "workspace"), Effect.void),
      );

      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) {
        assert.include(String(Cause.squash(exit.cause)), "dangling link");
      }
      const sharedExit = yield* Effect.exit(
        withWorkspaceLease(NodePath.join(link, "workspace"), Effect.void),
      );
      assert.isTrue(Exit.isFailure(sharedExit));
    }),
  ),
);

it.effect("does not let a stale release remove a newer owner's record", () =>
  withFixture(({ root, workspace, controller, live }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const contender = controller(202);
      const stale = yield* owner.acquire(workspace);
      live.set(101, false);
      yield* contender.acquire(workspace);

      yield* stale.release;

      const pid = yield* Effect.sync(() => {
        const db = new NodeSqlite.DatabaseSync(NodePath.join(root, "leases.sqlite"), {
          readOnly: true,
        });
        try {
          const row = db.prepare("SELECT pid FROM workspace_leases").get() as { pid: number };
          return row.pid;
        } finally {
          db.close();
        }
      });
      assert.equal(pid, 202);
    }),
  ),
);

it.effect("cleans up an inserted token when acquisition is interrupted", () =>
  withFixture(({ root, workspace, controller }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const databasePath = NodePath.join(root, "leases.sqlite");
      const acquiring = yield* owner
        .acquire(workspace)
        .pipe(Effect.forkChild({ startImmediately: true }));

      assert.equal(yield* leaseRowCount(databasePath), 1);
      yield* Fiber.interrupt(acquiring);

      assert.equal(yield* leaseRowCount(databasePath), 0);
      const acquired = yield* owner.acquire(workspace);
      yield* acquired.release;
    }),
  ),
);

it.effect("retries release through a temporary sqlite write lock", () =>
  withFixture(({ root, workspace, controller }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const first = yield* owner.acquire(workspace);
      const databasePath = NodePath.join(root, "leases.sqlite");

      yield* withSqliteWriteLock(databasePath, (releaseLock) =>
        Effect.gen(function* () {
          const releasing = yield* first.release.pipe(Effect.forkChild({ startImmediately: true }));
          assert.isUndefined(releasing.pollUnsafe());

          yield* Effect.sync(releaseLock);
          yield* TestClock.adjust(Duration.millis(100));
          yield* Fiber.join(releasing);
          assert.equal(yield* leaseRowCount(databasePath), 0);
        }),
      );

      const second = yield* owner.acquire(workspace);
      yield* second.release;
    }),
  ),
);

it.effect("defers a persistently busy release and cleans it during reacquisition", () =>
  withFixture(({ root, workspace, controller }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const first = yield* owner.acquire(workspace);
      const databasePath = NodePath.join(root, "leases.sqlite");

      yield* withSqliteWriteLock(databasePath, (releaseLock) =>
        Effect.gen(function* () {
          const releasing = yield* first.release.pipe(Effect.forkChild({ startImmediately: true }));
          assert.isUndefined(releasing.pollUnsafe());

          yield* TestClock.adjust(Duration.seconds(2));
          yield* Fiber.join(releasing);
          assert.equal(yield* leaseRowCount(databasePath), 1);

          const acquiring = yield* owner
            .acquire(workspace)
            .pipe(Effect.forkChild({ startImmediately: true }));
          assert.isUndefined(acquiring.pollUnsafe());

          yield* Effect.sync(releaseLock);
          yield* TestClock.adjust(Duration.millis(500));
          const second = yield* Fiber.join(acquiring);
          yield* second.release;
        }),
      );
    }),
  ),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "refuses a lease database replaced underneath an open owner",
  () =>
    withFixture(({ root, workspace, controller }) =>
      Effect.gen(function* () {
        const owner = controller(101);
        yield* owner.acquire(workspace);
        const databasePath = NodePath.join(root, "leases.sqlite");
        NodeFS.renameSync(databasePath, `${databasePath}.replaced`);
        NodeFS.writeFileSync(databasePath, "");

        const exit = yield* Effect.exit(owner.withWorkspaceLease(workspace, Effect.void));

        assert.isTrue(Exit.isFailure(exit));
        if (Exit.isFailure(exit)) {
          assert.include(String(Cause.squash(exit.cause)), "deleted or replaced");
        }
      }),
    ),
);

it.effect("fails closed and preserves an unreadable ownership record", () =>
  withFixture(({ root, workspace, controller }) =>
    Effect.gen(function* () {
      const owner = controller(101);
      const contender = controller(202);
      yield* owner.acquire(workspace);
      yield* owner.close;
      const databasePath = NodePath.join(root, "leases.sqlite");
      yield* Effect.sync(() => {
        const db = new NodeSqlite.DatabaseSync(databasePath);
        try {
          db.prepare("UPDATE workspace_leases SET pid = ?").run("not-a-pid");
        } finally {
          db.close();
        }
      });

      const exit = yield* Effect.exit(contender.withWorkspaceLease(workspace, Effect.void));

      assert.isTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) {
        assert.include(String(Cause.squash(exit.cause)), "Cannot trust the workspace lease record");
      }
      const count = yield* Effect.sync(() => {
        const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
        try {
          const row = db.prepare("SELECT COUNT(*) AS count FROM workspace_leases").get() as {
            count: number;
          };
          return row.count;
        } finally {
          db.close();
        }
      });
      assert.equal(count, 1);
    }),
  ),
);
