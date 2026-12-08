// @effect-diagnostics nodeBuiltinImport:off - the shadow comparator validates byte-exact stream behavior and hosts an in-memory SDK child.
// @effect-diagnostics runEffectInsideEffect:off - daemon/SDK callbacks are synchronous; reporting is intentionally forked outside them.
// @effect-diagnostics tryCatchInEffectGen:off - reduced SDK consumer construction is synchronous validation-only setup.
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStringDecoder from "node:string_decoder";

import {
  query as queryClaude,
  type SDKMessage as ClaudeSdkMessage,
  type SDKUserMessage as ClaudeSdkUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as HostProcess from "@stego-dev/shared/HostProcess";

import * as Metrics from "../observability/Metrics.ts";
import * as PooldClient from "../pool/PooldClient.ts";

const BYTE_QUEUE_CAPACITY = 128;
const BYTE_QUEUE_MAX_BYTES = 8 * 1024 * 1024;
const BYTE_BATCH_CAP = 64 * 1024;
const CONSUMER_PENDING_MAX_BYTES = 8 * 1024 * 1024;
const SAMPLE_RING_CAPACITY = 8;
const DIVERGENCE_CAPACITY = 32;
const MARKER = "stego_provcore";

type PumpMessage =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "eof" }
  | { readonly kind: "close" };

export interface ClaudeShadowDivergence {
  readonly kind: string;
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly context: Readonly<Record<string, unknown>>;
}

export interface ClaudeShadowDiagnostics {
  readonly enabled: true;
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly byteChunksObserved: number;
  readonly bytesObserved: number;
  readonly byteFramesSent: number;
  readonly daemonBytesObserved: number;
  readonly daemonBatchesObserved: number;
  readonly wireLinesObserved: {
    readonly production: number;
    readonly reduced: number;
  };
  readonly sdkMessagesObserved: {
    readonly production: number;
    readonly reduced: number;
  };
  readonly eofEnqueued: boolean;
  readonly eofSent: boolean;
  readonly reducedSdkError?: string;
  readonly degradedReason?: string;
  readonly degradedContext?: unknown;
  readonly divergences: ReadonlyArray<ClaudeShadowDivergence>;
}

export interface ClaudeShadowSession {
  readonly daemonSessionId: string;
  readonly observeStdoutBytes: (chunk: Uint8Array) => void;
  readonly observeStdoutEnd: () => void;
  readonly observeSdkMessage: (message: ClaudeSdkMessage) => void;
  readonly observeSdkEnd: () => void;
  /** End the consumed-input stream explicitly when the SDK query is closed. */
  readonly endInput: () => void;
  /** Abandon validation without affecting production. */
  readonly close: Effect.Effect<void>;
  readonly awaitSettled: Effect.Effect<void>;
  readonly diagnostics: Effect.Effect<ClaudeShadowDiagnostics>;
}

const sha256Text = (text: string) =>
  NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");
const excerpt = (text: string) => text.slice(0, 256);

function canonicalizeValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (Object.is(value, -0)) return "-0";
    if (Number.isNaN(value)) return "NaN";
    return String(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeValue).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalizeValue(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(String(value));
}

interface FactSample {
  readonly ordinal: number;
  readonly head: string;
  readonly length: number;
}

class FactSink {
  private readonly hash = NodeCrypto.createHash("sha256");
  readonly samples: Array<FactSample> = [];
  count = 0;
  private finished: string | undefined;

  add(canonical: string, head = canonical) {
    if (this.finished !== undefined) throw new Error("fact sink reused after finish");
    this.count += 1;
    this.hash.update(String(canonical.length));
    this.hash.update("\0");
    this.hash.update(canonical);
    this.hash.update("\0");
    this.samples.push({ ordinal: this.count, head: excerpt(head), length: canonical.length });
    if (this.samples.length > SAMPLE_RING_CAPACITY) this.samples.shift();
  }

  finish() {
    this.finished ??= this.hash.digest("hex");
    return this.finished;
  }

  facts() {
    return { count: this.count, hash: this.finish(), tailSamples: [...this.samples] };
  }
}

const textFact = (text: string) => ({
  sha256: sha256Text(text),
  length: text.length,
  tail: text.slice(-128),
});

interface ActiveText {
  readonly stream: "assistant" | "reasoning";
  text: string;
}

interface StreamedItem {
  text: string | null;
}

/**
 * Adapter-observable Claude stream semantics. Hot input/signature deltas have no
 * consumer; text/thinking deltas concatenate until content_block_stop or the
 * authoritative assistant snapshot. Incremental timer granularity is deliberately
 * not a fact: both legacy and reduced streams are 50ms coalescing systems.
 */
class ClaudeSemanticTracker {
  readonly nonHot = new FactSink();
  readonly completions = new FactSink();
  readonly snapshots = new FactSink();
  messageCount = 0;
  private messageId: string | null = null;
  private readonly reasoningNextBlockIndex = new Map<string, number>();
  private readonly reasoningStreamBlocks = new Map<number, string>();
  private readonly reasoningSnapshotBlockIndex = new Map<string, number>();
  private readonly reasoningBlocks = new Map<string, string>();
  private readonly reasoningSnapshots = new Set<string>();
  private readonly assistantNextBlockIndex = new Map<string, number>();
  private readonly assistantStreamBlocks = new Map<number, string>();
  private readonly assistantSnapshotBlockIndex = new Map<string, number>();
  private readonly assistantStreamItems = new Map<string, StreamedItem>();
  private readonly activeText = new Map<string, ActiveText>();
  private finished = false;

