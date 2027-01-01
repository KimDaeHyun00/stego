import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunId,
  type ThreadId,
} from "@stego-dev/contracts";
import { isSlashCommand } from "@stego-dev/shared/composerTrigger";
import { derivePendingBackgroundWork } from "@stego-dev/shared/orchestrationV2PendingBackgroundWork";
import { resolveT3McpToolId } from "@stego-dev/shared/stegoMcpToolPresentation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import { LARGE_CHANGE, SECOND_LOOK } from "../developmentGuidance.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

/** Below both, the playbook lets an agent finish without ceremony, and so does Stego. */
const SMALL_CHANGE = { files: 3, lines: 30 } as const;

/** Names Stego's follow-up, so a request gets one at most. */
export const FOLLOW_UP_MESSAGE_PREFIX = "playbook-follow-up:";
// A request that went through more runs than this is left alone.
const MAX_REQUEST_RUNS = 20;
/** Bookkeeping can touch a run long after it ended, and its user went on since. */
const RECENT_MS = 10 * 60_000;

// Pages and styles stay out: a repository often has nothing to run for them.
const CODE_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rs|go|java|kts?|swift|dart|rb|php|cs|c|cc|cpp|h|hpp|m|mm|lua|ex|exs|scala|sql|sh|ps1)$/iu;
const SCRATCH_FILE = /(?:^|[\\/])(?:te?mp|scratchpad)[\\/]|[\\/]var[\\/]folders[\\/]/iu;

// Codex hands every command to a shell: `/bin/zsh -lc '…'`, `"…\powershell.exe" -Command '…'`.
const FIRST_WORD_AND_FLAGS =
  /^\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"']+))(?:\s+[-/]\w+)+\s+(?=["'])/u;
