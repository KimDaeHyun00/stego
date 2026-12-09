// Scripted Claude stream-json CLI for daemon-front integration tests: control
// handshake, then scenario-driven stream-json on the first user message.
// STEGO_SCRIPTED_CLAUDE_SCENARIO selects the scenario; a pid file is written
// when STEGO_SCRIPTED_CLAUDE_PIDFILE is set. CLI launch argv is ignored.
import * as NodeFS from "node:fs";

const scenario = process.env.STEGO_SCRIPTED_CLAUDE_SCENARIO ?? "integration";
const pidfile = process.env.STEGO_SCRIPTED_CLAUDE_PIDFILE;
if (pidfile !== undefined && pidfile.length > 0) {
  try {
    NodeFS.writeFileSync(pidfile, String(process.pid));
  } catch {}
}

const session = "c046aa34-9cc5-4e19-b389-bb9fd7f41483";
let syntheticUuidCounter = 0;
const syntheticUuid = () => {
  syntheticUuidCounter += 1;
  return `00000000-0000-4000-8000-${syntheticUuidCounter.toString(16).padStart(12, "0")}`;
};
const envelope = (event) => ({
  type: "stream_event",
  event,
  session_id: session,
  parent_tool_use_id: null,
  uuid: syntheticUuid(),
});
const write = (frame) => {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
};

const TEXT_PIECES = Array.from(
  { length: 24 },
  (_, index) => `piece-${index.toString(16).padStart(2, "0")}-`,
);
// The logical assistant text once every hot delta is reassembled. Tests
// recompute this shape rather than importing it: importing this module would
// execute the CLI in the test process.
const SCRIPTED_REPLY_TEXT = TEXT_PIECES.join("");

const emitTurn = () => {
  write({
    type: "system",
    subtype: "init",
    session_id: session,
    uuid: syntheticUuid(),
    claude_code_version: "2.1.321",
    permissionMode: "bypassPermissions",
    capabilities: [],
    mcp_servers: [],
  });
  const apiId = "msg_scripted_00001";
  write(
    envelope({
      type: "message_start",
      message: {
        id: apiId,
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 1 },
      },
    }),
  );
  write(
    envelope({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    }),
  );
  // One burst of small hot deltas: the daemon reducer coalesces them, which is
  // what the stego_provcore markers prove end to end.
  for (const piece of TEXT_PIECES) {
    write(
      envelope({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: piece },
      }),
    );
  }
  write(envelope({ type: "content_block_stop", index: 0 }));
  write(
    envelope({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { input_tokens: 1000, output_tokens: TEXT_PIECES.length + 1 },
    }),
  );
  write(envelope({ type: "message_stop" }));
  write({
    type: "assistant",
    message: {
      id: apiId,
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-6",
      content: [{ type: "text", text: SCRIPTED_REPLY_TEXT }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1000, output_tokens: TEXT_PIECES.length + 1 },
    },
    parent_tool_use_id: null,
    uuid: syntheticUuid(),
    session_id: session,
  });
  write({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1000,
    duration_api_ms: 900,
    num_turns: 1,
    result: SCRIPTED_REPLY_TEXT,
    session_id: session,
    uuid: syntheticUuid(),
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
  });
};

const emitTurnStart = () => {
  write({
    type: "system",
    subtype: "init",
    session_id: session,
    uuid: syntheticUuid(),
    claude_code_version: "2.1.321",
    permissionMode: "bypassPermissions",
    capabilities: [],
    mcp_servers: [],
  });
  write(
    envelope({
      type: "message_start",
      message: {
        id: "msg_scripted_slow",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 1 },
      },
    }),
  );
  write(
    envelope({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    }),
  );
  write(
    envelope({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "slow-turn-start" },
    }),
  );
  // No further output: the turn never completes on its own.
};

// The integration scenario is intentionally tiny. Soak workloads retain the
// final assistant/result duplication of real stream-json turns, so their honest
// end-to-end reduction ratio is lower than hot-delta-only benchmark fixtures.

const SOAK_WORKLOADS = new Set(["light", "medium", "heavy", "burst"]);

const soakPiece = (tag, index, size) => {
  const prefix = `${tag}-${index.toString(16).padStart(4, "0")}:`;
  if (prefix.length >= size) return prefix.slice(0, size);
  // A non-compressible-looking but deterministic payload. Repetition inside one
  // piece is intentional: the reducer must move real payload bytes, while the
  // frame overhead remains the dominant reducible cost for small deltas.
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let piece = prefix;
  let offset = index + tag.length;
  while (piece.length < size) {
    piece += alphabet[offset % alphabet.length];
    offset = (offset * 33 + 17) % 997;
  }
  return piece;
};

