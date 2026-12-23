import type { WorkflowRun } from "@stego-dev/contracts";

import { masterSwarmJobIdFromStepName } from "../workflows/workflowRunDiagram.logic";

/**
 * The contract every master-swarm piece shares with the server: the builtin workflow's name and
 * version, the ask that gates dispatch, and the tag a run carries so a bot only ever reads its
 * own runs. One constant per fact — the UI never re-derives them per call site.
 */
const MASTER_SWARM_WORKFLOW = "stego-master-swarm";
export const MASTER_SWARM_APPROVE_ASK = "approve-plan";

/** The tag the builtin marks a run with, so one bot's runs never read as another's. */
export const masterSwarmBotTag = (botId: string) => `bot:${botId}`;

/**
 * Strict scoping: a run is this bot's only on exact proof — the bot's tag, or a run id this
 * client recorded at the swarm's start or from a verified approval. Bot names are not unique,
 * so the run's title never proves anything: a miss is recoverable, a leak is not.
 */
export function isMasterSwarmRunOfBot(
  run: Pick<WorkflowRun, "workflow" | "runId"> & {
    readonly tags?: ReadonlyArray<string> | undefined;
  },
  botId: string,
  recordedRunIds: ReadonlySet<string>,
): boolean {
  if (run.workflow !== MASTER_SWARM_WORKFLOW) return false;
  if ((run.tags ?? []).includes(masterSwarmBotTag(botId))) return true;
  return recordedRunIds.has(run.runId);
}

/**
 * The bot an `approve-plan` question belongs to, exactly as the workflow put it in the ask's
 * data. Any open question carrying the id is proof its run is this bot's — the answer a person
 * is about to give must never land on another bot's plan.
 */
export function masterSwarmQuestionBotId(question: { readonly request: unknown }): string | null {
  const request = recordOf(question.request);
  if (request === null) return null;
  const data = recordOf(request.data);
  if (data === null) return null;
  const bot = recordOf(data.bot);
  if (bot === null) return null;
  return textOf(bot.id);
}

/** This bot's swarm runs, newest first — the order the server already lists them in. */
export function masterSwarmRunsOfBot(
  runs: ReadonlyArray<WorkflowRun>,
  botId: string,
  recordedRunIds: ReadonlySet<string>,
  provenRunIds: ReadonlySet<string>,
): ReadonlyArray<WorkflowRun> {
  return runs.filter(
    (run) => isMasterSwarmRunOfBot(run, botId, recordedRunIds) || provenRunIds.has(run.runId),
  );
}

// One decoder for the dispatch's job step names, shared with the run diagram.
export const swarmJobIdFromStepName = masterSwarmJobIdFromStepName;

export type MasterSwarmStepRole =
  | "planner"
  | "validation"
  | "approval"
  | "dispatch"
  | "job"
  | "step";

/** What a step of the builtin is, for a label that reads as the run rather than as code. */
export function masterSwarmStepRole(name: string): MasterSwarmStepRole {
  if (name === "plan") return "planner";
  if (name === "validate-plan") return "validation";
  if (name === MASTER_SWARM_APPROVE_ASK) return "approval";
  if (name === "dispatch") return "dispatch";
  if (swarmJobIdFromStepName(name) !== null) return "job";
  return "step";
}

export interface SwarmPlanJobView {
  readonly id: string;
  readonly instruction: string;
  readonly paths: ReadonlyArray<string>;
  readonly acceptanceCriteria: ReadonlyArray<string>;
  readonly dependsOn: ReadonlyArray<string>;
  readonly route?: string;
  readonly model?: SwarmPlanModelView;
}

export interface SwarmPlanModelOptionView {
  readonly id: string;
  readonly value: string;
}

export interface SwarmPlanModelView {
  readonly instanceId: string;
  readonly model: string;
  readonly options: ReadonlyArray<SwarmPlanModelOptionView>;
  readonly poolId?: string;
  readonly chainId?: string;
  readonly chainHopIndex?: number;
}

export interface SwarmPlanWorkerRouteView {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly model: SwarmPlanModelView;
}

interface SwarmPlanDataShared {
  /** The human-readable plan markdown the ask carries, when it does. */
  readonly body: string | null;
  readonly autoIntegrate: boolean;
  readonly jobs: ReadonlyArray<SwarmPlanJobView>;
  readonly waves: ReadonlyArray<ReadonlyArray<string>>;
}

