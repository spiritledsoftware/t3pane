# Product Marketing Context

**Document version:** v2
**Last updated:** 2026-12-20

## Product Overview
**One-liner:** Full-parity, terminal-native TUI for T3 Code with real native multiplexer split panes and single-pane fallback.
**What it does:** `t3pane` connects directly to your existing T3 Code server (local `~/.t3` daemon, remote hosts, and linked peer environments) and gives you the full T3 Code workspace inside your terminal. Inside Rex, Tern, tmux, zellij, herdr, or herdr-app, it materializes native split panes (with native floating layers on Rex, zellij, and tmux >= 3.7, and in-pane modal overlays on Tern, herdr, herdr-app, and tmux < 3.7) driven by one warm Bun daemon; in plain terminals or over SSH, it falls back cleanly to a 3-column `--single` workspace.
**Product category:** Terminal UI (TUI) client for AI coding agent orchestration / T3 Code community client.
**Product type:** Open-source developer tool (CLI / TUI), MIT-licensed, independent community client (not officially affiliated with T3 Tools Inc.).
**Business model:** Free, open-source (MIT). Distribution via Homebrew (`brew install spiritledsoftware/tap/t3pane`), standalone install script (`install.sh`), npm/Bun (`bunx t3pane`), and source.

## Target Audience
**Target companies:** Individual developers, indie builders, and engineering teams already using T3 Code (or evaluating terminal-first AI coding workflows).
**Decision-makers:** Individual software engineers and terminal-native developers (bottom-up adoption).
**Primary use case:** Orchestrating multiple coding agents across projects, git worktrees, and linked remote machines without leaving the terminal or switching to the T3 Code Electron/web desktop app.
**Jobs to be done:**
- Triage, steer, approve, and inspect parallel coding agent threads from the keyboard inside an existing multiplexer session.
- Review diffs, PRs, issues, files, and worktrees alongside live agent transcripts, opening exact `file:line` targets and drafts directly in `$EDITOR`.
- Connect to local and remote/SSH T3 Code servers with fast pane attach (~60–70ms) and instant reattach via a warm background daemon.
**Use cases:**
- Running `[Sidebar | Active Thread]` as native multiplexer splits and popping open `Diffs`, `Files`, `Pull Requests`, `Issues`, `Usage`, `Workflows`, or delegated subagent threads as on-demand splits/floats.
- Managing remote T3 Code servers over SSH with `--single` mode, OSC 52 clipboard, and a server-backed VT100/truecolor PTY terminal.
- Keyboard-first daily triage (`NORMAL`/`INSERT` modal editing, `Space`/`g` which-key leader chords, Telescope-style 2-column fuzzy pickers, single-key sidebar triage).

## Personas
| Persona | Cares about | Challenge | Value we promise |
|---------|-------------|-----------|------------------|
| Terminal-first T3 Code power user (Neovim / tmux / zellij / Rex / Tern user) | Keyboard speed, native panes, `$EDITOR` integration, inheriting their own terminal theme | Alt-tabbing out of their multiplexer into an Electron window breaks flow, duplicates splits, and drops `$EDITOR`/shell ergonomics | Full T3 Code parity inside native multiplexer panes, with modal/leader keybindings, `$EDITOR` sync, and native worktree shells |
| Remote / SSH multi-machine builder | Managing agents on a devbox, VPS, or linked peer environments without desktop port-forwarding overhead | Desktop apps add friction over SSH; lightweight CLI wrappers drop diffs, PR review, approvals, and multi-env views | One binary connects to local, remote, and linked T3 servers with `--single` fallback, OSC 52 clipboard, and full server PTY support |

## Problems & Pain Points
**Core problem:** Developers who live in Neovim, tmux, zellij, Rex, or Tern have to leave their terminal and switch to an Electron/web desktop app to use T3 Code's full multi-agent workspace.
**Why alternatives fall short:**
- Stock Electron/web desktop app lives outside the terminal multiplexer, duplicates split management, and breaks keyboard/`$EDITOR`/shell flow.
- Lightweight CLI wrappers or partial TUI clients reimplement wire protocols, drift from upstream T3 Code, and drop secondary surfaces (diffs, PR inline reviews, approvals, multi-environment views, settings sync).
**What it costs them:** Constant context switching between terminal multiplexer and Electron window, mouse-heavy triage, and fragmented workflows over SSH.
**Emotional tension:** Friction and annoyance from leaving a tuned, keyboard-driven terminal setup just to approve a tool call, inspect a diff, or steer a thread.

