import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import * as NpmRelease from "./npmRelease.ts";

const nightlyVersion = "0.1.5-nightly.20261030.1";
const stableVersion = "0.1.4";

const releaseJson = (
  version: string,
  options?: { readonly draft?: boolean; readonly databaseMigration?: number },
) =>
  JSON.stringify({
    tag_name: `v${version}`,
    ...(options?.draft === undefined ? {} : { draft: options.draft }),
    assets:
      options?.databaseMigration === undefined
        ? []
        : [
            {
              name: "stego-release.json",
              browser_download_url: `https://download.example/v${version}/stego-release.json`,
            },
          ],
  });

const makeService = (
  handler: (url: string) => Response,
  urls: string[] = [],
): Effect.Effect<NpmRelease.NpmRelease["Service"], never, never> =>
  NpmRelease.make().pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        urls.push(request.url);
        return Effect.succeed(HttpClientResponse.fromWeb(request, handler(request.url)));
      }),
    ),
  );

const metadataAwareHandler = (url: string) => {
  if (url.endsWith("/stego-release.json")) {
    return new Response(JSON.stringify({ databaseMigration: 42 }));
  }
  if (url.endsWith(`/tags/v${nightlyVersion}`) || url.endsWith("/latest")) {
    return new Response(releaseJson(nightlyVersion, { databaseMigration: 42 }));
  }
  return new Response("not found", { status: 404 });
};

it.effect("reads exact and latest releases from the fork's GitHub release metadata", () =>
  Effect.gen(function* () {
    const urls: string[] = [];
    const service = yield* makeService(metadataAwareHandler, urls);
    const expected = { version: nightlyVersion, databaseMigration: 42 };

    expect(yield* service.get({ spec: nightlyVersion })).toEqual(expected);
    expect(yield* service.get({ spec: nightlyVersion })).toEqual(expected);
    expect(urls).toEqual([
      `https://api.github.com/repos/KimDaeHyun00/stego/releases/tags/v${nightlyVersion}`,
      `https://download.example/v${nightlyVersion}/stego-release.json`,
    ]);

    yield* TestClock.adjust("1 minute");
    expect(yield* service.get({ spec: nightlyVersion })).toEqual(expected);
    expect(urls).toHaveLength(4);
  }),
);

it.effect("finds the newest public nightly without following upstream npm metadata", () =>
  Effect.gen(function* () {
    const urls: string[] = [];
    const service = yield* makeService((url) => {
      if (url.endsWith("/stego-release.json")) {
        return new Response(JSON.stringify({ databaseMigration: 43 }));
      }
      if (url.includes("/releases?per_page=100&page=1")) {
        return new Response(
          JSON.stringify([
            JSON.parse(releaseJson("0.1.6", { databaseMigration: 43 })),
            JSON.parse(releaseJson(nightlyVersion, { databaseMigration: 43 })),
            JSON.parse(
              releaseJson("0.1.5-nightly.20261030.2", { draft: true, databaseMigration: 43 }),
            ),
          ]),
        );
      }
      return new Response("not found", { status: 404 });
    }, urls);

    expect(yield* service.get({ spec: "nightly" })).toEqual({
      version: nightlyVersion,
      databaseMigration: 43,
    });
    expect(urls[0]).toBe(
      "https://api.github.com/repos/KimDaeHyun00/stego/releases?per_page=100&page=1",
    );
    expect(urls.some((url) => url.includes("registry.npmjs.org"))).toBe(false);
  }),
);

it.effect("treats a GitHub 404 as unpublished", () =>
  Effect.gen(function* () {
    const service = yield* makeService(() => new Response("not found", { status: 404 }));
    expect(yield* service.get({ spec: "9.9.9" })).toBeNull();
  }),
);

it.effect("reports an unavailable lookup rather than an unpublished release", () =>
  Effect.gen(function* () {
    const service = yield* makeService(
      () => new Response("sensitive upstream failure", { status: 500 }),
    );
    const found = yield* service.get({ spec: stableVersion }).pipe(Effect.result);
    expect(Result.isFailure(found)).toBe(true);
    if (Result.isFailure(found)) {
      expect(found.failure).toBeInstanceOf(ServerNpmReleaseError);
      expect(found.failure.message).not.toContain("sensitive");
    }
  }),
);

it.effect("bounds a stalled GitHub lookup", () =>
  Effect.gen(function* () {
    const service = yield* NpmRelease.make().pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(new ReadableStream())),
          ).pipe(Effect.delay("30 seconds")),
        ),
      ),
    );
    const stalled = yield* service.get({ spec: "latest" }).pipe(Effect.result, Effect.forkChild);
    yield* TestClock.adjust("15 seconds");
    expect(Result.isFailure(yield* Fiber.join(stalled))).toBe(true);
  }),
);

it.effect.each(["--registry=https://example.com"])(
  "rejects invalid release specs before any network lookup: %s",
  (spec) =>
    Effect.gen(function* () {
      const service = yield* makeService(() => {
        throw new Error("invalid specs must not perform a network lookup");
      });
      expect(Result.isFailure(yield* service.get({ spec }).pipe(Effect.result))).toBe(true);
    }),
);
