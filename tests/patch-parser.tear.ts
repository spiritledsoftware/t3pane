import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  lineToPullRequestReviewPosition,
  parseUnifiedPatch,
  type ParsedPatchFile,
} from "../src/ui/diff/patchParser.ts";

type PatchAct =
  | { op: "add-preamble" }
  | { op: "add-standard-file"; name: string }
  | { op: "add-crlf-file"; name: string }
  | { op: "add-quoted-path-file"; name: string }
  | { op: "add-octal-quoted-path-file" }
  | { op: "add-space-b-path-file" }
  | { op: "add-rename-space-b-file" }
  | { op: "add-copy-space-b-file" }
  | { op: "add-new-file"; name: string }
  | { op: "add-deleted-file"; name: string }
  | { op: "add-empty-context-file"; name: string }
  | { op: "add-format-patch-trailer" };

interface ExpectedFile {
  readonly oldPath: string;
  readonly path: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly contextLines: number;
}

interface PatchApp {
  rawDiff: string;
  readonly expected: ExpectedFile[];
  hasPreamble: boolean;
  hasTrailer: boolean;
}

interface PatchSnap {
  readonly parsed: ReadonlyArray<{
    readonly oldPath: string;
    readonly path: string;
    readonly insertions: number;
    readonly deletions: number;
    readonly contextLines: number;
    readonly allContentLinesHaveReviewPos: boolean;
    readonly hasCarriageReturn: boolean;
  }>;
  readonly expected: ReadonlyArray<ExpectedFile>;
  readonly hasTrailer: boolean;
}

function summarizeParsed(files: ReadonlyArray<ParsedPatchFile>): PatchSnap["parsed"] {
  return files.map((f) => {
    let contextLines = 0;
    let allContentLinesHaveReviewPos = true;
    let hasCarriageReturn =
      f.path.includes("\r") || f.oldPath.includes("\r") || f.rawPatch.includes("\r");
    for (const line of f.lines) {
      if (line.text.includes("\r")) hasCarriageReturn = true;
      if (line.kind === "context") contextLines++;
      if (line.kind === "added" || line.kind === "deleted" || line.kind === "context") {
        if (lineToPullRequestReviewPosition(line) === null) {
          allContentLinesHaveReviewPos = false;
        }
      }
    }
    return {
      oldPath: f.oldPath,
      path: f.path,
      insertions: f.insertions,
      deletions: f.deletions,
      contextLines,
      allContentLinesHaveReviewPos,
      hasCarriageReturn,
    };
  });
}

