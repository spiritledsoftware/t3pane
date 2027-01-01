<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.png">
    <img alt="t3pane" src="assets/logo.png" width="480">
  </picture>
</h1>

<p align="center">
  Full-parity, TUI-native terminal UI for <a href="https://github.com/pingdotgg/t3code">T3 Code</a> built with <strong>Bun</strong>, <strong>Effect-TS</strong>, and <strong>OpenTUI (<code>@opentui/solid</code>)</strong>.
</p>

> **Note:** `t3pane` is an independent, MIT-licensed community client for T3 Code. It is not officially affiliated with T3 Tools Inc.

`t3pane` connects directly to your existing T3 Code server (local `~/.t3` daemon, remote hosts, and linked peer environments) by reusing upstream `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` directly—with zero reimplemented RPC framing or state projection logic. It runs either as a **single-pane TUI** (`--single` or plain terminal) or with **`neopane`-style native multiplexer panes** across **Rex**, **Tern**, **herdr**, **herdr-app**, **tmux**, and **zellij**.

---

## Features

- **Native Split & Floating Panes:** Inside supported multiplexers, launching `t3pane` immediately materializes `[Sidebar | Active Thread]` as real native panes. Secondary views (`Diffs`, `Files`, `Pull Requests`, `Issues`, `Usage`, `Workflows`, `Scheduled Tasks`, `Connections`, `Settings`, `Preview`, extra threads, and delegated subagents) open on demand as real split panes or floating layers.
- **Single-Pane Fallback:** Run `t3pane --single` (or launch in any plain terminal) for a full 3-column `[Sidebar | Main View | Right Panel / Details Rail]` workspace with in-pane modal overlays.
- **Single Daemon, Multi-Renderer Topology:** One warm background daemon holds the single `@t3tools/client-runtime` `AtomRegistry` and mounts one isolated `@opentui/solid` `CliRenderer` per active surface. Each native pane runs a thin `t3pane attach --surface <id>` raw TTY socket client (~70ms cold start, zero `effect`/`opentui` imports on the attach hot path).
- **TUI-Native Aesthetics & Statusline:** Borderless typographic hierarchy with 1-cell left accent rails (`┃`) and hairline dividers (full borders reserved for floating overlays), zero `[Button]` pill chrome, mux-aware compact pane chrome, dynamic auto-growing composer (1–8 lines), compact 1-line tool-call timeline with animated Braille spinners (`⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏`) & elapsed timers, unified 1-line Neovim/powerline statusline (`INSERT` / `NORMAL` / `APPROVE`), optional transparent terminal background, ANSI-16 terminal palette mode, and Nerd Font v3 + Devicons support.
- **Keyboard-First Modal & Leader-Key Ergonomics:** First-class `NORMAL` vs `INSERT` modes with a transcript block cursor (`j`/`k`, `Ctrl+d`/`Ctrl+u`, `gg`/`G`, `[[`/`]]`, `[t`/`]t`, `Enter`/`za`, `zM`/`zR`, `Ctrl+O`, `y`, `r`, `u`, `gf`/`o`), non-blocking Neovim-style `which-key` leader bar (`Space` & `g` chords + `?` full keymap cheat-sheet), and `yazi`/`lazygit`-style single-key sidebar triage (`/`, `j`/`k`, `Enter`, `x`, `p`, `n`, `s`, `a`, `f`, `1`–`9`).
- **Terminal-Native Superpowers:**
  - **`$EDITOR` Integration:** `Ctrl+G` in the composer opens your draft in `$VISUAL`/`$EDITOR` (sibling mux pane with live sync on save in split mode, or clean TTY suspend/resume in `--single`), and `e` / `gf` opens files at exact `file:line` from Files, Diffs, PR Diff, and Thread blocks.
  - **Telescope-Style 2-Column Pickers:** Fuzzy list + live right-hand preview (`>= 90` cols; auto 1-col fallback when narrow) for Thread Switcher (`Space t`), File Picker (`Ctrl+P` / `Space f`), Project Content Search (`Space /`), Pull Request Picker (`Space r`), and Model Picker (`Space m`).
  - **Native Terminal Protocols:** OSC 7501 Program Status Protocol (`working`, `blocked` with `permission`/`question`/`auth`, `done`, `error`, and `idle` for native progress and status indicators in Rex, herdr, and other OSC 7501-compatible terminals), OSC 52 clipboard over the active attach TTY (works across SSH & remote multiplexers), OSC 8 clickable hyperlinks (`Cmd+click` on PRs/issues/URLs/files), dynamic OSC 2 pane titles (`⠋ Fix auth — t3pane`, `? Approval needed — Fix auth · t3pane`), and OSC 9 / OSC 777 approval & completion notifications.