export type SwarmPlanDataView = SwarmPlanDataShared &
  (
    | {
        readonly complete: true;
        readonly request: string;
        readonly project: string;
        readonly baseRef: string;
        readonly model: SwarmPlanModelView;
        readonly reviewModel?: SwarmPlanModelView;
        readonly workerRoutes?: ReadonlyArray<SwarmPlanWorkerRouteView>;
        readonly concurrency: number;
        readonly fallbackJson: null;
      }
    | {
        readonly complete: false;
        /** The owner's original natural-language request, when the ask repeats it. */
        readonly request: string | null;
        readonly project: string | null;
        readonly baseRef: string | null;
        readonly model: SwarmPlanModelView | null;
        readonly concurrency: number | null;
        /** The whole payload when there is no full preview, shown verbatim rather than dropped. */
        readonly fallbackJson: string | null;
      }
  );

const recordOf = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;

const textOf = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

const stringList = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

function jobView(value: unknown): SwarmPlanJobView | null {
  const record = recordOf(value);
  if (record === null) return null;
  const id = textOf(record.id);
  const instruction = textOf(record.instruction);
  if (id === null || instruction === null) return null;
  const route = textOf(record.route);
  const model = modelView(record.model);
  return {
    id,
    instruction,
    paths: stringList(record.paths),
    acceptanceCriteria: stringList(record.acceptanceCriteria),
    dependsOn: stringList(record.dependsOn),
    ...(route !== null ? { route } : {}),
    ...(model !== null ? { model } : {}),
  };
}

function workerRouteView(value: unknown): SwarmPlanWorkerRouteView | null {
  const record = recordOf(value);
  if (record === null) return null;
  const id = textOf(record.id);
  const label = textOf(record.label);
  const model = modelView(record.model);
  if (id === null || label === null || model === null) return null;
  const description = textOf(record.description);
  return {
    id,
    label,
    ...(description !== null ? { description } : {}),
    model,
  };
}

const optionValueText = (value: unknown): string | null => {
  if (typeof value === "string") return value === "" ? '""' : value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? null;
  } catch {
    return null;
  }
};

const nonNegativeIntOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

function modelView(value: unknown): SwarmPlanModelView | null {
  const record = recordOf(value);
  if (record === null) return null;
  const instanceId = textOf(record.instanceId);
  const model = textOf(record.model);
  if (instanceId === null || model === null) return null;
  const poolId = textOf(record.poolId);
  const chainId = textOf(record.chainId);
  const chainHopIndex = nonNegativeIntOf(record.chainHopIndex);
  const routing = {
    ...(poolId !== null ? { poolId } : {}),
    ...(chainId !== null ? { chainId } : {}),
    ...(chainHopIndex !== null ? { chainHopIndex } : {}),
  };
  if (record.options === undefined) return { instanceId, model, options: [], ...routing };
  if (!Array.isArray(record.options)) return null;
  const options = record.options.flatMap((entry) => {
    const option = recordOf(entry);
    if (option === null) return [];
    const id = textOf(option.id);
    const optionValue = optionValueText(option.value);
    return id === null || optionValue === null ? [] : [{ id, value: optionValue }];
  });
  return options.length === record.options.length
    ? { instanceId, model, options, ...routing }
    : null;
}

const nonBlankStringArray = (value: unknown, requireEntries: boolean): boolean =>
  Array.isArray(value) &&
  (!requireEntries || value.length > 0) &&
  value.every((entry) => typeof entry === "string" && entry.trim() !== "");

const canonicalJobShape = (value: unknown): boolean => {
  const record = recordOf(value);
  if (record === null) return false;
  return (
    textOf(record.id) !== null &&
    textOf(record.instruction) !== null &&
    nonBlankStringArray(record.paths, true) &&
    nonBlankStringArray(record.acceptanceCriteria, true) &&
    nonBlankStringArray(record.dependsOn, false)
  );
};

/**
 * The plan an `approve-plan` question lays out, read defensively: the ask's `data` is whatever
 * the workflow handed it. A complete canonical payload can stand on its structured fields; any
 * partial payload keeps the workflow's full preview instead of mixing two renderings of it.
 */
