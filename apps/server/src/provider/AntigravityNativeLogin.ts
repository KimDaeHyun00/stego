import { ProviderInstanceId, ProviderSetupError } from "@stego-dev/contracts";
import { collectUint8StreamText } from "@stego-dev/provider-core/server/collectStreamText";
import { writeFileStringAtomically } from "@stego-dev/shared/atomicWrite";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export const ANTIGRAVITY_IMPORT_LOCAL_METHOD_ID = "import-local-agy";
export const NO_LOCAL_AGY_LOGIN_MESSAGE =
  'No local agy CLI login was found. Sign in with `agy` in your terminal first, or use "Sign in with Google".';

const MAX_CREDENTIAL_BYTES = 64 * 1024;
const MAX_KEYRING_ENCODED_BYTES = MAX_CREDENTIAL_BYTES * 2 + 64;
const MAX_NATIVE_STDOUT_BYTES = 256 * 1024;
const MAX_EMAIL_LENGTH = 320;
const LEGACY_TOKEN_FILE_NAME = "antigravity-oauth-token";
const UNIFIED_TOKEN_FILE_NAME = "antigravity-oauth-token-unified";
const TOKEN_FILE_NAMES = [UNIFIED_TOKEN_FILE_NAME, LEGACY_TOKEN_FILE_NAME] as const;
const NATIVE_SERVICE = "gemini";
// `agy` 1.6+ stores unified OAuth credentials under `antigravity-unified`; 1.5 used `antigravity`.
const NATIVE_ACCOUNTS = ["antigravity-unified", "antigravity"] as const;
const WINDOWS_NATIVE_TARGETS = NATIVE_ACCOUNTS.map(
  (account) => `${NATIVE_SERVICE}:${account}`,
) as ReadonlyArray<string>;
const DEFAULT_INSTANCE_ID = ProviderInstanceId.make("antigravity");

const MACOS_KEYCHAIN_TIMEOUT = "15 seconds";
const WINDOWS_CREDENTIAL_TIMEOUT = "10 seconds";
const LINUX_SECRET_TOOL_TIMEOUT = "5 seconds";

const FILE_STORE_ENV_KEYS: ReadonlySet<string> = new Set([
  "SSH_CONNECTION",
  "SSH_TTY",
  "SSH_CLIENT",
  "WSL_DISTRO_NAME",
  "WSL_INTEROP",
]);

const GOOGLE_ISSUERS: ReadonlySet<string> = new Set([
  "accounts.google.com",
  "https://accounts.google.com",
]);

export type LocalAgyCredentialSource =
  | "file"
  | "macos-keychain"
  | "windows-credential-manager"
  | "linux-secret-service";

export interface ParsedAntigravityToken {
  readonly contents: string;
  readonly format: "modern" | "legacy";
  readonly authMethod: string;
  readonly accessToken: string;
  readonly refreshToken: string | undefined;
  readonly idToken: string | undefined;
  readonly expiry: string | undefined;
  readonly email: string | undefined;
  readonly subject: string | undefined;
}

export interface LocalAgyNativeCredential {
  readonly credential: ParsedAntigravityToken;
  readonly source: LocalAgyCredentialSource;
}

interface GoogleIdentityClaims {
  readonly subject: string;
  readonly email: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeStrictUtf8(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength > MAX_CREDENTIAL_BYTES) {
    return undefined;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function isWellFormedUtf8String(value: string): boolean {
  const bytes = Buffer.from(value, "utf8");
  return bytes.byteLength <= MAX_CREDENTIAL_BYTES && bytes.toString("utf8") === value;
}

function isDisplayEmail(email: string): boolean {
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH || /\s/u.test(email)) {
    return false;
  }
  let atIndex = -1;
  for (let index = 0; index < email.length; index += 1) {
    const code = email.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return false;
    }
    if (code === 0x40) {
      if (atIndex !== -1) {
        return false;
      }
      atIndex = index;
    }
  }
  return atIndex > 0 && atIndex < email.length - 1;
}

