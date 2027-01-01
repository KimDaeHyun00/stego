// Lightweight local Kibitzer guardrail engine. Reads recent project rejections and actionable
// failures from SQLite with a bounded per-project LRU cache, scores relevance against the incoming
// task prompt/paths, deduplicates lessons, and returns short advisory notes without external calls.
import { CompletionReceipt, OrchestrationV2ProviderFailure, ProjectId } from "@stego-dev/contracts";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { BotPreambleGuardrailNote } from "./botPreamble.ts";

const DEFAULT_MAX_NOTES = 4;
const DEFAULT_MAX_TOTAL_CHARS = 1_000;
const MAX_SINGLE_NOTE_CHARS = 320;
const MIN_TRUNCATED_NOTE_CHARS = 24;
const DEFAULT_MAX_CACHED_PROJECTS = 64;
const DEFAULT_CACHE_TTL_MS = 60_000;
const MAX_SCANNED_TASK_ROWS = 80;
const MAX_MANUAL_LESSONS_PER_PROJECT = 32;
export const RECENCY_HALF_LIFE_DAYS = 14;
export const MIN_RELEVANCE_SCORE = 0.75;
const JACCARD_DUPLICATE_THRESHOLD = 0.78;
const CONTAINMENT_DUPLICATE_THRESHOLD = 0.9;

const EMPTY_TASK_ROWS: ReadonlyArray<GuardrailTaskRow> = [];

const decodeCompletionReceiptJsonOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(CompletionReceipt),
);
const decodeProviderFailureJsonOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2ProviderFailure),
);

const TRIVIAL_RISK_VALUES = new Set(["none", "n/a", "na", "nil", "null", "-", "없음", "없습니다"]);

const TRANSIENT_FAILURE_CODE_PATTERN =
  /(429|rate[_-]?limit|usage[_-]?limit|quota|too[_-]?many[_-]?requests|timeout|timed[_-]?out|econn|etimedout|enotfound|network|transport|service[_-]?unavailable|bad[_-]?gateway|gateway[_-]?timeout|overloaded|upstream_5xx|api_error_5\d\d)/i;
// The owner has to sign in again, which is no lesson for the project either.
const SIGN_IN_FAILURE_CODE_PATTERN = /(auth_expired|token_expired|unauthorized)/i;

const TRANSIENT_FAILURE_MESSAGE_PATTERN =
  /(\b429\b|\b502\b|\b503\b|\b504\b|rate[\s_-]?limit|too many requests|quota exceeded|usage limit|overloaded|temporarily unavailable|service unavailable|bad gateway|gateway timeout|econnreset|econnrefused|etimedout|enotfound|ehostunreach|eai_again|socket hang up|connection reset|connection (?:was )?closed|connection error|unable to connect|internal server error|closed the transport|transport closed|network error|stream disconnected|fetch failed|request timed out|try again later)/i;

const STOPWORDS = new Set([
  // Common English function words and generic prompt verbs.
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "onto",
  "upon",
  "have",
  "has",
  "had",
  "was",
  "were",
  "are",
  "not",
  "but",
  "you",
  "your",
  "can",
  "could",
  "will",
  "would",
  "should",
  "must",
  "please",
  "make",
  "just",
  "only",
  "also",
  "more",
  "most",
  "some",
  "all",
  "any",
  "each",
  "very",
  "like",
  "use",
  "using",
  "used",
  "without",
  "within",
  "while",
  "then",
  "than",
  "when",
  "where",
  "what",
  "which",
  "about",
  "there",
  "their",
  "them",
  "they",
  "after",
  "before",
  "other",
  "over",
  "such",
  "through",
  "under",
  "above",
  "between",
  "during",
  "because",
  "since",
  "until",
  "unless",
  "does",
  "did",
  "been",
  "being",
  "need",
  "needs",
  "instead",
  // Generic workflow / task boilerplate terms that otherwise cause false positives.
  "task",
  "tasks",
  "work",
  "prompt",
  "bot",
  "bots",
  "review",
  "reviewed",
  "reviewer",
  "writer",
  "summary",
  "verified",
  "failed",
  "completed",
  "done",
  "ended",
  "turn",
  "receipt",
  "outcome",
  "project",
  "file",
  "files",
  "code",
  "change",
  "changes",
  "fix",
  "add",
  "update",
  "check",
  "run",
  "ship",
  // Common Korean connective / filler words.
  "그리고",
  "하지만",
  "그러나",
  "작업",
  "수정",
  "추가",
  "확인",
  "진행",
  "요청",
  "해줘",
  "해주세요",
  "합니다",
  "입니다",
  "있는",
  "없는",
  "하는",
  "되는",
  "대한",
  "통해",
  "위해",
  "에서",
  "으로",
  "에게",
  "까지",
  "부터",
]);

