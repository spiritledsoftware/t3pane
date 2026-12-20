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

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const DIFF_GIT_HEADER_RE = /^diff --git /m;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

function readQuotedGitPath(
  input: string,
  startIndex: number,
): { value: string; nextIndex: number } | null {
  if (input[startIndex] !== '"') return null;
  const bytes: number[] = [];
  let i = startIndex + 1;
  let runStart = i;

  const flushRun = (end: number) => {
    if (end > runStart) {
      for (const byte of textEncoder.encode(input.slice(runStart, end))) {
        bytes.push(byte);
      }
    }
  };

  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '"') {
      flushRun(i);
      return { value: textDecoder.decode(new Uint8Array(bytes)), nextIndex: i + 1 };
    }
    if (ch === "\\") {
      flushRun(i);
      i++;
      if (i >= input.length) break;
      const esc = input[i]!;
      if (
        i + 2 < input.length &&
        esc >= "0" &&
        esc <= "7" &&
        input[i + 1]! >= "0" &&
        input[i + 1]! <= "7" &&
        input[i + 2]! >= "0" &&
        input[i + 2]! <= "7"
      ) {
        bytes.push(Number.parseInt(input.slice(i, i + 3), 8) & 0xff);
        i += 3;
      } else {
        switch (esc) {
          case "a":
            bytes.push(0x07);
            break;
          case "b":
            bytes.push(0x08);
            break;
          case "t":
            bytes.push(0x09);
            break;
          case "n":
            bytes.push(0x0a);
            break;
          case "v":
            bytes.push(0x0b);
            break;
          case "f":
            bytes.push(0x0c);
            break;
          case "r":
            bytes.push(0x0d);
            break;
          case '"':
            bytes.push(0x22);
            break;
          case "\\":
            bytes.push(0x5c);
            break;
          default:
            for (const byte of textEncoder.encode(esc)) {
              bytes.push(byte);
            }
            break;
        }
        i++;
      }
      runStart = i;
      continue;
    }
    i++;
  }

  return null;
}

function stripDiffPrefix(path: string, prefix: "a/" | "b/" | null): string {
  if (prefix && path.startsWith(prefix)) {
    return path.slice(prefix.length);
  }
  return path;
}

function parseMetadataPath(raw: string, prefix: "a/" | "b/" | null): string | null {
  if (raw === "/dev/null" || raw.startsWith("/dev/null\t")) {
    return null;
  }
  if (raw.startsWith('"')) {
    const quoted = readQuotedGitPath(raw, 0);
    return quoted ? stripDiffPrefix(quoted.value, prefix) : null;
  }
  const tabIndex = raw.indexOf("\t");
  const unquoted = tabIndex >= 0 ? raw.slice(0, tabIndex) : raw;
  return stripDiffPrefix(unquoted, prefix);
}

function parseDiffGitHeader(headerLine: string): { oldPath: string; newPath: string } {
  const prefix = "diff --git ";
  if (!headerLine.startsWith(prefix)) {
    const trimmed = headerLine.trim();
    return { oldPath: trimmed, newPath: trimmed };
  }
  const rest = headerLine.slice(prefix.length);

  if (rest.startsWith('"')) {
    const first = readQuotedGitPath(rest, 0);
    if (first) {
      const afterFirst = rest.slice(first.nextIndex).trimStart();
      if (afterFirst.startsWith('"')) {
        const second = readQuotedGitPath(afterFirst, 0);
        if (second) {
          return {
            oldPath: stripDiffPrefix(first.value, "a/"),
            newPath: stripDiffPrefix(second.value, "b/"),
          };
        }
      } else if (afterFirst.length > 0) {
        return {
          oldPath: stripDiffPrefix(first.value, "a/"),
          newPath: stripDiffPrefix(afterFirst, "b/"),
        };
      }
    }
  }

  if (rest.endsWith('"')) {
    const sepIndex = rest.indexOf(' "');
    if (sepIndex > 0) {
      const second = readQuotedGitPath(rest, sepIndex + 1);
      if (second && second.nextIndex === rest.length) {
        return {
          oldPath: stripDiffPrefix(rest.slice(0, sepIndex), "a/"),
          newPath: stripDiffPrefix(second.value, "b/"),
        };
      }
    }
  }

  if (rest.startsWith("a/") && (rest.length - 1) % 2 === 0) {
    const mid = (rest.length - 1) / 2;
    if (
      rest[mid] === " " &&
      rest.startsWith("b/", mid + 1) &&
      rest.slice(2, mid) === rest.slice(mid + 3)
    ) {
      const samePath = rest.slice(2, mid);
      return { oldPath: samePath, newPath: samePath };
    }
  }

  const match = rest.match(/^a\/(.+?)\s+b\/(.+)$/);
  if (match) {
    return { oldPath: match[1]!, newPath: match[2]! };
  }

  const trimmed = headerLine.trim();
  return { oldPath: trimmed, newPath: trimmed };
}