function readGoogleIdentityFromIdToken(idToken: unknown): GoogleIdentityClaims | undefined {
  if (typeof idToken !== "string") {
    return undefined;
  }
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    return undefined;
  }
  const payload = parts[1];
  if (!payload || !/^[\w-]+$/u.test(payload) || payload.length % 4 === 1) {
    return undefined;
  }
  const decoded = decodeStrictUtf8(Buffer.from(payload, "base64url"));
  if (decoded === undefined) {
    return undefined;
  }
  let claims: unknown;
  try {
    claims = JSON.parse(decoded);
  } catch {
    return undefined;
  }
  if (
    !isRecord(claims) ||
    typeof claims.iss !== "string" ||
    !GOOGLE_ISSUERS.has(claims.iss) ||
    typeof claims.sub !== "string"
  ) {
    return undefined;
  }
  const subject = claims.sub.trim();
  if (!subject) {
    return undefined;
  }
  const verifiedEmail =
    claims.email_verified === true && typeof claims.email === "string"
      ? claims.email.trim()
      : undefined;
  return {
    subject,
    email: verifiedEmail && isDisplayEmail(verifiedEmail) ? verifiedEmail : undefined,
  };
}

function readDisplayEmailFallback(
  root: Record<string, unknown>,
  token: Record<string, unknown>,
): string | undefined {
  const candidate = root.id_token_email ?? token.id_token_email;
  if (typeof candidate !== "string") {
    return undefined;
  }
  const email = candidate.trim();
  return isDisplayEmail(email) ? email : undefined;
}

/**
 * Decodes `go-keyring-base64:` and `go-keyring-encoded:` values emitted by Go keyring libraries.
 * Returns `undefined` when the payload exceeds bounds, is malformed, or is not valid UTF-8.
 */
export function decodeGoKeyringValue(value: string): string | undefined {
  if (Buffer.byteLength(value, "utf8") > MAX_KEYRING_ENCODED_BYTES) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.startsWith("go-keyring-base64:")) {
    const encoded = trimmed.slice("go-keyring-base64:".length);
    if (!encoded) {
      return undefined;
    }
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) {
      return undefined;
    }
    return decodeStrictUtf8(bytes);
  }
  if (trimmed.startsWith("go-keyring-encoded:")) {
    const encoded = trimmed.slice("go-keyring-encoded:".length);
    if (!/^(?:[\da-f]{2})+$/iu.test(encoded)) {
      return undefined;
    }
    return decodeStrictUtf8(Buffer.from(encoded, "hex"));
  }
  return isWellFormedUtf8String(trimmed) ? trimmed : undefined;
}

function stripTrailingNuls(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0) {
    end -= 1;
  }
  return value.slice(0, end);
}

function decodeUtf16LeBlob(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength === 0 || bytes.byteLength % 2 !== 0) {
    return undefined;
  }
  try {
    const text = stripTrailingNuls(
      new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true }).decode(bytes),
    );
    return text.length > 0 && !text.includes("\0") ? text : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Safely decodes raw bytes returned by Windows `CredReadW` (`CredentialBlob`), handling both
 * UTF-8 and UTF-16LE encodings (with or without BOM / trailing NULs).
 */
export function decodeWindowsCredentialBlob(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_KEYRING_ENCODED_BYTES) {
    return undefined;
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeUtf16LeBlob(bytes.subarray(2));
  }
  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (!utf8.includes("\0")) {
      return utf8;
    }
    if (bytes.byteLength % 2 === 0) {
      return decodeUtf16LeBlob(bytes);
    }
    const trimmed = stripTrailingNuls(utf8);
    return trimmed.includes("\0") ? undefined : trimmed;
  } catch {
    return bytes.byteLength % 2 === 0 ? decodeUtf16LeBlob(bytes) : undefined;
  }
}

/**
 * Validates and parses an Antigravity OAuth token JSON document (both modern and legacy formats)
 * and extracts the Google account email locally without making any network calls.
 */
