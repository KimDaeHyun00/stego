// @effect-diagnostics-next-line nodeBuiltinImport:off -- Reference SHA-256 verification in unit test.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import { HttpClient } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ClaudeAdapterV2 from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as ModelManifest from "../ModelManifest.ts";
import * as ProviderHostLive from "../ProviderHostLive.ts";
import * as ProviderInstallationGate from "../ProviderInstallationGate.ts";
import * as ResetCreditCoordinator from "../resetCreditCoordinator.ts";
import * as IdAllocator from "@stego-dev/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@stego-dev/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@stego-dev/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@stego-dev/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@stego-dev/provider-core/server/ProviderLatestVersions";
import { ClaudeDriver } from "./ClaudeDriver.ts";
import {
  makeClaudeCapabilitiesCacheKey,
  makeClaudeContinuationGroupKey,
  makeClaudeEnvironment,
  mergeClaudeProcessEnvironment,
  resolveClaudeHomePath,
  resolveIsolatedClaudeHomePath,
} from "./ClaudeHome.ts";
import { claudeUsageReader } from "./claudeUsage.ts";

it.layer(NodeServices.layer)("ClaudeHome", (it) => {
  describe("Claude home resolution", () => {
    it.effect("resolves configured Claude HOME and stamps continuation/cache keys with it", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const homePath = "~/.claude-work";
        const resolved = path.resolve(NodeOS.homedir(), ".claude-work");

        expect(yield* resolveClaudeHomePath({ homePath })).toBe(resolved);
        expect((yield* makeClaudeEnvironment({ homePath })).CLAUDE_CONFIG_DIR).toBe(resolved);
        expect(yield* makeClaudeContinuationGroupKey({ homePath })).toBe(`claude:home:${resolved}`);
        expect(yield* makeClaudeCapabilitiesCacheKey({ binaryPath: "claude", homePath })).toBe(
          `claude\0${resolved}\0`,
        );
      }),
    );

    it.effect("uses inherited CLAUDE_CONFIG_DIR when homePath is empty", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const inherited = path.resolve("/tmp/claude-inherited");
        const environment = { CLAUDE_CONFIG_DIR: inherited };

        expect(yield* resolveClaudeHomePath({ homePath: "" }, environment)).toBe(inherited);
        expect(yield* makeClaudeContinuationGroupKey({ homePath: "" }, environment)).toBe(
          `claude:home:${inherited}`,
        );

        const explicit = path.resolve(NodeOS.homedir(), ".claude-work");
        expect(yield* resolveClaudeHomePath({ homePath: "~/.claude-work" }, environment)).toBe(
          explicit,
        );
      }),
    );
  });

  it.effect(
    "drops the launching Claude session and Electron's run-as-Node flag, and labels processes stego unless overridden, without reading settings while turned off",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homePath = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-home-" });
        const host = {
          CLAUDE_CODE_ENTRYPOINT: "claude-desktop",
          CLAUDECODE: "1",
          CLAUDE_CODE_SESSION_ID: "host-session",
          CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/host-claude.sock",
          CLAUDE_EFFORT: "high",
          ELECTRON_RUN_AS_NODE: "1",
          KEEP: "1",
        };
        const instance = [
          { name: "CLAUDE_CODE_ENTRYPOINT", value: "instance", sensitive: false },
          { name: "CLAUDE_EFFORT", value: "low", sensitive: false },
        ];

        expect(
          yield* mergeClaudeProcessEnvironment({ homePath, enabled: true }, undefined, host),
        ).toEqual({
          CLAUDE_CODE_ENTRYPOINT: "stego",
          KEEP: "1",
        });
        expect(
          yield* mergeClaudeProcessEnvironment({ homePath, enabled: true }, instance, host),
        ).toEqual({
          CLAUDE_CODE_ENTRYPOINT: "instance",
          CLAUDE_EFFORT: "low",
          KEEP: "1",
        });

        yield* fileSystem.writeFileString(
          path.join(homePath, "settings.json"),
          JSON.stringify({ env: { CLAUDE_CODE_ENTRYPOINT: "custom" } }),
        );
        expect(
          (yield* mergeClaudeProcessEnvironment({ homePath, enabled: true }, instance, host))
            .CLAUDE_CODE_ENTRYPOINT,
        ).toBe("custom");
        expect(
          (yield* mergeClaudeProcessEnvironment({ homePath, enabled: false }, instance, host))
            .CLAUDE_CODE_ENTRYPOINT,
        ).toBe("instance");
      }),
  );

  describe("isolated Claude profile resolution and usage discovery", () => {
    it.effect(
      "resolves deterministic SHA-256 isolated Claude home paths without case collisions",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-claude-state-",
          });
          const lowerId = ProviderInstanceId.make("claude-work");
          const upperId = ProviderInstanceId.make("claude-Work");

          const lowerPath = yield* resolveIsolatedClaudeHomePath(stateDir, lowerId);
          const upperPath = yield* resolveIsolatedClaudeHomePath(stateDir, upperId);

          const expectedLower = path.resolve(
            path.join(
              stateDir,
              "providers",
              "claude",
              NodeCrypto.createHash("sha256").update(lowerId, "utf8").digest("hex"),
            ),
          );
          const expectedUpper = path.resolve(
            path.join(
              stateDir,
              "providers",
              "claude",
              NodeCrypto.createHash("sha256").update(upperId, "utf8").digest("hex"),
            ),
          );

          expect(lowerPath).toBe(expectedLower);
          expect(upperPath).toBe(expectedUpper);
          expect(lowerPath).not.toBe(upperPath);
          expect(lowerPath.toLowerCase()).not.toBe(upperPath.toLowerCase());
        }),
    );

    it.effect(
      "includes isolated Claude home directories in claudeUsageReader without touching default home",
      () =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const fakeHome = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-claude-usage-home-",
          });
          const baseDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-claude-usage-state-",
          });
          const explicitHome = path.join(fakeHome, "explicit-claude");
          const serverConfigLayer = ServerConfig.layerTest(process.cwd(), baseDir);

          const workId = ProviderInstanceId.make("claude-usage-work");
          const personalId = ProviderInstanceId.make("claude-usage-personal");
          const { stateDir } = yield* ServerConfig.ServerConfig.pipe(
            Effect.provide(serverConfigLayer),
          );
          const expectedWorkHome = yield* resolveIsolatedClaudeHomePath(stateDir, workId);
          const expectedPersonalHome = yield* resolveIsolatedClaudeHomePath(stateDir, personalId);

          const readDirs = (
            instanceId: ProviderInstanceId,
            config: ReturnType<typeof ClaudeDriver.defaultConfig>,
            environment: NodeJS.ProcessEnv = {},
          ) => {
            if (claudeUsageReader.kind !== "transcripts") {
              return Effect.die("Expected transcript usage reader");
            }
            return claudeUsageReader
              .directories(
                { instanceId, config, environment, configured: true },
                { awaitRefresh: false },
              )
              .pipe(
                Effect.provideService(HostProcess.HomeDirectory, fakeHome),
                Effect.provide(serverConfigLayer),
              );
          };

          const workDirs = yield* readDirs(workId, {
            ...ClaudeDriver.defaultConfig(),
            profileMode: "isolated",
          });
          const personalDirs = yield* readDirs(personalId, {
            ...ClaudeDriver.defaultConfig(),
            profileMode: "isolated",
          });
          const explicitDirs = yield* readDirs(workId, {
            ...ClaudeDriver.defaultConfig(),
            profileMode: "isolated",
            homePath: explicitHome,
          });
          const defaultDirs = yield* readDirs(workId, {
            ...ClaudeDriver.defaultConfig(),
            profileMode: "default",
          });

          expect(workDirs).toEqual([{ dir: path.resolve(expectedWorkHome, "projects") }]);
          expect(personalDirs).toEqual([{ dir: path.resolve(expectedPersonalHome, "projects") }]);
          expect(workDirs[0]?.dir).not.toBe(personalDirs[0]?.dir);
          expect(explicitDirs).toEqual([{ dir: path.resolve(explicitHome, "projects") }]);
          expect(defaultDirs).toEqual([{ dir: path.resolve(fakeHome, ".claude", "projects") }]);
        }),
    );
  });
});