  observeMessage(message: unknown) {
    if (this.finished) throw new Error("semantic tracker reused after finish");
    this.messageCount += 1;
    if (isPositiveReducibleDelta(message)) {
      this.observeHotDelta(message as ClaudeStreamEventLike);
      return;
    }
    const canonical = canonicalizeValue(message);
    this.nonHot.add(canonical);
    this.observeStateFrame(message);
  }

  observeMalformed(line: string) {
    const fact = textFact(line);
    this.nonHot.add(
      canonicalizeValue({ kind: "malformed-line", sha256: fact.sha256, length: fact.length }),
      line,
    );
  }

  finish() {
    if (this.finished) return;
    for (const [itemId, active] of this.activeText) {
      this.complete(active.stream, itemId);
    }
    this.finished = true;
  }

  private append(stream: ActiveText["stream"], itemId: string, delta: string) {
    if (delta.length === 0) return;
    const active = this.activeText.get(itemId) ?? { stream, text: "" };
    active.text += delta;
    this.activeText.set(itemId, active);
  }

  private complete(stream: ActiveText["stream"], itemId: string, finalText?: string) {
    const active = this.activeText.get(itemId);
    const fallback = stream === "reasoning" ? this.reasoningBlocks.get(itemId) : undefined;
    const text = finalText ?? active?.text ?? fallback ?? "";
    this.activeText.delete(itemId);
    if (stream === "reasoning") this.reasoningBlocks.set(itemId, text);
    const item = this.assistantStreamItems.get(itemId);
    if (stream === "assistant" && item !== undefined) item.text = text;
    if (text.length > 0) {
      const fact = textFact(text);
      this.completions.add(
        canonicalizeValue({ stream, itemId, sha256: fact.sha256, length: fact.length }),
        `${stream}:${itemId}:${fact.tail}`,
      );
    }
    return text;
  }

  private observeHotDelta(message: ClaudeStreamEventLike) {
    if (message.parent_tool_use_id !== null && message.parent_tool_use_id !== undefined) return;
    const event = message.event;
    if (event?.type !== "content_block_delta") return;
    const delta = event.delta;
    if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
      const itemId = this.reasoningStreamBlocks.get(event.index);
      if (itemId !== undefined) this.append("reasoning", itemId, delta.thinking);
    }
    if (delta?.type === "text_delta" && typeof delta.text === "string") {
      const itemId = this.assistantStreamBlocks.get(event.index);
      if (itemId !== undefined) this.append("assistant", itemId, delta.text);
    }
  }

  private observeStateFrame(message: unknown) {
    if (typeof message !== "object" || message === null) return;
    const frame = message as ClaudeStreamEventLike & {
      readonly message?: {
        readonly id?: unknown;
        readonly content?: unknown;
      };
      readonly uuid?: unknown;
      readonly parent_tool_use_id?: unknown;
    };
    if (
      frame.type === "stream_event" &&
      (frame.parent_tool_use_id === null || frame.parent_tool_use_id === undefined)
    ) {
      const event = frame.event;
      if (event?.type === "message_start") {
        const id = (event.message as { readonly id?: unknown } | undefined)?.id;
        this.messageId = typeof id === "string" ? id : null;
        this.reasoningStreamBlocks.clear();
        this.assistantStreamBlocks.clear();
        return;
      }
      if (
        event?.type === "content_block_start" &&
        this.messageId !== null &&
        typeof event.index === "number"
      ) {
        const contentBlock = event.content_block;
        if (contentBlock?.type === "thinking") {
          const index = this.reasoningNextBlockIndex.get(this.messageId) ?? 0;
          this.reasoningNextBlockIndex.set(this.messageId, index + 1);
          const itemId = `${this.messageId}:thinking:${index}`;
          this.reasoningStreamBlocks.set(event.index, itemId);
          this.reasoningBlocks.set(itemId, this.reasoningBlocks.get(itemId) ?? "");
          if (typeof contentBlock.thinking === "string") {
            this.append("reasoning", itemId, contentBlock.thinking);
          }
        }
        if (contentBlock?.type === "text") {
          const index = this.assistantNextBlockIndex.get(this.messageId) ?? 0;
          this.assistantNextBlockIndex.set(this.messageId, index + 1);
          const itemId = `${this.messageId}:text:${index}`;
          this.assistantStreamBlocks.set(event.index, itemId);
          this.assistantStreamItems.set(itemId, { text: null });
          if (typeof contentBlock.text === "string") {
            this.append("assistant", itemId, contentBlock.text);
          }
        }
        return;
      }
      if (event?.type === "content_block_stop" && typeof event.index === "number") {
        const reasoningItemId = this.reasoningStreamBlocks.get(event.index);
        if (reasoningItemId !== undefined) {
          this.complete("reasoning", reasoningItemId);
          this.reasoningStreamBlocks.delete(event.index);
        }
        const textItemId = this.assistantStreamBlocks.get(event.index);
        if (textItemId !== undefined) {
          this.complete("assistant", textItemId);
          this.assistantStreamBlocks.delete(event.index);
        }
      }
      return;
    }

    if (
      frame.type !== "assistant" ||
      (frame.parent_tool_use_id !== null && frame.parent_tool_use_id !== undefined) ||
      typeof frame.uuid !== "string" ||
      this.reasoningSnapshots.has(frame.uuid)
    ) {
      return;
    }
    this.reasoningSnapshots.add(frame.uuid);
    const assistantMessage = frame.message;
    const messageId = typeof assistantMessage?.id === "string" ? assistantMessage.id : "";
    const content = Array.isArray(assistantMessage?.content) ? assistantMessage.content : [];
    const unstreamedSnapshotText: Array<unknown> = [];
    let streamedSnapshotReply: unknown = null;
    for (const blockUnknown of content) {
      if (typeof blockUnknown !== "object" || blockUnknown === null) continue;
      const block = blockUnknown as {
        readonly type?: unknown;
        readonly text?: unknown;
        readonly thinking?: unknown;
      };
      if (block.type === "text") {
        const index = this.assistantSnapshotBlockIndex.get(messageId) ?? 0;
        this.assistantSnapshotBlockIndex.set(messageId, index + 1);
        const itemId = `${messageId}:text:${index}`;
        const streamed = this.assistantStreamItems.get(itemId);
        const blockText = typeof block.text === "string" ? block.text : "";
        if (streamed === undefined) {
          const fact = textFact(blockText);
          unstreamedSnapshotText.push({ sha256: fact.sha256, length: fact.length });
        } else {
          const text =
            streamed.text !== null && (blockText.length === 0 || blockText === streamed.text)
              ? streamed.text
              : this.complete("assistant", itemId, ...(blockText.length > 0 ? [blockText] : []));
          streamed.text = text;
          if (text.length > 0) {
            const fact = textFact(text);
            streamedSnapshotReply = { itemId, sha256: fact.sha256, length: fact.length };
          }
        }
        continue;
      }
      if (block.type === "thinking") {
        const index = this.reasoningSnapshotBlockIndex.get(messageId) ?? 0;
        this.reasoningSnapshotBlockIndex.set(messageId, index + 1);
        const itemId = `${messageId}:thinking:${index}`;
        this.reasoningBlocks.set(itemId, this.reasoningBlocks.get(itemId) ?? "");
        const blockThinking = typeof block.thinking === "string" ? block.thinking : "";
        const fallback = this.reasoningBlocks.get(itemId) ?? "";
        const finalText = blockThinking.length > 0 ? blockThinking : fallback;
        this.complete("reasoning", itemId, ...(finalText.length > 0 ? [finalText] : []));
      }
    }
    this.snapshots.add(
      canonicalizeValue({
        uuid: frame.uuid,
        messageId,
        unstreamedSnapshotText,
        streamedSnapshotReply,
      }),
      `assistant:${messageId}:${frame.uuid}`,
    );
  }
}

