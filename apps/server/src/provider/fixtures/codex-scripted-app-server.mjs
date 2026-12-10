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

const turnObject = (status, turnId = nativeTurnId) => {
  const terminal = status !== "inProgress";
  return {
    id: turnId,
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

// Multi-turn deterministic workload used by the codex daemon-front soak. Payload
// size/pacing emulate app-server turns, and optional user-input requests pause
// output until the client writes a response back on stdin.
const SOAK_WORKLOADS = new Set(["light", "medium", "heavy", "burst"]);
let soakTurnCounter = 0;
let activeSoakTurn = null;
const pendingSoakTurns = [];
const pendingControlResponses = new Map();

const soakPiece = (tag, index, size) => {
  const prefix = `${tag}-${index.toString(16).padStart(4, "0")}:`;
  if (prefix.length >= size) return prefix.slice(0, size);
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let piece = prefix;
  let offset = index + tag.length;
  while (piece.length < size) {
    piece += alphabet[offset % alphabet.length];
    offset = (offset * 33 + 17) % 997;
  }
  return piece;
};

const extractSoakWorkload = (params) => {
  const text = JSON.stringify(params?.input ?? params ?? "");
  const match = /soak-workload=(light|medium|heavy|burst)/.exec(text);
  return {
    kind: match !== null && SOAK_WORKLOADS.has(match[1]) ? match[1] : "medium",
    control: /soak-control=1/.test(text),
  };
};

const soakSpec = (kind, turnIndex) => {
  const variant = (turnIndex * 37 + kind.length * 11) % 100;
  if (kind === "heavy")
    return {
      payloadBytes: 500000 + variant * 2000,
      deltaBytes: 100 + (variant % 60),
      framePauseMs: 8 + (variant % 12),
      framesPerPause: 16,
    };
  if (kind === "burst")
    return {
      payloadBytes: 650000 + variant * 2500,
      deltaBytes: 130 + (variant % 60),
      framePauseMs: 0,
      framesPerPause: 64,
    };
  if (kind === "medium")
    return {
      payloadBytes: 70000 + variant * 500,
      deltaBytes: 80 + (variant % 60),
      framePauseMs: 4 + (variant % 9),
      framesPerPause: 12,
    };
  return {
    payloadBytes: 8000 + variant * 120,
    deltaBytes: 40 + (variant % 50),
    framePauseMs: 4 + (variant % 8),
    framesPerPause: 8,
  };
};

const soakFrameParams = (turnId, params) => ({ threadId: nativeThreadId, turnId, ...params });
const soakTurnObject = (turnId, status) => turnObject(status, turnId);

const resolvePendingControls = () => {
  for (const resolve of pendingControlResponses.values()) resolve();
  pendingControlResponses.clear();
};

const requestSoakControl = (turn) =>
  new Promise((resolve) => {
    const id = `soak-control-${turn.counter}`;
    pendingControlResponses.set(id, resolve);
    writeMessage({
      id,
      method: "item/tool/requestUserInput",
      params: {
        isBlocking: true,
        itemId: `control-${turn.counter}`,
        threadId: nativeThreadId,
        turnId: turn.turnId,
        questions: [
          {
            id: "soak-control",
            header: "Continue",
            question: "Continue the scripted soak turn?",
            options: [{ label: "yes", description: "Continue streaming" }],
          },
        ],
      },
    });
  });

const emitSoakTurn = async (turn) => {
  activeSoakTurn = turn;
  const frame = (method, params) => notify(method, soakFrameParams(turn.turnId, params));
  notify("turn/started", {
    threadId: nativeThreadId,
    turn: soakTurnObject(turn.turnId, "inProgress"),
  });
  frame("item/started", { startedAtMs: Date.now(), item: commandItem("inProgress") });
  let sent = 0;
  let index = 0;
  let controlRequested = false;
  let agentText = "";
  while (sent < turn.spec.payloadBytes && !turn.interrupted) {
    const size = Math.min(turn.spec.deltaBytes, turn.spec.payloadBytes - sent);
    const delta = soakPiece(`agent-${turn.counter}`, index, size);
    agentText += delta;
    frame("item/agentMessage/delta", { itemId: `msg-${turn.counter}`, delta });
    if (index % 3 === 0)
      frame("item/reasoning/summaryTextDelta", {
        itemId: `thought-${turn.counter}`,
        summaryIndex: 0,
        delta: soakPiece(`summary-${turn.counter}`, index, Math.max(24, Math.floor(size * 0.45))),
      });
    if (index % 5 === 0)
      frame("item/reasoning/textDelta", {
        itemId: `thought-${turn.counter}`,
        contentIndex: 0,
        delta: soakPiece(`trace-${turn.counter}`, index, Math.max(24, Math.floor(size * 0.4))),
      });
    if (index % 7 === 0)
      frame("item/plan/delta", {
        itemId: `plan-${turn.counter}`,
        delta: soakPiece(`plan-${turn.counter}`, index, Math.max(24, Math.floor(size * 0.3))),
      });
    if (index % 4 === 0)
      frame("item/commandExecution/outputDelta", {
        itemId: `cmd-${turn.counter}`,
        delta: `chunk-${turn.counter}-${index}\n`,
      });
    if (index % 160 === 100) {
      notify("thread/tokenUsage/updated", {
        threadId: nativeThreadId,
        turnId: turn.turnId,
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
    sent += size;
    index += 1;
    if (turn.control && !controlRequested && sent > turn.spec.payloadBytes * 0.25) {
      controlRequested = true;
      await requestSoakControl(turn);
    }
    if (turn.interrupted) break;
    if (turn.spec.framePauseMs > 0 && index % turn.spec.framesPerPause === 0)
      await sleep(turn.spec.framePauseMs);
    else if (index % 64 === 0) await new Promise((resolve) => setImmediate(resolve));
  }

  if (!turn.interrupted) {
    frame("item/completed", {
      completedAtMs: Date.now(),
      item: {
        type: "reasoning",
        id: `thought-${turn.counter}`,
        summary: ["soak summary final"],
        content: ["soak trace final"],
      },
    });
    frame("item/completed", {
      completedAtMs: Date.now(),
      item: { type: "plan", id: `plan-${turn.counter}`, text: "soak plan final" },
    });
    frame("item/completed", {
      completedAtMs: Date.now(),
      item: commandItem("completed", `soak command output ${turn.counter}\n`),
    });
    frame("item/completed", {
      completedAtMs: Date.now(),
      item: {
        type: "agentMessage",
        id: `msg-${turn.counter}`,
        text: agentText,
        phase: "final_answer",
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    });
  }
  notify("turn/completed", {
    threadId: nativeThreadId,
    turn: soakTurnObject(turn.turnId, turn.interrupted ? "interrupted" : "completed"),
  });
  activeSoakTurn = null;
  resolvePendingControls();
  const next = pendingSoakTurns.shift();
  if (next !== undefined) void emitSoakTurn(next);
};

const enqueueSoakTurn = (workload) => {
  soakTurnCounter += 1;
  const turn = {
    counter: soakTurnCounter,
    turnId: `scripted-soak-turn-${soakTurnCounter}`,
    interrupted: false,
    control: workload.control,
    spec: soakSpec(workload.kind, soakTurnCounter),
  };
  if (activeSoakTurn !== null) pendingSoakTurns.push(turn);
  else void emitSoakTurn(turn);
  return turn;
};

const handleMethod = (message) => {
  const method = message.method;
  if (method === undefined) {
    const resolve = pendingControlResponses.get(String(message.id));
    if (resolve !== undefined) {
      pendingControlResponses.delete(String(message.id));
      resolve();
    }
    return;
  }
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
    case "turn/start": {
      if (scenario === "soak") {
        const workload = extractSoakWorkload(message.params);
        const turnId = `scripted-soak-turn-${soakTurnCounter + 1}`;
        respond(message.id, { turn: soakTurnObject(turnId, "inProgress") });
        enqueueSoakTurn(workload);
        return;
      }
      respond(message.id, { turn: turnObject("inProgress") });
      if (scenario === "heavy") emitHeavyTurn();
      else emitIntegrationTurn();
      return;
    }
    case "turn/interrupt":
      if (scenario === "soak") {
        if (activeSoakTurn !== null) activeSoakTurn.interrupted = true;
        for (const queued of pendingSoakTurns) queued.interrupted = true;
        resolvePendingControls();
      }
      respond(message.id, {});
      return;
    // Real codex terminates exec-session terminals on Stop; without these the
    // scripted peer turns every interrupt settlement into a method-not-found
    // failure that production never sees (M15 condition-1 artifact).
    case "thread/backgroundTerminals/terminate":
      respond(message.id, { terminated: true });
      return;
    case "thread/backgroundTerminals/list":
      respond(message.id, { data: [], nextCursor: null });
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
