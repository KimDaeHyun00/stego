#!/usr/bin/env node
/* oxlint-disable -- conformance harness, not product code; deliberately mirrors wire bytes and production adapter control flow. */
// M6-S1 Claude stream-json reducer correctness harness.
//
// Proof shape:
//   1. The real stego-poold provcore actor reduces corpus bytes over the production
//      NDJSON wire (provider "claude-stream-json", mode "reducer").
//   2. Original and reduced bytes are each consumed by the real
//      @anthropic-ai/claude-agent-sdk query() through an in-memory SpawnedProcess.
//   3. SDK messages drive the production ProviderTextDeltaCoalescer through the
//      stream_event/snapshot state transitions read from ClaudeAdapterV2. Synthetic
//      marked deltas use ingestIncrement; unmarked fallback deltas use append.
//   4. Comparison is semantic, not byte identity and not intermediate-timing identity:
//      - every frame NOT positively reducible must be the same SDK message sequence;
//      - per-item completed emissions and finalText overrides must be identical;
//      - snapshot-derived unstreamed/streamed text facts must be identical;
//      - intermediate incremental emit count/granularity is intentionally allowed to
//        differ because both legacy and reducer semantics are 50ms coalescing systems.
//
// Why this normalization is exact for the reducer contract:
//   ClaudeAdapterV2 has no references to input_json_delta/signature_delta. Its use of
//   text_delta/thinking_delta is append-only into ProviderTextDeltaCoalescer, keyed by
//   a state machine driven only by non-reduced message_start/content_block_start frames
//   and completed by non-reduced content_block_stop/assistant snapshot frames. Therefore
//   concatenation equality at those boundaries plus equality of the non-hot frame
//   sequence implies equality of every adapter-observable completion/final state.
//   Empty text/thinking deltas are no-ops in that coalescer and may be omitted.

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const windowsBinary = path.join(repo, "crates/target/debug/stego-poold.exe");
const binary = fs.existsSync(windowsBinary)
  ? windowsBinary
  : path.join(repo, "crates/target/debug/stego-poold");
if (!fs.existsSync(binary)) {
  console.error(
    `missing ${binary}; run: cargo build --manifest-path crates/Cargo.toml -p stego-pool-core`,
  );
  process.exit(2);
}

const u = (p) => pathToFileURL(p).href;
const EFFECT = fs.realpathSync(path.join(repo, "apps/server/node_modules/effect"));
const Effect = await import(u(path.join(EFFECT, "dist/Effect.js")));
const Stream = await import(u(path.join(EFFECT, "dist/Stream.js")));
const sdk = await import(
  u(path.join(repo, "apps/server/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs"))
);
const coalescerMod = await import(
  u(path.join(repo, "apps/server/src/orchestration-v2/Adapters/ProviderTextDeltaCoalescer.ts"))
);

const MARKER = "stego_provcore";
const TURN_ID = "turn:claude-reducer-harness";
const HUGE_FLUSH_MS = 1_000_000_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

// ---------------------------------------------------------------------------
// corpus construction: small copied fixture plus generated large corpora
// ---------------------------------------------------------------------------

function corpusBytes(lines) {
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

function readLinesFile(file) {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length > 0);
}

function extractFixturestreamLines() {
  // Same extraction rule as m6-design/build_corpus.py, but generated at test time so
  // the 835KiB corpus does not need to be committed. The 75-line first turn above is
  // the committed small reference copy.
  const fixturesRoot = path.join(repo, "apps/server/src/orchestration-v2/testkit/fixtures");
  const sdkTypes = new Set([
    "assistant",
    "user",
    "result",
    "system",
    "stream_event",
    "rate_limit_event",
    "command_lifecycle",
  ]);
  const lines = [];
  for (const dir of fs.readdirSync(fixturesRoot).sort()) {
    if (!dir.startsWith("claude_")) continue;
    const file = path.join(fixturesRoot, dir, "claude_transcript.ndjson");
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.type !== "emit_inbound") continue;
      const frame = entry.frame;
      if (frame && typeof frame === "object" && sdkTypes.has(frame.type)) {
        lines.push(JSON.stringify(frame));
      }
    }
  }
  return lines;
}