interface ClaudeStreamEventLike {
  readonly type?: unknown;
  readonly parent_tool_use_id?: unknown;
  readonly event?: {
    readonly type?: unknown;
    readonly index?: any;
    readonly message?: unknown;
    readonly content_block?: {
      readonly type?: unknown;
      readonly text?: unknown;
      readonly thinking?: unknown;
    };
    readonly delta?: {
      readonly type?: unknown;
      readonly text?: unknown;
      readonly thinking?: unknown;
      readonly partial_json?: unknown;
      readonly signature?: unknown;
    };
  };
  readonly [MARKER]?: unknown;
}

function isPositiveReducibleDelta(message: unknown): message is ClaudeStreamEventLike {
  if (typeof message !== "object" || message === null) return false;
  const frame = message as ClaudeStreamEventLike;
  if (frame.type !== "stream_event") return false;
  if (frame.parent_tool_use_id !== null && frame.parent_tool_use_id !== undefined) return false;
  if (Object.hasOwn(frame, MARKER)) {
    const marker = frame[MARKER];
    if (
      typeof marker !== "object" ||
      marker === null ||
      Reflect.get(marker, "coalesced") !== true
    ) {
      return false;
    }
  }
  const event = frame.event;
  if (
    event?.type !== "content_block_delta" ||
    typeof event.index !== "number" ||
    !Number.isSafeInteger(event.index)
  ) {
    return false;
  }
  const delta = event.delta;
  if (typeof delta !== "object" || delta === null) return false;
  if (delta.type === "text_delta") return typeof delta.text === "string";
  if (delta.type === "thinking_delta") return typeof delta.thinking === "string";
  if (delta.type === "input_json_delta") return typeof delta.partial_json === "string";
  if (delta.type === "signature_delta") return typeof delta.signature === "string";
  return false;
}

/** Node-readline-compatible line framing (LF, CR, and cross-chunk CRLF) plus SDK JSON.parse skip semantics. */
class ClaudeWireSemanticTracker {
  readonly messages = new ClaudeSemanticTracker();
  private readonly decoder = new NodeStringDecoder.StringDecoder("utf8");
  private line = "";
  private skipLfAfterCr = false;
  private ended = false;

