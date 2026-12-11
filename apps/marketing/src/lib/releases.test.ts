import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { fetchLatestRelease, findAssetForTarget, scoreReleaseAsset } from "./releases";

afterEach(() => {
  vi.unstubAllGlobals();
});

const asset = (name: string) => ({
  name,
  browser_download_url: `https://example.com/${name}`,
});

describe("fetchLatestRelease", () => {
  it("rejects a GitHub API error response instead of returning it as a release", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ message: "Not Found" }, { status: 404 }));

    await expect(fetchLatestRelease()).rejects.toThrow("404");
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