const KOREAN_PARTICLES = [
  "에서는",
  "으로는",
  "에게서",
  "부터는",
  "까지는",
  "에서",
  "으로",
  "에게",
  "까지",
  "부터",
  "처럼",
  "보다",
  "은",
  "는",
  "이",
  "가",
  "을",
  "를",
  "에",
  "의",
  "와",
  "과",
  "로",
  "도",
  "만",
] as const;

const PATH_LIKE_PATTERN =
  /(?:[A-Za-z0-9_.-]+(?:\/|\\))+[A-Za-z0-9_.-]+|\b[A-Za-z0-9_-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|jsonc|sql|md|rs|py|go|css|scss|html|yml|yaml|toml|sh|ps1)\b/g;

export interface GuardrailTaskRow {
  readonly task_id: string;
  readonly bot_id?: string;
  readonly kind: string;
  readonly status: string;
  readonly prompt: string;
  readonly outcome: string | null;
  readonly outcome_detail_json: string | null;
  readonly failure_detail: string | null;
  readonly review_for_task_id: string | null;
  readonly reviewed_prompt?: string | null;
  readonly recorded_at: string;
}

export interface GuardrailLesson {
  readonly source: BotPreambleGuardrailNote["source"];
  readonly summary: string;
  readonly recordedAt: string;
  readonly taskId?: string;
  readonly reviewForTaskId?: string | null;
  readonly contextText?: string;
  readonly paths?: ReadonlyArray<string>;
}

export interface SelectGuardrailNotesInput {
  readonly prompt: string;
  readonly paths?: ReadonlyArray<string>;
  readonly lessons: ReadonlyArray<GuardrailLesson>;
  readonly excludeTaskId?: string;
  readonly maxNotes?: number;
  readonly maxTotalChars?: number;
  readonly nowMs?: number;
}

export interface RecordGuardrailLessonInput {
  readonly projectId: ProjectId;
  readonly lesson: GuardrailLesson;
}

export interface SelectProjectGuardrailNotesInput {
  readonly projectId: ProjectId;
  readonly prompt: string;
  readonly paths?: ReadonlyArray<string>;
  readonly excludeTaskId?: string;
  readonly maxNotes?: number;
  readonly maxTotalChars?: number;
}

export interface BotGuardrailServiceShape {
  readonly selectForTask: (
    input: SelectProjectGuardrailNotesInput,
  ) => Effect.Effect<ReadonlyArray<BotPreambleGuardrailNote>>;
  readonly invalidateProject: (projectId: ProjectId) => Effect.Effect<void>;
  readonly recordLesson: (input: RecordGuardrailLessonInput) => Effect.Effect<void>;
  readonly cacheSize: () => Effect.Effect<number>;
}

export class BotGuardrailService extends Context.Service<
  BotGuardrailService,
  BotGuardrailServiceShape
>()("stego/bots/BotGuardrailService") {}

