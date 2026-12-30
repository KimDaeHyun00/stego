import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type { VcsDriverKind, VcsError, VcsRepositoryIdentity } from "@stego-dev/contracts";
import { VcsUnsupportedOperationError } from "@stego-dev/contracts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProjectConfig from "./VcsProjectConfig.ts";
import * as VcsDriver from "./VcsDriver.ts";
import { hasNoGitDirectory } from "./gitDiscovery.ts";

const DETECTION_CACHE_CAPACITY = 2_048;
// Cached hits still stat disk, so the TTL bounds only undetectable changes.
const DETECTION_CACHE_TTL = Duration.minutes(5);
// Those are rare where the disk alone tells what Git found, so a pause between turns keeps it.
const DISK_CHECKED_DETECTION_CACHE_TTL = Duration.hours(6);

export interface VcsDriverResolveInput {
  readonly cwd: string;
  readonly requestedKind?: VcsDriverKind | "auto";
}

export interface VcsDriverDetectInput extends VcsDriverResolveInput {
  /** Fail for a repository Git finds but cannot read, instead of reporting none. */
  readonly failUnreadable?: boolean;
}

export interface VcsDriverHandle {
  readonly kind: VcsDriverKind;
  readonly repository: VcsRepositoryIdentity;
  readonly driver: VcsDriver.VcsDriver["Service"];
}

export class VcsDriverRegistry extends Context.Service<
  VcsDriverRegistry,
  {
    readonly get: (kind: VcsDriverKind) => Effect.Effect<VcsDriver.VcsDriver["Service"], VcsError>;
    readonly detect: (
      input: VcsDriverDetectInput,
    ) => Effect.Effect<VcsDriverHandle | null, VcsError>;
    readonly resolve: (input: VcsDriverResolveInput) => Effect.Effect<VcsDriverHandle, VcsError>;
  }
>()("stego/vcs/VcsDriverRegistry") {}

function normalizeDetectionKind(requestedKind: VcsDriverKind | "auto"): VcsDriverKind {
  return requestedKind === "auto" || requestedKind === "unknown" ? "git" : requestedKind;
}

function detectionCacheKey(cwd: string, kind: VcsDriverKind): string {
  return `${kind}\0${cwd}`;
}

function parseDetectionCacheKey(key: string): {
  readonly cwd: string;
  readonly kind: VcsDriverKind;
} {
  const separatorIndex = key.indexOf("\0");
  return {
    kind: key.slice(0, separatorIndex) as VcsDriverKind,
    cwd: key.slice(separatorIndex + 1),
  };
}

const isUnreadableRepository = (error: VcsError) =>
  error._tag === "VcsProcessExitError" &&
  error.operation === GitVcsDriver.WORK_TREE_PROBE_OPERATION;

