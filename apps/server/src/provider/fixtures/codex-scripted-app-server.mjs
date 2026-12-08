// Scripted codex app-server child used by ProviderIngestionMirror integration tests.
// It implements just enough of the v2 protocol for one deterministic turn.
let remainder = "";
const scenario = process.env.STEGO_SCRIPTED_PEER_SCENARIO ?? "integration";
const nativeThreadId = process.env.STEGO_SCRIPTED_PEER_THREAD ?? "scripted-native-thread";
const nativeTurnId = process.env.STEGO_SCRIPTED_PEER_TURN ?? "scripted-native-turn";

const writeMessage = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};
const respond = (id, result) => writeMessage({ id, result });
const notify = (method, params) => writeMessage({ method, params });

const turnObject = (status) => {
  const terminal = status !== "inProgress";
  return {
    id: nativeTurnId,
    items: [],
    itemsView: "notLoaded",
    status,
    error: null,
    startedAt: 1782622440,
    completedAt: terminal ? 1782622450 : null,
    durationMs: terminal ? 10_000 : null,
  };
};

const threadResult = {
  thread: {
    id: nativeThreadId,
    sessionId: nativeThreadId,
    projectId: null,
    forkedFromId: null,
    preview: "",
    ephemeral: false,
    modelProvider: "openai",
    createdAt: 1782622440,
    updatedAt: 1782622440,
    status: { type: "idle" },
    path: `/tmp/${nativeThreadId}.jsonl`,
    cwd: "/workspace",
    cliVersion: "0.160.0",
    source: "vscode",
    threadSource: null,
    agentNickname: null,
    agentRole: null,
    gitInfo: null,
    name: null,
    turns: [],
  },
  model: "gpt-5.4",
  modelProvider: "openai",
  serviceTier: null,
  cwd: "/workspace",
  instructionSources: [],
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
  reasoningEffort: "medium",
};

const commandItem = (status, output = null) => ({
  type: "commandExecution",
  id: "cmd-1",
  command: "printf scripted",
  cwd: "/workspace",
  processId: "4242",
  source: "unifiedExecStartup",
  status,
  commandActions: [{ type: "unknown", command: "printf scripted" }],
  aggregatedOutput: output,
  exitCode: status === "completed" ? 0 : null,
  durationMs: status === "completed" ? 12 : null,
});

const frameParams = (params) => ({ threadId: nativeThreadId, turnId: nativeTurnId, ...params });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Keep integration deltas far enough apart that both legacy and daemon coalescers
// deterministically flush before the next cluster; this tests sequence semantics,
// not timer races.
const INTEGRATION_DELTA_GAP_MS = 120;