- **Full Stock T3 Code Workspace Parity:**
  - **Sidebar:** Live multi-environment aggregation across all connected servers (with per-env filter `e` & badges), Inbox shelves (`Working` / `Snoozed` / `Settled`) + project-folder ("Boring Sidebar") toggle, thread groups, pinning, snoozing, settling, inline rename, quick-jump (`1`–`9`), search, and linked PR badges.
  - **Thread View & Composer:** Live streaming Markdown, collapsible reasoning & work-log groups, tool calls, subagent trees with **Open in Split Pane**, checkpoints with revert/undo, proposed plans, inline `@`-mentions & `/` slash commands, active-provider-first model/effort/permission/worktree/base-branch controls, prompt stash, queued message steer/cancel, and interactive approval / `ask_question` / masked secret-request cards.
  - **Diffs, Git Worktrees, & Files:** Branch / uncommitted / turn-checkpoint unified & split syntax-highlighted diffs, git stage/unstage/commit/push/pull, built-in **Git Worktree & Branch Manager** (`b` drawer: list worktrees, create branch, create worktree, safely remove worktree), workspace file browser, content search, and syntax-highlighted file preview.
  - **Pull Requests & Issues:** List/filter PRs & Linear/Jira/GitHub issues, inspect CI checks, review threads (inline reply & resolve/reopen), **line-addressable inline review drafts & full Submit Review** (`approve` / `request-changes` / `comment`), PR lifecycle actions (`merge`, `ready`/`draft`, `sync`, `auto-merge`, `close`/`reopen`), stack badges, **AI Review Guides**, link PR to thread, and launch threads from issues.
  - **Terminal & Preview:** Spawns a native shell pane in the thread's worktree on local split sessions, or renders a **full VT100/xterm-256color/truecolor server-backed PTY** (`@xterm/headless` cell grid with live colors, block cursor, scrollback, multi-tab support, and direct key forwarding) in `--single` / remote environments; previews active browser sessions and renders viewed screenshots inline (Kitty graphics with halfblock fallback).
  - **App-Wide Views:** Command Palette (`Ctrl+K`), Usage & Quotas (`Cost` / `Tokens` / `Limits` with live quota meters), Workflows, Scheduled Tasks, Connections / Remote Pairing / Peer Links / Client Access, and full keyboard-driven **server-persisted Settings** (syncing General/Chat/Threads/Diffs/Worktrees/MCP servers/Projects & Scripts to the T3 server, stock + server themes with live color swatches, and interactive keybinding rebinding).

---

## Requirements

