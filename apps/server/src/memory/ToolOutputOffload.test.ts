import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import {
  TOOL_OUTPUT_OFFLOAD_THRESHOLD_BYTES,
  cleanupToolOutputOffloadDir,
  makeToolOutputOffload,
  type OffloadedSlice,
} from "./ToolOutputOffload.ts";

const NOW_MS = Date.parse("2026-12-24T12:00:00.000Z");
const DAY_MS = 86_400_000;

const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

describe("ToolOutputOffload", () => {
  it.effect("returns outputs <= 16KB untouched without writing to disk", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const fs = yield* FileSystem.FileSystem;
      const rootDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "tool-offload-small-" }),
      );
      const service = yield* makeToolOutputOffload(rootDir);

      const smallOutput = "line ok\n".repeat(100);
      const result = yield* service.offloadIfLarge({
        output: smallOutput,
        toolName: "shell",
      });
      assert.isFalse(result.offloaded);
      assert.isNull(result.pointer);
      assert.strictEqual(result.text, smallOutput);
      assert.deepStrictEqual(yield* fs.readDirectory(rootDir), []);
    }).pipe(Effect.provide(platformLayer)),
  );

  it.effect(
    "offloads > 16KB output to disk with error-priority digest and reversible slice recovery",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const fs = yield* FileSystem.FileSystem;
        const rootDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "tool-offload-large-" }),
        );
        const service = yield* makeToolOutputOffload(rootDir);

        const filler = "INFO compiling module chunk ok\n".repeat(400);
        const errorBlock = [
          "TypeError: Cannot read properties of undefined (reading 'projectId')",
          "    at buildTurnMemoryContext (apps/server/src/memory/ProjectMemoryService.ts:412:19)",
          "    at processTicksAndRejections (node:internal/process/task_queues:95:5)",
        ].join("\n");
        const tailVerdict = "Test Files  1 failed (1)\nExit code 1\n";
        const largeOutput = `${filler}${errorBlock}\n${filler}${tailVerdict}`;
        assert.isAbove(Buffer.byteLength(largeOutput, "utf8"), TOOL_OUTPUT_OFFLOAD_THRESHOLD_BYTES);

        const result = yield* service.offloadIfLarge({
          output: largeOutput,
          toolName: "vp_test",
        });

        assert.isTrue(result.offloaded);
        assert.isNotNull(result.pointer);
        assert.isAbove(result.errorLineCount, 0);
        assert.include(result.text, result.pointer!.filePath);
        assert.include(result.digest, "TypeError: Cannot read properties of undefined");
        assert.include(result.digest, "buildTurnMemoryContext");
        assert.include(result.digest, "Exit code 1");

        // Recover full output byte-for-byte via chunked slice reads.
        const chunks: Array<string> = [];
        let offset: number | null = 0;
        while (offset !== null) {
          const currentOffset: number = offset;
          const slice: Option.Option<OffloadedSlice> = yield* service.readOffloadedSlice({
            idOrPath: result.pointer!.id,
            offsetBytes: currentOffset,
            maxBytes: 4_096,
          });
          assert.isTrue(Option.isSome(slice));
          if (Option.isSome(slice)) {
            chunks.push(slice.value.content);
            offset = slice.value.nextOffsetBytes;
          }
        }
        assert.strictEqual(chunks.join(""), largeOutput);

        // Path traversal outside offload root must be rejected.
        const path = yield* Path.Path;
        const outsidePath = path.resolve(rootDir, "..", "outside.txt");
        const traversal = yield* service.readOffloadedSlice({ idOrPath: outsidePath });
        assert.isTrue(Option.isNone(traversal));
      }).pipe(Effect.provide(platformLayer)),
  );

  it.effect("prunes files older than 7-day TTL and enforces max total byte cap oldest-first", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const rootDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "tool-offload-cleanup-" }),
      );

      const expiredFile = path.join(rootDir, "01-expired.txt");
      const oldWithinTtl = path.join(rootDir, "02-old-within-ttl.txt");
      const midWithinTtl = path.join(rootDir, "03-mid-within-ttl.txt");
      const newestFile = path.join(rootDir, "04-newest.txt");

      yield* fs.writeFileString(expiredFile, "A".repeat(200));
      yield* fs.writeFileString(oldWithinTtl, "B".repeat(200));
      yield* fs.writeFileString(midWithinTtl, "C".repeat(200));
      yield* fs.writeFileString(newestFile, "D".repeat(200));

      const toUtcDate = (epochMs: number) => DateTime.toDateUtc(DateTime.makeUnsafe(epochMs));
      yield* fs.utimes(expiredFile, toUtcDate(NOW_MS - 8 * DAY_MS), toUtcDate(NOW_MS - 8 * DAY_MS));
      yield* fs.utimes(
        oldWithinTtl,
        toUtcDate(NOW_MS - 4 * DAY_MS),
        toUtcDate(NOW_MS - 4 * DAY_MS),
      );
      yield* fs.utimes(
        midWithinTtl,
        toUtcDate(NOW_MS - 2 * DAY_MS),
        toUtcDate(NOW_MS - 2 * DAY_MS),
      );
      yield* fs.utimes(newestFile, toUtcDate(NOW_MS - 1 * DAY_MS), toUtcDate(NOW_MS - 1 * DAY_MS));

      const stats = yield* cleanupToolOutputOffloadDir({
        rootDir,
        nowMs: NOW_MS,
        ttlDays: 7,
        maxTotalBytes: 450,
      });

      assert.strictEqual(stats.removedFiles, 2);
      assert.strictEqual(stats.removedBytes, 400);
      assert.strictEqual(stats.remainingFiles, 2);
      assert.strictEqual(stats.remainingBytes, 400);
      assert.isFalse(yield* fs.exists(expiredFile));
      assert.isFalse(yield* fs.exists(oldWithinTtl));
      assert.isTrue(yield* fs.exists(midWithinTtl));
      assert.isTrue(yield* fs.exists(newestFile));
    }).pipe(Effect.provide(platformLayer)),
  );
});
