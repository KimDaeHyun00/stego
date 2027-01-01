import type {
  OrchestrationV2AppThread,
  OrchestrationV2TurnItem,
  RunId,
} from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  codeChangeOf,
  FOLLOW_UP_MESSAGE_PREFIX,
  type FollowUpRecords,
  followUpRunIds,
  playbookFollowUp,
  runsACheck,
  threadTakesFollowUp,
} from "./PlaybookFollowUp.ts";

const item = (fields: object) =>
  ({ status: "completed", ...fields }) as unknown as OrchestrationV2TurnItem;
const edit = (path: string, lines = 20) =>
  item({ type: "file_change", fileName: path, additions: lines, deletions: 0 });
const edits = (count: number, lines = 20) =>
  Array.from({ length: count }, (_, index) => edit(`src/file${index}.ts`, lines));
const ran = (input: string, status = "completed") =>
  item({ type: "command_execution", input, status });
const tool = (toolName: string, input: object = {}) =>
  item({ type: "dynamic_tool", toolName, input });
const answer = (text: string) => item({ type: "assistant_message", text });
const helper = item({ type: "subagent" });
const patch = (paths: ReadonlyArray<string>, lines: number) =>
  item({
    type: "file_change",
    fileName: `${paths.length} files`,
    diffStr: "+line\n".repeat(lines),
    changes: paths.map((path) => ({ operation: "update", path })),
  });

const followUp = (items: ReadonlyArray<OrchestrationV2TurnItem>, otherProvider = true) => {
  const recorded = items.map((entry, ordinal) => ({ ...entry, ordinal }));
  const change = codeChangeOf(recorded);
  return change === null ? null : playbookFollowUp({ change, items: recorded, otherProvider });
};

const NOT_CHECKED = "Nothing checked the code after your last edit";
const LARGE = "no other AI has looked at it";

describe("playbookFollowUp", () => {
  it.each<[string, ReadonlyArray<OrchestrationV2TurnItem>, boolean?]>([
    ["a question", []],
    ["a small edit", [edit("src/button.tsx", 2)]],
    ["documents and data", edits(12).map((_, index) => edit(`docs/page${index}.md`, 90))],
    ["pages and styles", [edit("index.html", 400), edit("site.css", 300)]],
    ["scratch files", [edit("C:\\Users\\me\\AppData\\Local\\Temp\\probe.py", 200)]],
    ["an edit that failed", [item({ ...edit("a.ts", 900), status: "failed" })]],
    ["a small edit next to its lockfile", [patch(["src/a.ts", "package-lock.json"], 1200)]],
    ["work that was checked", [...edits(4), ran("vp test run src/file1.test.ts")]],
    ["an unknown program", [...edits(4), ran("./scripts/smoke --fast")]],
    ["an unknown tool", [...edits(4), tool("mcp__other__run_suite")]],
    ["checks that run elsewhere", [...edits(4), ran("git push && gh run watch 1")]],
    ["a check by a helper", [...edits(4), helper]],
    ["a look at the page", [...edits(4), tool("mcp__stego__preview_snapshot")]],
    ["Claude's PowerShell", [...edits(4), tool("PowerShell", { command: "npm test" })]],
    [
      "Cursor's lints",
      [...edits(4), item({ type: "file_search", title: "Read lints in src/file1.ts" })],
    ],
    ["a failed check, which the agent saw", [...edits(4), ran("npm test", "failed")]],
    [
      "a question before the last words",
      [...edits(4), answer("어느 쪽으로 할까요?"), answer("답을 기다리겠습니다."), answer("")],
    ],
    ["a choice left to the user", [...edits(4), answer("쓸 방식을 알려 주세요.")]],
    ["a request without a question mark", [...edits(4), answer("Please confirm the name.")]],
    ["a request in Chinese", [...edits(4), answer("请确认名称。")]],
    ["a large change a helper saw", [...edits(25), helper, ran("npm test")]],
    ["a large change with one provider", [...edits(25), ran("npm test")], false],
  ])("leaves %s alone", (_name, items, otherProvider) => {
    expect(followUp(items, otherProvider)).toBeNull();
  });

  it.each<[string, ReadonlyArray<OrchestrationV2TurnItem>, ReadonlyArray<string>]>([
    ["no check at all", edits(4), [NOT_CHECKED]],
    ["one file with many lines", [edit("src/parser.ts", 80)], [NOT_CHECKED]],
    ["only a look at the diff", [...edits(4), ran("cd app && git diff | head -40")], [NOT_CHECKED]],
    ["only reading tools", [...edits(4), tool("Read"), tool("TodoWrite")], [NOT_CHECKED]],
    [
      "an edit after the check",
      [...edits(4), ran("npm test"), edit("src/file1.ts")],
      [NOT_CHECKED],
    ],
    [
      "a search",
      [...edits(4), item({ type: "file_search", title: "Searched parse in src" })],
      [NOT_CHECKED],
    ],
    ["an HTTP request in Chinese", [...edits(4), answer("已修复请求超时。")], [NOT_CHECKED]],
    [
      "a question before the last edit",
      [...edits(4), answer("왜 깨질까? 찾았습니다."), edit("src/a.ts"), answer("고쳤습니다.")],
      [NOT_CHECKED],
    ],
    ["a large change nobody else saw", [...edits(25), ran("npm test")], [LARGE]],
    [
      "a large change after a helper looked around",
      [helper, ...edits(25), ran("npm test")],
      [LARGE],
    ],
    ["a large change, unchecked", edits(3, 400), [NOT_CHECKED, LARGE]],
    ["many files in one edit", [patch(["a.ts", "b.ts", "c.ts"], 9)], [NOT_CHECKED]],
  ])("asks after %s", (_name, items, expected) => {
    const text = followUp(items) ?? "";
    for (const step of [NOT_CHECKED, LARGE])
      expect(text.includes(step), step).toBe(expected.includes(step));
  });
});

