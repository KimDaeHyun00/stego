import * as NodeNet from "node:net";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type AntigravityAuthMethod,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ProviderSendTurnInput,
  type RuntimeMode,
} from "@stego-dev/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import {
  makeAntigravityStderrHandler,
  makeAntigravityStdoutTransform,
} from "../antigravityAuthSupport.ts";
import * as AcpSessionRuntime from "@stego-dev/provider-acp/server/AcpSessionRuntime";
import {
  acpPermissionDisposition,
  unknownRecord,
  type AcpRuntimePolicy,
} from "@stego-dev/provider-acp/server/clientPolicy";
import type { AcpSessionModeState } from "@stego-dev/provider-acp/server/runtimeModel";
import { imageMimeTypeFromBytes } from "@stego-dev/shared/image";
import { T3_MCP_TOOL_NAMES } from "@stego-dev/shared/t3McpToolPresentation";
import packageJson from "../../../package.json" with { type: "json" };
import { TOOL_CALL, TOOL_SEARCH } from "../../mcp/McpToolExposure.ts";
import { normalizeAntigravitySessionUpdate } from "./AntigravityProtocol.ts";

export interface AntigravityAcpRuntimeInput extends Omit<
  AcpSessionRuntime.AcpSessionRuntimeOptions,
  | "authMethodId"
  | "authenticateEagerly"
  | "cancelBehavior"
  | "clientCapabilities"
  | "clientInfo"
  | "onStderr"
  | "resumeMethod"
  | "sessionMeta"
  | "transformSessionUpdate"
  | "transformStdout"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly onAuthorizationUrl?: (url: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  /** Serve `fs/read_text_file` from T3 instead of the agent's native reader. */
  readonly clientFileReads?: boolean;
  readonly clientCapabilities?: AcpSessionRuntime.AcpSessionRuntimeOptions["clientCapabilities"];
  /** Conversational sessions only; helpers and probes leave the system prompt untouched. */
  readonly sessionSystemPromptAppend?: string;
  readonly authMethod?: AntigravityAuthMethod;
}