- [Bun](https://bun.sh) `>= 1.5`
- A running T3 Code server (local `~/.t3` desktop/CLI server or a remote T3 Code server URL)
- Optional multiplexer for native pane mode: `rex`, `tern`, `herdr`, `herdr-app`, `tmux`, or `zellij`

---

## Installation & Quickstart

### Homebrew (macOS & Linux)

```bash
brew install spiritledsoftware/tap/t3pane
```

### Quick Install Script (macOS & Linux standalone binary)

```bash
curl -fsSL https://raw.githubusercontent.com/spiritledsoftware/t3pane/main/install.sh | sh
```

### Bun / npm

```bash
bunx t3pane
# or install globally:
bun add -g t3pane
```

### From Source

```bash
git clone --recurse-submodules https://github.com/spiritledsoftware/t3pane.git
cd t3pane
bun install
bun link
```

Launch `t3pane`:

```bash
# Auto-detects Rex / Tern / herdr / tmux / zellij and materializes [Sidebar | Active Thread]
t3pane

# Force single-pane mode in any terminal
t3pane --single

# Connect to a specific server or pair with a one-time token
t3pane --url http://127.0.0.1:3773
t3pane --url https://my-box.ts.net:3773 --pair <pairing-token>
```

Without `bun link`, run directly with `bun src/cli.ts ...`.

---

## Multiplexer Support Matrix

| Multiplexer | Auto-Detect | Native Splits | Native Floats | Native Worktree Shell | Focus by ID / Direction |
| --- | --- | --- | --- | --- | --- |
| **Rex** | `REX_BLOCK` / `REX_SESSION` | Yes (`rex split`) | Yes (`session.new_layer`) | Yes | Yes / Yes |
| **Tern** | `TERN_PANE` + `TERN_PANE_SOCKET` | Yes (daemon IPC) | In-pane modal fallback | Yes (Tern login shell) | Yes / Yes |
| **tmux** | `TMUX` | Yes (`split-window`) | `tmux >= 3.7` (`new-pane`) | Yes | Yes / Yes |
| **zellij** | `ZELLIJ` + `ZELLIJ_PANE_ID` | Yes (`new-pane`) | Yes (`--floating`) | Yes | Yes / Yes |
| **herdr** | `HERDR_*` | Yes (daemon JSON-RPC) | In-pane modal fallback | Yes | Yes / Yes |
| **herdr-app** | `HC_TERMINAL_ID` + `HC_TERMINAL_SOCKET` | Yes | In-pane modal fallback | Yes | Yes / Yes |
| **Plain / `--single`** | Fallback | Single-pane layout | In-pane modal | Server PTY (`TerminalSurface`) | In-pane (`F6`) |

Override detection with `--mux <auto|rex|tern|herdr|herdr-app|tmux|zellij|none>`.

> **Tern keybinding note:** Tern intercepts `Cmd+K` / `Cmd+P` (and `Cmd+B` with vertical tabs) on macOS and `Ctrl+Shift+Q` on Linux/Windows by default; use `Ctrl+K` / `Ctrl+P` / `Ctrl+B` / `<leader>` (or `t3pane detach` on Linux/Windows), or scope custom rules with the `mux.tern` **Context Key**.

---

## CLI Subcommands & Session Lifecycle

```bash
t3pane [options]                     # Launch (or reattach to warm daemon for --session)
t3pane --single [options]            # Single-pane mode
t3pane attach --surface <id>         # Attach raw TTY client to a daemon surface
t3pane open <surface> [--float]      # Open or focus a surface in the active session
t3pane status [--session <name>]     # Print daemon status, mux capabilities, & surfaces JSON
t3pane detach [--session <name>]     # Detach panes while keeping daemon & runtime warm
t3pane quit [--session <name>]       # Close all session panes and shut down daemon
```

- **Quitting (`Ctrl+Q` / `t3pane quit`):** Closes every pane opened for the session and stops the daemon cleanly.
- **Detaching (`Ctrl+Shift+Q` / `t3pane detach`):** Detaches panes while keeping the daemon warm in the background so the next `t3pane` invocation reattaches immediately with zero reconnect delay.
- **Secondary panes:** Closing any secondary split or floating pane detaches only that surface.

---

## Keybindings & Leader Chords

### Modal Thread Controls (`NORMAL` / `INSERT`)

| Key | Action |
| --- | --- |
| `Esc` | Switch `INSERT` → `NORMAL` (or stop active run in `NORMAL`) |
| `i` / `a` | Return to `INSERT` mode (focus composer) |
| `j` / `k` · `Ctrl+d` / `Ctrl+u` | Step transcript blocks / half-page scroll |
| `gg` / `G` | Jump to top / bottom of transcript |
| `[[` / `]]` · `[t` / `]t` | Jump previous/next turn · previous/next tool work-group |
| `Enter` / `za` | Expand/collapse focused work-group or plan (or open subagent split) |
| `zM` / `zR` · `Ctrl+O` | Fold all / unfold all / toggle all work logs |
| `y` / `r` / `u` | Yank code block or message · quote & reply · revert checkpoint |
| `gf` / `o` | Open referenced `file:line` in `$EDITOR` |
| `Ctrl+G` | Edit composer draft in `$VISUAL` / `$EDITOR` |

### Which-Key Leader Chords (`Space`, `g`, `?`)

Press `Space` or `g` when not typing in an input to open the non-blocking bottom `which-key` popup (`Esc` cancels, `?` opens the full keymap cheat-sheet):

| `g` Go-To Surface | Action | `Space` Leader | Action |
| --- | --- | --- | --- |
| `g d` | Diffs | `Space m` | Model Picker (Telescope) |
| `g f` | Files (or `gf` file ref) | `Space e` | Reasoning Effort |
| `g p` | Pull Requests | `Space x` | Toggle Local / Worktree |
| `g i` | Issues | `Space b` | Pick Branch |
| `g t` | Terminal | `Space p` | Command Palette |
| `g u` | Usage & Quotas | `Space n` | New Thread |
| `g w` | Workflows | `Space z` | Toggle Zen / Compact Chrome |
| `g c` | Connections | `Space t` | Thread Switcher (Telescope) |
| `g s` | Settings | `Space f` / `Space /` | File Picker / Grep (Telescope) |
| `g m` | Preview & Media | `Space r` / `Space ?` | PR Picker / Keymap Cheat-Sheet |

### Sidebar Single-Key Triage

`/` live filter (`Enter` opens top match, `Esc` clears) · `j`/`k` navigate · `Enter` open & focus thread · `1`–`9` quick-jump · `x` settle & advance · `p` pin · `s` snooze 1h · `a` archive · `f` cycle All / Inbox / Active · `n` new thread · `b` toggle shelves/dirs.

### Global `Ctrl` / `Alt` Shortcuts

Mirrors stock T3 Code with terminal-safe `Ctrl`/`Alt` chords (plus Kitty keyboard `Super` support where available):

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Command Palette (prefix `>` for actions only) |
| `Ctrl+P` | Go to File |
| `Alt+Shift+F` | Search Project Contents |
| `Ctrl+B` | Toggle / Focus Sidebar |
| `F6` / `Shift+F6` | Focus Next / Previous Pane |
| `Alt+[` / `Alt+]` | Navigate History Back / Forward |
| `Ctrl+N` / `Alt+N` | New Thread |
| `Alt+Up` / `Alt+Down` | Previous / Next Thread |
| `Alt+S` / `Alt+P` | Settle / Pin Active Thread |
| `Alt+M` / `Alt+E` | Switch Model / Reasoning Effort |
| `Alt+A` | Cycle Permission Mode (`full-access` / `auto` / `auto-accept-edits` / `approval-required`) |
| `Alt+X` / `Alt+G` | Toggle Local / Worktree · Pick Base Branch |
| `Ctrl+S` | Stash / Restore Composer Prompt |
| `Alt+Z` | Undo / Revert Checkpoint |
| `Ctrl+F` | Find in Thread |
| `Alt+D` / `Alt+F` | Toggle Diffs / Files Pane |
| `Ctrl+J` / `Alt+T` | Open Terminal (native worktree shell or server PTY) |
| `Alt+I` / `Alt+V` | Toggle Thread Details Rail / Preview & Media |
| `Alt+W` | Close Active Secondary Pane |
| `Alt+Shift+T` | Reopen Closed View |
| `Alt+Shift+P` / `Alt+Shift+I` | Open Pull Requests / Issues |
| `Alt+Shift+W` / `Ctrl+U` | Open Workflows / Usage & Quotas |
| `Alt+Shift+C` / `Alt+,` | Open Connections & Peer Links / Settings |
| `Alt+Shift+A` | Cycle Dark / Light Appearance |
| `Ctrl+Shift+Q` / `Ctrl+Q` | Detach Session / Quit `t3pane` |

### User Configuration

- **TUI Settings:** `~/.t3/userdata/tui-settings.json` (auto-initialized on first launch, live-reloaded on edit, and toggleable in **Settings → Appearance & Themes** or Command Palette):
  ```json
  {
    "nerdFontIcons": false,
    "transparentBackground": false,
    "compactChrome": "auto",
    "ansiColors": false,
    "leaderKey": "space"
  }
  ```
- **UI Preferences & Theme:** `~/.config/t3pane/preferences.json`
- **Custom Keybindings:** `~/.t3/userdata/tui-keybindings.json` (JSONC array of `{ "key": "alt+k", "command": "commandPalette.toggle" }` overrides; `"command": null` unbinds; legacy `~/.config/t3pane/keybindings.json` is migrated automatically)
- **Runtime Cache & DPoP Key:** `~/.local/state/t3pane/`

---

## Authentication & Discovery

1. **Local Auto-Discovery:** `t3pane` automatically inspects `~/.t3/userdata/server-runtime.json` (or `$T3_HOME`) to discover your running local T3 Code server and issues/caches a local session token via `t3 auth session issue --json`.
2. **Remote Servers & Peer Links:** Open **Connections & Peer Links** (`Alt+Shift+C`) to pair remote T3 Code servers (`URL` + one-time pairing code), manage linked peer environments, generate one-time pairing codes, or revoke client sessions.

---

## Development & Verification

Architecture decisions and the full parity specification live in:
- [docs/adr/0001-runtime-and-renderer-topology.md](docs/adr/0001-runtime-and-renderer-topology.md)
- [docs/parity-spec.md](docs/parity-spec.md)

Targeted checks:

```bash
bun run typecheck
bunx oxlint src tests
bun test tests/protocol.test.ts
bun test tests/mux.test.ts
bun test tests/storage.test.ts
bun test tests/tui-visuals.test.ts
bun test tests/keybindings.test.ts
bun test tests/tui-settings.test.ts
bun test tests/tui-native.test.ts
bun test tests/project-scope.test.ts
bun test tests/terminal-vt.test.ts
bun test tests/pr-diff-parser.test.ts
bun test tests/daemon.test.ts
```
