import { describe, expect, it } from "vite-plus/test";

import { detectPlatform, isDesktopPlatform, normalizeArchitecture } from "./platform";

describe("detectPlatform", () => {
  it.each([
    {
      name: "Android user agents win over their embedded Linux token",
      userAgent:
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36",
      maxTouchPoints: 5,
      expected: { os: "android" },
    },
    {
      name: "iPad Safari with a desktop user agent is iOS",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15",
      maxTouchPoints: 5,
      expected: { os: "ios" },
    },
    {
      name: "macOS desktop is detected without trusting the frozen Intel UA as architecture evidence",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15",
      maxTouchPoints: 0,
      expected: { os: "macos" },
    },
    {
      name: "Windows x64 user agents expose x64 when the UA explicitly carries it",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0",
      maxTouchPoints: 0,
      expected: { os: "windows", arch: "x64" },
    },
    {
      name: "Linux arm64 user agents expose arm64",
      userAgent: "Mozilla/5.0 (X11; Linux aarch64; rv:128.0) Gecko/20100101 Firefox/128.0",
      maxTouchPoints: 0,
      expected: { os: "linux", arch: "arm64" },
    },
  ])("$name", ({ userAgent, maxTouchPoints, expected }) => {
    expect(detectPlatform(userAgent, maxTouchPoints)).toEqual(expected);
  });

  it("lets client hints override a flattened desktop user agent", () => {
    expect(
      detectPlatform(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0",
        0,
        { platform: "macOS", architecture: "arm64", bitness: "64" },
      ),
    ).toEqual({ os: "macos", arch: "arm64" });
  });

  it("detects Windows ARM64 through client hints", () => {
    expect(
      detectPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 0, {
        platform: "Windows",
        architecture: "arm64",
        bitness: "64",
      }),
    ).toEqual({ os: "windows", arch: "arm64" });
  });

  it("treats desktop platforms as download targets and mobile platforms as release-page visitors", () => {
    expect(isDesktopPlatform(detectPlatform("Windows NT 10.0; Win64; x64", 0))).toBe(true);
    expect(isDesktopPlatform(detectPlatform("Android 15; Pixel 9", 5))).toBe(false);
  });
});

describe("normalizeArchitecture", () => {
  it.each([
    ["arm64", "64", "arm64"],
    ["arm", "64", "arm64"],
    ["aarch64", "64", "arm64"],
    ["x86_64", "64", "x64"],
    ["amd64", "64", "x64"],
    ["x86", "64", "x64"],
    ["x86", "32", undefined],
  ] as const)("%s/%s -> %s", (architecture, bitness, expected) => {
    expect(normalizeArchitecture(architecture, bitness)).toBe(expected);
  });
});
