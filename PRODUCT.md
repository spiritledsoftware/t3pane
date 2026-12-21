# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary users are terminal-native software developers already using T3 Code—both locally inside a terminal multiplexer (`rex`, `tern`, `tmux`, `zellij`, `herdr`, `herdr-app`) and over remote SSH sessions or plain terminals. They orchestrate multiple coding agents across projects, worktrees, and linked environments while staying entirely inside their terminal workflow (triage, thread interaction, diff/PR/issue review, `$EDITOR`, and shell execution).

## Product Purpose

`t3pane` delivers full stock T3 Code workspace parity as a terminal-native client so developers never need to switch to the Electron or web desktop app to manage agents, review code, or handle approvals. Success means every core T3 Code workflow—multi-environment thread orchestration, sidebar triage, streaming transcripts, interactive approvals/questions/secrets, diffs/git worktrees/files, PRs/issues, terminal access, usage/quotas, workflows, scheduled tasks, connections, and server-synced settings—works reliably and responsively from the keyboard inside a terminal.

## Positioning

Unlike lightweight wrappers or partial CLI clients that reimplement wire protocols or drop secondary workflows, `t3pane` directly reuses upstream `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` inside a single warm Bun daemon that drives isolated per-surface renderers. This enables zero duplicated RPC/state-projection logic, instant cross-pane reactive updates, and native multiplexer split and floating panes (with automatic single-pane fallback in plain terminals and SSH sessions).

## Operating Context

- **Runtime environment:** macOS and Linux terminals (local and remote SSH), running on Bun (`>= 1.5`) with Effect-TS and OpenTUI (`@opentui/core`, `@opentui/solid`). Recorded under `web` for Impeccable's non-mobile schema; actual delivery surface is a terminal UI (TUI), not a browser or mobile app.
- **Multiplexer integration:** Auto-detects `rex`, `tern`, `tmux`, `zellij`, `herdr`, and `herdr-app` to materialize real native split panes (with native floating layers on `rex`, `zellij`, and `tmux >= 3.7`, and in-pane modal overlays on `tern`, `herdr`, `herdr-app`, and `tmux < 3.7`), falling back gracefully to `--single` mode in plain terminals or when explicitly requested.
- **External tools & server topology:** Connects to an existing T3 Code server (local auto-discovery via `~/.t3/userdata/server-runtime.json` and `t3 auth session issue`, or paired remote/linked peer servers), opens drafts and `file:line` targets in `$VISUAL`/`$EDITOR`, and spawns local worktree shells or server-backed PTYs.
- **Configuration paths:** `~/.t3/userdata/tui-settings.json` (TUI settings), `~/.t3/userdata/tui-keybindings.json` (custom keybindings), `~/.config/t3pane/preferences.json` (UI preferences), and `~/.local/state/t3pane/` (runtime cache & DPoP key).

## Capabilities and Constraints

- **Strict upstream reuse:** Consume `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` from the `vendor/t3code` submodule via workspace configuration; never fork or modify `vendor/t3code`, and never reimplement T3 RPC framing or state projection.
- **Single daemon, multi-renderer topology:** One daemon process owns the single `AtomRegistry` and mounts isolated `@opentui/solid` `CliRenderer` instances per active surface; each native pane runs a thin `t3pane attach --surface <id>` raw TTY socket client with a fast (~60–70ms) cold-start hot path free of heavy preload imports (see `docs/adr/0001-runtime-and-renderer-topology.md`).
- **Full workspace parity:** Maintain parity across Sidebar, Thread & Composer, Floating Thread Info, Diffs & Git Worktrees, Files, Pull Requests, Issues, Terminal, Preview & Media, Command Palette, Workflows, Usage & Quotas, Scheduled Tasks, Connections/Peer Links/Handoff, and server-persisted Settings (tracked in `docs/parity-spec.md`).
- **Keyboard-first dual bindings:** Preserve modal (`NORMAL`/`INSERT`) and leader-key (`Space`, `g`, `?`) ergonomics alongside global shortcuts that support both Kitty keyboard protocol modifiers and terminal-safe `Ctrl`/`Alt` fallbacks across standard terminals.
- **Terminal protocol resilience:** Support OSC 7501 Program Status Protocol, OSC 52 clipboard, OSC 8 hyperlinks, OSC 2 pane titles, OSC 9/777 notifications, and Kitty graphics where supported, with graceful fallbacks when absent.
- **Session lifecycle semantics:** Closing a secondary pane detaches only that surface; detaching keeps the daemon warm for instant reattach; quitting closes all session panes and shuts down the daemon cleanly.