export function readSwarmPlanData(data: unknown): SwarmPlanDataView | null {
  const record = recordOf(data);
  if (record === null) return null;
  const body = textOf(record.body);
  const autoIntegrate = record.autoIntegrate === true;
  const request = textOf(record.request);
  const project = textOf(record.project);
  const baseRef = textOf(record.baseRef);
  const model = modelView(record.model);
  const reviewModel = modelView(record.reviewModel);
  const rawWorkerRoutes = Array.isArray(record.workerRoutes) ? record.workerRoutes : [];
  const seenRouteIds = new Set<string>();
  const workerRoutes: Array<SwarmPlanWorkerRouteView> = [];
  for (const entry of rawWorkerRoutes) {
    const view = workerRouteView(entry);
    if (view === null || seenRouteIds.has(view.id)) continue;
    seenRouteIds.add(view.id);
    workerRoutes.push(view);
  }
  const concurrency = typeof record.concurrency === "number" ? record.concurrency : null;
  const rawJobs = Array.isArray(record.jobs) ? record.jobs : null;
  const jobs = (rawJobs ?? []).flatMap((job) => {
    const view = jobView(job);
    return view === null ? [] : [view];
  });
  const waves = Array.isArray(record.waves) ? record.waves.map(stringList) : [];

  const jobIds = new Set(jobs.map((job) => job.id));
  const jobsComplete =
    rawJobs !== null &&
    rawJobs.length > 0 &&
    rawJobs.length === jobs.length &&
    jobIds.size === jobs.length &&
    rawJobs.every(canonicalJobShape) &&
    jobs.every((job) => job.dependsOn.every((dependency) => jobIds.has(dependency)));
  const waveJobIds = waves.flat();
  const wavesComplete =
    Array.isArray(record.waves) &&
    record.waves.length > 0 &&
    record.waves.every((wave) => nonBlankStringArray(wave, true)) &&
    waveJobIds.length === jobs.length &&
    new Set(waveJobIds).size === waveJobIds.length &&
    waveJobIds.every((id) => jobIds.has(id));
  const structured =
    request !== null &&
    project !== null &&
    baseRef !== null &&
    model !== null &&
    concurrency !== null &&
    Number.isInteger(concurrency) &&
    concurrency > 0 &&
    jobsComplete &&
    wavesComplete;

  if (structured) {
    return {
      complete: true,
      body,
      autoIntegrate,
      request,
      project,
      baseRef,
      model,
      ...(reviewModel ? { reviewModel } : {}),
      ...(workerRoutes.length > 0 ? { workerRoutes } : {}),
      concurrency,
      jobs,
      waves,
      fallbackJson: null,
    };
  }

  let fallbackJson: string | null = null;
  if (body === null) {
    try {
      fallbackJson = JSON.stringify(record, null, 2);
    } catch {
      fallbackJson = null;
    }
  }
  return {
    complete: false,
    body,
    autoIntegrate,
    request,
    project,
    baseRef,
    model,
    concurrency,
    jobs,
    waves,
    fallbackJson,
  };
}

/** One job's outcome in a finished run's result, read as defensively as the plan. */
export interface SwarmJobOutcomeView {
  readonly id: string;
  readonly outcome: "done" | "failed" | "blocked";
  readonly text: string | null;
}

export function readSwarmRunResult(result: unknown): ReadonlyArray<SwarmJobOutcomeView> {
  const record = recordOf(result);
  if (record === null || !Array.isArray(record.jobs)) return [];
  return record.jobs.flatMap((entry) => {
    const job = recordOf(entry);
    if (job === null) return [];
    const id = textOf(job.id);
    const outcome = job.outcome;
    if (id === null || (outcome !== "done" && outcome !== "failed" && outcome !== "blocked")) {
      return [];
    }
    const text = outcome === "done" ? textOf(job.value) : textOf(job.reason);
    return [{ id, outcome, text }];
  });
}

export interface SwarmRunJobCounts {
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly blocked: number;
}

export function readSwarmRunJobCounts(result: unknown): SwarmRunJobCounts | null {
  const record = recordOf(result);
  if (record === null || !Array.isArray(record.jobs) || record.jobs.length === 0) return null;
  const outcomes = readSwarmRunResult(result);
  if (outcomes.length !== record.jobs.length) return null;
  return {
    total: outcomes.length,
    done: outcomes.filter((outcome) => outcome.outcome === "done").length,
    failed: outcomes.filter((outcome) => outcome.outcome === "failed").length,
    blocked: outcomes.filter((outcome) => outcome.outcome === "blocked").length,
  };
}

export type SwarmIntegrationStatus = "merged" | "conflict" | "blocked" | "unchanged";

export interface SwarmIntegrationView {
  readonly status: SwarmIntegrationStatus;
  readonly branch: string | null;
  readonly commit: string | null;
  readonly paths: ReadonlyArray<string>;
  readonly reason: string | null;
}

const nullableString = (value: unknown): string | null | undefined => {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
};

const safeIntegrationPath = (path: string): boolean => {
  if (path === "" || /[\u0000-\u001f\u007f]/.test(path)) return false;
  if (path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:/.test(path)) return false;
  return !path
    .replaceAll("\\", "/")
    .split("/")
    .some((segment) => segment === "..");
};