interface GuardrailServiceOptions {
  readonly maxCachedProjects?: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

interface ProjectCacheEntry {
  fetchedAtMs: number | null;
  dbLessons: ReadonlyArray<GuardrailLesson>;
  manualLessons: Array<GuardrailLesson>;
}

export function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function isMeaningfulRisk(risk: string | null | undefined): risk is string {
  if (risk === null || risk === undefined) return false;
  const normalized = normalizeText(risk);
  if (normalized.length < 4) return false;
  return !TRIVIAL_RISK_VALUES.has(normalized.toLowerCase());
}

/** Whether a failure came from outside the work and goes away without anybody doing something. */
export function isPassingFailure(failure: OrchestrationV2ProviderFailure): boolean {
  if (failure.class === "usage_limit" || failure.class === "transport_error") {
    return true;
  }
  if (
    (failure.class === "provider_error" || failure.class === "unknown") &&
    failure.retryable === true
  ) {
    return true;
  }
  return (
    (failure.code !== null && TRANSIENT_FAILURE_CODE_PATTERN.test(failure.code)) ||
    TRANSIENT_FAILURE_MESSAGE_PATTERN.test(normalizeText(failure.message))
  );
}

export function isActionableFailure(failure: OrchestrationV2ProviderFailure): boolean {
  return (
    !isPassingFailure(failure) &&
    !(failure.code !== null && SIGN_IN_FAILURE_CODE_PATTERN.test(failure.code)) &&
    normalizeText(failure.message).length >= 6
  );
}

function formatFailureSummary(failure: OrchestrationV2ProviderFailure): string {
  const message = normalizeText(failure.message);
  if (failure.code === null) return message;
  const code = normalizeText(failure.code);
  if (code.length === 0 || message.toLowerCase().includes(code.toLowerCase())) {
    return message;
  }
  return `${code}: ${message}`;
}

function extractAssignedPromptFromReview(reviewPrompt: string): string {
  const startMarker = "What was assigned:\n";
  const startIndex = reviewPrompt.indexOf(startMarker);
  if (startIndex === -1) return reviewPrompt;
  const bodyStart = startIndex + startMarker.length;
  const endMarkers = [
    "\n\nThe writer claims:",
    "\n\nThe writer ended without a completion receipt",
    "\n\nVerify the claims",
  ];
  let endIndex = reviewPrompt.length;
  for (const marker of endMarkers) {
    const candidate = reviewPrompt.indexOf(marker, bodyStart);
    if (candidate !== -1 && candidate < endIndex) {
      endIndex = candidate;
    }
  }
  return reviewPrompt.slice(bodyStart, endIndex).trim();
}

function normalizePathToken(raw: string): string {
  return raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

function expandPathTokens(rawPath: string, target: Set<string>): void {
  const normalized = normalizePathToken(rawPath);
  if (normalized.length < 2) return;
  target.add(normalized);
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  if (segments.length >= 2) {
    target.add(segments.slice(-2).join("/"));
  }
  const base = segments.at(-1);
  if (base !== undefined && base.length >= 2) {
    target.add(base);
    const dotIndex = base.lastIndexOf(".");
    if (dotIndex > 1) {
      const stem = base.slice(0, dotIndex);
      if (stem.length >= 3 && !STOPWORDS.has(stem)) {
        target.add(stem);
      }
    }
  }
}

export function extractPathSet(text: string, explicitPaths?: ReadonlyArray<string>): Set<string> {
  const paths = new Set<string>();
  if (explicitPaths !== undefined) {
    for (const candidate of explicitPaths) {
      expandPathTokens(candidate, paths);
    }
  }
  for (const match of text.matchAll(PATH_LIKE_PATTERN)) {
    expandPathTokens(match[0], paths);
  }
  return paths;
}

function stripKoreanParticle(token: string): string {
  if (!/[\uAC00-\uD7A3]/.test(token)) return token;
  for (const suffix of KOREAN_PARTICLES) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 2) {
      return token.slice(0, -suffix.length);
    }
  }
  return token;
}

export function extractKeywords(text: string): Set<string> {
  const tokens = new Set<string>();
  // Split camelCase and acronym boundaries before lowercasing so `BotDispatcher` yields both
  // `botdispatcher` and `bot`, `dispatcher`.
  const rawWords = text.match(/[A-Za-z0-9_\uAC00-\uD7A3]+/g);
  if (rawWords === null) return tokens;

  const addCandidate = (raw: string) => {
    const lower = raw.toLowerCase();
    const isKorean = /[\uAC00-\uD7A3]/.test(lower);
    const normalized = isKorean ? stripKoreanParticle(lower) : lower;
    if (normalized.length < 2) return;
    if (!isKorean && normalized.length < 3 && !/\d/.test(normalized)) return;
    if (STOPWORDS.has(normalized)) return;
    tokens.add(normalized);
    if (!isKorean && normalized.length >= 5) {
      if (normalized.endsWith("ies")) {
        const stem = `${normalized.slice(0, -3)}y`;
        if (stem.length >= 3 && !STOPWORDS.has(stem)) tokens.add(stem);
      } else if (
        normalized.endsWith("s") &&
        !normalized.endsWith("ss") &&
        !normalized.endsWith("us") &&
        !normalized.endsWith("is")
      ) {
        const stem = normalized.slice(0, -1);
        if (stem.length >= 3 && !STOPWORDS.has(stem)) tokens.add(stem);
      }
    }
  };

  for (const word of rawWords) {
    addCandidate(word);
    const parts = word
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      .split(/[_\s]+/);
    if (parts.length > 1) {
      for (const part of parts) {
        addCandidate(part);
      }
    }
  }
  return tokens;
}

