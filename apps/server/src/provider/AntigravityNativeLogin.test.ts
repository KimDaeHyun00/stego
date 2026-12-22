import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  ANTIGRAVITY_IMPORT_LOCAL_METHOD_ID,
  NO_LOCAL_AGY_LOGIN_MESSAGE,
  clearProfileAntigravityTokens,
  decodeGoKeyringValue,
  decodeWindowsCredentialBlob,
  forcesAntigravityFileStore,
  importLocalAgyLoginIntoProfile,
  parseAntigravityTokenContents,
  readLocalAgyNativeCredential,
  readProfileAntigravityEmail,
} from "./AntigravityNativeLogin.ts";

const hostPlatform = HostProcess.Platform.defaultValue();
const instanceId = ProviderInstanceId.make("antigravity-native-login-test");

function makeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" }), "utf8").toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `${header}.${payload}.signature`;
}

function makeModernTokenJson(
  options: {
    readonly email?: string;
    readonly emailVerified?: boolean;
    readonly issuer?: string;
    readonly includeIdToken?: boolean;
    readonly idTokenEmail?: string;
    readonly accessToken?: string;
  } = {},
): string {
  const includeIdToken = options.includeIdToken ?? true;
  const idToken = includeIdToken
    ? makeJwt({
        iss: options.issuer ?? "https://accounts.google.com",
        sub: "google-sub-123",
        ...(options.email !== undefined ? { email: options.email } : {}),
        ...(options.emailVerified !== undefined ? { email_verified: options.emailVerified } : {}),
      })
    : undefined;
  return JSON.stringify({
    auth_method: "oauth-personal",
    token: {
      access_token: options.accessToken ?? "ya29.test-access-token",
      refresh_token: "1//test-refresh-token",
      ...(idToken !== undefined ? { id_token: idToken } : {}),
      expiry: "2030-01-01T00:00:00Z",
    },
    ...(idToken !== undefined ? { id_token: idToken } : {}),
    ...(options.idTokenEmail !== undefined ? { id_token_email: options.idTokenEmail } : {}),
  });
}

function makeMockSpawner(
  handler: (command: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: Record<string, unknown>;
  }) => Effect.Effect<{
    readonly stdout?: string | undefined;
    readonly stderr?: string | undefined;
    readonly exitCode?: number | undefined;
    readonly delayMs?: number | undefined;
  }>,
) {
  const encoder = new TextEncoder();
  return ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand") {
        return yield* Effect.die("Unexpected process pipeline.");
      }
      const response = yield* handler({
        command: command.command,
        args: command.args.map(String),
        env: command.options.env ?? {},
      });
      const wait = response.delayMs ? Effect.sleep(response.delayMs) : Effect.void;
      const stdoutBytes = encoder.encode(response.stdout ?? "");
      const stderrBytes = encoder.encode(response.stderr ?? "");
      const exitCode = ChildProcessSpawner.ExitCode(response.exitCode ?? 0);
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(4242),
        exitCode: wait.pipe(Effect.as(exitCode)),
        exitStatus: wait.pipe(Effect.as({ _tag: "Exited" as const, code: exitCode })),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.fromEffect(wait.pipe(Effect.as(stdoutBytes))),
        stderr: Stream.fromEffect(wait.pipe(Effect.as(stderrBytes))),
        all: Stream.fromEffect(wait.pipe(Effect.as(stdoutBytes))),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
}

