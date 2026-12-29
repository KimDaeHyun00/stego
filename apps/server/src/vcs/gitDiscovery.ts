import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";

// Git finds a worktree by its .git entry and, before 2.38, any Git directory by its HEAD, here or in
// a parent. Reading a link fails with NotFound only when there is no entry at all, so a dangling
// symlink counts as one. Every other outcome leaves the answer to Git. A mapped drive hides its real
// parents, so ask Git once before relying on this.
export const hasNoGitDirectory = Effect.fn("gitDiscovery.hasNoGitDirectory")(
  function* (fileSystem: FileSystem.FileSystem, path: Path.Path, cwd: string) {
    let folder = yield* fileSystem.realPath(cwd);
    while (true) {
      for (const entry of [".git", "HEAD"]) {
        const isMissing = yield* fileSystem.readLink(path.join(folder, entry)).pipe(
          Effect.as(false),
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(true)),
        );
        if (!isMissing) return false;
      }
      const parent = path.dirname(folder);
      if (parent === folder) return true;
      folder = parent;
    }
  },
  Effect.orElseSucceed(() => false),
);
