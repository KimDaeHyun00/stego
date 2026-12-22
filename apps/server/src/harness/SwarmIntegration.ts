// @effect-diagnostics nodeBuiltinImport:off - Swarm integration is a machine-local Git boundary using isolated indexes and exact process arguments.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@stego-dev/shared/HostProcess";

export interface SwarmIntegrationJobInput {
  readonly id: string;
  readonly cwd: string;
  readonly paths: ReadonlyArray<string>;
}

export interface SwarmIntegrationInput {
  readonly runId: string;
  readonly projectRoot: string;
  readonly reviewedCandidate?: string;
  readonly baseRef: string;
  readonly jobs: ReadonlyArray<SwarmIntegrationJobInput>;
}

export interface SwarmIntegrationResult {
  readonly status: "merged" | "conflict" | "blocked" | "unchanged";
  readonly branch: string | null;
  readonly commit: string | null;
  readonly paths: ReadonlyArray<string>;
  readonly reason: string | null;
}

interface ValidatedJob {
  readonly id: string;
  readonly cwd: string;
  readonly paths: ReadonlyArray<string>;
}

interface CanonicalPath {
  readonly path: string;
  readonly key: string;
}

interface Checkout {
  readonly root: CanonicalPath;
  readonly gitDir: CanonicalPath;
  readonly commonDir: CanonicalPath;
}

interface WorkerCheckout extends Checkout {
  readonly job: ValidatedJob;
}

interface WorkerChanges {
  readonly checkout: WorkerCheckout;
  readonly paths: ReadonlyArray<string>;
}

interface GitContext {
  readonly argsPrefix: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
}

interface GitOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

type FailureStatus = "blocked" | "conflict";

class IntegrationFailure {
  readonly status: FailureStatus;
  readonly paths: ReadonlyArray<string>;
  readonly message: string;

  constructor(status: FailureStatus, paths: ReadonlyArray<string>, message: string) {
    this.status = status;
    this.paths = paths;
    this.message = message;
  }
}

const GIT_TIMEOUT_MS = 120_000;
const GIT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const hostPlatform = HostProcess.Platform.defaultValue();

const fail = (status: FailureStatus, paths: ReadonlyArray<string>, reason: string): never => {
  throw new IntegrationFailure(status, paths, reason);
};

const blocked = (reason: string, paths: ReadonlyArray<string> = []): never =>
  fail("blocked", paths, reason);

const conflicted = (reason: string, paths: ReadonlyArray<string>): never =>
  fail("conflict", paths, reason);

const sha256 = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

const uniqueSorted = (paths: Iterable<string>) => [...new Set(paths)].sort();

const foldGitPath = (path: string) => path.normalize("NFC").toLowerCase();

const foldHostPath = (path: string) => (hostPlatform === "win32" ? path.toLowerCase() : path);

const concise = (value: string) => {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length <= 300 ? compact : `${compact.slice(0, 297)}...`;
};

const oneLine = (stdout: string) => stdout.replace(/\r?\n$/, "");

const nonBlank = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

const hasControl = (value: string) => /[\u0000-\u001f\u007f]/.test(value);

const normalizeOwnedPath = (where: string, value: string): string => {
  if (!nonBlank(value) || value !== value.trim()) {
    blocked(`${where} has an empty ownership path or one with leading or trailing whitespace.`);
  }
  if (value.includes("\0")) {
    blocked(`${where} has an ownership path containing a NUL character.`);
  }
  if (value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value)) {
    blocked(`${where}'s ownership path "${value}" escapes the project root.`);
  }

  const segments: Array<string> = [];
  for (const segment of value.replaceAll("\\", "/").split("/")) {
    if (segment === "..") {
      blocked(`${where}'s ownership path "${value}" escapes the project root.`);
    }
    if (segment === "" || segment === ".") continue;
    segments.push(segment);
  }
  if (segments.length === 0) {
    blocked(`${where}'s ownership path "${value}" does not name a file or directory.`);
  }
  return segments.join("/");
};

