// Sets up or repairs a checkout's `vendor/t3code` submodule so linked worktrees borrow objects from the main checkout's
// `<git-common-dir>/modules/vendor/t3code/objects` via `objects/info/alternates` instead of re-cloning t3code from
// scratch. Also repairs a dangling `vendor/t3code/.git` left by checkout caches (pointing it at this checkout's own
// `<git-dir>/modules/vendor/t3code`, never sharing another checkout's module dir).
//
// Plain Node/Bun built-ins only: runs before `bun install`.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/** The submodule managed here. */
export const SUBMODULE = "vendor/t3code";
const INIT_COMMAND = `git submodule update --init ${SUBMODULE}`;

export type WorktreeSetupResult =
  | { readonly kind: "healthy" }
  | { readonly kind: "populated"; readonly message: string }
  | { readonly kind: "repaired"; readonly message: string }
  | { readonly kind: "uninitialised"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

/**
 * The child environment: the caller's, without the GIT_* variables that point git at a repository, index, work tree or
 * object store (a git hook exports GIT_DIR and GIT_INDEX_FILE, and `reset` would then write the superproject's index).
 * Config file selectors and commit identity are kept: they name no repository.
 */
const KEPT_GIT_VARIABLES = /^GIT_(CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_NOSYSTEM|AUTHOR_\w+|COMMITTER_\w+)$/;
const childEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") || KEPT_GIT_VARIABLES.test(key)),
  );

/** Runs git with repository-naming GIT_* variables stripped and submodule recursion off. */
export const git = (args: ReadonlyArray<string>) => {
  const result = spawnSync("git", ["-c", "submodule.recurse=false", ...args], {
    encoding: "utf8",
    env: childEnv(),
  });
  return {
    ok: result.status === 0,
    out: (result.stdout ?? "").trim(),
    err: (result.stderr ?? "").trim(),
  };
};

const realpath = (target: string): string | undefined => {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return undefined;
  }
};