describe("runsACheck", () => {
  it.each([
    ["git status && git diff --stat", false],
    ["cd app; ls -la | grep src", false],
    [`/bin/zsh -lc 'sed -n "1,40p" src/a.ts'`, false],
    [`/bin/bash -lc 'cat '"'"'src/a b.ts'"'"' | head'`, false],
    [`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command 'Get-Content a.ts'`, false],
    [`rg -n "old|new" src; awk '{print $1}' a.txt`, false],
    [`$p = 'src/a.ts'; $lines = Get-Content $p; $lines[10..20]`, false],
    [`(Get-Content a.ts | Measure-Object -Line).Lines`, false],
    ["test -f dist/app.js && echo built", false],
    [`/bin/bash -lc 'cd app && npm test'`, true],
    [`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'npm test'`, true],
    ["CI=1 timeout 60 pnpm vitest run", true],
    ["cd apps/server && ./node_modules/.bin/tsc -p .", true],
    [`bash -lc 'echo start' && pytest -k 'parser'`, true],
    [`cmd /c "cd app" && pytest -k "test_parse"`, true],
    ["python -c 'import app'", true],
    // What Stego cannot be sure about counts as a check.
    ["script/test", true],
    ["./scripts/compare-output", true],
    ["& $vp test run src/a.test.ts", true],
    ["$out = pytest tests/dir", true],
    [`"C:\\Users\\me\\dir test\\run.cmd"`, true],
    ["test.cmd", true],
    [`go test ./cmd -run "diff"`, true],
    ["cd app && $TEST_COMMAND", true],
    [`git commit -m "fix"`, true],
    [`find test -name "*.ts" -exec npx vitest run {} +`, true],
    ["fd -e py -x pytest", true],
    ["source ./scripts/run_tests.sh", true],
    ["Get-ChildItem test | ForEach-Object { npx vitest run $_.FullName }", true],
    ["Write-Output (npx vitest run)", true],
    ["Test-Json -Path config.json", true],
    ["diff <(node before.mjs) <(node after.mjs)", true],
    [`echo "$(pytest -q)"`, true],
    ["cat > run.sh <<'EOF'\nls\nEOF", true],
  ])("%s: %s", (input, expected) => {
    expect(runsACheck(input)).toBe(expected);
  });

  it("does not read a huge command", () => {
    // One pattern took seconds per 100 KB of this.
    expect(runsACheck(`echo ${"-sh ".repeat(250_000)}`)).toBe(true);
  });
});

