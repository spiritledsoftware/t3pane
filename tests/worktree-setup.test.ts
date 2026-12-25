import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { SUBMODULE, gitfileTarget, worktreeSetup } from "../scripts/lib/worktreeSetup.ts";
import { runWorktreeSetup } from "../scripts/worktree-setup.ts";

const TEST_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};

const cleanGitEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  return { ...env, ...TEST_GIT_ENV };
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
  const initialKeys = new Set([
    ...Object.keys(process.env).filter((k) => k.startsWith("GIT_")),
    ...Object.keys(TEST_GIT_ENV),
  ]);
  for (const key of initialKeys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  Object.assign(process.env, TEST_GIT_ENV);
  try {
    return fn();
  } finally {
    // Clear any GIT_* keys added during fn() before restoring the original environment.
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("GIT_")) delete process.env[key];
    }
    for (const [key, value] of saved) {
      if (value !== undefined) process.env[key] = value;
    }
  }
};

let fixtureCount = 0;

type SuperprojectFixture = {
  readonly dir: string;
  readonly main: string;
  readonly upstream: string;
  readonly first: string;
  readonly second: string;
  readonly unfetched: string;
};

const superprojectTemplates: Partial<Record<"normal" | "shallow", SuperprojectFixture>> = {};

const buildSuperprojectTemplate = (shallow: boolean): SuperprojectFixture => {
  const dir = path.join(scratch, shallow ? "template-shallow" : "template-normal");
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
  if (shallow) {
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

/**
 * Creates an isolated superproject with `vendor/t3code` submodule pinned at `second` on `main` and `first` on `old`,
 * plus an `unfetched` third commit only in upstream. Clones from a cached template directory to avoid ~12 serial git
 * subprocesses per test.
 */
const createSuperproject = (options?: { readonly shallow?: boolean }): SuperprojectFixture => {
  const key = options?.shallow ? "shallow" : "normal";
  const template = (superprojectTemplates[key] ??= buildSuperprojectTemplate(Boolean(options?.shallow)));

  const dir = path.join(scratch, String(++fixtureCount));
  fs.cpSync(template.dir, dir, { recursive: true });
  const main = path.join(dir, "main");
  const upstream = path.join(dir, "upstream");

  for (const relPath of [
    ".gitmodules",
    path.join(".git", "config"),
    path.join(".git", "modules", SUBMODULE, "config"),
  ]) {
    const file = path.join(main, relPath);
    const content = fs.readFileSync(file, "utf8");
    const rewritten = content.replaceAll(template.upstream, upstream);
    if (rewritten !== content) fs.writeFileSync(file, rewritten);
  }

  return {
    dir,
    main,
    upstream,
    first: template.first,
    second: template.second,
    unfetched: template.unfetched,
  };
};

const addWorktree = (fixture: ReturnType<typeof createSuperproject>, name: string, targetPath?: string) => {
  const worktree = targetPath ?? path.join(fixture.dir, "deep", name);
  git(fixture.main, "-c", "submodule.recurse=false", "worktree", "add", "--quiet", "-b", name, worktree);
  return worktree;
};

const createBrokenWorktree = (fixture: ReturnType<typeof createSuperproject>) => {
  const worktree = addWorktree(fixture, "linked");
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
      const worktree = addWorktree(fixture, "fresh");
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

  test("populates cleanly even when the submodule's parent directory (vendor/) does not exist", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const worktree = addWorktree(fixture, "no-vendor-dir");
      fs.rmSync(path.join(worktree, "vendor"), { recursive: true, force: true });
      fs.rmSync(fixture.upstream, { recursive: true });

      const result = worktreeSetup(worktree);
      expect(result.kind).toBe("populated");
      expect(fs.readFileSync(path.join(worktree, SUBMODULE, "a.txt"), "utf8")).toBe("two\n");
      expect(git(path.join(worktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
      expect(git(worktree, "status", "--porcelain")).toBe("");
    });
  });

  test("populates an uninitialised linked worktree even when the main submodule is shallow", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject({ shallow: true });
      expect(git(path.join(fixture.main, SUBMODULE), "rev-parse", "--is-shallow-repository")).toBe("true");
      const worktree = addWorktree(fixture, "fresh-shallow");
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

  test("preserves main's shallow boundary after targeted single-commit fallback fetch", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject({ shallow: true });
      const worktree = addWorktree(fixture, "shallow-fetch");
      git(worktree, "-c", "submodule.recurse=false", "update-index", "--cacheinfo", `160000,${fixture.unfetched},${SUBMODULE}`);
      git(worktree, "-c", "submodule.recurse=false", "commit", "--quiet", "-m", "pin three");

      // Allow file:// transport in the test's git config for the targeted fallback fetch.
      git(fixture.main, "config", "protocol.file.allow", "always");
      git(fixture.upstream, "config", "uploadpack.allowReachableSHA1InWant", "true");

      const result = worktreeSetup(worktree);
      expect(result.kind).toBe("populated");

      const own = path.join(gitDirOf(worktree), "modules", SUBMODULE);
      const shallowEntries = new Set(
        fs
          .readFileSync(path.join(own, "shallow"), "utf8")
          .split(/\r?\n/)
          .filter(Boolean),
      );
      expect(shallowEntries.has(fixture.second)).toBe(true);
      expect(shallowEntries.has(fixture.unfetched)).toBe(true);
      expect(git(path.join(worktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.unfetched);
      expect(fs.readFileSync(path.join(worktree, SUBMODULE, "a.txt"), "utf8")).toBe("three\n");
      // Switching back to main's shallow pin stays valid with its preserved shallow boundary.
      git(worktree, "switch", "--quiet", "--detach", "HEAD~1");
      expect(git(path.join(worktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
      expect(git(path.join(worktree, SUBMODULE), "rev-list", "--count", "HEAD")).toBe("1");
    });
  });

  test("re-populates cleanly after git submodule deinit (restores core.worktree)", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const worktree = addWorktree(fixture, "deinit");
      expect(worktreeSetup(worktree).kind).toBe("populated");

      git(worktree, "submodule", "deinit", "-f", SUBMODULE);
      expect(fs.existsSync(path.join(worktree, SUBMODULE, ".git"))).toBe(false);

      const result = worktreeSetup(worktree);
      expect(result.kind).toBe("populated");
      expect(git(path.join(worktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
      expect(fs.readFileSync(path.join(worktree, SUBMODULE, "a.txt"), "utf8")).toBe("two\n");
      const own = path.join(gitDirOf(worktree), "modules", SUBMODULE);
      expect(git(worktree, "config", "--file", path.join(own, "config"), "--get", "core.worktree")).not.toBe("");
      expect(git(worktree, "status", "--porcelain")).toBe("");
    });
  });

  test("computes accurate relative core.worktree when accessed through a symlinked directory", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const realWorktree = addWorktree(fixture, "sym", path.join(fixture.dir, "real-deep", "nested", "wt"));
      const symlinkWorktree = path.join(fixture.dir, "wt-link");
      fs.symlinkSync(realWorktree, symlinkWorktree);
      fs.rmSync(fixture.upstream, { recursive: true });

      const result = worktreeSetup(symlinkWorktree);
      expect(result.kind).toBe("populated");
      expect(git(path.join(realWorktree, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
      expect(git(realWorktree, "status", "--porcelain")).toBe("");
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

  test("fails atomically in both repair and populate modes when borrowed objects lack the pinned commit", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const broken = createBrokenWorktree(fixture);
      git(broken, "-c", "submodule.recurse=false", "update-index", "--cacheinfo", `160000,${fixture.unfetched},${SUBMODULE}`);
      git(broken, "-c", "submodule.recurse=false", "commit", "--quiet", "-m", "pin three");
      const brokenOwn = path.join(gitDirOf(broken), "modules", SUBMODULE);

      for (const _run of [1, 2]) {
        const result = worktreeSetup(broken);
        expect(result.kind).toBe("failed");
        expect(fs.readFileSync(path.join(broken, SUBMODULE, ".git"), "utf8")).toBe(
          "gitdir: ../../../.git/worktrees/elsewhere/modules/vendor/t3code\n",
        );
        expect(fs.existsSync(brokenOwn)).toBe(false);
      }

      // Also verify populate fails cleanly and leaves workTree empty when upstream is unreachable.
      const fresh = addWorktree(fixture, "fresh-missing");
      git(fresh, "-c", "submodule.recurse=false", "update-index", "--cacheinfo", `160000,${fixture.unfetched},${SUBMODULE}`);
      git(fresh, "-c", "submodule.recurse=false", "commit", "--quiet", "-m", "pin three");
      fs.rmSync(fixture.upstream, { recursive: true });

      const freshOwn = path.join(gitDirOf(fresh), "modules", SUBMODULE);
      const popResult = worktreeSetup(fresh);
      expect(popResult.kind).toBe("failed");
      expect(fs.existsSync(freshOwn)).toBe(false);
      expect(fs.readdirSync(path.join(fresh, SUBMODULE))).toEqual([]);
    });
  });

  test("handles symlinked .git and non-directory workTree without throwing", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const worktree = addWorktree(fixture, "dangling-symlink");
      const sub = path.join(worktree, SUBMODULE);
      fs.mkdirSync(sub, { recursive: true });
      fs.symlinkSync(path.join(fixture.dir, "does-not-exist"), path.join(sub, ".git"));
      expect(gitfileTarget(path.join(sub, ".git"))).toBeUndefined();
      // Dangling symlink `.git` is treated as broken and repaired cleanly.
      const repaired = worktreeSetup(worktree);
      expect(repaired.kind).toBe("repaired");

      // Non-directory `vendor/t3code` returns `{ kind: "failed" }` instead of throwing ENOTDIR.
      const badTree = addWorktree(fixture, "file-as-sub");
      fs.rmSync(path.join(badTree, SUBMODULE), { recursive: true, force: true });
      fs.writeFileSync(path.join(badTree, SUBMODULE), "not a dir\n");
      const failed = worktreeSetup(badTree);
      expect(failed.kind).toBe("failed");
    });
  });

  test("ignores inherited GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE without leaking them", () => {
    const outer = {
      GIT_DIR: process.env.GIT_DIR,
      GIT_WORK_TREE: process.env.GIT_WORK_TREE,
      GIT_INDEX_FILE: process.env.GIT_INDEX_FILE,
    };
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
    expect(process.env.GIT_DIR).toBe(outer.GIT_DIR);
    expect(process.env.GIT_WORK_TREE).toBe(outer.GIT_WORK_TREE);
    expect(process.env.GIT_INDEX_FILE).toBe(outer.GIT_INDEX_FILE);
  });
});

describe("runWorktreeSetup", () => {
  const createUninitialisedClone = (fixture: ReturnType<typeof createSuperproject>, name: string) => {
    const clone = path.join(fixture.dir, name);
    git(fixture.dir, "clone", "--quiet", fixture.main, clone);
    git(clone, "config", "--file", ".gitmodules", `submodule.${SUBMODULE}.url`, fixture.upstream);
    const gitConfig = path.join(fixture.dir, `${name}.gitconfig`);
    fs.writeFileSync(gitConfig, '[protocol "file"]\n\tallow = always\n');
    process.env.GIT_CONFIG_GLOBAL = gitConfig;
    return clone;
  };

  test("auto-initialises an uninitialised submodule and exits 0", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const clone = createUninitialisedClone(fixture, "fresh-clone");
      expect(worktreeSetup(clone).kind).toBe("uninitialised");

      const logs: string[] = [];
      const errors: string[] = [];
      const outcome = runWorktreeSetup(clone, {
        log: (line) => logs.push(line),
        error: (line) => errors.push(line),
      });

      expect(outcome.exitCode).toBe(0);
      expect(outcome.result.kind).toBe("populated");
      expect(logs).toHaveLength(1);
      expect(errors).toEqual([]);
      expect(git(path.join(clone, SUBMODULE), "rev-parse", "HEAD")).toBe(fixture.second);
      expect(fs.readFileSync(path.join(clone, SUBMODULE, "a.txt"), "utf8")).toBe("two\n");
      expect(worktreeSetup(clone)).toEqual({ kind: "healthy" });
    });
  });

  test("exits 1 with actionable stderr when uninitialised submodule cannot be initialised", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const clone = createUninitialisedClone(fixture, "offline-clone");
      fs.rmSync(fixture.upstream, { recursive: true });

      const logs: string[] = [];
      const errors: string[] = [];
      const outcome = runWorktreeSetup(clone, {
        log: (line) => logs.push(line),
        error: (line) => errors.push(line),
      });

      expect(outcome.exitCode).toBe(1);
      expect(outcome.result.kind).toBe("failed");
      expect(logs).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("git submodule update --init vendor/t3code");
    });
  });

  test("exits 1 without clobbering files when .git is invalid and main has no objects to borrow", () => {
    runWithCleanGitEnv(() => {
      const fixture = createSuperproject();
      const clone = createUninitialisedClone(fixture, "broken-no-objects");
      const sub = path.join(clone, SUBMODULE);
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, "a.txt"), "local-edit\n");
      fs.writeFileSync(path.join(sub, ".git"), "gitdir: ../../../missing/modules/vendor/t3code\n");

      const logs: string[] = [];
      const errors: string[] = [];
      const outcome = runWorktreeSetup(clone, {
        log: (line) => logs.push(line),
        error: (line) => errors.push(line),
      });

      expect(outcome.exitCode).toBe(1);
      expect(outcome.result.kind).toBe("failed");
      expect(logs).toEqual([]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("git submodule update --init vendor/t3code");
      expect(fs.readFileSync(path.join(sub, "a.txt"), "utf8")).toBe("local-edit\n");
    });
  });
});
