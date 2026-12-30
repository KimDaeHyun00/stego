import { assert, it, describe } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import * as VcsProcess from "./VcsProcess.ts";
import * as VcsProjectConfig from "./VcsProjectConfig.ts";
import * as VcsDriverRegistry from "./VcsDriverRegistry.ts";

const processOutput = (stdout: string): VcsProcess.VcsProcessOutput => ({
  exitCode: ChildProcessSpawner.ExitCode(0),
  stdout,
  stderr: "",
  stdoutTruncated: false,
  stderrTruncated: false,
});

const normalizeGitArgs = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  args[0] === "-C" && args.length >= 2 ? args.slice(2) : args;

const DETECT_COMMAND = "rev-parse --is-inside-work-tree --show-toplevel --git-common-dir";

// What makes Git take a folder for a repository; `git init` writes it after creating .git.
const finishRepository = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.writeFileString(path.join(folder, ".git", "HEAD"), "ref: refs/heads/main\n");
});

describe("VcsDriverRegistry", () => {
  const makeDiskBackedLayer = (rootDir: string, calls: string[]) =>
    Layer.effect(VcsDriverRegistry.VcsDriverRegistry, VcsDriverRegistry.make).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(
        Layer.mock(VcsProjectConfig.VcsProjectConfig)({
          resolveKind: (input) => Effect.succeed(input.requestedKind ?? "auto"),
        }),
      ),
      Layer.provide(
        Layer.mock(VcsProcess.VcsProcess)({
          run: (input) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const command = normalizeGitArgs(input.args).join(" ");
              calls.push(command);
              let repoDir: string | null = input.cwd;
              while (repoDir !== null && !(yield* fs.exists(path.join(repoDir, ".git", "HEAD")))) {
                repoDir = repoDir === rootDir ? null : path.dirname(repoDir);
              }
              if (repoDir === null) {
                return {
                  ...processOutput(""),
                  exitCode: ChildProcessSpawner.ExitCode(128),
                  stderr: "fatal: not a git repository",
                };
              }
              if (command === DETECT_COMMAND) {
                return processOutput(
                  `true\n${repoDir}\n${path.relative(input.cwd, path.join(repoDir, ".git"))}\n`,
                );
              }
              return processOutput("");
            }).pipe(
              Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
              Effect.orDie,
            ),
        }),
      ),
    );

  it.effect("detects a repository created after a negative lookup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-vcs-registry-" });
      const cwd = path.join(repoDir, "packages", "app");
      yield* fs.makeDirectory(cwd, { recursive: true });
      const calls: string[] = [];

      yield* Effect.gen(function* () {
        const registry = yield* VcsDriverRegistry.VcsDriverRegistry;
        assert.equal(yield* registry.detect({ cwd }), null);
        assert.equal(yield* registry.detect({ cwd }), null);
        assert.equal(yield* registry.detect({ cwd, failUnreadable: true }), null);
        // While the folder stays plain, the disk answers instead of Git.
        assert.equal(calls.filter((call) => call === DETECT_COMMAND).length, 1);

        yield* fs.makeDirectory(path.join(repoDir, ".git"));
        yield* finishRepository(repoDir);

        assert.equal(
          (yield* registry.detect({ cwd, requestedKind: "git" }))?.repository.rootPath,
          repoDir,
        );
        assert.equal((yield* registry.resolve({ cwd })).repository.rootPath, repoDir);
        assert.equal(calls.filter((call) => call === DETECT_COMMAND).length, 2);
      }).pipe(Effect.provide(makeDiskBackedLayer(repoDir, calls)));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("asks Git about a known folder again once the disk or six hours call for it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-vcs-registry-" });
      const cwd = path.join(repoDir, "packages", "app");
      yield* fs.makeDirectory(cwd, { recursive: true });
      const calls: string[] = [];

      yield* Effect.gen(function* () {
        const registry = yield* VcsDriverRegistry.VcsDriverRegistry;
        const expectRoot = Effect.fnUntraced(function* (root: string | null, gitCalls: number) {
          assert.equal((yield* registry.detect({ cwd }))?.repository.rootPath ?? null, root);
          assert.equal(calls.length, gitCalls);
        });

        yield* expectRoot(null, 1);
        yield* TestClock.adjust("1 hour");
        yield* expectRoot(null, 1);

        yield* fs.makeDirectory(path.join(repoDir, ".git"));
        yield* finishRepository(repoDir);
        yield* expectRoot(repoDir, 2);
        yield* TestClock.adjust("1 hour");
        yield* expectRoot(repoDir, 2);

        yield* fs.writeFileString(path.join(repoDir, ".git", "config"), "[core]\n\tbare = false\n");
        yield* expectRoot(repoDir, 3);
        yield* TestClock.adjust("6 hours");
        yield* expectRoot(repoDir, 4);

        // Nothing on the disk tells when a repository in the making is one, so it is asked about soon.
        yield* fs.makeDirectory(path.join(cwd, ".git"));
        yield* expectRoot(repoDir, 5);
        yield* finishRepository(cwd);
        yield* TestClock.adjust("5 minutes");
        yield* expectRoot(cwd, 6);
      }).pipe(Effect.provide(makeDiskBackedLayer(repoDir, calls)));
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
