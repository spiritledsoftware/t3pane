const CHANGESET_FILE_RE = /^\.changeset\/[^/]+\.md$/;
const CHANGESET_README = ".changeset/README.md";
const FRONTMATTER_RE = /^\s*---([\s\S]*?)\r?\n\s*---(\s*(?:\n|$)[\s\S]*)$/;

export const PUBLISHED_PACKAGES = new Set<string>(["t3pane"]);
export const VALID_BUMP_TYPES = new Set<string>(["major", "minor", "patch"]);
export const SKIP_CHANGESET_LABELS = new Set<string>(["skip-changeset", "no-changeset"]);

export interface ChangedFile {
  readonly status: string;
  readonly path: string;
  readonly previousPath?: string;
}

export interface ChangesetValidationError {
  readonly file: string;
  readonly message: string;
}

export interface ChangesetCheckInput {
  readonly headBranch: string;
  readonly labels: readonly string[];
  readonly changedFiles: readonly ChangedFile[];
  readonly changesetContents: ReadonlyMap<string, string>;
  readonly baseRootPackageJson?: string | null;
  readonly headRootPackageJson?: string | null;
}

export type ChangesetCheckResult =
  | {
      readonly ok: true;
      readonly reason:
        | "release-branch"
        | "skip-label"
        | "changeset-present"
        | "no-user-facing-changes";
      readonly message: string;
      readonly userFacingFiles: readonly string[];
      readonly validChangesets: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: "missing-changeset" | "invalid-changeset";
      readonly message: string;
      readonly userFacingFiles: readonly string[];
      readonly errors: readonly ChangesetValidationError[];
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isChangesetPath(filePath: string): boolean {
  return CHANGESET_FILE_RE.test(filePath) && filePath !== CHANGESET_README;
}

export function isAlwaysUserFacingPath(filePath: string): boolean {
  if (filePath.startsWith("src/")) return true;
  if (filePath === "install.sh") return true;
  if (filePath === "vendor/t3code" || filePath.startsWith("vendor/t3code/")) return true;
  if (filePath.startsWith("packages/t3pane/") && filePath !== "packages/t3pane/CHANGELOG.md") {
    return true;
  }
  return false;
}

function extractRootRuntimeManifest(rawJson: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;

  const workspaces = isPlainRecord(parsed.workspaces) ? parsed.workspaces : null;
  const catalog = workspaces && isPlainRecord(workspaces.catalog) ? workspaces.catalog : {};

  const resolvedDeps: Record<string, unknown> = {};
  if (isPlainRecord(parsed.dependencies)) {
    for (const key of Object.keys(parsed.dependencies).sort()) {
      const spec = parsed.dependencies[key];
      resolvedDeps[key] = spec === "catalog:" ? (catalog[key] ?? spec) : spec;
    }
  }

  const overrides: Record<string, unknown> = {};
  if (isPlainRecord(parsed.overrides)) {
    for (const key of Object.keys(parsed.overrides).sort()) {
      overrides[key] = parsed.overrides[key];
    }
  }

  const bin: Record<string, unknown> = {};
  if (isPlainRecord(parsed.bin)) {
    for (const key of Object.keys(parsed.bin).sort()) {
      bin[key] = parsed.bin[key];
    }
  } else if (typeof parsed.bin === "string") {
    bin._ = parsed.bin;
  }

  return {
    dependencies: resolvedDeps,
    overrides,
    bin,
  };
}

export function hasRootRuntimeDependencyChange(
  baseRootPackageJson: string | null | undefined,
  headRootPackageJson: string | null | undefined,
): boolean {
  if (baseRootPackageJson == null || headRootPackageJson == null) {
    return true;
  }
  const baseManifest = extractRootRuntimeManifest(baseRootPackageJson);
  const headManifest = extractRootRuntimeManifest(headRootPackageJson);
  if (!baseManifest || !headManifest) {
    return true;
  }
  return JSON.stringify(baseManifest) !== JSON.stringify(headManifest);
}

export function findUserFacingFiles(
  changedFiles: readonly ChangedFile[],
  baseRootPackageJson?: string | null,
  headRootPackageJson?: string | null,
): string[] {
  const userFacing = new Set<string>();

  for (const entry of changedFiles) {
    const candidatePaths = entry.previousPath
      ? [entry.previousPath, entry.path]
      : [entry.path];

    for (const filePath of candidatePaths) {
      if (isAlwaysUserFacingPath(filePath)) {
        userFacing.add(filePath);
      } else if (
        filePath === "package.json" &&
        hasRootRuntimeDependencyChange(baseRootPackageJson, headRootPackageJson)
      ) {
        userFacing.add(filePath);
      }
    }
  }

  return [...userFacing].sort();
}

export function validateChangesetContent(
  file: string,
  content: string,
): ChangesetValidationError | null {
  const trimmed = content.trim();
  if (trimmed.length === 0) {
    return { file, message: "Changeset file is empty." };
  }

  const match = FRONTMATTER_RE.exec(content);
  if (!match) {
    return {
      file,
      message: 'Missing or invalid YAML frontmatter delimited by "---".',
    };
  }

  const rawFrontmatter = match[1] ?? "";
  const rawSummary = match[2] ?? "";
  const summary = rawSummary.trim();

  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(rawFrontmatter);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { file, message: `Invalid YAML in frontmatter: ${detail}` };
  }

  if (!isPlainRecord(parsed)) {
    return {
      file,
      message:
        'Frontmatter must specify a release bump for "t3pane" (patch, minor, or major). Empty changesets are not accepted; use the "skip-changeset" PR label for internal-only changes.',
    };
  }

  const entries = Object.entries(parsed);
  let releaseCount = 0;

  for (const [key, value] of entries) {
    if (key === "_") {
      if (value != null && !isPlainRecord(value)) {
        return {
          file,
          message: 'Frontmatter "_" metadata must be a YAML mapping when present.',
        };
      }
      continue;
    }

    if (!PUBLISHED_PACKAGES.has(key)) {
      return {
        file,
        message: `Unknown or private package "${key}" in frontmatter. Use "t3pane".`,
      };
    }

    if (typeof value !== "string" || !VALID_BUMP_TYPES.has(value)) {
      return {
        file,
        message: `Invalid bump type "${String(value)}" for "${key}". Expected one of: patch, minor, major.`,
      };
    }

    releaseCount += 1;
  }

  if (releaseCount === 0) {
    return {
      file,
      message:
        'Frontmatter must include `"t3pane": patch | minor | major`. Use the "skip-changeset" PR label for internal-only changes.',
    };
  }

  if (summary.length === 0) {
    return {
      file,
      message: "Changeset summary is empty. Add a concise user-facing description after the frontmatter.",
    };
  }

  return null;
}

