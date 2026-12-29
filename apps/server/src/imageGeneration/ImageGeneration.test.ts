import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  TextGenerationError,
  ThreadId,
} from "@stego-dev/contracts";
import type { ProviderInstance } from "@stego-dev/provider-core/server/driver";
import type { Painter } from "@stego-dev/shared/usageLimits";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { createAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ImageGeneration from "./ImageGeneration.ts";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
// The start of a JPEG of 3 by 2 pixels: enough to tell its type and its size.
const JPEG = Uint8Array.from([255, 216, 255, 192, 0, 17, 8, 0, 2, 0, 3, 3, 1, 34, 0, 2, 17, 1, 3]);
const threadId = ThreadId.make("thread-pictures");

const account = (id: string, usedPercent: number): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", type: "chatgpt" },
  checkedAt: "1970-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: "1970-01-01T00:00:00.000Z",
    windows: [{ id: "primary", kind: "session", label: "Session", usedPercent }],
  },
});

const layerPictures = (
  providers: ReadonlyArray<ServerProvider>,
  drawImage: (id: string) => ReturnType<NonNullable<ProviderInstance["drawImage"]>>,
  settings: Parameters<typeof ServerSettings.layerTest>[0] = {},
) =>
  ImageGeneration.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed(providers) }),
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          getInstance: (id) =>
            Effect.succeed({ drawImage: () => drawImage(id) } as unknown as ProviderInstance),
        }),
        ServerSettings.layerTest({
          providerInstances: Object.fromEntries(
            providers.map(({ instanceId, driver }) => [instanceId, { driver, enabled: true }]),
          ),
          ...settings,
        }),
      ),
    ),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "stego-pictures-" })),
    Layer.provideMerge(NodeServices.layer),
  );

const googleAccount = (id: string, usedPercent: number): ServerProvider => ({
  ...account(id, usedPercent),
  driver: ProviderDriverKind.make("antigravity"),
  auth: { status: "authenticated", type: "oauth-personal" },
});

const draw = (
  referencePaths: ReadonlyArray<string> = [],
  anyReference = false,
  painter?: Painter,
) =>
  Effect.gen(function* () {
    const images = yield* ImageGeneration.ImageGeneration;
    return yield* images.draw({
      threadId,
      projectId: null,
      prompt: "A red kite over a wheat field",
      referencePaths,
      anyReference,
      painter,
    });
  });

describe("ImageGeneration", () => {
  it.effect("draws on the next account when one breaks off, and never on a full one", () => {
    const asked: Array<string> = [];
    return Effect.gen(function* () {
      const picture = yield* draw();
      expect(asked).toEqual(["roomy", "tight"]);
      expect([picture.width, picture.height]).toEqual([1, 1]);
      const fileSystem = yield* FileSystem.FileSystem;
      expect(Base64.encode(yield* fileSystem.readFile(picture.path))).toBe(PNG);
    }).pipe(
      Effect.provide(
        layerPictures([account("full", 100), account("tight", 90), account("roomy", 10)], (id) => {
          asked.push(id);
          return id === "roomy"
            ? Effect.fail(new TextGenerationError({ operation: "drawImage", detail: "Broke off." }))
            : Effect.succeed({ bytes: Buffer.from(PNG, "base64") });
        }),
      ),
    );
  });

  it.effect("goes on with Nano Banana while ChatGPT is full, unless the user named ChatGPT", () => {
    const asked: Array<string> = [];
    const providers = [googleAccount("google", 0), account("full", 100)];
    return Effect.gen(function* () {
      const picture = yield* draw();
      expect(picture).toMatchObject({ mimeType: "image/jpeg", drawnBy: "Nano Banana", width: 3 });
      expect(picture.path).toMatch(/\.jpg$/);
      const named = yield* draw([], false, "chatgpt").pipe(Effect.flip);
      expect(named.message).toContain("every ChatGPT account is at its usage limit");
      expect(asked).toEqual(["google"]);
    }).pipe(
      Effect.provide(
        layerPictures(providers, (id) => {
          asked.push(id);
          return Effect.succeed({ bytes: JPEG });
        }),
      ),
    );
  });

  it.effect("leaves an account alone for five minutes from its refusal", () => {
    const asked: Array<string> = [];
    return Effect.gen(function* () {
      yield* draw().pipe(Effect.flip);
      const second = yield* draw().pipe(Effect.flip);
      expect(asked).toEqual(["slow", "used_up", "slow"]);
      expect(second.message).toContain("Your usage limit has been reached.");
      yield* draw().pipe(Effect.flip);
      expect(asked.slice(3)).toEqual(["slow", "used_up"]);
    }).pipe(
      Effect.provide(
        layerPictures([googleAccount("slow", 0), googleAccount("used_up", 10)], (id) => {
          asked.push(id);
          const fail = (detail: string) =>
            Effect.fail(new TextGenerationError({ operation: "drawImage", detail }));
          return id === "slow"
            ? TestClock.adjust("5 minutes").pipe(Effect.andThen(fail("Broke off.")))
            : fail("Your usage limit has been reached.");
        }),
      ),
    );
  });

  it.effect("asks no second account after a refusal, and none while the switch is off", () => {
    const asked: Array<string> = [];
    const providers = [account("a", 0), account("b", 0)];
    const refuse = (id: string) => {
      asked.push(id);
      return Effect.succeed({ declined: "I cannot draw a real person." });
    };
    return Effect.gen(function* () {
      const refused = yield* draw().pipe(
        Effect.provide(layerPictures(providers, refuse)),
        Effect.flip,
      );
      expect(refused.message).toContain("I cannot draw a real person.");
      expect(asked).toEqual(["a"]);
      const off = yield* draw().pipe(
        Effect.provide(layerPictures(providers, refuse, { imageGenerationEnabled: false })),
        Effect.flip,
      );
      expect(off.message).toContain("turned pictures off");
      expect(asked).toEqual(["a"]);
    });
  });

  it.effect("sends only pictures, and other people's only for a full-access thread", () => {
    const drawn = Effect.succeed({ bytes: Buffer.from(PNG, "base64") });
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const write = Effect.fnUntraced(function* (directory: string, name: string, bytes: Buffer) {
        const file = path.join(directory, name);
        yield* fileSystem.writeFile(file, bytes);
        return file;
      });
      const png = Buffer.from(PNG, "base64");
      yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
      const elsewhere = yield* fileSystem.makeTempDirectoryScoped({ prefix: "stego-private-" });
      const own = yield* write(attachmentsDir, `${createAttachmentId(threadId)}.png`, png);
      const others = yield* write(
        attachmentsDir,
        `${createAttachmentId(ThreadId.make("another-thread"))}.png`,
        png,
      );
      const privatePicture = yield* write(elsewhere, "holiday.png", png);
      const renamedKey = yield* write(elsewhere, "key.png", Buffer.from("PRIVATE KEY"));

      expect((yield* draw([own])).path).not.toBe(own);
      for (const file of [others, privatePicture]) {
        expect((yield* draw([file]).pipe(Effect.flip)).code).toBe("capability_denied");
      }
      yield* draw([privatePicture], true);
      expect((yield* draw([renamedKey], true).pipe(Effect.flip)).code).toBe("invalid_request");
    }).pipe(Effect.scoped, Effect.provide(layerPictures([account("a", 0)], () => drawn)));
  });
});