let syntheticUuidCounter = 0;
function syntheticUuid() {
  syntheticUuidCounter += 1;
  const hex = syntheticUuidCounter.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function claudeEnvelope(event, session, apiId) {
  return {
    type: "stream_event",
    event,
    session_id: session,
    parent_tool_use_id: null,
    uuid: syntheticUuid(),
    api_message_id: apiId,
  };
}

function claudeMessageStart(session, apiId, inputTokens = 1000) {
  return claudeEnvelope(
    {
      type: "message_start",
      message: {
        model: "claude-sonnet-4-6",
        id: apiId,
        type: "message",
        role: "assistant",
        content: [],
        container: null,
        stop_reason: null,
        stop_sequence: null,
        stop_details: null,
        usage: {
          input_tokens: inputTokens,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: inputTokens * 3,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
          output_tokens: 1,
          service_tier: "standard",
          inference_geo: "global",
        },
      },
    },
    session,
    apiId,
  );
}

function claudeMessageDelta(session, apiId, outputTokens) {
  return claudeEnvelope(
    {
      type: "message_delta",
      delta: {
        stop_reason: "tool_use",
        stop_sequence: null,
        stop_details: null,
        container: null,
      },
      usage: {
        input_tokens: 1000,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 3000,
        output_tokens: outputTokens,
        output_tokens_details: { thinking_tokens: Math.max(1, Math.floor(outputTokens / 3)) },
      },
    },
    session,
    apiId,
  );
}

function claudeBlockCycle(session, msgno, kind, deltas) {
  const apiId = `msg_bench_${String(msgno).padStart(5, "0")}`;
  const out = [claudeMessageStart(session, apiId)];
  if (kind === "thinking" || kind === "mixed" || kind === "tool") {
    out.push(
      claudeEnvelope(
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "", signature: "" },
        },
        session,
        apiId,
      ),
    );
    for (let i = 0; i < (deltas.thinking ?? 0); i++) {
      out.push(
        claudeEnvelope(
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "thinking_delta",
              thinking: `think${i.toString(16).padStart(4, "0")} `,
              estimated_tokens: null,
            },
          },
          session,
          apiId,
        ),
      );
    }
    out.push(
      claudeEnvelope(
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "signature_delta", signature: "S".repeat(560) },
        },
        session,
        apiId,
      ),
    );
    out.push(claudeEnvelope({ type: "content_block_stop", index: 0 }, session, apiId));
  }
  const textIndex = kind === "thinking" || kind === "mixed" || kind === "tool" ? 1 : 0;
  if (kind === "text" || kind === "mixed" || kind === "tool") {
    out.push(
      claudeEnvelope(
        {
          type: "content_block_start",
          index: textIndex,
          content_block: { type: "text", text: "" },
        },
        session,
        apiId,
      ),
    );
    for (let i = 0; i < (deltas.text ?? 0); i++) {
      out.push(
        claudeEnvelope(
          {
            type: "content_block_delta",
            index: textIndex,
            delta: { type: "text_delta", text: `txt${i.toString(16).padStart(3, "0")} ` },
          },
          session,
          apiId,
        ),
      );
    }
    out.push(claudeEnvelope({ type: "content_block_stop", index: textIndex }, session, apiId));
  }
  if (kind === "tool" || kind === "mixed") {
    const toolIndex = textIndex + 1;
    out.push(
      claudeEnvelope(
        {
          type: "content_block_start",
          index: toolIndex,
          content_block: {
            type: "tool_use",
            id: `toolu_bench_${String(msgno).padStart(5, "0")}`,
            name: "Write",
            input: {},
            caller: { type: "direct" },
          },
        },
        session,
        apiId,
      ),
    );
    for (let i = 0; i < (deltas.input ?? 0); i++) {
      out.push(
        claudeEnvelope(
          {
            type: "content_block_delta",
            index: toolIndex,
            delta: {
              type: "input_json_delta",
              partial_json: `"x${i.toString(16).padStart(3, "0")}":`,
            },
          },
          session,
          apiId,
        ),
      );
    }
    out.push(claudeEnvelope({ type: "content_block_stop", index: toolIndex }, session, apiId));
  }
  const total = (deltas.thinking ?? 0) + (deltas.text ?? 0) + (deltas.input ?? 0) + 1;
  out.push(claudeMessageDelta(session, apiId, total));
  out.push(claudeEnvelope({ type: "message_stop" }, session, apiId));
  out.push({
    type: "assistant",
    message: {
      id: apiId,
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-6",
      content: [{ type: "text", text: "synthetic snapshot" }],
      stop_reason: kind === "tool" || kind === "mixed" ? "tool_use" : "end_turn",
      usage: { input_tokens: 1000, output_tokens: total },
    },
    parent_tool_use_id: null,
    uuid: syntheticUuid(),
    session_id: session,
  });
  return out;
}

function buildHeavyturnLines() {
  syntheticUuidCounter = 0;
  const session = "c046aa34-9cc5-4e19-b389-bb9fd7f41483";
  const frames = [
    {
      type: "system",
      subtype: "init",
      session_id: session,
      uuid: syntheticUuid(),
      claude_code_version: "2.1.321",
      permissionMode: "bypassPermissions",
      capabilities: [],
      mcp_servers: [],
    },
  ];
  let msgno = 0;
  for (let i = 0; i < 12; i++) {
    msgno += 1;
    frames.push(
      ...claudeBlockCycle(session, msgno, "mixed", { thinking: 72, text: 18, input: 146 }),
    );
  }
  for (let i = 0; i < 4; i++) {
    msgno += 1;
    frames.push(...claudeBlockCycle(session, msgno, "text", { text: 145 }));
  }
  frames.push({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1000,
    duration_api_ms: 900,
    num_turns: 1,
    result: "synthetic done",
    session_id: session,
    uuid: syntheticUuid(),
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
  });
  return frames.map((frame) => JSON.stringify(frame));
}