const gitPathConflict = (left: string, right: string) => {
  const a = foldGitPath(left);
  const b = foldGitPath(right);
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
};

const ownsPath = (ownedPaths: ReadonlyArray<string>, path: string) =>
  ownedPaths.some((owned) => path === owned || path.startsWith(`${owned}/`));

const ownedByAnyJob = (jobs: ReadonlyArray<ValidatedJob>, path: string) =>
  jobs.some((job) => ownsPath(job.paths, path));

const validChangedPath = (path: string) =>
  path !== "" &&
  !path.startsWith("/") &&
  !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");

const parseNameStatusZ = (output: string, what: string) => {
  const fields = output.split("\0");
  if (fields.at(-1) === "") fields.pop();
  const paths: Array<string> = [];
  for (let index = 0; index < fields.length;) {
    const status = fields[index++]!;
    const path = fields[index++];
    if (status === "" || path === undefined) {
      blocked(`git returned malformed ${what} output.`);
    } else {
      if (!validChangedPath(path)) {
        blocked(`git returned an unsafe path in ${what} output.`, [path]);
      }
      paths.push(path);
    }
  }
  return paths;
};

const parsePathListZ = (output: string, what: string) => {
  const fields = output.split("\0");
  if (fields.at(-1) === "") fields.pop();
  const paths: Array<string> = [];
  for (const path of fields) {
    if (!validChangedPath(path)) {
      blocked(`git returned an unsafe path in ${what} output.`, [path]);
    }
    paths.push(path);
  }
  return paths;
};

const parseUnmergedZ = (output: string) => {
  const fields = output.split("\0");
  if (fields.at(-1) === "") fields.pop();
  const paths: Array<string> = [];
  for (const record of fields) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    if (tab === -1 || !validChangedPath(record.slice(tab + 1))) {
      blocked("git returned malformed unresolved-conflict output.");
    }
    paths.push(record.slice(tab + 1));
  }
  return uniqueSorted(paths);
};

const pathContains = (parent: string, child: string) => {
  const relative = NodePath.relative(parent, child);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
};

const pathStrictlyContains = (parent: string, child: string) =>
  parent !== child && pathContains(parent, child);

const canonicalExisting = (target: string): CanonicalPath => {
  const real = NodeFS.realpathSync.native(NodePath.resolve(target));
  return { path: real, key: foldHostPath(real) };
};

const canonicalPossiblyMissing = (target: string): CanonicalPath => {
  const resolved = NodePath.resolve(target);
  try {
    return canonicalExisting(resolved);
  } catch {
    return { path: resolved, key: foldHostPath(resolved) };
  }
};

const validateInput = (input: SwarmIntegrationInput) => {
  if (typeof input !== "object" || input === null) {
    blocked("swarm integration input must be an object.");
  }
  if (!nonBlank(input.runId) || input.runId !== input.runId.trim() || hasControl(input.runId)) {
    blocked("swarm integration needs a non-empty runId without control characters.");
  }
  if (
    !nonBlank(input.projectRoot) ||
    input.projectRoot.includes("\0") ||
    !nonBlank(input.baseRef) ||
    input.baseRef !== input.baseRef.trim() ||
    hasControl(input.baseRef)
  ) {
    blocked("swarm integration needs a projectRoot and a baseRef without control characters.");
  }
  if (!Array.isArray(input.jobs)) {
    blocked("swarm integration's jobs must be an array.");
  }

  const jobs: Array<ValidatedJob> = [];
  const ids = new Set<string>();
  for (const [index, given] of input.jobs.entries()) {
    const where = `swarm integration job ${index + 1}`;
    if (typeof given !== "object" || given === null) {
      blocked(`${where} must be an object.`);
    }
    if (!nonBlank(given.id) || given.id !== given.id.trim() || hasControl(given.id)) {
      blocked(`${where} needs a non-empty id without control characters.`);
    }
    if (ids.has(given.id)) {
      blocked(`swarm integration has job id "${given.id}" twice.`);
    }
    ids.add(given.id);
    if (!nonBlank(given.cwd) || given.cwd.includes("\0")) {
      blocked(`${where} needs a non-empty checkout cwd.`);
    }
    if (!Array.isArray(given.paths) || given.paths.length === 0) {
      blocked(`${where} needs at least one owned path.`);
    }
    const paths = given.paths.map((path) => {
      if (!nonBlank(path)) blocked(`${where} has a non-string or empty owned path.`);
      return normalizeOwnedPath(`${where} "${given.id}"`, path);
    });
    const owned = new Set<string>();
    for (const path of paths) {
      const key = foldGitPath(path);
      if (owned.has(key)) blocked(`${where} has owned path "${path}" twice.`);
      owned.add(key);
    }
    jobs.push({ id: given.id, cwd: given.cwd, paths });
  }

  return {
    runId: input.runId,
    projectRoot: input.projectRoot,
    baseRef: input.baseRef,
    jobs,
  };
};

