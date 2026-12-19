import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { SUBMODULE, gitfileTarget, worktreeSetup } from "../scripts/lib/worktreeSetup.ts";

const cleanGitEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  return {
    ...env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  };
};

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-worktree-setup-")));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const git = (cwd: string, ...args: ReadonlyArray<string>) => {
  const result = spawnSync("git", ["-c", "protocol.file.allow=always", "-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8",
    env: cleanGitEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} in ${cwd} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
};

const runWithCleanGitEnv = <T>(fn: () => T): T => {
  const saved = new Map<string, string | undefined>();
  const keys = [
    ...Object.keys(process.env).filter((k) => k.startsWith("GIT_")),
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_NOSYSTEM",
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
  ];
  for (const key of keys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
  });
  try {
    return fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

let fixtureCount = 0;

/**
 * Creates a superproject with `vendor/t3code` submodule pinned at `second` on `main` and `first` on `old`,
 * plus an `unfetched` third commit only in upstream.
 */
const createSuperproject = (options?: { readonly shallow?: boolean }) => {
  const dir = path.join(scratch, String(++fixtureCount));
  const upstream = path.join(dir, "upstream");
  fs.mkdirSync(upstream, { recursive: true });
  git(upstream, "init", "--quiet");
  fs.writeFileSync(path.join(upstream, "a.txt"), "one\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "--quiet", "-m", "one");
  const first = git(upstream, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(upstream, "a.txt"), "two\n");
  git(upstream, "commit", "--quiet", "-am", "two");
  const second = git(upstream, "rev-parse", "HEAD");

  const main = path.join(dir, "main");
  fs.mkdirSync(main);
  git(main, "init", "--quiet");
  if (options?.shallow) {
    git(main, "submodule", "--quiet", "add", "--depth", "1", `file://${upstream}`, SUBMODULE);
    git(main, "commit", "--quiet", "-am", "pin two shallow");
  } else {
    git(main, "submodule", "--quiet", "add", upstream, SUBMODULE);
    git(path.join(main, SUBMODULE), "checkout", "--quiet", first);
    git(main, "commit", "--quiet", "-am", "pin one");
    git(main, "branch", "old");
    git(path.join(main, SUBMODULE), "checkout", "--quiet", second);
    git(main, "commit", "--quiet", "-am", "pin two");
  }
  git(main, "config", "submodule.recurse", "true");

  // Commit only in upstream (never fetched by main).
  fs.writeFileSync(path.join(upstream, "a.txt"), "three\n");
  git(upstream, "commit", "--quiet", "-am", "three");
  const unfetched = git(upstream, "rev-parse", "HEAD");

  return { dir, main, upstream, first, second, unfetched };
};

const createBrokenWorktree = (fixture: ReturnType<typeof createSuperproject>) => {
  const worktree = path.join(fixture.dir, "deep", "linked");
  git(fixture.main, "-c", "submodule.recurse=false", "worktree", "add", "--quiet", "-b", "linked", worktree);
  const sub = path.join(worktree, SUBMODULE);
  fs.rmSync(sub, { recursive: true, force: true });
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, "a.txt"), "two\n");
  fs.writeFileSync(path.join(sub, ".git"), "gitdir: ../../../.git/worktrees/elsewhere/modules/vendor/t3code\n");
  return worktree;
};

const gitDirOf = (checkout: string) => git(checkout, "rev-parse", "--absolute-git-dir");