const NOW_MS = Date.parse("2026-12-31T12:00:00.000Z");
const later = DateTime.makeUnsafe(NOW_MS + 60_000);
const earlier = DateTime.makeUnsafe(NOW_MS - 60_000);
const longAgo = DateTime.makeUnsafe(NOW_MS - 3_600_000);
const thread = {
  id: "thread-1",
  providerInstanceId: "codex",
  modelSelection: { instanceId: "codex", model: "gpt" },
  interactionMode: "default",
  activeProviderThreadId: "provider-thread-1",
  lineage: { rootThreadId: "thread-1", parentThreadId: null, relationshipToParent: null },
  archivedAt: null,
  settledAt: null,
  settledOverride: null,
  deletedAt: null,
} as unknown as OrchestrationV2AppThread;

describe("threadTakesFollowUp", () => {
  it.each<[string, object]>([
    ["a deleted thread", { deletedAt: earlier }],
    ["an archived thread", { archivedAt: earlier }],
    ["a settled thread", { settledAt: earlier }],
    ["a snoozed thread", { snoozedUntil: later }],
    ["a thread that moved to another machine", { handoff: { state: "accepted" } }],
    ["plan mode", { interactionMode: "plan" }],
    ["a rollback under way", { rollbackRequestId: "command-1" }],
    ["a delegate", { lineage: { ...thread.lineage, relationshipToParent: "subagent" } }],
    ["a side chat", { lineage: { ...thread.lineage, sideChat: true } }],
    ["a workflow step", { lineage: { ...thread.lineage, workflowStep: true } }],
    ["another machine's delegate", { delegatedFrom: {} }],
    ["a bot", { botId: "bot-1" }],
    ["a swarm", { swarm: {} }],
    ["a workflow", { workflowRun: {} }],
  ])("leaves %s alone", (_name, fields) => {
    expect(threadTakesFollowUp({ ...thread, ...fields }, NOW_MS)).toBe(false);
  });

  it("takes the user's own thread, also after its snooze ended", () => {
    expect(threadTakesFollowUp(thread, NOW_MS)).toBe(true);
    expect(threadTakesFollowUp({ ...thread, snoozedUntil: earlier }, NOW_MS)).toBe(true);
  });
});

