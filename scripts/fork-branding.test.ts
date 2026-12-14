// @effect-diagnostics nodeBuiltinImport:off - Static source scanning stays synchronous and dependency-free.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const root = NodePath.resolve(import.meta.dirname, "..");

const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  ".expo",
  ".nitro",
  ".turbo",
  "coverage",
  "out",
  ".next",
]);

function* walkSourceFiles(
  directory: string,
  extensionPattern: RegExp,
): Generator<string, void, void> {
  for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) yield* walkSourceFiles(path, extensionPattern);
    } else if (extensionPattern.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name)) {
      yield path;
    }
  }
}

const sourceFiles = (relativeRoots: ReadonlyArray<string>, extensionPattern: RegExp) => {
  const files: Array<string> = [];
  for (const relative of relativeRoots) {
    const absolute = NodePath.join(root, relative);
    const stat = NodeFS.existsSync(absolute) ? NodeFS.statSync(absolute) : null;
    if (stat?.isDirectory()) {
      files.push(...walkSourceFiles(absolute, extensionPattern));
    } else if (stat?.isFile() && extensionPattern.test(absolute)) {
      files.push(absolute);
    }
  }
  return files;
};

const TS_ROOTS = [
  "apps/web/src",
  "apps/desktop/src",
  "apps/mobile/src",
  "apps/mobile-nitro/src",
  "apps/server/src/triage",
  "apps/server/src/provider/ModelManifest.ts",
  "packages/contracts/src/environmentHttp.ts",
] as const;

const UPSTREAM_REPOSITORY_PATTERNS = [
  "github.com/pingdotgg/t3code",
  "raw.githubusercontent.com/pingdotgg/t3code",
] as const;

const hitsInFile = (path: string, patterns: ReadonlyArray<string>) => {
  const source = NodeFS.readFileSync(path, "utf8");
  return patterns.filter((pattern) => source.includes(pattern));
};

describe("fork branding", () => {
  it("keeps upstream t3code repository links out of user-facing source", () => {
    const failures: Array<string> = [];
    for (const path of sourceFiles(TS_ROOTS, /\.(?:ts|tsx|json)$/)) {
      const hits = hitsInFile(path, UPSTREAM_REPOSITORY_PATTERNS);
      if (hits.length > 0) {
        failures.push(`${NodePath.relative(root, path)}: ${hits.join(", ")}`);
      }
    }
    expect(failures, `upstream repository links remain:\n${failures.join("\n")}`).toEqual([]);
  });

  it("keeps retired upstream account guidance and store links out of the web app", () => {
    const patterns = [
      "We do not recommend managing multiple",
      "apps.apple.com/us/app/t3-code-remote",
    ];
    const failures: Array<string> = [];
    for (const path of sourceFiles(["apps/web/src"], /\.(?:ts|tsx)$/)) {
      const hits = hitsInFile(path, patterns);
      if (hits.length > 0) {
        failures.push(`${NodePath.relative(root, path)}: ${hits.join(", ")}`);
      }
    }
    expect(failures, `retired upstream copy remains:\n${failures.join("\n")}`).toEqual([]);
  });

  it("keeps the legacy T3 glyph path out of every visual mark", () => {
    const failures: Array<string> = [];
    for (const path of sourceFiles(["assets", "apps", "packages"], /\.(?:svg|xml|tsx)$/)) {
      const hits = hitsInFile(path, ["M33.4509"]);
      if (hits.length > 0) {
        failures.push(NodePath.relative(root, path));
      }
    }
    expect(failures, `legacy T3 glyph path remains:\n${failures.join("\n")}`).toEqual([]);
  });
});