/** Whether `dir` is a git dir whose HEAD names a commit it has: an unborn or dangling HEAD is not usable. */
const hasCommitAtHead = (dir: string) =>
  git([`--git-dir=${dir}`, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).ok;

/** The directory a gitfile names, resolved against the file's own directory as git does; undefined if it names none. */
export const gitfileTarget = (gitfile: string): string | undefined => {
  const match = /^gitdir: (.+)$/m.exec(fs.readFileSync(gitfile, "utf8"));
  return match === null ? undefined : path.resolve(path.dirname(gitfile), match[1]!.trim());
};

/** Where a checkout's submodule lives and the module dirs it may use. */
type Layout = {
  readonly root: string;
  readonly subPath: string;
  readonly workTree: string;
  readonly gitfile: string;
  /** This checkout's own module dir, `<git-dir>/modules/vendor/t3code`. */
  readonly moduleDir: string;
  /** The main checkout's module dir, `<git-common-dir>/modules/vendor/t3code`, whose objects we borrow. */
  readonly mainModuleDir: string;
  readonly isLinkedWorktree: boolean;
};

type Inspection =
  | { readonly kind: "healthy" }
  | { readonly kind: "uninitialised"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "uninitialised-worktree"; readonly layout: Layout; readonly pin: string }
  | { readonly kind: "broken"; readonly layout: Layout; readonly pin: string };

const readPinnedCommit = (root: string, subPath: string): string | undefined =>
  /^160000 commit ([0-9a-f]+)\t/.exec(git(["-C", root, "ls-tree", "HEAD", subPath]).out)?.[1];

/**
 * Reads the checkout at `root` without writing. Healthy: the submodule's `.git` is a directory, or a gitfile naming
 * this checkout's own module dir, and either has a commit at HEAD. The pointer is read as a file, never through git:
 * with it broken, `git -C <submodule>` acts on the superproject.
 */
export const inspectCheckout = (root: string): Inspection => {
  const gitDir = git(["-C", root, "rev-parse", "--absolute-git-dir"]);
  const commonDir = git(["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!gitDir.ok || !commonDir.ok) {
    return { kind: "failed", message: `${root} is not a git checkout: ${gitDir.err || commonDir.err}` };
  }
  const subPath =
    git(["-C", root, "config", "--file", ".gitmodules", "--get", `submodule.${SUBMODULE}.path`]).out || SUBMODULE;
  const workTree = path.join(root, subPath);
  const gitfile = path.join(workTree, ".git");
  const moduleDir = path.join(gitDir.out, "modules", SUBMODULE);
  const mainModuleDir = path.join(commonDir.out, "modules", SUBMODULE);
  const isLinkedWorktree = (realpath(gitDir.out) ?? gitDir.out) !== (realpath(commonDir.out) ?? commonDir.out);
  const layout: Layout = {
    root,
    subPath,
    workTree,
    gitfile,
    moduleDir,
    mainModuleDir,
    isLinkedWorktree,
  };

  const stat = fs.lstatSync(gitfile, { throwIfNoEntry: false });
  if (stat === undefined) {
    if (isLinkedWorktree && fs.existsSync(path.join(mainModuleDir, "objects"))) {
      const pin = readPinnedCommit(root, subPath);
      if (pin === undefined) {
        return { kind: "failed", message: `${subPath} is not a submodule at HEAD of ${root}` };
      }
      return { kind: "uninitialised-worktree", layout, pin };
    }
    return { kind: "uninitialised", message: `${subPath} is not checked out; run: ${INIT_COMMAND}` };
  }
  if (stat.isDirectory()) {
    if (hasCommitAtHead(gitfile)) return { kind: "healthy" };
    return {
      kind: "failed",
      message: `${subPath}/.git is a repository with no commit at HEAD; move ${subPath} aside and run: ${INIT_COMMAND}`,
    };
  }

  const target = gitfileTarget(gitfile);
  if (target !== undefined && realpath(target) === realpath(moduleDir) && hasCommitAtHead(target)) {
    return { kind: "healthy" };
  }

  const pin = readPinnedCommit(root, subPath);
  if (pin === undefined) return { kind: "failed", message: `${subPath} is not a submodule at HEAD of ${root}` };
  return { kind: "broken", layout, pin };
};

/** Writes `content` to `file` through a sibling and a rename, so a reader sees old or new, never half. */
const replaceFile = (file: string, content: string) => {
  const staged = `${file}.setup`;
  fs.writeFileSync(staged, content);
  fs.renameSync(staged, file);
};

/** A relative link from `from` to `to` that survives symlinked paths to either. */
const relativeLink = (from: string, to: string) =>
  path.relative(realpath(from) ?? from, path.join(realpath(path.dirname(to)) ?? path.dirname(to), path.basename(to)));

const isDirEmpty = (dir: string): boolean => {
  if (!fs.existsSync(dir)) return true;
  return fs.readdirSync(dir).length === 0;
};

/**
 * Stages a new module dir beside `layout.moduleDir`, borrowing objects from `layout.mainModuleDir/objects` via
 * `objects/info/alternates` (preserving any `shallow` boundary from the main module dir so borrowing works even if
 * main is shallow).
 */
const stageBorrowedModuleDir = (
  layout: Layout,
  pin: string,
  mode: "repair" | "populate",
): { readonly ok: true; readonly staged: string } | { readonly ok: false; readonly err: string } => {
  const { root, subPath, workTree, moduleDir, mainModuleDir } = layout;
  const staged = `${moduleDir}.setup`;
  const inStaged = (args: ReadonlyArray<string>) => git([`--git-dir=${staged}`, `--work-tree=${workTree}`, ...args]);
  const url = git(["-C", root, "config", "--file", ".gitmodules", "--get", `submodule.${SUBMODULE}.url`]);
  const mainObjects = path.join(mainModuleDir, "objects");
  const resolvedMainObjects = realpath(mainObjects) ?? mainObjects;
  const mainShallow = path.join(mainModuleDir, "shallow");

  const steps: ReadonlyArray<() => { ok: boolean; err: string }> = [
    () => {
      fs.rmSync(staged, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(staged), { recursive: true });
      return inStaged(["init", "--quiet"]);
    },
    () => {
      fs.writeFileSync(path.join(staged, "objects", "info", "alternates"), `${resolvedMainObjects}\n`);
      if (fs.existsSync(mainShallow)) {
        fs.copyFileSync(mainShallow, path.join(staged, "shallow"));
      }
      // Match git submodule's relative layout so the checkout stays relocatable.
      return inStaged(["config", "core.worktree", relativeLink(moduleDir, workTree)]);
    },
    () => (url.ok && url.out.length > 0 ? inStaged(["remote", "add", "origin", url.out]) : { ok: true, err: "" }),
    () => {
      // If the pinned commit isn't in the borrowed objects yet (e.g. a branch bumping the submodule), try a
      // targeted fetch of just that commit when populating. Repairs stay strictly offline.
      if (mode === "populate" && !inStaged(["cat-file", "-e", `${pin}^{commit}`]).ok && url.ok && url.out.length > 0) {
        const fetched = inStaged(["fetch", "--quiet", "--no-tags", "--depth=1", "origin", pin]);
        if (!fetched.ok) return fetched;
      }
      // update-ref refuses a commit the borrowed objects lack.
      return inStaged(["update-ref", "--no-deref", "HEAD", pin]);
    },
    () => {
      if (mode === "repair") {
        // Index only: leave the files on disk untouched.
        return inStaged(["reset", "--quiet", "--mixed"]);
      }
      fs.mkdirSync(workTree, { recursive: true });
      return inStaged(["checkout", "--quiet", "--force", "HEAD"]);
    },
  ];

  for (const step of steps) {
    let result: { ok: boolean; err: string };
    try {
      result = step();
    } catch (error) {
      result = { ok: false, err: error instanceof Error ? error.message : String(error) };
    }
    if (!result.ok) {
      fs.rmSync(staged, { recursive: true, force: true });
      if (mode === "populate") {
        // Clean up any partial checkout written into the previously empty workTree.
        for (const entry of fs.existsSync(workTree) ? fs.readdirSync(workTree) : []) {
          fs.rmSync(path.join(workTree, entry), { recursive: true, force: true });
        }
      }
      return { ok: false, err: result.err || `failed while setting up ${subPath}` };
    }
  }
  return { ok: true, staged };
};

const repair = ({ layout, pin }: { readonly layout: Layout; readonly pin: string }): WorktreeSetupResult => {
  const { subPath, workTree, gitfile, moduleDir, mainModuleDir } = layout;
  const pointAtModuleDir = () => replaceFile(gitfile, `gitdir: ${relativeLink(workTree, moduleDir)}\n`);
  if (fs.existsSync(moduleDir)) {
    if (!hasCommitAtHead(moduleDir)) {
      return {
        kind: "failed",
        message: `${subPath}/.git points nowhere and this checkout's ${moduleDir} has no commit at HEAD; move both aside and run: ${INIT_COMMAND}`,
      };
    }
    pointAtModuleDir();
    return { kind: "repaired", message: `re-pointed ${subPath}/.git at this checkout's ${moduleDir}` };
  }
  if (!fs.existsSync(path.join(mainModuleDir, "objects"))) {
    return {
      kind: "uninitialised",
      message: `${subPath}/.git points nowhere and the main checkout has no ${SUBMODULE} objects to borrow; run: ${INIT_COMMAND}`,
    };
  }

  const stagedResult = stageBorrowedModuleDir(layout, pin, "repair");
  if (!stagedResult.ok) {
    return {
      kind: "failed",
      message: `could not repair ${subPath}/.git (${stagedResult.err}); move ${subPath} aside and run: ${INIT_COMMAND}`,
    };
  }
  try {
    fs.renameSync(stagedResult.staged, moduleDir);
    pointAtModuleDir();
  } catch (error) {
    fs.rmSync(stagedResult.staged, { recursive: true, force: true });
    return {
      kind: "failed",
      message: `could not repair ${subPath}/.git (${error instanceof Error ? error.message : String(error)}); move ${subPath} aside and run: ${INIT_COMMAND}`,
    };
  }
  return {
    kind: "repaired",
    message: `${subPath}/.git pointed nowhere; gave this checkout its own ${moduleDir}, borrowing the main checkout's objects`,
  };
};

const populateWorktree = ({ layout, pin }: { readonly layout: Layout; readonly pin: string }): WorktreeSetupResult => {
  const { subPath, workTree, gitfile, moduleDir } = layout;
  const pointAtModuleDir = () => replaceFile(gitfile, `gitdir: ${relativeLink(workTree, moduleDir)}\n`);

  if (!isDirEmpty(workTree)) {
    return {
      kind: "failed",
      message: `${subPath} has no .git file but is non-empty; move ${subPath} aside and run: ${INIT_COMMAND}`,
    };
  }

  if (fs.existsSync(moduleDir)) {
    if (!hasCommitAtHead(moduleDir)) {
      return {
        kind: "failed",
        message: `${subPath} is uninitialised and ${moduleDir} has no commit at HEAD; remove ${moduleDir} and re-run`,
      };
    }
    fs.mkdirSync(workTree, { recursive: true });
    const checkedOut = git([`--git-dir=${moduleDir}`, `--work-tree=${workTree}`, "checkout", "--quiet", "--force", pin]);
    if (!checkedOut.ok) {
      return {
        kind: "failed",
        message: `could not check out ${pin} in ${subPath} (${checkedOut.err})`,
      };
    }
    pointAtModuleDir();
    return { kind: "populated", message: `checked out ${subPath} using existing ${moduleDir}` };
  }

  const stagedResult = stageBorrowedModuleDir(layout, pin, "populate");
  if (!stagedResult.ok) {
    return {
      kind: "failed",
      message: `could not populate ${subPath} (${stagedResult.err}); run: ${INIT_COMMAND}`,
    };
  }
  try {
    fs.renameSync(stagedResult.staged, moduleDir);
    pointAtModuleDir();
  } catch (error) {
    fs.rmSync(stagedResult.staged, { recursive: true, force: true });
    return {
      kind: "failed",
      message: `could not populate ${subPath} (${error instanceof Error ? error.message : String(error)}); run: ${INIT_COMMAND}`,
    };
  }
  return {
    kind: "populated",
    message: `populated ${subPath} in ${moduleDir}, borrowing the main checkout's objects`,
  };
};

/**
 * Checks, populates (for linked worktrees when main has objects), or repairs the `vendor/t3code` submodule at `root`.
 * Healthy checkouts are untouched.
 */
export const worktreeSetup = (root: string): WorktreeSetupResult => {
  const inspection = inspectCheckout(root);
  switch (inspection.kind) {
    case "broken":
      return repair(inspection);
    case "uninitialised-worktree":
      return populateWorktree(inspection);
    default:
      return inspection;
  }
};
