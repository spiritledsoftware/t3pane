---
name: t3pane
description: Terminal-native TUI client for T3 Code with native multiplexer panes, borderless typographic hierarchy, and terminal-inherited ANSI-16 color semantics.
colors:
  terminal-accent: "#346bf1"
  terminal-accent-fg: "#ffffff"
  terminal-sidebar: "#000000"
  terminal-bg: "#0a0a0a"
  terminal-surface: "#111111"
  terminal-surface-raised: "#141414"
  terminal-border: "#191919"
  terminal-row-active: "#1a1b1b"
  terminal-fg: "#f5f5f5"
  terminal-muted: "#818181"
  terminal-sidebar-muted: "#a3a3a3"
  status-success: "#4ade80"
  status-info: "#60a5fa"
  status-warning: "#fe9a00"
  status-error: "#fb414a"
  status-indigo: "#818cf8"
  status-guest: "#c084fc"
  diff-add-bg: "#132a1d"
  diff-add-fg: "#86efac"
  diff-remove-bg: "#2d1418"
  diff-remove-fg: "#fca5a5"
typography:
  title:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    fontSize: "1rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "0em"
  body:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "0em"
  label:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "0em"
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "0em"
rounded:
  none: "0px"
  overlay: "6px"
spacing:
  none: "0ch"
  xs: "1ch"
  sm: "2ch"
  sidebar-narrow: "24ch"
  sidebar-wide: "30ch"
  details-popover: "38ch"
components:
  surface-header:
    backgroundColor: "{colors.terminal-bg}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.title}"
    rounded: "{rounded.none}"
    padding: "0 1ch"
    height: "1lh"
  tab-strip:
    backgroundColor: "{colors.terminal-bg}"
    textColor: "{colors.terminal-muted}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "0"
  quiet-action:
    backgroundColor: "{colors.terminal-bg}"
    textColor: "{colors.terminal-muted}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "0"
  rail-block:
    backgroundColor: "{colors.terminal-surface}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "0 1ch"
  mode-badge-insert:
    backgroundColor: "{colors.status-success}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0 1ch"
    height: "1lh"
  mode-badge-normal:
    backgroundColor: "{colors.status-info}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0 1ch"
    height: "1lh"
  mode-badge-approve:
    backgroundColor: "{colors.status-warning}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0 1ch"
    height: "1lh"
  mode-badge-input:
    backgroundColor: "{colors.status-indigo}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0 1ch"
    height: "1lh"
  composer-dock:
    backgroundColor: "{colors.terminal-surface}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "0 1ch"
  which-key-bar:
    backgroundColor: "{colors.terminal-surface}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.body}"
    rounded: "{rounded.overlay}"
    padding: "0 1ch"
  telescope-picker:
    backgroundColor: "{colors.terminal-surface}"
    textColor: "{colors.terminal-fg}"
    typography: "{typography.body}"
    rounded: "{rounded.overlay}"
    padding: "0 1ch"
    height: "82%"
  toast-card:
    backgroundColor: "{colors.terminal-surface}"
    textColor: "{colors.status-info}"
    typography: "{typography.body}"
    rounded: "{rounded.overlay}"
    padding: "0 1ch"
---

# Design System: t3pane

## Overview

**Creative North Star: "The Quiet Cockpit"**

`t3pane` is built around disciplined, borderless terminal precision where typography, 1-cell left accent rails, and a unified 1-line modal statusline carry the entire spatial and operational hierarchy. Every pixel—here, every character cell—earns its keep: chrome recedes in native multiplexer splits and short panes so streaming agent transcripts, diffs, PRs, and files stay front and center.

Rather than imposing a fixed visual skin or mimicking a web app inside a terminal, `t3pane` respects the user's own terminal environment—inheriting the terminal's ANSI-16 color scheme and font natively, with optional upstream T3 Code theme palettes available as a truecolor fallback. We explicitly reject noisy `[Button]` pill chrome, nested ASCII box-drawing cages around ordinary content, decorative ASCII art, and Electron-in-a-terminal imitation.

