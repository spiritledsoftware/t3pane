import fs from "node:fs";
import path from "node:path";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import type {
  EnvironmentId,
  OrchestrationProjectShell,
  OrchestrationV2ThreadShell,
  ProjectId,
  ScopedProjectRef,
  ThreadId,
} from "@t3tools/contracts";
import { isThreadSettled, isThreadStatusSpinning, resolveThreadStatusKind } from "./threadStatus.ts";
import type { PresentedSidebarThread, SidebarThreadEntry } from "./sidebarThreads.ts";

export interface ProjectMatchCandidate {
  readonly environmentId: EnvironmentId;
  readonly project: Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot" | "archivedAt">;
}

export interface ThreadWorktreeCandidate {
  readonly environmentId: EnvironmentId;
  readonly thread: Pick<
    OrchestrationV2ThreadShell,
    "projectId" | "worktreePath" | "deletedAt" | "archivedAt"
  >;
}

export interface GitRepoRootInfo {
  /** Directory containing the `.git` entry for the current checkout or linked worktree. */
  readonly worktreeRoot: string;
  /** Primary git repository root (same as `worktreeRoot` for normal repos, main repo root for linked worktrees). */
  readonly repoRoot: string;
}

export interface DirectoryProjectMatch extends ScopedProjectRef {
  readonly matchedBy: "workspace" | "worktree" | "git-common-dir";
}

export interface MatchProjectForDirectoryOptions {
  readonly cwd: string | null | undefined;
  readonly projects: ReadonlyArray<ProjectMatchCandidate>;
  readonly threads?: ReadonlyArray<ThreadWorktreeCandidate>;
  readonly preferredEnvironmentId?: EnvironmentId | null;
  readonly realpath?: (targetPath: string) => string;
  readonly resolveRepoRoot?: (targetPath: string) => GitRepoRootInfo | null;
}

function defaultSafeRealpath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    try {
      return fs.realpathSync(resolved);
    } catch {
      return resolved;
    }
  }
}

function normalizePathForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  if (process.platform === "win32") {
    return resolved.toLowerCase();
  }
  return resolved;
}

function normalizePathVariants(
  targetPath: string,
  realpathFn: (p: string) => string,
): ReadonlyArray<string> {
  const trimmed = targetPath.trim();
  if (!trimmed) return [];
  const resolved = normalizePathForComparison(trimmed);
  const real = normalizePathForComparison(realpathFn(trimmed));
  return real !== resolved ? [real, resolved] : [resolved];
}

/**
 * Returns true if `candidate` is equal to `root` or strictly inside `root`
 * (never false-matching sibling prefixes like `/repo-2` against `/repo`).
 */
