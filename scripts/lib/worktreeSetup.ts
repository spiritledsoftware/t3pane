// Sets up or repairs a checkout's `vendor/t3code` submodule so linked worktrees borrow objects from the main checkout's
// `<git-common-dir>/modules/vendor/t3code/objects` via `objects/info/alternates` instead of re-cloning t3code from
// scratch. Also repairs a dangling `vendor/t3code/.git` left by checkout caches (pointing it at this checkout's own
// `<git-dir>/modules/vendor/t3code`, never sharing another checkout's module dir).
//
// Plain Node/Bun built-ins only: runs before `bun install`.
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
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
 * Repository-scoped GIT_* variables (matching `git rev-parse --local-env-vars` plus prefix/config overrides) that a
 * git hook or parent git command can export. Stripping only these prevents mutating the superproject's index while
 * preserving transport/auth/prompt variables (`GIT_SSH_COMMAND`, `GIT_TERMINAL_PROMPT`, `GIT_SSL_CAINFO`, etc.).
 */
const STRIPPED_GIT_VARIABLES = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_QUARANTINE_PATH",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_SUPER_PREFIX",
  "GIT_WORK_TREE",
]);

const childEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !STRIPPED_GIT_VARIABLES.has(key)));

const formatError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const uniqueSuffix = (): string => `${process.pid}.${crypto.randomBytes(4).toString("hex")}`;

/** Best-effort recursive removal for rollback paths so cleanup errors never mask the primary failure. */
const safeRm = (target: string) => {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // Best-effort rollback cleanup.
  }
};

/** Runs git with repository-scoped GIT_* variables stripped and submodule recursion off. */
const git = (args: ReadonlyArray<string>) => {
  const result = spawnSync("git", ["-c", "submodule.recurse=false", ...args], {
    encoding: "utf8",
    env: childEnv(),
  });
  const stderr = (result.stderr ?? "").trim();
  const spawnErr = result.error ? formatError(result.error) : "";
  return {
    ok: result.status === 0 && !result.error,
    out: (result.stdout ?? "").trim(),
    err: stderr || spawnErr,
  };
};

const realpath = (target: string): string | undefined => {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return undefined;
  }
};

/** Resolves the deepest existing ancestor of `target` through symlinks, then re-joins any non-existent trailing segments. */
const canonicalizePath = (target: string): string => {
  const absolute = path.resolve(target);
  const direct = realpath(absolute);
  if (direct !== undefined) return direct;

  const trailing: string[] = [];
  let cursor = absolute;
  while (true) {
    const parent = path.dirname(cursor);
    if (parent === cursor) return absolute;
    trailing.push(path.basename(cursor));
    cursor = parent;
    const resolved = realpath(cursor);
    if (resolved !== undefined) {
      return path.join(resolved, ...trailing.reverse());
    }
  }
};

/** Relative path from `from` to `to` that survives symlinked ancestors even when either leaf does not exist yet. */
const relativePath = (from: string, to: string): string => path.relative(canonicalizePath(from), canonicalizePath(to));

