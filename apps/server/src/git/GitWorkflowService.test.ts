import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitWorkflowService", (it) => {
  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "stego/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
            }),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-ref-named-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect(
    "skips git process spawns across 100 reads of a deleted worktree via negative TTL cache",
    () =>
      Effect.gen(function* () {
        const baseFs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* baseFs.makeTempDirectoryScoped({ prefix: "t3-missing-wt-" });
        const missingCwd = path.join(root, "deleted-worktree");

        let existsCalls = 0;
        let registryDetectCalls = 0;
        let gitExecuteCalls = 0;
        let gitLocalStatusCalls = 0;
        let gitStatusCalls = 0;
        let gitRemoteStatusCalls = 0;
        let gitListRefsCalls = 0;
        let gitStatusDetailsRemoteCalls = 0;

        const countingFs = FileSystem.FileSystem.of({
          ...baseFs,
          exists: (targetPath) =>
            Effect.sync(() => {
              if (targetPath === missingCwd) existsCalls += 1;
            }).pipe(Effect.andThen(baseFs.exists(targetPath))),
        });

        const workflow = yield* GitWorkflowService.make.pipe(
          Effect.provideService(FileSystem.FileSystem, countingFs),
          Effect.provideService(
            VcsDriverRegistry.VcsDriverRegistry,
            VcsDriverRegistry.VcsDriverRegistry.of({
              get: () => Effect.die("unexpected registry.get"),
              resolve: () => Effect.die("unexpected registry.resolve"),
              detect: () =>
                Effect.sync(() => {
                  registryDetectCalls += 1;
                  return {
                    kind: "git",
                    repository: {
                      rootPath: missingCwd,
                      metadataPath: null,
                    },
                  } as VcsDriverRegistry.VcsDriverHandle;
                }),
            }),
          ),
          Effect.provideService(GitVcsDriver.GitVcsDriver, {
            execute: () =>
              Effect.sync(() => {
                gitExecuteCalls += 1;
                return { exitCode: 0, stdout: "refs/heads/main\n", stderr: "" };
              }),
            listRefs: () =>
              Effect.sync(() => {
                gitListRefsCalls += 1;
                return {
                  refs: [],
                  isRepo: true,
                  hasPrimaryRemote: false,
                  nextCursor: null,
                  totalCount: 0,
                };
              }),
            statusDetailsRemote: () =>
              Effect.sync(() => {
                gitStatusDetailsRemoteCalls += 1;
                return {
                  branch: "main",
                  hasUpstream: false,
                  aheadCount: 0,
                  behindCount: 0,
                };
              }),
          } as unknown as GitVcsDriver.GitVcsDriver["Service"]),
          Effect.provideService(GitManager.GitManager, {
            status: () =>
              Effect.sync(() => {
                gitStatusCalls += 1;
                throw new Error("unexpected gitManager.status");
              }),
            localStatus: () =>
              Effect.sync(() => {
                gitLocalStatusCalls += 1;
                throw new Error("unexpected gitManager.localStatus");
              }),
            remoteStatus: () =>
              Effect.sync(() => {
                gitRemoteStatusCalls += 1;
                throw new Error("unexpected gitManager.remoteStatus");
              }),
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
            invalidateStatus: () => Effect.void,
          } as unknown as GitManager.GitManager["Service"]),
        );

        for (let i = 0; i < 100; i += 1) {
          switch (i % 8) {
            case 0:
              assert.strictEqual(yield* workflow.currentBranch(missingCwd), null);
              break;
            case 1:
              assert.strictEqual(yield* workflow.headPath(missingCwd), null);
              break;
            case 2:
              assert.strictEqual(yield* workflow.repositoryRoot(missingCwd), null);
              break;
            case 3:
              assert.strictEqual((yield* workflow.localStatus({ cwd: missingCwd })).isRepo, false);
              break;
            case 4:
              assert.strictEqual((yield* workflow.status({ cwd: missingCwd })).isRepo, false);
              break;
            case 5:
              assert.strictEqual(yield* workflow.remoteStatus({ cwd: missingCwd }), null);
              break;
            case 6:
              assert.strictEqual((yield* workflow.listRefs({ cwd: missingCwd })).isRepo, false);
              break;
            case 7:
              assert.strictEqual(yield* workflow.upstreamDivergence(missingCwd), null);
              break;
          }
        }

        assert.strictEqual(gitExecuteCalls, 0);
        assert.strictEqual(registryDetectCalls, 0);
        assert.strictEqual(gitLocalStatusCalls, 0);
        assert.strictEqual(gitStatusCalls, 0);
        assert.strictEqual(gitRemoteStatusCalls, 0);
        assert.strictEqual(gitListRefsCalls, 0);
        assert.strictEqual(gitStatusDetailsRemoteCalls, 0);
        assert.strictEqual(existsCalls, 1);

        // Once TTL expires, the path is probed again while still avoiding git spawns if still absent.
        yield* TestClock.adjust("15 seconds");
        assert.strictEqual(yield* workflow.currentBranch(missingCwd), null);
        assert.strictEqual(gitExecuteCalls, 0);
        assert.strictEqual(registryDetectCalls, 0);
        assert.strictEqual(existsCalls, 2);
      }).pipe(Effect.scoped),
  );

  it.effect("immediately recovers a recreated worktree after invalidation or createWorktree", () =>
    Effect.gen(function* () {
      const baseFs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* baseFs.makeTempDirectoryScoped({ prefix: "t3-recover-wt-" });
      const repoCwd = path.join(root, "repo");
      const recreatedCwd = path.join(root, "worktree-a");
      const createdCwd = path.join(root, "worktree-b");
      yield* baseFs.makeDirectory(repoCwd, { recursive: true });

      const workflow = yield* GitWorkflowService.make.pipe(
        Effect.provideService(FileSystem.FileSystem, baseFs),
        Effect.provideService(
          VcsDriverRegistry.VcsDriverRegistry,
          VcsDriverRegistry.VcsDriverRegistry.of({
            get: () => Effect.die("unexpected registry.get"),
            resolve: ({ cwd }) =>
              Effect.succeed({
                kind: "git",
                repository: { rootPath: cwd, metadataPath: null },
              } as VcsDriverRegistry.VcsDriverHandle),
            detect: ({ cwd }) =>
              Effect.succeed({
                kind: "git",
                repository: { rootPath: cwd, metadataPath: null },
              } as VcsDriverRegistry.VcsDriverHandle),
          }),
        ),
        Effect.provideService(GitVcsDriver.GitVcsDriver, {
          execute: ({ args }: { readonly args: ReadonlyArray<string> }) =>
            Effect.succeed({
              exitCode: 0,
              stdout: args[0] === "symbolic-ref" ? "refs/heads/main\n" : "/repo/.git/HEAD\n",
              stderr: "",
            }),
        } as unknown as GitVcsDriver.GitVcsDriver["Service"]),
        Effect.provideService(GitManager.GitManager, {
          localStatus: () =>
            Effect.succeed({
              isRepo: true,
              hasPrimaryRemote: false,
              isDefaultRef: true,
              refName: "main",
              hasWorkingTreeChanges: false,
              workingTree: { files: [], insertions: 0, deletions: 0 },
            }),
          createWorktree: () =>
            baseFs.makeDirectory(createdCwd, { recursive: true }).pipe(
              Effect.as({
                worktree: { path: createdCwd, refName: "feature/recreated" },
              }),
            ),
          invalidateLocalStatus: () => Effect.void,
          invalidateRemoteStatus: () => Effect.void,
          invalidateStatus: () => Effect.void,
        } as unknown as GitManager.GitManager["Service"]),
      );

      // 1. Prime negative cache, recreate directory, verify invalidateLocalStatus clears it immediately.
      assert.strictEqual(yield* workflow.currentBranch(recreatedCwd), null);
      yield* baseFs.makeDirectory(recreatedCwd, { recursive: true });
      assert.strictEqual(yield* workflow.currentBranch(recreatedCwd), null);
      yield* workflow.invalidateLocalStatus(recreatedCwd);
      assert.strictEqual(yield* workflow.currentBranch(recreatedCwd), "main");
      assert.strictEqual(yield* workflow.headPath(recreatedCwd), "/repo/.git/HEAD");
      assert.strictEqual(yield* workflow.repositoryRoot(recreatedCwd), recreatedCwd);

      // 2. Remove again, prime negative cache, recreate, verify invalidateStatus clears it immediately.
      yield* baseFs.remove(recreatedCwd, { recursive: true });
      assert.strictEqual(yield* workflow.headPath(recreatedCwd), null);
      yield* baseFs.makeDirectory(recreatedCwd, { recursive: true });
      assert.strictEqual(yield* workflow.headPath(recreatedCwd), null);
      yield* workflow.invalidateStatus(recreatedCwd);
      assert.strictEqual(yield* workflow.headPath(recreatedCwd), "/repo/.git/HEAD");
      assert.strictEqual((yield* workflow.localStatus({ cwd: recreatedCwd })).isRepo, true);

      // 3. Prime negative cache on future worktree path, createWorktree immediately clears it.
      assert.strictEqual(yield* workflow.currentBranch(createdCwd), null);
      const created = yield* workflow.createWorktree({
        cwd: repoCwd,
        refName: "main",
        path: createdCwd,
      });
      assert.strictEqual(created.worktree.path, createdCwd);
      assert.strictEqual(yield* workflow.currentBranch(createdCwd), "main");
      assert.strictEqual((yield* workflow.localStatus({ cwd: createdCwd })).isRepo, true);
    }).pipe(Effect.scoped),
  );

  it.effect("starts no Git in a plain folder until something Git could find appears", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-plain-folder-" });
      const gitReads: Array<string> = [];
      const read = (name: string) => () =>
        Effect.sync(() => {
          gitReads.push(name);
          return name;
        });

      const workflow = yield* GitWorkflowService.make.pipe(
        Effect.provideService(
          VcsDriverRegistry.VcsDriverRegistry,
          VcsDriverRegistry.VcsDriverRegistry.of({
            get: () => Effect.die("unexpected registry.get"),
            resolve: () => Effect.die("unexpected registry.resolve"),
            // Also the answer for a repository Git cannot use, such as one redirected elsewhere.
            detect: () => Effect.succeed(null),
          }),
        ),
        Effect.provideService(GitVcsDriver.GitVcsDriver, {
          execute: () =>
            read("headPath")().pipe(
              Effect.as({ exitCode: 0, stdout: "/repo/.git/HEAD\n", stderr: "" }),
            ),
          readStatusRefreshRefs: read("refreshRefs"),
          readStatusPoll: read("poll"),
          readRefSnapshot: read("refSnapshot"),
        } as unknown as GitVcsDriver.GitVcsDriver["Service"]),
        Effect.provideService(
          GitManager.GitManager,
          {} as unknown as GitManager.GitManager["Service"],
        ),
      );
      const readAll = Effect.all([
        workflow.headPath(cwd),
        workflow.readStatusRefreshRefs(cwd),
        workflow.readStatusPoll(cwd, null, false),
        workflow.readRefSnapshot(cwd),
      ]);

      assert.deepEqual(yield* readAll, [null, null, null, null]);
      assert.deepEqual(gitReads, []);

      yield* fileSystem.makeDirectory(path.join(cwd, ".git"));
      assert.strictEqual((yield* readAll)[0], "/repo/.git/HEAD");
      assert.deepEqual(gitReads, ["headPath", "refreshRefs", "poll", "refSnapshot"]);
    }).pipe(Effect.scoped),
  );

  it.effect("bounds the negative missing-worktree cache at 1024 entries", () =>
    Effect.gen(function* () {
      const existsCalls = new Map<string, number>();
      const virtualFs = FileSystem.layerNoop({
        exists: (targetPath) =>
          Effect.sync(() => {
            existsCalls.set(targetPath, (existsCalls.get(targetPath) ?? 0) + 1);
            return false;
          }),
      });

      const workflow = yield* GitWorkflowService.make.pipe(
        Effect.provide(virtualFs),
        Effect.provideService(
          VcsDriverRegistry.VcsDriverRegistry,
          VcsDriverRegistry.VcsDriverRegistry.of({
            get: () => Effect.die("unexpected"),
            resolve: () => Effect.die("unexpected"),
            detect: () => Effect.die("unexpected"),
          }),
        ),
        Effect.provideService(
          GitVcsDriver.GitVcsDriver,
          {} as unknown as GitVcsDriver.GitVcsDriver["Service"],
        ),
        Effect.provideService(
          GitManager.GitManager,
          {} as unknown as GitManager.GitManager["Service"],
        ),
      );

      for (let i = 0; i < 1_030; i += 1) {
        assert.strictEqual(yield* workflow.headPath(`/missing-worktree-${i}`), null);
      }

      // Oldest entry was evicted past the 1,024 cap, while the newest remains cached.
      assert.strictEqual(yield* workflow.headPath("/missing-worktree-0"), null);
      assert.strictEqual(yield* workflow.headPath("/missing-worktree-1029"), null);
      assert.strictEqual(existsCalls.get("/missing-worktree-0"), 2);
      assert.strictEqual(existsCalls.get("/missing-worktree-1029"), 1);
    }),
  );
});