const executeGit = (
  cwd: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
): Promise<GitOutput> =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      "git",
      [...args],
      {
        cwd,
        env,
        encoding: "utf8",
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ exitCode: 0, stdout, stderr });
          return;
        }
        if (typeof error.code === "number") {
          resolve({ exitCode: error.code, stdout, stderr });
          return;
        }
        reject(new Error(`git could not start: ${concise(error.message)}`));
      },
    );
  });

const gitFailure = (operation: string, output: GitOutput) => {
  const detail = concise(output.stderr || output.stdout) || `exit ${output.exitCode}`;
  return new Error(`${operation} failed: ${detail}`);
};

const runGit = async (
  context: GitContext,
  cwd: string,
  operation: string,
  args: ReadonlyArray<string>,
  options: {
    readonly allowExitCodes?: ReadonlyArray<number>;
    readonly env?: NodeJS.ProcessEnv;
  } = {},
): Promise<GitOutput> => {
  const output = await executeGit(cwd, [...context.argsPrefix, ...args], {
    ...context.env,
    ...options.env,
  });
  const allowed = options.allowExitCodes ?? [0];
  if (!allowed.includes(output.exitCode)) throw gitFailure(operation, output);
  return output;
};

const cleanGitEnvironment = () => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(HostProcess.Environment.defaultValue())) {
    if (key.toUpperCase().startsWith("GIT_")) continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
};

const staticGitArgs = (hooksDir: string, configuredHooks: ReadonlyArray<string>) => [
  "-c",
  `core.hooksPath=${hooksDir}`,
  ...configuredHooks.flatMap((name) => ["-c", `hook.${name}.enabled=false`]),
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "core.splitIndex=false",
  "-c",
  "index.version=2",
  "-c",
  "index.skipHash=false",
  "-c",
  "submodule.recurse=false",
  "-c",
  "safe.bareRepository=explicit",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
  "-c",
  "commit.gpgSign=false",
  ...(hostPlatform === "win32" ? ["-c", "core.longpaths=true"] : []),
];

const configuredHookNames = (stdout: string) => {
  const names = new Set<string>();
  for (const record of stdout.split("\0")) {
    if (record === "") continue;
    const end = record.indexOf("\n");
    const key = /^hook\.(.+)\.(command|event|enabled)$/.exec(
      end === -1 ? record : record.slice(0, end),
    );
    if (key === null) {
      throw new IntegrationFailure(
        "blocked",
        [],
        "Could not understand the hooks in Git's configuration.",
      );
    }
    names.add(key[1]!);
  }
  return [...names].sort();
};

