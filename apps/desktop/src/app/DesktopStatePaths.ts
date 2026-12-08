import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(stegoHome: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(stegoHome)) {
    return Option.none();
  }
  const trimmed = stegoHome.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly stegoHome: Option.Option<string>;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.stegoHome), () =>
    input.joinPath(input.homeDirectory, ".stego"),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly stegoHome: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.stegoHome));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