/** Whether `dir` is a git dir whose HEAD names a commit it has: an unborn or dangling HEAD is not usable. */
const hasCommitAtHead = (dir: string) =>
  git([`--git-dir=${dir}`, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).ok;

/** The directory a gitfile names, resolved against the file's own directory as git does; undefined if it names none. */
export const gitfileTarget = (gitfile: string): string | undefined => {
  try {
    const match = /^gitdir: (.+)$/m.exec(fs.readFileSync(gitfile, "utf8"));
    const raw = match?.[1]?.trim();
    if (!raw) return undefined;
    return path.resolve(path.dirname(gitfile), raw);
  } catch {
    return undefined;
  }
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
  /^160000 commit ([0-9a-f]+)\t/.exec(git(["-C", root, "ls-tree", "HEAD", "--", subPath]).out)?.[1];

const resolveSubmoduleUrl = (root: string): string | undefined => {
  const configured = git(["-C", root, "config", "--get", `submodule.${SUBMODULE}.url`]);
  if (configured.ok && configured.out.length > 0) return configured.out;
  const fromGitmodules = git(["-C", root, "config", "--file", ".gitmodules", "--get", `submodule.${SUBMODULE}.url`]);
  return fromGitmodules.ok && fromGitmodules.out.length > 0 ? fromGitmodules.out : undefined;
};

/**
 * Reads the checkout at `root` without writing. Healthy: the submodule's `.git` is a directory, or a gitfile naming
 * this checkout's own module dir, and either has a commit at HEAD. The pointer is read as a file, never through git:
 * with it broken, `git -C <submodule>` acts on the superproject.
 */
const inspectCheckout = (root: string): Inspection => {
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
  const isLinkedWorktree = canonicalizePath(gitDir.out) !== canonicalizePath(commonDir.out);
  const layout: Layout = {
    root,
    subPath,
    workTree,
    gitfile,
    moduleDir,
    mainModuleDir,
    isLinkedWorktree,
  };

  let stat: fs.Stats | undefined;
  try {
    stat = fs.lstatSync(gitfile, { throwIfNoEntry: false });
  } catch (error) {
    return { kind: "failed", message: `could not inspect ${subPath}/.git (${formatError(error)})` };
  }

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
  if (stat.isFile()) {
    const target = gitfileTarget(gitfile);
    const resolvedTarget = target === undefined ? undefined : realpath(target);
    const resolvedModuleDir = realpath(moduleDir);
    if (
      target !== undefined &&
      resolvedTarget !== undefined &&
      resolvedTarget === resolvedModuleDir &&
      hasCommitAtHead(target)
    ) {
      return { kind: "healthy" };
    }
  }

  const pin = readPinnedCommit(root, subPath);
  if (pin === undefined) return { kind: "failed", message: `${subPath} is not a submodule at HEAD of ${root}` };
  return { kind: "broken", layout, pin };
};

/** Writes `content` to `file` through a unique sibling and rename, so a reader sees old or new, never half. */
const replaceFile = (file: string, content: string) => {
  const staged = `${file}.setup.${uniqueSuffix()}`;
  try {
    fs.writeFileSync(staged, content);
    fs.renameSync(staged, file);
  } catch (error) {
    safeRm(staged);
    throw error;
  }
};

const pointAtModuleDir = (layout: Layout) =>
  replaceFile(layout.gitfile, `gitdir: ${relativePath(layout.workTree, layout.moduleDir)}\n`);

const clearWorkTree = (workTree: string) => {
  try {
    if (!fs.existsSync(workTree)) return;
    for (const entry of fs.readdirSync(workTree)) {
      safeRm(path.join(workTree, entry));
    }
  } catch {
    // Best-effort rollback cleanup.
  }
};

/** Unions shallow boundary SHAs from `sourceShallow` into `targetShallow` so borrowed shallow commits keep their grafts. */
const mergeShallowBoundaries = (sourceShallow: string, targetShallow: string) => {
  if (!fs.existsSync(sourceShallow)) return;
  const lines = new Set<string>();
  for (const file of [targetShallow, sourceShallow]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length > 0) lines.add(trimmed);
    }
  }
  if (lines.size > 0) {
    replaceFile(targetShallow, `${[...lines].join("\n")}\n`);
  }
};

/**
 * Ensures `repoDir` has `pin`, syncing shallow boundaries when borrowing from a shallow main repo and falling back to
 * a targeted single-commit fetch from `origin` if missing.
 */
