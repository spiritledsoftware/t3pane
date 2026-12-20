/**
 * Centralized icon registry supporting both standard Unicode fallbacks and
 * rich Nerd Font v3 glyphs (BMP FontAwesome / Octicons / Devicons / Codicons
 * for reliable 1-cell terminal rendering when `nerdFontIcons: true`).
 */

export interface TuiIcons {
  // Status & thread lifecycle
  readonly running: string;
  readonly done: string;
  readonly idle: string;
  readonly error: string;
  readonly warning: string;
  readonly question: string;
  readonly plan: string;
  readonly snoozed: string;
  readonly guest: string;
  readonly queued: string;
  readonly connecting: string;
  readonly reconnecting: string;
  readonly offline: string;
  readonly pinned: string;
  readonly goal: string;
  readonly unread: string;

  // Navigation & chrome
  readonly brand: string;
  readonly back: string;
  readonly forward: string;
  readonly plus: string;
  readonly close: string;
  readonly search: string;
  readonly chevronDown: string;
  readonly chevronRight: string;
  readonly chevronLeft: string;
  readonly cursor: string;
  readonly folder: string;
  readonly folderOpen: string;
  readonly group: string;
  readonly projects: string;
  readonly server: string;
  readonly draft: string;

  // Views & surfaces
  readonly settings: string;
  readonly pullRequest: string;
  readonly issue: string;
  readonly usage: string;
  readonly workflow: string;
  readonly terminal: string;
  readonly diff: string;
  readonly files: string;
  readonly preview: string;
  readonly info: string;
  readonly schedule: string;
  readonly link: string;
  readonly palette: string;

  // Git & workspace
  readonly branch: string;
  readonly worktree: string;
  readonly localCheckout: string;
  readonly commit: string;
  readonly checkpoint: string;
  readonly merge: string;

  // Composer, models, & actions
  readonly model: string;
  readonly effort: string;
  readonly shield: string;
  readonly stash: string;
  readonly send: string;
  readonly stop: string;
  readonly attachment: string;
  readonly reply: string;
  readonly copy: string;
  readonly comment: string;
  readonly key: string;
  readonly subagent: string;

  // Tool & timeline items
  readonly toolCommand: string;
  readonly toolFileEdit: string;
  readonly toolFileRead: string;
  readonly toolSearch: string;
  readonly toolWeb: string;
  readonly toolTodo: string;
  readonly toolReasoning: string;
  readonly toolMcp: string;
  readonly toolCompact: string;
}

export const UNICODE_ICONS: TuiIcons = {
  running: "●",
  done: "✓",
  idle: "○",
  error: "✕",
  warning: "!",
  question: "?",
  plan: "◈",
  snoozed: "◷",
  guest: "◉",
  queued: "◷",
  connecting: "◌",
  reconnecting: "↻",
  offline: "⊘",
  pinned: "★",
  goal: "◎",
  unread: "●",

  brand: "●",
  back: "‹",
  forward: "›",
  plus: "+",
  close: "✕",
  search: "/",
  chevronDown: "▾",
  chevronRight: "▸",
  chevronLeft: "◀",
  cursor: "▸",
  folder: "▸",
  folderOpen: "▾",
  group: "◫",
  projects: "▤",
  server: "◉",
  draft: "✎",

  settings: "⚙",
  pullRequest: "⎇",
  issue: "◎",
  usage: "▮",
  workflow: "⚡",
  terminal: "$",
  diff: "±",
  files: "▤",
  preview: "◎",
  info: "ℹ",
  schedule: "◷",
  link: "⇄",
  palette: "◐",

  branch: "⎇",
  worktree: "⎇",
  localCheckout: "▣",
  commit: "●",
  checkpoint: "↺",
  merge: "⎇",

  model: "◈",
  effort: "⚡",
  shield: "🛡",
  stash: "☰",
  send: "↵",
  stop: "■",
  attachment: "📎",
  reply: "↩",
  copy: "⧉",
  comment: "💬",
  key: "🔑",
  subagent: "⑂",

  toolCommand: "$",
  toolFileEdit: "✎",
  toolFileRead: "📄",
  toolSearch: "⌕",
  toolWeb: "⊕",
  toolTodo: "☑",
  toolReasoning: "💭",
  toolMcp: "⚙",
  toolCompact: "⋯",
};