## Brand Commitments

- **Name:** `t3pane` (lowercase in product, CLI, and package references; repository `spiritledsoftware/t3pane`).
- **Independence notice:** `t3pane` is an independent, MIT-licensed community client for T3 Code and must never claim or imply official affiliation with T3 Tools Inc.
- **Terminal-first palette:** Prefers inheriting the user's terminal ANSI-16 color scheme (`ansiColors`) rather than imposing a hardcoded palette, while also supporting stock T3 Code themes (`@t3tools/shared/themePalettes`) and custom server themes synced from `ServerConfig.environmentThemes`.

## Evidence on Hand

- Product overview, installation methods (Homebrew tap `spiritledsoftware/tap/t3pane`, `install.sh`, `bunx t3pane`, source), multiplexer matrix, CLI lifecycle, and keybindings: `README.md`
- Architecture decision record validating multi-renderer isolation, upstream connectivity, and attach latency: `docs/adr/0001-runtime-and-renderer-topology.md`
- Stock T3 Code workspace parity specification: `docs/parity-spec.md`
- Live implementation: `src/` (`src/cli.ts`, `src/daemon/`, `src/attach/`, `src/mux/`, `src/runtime/`, `src/state/`, `src/ui/`) and test suite `tests/`
- **Absences not to fabricate:** No user testimonials, adoption metrics, paid pricing tiers, or third-party benchmarks exist in the repository.

## Product Principles

1. **Terminal-native, never desktop-emulated:** Embrace native multiplexer splits/floats, `$EDITOR`, shells, and terminal protocols rather than imitating browser chrome inside a terminal.
2. **Upstream truth, zero drift:** Reuse `@t3tools/*` runtime, contracts, themes, and server-persisted settings directly so `t3pane` stays in lockstep with T3 Code servers.
3. **Keyboard-complete everywhere:** Every workflow must be reachable from the keyboard with discoverable leader chords and standard `Ctrl`/`Alt` fallbacks—no mouse-only or Kitty-only dead ends.
4. **Instant attach, durable daemon:** Keep pane attachment lightweight and sessions warm so opening, focusing, detaching, and reattaching panes feel immediate.
5. **Graceful degradation across terminals:** Adapt cleanly from full-featured multiplexers with Nerd Fonts and truecolor down to narrow panes, plain terminals, ANSI-16 palettes, and ASCII-only environments.

## Accessibility & Inclusion

- **Plain-ASCII / non-Nerd-Font support:** All icons, status indicators, and controls must remain clear with `nerdFontIcons: false` (default).
- **Color & contrast flexibility:** Support both dark and light appearances, optional transparent terminal backgrounds, and an ANSI-16 terminal palette mode (`ansiColors: true`) so text and status semantics remain legible regardless of user terminal theme; never rely on color alone without distinct symbols or labels.
- **Narrow-pane & constrained-terminal degradation:** Layouts and pickers must degrade cleanly on narrow terminal widths (e.g., 2-column pickers collapsing to 1 column below 90 cols) and plain terminals (`--single` mode).
- **Universal keyboard access:** Maintain terminal-safe `Ctrl`/`Alt` equivalents alongside Kitty `Super` shortcuts and full user keybinding customization (`~/.t3/userdata/tui-keybindings.json`).
