import {
  OrchestratorMcpFailure,
  type ProjectId,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ThreadId,
} from "@stego-dev/contracts";
import { type ImageDimensions, readImageDimensions } from "@stego-dev/shared/imageDimensions";
import { isNetworkPath } from "@stego-dev/shared/path";
import { accountUsageWindows, pictureAccounts } from "@stego-dev/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import {
  createAttachmentId,
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";

const MAX_DRAWN_AT_ONCE = 4;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

export interface DrawnPicture extends ImageDimensions {
  /** The thread's attachment, deleted with the thread. */
  readonly id: string;
  readonly path: string;
  readonly bytes: Uint8Array;
}

/**
 * Draws pictures for agents on the user's ChatGPT login, through the Codex CLI that owns it. One
 * tool over the accounts a user already has follows OpenClaw's `image_generate` (MIT).
 */
export class ImageGeneration extends Context.Service<
  ImageGeneration,
  {
    readonly draw: (input: {
      readonly threadId: ThreadId;
      readonly projectId: ProjectId | null;
      readonly prompt: string;
      readonly referencePaths: ReadonlyArray<string>;
      /** Whether the caller may name any picture on this machine, not only its thread's own. */
      readonly anyReference: boolean;
    }) => Effect.Effect<DrawnPicture, OrchestratorMcpFailure>;
  }
>()("stego/imageGeneration/ImageGeneration") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const drawing = yield* Semaphore.make(MAX_DRAWN_AT_ONCE);

  const checkReference = Effect.fn("ImageGeneration.checkReference")(function* (
    file: string,
    input: { readonly threadId: ThreadId; readonly anyReference: boolean },
  ) {
    if (!path.isAbsolute(file) || isNetworkPath(file)) {
      return yield* invalid(`Pass an absolute path on this machine: ${file}`);
    }
    const own =
      path.relative(config.attachmentsDir, path.dirname(file)) === "" &&
      parseThreadSegmentFromAttachmentId(path.parse(file).name) ===
        toSafeThreadAttachmentSegment(input.threadId);
    if (!own && !input.anyReference) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: `Only a full-access thread may pass ${file}. This one may pass pictures from its own chat.`,
      });
    }
    // The picture goes to OpenAI, so judge the bytes: a renamed key file is no picture.
    const isPicture = yield* fileSystem.stat(file).pipe(
      Effect.filterOrFail(
        (info) => info.type === "File" && info.size <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      ),
      Effect.andThen(fileSystem.readFile(file)),
      Effect.map((bytes) => readImageDimensions(bytes) !== null),
      Effect.orElseSucceed(() => false),
    );
    if (!isPicture) return yield* invalid(`Not a readable picture up to 10 MB: ${file}`);
  });

  const draw: ImageGeneration["Service"]["draw"] = Effect.fn("ImageGeneration.draw")(function* (
    input,
  ) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(() => failed("Stego's settings could not be read.")),
    );
    if (!settings.imageGenerationEnabled) {
      return yield* failed("The user turned pictures off in Settings → Threads.");
    }
    const id = createAttachmentId(input.threadId);
    const file = resolveAttachmentRelativePath({
      attachmentsDir: config.attachmentsDir,
      relativePath: `${id}.png`,
    });
    if (id === null || file === null) return yield* invalid("Invalid thread id.");
    yield* Effect.forEach(input.referencePaths, (reference) => checkReference(reference, input), {
      discard: true,
    });

    const now = yield* Clock.currentTimeMillis;
    const accounts = pictureAccounts({
      providers: yield* providers.getProviders,
      now,
      settings,
      projectId: input.projectId,
    });
    if (accounts.length === 0) {
      return yield* failed(
        "Pictures need a Codex account signed in with ChatGPT, and this project has none.",
      );
    }
    let problem = "Every ChatGPT account is at its usage limit. Settings → Usage shows the reset.";
    for (const account of accounts) {
      if (accountUsageWindows(account, now).some((window) => window.usedPercent >= 100)) continue;
      const instance = yield* instances.getInstance(account.instanceId);
      if (instance?.drawImage === undefined) continue;
      const drawn = yield* instance
        .drawImage({ prompt: input.prompt, referencePaths: input.referencePaths })
        .pipe(Effect.catch((error) => Effect.succeed({ error: error.detail })));
      if ("error" in drawn) {
        problem = drawn.error;
        continue;
      }
      if ("declined" in drawn) return yield* failed(`No picture was made: ${drawn.declined}`);
      const size = readImageDimensions(drawn.bytes);
      if (size === null) return yield* failed("Codex returned a file that is no picture.");
      yield* fileSystem
        .writeFile(file, drawn.bytes)
        .pipe(Effect.mapError(() => failed("The picture could not be saved.")));
      return { id, path: file, bytes: drawn.bytes, width: size.width, height: size.height };
    }
    return yield* failed(`No picture was made: ${problem}`);
  }, drawing.withPermits(1));

  return ImageGeneration.of({ draw });
});

export const layer = Layer.effect(ImageGeneration, make);