const emitIntegrationTurn = async () => {
  notify("turn/started", { threadId: nativeThreadId, turn: turnObject("inProgress") });
  notify(
    "item/started",
    frameParams({ startedAtMs: 1782622440500, item: commandItem("inProgress") }),
  );

  // Adjacent text frames exercise daemon coalescing. Completion and lifecycle frames are
  // raw passthrough and force the daemon's pending increments ahead of them.
  notify("item/agentMessage/delta", frameParams({ itemId: "msg-1", delta: "Hello " }));
  await sleep(INTEGRATION_DELTA_GAP_MS);
  notify(
    "item/reasoning/summaryTextDelta",
    frameParams({ itemId: "thought-1", summaryIndex: 0, delta: "summary " }),
  );
  await sleep(INTEGRATION_DELTA_GAP_MS);
  notify("item/agentMessage/delta", frameParams({ itemId: "msg-1", delta: "mirror" }));
  await sleep(INTEGRATION_DELTA_GAP_MS);
  notify(
    "item/commandExecution/outputDelta",
    frameParams({ itemId: "cmd-1", delta: "first-out\n" }),
  );
  notify("item/plan/delta", frameParams({ itemId: "plan-1", delta: "plan step" }));
  await sleep(INTEGRATION_DELTA_GAP_MS);
  notify(
    "item/reasoning/textDelta",
    frameParams({ itemId: "thought-1", contentIndex: 0, delta: "raw trace" }),
  );
  await sleep(INTEGRATION_DELTA_GAP_MS);
  notify("item/agentMessage/delta", frameParams({ itemId: "msg-1", delta: " world" }));
  await sleep(INTEGRATION_DELTA_GAP_MS);
  notify(
    "item/commandExecution/outputDelta",
    frameParams({ itemId: "cmd-1", delta: "second-out\n" }),
  );

  notify(
    "item/completed",
    frameParams({
      completedAtMs: 1782622440600,
      item: {
        type: "reasoning",
        id: "thought-1",
        summary: ["summary final"],
        content: ["raw trace"],
      },
    }),
  );
  notify(
    "item/completed",
    frameParams({
      completedAtMs: 1782622440601,
      item: { type: "plan", id: "plan-1", text: "plan step final" },
    }),
  );
  notify(
    "item/completed",
    frameParams({
      completedAtMs: 1782622440602,
      item: commandItem("completed", "first-out\nsecond-out\n"),
    }),
  );
  notify(
    "item/completed",
    frameParams({
      completedAtMs: 1782622440603,
      item: {
        type: "agentMessage",
        id: "msg-1",
        text: "Hello mirror world",
        phase: "final_answer",
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    }),
  );
  notify("turn/completed", { threadId: nativeThreadId, turn: turnObject("completed") });
};

const emitHeavyTurn = () => {
  notify("turn/started", { threadId: nativeThreadId, turn: turnObject("inProgress") });
  notify(
    "item/started",
    frameParams({ startedAtMs: 1782622440500, item: commandItem("inProgress") }),
  );
  const vocab =
    "the quick brown fox jumps over a lazy dog pack my box with five dozen liquor jugs".split(" ");
  let state = 42;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const word = () => `${vocab[Math.floor(random() * vocab.length)]} `;
  // Median-heavy-turn scale from the M5 phase-one corpus measurement (~3,700 frames).
  for (let index = 0; index < 1800; index += 1) {
    notify("item/agentMessage/delta", frameParams({ itemId: "msg-1", delta: word() }));
    if (index % 3 === 0) {
      notify(
        "item/reasoning/summaryTextDelta",
        frameParams({ itemId: "thought-1", summaryIndex: 0, delta: word() }),
      );
    }
    if (index % 5 === 0) {
      notify(
        "item/reasoning/textDelta",
        frameParams({ itemId: "thought-1", contentIndex: 0, delta: word() }),
      );
    }
    if (index % 7 === 0) {
      notify("item/plan/delta", frameParams({ itemId: "plan-1", delta: word() }));
    }
    if (index % 4 === 0) {
      notify(
        "item/commandExecution/outputDelta",
        frameParams({ itemId: "cmd-1", delta: `chunk-${index}\n` }),
      );
    }
    if (index % 200 === 100) {
      notify("thread/tokenUsage/updated", {
        threadId: nativeThreadId,
        turnId: nativeTurnId,
        tokenUsage: {
          total: {
            totalTokens: index * 10,
            inputTokens: index * 6,
            cachedInputTokens: 0,
            outputTokens: index * 4,
            reasoningOutputTokens: index,
          },
          last: {
            totalTokens: 1000,
            inputTokens: 600,
            cachedInputTokens: 0,
            outputTokens: 400,
            reasoningOutputTokens: 100,
          },
          modelContextWindow: 200000,
        },
      });
    }
  }
  notify(
    "item/completed",
    frameParams({
      completedAtMs: 1782622440600,
      item: {
        type: "reasoning",
        id: "thought-1",
        summary: ["summary final"],
        content: ["content final"],
      },
    }),
  );
  notify(
    "item/completed",
    frameParams({
      completedAtMs: 1782622440601,
      item: { type: "plan", id: "plan-1", text: "plan final" },
    }),
  );
  notify(
    "item/completed",
    frameParams({
      completedAtMs: 1782622440602,
      item: commandItem("completed", "output-final\n"),
    }),
  );
  notify(
    "item/completed",
    frameParams({
      completedAtMs: 1782622440603,
      item: {
        type: "agentMessage",
        id: "msg-1",
        text: "authoritative final answer",
        phase: "final_answer",
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    }),
  );
  notify("turn/completed", { threadId: nativeThreadId, turn: turnObject("completed") });
};

const handleMethod = (message) => {
  const method = message.method;
  switch (method) {
    case "initialize":
      respond(message.id, {
        userAgent: "scripted-codex/0.160.0",
        codexHome: process.cwd(),
        // oxlint-disable-next-line stego/no-global-process-runtime -- Standalone scripted peer process has no Effect runtime.
        platformFamily: process.platform === "win32" ? "windows" : "unix",
        // oxlint-disable-next-line stego/no-global-process-runtime -- Standalone scripted peer process has no Effect runtime.
        platformOs: process.platform === "darwin" ? "macos" : process.platform,
      });
      return;
    case "initialized":
      return;
    case "config/read":
      respond(message.id, { config: {}, origins: {} });
      return;
    case "thread/start":
    case "thread/resume":
    case "thread/fork":
      respond(message.id, threadResult);
      return;
    case "thread/name/set":
    case "thread/unsubscribe":
      respond(message.id, {});
      return;
    case "turn/start":
      respond(message.id, { turn: turnObject("inProgress") });
      if (scenario === "heavy") emitHeavyTurn();
      else emitIntegrationTurn();
      return;
    case "turn/interrupt":
      respond(message.id, {});
      return;
    default:
      if (message.id !== undefined) {
        writeMessage({
          id: message.id,
          error: { code: -32601, message: `Unhandled request: ${method}` },
        });
      }
  }
};

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  remainder += chunk;
  const lines = remainder.split(String.fromCharCode(10));
  remainder = lines.pop() ?? "";
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    handleMethod(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
