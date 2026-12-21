import fs from "node:fs";
import path from "node:path";
import type {
  EnvironmentId,
  OrchestrationProjectShell,
  OrchestrationV2ThreadShell,
  ProjectId,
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

export interface DirectoryProjectMatch {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly matchedBy: "workspace" | "worktree" | "git-common-dir";
}

export interface MatchProjectForDirectoryOptions {
  readonly cwd: string | null | undefined;
  readonly projects: ReadonlyArray<ProjectMatchCandidate>;
  readonly threads?: ReadonlyArray<ThreadWorktreeCandidate>;
  readonly preferredEnvironmentId?: EnvironmentId | null;
  readonly realpath?: (targetPath: string) => string;
  readonly resolveRepoRoot?: (targetPath: string) => string | null;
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
 * Resolve the primary git repository root for `startDir` using only filesystem reads
 * (zero subprocess spawns). Handles both normal repositories (`.git/` directory) and
 * linked git worktrees (`.git` file pointing to `<main>/.git/worktrees/<name>`).
 */
export function resolveGitCommonRepoRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 64; depth += 1) {
    const dotGit = path.join(current, ".git");
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) {
        return current;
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
            if (path.basename(commonGitDir) === ".git") {
              return path.dirname(commonGitDir);
            }
            return commonGitDir;
          }
        }
        if (path.basename(gitDir) === ".git") {
          return path.dirname(gitDir);
        }
        return current;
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

function findBestWorkspaceMatch(
  cwdVariants: ReadonlyArray<string>,
  projects: ReadonlyArray<ProjectMatchCandidate>,
  preferredEnvironmentId: EnvironmentId | null | undefined,
  realpathFn: (p: string) => string,
): { readonly candidate: ProjectMatchCandidate; readonly score: number } | null {
  let best: {
    readonly candidate: ProjectMatchCandidate;
    readonly rootLength: number;
    readonly preferred: boolean;
  } | null = null;

  for (const candidate of projects) {
    if (candidate.project.archivedAt != null) continue;
    const rootVariants = normalizePathVariants(candidate.project.workspaceRoot, realpathFn);
    if (rootVariants.length === 0) continue;

    let bestRootLen = -1;
    for (const root of rootVariants) {
      for (const cwd of cwdVariants) {
        if (isPathWithinRoot(cwd, root) && root.length > bestRootLen) {
          bestRootLen = root.length;
        }
      }
    }
    if (bestRootLen < 0) continue;

    const preferred =
      preferredEnvironmentId != null && candidate.environmentId === preferredEnvironmentId;
    if (
      !best ||
      bestRootLen > best.rootLength ||
      (bestRootLen === best.rootLength && preferred && !best.preferred)
    ) {
      best = { candidate, rootLength: bestRootLen, preferred };
    }
  }

  return best ? { candidate: best.candidate, score: best.rootLength } : null;
}

/**
 * Match a launch working directory (`cwd`) to the most specific registered project:
 * 1. Direct `workspaceRoot` containment (longest-prefix wins; ties favor `preferredEnvironmentId`).
 * 2. Live thread `worktreePath` containment (handles managed worktrees outside the repo root).
 * 3. Git common repository root containment (handles manually created worktrees).
 */