export function canonicalSummaryKey(summary: string): string {
  return normalizeText(summary)
    .toLowerCase()
    .replace(/[^a-z0-9\uAC00-\uD7A3]+/g, " ")
    .trim();
}

export function areSimilarSummaries(
  leftKey: string,
  leftKeywords: ReadonlySet<string>,
  rightKey: string,
  rightKeywords: ReadonlySet<string>,
): boolean {
  if (leftKey === rightKey) return true;
  if (leftKeywords.size === 0 || rightKeywords.size === 0) return false;
  let intersection = 0;
  for (const token of leftKeywords) {
    if (rightKeywords.has(token)) intersection += 1;
  }
  if (intersection === 0) return false;
  const union = leftKeywords.size + rightKeywords.size - intersection;
  if (intersection / union >= JACCARD_DUPLICATE_THRESHOLD) return true;
  const minSize = Math.min(leftKeywords.size, rightKeywords.size);
  if (minSize >= 4 && intersection / minSize >= CONTAINMENT_DUPLICATE_THRESHOLD) {
    return true;
  }
  return false;
}

export function truncateSummary(summary: string, maxChars: number): string {
  if (summary.length <= maxChars) return summary;
  if (maxChars <= 3) return summary.slice(0, maxChars);
  const budget = maxChars - 3;
  const slice = summary.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(budget * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:!?-]+$/, "").trimEnd()}...`;
}

function compareStringsDeterministic(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseTimestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function tokenWeight(token: string): number {
  if (/[\uAC00-\uD7A3]/.test(token)) return token.length >= 2 ? 1.2 : 0.8;
  if (token.length >= 5 || /\d/.test(token)) return 1.2;
  if (token.length >= 4) return 1.0;
  return 0.7;
}

export function isStrongKeyword(token: string): boolean {
  if (/[\uAC00-\uD7A3]/.test(token)) return token.length >= 2;
  return token.length >= 4 || /\d/.test(token);
}

export function scorePathMatch(pathToken: string): number {
  if (pathToken.includes("/")) return 3.0;
  if (pathToken.includes(".")) return 2.2;
  return 1.6;
}

/**
 * Pure extractor: turns completed/failed `bot_tasks` rows into structured guardrail lessons while
 * filtering out transient rate-limit and transport/network failures.
 */
export function extractGuardrailLessons(
  rows: ReadonlyArray<GuardrailTaskRow>,
): ReadonlyArray<GuardrailLesson> {
  const lessons: Array<GuardrailLesson> = [];
  for (const row of rows) {
    if (row.status !== "done" && row.status !== "failed") continue;
    if (row.kind !== "task" && row.kind !== "review") continue;

    const receiptOption =
      row.outcome_detail_json === null
        ? Option.none()
        : decodeCompletionReceiptJsonOption(row.outcome_detail_json);
    const receipt = Option.isSome(receiptOption) ? receiptOption.value : null;

    const failureOption =
      row.failure_detail === null
        ? Option.none()
        : decodeProviderFailureJsonOption(row.failure_detail);
    const failure = Option.isSome(failureOption) ? failureOption.value : null;

    const contextText =
      row.kind === "review"
        ? row.reviewed_prompt !== null &&
          row.reviewed_prompt !== undefined &&
          row.reviewed_prompt.trim().length > 0
          ? row.reviewed_prompt
          : extractAssignedPromptFromReview(row.prompt)
        : row.prompt;

    const effectiveOutcome = receipt?.outcome ?? row.outcome;

    if (row.kind === "review") {
      if (effectiveOutcome !== "verified" && effectiveOutcome !== "cancelled") {
        if (receipt !== null) {
          let summary = normalizeText(receipt.summary);
          if (
            isMeaningfulRisk(receipt.remainingRisks) &&
            !summary.toLowerCase().includes(normalizeText(receipt.remainingRisks).toLowerCase())
          ) {
            summary = `${summary} (Remaining risk: ${normalizeText(receipt.remainingRisks)})`;
          }
          if (summary.length > 0) {
            lessons.push({
              source: "review",
              summary,
              recordedAt: row.recorded_at,
              taskId: row.task_id,
              reviewForTaskId: row.review_for_task_id,
              contextText,
            });
          }
        } else if (row.status === "failed" && failure !== null && isActionableFailure(failure)) {
          lessons.push({
            source: "failure",
            summary: formatFailureSummary(failure),
            recordedAt: row.recorded_at,
            taskId: row.task_id,
            reviewForTaskId: row.review_for_task_id,
            contextText,
          });
        }
      } else if (
        effectiveOutcome === "verified" &&
        receipt !== null &&
        isMeaningfulRisk(receipt.remainingRisks)
      ) {
        lessons.push({
          source: "review",
          summary: `Remaining risk: ${normalizeText(receipt.remainingRisks)}`,
          recordedAt: row.recorded_at,
          taskId: row.task_id,
          reviewForTaskId: row.review_for_task_id,
          contextText,
        });
      }
      continue;
    }

    let extractedFromReceipt = false;
    if (receipt !== null) {
      if (receipt.outcome !== "verified" && receipt.outcome !== "cancelled") {
        const source: BotPreambleGuardrailNote["source"] =
          receipt.outcome === "failed" || receipt.outcome === "malformed_completion"
            ? "failure"
            : "review";
        let summary = normalizeText(receipt.summary);
        if (
          isMeaningfulRisk(receipt.remainingRisks) &&
          !summary.toLowerCase().includes(normalizeText(receipt.remainingRisks).toLowerCase())
        ) {
          summary = `${summary} (Remaining risk: ${normalizeText(receipt.remainingRisks)})`;
        }
        if (summary.length > 0) {
          lessons.push({
            source,
            summary,
            recordedAt: row.recorded_at,
            taskId: row.task_id,
            reviewForTaskId: null,
            contextText,
          });
          extractedFromReceipt = true;
        }
      } else if (receipt.outcome === "verified" && isMeaningfulRisk(receipt.remainingRisks)) {
        lessons.push({
          source: "review",
          summary: `Remaining risk: ${normalizeText(receipt.remainingRisks)}`,
          recordedAt: row.recorded_at,
          taskId: row.task_id,
          reviewForTaskId: null,
          contextText,
        });
      }
    }

    if (
      !extractedFromReceipt &&
      row.status === "failed" &&
      failure !== null &&
      isActionableFailure(failure)
    ) {
      lessons.push({
        source: "failure",
        summary: formatFailureSummary(failure),
        recordedAt: row.recorded_at,
        taskId: row.task_id,
        reviewForTaskId: null,
        contextText,
      });
    }
  }
  return lessons;
}

/**
 * Pure selector: ranks project lessons by relevance to the current task's prompt/paths and recency,
 * excludes the active task's own prior rounds, deduplicates overlapping lessons, and enforces both
 * note count and total character budgets so unrelated noise never bloats the prompt.
 */
export function selectGuardrailNotes(
  input: SelectGuardrailNotesInput,
): ReadonlyArray<BotPreambleGuardrailNote> {
  const maxNotes = Math.max(0, Math.floor(input.maxNotes ?? DEFAULT_MAX_NOTES));
  const maxTotalChars = Math.max(0, Math.floor(input.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS));
  if (maxNotes === 0 || maxTotalChars === 0 || input.lessons.length === 0) {
    return [];
  }

  const queryPaths = extractPathSet(input.prompt, input.paths);
  const queryKeywords = extractKeywords(
    input.paths === undefined ? input.prompt : `${input.prompt}\n${input.paths.join(" ")}`,
  );
  if (queryPaths.size === 0 && queryKeywords.size === 0) {
    return [];
  }

  const nowMs =
    input.nowMs ??
    input.lessons.reduce(
      (latest, lesson) => Math.max(latest, parseTimestampMs(lesson.recordedAt)),
      0,
    );
  const candidates: Array<{
    readonly source: BotPreambleGuardrailNote["source"];
    readonly summary: string;
    readonly recordedAt: string;
    readonly recordedAtMs: number;
    readonly canonicalKey: string;
    readonly summaryKeywords: ReadonlySet<string>;
    readonly totalScore: number;
  }> = [];

  for (const lesson of input.lessons) {
    if (
      input.excludeTaskId !== undefined &&
      (lesson.taskId === input.excludeTaskId || lesson.reviewForTaskId === input.excludeTaskId)
    ) {
      continue;
    }

    const summary = normalizeText(lesson.summary);
    if (summary.length === 0) continue;

    const summaryKeywords = extractKeywords(summary);
    const contextCombined = [lesson.contextText ?? "", ...(lesson.paths ?? [])].join("\n");
    const contextKeywords = extractKeywords(contextCombined);
    const lessonPaths = extractPathSet(`${summary}\n${contextCombined}`, lesson.paths);

    let pathScore = 0;
    let pathMatchCount = 0;
    for (const candidatePath of queryPaths) {
      if (lessonPaths.has(candidatePath)) {
        pathMatchCount += 1;
        pathScore += scorePathMatch(candidatePath);
      }
    }

    let keywordScore = 0;
    let keywordMatchCount = 0;
    let summaryMatchCount = 0;
    let strongMatchCount = 0;
    for (const token of queryKeywords) {
      const inSummary = summaryKeywords.has(token);
      const inContext = !inSummary && contextKeywords.has(token);
      if (!inSummary && !inContext) continue;
      keywordMatchCount += 1;
      if (inSummary) summaryMatchCount += 1;
      if (isStrongKeyword(token)) strongMatchCount += 1;
      keywordScore += tokenWeight(token) * (inSummary ? 1.25 : 0.85);
    }

    if (pathMatchCount === 0 && keywordMatchCount === 0) {
      continue;
    }
    if (pathMatchCount === 0 && keywordMatchCount === 1) {
      if (strongMatchCount === 0) continue;
      if (queryKeywords.size >= 5 && summaryMatchCount === 0) continue;
    }

    const relevanceScore =
      pathScore + keywordScore / Math.pow(Math.max(1, queryKeywords.size), 0.35);
    if (relevanceScore < MIN_RELEVANCE_SCORE) {
      continue;
    }

    const recordedAtMs = parseTimestampMs(lesson.recordedAt);
    const ageDays =
      recordedAtMs > 0
        ? Math.max(0, (nowMs - recordedAtMs) / 86_400_000)
        : RECENCY_HALF_LIFE_DAYS * 2;
    const recencyFactor = 1 / (1 + ageDays / RECENCY_HALF_LIFE_DAYS);
    const sourceWeight =
      lesson.source === "review" ? 1.12 : lesson.source === "lesson" ? 1.06 : 1.0;
    const totalScore = relevanceScore * (0.65 + 0.35 * recencyFactor) * sourceWeight;

    candidates.push({
      source: lesson.source,
      summary,
      recordedAt: lesson.recordedAt,
      recordedAtMs,
      canonicalKey: canonicalSummaryKey(summary),
      summaryKeywords,
      totalScore,
    });
  }

  candidates.sort((left, right) => {
    if (right.totalScore !== left.totalScore) return right.totalScore - left.totalScore;
    if (right.recordedAtMs !== left.recordedAtMs) return right.recordedAtMs - left.recordedAtMs;
    return compareStringsDeterministic(left.summary, right.summary);
  });

  const selected: Array<BotPreambleGuardrailNote> = [];
  const acceptedFingerprints: Array<{
    readonly canonicalKey: string;
    readonly summaryKeywords: ReadonlySet<string>;
  }> = [];
  let usedChars = 0;

  for (const candidate of candidates) {
    if (selected.length >= maxNotes) break;
    const duplicate = acceptedFingerprints.some((accepted) =>
      areSimilarSummaries(
        candidate.canonicalKey,
        candidate.summaryKeywords,
        accepted.canonicalKey,
        accepted.summaryKeywords,
      ),
    );
    if (duplicate) continue;

    const remaining = maxTotalChars - usedChars;
    if (remaining <= 0) break;
    if (remaining < MIN_TRUNCATED_NOTE_CHARS && selected.length > 0) break;

    const cap = Math.min(MAX_SINGLE_NOTE_CHARS, remaining);
    const finalSummary = truncateSummary(candidate.summary, cap);
    if (finalSummary.length === 0) continue;

    selected.push({
      source: candidate.source,
      summary: finalSummary,
      recordedAt: candidate.recordedAt,
    });
    acceptedFingerprints.push({
      canonicalKey: candidate.canonicalKey,
      summaryKeywords: candidate.summaryKeywords,
    });
    usedChars += finalSummary.length;
  }

  return selected;
}

class ProjectGuardrailCache {
  private readonly entries = new Map<ProjectId, ProjectCacheEntry>();
  private readonly maxProjects: number;
  private readonly ttlMs: number;

  constructor(options?: GuardrailServiceOptions) {
    this.maxProjects = Math.max(
      1,
      Math.floor(options?.maxCachedProjects ?? DEFAULT_MAX_CACHED_PROJECTS),
    );
    this.ttlMs = Math.max(0, Math.floor(options?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS));
  }

  private touch(projectId: ProjectId): ProjectCacheEntry | undefined {
    const existing = this.entries.get(projectId);
    if (existing === undefined) return undefined;
    this.entries.delete(projectId);
    this.entries.set(projectId, existing);
    return existing;
  }

  private setEntry(projectId: ProjectId, entry: ProjectCacheEntry): void {
    this.entries.delete(projectId);
    while (this.entries.size >= this.maxProjects) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    this.entries.set(projectId, entry);
  }

  getFreshLessons(projectId: ProjectId, nowMs: number): ReadonlyArray<GuardrailLesson> | undefined {
    const entry = this.touch(projectId);
    if (entry === undefined || entry.fetchedAtMs === null) return undefined;
    if (nowMs - entry.fetchedAtMs > this.ttlMs) {
      return undefined;
    }
    return [...entry.manualLessons, ...entry.dbLessons];
  }

  storeDbLessons(
    projectId: ProjectId,
    dbLessons: ReadonlyArray<GuardrailLesson>,
    nowMs: number,
  ): ReadonlyArray<GuardrailLesson> {
    const existing = this.entries.get(projectId);
    const manualLessons = existing?.manualLessons ?? [];
    const entry: ProjectCacheEntry = {
      fetchedAtMs: nowMs,
      dbLessons,
      manualLessons,
    };
    this.setEntry(projectId, entry);
    return [...manualLessons, ...dbLessons];
  }

  recordLesson(projectId: ProjectId, lesson: GuardrailLesson): void {
    const existing = this.entries.get(projectId);
    const manualLessons = existing !== undefined ? [...existing.manualLessons, lesson] : [lesson];
    const boundedManual =
      manualLessons.length <= MAX_MANUAL_LESSONS_PER_PROJECT
        ? manualLessons
        : manualLessons.slice(manualLessons.length - MAX_MANUAL_LESSONS_PER_PROJECT);
    this.setEntry(projectId, {
      fetchedAtMs: existing?.fetchedAtMs ?? null,
      dbLessons: existing?.dbLessons ?? [],
      manualLessons: boundedManual,
    });
  }

  invalidate(projectId: ProjectId): void {
    const existing = this.entries.get(projectId);
    if (existing === undefined) return;
    if (existing.manualLessons.length === 0) {
      this.entries.delete(projectId);
      return;
    }
    existing.fetchedAtMs = null;
    existing.dbLessons = [];
  }

  getManualLessons(projectId: ProjectId): ReadonlyArray<GuardrailLesson> {
    return this.touch(projectId)?.manualLessons ?? [];
  }

  size(): number {
    return this.entries.size;
  }
}

function queryProjectTaskRows(
  sql: SqlClient.SqlClient,
  projectId: ProjectId,
): Effect.Effect<ReadonlyArray<GuardrailTaskRow>> {
  return sql<GuardrailTaskRow>`
    SELECT
      t.task_id,
      t.bot_id,
      t.kind,
      t.status,
      t.prompt,
      t.outcome,
      t.outcome_detail_json,
      t.failure_detail,
      t.review_for_task_id,
      p.prompt AS reviewed_prompt,
      COALESCE(t.completed_at, t.created_at) AS recorded_at
    FROM bot_tasks t
    JOIN bots b ON b.bot_id = t.bot_id
    LEFT JOIN bot_tasks p ON p.task_id = t.review_for_task_id
    WHERE b.project_id = ${projectId}
      -- Work that never started says nothing about the project.
      AND (t.status = 'done' OR (t.status = 'failed' AND t.started_at IS NOT NULL))
      AND t.kind IN ('task', 'review')
    ORDER BY COALESCE(t.completed_at, t.created_at) DESC, t.ordinal DESC
    LIMIT ${MAX_SCANNED_TASK_ROWS}
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.catchCause((cause) =>
      Effect.logWarning("bot guardrail lesson scan failed", { projectId, cause }).pipe(
        Effect.as(EMPTY_TASK_ROWS),
      ),
    ),
  );
}

