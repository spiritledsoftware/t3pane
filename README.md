# t3tui

Full-parity terminal UI for [T3 Code](https://github.com/pingdotgg/t3code) built with **Bun**, **Effect-TS**, and **OpenTUI (`@opentui/solid`)**.

`t3tui` connects directly to your existing T3 Code server (local `~/.t3` daemon, remote hosts, and linked peer environments) by reusing upstream `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` directly via git submodule—with zero reimplemented RPC framing or state projection logic. It runs either as a **single-pane TUI** (`--single` or plain terminal) or with **`neopane`-style native multiplexer panes** across **Rex**, **herdr**, **herdr-app**, **tmux**, and **zellij**.

---

## Features

- **Native Split & Floating Panes:** Inside supported multiplexers, launching `t3tui` immediately materializes `[Sidebar | Active Thread]` as real native panes. Secondary views (`Diffs`, `Files`, `Pull Requests`, `Issues`, `Usage`, `Workflows`, `Scheduled Tasks`, `Connections`, `Settings`, `Preview`, extra threads, and delegated subagents) open on demand as real split panes or floating layers.
- **Single-Pane Fallback:** Run `t3tui --single` (or launch in any plain terminal) for a full 3-column `[Sidebar | Main View | Right Panel / Details Rail]` workspace with in-pane modal overlays.
- **Single Daemon, Multi-Renderer Topology:** One warm background daemon holds the single `@t3tools/client-runtime` `AtomRegistry` and mounts one isolated `@opentui/solid` `CliRenderer` per active surface. Each native pane runs a thin `t3tui attach --surface <id>` raw TTY socket client (~70ms cold start, zero `effect`/`opentui` imports on the attach hot path).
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
- Optional multiplexer for native pane mode: `rex`, `herdr`, `herdr-app`, `tmux`, or `zellij`

---

## Installation & Quickstart

```bash
git clone --recurse-submodules <repo-url> t3tui
cd t3tui
bun install

# Optional: link `t3tui` onto your PATH
bun link
```

Launch `t3tui`:

```bash
# Auto-detects Rex / herdr / tmux / zellij and materializes [Sidebar | Active Thread]
t3tui

# Force single-pane mode in any terminal
t3tui --single

# Connect to a specific server or pair with a one-time token
t3tui --url http://127.0.0.1:3773
t3tui --url https://my-box.ts.net:3773 --pair <pairing-token>
```

Without `bun link`, run directly with `bun src/cli.ts ...`.

---

## Multiplexer Support Matrix

| Multiplexer | Auto-Detect | Native Splits | Native Floats | Native Worktree Shell | Focus by ID / Direction |
| --- | --- | --- | --- | --- | --- |
| **Rex** | `REX_BLOCK` / `REX_SESSION` | Yes (`rex split`) | Yes (`session.new_layer`) | Yes | Yes / Yes |
| **tmux** | `TMUX` | Yes (`split-window`) | `tmux >= 3.7` (`display-popup`) | Yes | Yes / Yes |
| **zellij** | `ZELLIJ` | Yes (`new-pane`) | Yes (`--floating`) | Yes | Direction only |
| **herdr** | `HERDR_*` | Yes (`herdr split`) | In-pane modal fallback | Yes | Yes / Yes |
| **herdr-app** | `HERDR_APP_*` | Yes | In-pane modal fallback | Yes | Yes / Yes |
| **Plain / `--single`** | Fallback | Single-pane layout | In-pane modal | Server PTY (`TerminalSurface`) | In-pane (`F6`) |

Override detection with `--mux <auto|rex|herdr|herdr-app|tmux|zellij|none>`.

---

## CLI Subcommands & Session Lifecycle

```bash
t3tui [options]                     # Launch (or reattach to warm daemon for --session)
t3tui --single [options]            # Single-pane mode
t3tui attach --surface <id>         # Attach raw TTY client to a daemon surface
t3tui open <surface> [--float]      # Open or focus a surface in the active session
t3tui status [--session <name>]     # Print daemon status, mux capabilities, & surfaces JSON
t3tui detach [--session <name>]     # Detach panes while keeping daemon & runtime warm
t3tui quit [--session <name>]       # Close all session panes and shut down daemon
```

- **Quitting (`Ctrl+Q` / `t3tui quit`):** Closes every pane opened for the session and stops the daemon cleanly.
- **Detaching (`Ctrl+Shift+Q` / `t3tui detach`):** Detaches panes while keeping the daemon warm in the background so the next `t3tui` invocation reattaches immediately with zero reconnect delay.
- **Secondary panes:** Closing any secondary split or floating pane detaches only that surface.

---

## Keybindings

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
| `Ctrl+Shift+Q` / `Ctrl+Q` | Detach Session / Quit `t3tui` |

### User Configuration

- **TUI Settings:** `~/.t3/userdata/tui-settings.json` (live-reloaded on edit; supports `{ "nerdFontIcons": true }` to enable Nerd Font v3 icons & file Devicons across all surfaces, also toggleable via **Settings → Appearance & Themes** or Command Palette)
- **UI Preferences & Theme:** `~/.config/t3tui/preferences.json`
- **Custom Keybindings:** `~/.config/t3tui/keybindings.json` (array of `{ "key": "alt+k", "command": "commandPalette.toggle" }` overrides)
- **Runtime Cache & DPoP Key:** `~/.local/state/t3tui/`

---

## Authentication & Discovery

1. **Local Auto-Discovery:** `t3tui` automatically inspects `~/.t3/userdata/server-runtime.json` (or `$T3_HOME`) to discover your running local T3 Code server and issues/caches a local session token via `t3 auth session issue --json`.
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
bun test tests/theme.test.ts
bun test tests/keybindings.test.ts
bun test tests/tui-settings.test.ts
bun test tests/multi-env.test.ts
bun test tests/terminal-vt.test.ts
bun test tests/pr-diff-parser.test.ts
bun test tests/daemon.test.ts
```
