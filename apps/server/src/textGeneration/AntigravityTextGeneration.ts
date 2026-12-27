import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ProviderSetupError,
  TextGenerationError,
} from "@stego-dev/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { type AcpError, AcpRequestError } from "effect-acp/errors";

import {
  antigravityThinkingConfig,
  applyAntigravityAcpModelSelection,
} from "../provider/acp/AntigravityAcpSupport.ts";
import {
  readAntigravityDetachedChildrenAtWork,
  readAntigravityHelperReports,
  readAntigravityPendingReply,
} from "../provider/acp/AntigravityChildWork.ts";
import { removeAntigravitySessionFiles } from "../provider/acp/AntigravitySessionFiles.ts";
import { watchAntigravityPromptOutcome } from "../provider/acp/AntigravityTurnOutcome.ts";
import {
  ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE,
  isAntigravitySignInRequiredError,
} from "../provider/antigravityAuthSupport.ts";
import type * as AcpSessionRuntime from "@stego-dev/provider-acp/server/AcpSessionRuntime";
import { unknownRecord } from "@stego-dev/provider-acp/server/clientPolicy";
import { collectSessionConfigOptionValues } from "@stego-dev/provider-acp/server/runtimeModel";
import type { ProviderInstance } from "@stego-dev/provider-core/server/driver";
import { USED_UP_TEXT } from "@stego-dev/shared/usageLimits";
import * as TextGenerationOperations from "@stego-dev/provider-core/server/textGenerationOperations";

const ANTIGRAVITY_TIMEOUT_MS = 180_000;
const ANTIGRAVITY_IMAGE_TIMEOUT_MS = 5 * 60_000;
const MAX_OUTPUT_CHARS = 128_000;
const isTextGenerationError = Schema.is(TextGenerationError);
const isProviderSetupError = Schema.is(ProviderSetupError);
const isNativeSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));
// The agent hands a picture to a helper of its own. The whole title, because an MCP server's tool
// can have the same name: those read "Run mcp_<server>_<tool>?" or "MCP Tool <tool>?".
const DRAWING_TOOL = /^Run (?:invoke_subagent|generate_image)\??$/;
const PICTURE_FILE = /\.(?:png|jpe?g)$/i;
const Configuration = Schema.Record(Schema.String, Schema.Unknown);
const decodeConfiguration = Schema.decodeEffect(Schema.fromJsonString(Configuration));
const decodeConfigurationObject = Schema.decodeUnknownEffect(Configuration);

type AntigravityTextRuntime = Pick<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  | "start"
  | "setMode"
  | "getConfigOptions"
  | "getEvents"
  | "setModel"
  | "setConfigOption"
  | "prompt"
  | "cancel"
  | "handleSessionUpdate"
  | "handleRequestPermission"
  | "handleElicitation"
  | "handleReadTextFile"
  | "handleWriteTextFile"
  | "handleCreateTerminal"
  | "handleTerminalOutput"
  | "handleTerminalWaitForExit"
  | "handleTerminalKill"
  | "handleTerminalRelease"
  | "handleUnknownExtRequest"
>;