const claudeDriverLayerDeps = ServerConfig.layerTest(process.cwd(), {
  prefix: "stego-claude-driver-isolation-",
}).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(ProviderInstallationGate.layer),
  Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(ResetCreditCoordinator.layerTest),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(ProviderLatestVersions.layer),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Claude isolation test must not make HTTP requests")),
    ),
  ),
  Layer.provideMerge(
    Layer.mock(ClaudeAdapterV2.ClaudeAgentSdkQueryRunner)({
      allocateSessionId: Effect.succeed("claude-test-session-id"),
      open: () => Effect.die("Unexpected Claude query open"),
      forkSession: () => Effect.die("Unexpected Claude forkSession"),
      subagentLaunchToolUseId: () => Effect.succeed(null),
      subagentModel: () => Effect.succeed(null),
      assertComplete: Effect.void,
    }),
  ),
);
const claudeDriverTestLayer = ProviderHostLive.layer.pipe(
  Layer.provideMerge(claudeDriverLayerDeps),
);

it.layer(claudeDriverTestLayer)("ClaudeDriver profile isolation", (it) => {
  it.effect(
    "isolates two profileMode=isolated Claude instances across continuation, adapter, auth, and probes without touching ~/.claude",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const platform = yield* HostProcess.Platform;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const fakeHome = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-driver-home-",
        });
        const defaultClaudeDir = path.join(fakeHome, ".claude");
        yield* fileSystem.makeDirectory(defaultClaudeDir, { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(defaultClaudeDir, "settings.json"),
          JSON.stringify({ env: { CLAUDE_CODE_ENTRYPOINT: "leaked-default" } }),
        );

        const firstId = ProviderInstanceId.make("claude-isolated-work");
        const secondId = ProviderInstanceId.make("claude-isolated-personal");
        const expectedFirstHome = yield* resolveIsolatedClaudeHomePath(stateDir, firstId);
        const expectedSecondHome = yield* resolveIsolatedClaudeHomePath(stateDir, secondId);
        expect(expectedFirstHome).not.toBe(expectedSecondHome);

        const createAndInspect = (instanceId: ProviderInstanceId) =>
          Effect.gen(function* () {
            const forkEnvironments: Array<NodeJS.ProcessEnv> = [];
            const spawnEnvironments: Array<
              NonNullable<ChildProcess.StandardCommand["options"]["env"]>
            > = [];
            const instance = yield* ClaudeDriver.create({
              instanceId,
              displayName: instanceId,
              enabled: true,
              environment: [],
              config: {
                ...ClaudeDriver.defaultConfig(),
                profileMode: "isolated",
              },
            }).pipe(
              Effect.provideService(HostProcess.HomeDirectory, fakeHome),
              Effect.provideService(
                ClaudeAdapterV2.ClaudeAgentSdkQueryRunner,
                ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.of({
                  allocateSessionId: Effect.succeed(`session-${instanceId}`),
                  open: () => Effect.die("Unused in fork inspection"),
                  forkSession: (input) =>
                    Effect.sync(() => {
                      forkEnvironments.push(input.environment);
                    }).pipe(
                      Effect.andThen(
                        Effect.fail(
                          new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                            method: "forkSession",
                            cause: "recorded",
                          }),
                        ),
                      ),
                    ),
                  subagentLaunchToolUseId: () => Effect.succeed(null),
                  subagentModel: () => Effect.succeed(null),
                  assertComplete: Effect.void,
                }),
              ),
              Effect.provideService(
                ChildProcessSpawner.ChildProcessSpawner,
                ChildProcessSpawner.make((command) => {
                  if (ChildProcess.isStandardCommand(command) && command.options.env) {
                    spawnEnvironments.push(command.options.env);
                  }
                  return PlatformError.badArgument({
                    module: "ChildProcessSpawner",
                    method: "spawn",
                    description: "The fixture has no Claude executable",
                  });
                }),
              ),
            );

            yield* instance.snapshot.refresh.pipe(Effect.exit);
            const threadId = ThreadId.make(`thread-${instanceId}`);
            const runtime = yield* instance.orchestrationAdapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make(`provider-session-${instanceId}`),
              modelSelection: { instanceId, model: "claude-sonnet-4-6" },
              runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                runtimeMode: "full-access",
                interactionMode: "default",
                cwd: fakeHome,
              }),
            });
            const sourceProviderThread = yield* runtime.ensureThread({
              threadId,
              modelSelection: { instanceId, model: "claude-sonnet-4-6" },
              runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                runtimeMode: "full-access",
                interactionMode: "default",
                cwd: fakeHome,
              }),
            });
            yield* runtime
              .forkThread({
                sourceProviderThread,
                sourceProviderTurns: [],
                targetThreadId: ThreadId.make(`fork-${instanceId}`),
              })
              .pipe(Effect.exit);

            return { instance, forkEnvironments, spawnEnvironments };
          });

        const first = yield* createAndInspect(firstId);
        const second = yield* createAndInspect(secondId);

        const realFirstHome = yield* fileSystem.realPath(expectedFirstHome);
        const realSecondHome = yield* fileSystem.realPath(expectedSecondHome);
        expect(yield* fileSystem.exists(expectedFirstHome)).toBe(true);
        expect(yield* fileSystem.exists(expectedSecondHome)).toBe(true);
        if (platform !== "win32") {
          expect((yield* fileSystem.stat(expectedFirstHome)).mode & 0o777).toBe(0o700);
          expect((yield* fileSystem.stat(expectedSecondHome)).mode & 0o777).toBe(0o700);
        }

        expect(first.instance.continuationIdentity.continuationKey).toBe(
          `claude:home:${realFirstHome}`,
        );
        expect(second.instance.continuationIdentity.continuationKey).toBe(
          `claude:home:${realSecondHome}`,
        );
        expect(first.instance.continuationIdentity.continuationKey).not.toBe(
          second.instance.continuationIdentity.continuationKey,
        );

        expect(first.forkEnvironments).toHaveLength(1);
        expect(second.forkEnvironments).toHaveLength(1);
        expect(first.forkEnvironments[0]?.CLAUDE_CONFIG_DIR).toBe(expectedFirstHome);
        expect(second.forkEnvironments[0]?.CLAUDE_CONFIG_DIR).toBe(expectedSecondHome);
        expect(first.forkEnvironments[0]?.CLAUDE_CODE_ENTRYPOINT).toBe("stego");
        expect(second.forkEnvironments[0]?.CLAUDE_CODE_ENTRYPOINT).toBe("stego");

        expect(first.spawnEnvironments.length).toBeGreaterThan(0);
        expect(second.spawnEnvironments.length).toBeGreaterThan(0);
        for (const env of first.spawnEnvironments) {
          expect(env.CLAUDE_CONFIG_DIR).toBe(expectedFirstHome);
          expect(env.CLAUDE_CODE_ENTRYPOINT).toBe("stego");
        }
        for (const env of second.spawnEnvironments) {
          expect(env.CLAUDE_CONFIG_DIR).toBe(expectedSecondHome);
          expect(env.CLAUDE_CODE_ENTRYPOINT).toBe("stego");
        }

        // Default ~/.claude stays completely untouched.
        expect(yield* fileSystem.readDirectory(defaultClaudeDir)).toEqual(["settings.json"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "preserves default and explicit homePath Claude behavior without creating isolated directories",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const fakeHome = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-claude-default-home-",
        });
        const defaultClaudeDir = path.join(fakeHome, ".claude");
        const explicitClaudeDir = path.join(fakeHome, "custom-claude");
        yield* fileSystem.makeDirectory(defaultClaudeDir, { recursive: true });
        yield* fileSystem.makeDirectory(explicitClaudeDir, { recursive: true });

        const defaultId = ProviderInstanceId.make("claude-default-mode");
        const explicitId = ProviderInstanceId.make("claude-explicit-home");

        const createInstance = (
          instanceId: ProviderInstanceId,
          config: ReturnType<typeof ClaudeDriver.defaultConfig>,
        ) =>
          ClaudeDriver.create({
            instanceId,
            displayName: instanceId,
            enabled: false,
            environment: [],
            config,
          }).pipe(
            Effect.provideService(HostProcess.HomeDirectory, fakeHome),
            Effect.provideService(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make(() => Effect.die("Disabled Claude must not spawn")),
            ),
          );

        const defaultInstance = yield* createInstance(defaultId, {
          ...ClaudeDriver.defaultConfig(),
          profileMode: "default",
        });
        const explicitInstance = yield* createInstance(explicitId, {
          ...ClaudeDriver.defaultConfig(),
          profileMode: "isolated",
          homePath: explicitClaudeDir,
        });

        expect(defaultInstance.continuationIdentity.continuationKey).toBe(
          `claude:home:${yield* fileSystem.realPath(defaultClaudeDir)}`,
        );
        expect(explicitInstance.continuationIdentity.continuationKey).toBe(
          `claude:home:${yield* fileSystem.realPath(explicitClaudeDir)}`,
        );
        expect(
          yield* fileSystem.exists(yield* resolveIsolatedClaudeHomePath(stateDir, defaultId)),
        ).toBe(false);
        expect(
          yield* fileSystem.exists(yield* resolveIsolatedClaudeHomePath(stateDir, explicitId)),
        ).toBe(false);
      }).pipe(Effect.scoped),
  );
});
