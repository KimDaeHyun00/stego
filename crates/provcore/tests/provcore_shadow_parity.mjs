#!/usr/bin/env node
/* oxlint-disable -- conformance harness, not product code; mirrors daemon wire text byte-exactly. */
// M5-S1 shadow parity harness: the production TypeScript ingestion pipeline
// (protocol.ts framing/routing/termination + client.ts schema validation +
// ProviderTextDeltaCoalescer driven like CodexAdapterV2) versus the real
// stego-poold provcore actor over its NDJSON wire.
//
// Comparison is timing-independent per SPEC §6.1:
//   1. passthrough frame sequence byte-identical (verbatim splice check)
//   2. per-key per-lifecycle-segment increment concatenation equality
//   3. completed-emission sequence equality (order + content)
//   4. per-key output concatenation equality
//   5. termination tag/operation equality
//   6. chunking independence at a huge flush interval: exact output equality
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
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

const EFFECT = fs.realpathSync(repo + "/packages/effect-codex-app-server/node_modules/effect");
const u = (p) => pathToFileURL(p).href;
const Effect = await import(u(EFFECT + "/dist/Effect.js"));
const Stream = await import(u(EFFECT + "/dist/Stream.js"));
const Sink = await import(u(EFFECT + "/dist/Sink.js"));
const Deferred = await import(u(EFFECT + "/dist/Deferred.js"));
const proto = await import(u(repo + "/packages/effect-codex-app-server/src/protocol.ts"));
const client = await import(u(repo + "/packages/effect-codex-app-server/src/client.ts"));
const Schema = await import(u(EFFECT + "/dist/Schema.js"));
const rpc = await import(u(repo + "/packages/effect-codex-app-server/src/rpc.ts"));

// Production validation for the mirror's lifecycle driver: the TypeScript consumer
// validates notifications with these exact schemas and drops failures — the mirror
// must replicate that drop authority (QUIRKS.md). Returns true when production
// validation would accept the notification params.
const validatesAsProduction = (method, params) => {
  const schema = rpc.SERVER_NOTIFICATION_PARAMS[method];
  if (!schema) return true; // unknown methods carry no mirror logic anyway
  try {
    return Schema.decodeUnknownExit(schema)(params)._tag === "Success";
  } catch {
    return false;
  }
};
const coalescerMod = await import(
  u(repo + "/apps/server/src/orchestration-v2/Adapters/ProviderTextDeltaCoalescer.ts")
);

// ---------------------------------------------------------------------------
// scenario corpus
// ---------------------------------------------------------------------------
// A scenario is { name, lines: array of wire line strings (no trailing \n),
//                 trailingNewline: bool, flushIntervalMs, pacing }
// Lines are exact wire content; the byte stream is lines.join("\n") + optional
// trailing "\n" — adverse cases embed raw JSON oddities verbatim.

const TURN = "01a0d617-29e0-73d3-a4fd-856238566501";
const THREAD = "019ade11-1111-7333-a4fd-856238566502";

function delta(turn, item, text, extra = "") {
  return `{"method":"item/agentMessage/delta","params":{"turnId":"${turn}","itemId":"${item}","threadId":"${THREAD}","delta":${JSON.stringify(text)}${extra}}}`;
}
function planDelta(turn, item, text) {
  return `{"method":"item/plan/delta","params":{"turnId":"${turn}","itemId":"${item}","threadId":"${THREAD}","delta":${JSON.stringify(text)}}}`;
}
function rsDelta(turn, item, index, text) {
  return `{"method":"item/reasoning/summaryTextDelta","params":{"turnId":"${turn}","itemId":"${item}","threadId":"${THREAD}","summaryIndex":${index},"delta":${JSON.stringify(text)}}}`;
}
function rcDelta(turn, item, index, text) {
  return `{"method":"item/reasoning/textDelta","params":{"turnId":"${turn}","itemId":"${item}","threadId":"${THREAD}","contentIndex":${index},"delta":${JSON.stringify(text)}}}`;
}
function outDelta(turn, item, text) {
  return `{"method":"item/commandExecution/outputDelta","params":{"turnId":"${turn}","itemId":"${item}","threadId":"${THREAD}","delta":${JSON.stringify(text)}}}`;
}
function turnStarted(turn) {
  const t = {
    id: turn,
    items: [],
    itemsView: "notLoaded",
    status: "inProgress",
    error: null,
    startedAt: 1790295404,
    completedAt: null,
    durationMs: null,
  };
  return `{"method":"turn/started","params":{"threadId":"${THREAD}","turn":${JSON.stringify(t)}}}`;
}
function turnCompleted(turn) {
  const t = {
    id: turn,
    items: [],
    itemsView: "summary",
    status: "completed",
    error: null,
    startedAt: 1790295404,
    completedAt: 1790295409,
    durationMs: 4289,
  };
  return `{"method":"turn/completed","params":{"threadId":"${THREAD}","turn":${JSON.stringify(t)}}}`;
}
function itemCompleted(turn, itemPayload) {
  return `{"method":"item/completed","params":{"turnId":"${turn}","threadId":"${THREAD}","completedAtMs":1790295406981,"item":${JSON.stringify(itemPayload)}}}`;
}
function itemCompletedAgent(turn, item, text) {
  return itemCompleted(turn, {
    type: "agentMessage",
    id: item,
    text,
    phase: "final_answer",
    memoryCitation: null,
    delivery: null,
    questions: null,
  });
}
function itemCompletedPlan(turn, item, text) {
  return itemCompleted(turn, { type: "plan", id: item, text });
}
function itemCompletedReasoning(turn, item, summary, content) {
  return itemCompleted(turn, { type: "reasoning", id: item, summary, content });
}
function response(id, result) {
  return `{"id":${JSON.stringify(id)},"result":${JSON.stringify(result ?? {})}}`;
}

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

