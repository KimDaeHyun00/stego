import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunId,
} from "@stego-dev/contracts";
import { isSlashCommand } from "@stego-dev/shared/composerTrigger";
import { derivePendingBackgroundWork } from "@stego-dev/shared/orchestrationV2PendingBackgroundWork";
import { resolveT3McpToolId } from "@stego-dev/shared/stegoMcpToolPresentation";
import * as DateTime from "effect/DateTime";
import * as Predicate from "effect/Predicate";

import { LARGE_CHANGE, SECOND_LOOK } from "../developmentGuidance.ts";

/** Below both, the playbook lets an agent finish without ceremony, and so does Stego. */
const SMALL_CHANGE = { files: 3, lines: 30 } as const;

/** Names Stego's follow-up, so a request gets one at most. */
export const FOLLOW_UP_MESSAGE_PREFIX = "playbook-follow-up:";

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
  /^(?:cd|pushd|popd|ls|dir|pwd|cat|type|bat|head|tail|less|more|sed|awk|e?grep|rg|ag|find|fd|tree|wc|sort|uniq|cut|tr|echo|printf|true|sleep|git|diff|stat|file|du|which|where|basename|dirname|realpath|date|export|set|cp|mv|rm|mkdir|touch|chmod|ln|tee|jq|\[|(?:get|select|format|out|write|resolve|join|split|sort|measure|compare|convertto|convertfrom|remove|copy|move)-\w+|(?:set|add|clear)-content|(?:set|push|pop)-location|new-item|test-path)$/iu;
// Even those start others: `find -exec`, `fd -x`, and the hooks of a commit or a push.
const HANDS_OVER = /\s(?:--?exec\S*|-ok\w*|-x|commit|push|merge|rebase|bisect|hook)(?=\s|$)/iu;
const NO_CHECK_TOOL =
  /^(?:read|glob|grep|ls|toolsearch|todowrite|task(?:create|update|list|get)|web(?:fetch|search)|send_to_user|link_pull_requests?)$/iu;
const TEST_COMMAND =
  /\b(?:vitest|jest|pytest|unittest|playwright|typecheck|tsc|tsgo|e?slint|oxlint|clippy|rspec|phpunit|(?:npm|pnpm|yarn|bun|vp|cargo|go|flutter|dart|gradlew?|mvnw?|dotnet|make|swift)\s+(?:run\s+)?(?:test|check|lint|build|analyze|vet)\S*|node\s+--test)\b/iu;
// Any word for a failure means the answer tells the user; the languages are the app's own.
const TELLS_FAILURE =
  /fail|error|broke|exit(?:ed)? (?:with )?code|(?:not|n['’]t) (?:pass|succeed|work|complete)|실패|오류|에러|깨[지졌진]|통과하지|통과 못|안 [되돼됩]|失敗|エラー|通りません|通らな|落ち|失败|错误|未通过|没有?通过|fehl|nicht (?:bestanden|durch)|schlug|échec|échou|erreur|ne pass|fall[oóa]|no pas|falh|erro\b|não pass|błąd|błęd|nie prze|ошиб|провал|не про|misslyck|\bfel\b|inte godkän/iu;
// Some languages ask for a choice without a question mark.
const ASKS_USER =
  /[?？]|(?:어느|어떤|언제|어디|얼마|몇).{0,60}(?:알려|말씀|정해|골라|선택)|\blet me know (?:which|what|how|whether)\b|(?:どちら|どの|どれ|いつ).{0,60}(?:教えて|選んで|お知らせ)/iu;

/** The commands of a shell input with their quoted text blanked, or null when it can run others unseen. */
function commandsOf(input: string): ReadonlyArray<string> | null {
  const wrapper = FIRST_WORD_AND_FLAGS.exec(input.slice(0, 300));
  const script =
    wrapper !== null && SHELL.test(wrapper[1] ?? wrapper[2] ?? wrapper[3] ?? "")
      ? input
          .slice(wrapper[0].length)
          .trimEnd()
          .replace(/^(["'])([\s\S]*)\1$/u, "$2")
      : input;
  if (script.length > LONGEST_COMMAND || RUNS_UNSEEN.test(script)) return null;
  const plain = script.replace(/"[^"\n]*"|'[^'\n]*'/gu, '""');
  if (RUNS_UNSEEN_UNQUOTED.test(plain)) return null;
  return plain
    .split(COMMAND_SEPARATORS)
    .map((part) => part.trim())
    .filter((part) => part !== "" && !NO_COMMAND.test(part))
    .map((part) => part.replace(COMMAND_PREFIX, ""));
}

/** Whether a shell input may have run more than reading, moving and listing. */
export function runsACheck(input: string): boolean {
  return (
    commandsOf(input)?.some((command) => {
      const program = /^[^\s)]*/u.exec(command)![0].split(/[\\/]/u).at(-1)!;
      return !NO_CHECK.test(program.replace(/\.(?:exe|cmd)$/iu, "")) || HANDS_OVER.test(command);
    }) ?? true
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
    const paths = (item.changes?.map((detail) => detail.path) ?? [item.fileName]).filter(
      (path) => CODE_FILE.test(path) && !SCRATCH_FILE.test(path),
    );
    if (paths.length === 0) continue;
    for (const path of paths) files.add(path);
    lines += changedLines(item);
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

/**
 * What the record of a request says is still missing, as the message that asks for it. Null when
 * nothing is, or when it is not certain.
 */
export function playbookFollowUp(input: {
  readonly change: CodeChange;
  /** The request's helpers and answers, and what ran after its last code edit. */
  readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
  /** Whether an agent of another provider could take a second look. */
  readonly otherProvider: boolean;
}): string | null {
  const { change } = input;
  let checked = false;
  let failed = false;
  let secondLook = false;
  let answer = "";
  for (const item of input.items.toSorted((left, right) => left.ordinal - right.ordinal)) {
    if (item.type === "assistant_message") answer = item.text;
    // Any helper since the first edit may have been the review.
    if (item.type === "subagent" && item.ordinal > change.firstEdit) secondLook = true;
    if (item.ordinal < change.lastEdit) continue;
    const command = commandOf(item);
    if (
      command === undefined
        ? item.type !== "subagent" &&
          (item.type !== "dynamic_tool" ||
            NO_CHECK_TOOL.test(resolveT3McpToolId(item.toolName) ?? item.toolName ?? ""))
        : !runsACheck(command)
    )
      continue;
    checked = true;
    // A shell reports its last command, so the result of a test before a pipe is not certain.
    failed =
      command !== undefined &&
      item.status === "failed" &&
      TEST_COMMAND.test(commandsOf(command)?.at(-1) ?? "");
  }
  if (ASKS_USER.test(answer)) return null;
  const large = change.files >= LARGE_CHANGE.files || change.lines >= LARGE_CHANGE.lines;
  const missing = [
    ...(checked
      ? []
      : [
          "Nothing checked the code after your last edit. Run the smallest check that would fail if the change were wrong, and fix what fails.",
        ]),
    ...(failed && !TELLS_FAILURE.test(answer)
      ? [
          "The last check you ran failed, and your answer does not say so. Fix the cause, or say why your change is not it.",
        ]
      : []),
    ...(large && !secondLook && input.otherProvider
      ? [
          `The change is large (${change.files} files, about ${change.lines} lines) and no other AI has looked at it. Start the second look: ${SECOND_LOOK}`,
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
 * command or a goal with a check of its own, or this request had its follow-up. The orchestrator
 * asks again when it sends, because the thread can change in between.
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