describe("worktreeSetup", () => {
  test("populates an uninitialised linked worktree offline by borrowing main's objects", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const worktree = path.join(fixture.dir, "deep", "fresh");
      git(fixture.main, "-c", "submodule.recurse=false", "worktree", "add", "--quiet", "-b", "fresh", worktree);
      // Remove upstream to prove no network/upstream clone happens.
      fs.rmSync(fixture.upstream, { recursive: true });

      const result = worktreeSetup(worktree);
      expect(result.kind).toBe("populated");

      const own = path.join(gitDirOf(worktree), "modules", SUBMODULE);
      expect(gitfileTarget(path.join(worktree, SUBMODULE, ".git"))).toBe(own);
      expect(fs.readFileSync(path.join(own, "objects", "info", "alternates"), "utf8").trim()).toBe(
        path.join(fixture.main, ".git", "modules", SUBMODULE, "objects"),
      );
      expect(fs.readFileSync(path.join(worktree, SUBMODULE, "a.txt"), "utf8")).toBe("two\n");
      expect(git(path.join(worktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
      expect(git(worktree, "status", "--porcelain")).toBe("");

      // Switching branches recurses cleanly using borrowed objects.
      git(worktree, "switch", "--quiet", "--detach", "old");
      expect(git(path.join(worktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.first);
      expect(fs.readFileSync(path.join(worktree, SUBMODULE, "a.txt"), "utf8")).toBe("one\n");

      // Main checkout is untouched; second run is a no-op.
      expect(git(path.join(fixture.main, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
      expect(worktreeSetup(worktree)).toEqual({ kind: "healthy" });
    });
  });

  test("populates an uninitialised linked worktree even when the main submodule is shallow", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject({ shallow: true });
      expect(git(path.join(fixture.main, SUBMODULE), "rev-parse", "--is-shallow-repository")).toBe("true");
      const worktree = path.join(fixture.dir, "deep", "fresh-shallow");
      git(fixture.main, "-c", "submodule.recurse=false", "worktree", "add", "--quiet", "-b", "fresh-shallow", worktree);
      fs.rmSync(fixture.upstream, { recursive: true });

      const result = worktreeSetup(worktree);
      expect(result.kind).toBe("populated");

      const own = path.join(gitDirOf(worktree), "modules", SUBMODULE);
      expect(fs.existsSync(path.join(own, "shallow"))).toBe(true);
      expect(fs.readFileSync(path.join(worktree, SUBMODULE, "a.txt"), "utf8")).toBe("two\n");
      expect(git(path.join(worktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
      expect(git(worktree, "status", "--porcelain")).toBe("");
    });
  });

  test("repairs a dangling vendor/t3code/.git offline and keeps local edits on disk", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const worktree = createBrokenWorktree(fixture);
      fs.writeFileSync(path.join(worktree, SUBMODULE, "a.txt"), "edited\n");
      fs.rmSync(fixture.upstream, { recursive: true });

      const brokenStatus = spawnSync("git", ["status"], { cwd: worktree, env: cleanGitEnv() });
      expect(brokenStatus.status).not.toBe(0);

      const result = worktreeSetup(worktree);
      expect(result.kind).toBe("repaired");

      const own = path.join(gitDirOf(worktree), "modules", SUBMODULE);
      expect(gitfileTarget(path.join(worktree, SUBMODULE, ".git"))).toBe(own);
      expect(fs.readFileSync(path.join(worktree, SUBMODULE, "a.txt"), "utf8")).toBe("edited\n");
      expect(git(path.join(worktree, SUBMODULE), "status", "--porcelain")).toBe("M a.txt");
      expect(worktreeSetup(worktree)).toEqual({ kind: "healthy" });
    });
  });

  test("fails atomically when borrowed objects lack the pinned commit", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const worktree = createBrokenWorktree(fixture);
      git(worktree, "-c", "submodule.recurse=false", "update-index", "--cacheinfo", `160000,${fixture.unfetched},${SUBMODULE}`);
      git(worktree, "-c", "submodule.recurse=false", "commit", "--quiet", "-m", "pin three");
      const own = path.join(gitDirOf(worktree), "modules", SUBMODULE);

      for (const _run of [1, 2]) {
        const result = worktreeSetup(worktree);
        expect(result.kind).toBe("failed");
        expect(fs.readFileSync(path.join(worktree, SUBMODULE, ".git"), "utf8")).toBe(
          "gitdir: ../../../.git/worktrees/elsewhere/modules/vendor/t3code\n",
        );
        expect(fs.existsSync(own)).toBe(false);
      }
    });
  });

  test("ignores inherited GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const worktree = createBrokenWorktree(fixture);
      const gitDir = gitDirOf(worktree);
      const index = path.join(gitDir, "index");
      const before = fs.readFileSync(index);
      Object.assign(process.env, { GIT_DIR: gitDir, GIT_WORK_TREE: worktree, GIT_INDEX_FILE: index });

      const result = worktreeSetup(worktree);
      expect(result.kind).toBe("repaired");
      expect(fs.readFileSync(index).equals(before)).toBe(true);
      expect(git(worktree, "status", "--porcelain")).toBe("");
      expect(git(path.join(worktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
    });
  });
});