function parseAntigravityVersion(version: string | null | undefined) {
  const match = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? "");
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(left: ReadonlyArray<number>, right: ReadonlyArray<number>) {
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

// `agy acp` 1.5.1 offers every model to every ACP client; older runtimes allowlist editors.
export const OPEN_MODEL_ACCESS_RELEASE = [1, 5, 1] as const;
// `agy acp` 1.5.0 steers a running turn with the next prompt; the 1.4 harness queues it.
const PROMPT_STEERING_RELEASE = [1, 5, 0] as const;

export const antigravitySteersWithPrompt = (
  initializeResult: EffectAcpSchema.InitializeResponse,
) => {
  const parsed = parseAntigravityVersion(initializeResult.agentInfo?.version);
  return parsed !== undefined && compareVersions(parsed, PROMPT_STEERING_RELEASE) >= 0;
};

/** Whether a runtime that reported its version serves Stego, not only allowlisted editors. */
export const antigravityServesStego = (version: string) => {
  const parsed = parseAntigravityVersion(version);
  return parsed === undefined || compareVersions(parsed, OPEN_MODEL_ACCESS_RELEASE) >= 0;
};

export const antigravityAppendsSystemPrompt = (
  initializeResult: EffectAcpSchema.InitializeResponse,
) => {
  const extension = initializeResult.agentCapabilities?._meta?.antigravity;
  return (
    Predicate.isObject(extension) &&
    Predicate.isObject(extension.systemPrompt) &&
    extension.systemPrompt.append === true
  );
};

export function antigravitySessionMeta(
  initializeResult: EffectAcpSchema.InitializeResponse,
  systemPromptAppend?: string,
): EffectAcpSchema.NewSessionRequest["_meta"] | undefined {
  return systemPromptAppend !== undefined && antigravityAppendsSystemPrompt(initializeResult)
    ? { antigravity: { systemPrompt: { append: systemPromptAppend } } }
    : undefined;
}

export const makeAntigravityAcpRuntime = Effect.fn("makeAntigravityAcpRuntime")(function* (
  input: AntigravityAcpRuntimeInput,
): Effect.fn.Return<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  EffectAcpErrors.AcpError,
  SecureRandom.SecureRandom | Scope.Scope
> {
  const context = yield* Layer.build(
    AcpSessionRuntime.layer({
      ...input,
      authMethodId: input.authMethod ?? "oauth-personal",
      authenticateEagerly: true,
      resumeMethod: "resume",
      cancelBehavior: "wait-for-prompt",
      // agy 1.5.22 advertises no mcpCapabilities but accepts the user's HTTP MCP servers.
      acceptsUnadvertisedHttpMcp: true,
      clientInfo: { name: "stego", title: "Stego", version: packageJson.version },
      sessionMeta: (initializeResult) =>
        antigravitySessionMeta(initializeResult, input.sessionSystemPromptAppend),
      clientCapabilities: {
        ...input.clientCapabilities,
        // Advertising writes swaps the agent's diff edits for whole-file client_edit_file.
        fs: {
          readTextFile: input.clientFileReads === true,
          writeTextFile: false,
        },
        terminal: false,
      },
      transformStdout: makeAntigravityStdoutTransform(
        input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {},
      ),
      onStderr: makeAntigravityStderrHandler(
        input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {},
      ),
      transformSessionUpdate: normalizeAntigravitySessionUpdate,
    }).pipe(
      Layer.provide(
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
      ),
    ),
  );
  return yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(Effect.provide(context));
});

export function antigravityPermissionMode(runtimeMode: RuntimeMode): string {
  switch (runtimeMode) {
    case "full-access":
      return "yolo";
    case "auto-accept-edits":
      return "auto_edit";
    case "auto":
      return "auto";
    case "approval-required":
      return "default";
  }
}

/**
 * The agy CLI rejects `yolo` and `auto_edit`, and sessions without native Auto reject `auto`.
 * Those stay in `default`, where it asks before acting and T3 answers from the live runtime
 * policy, so permission changes apply on the next turn without a restart.
 */
export function antigravitySessionMode(
  modeId: string,
  modeState: AcpSessionModeState | undefined,
): string {
  if (modeId === "auto") {
    return modeState?.availableModes.some((mode) => mode.id === "auto") === true
      ? "auto"
      : "default";
  }
  return modeId === "yolo" || modeId === "auto_edit" ? "default" : modeId;
}

// Only calls that name T3's server: before agy 1.5.8 "Running <tool>" names no server, so another
// MCP server's tool of the same name would pass.
const ANTIGRAVITY_T3_MCP_TITLE = /^Run mcp_stego_(?<tool>[A-Za-z0-9_]+)\??$/;

// call_mcp_tool is the one call whose rawInput names a server and tool; in every other call
// rawInput is the tool's own arguments.
const ANTIGRAVITY_PROXIED_MCP_TITLE = /^MCP Tool (?<tool>[A-Za-z0-9_]+)\??$/;

const antigravityT3McpTool = (
  tool: string,
  toolArgs: Record<string, unknown> | undefined,
): string | undefined => {
  if (T3_MCP_TOOL_NAMES.has(tool) || tool === TOOL_SEARCH) return tool;
  if (tool !== TOOL_CALL) return undefined;
  const target = typeof toolArgs?.name === "string" ? toolArgs.name.trim() : "";
  return target !== TOOL_SEARCH && T3_MCP_TOOL_NAMES.has(target) ? target : undefined;
};

/** The tool of T3's own server that a request is about. */
function antigravityT3McpToolOf(
  request: EffectAcpSchema.RequestPermissionRequest,
): string | undefined {
  const title = request.toolCall.title?.trim() ?? "";
  const rawInput = unknownRecord(request.toolCall.rawInput);
  const proxiedTool = ANTIGRAVITY_PROXIED_MCP_TITLE.exec(title)?.groups?.tool;
  if (proxiedTool !== undefined) {
    return rawInput?.ServerName === "stego" && rawInput.ToolName === proxiedTool
      ? antigravityT3McpTool(proxiedTool, unknownRecord(rawInput.Arguments))
      : undefined;
  }
  if (typeof rawInput?.CommandLine === "string") return undefined;
  const tool = ANTIGRAVITY_T3_MCP_TITLE.exec(title)?.groups?.tool;
  return tool === undefined ? undefined : antigravityT3McpTool(tool, rawInput);
}

/**
 * How the people of a swarm talk and share out its work, many times an hour. They reach no further
 * than the swarm its owner started, so they are never worth a question.
 */
const SWARM_MEMBER_TOOLS: ReadonlySet<string> = new Set([
  "swarm_post",
  "swarm_read",
  "swarm_status",
  "swarm_task",
  "swarm_plan",
  "swarm_add",
  "swarm_member",
  "swarm_finish",
]);

export function antigravityPermissionDisposition(
  policy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
) {
  const disposition = acpPermissionDisposition(policy, request);
  const tool = antigravityT3McpToolOf(request);
  if (tool !== undefined && SWARM_MEMBER_TOOLS.has(tool)) return "allow";
  if (disposition === "deny") return "deny";
  // T3 authorizes its own MCP server, so Auto and Auto-accept edits run it unasked, as Claude does.
  if (
    (policy.runtimeMode === "auto" || policy.runtimeMode === "auto-accept-edits") &&
    (policy.approvalPolicy === undefined || policy.approvalPolicy === "never") &&
    tool !== undefined
  ) {
    return "allow";
  }
  // agy's Auto has already reviewed what it sends; the user decides unless the sandbox forbids it.
  return policy.runtimeMode === "auto" ? "ask" : disposition;
}

/** The runtime mode an Antigravity session mode grants; the inverse of `antigravityPermissionMode`. */
export function antigravityRuntimeModeForSessionMode(modeId: string): RuntimeMode | undefined {
  switch (modeId) {
    case "yolo":
      return "full-access";
    case "auto_edit":
      return "auto-accept-edits";
    case "auto":
      return "auto";
    case "default":
      return "approval-required";
    default:
      return undefined;
  }
}

export function antigravityModelOptions(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
) {
  const model = configOptions.find((option) => option.id === "model");
  if (model?.type !== "select") return [];
  return model.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options));
}