**Key Characteristics:**
- Terminal-inherited ANSI-16 color semantics first, avoiding imposed hardcoded palettes while maintaining full upstream T3 Code theme sync when truecolor themes are chosen.
- Borderless typographic interior using 1-cell left accent rails (`┃`) and single-edge hairlines; full rounded borders (`╭╮╰╯`) appear strictly on floating overlays and interrupts.
- Surgical, keystroke-first interaction cues (`INSERT` / `NORMAL` / `APPROVE` / `INPUT` mode badges, non-blocking `which-key` leader popups, inline `key label` hints) with zero `[Bracket]` buttons.
- Mux-aware progressive chrome that automatically hides headers, footers, and secondary badges in compact or narrow panes so content never gets crushed.

## Colors

`t3pane`'s preferred color model delegates actual RGB values to the user's terminal emulator via **ANSI-16 indexed colors** (`RGBA.fromIndex(0..15)`, `defaultForeground()`, `defaultBackground()`, and `"transparent"` in `src/ui/theme/palette.ts`). Frontmatter hex tokens represent the default truecolor (`T3 Code` dark) fallback used when ANSI-16 mode is disabled or in static previews.

### Primary
- **Terminal Accent** (`#346bf1` truecolor fallback; ANSI-16 bright blue `12` in dark / blue `4` in light): Active surface headers, focused composer rails, leader keys, active tabs, model labels, worktree badges, and Markdown headings.
- **Terminal Accent Foreground** (`#ffffff` truecolor fallback; ANSI-16 black `0` in dark / bright white `15` in light): High-contrast foreground on solid accent fills and selections.

### Neutral
- **Terminal Sidebar** (`#000000` truecolor fallback; ANSI-16 `defaultBackground()` or `"transparent"`): Sidebar background canvas.
- **Terminal Background** (`#0a0a0a` truecolor fallback; ANSI-16 `defaultBackground()` or `"transparent"`): Primary workspace canvas, toolbar, chrome, and terminal emulator background.
- **Terminal Surface** (`#111111` truecolor fallback; ANSI-16 black `0` in dark / white `7` in light): Composer dock, code blocks, `surfaceRaised` / `surfaceOverlay` bodies, and selected sidebar rows.
- **Terminal Surface Raised** (`#141414` truecolor fallback; ANSI-16 black `0` in dark / white `7` in light): Elevated accent surfaces (`messageSurface`, `accentSurface`, `sidebarBorder`, and `toolbarControlHover` in `T3_CODE_DARK_THEME_COLORS`; note `surfaceRaised` itself shares `#111111` with `surface` in dark mode).
- **Terminal Border** (`#191919` truecolor fallback; ANSI-16 bright black `8`): Unfocused composer top/left hairlines, pane dividers, inactive key hints, and horizontal rules.
- **Terminal Row Active** (`#1a1b1b` truecolor fallback; ANSI-16 black `0` in dark / white `7` in light): Active thread row background in the sidebar.
- **Terminal Foreground** (`#f5f5f5` truecolor fallback; ANSI-16 `defaultForeground()`): Primary transcript prose, active labels, file contents, and toolbar titles.
- **Terminal Muted** (`#818181` truecolor fallback; ANSI-16 bright black `8`): Secondary metadata, subtitles, placeholders, key hint labels, timestamps, and collapsed work-log summaries.
- **Terminal Sidebar Muted** (`#a3a3a3` truecolor fallback; ANSI-16 bright black `8`): Collapsible shelf headers (`Pinned`, `Working`, `Snoozed`, `Settled`, plus thread groups and project folders) and secondary sidebar metadata.

### Semantic
- **Status Success** (`#4ade80` truecolor fallback; ANSI-16 bright green `10` / green `2`): `INSERT` mode badge, unread `done` (`✓`) indicators, and success toasts.
- **Status Info** (`#60a5fa` truecolor fallback; ANSI-16 bright cyan `14` / cyan `6`): `NORMAL` mode badge, `working` / `preparing` / `goal` spinners, `woke` indicator, links, and info toasts.
- **Status Warning** (`#fe9a00` truecolor fallback; ANSI-16 bright yellow `11` / yellow `3`): `APPROVE` mode badge, `approval` / `limited` badges (`!`), and warning toasts.
- **Status Error** (`#fb414a` truecolor fallback; ANSI-16 bright red `9` / red `1`): `failed` status (`✕`), error banners, and destructive confirmations.
- **Status Indigo** (`#818cf8` truecolor fallback; ANSI-16 bright magenta `13` / magenta `5`): `INPUT` mode badge, pending user input (`?`), and action-needed states.
- **Status Guest** (`#c084fc` truecolor fallback; ANSI-16 bright magenta `13` / magenta `5`): Guest link requests and keyword syntax highlights.
- **Diff Addition** (`#86efac` on `#132a1d` truecolor fallback; ANSI-16 bright green `10` / green `2` on raised surface): Added lines in unified and split diffs.
- **Diff Deletion** (`#fca5a5` on `#2d1418` truecolor fallback; ANSI-16 bright red `9` / red `1` on raised surface): Removed lines in unified and split diffs.

