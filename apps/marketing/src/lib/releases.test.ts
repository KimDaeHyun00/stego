import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { fetchLatestRelease, findAssetForTarget, scoreReleaseAsset } from "./releases";

afterEach(() => {
  vi.unstubAllGlobals();
});

const asset = (name: string) => ({
  name,
  browser_download_url: `https://example.com/${name}`,
});

const release = (tag: string) => ({
  tag_name: tag,
  html_url: `https://example.com/releases/${tag}`,
  published_at: "2026-01-01T00:00:00Z",
  assets: [asset(`Stego-${tag}-windows-x64.exe`)],
});

function stubSessionStorage() {
  const entries = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, String(value));
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
    clear: () => entries.clear(),
    key: (index: number) => [...entries.keys()][index] ?? null,
    get length() {
      return entries.size;
    },
  });
  return entries;
}

const seedCache = (entries: Map<string, string>, cachedAt: number, value: unknown) => {
  entries.set("stego-latest-release:v2", JSON.stringify({ cachedAt, release: value }));
};

describe("fetchLatestRelease", () => {
  it("rejects a GitHub API error response instead of returning it as a release", async () => {
    stubSessionStorage();
    vi.stubGlobal("fetch", async () => Response.json({ message: "Not Found" }, { status: 404 }));

    await expect(fetchLatestRelease(1_000)).rejects.toThrow("404");
  });

  it("reuses the cached release within the 60s TTL without fetching again", async () => {
    const entries = stubSessionStorage();
    const cachedRelease = release("0.2.3");
    seedCache(entries, 1_000, cachedRelease);
    let fetchCount = 0;
    vi.stubGlobal("fetch", async () => {
      fetchCount += 1;
      return Response.json(release("0.2.4"));
    });

    const result = await fetchLatestRelease(31_000);

    expect(result).toEqual(cachedRelease);
    expect(fetchCount).toBe(0);
  });

  it("refetches after the 60s TTL expires and returns the newer release", async () => {
    const entries = stubSessionStorage();
    seedCache(entries, 1_000, release("0.2.3"));
    const newerRelease = release("0.2.4");
    let fetchCount = 0;
    vi.stubGlobal("fetch", async () => {
      fetchCount += 1;
      return Response.json(newerRelease);
    });

    const result = await fetchLatestRelease(61_000);

    expect(result).toEqual(newerRelease);
    expect(fetchCount).toBe(1);
    expect(JSON.parse(entries.get("stego-latest-release:v2")!).cachedAt).toBe(61_000);
  });

  it("falls back to the stale cached release when the post-TTL refresh fails", async () => {
    const entries = stubSessionStorage();
    const cachedRelease = release("0.2.3");
    seedCache(entries, 1_000, cachedRelease);
    vi.stubGlobal("fetch", async () =>
      Response.json({ message: "API rate limit exceeded" }, { status: 403 }),
    );

    const result = await fetchLatestRelease(61_000);

    expect(result).toEqual(cachedRelease);
  });
});

describe("release asset matching", () => {
  const assets = [
    asset("Stego-0.1.0-windows-x64.exe"),
    asset("Stego-0.1.0-windows-arm64.exe"),
    asset("Stego-0.1.0-macos-arm64.dmg"),
    asset("Stego-0.1.0-macos-x64.dmg"),
    asset("Stego-0.1.0-linux-x86_64.AppImage"),
    asset("Stego-0.1.0-linux-aarch64.AppImage"),
  ];

  it.each([
    ["windows-x64", "Stego-0.1.0-windows-x64.exe"],
    ["windows-arm64", "Stego-0.1.0-windows-arm64.exe"],
    ["macos-x64", "Stego-0.1.0-macos-x64.dmg"],
    ["macos-arm64", "Stego-0.1.0-macos-arm64.dmg"],
    ["linux-x64", "Stego-0.1.0-linux-x86_64.AppImage"],
    ["linux-arm64", "Stego-0.1.0-linux-aarch64.AppImage"],
  ] as const)("selects the exact %s asset", (target, expected) => {
    expect(findAssetForTarget(assets, target)?.name).toBe(expected);
  });

  it("prefers an exact macOS architecture over a universal build", () => {
    const universal = asset("Stego-0.1.0-macos-universal.dmg");
    const exact = asset("Stego-0.1.0-macos-arm64.dmg");

    expect(findAssetForTarget([universal, exact], "macos-arm64")?.name).toBe(exact.name);
  });

  it("uses a universal macOS build when no exact architecture exists", () => {
    const universal = asset("Stego-0.1.0-macos-universal.dmg");

    expect(findAssetForTarget([universal], "macos-arm64")?.name).toBe(universal.name);
    expect(findAssetForTarget([universal], "macos-x64")?.name).toBe(universal.name);
  });

  it("does not turn an architecture-less installer into a guess", () => {
    expect(scoreReleaseAsset("StegoSetup.exe", "windows-x64")).toBe(0);
    expect(scoreReleaseAsset("StegoSetup.exe", "windows-arm64")).toBe(0);
  });

  it("rejects wrong-operating-system assets even when the extension family overlaps", () => {
    expect(scoreReleaseAsset("Stego-0.1.0-linux-x64.zip", "windows-x64")).toBe(0);
    expect(scoreReleaseAsset("Stego-0.1.0-windows-x64.zip", "linux-x64")).toBe(0);
    expect(scoreReleaseAsset("Stego-0.1.0-macos-arm64.dmg", "linux-arm64")).toBe(0);
  });

  it("requires an OS token for portable archives", () => {
    expect(scoreReleaseAsset("Stego-0.1.0-x64.zip", "windows-x64")).toBe(0);
    expect(scoreReleaseAsset("Stego-0.1.0-windows-x64.zip", "windows-x64")).toBeGreaterThan(0);
  });

  it("prefers the desktop installer over CLI archives from the same release", () => {
    const mixed = [
      asset("stego-0.2.1-win32-x64.zip"),
      asset("stego-0.2.1-linux-x64.tar.gz"),
      asset("Stego-0.2.1-x64.exe"),
      asset("Stego-0.2.1-amd64.deb"),
      asset("Stego-x64.AppImage"),
    ];

    expect(findAssetForTarget(mixed, "windows-x64")?.name).toBe("Stego-0.2.1-x64.exe");
    expect(findAssetForTarget(mixed, "linux-x64")?.name).toBe("Stego-x64.AppImage");
  });
});