export function parseAntigravityTokenContents(raw: string): ParsedAntigravityToken | undefined {
  if (!isWellFormedUtf8String(raw)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const legacy = !("token" in parsed) && !("auth_method" in parsed);
  const token = legacy ? parsed : parsed.token;
  const authMethod = parsed.auth_method ?? "";
  if (
    typeof authMethod !== "string" ||
    !isRecord(token) ||
    typeof token.access_token !== "string" ||
    !token.access_token.trim()
  ) {
    return undefined;
  }
  const refreshToken =
    typeof token.refresh_token === "string" && token.refresh_token.trim()
      ? token.refresh_token
      : undefined;
  const idToken =
    typeof parsed.id_token === "string"
      ? parsed.id_token
      : typeof token.id_token === "string"
        ? token.id_token
        : undefined;
  const expiry = typeof token.expiry === "string" && token.expiry.trim() ? token.expiry : undefined;
  const identity = readGoogleIdentityFromIdToken(idToken);
  const email = identity ? identity.email : readDisplayEmailFallback(parsed, token);

  return {
    contents: raw,
    format: legacy ? "legacy" : "modern",
    authMethod,
    accessToken: token.access_token,
    refreshToken,
    idToken,
    expiry,
    email,
    subject: identity?.subject,
  };
}

function isTruthyForceFileStorage(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

export function forcesAntigravityFileStore(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): boolean {
  for (const [key, value] of Object.entries(env)) {
    const normalizedKey = platform === "win32" ? key.toUpperCase() : key;
    if (FILE_STORE_ENV_KEYS.has(normalizedKey) && Boolean(value?.trim())) {
      return true;
    }
    if (
      (platform === "win32" ? normalizedKey : key) === "AGY_ACP_FORCE_FILE_STORAGE" &&
      isTruthyForceFileStorage(value)
    ) {
      return true;
    }
  }
  return false;
}

function profileTokenPaths(path: Path.Path, profileDirectory: string): ReadonlyArray<string> {
  return TOKEN_FILE_NAMES.map((fileName) =>
    path.join(profileDirectory, "antigravity-acp", fileName),
  );
}

function localCliTokenPaths(path: Path.Path, userHome: string): ReadonlyArray<string> {
  return TOKEN_FILE_NAMES.map((fileName) =>
    path.join(userHome, ".gemini", "antigravity-cli", fileName),
  );
}

const readTokenFile = Effect.fn("AntigravityNativeLogin.readTokenFile")(function* (
  filePath: string,
): Effect.fn.Return<ParsedAntigravityToken | undefined, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  return yield* Effect.gen(function* () {
    const info = yield* fs.stat(filePath);
    if (info.type !== "File" || BigInt(info.size) > BigInt(MAX_CREDENTIAL_BYTES)) {
      return undefined;
    }
    const bytes = yield* fs.readFile(filePath);
    const decoded = decodeStrictUtf8(bytes);
    if (decoded === undefined) {
      return undefined;
    }
    return parseAntigravityTokenContents(decoded);
  }).pipe(Effect.orElseSucceed(() => undefined));
});

const readFirstValidTokenFile = Effect.fn("AntigravityNativeLogin.readFirstValidTokenFile")(
  function* (
    filePaths: ReadonlyArray<string>,
  ): Effect.fn.Return<ParsedAntigravityToken | undefined, never, FileSystem.FileSystem> {
    for (const filePath of filePaths) {
      const parsed = yield* readTokenFile(filePath);
      if (parsed !== undefined) {
        return parsed;
      }
    }
    return undefined;
  },
);

/**
 * Reads the Google account email from an isolated profile's `antigravity-oauth-token(-unified)`
 * file. Performs local file I/O only (never accesses OS keychains or network) and returns
 * `undefined` when the file is absent, unreadable, or invalid.
 */
export const readProfileAntigravityEmail = Effect.fn("readProfileAntigravityEmail")(function* (
  profileDirectory: string,
): Effect.fn.Return<string | undefined, never, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  const parsed = yield* readFirstValidTokenFile(profileTokenPaths(path, profileDirectory));
  return parsed?.email;
});

