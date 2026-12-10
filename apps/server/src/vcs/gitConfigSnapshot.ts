// @effect-diagnostics nodeBuiltinImport:off -- config validation hashes file bytes in-process to avoid a Git child process.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

export interface GitConfigCommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stdoutTruncated?: boolean;
}

export interface GitConfigEntry {
  readonly key: string;
  readonly value: string;
  /** The origin reported by `--show-origin`; file origins drive cache validation. */
  readonly origin: string;
  /** The record exactly as `git config --list --null` prints it, without its trailing NUL. */
  readonly record: string;
}

export interface GitConfigSnapshot {
  /** Byte-for-byte `git config --list --null` output. */
  readonly listStdout: string;
  readonly entries: ReadonlyArray<GitConfigEntry>;
}

type CachedSnapshot = {
  readonly dependencies: ReadonlyArray<readonly [filePath: string, fingerprint: string]>;
} & (
  | { readonly kind: "snapshot"; readonly snapshot: GitConfigSnapshot }
  | { readonly kind: "disabled" }
);

interface DependencyFingerprint {
  readonly filePath: string;
  readonly fingerprint: string;
  readonly text: string;
}

const CONFIG_SNAPSHOT_CACHE_CAPACITY = 256;
const SHOW_ORIGIN_ARGS = ["config", "--list", "--show-origin", "--null"] as const;
const LIST_ARGS = ["config", "--list", "--null"] as const;

const snapshots = new Map<string, CachedSnapshot>();
const snapshotLocks = new Map<string, Semaphore.Semaphore>();

const hashBytes = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

const normalizeConfigEnvironmentName = (name: string) => name.toUpperCase();

// Git's file set depends on these variables. They are normally fixed for the server's lifetime,
// but tests and embedding hosts can mutate process.env, so they are part of every cache key.
const configEnvironmentFingerprint = () =>
  Object.entries(process.env)
    .filter(([name]) => {
      const normalized = normalizeConfigEnvironmentName(name);
      return (
        normalized.startsWith("GIT_") ||
        normalized === "HOME" ||
        normalized === "HOMEDRIVE" ||
        normalized === "HOMEPATH" ||
        normalized === "USERPROFILE" ||
        normalized === "XDG_CONFIG_HOME"
      );
    })
    .toSorted(([left], [right]) =>
      normalizeConfigEnvironmentName(left).localeCompare(normalizeConfigEnvironmentName(right)),
    )
    .map(([name, value]) => `${normalizeConfigEnvironmentName(name)}=${value ?? ""}`)
    .join("\0");

const snapshotLock = (key: string) => {
  let lock = snapshotLocks.get(key);
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1);
    snapshotLocks.set(key, lock);
    if (snapshotLocks.size > CONFIG_SNAPSHOT_CACHE_CAPACITY * 2) {
      const oldest = snapshotLocks.keys().next().value;
      if (oldest !== undefined) snapshotLocks.delete(oldest);
    }
  }
  return lock;
};

const cacheSnapshot = (key: string, cached: CachedSnapshot) => {
  snapshots.delete(key);
  snapshots.set(key, cached);
  if (snapshots.size > CONFIG_SNAPSHOT_CACHE_CAPACITY) {
    const oldest = snapshots.keys().next().value;
    if (oldest !== undefined) snapshots.delete(oldest);
  }
};

const parseShowOrigin = (stdout: string) => {
  const fields = stdout.split("\0");
  if (fields.length === 0 || fields.at(-1) !== "") return null;
  if ((fields.length - 1) % 2 !== 0) return null;
  const entries: Array<GitConfigEntry> = [];
  const dependencyPaths = new Set<string>();
  for (let index = 0; index < fields.length - 1; index += 2) {
    const origin = fields[index]!;
    const record = fields[index + 1]!;
    const newline = record.indexOf("\n");
    entries.push({
      key: newline === -1 ? record : record.slice(0, newline),
      value: newline === -1 ? "" : record.slice(newline + 1),
      origin,
      record,
    });
    if (origin.startsWith("file:")) dependencyPaths.add(origin.slice("file:".length));
  }
  return { entries, dependencyPaths: [...dependencyPaths] };
};

const readDependency = (
  fileSystem: FileSystem.FileSystem,
  filePath: string,
): Effect.Effect<DependencyFingerprint, never> =>
  fileSystem.readFile(filePath).pipe(
    Effect.map((bytes) => ({
      filePath,
      fingerprint: `file:${hashBytes(bytes)}`,
      text: new TextDecoder().decode(bytes),
    })),
    // A consistently unreadable file is a stable input too; becoming readable changes the tag.
    Effect.orElseSucceed(() => ({ filePath, fingerprint: "unreadable", text: "" })),
  );

