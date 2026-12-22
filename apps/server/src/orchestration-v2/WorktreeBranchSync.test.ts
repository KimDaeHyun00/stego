import { assert, it } from "@effect/vitest";
import {
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ServerCommand,
} from "@stego-dev/contracts";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as VcsStatusBroadcaster from "../vcs/VcsStatusBroadcaster.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as WorktreeBranchSync from "./WorktreeBranchSync.ts";

it.effect.each([true])(
  "reconciles shared worktree branches without changing root checkouts or detached HEADs, conflict=%s",
  (conflict) => {
    const reconciled = Deferred.makeUnsafe<void>();
    const commands: OrchestrationV2ServerCommand[] = [];
    const thread = (id: string, branch: string, worktreePath: string | null) =>
      ({ id: ThreadId.make(id), branch, worktreePath }) as OrchestrationV2ThreadShell;
    const snapshot = {
      schemaVersion: 2,
      snapshotSequence: 0,
      threads: [
        thread("generated", "stego/unify-converter-branches", "/worktree"),
        thread("shared", "stego/bfc349ae", "/link/worktree"),
        thread("current", "union", "/worktree"),
        thread("root", "main", null),
        thread("other", "feature", "/other"),
      ],
      archivedThreads: [thread("archived", "stego/bfc349ae", "/worktree")],
    };
    return Effect.gen(function* () {
      yield* Layer.build(WorktreeBranchSync.layer);
      yield* Deferred.await(reconciled);
      assert.deepEqual(
        commands.map((command) => {
          assert.equal(command.type, "thread.metadata.update");
          if (command.type !== "thread.metadata.update") throw new Error("Unexpected command");
          return [
            command.threadId,
            command.branch,
            command.expectedBranch,
            command.expectedWorktreePath,
          ];
        }),
        [
          ["generated", "union", "stego/unify-converter-branches", "/worktree"],
          ["shared", "union", "stego/bfc349ae", "/link/worktree"],
          ["archived", "union", "stego/bfc349ae", "/worktree"],
        ],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            realPath: (path) => Effect.succeed(path === "/link/worktree" ? "/worktree" : path),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadWorktreePaths: () =>
              Effect.succeed(
                [...snapshot.threads, ...snapshot.archivedThreads].flatMap((thread) =>
                  thread.worktreePath === null
                    ? []
                    : [{ threadId: thread.id, worktreePath: thread.worktreePath }],
                ),
              ),
          }),
          Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
            streamBranchChanges: Stream.fromIterable([null, "stego/bfc349ae", "union"]).pipe(
              Stream.map((refName) => ({
                cwd: "/worktree",
                refName,
              })),
              Stream.ensuring(Deferred.succeed(reconciled, undefined)),
            ),
          }),
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            currentBranch: () => Effect.succeed("union"),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getShellSnapshot: () => Effect.succeed(snapshot),
            dispatch: (command) =>
              Effect.gen(function* () {
                commands.push(command);
                if (
                  command.type === "thread.metadata.update" &&
                  command.threadId === ThreadId.make("generated") &&
                  conflict
                ) {
                  return yield* new Orchestrator.OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause: "Thread moved before branch metadata could be applied.",
                  });
                }
                return { sequence: commands.length, storedEvents: [] };
              }),
          }),
        ),
      ),
    );
  },
);

const missingPathError = (path: string) =>
  PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method: "realPath",
    pathOrDescriptor: path,
    cause: Object.assign(new Error(`ENOENT: no such file or directory, realpath '${path}'`), {
      code: "ENOENT",
    }),
  });