const ensurePinAvailable = (
  repoDir: string,
  mainShallow: string,
  pin: string,
  hasOrigin: boolean,
): { readonly ok: boolean; readonly err: string } => {
  try {
    const inRepo = (args: ReadonlyArray<string>) => git(["-c", "core.bare=true", `--git-dir=${repoDir}`, ...args]);
    const borrowsAlternates = fs.existsSync(path.join(repoDir, "objects", "info", "alternates"));
    const targetShallow = path.join(repoDir, "shallow");

    if (inRepo(["cat-file", "-e", `${pin}^{commit}`]).ok) {
      if (borrowsAlternates) mergeShallowBoundaries(mainShallow, targetShallow);
      return { ok: true, err: "" };
    }
    if (!hasOrigin) return { ok: false, err: `borrowed objects lack ${pin} and no submodule URL is configured` };
    const fetched = inRepo(["fetch", "--quiet", "--no-tags", "--depth=1", "origin", pin]);
    if (!fetched.ok) return fetched;
    // `git fetch --depth=1` prunes unreachable shallow entries; restore main's boundaries when borrowing alternates.
    if (borrowsAlternates) mergeShallowBoundaries(mainShallow, targetShallow);
    return { ok: true, err: "" };
  } catch (error) {
    return { ok: false, err: formatError(error) };
  }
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
  const staged = `${moduleDir}.setup.${uniqueSuffix()}`;
  const inStagedRepo = (args: ReadonlyArray<string>) => git([`--git-dir=${staged}`, ...args]);
  const inStagedWorkTree = (args: ReadonlyArray<string>) =>
    git([`--git-dir=${staged}`, `--work-tree=${workTree}`, ...args]);
  const url = resolveSubmoduleUrl(root);
  const mainObjects = canonicalizePath(path.join(mainModuleDir, "objects"));
  const mainShallow = path.join(mainModuleDir, "shallow");

  const steps: ReadonlyArray<() => { readonly ok: boolean; readonly err: string }> = [
    () => {
      fs.mkdirSync(path.dirname(staged), { recursive: true });
      // Bare init avoids touching `--work-tree` before `workTree` (or its parent) exists.
      return inStagedRepo(["init", "--quiet", "--bare"]);
    },
    () => {
      fs.writeFileSync(path.join(staged, "objects", "info", "alternates"), `${mainObjects}\n`);
      mergeShallowBoundaries(mainShallow, path.join(staged, "shallow"));
      return { ok: true, err: "" };
    },
    () => (url !== undefined ? inStagedRepo(["remote", "add", "origin", "--", url]) : { ok: true, err: "" }),
    () => {
      if (mode === "populate") {
        const available = ensurePinAvailable(staged, mainShallow, pin, url !== undefined);
        if (!available.ok) return available;
      }
      // update-ref refuses a commit the borrowed objects lack.
      return inStagedRepo(["update-ref", "--no-deref", "HEAD", pin]);
    },
    () => {
      if (mode === "populate") fs.mkdirSync(workTree, { recursive: true });
      const nonBare = inStagedRepo(["config", "core.bare", "false"]);
      if (!nonBare.ok) return nonBare;
      // Match git submodule's relative layout so the checkout stays relocatable.
      const configured = inStagedRepo(["config", "core.worktree", relativePath(moduleDir, workTree)]);
      if (!configured.ok) return configured;
      if (mode === "repair") {
        // Index only: leave the files on disk untouched.
        return inStagedWorkTree(["reset", "--quiet", "--mixed"]);
      }
      return inStagedWorkTree(["checkout", "--quiet", "--force", "HEAD"]);
    },
  ];

  for (const step of steps) {
    let result: { readonly ok: boolean; readonly err: string };
    try {
      result = step();
    } catch (error) {
      result = { ok: false, err: formatError(error) };
    }
    if (!result.ok) {
      safeRm(staged);
      if (mode === "populate") clearWorkTree(workTree);
      return { ok: false, err: result.err || `failed while setting up ${subPath}` };
    }
  }
  return { ok: true, staged };
};

const installBorrowedModuleDir = (layout: Layout, pin: string, mode: "repair" | "populate"): WorktreeSetupResult => {
  const { subPath, workTree, moduleDir } = layout;
  const action = mode === "repair" ? "repair" : "populate";
  const hint = mode === "repair" ? `move ${subPath} aside and run: ${INIT_COMMAND}` : `run: ${INIT_COMMAND}`;

  const stagedResult = stageBorrowedModuleDir(layout, pin, mode);
  if (!stagedResult.ok) {
    return { kind: "failed", message: `could not ${action} ${subPath} (${stagedResult.err}); ${hint}` };
  }

  let renamed = false;
  try {
    fs.renameSync(stagedResult.staged, moduleDir);
    renamed = true;
    pointAtModuleDir(layout);
  } catch (error) {
    safeRm(renamed ? moduleDir : stagedResult.staged);
    if (mode === "populate") clearWorkTree(workTree);
    return { kind: "failed", message: `could not ${action} ${subPath} (${formatError(error)}); ${hint}` };
  }

  return mode === "repair"
    ? {
        kind: "repaired",
        message: `${subPath}/.git was invalid; gave this checkout its own ${moduleDir}, borrowing the main checkout's objects`,
      }
    : {
        kind: "populated",
        message: `populated ${subPath} in ${moduleDir}, borrowing the main checkout's objects`,
      };
};

const repair = ({ layout, pin }: { readonly layout: Layout; readonly pin: string }): WorktreeSetupResult => {
  const { subPath, workTree, moduleDir, mainModuleDir } = layout;
  if (fs.existsSync(moduleDir)) {
    if (!hasCommitAtHead(moduleDir)) {
      return {
        kind: "failed",
        message: `${subPath}/.git is invalid and this checkout's ${moduleDir} has no commit at HEAD; move both aside and run: ${INIT_COMMAND}`,
      };
    }
    const configured = git([`--git-dir=${moduleDir}`, "config", "core.worktree", relativePath(moduleDir, workTree)]);
    if (!configured.ok) {
      return {
        kind: "failed",
        message: `could not update core.worktree in ${moduleDir} (${configured.err}); move ${subPath} aside and run: ${INIT_COMMAND}`,
      };
    }
    try {
      pointAtModuleDir(layout);
    } catch (error) {
      return {
        kind: "failed",
        message: `could not repair ${subPath}/.git (${formatError(error)}); move ${subPath} aside and run: ${INIT_COMMAND}`,
      };
    }
    return { kind: "repaired", message: `re-pointed ${subPath}/.git at this checkout's ${moduleDir}` };
  }
  if (!fs.existsSync(path.join(mainModuleDir, "objects"))) {
    return {
      kind: "uninitialised",
      message: `${subPath}/.git is invalid and the main checkout has no ${SUBMODULE} objects to borrow; run: ${INIT_COMMAND}`,
    };
  }
  return installBorrowedModuleDir(layout, pin, "repair");
};