/** Runtime 1.4 reports thinking as its own option; 1.3 encoded it in the model ID. */
export function antigravityThinkingConfig(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
) {
  const option = configOptions?.find((candidate) => candidate.category === "thought_level");
  return option?.type === "select" ? option : undefined;
}

/** The listed model agy's transcript means: it writes the thinking level into the name as well. */
export function antigravityModelWithoutThinking(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
  model: string,
) {
  const suffix = `-${antigravityThinkingConfig(configOptions)?.currentValue}`;
  return (
    antigravityModelOptions(configOptions).find((option) => `${option.value}${suffix}` === model)
      ?.value ?? model
  );
}

/**
 * The listed model a runtime 1.3 ID belongs to: 1.4 lists `gemini-3.8-flash` where 1.3 listed
 * `gemini-3.8-flash-high`. The agent still accepts a saved old ID, so pass it through; the
 * current model may have no thinking option.
 */
export function legacyAntigravityFamily(listed: ReadonlyArray<string>, model: string) {
  return listed
    .filter((family) => model.startsWith(`${family}-`))
    .toSorted((left, right) => right.length - left.length)[0];
}

function resolveAntigravityModel(input: {
  readonly configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>;
  readonly model: string | null | undefined;
  readonly defaultModel?: string | undefined;
}): string | undefined {
  const modelConfig = input.configOptions.find((option) => option.id === "model");
  const current = modelConfig?.type === "select" ? modelConfig.currentValue : undefined;
  if (input.model && input.model !== ANTIGRAVITY_DEFAULT_MODEL) return input.model;
  if (!input.defaultModel) return current;
  const listed = antigravityModelOptions(input.configOptions).map((option) => option.value);
  // A 1.3 ID also sets a thinking level, so the alias selects the family the picker shows.
  return (
    (listed.includes(input.defaultModel)
      ? input.defaultModel
      : legacyAntigravityFamily(listed, input.defaultModel)) ?? current
  );
}

/** Never replace a saved selection with the default returned by a cold resume. */
export const applyAntigravityAcpModelSelection = Effect.fn("applyAntigravityAcpModelSelection")(
  function* <E>(input: {
    readonly runtime: Pick<
      AcpSessionRuntime.AcpSessionRuntime["Service"],
      "getConfigOptions" | "setModel" | "setConfigOption"
    >;
    readonly model: string | null | undefined;
    readonly defaultModel?: string | undefined;
    readonly mapError: (cause: EffectAcpErrors.AcpError) => E;
  }): Effect.fn.Return<string | undefined, E> {
    const configOptions = yield* input.runtime.getConfigOptions;
    const modelConfig = configOptions.find((option) => option.id === "model");
    const current = modelConfig?.type === "select" ? modelConfig.currentValue : undefined;
    const resolved = resolveAntigravityModel({
      configOptions,
      model: input.model,
      defaultModel: input.defaultModel,
    });
    const explicit = Boolean(input.model) && input.model !== ANTIGRAVITY_DEFAULT_MODEL;
    if (resolved === undefined || (!explicit && resolved === current)) return current;
    const listed = antigravityModelOptions(configOptions).map((option) => option.value);
    const legacyFamily = listed.includes(resolved)
      ? undefined
      : legacyAntigravityFamily(listed, resolved);
    if (legacyFamily !== undefined) {
      yield* input.runtime
        .setConfigOption("model", resolved, { allowUnlistedValue: true })
        .pipe(Effect.mapError(input.mapError));
      return legacyFamily;
    }
    if (!listed.includes(resolved)) {
      return yield* Effect.fail(
        input.mapError(
          EffectAcpErrors.AcpRequestError.invalidParams(
            `Antigravity model '${resolved}' is unavailable for this Google account. Select an available model.`,
          ),
        ),
      );
    }
    yield* input.runtime.setModel(resolved).pipe(Effect.mapError(input.mapError));
    return resolved;
  },
);