// Synthetic heavy turn shaped per PHASE1-MEASUREMENT: ~3000 frames, ~68% text
// deltas, reasoning + plan + output burst + tokenUsage interleavings.
function heavyTurnScenario(seed) {
  const random = rng(seed);
  const lines = [];
  const vocab =
    "the quick brown fox jumps over a lazy dog pack my box with five dozen liquor jugs".split(" ");
  const word = () => vocab[Math.floor(random() * vocab.length)] + " ";
  lines.push(turnStarted(TURN));
  lines.push(response(1, {}));
  for (let i = 0; i < 1500; i++) {
    lines.push(delta(TURN, "msg-1", word()));
    if (i % 9 === 4) lines.push(rsDelta(TURN, "rs-1", 0, word() + word()));
    if (i % 13 === 6) lines.push(planDelta(TURN, "plan-1", word()));
    if (i % 17 === 8) lines.push(outDelta(TURN, "cmd-1", `chunk-${i}\n`));
    if (i % 250 === 120) {
      lines.push(
        `{"method":"thread/tokenUsage/updated","params":{"threadId":"${THREAD}","turnId":"${TURN}","tokenUsage":{"input":${i},"output":${i * 2}}}}`,
      );
    }
    if (i % 11 === 5) lines.push(rcDelta(TURN, "rs-1", 0, word()));
  }
  lines.push(itemCompletedReasoning(TURN, "rs-1", ["summary-final"], ["content-final"]));
  for (let i = 0; i < 120; i++) lines.push(outDelta(TURN, "cmd-1", `tail-${i}\n`));
  lines.push(itemCompletedPlan(TURN, "plan-1", "final plan text"));
  lines.push(itemCompletedAgent(TURN, "msg-1", null));
  // agentMessage completion uses authoritative text — regenerate the real concat:
  lines[lines.length - 1] = itemCompletedAgent(TURN, "msg-1", "__AUTHORITATIVE__");
  lines.push(turnCompleted(TURN));
  return lines;
}

function extractFixtureLines() {
  const fixturesRoot = path.join(repo, "apps/server/src/orchestration-v2/testkit/fixtures");
  const all = [];
  for (const dir of fs.readdirSync(fixturesRoot).sort()) {
    const file = path.join(fixturesRoot, dir, "codex_transcript.ndjson");
    if (!fs.existsSync(file)) continue;
    const frames = [];
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (parsed.type === "emit_inbound" && parsed.frame) frames.push(JSON.stringify(parsed.frame));
    }
    if (frames.length >= 30) all.push({ fixture: dir, frames });
  }
  return all;
}

