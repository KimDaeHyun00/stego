#!/usr/bin/env node
/* oxlint-disable -- conformance harness, not product code; exercises the real Rust provcore state machines over NDJSON/SSE wire bytes. */
// Wave 3 A5: provcore ACP / Cursor / OpenCode2 reducer parity & reduction harness.
//
// Proves semantic equivalence ("raw stream processed by provider semantics" ===
// "Rust provcore-reduced stream processed by identical provider semantics") and
// frame-count reduction across:
//   1. ACP JSON-RPC 2.0 NDJSON (Antigravity / Kiro / FX real fixtures + heavy corpus)
//   2. Cursor NDJSON (Stego CursorAgentSdkWorker protocol + Cursor CLI stream-json)
//   3. OpenCode2 SSE (real Effect Sse.decode() + OpenCode2 fixtures) & NDJSON + v1 part deltas

import * as assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const isWindows = process.platform === "win32";
const driverBinary = path.join(
  repo,
  "crates",
  "target",
  "debug",
  "examples",
  isWindows ? "provcore_reduce.exe" : "provcore_reduce",
);

if (!fs.existsSync(driverBinary)) {
  const build = spawnSync(
    "cargo",
    [
      "build",
      "--manifest-path",
      path.join(repo, "crates/Cargo.toml"),
      "-p",
      "provcore",
      "--example",
      "provcore_reduce",
    ],
    { cwd: repo, stdio: "inherit" },
  );
  if (build.status !== 0) {
    console.error("Failed to build provcore_reduce example binary.");
    process.exit(2);
  }
}

const u = (p) => pathToFileURL(p).href;
const EFFECT = fs.realpathSync(path.join(repo, "apps/server/node_modules/effect"));
const Effect = await import(u(path.join(EFFECT, "dist/Effect.js")));
const Stream = await import(u(path.join(EFFECT, "dist/Stream.js")));
const Sse = await import(u(path.join(EFFECT, "dist/encoding/Sse.js")));

// ---------------------------------------------------------------------------
// Helpers: deterministic chunking + Rust provcore driver RPC
// ---------------------------------------------------------------------------

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function splitChunks(bytes, mode) {
  if (mode === "whole") return [bytes];
  if (mode === "lines") {
    const out = [];
    let start = 0;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] === 0x0a) {
        out.push(bytes.subarray(start, i + 1));
        start = i + 1;
      }
    }
    if (start < bytes.length) out.push(bytes.subarray(start));
    return out;
  }
  if (mode === "random") {
    const rand = makeRng(0x57e60a5);
    const out = [];
    let pos = 0;
    while (pos < bytes.length) {
      const len = 1 + Math.floor(rand() * 73);
      out.push(bytes.subarray(pos, Math.min(bytes.length, pos + len)));
      pos += len;
    }
    return out;
  }
  if (mode.startsWith("bytes:")) {
    const step = Number(mode.slice(6));
    const out = [];
    for (let pos = 0; pos < bytes.length; pos += step) {
      out.push(bytes.subarray(pos, Math.min(bytes.length, pos + step)));
    }
    return out;
  }
  throw new Error(`Unknown chunking mode: ${mode}`);
}

class RustReducerClient {
  constructor() {
    this.child = spawn(driverBinary, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.buffer = "";
    this.waiters = [];
    this.stderr = "";
    this.child.stderr.on("data", (d) => {
      this.stderr += d.toString("utf8");
    });
    this.child.stdout.on("data", (chunk) => {
      this.buffer += chunk;
      for (;;) {
        const nl = this.buffer.indexOf("\n");
        if (nl === -1) break;
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(JSON.parse(line));
      }
    });
  }

  request(cmd) {
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.child.stdin.write(JSON.stringify(cmd) + "\n");
    });
  }

  close() {
    try {
      this.child.stdin.end();
    } catch {}
    this.child.kill();
  }
}