const IMAGE_MIME_TYPES = new Set(["image/bmp", "image/jpeg", "image/png", "image/webp"]);
const AUDIO_MIME_TYPES = new Set([
  "audio/aac",
  "audio/flac",
  "audio/mp3",
  "audio/mpeg",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/ogg",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
]);
const ANTIGRAVITY_MAX_AUDIO_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/javascript",
  "application/typescript",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/x-sh",
]);
const TEXT_FILE_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".mdx",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".csv",
  ".tsv",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".html",
  ".css",
  ".scss",
  ".less",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".graphql",
  ".svelte",
  ".vue",
  ".log",
  ".diff",
  ".patch",
  ".ini",
  ".conf",
]);
const ANTIGRAVITY_MAX_TEXT_ATTACHMENT_BYTES = 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = PROVIDER_SEND_TURN_MAX_FILE_BYTES;

export const buildAntigravityPrompt = Effect.fn("buildAntigravityPrompt")(function* (input: {
  readonly input: ProviderSendTurnInput["input"];
  readonly attachments: ProviderSendTurnInput["attachments"];
  readonly resolveAttachmentPath: (
    attachment: NonNullable<ProviderSendTurnInput["attachments"]>[number],
  ) => string | null;
  readonly promptCapabilities: EffectAcpSchema.AgentCapabilities["promptCapabilities"];
}): Effect.fn.Return<
  ReadonlyArray<EffectAcpSchema.ContentBlock>,
  EffectAcpErrors.AcpError,
  FileSystem.FileSystem | Path.Path
> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const blocks: Array<EffectAcpSchema.ContentBlock> = [];
  const text = input.input?.trim();
  if (text) blocks.push({ type: "text", text });
  let totalBytes = 0;

  for (const attachment of input.attachments ?? []) {
    const isPastedText =
      attachment.type === "file" &&
      "source" in attachment &&
      attachment.source?._tag === "pasted-text";
    // The text already carries the path; keep folded pastes lazy so agents can search without embedding the whole file.
    const mimeType = attachment.mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    const image = attachment.type === "image" && IMAGE_MIME_TYPES.has(mimeType);
    const audio = attachment.type === "file" && AUDIO_MIME_TYPES.has(mimeType);
    const pdf = attachment.type === "file" && mimeType === "application/pdf";
    const textFile =
      attachment.type === "file" &&
      (mimeType.startsWith("text/") ||
        TEXT_MIME_TYPES.has(mimeType) ||
        TEXT_FILE_EXTENSIONS.has(path.extname(attachment.name).toLowerCase()));
    const isPathOnly =
      (attachment.type === "image" && (!image || input.promptCapabilities?.image !== true)) ||
      (attachment.type === "file" &&
        (isPastedText ||
          (audio
            ? input.promptCapabilities?.audio !== true
            : !(pdf || textFile) || input.promptCapabilities?.embeddedContext !== true)));
    const attachmentPath = input.resolveAttachmentPath(attachment);
    if (!attachmentPath) {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        `Invalid attachment '${attachment.name}'.`,
      );
    }
    const info = yield* fileSystem
      .stat(attachmentPath)
      .pipe(
        Effect.mapError(() =>
          EffectAcpErrors.AcpRequestError.invalidParams(
            `Could not read attachment '${attachment.name}'.`,
          ),
        ),
      );
    if (info.type !== "File") {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        `Could not read attachment '${attachment.name}'.`,
      );
    }
    if (isPathOnly) continue;
    const size = Number(info.size);
    const limit = image
      ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
      : audio
        ? ANTIGRAVITY_MAX_AUDIO_ATTACHMENT_BYTES
        : pdf
          ? MAX_TOTAL_ATTACHMENT_BYTES
          : ANTIGRAVITY_MAX_TEXT_ATTACHMENT_BYTES;
    if (
      attachment.type === "file" &&
      (size > limit || totalBytes + size > MAX_TOTAL_ATTACHMENT_BYTES)
    ) {
      continue;
    }
    totalBytes += size;
    if (size > limit || totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        `Image '${attachment.name}' is too large. Antigravity accepts images up to 10 MiB and 50 MiB of native attachments per message.`,
      );
    }
    const uri = yield* path.toFileUrl(attachmentPath).pipe(
      Effect.map((url) => url.href),
      Effect.mapError(() =>
        EffectAcpErrors.AcpRequestError.invalidParams(`Invalid attachment '${attachment.name}'.`),
      ),
    );
    if (pdf) {
      blocks.push({ type: "resource_link", uri, name: attachment.name, mimeType, size });
      continue;
    }
    const bytes = yield* fileSystem.stream(attachmentPath, { bytesToRead: limit + 1 }).pipe(
      Stream.runCollect,
      Effect.map((chunks) => Buffer.concat(chunks)),
      Effect.mapError(() =>
        EffectAcpErrors.AcpRequestError.invalidParams(
          `Could not read attachment '${attachment.name}'.`,
        ),
      ),
    );
    totalBytes += bytes.length - size;
    if (bytes.length > limit || totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      return yield* EffectAcpErrors.AcpRequestError.invalidParams(
        `Attachment '${attachment.name}' changed while being read and is too large.`,
      );
    }
    if (image) {
      blocks.push({
        type: "image",
        data: Buffer.from(bytes).toString("base64"),
        mimeType: imageMimeTypeFromBytes(bytes) ?? mimeType,
      });
    } else if (audio) {
      blocks.push({ type: "audio", data: Buffer.from(bytes).toString("base64"), mimeType });
    } else {
      const encoding =
        bytes[0] === 0xff && bytes[1] === 0xfe
          ? "UTF-16LE"
          : bytes[0] === 0xfe && bytes[1] === 0xff
            ? "UTF-16BE"
            : "UTF-8";
      const decoded = Option.liftThrowable((data: Uint8Array) =>
        new TextDecoder(encoding, { fatal: true }).decode(data),
      )(bytes);
      // Other encodings and binary data stay path-only so the agent reads them with its own tools.
      if (Option.isNone(decoded) || decoded.value.includes("\0")) {
        totalBytes -= bytes.length;
        continue;
      }
      blocks.push({ type: "resource", resource: { uri, mimeType, text: decoded.value } });
    }
  }
  if (blocks.length === 0) {
    return yield* EffectAcpErrors.AcpRequestError.invalidParams(
      "A turn requires text or supported attachments.",
    );
  }
  return blocks;
});