export interface AntigravityTextGenerationOptions {
  readonly profileDirectory: string;
  readonly defaultModel?: Effect.Effect<string | undefined>;
  readonly makeRuntime: (
    cwd: string,
  ) => Effect.Effect<AntigravityTextRuntime, AcpError | ProviderSetupError, Scope.Scope>;
  readonly withProcess: <A, E, R>(
    stop: Effect.Effect<void>,
    task: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ProviderSetupError, R | Scope.Scope>;
}

/** Global hooks and MCP servers can run before a helper can deny a tool request. */
export const isAntigravityTextGenerationAvailable = Effect.fn(
  "isAntigravityTextGenerationAvailable",
)(function* (profileDirectory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const name of ["hooks.json", "mcp_config.json"]) {
    const configurationPath = path.join(profileDirectory, "config", name);
    if (!(yield* fs.exists(configurationPath))) {
      continue;
    }
    const info = yield* fs.stat(configurationPath);
    if (info.type !== "File" || info.size > 64_000n) {
      return false;
    }
    // CLI 1.5.8 writes a 0-byte mcp_config.json before any server exists.
    const empty = yield* fs.readFileString(configurationPath).pipe(
      Effect.flatMap((text) =>
        text.trim().length === 0
          ? Effect.succeed(true)
          : decodeConfiguration(text).pipe(
              Effect.flatMap((configuration) =>
                decodeConfigurationObject(
                  configuration[name === "hooks.json" ? "hooks" : "mcpServers"] ?? configuration,
                ),
              ),
              Effect.map((configuration) => Object.keys(configuration).length === 0),
            ),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (!empty) return false;
  }
  return true;
});

export const makeAntigravityTextGeneration = Effect.fn("makeAntigravityTextGeneration")(function* (
  options: AntigravityTextGenerationOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hasOnlyRuntimeDirectories = Effect.fn(
    "AntigravityTextGeneration.hasOnlyRuntimeDirectories",
  )(function* (cwd: string) {
    const root = yield* fs.realPath(cwd);
    // ACP creates these empty skill directories before the first prompt.
    const allowed = new Set([
      path.join(root, ".agents"),
      path.join(root, ".agents", "skills"),
      path.join(root, ".gemini"),
      path.join(root, ".gemini", "skills"),
    ]);
    const directories = [root];
    for (const directory of directories) {
      for (const name of yield* fs.readDirectory(directory)) {
        const entry = path.join(directory, name);
        if (
          !allowed.has(entry) ||
          (yield* fs.realPath(entry)) !== entry ||
          (yield* fs.stat(entry)).type !== "Directory"
        ) {
          return false;
        }
        directories.push(entry);
      }
    }
    return true;
  });

  const available = isAntigravityTextGenerationAvailable(options.profileDirectory).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
  );

  interface Job {
    readonly operation: string;
    readonly name: string;
    readonly timeoutMs: number;
  }

  /** Runs one job in a folder and a session of its own. Both are gone afterwards. */
  const runJob = Effect.fn("AntigravityTextGeneration.runJob")(
    function* <A, E, R>(
      { name, operation, timeoutMs }: Job,
      job: (
        cwd: string,
        /** Names the session as soon as there is one, so that its files go too. */
        onSession: (sessionId: string) => void,
      ) => Effect.Effect<A, E, R>,
    ) {
      const scope = yield* Scope.make();
      yield* Effect.addFinalizer((exit) => Scope.close(scope, exit));
      const helper = Effect.gen(function* () {
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-text-" });
        let sessionId: string | undefined;
        yield* Effect.addFinalizer(() =>
          removeAntigravitySessionFiles({
            profileDirectory: options.profileDirectory,
            sessionId,
            cwd,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          ),
        );
        return yield* job(cwd, (id) => {
          sessionId = id;
        });
      }).pipe(
        Effect.scoped,
        Effect.timeoutOption(timeoutMs),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(new TextGenerationError({ operation, detail: `${name} timed out.` })),
            onSome: Effect.succeed,
          }),
        ),
      );

      return yield* options
        .withProcess(Scope.close(scope, Exit.void), helper)
        .pipe(Effect.provideService(Scope.Scope, scope));
    },
    (effect, { name, operation }) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isTextGenerationError(cause)
            ? cause
            : new TextGenerationError({
                operation,
                detail: isProviderSetupError(cause)
                  ? cause.detail
                  : isAntigravitySignInRequiredError(cause)
                    ? ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE
                    : `${name} failed.`,
                cause,
              }),
        ),
        Effect.scoped,
      ),
  );

  const makeJobRuntime = Effect.fn("AntigravityTextGeneration.makeJobRuntime")(function* (
    cwd: string,
  ) {
    const runtime = yield* options.makeRuntime(cwd);
    yield* runtime.getEvents().pipe(
      Stream.runForEach((event) =>
        event._tag === "EventStreamBarrier"
          ? Deferred.succeed(event.acknowledge, undefined).pipe(Effect.asVoid)
          : Effect.void,
      ),
      Effect.forkScoped,
    );
    return runtime;
  });

  const openSession = Effect.fn("AntigravityTextGeneration.openSession")(function* (
    runtime: AntigravityTextRuntime,
    { name, operation }: Job,
    model: string,
    onSession: (sessionId: string) => void,
  ) {
    const { sessionId } = yield* runtime.start();
    onSession(sessionId);
    if (!isNativeSessionId(sessionId)) {
      return yield* new TextGenerationError({
        operation,
        detail: "Antigravity returned an invalid text helper session ID.",
      });
    }
    yield* runtime.setMode("default");
    yield* applyAntigravityAcpModelSelection({
      runtime,
      model,
      defaultModel: yield* options.defaultModel ?? Effect.undefined,
      mapError: (cause) =>
        new TextGenerationError({
          operation,
          detail: `Could not select the Antigravity model. ${name} failed.`,
          cause,
        }),
    });
    return sessionId;
  });

  const runAntigravityJson = Effect.fn("AntigravityTextGeneration.runJson")(function* <
    S extends Schema.Top,
  >(input: TextGenerationOperations.Request<S>) {
    const { operation } = input;
    const job: Job = {
      operation,
      name: "Antigravity text generation",
      timeoutMs: ANTIGRAVITY_TIMEOUT_MS,
    };
    return yield* runJob(
      job,
      Effect.fnUntraced(function* (cwd, onSession) {
        if (!(yield* available)) {
          return yield* new TextGenerationError({
            operation,
            detail:
              "Antigravity text generation is unavailable for profiles with global hooks or MCP configuration. Select another system model.",
          });
        }
        let sessionId: string | undefined;

        const rawResult = yield* Effect.gen(function* () {
          const runtime = yield* makeJobRuntime(cwd);
          const output = yield* Ref.make("");
          const rejected = yield* Deferred.make<never, TextGenerationError>();
          const reject = (detail: string) =>
            Deferred.fail(rejected, new TextGenerationError({ operation, detail })).pipe(
              Effect.asVoid,
            );
          const rejectToolRequest = () =>
            reject("Antigravity text generation requested a tool or user input.").pipe(
              Effect.andThen(
                Effect.fail(
                  new AcpRequestError({
                    code: -32601,
                    errorMessage: "Tools and user input are disabled for text generation.",
                  }),
                ),
              ),
            );

          yield* runtime.handleRequestPermission(() =>
            reject("Antigravity text generation requested a tool permission or user input.").pipe(
              Effect.as({ outcome: { outcome: "cancelled" as const } }),
            ),
          );
          yield* runtime.handleElicitation(() =>
            reject("Antigravity text generation requested user input.").pipe(
              Effect.as({ action: "decline" as const }),
            ),
          );
          yield* runtime.handleReadTextFile(rejectToolRequest);
          yield* runtime.handleWriteTextFile(rejectToolRequest);
          yield* runtime.handleCreateTerminal(rejectToolRequest);
          yield* runtime.handleTerminalOutput(rejectToolRequest);
          yield* runtime.handleTerminalWaitForExit(rejectToolRequest);
          yield* runtime.handleTerminalKill(rejectToolRequest);
          yield* runtime.handleTerminalRelease(rejectToolRequest);
          yield* runtime.handleUnknownExtRequest(rejectToolRequest);
          yield* runtime.handleSessionUpdate((notification) =>
            Effect.gen(function* () {
              const update = notification.update;
              if (
                update.sessionUpdate === "tool_call" ||
                update.sessionUpdate === "tool_call_update"
              ) {
                return yield* reject("Antigravity attempted tool work during text generation.");
              }
              if (
                notification.sessionId !== sessionId ||
                update.sessionUpdate !== "agent_message_chunk" ||
                update.content.type !== "text"
              ) {
                return;
              }
              const text = update.content.text;
              const exceeded = yield* Ref.modify(output, (current) =>
                current.length + text.length > MAX_OUTPUT_CHARS
                  ? [true, current]
                  : [false, current + text],
              );
              if (exceeded) {
                return yield* reject("Antigravity text generation exceeded the output limit.");
              }
            }),
          );

          return yield* Effect.gen(function* () {
            yield* openSession(runtime, job, input.modelSelection.model, (id) => {
              sessionId = id;
              onSession(id);
            });
            const savedOptions = input.modelSelection.options;
            if (savedOptions?.length) {
              const thinking = antigravityThinkingConfig(yield* runtime.getConfigOptions);
              const selected = savedOptions.find((option) => option.id === thinking?.id)?.value;
              if (
                thinking !== undefined &&
                typeof selected === "string" &&
                selected !== thinking.currentValue &&
                collectSessionConfigOptionValues(thinking).includes(selected)
              ) {
                yield* runtime.setConfigOption(thinking.id, selected).pipe(
                  Effect.catchTags({
                    AcpRequestError: (error) =>
                      error.code === -32602
                        ? Effect.logDebug("Antigravity rejected the saved thinking level", {
                            optionId: thinking.id,
                            value: selected,
                          })
                        : Effect.fail(error),
                  }),
                );
              }
            }

            const result = yield* runtime.prompt({
              prompt: [
                {
                  type: "text",
                  text: [
                    "Use only the input below. Do not use tools, read or write files, run commands, or ask questions.",
                    "Return only the requested JSON object.",
                    "",
                    input.prompt,
                  ].join("\n"),
                },
              ],
            });
            if (yield* Deferred.isDone(rejected)) {
              return yield* Deferred.await(rejected);
            }
            if (result.stopReason === "cancelled") {
              return yield* new TextGenerationError({
                operation,
                detail: "Antigravity text generation was cancelled.",
              });
            }
            return (yield* Ref.get(output)).trim();
          }).pipe(
            Effect.onInterrupt(() =>
              runtime.cancel.pipe(Effect.timeoutOption(2_000), Effect.ignore),
            ),
            Effect.raceFirst(Deferred.await(rejected)),
          );
        }).pipe(Effect.scoped);

        if (!(yield* hasOnlyRuntimeDirectories(cwd))) {
          return yield* new TextGenerationError({
            operation,
            detail: "Antigravity wrote files during text generation.",
          });
        }
        if (!rawResult) {
          return yield* new TextGenerationError({
            operation,
            detail: "Antigravity returned empty text generation output.",
          });
        }
        return yield* TextGenerationOperations.decodeJsonReply(input, "Antigravity", rawResult);
      }),
    );
  });

  const drawImage: NonNullable<ProviderInstance["drawImage"]> = Effect.fn(
    "AntigravityTextGeneration.drawImage",
  )(function* ({ prompt, referencePaths }) {
    const job: Job = {
      operation: "drawImage",
      name: "Drawing with Antigravity",
      timeoutMs: ANTIGRAVITY_IMAGE_TIMEOUT_MS,
    };
    const failed = (detail: string) =>
      new TextGenerationError({ operation: job.operation, detail });
    return yield* runJob(job, (cwd, onSession) =>
      Effect.gen(function* () {
        const runtime = yield* makeJobRuntime(cwd);
        // Copies, because the program asks before it reads outside its own folder.
        const references = yield* Effect.forEach(referencePaths, (file, index) => {
          const copy = path.join(cwd, `reference-${index + 1}${path.extname(file)}`);
          return fs.copyFile(file, copy).pipe(Effect.as(copy));
        });
        let sessionId = "";
        let lastWords = "";
        yield* runtime.handleRequestPermission(({ options: answers, toolCall }) => {
          // Its other helpers research or browse for minutes.
          const helper = unknownRecord(toolCall.rawInput)?.TypeName ?? "image-generator";
          const kind =
            DRAWING_TOOL.test(toolCall.title ?? "") && helper === "image-generator"
              ? "allow_once"
              : "reject_once";
          const answer = answers.find((option) => option.kind === kind);
          return Effect.succeed({
            outcome:
              answer === undefined
                ? { outcome: "cancelled" as const }
                : { outcome: "selected" as const, optionId: answer.optionId },
          });
        });
        yield* runtime.handleElicitation(() => Effect.succeed({ action: "decline" as const }));
        yield* runtime.handleSessionUpdate(({ sessionId: from, update }) =>
          Effect.sync(() => {
            if (from !== sessionId) return;
            if (update.sessionUpdate === "tool_call") lastWords = "";
            else if (
              update.sessionUpdate === "agent_message_chunk" &&
              update.content.type === "text"
            ) {
              lastWords = `${lastWords}${update.content.text}`.slice(-2_000);
            }
          }),
        );
        sessionId = yield* openSession(runtime, job, ANTIGRAVITY_DEFAULT_MODEL, onSession);

        const session = { profileDirectory: options.profileDirectory, sessionId };
        const checkOutcome = yield* watchAntigravityPromptOutcome(
          session.profileDirectory,
          sessionId,
        );
        const result = yield* runtime.prompt({
          prompt: [
            {
              type: "text",
              text: [
                "Have your image generator make exactly one picture, then answer with the single word done. Run no commands and write no files yourself. If there is no picture, answer with the reason in one sentence.",
                ...(references.length === 0
                  ? []
                  : [
                      `Pass these pictures on as references: ${references.map((file) => `"${file}"`).join(", ")}`,
                    ]),
                `Pass this description on unchanged:\n${prompt}`,
              ].join("\n\n"),
            },
          ],
        });
        const outcome = yield* checkOutcome(result);
        if (outcome !== undefined && outcome !== "completed") {
          return yield* failed(outcome.failure.message);
        }

        // The answer can come before the picture: a helper goes on by itself until it reports back.
        const pictures = path.join(session.profileDirectory, "antigravity-acp", "brain", sessionId);
        let reports: ReadonlyArray<string>;
        for (;;) {
          const drawing = yield* readAntigravityDetachedChildrenAtWork({
            profileDirectory: session.profileDirectory,
            rootSessionId: sessionId,
          });
          if (drawing.length > 0) {
            // Said before the helper was done, so no reason for a missing picture.
            lastWords = "";
          } else {
            reports = yield* readAntigravityHelperReports(session);
            // Up to three tries lie there. The report names the chosen one first, and that is not
            // always the newest.
            const names = yield* fs.readDirectory(pictures).pipe(Effect.orElseSucceed(() => []));
            const files = yield* Effect.forEach(
              names.filter((name) => PICTURE_FILE.test(name)),
              (name) => {
                const file = path.join(pictures, name);
                const named = reports.join("\n").indexOf(name);
                return fs.stat(file).pipe(
                  Effect.map((info) => ({
                    file,
                    named: named === -1 ? Number.MAX_SAFE_INTEGER : named,
                    at: Option.match(info.mtime, { onNone: () => 0, onSome: Number }),
                  })),
                );
              },
            );
            const chosen = files.toSorted((a, b) => a.named - b.named || b.at - a.at)[0];
            if (chosen !== undefined) return { bytes: yield* fs.readFile(chosen.file) };
            if (!(yield* readAntigravityPendingReply(session))) break;
          }
          yield* Effect.sleep("1 second");
        }
        const reason =
          (reports[0] ?? lastWords).trim().slice(0, 2_000) ||
          "Antigravity ended without a picture.";
        // Another account can help with a used-up allowance, not with a refusal.
        return USED_UP_TEXT.test(reason) ? yield* failed(reason) : { declined: reason };
      }).pipe(Effect.scoped),
    );
  });

  return {
    ...TextGenerationOperations.fromRunner(
      "AntigravityTextGeneration",
      TextGenerationOperations.withoutInvestigation("Antigravity", runAntigravityJson),
    ),
    drawImage,
  };
});
