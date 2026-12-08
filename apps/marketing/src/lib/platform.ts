export type DesktopOs = "windows" | "macos" | "linux";
export type MobileOs = "ios" | "android";
export type CpuArch = "arm64" | "x64";

export type Platform =
  | { readonly os: DesktopOs; readonly arch?: CpuArch | undefined }
  | { readonly os: MobileOs; readonly arch?: CpuArch | undefined };

export interface PlatformClientHints {
  readonly platform?: string | undefined;
  readonly architecture?: string | undefined;
  readonly bitness?: string | undefined;
  readonly mobile?: boolean | undefined;
}

export function normalizeArchitecture(
  architecture: string | undefined,
  bitness?: string | undefined,
): CpuArch | undefined {
  const value = architecture?.trim().toLowerCase();
  if (!value) return undefined;
  if (/^(arm64|aarch64|armv8|armv9)/.test(value)) return "arm64";
  if (value === "arm" && bitness === "64") return "arm64";
  if (/^(x86_64|x64|amd64|intel64)/.test(value)) return "x64";
  if ((value === "x86" || value === "ia32") && bitness === "64") return "x64";
  return undefined;
}

function architectureFromUserAgent(userAgent: string): CpuArch | undefined {
  if (/aarch64|arm64/i.test(userAgent)) return "arm64";
  if (/x86_64|amd64|x64|intel64/i.test(userAgent)) return "x64";
  // Desktop Mac user agents still say Intel on many Apple Silicon browsers, so they are not
  // evidence of x64. Only client hints or an explicit ARM token can reliably reveal macOS arch.
  return undefined;
}

/**
 * Detects the desktop OS and, when the browser exposes it, CPU architecture. Client hints win over
 * user-agent strings because modern browsers freeze or flatten several UA tokens (especially on
 * Apple Silicon). Mobile platforms are detected first because Android UAs contain "Linux" and
 * iPadOS can masquerade as macOS.
 */
export function detectPlatform(
  userAgent: string,
  maxTouchPoints = 0,
  hints: PlatformClientHints = {},
): Platform | null {
  const ua = userAgent.toLowerCase();
  const hintPlatform = hints.platform?.toLowerCase() ?? "";
  const arch =
    normalizeArchitecture(hints.architecture, hints.bitness) ??
    architectureFromUserAgent(userAgent);

  const looksAndroid = hintPlatform === "android" || ua.includes("android");
  const looksIos =
    /iphone|ipad|ipod/.test(ua) ||
    hintPlatform === "ios" ||
    // iPadOS Safari sends a macOS user agent by default; only the touch screen tells it apart.
    ((hintPlatform === "macos" || ua.includes("mac os") || ua.includes("macintosh")) &&
      maxTouchPoints > 1);

  if (looksAndroid) return { os: "android", ...(arch ? { arch } : {}) };
  if (looksIos) return { os: "ios", ...(arch ? { arch } : {}) };

  if (hintPlatform === "windows" || /windows|win32|win64|wow64/.test(ua)) {
    return { os: "windows", ...(arch ? { arch } : {}) };
  }

  if (hintPlatform === "macos" || ua.includes("mac os") || ua.includes("macintosh")) {
    return { os: "macos", ...(arch ? { arch } : {}) };
  }

  if (
    hintPlatform === "linux" ||
    hintPlatform === "chrome os" ||
    /linux|freebsd|openbsd|netbsd|x11/.test(ua)
  ) {
    return { os: "linux", ...(arch ? { arch } : {}) };
  }

  return null;
}

export const isDesktopPlatform = (
  platform: Platform | null,
): platform is Extract<Platform, { readonly os: DesktopOs }> =>
  platform?.os === "windows" || platform?.os === "macos" || platform?.os === "linux";
