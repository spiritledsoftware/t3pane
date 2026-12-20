#!/usr/bin/env bun
/**
 * Enforces that PRs touching user-facing files include a valid Changesets entry
 * under `.changeset/*.md`, unless the PR is an automated release PR
 * (`changeset-release/*`) or carries the `skip-changeset` label.
 *
 * Plain Bun/Node built-ins only: runs in CI without `bun install` or submodules.
 *
 * Usage:
 *   bun scripts/check-changeset.ts [--merge-diff | --base <ref>] [--head <ref>]
 *                                  [--head-branch <branch>] [--labels <a,b>]
 */

import { spawnSync } from "node:child_process";
import * as path from "node:path";

import {
  evaluateChangesetCheck,
  isChangesetPath,
  parseNameStatusZ,
} from "./lib/changesetCheck.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);

function getFlag(name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
}

function git(gitArgs: string[]): { ok: boolean; stdout: string; stderr: string } {
  const proc = spawnSync("git", gitArgs, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    ok: proc.status === 0,
    stdout: proc.stdout ?? "",
    stderr: proc.stderr ?? "",
  };
}

function readFileAtCommit(commit: string, filePath: string): string | null {
  const res = git(["show", `${commit}:${filePath}`]);
  return res.ok ? res.stdout : null;
}

function parseLabels(): string[] {
  const flagLabels = getFlag("--labels");
  if (flagLabels !== undefined) {
    return flagLabels
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const envJson = process.env.PR_LABELS_JSON;
  if (envJson) {
    try {
      const parsed: unknown = JSON.parse(envJson);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      process.stderr.write("Warning: failed to parse PR_LABELS_JSON; ignoring labels.\n");
    }
  }
  return [];
}

function resolveDiffRefs(): {
  baseCommit: string;
  headCommit: string;
  diffRangeArgs: string[];
} {
  const useMergeDiff = args.includes("--merge-diff");
  const headRef = getFlag("--head") ?? process.env.CHANGESET_HEAD_REF ?? "HEAD";

  if (useMergeDiff) {
    const parent1 = git(["rev-parse", "--verify", `${headRef}^1`]);
    const parent2 = git(["rev-parse", "--verify", `${headRef}^2`]);
    if (parent1.ok && parent2.ok) {
      const baseCommit = parent1.stdout.trim();
      const headCommit = git(["rev-parse", "--verify", headRef]).stdout.trim();
      return {
        baseCommit,
        headCommit,
        diffRangeArgs: [baseCommit, headCommit],
      };
    }
  }

  const baseRef =
    getFlag("--base") ??
    process.env.CHANGESET_BASE_REF ??
    (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "origin/main");

  const mergeBase = git(["merge-base", baseRef, headRef]);
  if (!mergeBase.ok) {
    process.stderr.write(
      `Failed to compute git merge-base between "${baseRef}" and "${headRef}": ${mergeBase.stderr.trim()}\n`,
    );
    process.exit(2);
  }
  const headResolved = git(["rev-parse", "--verify", headRef]);
  if (!headResolved.ok) {
    process.stderr.write(`Failed to resolve "${headRef}": ${headResolved.stderr.trim()}\n`);
    process.exit(2);
  }

  const baseCommit = mergeBase.stdout.trim();
  const headCommit = headResolved.stdout.trim();
  return {
    baseCommit,
    headCommit,
    diffRangeArgs: [baseCommit, headCommit],
  };
}

const headBranch =
  getFlag("--head-branch") ??
  process.env.GITHUB_HEAD_REF ??
  git(["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();

const labels = parseLabels();

// Short-circuit release branches without needing git diff history.
if (headBranch.startsWith("changeset-release/")) {
  const result = evaluateChangesetCheck({
    headBranch,
    labels,
    changedFiles: [],
    changesetContents: new Map(),
  });
  process.stdout.write(`${result.message}\n`);
  process.exit(0);
}

const { baseCommit, headCommit, diffRangeArgs } = resolveDiffRefs();
const diff = git(["diff", "--name-status", "-z", ...diffRangeArgs]);
if (!diff.ok) {
  process.stderr.write(`git diff failed: ${diff.stderr.trim()}\n`);
  process.exit(2);
}

const changedFiles = parseNameStatusZ(diff.stdout);
const changesetContents = new Map<string, string>();

for (const file of changedFiles) {
  if (!file.status.startsWith("D") && isChangesetPath(file.path)) {
    const content = readFileAtCommit(headCommit, file.path);
    if (content !== null) {
      changesetContents.set(file.path, content);
    }
  }
}

const touchesRootPkg = changedFiles.some(
  (file) => file.path === "package.json" || file.previousPath === "package.json",
);
const baseRootPackageJson = touchesRootPkg ? readFileAtCommit(baseCommit, "package.json") : null;
const headRootPackageJson = touchesRootPkg ? readFileAtCommit(headCommit, "package.json") : null;

const result = evaluateChangesetCheck({
  headBranch,
  labels,
  changedFiles,
  changesetContents,
  baseRootPackageJson,
  headRootPackageJson,
});

if (result.ok) {
  process.stdout.write(`${result.message}\n`);
  process.exit(0);
}

process.stderr.write(`${result.message}\n`);
process.exit(1);
