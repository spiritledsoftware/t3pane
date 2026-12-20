import { describe, expect, test } from "bun:test";
import {
  lineToPullRequestReviewPosition,
  parseUnifiedPatch,
} from "../src/ui/diff/patchParser.ts";

const SAMPLE_PATCH = `diff --git a/src/foo.ts b/src/foo.ts
index 1111111..2222222 100644
--- a/src/foo.ts
+++ b/src/foo.ts
@@ -10,4 +10,5 @@ export function foo() {
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 return a + b;
diff --git a/old.txt b/renamed.txt
rename from old.txt
rename to renamed.txt
@@ -1,1 +1,1 @@
-hello
+world
`;

describe("unified patch parser for PR inline review comments", () => {
  test("parses multi-file unified diffs with accurate old/new line numbers", () => {
    const files = parseUnifiedPatch(SAMPLE_PATCH);
    expect(files.length).toBe(2);

    const first = files[0]!;
    expect(first.path).toBe("src/foo.ts");
    expect(first.insertions).toBe(2);
    expect(first.deletions).toBe(1);

    const commentable = first.lines.filter(
      (l) => l.kind === "added" || l.kind === "deleted" || l.kind === "context",
    );
    expect(commentable).toEqual([
      { kind: "context", oldLine: 10, newLine: 10, text: " const a = 1;" },
      { kind: "deleted", oldLine: 11, newLine: null, text: "-const b = 2;" },
      { kind: "added", oldLine: null, newLine: 11, text: "+const b = 3;" },
      { kind: "added", oldLine: null, newLine: 12, text: "+const c = 4;" },
      { kind: "context", oldLine: 12, newLine: 13, text: " return a + b;" },
    ]);

    expect(lineToPullRequestReviewPosition(commentable[0]!)).toEqual({
      kind: "context",
      oldLine: 10,
      newLine: 10,
      side: "right",
    });
    expect(lineToPullRequestReviewPosition(commentable[1]!)).toEqual({
      kind: "deleted",
      oldLine: 11,
    });
    expect(lineToPullRequestReviewPosition(commentable[2]!)).toEqual({
      kind: "added",
      newLine: 11,
    });

    const second = files[1]!;
    expect(second.oldPath).toBe("old.txt");
    expect(second.path).toBe("renamed.txt");
    expect(second.insertions).toBe(1);
    expect(second.deletions).toBe(1);
  });

  test("normalizes CRLF line endings without leaving carriage returns in paths or lines", () => {
    const crlfPatch = [
      "diff --git a/src/win.ts b/src/win.ts",
      "index 1111111..2222222 100644",
      "--- a/src/win.ts",
      "+++ b/src/win.ts",
      "@@ -1,2 +1,2 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "",
    ].join("\r\n");

    const files = parseUnifiedPatch(crlfPatch);
    expect(files).toHaveLength(1);

    const file = files[0]!;
    expect(file.oldPath).toBe("src/win.ts");
    expect(file.path).toBe("src/win.ts");
    expect(file.insertions).toBe(1);
    expect(file.deletions).toBe(1);
    expect(file.rawPatch.includes("\r")).toBe(false);

    for (const line of file.lines) {
      expect(line.text.includes("\r")).toBe(false);
    }

    const commentable = file.lines.filter(
      (l) => l.kind === "added" || l.kind === "deleted" || l.kind === "context",
    );
    expect(commentable).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: " const a = 1;" },
      { kind: "deleted", oldLine: 2, newLine: null, text: "-const b = 2;" },
      { kind: "added", oldLine: null, newLine: 2, text: "+const b = 3;" },
    ]);
    for (const line of commentable) {
      expect(lineToPullRequestReviewPosition(line)).not.toBeNull();
    }
  });

  test("ignores commit preambles before the first diff --git header", () => {
    const withPreamble = [
      "commit 1234567890abcdef",
      "Author: Dev <dev@example.com>",
      "Date:   Mon Jan 1 00:00:00 2026 +0000",
      "",
      "    Fix parser edge cases",
      "",
      " src/foo.ts | 2 +-",
      " 1 file changed, 1 insertion(+), 1 deletion(-)",
      "",
      "diff --git a/src/foo.ts b/src/foo.ts",
      "--- a/src/foo.ts",
      "+++ b/src/foo.ts",
      "@@ -1,1 +1,1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");

    const files = parseUnifiedPatch(withPreamble);
    expect(files).toHaveLength(1);
    expect(files[0]!.path).toBe("src/foo.ts");
    expect(files[0]!.insertions).toBe(1);
    expect(files[0]!.deletions).toBe(1);
  });

  test("returns an empty array when input has only preamble text and no diff --git headers", () => {
    const preambleOnly = "commit 1234567890abcdef\nAuthor: Dev <dev@example.com>\n\n    Empty commit\n";
    expect(parseUnifiedPatch(preambleOnly)).toEqual([]);
  });

  test("extracts git-quoted paths with literal UTF-8, octal UTF-8 escapes, and C escapes", () => {
    const quotedPatch = [
      'diff --git "a/docs/café.md" "b/docs/café.md"',
      '--- "a/docs/café.md"',
      '+++ "b/docs/café.md"',
      "@@ -1,1 +1,2 @@",
      " first",
      "+second",
      'diff --git "a/docs/caf\\303\\251.md" "b/docs/caf\\303\\251.md"',
      '--- "a/docs/caf\\303\\251.md"',
      '+++ "b/docs/caf\\303\\251.md"',
      "@@ -1,1 +1,2 @@",
      " one",
      "+two",
      'diff --git "a/src/quote \\"x\\"\\\\y\\tz.ts" "b/src/quote \\"x\\"\\\\y\\tz.ts"',
      '--- "a/src/quote \\"x\\"\\\\y\\tz.ts"',
      '+++ "b/src/quote \\"x\\"\\\\y\\tz.ts"',
      "@@ -1,1 +1,2 @@",
      " keep",
      "+added",
      'diff --git a/plain.md "b/docs/caf\\303\\251.md"',
      "rename from plain.md",
      'rename to "docs/caf\\303\\251.md"',
      "@@ -1,1 +1,1 @@",
      "-before",
      "+after",
      "",
    ].join("\n");

    const files = parseUnifiedPatch(quotedPatch);
    expect(files).toHaveLength(4);

    expect(files[0]!.oldPath).toBe("docs/café.md");
    expect(files[0]!.path).toBe("docs/café.md");

    expect(files[1]!.oldPath).toBe("docs/café.md");
    expect(files[1]!.path).toBe("docs/café.md");

    expect(files[2]!.oldPath).toBe('src/quote "x"\\y\tz.ts');
    expect(files[2]!.path).toBe('src/quote "x"\\y\tz.ts');

    expect(files[3]!.oldPath).toBe("plain.md");
    expect(files[3]!.path).toBe("docs/café.md");
  });

  test("extracts unquoted paths containing ' b/' for modified, renamed, and metadata-only diffs", () => {
    const spaceBPatch = [
      "diff --git a/dir b/file.ts b/dir b/file.ts",
      "--- a/dir b/file.ts\t",
      "+++ b/dir b/file.ts\t",
      "@@ -1,1 +1,2 @@",
      " a",
      "+b",
      "diff --git a/dir b/old.ts b/dir b/new.ts",
      "rename from dir b/old.ts",
      "rename to dir b/new.ts",
      "--- a/dir b/old.ts\t",
      "+++ b/dir b/new.ts\t",
      "@@ -1,1 +1,1 @@",
      "-x",
      "+y",
      "diff --git a/dir b/mode-only.sh b/dir b/mode-only.sh",
      "old mode 100644",
      "new mode 100755",
      "",
    ].join("\n");

    const files = parseUnifiedPatch(spaceBPatch);
    expect(files).toHaveLength(3);

    expect(files[0]!.oldPath).toBe("dir b/file.ts");
    expect(files[0]!.path).toBe("dir b/file.ts");
    expect(files[0]!.insertions).toBe(1);
    expect(files[0]!.deletions).toBe(0);

    expect(files[1]!.oldPath).toBe("dir b/old.ts");
    expect(files[1]!.path).toBe("dir b/new.ts");
    expect(files[1]!.insertions).toBe(1);
    expect(files[1]!.deletions).toBe(1);

    expect(files[2]!.oldPath).toBe("dir b/mode-only.sh");
    expect(files[2]!.path).toBe("dir b/mode-only.sh");
  });

  test("handles added/deleted files, trailing blank lines, no-newline markers, and format-patch trailers", () => {
    const patch = [
      "diff --git a/src/added.ts b/src/added.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/added.ts",
      "@@ -0,0 +1,2 @@",
      "+export const a = 1;",
      "+export const b = 2;",
      "",
      "diff --git a/src/deleted.ts b/src/deleted.ts",
      "deleted file mode 100644",
      "--- a/src/deleted.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-export const x = 1;",
      "-export const y = 2;",
      "\\ No newline at end of file",
      "",
      "-- ",
      "2.47.0",
      "",
    ].join("\n");

    const files = parseUnifiedPatch(patch);
    expect(files).toHaveLength(2);

    const added = files[0]!;
    expect(added.oldPath).toBe("src/added.ts");
    expect(added.path).toBe("src/added.ts");
    expect(added.insertions).toBe(2);
    expect(added.deletions).toBe(0);
    const addedContent = added.lines.filter(
      (l) => l.kind === "added" || l.kind === "deleted" || l.kind === "context",
    );
    expect(addedContent).toHaveLength(2);
    for (const line of addedContent) {
      expect(lineToPullRequestReviewPosition(line)).not.toBeNull();
    }

    const deleted = files[1]!;
    expect(deleted.oldPath).toBe("src/deleted.ts");
    expect(deleted.path).toBe("src/deleted.ts");
    expect(deleted.insertions).toBe(0);
    expect(deleted.deletions).toBe(2);
    expect(deleted.lines.some((l) => l.kind === "meta" && l.text === "\\ No newline at end of file")).toBe(
      true,
    );
    const deletedContent = deleted.lines.filter(
      (l) => l.kind === "added" || l.kind === "deleted" || l.kind === "context",
    );
    expect(deletedContent).toHaveLength(2);
    for (const line of deletedContent) {
      expect(lineToPullRequestReviewPosition(line)).not.toBeNull();
    }
  });

  test("preserves empty context lines inside hunks and resolves copy from/to with ' b/' and BOM escapes", () => {
    const patch = [
      "diff --git a/src/empty-context.ts b/src/empty-context.ts",
      "--- a/src/empty-context.ts",
      "+++ b/src/empty-context.ts",
      "@@ -1,4 +1,4 @@",
      " const a = 1;",
      " ",
      "",
      "-const b = 2;",
      "+const b = 3;",
      "diff --git a/dir b/source.ts b/dir b/copied.ts",
      "similarity index 100%",
      "copy from dir b/source.ts",
      "copy to dir b/copied.ts",
      'diff --git "a/\\357\\273\\277bom.txt" "b/\\357\\273\\277bom.txt"',
      'rename from "\\357\\273\\277bom.txt"',
      'rename to "\\357\\273\\277bom.txt"',
      "",
    ].join("\n");

    const files = parseUnifiedPatch(patch);
    expect(files).toHaveLength(3);

    const emptyCtx = files[0]!;
    const content = emptyCtx.lines.filter(
      (l) => l.kind === "added" || l.kind === "deleted" || l.kind === "context",
    );
    expect(content).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: " const a = 1;" },
      { kind: "context", oldLine: 2, newLine: 2, text: " " },
      { kind: "context", oldLine: 3, newLine: 3, text: "" },
      { kind: "deleted", oldLine: 4, newLine: null, text: "-const b = 2;" },
      { kind: "added", oldLine: null, newLine: 4, text: "+const b = 3;" },
    ]);
    for (const line of content) {
      expect(lineToPullRequestReviewPosition(line)).not.toBeNull();
    }

    expect(files[1]!.oldPath).toBe("dir b/source.ts");
    expect(files[1]!.path).toBe("dir b/copied.ts");

    expect(files[2]!.oldPath).toBe("\ufeffbom.txt");
    expect(files[2]!.path).toBe("\ufeffbom.txt");
  });
});
