import { describe, expect, test } from "bun:test";
import {
  evaluateChangesetCheck,
  findUserFacingFiles,
  hasRootRuntimeDependencyChange,
  parseNameStatusZ,
  validateChangesetContent,
  type ChangedFile,
} from "../scripts/lib/changesetCheck.ts";

const VALID_PATCH = `---
"t3pane": patch
---

Fix scrollback viewport clamping on resize.
`;

const VALID_MINOR = `---
"t3pane": minor
---

Add configurable TUI keybindings and Leader Key (#7).
`;

describe("parseNameStatusZ", () => {
  test("parses add, modify, delete, and rename entries", () => {
    const raw = [
      "M",
      "src/cli.ts",
      "A",
      ".changeset/fix-thing.md",
      "D",
      "tests/old.test.ts",
      "R100",
      "src/old name.ts",
      "src/new name.ts",
      "",
    ].join("\0");

    expect(parseNameStatusZ(raw)).toEqual([
      { status: "M", path: "src/cli.ts" },
      { status: "A", path: ".changeset/fix-thing.md" },
      { status: "D", path: "tests/old.test.ts" },
      { status: "R100", path: "src/new name.ts", previousPath: "src/old name.ts" },
    ]);
  });
});

describe("validateChangesetContent", () => {
  test("accepts standard patch/minor/major changesets", () => {
    expect(validateChangesetContent(".changeset/fix.md", VALID_PATCH)).toBeNull();
    expect(validateChangesetContent(".changeset/feat.md", VALID_MINOR)).toBeNull();
  });

  test("rejects _ metadata blocks unsupported by changesets/action@v1", () => {
    const withMeta = `---
"t3pane": minor
_:
  pr: 7
---

Add feature.
`;
    expect(validateChangesetContent(".changeset/meta.md", withMeta)?.message).toContain(
      'Unknown or unsupported frontmatter key "_"',
    );
  });

  test("rejects empty files, missing frontmatter, and empty frontmatter", () => {
    expect(validateChangesetContent(".changeset/empty.md", "   \n")).not.toBeNull();
    expect(
      validateChangesetContent(".changeset/no-fm.md", "Just some markdown."),
    ).not.toBeNull();
    expect(
      validateChangesetContent(".changeset/empty-fm.md", "---\n---\n\nInternal cleanup.\n"),
    ).not.toBeNull();
  });

  test("rejects unknown/private package names and invalid bump types", () => {
    const wrongPkg = `---
"t3pane-workspace": patch
---

Oops wrong package name.
`;
    const wrongBump = `---
"t3pane": fix
---

Oops invalid bump type.
`;
    const noneBump = `---
"t3pane": none
---

None bump should not satisfy user-facing check.
`;
    expect(validateChangesetContent(".changeset/wrong-pkg.md", wrongPkg)?.message).toContain(
      'Unknown or unsupported frontmatter key "t3pane-workspace"',
    );
    expect(validateChangesetContent(".changeset/wrong-bump.md", wrongBump)?.message).toContain(
      'Invalid bump type "fix"',
    );
    expect(validateChangesetContent(".changeset/none-bump.md", noneBump)?.message).toContain(
      'Invalid bump type "none"',
    );
  });

  test("rejects changeset with empty summary", () => {
    const noSummary = `---
"t3pane": patch
---

   
`;
    expect(validateChangesetContent(".changeset/no-summary.md", noSummary)?.message).toContain(
      "summary is empty",
    );
  });
});

describe("hasRootRuntimeDependencyChange", () => {
  const basePkg = JSON.stringify({
    name: "t3pane-workspace",
    scripts: { test: "bun test tests" },
    workspaces: { catalog: { effect: "4.2.0", culori: "^4.0.2" } },
    dependencies: { effect: "catalog:", "@opentui/core": "0.9.19" },
    overrides: { effect: "4.2.0" },
    devDependencies: { oxlint: "latest" },
  });

  test("ignores scripts and devDependencies changes", () => {
    const headPkg = JSON.stringify({
      name: "t3pane-workspace",
      scripts: { test: "bun test tests", "test:tear": "tear test --runs 100" },
      workspaces: { catalog: { effect: "4.2.0", culori: "^4.0.2", yaml: "^2.9.0" } },
      dependencies: { effect: "catalog:", "@opentui/core": "0.9.19" },
      overrides: { effect: "4.2.0" },
      devDependencies: { oxlint: "latest", "@anomaly/tear": "^0.4.0" },
    });
    expect(hasRootRuntimeDependencyChange(basePkg, headPkg)).toBe(false);
  });

  test("detects direct runtime dependency updates", () => {
    const headPkg = JSON.stringify({
      name: "t3pane-workspace",
      scripts: { test: "bun test tests" },
      workspaces: { catalog: { effect: "4.2.0", culori: "^4.0.2" } },
      dependencies: { effect: "catalog:", "@opentui/core": "0.9.20" },
      overrides: { effect: "4.2.0" },
      devDependencies: { oxlint: "latest" },
    });
    expect(hasRootRuntimeDependencyChange(basePkg, headPkg)).toBe(true);
  });

  test("detects catalog version bumps referenced by runtime dependencies", () => {
    const headPkg = JSON.stringify({
      name: "t3pane-workspace",
      scripts: { test: "bun test tests" },
      workspaces: { catalog: { effect: "4.3.0", culori: "^4.0.2" } },
      dependencies: { effect: "catalog:", "@opentui/core": "0.9.19" },
      overrides: { effect: "4.2.0" },
      devDependencies: { oxlint: "latest" },
    });
    expect(hasRootRuntimeDependencyChange(basePkg, headPkg)).toBe(true);
  });
});