const decodeAntigravityMcpConfig = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      mcpServers: Schema.Record(
        Schema.String,
        Schema.Struct({
          disabled: Schema.optional(Schema.Boolean),
          url: Schema.optional(Schema.NullOr(Schema.String)),
          serverUrl: Schema.optional(Schema.NullOr(Schema.String)),
          httpUrl: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    }),
  ),
);

const LOOPBACK_TCP_PROBE_TIMEOUT_MS = 150;
const LOOPBACK_PROBE_CIRCUIT_TTL_MS = 60_000;

interface LoopbackHttpTarget {
  readonly host: string;
  readonly port: number;
  readonly key: string;
}

interface LoopbackCircuitBreakerEntry {
  readonly failedAt: number;
  readonly configMtimeMs: number | undefined;
  readonly targetKey: string;
}

function parseLoopbackHttpTarget(server: {
  readonly url?: string | null | undefined;
  readonly serverUrl?: string | null | undefined;
  readonly httpUrl?: string | null | undefined;
}): LoopbackHttpTarget | undefined {
  const rawUrl = (server.url ?? server.serverUrl ?? server.httpUrl)?.trim();
  if (!rawUrl) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return undefined;
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return undefined;
  return { host, port, key: `${host}:${port}` };
}

const probeLoopbackTcpPort = (target: LoopbackHttpTarget): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    let settled = false;
    const socket = NodeNet.createConnection({
      host: target.host,
      port: target.port,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 50,
    });
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.removeAllListeners();
      socket.destroy();
      resume(Effect.succeed(reachable));
    };
    socket.setTimeout(LOOPBACK_TCP_PROBE_TIMEOUT_MS, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    return Effect.sync(() => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.removeAllListeners();
      socket.destroy();
    });
  });

/** Folders of servers that were waited for in vain, with the start of the agy process they missed. */
const absentServers = new Map<string, number>();