## Competitive Landscape
**Direct:** Stock T3 Code desktop/web app — great full-featured workspace, but lives in Electron/browser outside the user's terminal multiplexer and `$EDITOR` flow.
**Secondary:** Standalone agent TUIs (Claude Code CLI, OpenCode TUI, Codex CLI, etc.) — terminal-native, but tied to one agent/session at a time rather than T3 Code's multi-provider, multi-environment, PR/issue/worktree orchestration workspace.
**Indirect:** Running multiple raw agent CLI processes manually in tmux panes — no unified inbox/triage sidebar, no cross-machine T3 server state, no built-in PR/diff/issue/usage/approval surfaces.

## Differentiation
**Key differentiators:**
- **Zero-drift upstream reuse:** Directly imports `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` from the `vendor/t3code` submodule with zero reimplemented RPC framing or state projection logic.
- **Native multiplexer panes (not emulated splits inside one box):** Auto-detects Rex, Tern, tmux, zellij, herdr, and herdr-app to spawn real native split panes, plus native floating layers on Rex, zellij, and tmux >= 3.7 (in-pane modal overlays on Tern, herdr, herdr-app, and tmux < 3.7), with automatic `--single` fallback in plain terminals.
- **Single warm daemon, multi-renderer topology:** One Bun daemon holds one `AtomRegistry` and mounts isolated `@opentui/solid` renderers per surface; each pane runs a thin `t3pane attach` raw TTY socket client (~60–70ms cold start) so selecting a thread updates sibling panes in the same microtask and detaching leaves the daemon warm for instant reattach.
- **Full workspace parity, not a toy subset:** Sidebar shelves, streaming transcripts, subagent split panes, interactive approvals/questions/secrets, diffs + git worktree manager, inline PR reviews + CI checks, Linear/Jira/GitHub issues, Usage & Quotas, Workflows, Scheduled Tasks, Connections/Peer Links, and server-persisted Settings.
- **Terminal-native craft:** Borderless typographic hierarchy (1-cell accent rails), `NORMAL`/`INSERT` modal controls, `which-key` leader bar, Telescope-style 2-column pickers, `$EDITOR` draft & `file:line` integration, ANSI-16 terminal palette inheritance, and OSC 52/8/2/9/777 protocols.
**How we do it differently:** Instead of building an Electron clone inside a terminal or a brittle partial wrapper around the wire protocol, `t3pane` embeds the real upstream T3 client runtime in a warm daemon and lets your actual terminal multiplexer own window management.
**Why that's better:** Zero protocol drift, instant cross-pane state sync, ~60–70ms pane attach, and native terminal ergonomics (`$EDITOR`, native worktree shells, SSH compatibility).
**Why customers choose us:** They already love T3 Code's multi-agent orchestration, and they want it inside their terminal multiplexer without giving up half the feature set.

## Objections
| Objection | Response |
|-----------|----------|
| "Is this an official T3 Tools client?" | No. `t3pane` is an independent, MIT-licensed community client, and it reuses upstream `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` directly so it stays in lockstep with T3 Code servers. |
| "Does it break when T3 Code updates?" | Because it consumes upstream `@t3tools/*` packages directly from `vendor/t3code` instead of reimplementing wire protocols, upstream updates flow through cleanly without rewriting RPC or state projection code. |
| "I don't use Rex or Tern—will it work in my terminal?" | Yes. It supports native splits in tmux, zellij, Rex, Tern, herdr, and herdr-app, and runs in `--single` 3-column mode in any plain terminal or over SSH (with plain ASCII defaults and `Ctrl`/`Alt` bindings everywhere). |
| "Are TUI wrappers missing diffs, PR reviews, or approvals?" | `t3pane` targets full T3 Code workspace parity: interactive approvals/questions/secrets, syntax-highlighted unified/split diffs, git worktree management, line-addressable PR review drafts, issues, usage/quotas, workflows, scheduled tasks, and server-synced settings. |

**Anti-persona:** Developers who prefer a mouse-driven GUI/Electron desktop app and never live in a terminal multiplexer or keyboard-first editor, or users looking for a standalone coding agent without running a T3 Code server.