export function isPathWithinRoot(candidate: string, root: string): boolean {
  if (candidate === root) return true;
  const rel = path.relative(root, candidate);
  if (rel === "") return true;
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolve the checkout/worktree root and primary git repository root for `startDir`
 * using only filesystem reads (zero subprocess spawns). Handles both normal
 * repositories (`.git/` directory) and linked git worktrees (`.git` file pointing
 * to `<main>/.git/worktrees/<name>` with absolute or relative `gitdir:`).
 */
export function resolveGitCommonRepoRoot(
  startDir: string,
  realpathFn: (p: string) => string = defaultSafeRealpath,
): GitRepoRootInfo | null {
  let current = path.resolve(realpathFn(startDir));
  for (let depth = 0; depth < 64; depth += 1) {
    const dotGit = path.join(current, ".git");
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) {
        return { worktreeRoot: current, repoRoot: current };
      }
      if (stat.isFile()) {
        const content = fs.readFileSync(dotGit, "utf8");
        const match = /^gitdir:\s*(.+)$/im.exec(content);
        if (!match?.[1]) return null;
        const gitDir = path.resolve(current, match[1].trim());
        const commonDirPath = path.join(gitDir, "commondir");
        if (fs.existsSync(commonDirPath)) {
          const commonRel = fs.readFileSync(commonDirPath, "utf8").trim();
          if (commonRel) {
            const commonGitDir = path.resolve(gitDir, commonRel);
            const rawRepoRoot =
              path.basename(commonGitDir) === ".git"
                ? path.dirname(commonGitDir)
                : commonGitDir;
            return { worktreeRoot: current, repoRoot: path.resolve(realpathFn(rawRepoRoot)) };
          }
        }
        const rawRepoRoot =
          path.basename(gitDir) === ".git" ? path.dirname(gitDir) : current;
        return { worktreeRoot: current, repoRoot: path.resolve(realpathFn(rawRepoRoot)) };
      }
    } catch {
      // `.git` does not exist at this level; continue walking up.
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

interface PathMatchItem<T> {
  readonly item: T;
  readonly environmentId: EnvironmentId;
  readonly rootPath: string;
}

interface ScoredPathMatch<T> {
  readonly item: T;
  readonly rootLength: number;
  readonly preferred: boolean;
}

function findBestPathMatch<T>(
  targetVariants: ReadonlyArray<string>,
  candidates: ReadonlyArray<PathMatchItem<T>>,
  preferredEnvironmentId: EnvironmentId | null | undefined,
  realpathFn: (p: string) => string,
): ScoredPathMatch<T> | null {
  let best: ScoredPathMatch<T> | null = null;

  for (const entry of candidates) {
    const rootVariants = normalizePathVariants(entry.rootPath, realpathFn);
    if (rootVariants.length === 0) continue;

    let bestRootLen = -1;
    for (const root of rootVariants) {
      for (const target of targetVariants) {
        if (isPathWithinRoot(target, root) && root.length > bestRootLen) {
          bestRootLen = root.length;
        }
      }
    }
    if (bestRootLen < 0) continue;

    const preferred =
      preferredEnvironmentId != null && entry.environmentId === preferredEnvironmentId;
    if (
      !best ||
      bestRootLen > best.rootLength ||
      (bestRootLen === best.rootLength && preferred && !best.preferred)
    ) {
      best = { item: entry.item, rootLength: bestRootLen, preferred };
    }
  }

  return best;
}

/**
 * Match a launch working directory (`cwd`) to the most specific registered project:
 * - Evaluates direct `workspaceRoot` containment, live thread `worktreePath` containment,
 *   and linked git worktree common repo root (preserving monorepo subpaths inside the worktree).
 * - More specific worktree or linked-git-worktree matches override broader ancestor
 *   `workspaceRoot` projects (e.g. `~/.worktrees/repo/wt` beats a dotfiles project at `~`).
 * - Longest-prefix wins within each category; ties favor `preferredEnvironmentId`.
 */
export function matchProjectForDirectory(
  options: MatchProjectForDirectoryOptions,
): DirectoryProjectMatch | null {
  const rawCwd = options.cwd?.trim();
  if (!rawCwd || options.projects.length === 0) return null;

  const realpathFn = options.realpath ?? defaultSafeRealpath;
  const resolveRepoRoot =
    options.resolveRepoRoot ?? ((targetPath: string) => resolveGitCommonRepoRoot(targetPath, realpathFn));
  const cwdVariants = normalizePathVariants(rawCwd, realpathFn);
  if (cwdVariants.length === 0) return null;

  const liveProjects = options.projects.filter((p) => p.project.archivedAt == null);
  if (liveProjects.length === 0) return null;

  const workspaceItems: PathMatchItem<ProjectMatchCandidate>[] = liveProjects.map((p) => ({
    item: p,
    environmentId: p.environmentId,
    rootPath: p.project.workspaceRoot,
  }));

  // 1. Direct workspaceRoot containment match
  const direct = findBestPathMatch(
    cwdVariants,
    workspaceItems,
    options.preferredEnvironmentId,
    realpathFn,
  );

  // 2. Live thread worktreePath containment match
  let worktreeMatch: ScoredPathMatch<ProjectMatchCandidate> | null = null;
  if (options.threads && options.threads.length > 0) {
    const projectLookup = new Map<string, ProjectMatchCandidate>();
    for (const proj of liveProjects) {
      projectLookup.set(
        projectKey({ environmentId: proj.environmentId, projectId: proj.project.id }),
        proj,
      );
    }

    const worktreeItems: PathMatchItem<ProjectMatchCandidate>[] = [];
    for (const entry of options.threads) {
      if (entry.thread.deletedAt != null || entry.thread.archivedAt != null) continue;
      const wt = entry.thread.worktreePath?.trim();
      if (!wt) continue;
      const owner = projectLookup.get(
        projectKey({ environmentId: entry.environmentId, projectId: entry.thread.projectId }),
      );
      if (!owner) continue;
      worktreeItems.push({
        item: owner,
        environmentId: owner.environmentId,
        rootPath: wt,
      });
    }

    if (worktreeItems.length > 0) {
      worktreeMatch = findBestPathMatch(
        cwdVariants,
        worktreeItems,
        options.preferredEnvironmentId,
        realpathFn,
      );
    }
  }

  // If a thread worktreePath is strictly more specific than any outer ancestor workspaceRoot, prefer it.
  if (worktreeMatch && (!direct || worktreeMatch.rootLength > direct.rootLength)) {
    return {
      environmentId: worktreeMatch.item.environmentId,
      projectId: worktreeMatch.item.project.id,
      matchedBy: "worktree",
    };
  }

  // 3. Linked git worktree common repo root match (preserving monorepo subpaths inside the worktree)
  const physicalCwd = normalizePathForComparison(realpathFn(rawCwd));
  const gitInfo = resolveRepoRoot(physicalCwd);
  if (gitInfo) {
    const normWorktreeRoot = normalizePathForComparison(realpathFn(gitInfo.worktreeRoot));
    const normRepoRoot = normalizePathForComparison(realpathFn(gitInfo.repoRoot));
    const isLinkedWorktree = normWorktreeRoot !== normRepoRoot;
    const shouldCheckGit =
      !direct || (isLinkedWorktree && normWorktreeRoot.length > direct.rootLength);

    if (shouldCheckGit) {
      const relSubpath = isPathWithinRoot(physicalCwd, normWorktreeRoot)
        ? path.relative(normWorktreeRoot, physicalCwd)
        : "";
      const mappedTarget = relSubpath
        ? path.join(gitInfo.repoRoot, relSubpath)
        : gitInfo.repoRoot;
      const mappedVariants = normalizePathVariants(mappedTarget, realpathFn);
      const viaGit = findBestPathMatch(
        mappedVariants,
        workspaceItems,
        options.preferredEnvironmentId,
        realpathFn,
      );
      if (viaGit) {
        return {
          environmentId: viaGit.item.environmentId,
          projectId: viaGit.item.project.id,
          matchedBy: "git-common-dir",
        };
      }
    }
  }

  if (direct) {
    return {
      environmentId: direct.item.environmentId,
      projectId: direct.item.project.id,
      matchedBy: "workspace",
    };
  }

  return null;
}

export interface ProjectSwitchSummary<
  P extends { readonly environmentId: EnvironmentId; readonly project: OrchestrationProjectShell },
  T extends SidebarThreadEntry & { readonly thread: OrchestrationV2ThreadShell },
> {
  readonly scoped: P;
  readonly totalCount: number;
  readonly activeCount: number;
  readonly workingCount: number;
  readonly settledCount: number;
  readonly latestActivityMs: number;
  readonly recentThreads: ReadonlyArray<PresentedSidebarThread<T>>;
}

/**
 * Aggregate listed thread counts and rank projects for the Project Switcher:
 * most recently active projects first (by latest thread activity), with threadless
 * projects ordered alphabetically afterward.
 */
export function rankProjectsForSwitcher<
  P extends { readonly environmentId: EnvironmentId; readonly project: OrchestrationProjectShell },
  T extends SidebarThreadEntry & { readonly thread: OrchestrationV2ThreadShell },
>(
  projects: ReadonlyArray<P>,
  presentedThreads: ReadonlyArray<PresentedSidebarThread<T>>,
  nowMs: number = Date.now(),
): ProjectSwitchSummary<P, T>[] {
  const byKey = new Map<
    string,
    {
      readonly scoped: P;
      totalCount: number;
      activeCount: number;
      workingCount: number;
      settledCount: number;
      latestActivityMs: number;
      recentThreads: PresentedSidebarThread<T>[];
    }
  >();

  for (const proj of projects) {
    byKey.set(projectKey({ environmentId: proj.environmentId, projectId: proj.project.id }), {
      scoped: proj,
      totalCount: 0,
      activeCount: 0,
      workingCount: 0,
      settledCount: 0,
      latestActivityMs: 0,
      recentThreads: [],
    });
  }

  for (const entry of presentedThreads) {
    const key = projectKey({
      environmentId: entry.item.environmentId,
      projectId: entry.item.thread.projectId,
    });
    const bucket = byKey.get(key);
    if (!bucket) continue;
    bucket.totalCount += 1;
    const statusKind = resolveThreadStatusKind(entry.presented, nowMs);
    if (isThreadStatusSpinning(statusKind)) {
      bucket.workingCount += 1;
      bucket.activeCount += 1;
    } else if (isThreadSettled(entry.item.thread)) {
      bucket.settledCount += 1;
    } else {
      bucket.activeCount += 1;
    }
    const ts = Date.parse(entry.presented.updatedAt);
    if (Number.isFinite(ts) && ts > bucket.latestActivityMs) {
      bucket.latestActivityMs = ts;
    }
    if (bucket.recentThreads.length < 8) {
      bucket.recentThreads.push(entry);
    }
  }

  return [...byKey.values()].sort((a, b) => {
    if (a.latestActivityMs !== b.latestActivityMs) {
      return b.latestActivityMs - a.latestActivityMs;
    }
    if (a.totalCount !== b.totalCount) {
      return b.totalCount - a.totalCount;
    }
    return a.scoped.project.title.localeCompare(b.scoped.project.title);
  });
}

export type ProjectSwitchAction =
  | { readonly kind: "clear-filter" }
  | ({ readonly kind: "update-draft" } & ScopedProjectRef)
  | { readonly kind: "keep-thread" }
  | { readonly kind: "select-thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | ({ readonly kind: "start-draft" } & ScopedProjectRef);

/**
 * Determine the navigation transition when switching to a target project (or clearing
 * back to All Projects):
 * - Clearing (`target === null`) leaves the current thread/draft untouched.
 * - Switching while on an active draft retargets that draft in place (preserving typed text).
 * - Switching to the same project as the active thread keeps the active thread.
 * - Switching to a different project focuses its top active (or first listed) thread,
 *   or starts a new draft in that project if it has no listed threads yet.
 */
export function resolveProjectSwitchAction(options: {
  readonly target: ScopedProjectRef | null;
  readonly hasActiveDraft: boolean;
  readonly activeThread: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
  } | null;
  readonly orderedProjectThreads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly thread: Pick<OrchestrationV2ThreadShell, "id" | "projectId" | "settledAt" | "settledOverride">;
  }>;
}): ProjectSwitchAction {
  const { target, hasActiveDraft, activeThread, orderedProjectThreads } = options;
  if (!target) {
    return { kind: "clear-filter" };
  }
  if (hasActiveDraft) {
    return {
      kind: "update-draft",
      environmentId: target.environmentId,
      projectId: target.projectId,
    };
  }
  if (
    activeThread &&
    activeThread.environmentId === target.environmentId &&
    activeThread.projectId === target.projectId
  ) {
    return { kind: "keep-thread" };
  }

  const matching = orderedProjectThreads.filter(
    (entry) =>
      entry.environmentId === target.environmentId && entry.thread.projectId === target.projectId,
  );
  const preferred =
    matching.find((entry) => !isThreadSettled(entry.thread)) ?? matching[0] ?? null;
  if (preferred) {
    return {
      kind: "select-thread",
      environmentId: preferred.environmentId,
      threadId: preferred.thread.id,
    };
  }

  return {
    kind: "start-draft",
    environmentId: target.environmentId,
    projectId: target.projectId,
  };
}

export interface EnvironmentFilterScopeState {
  readonly selectedEnvFilter: EnvironmentId | null;
  readonly selectedProjectRef: ScopedProjectRef | null;
  readonly savedProjectRef: ScopedProjectRef | null;
}

/**
 * Cycle the Sidebar environment filter (`All` -> env[0] -> ... -> `All`) while
 * preserving the user's selected project filter in `savedProjectRef` and cleanly
 * restoring it when returning to `All` (or when landing on its owning environment).
 */
export function cycleEnvironmentFilterScope(
  state: EnvironmentFilterScopeState,
  environmentIds: ReadonlyArray<EnvironmentId>,
): EnvironmentFilterScopeState {
  if (environmentIds.length <= 1) return state;

  const curEnv = state.selectedEnvFilter;
  const curIdx = curEnv ? environmentIds.indexOf(curEnv) : -1;
  const nextEnv: EnvironmentId | null =
    curIdx < 0 ? (environmentIds[0] ?? null) : (environmentIds[curIdx + 1] ?? null);

  const remembered = state.selectedProjectRef ?? state.savedProjectRef;

  if (nextEnv === null) {
    return {
      selectedEnvFilter: null,
      selectedProjectRef: remembered,
      savedProjectRef: null,
    };
  }

  if (remembered && remembered.environmentId === nextEnv) {
    return {
      selectedEnvFilter: nextEnv,
      selectedProjectRef: remembered,
      savedProjectRef: state.savedProjectRef ?? (curEnv === null ? remembered : null),
    };
  }

  return {
    selectedEnvFilter: nextEnv,
    selectedProjectRef: null,
    savedProjectRef: remembered,
  };
}

export type InitialWorkspaceScopeResolution =
  | { readonly status: "wait" }
  | { readonly status: "matched"; readonly match: DirectoryProjectMatch }
  | { readonly status: "no-match" };

/**
 * Resolve whether a pending launch/reattach working directory (`pendingLaunchCwd`)
 * can be matched against loaded environment snapshots now, should wait for snapshots,
 * or has definitively no matching project across all connected environments.
 */
export function resolveInitialWorkspaceProjectScope(options: {
  readonly pendingLaunchCwd: string | null;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly preferredEnvironmentId: EnvironmentId | null;
  readonly loadedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly projects: ReadonlyArray<ProjectMatchCandidate>;
  readonly threads?: ReadonlyArray<ThreadWorktreeCandidate>;
  readonly realpath?: (targetPath: string) => string;
  readonly resolveRepoRoot?: (targetPath: string) => GitRepoRootInfo | null;
}): InitialWorkspaceScopeResolution {
  const cwd = options.pendingLaunchCwd?.trim();
  if (!cwd) return { status: "no-match" };

  const preferred = options.preferredEnvironmentId;
  const primaryLoaded = preferred !== null && options.loadedEnvironmentIds.has(preferred);
  if (!primaryLoaded) {
    return { status: "wait" };
  }

  if (options.projects.length > 0) {
    const match = matchProjectForDirectory({
      cwd,
      projects: options.projects,
      threads: options.threads,
      preferredEnvironmentId: preferred,
      realpath: options.realpath,
      resolveRepoRoot: options.resolveRepoRoot,
    });
    if (match) {
      return { status: "matched", match };
    }
  }

  const allEnvsLoaded =
    options.environmentIds.length > 0 &&
    options.environmentIds.every((eid) => options.loadedEnvironmentIds.has(eid));
  return allEnvsLoaded ? { status: "no-match" } : { status: "wait" };
}