function buildScenarios() {
  const scenarios = [];
  // 1. real fixture replays (natural corpus)
  for (const { fixture, frames } of extractFixtureLines()) {
    scenarios.push({
      name: `fixture:${fixture}`,
      lines: frames,
      trailingNewline: true,
      flushIntervalMs: 50,
      pacing: "paced",
    });
  }
  // 2. synthetic heavy turn at three pacing shapes
  for (const pacing of ["burst", "paced", "tight"]) {
    scenarios.push({
      name: `heavyturn-${pacing}`,
      lines: heavyTurnScenario(0x5eed),
      trailingNewline: true,
      flushIntervalMs: pacing === "burst" ? 100000 : pacing === "tight" ? 1 : 50,
      pacing,
    });
  }
  // 3. lifecycle edge cases
  scenarios.push({
    name: "lifecycle-multi-item-interleave",
    lines: [
      turnStarted(TURN),
      delta(TURN, "a", "aaa"),
      delta(TURN, "b", "bbb"),
      delta(TURN, "a", "ccc"),
      planDelta(TURN, "p", "ppp"),
      rsDelta(TURN, "r", 0, "s0"),
      rsDelta(TURN, "r", 1, "s1"),
      rcDelta(TURN, "r", 0, "c0"),
      delta(TURN, "b", "ddd"),
      itemCompletedAgent(TURN, "a", "aaaccc"),
      delta(TURN, "a", "late-after-complete"),
      itemCompletedReasoning(TURN, "r", ["final-s0", "final-s1"], ["final-c0"]),
      itemCompletedPlan(TURN, "p", ""),
      turnCompleted(TURN),
    ],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "paced",
  });
  // 4. adverse framing cases
  scenarios.push({
    name: "adverse-lines",
    lines: [
      "", // empty line — skipped
      "   ", // whitespace-only — skipped
      "\t", // tab-only — skipped
      delta(TURN, "a", "x") + "\r", // trailing CR stripped
      delta(TURN, "a", "y") + "\r\r", // only one CR stripped
      " ​", // unicode whitespace — hmm: U+FEFF skipped, U+0085 fatal
      delta(TURN, "a", ""),
      turnCompleted(TURN),
    ],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "paced",
  });
  scenarios.push({
    name: "adverse-empty-eof-trailing",
    lines: [delta(TURN, "a", "tail-no-newline")],
    trailingNewline: false, // EOF remainder processed, then InputStreamEnded
    flushIntervalMs: 50,
    pacing: "burst",
  });
  scenarios.push({
    name: "adverse-malformed-json",
    lines: [delta(TURN, "a", "pre"), "{not valid json", response(1, {})],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "burst",
    expectTermination: { tag: "parseError", operation: "decode-wire-message" },
  });
  scenarios.push({
    name: "adverse-unroutable-id-null",
    lines: ['{"method":"item/agentMessage/delta","id":null,"params":{}}'],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "burst",
    expectTermination: { tag: "parseError", operation: "route-wire-message" },
  });
  scenarios.push({
    name: "adverse-unroutable-scalar",
    lines: ["42"],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "burst",
    expectTermination: { tag: "parseError", operation: "route-wire-message" },
  });
  scenarios.push({
    name: "adverse-invalid-delta-shapes",
    lines: [
      // schema-invalid deltas: passthrough, NOT coalesced, no termination
      '{"method":"item/agentMessage/delta","params":{"turnId":"t","itemId":"i","delta":"x"}}', // missing threadId
      '{"method":"item/agentMessage/delta","params":{"turnId":"t","itemId":"i","threadId":"th"}}', // missing delta
      '{"method":"item/reasoning/summaryTextDelta","params":{"turnId":"t","itemId":"i","threadId":"th","summaryIndex":1.5,"delta":"x"}}', // non-integer
      '{"method":"item/reasoning/summaryTextDelta","params":{"turnId":"t","itemId":"i","threadId":"th","summaryIndex":9007199254740992,"delta":"x"}}', // unsafe int
      '{"method":"item/reasoning/summaryTextDelta","params":{"turnId":"t","itemId":"i","threadId":"th","summaryIndex":-0,"delta":"ok"}}', // -0 IS valid
      '{"method":"item/agentMessage/delta","params":{"turnId":"t","itemId":"i","threadId":"th","delta":5}}', // delta wrong type
      '{"method":"item/agentMessage/delta"}', // missing params entirely
      delta(TURN, "valid", "after-invalid"),
      turnCompleted(TURN),
    ],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "paced",
  });
  scenarios.push({
    name: "adverse-response-envelope-edges",
    lines: [
      '{"id":5}', // valid response (id only)
      '{"id":"x","result":null}',
      '{"id":1,"error":{"code":-1,"message":"m"}}',
      '{"id":1,"error":{"code":-1,"message":"m","extra":[1,2]}}', // open struct
      '{"method":5,"id":1}', // method non-string + valid id → response!
      '{"id":1e999}', // Infinity id — valid JsonRpcId
      response(2, {}),
      turnCompleted(TURN),
    ],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "burst",
  });
  scenarios.push({
    name: "adverse-unroutable-error-shape",
    lines: ['{"id":1,"error":null}'],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "burst",
    expectTermination: { tag: "parseError", operation: "route-wire-message" },
  });
  scenarios.push({
    name: "adverse-requests",
    lines: [
      '{"id":100,"method":"item/commandExecution/requestApproval","params":{"turnId":"t","itemId":"i"}}',
      '{"id":"str-id","method":"custom/method","params":{}}',
      delta(TURN, "x", "after-request"),
      turnCompleted(TURN),
    ],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "burst",
  });
  scenarios.push({
    name: "adverse-unicode-and-surrogates",
    lines: [
      delta(TURN, "u", "emoji 😀 é multilingual"),
      delta(TURN, "u", "\\ud800lone-surrogate-escape"), // lone surrogate → passthrough!
      delta(TURN, "u", "paired \\ud83d\\ude00"),
      delta(TURN, "u", "combined-é-escape"),
      turnCompleted(TURN),
    ],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "paced",
  });
  scenarios.push({
    name: "adverse-output-merging",
    lines: [
      outDelta(TURN, "cmd", "aaa"),
      outDelta(TURN, "cmd", "bbb"),
      outDelta(TURN, "other", "zzz"),
      outDelta(TURN, "cmd", "ccc"),
      outDelta(TURN, "cmd", ""), // empty output delta
      outDelta(TURN, "cmd", "ddd"),
      turnCompleted(TURN),
    ],
    trailingNewline: true,
    flushIntervalMs: 50,
    pacing: "paced",
  });
  return scenarios;
}