function makeCacheMethods(
  cache: ProjectGuardrailCache,
): Pick<BotGuardrailServiceShape, "invalidateProject" | "recordLesson" | "cacheSize"> {
  const invalidateProject: BotGuardrailServiceShape["invalidateProject"] = Effect.fn(
    "BotGuardrailService.invalidateProject",
  )((projectId) =>
    Effect.sync(() => {
      cache.invalidate(projectId);
    }),
  );

  const recordLesson: BotGuardrailServiceShape["recordLesson"] = Effect.fn(
    "BotGuardrailService.recordLesson",
  )((input) =>
    Effect.sync(() => {
      cache.recordLesson(input.projectId, input.lesson);
    }),
  );

  const cacheSize: BotGuardrailServiceShape["cacheSize"] = Effect.fn(
    "BotGuardrailService.cacheSize",
  )(() => Effect.sync(() => cache.size()));

  return { invalidateProject, recordLesson, cacheSize };
}

/**
 * Creates a standalone local Kibitzer service bound to an existing `SqlClient` with a bounded
 * per-project LRU cache. Used both by `layer` and as the built-in fallback inside `BotDispatcher`.
 */
export function makeBotGuardrailService(
  sql: SqlClient.SqlClient,
  options?: GuardrailServiceOptions,
): BotGuardrailServiceShape {
  const cache = new ProjectGuardrailCache(options);
  const currentTimeMs =
    options?.now === undefined ? Clock.currentTimeMillis : Effect.sync(options.now);

  const selectForTask: BotGuardrailServiceShape["selectForTask"] = Effect.fn(
    "BotGuardrailService.selectForTask",
  )(function* (input) {
    const nowMs = yield* currentTimeMs;
    let lessons = cache.getFreshLessons(input.projectId, nowMs);
    if (lessons === undefined) {
      const rows = yield* queryProjectTaskRows(sql, input.projectId);
      const extracted = extractGuardrailLessons(rows);
      lessons = cache.storeDbLessons(input.projectId, extracted, nowMs);
    }
    return selectGuardrailNotes({
      prompt: input.prompt,
      ...(input.paths === undefined ? {} : { paths: input.paths }),
      lessons,
      ...(input.excludeTaskId === undefined ? {} : { excludeTaskId: input.excludeTaskId }),
      ...(input.maxNotes === undefined ? {} : { maxNotes: input.maxNotes }),
      ...(input.maxTotalChars === undefined ? {} : { maxTotalChars: input.maxTotalChars }),
      nowMs,
    });
  });

  return BotGuardrailService.of({
    selectForTask,
    ...makeCacheMethods(cache),
  });
}