const patchHost = host<PatchApp, PatchAct, null, PatchSnap>({
  open: () => ({ rawDiff: "", expected: [], hasPreamble: false, hasTrailer: false }),
  act(app, a) {
    if (app.hasTrailer) return null;
    switch (a.op) {
      case "add-preamble":
        if (!app.hasPreamble && app.rawDiff === "") {
          app.hasPreamble = true;
          app.rawDiff = "commit 1234567890abcdef\nAuthor: Dev <dev@example.com>\n\n    Fix bug\n\n";
        }
        break;
      case "add-standard-file": {
        app.rawDiff += [
          `diff --git a/${a.name} b/${a.name}`,
          `--- a/${a.name}`,
          `+++ b/${a.name}`,
          "@@ -1,2 +1,2 @@",
          " keep",
          "-old",
          "+new",
          "",
        ].join("\n");
        app.expected.push({
          oldPath: a.name,
          path: a.name,
          insertions: 1,
          deletions: 1,
          contextLines: 1,
        });
        break;
      }
      case "add-crlf-file": {
        app.rawDiff += [
          `diff --git a/${a.name} b/${a.name}`,
          `--- a/${a.name}`,
          `+++ b/${a.name}`,
          "@@ -1,2 +1,2 @@",
          " keep",
          "-old",
          "+new",
          "",
        ].join("\r\n");
        app.expected.push({
          oldPath: a.name,
          path: a.name,
          insertions: 1,
          deletions: 1,
          contextLines: 1,
        });
        break;
      }
      case "add-quoted-path-file": {
        app.rawDiff += [
          `diff --git "a/${a.name}" "b/${a.name}"`,
          `--- "a/${a.name}"`,
          `+++ "b/${a.name}"`,
          "@@ -1,1 +1,2 @@",
          " first",
          "+second",
          "",
        ].join("\n");
        app.expected.push({
          oldPath: a.name,
          path: a.name,
          insertions: 1,
          deletions: 0,
          contextLines: 1,
        });
        break;
      }
      case "add-octal-quoted-path-file": {
        app.rawDiff += [
          'diff --git "a/docs/caf\\303\\251.md" "b/docs/caf\\303\\251.md"',
          '--- "a/docs/caf\\303\\251.md"',
          '+++ "b/docs/caf\\303\\251.md"',
          "@@ -1,1 +1,2 @@",
          " first",
          "+second",
          "",
        ].join("\n");
        app.expected.push({
          oldPath: "docs/café.md",
          path: "docs/café.md",
          insertions: 1,
          deletions: 0,
          contextLines: 1,
        });
        break;
      }
      case "add-space-b-path-file": {
        const name = "dir b/file.ts";
        app.rawDiff += [
          `diff --git a/${name} b/${name}`,
          `--- a/${name}\t`,
          `+++ b/${name}\t`,
          "@@ -1,1 +1,2 @@",
          " a",
          "+b",
          "",
        ].join("\n");
        app.expected.push({
          oldPath: name,
          path: name,
          insertions: 1,
          deletions: 0,
          contextLines: 1,
        });
        break;
      }
      case "add-rename-space-b-file": {
        const oldName = "dir b/old.ts";
        const newName = "dir b/new.ts";
        app.rawDiff += [
          `diff --git a/${oldName} b/${newName}`,
          `rename from ${oldName}`,
          `rename to ${newName}`,
          `--- a/${oldName}\t`,
          `+++ b/${newName}\t`,
          "@@ -1,1 +1,1 @@",
          "-before",
          "+after",
          "",
        ].join("\n");
        app.expected.push({
          oldPath: oldName,
          path: newName,
          insertions: 1,
          deletions: 1,
          contextLines: 0,
        });
        break;
      }
      case "add-copy-space-b-file": {
        const oldName = "dir b/src.ts";
        const newName = "dir b/dst.ts";
        app.rawDiff += [
          `diff --git a/${oldName} b/${newName}`,
          "similarity index 100%",
          `copy from ${oldName}`,
          `copy to ${newName}`,
          "",
        ].join("\n");
        app.expected.push({
          oldPath: oldName,
          path: newName,
          insertions: 0,
          deletions: 0,
          contextLines: 0,
        });
        break;
      }
      case "add-new-file": {
        app.rawDiff += [
          `diff --git a/${a.name} b/${a.name}`,
          "new file mode 100644",
          "--- /dev/null",
          `+++ b/${a.name}`,
          "@@ -0,0 +1,2 @@",
          "+line 1",
          "+line 2",
          "",
          "",
        ].join("\n");
        app.expected.push({
          oldPath: a.name,
          path: a.name,
          insertions: 2,
          deletions: 0,
          contextLines: 0,
        });
        break;
      }
      case "add-deleted-file": {
        app.rawDiff += [
          `diff --git a/${a.name} b/${a.name}`,
          "deleted file mode 100644",
          `--- a/${a.name}`,
          "+++ /dev/null",
          "@@ -1,2 +0,0 @@",
          "-line 1",
          "-line 2",
          "\\ No newline at end of file",
          "",
          "",
        ].join("\n");
        app.expected.push({
          oldPath: a.name,
          path: a.name,
          insertions: 0,
          deletions: 2,
          contextLines: 0,
        });
        break;
      }
      case "add-empty-context-file": {
        app.rawDiff += [
          `diff --git a/${a.name} b/${a.name}`,
          `--- a/${a.name}`,
          `+++ b/${a.name}`,
          "@@ -1,3 +1,3 @@",
          " ",
          "",
          "-old",
          "+new",
          "",
        ].join("\n");
        app.expected.push({
          oldPath: a.name,
          path: a.name,
          insertions: 1,
          deletions: 1,
          contextLines: 2,
        });
        break;
      }
      case "add-format-patch-trailer": {
        app.hasTrailer = true;
        app.rawDiff += "-- \n2.47.0\n";
        break;
      }
    }
    return null;
  },
  observe(app) {
    return {
      parsed: summarizeParsed(parseUnifiedPatch(app.rawDiff)),
      expected: app.expected,
      hasTrailer: app.hasTrailer,
    };
  },
});

export default test<PatchAct, undefined, { p: typeof patchHost }>({
  id: "patch-parser-invariants",
  maxSteps: 6,
  hosts: { p: patchHost },
  choices(w): Choice<PatchAct>[] {
    if (w.snapshots.p.hasTrailer) return [];
    const out: Choice<PatchAct>[] = [
      choice<PatchAct>({ op: "add-standard-file", name: "src/a.ts" }, 2),
      choice<PatchAct>({ op: "add-crlf-file", name: "src/win.ts" }),
      choice<PatchAct>({ op: "add-quoted-path-file", name: "docs/café.md" }),
      choice<PatchAct>({ op: "add-octal-quoted-path-file" }),
      choice<PatchAct>({ op: "add-space-b-path-file" }),
      choice<PatchAct>({ op: "add-rename-space-b-file" }),
      choice<PatchAct>({ op: "add-copy-space-b-file" }),
      choice<PatchAct>({ op: "add-new-file", name: "src/new.ts" }),
      choice<PatchAct>({ op: "add-deleted-file", name: "src/deleted.ts" }),
      choice<PatchAct>({ op: "add-empty-context-file", name: "src/empty-ctx.ts" }),
    ];
    if (w.snapshots.p.expected.length === 0) {
      out.push(choice<PatchAct>({ op: "add-preamble" }));
    } else {
      out.push(choice<PatchAct>({ op: "add-format-patch-trailer" }));
    }
    return out;
  },
  act(w, a) {
    w.hosts.p.send(a);
  },
  check(w) {
    const s = w.snapshots.p;
    expect(s.parsed.length, "parsed-file-count").toEqual(s.expected.length);
    for (let i = 0; i < s.expected.length; i++) {
      const got = s.parsed[i]!;
      const exp = s.expected[i]!;
      expect(got.oldPath, "parsed-file-old-path").toEqual(exp.oldPath);
      expect(got.path, "parsed-file-path").toEqual(exp.path);
      expect(got.insertions, "parsed-insertions").toEqual(exp.insertions);
      expect(got.deletions, "parsed-deletions").toEqual(exp.deletions);
      expect(got.contextLines, "parsed-context-lines").toEqual(exp.contextLines);
      assert(
        got.allContentLinesHaveReviewPos,
        "all-content-lines-reviewable",
        `file ${got.path} had content line without PR review position`,
      );
      assert(
        !got.hasCarriageReturn,
        "no-carriage-returns",
        `file ${got.path} retained a carriage return`,
      );
    }
  },
});