/** Loopback HTTP servers that recently failed a TCP probe, keyed by profile MCP folder. */
const loopbackCircuitBreaker = new Map<string, LoopbackCircuitBreakerEntry>();

function isLoopbackCircuitOpen(
  entry: LoopbackCircuitBreakerEntry | undefined,
  now: number,
  configMtimeMs: number | undefined,
  targetKey: string,
): boolean {
  return (
    entry !== undefined &&
    entry.targetKey === targetKey &&
    entry.configMtimeMs === configMtimeMs &&
    now >= entry.failedAt &&
    now - entry.failedAt < LOOPBACK_PROBE_CIRCUIT_TTL_MS
  );
}

/**
 * Wait for `agy` to finish listing tools from `config/mcp_config.json` before the first prompt.
 * Loopback HTTP servers are TCP-probed upfront with a 60s circuit-breaker (invalidated on config
 * mtime change) so offline local daemons skip the 5s polling cap.
 */
export const waitForAntigravityProfileMcpServers = Effect.fn("waitForAntigravityProfileMcpServers")(
  function* (profileDirectory: string, spawnedAt: number) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const configPath = path.join(profileDirectory, "config", "mcp_config.json");
    const config = yield* fs
      .readFileString(configPath)
      .pipe(Effect.flatMap(decodeAntigravityMcpConfig), Effect.option);
    if (Option.isNone(config)) return;
    const enabledServers = Object.entries(config.value.mcpServers)
      .filter(([, server]) => server.disabled !== true)
      .map(([name, server]) => ({
        folder: path.join(profileDirectory, "antigravity-acp", "mcp", name),
        loopbackTarget: parseLoopbackHttpTarget(server),
      }));
    const hasLoopbackServers = enabledServers.some((entry) => entry.loopbackTarget !== undefined);
    let candidateFolders: ReadonlyArray<string>;
    if (hasLoopbackServers) {
      const now = yield* Clock.currentTimeMillis;
      const configMtimeMs = yield* fs.stat(configPath).pipe(
        Effect.map((info) =>
          Option.getOrUndefined(Option.map(info.mtime, (mtime) => mtime.getTime())),
        ),
        Effect.orElseSucceed(() => undefined),
      );
      const checked = yield* Effect.forEach(
        enabledServers,
        (entry) => {
          const target = entry.loopbackTarget;
          if (target === undefined) {
            loopbackCircuitBreaker.delete(entry.folder);
            return Effect.succeed(entry.folder);
          }
          if (
            isLoopbackCircuitOpen(
              loopbackCircuitBreaker.get(entry.folder),
              now,
              configMtimeMs,
              target.key,
            )
          ) {
            return Effect.undefined;
          }
          return probeLoopbackTcpPort(target).pipe(
            Effect.map((reachable) => {
              if (reachable) {
                loopbackCircuitBreaker.delete(entry.folder);
                return entry.folder;
              }
              loopbackCircuitBreaker.set(entry.folder, {
                failedAt: now,
                configMtimeMs,
                targetKey: target.key,
              });
              return undefined;
            }),
          );
        },
        { concurrency: "unbounded" },
      );
      candidateFolders = checked.filter((folder): folder is string => folder !== undefined);
    } else {
      for (const entry of enabledServers) loopbackCircuitBreaker.delete(entry.folder);
      candidateFolders = enabledServers.map((entry) => entry.folder);
    }
    const loadedSince = (folder: string, startedAt: number) =>
      fs.stat(folder).pipe(
        Effect.map((info) => Option.exists(info.mtime, (mtime) => mtime.getTime() >= startedAt)),
        Effect.orElseSucceed(() => false),
      );
    let missing = yield* Effect.filter(candidateFolders, (folder) => {
      const missedAt = absentServers.get(folder);
      return missedAt === undefined ? Effect.succeed(true) : loadedSince(folder, missedAt);
    });
    for (const folder of missing) absentServers.delete(folder);
    if (missing.length === 0) return;
    yield* Effect.suspend(() =>
      Effect.filter(missing, (folder) =>
        Effect.map(loadedSince(folder, spawnedAt), (ready) => !ready),
      ),
    ).pipe(
      Effect.tap((left) => Effect.sync(() => (missing = left))),
      Effect.repeat({
        schedule: Schedule.spaced("100 millis"),
        while: (left) => left.length > 0,
      }),
      Effect.timeoutOption("5 seconds"),
    );
    for (const folder of missing) absentServers.set(folder, spawnedAt);
  },
);
