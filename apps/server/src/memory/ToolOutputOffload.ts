import type { RunId, ThreadId } from "@stego-dev/contracts";
import {
  LARGE_OUTPUT_THRESHOLD_BYTES,
  summarizeLargeOutputErrorFirst,
} from "@stego-dev/provider-core/server/handoffBudget";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";

const TOOL_OUTPUT_OFFLOAD_DIR_NAME = "tool-output-offload";
export const TOOL_OUTPUT_OFFLOAD_THRESHOLD_BYTES = LARGE_OUTPUT_THRESHOLD_BYTES;
const TOOL_OUTPUT_OFFLOAD_DIGEST_MAX_CHARS = 3_000;
export const TOOL_OUTPUT_OFFLOAD_TTL_DAYS = 7;
export const TOOL_OUTPUT_OFFLOAD_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const DAY_MS = 86_400_000;
const DEFAULT_SLICE_MAX_BYTES = 16 * 1024;
const MAX_SLICE_BYTES = 256 * 1024;

export interface ToolOutputOffloadPointer {
  readonly id: string;
  readonly filePath: string;
  readonly relativePath: string;
  readonly originalBytes: number;
  readonly sha256: string;
  readonly toolName: string | null;
  readonly createdAt: string;
}

export interface OffloadToolOutputInput {
  readonly output: string;
  readonly toolName?: string;
  readonly threadId?: ThreadId;
  readonly runId?: RunId;
  readonly itemId?: string;
  readonly thresholdBytes?: number;
  readonly digestMaxChars?: number;
}

export interface ToolOutputOffloadResult {
  readonly offloaded: boolean;
  readonly text: string;
  readonly digest: string;
  readonly originalBytes: number;
  readonly errorLineCount: number;
  readonly pointer: ToolOutputOffloadPointer | null;
}

export interface ReadOffloadedSliceInput {
  readonly idOrPath: string;
  readonly offsetBytes?: number;
  readonly maxBytes?: number;
}

export interface OffloadedSlice {
  readonly content: string;
  readonly offsetBytes: number;
  readonly totalBytes: number;
  readonly nextOffsetBytes: number | null;
}

export interface ToolOutputOffloadCleanupStats {
  readonly removedFiles: number;
  readonly removedBytes: number;
  readonly remainingFiles: number;
  readonly remainingBytes: number;
}

export interface CleanupToolOutputOffloadDirInput {
  readonly rootDir: string;
  readonly nowMs: number;
  readonly ttlDays?: number;
  readonly maxTotalBytes?: number;
}

export interface ToolOutputOffloadShape {
  readonly offloadIfLarge: (
    input: OffloadToolOutputInput,
  ) => Effect.Effect<ToolOutputOffloadResult>;
  readonly readOffloadedSlice: (
    input: ReadOffloadedSliceInput,
  ) => Effect.Effect<Option.Option<OffloadedSlice>>;
  readonly cleanup: (options?: {
    readonly ttlDays?: number;
    readonly maxTotalBytes?: number;
  }) => Effect.Effect<ToolOutputOffloadCleanupStats>;
  readonly rootDir: string;
}

export class ToolOutputOffload extends Context.Service<ToolOutputOffload, ToolOutputOffloadShape>()(
  "stego/memory/ToolOutputOffload",
) {}

/** Returns the directory under server stateDir that holds offloaded tool outputs. */
export function toolOutputOffloadDir(path: Path.Path, stateDir: string): string {
  return path.join(stateDir, TOOL_OUTPUT_OFFLOAD_DIR_NAME);
}

function sanitizeFilenameSegment(raw: string | undefined, fallback: string): string {
  if (raw === undefined) return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned.length > 0 ? cleaned : fallback;
}