const dependenciesFingerprinted = (fileSystem: FileSystem.FileSystem, cached: CachedSnapshot) =>
  Effect.forEach(
    cached.dependencies,
    ([filePath, fingerprint]) =>
      Effect.map(
        readDependency(fileSystem, filePath),
        (current) => current.fingerprint === fingerprint,
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((matches) => matches.every(Boolean)));

const resolveReportedFile = (
  path: Path.Path,
  dependencyBase: string | undefined,
  filePath: string,
) => {
  if (path.isAbsolute(filePath)) return path.normalize(filePath);
  // Git chdirs to the worktree root before reading a discovered repository, so its relative
  // `.git/config` and include origins are root-relative, not subdirectory-cwd-relative.
  return dependencyBase === undefined
    ? null
    : path.normalize(path.resolve(dependencyBase, filePath));
};

const resolveIncludePath = (path: Path.Path, includingFile: string, includePath: string) => {
  let expanded = includePath;
  if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    const home = process.env.HOME ?? process.env.USERPROFILE;
    if (home === undefined || home.length === 0) return null;
    expanded = path.resolve(home, expanded.slice(2));
  } else if (expanded.startsWith("~")) {
    return null;
  }
  if (path.isAbsolute(expanded)) return path.normalize(expanded);
  return path.normalize(path.resolve(path.dirname(includingFile), expanded));
};

const standardDependencyPaths = (path: Path.Path) => {
  const paths = new Set<string>();
  const addFileVariable = (value: string | undefined) => {
    if (value !== undefined && value.length > 0 && value !== "/dev/null")
      paths.add(path.normalize(value));
  };
  addFileVariable(process.env.GIT_CONFIG_SYSTEM);
  addFileVariable(process.env.GIT_CONFIG_GLOBAL);
  if (
    process.env.GIT_CONFIG_NOSYSTEM === undefined &&
    process.env.GIT_CONFIG_SYSTEM === undefined
  ) {
    const execPath = process.env.GIT_EXEC_PATH;
    if (execPath !== undefined && /^[A-Za-z]:/.test(execPath)) {
      // Git for Windows: <root>/mingw64/libexec/git-core, with system config in <root>/etc.
      paths.add(path.normalize(path.resolve(execPath, "..", "..", "..", "etc", "gitconfig")));
    } else {
      paths.add(path.normalize("/etc/gitconfig"));
    }
  }
  if (process.env.GIT_CONFIG_GLOBAL === undefined) {
    const homes = new Set(
      [process.env.HOME, process.env.USERPROFILE].filter(
        (home): home is string => home !== undefined && home.length > 0,
      ),
    );
    if (process.env.HOMEDRIVE !== undefined && process.env.HOMEPATH !== undefined) {
      homes.add(`${process.env.HOMEDRIVE}${process.env.HOMEPATH}`);
    }
    for (const home of homes) {
      paths.add(path.normalize(path.resolve(home, ".gitconfig")));
      const xdg = process.env.XDG_CONFIG_HOME;
      paths.add(
        path.normalize(
          xdg !== undefined && xdg.length > 0
            ? path.resolve(xdg, "git", "config")
            : path.resolve(home, ".config", "git", "config"),
        ),
      );
    }
  }
  return paths;
};

/**
 * Reads the effective config once, then revalidates it in-process by hashing every file Git
 * reported as an origin. Conditional includes depend on the current branch as well as file
 * contents, so their presence disables caching conservatively. Any anomaly returns null and the
 * caller falls back to its direct Git probe.
 */