it.effect(
  "caches deleted worktree paths via negative TTL to skip repeated fs.realPath calls",
  () => {
    const realPathCalls = new Map<string, number>();
    const commands: OrchestrationV2ServerCommand[] = [];
    const thread = (id: string, branch: string, worktreePath: string) =>
      ({ id: ThreadId.make(id), branch, worktreePath }) as OrchestrationV2ThreadShell;
    const snapshot = {
      schemaVersion: 2,
      snapshotSequence: 0,
      threads: [
        thread("live", "old-branch", "/link/worktree"),
        thread("deleted-a", "old-branch", "/deleted/wt-a"),
        thread("deleted-b", "old-branch", "/deleted/wt-b"),
      ],
      archivedThreads: [],
    };

    return Effect.gen(function* () {
      const reconcile = yield* WorktreeBranchSync.makeReconcile;
      for (let i = 0; i < 50; i += 1) {
        yield* reconcile({ cwd: "/worktree", refName: "union" });
      }
      assert.strictEqual(realPathCalls.get("/deleted/wt-a"), 1);
      assert.strictEqual(realPathCalls.get("/deleted/wt-b"), 1);
      assert.strictEqual(realPathCalls.get("/link/worktree"), 50);
      assert.strictEqual(commands.length, 50);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            realPath: (targetPath) =>
              Effect.suspend(() => {
                realPathCalls.set(targetPath, (realPathCalls.get(targetPath) ?? 0) + 1);
                if (targetPath.startsWith("/deleted/")) {
                  return Effect.fail(missingPathError(targetPath));
                }
                return Effect.succeed(targetPath === "/link/worktree" ? "/worktree" : targetPath);
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadWorktreePaths: () =>
              Effect.succeed(
                snapshot.threads.map((item) => ({
                  threadId: item.id,
                  worktreePath: item.worktreePath!,
                })),
              ),
          }),
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            currentBranch: () => Effect.succeed("union"),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getShellSnapshot: () => Effect.succeed(snapshot),
            dispatch: (command) =>
              Effect.sync(() => {
                commands.push(command);
                return { sequence: commands.length, storedEvents: [] };
              }),
          }),
        ),
      ),
    );
  },
);

it.effect("rechecks deleted worktree paths after TTL expiry and bounds negative cache size", () => {
  const realPathCalls = new Map<string, number>();
  const commands: OrchestrationV2ServerCommand[] = [];
  let restoredExists = false;
  const thread = (id: string, branch: string, worktreePath: string) =>
    ({ id: ThreadId.make(id), branch, worktreePath }) as OrchestrationV2ThreadShell;
  let projectionEntries = [{ threadId: ThreadId.make("restored"), worktreePath: "/link/restored" }];
  const snapshot = {
    schemaVersion: 2,
    snapshotSequence: 0,
    threads: [thread("restored", "old-branch", "/link/restored")],
    archivedThreads: [],
  };

  return Effect.gen(function* () {
    const reconcile = yield* WorktreeBranchSync.makeReconcile;

    // 1. Deleted path is cached; recreating before TTL expiry stays cached until TTL passes.
    yield* reconcile({ cwd: "/worktree", refName: "union" });
    assert.strictEqual(realPathCalls.get("/link/restored"), 1);
    assert.strictEqual(commands.length, 0);

    restoredExists = true;
    yield* reconcile({ cwd: "/worktree", refName: "union" });
    assert.strictEqual(realPathCalls.get("/link/restored"), 1);
    assert.strictEqual(commands.length, 0);

    yield* TestClock.adjust("15 seconds");
    yield* reconcile({ cwd: "/worktree", refName: "union" });
    assert.strictEqual(realPathCalls.get("/link/restored"), 2);
    assert.strictEqual(commands.length, 1);

    // 2. Exceeding 1,024 missing paths evicts the oldest entry while keeping the newest cached.
    projectionEntries = Array.from({ length: 1_030 }, (_, index) => ({
      threadId: ThreadId.make(`deleted-${index}`),
      worktreePath: `/deleted/bounded-${index}`,
    }));
    yield* reconcile({ cwd: "/worktree", refName: "union" });
    projectionEntries = [
      { threadId: ThreadId.make("deleted-0"), worktreePath: "/deleted/bounded-0" },
      { threadId: ThreadId.make("deleted-1029"), worktreePath: "/deleted/bounded-1029" },
    ];
    yield* reconcile({ cwd: "/worktree", refName: "union" });
    assert.strictEqual(realPathCalls.get("/deleted/bounded-0"), 2);
    assert.strictEqual(realPathCalls.get("/deleted/bounded-1029"), 1);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          realPath: (targetPath) =>
            Effect.suspend(() => {
              realPathCalls.set(targetPath, (realPathCalls.get(targetPath) ?? 0) + 1);
              if (targetPath === "/link/restored" && restoredExists) {
                return Effect.succeed("/worktree");
              }
              return Effect.fail(missingPathError(targetPath));
            }),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadWorktreePaths: () => Effect.succeed(projectionEntries),
        }),
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          currentBranch: () => Effect.succeed("union"),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getShellSnapshot: () => Effect.succeed(snapshot),
          dispatch: (command) =>
            Effect.sync(() => {
              commands.push(command);
              return { sequence: commands.length, storedEvents: [] };
            }),
        }),
      ),
    ),
  );
});