const makeGitContext = async (projectRoot: string, hooksDir: string): Promise<GitContext> => {
  const env = cleanGitEnvironment();
  const preliminary = staticGitArgs(hooksDir, []);
  const listed = await executeGit(
    projectRoot,
    [...preliminary, "config", "--null", "--get-regexp", "^hook\\..+\\.(command|event|enabled)$"],
    env,
  );
  if (listed.exitCode === 1 && listed.stdout === "") {
    return { argsPrefix: staticGitArgs(hooksDir, []), env };
  }
  if (listed.exitCode !== 0) throw gitFailure("read git hook configuration", listed);
  const hooks = configuredHookNames(listed.stdout);
  return { argsPrefix: staticGitArgs(hooksDir, hooks), env };
};

const inspectCheckout = async (
  context: GitContext,
  cwd: string,
  label: string,
): Promise<Checkout> => {
  const requested = canonicalExisting(cwd);
  const inside = await runGit(context, requested.path, `inspect ${label}`, [
    "rev-parse",
    "--is-inside-work-tree",
  ]);
  if (inside.stdout.trim() !== "true") {
    blocked(`${label} is not a non-bare Git checkout.`);
  }
  const topOutput = await runGit(context, requested.path, `inspect ${label}`, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
  ]);
  const gitDirOutput = await runGit(context, requested.path, `inspect ${label}`, [
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
  ]);
  const commonOutput = await runGit(context, requested.path, `inspect ${label}`, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const top = canonicalExisting(oneLine(topOutput.stdout));
  if (top.key !== requested.key) {
    blocked(`${label} must be the root of its own checkout, not a subdirectory.`);
  }
  return {
    root: requested,
    gitDir: canonicalExisting(oneLine(gitDirOutput.stdout)),
    commonDir: canonicalExisting(oneLine(commonOutput.stdout)),
  };
};

const diffTreePaths = async (
  context: GitContext,
  projectRoot: string,
  baseCommit: string,
  tree: string,
) => {
  const output = await runGit(context, projectRoot, "compare integration trees", [
    "diff-tree",
    "-r",
    "-z",
    "--no-renames",
    "--name-status",
    baseCommit,
    tree,
  ]);
  return uniqueSorted(parseNameStatusZ(output.stdout, "tree diff"));
};

const readIntegrationCommit = async (context: GitContext, projectRoot: string, ref: string) => {
  const output = await runGit(context, projectRoot, "read integration commit", [
    "show",
    "-s",
    "--format=%H%x00%T%x00%P%x00%B",
    ref,
  ]);
  const fields = output.stdout.split("\0");
  if (fields.length !== 4) return undefined;
  const [commit, tree, parents, message] = fields;
  if (
    commit === undefined ||
    tree === undefined ||
    parents === undefined ||
    message === undefined
  ) {
    return undefined;
  }
  return { commit, tree, parents, message };
};

const normalizeCommitMessage = (message: string) =>
  message.replaceAll("\r\n", "\n").replace(/\n+$/, "");

const notReplayReason = (branch: string) =>
  `integration branch "${branch}" already exists and is not a replay of this run; refusing to overwrite it.`;

const existingIntegration = async (input: {
  readonly context: GitContext;
  readonly projectRoot: string;
  readonly baseCommit: string;
  readonly branch: string;
  readonly ref: string;
  readonly expectedMessage: string;
  readonly jobs: ReadonlyArray<ValidatedJob>;
  readonly oidPattern: RegExp;
}): Promise<{
  readonly commit: string;
  readonly tree: string;
  readonly paths: ReadonlyArray<string>;
} | null> => {
  const exists = await runGit(
    input.context,
    input.projectRoot,
    "check integration branch",
    ["show-ref", "--verify", "--quiet", input.ref],
    { allowExitCodes: [0, 1] },
  );
  if (exists.exitCode === 1) return null;

  const invalid = (): never => blocked(notReplayReason(input.branch));
  const commit = await readIntegrationCommit(input.context, input.projectRoot, input.ref);
  if (
    commit === undefined ||
    !input.oidPattern.test(commit.commit) ||
    !input.oidPattern.test(commit.tree) ||
    commit.parents !== input.baseCommit ||
    normalizeCommitMessage(commit.message) !== input.expectedMessage
  ) {
    invalid();
  } else {
    const paths = await diffTreePaths(
      input.context,
      input.projectRoot,
      input.baseCommit,
      commit.tree,
    );
    if (paths.length === 0 || paths.some((path) => !ownedByAnyJob(input.jobs, path))) {
      invalid();
    }
    return { commit: commit.commit, tree: commit.tree, paths };
  }
  return invalid();
};