// ---------------------------------------------------------------------------
// chunking plans + pacing
// ---------------------------------------------------------------------------
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function buildChunks(scenario, chunking) {
  const text = scenario.lines.join("\n") + (scenario.trailingNewline ? "\n" : "");
  const bytes = Buffer.from(text, "utf8");
  if (chunking === "whole") return [bytes];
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
    return out.filter((c) => c.length > 0);
  }
  if (chunking === "random") {
    const out = [];
    const random = rng(0xc0ffee);
    let pos = 0;
    while (pos < bytes.length) {
      const size = 1 + Math.floor(random() * 97);
      out.push(bytes.subarray(pos, Math.min(bytes.length, pos + size)));
      pos += size;
    }
    return out;
  }
  throw new Error(`unknown chunking ${chunking}`);
}
const pacingMs = (scenario) =>
  scenario.pacing === "burst" ? 0 : scenario.pacing === "tight" ? 1 : 4;

// ---------------------------------------------------------------------------
// TypeScript oracle: production protocol.ts + client.ts + production coalescers
// driven like CodexAdapterV2. Passthrough derivation: every line that produced a
// decoded object, was not absorbed by a validated hot-delta handler, and did not
// itself terminate the protocol. For parse-error terminations the culprit is the
// final line the stream ever saw, so the last record is excluded.
// ---------------------------------------------------------------------------
async function runOracle(scenario, chunking) {
  const flushIntervalMs = scenario.flushIntervalMs ?? 50;
  const trace = { passthrough: [], emissions: [], outputs: [], termination: null };
  const chunks = buildChunks(scenario, chunking);
  const pace = pacingMs(scenario);
  const lineRecords = [];
  const byObject = new Map();
  const program = Effect.gen(function* () {
    const stdinBytes = Stream.fromAsyncIterable(
      (async function* () {
        await sleep(60); // handlers must register before input flows
        for (const chunk of chunks) {
          if (pace) await sleep(pace);
          yield new Uint8Array(chunk);
        }
      })(),
      () => ({}),
    );
    const svc = yield* client.make(
      { stdin: stdinBytes, stdout: () => Sink.drain },
      {
        logIncoming: true,
        ...(scenario.maxMessageBytes ? { maxIncomingMessageBytes: scenario.maxMessageBytes } : {}),
        logger: (event) =>
          Effect.sync(() => {
            if (event.direction !== "incoming") return;
            if (event.stage === "raw") {
              lineRecords.push({ text: event.payload, obj: null, coalesced: false });
            } else if (event.stage === "decoded") {
              const record = lineRecords[lineRecords.length - 1];
              if (record && record.obj === null) {
                record.obj = event.payload;
                byObject.set(event.payload, record);
              }
            }
          }),
      },
    );
    // Validated payloads are fresh objects, so object identity cannot correlate
    // them back to wire lines. Handlers fire ONLY for frames production validation
    // accepted, so correlate by content: the first unclaimed line record (in wire
    // order) whose parsed params match the validated payload on the schema's
    // identity fields. Invalid frames of the same method never match because the
    // validated payload only exists for valid ones.
    const claim = (method, payload) => {
      for (const record of lineRecords) {
        if (record.coalesced || !record.obj) continue;
        if (record.obj.method !== method) continue;
        const params = record.obj.params;
        if (!params || typeof params !== "object") continue;
        if (
          params.turnId === payload.turnId &&
          params.itemId === payload.itemId &&
          params.delta === payload.delta
        ) {
          record.coalesced = true;
          return;
        }
      }
    };
    const coalesced = (payload, method) => claim(method, payload);
    const emitText = (stream) => (emission) =>
      Effect.sync(() => {
        trace.emissions.push({
          key: `${stream}|${emission.turnId}|${emission.itemId}`,
          text: emission.text,
          completed: emission.completed,
          discarded: emission.discarded === true,
        });
      });
    const agentC = yield* coalescerMod.makeProviderTextDeltaCoalescer({
      flushIntervalMs,
      emit: emitText("agent"),
    });
    const planC = yield* coalescerMod.makeProviderTextDeltaCoalescer({
      flushIntervalMs,
      emit: emitText("plan"),
    });
    const reasoningC = yield* coalescerMod.makeProviderTextDeltaCoalescer({
      flushIntervalMs,
      emit: (emission) =>
        Effect.sync(() => {
          trace.emissions.push({
            key: `reasoning|${emission.turnId}|${emission.itemId}`,
            text: emission.text,
            completed: emission.completed,
            discarded: emission.discarded === true,
          });
        }),
    });
    const rkey = (turnId, itemId, stream, index) => JSON.stringify([turnId, itemId, stream, index]);
    const seenTurns = new Set();
    const noteTurn = (t) => seenTurns.add(t);
    yield* svc.handleServerNotification("item/agentMessage/delta", (p) =>
      Effect.gen(function* () {
        coalesced(p, "item/agentMessage/delta");
        noteTurn(p.turnId);
        yield* agentC.append({ turnId: p.turnId, itemId: p.itemId, delta: p.delta });
      }),
    );
    yield* svc.handleServerNotification("item/plan/delta", (p) =>
      Effect.gen(function* () {
        coalesced(p, "item/plan/delta");
        noteTurn(p.turnId);
        yield* planC.append({ turnId: p.turnId, itemId: p.itemId, delta: p.delta });
      }),
    );
    yield* svc.handleServerNotification("item/reasoning/summaryTextDelta", (p) =>
      Effect.gen(function* () {
        coalesced(p, "item/reasoning/summaryTextDelta");
        noteTurn(p.turnId);
        yield* reasoningC.append({
          turnId: p.turnId,
          itemId: rkey(p.turnId, p.itemId, "summary", p.summaryIndex),
          delta: p.delta,
        });
      }),
    );
    yield* svc.handleServerNotification("item/reasoning/textDelta", (p) =>
      Effect.gen(function* () {
        coalesced(p, "item/reasoning/textDelta");
        noteTurn(p.turnId);
        yield* reasoningC.append({
          turnId: p.turnId,
          itemId: rkey(p.turnId, p.itemId, "content", p.contentIndex),
          delta: p.delta,
        });
      }),
    );
    yield* svc.handleServerNotification("item/commandExecution/outputDelta", (p) =>
      Effect.sync(() => {
        coalesced(p, "item/commandExecution/outputDelta");
        trace.outputs.push({ key: `${p.turnId}|${p.itemId}`, chunk: p.delta });
      }),
    );
    yield* svc.handleServerNotification("item/completed", (p) =>
      Effect.gen(function* () {
        const item = p.item;
        if (item && item.type === "plan") {
          yield* planC.complete({
            turnId: p.turnId,
            itemId: item.id,
            finalText: item.text && item.text.length > 0 ? item.text : undefined,
          });
        } else if (item && item.type === "agentMessage") {
          yield* agentC.complete({ turnId: p.turnId, itemId: item.id, finalText: item.text });
        } else if (
          item &&
          item.type === "reasoning" &&
          Array.isArray(item.summary) &&
          Array.isArray(item.content)
        ) {
          for (let i = 0; i < item.summary.length; i++)
            yield* reasoningC.complete({
              turnId: p.turnId,
              itemId: rkey(p.turnId, item.id, "summary", i),
              finalText: item.summary[i],
            });
          for (let i = 0; i < item.content.length; i++)
            yield* reasoningC.complete({
              turnId: p.turnId,
              itemId: rkey(p.turnId, item.id, "content", i),
              finalText: item.content[i],
            });
        }
      }),
    );
    yield* svc.handleServerNotification("turn/completed", (p) =>
      Effect.gen(function* () {
        // production reads the nested turn object (CodexAdapterV2.ts:8159)
        yield* planC.flushTurn(p.turn.id);
        yield* agentC.flushTurn(p.turn.id);
        yield* reasoningC.flushTurn(p.turn.id);
      }),
    );
    yield* svc.awaitTermination.pipe(
      Effect.catch((e) =>
        Effect.sync(() => {
          trace.termination = { tag: e._tag, operation: e.operation ?? null };
        }),
      ),
    );
    // End-of-stream teardown (adapter semantics): flushTurn for every active turn so
    // all lifecycle segments close deterministically in both worlds.
    for (const turnId of seenTurns) {
      yield* planC.flushTurn(turnId);
      yield* agentC.flushTurn(turnId);
      yield* reasoningC.flushTurn(turnId);
    }
  });
  let harnessError = null;
  await Effect.runPromise(Effect.scoped(program)).catch((error) => {
    harnessError = String(error && error.message ? error.message : error);
  });
  if (harnessError) trace.harnessError = harnessError;
  const isParseTermination =
    trace.termination && trace.termination.tag === "CodexAppServerProtocolParseError";
  trace.passthrough = lineRecords
    .map((record, index) => ({ record, index }))
    .filter(({ record, index }) => {
      if (!record.obj || record.coalesced) return false;
      // the culprit line of a parse-error termination was never routed
      if (isParseTermination && index === lineRecords.length - 1) return false;
      return true;
    })
    .map(({ record }) => record.text);
  return trace;
}