/**
 * Nerd Font v3 BMP glyphs (FontAwesome, Octicons, Devicons, Codicons, Powerline).
 * Strictly BMP codepoints (U+E000–U+F8FF) for clean single-cell alignment in terminals.
 */
export const NERD_FONT_ICONS: TuiIcons = {
  running: "\uf110",      // nf-fa-spinner
  done: "\uf00c",         // nf-fa-check
  idle: "\uf10c",         // nf-fa-circle_o
  error: "\uf00d",        // nf-fa-times
  warning: "\uf071",      // nf-fa-warning
  question: "\uf059",     // nf-fa-question_circle
  plan: "\uf0cb",         // nf-fa-list_ol
  snoozed: "\uf186",      // nf-fa-moon_o
  guest: "\uf007",        // nf-fa-user
  queued: "\uf017",       // nf-fa-clock_o
  connecting: "\uf1ce",   // nf-fa-circle_o_notch
  reconnecting: "\uf021", // nf-fa-refresh
  offline: "\uf127",      // nf-fa-chain_broken
  pinned: "\uf08d",       // nf-fa-thumb_tack
  goal: "\uf140",         // nf-fa-bullseye
  unread: "\uf111",       // nf-fa-circle

  brand: "\uf120",        // nf-fa-terminal
  back: "\uf053",         // nf-fa-chevron_left
  forward: "\uf054",      // nf-fa-chevron_right
  plus: "\uf067",         // nf-fa-plus
  close: "\uf00d",        // nf-fa-times
  search: "\uf002",       // nf-fa-search
  chevronDown: "\uf078",  // nf-fa-chevron_down
  chevronRight: "\uf054", // nf-fa-chevron_right
  chevronLeft: "\uf053",  // nf-fa-chevron_left
  cursor: "\uf0da",       // nf-fa-caret_right
  folder: "\uf07b",       // nf-fa-folder
  folderOpen: "\uf07c",   // nf-fa-folder_open
  group: "\uf24d",        // nf-fa-clone / layers
  projects: "\uf07c",     // nf-fa-folder_open
  server: "\uf233",       // nf-fa-server
  draft: "\uf040",        // nf-fa-pencil

  settings: "\uf013",     // nf-fa-cog
  pullRequest: "\uf407",  // nf-oct-git_pull_request
  issue: "\uf41b",        // nf-oct-issue_opened
  usage: "\uf080",        // nf-fa-bar_chart
  workflow: "\uf0e7",     // nf-fa-bolt
  terminal: "\uf120",     // nf-fa-terminal
  diff: "\uf440",         // nf-oct-diff
  files: "\uf15b",        // nf-fa-file
  preview: "\uf0ac",      // nf-fa-globe
  info: "\uf05a",         // nf-fa-info_circle
  schedule: "\uf017",     // nf-fa-clock_o
  link: "\uf0c1",         // nf-fa-link
  palette: "\uf1fc",      // nf-fa-paint_brush

  branch: "\ue0a0",       // nf-pl-branch
  worktree: "\uf126",     // nf-fa-code_fork
  localCheckout: "\uf015",// nf-fa-home
  commit: "\uf417",       // nf-oct-git_commit
  checkpoint: "\uf1da",   // nf-fa-history
  merge: "\uf419",        // nf-oct-git_merge

  model: "\uf0eb",        // nf-fa-lightbulb_o
  effort: "\uf0e7",       // nf-fa-bolt
  shield: "\uf132",       // nf-fa-shield
  stash: "\uf02e",        // nf-fa-bookmark
  send: "\uf1d8",         // nf-fa-paper_plane
  stop: "\uf04d",         // nf-fa-stop
  attachment: "\uf0c6",   // nf-fa-paperclip
  reply: "\uf112",        // nf-fa-reply
  copy: "\uf0c5",         // nf-fa-copy
  comment: "\uf075",      // nf-fa-comment
  key: "\uf084",          // nf-fa-key
  subagent: "\uf0e8",     // nf-fa-sitemap

  toolCommand: "\uf120",  // nf-fa-terminal
  toolFileEdit: "\uf044", // nf-fa-edit
  toolFileRead: "\uf15c", // nf-fa-file_text_o
  toolSearch: "\uf002",   // nf-fa-search
  toolWeb: "\uf0ac",      // nf-fa-globe
  toolTodo: "\uf046",     // nf-fa-check_square_o
  toolReasoning: "\uf0eb",// nf-fa-lightbulb_o
  toolMcp: "\uf1e6",      // nf-fa-plug
  toolCompact: "\uf066",  // nf-fa-compress
};

