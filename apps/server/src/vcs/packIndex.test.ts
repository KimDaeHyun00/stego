import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CheckpointRef } from "@stego-dev/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as PackIndex from "./packIndex.ts";
import * as VcsProcess from "./VcsProcess.ts";

const layerTest = VcsProcess.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const PACKS = 51;

const makePiledUpRepository = Effect.fn("makePiledUpRepository")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "stego-pack-index-" });
  const { execute } = yield* GitVcsDriver.makeVcsDriverShape();
  const git = (args: ReadonlyArray<string>, stdin?: string) =>
    execute({ operation: "pack-index-test", cwd, args, ...(stdin === undefined ? {} : { stdin }) });
  yield* git(["init", "--initial-branch=main"]);
  // fast-import closes a pack at each checkpoint, so one process leaves as many as lazy fetches do.
  yield* git(
    ["-c", "fastimport.unpackLimit=1", "fast-import", "--quiet"],
    Array.from({ length: PACKS }, (_, index) =>
      [
        "commit refs/heads/main",
        `committer Test <test@test.com> ${index} +0000`,
        "data 0",
        `M 100644 inline file-${index}.txt`,
        "data 3",
        `${String(index).padStart(2, "0")}\n`,
        "checkpoint\n",
      ].join("\n"),
    ).join("\n"),
  );
  yield* git(["reset", "--hard", "--quiet"]);
  const packDir = path.join(cwd, ".git", "objects", "pack");
  return {
    fs,
    path,
    cwd,
    git,
    execute,
    packDir,
    indexFile: path.join(packDir, "multi-pack-index"),
  };
});

it.effect.each([
  { name: "a killed clean-up left its lock long ago", lockAgeHours: 13, indexed: true },
  { name: "a clean-up is running", lockAgeHours: 1, indexed: false },
  { name: "a repack deletes packs while the index is written", repacks: true, indexed: false },
] as const)("leaves a readable repository when $name", ({ indexed, ...situation }) =>
  Effect.gen(function* () {
    const { fs, path, cwd, git, execute, packDir, indexFile } = yield* makePiledUpRepository();
    if ("lockAgeHours" in situation) {
      const at = 1_800_000_000;
      yield* TestClock.setTime((at + situation.lockAgeHours * 60 * 60) * 1_000);
      const lock = path.join(cwd, ".git", "objects", "maintenance.lock");
      yield* fs.writeFileString(lock, "");
      yield* fs.utimes(lock, at, at);
    }
    const packIndex = yield* PackIndex.make(
      (input) =>
        execute(input).pipe(
          Effect.tap(() =>
            // A repack that looked for an index before this one existed leaves it in place, and on
            // Windows also each `.idx` the write has open.
            "repacks" in situation && input.args.includes("write")
              ? Effect.gen(function* () {
                  const before = `${packDir}.before`;
                  yield* fs.copy(packDir, before);
                  yield* git(["repack", "-a", "-d", "--quiet"]);
                  for (const name of yield* fs.readDirectory(before)) {
                    if (name.endsWith(".idx") || name === "multi-pack-index")
                      yield* fs.copyFile(path.join(before, name), path.join(packDir, name));
                  }
                }).pipe(Effect.orDie)
              : Effect.void,
          ),
        ),
      fs,
      path,
      yield* Effect.scope,
    );

    yield* packIndex.refresh(path.join(cwd, ".git"));

    assert.strictEqual(yield* fs.exists(indexFile), indexed);
    yield* git(["fsck", "--connectivity-only"]);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a checkpoint indexes packs that piled up", () =>
  Effect.gen(function* () {
    const { fs, cwd, git, indexFile } = yield* makePiledUpRepository();
    const live = yield* VcsProcess.VcsProcess;
    const written = yield* Deferred.make<void>();
    const driver = yield* GitVcsDriver.makeVcsDriverShape().pipe(
      Effect.provideService(VcsProcess.VcsProcess, {
        run: (input) =>
          input.args.includes("multi-pack-index")
            ? live.run(input).pipe(Effect.tap(() => Deferred.succeed(written, undefined)))
            : live.run(input),
      }),
    );

    yield* driver.checkpoints.captureCheckpoint({
      cwd,
      checkpointRef: CheckpointRef.make("refs/t3/checkpoints/test"),
    });
    yield* Deferred.await(written);

    yield* git(["multi-pack-index", "verify"]);
    const header = yield* fs.readFile(indexFile);
    assert.strictEqual(new DataView(header.buffer, header.byteOffset).getUint32(8), PACKS);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