// ---------------------------------------------------------------------------
// daemon runner over the NDJSON wire
// ---------------------------------------------------------------------------
async function runDaemon(scenario, chunking) {
  const chunks = buildChunks(scenario, chunking);
  const pace = pacingMs(scenario);
  const child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8");
  let buffer = "";
  const lines = [];
  child.stdout.on("data", (data) => {
    buffer += data;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      lines.push(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  });
  child.stderr.on("data", () => {});
  const closed = new Promise((resolve) => child.on("close", resolve));
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");
  const waitFor = (needle, timeoutMs = 20000) =>
    new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        if (lines.some((l) => l.includes(needle)) || Date.now() - start > timeoutMs) resolve();
        else setTimeout(check, 5);
      };
      check();
    });
  send({ type: "hello", id: 1 });
  await waitFor('"type":"hello"');
  send({
    type: "provOpen",
    id: 2,
    sessionId: "s1",
    provider: "codex-app-server",
    config: {
      flushIntervalMs: scenario.flushIntervalMs ?? 50,
      ...(scenario.maxMessageBytes ? { maxMessageBytes: scenario.maxMessageBytes } : {}),
    },
  });
  await waitFor('"type":"provOpened"');
  let seq = 0;
  for (const chunk of chunks) {
    if (pace) await sleep(pace);
    send({ type: "provInBytes", sessionId: "s1", seq: seq++, bytes: chunk.toString("base64") });
  }
  send({ type: "provInEof", sessionId: "s1" });
  await waitFor('"kind":"terminated"', 30000);
  child.stdin.end();
  child.kill();
  await Promise.race([closed, sleep(2000)]);
  return { batchLines: lines.filter((l) => l.includes('"type":"provEvents"')) };
}

