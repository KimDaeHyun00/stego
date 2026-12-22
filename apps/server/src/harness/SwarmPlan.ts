const MAX_SWARM_PLAN_JOBS = 10;

export interface SwarmJobPlan {
  readonly id: string;
  readonly instruction: string;
  readonly paths: ReadonlyArray<string>;
  readonly acceptanceCriteria: ReadonlyArray<string>;
  readonly dependsOn?: ReadonlyArray<string>;
  readonly route?: string;
}

export interface SwarmPlanInput {
  readonly jobs: ReadonlyArray<SwarmJobPlan>;
  readonly concurrency: number;
}

export interface SwarmJob {
  readonly id: string;
  readonly instruction: string;
  readonly paths: ReadonlyArray<string>;
  readonly acceptanceCriteria: ReadonlyArray<string>;
  readonly dependsOn: ReadonlyArray<string>;
  readonly route?: string;
}

export interface SwarmPlan {
  readonly concurrency: number;
  readonly jobs: ReadonlyArray<SwarmJob>;
  readonly waves: ReadonlyArray<ReadonlyArray<SwarmJob>>;
}

export type SwarmJobStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
export type SwarmJobStatuses = Readonly<Record<string, SwarmJobStatus>>;
export type SwarmApprovalGate = "not-required" | "pending" | "approved" | "rejected";

export interface SwarmExecutionGates {
  readonly cancelled?: boolean;
  readonly budgetExhausted?: boolean;
  readonly approval?: SwarmApprovalGate;
}

export type SwarmGateBlock =
  | "cancelled"
  | "budget-exhausted"
  | "approval-pending"
  | "approval-rejected";

export interface SwarmBlockedJob {
  readonly id: string;
  readonly dependency: string;
  readonly reason: "dependency-failed" | "dependency-cancelled";
}

export interface SwarmReadyWave {
  readonly jobs: ReadonlyArray<SwarmJob>;
  readonly running: ReadonlyArray<SwarmJob>;
  readonly blocked: ReadonlyArray<SwarmBlockedJob>;
  readonly gateBlocks: ReadonlyArray<SwarmGateBlock>;
  readonly concurrency: number;
  readonly runningCount: number;
  readonly availableSlots: number;
}

const PLAN_OPTIONS = ["jobs", "concurrency"];
const JOB_OPTIONS = ["id", "instruction", "paths", "acceptanceCriteria", "dependsOn", "route"];
const JOB_STATUSES = new Set<SwarmJobStatus>([
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
const APPROVAL_GATES = new Set<SwarmApprovalGate>([
  "not-required",
  "pending",
  "approved",
  "rejected",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonBlank = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

const checkOptions = (what: string, value: object, allowed: ReadonlyArray<string>) => {
  const allowedKeys = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`${what} does not take \`${key}\`.`);
    }
  }
};

const nonBlankArray = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.length > 0 && value.every((entry) => nonBlank(entry));

const normalizeOwnedPath = (where: string, value: string): string => {
  if (value !== value.trim()) {
    throw new Error(`${where} has a path with leading or trailing whitespace.`);
  }
  if (value.includes("\0")) {
    throw new Error(`${where} has a path containing a NUL character.`);
  }
  if (value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value)) {
    throw new Error(`${where}'s path "${value}" escapes the project root.`);
  }

  const segments: Array<string> = [];
  for (const segment of value.replaceAll("\\", "/").split("/")) {
    if (segment === "..") {
      throw new Error(`${where}'s path "${value}" escapes the project root.`);
    }
    if (segment === "" || segment === ".") continue;
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw new Error(
      `${where}'s path "${value}" does not name a file or directory inside the project.`,
    );
  }
  return segments.join("/");
};

const canonicalPath = (path: string) => path.toLowerCase();

const pathsConflict = (left: string, right: string) => {
  const a = canonicalPath(left);
  const b = canonicalPath(right);
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
};

const jobsConflict = (left: SwarmJob, right: SwarmJob) =>
  left.paths.some((leftPath) =>
    right.paths.some((rightPath) => pathsConflict(leftPath, rightPath)),
  );