export function readSwarmRunIntegration(result: unknown): SwarmIntegrationView | null {
  const record = recordOf(result);
  if (record === null) return null;
  const integration = recordOf(record.integration);
  if (integration === null) return null;
  const status = integration.status;
  if (
    status !== "merged" &&
    status !== "conflict" &&
    status !== "blocked" &&
    status !== "unchanged"
  ) {
    return null;
  }
  const branch = nullableString(integration.branch);
  const commit = nullableString(integration.commit);
  const reason = nullableString(integration.reason);
  if (branch === undefined || commit === undefined || reason === undefined) return null;
  if (!Array.isArray(integration.paths)) return null;
  const paths = integration.paths.filter(
    (path): path is string => typeof path === "string" && safeIntegrationPath(path),
  );
  if (paths.length !== integration.paths.length || new Set(paths).size !== paths.length) {
    return null;
  }
  return {
    status,
    branch,
    commit,
    paths,
    reason,
  };
}

export function masterSwarmDisplayTitle(title: string, botName: string): string {
  const prefix = `Master swarm for ${botName}: `;
  if (!title.startsWith(prefix)) return title;
  const request = title.slice(prefix.length).trim();
  return request === "" ? title : request;
}

const selectedRunKey = (environmentId: string, botId: string) =>
  `t3code:bots:swarm-run:${environmentId}:${botId}`;

/** The run the owner last opened for this bot on this environment; null when none or unreadable. */
export function readSelectedSwarmRunId(environmentId: string, botId: string): string | null {
  try {
    return sessionStorage.getItem(selectedRunKey(environmentId, botId));
  } catch {
    return null;
  }
}

/** Null clears: backing out of a run must not resurrect it on the next visit. */
export function rememberSelectedSwarmRunId(
  environmentId: string,
  botId: string,
  runId: string | null,
) {
  try {
    const key = selectedRunKey(environmentId, botId);
    if (runId === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, runId);
  } catch {}
}

const seenPlanKey = (runId: string) => `t3code:bots:swarm-plan:${runId}`;

/**
 * Keeps the plan an approval laid out. The run itself stores a long plan cut short, so once the
 * question closes this is the only whole copy of who was meant to do what.
 */
export function rememberSwarmPlan(runId: string, data: unknown) {
  try {
    const key = seenPlanKey(runId);
    if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, JSON.stringify(data));
  } catch {}
}

export function readRememberedSwarmPlan(runId: string): SwarmPlanDataView | null {
  try {
    const stored = sessionStorage.getItem(seenPlanKey(runId));
    return stored === null ? null : readSwarmPlanData(JSON.parse(stored));
  } catch {
    return null;
  }
}

const recordedRunsKey = (environmentId: string, botId: string) =>
  `t3code:bots:swarm-runs:${environmentId}:${botId}`;

// A bot's swarm history is short-lived orchestration, not an archive: the newest handful proves
// scope for what the list can still show, and the rest has ended or fallen out of the window.
const RECORDED_RUN_LIMIT = 50;

/**
 * Run ids proven to be this bot's: started from this client, or verified from an approval
 * question's data while it was open. Local, because a run survives the session it started in;
 * capped, because the live list only ever holds the newest runs.
 */
export function readRecordedSwarmRunIds(environmentId: string, botId: string): ReadonlySet<string> {
  try {
    const raw = localStorage.getItem(recordedRunsKey(environmentId, botId));
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
  } catch {
    return new Set();
  }
}

export function recordSwarmRunId(environmentId: string, botId: string, runId: string) {
  try {
    const existing = new Set(readRecordedSwarmRunIds(environmentId, botId));
    existing.delete(runId);
    const next = [runId, ...existing].slice(0, RECORDED_RUN_LIMIT);
    localStorage.setItem(recordedRunsKey(environmentId, botId), JSON.stringify(next));
  } catch {}
}

const surfaceKey = (environmentId: string, botId: string) =>
  `t3code:bots:surface:${environmentId}:${botId}`;

export type BotDetailSurface = "chat" | "swarm";

/** The surface the owner last read for this bot; null for no explicit choice yet. */
export function readBotDetailSurface(
  environmentId: string,
  botId: string,
): BotDetailSurface | null {
  try {
    const value = sessionStorage.getItem(surfaceKey(environmentId, botId));
    return value === "chat" || value === "swarm" ? value : null;
  } catch {
    return null;
  }
}

export function rememberBotDetailSurface(
  environmentId: string,
  botId: string,
  surface: BotDetailSurface,
) {
  try {
    sessionStorage.setItem(surfaceKey(environmentId, botId), surface);
  } catch {}
}

/** A fresh key per send gesture: a retry of the same draft reuses it, a sent draft never does. */
export function newSwarmIdempotencyKey(): string {
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `swarm-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
