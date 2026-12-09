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
