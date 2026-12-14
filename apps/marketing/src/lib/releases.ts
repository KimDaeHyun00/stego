import { GITHUB_RELEASES_URL } from "./site";

const API_URL = "https://api.github.com/repos/KimDaeHyun00/stego/releases/latest";
const CACHE_KEY = "stego-latest-release:v2";
const CACHE_TTL_MS = 60_000;

export const RELEASES_URL = GITHUB_RELEASES_URL;

export type DownloadTargetId =
  | "windows-x64"
  | "windows-arm64"
  | "macos-x64"
  | "macos-arm64"
  | "linux-x64"
  | "linux-arm64";

export interface ReleaseAsset {
  readonly name: string;
  readonly browser_download_url: string;
}

export interface Release {
  readonly tag_name: string;
  readonly html_url: string;
  readonly published_at: string;
  readonly assets: ReleaseAsset[];
}

interface TargetSpec {
  readonly extensions: ReadonlyArray<string>;
  readonly os: RegExp;
  readonly wrongOs: RegExp;
  readonly arch: RegExp;
  readonly wrongArch: RegExp;
  readonly universal?: RegExp;
}

const TARGET_SPECS: Record<DownloadTargetId, TargetSpec> = {
  "windows-x64": {
    extensions: [".exe", ".msi", ".zip"],
    os: /windows|(^|[^a-z])win([^a-z]|$)/i,
    wrongOs: /macos|mac-os|darwin|\.dmg|linux|appimage|\.deb|\.rpm/i,
    arch: /x64|amd64|x86_64/i,
    wrongArch: /arm64|aarch64/i,
    universal: /universal/i,
  },
  "windows-arm64": {
    extensions: [".exe", ".msi", ".zip"],
    os: /windows|(^|[^a-z])win([^a-z]|$)/i,
    wrongOs: /macos|mac-os|darwin|\.dmg|linux|appimage|\.deb|\.rpm/i,
    arch: /arm64|aarch64/i,
    wrongArch: /x64|amd64|x86_64/i,
  },
  "macos-x64": {
    extensions: [".dmg", ".pkg", ".zip"],
    os: /macos|mac-os|darwin|osx|(^|[^a-z])mac([^a-z]|$)/i,
    wrongOs: /windows|(^|[^a-z])win([^a-z]|$)|\.exe|\.msi|linux|appimage|\.deb|\.rpm/i,
    arch: /x64|amd64|x86_64|intel/i,
    wrongArch: /arm64|aarch64|apple-silicon/i,
    universal: /universal/i,
  },
  "macos-arm64": {
    extensions: [".dmg", ".pkg", ".zip"],
    os: /macos|mac-os|darwin|osx|(^|[^a-z])mac([^a-z]|$)/i,
    wrongOs: /windows|(^|[^a-z])win([^a-z]|$)|\.exe|\.msi|linux|appimage|\.deb|\.rpm/i,
    arch: /arm64|aarch64|apple-silicon/i,
    wrongArch: /x64|amd64|x86_64|intel/i,
    universal: /universal/i,
  },
  "linux-x64": {
    extensions: [".appimage", ".deb", ".rpm", ".tar.gz", ".zip"],
    os: /linux|appimage|debian|ubuntu/i,
    wrongOs: /windows|(^|[^a-z])win([^a-z]|$)|\.exe|\.msi|macos|mac-os|darwin|\.dmg/i,
    arch: /x64|amd64|x86_64/i,
    wrongArch: /arm64|aarch64/i,
  },
  "linux-arm64": {
    extensions: [".appimage", ".deb", ".rpm", ".tar.gz", ".zip"],
    os: /linux|appimage|debian|ubuntu/i,
    wrongOs: /windows|(^|[^a-z])win([^a-z]|$)|\.exe|\.msi|macos|mac-os|darwin|\.dmg/i,
    arch: /arm64|aarch64/i,
    wrongArch: /x64|amd64|x86_64/i,
  },
};

function matchedExtension(
  name: string,
  spec: TargetSpec,
): { extension: string; score: number } | null {
  const index = spec.extensions.findIndex((extension) => name.endsWith(extension));
  if (index === -1) return null;
  return { extension: spec.extensions[index]!, score: spec.extensions.length - index };
}

const OS_SPECIFIC_EXTENSIONS = new Set([
  ".exe",
  ".msi",
  ".dmg",
  ".pkg",
  ".appimage",
  ".deb",
  ".rpm",
]);

/**
 * Scores a real release asset for one target without guessing at unpublished asset names. Exact OS
 * and architecture tokens score highest; universal desktop builds are acceptable. Architecture-less
 * artifacts stay on the releases page rather than risking a wrong-architecture direct download.
 */
export function scoreReleaseAsset(assetName: string, targetId: DownloadTargetId): number {
  const name = assetName.toLowerCase();
  const spec = TARGET_SPECS[targetId];
  const matched = matchedExtension(name, spec);
  if (matched === null) return 0;
  if (spec.wrongOs.test(name) || spec.wrongArch.test(name)) return 0;

  const hasOs = spec.os.test(name);
  const hasArch = spec.arch.test(name);
  const hasUniversal = spec.universal?.test(name) === true;
  if (!hasArch && !hasUniversal) return 0;
  // `.zip` and `.tar.gz` are portable but ambiguous. They only become direct links when the asset
  // name also says which OS it belongs to; installer extensions can speak for themselves.
  if (!hasOs && !OS_SPECIFIC_EXTENSIONS.has(matched.extension)) return 0;

  let score = matched.score;
  if (hasOs) score += 20;
  if (hasArch) score += 30;
  if (hasUniversal) score += 18;
  // Releases also carry `stego-<version>-win32-x64.zip`-style CLI archives, and their explicit OS
  // token would otherwise outscore the desktop installer. A download button must always prefer the
  // installer over any portable archive.
  if (OS_SPECIFIC_EXTENSIONS.has(matched.extension)) score += 40;
  return score;
}

export function findAssetForTarget(
  assets: ReadonlyArray<ReleaseAsset>,
  targetId: DownloadTargetId,
): ReleaseAsset | undefined {
  return assets
    .map((asset) => ({ asset, score: scoreReleaseAsset(asset.name, targetId) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.asset.name.localeCompare(b.asset.name))[0]?.asset;
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    headers: { Accept: "application/vnd.github+json" },
    cache: "no-cache",
  });
  if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
  return response.json();
}

interface CachedRelease {
  readonly cachedAt: number;
  readonly release: Release;
}

function readCachedRelease(): CachedRelease | null {
  let raw: string | null = null;
  try {
    raw = globalThis.sessionStorage?.getItem(CACHE_KEY) ?? null;
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CachedRelease> | null;
    if (typeof parsed?.cachedAt === "number" && Array.isArray(parsed?.release?.assets)) {
      return parsed as CachedRelease;
    }
  } catch {}
  return null;
}

/** Fetches the latest stable release. Prereleases stay on the releases page until Stego has channels. */
export async function fetchLatestRelease(now: number = Date.now()): Promise<Release> {
  const cached = readCachedRelease();
  if (cached !== null && now - cached.cachedAt >= 0 && now - cached.cachedAt < CACHE_TTL_MS) {
    return cached.release;
  }

  try {
    const data = await fetchJson<Release>(API_URL);
    if (data?.assets) {
      try {
        globalThis.sessionStorage?.setItem(
          CACHE_KEY,
          JSON.stringify({ cachedAt: now, release: data } satisfies CachedRelease),
        );
      } catch {}
    }
    return data;
  } catch (error) {
    if (cached !== null) return cached.release;
    throw error;
  }
}