async function runRustReducer(provider, rawBytes, options = {}) {
  const client = new RustReducerClient();
  const wireParts = [];
  let sawTerminated = false;
  const collectBatches = (batches) => {
    for (const batch of batches) {
      for (const ev of batch.events) {
        if (ev.kind === "wireBytes") {
          wireParts.push(Buffer.from(ev.bytesBase64, "base64"));
        } else if (ev.kind === "terminated") {
          sawTerminated = true;
        }
      }
    }
  };
  try {
    await client.request({
      op: "open",
      provider,
      flushIntervalMs: options.flushIntervalMs ?? 50,
      batchByteCap: options.batchByteCap ?? 256 * 1024,
      batchEventCap: options.batchEventCap ?? 256,
      ...(options.maxChunkUtf16Len !== undefined
        ? { maxChunkUtf16Len: options.maxChunkUtf16Len }
        : {}),
    });

    const chunks = splitChunks(rawBytes, options.chunking ?? "whole");
    let nowMs = 0;
    const stepMs = options.stepMs ?? 0;
    for (const chunk of chunks) {
      const res = await client.request({
        op: "feed",
        bytesBase64: chunk.toString("base64"),
        nowMs,
      });
      collectBatches(res.batches);
      if (stepMs > 0) {
        nowMs += stepMs;
        if (res.nextFlushDeadline !== null && nowMs >= res.nextFlushDeadline) {
          const tick = await client.request({ op: "flushTick", nowMs });
          collectBatches(tick.batches);
        }
      }
    }
    const eofRes = await client.request({ op: "eof", nowMs: nowMs + 100 });
    collectBatches(eofRes.batches);
    assert.equal(sawTerminated, true, `${provider}: expected terminated event on EOF`);
    return Buffer.concat(wireParts);
  } finally {
    client.close();
  }
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    .join(",")}}`;
}

// ---------------------------------------------------------------------------
// 1. ACP (Antigravity / Kiro / FX) JSON-RPC NDJSON parity
// ---------------------------------------------------------------------------

const MAX_ACP_CONTENT_TEXT_LENGTH = 65_536;

function extractAcpFixtureFrames() {
  const fixtureFiles = [
    path.join(
      repo,
      "apps/server/src/orchestration-v2/testkit/fixtures/fx_subagent/fx_transcript.ndjson",
    ),
    path.join(
      repo,
      "apps/server/src/orchestration-v2/testkit/fixtures/kiro_effort/kiro_transcript.ndjson",
    ),
  ];
  const lines = [];
  let nextRpcId = 1;
  for (const file of fixtureFiles) {
    if (!fs.existsSync(file)) continue;
    for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
      if (!raw.trim()) continue;
      const entry = JSON.parse(raw);
      if (entry.type !== "emit_inbound" || !entry.frame) continue;
      const frame = entry.frame;
      if (frame.kind === "notification") {
        lines.push(
          JSON.stringify({
            jsonrpc: "2.0",
            method: frame.method,
            params: frame.params,
          }),
        );
      } else if (frame.kind === "response") {
        lines.push(
          JSON.stringify({
            jsonrpc: "2.0",
            id: nextRpcId++,
            result: frame.result,
          }),
        );
      }
    }
  }
  return lines;
}

function buildAcpCorpus() {
  const lines = [...extractAcpFixtureFrames()];
  // Heavy contiguous thought + message stream across tools, session switches, messageId changes,
  // replay flags, unicode/Korean/emoji, lone surrogates, >65536 UTF-16 boundary, and malformed line.
  for (let i = 0; i < 300; i++) {
    lines.push(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "sess_heavy_1",
          update: {
            sessionUpdate: "agent_thought_chunk",
            messageId: "msg_t1",
            content: { type: "text", text: `생각${i} 🚀 ` },
          },
        },
      }),
    );
  }
  for (let i = 0; i < 300; i++) {
    lines.push(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "sess_heavy_1",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "msg_a1",
            content: { type: "text", text: `토큰-${i} ` },
          },
        },
      }),
    );
  }
  // Tool call boundary
  lines.push(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess_heavy_1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_1",
          title: "Run tests",
          status: "in_progress",
        },
      },
    }),
  );
  // 80,000 ASCII chars split across 200 chunks to verify MAX_ACP_CONTENT_TEXT_LENGTH (65,536) guard!
  for (let i = 0; i < 200; i++) {
    lines.push(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "sess_heavy_1",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "msg_long",
            content: { type: "text", text: "A".repeat(400) },
          },
        },
      }),
    );
  }
  // Session switch + plan + request + response + error + lone surrogate + annotations + malformed
  lines.push(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess_heavy_2",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "child-1 " },
        },
      },
    }),
  );
  lines.push(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess_heavy_2",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "child-2" },
        },
      },
    }),
  );
  lines.push(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess_heavy_2",
        update: {
          sessionUpdate: "plan",
          entries: [{ content: "Step 1", status: "completed", priority: "medium" }],
        },
      },
    }),
  );
  lines.push(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 99,
      method: "fs/read_text_file",
      params: { sessionId: "sess_heavy_2", path: "README.md" },
    }),
  );
  lines.push(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 100,
      error: { code: -32000, message: "tool failed" },
    }),
  );
  // Lone surrogate must pass through verbatim
  lines.push(
    '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"sess_heavy_2","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"pre-\\ud800-post"}}}}',
  );
  // Annotated text block must pass through verbatim
  lines.push(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess_heavy_2",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "annotated", annotations: { audience: ["user"] } },
        },
      },
    }),
  );
  lines.push("{malformed acp line");
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

function consumeAcpSemantics(bytes) {
  const rawLines = bytes
    .toString("utf8")
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim() !== "");

  const timeline = [];
  const pushText = (sessionId, kind, messageId, isReplay, text) => {
    // Replicate `acpContentBlockDisplayText`: slices at MAX_ACP_CONTENT_TEXT_LENGTH!
    const bounded = text.slice(0, MAX_ACP_CONTENT_TEXT_LENGTH);
    const prev = timeline[timeline.length - 1];
    if (
      prev &&
      prev.kind === "textRun" &&
      prev.sessionId === sessionId &&
      prev.chunkKind === kind &&
      prev.messageId === messageId &&
      prev.isReplay === isReplay
    ) {
      prev.text += bounded;
    } else {
      timeline.push({
        kind: "textRun",
        sessionId,
        chunkKind: kind,
        messageId,
        isReplay,
        text: bounded,
      });
    }
  };

  for (const line of rawLines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      timeline.push({ kind: "malformed", raw: line });
      continue;
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      !("id" in parsed) &&
      parsed.jsonrpc === "2.0" &&
      parsed.method === "session/update" &&
      parsed.params &&
      typeof parsed.params === "object" &&
      typeof parsed.params.sessionId === "string" &&
      parsed.params.update &&
      (parsed.params.update.sessionUpdate === "agent_message_chunk" ||
        parsed.params.update.sessionUpdate === "agent_thought_chunk") &&
      parsed.params.update.content &&
      parsed.params.update.content.type === "text" &&
      typeof parsed.params.update.content.text === "string" &&
      (parsed.params.update.content.annotations === undefined ||
        parsed.params.update.content.annotations === null)
    ) {
      pushText(
        parsed.params.sessionId,
        parsed.params.update.sessionUpdate,
        parsed.params.update.messageId ?? null,
        parsed.params._meta?.isReplay === true,
        parsed.params.update.content.text,
      );
      continue;
    }
    timeline.push({ kind: "passthrough", canonical: canonicalJson(parsed) });
  }
  return { frameCount: rawLines.length, timeline };
}

// ---------------------------------------------------------------------------
// 2. Cursor (Worker NDJSON + CLI stream-json) parity
// ---------------------------------------------------------------------------

function buildCursorCorpus() {
  const lines = [];
  // Stego CursorAgentSdkWorker NDJSON stream
  lines.push(JSON.stringify({ type: "response", id: 1, ok: true, result: { agentId: "ag_1" } }));
  lines.push(JSON.stringify({ type: "startupPhase", sendId: 10, phase: "connecting" }));
  for (let i = 0; i < 250; i++) {
    lines.push(
      JSON.stringify({
        type: "delta",
        sendId: 10,
        update: { type: "thinking-delta", text: `추론${i} ` },
      }),
    );
  }
  lines.push(
    JSON.stringify({
      type: "delta",
      sendId: 10,
      update: { type: "thinking-completed", thinkingDurationMs: 42 },
    }),
  );
  for (let i = 0; i < 250; i++) {
    lines.push(
      JSON.stringify({
        type: "delta",
        sendId: 10,
        update: { type: "text-delta", text: `word-${i} ` },
      }),
    );
  }
  lines.push(
    JSON.stringify({
      type: "delta",
      sendId: 10,
      update: {
        type: "tool-call-started",
        callId: "call_read_1",
        toolCall: { type: "read", args: { path: "src/index.ts" } },
      },
    }),
  );
  // Subagent taskUpdate deltas
  for (let i = 0; i < 120; i++) {
    lines.push(
      JSON.stringify({
        type: "delta",
        sendId: 10,
        update: {
          type: "tool-call-delta",
          callId: "sub_1",
          taskUpdate: { type: "text-delta", text: `sub-${i} ` },
        },
      }),
    );
  }
  lines.push(
    JSON.stringify({
      type: "delta",
      sendId: 10,
      update: { type: "step-completed", stepId: 1, stepDurationMs: 10 },
    }),
  );
  // Concurrent sendId 11
  for (let i = 0; i < 40; i++) {
    lines.push(
      JSON.stringify({
        type: "delta",
        sendId: 11,
        update: { type: "text-delta", text: `other-${i} ` },
      }),
    );
  }
  lines.push(
    JSON.stringify({
      type: "runDone",
      sendId: 10,
      ok: true,
      result: { id: "r_10", status: "finished" },
    }),
  );
  // Cursor CLI stream-json sequence (system, thinking delta/completed, assistant partial delta,
  // tool_call, tool_result, final assistant snapshot without timestamp_ms, result)
  lines.push(JSON.stringify({ type: "system", subtype: "init", session_id: "cur_cli_1" }));
  for (let i = 0; i < 100; i++) {
    lines.push(
      JSON.stringify({
        type: "thinking",
        subtype: "delta",
        text: `ct-${i} `,
        session_id: "cur_cli_1",
        timestamp_ms: 1000 + i,
      }),
    );
  }
  lines.push(JSON.stringify({ type: "thinking", subtype: "completed", session_id: "cur_cli_1" }));
  for (let i = 0; i < 100; i++) {
    lines.push(
      JSON.stringify({
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text: `ca-${i} ` }] },
        session_id: "cur_cli_1",
        timestamp_ms: 2000 + i,
      }),
    );
  }
  lines.push(
    JSON.stringify({
      type: "tool_call",
      subtype: "started",
      call_id: "tc_cli_1",
      session_id: "cur_cli_1",
    }),
  );
  lines.push(
    JSON.stringify({
      type: "tool_result",
      call_id: "tc_cli_1",
      session_id: "cur_cli_1",
    }),
  );
  // Final assistant snapshot (no timestamp_ms) MUST remain intact as boundary!
  lines.push(
    JSON.stringify({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: "FINAL SNAPSHOT" }] },
      session_id: "cur_cli_1",
    }),
  );
  lines.push(JSON.stringify({ type: "result", subtype: "success", session_id: "cur_cli_1" }));
  lines.push('{"type":"delta","sendId":11,"update":{"type":"text-delta","text":"bad-\\udc00"}}');
  lines.push("{malformed cursor line");
  return Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
}

function consumeCursorSemantics(bytes) {
  const rawLines = bytes
    .toString("utf8")
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim() !== "");

  const timeline = [];
  const pushDelta = (key, text) => {
    const prev = timeline[timeline.length - 1];
    if (prev && prev.kind === "deltaRun" && prev.key === key) {
      prev.text += text;
    } else {
      timeline.push({ kind: "deltaRun", key, text });
    }
  };

  for (const line of rawLines) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      timeline.push({ kind: "malformed", raw: line });
      continue;
    }
    if (parsed.type === "delta" && Number.isSafeInteger(parsed.sendId) && parsed.update) {
      const u = parsed.update;
      if ((u.type === "text-delta" || u.type === "thinking-delta") && typeof u.text === "string") {
        pushDelta(`worker:${parsed.sendId}:${u.type}`, u.text);
        continue;
      }
      if (
        u.type === "tool-call-delta" &&
        typeof u.callId === "string" &&
        u.taskUpdate &&
        (u.taskUpdate.type === "text-delta" || u.taskUpdate.type === "thinking-delta") &&
        typeof u.taskUpdate.text === "string"
      ) {
        pushDelta(
          `worker-task:${parsed.sendId}:${u.callId}:${u.taskUpdate.type}`,
          u.taskUpdate.text,
        );
        continue;
      }
    }
    if (
      parsed.type === "thinking" &&
      parsed.subtype === "delta" &&
      typeof parsed.text === "string"
    ) {
      pushDelta(
        `cli-thinking:${parsed.session_id ?? ""}:${parsed.model_call_id ?? ""}`,
        parsed.text,
      );
      continue;
    }
    if (
      parsed.type === "assistant" &&
      typeof parsed.timestamp_ms === "number" &&
      Number.isFinite(parsed.timestamp_ms) &&
      parsed.message?.role === "assistant" &&
      Array.isArray(parsed.message.content) &&
      parsed.message.content.length === 1 &&
      parsed.message.content[0]?.type === "text" &&
      typeof parsed.message.content[0].text === "string"
    ) {
      pushDelta(
        `cli-assistant:${parsed.session_id ?? ""}:${parsed.model_call_id ?? ""}`,
        parsed.message.content[0].text,
      );
      continue;
    }
    timeline.push({ kind: "passthrough", canonical: canonicalJson(parsed) });
  }
  return { frameCount: rawLines.length, timeline };
}

// ---------------------------------------------------------------------------
// 3. OpenCode2 SSE (Effect Sse.decode()) & NDJSON parity
// ---------------------------------------------------------------------------

function extractOpenCode2FixtureEvents() {
  const fixtureFiles = [
    path.join(
      repo,
      "apps/server/src/orchestration-v2/testkit/fixtures/opencode2_compaction/opencode_transcript.ndjson",
    ),
    path.join(
      repo,
      "apps/server/src/orchestration-v2/testkit/fixtures/opencode2_background/opencode_transcript.ndjson",
    ),
  ];
  const events = [];
  for (const file of fixtureFiles) {
    if (!fs.existsSync(file)) continue;
    for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
      if (!raw.trim()) continue;
      const entry = JSON.parse(raw);
      if (entry.type === "emit_inbound" && entry.frame?.type === "sdk.event" && entry.frame.event) {
        events.push(entry.frame.event);
      }
    }
  }
  return events;
}

function buildOpenCodeSseCorpus() {
  const blocks = [": heartbeat\n\n"];
  for (const ev of extractOpenCode2FixtureEvents()) {
    blocks.push(`data: ${JSON.stringify(ev)}\n\n`);
  }
  // Heavy streaming reasoning + text deltas across ordinal, assistantMessageID, sessionID, tool, and execution boundaries
  blocks.push(
    `data: ${JSON.stringify({
      id: "evt_rs",
      created: 100,
      type: "session.reasoning.started",
      data: { sessionID: "ses_oc_1", assistantMessageID: "msg_oc_1", ordinal: 0 },
    })}\n\n`,
  );
  for (let i = 0; i < 300; i++) {
    blocks.push(
      `data: ${JSON.stringify({
        id: `evt_rd_${i}`,
        created: 101 + i,
        type: "session.reasoning.delta",
        data: {
          sessionID: "ses_oc_1",
          assistantMessageID: "msg_oc_1",
          ordinal: 0,
          delta: `분석${i} `,
        },
      })}\n\n`,
    );
  }
  blocks.push(
    `data: ${JSON.stringify({
      id: "evt_re",
      created: 500,
      type: "session.reasoning.ended",
      data: {
        sessionID: "ses_oc_1",
        assistantMessageID: "msg_oc_1",
        ordinal: 0,
        text: Array.from({ length: 300 }, (_, i) => `분석${i} `).join(""),
      },
    })}\n\n`,
  );
  blocks.push(
    `data: ${JSON.stringify({
      id: "evt_ts",
      created: 501,
      type: "session.text.started",
      data: { sessionID: "ses_oc_1", assistantMessageID: "msg_oc_1", ordinal: 0 },
    })}\n\n`,
  );
  for (let i = 0; i < 300; i++) {
    blocks.push(
      `data: ${JSON.stringify({
        id: `evt_td_${i}`,
        created: 502 + i,
        type: "session.text.delta",
        data: {
          sessionID: "ses_oc_1",
          assistantMessageID: "msg_oc_1",
          ordinal: 0,
          delta: `chunk-${i} `,
        },
      })}\n\n`,
    );
  }
  // Ordinal transition without ended boundary
  for (let i = 0; i < 50; i++) {
    blocks.push(
      `data: ${JSON.stringify({
        id: `evt_td2_${i}`,
        created: 900 + i,
        type: "session.text.delta",
        data: {
          sessionID: "ses_oc_1",
          assistantMessageID: "msg_oc_1",
          ordinal: 1,
          delta: `ord1-${i} `,
        },
      })}\n\n`,
    );
  }
  // Tool boundary + custom SSE event + lone surrogate + malformed JSON data
  blocks.push(
    `data: ${JSON.stringify({
      id: "evt_tool",
      created: 1000,
      type: "session.tool.called",
      data: {
        sessionID: "ses_oc_1",
        assistantMessageID: "msg_oc_1",
        id: "call_oc_1",
        input: { command: "ls" },
        executed: false,
      },
    })}\n\n`,
  );
  blocks.push('event: custom\ndata: {"custom":true}\n\n');
  blocks.push(
    'data: {"id":"evt_sur","created":1001,"type":"session.text.delta","data":{"sessionID":"ses_oc_1","assistantMessageID":"msg_oc_1","ordinal":2,"delta":"\\ud800"}}\n\n',
  );
  blocks.push("data: {malformed opencode sse\n\n");
  blocks.push(
    `data: ${JSON.stringify({
      id: "evt_end",
      created: 1002,
      type: "session.execution.succeeded",
      data: { sessionID: "ses_oc_1" },
    })}\n\n`,
  );
  return Buffer.from(blocks.join(""), "utf8");
}

async function consumeOpenCodeSseSemantics(bytes) {
  const frames = await Effect.runPromise(
    Stream.make(bytes.toString("utf8")).pipe(
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.runCollect,
    ),
  );
  const timeline = [];
  const pushDelta = (key, delta) => {
    const prev = timeline[timeline.length - 1];
    if (prev && prev.kind === "deltaRun" && prev.key === key) {
      prev.text += delta;
    } else {
      timeline.push({ kind: "deltaRun", key, text: delta });
    }
  };

  for (const frame of frames) {
    if (frame._tag !== "Event") {
      timeline.push({ kind: "sseMeta", tag: frame._tag });
      continue;
    }
    if (frame.event !== "message") {
      timeline.push({ kind: "customEvent", event: frame.event, data: frame.data });
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(frame.data);
    } catch {
      timeline.push({ kind: "malformed", raw: frame.data });
      continue;
    }
    if (
      (parsed.type === "session.text.delta" || parsed.type === "session.reasoning.delta") &&
      parsed.data &&
      typeof parsed.data.sessionID === "string" &&
      typeof parsed.data.assistantMessageID === "string" &&
      Number.isSafeInteger(parsed.data.ordinal) &&
      typeof parsed.data.delta === "string"
    ) {
      const key = `${parsed.type}:${parsed.data.sessionID}:${parsed.data.assistantMessageID}:${parsed.data.ordinal}`;
      pushDelta(key, parsed.data.delta);
      continue;
    }
    timeline.push({ kind: "passthrough", canonical: canonicalJson(parsed) });
  }
  return { frameCount: frames.length, timeline };
}

// ---------------------------------------------------------------------------
// Execute all parity & reduction proofs
// ---------------------------------------------------------------------------

async function main() {
  const chunkings = ["whole", "lines", "bytes:7", "random"];

  // 1. ACP
  const acpRaw = buildAcpCorpus();
  const acpExpected = consumeAcpSemantics(acpRaw);
  let acpReducedFrames = 0;
  for (const chunking of chunkings) {
    const reduced = await runRustReducer("acp-jsonrpc", acpRaw, {
      chunking,
      flushIntervalMs: 50,
      stepMs: chunking === "random" ? 3 : 0,
    });
    const actual = consumeAcpSemantics(reduced);
    assert.deepStrictEqual(
      actual.timeline,
      acpExpected.timeline,
      `ACP semantic parity mismatch for chunking=${chunking}`,
    );
    if (chunking === "whole") acpReducedFrames = actual.frameCount;
  }
  // Verify the 80,000-char text run survived intact without 65,536 truncation!
  const longRun = acpExpected.timeline.find(
    (item) => item.kind === "textRun" && item.messageId === "msg_long",
  );
  assert.equal(longRun?.text.length, 80_000, "ACP 80,000-char text run must not truncate");
  const acpReductionPct = ((1 - acpReducedFrames / acpExpected.frameCount) * 100).toFixed(1);
  assert.ok(
    acpReducedFrames < acpExpected.frameCount * 0.25,
    `ACP frame reduction too low: ${acpExpected.frameCount} -> ${acpReducedFrames}`,
  );
  console.log(
    `[PASS] ACP parity (${chunkings.join(", ")}): frames ${acpExpected.frameCount} -> ${acpReducedFrames} (-${acpReductionPct}%)`,
  );

  // 2. Cursor
  const cursorRaw = buildCursorCorpus();
  const cursorExpected = consumeCursorSemantics(cursorRaw);
  let cursorReducedFrames = 0;
  for (const chunking of chunkings) {
    const reduced = await runRustReducer("cursor-stream-json", cursorRaw, {
      chunking,
      flushIntervalMs: 50,
      stepMs: chunking === "random" ? 3 : 0,
    });
    const actual = consumeCursorSemantics(reduced);
    assert.deepStrictEqual(
      actual.timeline,
      cursorExpected.timeline,
      `Cursor semantic parity mismatch for chunking=${chunking}`,
    );
    if (chunking === "whole") cursorReducedFrames = actual.frameCount;
  }
  const cursorReductionPct = ((1 - cursorReducedFrames / cursorExpected.frameCount) * 100).toFixed(
    1,
  );
  assert.ok(
    cursorReducedFrames < cursorExpected.frameCount * 0.25,
    `Cursor frame reduction too low: ${cursorExpected.frameCount} -> ${cursorReducedFrames}`,
  );
  console.log(
    `[PASS] Cursor parity (${chunkings.join(", ")}): frames ${cursorExpected.frameCount} -> ${cursorReducedFrames} (-${cursorReductionPct}%)`,
  );

  // 3. OpenCode2 SSE (Effect Sse.decode())
  const ocRaw = buildOpenCodeSseCorpus();
  const ocExpected = await consumeOpenCodeSseSemantics(ocRaw);
  let ocReducedFrames = 0;
  for (const chunking of chunkings) {
    const reduced = await runRustReducer("opencode-stream", ocRaw, {
      chunking,
      flushIntervalMs: 50,
      stepMs: chunking === "random" ? 3 : 0,
    });
    const actual = await consumeOpenCodeSseSemantics(reduced);
    assert.deepStrictEqual(
      actual.timeline,
      ocExpected.timeline,
      `OpenCode2 SSE semantic parity mismatch for chunking=${chunking}`,
    );
    if (chunking === "whole") ocReducedFrames = actual.frameCount;
  }
  const ocReductionPct = ((1 - ocReducedFrames / ocExpected.frameCount) * 100).toFixed(1);
  assert.ok(
    ocReducedFrames < ocExpected.frameCount * 0.35,
    `OpenCode2 frame reduction too low: ${ocExpected.frameCount} -> ${ocReducedFrames}`,
  );
  console.log(
    `[PASS] OpenCode2 SSE parity (${chunkings.join(", ")}): frames ${ocExpected.frameCount} -> ${ocReducedFrames} (-${ocReductionPct}%)`,
  );

  // 4. OpenCode NDJSON (v2 + v1 message.part.delta) + 1-byte chunking sanity check
  const ocNdjsonLines = [];
  for (let i = 0; i < 60; i++) {
    ocNdjsonLines.push(
      JSON.stringify({
        type: "session.text.delta",
        data: { sessionID: "s_nd", assistantMessageID: "m_nd", ordinal: 0, delta: `nd${i} ` },
      }),
    );
  }
  for (let i = 0; i < 60; i++) {
    ocNdjsonLines.push(
      JSON.stringify({
        type: "message.part.delta",
        properties: {
          sessionID: "s_nd",
          messageID: "m_v1",
          partID: "p_v1",
          field: "text",
          delta: `v1-${i} `,
        },
      }),
    );
  }
  ocNdjsonLines.push(
    JSON.stringify({
      type: "session.execution.succeeded",
      data: { sessionID: "s_nd" },
    }),
  );
  const ocNdjsonRaw = Buffer.from(ocNdjsonLines.join("\n") + "\n", "utf8");
  const ocNdjsonReduced = await runRustReducer("opencode-stream", ocNdjsonRaw, {
    chunking: "bytes:13",
    flushIntervalMs: 50,
  });
  const ndLinesOut = ocNdjsonReduced
    .toString("utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l));
  assert.equal(ndLinesOut.length, 3);
  assert.equal(ndLinesOut[0].data.delta, Array.from({ length: 60 }, (_, i) => `nd${i} `).join(""));
  assert.equal(
    ndLinesOut[1].properties.delta,
    Array.from({ length: 60 }, (_, i) => `v1-${i} `).join(""),
  );
  assert.equal(ndLinesOut[2].type, "session.execution.succeeded");
  console.log(
    `[PASS] OpenCode NDJSON (v2+v1) parity (bytes:13): frames ${ocNdjsonLines.length} -> ${ndLinesOut.length} (-${((1 - ndLinesOut.length / ocNdjsonLines.length) * 100).toFixed(1)}%)`,
  );

  console.log("ALL PROVCORE ACP / CURSOR / OPENCODE2 PARITY CHECKS PASSED.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