const populateWorktree = ({ layout, pin }: { readonly layout: Layout; readonly pin: string }): WorktreeSetupResult => {
  const { subPath, workTree, moduleDir, mainModuleDir } = layout;

  let empty: boolean;
  try {
    empty = !fs.existsSync(workTree) || fs.readdirSync(workTree).length === 0;
  } catch (error) {
    return { kind: "failed", message: `could not inspect ${subPath} (${formatError(error)})` };
  }
  if (!empty) {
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
    const inModuleRepo = (args: ReadonlyArray<string>) =>
      git(["-c", "core.bare=true", `--git-dir=${moduleDir}`, ...args]);
    const hasOrigin = inModuleRepo(["remote", "get-url", "origin"]).ok;
    const available = ensurePinAvailable(moduleDir, path.join(mainModuleDir, "shallow"), pin, hasOrigin);
    if (!available.ok) {
      return {
        kind: "failed",
        message: `could not fetch ${pin} in ${subPath} (${available.err}); run: ${INIT_COMMAND}`,
      };
    }
    try {
      fs.mkdirSync(workTree, { recursive: true });
      const configured = inModuleRepo(["config", "core.worktree", relativePath(moduleDir, workTree)]);
      if (!configured.ok) {
        return {
          kind: "failed",
          message: `could not update core.worktree in ${moduleDir} (${configured.err})`,
        };
      }
      const checkedOut = git([
        `--git-dir=${moduleDir}`,
        `--work-tree=${workTree}`,
        "checkout",
        "--quiet",
        "--force",
        "--detach",
        pin,
      ]);
      if (!checkedOut.ok) {
        clearWorkTree(workTree);
        return { kind: "failed", message: `could not check out ${pin} in ${subPath} (${checkedOut.err})` };
      }
      pointAtModuleDir(layout);
    } catch (error) {
      clearWorkTree(workTree);
      return { kind: "failed", message: `could not populate ${subPath} (${formatError(error)})` };
    }
    return { kind: "populated", message: `checked out ${subPath} using existing ${moduleDir}` };
  }

  return installBorrowedModuleDir(layout, pin, "populate");
};

/**
 * Attempts `git submodule update --init vendor/t3code` when the submodule is uninitialised (no `.git` entry).
 * Returns `populated` if the submodule becomes healthy, or `failed` with an actionable message otherwise.
 */
export const initSubmodule = (root: string, fallbackMessage?: string): WorktreeSetupResult => {
  const inspection = inspectCheckout(root);
  if (inspection.kind === "healthy") return inspection;
  if (inspection.kind !== "uninitialised") {
    return {
      kind: "failed",
      message: fallbackMessage ?? `${SUBMODULE} is not initialised; run: ${INIT_COMMAND}`,
    };
  }

  const subPath =
    git(["-C", root, "config", "--file", ".gitmodules", "--get", `submodule.${SUBMODULE}.path`]).out || SUBMODULE;
  const gitfile = path.join(root, subPath, ".git");
  let stat: fs.Stats | undefined;
  try {
    stat = fs.lstatSync(gitfile, { throwIfNoEntry: false });
  } catch (error) {
    return {
      kind: "failed",
      message: `could not inspect ${subPath}/.git (${formatError(error)}); run: ${INIT_COMMAND}`,
    };
  }
  if (stat !== undefined) {
    return {
      kind: "failed",
      message: fallbackMessage ?? `${subPath}/.git is invalid; move ${subPath} aside and run: ${INIT_COMMAND}`,
    };
  }

  const init = spawnSync("git", ["-C", root, "submodule", "update", "--init", "--", subPath], {
    encoding: "utf8",
    env: childEnv(),
  });
  const initErr = (init.stderr ?? "").trim() || (init.error ? formatError(init.error) : "");
  if (init.status !== 0 || init.error) {
    const detail = initErr ? ` (${initErr})` : "";
    return {
      kind: "failed",
      message: `could not initialise ${subPath} via ${INIT_COMMAND}${detail}; run: ${INIT_COMMAND}`,
    };
  }

  const after = inspectCheckout(root);
  if (after.kind === "healthy") {
    return { kind: "populated", message: `initialised ${subPath} via ${INIT_COMMAND}` };
  }
  const detail = "message" in after ? after.message : `${subPath} is still not healthy`;
  return {
    kind: "failed",
    message: `${INIT_COMMAND} exited 0 but ${subPath} is still uninitialised (${detail}); run: ${INIT_COMMAND}`,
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