  write(bytes: Uint8Array) {
    if (this.ended) throw new Error("wire tracker reused after end");
    this.consume(this.decoder.write(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
  }

  end() {
    if (this.ended) return;
    this.consume(this.decoder.end());
    if (this.line.length > 0) this.processLine(this.line);
    this.line = "";
    this.ended = true;
    this.messages.finish();
  }

  private consume(text: string) {
    for (const char of text) {
      if (this.skipLfAfterCr) {
        this.skipLfAfterCr = false;
        if (char === "\n") continue;
      }
      if (char === "\r") {
        this.processLine(this.line);
        this.line = "";
        this.skipLfAfterCr = true;
      } else if (char === "\n") {
        this.processLine(this.line);
        this.line = "";
      } else {
        this.line += char;
      }
    }
  }

  private processLine(line: string) {
    if (line.trim().length === 0) return;
    try {
      this.messages.observeMessage(JSON.parse(line));
    } catch {
      this.messages.observeMalformed(line);
    }
  }
}

class MemoryClaudeChild extends NodeEvents.EventEmitter {
  readonly stdin = new NodeStream.PassThrough();
  readonly stdout = new NodeStream.PassThrough({ highWaterMark: 1024 * 1024 });
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private stdinBuffer = "";

  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer) => this.handleStdin(chunk));
    this.stdout.on("end", () => {
      queueMicrotask(() => {
        if (!this.killed) {
          this.killed = true;
          this.exitCode = 0;
          this.emit("exit", 0, null);
        }
      });
    });
  }

  private handleStdin(chunk: Buffer) {
    this.stdinBuffer += chunk.toString("utf8");
    for (;;) {
      const newline = this.stdinBuffer.indexOf("\n");
      if (newline === -1) return;
      const line = this.stdinBuffer.slice(0, newline);
      this.stdinBuffer = this.stdinBuffer.slice(newline + 1);
      if (!line.trim()) continue;
      let frame: {
        readonly type?: unknown;
        readonly request_id?: unknown;
        readonly request?: { readonly subtype?: unknown };
      };
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      if (frame.type !== "control_request" || typeof frame.request_id !== "string") continue;
      const subtype = frame.request?.subtype;
      this.stdout.write(
        JSON.stringify({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: frame.request_id,
            response:
              subtype === "initialize"
                ? {
                    commands: [],
                    hook_on_failure_supported: true,
                    plugins_applied: true,
                    account: {},
                  }
                : {},
          },
        }) + "\n",
      );
    }
  }

  kill(signal: NodeJS.Signals = "SIGTERM") {
    if (this.killed) return false;
    this.killed = true;
    this.signalCode = signal;
    queueMicrotask(() => this.emit("exit", null, signal));
    return true;
  }
}

async function* shadowPrompt(): AsyncGenerator<ClaudeSdkUserMessage> {
  yield {
    type: "user",
    message: { role: "user", content: "claude provcore shadow" },
    parent_tool_use_id: null,
    uuid: "11111111-1111-4111-8111-111111111111",
  };
}

interface ReducedSdkConsumerOptions {
  readonly onMessage: (message: ClaudeSdkMessage) => void;
  readonly onError: (error: string) => void;
  readonly onDone: () => void;
  readonly onBacklog: (pendingBytes: number) => void;
}

class ReducedSdkConsumer {
  private readonly child = new MemoryClaudeChild();
  private readonly pending: Array<Uint8Array> = [];
  private pendingBytes = 0;
  private ready = false;
  private inputEnded = false;
  private flushing = false;
  private outputOpen = true;
  private reportedError: string | undefined;
  private readonly home: string;
  private readonly initialization: Promise<unknown>;
  private readonly queryRuntime: ReturnType<typeof queryClaude>;
  private readonly options: ReducedSdkConsumerOptions;

  constructor(options: ReducedSdkConsumerOptions) {
    this.options = options;
    this.home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-claude-shadow-"));
    this.queryRuntime = queryClaude({
      prompt: shadowPrompt(),
      options: {
        model: "claude-sonnet-4-6",
        tools: [],
        permissionMode: "bypassPermissions",
        includePartialMessages: true,
        pathToClaudeCodeExecutable: process.execPath,
        spawnClaudeCodeProcess: () => this.child,
        env: { ...process.env, CLAUDE_CONFIG_DIR: this.home },
      },
    });
    this.initialization = this.queryRuntime.initializationResult();
    void this.initialization.then(
      () => {
        this.ready = true;
        void this.flushWrites();
      },
      (cause) => this.recordError(cause),
    );
    const queryRuntime = this.queryRuntime;
    const consumerOptions = this.options;
    void (async () => {
      try {
        for await (const message of queryRuntime) {
          try {
            consumerOptions.onMessage(message);
          } catch (cause) {
            this.recordError(cause);
          }
        }
      } catch (cause) {
        this.recordError(cause);
      } finally {
        await this.close();
        consumerOptions.onDone();
      }
    })();
  }

  get error() {
    return this.reportedError;
  }

  write(bytes: Uint8Array) {
    if (!this.outputOpen) return;
    if (this.pendingBytes + bytes.byteLength > CONSUMER_PENDING_MAX_BYTES) {
      this.options.onBacklog(this.pendingBytes);
      return;
    }
    this.pending.push(bytes);
    this.pendingBytes += bytes.byteLength;
    void this.flushWrites();
  }