## Switching Dynamics
**Push:** Alt-tabbing between a terminal multiplexer/Neovim and an Electron desktop app; wanting a lightweight, keyboard-driven T3 interface over SSH or inside existing terminal panes.
**Pull:** Real native splits in Rex/Tern/tmux/zellij/herdr, ~60–70ms attach, `$EDITOR` integration, Neovim-style modal + which-key ergonomics, and full T3 Code parity (no missing features).
**Habit:** Muscle memory with the stock T3 Code desktop app and `Cmd` shortcuts.
**Anxiety:** Worrying that a community TUI will lag behind T3 Code features, break terminal keybindings, or require complex setup (addressed by upstream package reuse, local `~/.t3` auto-discovery, dual Kitty + `Ctrl`/`Alt` bindings, and keeping the desktop app usable side-by-side against the same T3 server).

## Customer Language
**How they describe the problem:**
- *(To be filled with real community/user verbatims as feedback arrives)*
**How they describe us:**
- *(To be filled with real community/user verbatims as feedback arrives)*
**Words to use:**
- `t3pane` (always lowercase)
- Surface, Native Pane, Pane Provider, Command, Chord, Key Sequence, Leader Key (see `GLOSSARY.md`)
- Terminal-native, full parity, single warm daemon, native multiplexer splits, upstream reuse
**Words to avoid:**
- "Official T3 client" or anything implying affiliation with T3 Tools Inc.
- "Panel / tab / window" (use Surface / Native Pane in technical docs; plain "split pane" is fine in casual social posts)
- "Backend / driver / mux adapter" (use Pane Provider)
- Hype adjectives ("revolutionary", "blazingly fast", "game-changing", "seamless", "next-gen")
**Glossary:**
| Term | Meaning |
|------|---------|
| Surface | Standalone T3 Code view (thread transcript, sidebar, diffs, files, PRs, issues, terminal, etc.) mounted in a Native Pane or single-pane shell. |
| Pane Provider | Integration that detects a host terminal multiplexer (Rex, Tern, tmux, zellij, herdr, herdr-app) and manages Native Panes. |
| Native Pane | Host-managed terminal split or floating container created and focused by a Pane Provider. |
| Leader Key | User-configurable Chord (`<leader>`, default `Space`) anchoring leader Key Sequences. |

## Brand Values
*Candidate values auto-drafted from `PRODUCT.md` and `DESIGN.md` — confirm values, costs, and enforcement citations with Ian.*

**1. Terminal-native, never desktop-emulated.**
We let your terminal multiplexer, `$EDITOR`, shell, and color palette do their jobs instead of drawing fake browser chrome inside a terminal.
*Costs us:* *(Confirm with Ian)*

**2. Upstream truth, zero drift.**
We reuse `@t3tools/client-runtime`, `@t3tools/contracts`, and `@t3tools/shared` directly so `t3pane` stays faithful to your T3 Code server without reimplementing protocols.
*Costs us:* *(Confirm with Ian)*

**3. Keyboard-complete everywhere.**
Every workflow works from the keyboard with discoverable leader chords and standard `Ctrl`/`Alt` fallbacks, so you never hit a mouse-only or Kitty-only dead end.
*Costs us:* *(Confirm with Ian)*

**4. Graceful degradation across terminals.**
It works with Nerd Fonts and native floats when you have them, and drops cleanly to plain ASCII, ANSI-16 colors, narrow panes, and `--single` mode when you do not.
*Costs us:* *(Confirm with Ian)*

**Where each one is enforced:** *(Candidate citations to confirm with Ian)*
1. *(Confirm)*
2. *(Confirm)*
3. *(Confirm)*
4. *(Confirm)*

## Brand Voice
Grounded in Ian's voice (`ian-voice`): direct, concrete, grounded, builder-to-builder.

| Attribute | Means | Doesn't mean | Example line |
|-----------|-------|--------------|--------------|
| Direct & point-first | Open straight on what it does, the problem it fixes, or what shipped | Generic warm-ups, hype headlines, or marketing fluff | "Built t3pane so I could run the full T3 Code workspace inside native tmux and Rex splits without alt-tabbing to Electron." |
| Mechanism over adjectives | Back every claim with real architecture, timings, commands, and constraints | Vague praise words like "blazingly fast" or "seamless" | "One warm Bun daemon holds the upstream client runtime and each split pane runs a thin attach client (~60ms cold start)." |
| Epistemically honest | Name exact boundaries, independence from T3 Tools, and real platform caveats | Hiding limitations or exaggerating parity | "Tern intercepts Cmd+K/Cmd+P on macOS by default, so t3pane keeps Ctrl/Alt and Space leader chords working everywhere." |
| Clean plain prose | Short anchor sentences mixed with natural causal chains; parentheses for caveats; zero em-dashes or semicolons in prose | Broetry, AI contrast reveals ("it's not X, it's Y"), emoji bullets | "Closing a secondary pane detaches only that surface, and detaching keeps the daemon warm so reattaching is instant." |

