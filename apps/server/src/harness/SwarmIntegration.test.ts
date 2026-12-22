// @effect-diagnostics nodeBuiltinImport:off - fixtures drive real Git repositories and inspect their indexes directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import { symlinksSupported } from "@stego-dev/shared/testing/symlinks";

import { previewSwarm, integrateSwarm, type SwarmIntegrationInput } from "./SwarmIntegration.ts";

interface Fixture {
  readonly root: string;
  readonly repo: string;
  readonly workerOne: string;
  readonly workerTwo: string;
  readonly baseCommit: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cleanup: () => void;
}

const sha256 = (value: string | Buffer) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

const testGitEnvironment = (globalConfig: string) => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(HostProcess.Environment.defaultValue())) {
    if (key.toUpperCase().startsWith("GIT_")) continue;
    env[key] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = globalConfig;
  return env;
};

const spawnGit = (fixture: Pick<Fixture, "env">, cwd: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.spawnSync("git", [...args], {
    cwd,
    env: fixture.env,
    encoding: "utf8",
    windowsHide: true,
  });

const git = (
  fixture: Pick<Fixture, "env">,
  cwd: string,
  args: ReadonlyArray<string>,
  allowExitCodes: ReadonlyArray<number> = [0],
) => {
  const completed = spawnGit(fixture, cwd, args);
  if (completed.error !== undefined) throw completed.error;
  if (completed.status === null || !allowExitCodes.includes(completed.status)) {
    throw new Error(
      `git ${args.join(" ")} failed in ${cwd} (${completed.status}): ${completed.stderr}`,
    );
  }
  return completed.stdout;
};

const gitExitCode = (fixture: Pick<Fixture, "env">, cwd: string, args: ReadonlyArray<string>) => {
  const completed = spawnGit(fixture, cwd, args);
  if (completed.error !== undefined) throw completed.error;
  return completed.status;
};

const write = (root: string, path: string, contents: string) => {
  const file = NodePath.join(root, ...path.split("/"));
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(file, contents);
};

const commitAll = (fixture: Fixture, cwd: string, message: string) => {
  git(fixture, cwd, ["add", "-A"]);
  git(fixture, cwd, ["commit", "-qm", message]);
};

const makeFixture = (): Fixture => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-swarm-integration-test-"));
  const repo = NodePath.join(root, "repo");
  const workerOne = NodePath.join(root, "worker-one");
  const workerTwo = NodePath.join(root, "worker-two");
  NodeFS.mkdirSync(repo);
  const globalConfig = NodePath.join(root, "empty-global-config");
  NodeFS.writeFileSync(globalConfig, "");
  const env = testGitEnvironment(globalConfig);
  const fixture = {
    root,
    repo,
    workerOne,
    workerTwo,
    baseCommit: "",
    env,
    cleanup: () => {
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };

  git(fixture, repo, ["init", "-q", "-b", "main"]);
  git(fixture, repo, ["config", "user.name", "Swarm Integration Test"]);
  git(fixture, repo, ["config", "user.email", "swarm-integration@example.test"]);
  write(repo, "owned/one/tracked.txt", "one base\n");
  write(repo, "owned/one/deleted.txt", "one deleted base\n");
  write(repo, "owned/two/tracked.txt", "two base\n");
  write(repo, "shared.txt", "shared base\n");
  write(repo, "conflicted.txt", "conflict base\n");
  write(repo, "typechange-file.txt", "file base\n");
  write(repo, "typechange-dir/inside.txt", "directory base\n");
  commitAll(fixture, repo, "base");
  const baseCommit = git(fixture, repo, ["rev-parse", "HEAD"]).trim();
  git(fixture, repo, ["worktree", "add", "-q", "-b", "worker-one", workerOne, "main"]);
  git(fixture, repo, ["worktree", "add", "-q", "-b", "worker-two", workerTwo, "main"]);
  return { ...fixture, baseCommit };
};

const withFixture = async <A>(use: (fixture: Fixture) => Promise<A>): Promise<A> => {
  const fixture = makeFixture();
  try {
    return await use(fixture);
  } finally {
    fixture.cleanup();
  }
};

const inputFor = (
  fixture: Fixture,
  runId: string,
  jobs: SwarmIntegrationInput["jobs"] = [
    { id: "one", cwd: fixture.workerOne, paths: ["owned/one"] },
    { id: "two", cwd: fixture.workerTwo, paths: ["owned/two"] },
  ],
  baseRef = "main",
): SwarmIntegrationInput => ({
  runId,
  projectRoot: fixture.repo,
  baseRef,
  jobs,
});

const indexHash = (fixture: Fixture, cwd: string) => {
  const gitDir = git(fixture, cwd, ["rev-parse", "--path-format=absolute", "--git-dir"]).trim();
  const index = NodePath.join(gitDir, "index");
  return NodeFS.existsSync(index) ? sha256(NodeFS.readFileSync(index)) : null;
};

const gitState = (fixture: Fixture) => ({
  main: git(fixture, fixture.repo, ["rev-parse", "main"]).trim(),
  workerOne: git(fixture, fixture.workerOne, ["rev-parse", "HEAD"]).trim(),
  workerTwo: git(fixture, fixture.workerTwo, ["rev-parse", "HEAD"]).trim(),
  projectIndex: indexHash(fixture, fixture.repo),
  workerOneIndex: indexHash(fixture, fixture.workerOne),
  workerTwoIndex: indexHash(fixture, fixture.workerTwo),
});

const installReferenceTransactionHook = (fixture: Fixture, marker: string) => {
  const hooksPath = git(fixture, fixture.repo, ["rev-parse", "--git-path", "hooks"]).trim();
  const hooksDir = NodePath.resolve(fixture.repo, hooksPath);
  const portableMarker = marker.replaceAll("\\", "/").replaceAll("'", "'\\''");
  NodeFS.writeFileSync(
    NodePath.join(hooksDir, "reference-transaction"),
    `#!/bin/sh\necho ran > '${portableMarker}'\n`,
    { mode: 0o755 },
  );
};

describe("integrateSwarm", () => {
  it("reviews the actual patch, refuses a changed candidate and publishes only the reviewed tree", async () => {
    await withFixture(async (fixture) => {
      const input = inputFor(fixture, "review");
      const file = "owned/one/review.ts";
      write(fixture.workerOne, file, "wrong");
      const before = gitState(fixture);
      const original = await previewSwarm(input);
      if (original.status !== "candidate") throw new Error("expected a review candidate");
      expect(original.patch).toContain("+wrong");
      const branches = () =>
        git(fixture, fixture.repo, ["branch", "--list", "stego/swarm-integration/*"]).trim();
      expect(branches()).toBe("");
      write(fixture.workerOne, file, "fixed");
      const stale = await integrateSwarm({ ...input, reviewedCandidate: original.fingerprint });
      expect(stale.status).toBe("blocked");
      expect(branches()).toBe("");
      const fixed = await previewSwarm(input);
      if (fixed.status !== "candidate") throw new Error("expected a corrected candidate");
      expect(fixed.patch).toContain("+fixed");
      const approved = await integrateSwarm({ ...input, reviewedCandidate: fixed.fingerprint });
      expect(approved.status).toBe("merged");
      expect(git(fixture, fixture.repo, ["show", approved.commit + ":" + file])).toBe("fixed");
      expect(gitState(fixture)).toEqual(before);
    });
  });
  it("merges disjoint committed, uncommitted, and untracked worker edits into one replay-safe branch", async () => {
    await withFixture(async (fixture) => {
      write(fixture.workerOne, "owned/one/committed.txt", "one committed\n");
      commitAll(fixture, fixture.workerOne, "one committed");
      write(fixture.workerOne, "owned/one/tracked.txt", "one modified\n");
      git(fixture, fixture.workerOne, ["add", "--", "owned/one/tracked.txt"]);
      NodeFS.rmSync(NodePath.join(fixture.workerOne, "owned", "one", "deleted.txt"));
      write(fixture.workerOne, "owned/one/untracked.txt", "one untracked\n");
      write(fixture.workerOne, "owned/one/bracket[one].txt", "one literal glob path\n");
      write(fixture.workerTwo, "owned/two/committed.txt", "two committed\n");
      commitAll(fixture, fixture.workerTwo, "two committed");

      const before = gitState(fixture);
      const marker = NodePath.join(fixture.root, "reference-hook-ran");
      installReferenceTransactionHook(fixture, marker);
      const input = inputFor(fixture, "merge-disjoint");
      const [result, concurrent] = await Promise.all([
        integrateSwarm(input),
        integrateSwarm(input),
      ]);

      expect(concurrent).toEqual(result);
      expect(result.status).toBe("merged");
      expect(result.reason).toBeNull();
      expect(result.branch).toMatch(/^stego\/swarm-integration\/[0-9a-f]{64}$/);
      expect(result.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(result.paths).toEqual([
        "owned/one/bracket[one].txt",
        "owned/one/committed.txt",
        "owned/one/deleted.txt",
        "owned/one/tracked.txt",
        "owned/one/untracked.txt",
        "owned/two/committed.txt",
      ]);
      if (result.branch === null || result.commit === null) {
        throw new Error("merged integration did not name its branch and commit");
      }

      const show = (path: string) =>
        git(fixture, fixture.repo, ["show", `${result.branch}:${path}`]);
      expect(show("owned/one/committed.txt")).toBe("one committed\n");
      expect(show("owned/one/tracked.txt")).toBe("one modified\n");
      expect(show("owned/one/untracked.txt")).toBe("one untracked\n");
      expect(show("owned/one/bracket[one].txt")).toBe("one literal glob path\n");
      expect(show("owned/two/committed.txt")).toBe("two committed\n");
      expect([1, 128]).toContain(
        gitExitCode(fixture, fixture.repo, [
          "cat-file",
          "-e",
          `${result.branch}:owned/one/deleted.txt`,
        ]),
      );
      expect(git(fixture, fixture.repo, ["rev-parse", `${result.branch}^`]).trim()).toBe(
        fixture.baseCommit,
      );
      expect(
        git(fixture, fixture.repo, ["rev-list", "--count", `main..${result.branch}`]).trim(),
      ).toBe("1");
      expect(gitState(fixture)).toEqual(before);
      expect(NodeFS.existsSync(marker)).toBe(false);

      const replay = await integrateSwarm(input);
      expect(replay).toEqual(result);
      const reorderedReplay = await integrateSwarm({
        ...input,
        jobs: [...input.jobs].reverse().map((job) => ({
          ...job,
          paths: [...job.paths].reverse(),
        })),
      });
      expect(reorderedReplay).toEqual(result);

      write(fixture.workerOne, "owned/one/tracked.txt", "changed after the first integration\n");
      const stale = await integrateSwarm(input);
      expect(stale.status).toBe("blocked");
      expect(stale.branch).toBeNull();
      expect(stale.commit).toBeNull();
      expect(stale.reason).toContain("refusing to overwrite");
      expect(git(fixture, fixture.repo, ["rev-parse", result.branch]).trim()).toBe(result.commit);
    });
  });

  it("integrates file-to-directory and directory-to-file typechanges", async () => {
    await withFixture(async (fixture) => {
      NodeFS.rmSync(NodePath.join(fixture.workerOne, "typechange-file.txt"));
      write(fixture.workerOne, "typechange-file.txt/nested.txt", "now a directory\n");
      NodeFS.rmSync(NodePath.join(fixture.workerOne, "typechange-dir"), { recursive: true });
      write(fixture.workerOne, "typechange-dir", "now a file\n");

      const result = await integrateSwarm(
        inputFor(fixture, "typechanges", [
          { id: "one", cwd: fixture.workerOne, paths: ["typechange-file.txt", "typechange-dir"] },
        ]),
      );

      expect(result.status).toBe("merged");
      expect(result.paths).toEqual([
        "typechange-dir",
        "typechange-dir/inside.txt",
        "typechange-file.txt",
        "typechange-file.txt/nested.txt",
      ]);
      if (result.branch === null) throw new Error("typechange integration did not name a branch");
      expect(
        git(fixture, fixture.repo, ["show", `${result.branch}:typechange-file.txt/nested.txt`]),
      ).toBe("now a directory\n");
      expect(git(fixture, fixture.repo, ["show", `${result.branch}:typechange-dir`])).toBe(
        "now a file\n",
      );
      expect(
        git(fixture, fixture.repo, ["ls-tree", result.branch, "typechange-file.txt"]),
      ).toContain(" tree ");
      expect(git(fixture, fixture.repo, ["ls-tree", result.branch, "typechange-dir"])).toContain(
        " blob ",
      );
    });
  });

  it("reports unchanged without creating a branch when workers have no integrable edits", async () => {
    await withFixture(async (fixture) => {
      const result = await integrateSwarm(inputFor(fixture, "unchanged"));

      expect(result).toEqual({
        status: "unchanged",
        branch: null,
        commit: null,
        paths: [],
        reason: null,
      });
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("fingerprints unchanged previews and blocks integration when files appear or base changes", async () => {
    await withFixture(async (fixture) => {
      const input = inputFor(fixture, "unchanged-review");
      const preview = await previewSwarm(input);
      expect(preview).toEqual({
        status: "candidate",
        fingerprint: `unchanged:${fixture.baseCommit}`,
        patch: "",
      });
      if (preview.status !== "candidate") throw new Error("expected unchanged candidate");

      const confirmed = await integrateSwarm({ ...input, reviewedCandidate: preview.fingerprint });
      expect(confirmed).toEqual({
        status: "unchanged",
        branch: null,
        commit: null,
        paths: [],
        reason: null,
      });

      const bare = await integrateSwarm({ ...input, reviewedCandidate: "unchanged" });
      expect(bare.status).toBe("blocked");

      const staleBase = await integrateSwarm({
        ...input,
        reviewedCandidate: `unchanged:${"0".repeat(fixture.baseCommit.length)}`,
      });
      expect(staleBase.status).toBe("blocked");

      write(fixture.workerOne, "owned/one/late.txt", "late edit\n");
      const changed = await integrateSwarm({ ...input, reviewedCandidate: preview.fingerprint });
      expect(changed.status).toBe("blocked");
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("reports overlapping edits as a conflict and creates nothing", async () => {
    await withFixture(async (fixture) => {
      write(fixture.workerOne, "shared.txt", "one side\n");
      write(fixture.workerTwo, "shared.txt", "two side\n");
      const before = git(fixture, fixture.repo, ["rev-parse", "main"]).trim();
      const result = await integrateSwarm(
        inputFor(fixture, "overlap", [
          { id: "one", cwd: fixture.workerOne, paths: ["shared.txt"] },
          { id: "two", cwd: fixture.workerTwo, paths: ["shared.txt"] },
        ]),
      );

      expect(result.status).toBe("conflict");
      expect(result.branch).toBeNull();
      expect(result.commit).toBeNull();
      expect(result.paths).toEqual(["shared.txt"]);
      expect(result.reason).toContain("overlapping worker edits");
      expect(git(fixture, fixture.repo, ["rev-parse", "main"]).trim()).toBe(before);
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("reports an unresolved worker merge as a conflict", async () => {
    await withFixture(async (fixture) => {
      write(fixture.repo, "conflicted.txt", "main side\n");
      commitAll(fixture, fixture.repo, "main side");
      write(fixture.workerOne, "conflicted.txt", "worker side\n");
      commitAll(fixture, fixture.workerOne, "worker side");
      git(fixture, fixture.workerOne, ["merge", "--no-edit", "main"], [0, 1]);

      const result = await integrateSwarm(
        inputFor(
          fixture,
          "dirty-conflict",
          [{ id: "one", cwd: fixture.workerOne, paths: ["conflicted.txt"] }],
          fixture.baseCommit,
        ),
      );

      expect(result.status).toBe("conflict");
      expect(result.branch).toBeNull();
      expect(result.paths).toEqual(["conflicted.txt"]);
      expect(result.reason).toContain("unresolved merge conflicts");
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("reports an unfinished worker merge even without unresolved entries", async () => {
    await withFixture(async (fixture) => {
      write(fixture.repo, "unfinished-merge.txt", "main side\n");
      commitAll(fixture, fixture.repo, "unfinished merge source");
      git(fixture, fixture.workerOne, ["merge", "--no-commit", "--no-ff", "main"]);

      const result = await integrateSwarm(
        inputFor(
          fixture,
          "unfinished-operation",
          [{ id: "one", cwd: fixture.workerOne, paths: ["unfinished-merge.txt"] }],
          fixture.baseCommit,
        ),
      );

      expect(result.status).toBe("conflict");
      expect(result.branch).toBeNull();
      expect(result.reason).toContain("unfinished Git operation");
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("blocks a worker that does not descend from the approved base", async () => {
    await withFixture(async (fixture) => {
      write(fixture.repo, "later.txt", "later\n");
      commitAll(fixture, fixture.repo, "later base");

      const result = await integrateSwarm(inputFor(fixture, "invalid-ancestor"));

      expect(result.status).toBe("blocked");
      expect(result.branch).toBeNull();
      expect(result.commit).toBeNull();
      expect(result.reason).toContain("does not descend from the approved base");
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("blocks an unresolvable approved base ref", async () => {
    await withFixture(async (fixture) => {
      const result = await integrateSwarm(
        inputFor(fixture, "missing-base", undefined, "missing-base-ref"),
      );

      expect(result.status).toBe("blocked");
      expect(result.branch).toBeNull();
      expect(result.commit).toBeNull();
      expect(result.reason).toContain('invalid base ref "missing-base-ref"');
    });
  });

  it("blocks worker edits outside owned paths", async () => {
    await withFixture(async (fixture) => {
      write(fixture.workerOne, "outside.txt", "outside\n");

      const result = await integrateSwarm(inputFor(fixture, "outside-ownership"));

      expect(result.status).toBe("blocked");
      expect(result.branch).toBeNull();
      expect(result.paths).toEqual(["outside.txt"]);
      expect(result.reason).toContain("outside its ownership");
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("blocks a checkout from another repository even when it has the same files", async () => {
    await withFixture(async (fixture) => {
      const clone = NodePath.join(fixture.root, "clone");
      git(fixture, fixture.root, ["clone", "-q", fixture.repo, clone]);
      write(clone, "owned/one/tracked.txt", "clone edit\n");

      const result = await integrateSwarm(
        inputFor(fixture, "foreign-repository", [{ id: "one", cwd: clone, paths: ["owned/one"] }]),
      );

      expect(result.status).toBe("blocked");
      expect(result.reason).toContain("common Git repository");
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("blocks the project checkout as a worker", async () => {
    await withFixture(async (fixture) => {
      const result = await integrateSwarm(
        inputFor(fixture, "project-as-worker", [
          { id: "one", cwd: fixture.repo, paths: ["owned/one"] },
        ]),
      );

      expect(result.status).toBe("blocked");
      expect(result.reason).toContain("project checkout");
    });
  });

  it.skipIf(!symlinksSupported)("blocks owned paths that escape through a symlink", async () => {
    await withFixture(async (fixture) => {
      write(fixture.root, "outside-secret.txt", "secret\n");
      NodeFS.symlinkSync(
        NodePath.join(fixture.root, "outside-secret.txt"),
        NodePath.join(fixture.workerOne, "owned", "one", "link.txt"),
        "file",
      );

      const result = await integrateSwarm(inputFor(fixture, "symlink-escape"));

      expect(result.status).toBe("blocked");
      expect(result.paths).toEqual(["owned/one/link.txt"]);
      expect(result.reason).toContain("symlink");
      expect(git(fixture, fixture.repo, ["for-each-ref", "refs/heads/stego"])).toBe("");
    });
  });

  it("refuses to overwrite a pre-existing foreign branch in the run namespace", async () => {
    await withFixture(async (fixture) => {
      const runId = "foreign-branch";
      const runHash = sha256(`stego-swarm-integration\0${runId}`);
      const branch = `stego/swarm-integration/${runHash}`;
      write(fixture.workerOne, "owned/one/tracked.txt", "one modified\n");
      git(fixture, fixture.repo, ["update-ref", `refs/heads/${branch}`, fixture.baseCommit]);

      const result = await integrateSwarm(inputFor(fixture, runId));

      expect(result.status).toBe("blocked");
      expect(result.branch).toBeNull();
      expect(result.commit).toBeNull();
      expect(result.reason).toContain("refusing to overwrite");
      expect(git(fixture, fixture.repo, ["rev-parse", branch]).trim()).toBe(fixture.baseCommit);
    });
  });
});