describe("followUpRunIds", () => {
  const id = (ordinal: number) => `run-${ordinal}` as RunId;
  const run = (ordinal: number, fields: object = {}) => ({
    id: id(ordinal),
    ordinal,
    status: "completed",
    startedAt: earlier,
    completedAt: earlier,
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    providerThreadId: thread.activeProviderThreadId,
    userMessageId: `message-${ordinal}`,
    ...fields,
  });
  const message = (ordinal: number, fields: object = {}) => ({
    id: `message-${ordinal}`,
    text: "Fix the parser",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    ...fields,
  });
  const wake = { createdBy: "agent", creationSource: "server" };
  const records = (fields: object = {}) =>
    ({
      thread,
      runs: [run(1)],
      messages: [message(1)],
      providerThreads: [],
      runtimeRequests: [],
      turnItems: [],
      contextTransfers: [],
      ...fields,
    }) as unknown as FollowUpRecords;
  const providerThread = (fields: object) => ({
    providerThreads: [{ id: thread.activeProviderThreadId, ...fields }],
  });

  it("goes back to the user's message over Stego's and the provider's wakes", () => {
    expect(followUpRunIds(records(), id(1), NOW_MS)).toEqual([id(1)]);
    expect(
      followUpRunIds(
        records({
          runs: [run(1), run(2), run(3), run(4)],
          messages: [
            message(1),
            message(2),
            message(3, wake),
            message(4, { ...wake, creationSource: "provider" }),
          ],
        }),
        id(4),
        NOW_MS,
      ),
    ).toEqual([id(4), id(3), id(2)]);
  });

  const woken = { runs: [run(1), run(2)], messages: [message(1), message(2, wake)] };
  it.each<[string, object, RunId?]>([
    ["a failed run", { runs: [run(1, { status: "failed" })] }],
    ["a run of long ago", { runs: [run(1, { completedAt: longAgo })] }],
    ["a queued message", { runs: [run(1), run(2, { status: "queued", startedAt: null })] }],
    ["a later run", { runs: [run(1), run(2)], messages: [message(1), message(2)] }],
    ["a run with an output schema", { runs: [run(1, { outputSchema: {} })] }],
    ["another AI picked since", { thread: { ...thread, providerInstanceId: "claude" } }],
    ["a new session since", { thread: { ...thread, activeProviderThreadId: "new" } }],
    ["a thread settled since", { thread: { ...thread, settledAt: earlier } }],
    ["a goal", providerThread({ goal: { status: "active" } })],
    ["background work", providerThread({ pendingBackgroundTasks: [{ taskId: "task-1" }] })],
    ["an open approval", { runtimeRequests: [{ status: "pending" }] }],
    ["an open card", { turnItems: [{ type: "secret_request", status: "waiting" }] }],
    [
      "a merge that waits",
      {
        contextTransfers: [{ type: "merge_back", targetThreadId: thread.id, status: "pending" }],
      },
    ],
    ["a turn that waits for its limit", { thread: { ...thread, limitRecovery: { runId: id(1) } } }],
    ["a slash command", { messages: [message(1, { text: "/review the diff" })] }],
    ["a scheduled task", { messages: [message(1, { scheduledTaskId: "schedule-1" })] }],
    ["a guest", { messages: [message(1, { context: { guest: {} } })] }],
    ["another agent", { messages: [message(1, { createdBy: "agent", creationSource: "mcp" })] }],
    [
      "an automatic compaction",
      { ...woken, messages: [message(1), message(2, { ...wake, text: "/compact" })] },
      id(2),
    ],
    [
      "a wake after the user stopped the work",
      { ...woken, runs: [run(1, { status: "interrupted" }), run(2)] },
      id(2),
    ],
    [
      "a wake while the work waits for its limit",
      { ...woken, thread: { ...thread, limitRecovery: { runId: id(1) } } },
      id(2),
    ],
  ])("leaves %s alone", (_name, fields, completed = id(1)) => {
    expect(followUpRunIds(records(fields), completed, NOW_MS)).toBeNull();
  });

  it("asks once per request, also when a wake follows the follow-up", () => {
    const sent = { userMessageId: `${FOLLOW_UP_MESSAGE_PREFIX}run-1` };
    const runs = [run(1), run(2, sent), run(3)];
    const messages = [
      message(1),
      message(2, { ...wake, id: `${FOLLOW_UP_MESSAGE_PREFIX}run-1` }),
      message(3, wake),
    ];
    const asked = (fields: object, ordinal: number) =>
      followUpRunIds(records({ runs, messages, ...fields }), id(ordinal), NOW_MS);
    expect(asked({ runs: runs.slice(0, 2) }, 2)).toBeNull();
    expect(asked({}, 3)).toBeNull();
    // A rolled back follow-up was one all the same.
    expect(
      asked({ runs: [run(1), run(2, { ...sent, status: "rolled_back" }), run(3)] }, 3),
    ).toBeNull();
    // The user's next message is a new request.
    expect(asked({ messages: [...messages.slice(0, 2), message(3)] }, 3)).toEqual([id(3)]);
  });
});