export function matchProjectForDirectory(
  options: MatchProjectForDirectoryOptions,
): DirectoryProjectMatch | null {
  const rawCwd = options.cwd?.trim();
  if (!rawCwd || options.projects.length === 0) return null;

  const realpathFn = options.realpath ?? defaultSafeRealpath;
  const resolveRepoRoot = options.resolveRepoRoot ?? resolveGitCommonRepoRoot;
  const cwdVariants = normalizePathVariants(rawCwd, realpathFn);
  if (cwdVariants.length === 0) return null;

  // 1. Direct workspaceRoot match
  const direct = findBestWorkspaceMatch(
    cwdVariants,
    options.projects,
    options.preferredEnvironmentId,
    realpathFn,
  );
  if (direct) {
    return {
      environmentId: direct.candidate.environmentId,
      projectId: direct.candidate.project.id,
      matchedBy: "workspace",
    };
  }

  // 2. Live thread worktreePath match
  if (options.threads && options.threads.length > 0) {
    const projectLookup = new Map<string, ProjectMatchCandidate>();
    for (const proj of options.projects) {
      if (proj.project.archivedAt != null) continue;
      projectLookup.set(`${proj.environmentId}:${proj.project.id}`, proj);
    }

    let bestWorktree: {
      readonly project: ProjectMatchCandidate;
      readonly rootLength: number;
      readonly preferred: boolean;
    } | null = null;

    for (const entry of options.threads) {
      if (entry.thread.deletedAt != null || entry.thread.archivedAt != null) continue;
      const wt = entry.thread.worktreePath?.trim();
      if (!wt) continue;
      const owner = projectLookup.get(`${entry.environmentId}:${entry.thread.projectId}`);
      if (!owner) continue;

      const wtVariants = normalizePathVariants(wt, realpathFn);
      let bestLen = -1;
      for (const root of wtVariants) {
        for (const cwd of cwdVariants) {
          if (isPathWithinRoot(cwd, root) && root.length > bestLen) {
            bestLen = root.length;
          }
        }
      }
      if (bestLen < 0) continue;

      const preferred =
        options.preferredEnvironmentId != null &&
        owner.environmentId === options.preferredEnvironmentId;
      if (
        !bestWorktree ||
        bestLen > bestWorktree.rootLength ||
        (bestLen === bestWorktree.rootLength && preferred && !bestWorktree.preferred)
      ) {
        bestWorktree = { project: owner, rootLength: bestLen, preferred };
      }
    }

    if (bestWorktree) {
      return {
        environmentId: bestWorktree.project.environmentId,
        projectId: bestWorktree.project.project.id,
        matchedBy: "worktree",
      };
    }
  }

  // 3. Git worktree common repo root match
  const repoRoot = resolveRepoRoot(rawCwd);
  if (repoRoot) {
    const repoVariants = normalizePathVariants(repoRoot, realpathFn);
    if (repoVariants.length > 0) {
      const viaGit = findBestWorkspaceMatch(
        repoVariants,
        options.projects,
        options.preferredEnvironmentId,
        realpathFn,
      );
      if (viaGit) {
        return {
          environmentId: viaGit.candidate.environmentId,
          projectId: viaGit.candidate.project.id,
          matchedBy: "git-common-dir",
        };
      }
    }
  }

  return null;
}

export interface ProjectSwitchSummary<
  P extends { readonly environmentId: EnvironmentId; readonly project: OrchestrationProjectShell },
  T extends SidebarThreadEntry & { readonly thread: OrchestrationV2ThreadShell },
> {
  readonly project: P;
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
      readonly project: P;
      totalCount: number;
      activeCount: number;
      workingCount: number;
      settledCount: number;
      latestActivityMs: number;
      recentThreads: PresentedSidebarThread<T>[];
    }
  >();

  for (const proj of projects) {
    byKey.set(`${proj.environmentId}:${proj.project.id}`, {
      project: proj,
      totalCount: 0,
      activeCount: 0,
      workingCount: 0,
      settledCount: 0,
      latestActivityMs: 0,
      recentThreads: [],
    });
  }

  for (const entry of presentedThreads) {
    const key = `${entry.item.environmentId}:${entry.item.thread.projectId}`;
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
    return a.project.project.title.localeCompare(b.project.project.title);
  });
}

export type ProjectSwitchAction =
  | { readonly kind: "clear-filter" }
  | { readonly kind: "update-draft"; readonly environmentId: EnvironmentId; readonly projectId: ProjectId }
  | { readonly kind: "keep-thread" }
  | { readonly kind: "select-thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "start-draft"; readonly environmentId: EnvironmentId; readonly projectId: ProjectId };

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
  readonly target: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId } | null;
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