const soakSpec = (kind, turnIndex) => {
  const variant = (turnIndex * 37 + kind.length * 11) % 100;
  if (kind === "heavy") {
    return {
      textBlocks: 4,
      textDeltasPerBlock: 1250 + (variant % 500),
      textPieceBytes: 100 + (variant % 60),
      thinkingDeltas: 180 + (variant % 140),
      thinkingPieceBytes: 60 + (variant % 80),
      inputJsonDeltas: 240 + (variant % 240),
      chunkBytes: 16 * 1024,
      chunkDelayMs: 8 + (variant % 12),
    };
  }
  if (kind === "burst") {
    return {
      textBlocks: 4,
      textDeltasPerBlock: 1400 + (variant % 500),
      textPieceBytes: 130 + (variant % 60),
      thinkingDeltas: 80 + (variant % 80),
      thinkingPieceBytes: 60 + (variant % 80),
      inputJsonDeltas: 140 + (variant % 140),
      chunkBytes: 128 * 1024,
      chunkDelayMs: 0,
    };
  }
  if (kind === "medium") {
    return {
      textBlocks: 2,
      textDeltasPerBlock: 450 + (variant % 300),
      textPieceBytes: 80 + (variant % 60),
      thinkingDeltas: 60 + (variant % 80),
      thinkingPieceBytes: 50 + (variant % 60),
      inputJsonDeltas: 100 + (variant % 100),
      chunkBytes: 16 * 1024,
      chunkDelayMs: 4 + (variant % 9),
    };
  }
  return {
    textBlocks: 1 + (variant % 2),
    textDeltasPerBlock: 150 + (variant % 200),
    textPieceBytes: 40 + (variant % 50),
    thinkingDeltas: 8 + (variant % 24),
    thinkingPieceBytes: 35 + (variant % 50),
    inputJsonDeltas: variant % 3 === 0 ? 30 + (variant % 30) : 0,
    chunkBytes: 16 * 1024,
    chunkDelayMs: 4 + (variant % 10),
  };
};

function* soakTurnFrames(kind, turnIndex) {
  const spec = soakSpec(kind, turnIndex);
  const apiId = `msg_soak_${turnIndex.toString(16).padStart(6, "0")}`;
  yield {
    type: "system",
    subtype: "init",
    session_id: session,
    uuid: syntheticUuid(),
    claude_code_version: "2.1.321",
    permissionMode: "bypassPermissions",
    capabilities: [],
    mcp_servers: [],
  };
  yield envelope({
    type: "message_start",
    message: {
      id: apiId,
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-6",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 1 },
    },
  });

  let blockIndex = 0;
  let outputTokens = 1;
  if (spec.thinkingDeltas > 0) {
    yield envelope({
      type: "content_block_start",
      index: blockIndex,
      content_block: { type: "thinking", thinking: "", signature: "" },
    });
    for (let index = 0; index < spec.thinkingDeltas; index += 1) {
      outputTokens += 1;
      yield envelope({
        type: "content_block_delta",
        index: blockIndex,
        delta: {
          type: "thinking_delta",
          thinking: soakPiece(`think-${kind}`, index, spec.thinkingPieceBytes),
          estimated_tokens: null,
        },
      });
    }
    yield envelope({
      type: "content_block_delta",
      index: blockIndex,
      delta: { type: "signature_delta", signature: "S".repeat(560) },
    });
    yield envelope({ type: "content_block_stop", index: blockIndex });
    blockIndex += 1;
  }

  const textBlocks = [];
  for (let block = 0; block < spec.textBlocks; block += 1) {
    let blockText = "";
    yield envelope({
      type: "content_block_start",
      index: blockIndex,
      content_block: { type: "text", text: "" },
    });
    for (let index = 0; index < spec.textDeltasPerBlock; index += 1) {
      outputTokens += 1;
      const piece = soakPiece(`txt-${kind}-${block}`, index, spec.textPieceBytes);
      blockText += piece;
      yield envelope({
        type: "content_block_delta",
        index: blockIndex,
        delta: { type: "text_delta", text: piece },
      });
    }
    yield envelope({ type: "content_block_stop", index: blockIndex });
    textBlocks.push({ type: "text", text: blockText });
    blockIndex += 1;
  }

  if (spec.inputJsonDeltas > 0) {
    const toolUseId = `toolu_soak_${turnIndex.toString(16).padStart(6, "0")}`;
    yield envelope({
      type: "content_block_start",
      index: blockIndex,
      content_block: {
        type: "tool_use",
        id: toolUseId,
        name: "Write",
        input: {},
        caller: { type: "direct" },
      },
    });
    for (let index = 0; index < spec.inputJsonDeltas; index += 1) {
      outputTokens += 1;
      yield envelope({
        type: "content_block_delta",
        index: blockIndex,
        delta: {
          type: "input_json_delta",
          partial_json: soakPiece(`json-${kind}`, index, 180 + (index % 90)),
        },
      });
    }
    yield envelope({ type: "content_block_stop", index: blockIndex });
    textBlocks.push({
      type: "tool_use",
      id: toolUseId,
      name: "Write",
      input: { path: `/tmp/soak-${turnIndex}.txt`, content: "synthetic tool input" },
    });
    blockIndex += 1;
  }

  const fullText = textBlocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n\n");
  yield envelope({
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { input_tokens: 1000, output_tokens: outputTokens },
  });
  yield envelope({ type: "message_stop" });
  yield {
    type: "assistant",
    message: {
      id: apiId,
      type: "message",
      role: "assistant",
      model: "claude-sonnet-4-6",
      content: textBlocks,
      stop_reason: "end_turn",
      usage: { input_tokens: 1000, output_tokens: outputTokens },
    },
    parent_tool_use_id: null,
    uuid: syntheticUuid(),
    session_id: session,
  };
  yield {
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1000,
    duration_api_ms: 900,
    num_turns: 1,
    result: fullText,
    session_id: session,
    uuid: syntheticUuid(),
    total_cost_usd: 0,
    usage: {},
    modelUsage: {},
    permission_denials: [],
  };
}