const unmergedPaths = async (
  context: GitContext,
  checkout: WorkerCheckout,
): Promise<ReadonlyArray<string>> => {
  const output = await runGit(context, checkout.root.path, "inspect unresolved worker conflicts", [
    "ls-files",
    "-u",
    "-z",
  ]);
  return parseUnmergedZ(output.stdout);
};

const unfinishedGitOperation = (checkout: WorkerCheckout) => {
  const stateFiles = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD"];
  const stateDirectories = ["rebase-merge", "rebase-apply"];
  return [...stateFiles, ...stateDirectories].find((name) =>
    NodeFS.existsSync(NodePath.join(checkout.gitDir.path, name)),
  );
};

const workerChanges = async (
  context: GitContext,
  checkout: WorkerCheckout,
  baseCommit: string,
): Promise<WorkerChanges> => {
  const unresolved = await unmergedPaths(context, checkout);
  if (unresolved.length > 0) {
    conflicted(`worker "${checkout.job.id}" has unresolved merge conflicts.`, unresolved);
  }
  const operation = unfinishedGitOperation(checkout);
  if (operation !== undefined) {
    conflicted(`worker "${checkout.job.id}" has an unfinished Git operation (${operation}).`, []);
  }

  const diff = await runGit(context, checkout.root.path, "read worker tracked changes", [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--name-status",
    "-z",
    baseCommit,
    "--",
  ]);
  const untracked = await runGit(context, checkout.root.path, "read worker untracked changes", [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  const paths = uniqueSorted([
    ...parseNameStatusZ(diff.stdout, "worker diff"),
    ...parsePathListZ(untracked.stdout, "untracked file list"),
  ]);
  const outside = paths.filter((path) => !ownsPath(checkout.job.paths, path));
  if (outside.length > 0) {
    blocked(
      `worker "${checkout.job.id}" changed paths outside its ownership: ${outside.slice(0, 3).join(", ")}.`,
      outside,
    );
  }
  const symlinkEscape = firstSymlinkEscape(checkout.root, paths);
  if (symlinkEscape !== null) {
    blocked(
      `worker "${checkout.job.id}" path "${symlinkEscape}" resolves through a symlink outside its checkout.`,
      [symlinkEscape],
    );
  }
  return { checkout, paths };
};

const firstSymlinkEscape = (root: CanonicalPath, paths: ReadonlyArray<string>): string | null => {
  for (const path of paths) {
    const segments = path.split("/");
    let current = root.path;
    for (const [index, segment] of segments.entries()) {
      current = NodePath.join(current, segment);
      const stat = NodeFS.lstatSync(current, { throwIfNoEntry: false });
      if (stat === undefined) break;
      if (stat.isDirectory()) continue;
      // A directory replaced by a file no longer has any children to inspect.
      if (!stat.isSymbolicLink()) break;
      if (index < segments.length - 1) return path;
      try {
        const target = NodeFS.readlinkSync(current);
        const resolved = canonicalPossiblyMissing(
          NodePath.resolve(NodePath.dirname(current), target),
        );
        if (!pathContains(root.key, resolved.key)) return path;
      } catch {
        return path;
      }
    }
  }
  return null;
};

const overlappingWorkerPaths = (workers: ReadonlyArray<WorkerChanges>) => {
  const overlapping = new Set<string>();
  const examples: Array<string> = [];
  for (const [leftIndex, left] of workers.entries()) {
    for (const right of workers.slice(leftIndex + 1)) {
      for (const leftPath of left.paths) {
        for (const rightPath of right.paths) {
          if (!gitPathConflict(leftPath, rightPath)) continue;
          overlapping.add(leftPath);
          overlapping.add(rightPath);
          if (examples.length < 3) {
            examples.push(
              `"${left.checkout.job.id}" changed "${leftPath}" and "${right.checkout.job.id}" changed "${rightPath}"`,
            );
          }
        }
      }
    }
  }
  return { paths: uniqueSorted(overlapping), examples };
};

const writePathspecFile = async (
  directory: string,
  index: number,
  paths: ReadonlyArray<string>,
) => {
  const file = NodePath.join(directory, `worker-${index}.pathspec`);
  const nul = Buffer.from([0]);
  await NodeFSP.writeFile(
    file,
    Buffer.concat(paths.map((path) => Buffer.concat([Buffer.from(path, "utf8"), nul]))),
  );
  return file;
};

const resultFromFailure = (cause: unknown): SwarmIntegrationResult => {
  if (cause instanceof IntegrationFailure) {
    return {
      status: cause.status,
      branch: null,
      commit: null,
      paths: cause.paths,
      reason: cause.message,
    };
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return {
    status: "blocked",
    branch: null,
    commit: null,
    paths: [],
    reason: concise(message) || "swarm integration failed",
  };
};

export interface ReviewCandidate {
  readonly status: "candidate";
  readonly fingerprint: string;
  readonly patch: string;
}

export const previewSwarm = (input: SwarmIntegrationInput) => prepareIntegration(input, true);

export async function integrateSwarm(
  input: SwarmIntegrationInput,
): Promise<SwarmIntegrationResult> {
  const result = await prepareIntegration(input, false);
  if (result.status === "candidate") throw new Error("Unexpected uncommitted review candidate");
  return result;
}

async function prepareIntegration(
  input: SwarmIntegrationInput,
  preview: boolean,
): Promise<SwarmIntegrationResult | ReviewCandidate> {
  let temporary: string | undefined;
  try {
    const validated = validateInput(input);
    temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "stego-swarm-integration-"));
    const hooksDir = NodePath.join(temporary, "empty-hooks");
    await NodeFSP.mkdir(hooksDir);
    const context = await makeGitContext(validated.projectRoot, hooksDir);

    const project = await inspectCheckout(context, validated.projectRoot, "the project checkout");
    const baseOutput = await runGit(
      context,
      project.root.path,
      "resolve the approved base",
      ["rev-parse", "--verify", "--end-of-options", `${validated.baseRef}^{commit}`],
      { allowExitCodes: [0, 1, 128, 129] },
    );
    const baseCommit = oneLine(baseOutput.stdout);
    const oidPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
    if (baseOutput.exitCode !== 0 || !oidPattern.test(baseCommit)) {
      blocked(`invalid base ref "${validated.baseRef}" for swarm integration.`);
    }
    const baseTreeOutput = await runGit(
      context,
      project.root.path,
      "resolve the approved base tree",
      ["rev-parse", "--verify", "--end-of-options", `${baseCommit}^{tree}`],
    );
    const baseTree = oneLine(baseTreeOutput.stdout);
    if (!oidPattern.test(baseTree)) {
      blocked(`invalid base ref "${validated.baseRef}" for swarm integration.`);
    }

    const runHash = sha256(`stego-swarm-integration\0${validated.runId}`);
    const branch = `stego/swarm-integration/${runHash}`;
    const ref = `refs/heads/${branch}`;
    const canonicalJobs = validated.jobs
      .map((job) => ({ id: job.id, paths: [...job.paths].sort() }))
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    const fingerprint = sha256(
      ["stego-swarm-integration", validated.runId, baseCommit, JSON.stringify(canonicalJobs)].join(
        "\0",
      ),
    );
    const expectedMessage = [
      `stego: integrate swarm ${fingerprint.slice(0, 16)}`,
      "",
      `Stego-Swarm-Run: ${runHash}`,
      `Stego-Swarm-Integration: ${fingerprint}`,
    ].join("\n");
    const existing = await existingIntegration({
      context,
      projectRoot: project.root.path,
      baseCommit,
      branch,
      ref,
      expectedMessage,
      jobs: validated.jobs,
      oidPattern,
    });

    const worktreesRootKey = foldHostPath(NodePath.join(project.commonDir.path, "worktrees"));
    const workers: Array<WorkerCheckout> = [];
    for (const job of validated.jobs) {
      const checkout = await inspectCheckout(context, job.cwd, `worker "${job.id}" checkout`);
      if (checkout.commonDir.key !== project.commonDir.key) {
        blocked(`worker "${job.id}" does not belong to the project's common Git repository.`);
      }
      workers.push({ ...checkout, job });
    }

    for (const worker of workers) {
      if (worker.root.key === project.root.key) {
        blocked(
          `worker "${worker.job.id}" uses the project checkout instead of an isolated checkout.`,
        );
      }
      if (
        pathContains(project.root.key, worker.root.key) ||
        pathContains(worker.root.key, project.root.key)
      ) {
        blocked(`worker "${worker.job.id}" is nested inside the project checkout or contains it.`);
      }
      if (!pathStrictlyContains(worktreesRootKey, worker.gitDir.key)) {
        blocked(`worker "${worker.job.id}" is not an isolated linked worktree of the project.`);
      }
    }
    for (const [leftIndex, left] of workers.entries()) {
      for (const right of workers.slice(leftIndex + 1)) {
        if (
          left.root.key === right.root.key ||
          pathContains(left.root.key, right.root.key) ||
          pathContains(right.root.key, left.root.key)
        ) {
          blocked(
            `workers "${left.job.id}" and "${right.job.id}" do not use distinct isolated checkouts.`,
          );
        }
      }
    }

    for (const worker of workers) {
      const ancestry = await runGit(
        context,
        worker.root.path,
        "verify the worker descends from the approved base",
        ["merge-base", "--is-ancestor", baseCommit, "HEAD"],
        { allowExitCodes: [0, 1] },
      );
      if (ancestry.exitCode !== 0) {
        blocked(
          `worker "${worker.job.id}" does not descend from the approved base "${validated.baseRef}".`,
        );
      }
    }

    const changes: Array<WorkerChanges> = [];
    for (const worker of workers) {
      changes.push(await workerChanges(context, worker, baseCommit));
    }
    const overlap = overlappingWorkerPaths(changes);
    if (overlap.paths.length > 0) {
      conflicted(`overlapping worker edits: ${overlap.examples.join("; ")}.`, overlap.paths);
    }

    const unchangedCandidateId = "unchanged:" + baseCommit;
    const allPaths = uniqueSorted(changes.flatMap((worker) => worker.paths));
    if (allPaths.length === 0) {
      if (existing !== null) blocked(notReplayReason(branch));
      if (preview) {
        return { status: "candidate", fingerprint: unchangedCandidateId, patch: "" };
      }
      if (input.reviewedCandidate !== undefined && input.reviewedCandidate !== unchangedCandidateId)
        blocked("Reviewed changes disappeared before integration.");
      return { status: "unchanged", branch: null, commit: null, paths: [], reason: null };
    }

    const integrationIndex = NodePath.join(temporary, "integration.index");
    await runGit(
      context,
      project.root.path,
      "initialize the isolated integration index",
      ["read-tree", baseCommit],
      { env: { GIT_INDEX_FILE: integrationIndex } },
    );
    for (const [index, worker] of changes.entries()) {
      if (worker.paths.length === 0) continue;
      const pathspecFile = await writePathspecFile(temporary, index, worker.paths);
      await runGit(
        context,
        worker.checkout.root.path,
        "stage worker changes in the isolated integration index",
        [
          "--literal-pathspecs",
          "add",
          "-A",
          `--pathspec-from-file=${pathspecFile}`,
          "--pathspec-file-nul",
        ],
        { env: { GIT_INDEX_FILE: integrationIndex } },
      );
    }

    const treeOutput = await runGit(
      context,
      project.root.path,
      "write the integrated tree",
      ["write-tree"],
      { env: { GIT_INDEX_FILE: integrationIndex } },
    );
    const tree = oneLine(treeOutput.stdout);
    if (!oidPattern.test(tree)) {
      blocked("git wrote an invalid integrated tree.");
    }
    const candidateId = baseCommit + ":" + tree;
    if (tree === baseTree) {
      if (existing !== null) blocked(notReplayReason(branch));
      if (preview) {
        return { status: "candidate", fingerprint: unchangedCandidateId, patch: "" };
      }
      if (
        input.reviewedCandidate !== undefined &&
        input.reviewedCandidate !== unchangedCandidateId
      ) {
        blocked(
          "Changes or base commit differ from the reviewed candidate. Review again before integrating.",
        );
      }
      return { status: "unchanged", branch: null, commit: null, paths: [], reason: null };
    }
    if (input.reviewedCandidate !== undefined && input.reviewedCandidate !== candidateId) {
      blocked(
        "Changes or base commit differ from the reviewed candidate. Review again before integrating.",
      );
    }
    if (preview) {
      const { stdout: patch } = await runGit(
        context,
        project.root.path,
        "inspect the staged swarm patch",
        [
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "--no-renames",
          baseCommit,
          tree,
          "--",
        ],
      );
      if (
        !patch.trim() ||
        patch.length > 64000 ||
        patch.includes("\uFFFD") ||
        /^Binary files /m.test(patch)
      ) {
        blocked(
          "The complete patch cannot be reviewed as text. Split the work or review it manually.",
        );
      }
      return { status: "candidate", fingerprint: candidateId, patch };
    }
    if (existing !== null) {
      if (existing.tree !== tree) blocked(notReplayReason(branch));
      return {
        status: "merged",
        branch,
        commit: existing.commit,
        paths: existing.paths,
        reason: null,
      };
    }

    const commitIdentity = {
      GIT_AUTHOR_NAME: "Stego Swarm",
      GIT_AUTHOR_EMAIL: "stego-swarm@localhost",
      GIT_COMMITTER_NAME: "Stego Swarm",
      GIT_COMMITTER_EMAIL: "stego-swarm@localhost",
    };
    const commitOutput = await runGit(
      context,
      project.root.path,
      "create the integration commit",
      ["commit-tree", tree, "-p", baseCommit, "-m", expectedMessage],
      { env: commitIdentity },
    );
    const commit = oneLine(commitOutput.stdout);
    if (!oidPattern.test(commit)) {
      blocked("git created an invalid integration commit.");
    }

    const zeroOid = "0".repeat(baseCommit.length);
    const updated = await runGit(
      context,
      project.root.path,
      "create the integration branch",
      ["update-ref", ref, commit, zeroOid],
      { allowExitCodes: [0, 1, 128] },
    );
    if (updated.exitCode !== 0) {
      const replay = await existingIntegration({
        context,
        projectRoot: project.root.path,
        baseCommit,
        branch,
        ref,
        expectedMessage,
        jobs: validated.jobs,
        oidPattern,
      });
      if (replay !== null) {
        if (replay.tree !== tree) return blocked(notReplayReason(branch));
        return {
          status: "merged",
          branch,
          commit: replay.commit,
          paths: replay.paths,
          reason: null,
        };
      }
      return blocked(
        `could not create integration branch "${branch}" without overwriting another ref: ${concise(updated.stderr || updated.stdout)}.`,
      );
    }

    return {
      status: "merged",
      branch,
      commit,
      paths: allPaths,
      reason: null,
    };
  } catch (cause) {
    return resultFromFailure(cause);
  } finally {
    if (temporary !== undefined) {
      await NodeFSP.rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