function isInsideRoot(path: Path.Path, root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

interface OffloadFileEntry {
  readonly filePath: string;
  readonly name: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
}

/** Prunes offloaded tool outputs older than ttlDays, then trims oldest files to maxTotalBytes. */
export const cleanupToolOutputOffloadDir = Effect.fn("ToolOutputOffload.cleanupDir")(function* (
  input: CleanupToolOutputOffloadDirInput,
): Effect.fn.Return<ToolOutputOffloadCleanupStats, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const empty: ToolOutputOffloadCleanupStats = {
    removedFiles: 0,
    removedBytes: 0,
    remainingFiles: 0,
    remainingBytes: 0,
  };

  if (!(yield* fs.exists(input.rootDir).pipe(Effect.orElseSucceed(() => false)))) {
    return empty;
  }

  // Reject symlinked offload directory roots while permitting symlinked parent state dirs.
  const realRootOption = yield* Effect.gen(function* () {
    const realRoot = yield* fs.realPath(input.rootDir);
    const realParent = yield* fs.realPath(path.dirname(input.rootDir));
    if (realRoot !== path.join(realParent, path.basename(input.rootDir))) {
      return Option.none<string>();
    }
    return Option.some(realRoot);
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

  if (Option.isNone(realRootOption)) {
    return empty;
  }
  const realRoot = realRootOption.value;

  const ttlDays = Math.max(0, input.ttlDays ?? TOOL_OUTPUT_OFFLOAD_TTL_DAYS);
  const maxTotalBytes = Math.max(
    0,
    Math.floor(input.maxTotalBytes ?? TOOL_OUTPUT_OFFLOAD_MAX_TOTAL_BYTES),
  );
  const cutoffMs = input.nowMs - ttlDays * DAY_MS;

  const entries: Array<OffloadFileEntry> = [];
  const names = yield* fs.readDirectory(realRoot).pipe(Effect.orElseSucceed(() => [] as string[]));
  for (const name of names) {
    const target = path.join(realRoot, name);
    if (!isInsideRoot(path, realRoot, target)) continue;
    const inspected = yield* Effect.gen(function* () {
      const stat = yield* fs.lstat(target);
      if (stat.type !== "File") return Option.none<OffloadFileEntry>();
      if ((yield* fs.realPath(target)) !== target) return Option.none<OffloadFileEntry>();
      const mtime = Option.getOrNull(stat.mtime);
      return Option.some<OffloadFileEntry>({
        filePath: target,
        name,
        mtimeMs: mtime === null ? 0 : mtime.getTime(),
        sizeBytes: Math.max(0, Number(stat.size)),
      });
    }).pipe(Effect.orElseSucceed(() => Option.none<OffloadFileEntry>()));
    if (Option.isSome(inspected)) {
      entries.push(inspected.value);
    }
  }

  let removedFiles = 0;
  let removedBytes = 0;
  const survivors: Array<OffloadFileEntry> = [];

  for (const entry of entries) {
    if (entry.mtimeMs < cutoffMs) {
      const deleted = yield* fs.remove(entry.filePath).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (deleted) {
        removedFiles += 1;
        removedBytes += entry.sizeBytes;
        continue;
      }
    }
    survivors.push(entry);
  }

  let remainingBytes = survivors.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  if (remainingBytes > maxTotalBytes) {
    survivors.sort((left, right) => {
      if (left.mtimeMs !== right.mtimeMs) return left.mtimeMs - right.mtimeMs;
      return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
    });
    const kept: Array<OffloadFileEntry> = [];
    for (const entry of survivors) {
      if (remainingBytes > maxTotalBytes) {
        const deleted = yield* fs.remove(entry.filePath).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (deleted) {
          removedFiles += 1;
          removedBytes += entry.sizeBytes;
          remainingBytes -= entry.sizeBytes;
          continue;
        }
      }
      kept.push(entry);
    }
    return {
      removedFiles,
      removedBytes,
      remainingFiles: kept.length,
      remainingBytes: Math.max(0, remainingBytes),
    };
  }

  return {
    removedFiles,
    removedBytes,
    remainingFiles: survivors.length,
    remainingBytes: Math.max(0, remainingBytes),
  };
});

/** Builds a ToolOutputOffload service rooted at the specified offload directory. */
export const makeToolOutputOffload = Effect.fn("ToolOutputOffload.make")(function* (
  rootDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;

  const offloadIfLarge: ToolOutputOffloadShape["offloadIfLarge"] = Effect.fn(
    "ToolOutputOffload.offloadIfLarge",
  )(function* (input) {
    const thresholdBytes = Math.max(
      1,
      Math.floor(input.thresholdBytes ?? TOOL_OUTPUT_OFFLOAD_THRESHOLD_BYTES),
    );
    const digestMaxChars = Math.max(
      128,
      Math.floor(input.digestMaxChars ?? TOOL_OUTPUT_OFFLOAD_DIGEST_MAX_CHARS),
    );
    const originalBytes = Buffer.byteLength(input.output, "utf8");

    if (originalBytes <= thresholdBytes) {
      return {
        offloaded: false,
        text: input.output,
        digest: input.output,
        originalBytes,
        errorLineCount: 0,
        pointer: null,
      };
    }

    const summary = summarizeLargeOutputErrorFirst(input.output, {
      thresholdBytes,
      maxChars: digestMaxChars,
    });
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(DateTime.toUtc(now));
    const nowMs = DateTime.toEpochMillis(now);

    const hashBytes = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(input.output))
      .pipe(Effect.orDie);
    const sha256 = Hex.encode(hashBytes);
    const shortHash = sha256.slice(0, 16);
    const toolSegment = sanitizeFilenameSegment(input.toolName, "tool");
    const id = `${nowMs}-${toolSegment}-${shortHash}.txt`;
    const filePath = path.join(rootDir, id);
    const relativePath = path.join(TOOL_OUTPUT_OFFLOAD_DIR_NAME, id);

    const written = yield* Effect.gen(function* () {
      yield* fs.makeDirectory(rootDir, { recursive: true });
      const tempPath = path.join(rootDir, `.${id}.tmp`);
      yield* fs.writeFileString(tempPath, input.output);
      yield* fs.rename(tempPath, filePath);
      return true;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("tool output offload write failed; falling back to digest only", {
          toolName: input.toolName ?? null,
          originalBytes,
          cause,
        }).pipe(Effect.as(false)),
      ),
    );

    if (!written) {
      return {
        offloaded: false,
        text: summary.digest,
        digest: summary.digest,
        originalBytes,
        errorLineCount: summary.errorLineCount,
        pointer: null,
      };
    }

    const pointer: ToolOutputOffloadPointer = {
      id,
      filePath,
      relativePath,
      originalBytes,
      sha256,
      toolName: input.toolName ?? null,
      createdAt: nowIso,
    };

    const text = [
      `[tool output offloaded: ${originalBytes} bytes -> ${filePath} (sha256:${shortHash})]`,
      summary.digest,
      `[full output saved at: ${filePath}; read slices if exact untruncated output is needed]`,
    ].join("\n");

    return {
      offloaded: true,
      text,
      digest: summary.digest,
      originalBytes,
      errorLineCount: summary.errorLineCount,
      pointer,
    };
  });

  const readOffloadedSlice: ToolOutputOffloadShape["readOffloadedSlice"] = Effect.fn(
    "ToolOutputOffload.readOffloadedSlice",
  )(function* (input) {
    const offsetBytes = Math.max(0, Math.floor(input.offsetBytes ?? 0));
    const maxBytes = Math.max(
      1,
      Math.min(MAX_SLICE_BYTES, Math.floor(input.maxBytes ?? DEFAULT_SLICE_MAX_BYTES)),
    );

    return yield* Effect.gen(function* () {
      if (!(yield* fs.exists(rootDir))) return Option.none<OffloadedSlice>();
      const realRoot = yield* fs.realPath(rootDir);
      const candidate = path.isAbsolute(input.idOrPath)
        ? path.resolve(input.idOrPath)
        : path.resolve(realRoot, path.basename(input.idOrPath));
      if (!isInsideRoot(path, realRoot, candidate)) return Option.none<OffloadedSlice>();
      const stat = yield* fs.lstat(candidate);
      if (stat.type !== "File") return Option.none<OffloadedSlice>();
      if ((yield* fs.realPath(candidate)) !== candidate) return Option.none<OffloadedSlice>();

      const bytes = yield* fs.readFile(candidate);
      const totalBytes = bytes.byteLength;
      const start = Math.min(offsetBytes, totalBytes);
      const end = Math.min(totalBytes, start + maxBytes);
      const content = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(start, end));
      const nextOffsetBytes = end < totalBytes ? end : null;

      return Option.some<OffloadedSlice>({
        content,
        offsetBytes: start,
        totalBytes,
        nextOffsetBytes,
      });
    }).pipe(Effect.orElseSucceed(() => Option.none<OffloadedSlice>()));
  });

  const cleanup: ToolOutputOffloadShape["cleanup"] = Effect.fn("ToolOutputOffload.cleanup")(
    function* (options = {}) {
      const nowMs = yield* Clock.currentTimeMillis;
      return yield* cleanupToolOutputOffloadDir({
        rootDir,
        nowMs,
        ...(options.ttlDays === undefined ? {} : { ttlDays: options.ttlDays }),
        ...(options.maxTotalBytes === undefined ? {} : { maxTotalBytes: options.maxTotalBytes }),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
    },
  );

  return ToolOutputOffload.of({
    offloadIfLarge,
    readOffloadedSlice,
    cleanup,
    rootDir,
  });
});

export const layer: Layer.Layer<
  ToolOutputOffload,
  never,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path | Digest.Digest
> = Layer.effect(
  ToolOutputOffload,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* makeToolOutputOffload(toolOutputOffloadDir(path, config.stateDir));
  }),
);
