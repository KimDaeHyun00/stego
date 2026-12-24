import { assert, describe, it } from "@effect/vitest";
import { NodeId, RunId, ThreadId, TurnItemId } from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";

import {
  LARGE_OUTPUT_THRESHOLD_BYTES,
  limitCommandOutput,
  summarizeLargeOutputErrorFirst,
} from "./handoffBudget.ts";

describe("summarizeLargeOutputErrorFirst", () => {
  it("returns small outputs verbatim when within both byte threshold and char budget", () => {
    const output = "ok line 1\nok line 2\n";
    const result = summarizeLargeOutputErrorFirst(output);
    assert.isFalse(result.summarized);
    assert.strictEqual(result.digest, output);
    assert.strictEqual(result.errorLineCount, 0);
  });

  it("prioritizes mid-log errors and stack traces alongside head and tail verdicts for > 16KB output", () => {
    const noise = "build step passed cleanly for module\n".repeat(350);
    const failure = [
      "AssertionError: expected 200 to equal 500",
      "    at verifyResponse (apps/server/src/http.ts:88:12)",
      "    at runCheck (apps/server/src/http.test.ts:44:7)",
    ].join("\n");
    const output = `Starting suite...\n${noise}${failure}\n${noise}Summary: 1 failed, 99 passed\n`;
    assert.isAbove(Buffer.byteLength(output, "utf8"), LARGE_OUTPUT_THRESHOLD_BYTES);

    const result = summarizeLargeOutputErrorFirst(output, { maxChars: 1_800 });
    assert.isTrue(result.summarized);
    assert.isAtMost(result.digest.length, 1_800);
    assert.isAbove(result.errorLineCount, 0);
    assert.include(result.digest, "[errors/stacktrace]");
    assert.include(result.digest, "AssertionError: expected 200 to equal 500");
    assert.include(result.digest, "verifyResponse");
    assert.include(result.digest, "Summary: 1 failed, 99 passed");
  });

  it("falls back to bounded head + tail digest when > 16KB output has no error lines", () => {
    const lines = Array.from({ length: 800 }, (_, index) => `progress line ${index + 1} ok`);
    const output = lines.join("\n");
    assert.isAbove(Buffer.byteLength(output, "utf8"), LARGE_OUTPUT_THRESHOLD_BYTES);

    const result = summarizeLargeOutputErrorFirst(output, { maxChars: 1_200 });
    assert.isTrue(result.summarized);
    assert.strictEqual(result.errorLineCount, 0);
    assert.isAtMost(result.digest.length, 1_200);
    assert.include(result.digest, "progress line 1 ok");
    assert.include(result.digest, "progress line 800 ok");
  });
});

describe("limitCommandOutput with > 16KB error-priority digest", () => {
  it("uses error-priority digest when command_execution output exceeds 16KB", () => {
    const now = DateTime.makeUnsafe(Date.parse("2026-12-24T12:00:00.000Z"));
    const padding = "compiling target file...\n".repeat(450);
    const largeOutput = `${padding}error TS2345: Argument of type 'string' is not assignable\n${padding}Done in 4.2s\n`;
    assert.isAbove(Buffer.byteLength(largeOutput, "utf8"), LARGE_OUTPUT_THRESHOLD_BYTES);

    const limited = limitCommandOutput({
      id: TurnItemId.make("item:cmd-large"),
      threadId: ThreadId.make("thread:1"),
      runId: RunId.make("run:1"),
      nodeId: NodeId.make("node:1"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "command_execution",
      input: "vp run typecheck",
      output: largeOutput,
      exitCode: 1,
    });

    assert.strictEqual(limited.type, "command_execution");
    if (limited.type === "command_execution") {
      assert.isDefined(limited.output);
      assert.isAtMost(limited.output!.length, 2_000);
      assert.include(limited.output!, "error TS2345");
      assert.include(limited.output!, "Done in 4.2s");
    }
  });
});
