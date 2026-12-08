import * as NodeOS from "node:os";

import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";

export class PooldBinaryUnsupported extends Schema.TaggedError<PooldBinaryUnsupported>()(
  "PooldBinaryUnsupported",
  {
    platform: Schema.String,
    architecture: Schema.String,
  },
) {
  override get message(): string {
    return `The pool daemon is unsupported on ${this.platform}/${this.architecture}.`;
  }
}

export class PooldBinaryNotFound extends Schema.TaggedError<PooldBinaryNotFound>()(
  "PooldBinaryNotFound",
  {
    platform: Schema.String,
    architecture: Schema.String,
    candidates: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `Pool daemon binary was not found for ${this.platform}/${this.architecture}.`;
  }
}

export class PooldBinaryNotExecutable extends Schema.TaggedError<PooldBinaryNotExecutable>()(
  "PooldBinaryNotExecutable",
  {
    path: Schema.String,
    mode: Schema.Number,
  },
) {
  override get message(): string {
    return `Pool daemon binary at '${this.path}' is not executable.`;
  }
}

export type PooldBinaryError =
  | PooldBinaryUnsupported
  | PooldBinaryNotFound
  | PooldBinaryNotExecutable;

export class PooldBinary extends Context.Service<
  PooldBinary,
  {
    readonly resolve: Effect.Effect<string, PooldBinaryError>;
  }
>()("stego/pool/PooldBinary") {}

function binaryName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "stego-poold.exe" : "stego-poold";
}

function pooldPlatformKey(
  platform: NodeJS.Platform,
  architecture: NodeJS.Architecture,
): string | undefined {
  if (
    (platform !== "darwin" && platform !== "linux" && platform !== "win32") ||
    (architecture !== "arm64" && architecture !== "x64")
  ) {
    return undefined;
  }
  return `${platform}-${architecture}`;
}

function pooldRustTarget(
  platform: NodeJS.Platform,
  architecture: NodeJS.Architecture,
  linuxLibc?: typeof HostProcess.LinuxLibc.Service,
): string | undefined {
  if (platform === "darwin") {
    return architecture === "arm64"
      ? "aarch64-apple-darwin"
      : architecture === "x64"
        ? "x86_64-apple-darwin"
        : undefined;
  }
  if (platform === "linux") {
    if (linuxLibc !== "gnu") {
      return undefined;
    }
    return architecture === "arm64"
      ? "aarch64-unknown-linux-gnu"
      : architecture === "x64"
        ? "x86_64-unknown-linux-gnu"
        : undefined;
  }
  if (platform === "win32") {
    return architecture === "arm64"
      ? "aarch64-pc-windows-msvc"
      : architecture === "x64"
        ? "x86_64-pc-windows-msvc"
        : undefined;
  }
  return undefined;
}

const make = Effect.fn("pool.pooldBinary.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;
  const linuxLibc = platform === "linux" ? yield* HostProcess.LinuxLibc : undefined;
  const executableName = binaryName(platform);
  const platformKey = pooldPlatformKey(platform, architecture);
  const rustTarget = pooldRustTarget(platform, architecture, linuxLibc);
  const overrideCandidates = [environment.STEGO_POOLD_PATH, config.pooldPath].filter(
    (candidate): candidate is string => Boolean(candidate),
  );
  const cargoOutputDirectories =
    rustTarget === undefined
      ? []
      : [
          path.join("target", rustTarget, "release"),
          path.join("target", "release"),
          path.join("target", "debug"),
        ];
  // The crates workspace shares one target directory at its root; per-member
  // target directories are never produced and a stale pre-workspace binary there
  // would silently lack scan capabilities, so they are not candidates.
  const sourceCandidates = [
    path.resolve(import.meta.dirname, "../../../../crates"),
    path.resolve(import.meta.dirname, "../../../crates"),
  ].flatMap((crateDirectory) =>
    cargoOutputDirectories.map((directory) => path.join(crateDirectory, directory, executableName)),
  );
  const bundledCandidates =
    platformKey === undefined || rustTarget === undefined
      ? []
      : [
          path.resolve(import.meta.dirname, "poold", platformKey, executableName),
          path.resolve(import.meta.dirname, "poold", executableName),
          path.resolve(import.meta.dirname, "../poold", executableName),
          ...sourceCandidates,
        ];
  if (overrideCandidates.length === 0 && bundledCandidates.length === 0) {
    return PooldBinary.of({
      resolve: Effect.fail(
        new PooldBinaryUnsupported({
          platform,
          architecture,
        }),
      ),
    });
  }

  const candidates = [...overrideCandidates, ...bundledCandidates];

  const resolve: PooldBinary["Service"]["resolve"] = Effect.gen(function* () {
    for (const candidate of candidates) {
      const exists = yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
      if (!exists) continue;

      const stat = yield* fileSystem.stat(candidate).pipe(Effect.option);
      if (Option.isSome(stat)) {
        // Windows skips exec-bit checks, so directories would otherwise pass until spawn.
        const unusable =
          stat.value.type === "Directory" ||
          // oxlint-disable-next-line stego/no-global-process-runtime -- Native executable bits are a property of the real host, not the platform tests fake for provider behavior.
          (NodeOS.platform() !== "win32" && (stat.value.mode & 0o111) === 0);
        if (unusable) {
          return yield* new PooldBinaryNotExecutable({
            path: candidate,
            mode: stat.value.mode,
          });
        }
      }

      return candidate;
    }

    return yield* new PooldBinaryNotFound({
      platform,
      architecture,
      candidates,
    });
  });

  return PooldBinary.of({ resolve });
});

export const layer = Layer.effect(PooldBinary, make());