/** Removes copied/stored OAuth token files from an isolated Antigravity profile on sign-out. */
export const clearProfileAntigravityTokens = Effect.fn("clearProfileAntigravityTokens")(function* (
  profileDirectory: string,
): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const tokenPath of profileTokenPaths(path, profileDirectory)) {
    yield* fs.remove(tokenPath, { force: true }).pipe(Effect.ignore);
  }
});

function buildWindowsCredReadScript(targets: ReadonlyArray<string>): string {
  const targetLiterals = targets.map((target) => `'${target.replaceAll("'", "''")}'`).join(", ");
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "$code = @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class StegoAgyCredReader {",
    "  [StructLayout(LayoutKind.Sequential)]",
    "  private struct CREDENTIAL {",
    "    public uint Flags;",
    "    public uint Type;",
    "    public IntPtr TargetName;",
    "    public IntPtr Comment;",
    "    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;",
    "    public uint CredentialBlobSize;",
    "    public IntPtr CredentialBlob;",
    "    public uint Persist;",
    "    public uint AttributeCount;",
    "    public IntPtr Attributes;",
    "    public IntPtr TargetAlias;",
    "    public IntPtr UserName;",
    "  }",
    '  [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]',
    "  private static extern bool CredRead(string target, uint type, uint flags, out IntPtr credentialPtr);",
    '  [DllImport("Advapi32.dll", EntryPoint = "CredFree", SetLastError = true)]',
    "  private static extern void CredFree(IntPtr buffer);",
    "  public static string ReadBase64(string target, out int errorCode) {",
    "    IntPtr ptr;",
    "    if (!CredRead(target, 1, 0, out ptr)) {",
    "      errorCode = Marshal.GetLastWin32Error();",
    "      return null;",
    "    }",
    "    try {",
    "      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));",
    "      errorCode = 0;",
    '      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) return "";',
    `      if (cred.CredentialBlobSize > ${MAX_KEYRING_ENCODED_BYTES}) { errorCode = -1; return null; }`,
    "      byte[] blob = new byte[cred.CredentialBlobSize];",
    "      Marshal.Copy(cred.CredentialBlob, blob, 0, (int)cred.CredentialBlobSize);",
    "      return Convert.ToBase64String(blob);",
    "    } finally {",
    "      CredFree(ptr);",
    "    }",
    "  }",
    "}",
    "'@",
    "if (-not ([System.Management.Automation.PSTypeName]'StegoAgyCredReader').Type) {",
    "  Add-Type -TypeDefinition $code",
    "}",
    `$targets = @(${targetLiterals})`,
    "$lastErr = 1168",
    "foreach ($target in $targets) {",
    "  $err = 0",
    "  $b64 = [StegoAgyCredReader]::ReadBase64($target, [ref]$err)",
    "  if ($err -eq 0 -and $null -ne $b64 -and $b64.Length -gt 0) {",
    "    [Console]::Out.Write($b64)",
    "    exit 0",
    "  }",
    "  $lastErr = $err",
    "}",
    "if ($lastErr -eq 1168) { exit 44 }",
    "exit 1",
  ].join("\n");
}