const SHELL = /(?:^|[\\/])(?:(?:ba|z|da|k)?sh|powershell|pwsh|cmd)(?:\.exe)?$/iu;
/** Longer ones carry a script or a file, and nobody waits for Stego to read those. */
const LONGEST_COMMAND = 10_000;
// Substitutions, here-documents and escaped quotes: what they run or hide is not certain.
const RUNS_UNSEEN = /\$\(|`|<<|@["']|\\["']/u;
// Outside quotes also script blocks and method calls.
const RUNS_UNSEEN_UNQUOTED = /\{|[<>]\(|[.:]\w+\(/u;
const COMMAND_SEPARATORS = /&&|\|\||[;|&\n(]/u;
const COMMAND_PREFIX =
  /^(?:\$[\w:]+\s*[-+*/]?=\s*|\w+=\S*\s+|(?:sudo|time|nohup|timeout\s+\S+)\s+)+/u;
// A comment, a closing bracket, or a variable that is set, or read the PowerShell way.
const NO_COMMAND = /^(?:[)}\]#]|\w+=\S*$|\$[\w:]+(?:[.[]\S*|\s*[-+*/]?=\s*(?:(?:""|[$\d@]).*)?)$)/u;
// Programs and tools that read, move, list or plan. Any other one counts as a check, so what
// Stego does not know never draws a follow-up.
const NO_CHECK =
  /^(?:cd|pushd|popd|ls|dir|pwd|cat|type|bat|head|tail|less|more|sed|awk|e?grep|rg|ag|find|fd|tree|wc|sort|uniq|cut|tr|echo|printf|true|sleep|git|diff|stat|file|du|which|where|basename|dirname|realpath|date|export|set|cp|mv|rm|mkdir|touch|chmod|ln|tee|jq|test|\[|(?:get|select|format|out|write|resolve|join|split|sort|measure|compare|convertto|convertfrom|remove|copy|move)-\w+|(?:set|add|clear)-content|(?:set|push|pop)-location|new-item|test-path)$/iu;
// Even those start others: `find -exec`, `fd -x`, and the hooks of a commit or a push.
const HANDS_OVER = /\s(?:--?exec\S*|-ok\w*|-x|commit|push|merge|rebase|bisect|hook)(?=\s|$)/iu;
const NO_CHECK_TOOL =
  /^(?:read|glob|grep|ls|toolsearch|todowrite|task(?:create|update|list|get)|web(?:fetch|search)|send_to_user|link_pull_requests?)$/iu;
// Not every request to the user has a question mark; these are the app's languages.
const ASKS_USER =
  /[?？]|please|let me know (?:which|what|how|whether)|tell me|주세요|주십시오|바랍니다|ください|下さい|(?<![申邀])请(?!求)|bitte|por favor|veuillez|vous plaît|proszę|пожалуйста|vänligen|snälla/iu;

/** Whether a shell input may have run more than reading, moving and listing. */
export function runsACheck(input: string): boolean {
  if (input.length > LONGEST_COMMAND) return true;
  const wrapper = FIRST_WORD_AND_FLAGS.exec(input);
  const given = wrapper === null ? "" : input.slice(wrapper[0].length).trimEnd();
  const script =
    wrapper !== null &&
    SHELL.test(wrapper[1] ?? wrapper[2] ?? wrapper[3] ?? "") &&
    // One word is all the shell got. Anything outside its quotes is a command of its own.
    /^(?:"[^"]*"|'[^']*')+$/u.test(given)
      ? given.replace(/"([^"]*)"|'([^']*)'/gu, "$1$2")
      : input;
  if (RUNS_UNSEEN.test(script)) return true;
  const plain = script.replace(/"[^"\n]*"|'[^'\n]*'/gu, '""');
  return (
    RUNS_UNSEEN_UNQUOTED.test(plain) ||
    plain.split(COMMAND_SEPARATORS).some((part) => {
      const command = part.trim();
      if (command === "" || NO_COMMAND.test(command)) return false;
      // With a path in front it can be a script of the project that has the same name.
      const program = /^[^\s)]*/u.exec(command.replace(COMMAND_PREFIX, ""))![0];
      return !NO_CHECK.test(program.replace(/\.exe$/iu, "")) || HANDS_OVER.test(command);
    })
  );
}

type FileChange = Extract<OrchestrationV2TurnItem, { type: "file_change" }>;

const lineCount = (text: string | undefined) => (text ? text.split("\n").length : 0);

function changedLines(item: FileChange): number {
  if (item.additions !== undefined || item.deletions !== undefined)
    return (item.additions ?? 0) + (item.deletions ?? 0);
  if (item.diffStr !== undefined) return item.diffStr.match(/^[+-](?![+-]{2} )/gmu)?.length ?? 0;
  return Math.max(lineCount(item.oldStr), lineCount(item.newStr));
}

export interface CodeChange {
  readonly files: number;
  readonly lines: number;
  readonly firstEdit: number;
  readonly lastEdit: number;
}

/** The code a request changed, or null while that is small enough to finish without ceremony. */
export function codeChangeOf(items: ReadonlyArray<OrchestrationV2TurnItem>): CodeChange | null {
  const files = new Set<string>();
  const edits: Array<number> = [];
  let lines = 0;
  for (const item of items) {
    if (item.type !== "file_change" || item.status !== "completed") continue;
    const paths = item.changes?.map((detail) => detail.path) ?? [item.fileName];
    const code = paths.filter((path) => CODE_FILE.test(path) && !SCRATCH_FILE.test(path));
    if (code.length === 0) continue;
    for (const path of code) files.add(path);
    // A patch has one count, and a lockfile next to the code would be most of it.
    if (code.length === paths.length) lines += changedLines(item);
    edits.push(item.ordinal);
  }
  if (files.size < SMALL_CHANGE.files && lines < SMALL_CHANGE.lines) return null;
  return {
    files: files.size,
    lines,
    firstEdit: Math.min(...edits),
    lastEdit: Math.max(...edits),
  };
}

const commandOf = (item: OrchestrationV2TurnItem): string | undefined =>
  item.type === "command_execution"
    ? item.input
    : // Claude's PowerShell tool is no `command_execution`.
      item.type === "dynamic_tool" &&
        item.toolName === "PowerShell" &&
        Predicate.hasProperty(item.input, "command") &&
        typeof item.input.command === "string"
      ? item.input.command
      : undefined;

/** Whether an item may have tried the code. */
function mayCheck(item: OrchestrationV2TurnItem): boolean {
  const command = commandOf(item);
  if (command !== undefined) return runsACheck(command);
  switch (item.type) {
    case "subagent":
      return true;
    case "dynamic_tool":
      return !NO_CHECK_TOOL.test(resolveT3McpToolId(item.toolName) ?? item.toolName ?? "");
    case "file_search":
      // Cursor's lints; its adapter names them.
      return /^Read lints\b/u.test(item.title ?? "");
    default:
      return false;
  }
}

/**
 * What the record of a request says is still missing, as the message that asks for it. Null when
 * nothing is, or when it is not certain.
 */
export function playbookFollowUp(input: {
  readonly change: CodeChange;
  /** The request's helpers, and what was said and ran after its last code edit. */
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  /** Whether an agent of another provider could take a second look. */
  readonly otherProvider: boolean;
}): string | null {
  const { change } = input;
  const since = input.items.filter((item) => item.ordinal > change.lastEdit);
  if (since.some((item) => item.type === "assistant_message" && ASKS_USER.test(item.text)))
    return null;
  const large = change.files >= LARGE_CHANGE.files || change.lines >= LARGE_CHANGE.lines;
  // Any helper since the first edit may have been the review.
  const secondLook = input.items.some(
    (item) => item.type === "subagent" && item.ordinal > change.firstEdit,
  );
  const missing = [
    ...(since.some(mayCheck)
      ? []
      : [
          "Nothing checked the code after your last edit. Run the smallest check that would fail if the change were wrong, and fix what fails.",
        ]),
    ...(large && !secondLook && input.otherProvider
      ? [
          `The change is large and no other AI has looked at it. Start the second look: ${SECOND_LOOK}`,
        ]
      : []),
  ];
  return missing.length === 0
    ? null
    : `Stego compared the record of this request with the playbook. Still missing:
${missing.map((step) => `- ${step}`).join("\n")}
Do only this. Leave out what the user told you to leave out or what cannot be done here, and say so in one line. Then tell the user in a sentence or two what came out. Do not repeat your report or mention this message.`;
}

/** A thread where the user works with the agent themselves, and that nothing holds. */
export function threadTakesFollowUp(thread: OrchestrationV2AppThread, nowMs: number): boolean {
  return (
    thread.deletedAt === null &&
    thread.archivedAt === null &&
    thread.settledAt === null &&
    thread.settledOverride !== "settled" &&
    (thread.snoozedUntil == null || DateTime.toEpochMillis(thread.snoozedUntil) <= nowMs) &&
    (thread.handoff === undefined || thread.handoff.state === "failed") &&
    thread.interactionMode !== "plan" &&
    thread.rollbackRequestId === undefined &&
    isListedThreadLineage(thread.lineage) &&
    thread.delegatedFrom == null &&
    // Bots and swarms review each other's work already.
    thread.botId === undefined &&
    thread.swarm === undefined &&
    thread.workflowRun === undefined
  );
}

const ENDED_RUN_STATUSES = new Set(["completed", "failed", "interrupted", "cancelled"]);
const CARDS = new Set(["secret_request", "link_request", "handoff_request", "feedback_request"]);

export type FollowUpRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "runtimeRequests"
  | "turnItems"
  | "contextTransfers"
>;

/**
 * The runs that worked on the user's last message, up to the one that just ended. Null when Stego
 * has to stay out: the thread is busy or waits for the user, someone else sent the work, it is a
 * command or a goal with a check of its own, or this request had its follow-up.
 */
export function followUpRunIds(
  records: FollowUpRecords,
  completedRunId: RunId,
  nowMs: number,
): ReadonlyArray<RunId> | null {
  const { thread, messages, turnItems } = records;
  const newestFirst = records.runs.toSorted((left, right) => right.ordinal - left.ordinal);
  // A removed or steered queued message leaves a cancelled run that never started.
  const runs = newestFirst.filter(
    (run) => run.status !== "rolled_back" && (run.status !== "cancelled" || run.startedAt !== null),
  );
  const latestRun = runs[0];
  if (
    !threadTakesFollowUp(thread, nowMs) ||
    latestRun?.id !== completedRunId ||
    latestRun.completedAt === null ||
    nowMs - DateTime.toEpochMillis(latestRun.completedAt) > RECENT_MS ||
    latestRun.outputSchema !== undefined ||
    // The session the thread has now receives the follow-up, so it must be the one that worked.
    latestRun.providerInstanceId !== thread.providerInstanceId ||
    latestRun.modelSelection.model !== thread.modelSelection.model ||
    latestRun.providerThreadId !== thread.activeProviderThreadId ||
    runs.some((run) => !ENDED_RUN_STATUSES.has(run.status)) ||
    records.providerThreads.some(
      (candidate) =>
        candidate.id === thread.activeProviderThreadId && candidate.goal?.status === "active",
    ) ||
    records.runtimeRequests.some((request) => request.status === "pending") ||
    records.contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    turnItems.some((item) => item.status === "waiting" && CARDS.has(item.type)) ||
    derivePendingBackgroundWork({
      latestRun,
      runs: records.runs,
      providerThreads: records.providerThreads,
      turnItems,
      activeProviderThreadId: thread.activeProviderThreadId,
      pullRequests: thread.pullRequests,
    }).length > 0
  )
    return null;

  const runIds: Array<RunId> = [];
  for (const run of newestFirst) {
    // Also one the user rolled back.
    if (run.userMessageId.startsWith(FOLLOW_UP_MESSAGE_PREFIX)) return null;
    if (!runs.includes(run)) continue;
    const message = messages.find((candidate) => candidate.id === run.userMessageId);
    if (
      message === undefined ||
      // Also an automatic `/compact`: the run before it was looked at when it ended.
      isSlashCommand(message) ||
      // What was stopped, failed or ran into a limit waits for the user, also after a wake.
      run.status !== "completed" ||
      thread.limitRecovery?.runId === run.id
    )
      return null;
    runIds.push(run.id);
    // Stego's and the provider's own wakes go on with what the user asked before.
    if (
      message.createdBy === "agent" &&
      (message.creationSource === "server" || message.creationSource === "provider")
    )
      continue;
    return message.createdBy === "user" &&
      message.scheduledTaskId === undefined &&
      message.context?.guest === undefined
      ? runIds
      : null;
  }
  return null;
}

/**
 * `followUpRunIds` on what is stored now. The service asks before it reads the work, and the
 * orchestrator again under the thread's lock, because the thread can change in between.
 */
export const readFollowUpRunIds = Effect.fn("playbookFollowUp.readRunIds")(function* (
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  threadId: ThreadId,
  completedRunId: RunId,
) {
  const thread = yield* projections.getThread(threadId);
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  if (!threadTakesFollowUp(thread, nowMs)) return null;
  const runIds = followUpRunIds(
    yield* projections.getThreadRecords(
      threadId,
      ["runs", "messages", "providerThreads", "runtimeRequests", "turnItems", "contextTransfers"],
      {
        latestRunLimit: MAX_REQUEST_RUNS,
        runStatuses: ["preparing", "queued", "starting", "running", "waiting", "rolled_back"],
        messageRoles: ["user"],
        // A run can hold several messages the user steered into it.
        recentMessageLimit: 3 * MAX_REQUEST_RUNS,
        providerThreadIds:
          thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId],
        runtimeRequestStatuses: ["pending"],
        turnItemStatuses: ["pending", "running", "waiting"],
        contextTransferStatuses: ["pending"],
      },
    ),
    completedRunId,
    nowMs,
  );
  // Stop and the end of a run can cross.
  for (const runId of runIds ?? [])
    if (yield* projections.hasRunInterruptRequest(threadId, runId)) return null;
  return runIds;
});