export function getIcons(nerdFontIcons: boolean): TuiIcons {
  return nerdFontIcons ? NERD_FONT_ICONS : UNICODE_ICONS;
}

const EXACT_FILE_ICONS: Readonly<Record<string, string>> = {
  "package.json": "\ue71e",
  "tsconfig.json": "\ue628",
  "cargo.toml": "\ue7a8",
  "cargo.lock": "\ue7a8",
  "dockerfile": "\uf308",
  "makefile": "\ue673",
  "justfile": "\ue673",
  ".gitignore": "\ue702",
  ".gitmodules": "\ue702",
  ".env": "\uf462",
  "readme.md": "\uf48a",
  "license": "\uf0e3",
};

const EXT_FILE_ICONS: Readonly<Record<string, string>> = {
  ts: "\ue628",
  mts: "\ue628",
  cts: "\ue628",
  tsx: "\ue7ba",
  js: "\ue74e",
  mjs: "\ue74e",
  cjs: "\ue74e",
  jsx: "\ue7ba",
  json: "\ue60b",
  jsonc: "\ue60b",
  md: "\ue73e",
  mdx: "\ue73e",
  rs: "\ue7a8",
  py: "\ue73c",
  go: "\ue626",
  rb: "\ue739",
  java: "\ue738",
  c: "\ue61e",
  h: "\ue61e",
  cpp: "\ue61d",
  cc: "\ue61d",
  swift: "\ue755",
  kt: "\ue634",
  lua: "\ue620",
  zig: "\ue6a9",
  sh: "\uf489",
  zsh: "\uf489",
  bash: "\uf489",
  fish: "\uf489",
  toml: "\ue615",
  yaml: "\ue615",
  yml: "\ue615",
  ini: "\ue615",
  css: "\ue749",
  scss: "\ue749",
  html: "\ue736",
  svg: "\uf1c5",
  png: "\uf1c5",
  jpg: "\uf1c5",
  jpeg: "\uf1c5",
  webp: "\uf1c5",
  gif: "\uf1c5",
  sql: "\ue706",
  sqlite: "\ue706",
  lock: "\uf023",
  txt: "\uf15c",
  log: "\uf15c",
};

/**
 * Returns a Nerd Font Devicon glyph for a file or directory when `nerdFontIcons` is enabled,
 * or a clean Unicode fallback otherwise.
 */
export function getFileIcon(
  filePath: string,
  nerdFontIcons: boolean,
  isDirectory = false,
): string {
  if (!nerdFontIcons) {
    return isDirectory ? "▸" : " ";
  }
  if (isDirectory || filePath.endsWith("/")) {
    return NERD_FONT_ICONS.folder;
  }
  const base = (filePath.split("/").pop() ?? filePath).toLowerCase();
  if (EXACT_FILE_ICONS[base]) return EXACT_FILE_ICONS[base]!;
  if (base.startsWith(".git")) return "\ue702";
  if (base.startsWith(".env")) return "\uf462";
  const dot = base.lastIndexOf(".");
  if (dot > 0 && dot < base.length - 1) {
    const ext = base.slice(dot + 1);
    if (EXT_FILE_ICONS[ext]) return EXT_FILE_ICONS[ext]!;
  }
  return NERD_FONT_ICONS.files;
}
