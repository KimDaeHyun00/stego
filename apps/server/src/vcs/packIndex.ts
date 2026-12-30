import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import type * as VcsDriver from "./VcsDriver.ts";

// Git's default for `gc.autoPackLimit`: a repository its own maintenance reaches stays below it.
const PACK_LIMIT = 50;
const CHECK_INTERVAL = Duration.hours(1);
const FAILURE_COOLDOWN = Duration.days(1);
const WRITE_TIMEOUT = Duration.minutes(5);
// As long as Git itself believes a `gc.pid`; a killed run leaves its lock behind for good.
const MAINTENANCE_LOCK_MAX_AGE = Duration.hours(12);

/**
 * Git looks for an object pack by pack, so hundreds of packs slow every command that reads one.
 * They pile up where Git's own maintenance no longer runs, and in partial clones, where each lazy
 * fetch adds a pack. A multi-pack index restores one lookup without touching a pack.
 */
export const make = Effect.fn("PackIndex.make")(function* (
  execute: VcsDriver.VcsDriver["Service"]["execute"],
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  scope: Scope.Scope,
) {
  const writes = yield* Semaphore.make(1);
  const notBefore = new Map<string, number>();

  // The header is "MIDX", four one-byte fields, then the big-endian count of packs it lists.
  const readIndexedPackCount = (indexFile: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fileSystem.open(indexFile, { flag: "r" });
        const header = new Uint8Array(12);
        if (Number(yield* file.read(header)) < header.length) return 0;
        const view = new DataView(header.buffer);
        return view.getUint32(0) === 0x4d_49_44_58 ? view.getUint32(8) : 0;
      }),
    ).pipe(Effect.orElseSucceed(() => 0));

  const isMaintenanceRunning = Effect.fnUntraced(function* (gitCommonDir: string) {
    const now = yield* Clock.currentTimeMillis;
    const locks = [
      path.join(gitCommonDir, "gc.pid"),
      path.join(gitCommonDir, "objects", "maintenance.lock"),
    ];
    const recent = yield* Effect.forEach(locks, (lock) =>
      fileSystem.stat(lock).pipe(
        Effect.map(({ mtime }) =>
          Option.exists(
            mtime,
            (at) => now - at.getTime() < Duration.toMillis(MAINTENANCE_LOCK_MAX_AGE),
          ),
        ),
        Effect.orElseSucceed(() => false),
      ),
    );
    return recent.includes(true);
  });

  /** Indexes the packs of a repository that has more than `PACK_LIMIT` its index does not list. */
  const refresh = Effect.fn("GitVcsDriver.indexPiledUpPacks")(function* (gitCommonDir: string) {
    const packDir = path.join(gitCommonDir, "objects", "pack");
    const indexFile = path.join(packDir, "multi-pack-index");
    const names = yield* fileSystem.readDirectory(packDir).pipe(Effect.orElseSucceed(() => []));
    // Not `.tmp-*`: a running repack renames or deletes those when it ends.
    const files = names.filter((name) => /^pack-.+\.(?:idx|pack)$/.test(name));
    const packs = files.filter((name) => name.endsWith(".pack")).length;
    if (packs <= PACK_LIMIT) return;
    if (packs - (yield* readIndexedPackCount(indexFile)) <= PACK_LIMIT) return;
    // A write would drop an existing index's bitmap and lands unused beside an incremental chain.
    if (names.some((name) => name.startsWith("multi-pack-index-") && name.endsWith(".bitmap")))
      return;
    if (
      yield* fileSystem.exists(path.join(packDir, "multi-pack-index.d", "multi-pack-index-chain"))
    )
      return;
    if (yield* isMaintenanceRunning(gitCommonDir)) return;

    const git = (args: ReadonlyArray<string>, stdin?: string) =>
      execute({
        operation: "GitVcsDriver.indexPiledUpPacks",
        cwd: gitCommonDir,
        args: ["--git-dir", gitCommonDir, ...args],
        ...(stdin === undefined ? { allowNonZeroExit: true } : { stdin }),
        timeoutMs: Duration.toMillis(WRITE_TIMEOUT),
      });
    const enabled = yield* git(["config", "--type=bool", "--get", "core.multiPackIndex"]);
    if (enabled.stdout.trim() === "false") return;
    yield* git(
      ["multi-pack-index", "write", "--stdin-packs"],
      files.flatMap((name) => (name.endsWith(".idx") ? `${name}\n` : [])).join(""),
    );
    // Git drops the index of packs it deletes, unless a repack got to them while this one was
    // written. An object the index then places in a missing pack cannot be read from another.
    const left = new Set(yield* fileSystem.readDirectory(packDir));
    if (files.every((name) => left.has(name))) return;
    // Windows refuses while a running Git command has the index open.
    yield* fileSystem
      .remove(indexFile, { force: true })
      .pipe(Effect.retry({ times: 10, schedule: Schedule.spaced("1 second") }));
  });

  /** Refreshes in the background, at most once an hour for each repository. */
  const refreshLater = Effect.fnUntraced(function* (gitCommonDir: string) {
    const key = path.resolve(gitCommonDir);
    const defer = (delay: Duration.Duration) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        notBefore.set(key, now + Duration.toMillis(delay));
      });
    if ((yield* Clock.currentTimeMillis) < (notBefore.get(key) ?? 0)) return;
    yield* defer(CHECK_INTERVAL);
    yield* refresh(gitCommonDir).pipe(
      writes.withPermits(1),
      Effect.catch((error) =>
        Effect.andThen(
          defer(FAILURE_COOLDOWN),
          Effect.logWarning("Could not index a repository's packs", error),
        ),
      ),
      Effect.forkIn(scope, { startImmediately: false, uninterruptible: false }),
    );
  });

  return { refresh, refreshLater };
});
