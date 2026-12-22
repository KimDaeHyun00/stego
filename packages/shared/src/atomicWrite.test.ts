import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import { writeFileStringAtomically } from "./atomicWrite.ts";
import * as HostProcess from "./HostProcess.ts";

it.layer(NodeServices.layer)("writeFileStringAtomically", (it) => {
  it.effect("streams iterable contents across write batches", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const filePath = path.join(root, "cache.json");
      yield* fs.writeFileString(filePath, "a much longer previous document");
      const chunks = ["é".repeat(700_000), "🙂".repeat(400_000), "end"];

      yield* writeFileStringAtomically({ filePath, contents: chunks.values() });

      assert.strictEqual(yield* fs.readFileString(filePath), chunks.join(""));
      assert.deepStrictEqual(yield* fs.readDirectory(root), ["cache.json"]);
    }),
  );

  it.effect("keeps a symlinked file linked and rewrites its destination", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const destination = path.join(root, "dotfiles", "settings.json");
      const link = path.join(root, "home", "settings.json");
      yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
      yield* fs.makeDirectory(path.dirname(link), { recursive: true });
      yield* fs.writeFileString(destination, "before");
      yield* fs.symlink(destination, link);

      yield* writeFileStringAtomically({ filePath: link, contents: "after" });

      assert.strictEqual(yield* fs.readLink(link), destination);
      assert.strictEqual(yield* fs.readFileString(destination), "after");
    }),
  );

  it.effect("does not replace a newer save that landed while the lock was held", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const filePath = path.join(root, "settings.json");
      yield* fs.writeFileString(filePath, "before");
      const firstAttempt = yield* Deferred.make<void>();
      let attempts = 0;
      const lockedOnce = FileSystem.make({
        ...fs,
        rename: (from, to) =>
          Effect.suspend(() => {
            attempts += 1;
            return attempts === 1
              ? Deferred.succeed(firstAttempt, undefined).pipe(
                  Effect.andThen(Effect.fail(renameError("EBUSY", to))),
                )
              : fs.rename(from, to);
          }),
      });

      const stale = yield* writeFileStringAtomically({ filePath, contents: "stale" }).pipe(
        Effect.provideService(FileSystem.FileSystem, lockedOnce),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.exit,
        Effect.forkChild,
      );
      yield* Deferred.await(firstAttempt);
      // Simulate an external OS process replacing the target while this rename is blocked.
      yield* fs.writeFileString(filePath, "newer");

      yield* TestClock.adjust("100 millis");
      assert.isTrue(Exit.isFailure(yield* Fiber.join(stale)));
      assert.strictEqual(yield* fs.readFileString(filePath), "newer");
      assert.deepStrictEqual(yield* fs.readDirectory(root), ["settings.json"]);
    }),
  );

  it.effect(
    "retries transient Windows share locks with bounded backoff when target is unchanged",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
        const filePath = path.join(root, "settings.json");
        yield* fs.writeFileString(filePath, "before");

        const transientCodes = ["EBUSY", "EPERM", "EACCES"] as const;
        const attemptGates = yield* Effect.forEach(transientCodes, () => Deferred.make<void>());
        let attempts = 0;
        const transientLockFs = FileSystem.make({
          ...fs,
          rename: (from, to) =>
            Effect.suspend(() => {
              const index = attempts;
              attempts += 1;
              const code = transientCodes[index];
              const gate = attemptGates[index];
              return code !== undefined && gate !== undefined
                ? Deferred.succeed(gate, undefined).pipe(
                    Effect.andThen(Effect.fail(renameError(code, to))),
                  )
                : fs.rename(from, to);
            }),
        });

        const writeFiber = yield* writeFileStringAtomically({
          filePath,
          contents: "after-lock",
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, transientLockFs),
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.forkChild,
        );

        // Synchronize on each failed rename before advancing TestClock across 25ms -> 50ms -> 75ms.
        const backoffDelays = ["25 millis", "50 millis", "75 millis"] as const;
        for (let index = 0; index < attemptGates.length; index += 1) {
          yield* Deferred.await(attemptGates[index]!);
          yield* TestClock.adjust(backoffDelays[index]!);
        }
        yield* Fiber.join(writeFiber);

        assert.strictEqual(attempts, 4);
        assert.strictEqual(yield* fs.readFileString(filePath), "after-lock");
        assert.deepStrictEqual(yield* fs.readDirectory(root), ["settings.json"]);
      }),
  );

  it.effect("fails immediately on Windows without retrying when target is read-only", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const filePath = path.join(root, "readonly.json");
      yield* fs.writeFileString(filePath, "locked");

      let attempts = 0;
      const readOnlyFs = FileSystem.make({
        ...fs,
        stat: (target) =>
          fs
            .stat(target)
            .pipe(
              Effect.map((info) =>
                target === filePath ? { ...info, mode: info.mode & ~0o222 } : info,
              ),
            ),
        rename: (_from, to) =>
          Effect.suspend(() => {
            attempts += 1;
            return Effect.fail(renameError("EPERM", to));
          }),
      });

      const exit = yield* writeFileStringAtomically({ filePath, contents: "blocked" }).pipe(
        Effect.provideService(FileSystem.FileSystem, readOnlyFs),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.exit,
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.strictEqual(attempts, 1);
      assert.strictEqual(yield* fs.readFileString(filePath), "locked");
      assert.deepStrictEqual(yield* fs.readDirectory(root), ["readonly.json"]);
    }),
  );

  it.effect(
    "serializes 20-way concurrent writes to the same file with zero failures or temp leaks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-stress-" });
        const filePath = path.join(root, "state.json");

        const payloads = Array.from({ length: 20 }, (_, index) =>
          JSON.stringify({
            writer: index,
            marker: `payload-${index}`,
            blob: "x".repeat(4_096 + index * 37),
          }),
        );

        const exits = yield* Effect.forEach(
          payloads,
          (contents) => Effect.exit(writeFileStringAtomically({ filePath, contents })),
          { concurrency: "unbounded" },
        );

        for (const exit of exits) {
          assert.isTrue(Exit.isSuccess(exit));
        }

        const finalRaw = yield* fs.readFileString(filePath);
        const parsed = JSON.parse(finalRaw) as { writer: number; marker: string; blob: string };
        assert.isTrue(Number.isInteger(parsed.writer) && parsed.writer >= 0 && parsed.writer < 20);
        assert.strictEqual(parsed.marker, `payload-${parsed.writer}`);
        assert.strictEqual(finalRaw, payloads[parsed.writer]);

        const entries = yield* fs.readDirectory(root);
        assert.deepStrictEqual(entries, ["state.json"]);
        assert.isFalse(entries.some((entry) => entry.startsWith("t3-write-")));
      }),
  );

  // Read-only and unreadable targets still save, since the mode lands after the temp file opens.
  it.effect.each(HostProcess.Platform.defaultValue() === "win32" ? [] : ["644", "444", "000"])(
    "keeps the %s permissions of the file it replaces",
    (octal) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
        const filePath = path.join(root, "settings.json");
        const mode = Number.parseInt(octal, 8);
        yield* fs.writeFileString(filePath, "before");
        yield* fs.chmod(filePath, mode);

        yield* writeFileStringAtomically({ filePath, contents: "after" });

        assert.strictEqual((yield* fs.stat(filePath)).mode & 0o777, mode);
        yield* fs.chmod(filePath, 0o600);
        assert.strictEqual(yield* fs.readFileString(filePath), "after");
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "creates a new file readable only by its owner",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
        const filePath = path.join(root, "settings.json");

        yield* writeFileStringAtomically({ filePath, contents: "fresh" });

        assert.strictEqual(((yield* fs.stat(filePath)).mode & 0o777).toString(8), "600");
      }),
  );

  it.effect("syncs the contents before the rename and the directory after it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const filePath = path.join(root, "settings.json");
      const events: Array<string> = [];
      const recording = FileSystem.make({
        ...fs,
        open: (openedPath, options) =>
          fs.open(openedPath, options).pipe(
            // The real handle keeps its methods on its prototype, so it is extended, not spread.
            Effect.map((file): FileSystem.File =>
              Object.create(file, {
                sync: {
                  value: file.sync.pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        events.push(openedPath === root ? "sync directory" : "sync temp file");
                      }),
                    ),
                  ),
                },
              }),
            ),
          ),
        rename: (from, to) =>
          fs
            .rename(from, to)
            .pipe(
              Effect.tap(() =>
                Effect.sync(() =>
                  events.push(from === filePath ? "rename target" : "rename temp file"),
                ),
              ),
            ),
      });

      yield* writeFileStringAtomically({ filePath, contents: "after" }).pipe(
        Effect.provideService(FileSystem.FileSystem, recording),
      );

      assert.strictEqual(yield* fs.readFileString(filePath), "after");
      // Windows cannot open a directory to sync it.
      assert.deepStrictEqual(
        events,
        HostProcess.Platform.defaultValue() === "win32"
          ? ["sync temp file", "rename temp file"]
          : ["sync temp file", "rename temp file", "sync directory"],
      );
    }),
  );
});

const renameError = (code: string, path: string) =>
  PlatformError.systemError({
    _tag: "Unknown",
    module: "FileSystem",
    method: "rename",
    pathOrDescriptor: path,
    cause: Object.assign(new Error(`${code}, rename`), { code }),
  });