  end() {
    this.inputEnded = true;
    void this.flushWrites();
  }

  async close() {
    if (!this.outputOpen) return;
    this.outputOpen = false;
    try {
      this.child.stdout.end();
    } catch {}
    try {
      await Promise.resolve(this.queryRuntime.close?.());
    } catch {}
    try {
      await this.queryRuntime[Symbol.asyncDispose]?.();
    } catch {}
    try {
      NodeFS.rmSync(this.home, { recursive: true, force: true });
    } catch {}
  }

  private recordError(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (this.reportedError === undefined) {
      this.reportedError = message;
      this.options.onError(message);
    }
    this.end();
  }

  private async flushWrites() {
    if (this.flushing || !this.outputOpen) return;
    this.flushing = true;
    try {
      await this.initialization;
      if (!this.ready) return;
      while (this.pending.length > 0) {
        const chunk = this.pending.shift()!;
        this.pendingBytes -= chunk.byteLength;
        this.child.stdout.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      }
      if (this.inputEnded) this.child.stdout.end();
    } catch (cause) {
      this.recordError(cause);
    } finally {
      this.flushing = false;
    }
  }
}

interface SessionState {
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly queue: Queue.Queue<PumpMessage>;
  readonly settled: Deferred.Deferred<void>;
  readonly stopPump: Deferred.Deferred<void>;
  readonly wireProduction: ClaudeWireSemanticTracker;
  readonly wireReduced: ClaudeWireSemanticTracker;
  readonly sdkProduction: ClaudeSemanticTracker;
  readonly sdkReduced: ClaudeSemanticTracker;
  readonly consumerDone: Deferred.Deferred<void>;
  reportDivergence: (kind: string, context: Readonly<Record<string, unknown>>) => void;
  reportDegraded: (reason: string, context?: Readonly<Record<string, unknown>>) => void;
  reducedConsumer: ReducedSdkConsumer | undefined;
  byteChunksObserved: number;
  bytesObserved: number;
  queuedBytes: number;
  byteFramesSent: number;
  daemonBytesObserved: number;
  daemonBatchesObserved: number;
  eofSent: boolean;
  productionEofEnqueued: boolean;
  productionInputFinalized: boolean;
  productionSdkFinalized: boolean;
  daemonFinalized: boolean;
  expectedBatchSeq: number;
  reducedSdkError?: string;
  degradedReason?: string;
  degradedContext?: unknown;
  finished: boolean;
  divergences: Array<ClaudeShadowDivergence>;
}

const compareFactSink = (
  state: SessionState,
  plane: "wire" | "sdk",
  name: "nonHot" | "completions" | "snapshots",
  production: FactSink,
  reduced: FactSink,
) => {
  const expected = production.facts();
  const actual = reduced.facts();
  if (expected.hash !== actual.hash || expected.count !== actual.count) {
    state.reportDivergence(`${plane}-${name}-mismatch`, {
      productionCount: expected.count,
      reducedCount: actual.count,
      productionHash: expected.hash,
      reducedHash: actual.hash,
      productionTail: expected.tailSamples,
      reducedTail: actual.tailSamples,
    });
  }
};

const finalizeComparison = Effect.fnUntraced(function* (state: SessionState) {
  if (
    state.finished ||
    state.degradedReason !== undefined ||
    !state.productionInputFinalized ||
    !state.productionSdkFinalized ||
    !state.daemonFinalized
  ) {
    return;
  }
  const consumerWait = Deferred.await(state.consumerDone).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () =>
        Effect.sync(() => {
          state.reportDegraded("reduced-sdk-consumer-timeout");
        }),
    }),
  );
  yield* consumerWait;
  if (state.finished || state.degradedReason !== undefined) return;
  state.wireProduction.end();
  state.wireReduced.end();
  state.sdkProduction.finish();
  state.sdkReduced.finish();
  compareFactSink(
    state,
    "wire",
    "nonHot",
    state.wireProduction.messages.nonHot,
    state.wireReduced.messages.nonHot,
  );
  compareFactSink(
    state,
    "wire",
    "completions",
    state.wireProduction.messages.completions,
    state.wireReduced.messages.completions,
  );
  compareFactSink(
    state,
    "wire",
    "snapshots",
    state.wireProduction.messages.snapshots,
    state.wireReduced.messages.snapshots,
  );
  compareFactSink(state, "sdk", "nonHot", state.sdkProduction.nonHot, state.sdkReduced.nonHot);
  compareFactSink(
    state,
    "sdk",
    "completions",
    state.sdkProduction.completions,
    state.sdkReduced.completions,
  );
  compareFactSink(
    state,
    "sdk",
    "snapshots",
    state.sdkProduction.snapshots,
    state.sdkReduced.snapshots,
  );
  if (state.reducedSdkError !== undefined) {
    state.reportDivergence("reduced-sdk-consumption-error", { error: state.reducedSdkError });
  }
  state.finished = true;
  yield* Deferred.succeed(state.settled, undefined).pipe(Effect.asVoid);
});

