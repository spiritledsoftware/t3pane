import path from "node:path";

export interface ResolvedEditor {
  readonly cmd: string;
  readonly args: ReadonlyArray<string>;
}

function splitShellWords(raw: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur.length > 0) {
        parts.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0) parts.push(cur);
  return parts;
}

/**
 * Resolve `$VISUAL` / `$EDITOR` (with sensible fallback to `nvim` / `vi`).
 */
export function resolveEditorCommand(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedEditor {
  const raw = (env.VISUAL || env.EDITOR || "").trim();
  if (raw) {
    const tokens = splitShellWords(raw);
    if (tokens.length > 0) {
      return { cmd: tokens[0]!, args: tokens.slice(1) };
    }
  }
  return { cmd: "vi", args: [] };
}

/**
 * Build argv to open `filePath` at an optional 1-based `line` across common terminal & GUI editors.
 */
export function buildEditorArgv(
  editor: ResolvedEditor,
  filePath: string,
  line?: number,
): string[] {
  const base = path.basename(editor.cmd).toLowerCase();
  const validLine = line !== undefined && Number.isFinite(line) && line >= 1 ? Math.floor(line) : null;

  if (!validLine) {
    return [editor.cmd, ...editor.args, filePath];
  }

  // VS Code / Cursor / Windsurf use `-g file:line`
  if (base === "code" || base === "code-insiders" || base === "cursor" || base === "windsurf") {
    return [editor.cmd, ...editor.args, "-g", `${filePath}:${validLine}`];
  }
  // Zed / Helix / Sublime / Kakoune / Micro support `file:line`
  if (base === "zed" || base === "hx" || base === "helix" || base === "subl" || base === "micro") {
    return [editor.cmd, ...editor.args, `${filePath}:${validLine}`];
  }
  // Vim / Neovim / Vi / Nano / Emacs / Less support `+<line> <file>`
  return [editor.cmd, ...editor.args, `+${validLine}`, filePath];
}