describe("AntigravityNativeLogin pure codec & parser", () => {
  it("exports the expected import method id", () => {
    expect(ANTIGRAVITY_IMPORT_LOCAL_METHOD_ID).toBe("import-local-agy");
  });

  it("parses modern token with verified Google id_token email", () => {
    for (const issuer of ["accounts.google.com", "https://accounts.google.com"] as const) {
      const raw = makeModernTokenJson({
        issuer,
        email: "alice@gmail.com",
        emailVerified: true,
      });
      const parsed = parseAntigravityTokenContents(raw);
      expect(parsed).toMatchObject({
        contents: raw,
        format: "modern",
        authMethod: "oauth-personal",
        accessToken: "ya29.test-access-token",
        refreshToken: "1//test-refresh-token",
        expiry: "2030-01-01T00:00:00Z",
        email: "alice@gmail.com",
        subject: "google-sub-123",
      });
    }
  });

  it("parses legacy token structure and extracts verified email", () => {
    const idToken = makeJwt({
      iss: "https://accounts.google.com",
      sub: "legacy-sub",
      email: "legacy@example.com",
      email_verified: true,
    });
    const raw = JSON.stringify({
      access_token: "ya29.legacy",
      refresh_token: "1//legacy-refresh",
      id_token: idToken,
      expiry: "2030-01-01T00:00:00Z",
    });
    const parsed = parseAntigravityTokenContents(raw);
    expect(parsed).toMatchObject({
      contents: raw,
      format: "legacy",
      authMethod: "",
      accessToken: "ya29.legacy",
      refreshToken: "1//legacy-refresh",
      email: "legacy@example.com",
      subject: "legacy-sub",
    });
  });

  it("uses id_token_email as display fallback when id_token is omitted", () => {
    const raw = makeModernTokenJson({
      includeIdToken: false,
      idTokenEmail: "fallback@example.com",
    });
    const parsed = parseAntigravityTokenContents(raw);
    expect(parsed?.email).toBe("fallback@example.com");
    expect(parsed?.subject).toBeUndefined();
  });

  it("refuses unverified Google id_token email and non-Google issuer claims", () => {
    const unverified = parseAntigravityTokenContents(
      makeModernTokenJson({
        email: "unverified@example.com",
        emailVerified: false,
        idTokenEmail: "spoofed@example.com",
      }),
    );
    expect(unverified?.subject).toBe("google-sub-123");
    expect(unverified?.email).toBeUndefined();

    const wrongIssuer = parseAntigravityTokenContents(
      makeModernTokenJson({
        issuer: "https://evil.example.com",
        email: "attacker@example.com",
        emailVerified: true,
      }),
    );
    expect(wrongIssuer?.subject).toBeUndefined();
    expect(wrongIssuer?.email).toBeUndefined();
  });

  it("rejects malformed, oversized, or missing access_token inputs", () => {
    expect(parseAntigravityTokenContents("not-json")).toBeUndefined();
    expect(parseAntigravityTokenContents("[]")).toBeUndefined();
    expect(
      parseAntigravityTokenContents(JSON.stringify({ token: { access_token: "  " } })),
    ).toBeUndefined();
    expect(
      parseAntigravityTokenContents(
        JSON.stringify({
          access_token: "a".repeat(65 * 1024),
        }),
      ),
    ).toBeUndefined();
    // Lone UTF-16 surrogate fails strict UTF-8 round-trip validation.
    expect(parseAntigravityTokenContents(`{"access_token":"bad-\ud800-token"}`)).toBeUndefined();
    // Invalid display email is ignored without invalidating the token.
    const badEmail = parseAntigravityTokenContents(
      makeModernTokenJson({
        includeIdToken: false,
        idTokenEmail: "not an email\n",
      }),
    );
    expect(badEmail?.accessToken).toBe("ya29.test-access-token");
    expect(badEmail?.email).toBeUndefined();
  });

  it("decodes go-keyring-base64 and go-keyring-encoded values safely", () => {
    const raw = makeModernTokenJson({ email: "keyring@example.com", emailVerified: true });
    const base64 = `go-keyring-base64:${Buffer.from(raw, "utf8").toString("base64")}`;
    const hex = `go-keyring-encoded:${Buffer.from(raw, "utf8").toString("hex")}`;

    expect(decodeGoKeyringValue(base64)).toBe(raw);
    expect(decodeGoKeyringValue(hex)).toBe(raw);
    expect(decodeGoKeyringValue(`  ${raw}\n`)).toBe(raw);

    expect(decodeGoKeyringValue("go-keyring-base64:")).toBeUndefined();
    expect(decodeGoKeyringValue("go-keyring-base64:not!valid!base64")).toBeUndefined();
    expect(decodeGoKeyringValue("go-keyring-encoded:zz")).toBeUndefined();
    expect(decodeGoKeyringValue("go-keyring-encoded:abc")).toBeUndefined();
    // Invalid UTF-8 byte sequence inside base64 payload.
    expect(
      decodeGoKeyringValue(
        `go-keyring-base64:${Buffer.from([0xff, 0xfe, 0xfd]).toString("base64")}`,
      ),
    ).toBeUndefined();
  });

  it("decodes Windows CredentialBlob in UTF-8 and UTF-16LE safely", () => {
    const raw = makeModernTokenJson({ email: "win@example.com", emailVerified: true });
    expect(decodeWindowsCredentialBlob(Buffer.from(raw, "utf8"))).toBe(raw);
    expect(decodeWindowsCredentialBlob(Buffer.from(raw, "utf16le"))).toBe(raw);
    expect(
      decodeWindowsCredentialBlob(
        Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${raw}\0`, "utf16le")]),
      ),
    ).toBe(raw);
    expect(decodeWindowsCredentialBlob(new Uint8Array())).toBeUndefined();
    expect(decodeWindowsCredentialBlob(new Uint8Array([0xff, 0xfe, 0xfd]))).toBeUndefined();
  });

  it("detects file-storage forcing environment variables across platforms", () => {
    expect(forcesAntigravityFileStore({ SSH_CONNECTION: "127.0.0.1 1 2 3" }, "darwin")).toBe(true);
    expect(forcesAntigravityFileStore({ SSH_TTY: "/dev/pts/0" }, "linux")).toBe(true);
    expect(forcesAntigravityFileStore({ WSL_DISTRO_NAME: "Ubuntu" }, "linux")).toBe(true);
    expect(forcesAntigravityFileStore({ AGY_ACP_FORCE_FILE_STORAGE: "1" }, "darwin")).toBe(true);
    expect(forcesAntigravityFileStore({ agy_acp_force_file_storage: "true" }, "win32")).toBe(true);
    expect(forcesAntigravityFileStore({ AGY_ACP_FORCE_FILE_STORAGE: "0" }, "win32")).toBe(false);
    expect(forcesAntigravityFileStore({}, "win32")).toBe(false);
  });
});

it.layer(NodeServices.layer)("AntigravityNativeLogin IO & OS credential stores", (it) => {
  it.effect(
    "reads profile email from unified or legacy token file and clears both on sign-out",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profileDir = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-profile-" });
        const legacyPath = path.join(profileDir, "antigravity-acp", "antigravity-oauth-token");
        const unifiedPath = path.join(
          profileDir,
          "antigravity-acp",
          "antigravity-oauth-token-unified",
        );

        expect(yield* readProfileAntigravityEmail(profileDir)).toBeUndefined();

        yield* fs.makeDirectory(path.dirname(legacyPath), { recursive: true });
        yield* fs.writeFileString(
          legacyPath,
          makeModernTokenJson({ email: "profile@gmail.com", emailVerified: true }),
        );
        expect(yield* readProfileAntigravityEmail(profileDir)).toBe("profile@gmail.com");

        // Unified file takes precedence when both exist (`agy` 1.6+).
        yield* fs.writeFileString(
          unifiedPath,
          JSON.stringify({
            token: { access_token: "ya29.unified", refresh_token: "1//refresh" },
            auth_method: "oauth-personal",
            unified: true,
            id_token_email: "unified-profile@gmail.com",
          }),
        );
        expect(yield* readProfileAntigravityEmail(profileDir)).toBe("unified-profile@gmail.com");

        yield* clearProfileAntigravityTokens(profileDir);
        expect(yield* fs.exists(legacyPath)).toBe(false);
        expect(yield* fs.exists(unifiedPath)).toBe(false);

        yield* fs.writeFileString(legacyPath, "{corrupt");
        expect(yield* readProfileAntigravityEmail(profileDir)).toBeUndefined();

        yield* fs.writeFile(legacyPath, new Uint8Array([0xff, 0xfe, 0xfd]));
        expect(yield* readProfileAntigravityEmail(profileDir)).toBeUndefined();
      }),
  );

  it.effect(
    "uses file storage exclusively when SSH/file-storage env is set, and prefers OS keychain over stale files on desktop",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-home-" });
        const legacyFilePath = path.join(
          userHome,
          ".gemini",
          "antigravity-cli",
          "antigravity-oauth-token",
        );
        const unifiedFilePath = path.join(
          userHome,
          ".gemini",
          "antigravity-cli",
          "antigravity-oauth-token-unified",
        );
        const legacyRaw = makeModernTokenJson({
          email: "stale-file@gmail.com",
          emailVerified: true,
        });
        const unifiedFileRaw = makeModernTokenJson({
          email: "unified-file@gmail.com",
          emailVerified: true,
        });
        const keychainRaw = makeModernTokenJson({
          email: "fresh-keychain@gmail.com",
          emailVerified: true,
        });
        yield* fs.makeDirectory(path.dirname(legacyFilePath), { recursive: true });
        yield* fs.writeFileString(legacyFilePath, legacyRaw);

        let spawned = 0;
        const spawner = makeMockSpawner(() =>
          Effect.sync(() => {
            spawned += 1;
            return { stdout: keychainRaw, exitCode: 0 };
          }),
        );

        // Forced file storage must never touch the OS keychain, and prefers unified file over legacy.
        for (const env of [
          { SSH_CONNECTION: "1.2.3.4 5 6 7" },
          { AGY_ACP_FORCE_FILE_STORAGE: "1" },
        ]) {
          const result = yield* readLocalAgyNativeCredential({
            userHome,
            platform: "darwin",
            env,
            instanceId,
          }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
          expect(result.source).toBe("file");
          expect(result.credential.email).toBe("stale-file@gmail.com");
          expect(result.credential.contents).toBe(legacyRaw);
        }
        expect(spawned).toBe(0);

        yield* fs.writeFileString(unifiedFilePath, unifiedFileRaw);
        const unifiedFileResult = yield* readLocalAgyNativeCredential({
          userHome,
          platform: "darwin",
          env: { AGY_ACP_FORCE_FILE_STORAGE: "1" },
          instanceId,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        expect(unifiedFileResult.source).toBe("file");
        expect(unifiedFileResult.credential.email).toBe("unified-file@gmail.com");
        expect(spawned).toBe(0);

        // On desktop without forced file storage, OS keychain beats stale leftover files.
        const desktopResult = yield* readLocalAgyNativeCredential({
          userHome,
          platform: "darwin",
          env: {},
          instanceId,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        expect(desktopResult.source).toBe("macos-keychain");
        expect(desktopResult.credential.email).toBe("fresh-keychain@gmail.com");
        expect(spawned).toBe(1);

        // When file-storage env is forced and both files are missing, do not call OS keychain.
        yield* fs.remove(legacyFilePath);
        yield* fs.remove(unifiedFilePath);
        spawned = 0;
        const missingExit = yield* readLocalAgyNativeCredential({
          userHome,
          platform: "darwin",
          env: { SSH_TTY: "/dev/pts/0" },
          instanceId,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.exit,
        );
        expect(Exit.isFailure(missingExit)).toBe(true);
        expect(spawned).toBe(0);
      }),
  );

  it.effect(
    "reads macOS Keychain via /usr/bin/security checking unified first then legacy fallback",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-mac-" });
        const raw = makeModernTokenJson({ email: "mac@gmail.com", emailVerified: true });
        const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];

        const spawner = makeMockSpawner((cmd) =>
          Effect.sync(() => {
            calls.push({ command: cmd.command, args: cmd.args });
            // Simulate unified entry absent (exit 44) and legacy entry present.
            if (cmd.args.includes("antigravity-unified")) {
              return { stdout: "", exitCode: 44 };
            }
            return {
              stdout: `go-keyring-base64:${Buffer.from(raw, "utf8").toString("base64")}\n`,
              exitCode: 0,
            };
          }),
        );

        const result = yield* readLocalAgyNativeCredential({
          userHome,
          platform: "darwin",
          env: {},
          instanceId,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

        expect(result.source).toBe("macos-keychain");
        expect(result.credential.email).toBe("mac@gmail.com");
        expect(calls).toEqual([
          {
            command: "/usr/bin/security",
            args: ["find-generic-password", "-s", "gemini", "-a", "antigravity-unified", "-w"],
          },
          {
            command: "/usr/bin/security",
            args: ["find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"],
          },
        ]);
      }),
  );

  it.effect(
    "reads Windows Credential Manager via PowerShell CredReadW for UTF-8 and UTF-16LE blobs",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-win-" });
        const raw = makeModernTokenJson({ email: "winuser@gmail.com", emailVerified: true });

        for (const blob of [
          Buffer.from(raw, "utf8"),
          Buffer.from(`${raw}\0`, "utf16le"),
          Buffer.from(
            `go-keyring-base64:${Buffer.from(raw, "utf8").toString("base64")}`,
            "utf16le",
          ),
        ]) {
          const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
          const spawner = makeMockSpawner((cmd) =>
            Effect.sync(() => {
              calls.push({ command: cmd.command, args: cmd.args });
              return { stdout: blob.toString("base64"), exitCode: 0 };
            }),
          );

          const result = yield* readLocalAgyNativeCredential({
            userHome,
            platform: "win32",
            env: { SystemRoot: "C:\\Windows" },
            instanceId,
          }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

          expect(result.source).toBe("windows-credential-manager");
          expect(result.credential.email).toBe("winuser@gmail.com");
          expect(calls).toHaveLength(1);
          expect(calls[0]!.command).toBe(
            "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
          );
          expect(calls[0]!.args.slice(0, 5)).toEqual([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
          ]);
          const decodedScript = Buffer.from(calls[0]!.args[5]!, "base64").toString("utf16le");
          expect(decodedScript).toContain("Advapi32.dll");
          expect(decodedScript).toContain("CredReadW");
          expect(decodedScript).toContain("gemini:antigravity-unified");
          expect(decodedScript).toContain("gemini:antigravity");
        }
      }),
  );

  it.effect(
    "reads Linux Secret Service via secret-tool and fails with clear message when absent",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-linux-" });
        const raw = makeModernTokenJson({ email: "linux@gmail.com", emailVerified: true });
        const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];

        const okSpawner = makeMockSpawner((cmd) =>
          Effect.sync(() => {
            calls.push({ command: cmd.command, args: cmd.args });
            return { stdout: raw, exitCode: 0 };
          }),
        );

        const ok = yield* readLocalAgyNativeCredential({
          userHome,
          platform: "linux",
          env: {},
          instanceId,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, okSpawner));
        expect(ok.source).toBe("linux-secret-service");
        expect(ok.credential.email).toBe("linux@gmail.com");
        expect(calls).toEqual([
          {
            command: "secret-tool",
            args: ["lookup", "service", "gemini", "username", "antigravity-unified"],
          },
        ]);

        const missingSpawner = makeMockSpawner(() =>
          Effect.succeed({ stdout: "secret-should-never-leak", exitCode: 1 }),
        );
        const failure = yield* readLocalAgyNativeCredential({
          userHome,
          platform: "linux",
          env: {},
          instanceId,
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, missingSpawner),
          Effect.flip,
        );
        expect(failure.detail).toBe(NO_LOCAL_AGY_LOGIN_MESSAGE);
        expect(failure.detail).not.toContain("secret-should-never-leak");
      }),
  );

  it.effect("falls back to file token if native lookup fails and file becomes available", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-fallback-" });
      const filePath = path.join(userHome, ".gemini", "antigravity-cli", "antigravity-oauth-token");
      const raw = makeModernTokenJson({ email: "fallback-file@gmail.com", emailVerified: true });

      const spawner = makeMockSpawner(() =>
        Effect.gen(function* () {
          yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
          yield* fs.writeFileString(filePath, raw);
          return { exitCode: 44 };
        }).pipe(Effect.orDie),
      );

      const result = yield* readLocalAgyNativeCredential({
        userHome,
        platform: "darwin",
        env: {},
        instanceId,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      expect(result.source).toBe("file");
      expect(result.credential.email).toBe("fallback-file@gmail.com");
    }),
  );

  it.effect("enforces timeouts on stalled native credential lookups", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-timeout-" });
      const readingStarted = yield* Deferred.make<void>();
      const stalledSpawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(4242),
            exitCode: Effect.never,
            exitStatus: Effect.never,
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.fromEffect(
              Deferred.succeed(readingStarted, undefined).pipe(Effect.andThen(Effect.never)),
            ),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );

      const fiber = yield* readLocalAgyNativeCredential({
        userHome,
        platform: "linux",
        env: {},
        instanceId,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, stalledSpawner),
        Effect.flip,
        Effect.forkChild,
      );

      yield* Deferred.await(readingStarted);
      yield* TestClock.adjust("5 seconds");
      yield* TestClock.adjust("5 seconds");
      const error = yield* Fiber.join(fiber);
      expect(error.detail).toBe(NO_LOCAL_AGY_LOGIN_MESSAGE);
    }),
  );

  it.effect(
    "imports local agy login atomically into isolated profile (both unified and legacy files) and reads back email",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-import-home-" });
        const profileDir = yield* fs.makeTempDirectoryScoped({
          prefix: "stego-agy-import-profile-",
        });
        const raw = makeModernTokenJson({ email: "imported@gmail.com", emailVerified: true });
        const spawner = makeMockSpawner(() =>
          Effect.succeed({
            stdout: Buffer.from(raw, "utf8").toString("base64"),
            exitCode: 0,
          }),
        );

        const imported = yield* importLocalAgyLoginIntoProfile({
          profileDirectory: profileDir,
          userHome,
          platform: hostPlatform === "win32" ? "win32" : "linux",
          env: hostPlatform === "win32" ? { SystemRoot: "C:\\Windows" } : {},
          instanceId,
        }).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            hostPlatform === "win32"
              ? spawner
              : makeMockSpawner(() => Effect.succeed({ stdout: raw, exitCode: 0 })),
          ),
        );

        expect(imported.email).toBe("imported@gmail.com");
        expect(imported.source).toBe(
          hostPlatform === "win32" ? "windows-credential-manager" : "linux-secret-service",
        );

        const legacySavedPath = path.join(profileDir, "antigravity-acp", "antigravity-oauth-token");
        const unifiedSavedPath = path.join(
          profileDir,
          "antigravity-acp",
          "antigravity-oauth-token-unified",
        );
        expect(yield* fs.readFileString(legacySavedPath)).toBe(raw);
        expect(yield* fs.readFileString(unifiedSavedPath)).toBe(raw);
        expect(yield* readProfileAntigravityEmail(profileDir)).toBe("imported@gmail.com");

        if (hostPlatform !== "win32") {
          expect((yield* fs.stat(legacySavedPath)).mode & 0o777).toBe(0o600);
          expect((yield* fs.stat(unifiedSavedPath)).mode & 0o777).toBe(0o600);
        }
      }),
  );

  it.effect.skipIf(hostPlatform !== "win32")(
    "handles real Windows PowerShell CredReadW 1168 (not found) cleanly",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const userHome = yield* fs.makeTempDirectoryScoped({ prefix: "stego-agy-real-win-" });
        const error = yield* readLocalAgyNativeCredential({
          userHome,
          platform: "win32",
          env: process.env,
          instanceId,
          windowsTarget: "stego:nonexistent-antigravity-test-target",
        }).pipe(Effect.flip);
        expect(error.detail).toBe(NO_LOCAL_AGY_LOGIN_MESSAGE);
      }),
  );
});
