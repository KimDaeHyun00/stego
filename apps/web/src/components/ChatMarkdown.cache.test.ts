import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  __fileLinkSourcesKeyForTests,
  __readFinishedBlockFileLinkSourcesCacheStatsForTests,
  __resetFinishedBlockFileLinkSourcesCacheForTests,
  evictOldestHalfFifo,
  MAX_CACHED_BLOCK_CHARS,
} from "./ChatMarkdown";

describe("ChatMarkdown block file-link cache", () => {
  afterEach(() => {
    __resetFinishedBlockFileLinkSourcesCacheForTests();
  });

  it("caps MAX_CACHED_BLOCK_CHARS at 500_000", () => {
    expect(MAX_CACHED_BLOCK_CHARS).toBe(500_000);
  });

  it("evicts only the oldest half in FIFO order instead of clearing the entire cache", () => {
    const cache = new Map<string, number>();
    const maxChars = 100;
    let totalChars = 0;

    // Insert 10 entries of 10 chars each = 100 chars (at exact cap).
    for (let index = 0; index < 10; index += 1) {
      const key = `block_${String(index).padStart(4, "0")}`;
      expect(key.length).toBe(10);
      totalChars = evictOldestHalfFifo(cache, totalChars, key.length, maxChars);
      cache.set(key, index);
      totalChars += key.length;
    }
    expect(cache.size).toBe(10);
    expect(totalChars).toBe(100);

    // Adding an 11th entry triggers FIFO eviction of the oldest 5 entries (0..4), keeping 5..9 + 10.
    const incoming = "block_0010";
    totalChars = evictOldestHalfFifo(cache, totalChars, incoming.length, maxChars);
    cache.set(incoming, 10);
    totalChars += incoming.length;

    expect(totalChars).toBe(60);
    expect([...cache.keys()]).toEqual([
      "block_0005",
      "block_0006",
      "block_0007",
      "block_0008",
      "block_0009",
      "block_0010",
    ]);
  });

  it("respects maxChars even with uneven entry sizes", () => {
    const cache = new Map<string, string>();
    const maxChars = 100;
    const entries = [
      "a".repeat(10),
      "b".repeat(10),
      "c".repeat(10),
      "d".repeat(10),
      "e".repeat(60),
    ];
    let totalChars = 0;
    for (const key of entries) {
      cache.set(key, key);
      totalChars += key.length;
    }

    const incoming = "f".repeat(45);
    totalChars = evictOldestHalfFifo(cache, totalChars, incoming.length, maxChars);
    cache.set(incoming, incoming);
    totalChars += incoming.length;

    expect(totalChars).toBeLessThanOrEqual(maxChars);
    expect(cache.has(incoming)).toBe(true);
  });

  it("evicts the oldest half of finished streaming blocks past 500_000 chars and skips oversized blocks", () => {
    const chunkPayload = "x".repeat(99_980);
    const makeBlock = (index: number) => `block-${String(index).padStart(2, "0")}-${chunkPayload}`;

    // 5 finished blocks (~499,955 chars) + 1 trailing open block (never cached).
    const firstFive = Array.from({ length: 5 }, (_, index) => makeBlock(index));
    __fileLinkSourcesKeyForTests("", undefined, undefined, [...firstFive, "open-tail"]);
    const fullStats = __readFinishedBlockFileLinkSourcesCacheStatsForTests();
    expect(fullStats.size).toBe(5);
    expect(fullStats.chars).toBeLessThanOrEqual(MAX_CACHED_BLOCK_CHARS);

    // A 6th finished block pushes over 500_000 chars -> evicts oldest half instead of clear().
    const sixth = makeBlock(5);
    __fileLinkSourcesKeyForTests("", undefined, undefined, [sixth, "open-tail"]);
    const afterEvict = __readFinishedBlockFileLinkSourcesCacheStatsForTests();
    expect(afterEvict.size).toBe(3);
    expect(afterEvict.chars).toBeLessThanOrEqual(MAX_CACHED_BLOCK_CHARS);
    expect(afterEvict.keys.some((key) => key.includes("block-00-"))).toBe(false);
    expect(afterEvict.keys.some((key) => key.includes("block-01-"))).toBe(false);
    expect(afterEvict.keys.some((key) => key.includes("block-02-"))).toBe(false);
    expect(afterEvict.keys.some((key) => key.includes("block-03-"))).toBe(true);
    expect(afterEvict.keys.some((key) => key.includes("block-04-"))).toBe(true);
    expect(afterEvict.keys.some((key) => key.includes("block-05-"))).toBe(true);

    // A single block exceeding MAX_CACHED_BLOCK_CHARS is skipped without flushing existing entries.
    const oversized = "z".repeat(MAX_CACHED_BLOCK_CHARS + 10);
    __fileLinkSourcesKeyForTests("", undefined, undefined, [oversized, "open-tail"]);
    expect(__readFinishedBlockFileLinkSourcesCacheStatsForTests()).toEqual(afterEvict);
  });
});