describe("findUserFacingFiles", () => {
  test("classifies user-facing vs non-user-facing paths", () => {
    const files: ChangedFile[] = [
      { status: "M", path: "README.md" },
      { status: "A", path: "assets/logo.png" },
      { status: "M", path: "docs/agents/code-host.md" },
      { status: "M", path: "tests/keybindings.test.ts" },
      { status: "M", path: ".github/workflows/ci.yml" },
      { status: "M", path: "scripts/worktree-setup.ts" },
      { status: "M", path: "packages/t3pane/CHANGELOG.md" },
      { status: "M", path: "src/cli.ts" },
      { status: "M", path: "install.sh" },
      { status: "M", path: "vendor/t3code" },
      { status: "M", path: "packages/t3pane/package.json" },
    ];
    expect(findUserFacingFiles(files)).toEqual([
      "install.sh",
      "packages/t3pane/package.json",
      "src/cli.ts",
      "vendor/t3code",
    ]);
  });

  test("detects moving a user-facing file out of src/", () => {
    const files: ChangedFile[] = [
      { status: "R100", previousPath: "src/legacy.ts", path: "spike/legacy.ts" },
    ];
    expect(findUserFacingFiles(files)).toEqual(["src/legacy.ts"]);
  });
});

describe("evaluateChangesetCheck", () => {
  test("always passes for automated changeset-release/* branches", () => {
    const result = evaluateChangesetCheck({
      headBranch: "changeset-release/main",
      labels: [],
      changedFiles: [
        { status: "M", path: "packages/t3pane/package.json" },
        { status: "M", path: "packages/t3pane/CHANGELOG.md" },
        { status: "D", path: ".changeset/old-change.md" },
      ],
      changesetContents: new Map(),
    });
    expect(result.ok).toBe(true);
    expect(result.reason).toBe("release-branch");
  });

  test("passes without changeset for docs/tests/assets/CI-only PRs", () => {
    const result = evaluateChangesetCheck({
      headBranch: "feat/brand-assets",
      labels: [],
      changedFiles: [
        { status: "M", path: "README.md" },
        { status: "A", path: "assets/icon.svg" },
        { status: "M", path: "tests/mux.test.ts" },
      ],
      changesetContents: new Map(),
    });
    expect(result.ok).toBe(true);
    expect(result.reason).toBe("no-user-facing-changes");
  });

  test("fails when user-facing files change without a changeset", () => {
    const result = evaluateChangesetCheck({
      headBranch: "fix/herdr-fallback",
      labels: [],
      changedFiles: [
        { status: "M", path: "src/mux/providers/herdr.ts" },
        { status: "M", path: "tests/mux.test.ts" },
      ],
      changesetContents: new Map(),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("missing-changeset");
    expect(result.userFacingFiles).toEqual(["src/mux/providers/herdr.ts"]);
  });

  test("does not count deleted changesets or .changeset/README.md as adding a changeset", () => {
    const result = evaluateChangesetCheck({
      headBranch: "fix/something",
      labels: [],
      changedFiles: [
        { status: "M", path: "src/cli.ts" },
        { status: "D", path: ".changeset/some-old-one.md" },
        { status: "M", path: ".changeset/README.md" },
      ],
      changesetContents: new Map(),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("missing-changeset");
  });

  test("passes when user-facing files change with a valid changeset", () => {
    const result = evaluateChangesetCheck({
      headBranch: "fix/scrollback",
      labels: [],
      changedFiles: [
        { status: "M", path: "src/terminal/vtScreen.ts" },
        { status: "A", path: ".changeset/fix-scrollback.md" },
      ],
      changesetContents: new Map([[".changeset/fix-scrollback.md", VALID_PATCH]]),
    });
    expect(result.ok).toBe(true);
    expect(result.reason).toBe("changeset-present");
  });

  test("passes when skip-changeset label is present for internal-only src refactor", () => {
    const result = evaluateChangesetCheck({
      headBranch: "refactor/internal-types",
      labels: ["Skip-Changeset"],
      changedFiles: [{ status: "M", path: "src/state/types.ts" }],
      changesetContents: new Map(),
    });
    expect(result.ok).toBe(true);
    expect(result.reason).toBe("skip-label");
  });

  test("fails when an invalid changeset is included even on a non-user-facing PR", () => {
    const result = evaluateChangesetCheck({
      headBranch: "chore/broken-changeset",
      labels: [],
      changedFiles: [
        { status: "M", path: "README.md" },
        { status: "A", path: ".changeset/bad.md" },
      ],
      changesetContents: new Map([
        [".changeset/bad.md", '---\n"t3pane-workspace": patch\n---\n\nBad pkg\n'],
      ]),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("invalid-changeset");
  });
});