const buildWaves = (jobs: ReadonlyArray<SwarmJob>, concurrency: number) => {
  const remaining = new Set(jobs.map((job) => job.id));
  const completed = new Set<string>();
  const waves: Array<Array<SwarmJob>> = [];

  while (remaining.size > 0) {
    const eligible = jobs.filter(
      (job) =>
        remaining.has(job.id) && job.dependsOn.every((dependency) => completed.has(dependency)),
    );
    if (eligible.length === 0) {
      throw new Error("swarm plan's dependencies form a cycle.");
    }

    const wave: Array<SwarmJob> = [];
    for (const job of eligible) {
      if (wave.length === concurrency) break;
      if (wave.some((selected) => jobsConflict(selected, job))) continue;
      wave.push(job);
    }

    for (const job of wave) {
      remaining.delete(job.id);
      completed.add(job.id);
    }
    waves.push(wave);
  }
  return waves;
};

/**
 * Validates a planner-produced swarm and lays out deterministic dependency waves. Input order is
 * the priority order; a conflicting lower-priority job waits for a later wave even when a slot is
 * open. Paths are portable workspace-relative ownership prefixes, compared case-insensitively so a
 * plan cannot split case-alike Windows paths or a directory and its descendant across concurrent jobs.
 */
export const buildSwarmPlan = (input: SwarmPlanInput): SwarmPlan => {
  const what = "swarm plan";
  if (!isRecord(input)) {
    throw new Error(`${what} must be an object with \`jobs\` and \`concurrency\`.`);
  }
  checkOptions(what, input, PLAN_OPTIONS);
  if (!Array.isArray(input.jobs) || input.jobs.length === 0) {
    throw new Error(`${what} needs at least one job.`);
  }
  if (input.jobs.length > MAX_SWARM_PLAN_JOBS) {
    throw new Error(
      `${what} has ${input.jobs.length} jobs; at most ${MAX_SWARM_PLAN_JOBS} are allowed.`,
    );
  }
  if (!Number.isInteger(input.concurrency) || input.concurrency < 1) {
    throw new Error(`${what}'s \`concurrency\` must be a positive integer.`);
  }

  const jobs = input.jobs.map((given, index): SwarmJob => {
    const where = `${what}'s job ${index + 1}`;
    if (!isRecord(given)) throw new Error(`${where} must be an object.`);
    checkOptions(where, given, JOB_OPTIONS);
    if (!nonBlank(given.id)) throw new Error(`${where} needs a non-empty \`id\`.`);
    if (!nonBlank(given.instruction)) {
      throw new Error(`${where} needs a non-empty \`instruction\`.`);
    }
    if (!nonBlankArray(given.paths)) {
      throw new Error(`${where} needs at least one assigned path in \`paths\`.`);
    }
    if (!nonBlankArray(given.acceptanceCriteria)) {
      throw new Error(`${where} needs at least one entry in \`acceptanceCriteria\`.`);
    }
    if (
      given.dependsOn !== undefined &&
      (!Array.isArray(given.dependsOn) ||
        !given.dependsOn.every((dependency) => nonBlank(dependency)))
    ) {
      throw new Error(`${where}'s \`dependsOn\` must be a list of job ids.`);
    }
    if (given.route !== undefined && !nonBlank(given.route)) {
      throw new Error(`${where}'s \`route\` must be a non-empty string when set.`);
    }

    const paths = given.paths.map((path) => normalizeOwnedPath(where, path));
    const owned = new Set<string>();
    for (const path of paths) {
      const key = canonicalPath(path);
      if (owned.has(key)) {
        throw new Error(`${where} has assigned path "${path}" twice.`);
      }
      owned.add(key);
    }

    const dependsOn = Array.from(given.dependsOn ?? []);
    const dependencies = new Set<string>();
    for (const dependency of dependsOn) {
      if (dependencies.has(dependency)) {
        throw new Error(`${where} depends on "${dependency}" twice.`);
      }
      dependencies.add(dependency);
    }

    return {
      id: given.id,
      instruction: given.instruction,
      paths,
      acceptanceCriteria: Array.from(given.acceptanceCriteria),
      dependsOn,
      ...(given.route === undefined ? {} : { route: given.route.trim() }),
    };
  });

  const ids = new Set<string>();
  for (const job of jobs) {
    if (ids.has(job.id)) throw new Error(`${what} has job id "${job.id}" twice.`);
    ids.add(job.id);
  }
  for (const job of jobs) {
    for (const dependency of job.dependsOn) {
      if (!ids.has(dependency)) {
        throw new Error(`${what}'s job "${job.id}" depends on unknown job "${dependency}".`);
      }
      if (dependency === job.id) {
        throw new Error(`${what}'s job "${job.id}" depends on itself.`);
      }
    }
  }

  return {
    concurrency: input.concurrency,
    jobs,
    waves: buildWaves(jobs, input.concurrency),
  };
};

