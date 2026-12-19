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
});