export function parseUnifiedPatch(rawDiff: string): ParsedPatchFile[] {
  if (!rawDiff || !rawDiff.trim()) return [];
  const normalized = rawDiff.replace(/\r\n/g, "\n").replace(/\r$/gm, "");
  const firstHeader = DIFF_GIT_HEADER_RE.exec(normalized);
  if (!firstHeader) return [];

  const chunks = normalized.slice(firstHeader.index).split(/(?=^diff --git )/m);
  const files: ParsedPatchFile[] = [];

  for (const rawPatch of chunks) {
    if (!rawPatch.trim()) continue;
    const rawLines = rawPatch.split("\n");
    const first = rawLines[0] ?? "";
    const headerPaths = parseDiffGitHeader(first);

    let renameFrom: string | null = null;
    let renameTo: string | null = null;
    let minusPath: string | null = null;
    let plusPath: string | null = null;
    let sawDevNullMinus = false;
    let sawDevNullPlus = false;

    let insertions = 0;
    let deletions = 0;
    let oldLine = 0;
    let newLine = 0;
    let remainingOld = 0;
    let remainingNew = 0;
    let inHunk = false;
    let sawHunk = false;
    const lines: ParsedPatchLine[] = [];

    for (let i = 1; i < rawLines.length; i++) {
      const line = rawLines[i]!;
      if (line.startsWith("@@")) {
        const hm = HUNK_HEADER_RE.exec(line);
        if (hm) {
          oldLine = Number(hm[1]);
          remainingOld = hm[2] !== undefined ? Number(hm[2]) : 1;
          newLine = Number(hm[3]);
          remainingNew = hm[4] !== undefined ? Number(hm[4]) : 1;
          inHunk = remainingOld > 0 || remainingNew > 0;
          sawHunk = true;
        }
        lines.push({ kind: "hunk", oldLine: null, newLine: null, text: line });
        continue;
      }

      if (!inHunk) {
        if (line.startsWith("\\ No newline")) {
          lines.push({ kind: "meta", oldLine: null, newLine: null, text: line });
          continue;
        }
        if (sawHunk) continue;

        if (line.startsWith("rename from ")) {
          renameFrom = parseMetadataPath(line.slice("rename from ".length), null);
        } else if (line.startsWith("rename to ")) {
          renameTo = parseMetadataPath(line.slice("rename to ".length), null);
        } else if (line.startsWith("copy from ")) {
          renameFrom = parseMetadataPath(line.slice("copy from ".length), null);
        } else if (line.startsWith("copy to ")) {
          renameTo = parseMetadataPath(line.slice("copy to ".length), null);
        } else if (line.startsWith("--- ")) {
          const parsed = parseMetadataPath(line.slice(4), "a/");
          if (parsed === null) {
            sawDevNullMinus = true;
          } else {
            minusPath = parsed;
          }
        } else if (line.startsWith("+++ ")) {
          const parsed = parseMetadataPath(line.slice(4), "b/");
          if (parsed === null) {
            sawDevNullPlus = true;
          } else {
            plusPath = parsed;
          }
        }

        if (
          line.startsWith("---") ||
          line.startsWith("+++") ||
          line.startsWith("index ") ||
          line.startsWith("new file") ||
          line.startsWith("deleted file") ||
          line.startsWith("rename ") ||
          line.startsWith("copy ")
        ) {
          lines.push({ kind: "meta", oldLine: null, newLine: null, text: line });
        }
        continue;
      }

      if (line.startsWith("+")) {
        insertions++;
        lines.push({ kind: "added", oldLine: null, newLine, text: line });
        newLine++;
        remainingNew--;
      } else if (line.startsWith("-")) {
        deletions++;
        lines.push({ kind: "deleted", oldLine, newLine: null, text: line });
        oldLine++;
        remainingOld--;
      } else if (line.startsWith("\\ No newline")) {
        lines.push({ kind: "meta", oldLine: null, newLine: null, text: line });
      } else {
        // Ignore trailing empty line produced by final newline split
        if (i === rawLines.length - 1 && line === "") continue;
        lines.push({ kind: "context", oldLine, newLine, text: line });
        oldLine++;
        newLine++;
        remainingOld--;
        remainingNew--;
      }

      if (remainingOld <= 0 && remainingNew <= 0) {
        inHunk = false;
      }
    }

    const oldPath =
      renameFrom ?? minusPath ?? (sawDevNullMinus && plusPath ? plusPath : headerPaths.oldPath);
    const newPath =
      renameTo ?? plusPath ?? (sawDevNullPlus && minusPath ? minusPath : headerPaths.newPath);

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
