import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@stego-dev/contracts";
import {
  CLI_RELEASE_METADATA_FILE,
  CLI_RELEASE_REPOSITORY,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
} from "@stego-dev/shared/cliRelease";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient } from "effect/http";

const ReleaseAsset = Schema.Struct({
  name: Schema.String,
  browser_download_url: Schema.String,
});
const GitHubRelease = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optionalKey(Schema.Boolean),
  assets: Schema.optionalKey(Schema.Array(ReleaseAsset)),
});
const GitHubReleasePage = Schema.Array(GitHubRelease);
const ReleaseMetadata = Schema.Struct({
  databaseMigration: Schema.optionalKey(Schema.Int),
});
const decodeGitHubRelease = Schema.decodeUnknownOption(Schema.fromJsonString(GitHubRelease));
const decodeGitHubReleasePage = Schema.decodeUnknownOption(
  Schema.fromJsonString(GitHubReleasePage),
);
const decodeReleaseMetadata = Schema.decodeUnknownOption(Schema.fromJsonString(ReleaseMetadata));
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

const RELEASE_API_URL = `https://api.github.com/repos/${CLI_RELEASE_REPOSITORY}/releases`;

export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("stego/cloud/npmRelease") {}

const lookupError = (reason: string) => new ServerNpmReleaseError({ reason });

const versionFromTag = (tagName: string) =>
  /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tagName)?.[1];

const readJson = Effect.fn("NpmRelease.readJson")(function* <A>(
  url: string,
  decode: (json: string) => Option.Option<A>,
) {
  const http = yield* HttpClient.HttpClient;
  const unavailable = lookupError("the GitHub release index could not be reached.");
  const result = yield* Effect.gen(function* () {
    const response = yield* http.get(url);
    if (response.status === 404) return null;
    if (response.status < 200 || response.status >= 300) return yield* unavailable;
    const text = yield* response.text;
    return (
      Option.getOrUndefined(decode(text)) ??
      (yield* lookupError("GitHub returned invalid release metadata."))
    );
  }).pipe(
    Effect.timeout(Duration.seconds(15)),
    Effect.mapError(() => unavailable),
  );
  return result;
});

const readReleaseMetadata = Effect.fn("NpmRelease.readReleaseMetadata")(function* (
  release: typeof GitHubRelease.Type,
) {
  const asset = (release.assets ?? []).find(
    (candidate) => candidate.name === CLI_RELEASE_METADATA_FILE,
  );
  if (asset === undefined) return undefined;
  const metadata = yield* readJson(asset.browser_download_url, decodeReleaseMetadata).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  return metadata?.databaseMigration;
});

const releaseFromGitHub = Effect.fn("NpmRelease.releaseFromGitHub")(function* (
  spec: string,
  release: typeof GitHubRelease.Type,
) {
  const version = versionFromTag(release.tag_name);
  if (version === undefined || (spec !== "latest" && spec !== "nightly" && version !== spec)) {
    return yield* lookupError("GitHub returned invalid release metadata.");
  }
  const databaseMigration = yield* readReleaseMetadata(release);
  return {
    version,
    ...(databaseMigration === undefined ? {} : { databaseMigration }),
  } satisfies ServerNpmRelease;
});

const lookupGitHub = Effect.fn("NpmRelease.lookupGitHub")(function* (spec: string) {
  if (spec !== "latest" && spec !== "nightly") {
    const release = yield* readJson(
      `${RELEASE_API_URL}/tags/v${encodeURIComponent(spec)}`,
      decodeGitHubRelease,
    );
    return release === null || release === undefined
      ? null
      : yield* releaseFromGitHub(spec, release);
  }

  if (spec === "latest") {
    const release = yield* readJson(`${RELEASE_API_URL}/latest`, decodeGitHubRelease);
    return release === null || release === undefined
      ? null
      : yield* releaseFromGitHub(spec, release);
  }

  // Nightlies are prereleases, so GitHub's /latest never names them. Page the
  // fork's own release index and take the newest non-draft nightly.
  for (let page = 1; page <= 3; page += 1) {
    const releases = yield* readJson(cliReleaseIndexPageUrl(page), decodeGitHubReleasePage);
    if (releases === null || releases === undefined) return null;
    const version = newestCliReleaseVersion(releases, "nightly");
    if (version !== undefined) {
      const release = releases.find((candidate) => candidate.tag_name === `v${version}`);
      if (release === undefined)
        return yield* lookupError("GitHub returned invalid release metadata.");
      return yield* releaseFromGitHub(spec, release);
    }
    if (releases.length < 100) return null;
  }
  return null;
});

export const make = Effect.fn("NpmRelease.make")(function* () {
  const cache = yield* Cache.make({
    capacity: 32,
    timeToLive: Duration.minutes(1),
    lookup: lookupGitHub,
  });
  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      return yield* Cache.get(cache, spec);
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make()).pipe(Layer.provide(FetchHttpClient.layer));