const diagnosticsOf = (state: SessionState): ClaudeShadowDiagnostics => ({
  enabled: true,
  providerSessionId: state.providerSessionId,
  daemonSessionId: state.daemonSessionId,
  byteChunksObserved: state.byteChunksObserved,
  bytesObserved: state.bytesObserved,
  byteFramesSent: state.byteFramesSent,
  daemonBytesObserved: state.daemonBytesObserved,
  daemonBatchesObserved: state.daemonBatchesObserved,
  wireLinesObserved: {
    production: state.wireProduction.messages.messageCount,
    reduced: state.wireReduced.messages.messageCount,
  },
  sdkMessagesObserved: {
    production: state.sdkProduction.messageCount,
    reduced: state.sdkReduced.messageCount,
  },
  eofEnqueued: state.productionEofEnqueued,
  eofSent: state.eofSent,
  ...(state.reducedSdkError === undefined ? {} : { reducedSdkError: state.reducedSdkError }),
  ...(state.degradedReason === undefined ? {} : { degradedReason: state.degradedReason }),
  ...(state.degradedContext === undefined ? {} : { degradedContext: state.degradedContext }),
  divergences: [...state.divergences],
});

const guardObservation = (state: SessionState, operation: string, observe: () => void) => {
  if (state.finished || state.degradedReason !== undefined) return;
  try {
    observe();
  } catch (cause) {
    try {
      state.reportDegraded("shadow-observation-failure", {
        operation,
        cause: cause instanceof Error ? cause.message : String(cause),
      });
    } catch {
      // Validation-only: even degradation reporting must not escape into production.
    }
  }
};

const observeDaemonBatch = (
  state: SessionState,
  batchSeq: number,
  events: ReadonlyArray<unknown>,
) => {
  if (state.degradedReason !== undefined || state.daemonFinalized) return;
  if (batchSeq !== state.expectedBatchSeq) {
    state.reportDivergence("daemon-batch-seq-gap", {
      expectedBatchSeq: state.expectedBatchSeq,
      actualBatchSeq: batchSeq,
    });
    state.reportDegraded("daemon-wire-loss", {
      expectedBatchSeq: state.expectedBatchSeq,
      batchSeq,
    });
    return;
  }
  state.expectedBatchSeq += 1;
  state.daemonBatchesObserved += 1;
  for (const [eventIndex, event] of events.entries()) {
    if (typeof event !== "object" || event === null) {
      state.reportDivergence("daemon-event-shape", { batchSeq, eventIndex });
      continue;
    }
    const kind = Reflect.get(event, "kind");
    if (kind === "wireBytes") {
      const bytesBase64 = Reflect.get(event, "bytesBase64");
      if (typeof bytesBase64 !== "string") {
        state.reportDivergence("daemon-wirebytes-shape", { batchSeq, eventIndex });
        continue;
      }
      const bytes = Buffer.from(bytesBase64, "base64");
      state.daemonBytesObserved += bytes.byteLength;
      state.wireReduced.write(bytes);
      state.reducedConsumer?.write(bytes);
      continue;
    }
    if (kind === "terminated") {
      state.daemonFinalized = true;
      state.wireReduced.end();
      state.reducedConsumer?.end();
      continue;
    }
    state.reportDivergence("daemon-event-unknown-kind", { batchSeq, eventIndex, kind });
  }
};

/** Observe production data emissions without adding a listener or changing flowing state. */
export const tapClaudeStdoutEmissions = (
  stdout: NodeJS.ReadableStream & {
    emit: (event: string | symbol, ...args: ReadonlyArray<unknown>) => boolean;
  },
  observeBytes: (chunk: Uint8Array) => void,
  observeEnd: () => void,
  onObserverError: (cause: unknown) => void,
) => {
  const original = stdout.emit;
  stdout.emit = function (this: unknown, event: string | symbol, ...args: ReadonlyArray<unknown>) {
    const emitted = original.apply(this, [event, ...args]);
    try {
      if (event === "data") {
        const chunk = args[0];
        if (chunk instanceof Uint8Array) observeBytes(chunk);
        else if (typeof chunk === "string") observeBytes(Buffer.from(chunk, "utf8"));
      } else if (event === "end") {
        observeEnd();
      }
    } catch (cause) {
      onObserverError(cause);
    }
    return emitted;
  } as typeof stdout.emit;
  return () => {
    if (stdout.emit !== original) stdout.emit = original;
  };
};

export interface ClaudeIngestionShadowService {
  readonly openClaudeSession: (input: {
    readonly providerSessionId: string;
  }) => Effect.Effect<Option.Option<ClaudeShadowSession>>;
}

export class ClaudeIngestionShadow extends Context.Service<
  ClaudeIngestionShadow,
  ClaudeIngestionShadowService
>()("stego/provider/ClaudeIngestionShadow") {}