export function parseNameStatusZ(output: string): ChangedFile[] {
  if (output.length === 0) return [];
  const tokens = output.split("\0");
  const files: ChangedFile[] = [];

  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i];
    if (!status) {
      i += 1;
      continue;
    }
    if (status.startsWith("R") || status.startsWith("C")) {
      const previousPath = tokens[i + 1];
      const nextPath = tokens[i + 2];
      if (previousPath && nextPath) {
        files.push({ status, path: nextPath, previousPath });
      }
      i += 3;
    } else {
      const filePath = tokens[i + 1];
      if (filePath) {
        files.push({ status, path: filePath });
      }
      i += 2;
    }
  }

  return files;
}

export function evaluateChangesetCheck(input: ChangesetCheckInput): ChangesetCheckResult {
  if (input.headBranch.startsWith("changeset-release/")) {
    return {
      ok: true,
      reason: "release-branch",
      message: `Skipping changeset requirement for release branch "${input.headBranch}".`,
      userFacingFiles: [],
      validChangesets: [],
    };
  }

  const addedOrModifiedChangesets = input.changedFiles
    .filter((file) => !file.status.startsWith("D") && isChangesetPath(file.path))
    .map((file) => file.path)
    .sort();

  const validationErrors: ChangesetValidationError[] = [];
  const validChangesets: string[] = [];

  for (const file of addedOrModifiedChangesets) {
    const content = input.changesetContents.get(file);
    if (content === undefined) {
      validationErrors.push({
        file,
        message: "Unable to read changeset file contents.",
      });
      continue;
    }
    const error = validateChangesetContent(file, content);
    if (error) {
      validationErrors.push(error);
    } else {
      validChangesets.push(file);
    }
  }

  const userFacingFiles = findUserFacingFiles(
    input.changedFiles,
    input.baseRootPackageJson,
    input.headRootPackageJson,
  );

  if (validationErrors.length > 0) {
    const detail = validationErrors.map((e) => `  - ${e.file}: ${e.message}`).join("\n");
    return {
      ok: false,
      reason: "invalid-changeset",
      message: `Invalid changeset file(s):\n${detail}`,
      userFacingFiles,
      errors: validationErrors,
    };
  }

  const normalizedLabels = input.labels.map((label) => label.trim().toLowerCase());
  const skipLabel = normalizedLabels.find((label) => SKIP_CHANGESET_LABELS.has(label));
  if (skipLabel) {
    return {
      ok: true,
      reason: "skip-label",
      message: `Changeset requirement skipped via "${skipLabel}" PR label.`,
      userFacingFiles,
      validChangesets,
    };
  }

  if (validChangesets.length > 0) {
    return {
      ok: true,
      reason: "changeset-present",
      message: `Found ${validChangesets.length} valid changeset(s): ${validChangesets.join(", ")}.`,
      userFacingFiles,
      validChangesets,
    };
  }

  if (userFacingFiles.length === 0) {
    return {
      ok: true,
      reason: "no-user-facing-changes",
      message: "No user-facing files changed; changeset not required.",
      userFacingFiles: [],
      validChangesets: [],
    };
  }

  const maxShown = 15;
  const shownFiles = userFacingFiles.slice(0, maxShown).map((f) => `  - ${f}`);
  if (userFacingFiles.length > maxShown) {
    shownFiles.push(`  - ...and ${userFacingFiles.length - maxShown} more`);
  }

  const message = [
    "Missing changeset for user-facing change(s):",
    ...shownFiles,
    "",
    "Add a changeset file under `.changeset/<short-slug>.md` (or run `bun run changeset`):",
    "",
    "  ---",
    '  "t3pane": patch',
    "  ---",
    "",
    "  Short user-facing summary of the change.",
    "",
    'Use `minor` for new features, `patch` for fixes/polish, or `major` for breaking changes.',
    'If this PR is strictly internal with zero user-facing impact, apply the `skip-changeset` label to the PR.',
  ].join("\n");

  return {
    ok: false,
    reason: "missing-changeset",
    message,
    userFacingFiles,
    errors: [],
  };
}