export const layer: Layer.Layer<BotGuardrailService, never, SqlClient.SqlClient> = Layer.effect(
  BotGuardrailService,
  Effect.map(SqlClient.SqlClient, (sql) => makeBotGuardrailService(sql)),
);

export const layerTest = (
  initialLessonsByProject?: Readonly<Record<string, ReadonlyArray<GuardrailLesson>>>,
  options?: GuardrailServiceOptions,
): Layer.Layer<BotGuardrailService> =>
  Layer.sync(BotGuardrailService, () => {
    const cache = new ProjectGuardrailCache(options);
    const currentTimeMs =
      options?.now === undefined ? Clock.currentTimeMillis : Effect.sync(options.now);
    if (initialLessonsByProject !== undefined) {
      for (const [projectId, lessons] of Object.entries(initialLessonsByProject)) {
        const typedProjectId = ProjectId.make(projectId);
        for (const lesson of lessons) {
          cache.recordLesson(typedProjectId, lesson);
        }
      }
    }
    const selectForTask: BotGuardrailServiceShape["selectForTask"] = Effect.fn(
      "BotGuardrailService.selectForTask",
    )(function* (input) {
      const nowMs = yield* currentTimeMs;
      return selectGuardrailNotes({
        prompt: input.prompt,
        ...(input.paths === undefined ? {} : { paths: input.paths }),
        lessons: cache.getManualLessons(input.projectId),
        ...(input.excludeTaskId === undefined ? {} : { excludeTaskId: input.excludeTaskId }),
        ...(input.maxNotes === undefined ? {} : { maxNotes: input.maxNotes }),
        ...(input.maxTotalChars === undefined ? {} : { maxTotalChars: input.maxTotalChars }),
        nowMs,
      });
    });
    return BotGuardrailService.of({
      selectForTask,
      ...makeCacheMethods(cache),
    });
  });