**Tone by context:**
- Support: Concrete, diagnostic, exact file paths/commands/workarounds.
- Launch: Builder-sharing-what-they-built; lead with the real workflow pain, show real footage, explain the architecture plainly, include install one-liner.
- Errors: State what failed, why, and the exact flag or next step.
- Sales: N/A (MIT open-source project).
- Social: Plain text on X (zero backticks, zero bullet lists, zero emojis, zero em-dashes); builder narrative with clean Markdown on Reddit, Show HN, and Discord.
**Terms we own:** `t3pane`, native multiplexer panes for T3 Code, single daemon multi-renderer, "You can pry the TUI from my cold dead hands" (launch campaign hook for TUI-vs-GUI discourse).
**Never use (and why):** "Official" (independent community client), em-dashes/semicolons in social prose (violates Ian's voice), hype adjectives or fabricated numbers (undermines engineer credibility).

## Proof Points
**Metrics:** *(None published yet; verified internal architectural measurements from `docs/adr/0001-runtime-and-renderer-topology.md` only)*
- ~60–70ms cold start on `t3pane attach` hot path (zero heavy preload imports).
- ~67ms full local server connection lifecycle in Phase 0 spike (`available -> connected`, streaming 9 providers, 22 projects, 50 threads).
- Current package version: `v0.5.2` (`packages/t3pane/package.json`), MIT-licensed, 6 native multiplexer Pane Providers (Rex, Tern, tmux, zellij, herdr, herdr-app) + `--single` fallback.
**Customers:** *(None to cite yet — pre-public-announcement)*
**Testimonials:** *(None yet — do not fabricate)*
**Value themes:**
| Theme | Proof |
|-------|-------|
| Zero protocol drift | Direct workspace imports of `@t3tools/client-runtime`, `@t3tools/contracts`, `@t3tools/shared` from `vendor/t3code` (`package.json`) |
| Native split speed | Single warm Bun daemon + ~60–70ms thin raw TTY socket attach (`src/cli.ts`, `docs/adr/0001-runtime-and-renderer-topology.md`) |
| Full workspace parity | 14 surfaces implemented & tracked against `docs/parity-spec.md` (Sidebar, Thread, Details, Diffs, Files, PRs, Issues, Terminal, Preview, Workflows, Usage, Scheduled Tasks, Connections, Settings) |
| Easy install | Homebrew tap (`spiritledsoftware/tap/t3pane`), `install.sh` standalone binary, `bunx t3pane` |

## Goals
**Business goal:** *(Confirm with Ian — e.g., community adoption among T3 Code users, GitHub stars, early feedback/contributors, awareness in terminal/Neovim/T3 communities)*
**Conversion action:** Install and try `t3pane` (`brew install spiritledsoftware/tap/t3pane` or `bunx t3pane`) and star/open issues on `https://github.com/spiritledsoftware/t3pane`.
**Current metrics:** 1 GitHub star (pre-announcement, repo `spiritledsoftware/t3pane` public as of 2026-12-20).

## Learnings
*Decisions and tested lessons. Newest first. Keep it to about 20 active entries.*
| Date | Learning | Evidence | Applies to | Status |
|------|----------|----------|------------|--------|

## Changelog
*Newest first. One line per revision: what changed and why.*
- v2 (2026-12-20) — Added launch campaign hook ("You can pry the TUI from my cold dead hands") to Brand Voice for TUI-vs-GUI discourse.
- v1 (2026-12-20) — Initial auto-drafted context from repo (`README.md`, `PRODUCT.md`, `DESIGN.md`, `GLOSSARY.md`, `docs/adr/0001-runtime-and-renderer-topology.md`, `docs/parity-spec.md`). Pending Ian's review of Brand Values costs/citations and launch Goals.