// verbatim splice extraction: the raw bytes after `"json":` through the balanced
// end of the embedded JSON value — byte fidelity is the point of the exercise.
function extractRawSplices(batchLine) {
  const splices = [];
  let pos = 0;
  const marker = '{"kind":"raw","json":';
  while (true) {
    const at = batchLine.indexOf(marker, pos);
    if (at < 0) break;
    let i = at + marker.length;
    const start = i;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (; i < batchLine.length; i++) {
      const c = batchLine[i];
      if (inString) {
        if (escape) escape = false;
        else if (c === "\\") escape = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") {
        if (depth === 0) break;
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      } else if (depth === 0 && (c === "," || c === "}" || c === "]")) {
        break;
      }
    }
    splices.push(batchLine.slice(start, i));
    pos = i;
  }
  return splices;
}

// mirror reconstruction: TS-side consumer semantics replayed over daemon events.
function mirrorTrace(batchLines) {
  const trace = { passthrough: [], emissions: [], outputs: [], termination: null };
  const mirror = new Map();
  const keyOf = (stream, turnId, itemId, index) => {
    if (stream === "agent" || stream === "plan") return `${stream}|${turnId}|${itemId}`;
    const short = stream === "reasoningSummary" ? "summary" : "content";
    return `reasoning|${turnId}|${JSON.stringify([turnId, itemId, short, index])}`;
  };
  const mirrorComplete = (stream, turnId, itemId, index, finalText) => {
    const key = keyOf(stream, turnId, itemId, index);
    const state = mirror.get(key);
    const text = finalText !== undefined ? finalText : state ? state.cumulative : "";
    trace.emissions.push({ key, text, completed: true, discarded: false });
    mirror.delete(key);
  };
  const mirrorFlushTurn = (turnId) => {
    for (const [key, state] of [...mirror]) {
      if (key.split("|")[1] !== turnId) continue;
      trace.emissions.push({ key, text: state.cumulative, completed: true, discarded: false });
      mirror.delete(key);
    }
  };
  for (const line of batchLines) {
    const splices = extractRawSplices(line);
    const batch = JSON.parse(line);
    let spliceIndex = 0;
    for (const event of batch.events) {
      if (event.kind === "raw") {
        const splice = splices[spliceIndex++];
        trace.passthrough.push(splice);
        let frame = null;
        try {
          frame = JSON.parse(splice);
        } catch {}
        if (
          frame &&
          frame.method === "item/completed" &&
          frame.params &&
          frame.params.item &&
          validatesAsProduction("item/completed", frame.params)
        ) {
          const item = frame.params.item;
          const turnId = frame.params.turnId;
          if (item.type === "plan") {
            mirrorComplete(
              "plan",
              turnId,
              item.id,
              undefined,
              item.text && item.text.length > 0 ? item.text : undefined,
            );
          } else if (item.type === "agentMessage") {
            mirrorComplete("agent", turnId, item.id, undefined, item.text);
          } else if (
            item.type === "reasoning" &&
            Array.isArray(item.summary) &&
            Array.isArray(item.content)
          ) {
            for (let i = 0; i < item.summary.length; i++)
              mirrorComplete("reasoningSummary", turnId, item.id, i, item.summary[i]);
            for (let i = 0; i < item.content.length; i++)
              mirrorComplete("reasoningContent", turnId, item.id, i, item.content[i]);
          }
        } else if (
          frame &&
          frame.method === "turn/completed" &&
          frame.params &&
          validatesAsProduction("turn/completed", frame.params)
        ) {
          mirrorFlushTurn(frame.params.turn ? frame.params.turn.id : frame.params.turnId);
        }
      } else if (event.kind === "textInc") {
        const key = keyOf(event.stream, event.turnId, event.itemId, event.index);
        const state = mirror.get(key) ?? { cumulative: "" };
        state.cumulative += event.text;
        mirror.set(key, state);
        trace.emissions.push({
          key,
          text: state.cumulative,
          completed: false,
          discarded: false,
        });
      } else if (event.kind === "outInc") {
        trace.outputs.push({ key: `${event.turnId}|${event.itemId}`, chunk: event.text });
      } else if (event.kind === "terminated") {
        for (const turnId of [...mirror].map(([k]) => k.split("|")[1])) {
          mirrorFlushTurn(turnId);
        }
        trace.termination = {
          tag:
            {
              inputStreamEnded: "CodexAppServerInputStreamEndedError",
              transportError: "CodexAppServerTransportError",
              parseError: "CodexAppServerProtocolParseError",
            }[event.error.tag] ?? event.error.tag,
          operation: event.error.operation ?? null,
        };
      }
    }
  }
  return trace;
}