const makeSessionState = Effect.fnUntraced(function* (
  providerSessionId: string,
  daemonSessionId: string,
  onDegraded: (state: SessionState) => void,
) {
  const queue = yield* Queue.bounded<PumpMessage>(BYTE_QUEUE_CAPACITY);
  const settled = yield* Deferred.make<void>();
  const stopPump = yield* Deferred.make<void>();
  const consumerDone = yield* Deferred.make<void>();
  const state: SessionState = {
    providerSessionId,
    daemonSessionId,
    queue,
    settled,
    stopPump,
    wireProduction: new ClaudeWireSemanticTracker(),
    wireReduced: new ClaudeWireSemanticTracker(),
    sdkProduction: new ClaudeSemanticTracker(),
    sdkReduced: new ClaudeSemanticTracker(),
    consumerDone,
    reportDivergence: undefined as never,
    reportDegraded: undefined as never,
    reducedConsumer: undefined,
    byteChunksObserved: 0,
    bytesObserved: 0,
    queuedBytes: 0,
    byteFramesSent: 0,
    daemonBytesObserved: 0,
    daemonBatchesObserved: 0,
    eofSent: false,
    productionEofEnqueued: false,
    productionInputFinalized: false,
    productionSdkFinalized: false,
    daemonFinalized: false,
    expectedBatchSeq: 1,
    finished: false,
    divergences: [],
  };

  const completeSettled = () =>
    Effect.suspend(() => {
      if (state.finished) return Effect.void;
      state.finished = true;
      return Deferred.succeed(settled, undefined).pipe(Effect.asVoid);
    });

  state.reportDivergence = (kind, context) => {
    if (state.degradedReason !== undefined) return;
    const divergence: ClaudeShadowDivergence = {
      kind,
      providerSessionId,
      daemonSessionId,
      context,
    };
    if (state.divergences.length < DIVERGENCE_CAPACITY) state.divergences.push(divergence);
    Effect.runFork(
      Effect.andThen(
        Metrics.increment(Metrics.provcoreShadowClaudeDivergencesTotal, { kind }),
        Effect.logWarning("Provcore Claude shadow divergence", divergence),
      ),
    );
  };

  state.reportDegraded = (reason, context = {}) => {
    if (state.degradedReason !== undefined) return;
    state.degradedReason = reason;
    state.degradedContext = context;
    Effect.runFork(
      Effect.andThen(
        Metrics.increment(Metrics.provcoreShadowClaudeDegradedTotal, { reason }),
        Effect.logWarning("Provcore Claude shadow degraded", {
          providerSessionId,
          daemonSessionId,
          reason,
          ...context,
        }),
      ),
    );
    Effect.runFork(Deferred.succeed(stopPump, undefined));
    onDegraded(state);
    void state.reducedConsumer?.close();
    Effect.runFork(completeSettled());
  };

  try {
    state.reducedConsumer = new ReducedSdkConsumer({
      onMessage: (message) =>
        guardObservation(state, "reduced-sdk-message", () => {
          state.sdkReduced.observeMessage(message);
        }),
      onError: (error) => {
        state.reducedSdkError = error;
      },
      onDone: () => {
        Effect.runFork(Deferred.succeed(consumerDone, undefined));
      },
      onBacklog: (pendingBytes) => {
        state.reportDegraded("reduced-sdk-consumer-backlog-limit", {
          pendingBytes,
          maxBytes: CONSUMER_PENDING_MAX_BYTES,
        });
      },
    });
  } catch (cause) {
    state.reportDegraded("reduced-sdk-consumer-unavailable", {
      cause: cause instanceof Error ? cause.message : String(cause),
    });
    Effect.runFork(Deferred.succeed(consumerDone, undefined));
  }

  return state;
});