export const readGitConfigSnapshot = (input: {
  /** Separates callers whose invisible `-c` or environment hardening can differ. */
  readonly lane: string;
  readonly cwd: string;
  /** Repository-selection arguments such as `--git-dir`, applied before every config read. */
  readonly argsPrefix?: ReadonlyArray<string>;
  /** Base for Git's relative file origins; without one they disable caching conservatively. */
  readonly dependencyBase?: string;
  /** Config files Git may create later without an origin in the current output. */
  readonly additionalDependencyPaths?: ReadonlyArray<string>;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly read: (
    cwd: string,
    args: ReadonlyArray<string>,
  ) => Effect.Effect<GitConfigCommandResult | null, never>;
}): Effect.Effect<GitConfigSnapshot | null, never> => {
  const argsPrefix = input.argsPrefix ?? [];
  const key = `${input.lane}\0${input.path.normalize(input.path.resolve(input.cwd))}\0${configEnvironmentFingerprint()}\0${JSON.stringify(argsPrefix)}`;
  const readUncached = Effect.gen(function* () {
    const shown = yield* input.read(input.cwd, [...argsPrefix, ...SHOW_ORIGIN_ARGS]);
    if (shown === null || shown.exitCode !== 0 || shown.stdoutTruncated === true) return null;
    const parsed = parseShowOrigin(shown.stdout);
    if (parsed === null) return null;
    const reportedFiles = new Map<string, string>();
    for (const dependency of parsed.dependencyPaths) {
      const resolved = resolveReportedFile(input.path, input.dependencyBase, dependency);
      if (resolved === null) return null;
      reportedFiles.set(dependency, resolved);
    }
    const dependencyPaths = new Set(reportedFiles.values());
    // A config file that did not exist has no origin, yet creating it later changes the next
    // Git process's effective config. Track the standard global/system candidates as missing
    // dependencies too; explicit missing includes are added below.
    for (const dependency of standardDependencyPaths(input.path)) dependencyPaths.add(dependency);
    for (const dependency of input.additionalDependencyPaths ?? []) {
      dependencyPaths.add(input.path.normalize(dependency));
    }
    // Active include files with no entries leave no origin in Git's output. Their paths are
    // still inputs because creating the file later must invalidate this snapshot.
    for (const entry of parsed.entries) {
      if (entry.key !== "include.path" || !entry.origin.startsWith("file:")) continue;
      const includingFile = resolveReportedFile(
        input.path,
        input.dependencyBase,
        entry.origin.slice("file:".length),
      );
      if (includingFile === null) return null;
      const includeTarget = resolveIncludePath(input.path, includingFile, entry.value);
      if (includeTarget === null) return null;
      dependencyPaths.add(includeTarget);
    }
    const dependencies = yield* Effect.forEach(
      dependencyPaths,
      (dependency) => readDependency(input.fileSystem, dependency),
      { concurrency: "unbounded" },
    );
    // includeIf activation can change with HEAD even when every file's bytes are unchanged.
    // Keep the validated negative answer too: the direct fallback then costs one probe, not
    // two useless snapshot probes plus that fallback on every read.
    if (dependencies.some((dependency) => /includeif/i.test(dependency.text))) {
      cacheSnapshot(key, {
        kind: "disabled",
        dependencies: dependencies.map(
          (dependency) => [dependency.filePath, dependency.fingerprint] as const,
        ),
      });
      return null;
    }
    // Racing a config write while the first read was in progress must not pair old output
    // with new file hashes. Creation is rare, so prove the snapshot with one direct reread.
    const canonical = yield* input.read(input.cwd, [...argsPrefix, ...LIST_ARGS]);
    if (canonical === null || canonical.exitCode !== 0 || canonical.stdoutTruncated === true) {
      return null;
    }
    const listStdout = `${parsed.entries.map((entry) => `${entry.record}\0`).join("")}`;
    if (canonical.stdout !== listStdout) return null;
    const snapshot = {
      listStdout,
      entries: parsed.entries,
    } satisfies GitConfigSnapshot;
    cacheSnapshot(key, {
      kind: "snapshot",
      snapshot,
      dependencies: dependencies.map(
        (dependency) => [dependency.filePath, dependency.fingerprint] as const,
      ),
    });
    return snapshot;
  });

  const readCached = Effect.gen(function* () {
    const cached = snapshots.get(key);
    if (cached !== undefined && (yield* dependenciesFingerprinted(input.fileSystem, cached))) {
      snapshots.delete(key);
      snapshots.set(key, cached);
      return cached.kind === "snapshot" ? cached.snapshot : null;
    }
    snapshots.delete(key);
    return yield* readUncached;
  });

  return snapshotLock(key).withPermits(1)(readCached);
};

/** Git lowercases the section and variable name but preserves a subsection's case. */
const normalizeConfigKey = (key: string) => {
  const firstDot = key.indexOf(".");
  const lastDot = key.lastIndexOf(".");
  if (firstDot === -1) return key.toLowerCase();
  if (firstDot === lastDot) return key.toLowerCase();
  return `${key.slice(0, firstDot).toLowerCase()}${key.slice(firstDot, lastDot + 1)}${key
    .slice(lastDot + 1)
    .toLowerCase()}`;
};

/** The value `git config --get` would print: the last matching entry in precedence order. */
export const gitConfigSnapshotValue = (snapshot: GitConfigSnapshot, key: string) => {
  const normalized = normalizeConfigKey(key);
  for (let index = snapshot.entries.length - 1; index >= 0; index--) {
    const entry = snapshot.entries[index]!;
    if (entry.key === normalized) return entry.value;
  }
  return null;
};

/** The records `git config --null --get-regexp` would print for a key regexp. */
export const gitConfigSnapshotGetRegexpStdout = (snapshot: GitConfigSnapshot, pattern: RegExp) =>
  snapshot.entries
    .filter((entry) => pattern.test(entry.key))
    .map((entry) => `${entry.record}\0`)
    .join("");

/** `git remote` prints the names of all `remote.<name>` sections in byte order. */
export const gitConfigSnapshotRemoteNames = (snapshot: GitConfigSnapshot) => {
  const names = new Set<string>();
  for (const entry of snapshot.entries) {
    if (!entry.key.startsWith("remote.")) continue;
    const lastDot = entry.key.lastIndexOf(".");
    if (lastDot <= "remote.".length) continue;
    names.add(entry.key.slice("remote.".length, lastDot));
  }
  return [...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
};