const statusOf = (statuses: SwarmJobStatuses, id: string) => statuses[id] ?? "pending";

/**
 * Selects the next deterministic dispatch wave from externally owned, durable job statuses. The
 * selector is pure: production code must persist every selected job as `running` in the same
 * durable step that dispatches it. Running and terminal jobs are never selected again, conflicting
 * ownership cannot overlap, and failures block only their dependents.
 */
export const selectReadyWave = (input: {
  readonly plan: SwarmPlan;
  readonly statuses?: SwarmJobStatuses;
  readonly gates?: SwarmExecutionGates;
}): SwarmReadyWave => {
  const { plan } = input;
  const statuses = input.statuses ?? {};
  const gates = input.gates ?? {};
  const byId = new Map(plan.jobs.map((job) => [job.id, job] as const));

  for (const [id, status] of Object.entries(statuses)) {
    if (!byId.has(id)) {
      throw new Error(`swarm status names unknown job "${id}".`);
    }
    if (!JOB_STATUSES.has(status)) {
      throw new Error(`swarm job "${id}" has unknown status "${status}".`);
    }
  }

  const gateBlocks: Array<SwarmGateBlock> = [];
  if (gates.cancelled === true) gateBlocks.push("cancelled");
  if (gates.budgetExhausted === true) gateBlocks.push("budget-exhausted");
  const approval = gates.approval ?? "not-required";
  if (!APPROVAL_GATES.has(approval)) {
    throw new Error(`swarm approval gate "${approval}" is not known.`);
  }
  if (approval === "pending") gateBlocks.push("approval-pending");
  if (approval === "rejected") gateBlocks.push("approval-rejected");

  const running: Array<SwarmJob> = [];
  const blocked: Array<SwarmBlockedJob> = [];
  const eligible: Array<SwarmJob> = [];

  for (const job of plan.jobs) {
    const status = statusOf(statuses, job.id);
    if (status === "running") {
      running.push(job);
      continue;
    }
    if (status !== "pending") continue;

    const blockingDependency = job.dependsOn.find((dependency) => {
      const dependencyStatus = statusOf(statuses, dependency);
      return dependencyStatus === "failed" || dependencyStatus === "cancelled";
    });
    if (blockingDependency !== undefined) {
      blocked.push({
        id: job.id,
        dependency: blockingDependency,
        reason:
          statusOf(statuses, blockingDependency) === "failed"
            ? "dependency-failed"
            : "dependency-cancelled",
      });
      continue;
    }
    if (job.dependsOn.every((dependency) => statusOf(statuses, dependency) === "completed")) {
      eligible.push(job);
    }
  }

  const runningCount = running.length;
  const availableSlots = Math.max(0, plan.concurrency - runningCount);
  const jobs: Array<SwarmJob> = [];
  if (gateBlocks.length === 0) {
    const occupied = [...running];
    for (const job of eligible) {
      if (jobs.length === availableSlots) break;
      if (occupied.some((other) => jobsConflict(other, job))) continue;
      jobs.push(job);
      occupied.push(job);
    }
  }

  return {
    jobs,
    running,
    blocked,
    gateBlocks,
    concurrency: plan.concurrency,
    runningCount,
    availableSlots,
  };
};