export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectConfig = yield* VcsProjectConfig.VcsProjectConfig;
  const git = yield* GitVcsDriver.makeVcsDriver;
  const drivers: Partial<Record<VcsDriverKind, VcsDriver.VcsDriver["Service"]>> = {
    git,
  };

  const get: VcsDriverRegistry["Service"]["get"] = (kind) => {
    const driver = drivers[kind];
    if (!driver) {
      return Effect.fail(
        new VcsUnsupportedOperationError({
          operation: "VcsDriverRegistry.get",
          kind,
          detail: `No ${kind} VCS driver is registered.`,
        }),
      );
    }
    return Effect.succeed(driver);
  };

  const detectWithDriver = Effect.fn("VcsDriverRegistry.detectWithDriver")(function* (
    kind: VcsDriverKind,
    driver: VcsDriver.VcsDriver["Service"],
    cwd: string,
  ) {
    const repository = yield* driver.detectRepository(cwd);
    if (!repository) {
      return null;
    }
    return {
      kind,
      repository,
      driver,
    } satisfies VcsDriverHandle;
  });

  // Symlinks can put cwd outside root; then inspect cwd alone.
  const foldersUpToRoot = (cwd: string, rootPath: string) => {
    const relative = path.relative(path.resolve(rootPath), path.resolve(cwd));
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      return [cwd];
    }
    const levels = relative === "" ? 0 : relative.split(path.sep).length;
    return Array.from({ length: levels + 1 }, (_, levelsUp) =>
      path.resolve(cwd, ...Array<string>(levelsUp).fill("..")),
    );
  };

  const readDiskState = (cwd: string, repository: VcsRepositoryIdentity) => {
    const metadataPath =
      repository.metadataPath === null ? null : path.resolve(cwd, repository.metadataPath);
    return Effect.all({
      gitEntries: Effect.forEach(foldersUpToRoot(cwd, repository.rootPath), (folder) =>
        fileSystem.exists(path.join(folder, ".git")),
      ),
      repositoryOnDisk: Effect.forEach(
        metadataPath === null ? [cwd] : [cwd, path.join(metadataPath, "HEAD")],
        (target) => fileSystem.exists(target),
      ).pipe(Effect.map((results) => results.every(Boolean))),
      // core.bare or core.worktree in config, or a pruned worktree, can take the work tree away.
      stamp: Effect.forEach(
        metadataPath === null
          ? []
          : ["config", "worktrees"].map((entry) => path.join(metadataPath, entry)),
        (entry) =>
          fileSystem.stat(entry).pipe(
            Effect.map(
              ({ mtime, size, ino }) =>
                `${Option.getOrUndefined(mtime)?.getTime()}:${size}:${Option.getOrUndefined(ino)}`,
            ),
            Effect.orElseSucceed(() => "none"),
          ),
      ).pipe(Effect.map((stamps) => stamps.join("|"))),
    }).pipe(Effect.orElseSucceed(() => null));
  };

  const detectionCache = yield* Cache.makeWith<
    string,
    | {
        readonly handle: VcsDriverHandle;
        readonly gitEntries: ReadonlyArray<boolean>;
        readonly stamp: string;
        readonly isDiskChecked: boolean;
      }
    | { readonly handle: null }
    | null,
    VcsError
  >(
    (key) =>
      Effect.gen(function* () {
        const { cwd, kind } = parseDetectionCacheKey(key);
        const driver = yield* get(kind);
        const handle = yield* detectWithDriver(kind, driver, cwd);
        // Kept only while a look at the disk can tell that Git would still find nothing.
        if (handle === null) {
          return (yield* hasNoGitDirectory(fileSystem, path, cwd)) ? { handle } : null;
        }
        const disk = yield* readDiskState(cwd, handle.repository);
        if (disk === null) return { handle, gitEntries: [], stamp: "", isDiskChecked: false };
        // Git's answer follows from the disk where the nearest .git is the root's own. One it passed
        // over may still be on its way to a repository, and symlinks hide the folders in between.
        const { rootPath, metadataPath } = handle.repository;
        const isDiskChecked =
          metadataPath !== null &&
          path.relative(rootPath, foldersUpToRoot(cwd, rootPath).at(-1)!) === "" &&
          disk.gitEntries.indexOf(true) === disk.gitEntries.length - 1;
        return { handle, gitEntries: disk.gitEntries, stamp: disk.stamp, isDiskChecked };
      }),
    {
      capacity: DETECTION_CACHE_CAPACITY,
      timeToLive: Exit.match({
        onSuccess: (detected) => {
          if (detected === null) return Duration.zero;
          return detected.handle === null || detected.isDiskChecked
            ? DISK_CHECKED_DETECTION_CACHE_TTL
            : DETECTION_CACHE_TTL;
        },
        onFailure: () => Duration.zero,
      }),
    },
  );

  const detect: VcsDriverRegistry["Service"]["detect"] = Effect.fn("VcsDriverRegistry.detect")(
    function* (input) {
      const requestedKind = yield* projectConfig.resolveKind(input);
      // Share cached Git probes across explicit checkpoint checks ("git") and project auto-detection.
      const key = detectionCacheKey(input.cwd, normalizeDetectionKind(requestedKind));
      const cached = yield* Cache.get(detectionCache, key);
      if (cached === null) return null;
      if (cached.handle === null) {
        if (yield* hasNoGitDirectory(fileSystem, path, input.cwd)) return null;
      } else {
        const disk = yield* readDiskState(input.cwd, cached.handle.repository);
        if (
          disk?.repositoryOnDisk &&
          disk.stamp === cached.stamp &&
          disk.gitEntries.length === cached.gitEntries.length &&
          disk.gitEntries.every((exists, index) => exists === cached.gitEntries[index])
        ) {
          return cached.handle;
        }
      }
      yield* Cache.invalidate(detectionCache, key);
      return (yield* Cache.get(detectionCache, key))?.handle ?? null;
    },
  );

  const detectReadable = (input: VcsDriverResolveInput) =>
    detect(input).pipe(Effect.catchIf(isUnreadableRepository, () => Effect.succeed(null)));

  // Status, review and source control show a repository Git cannot read as none at all, and also
  // a work tree Git redirects elsewhere; resolve says why. Checkpoints need the failure.
  const detectOrNone: VcsDriverRegistry["Service"]["detect"] = (input) =>
    input.failUnreadable
      ? detect(input).pipe(Effect.retry({ times: 1, while: isUnreadableRepository }))
      : detectReadable(input).pipe(
          Effect.catchTags({ VcsRepositoryDetectionError: () => Effect.succeed(null) }),
        );

  const resolve: VcsDriverRegistry["Service"]["resolve"] = Effect.fn("VcsDriverRegistry.resolve")(
    function* (input) {
      const detected = yield* detectReadable(input);
      if (detected) {
        return detected;
      }

      const requestedKind = input.requestedKind ?? "auto";
      return yield* new VcsUnsupportedOperationError({
        operation: "VcsDriverRegistry.resolve",
        kind: requestedKind === "auto" ? "unknown" : requestedKind,
        detail:
          requestedKind === "auto"
            ? `No supported VCS repository was detected at ${input.cwd}.`
            : `No ${requestedKind} repository was detected at ${input.cwd}.`,
      });
    },
  );

  return VcsDriverRegistry.of({
    get,
    detect: detectOrNone,
    resolve,
  });
});

export const layer = Layer.effect(VcsDriverRegistry, make).pipe(
  Layer.provide(VcsProjectConfig.layer),
);