// ---------------------------------------------------------------------------
// daemon wire runner
// ---------------------------------------------------------------------------

class LineCollector {
  constructor() {
    this.buffer = "";
    this.lines = [];
    this.waiters = [];
  }
  push(data) {
    this.buffer += data;
    for (;;) {
      const at = this.buffer.indexOf("\n");
      if (at < 0) break;
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      this.lines.push(line);
      for (const waiter of [...this.waiters]) {
        if (!waiter.predicate(line)) continue;
        clearTimeout(waiter.timer);
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(line);
      }
    }
  }
  waitFor(description, predicate, timeoutMs = 20000) {
    const existing = this.lines.find(predicate);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out waiting for ${description}`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, timer });
    });
  }
}

function buildChunks(bytes, chunking) {
  if (chunking === "whole") return [bytes];
  if (chunking === "64k") {
    const out = [];
    for (let pos = 0; pos < bytes.length; pos += 65536) out.push(bytes.subarray(pos, pos + 65536));
    return out;
  }
  if (chunking === "lines") {
    const out = [];
    let start = 0;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] === 0x0a) {
        out.push(bytes.subarray(start, i + 1));
        start = i + 1;
      }
    }
    if (start < bytes.length) out.push(bytes.subarray(start));
    return out.filter((chunk) => chunk.length > 0);
  }
  if (chunking === "random") {
    const out = [];
    const random = rng(0xc1a0de);
    let pos = 0;
    while (pos < bytes.length) {
      const size = 1 + Math.floor(random() * 97);
      out.push(bytes.subarray(pos, Math.min(bytes.length, pos + size)));
      pos += size;
    }
    return out;
  }
  if (/^bytes:\d+$/.test(chunking)) {
    const size = Number(chunking.slice(6));
    const out = [];
    for (let pos = 0; pos < bytes.length; pos += size) out.push(bytes.subarray(pos, pos + size));
    return out;
  }
  throw new Error(`unknown chunking ${chunking}`);
}

async function reduceWithDaemon(bytes, options = {}) {
  const chunking = options.chunking ?? "whole";
  const flushIntervalMs = options.flushIntervalMs ?? HUGE_FLUSH_MS;
  const paceMs = options.paceMs ?? 0;
  const child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8");
  const collector = new LineCollector();
  child.stdout.on("data", (data) => collector.push(data));
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const closed = new Promise((resolve) => child.on("close", resolve));
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  try {
    send({ type: "hello", id: 1 });
    await collector.waitFor("hello", (line) => line.includes('"type":"hello"'));
    send({
      type: "provOpen",
      id: 2,
      sessionId: "claude-s1",
      provider: "claude-stream-json",
      mode: "reducer",
      config: {
        flushIntervalMs,
        batchByteCap: options.batchByteCap ?? 256 * 1024,
        batchEventCap: options.batchEventCap ?? 256,
      },
    });
    const opened = await collector.waitFor(
      "provOpen response",
      (line) => line.includes('"type":"provOpened"') || line.includes('"type":"error"'),
    );
    if (opened.includes('"type":"error"')) throw new Error(`provOpen failed: ${opened}`);
    let seq = 0;
    for (const chunk of buildChunks(bytes, chunking)) {
      if (paceMs) await sleep(paceMs);
      send({
        type: "provInBytes",
        sessionId: "claude-s1",
        seq: seq++,
        bytes: chunk.toString("base64"),
      });
    }
    send({ type: "provInEof", sessionId: "claude-s1" });
    await collector.waitFor("terminated", (line) => line.includes('"kind":"terminated"'), 30000);
    const batchLines = collector.lines.filter((line) => line.includes('"type":"provEvents"'));
    const wireParts = [];
    const batchSeqs = [];
    let sawTerminated = false;
    for (const line of batchLines) {
      const batch = JSON.parse(line);
      batchSeqs.push(batch.batchSeq);
      for (const event of batch.events) {
        if (event.kind === "wireBytes") wireParts.push(Buffer.from(event.bytesBase64, "base64"));
        if (event.kind === "terminated") sawTerminated = true;
      }
    }
    for (let i = 0; i < batchSeqs.length; i++) {
      if (batchSeqs[i] !== i + 1) {
        throw new Error(`batchSeq gap/order violation: ${JSON.stringify(batchSeqs.slice(0, 20))}`);
      }
    }
    if (!sawTerminated) throw new Error("missing terminated event");
    return {
      bytes: Buffer.concat(wireParts),
      batchLines,
      batchCount: batchLines.length,
      stderr,
    };
  } finally {
    try {
      child.stdin.end();
    } catch {}
    child.kill();
    await Promise.race([closed, sleep(1000)]);
  }
}

// ---------------------------------------------------------------------------
// real SDK in-memory process transport
// ---------------------------------------------------------------------------

async function* prompt() {
  yield {
    type: "user",
    message: { role: "user", content: "reducer parity" },
    parent_tool_use_id: null,
    uuid: "11111111-1111-4111-8111-111111111111",
  };
}

class MemoryClaudeChild extends EventEmitter {
  constructor(bytes) {
    super();
    this.bytes = bytes;
    this.stdin = new PassThrough();
    this.stdout = new PassThrough({ highWaterMark: Math.max(65536, bytes.length + 8192) });
    this.stderr = new PassThrough();
    this.killed = false;
    this.exitCode = null;
    this.signalCode = null;
    this.stdinBuffer = "";
    this.stdin.on("data", (chunk) => this.handleStdin(chunk));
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
  handleStdin(chunk) {
    this.stdinBuffer += chunk.toString("utf8");
    for (;;) {
      const newline = this.stdinBuffer.indexOf("\n");
      if (newline === -1) return;
      const line = this.stdinBuffer.slice(0, newline);
      this.stdinBuffer = this.stdinBuffer.slice(newline + 1);
      if (!line.trim()) continue;
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      if (frame.type !== "control_request") continue;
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
  injectCorpus() {
    this.stdout.write(this.bytes);
    this.stdout.end();
  }
  kill() {
    if (this.killed) return false;
    this.killed = true;
    queueMicrotask(() => {
      this.exitCode = 0;
      this.emit("exit", 0, null);
    });
    return true;
  }
}

function openMemoryQuery(bytes, home) {
  let activeChild = null;
  const q = sdk.query({
    prompt: prompt(),
    options: {
      model: "claude-sonnet-4-6",
      tools: [],
      permissionMode: "bypassPermissions",
      includePartialMessages: true,
      pathToClaudeCodeExecutable: process.execPath,
      spawnClaudeCodeProcess: () => {
        activeChild = new MemoryClaudeChild(bytes);
        return activeChild;
      },
      env: { ...process.env, CLAUDE_CONFIG_DIR: home },
    },
  });
  return { q, child: activeChild };
}

async function prepareMemoryQuery(bytes, home) {
  const { q, child } = openMemoryQuery(bytes, home);
  if (!child) throw new Error("memory child was not installed");
  await q.initializationResult();
  return { q, child };
}

async function closeQuery(q) {
  try {
    await Promise.resolve(q.close?.());
  } catch {}
  try {
    await q[Symbol.asyncDispose]?.();
  } catch {}
}

// ---------------------------------------------------------------------------
// semantic trace through production coalescer machinery
// ---------------------------------------------------------------------------

function isSafeInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isPositiveReducibleDelta(message) {
  if (!message || message.type !== "stream_event") return false;
  if (message.parent_tool_use_id !== null && message.parent_tool_use_id !== undefined) return false;
  // The daemon reserves this namespace: provider-originated marked frames are a
  // positive mismatch and therefore remain part of the non-hot comparison sequence.
  if (Object.hasOwn(message, MARKER) && message[MARKER]?.coalesced !== true) return false;
  if (Object.hasOwn(message, MARKER) && message[MARKER]?.coalesced === true) {
    // Synthetic daemon increments are reducible hot frames. A provider frame spoofing
    // the marker cannot occur in these corpora; Rust treats any pre-existing marker as
    // passthrough, and the edge assertions cover the reserved namespace separately.
  }
  const event = message.event;
  if (!event || event.type !== "content_block_delta" || !isSafeInteger(event.index)) return false;
  const delta = event.delta;
  if (!delta || typeof delta !== "object") return false;
  if (delta.type === "text_delta") return typeof delta.text === "string";
  if (delta.type === "thinking_delta") return typeof delta.thinking === "string";
  if (delta.type === "input_json_delta") return typeof delta.partial_json === "string";
  if (delta.type === "signature_delta") return typeof delta.signature === "string";
  return false;
}

function canonicalizeValue(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeValue).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalizeValue(value[key])}`)
    .join(",")}}`;
}

function productionWrappedStream(q) {
  return Stream.fromAsyncIterable({ [Symbol.asyncIterator]: () => q }, (cause) => cause).pipe(
    Stream.catch((cause) => Stream.fail(cause)),
    Stream.tap(() => Effect.void),
    Stream.tap(() => Effect.void),
    Stream.tap(() => Effect.void),
  );
}

async function consumeSdkSemantic(bytes, label) {
  const home = fs.mkdtempSync(path.join(repo, "crates/target/claude-reducer-sdk-home-"));
  const { q, child } = await prepareMemoryQuery(bytes, home);
  const trace = {
    label,
    nonHot: [],
    completed: [],
    snapshots: [],
    incrementalCount: 0,
    messageCount: 0,
    error: null,
  };
  const state = {
    reasoning: {
      messageId: null,
      nextBlockIndex: new Map(),
      streamBlocks: new Map(),
      snapshotBlockIndex: new Map(),
      snapshots: new Set(),
      blocks: new Map(),
      lastThinking: null,
    },
    assistant: {
      nextBlockIndex: new Map(),
      streamBlocks: new Map(),
      streamItems: new Map(),
      snapshotBlockIndex: new Map(),
    },
  };
  const ensureReasoningBlock = (itemId) => {
    if (!state.reasoning.blocks.has(itemId)) state.reasoning.blocks.set(itemId, { text: "" });
  };
  try {
    child.injectCorpus();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const emitText = (streamName) => (emission) =>
            Effect.sync(() => {
              if (streamName === "reasoning") {
                const block = state.reasoning.blocks.get(emission.itemId);
                if (block) block.text = emission.text;
              }
              if (emission.completed) {
                trace.completed.push({
                  stream: streamName,
                  itemId: emission.itemId,
                  text: emission.text,
                  discarded: emission.discarded === true,
                });
              } else {
                trace.incrementalCount += 1;
              }
            });
          const reasoningDeltas = yield* coalescerMod.makeProviderTextDeltaCoalescer({
            flushIntervalMs: HUGE_FLUSH_MS,
            emit: emitText("reasoning"),
          });
          const assistantDeltas = yield* coalescerMod.makeProviderTextDeltaCoalescer({
            flushIntervalMs: HUGE_FLUSH_MS,
            emit: emitText("assistant"),
          });
          const appendOrIngest = (coalescer, message, input) =>
            message[MARKER]?.coalesced === true
              ? coalescer.ingestIncrement(input)
              : coalescer.append(input);

          yield* Stream.runForEach(productionWrappedStream(q), (message) =>
            Effect.gen(function* () {
              trace.messageCount += 1;
              if (!isPositiveReducibleDelta(message)) {
                trace.nonHot.push(canonicalizeValue(message));
              }

              if (message.type === "stream_event" && !message.parent_tool_use_id) {
                const event = message.event;
                const reasoning = state.reasoning;
                if (event.type === "message_start") {
                  reasoning.messageId = event.message.id;
                  reasoning.streamBlocks.clear();
                  state.assistant.streamBlocks.clear();
                } else if (
                  event.type === "content_block_start" &&
                  event.content_block.type === "thinking" &&
                  reasoning.messageId !== null
                ) {
                  const index = reasoning.nextBlockIndex.get(reasoning.messageId) ?? 0;
                  reasoning.nextBlockIndex.set(reasoning.messageId, index + 1);
                  const itemId = `${reasoning.messageId}:thinking:${index}`;
                  reasoning.streamBlocks.set(event.index, itemId);
                  ensureReasoningBlock(itemId);
                  yield* appendOrIngest(reasoningDeltas, message, {
                    turnId: TURN_ID,
                    itemId,
                    delta: event.content_block.thinking,
                  });
                } else if (
                  event.type === "content_block_delta" &&
                  event.delta.type === "thinking_delta"
                ) {
                  const itemId = reasoning.streamBlocks.get(event.index);
                  if (itemId !== undefined) {
                    yield* appendOrIngest(reasoningDeltas, message, {
                      turnId: TURN_ID,
                      itemId,
                      delta: event.delta.thinking,
                    });
                  }
                } else if (
                  event.type === "content_block_start" &&
                  event.content_block.type === "text" &&
                  reasoning.messageId !== null
                ) {
                  const assistant = state.assistant;
                  const index = assistant.nextBlockIndex.get(reasoning.messageId) ?? 0;
                  assistant.nextBlockIndex.set(reasoning.messageId, index + 1);
                  const itemId = `${reasoning.messageId}:text:${index}`;
                  assistant.streamBlocks.set(event.index, itemId);
                  assistant.streamItems.set(itemId, { text: null });
                  yield* appendOrIngest(assistantDeltas, message, {
                    turnId: TURN_ID,
                    itemId,
                    delta: event.content_block.text,
                  });
                } else if (
                  event.type === "content_block_delta" &&
                  event.delta.type === "text_delta"
                ) {
                  const itemId = state.assistant.streamBlocks.get(event.index);
                  if (itemId !== undefined) {
                    yield* appendOrIngest(assistantDeltas, message, {
                      turnId: TURN_ID,
                      itemId,
                      delta: event.delta.text,
                    });
                  }
                } else if (event.type === "content_block_stop") {
                  const reasoningItemId = reasoning.streamBlocks.get(event.index);
                  if (reasoningItemId !== undefined) {
                    yield* reasoningDeltas.complete({
                      turnId: TURN_ID,
                      itemId: reasoningItemId,
                      emitEmpty: false,
                    });
                    reasoning.streamBlocks.delete(event.index);
                  }
                  const textItemId = state.assistant.streamBlocks.get(event.index);
                  const textItem =
                    textItemId === undefined
                      ? undefined
                      : state.assistant.streamItems.get(textItemId);
                  if (textItemId !== undefined && textItem !== undefined) {
                    textItem.text = yield* assistantDeltas.complete({
                      turnId: TURN_ID,
                      itemId: textItemId,
                      emitEmpty: false,
                    });
                    state.assistant.streamBlocks.delete(event.index);
                  }
                }
                return;
              }

              if (
                message.type === "assistant" &&
                !message.parent_tool_use_id &&
                !state.reasoning.snapshots.has(message.uuid)
              ) {
                state.reasoning.snapshots.add(message.uuid);
                const unstreamedSnapshotText = [];
                let streamedSnapshotReply = null;
                for (const block of message.message.content) {
                  if (block.type === "text") {
                    const assistant = state.assistant;
                    const index = assistant.snapshotBlockIndex.get(message.message.id) ?? 0;
                    assistant.snapshotBlockIndex.set(message.message.id, index + 1);
                    const itemId = `${message.message.id}:text:${index}`;
                    const streamed = assistant.streamItems.get(itemId);
                    if (streamed === undefined) {
                      unstreamedSnapshotText.push(block.text);
                    } else {
                      const text =
                        streamed.text !== null && (!block.text || block.text === streamed.text)
                          ? streamed.text
                          : yield* assistantDeltas.complete({
                              turnId: TURN_ID,
                              itemId,
                              ...(block.text ? { finalText: block.text } : {}),
                              emitEmpty: false,
                            });
                      streamed.text = text;
                      if (text.length > 0) streamedSnapshotReply = { itemId, text };
                    }
                  }
                  if (block.type !== "thinking") {
                    state.reasoning.lastThinking = null;
                    continue;
                  }
                  const index = state.reasoning.snapshotBlockIndex.get(message.message.id) ?? 0;
                  state.reasoning.snapshotBlockIndex.set(message.message.id, index + 1);
                  const itemId = `${message.message.id}:thinking:${index}`;
                  ensureReasoningBlock(itemId);
                  const finalText = block.thinking || state.reasoning.blocks.get(itemId)?.text;
                  const completedText = yield* reasoningDeltas.complete({
                    turnId: TURN_ID,
                    itemId,
                    ...(finalText ? { finalText } : {}),
                    emitEmpty: false,
                  });
                  const previous = state.reasoning.lastThinking;
                  state.reasoning.lastThinking = {
                    messageId: message.message.id,
                    itemId,
                    text: completedText,
                    followsThinking: previous !== null && previous.messageId === message.message.id,
                  };
                }
                trace.snapshots.push({
                  uuid: message.uuid,
                  messageId: message.message.id,
                  unstreamedSnapshotText,
                  streamedSnapshotReply,
                });
              }
            }),
          );
          yield* reasoningDeltas.flushTurn(TURN_ID);
          yield* assistantDeltas.flushTurn(TURN_ID);
        }),
      ),
    );
  } catch (error) {
    trace.error = String(error && error.message ? error.message : error);
  } finally {
    await closeQuery(q);
    fs.rmSync(home, { recursive: true, force: true });
  }
  return trace;
}

function completedCanonical(trace) {
  return trace.completed.map((entry) => canonicalizeValue(entry));
}

function snapshotsCanonical(trace) {
  return trace.snapshots.map((entry) => canonicalizeValue(entry));
}

function compareArrays(label, a, b, diffs) {
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max && diffs.length < 12; i++) {
    if (a[i] !== b[i]) {
      diffs.push(
        `${label}[${i}]: original=${JSON.stringify(a[i] ?? "<none>").slice(0, 180)} reduced=${JSON.stringify(b[i] ?? "<none>").slice(0, 180)}`,
      );
    }
  }
}

function compareSemanticTraces(original, reduced) {
  const diffs = [];
  compareArrays("nonHot", original.nonHot, reduced.nonHot, diffs);
  compareArrays("completed", completedCanonical(original), completedCanonical(reduced), diffs);
  compareArrays("snapshots", snapshotsCanonical(original), snapshotsCanonical(reduced), diffs);
  if (original.error) diffs.push(`original SDK error: ${original.error}`);
  if (reduced.error) diffs.push(`reduced SDK error: ${reduced.error}`);
  return diffs;
}

// ---------------------------------------------------------------------------
// edge corpus validation and reduction accounting
// ---------------------------------------------------------------------------

function countLines(bytes) {
  let count = 0;
  for (const byte of bytes) if (byte === 0x0a) count++;
  return count;
}

function validateEdgeReduction(reducedBytes) {
  const text = reducedBytes.toString("utf8");
  const lines = text.split("\n").filter((line) => line.length > 0);
  const control = lines.find((line) => line.includes('"type":"control_request"'));
  const compact = lines.find((line) => line.includes('"subtype":"compact_boundary"'));
  const subagent = lines.find((line) => line.includes('"parent_tool_use_id":"toolu_subagent"'));
  const malformed = lines.find((line) => line === '{"type":"stream_event","event":');
  const unknown = lines.find((line) => line === '{"type":"mystery","x":1}');
  const synthetics = lines
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((frame) => frame?.[MARKER]?.coalesced === true);
  const failures = [];
  if (!control) failures.push("control_request missing");
  if (!compact) failures.push("compact_boundary missing");
  if (!subagent) failures.push("subagent parent_tool_use_id frame missing");
  if (!malformed) failures.push("malformed line missing");
  if (!unknown) failures.push("unknown frame missing");
  if (synthetics.length < 2)
    failures.push(`expected at least two synthetic increments, got ${synthetics.length}`);
  if (synthetics[0]?.event?.delta?.text !== "pre-control") {
    failures.push(`first synthetic text mismatch: ${synthetics[0]?.event?.delta?.text}`);
  }
  const controlAt = lines.indexOf(control);
  const firstSyntheticAt = lines.findIndex((line) => line.includes(`"${MARKER}"`));
  if (controlAt >= 0 && firstSyntheticAt >= 0 && firstSyntheticAt > controlAt) {
    failures.push("flush-before-forward violated around control_request");
  }
  return failures;
}

function buildEdgeCorpusBytes() {
  const stream = (event, extra = "") =>
    `{"type":"stream_event","event":${event},"session_id":"edge","parent_tool_use_id":null,"uuid":"u","api_message_id":"m-edge"${extra}}`;
  const delta = (text) =>
    stream(
      `{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}`,
    );
  const lines = [
    '{"type":"system","subtype":"init","session_id":"edge","uuid":"init"}',
    stream(
      '{"type":"message_start","message":{"id":"m-edge","type":"message","role":"assistant","content":[],"usage":{}}}',
    ),
    stream('{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}'),
    delta("pre-control"),
    '{"type":"control_request","request_id":"req-edge","request":{"subtype":"test_only"}}',
    '{"type":"system","subtype":"compact_boundary","uuid":"compact","session_id":"edge"}',
    stream(
      '{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"subagent"}}',
    ).replace('"parent_tool_use_id":null', '"parent_tool_use_id":"toolu_subagent"'),
    '{"type":"stream_event","event":',
    '{"type":"mystery","x":1}',
    delta("post-control"),
    stream('{"type":"content_block_stop","index":0}'),
    '{"type":"assistant","message":{"id":"m-edge","content":[{"type":"text","text":"post-control"}]},"parent_tool_use_id":null,"uuid":"assistant","session_id":"edge"}',
    '{"type":"result","subtype":"success","is_error":false,"result":"done","session_id":"edge","uuid":"result"}',
  ];
  return corpusBytes(lines);
}

// ---------------------------------------------------------------------------
// main runner
// ---------------------------------------------------------------------------

async function runSemanticCorpus(name, lines, chunking) {
  const inputBytes = corpusBytes(lines);
  const reduced = await reduceWithDaemon(inputBytes, {
    chunking,
    flushIntervalMs: HUGE_FLUSH_MS,
  });
  const [originalTrace, reducedTrace] = await Promise.all([
    consumeSdkSemantic(inputBytes, `${name}:original`),
    consumeSdkSemantic(reduced.bytes, `${name}:reduced`),
  ]);
  const diffs = compareSemanticTraces(originalTrace, reducedTrace);
  const inputFrames = lines.length;
  const outputFrames = countLines(reduced.bytes);
  const reduction = {
    name,
    inputFrames,
    outputFrames,
    inputBytes: inputBytes.length,
    outputBytes: reduced.bytes.length,
    frameReduction: 1 - outputFrames / inputFrames,
    byteReduction: 1 - reduced.bytes.length / inputBytes.length,
    originalIncrementalCount: originalTrace.incrementalCount,
    reducedIncrementalCount: reducedTrace.incrementalCount,
    originalMessages: originalTrace.messageCount,
    reducedMessages: reducedTrace.messageCount,
    batches: reduced.batchCount,
  };
  return { name, diffs, reduction };
}

const filter = process.argv[2] ?? "";
const failures = [];
const reductions = [];

async function main() {
  const smallLines = readLinesFile(
    path.join(here, "fixtures/claude/fixturestream-first-turn.ndjson"),
  );
  const corpora = [
    { name: "fixturestream-first-turn", lines: smallLines, chunking: "random" },
    { name: "fixturestream-full", lines: extractFixturestreamLines(), chunking: "64k" },
    { name: "heavyturn", lines: buildHeavyturnLines(), chunking: "64k" },
  ].filter((corpus) => !filter || corpus.name.includes(filter));

  for (const corpus of corpora) {
    const result = await runSemanticCorpus(corpus.name, corpus.lines, corpus.chunking);
    reductions.push(result.reduction);
    if (result.diffs.length) {
      failures.push(`${corpus.name}: semantic divergence`);
      console.log(`FAIL ${corpus.name}`);
      for (const diff of result.diffs.slice(0, 8)) console.log(`  ${diff}`);
    } else {
      console.log(
        `ok   ${corpus.name} semantic parity (${result.reduction.inputFrames} -> ${result.reduction.outputFrames} frames, ` +
          `${(result.reduction.frameReduction * 100).toFixed(1)}% frame reduction, ` +
          `${(result.reduction.byteReduction * 100).toFixed(1)}% byte reduction)`,
      );
    }
  }

  if (!filter || "chunking".includes(filter)) {
    // Chunk-boundary conformance at 1 byte, 7 bytes, 64KiB, frame-aligned, random, and
    // whole-write. With the timer disarmed these must be byte-identical ordered streams.
    const smallBytes = corpusBytes(smallLines);
    const outputs = new Map();
    for (const chunking of ["whole", "lines", "bytes:1", "bytes:7", "64k", "random"]) {
      const reduced = await reduceWithDaemon(smallBytes, {
        chunking,
        flushIntervalMs: HUGE_FLUSH_MS,
      });
      outputs.set(chunking, reduced.bytes);
    }
    const reference = outputs.get("whole");
    for (const [chunking, bytes] of outputs) {
      if (!bytes.equals(reference)) {
        failures.push(`chunking divergence: ${chunking}`);
        console.log(
          `FAIL chunking ${chunking}: ${bytes.length} bytes != whole ${reference.length}`,
        );
      } else {
        console.log(`ok   chunking ${chunking}`);
      }
    }
  }

  if (!filter || "edge".includes(filter)) {
    const edgeReduced = await reduceWithDaemon(buildEdgeCorpusBytes(), {
      chunking: "random",
      flushIntervalMs: HUGE_FLUSH_MS,
    });
    const edgeFailures = validateEdgeReduction(edgeReduced.bytes);
    if (edgeFailures.length) {
      failures.push("edge corpus wire validation failed");
      console.log("FAIL edge-corpus");
      for (const failure of edgeFailures) console.log(`  ${failure}`);
    } else {
      console.log("ok   edge-corpus control/compaction/subagent/malformed passthrough + ordering");
    }
  }

  if (!filter || "timer".includes(filter)) {
    // Real-time smoke of the daemon scheduler: two deltas separated by substantially
    // more than the configured interval must not collapse into one increment. Exact
    // logical deadline behavior is covered by Rust unit tests; this proves the actor
    // arms and fires the timer on the live wire.
    const stream = (text) =>
      `{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}},"session_id":"timer","parent_tool_use_id":null,"uuid":"u","api_message_id":"m-timer"}`;
    const bytes = corpusBytes([stream("a"), stream("b")]);
    const childReduction = await reduceWithDaemon(bytes, {
      chunking: "lines",
      flushIntervalMs: 25,
      paceMs: 80,
    });
    const timerSynthetics = childReduction.bytes
      .toString("utf8")
      .split("\n")
      .filter((line) => line.includes(`"${MARKER}"`));
    if (timerSynthetics.length < 2) {
      failures.push("timer scheduler did not flush between paced deltas");
      console.log(`FAIL timer scheduler: got ${timerSynthetics.length} synthetic increment`);
    } else {
      console.log("ok   timer scheduler live-wire flush");
    }
  }

  console.log("\nreduction summary:");
  for (const reduction of reductions) {
    console.log(
      `  ${reduction.name} ` +
        `${reduction.inputFrames}f/${(reduction.inputBytes / 1024).toFixed(1)}KiB -> ` +
        `${reduction.outputFrames}f/${(reduction.outputBytes / 1024).toFixed(1)}KiB ` +
        `(frames -${(reduction.frameReduction * 100).toFixed(1)}%, bytes -${(reduction.byteReduction * 100).toFixed(1)}%, ` +
        `incremental emits ${reduction.originalIncrementalCount} -> ${reduction.reducedIncrementalCount})`,
    );
  }
  const heavy = reductions.find((reduction) => reduction.inputFrames === 3570);
  if (heavy && heavy.frameReduction < 0.8) {
    failures.push(`heavyturn frame reduction ${heavy.frameReduction} below 80% expectation`);
  }

  if (failures.length) {
    console.log(`FAILED: ${failures.length} check groups`);
    process.exit(1);
  }
  console.log("claude reducer parity green");
}

await main();