function resolveWindowsPowerShellExecutable(env: NodeJS.ProcessEnv): string {
  const systemRoot = Object.entries(env)
    .find(([key]) => key.toUpperCase() === "SYSTEMROOT")?.[1]
    ?.trim();
  if (systemRoot) {
    return `${systemRoot.replace(/[\\/]+$/u, "")}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  }
  return "powershell.exe";
}

const runNativeCredentialCommand = Effect.fn("AntigravityNativeLogin.runNativeCredentialCommand")(
  function* (input: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly env: NodeJS.ProcessEnv;
    readonly timeout: "5 seconds" | "10 seconds" | "15 seconds";
  }): Effect.fn.Return<string | undefined, never, ChildProcessSpawner.ChildProcessSpawner> {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(input.command, input.args, {
          env: input.env,
          extendEnv: false,
          shell: false,
          stdin: "ignore",
          forceKillAfter: "1 second",
        }),
      );
      const [stdout, , exitCode] = yield* Effect.all(
        [
          collectUint8StreamText({ stream: child.stdout, maxBytes: MAX_NATIVE_STDOUT_BYTES }),
          Stream.runDrain(child.stderr),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (Number(exitCode) !== 0 || stdout.truncated) {
        return undefined;
      }
      return stdout.text;
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(input.timeout),
      Effect.map(Option.getOrUndefined),
      // Never propagate child stdout/stderr or raw secret output into errors or logs.
      Effect.orElseSucceed(() => undefined),
    );
  },
);

const readNativeOsStoreCredential = Effect.fn("AntigravityNativeLogin.readNativeOsStoreCredential")(
  function* (input: {
    readonly platform: NodeJS.Platform;
    readonly env: NodeJS.ProcessEnv;
    readonly windowsTargets: ReadonlyArray<string>;
  }): Effect.fn.Return<
    LocalAgyNativeCredential | undefined,
    never,
    ChildProcessSpawner.ChildProcessSpawner
  > {
    if (input.platform === "darwin") {
      for (const account of NATIVE_ACCOUNTS) {
        const stdout = yield* runNativeCredentialCommand({
          command: "/usr/bin/security",
          args: ["find-generic-password", "-s", NATIVE_SERVICE, "-a", account, "-w"],
          env: input.env,
          timeout: MACOS_KEYCHAIN_TIMEOUT,
        });
        if (stdout === undefined) {
          continue;
        }
        const decoded = decodeGoKeyringValue(stdout);
        const credential =
          decoded === undefined ? undefined : parseAntigravityTokenContents(decoded);
        if (credential !== undefined) {
          return { credential, source: "macos-keychain" };
        }
      }
      return undefined;
    }

    if (input.platform === "win32") {
      const script = buildWindowsCredReadScript(input.windowsTargets);
      const encodedCommand = Buffer.from(script, "utf16le").toString("base64");
      const stdout = yield* runNativeCredentialCommand({
        command: resolveWindowsPowerShellExecutable(input.env),
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-EncodedCommand",
          encodedCommand,
        ],
        env: input.env,
        timeout: WINDOWS_CREDENTIAL_TIMEOUT,
      });
      if (stdout === undefined) {
        return undefined;
      }
      const trimmed = stdout.trim();
      if (!trimmed || !/^[A-Za-z0-9+/=]+$/u.test(trimmed)) {
        return undefined;
      }
      const rawBytes = Buffer.from(trimmed, "base64");
      if (rawBytes.toString("base64") !== trimmed) {
        return undefined;
      }
      const text = decodeWindowsCredentialBlob(rawBytes);
      const decoded = text === undefined ? undefined : decodeGoKeyringValue(text);
      const credential = decoded === undefined ? undefined : parseAntigravityTokenContents(decoded);
      return credential ? { credential, source: "windows-credential-manager" } : undefined;
    }

    if (input.platform === "linux") {
      for (const account of NATIVE_ACCOUNTS) {
        const stdout = yield* runNativeCredentialCommand({
          command: "secret-tool",
          args: ["lookup", "service", NATIVE_SERVICE, "username", account],
          env: input.env,
          timeout: LINUX_SECRET_TOOL_TIMEOUT,
        });
        if (stdout === undefined) {
          continue;
        }
        const decoded = decodeGoKeyringValue(stdout);
        const credential =
          decoded === undefined ? undefined : parseAntigravityTokenContents(decoded);
        if (credential !== undefined) {
          return { credential, source: "linux-secret-service" };
        }
      }
      return undefined;
    }

    return undefined;
  },
);

/**
 * Reads the user's existing local `agy` CLI login on demand (must only be invoked by an explicit
 * user import action, never during background probes).
 */
export const readLocalAgyNativeCredential = Effect.fn("readLocalAgyNativeCredential")(
  function* (input: {
    readonly userHome: string;
    readonly platform: NodeJS.Platform;
    readonly env: NodeJS.ProcessEnv;
    readonly instanceId?: ProviderInstanceId;
    readonly windowsTarget?: string;
  }): Effect.fn.Return<
    LocalAgyNativeCredential,
    ProviderSetupError,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    const path = yield* Path.Path;
    const instanceId = input.instanceId ?? DEFAULT_INSTANCE_ID;
    const filePaths = localCliTokenPaths(path, input.userHome);
    const notFound = () =>
      new ProviderSetupError({
        instanceId,
        operation: "start",
        detail: NO_LOCAL_AGY_LOGIN_MESSAGE,
      });

    if (forcesAntigravityFileStore(input.env, input.platform)) {
      const fileCredential = yield* readFirstValidTokenFile(filePaths);
      if (fileCredential !== undefined) {
        return { credential: fileCredential, source: "file" };
      }
      return yield* notFound();
    }

    // On desktop hosts without forced file storage, prefer the live OS credential store so a
    // stale leftover file does not mask a newer `agy` sign-in; fall back to local files if absent.
    const nativeCredential = yield* readNativeOsStoreCredential({
      platform: input.platform,
      env: input.env,
      windowsTargets: input.windowsTarget ? [input.windowsTarget] : WINDOWS_NATIVE_TARGETS,
    });
    if (nativeCredential !== undefined) {
      return nativeCredential;
    }

    const fallbackFileCredential = yield* readFirstValidTokenFile(filePaths);
    if (fallbackFileCredential !== undefined) {
      return { credential: fallbackFileCredential, source: "file" };
    }

    return yield* notFound();
  },
);

/**
 * Copies the user's existing local `agy` CLI login into an isolated Stego Antigravity profile
 * atomically with owner-only permissions on POSIX hosts. Writes both the unified (`agy` 1.6+) and
 * legacy (`agy` 1.5) token filenames so either runtime version recognizes the imported sign-in.
 */
export const importLocalAgyLoginIntoProfile = Effect.fn("importLocalAgyLoginIntoProfile")(
  function* (input: {
    readonly profileDirectory: string;
    readonly userHome: string;
    readonly platform: NodeJS.Platform;
    readonly env: NodeJS.ProcessEnv;
    readonly instanceId?: ProviderInstanceId;
    readonly windowsTarget?: string;
  }): Effect.fn.Return<
    { readonly email?: string | undefined; readonly source: LocalAgyCredentialSource },
    ProviderSetupError,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const instanceId = input.instanceId ?? DEFAULT_INSTANCE_ID;
    const { credential, source } = yield* readLocalAgyNativeCredential({
      userHome: input.userHome,
      platform: input.platform,
      env: input.env,
      instanceId,
      ...(input.windowsTarget ? { windowsTarget: input.windowsTarget } : {}),
    });

    const targetPaths = profileTokenPaths(path, input.profileDirectory);
    const targetDir = path.dirname(targetPaths[0]!);

    yield* Effect.gen(function* () {
      yield* fs.makeDirectory(targetDir, { recursive: true, mode: 0o700 });
      if (input.platform !== "win32") {
        yield* fs.chmod(targetDir, 0o700);
      }
      for (const targetPath of targetPaths) {
        yield* writeFileStringAtomically({
          filePath: targetPath,
          contents: credential.contents,
        }).pipe(Effect.provideService(HostProcess.Platform, input.platform));
        if (input.platform !== "win32") {
          yield* fs.chmod(targetPath, 0o600);
        }
      }
    }).pipe(
      Effect.mapError(
        () =>
          new ProviderSetupError({
            instanceId,
            operation: "start",
            detail:
              "Could not save the imported local agy CLI login into the isolated Antigravity profile.",
          }),
      ),
    );

    return {
      ...(credential.email ? { email: credential.email } : {}),
      source,
    };
  },
);