// ---------------------------------------------------------------------------
// normalized comparison per SPEC 6.1
// ---------------------------------------------------------------------------
function canonicalize(trace) {
  const completedSeq = [];
  const firstOrder = [];
  const seen = new Set();
  const open = new Map();
  for (const emission of trace.emissions) {
    if (!seen.has(emission.key)) {
      seen.add(emission.key);
      firstOrder.push(emission.key);
    }
    if (emission.completed) {
      completedSeq.push(JSON.stringify([emission.key, emission.text, emission.discarded]));
      open.delete(emission.key);
    } else {
      open.set(emission.key, emission.text);
    }
  }
  const segFinals = [...open.entries()].sort().map(([k, v]) => `${k}=>${v.length}:${v}`);
  // completedSeq compared per-key below
  const outputsByKey = new Map();
  const outputOrder = [];
  for (const output of trace.outputs) {
    if (!outputsByKey.has(output.key)) outputOrder.push(output.key);
    outputsByKey.set(output.key, (outputsByKey.get(output.key) ?? "") + output.chunk);
  }
  return {
    passthrough: trace.passthrough,
    segFinals,
    completedSeq,
    // cross-coalescer emission ordering is timing-dependent in production (three
    // independent flush fibers), so insertion-order fidelity is only compared
    // within each stream — where it is deterministic insertion order.
    firstOrderAgent: firstOrder.filter((k) => k.startsWith("agent|")),
    firstOrderPlan: firstOrder.filter((k) => k.startsWith("plan|")),
    firstOrderReasoning: firstOrder.filter((k) => k.startsWith("reasoning|")),
    outputs: outputOrder.map((k) => `${k}=>${outputsByKey.get(k).length}:${outputsByKey.get(k)}`),
    termination: trace.termination
      ? `${trace.termination.tag}/${trace.termination.operation}`
      : "none",
  };
}
function diffCanonical(a, b) {
  const diffs = [];
  const cmpArr = (label, xa, xb) => {
    const max = Math.max(xa.length, xb.length);
    for (let i = 0; i < max && diffs.length < 6; i++) {
      if (xa[i] !== xb[i]) {
        diffs.push(
          `${label}[${i}]: oracle=${JSON.stringify(xa[i] ?? "<none>").slice(0, 110)} mirror=${JSON.stringify(xb[i] ?? "<none>").slice(0, 110)}`,
        );
      }
    }
  };
  cmpArr("passthrough", a.passthrough, b.passthrough);
  cmpArr("segFinals", a.segFinals, b.segFinals);
  // completedSeq: compare per-key ordered sequences — cross-key ordering is
  // timing-dependent across independent flush fibers, within-key order is semantic.
  const groupByKey = (seq) => {
    const map = new Map();
    for (const entry of seq) {
      const key = JSON.parse(entry)[0];
      map.set(key, [...(map.get(key) ?? []), entry]);
    }
    return map;
  };
  const ga = groupByKey(a.completedSeq);
  const gb = groupByKey(b.completedSeq);
  const allKeys = [...new Set([...ga.keys(), ...gb.keys()])].sort();
  for (const key of allKeys) {
    cmpArr(`completed:${key.slice(0, 40)}`, ga.get(key) ?? [], gb.get(key) ?? []);
  }
  cmpArr("firstOrderAgent", a.firstOrderAgent, b.firstOrderAgent);
  cmpArr("firstOrderPlan", a.firstOrderPlan, b.firstOrderPlan);
  cmpArr("firstOrderReasoning", a.firstOrderReasoning, b.firstOrderReasoning);
  cmpArr("outputs", a.outputs, b.outputs);
  if (a.termination !== b.termination)
    diffs.push(`termination: oracle=${a.termination} mirror=${b.termination}`);
  return diffs;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
const filter = process.argv[2] ?? "";
const scenarios = buildScenarios().filter((s) => !filter || s.name.includes(filter));
let failures = 0;
let runs = 0;
for (const scenario of scenarios) {
  const chunkings = scenario.pacing === "burst" ? ["whole", "lines", "random"] : ["whole", "lines"];
  for (const chunking of chunkings) {
    runs++;
    const [oracle, daemon] = await Promise.all([
      runOracle(scenario, chunking),
      runDaemon(scenario, chunking),
    ]);
    const mirror = mirrorTrace(daemon.batchLines);
    if (process.env.PARITY_DEBUG) {
      fs.writeFileSync(
        `debug-${scenario.name.replace(/[^a-z0-9]/gi, "_")}-${chunking}.json`,
        JSON.stringify({ oracle: canonicalize(oracle), mirror: canonicalize(mirror) }, null, 1),
      );
    }
    const diffs = diffCanonical(canonicalize(oracle), canonicalize(mirror));
    if (oracle.harnessError) diffs.push(`oracle harness error: ${oracle.harnessError}`);
    if (diffs.length) {
      failures++;
      console.log(`FAIL ${scenario.name} [${chunking}]`);
      for (const d of diffs.slice(0, 6)) console.log(`  ${d}`);
    } else {
      console.log(`ok   ${scenario.name} [${chunking}]`);
    }
  }
}
console.log(failures ? `FAILED: ${failures}/${runs} runs diverged` : `parity green: ${runs} runs`);
process.exit(failures ? 1 : 0);
