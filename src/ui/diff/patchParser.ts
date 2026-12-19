import type { PullRequestReviewPosition } from "@t3tools/contracts";

export interface ParsedPatchLine {
  readonly kind: "hunk" | "added" | "deleted" | "context" | "meta";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export interface ParsedPatchFile {
  readonly path: string;
  readonly oldPath: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly rawPatch: string;
  readonly lines: ReadonlyArray<ParsedPatchLine>;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedPatch(rawDiff: string): ParsedPatchFile[] {
  if (!rawDiff || !rawDiff.trim()) return [];
  const chunks = rawDiff.split(/^diff --git /m).filter((s) => s.trim().length > 0);
  const files: ParsedPatchFile[] = [];

  for (const chunk of chunks) {
    const rawPatch = `diff --git ${chunk}`;
    const rawLines = rawPatch.split("\n");
    const first = rawLines[0] ?? "";
    const match = first.match(/^diff --git a\/(.+?)\s+b\/(.+)$/);
    const oldPath = match?.[1] ?? first.trim();
    const newPath = match?.[2] ?? oldPath;

    let insertions = 0;
    let deletions = 0;
    let oldLine = 0;
    let newLine = 0;
    let inHunk = false;
    const lines: ParsedPatchLine[] = [];

    for (let i = 1; i < rawLines.length; i++) {
      const line = rawLines[i]!;
      if (line.startsWith("@@")) {
        const hm = HUNK_HEADER_RE.exec(line);
        if (hm) {
          oldLine = Number(hm[1]);
          newLine = Number(hm[2]);
          inHunk = true;
        }
        lines.push({ kind: "hunk", oldLine: null, newLine: null, text: line });
        continue;
      }

      if (!inHunk) {
        if (
          line.startsWith("---") ||
          line.startsWith("+++") ||
          line.startsWith("index ") ||
          line.startsWith("new file") ||
          line.startsWith("deleted file") ||
          line.startsWith("rename ")
        ) {
          lines.push({ kind: "meta", oldLine: null, newLine: null, text: line });
        }
        continue;
      }

      if (line.startsWith("+")) {
        insertions++;
        lines.push({ kind: "added", oldLine: null, newLine, text: line });
        newLine++;
      } else if (line.startsWith("-")) {
        deletions++;
        lines.push({ kind: "deleted", oldLine, newLine: null, text: line });
        oldLine++;
      } else if (line.startsWith("\\ No newline")) {
        lines.push({ kind: "meta", oldLine: null, newLine: null, text: line });
      } else {
        // Ignore trailing empty line produced by final newline split
        if (i === rawLines.length - 1 && line === "") continue;
        lines.push({ kind: "context", oldLine, newLine, text: line });
        oldLine++;
        newLine++;
      }
    }

    files.push({
      path: newPath,
      oldPath,
      insertions,
      deletions,
      rawPatch,
      lines,
    });
  }

  return files;
}

export function lineToPullRequestReviewPosition(
  line: ParsedPatchLine,
): PullRequestReviewPosition | null {
  if (line.kind === "added" && line.newLine !== null && line.newLine > 0) {
    return { kind: "added", newLine: line.newLine };
  }
  if (line.kind === "deleted" && line.oldLine !== null && line.oldLine > 0) {
    return { kind: "deleted", oldLine: line.oldLine };
  }
  if (
    line.kind === "context" &&
    line.oldLine !== null &&
    line.oldLine > 0 &&
    line.newLine !== null &&
    line.newLine > 0
  ) {
    return { kind: "context", oldLine: line.oldLine, newLine: line.newLine, side: "right" };
  }
  return null;
}