/** Opt-in pure shadow for the Claude byte ingestion plane. Daemon output is never fed back into production. */
export const layer = Layer.effect(
  ClaudeIngestionShadow,
  Effect.gen(function* () {
    const layerEnvironment = yield* HostProcess.Environment;
    if (layerEnvironment.STEGO_PROVCORE_CLAUDE_MODE !== "shadow") {
      return ClaudeIngestionShadow.of({
        openClaudeSession: Effect.fn("ClaudeIngestionShadow.openClaudeSession.disabled")(
          () => Effect.succeedNone,
        ),
      });
    }

    const sessions = new Map<string, SessionState>();
    let nextDaemonSession = 1;
    const degradeAll = (reason: string, message: string) => {
      for (const state of sessions.values()) {
        state.reportDegraded(reason, { message });
      }
    };

    const poold = yield* PooldClient.make({
      onProvEvents: (sessionId, batchSeq, events) =>
        Effect.sync(() => {
          const state = sessions.get(sessionId);
          if (state === undefined) return;
          guardObservation(state, "daemon-batch", () => {
            observeDaemonBatch(state, batchSeq, events);
          });
          if (state.daemonFinalized) {
            sessions.delete(sessionId);
            Effect.runFork(finalizeComparison(state));
          }
        }),
      onUncorrelatedError: (message) =>
        Effect.sync(() => degradeAll("daemon-uncorrelated-error", message)),
      onSessionInvalidated: (error) =>
        Effect.sync(() => degradeAll("daemon-exited", error.message)),
    });

    const pumpSession = Effect.fnUntraced(function* (state: SessionState) {
      const capabilities = yield* poold.capabilities;
      if (!capabilities.includes("provcore")) {
        state.reportDegraded("daemon-missing-provcore-capability", { capabilities });
        return;
      }
      yield* poold.provOpen({
        sessionId: state.daemonSessionId,
        provider: "claude-stream-json",
        mode: "reducer",
        config: { flushIntervalMs: 50, batchByteCap: 256 * 1024, batchEventCap: 256 },
      });
      let nextSeq = 0;
      for (;;) {
        const stopped: PumpMessage = { kind: "close" };
        const first = yield* Effect.race(
          Queue.take(state.queue),
          Deferred.await(state.stopPump).pipe(Effect.as(stopped)),
        );
        const byteParts: Array<Uint8Array> = [];
        let totalBytes = 0;
        let terminal: PumpMessage | undefined;
        const addMessage = (message: PumpMessage) => {
          if (message.kind === "bytes" && totalBytes < BYTE_BATCH_CAP) {
            byteParts.push(message.bytes);
            totalBytes += message.bytes.byteLength;
            state.queuedBytes -= message.bytes.byteLength;
          } else if (message.kind !== "bytes") {
            terminal = message;
          }
        };
        addMessage(first);
        for (;;) {
          if (terminal !== undefined || totalBytes >= BYTE_BATCH_CAP) break;
          const next = yield* Queue.poll(state.queue);
          if (Option.isNone(next)) break;
          addMessage(next.value);
        }
        if (byteParts.length > 0) {
          const bytes =
            byteParts.length === 1
              ? Buffer.from(
                  byteParts[0]!.buffer,
                  byteParts[0]!.byteOffset,
                  byteParts[0]!.byteLength,
                )
              : Buffer.concat(
                  byteParts.map((part) =>
                    Buffer.from(part.buffer, part.byteOffset, part.byteLength),
                  ),
                );
          yield* poold.provInBytes({
            sessionId: state.daemonSessionId,
            seq: nextSeq,
            bytesBase64: bytes.toString("base64"),
          });
          nextSeq += 1;
          state.byteFramesSent += 1;
        }
        if (terminal?.kind === "eof") {
          yield* poold.provInEof(state.daemonSessionId);
          state.eofSent = true;
          return;
        }
        if (terminal?.kind === "close") {
          yield* poold.provClose(state.daemonSessionId).pipe(Effect.ignore);
          return;
        }
      }
    });

    const openClaudeSession = Effect.fn("ClaudeIngestionShadow.openClaudeSession")(
      function* (input: { readonly providerSessionId: string }) {
        const daemonSessionId = `claude-shadow-${input.providerSessionId}-${nextDaemonSession++}`;
        const state = yield* makeSessionState(
          input.providerSessionId,
          daemonSessionId,
          (degraded) => {
            sessions.delete(degraded.daemonSessionId);
          },
        );
        sessions.set(daemonSessionId, state);

        const enqueue = (message: PumpMessage) => {
          if (state.degradedReason !== undefined || state.finished) return;
          if (
            message.kind === "bytes" &&
            state.queuedBytes + message.bytes.byteLength > BYTE_QUEUE_MAX_BYTES
          ) {
            state.reportDegraded("byte-queue-full", {
              capacity: BYTE_QUEUE_CAPACITY,
              maxBytes: BYTE_QUEUE_MAX_BYTES,
              queuedBytes: state.queuedBytes,
            });
            return;
          }
          if (!Queue.offerUnsafe(state.queue, message)) {
            state.reportDegraded("byte-queue-full", {
              capacity: BYTE_QUEUE_CAPACITY,
              maxBytes: BYTE_QUEUE_MAX_BYTES,
              queuedBytes: state.queuedBytes,
            });
            return;
          }
          if (message.kind === "bytes") state.queuedBytes += message.bytes.byteLength;
        };

        yield* pumpSession(state).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              state.reportDegraded("daemon-pump-failure", { cause: cause.toString() });
            }),
          ),
          Effect.forkDetach,
        );

        const enqueueEof = () => {
          if (!state.productionEofEnqueued) {
            state.productionEofEnqueued = true;
            enqueue({ kind: "eof" });
          }
          state.productionInputFinalized = true;
          Effect.runFork(finalizeComparison(state));
        };

        const session: ClaudeShadowSession = {
          daemonSessionId,
          observeStdoutBytes: (chunk) => {
            guardObservation(state, "production-stdout-bytes", () => {
              state.byteChunksObserved += 1;
              state.bytesObserved += chunk.byteLength;
              state.wireProduction.write(chunk);
              enqueue({ kind: "bytes", bytes: chunk });
            });
          },
          observeStdoutEnd: () => {
            guardObservation(state, "production-stdout-end", enqueueEof);
          },
          observeSdkMessage: (message) => {
            guardObservation(state, "production-sdk-message", () => {
              state.sdkProduction.observeMessage(message);
            });
          },
          observeSdkEnd: () => {
            guardObservation(state, "production-sdk-end", () => {
              state.productionSdkFinalized = true;
              Effect.runFork(finalizeComparison(state));
            });
          },
          endInput: () => {
            guardObservation(state, "production-input-end", () => {
              enqueueEof();
              state.productionSdkFinalized = true;
              Effect.runFork(finalizeComparison(state));
            });
          },
          close: Effect.sync(() => {
            if (!state.productionEofEnqueued) enqueue({ kind: "close" });
            Effect.runFork(Deferred.succeed(state.stopPump, undefined));
            void state.reducedConsumer?.close();
          }),
          awaitSettled: Deferred.await(state.settled),
          diagnostics: Effect.sync(() => diagnosticsOf(state)),
        };
        return Option.some(session);
      },
    );

    return ClaudeIngestionShadow.of({ openClaudeSession });
  }),
);