### Named Rules
**The Terminal Palette First Rule.** Always route every foreground, background, and syntax color through `ResolvedTuiTheme` roles so ANSI-16 mode (`RGBA.fromIndex(0..15)` + default fg/bg) and `transparentBackground: true` honor the user's terminal scheme cleanly without hardcoded RGB literals leaking into surfaces.
**The Symbol-Plus-Color Rule.** Pair every semantic status color with a distinct Unicode (or optional Nerd Font) glyph (`●`, `✓`, `○`, `✕`, `!`, `?`, `◷`) so states remain unmistakable across ANSI-16 themes and low-contrast palettes.

## Typography

**Display / Body / Label-Mono Fonts:** `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` (delegated at runtime to the user's terminal emulator font). Because terminals render on a uniform 1-cell grid (`1ch` width × `1lh` height), typographic hierarchy relies strictly on weight (`bold`), style (`italic`, `underline`, `strikethrough`), and contrast rather than font-size scaling.

### Hierarchy
- **Title** (`bold`, `1rem` / `1ch` grid, `1.2` line-height, `0em` tracking): Surface headers, `markup.heading.1` (bold + underline + accent), `markup.heading.2` (bold + accent), active tabs, and modal overlay titles.
- **Label** (`bold` / `600`, `1rem` / `1ch` grid, `1.2` line-height, `0em` tracking): Mode pills (` INSERT `, ` NORMAL `, ` APPROVE `, ` INPUT `), `which-key` leader keys, and `markup.heading.3` (bold primary text).
- **Body** (`regular` `400`, `1rem` / `1ch` grid, `1.2` line-height, `0em` tracking): Streaming Markdown prose, sidebar thread titles, composer input, and list items; secondary hints and timestamps use muted foreground at the same grid size.
- **Code** (`regular` `400`, `1rem` / `1ch` grid, `1.2` line-height, `0em` tracking): Inline code, tree-sitter highlighted code blocks, diffs, and server-backed PTY cells; comments render italic muted, keywords bold.

### Iconography
- Default glyph set uses standard Unicode (`UNICODE_ICONS` in `src/ui/theme/icons.ts`) so `nerdFontIcons: false` never renders missing-glyph Nerd Font tofu boxes (6 incumbent non-BMP emoji—`shield`, `attachment`, `comment`, `key`, `toolFileRead`, `toolReasoning`—remain as legacy exceptions; avoid adding new non-BMP glyphs to 1-cell column-aligned slots).
- Optional Nerd Font v3 mode (`nerdFontIcons: true`) restricts all glyphs strictly to BMP codepoints (`U+E000–U+F8FF`) for reliable 1-cell alignment.

## Layout

`t3pane` operates on an integer terminal cell grid with compact padding (`0ch` inline, `1ch` standard surface padding and rail indentation, `2ch` horizontal control gaps and wide-pane transcript margins).

- **Dual Workspace Topologies:**
  - **Native Split Mode (`rex`, `tern`, `tmux`, `zellij`, `herdr`, `herdr-app`):** Materializes `[Sidebar | Active Thread]` as separate native panes on launch; secondary surfaces (`Diffs`, `Files`, `PRs`, `Issues`, `Terminal`, `Preview`, `Usage`, `Workflows`, `Settings`, `Connections`, extra threads, subagents) open on demand in dedicated native panes without inner pane borders.
  - **Single-Pane Mode (`--single` / plain terminal):** 3-column horizontal shell `[Sidebar (24ch < 90 cols, 30ch >= 90 cols) | Main View (flexGrow: 1) | Right Split Panel (min(max(42ch, floor(width * 0.42)), floor(width * 0.50)))]`, with the Thread Info (`DetailsSurface`) opening on demand as a top-right floating popover (`38ch`, `zIndex: 75`) above the main thread view rather than a docked side rail. When a right split panel opens on narrow viewports, the Sidebar automatically shrinks (`24ch`) or hides so the center Surface preserves at least `28ch` (and `F6` focus cycling skips the auto-hidden Sidebar).
- **Responsive Horizontal Thresholds (columns):**
  - `< 58` cols: Statusline hides branch/worktree badge.
  - `< 60` cols: Transcript horizontal padding tightens from `2ch` to `1ch`.
  - `< 66` cols: Statusline hides reasoning effort badge.
  - `< 68` cols (pane width): Two-column secondary surfaces (`Diffs`, `Pull Requests`, `Issues`, `Scheduled Tasks`, `Workflows`) stack list above detail, `Files` degrades to a single-column list/preview toggle (`Tab`), and `Usage` stacks KPI cards vertically.
  - `< 70` cols: Statusline truncates model label from `22ch` to `14ch`; `KeyHintsBar` auto-hides in compact native split panes (and drops trailing hints at item boundaries in narrow panes via `fitKeyHints`).
  - `< 84` cols: Statusline hides permission/interaction-mode badge.
  - `< 90` cols: Sidebar narrows from `30ch` to `24ch`; Telescope fuzzy pickers collapse from 2-column list + live preview to 1-column list.
  - `>= 96` cols: Multi-environment badge appears in statusline when multiple servers are connected.
- **Responsive Vertical Thresholds (rows, compact chrome):**
  - `< 12` rows: Thread header collapses.
  - `< 14` rows: `SurfaceHeader` collapses (`hideInShortPane`).
  - `< 16` rows: Sidebar enters `shortPane` compact chrome.
  - `< 18` rows: `KeyHintsBar` collapses (`!alwaysShow`).
  - `< 20` rows: Thread header enters compact layout.

## Elevation & Depth

**No shadows.** Terminal character cells form a completely flat plane; `t3pane` uses zero drop shadows, blurs, or backdrop filters. Depth and focus are communicated through three restrained mechanisms:

1. **Tonal surface stepping:** Sidebar (`terminal-sidebar`) → main canvas (`terminal-bg`) → docked panels and overlays (`terminal-surface`) → raised messages and active rows (`terminal-surface-raised` / `terminal-row-active`). When `transparentBackground: true` is active, base layers become transparent and rely purely on rails and borders.
2. **Focus accent rails:** Active sidebar rows, `NORMAL`-mode selected transcript blocks, and the focused composer illuminate their 1-cell left rail (`┃`) in `terminal-accent`, dimming to `terminal-border` when unfocused.
3. **Strict floating z-index stack:** Only ephemeral interrupts rise above the pane plane, ordered strictly as `DetailsSurface` popover (`zIndex: 75`) → `OverlaySurface` (`zIndex: 80`) → `WhichKeyBar` (`zIndex: 85`) → `ToastStack` (`zIndex: 90`).

### Named Rules
**The Borderless Interior Rule.** Never wrap in-pane messages, sidebar rows, tabs, or inline actions in 4-sided boxes; use tonal stepping, whitespace, 1-cell left accent rails (`┃`), or single-edge hairlines inside panes, reserving 4-sided rounded borders (`borderStyle="rounded"`) exclusively for floating overlays and transient notifications.

## Shapes

- **Borderless interior (`0px` / no perimeter):** Assistant prose, headers, tab strips, quiet actions, and statusline sit directly on the cell grid with no surrounding box.
- **1-cell left accent rail (`border={["left"]}` / `┃`):** The primary structural marker for `RailBlock`, focused composer input, active/cursor sidebar rows, and `NORMAL`-mode transcript cursor selection.
- **Single-edge hairlines (`border={["top"]}`, `["bottom"]}`, `["right"]}`):** Separate docked regions without boxing them (composer top divider, single-pane sidebar right divider, Telescope search bottom divider, horizontal `Divider` `── label ──`).
- **Rounded box-drawing corners (`border={true} borderStyle="rounded"`, `╭╮╰╯`):** Used exclusively on floating/ephemeral layers—`DetailsSurface` popover (`zIndex: 75`), `OverlaySurface` modals/pickers (`82%` height in-pane or `100%` standalone float), `WhichKeyBar`, `ToastStack`, and inline composer trigger popovers.

## Components

Components feel **surgical, borderless, and keystroke-first**, trading decorative chrome for instant scannability and keyboard discoverability.

### SurfaceHeader
A razor-thin 1-row pane header that identifies the surface and steps aside in tight panes.
- **Shape & Padding:** Borderless, `height: 1`, `padding: 0 1ch`, `justifyContent: space-between`.
- **Color Roles:** Background `terminal-bg` (or `toolbar` when non-compact); bold title in `terminal-accent` when `active`, else `toolbarForeground`; subtitle in `terminal-muted`.
- **States:** Auto-hides when `hideInShortPane` + `compactChrome` + terminal height `< 14` rows.

### TabStrip
A quiet typographic tab bar with zero `[Bracket]` wrappers.
- **Shape & Padding:** Horizontal row (`gap: 2ch`, or `gap: 1ch` when `compact={true}` on narrow panes), borderless, clickable per item.
- **Color Roles:** Active tab renders bold in `terminal-accent` with accented `keyHint:`; inactive tabs render regular weight in `terminal-muted` with `terminal-border` key hints.
- **States:** Default, active (bold + accent), mouse click or single-key `keyHint` activation.

### QuietAction
An inline clickable command cue that pairs a keystroke hint with a plain label.
- **Shape & Padding:** Horizontal row (`gap: 0`), borderless, no background pill.
- **Color Roles:** Optional `keyHint` in `terminal-accent` followed by space and `label` in `terminal-muted` (or semantic override), optionally bold.
- **States:** Default and press (`onMouseDown` / keyboard shortcut).

### RailBlock
The signature in-pane content container replacing nested rounded boxes.
- **Shape & Padding:** Full width column with 1-cell left border (`border={["left"]}`), default `padding: 0 1ch`, zero top/right/bottom borders.
- **Color Roles:** Left rail defaults to `terminal-border` and shifts to `terminal-accent` or semantic tone (`warning`, `error`, `success`) on focus/state; optional subtle background (`terminal-surface` / `terminal-surface-raised`).
- **States:** Idle (`terminal-border` rail), focused/selected (`terminal-accent` rail), alert (`warning`/`error` rail).

### StatusPill
A compact semantic indicator pairing a single-cell icon with an optional short label.
- **Shape & Padding:** Inline borderless text (`compact` shows glyph only; full shows `icon label`).
- **Color Roles:** Colored by `toneColor(theme, badge.tone)` across `info` (`●`/Braille spinner), `success` (`✓`), `warning` (`!`), `error` (`✕`), `indigo` (`?`), `guest` (`◉`), and `muted` (`○`/`◷`).
- **States:** Idle static glyph; active running state animates 90ms Braille spinner frames (`⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏`) with 0 CPU overhead when idle.

### PowerlineStatusline
A unified 1-row Neovim/powerline footer anchoring modal state and session metadata.
- **Shape & Padding:** `height: 1`, full width, borderless, `terminal-bg` (compact) or `chrome` background.
- **Color Roles:** Solid mode badge on the far left—` INSERT ` on `status-success`, ` NORMAL ` on `status-info`, ` APPROVE ` on `status-warning`, ` INPUT ` on `status-indigo`—followed by progressive `gap: 1ch` metadata (worktree/branch, multi-env, model in `terminal-accent`, effort, permission, live elapsed timer).
- **States:** Mode transitions (`INSERT` ↔ `NORMAL` ↔ `APPROVE` ↔ `INPUT`), responsive column hiding (`< 58`, `< 66`, `< 70`, `< 84`, `< 96` cols), clickable badges triggering pickers.

### ComposerDock
An auto-growing (1–8 line) prompt editor anchored cleanly beneath the transcript.
- **Shape & Padding:** Top hairline (`border={["top"]}`) + inner left rail (`border={["left"]}`), `padding: 0 1ch`, dynamic height `1–8` rows.
- **Color Roles:** `terminal-surface` background, `terminal-fg` text, `terminal-muted` placeholder; top and left edges switch from `terminal-border` to `terminal-accent` when both pane and composer are focused.
- **States:** Unfocused (`NORMAL` mode, muted border), focused (`INSERT` mode, accent border), running/steering (placeholder updates to queue/steer guidance).

### WhichKeyBar
A non-blocking bottom floating leader-key cheat-sheet triggered by `Space` or `g`.
- **Shape & Padding:** Absolute bottom bar (`bottom: 1`, `right: 2` clear of the Thread scrollbar, and `left: sidebarWidth + 1` in `SinglePaneShell` or `left: 1` standalone, `zIndex: 85`), rounded full border (`borderStyle="rounded"`), `padding: 0 1ch`, wrapped `columnGap: 2` key/label grid.
- **Color Roles:** `terminal-accent` rounded border and bold keys on `terminal-surface` (`surfaceOverlay`); descriptions and `Esc cancel · ? keymap` in `terminal-muted`.
- **States:** Hidden when idle; appears instantaneously on leader prefix and dismisses on completion or `Esc`.

### TelescopePicker
A centered floating fuzzy finder with live side-by-side preview for threads, files, grep, PRs, and models.
- **Shape & Padding:** Floating rounded border (`zIndex: 80`, `height: 82%` in-pane or `100%` in native float), search input with bottom hairline (`border={["bottom"]}`), and left-bordered preview column (`border={["left"]}`) at `>= 90` cols.
- **Color Roles:** `terminal-surface` (`surfaceOverlay`) canvas, `terminal-accent` active selection/match emphasis, `terminal-muted` secondary paths and footer hints.
- **States:** 2-column split (`>= 90` cols) vs 1-column fallback (`< 90` cols); live filter input and keyboard cursor selection.

### ToastStack
Transient bottom-right status notifications layered above all other surfaces.
- **Shape & Padding:** Absolute bottom-right stack (`right: 1, bottom: 2`, `zIndex: 90`), rounded full border (`borderStyle="rounded"`), `padding: 0 1ch`.
- **Color Roles:** `terminal-surface` (`surfaceOverlay`) fill with border and leading icon colored by level (`status-info`, `status-success`, `status-warning`, `status-error`) and message text in `terminal-fg`.
- **States:** Ephemeral mount/unmount per toast queue item.

## Do's and Don'ts

### Do:
- **Do** resolve all colors through `ResolvedTuiTheme` semantic and theme roles so ANSI-16 terminal palette inheritance (`ansiColors: true`) and transparent backgrounds (`transparentBackground: true`) work seamlessly across every surface.
- **Do** use `RailBlock` (`border={["left"]}` / `┃`) and single-edge hairlines (`border={["top"|"bottom"|"right"]}`) for in-pane grouping and focus signaling.
- **Do** reserve full 4-sided rounded borders (`border={true} borderStyle="rounded"`) strictly for floating overlays (`DetailsSurface` popover `zIndex: 75`, `OverlaySurface` `zIndex: 80`), `WhichKeyBar` (`zIndex: 85`), `ToastStack` (`zIndex: 90`), and inline trigger popovers.
- **Do** pair every status color with an explicit icon from `src/ui/theme/icons.ts` (defaulting to plain Unicode with optional BMP-only Nerd Font v3 glyphs).
- **Do** honor the responsive breakpoints (`58`, `60`, `66`, `70`, `84`, `90`, `96` cols; `12`, `14`, `16`, `18`, `20` rows) so narrow and compact mux panes collapse chrome gracefully.
- **Do** keep animations zero-cost when idle (`useSpinnerFrame` 90ms and `useElapsedClock` 1000ms timers run only while `active()` is true).

### Don't:
- **Don't** hardcode raw hex color literals inside surface components where a `ResolvedTuiTheme` role exists, or impose a fixed color scheme that breaks ANSI-16 terminal inheritance.
- **Don't** render `[Button]` bracket pills or nested rectangular ASCII boxes around messages, sidebar rows, tabs, or inline actions.
- **Don't** add drop shadows, decorative ASCII banners, or mouse-only interactions without a keyboard shortcut or leader chord.
- **Don't** introduce new non-BMP emoji or wide Nerd Font codepoints (`> U+FFFF`) in 1-cell icon slots where terminal width drift breaks column alignment.
- **Don't** rely on color alone to convey thread status, mode, or diff additions/deletions.