const extractSoakWorkload = (frame) => {
  const text = JSON.stringify(frame.message?.content ?? "");
  const match = /soak-workload=(light|medium|heavy|burst)/.exec(text);
  return match !== null && SOAK_WORKLOADS.has(match[1]) ? match[1] : "light";
};

let soakTurnCounter = 0;
let soakEmissionActive = false;
let soakCancelCurrentTurn = false;
const pendingSoakTurns = [];

const startQueuedSoakTurns = () => {
  if (soakEmissionActive || pendingSoakTurns.length === 0) return;
  const kind = pendingSoakTurns.shift();
  soakTurnCounter += 1;
  soakEmissionActive = true;
  soakCancelCurrentTurn = false;
  const spec = soakSpec(kind, soakTurnCounter);
  const frames = soakTurnFrames(kind, soakTurnCounter);
  const finishTurn = () => {
    soakEmissionActive = false;
    setImmediate(startQueuedSoakTurns);
  };
  const writeNext = () => {
    if (soakCancelCurrentTurn) {
      // Interrupt means no result frame. The adapter closes the query after the
      // successful control response, so the process should simply stop producing.
      finishTurn();
      return;
    }
    let chunk = "";
    let chunkBytes = 0;
    let done = false;
    while (chunkBytes < spec.chunkBytes) {
      const next = frames.next();
      if (next.done) {
        done = true;
        break;
      }
      const line = `${JSON.stringify(next.value)}\n`;
      chunk += line;
      chunkBytes += Buffer.byteLength(line);
    }
    if (chunkBytes === 0) {
      finishTurn();
      return;
    }
    process.stdout.write(chunk, () => {
      if (done) {
        finishTurn();
      } else if (spec.chunkDelayMs > 0) {
        setTimeout(writeNext, spec.chunkDelayMs);
      } else {
        setImmediate(writeNext);
      }
    });
  };
  writeNext();
};

if (scenario === "stderr-exit") {
  process.stderr.write("scripted startup failure: EPERM opening scripted workspace\n");
  process.exit(1);
}

let rest = "";
let emitted = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  rest += chunk;
  for (;;) {
    const end = rest.indexOf("\n");
    if (end === -1) break;
    const line = rest.slice(0, end);
    rest = rest.slice(end + 1);
    if (!line.trim()) continue;
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      continue;
    }
    if (frame.type === "control_request") {
      if (frame.request?.subtype === "interrupt") {
        soakCancelCurrentTurn = true;
        pendingSoakTurns.length = 0;
      }
      write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: frame.request_id,
          response:
            frame.request?.subtype === "initialize"
              ? {
                  commands: [],
                  hook_on_failure_supported: true,
                  plugins_applied: true,
                  account: {},
                }
              : {},
        },
      });
      continue;
    }
    if (frame.type === "user" && scenario === "soak") {
      pendingSoakTurns.push(extractSoakWorkload(frame));
      startQueuedSoakTurns();
      continue;
    }
    if (frame.type === "user" && !emitted) {
      emitted = true;
      if (scenario === "integration") {
        emitTurn();
        // Stay alive like the real CLI: the session continues until stdin closes.
      } else {
        // "slow" and "hung" both start a turn that never finishes.
        emitTurnStart();
      }
    }
  }
});
process.stdin.on("end", () => {
  // "hung" ignores stdin EOF so only a signal can stop it; every other scenario
  // exits the way the real CLI does when the host closes stdin.
  if (scenario !== "hung") process.exit(0);
});
process.stdout.on("error", () => {});
process.stderr.on("error", () => {});
