# Tern v1 (`stencil-hq/tern`) as a `t3pane` `MuxProvider`

> **Research snapshot**
>
> - Repository: [`stencil-hq/tern`](https://github.com/stencil-hq/tern)
> - Default branch (`main`) HEAD audited: [`f9b0215221e7351332d9b4a6c0fe959ce7d208ca`](https://github.com/stencil-hq/tern/tree/f9b0215221e7351332d9b4a6c0fe959ce7d208ca) (2026-12-20)
> - Latest git tag: [`v1.0.0`](https://github.com/stencil-hq/tern/tree/v1.0.0) (`02e75c17b911e9dcbce7e77285e505fcf335d7f8`, 2026-12-20; `main` is 98 commits ahead; no GitHub Releases objects exist yet — only tags `v0.9.61` and `v1.0.0`)
> - Note on `v1.0.0` vs `main`: `app/tern/src/daemon/cli.rs`, `script.rs`, `ctl.rs`, `whoami.rs`, `layout.rs`, and `layout/pip.rs` are unchanged since `v1.0.0`; changes since `v1.0.0` touch daemon internals (`client.rs`, `identity.rs`, `mod.rs`, `server/*`, `remote/*`, `transport/*`, `wire/levels.rs`).
> - Target interface in this repo: [`src/mux/types.ts`](../../src/mux/types.ts) and [`src/mux/detect.ts`](../../src/mux/detect.ts).

---

## Executive Summary & Recommended `MuxCapabilities`

Tern v1 ships a **first-class session daemon** (`tern daemon`) with **two usable local control planes**:

1. **Daemon CLI (`tern ls|inspect|new|split|move|pip|dock|focus|close|kill|wait|...`)** — built on `app/tern/src/daemon/script.rs`, talks to the per-user daemon socket over protobuf, supports `--json`, works even with no window attached, and requires zero native/protobuf dependencies in `t3pane`.
2. **Direct daemon Unix-socket / named-pipe protobuf IPC** (`proto/daemon.proto`, `u32 LE` length-prefixed frames) — the exact same protocol `tern` CLI uses. Using it unlocks **direct `argv` exec without shell quoting**, **arbitrary split ratios (`Split.ratio`)**, **single-round-trip `left`/`up` splits**, **custom PiP CSS pixel sizes**, and **sub-millisecond latency**.
3. **Window control relay (`tern ctl ...`)** — sends line-oriented harness/world commands (`state`, `focus left|right|up|down`, `resize-pane`, etc.) to a **live attached window** via `Request::Control`. It is required for directional focus (`focusDirection`) because directional navigation is a window-side view operation, not a daemon CLI subcommand.

### Recommended `MuxCapabilities`

| Capability | CLI-only (`tern` + `tern ctl`) | Direct Daemon IPC + `tern ctl` | Notes |
| --- | :---: | :---: | --- |
| `nativeSplits` | **`true`** | **`true`** | CLI supports `right`/`down` natively; `left`/`up` require `split` + `move`. CLI cannot set `ratio`, `sizeCells`, `title`, or `focus: false` — direct IPC supports `ratio` and direct `argv` exec. |
| `nativeFloats` | **`false`** (recommended) | `false` (or optional PiP) | **Tern v1 DOES have native floating terminal panes called PiP (Picture in Picture)** corner-anchored (`tl\|tr\|bl\|br`) to a split leaf, with CSS pixel `size` / `focus_size`. However, CLI `tern pip` cannot spawn directly as a float or set size/bounds/focus, and PiP cannot be centered or given fractional `[x,y,w,h]` bounds. Recommend `nativeFloats: false` (in-pane modal fallback) for v1, revisiting PiP only if corner-anchored floating panes are desired. |
| `focusById` | **`true`** | **`true`** | `tern focus <id>` focuses the pane (even across tabs/sessions in the target window) and sets `Structure.reveal`. |
| `focusDirection` | **`true`** (with caveat) | **`true`** (with caveat) | Only available via `tern ctl focus left\|right\|up\|down`, which requires a **live local window** attached to the window key and protocol level `>= CONTROL_LEVEL` (34). Never wraps. |
| `nativeShell` | **`true`** | **`true`** | `tern split <origin> right\|down` with no `-- COMMAND` spawns the user's configured login shell in the origin pane's cwd (or `--cwd`). |

---

## 1. Release / Version & Binary Discovery

### Version & Git Tags

- **Git tags** (via `gh api repos/stencil-hq/tern/tags`): `v1.0.0`, `v0.9.61`. No GitHub Release entries are published on `stencil-hq/tern`.
- **Workspace crate version**: [`Cargo.toml:9-10`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/Cargo.toml#L9-L10) sets `version = "0.1.0"` (inherited by `app/tern/Cargo.toml`). Packaged builds override this via compile-time `TERN_VERSION` and `TERN_BUILD_COMMIT` env vars ([`app/tern/src/lib.rs:155-182`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/lib.rs#L155-L182)).
- **`tern --version` / `tern -V`**: handled in [`app/tern/src/main.rs:271-273`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/main.rs#L271-L273), prints `tern <this_build()>`:
  - Packaged build (has `TERN_BUILD_COMMIT`): `tern <VERSION> (<7-char-sha>)` (e.g., `tern 1.0.0 (02e75c1)`).
  - Development build (no `TERN_BUILD_COMMIT`): `tern <VERSION> · Development build` (from [`app/tern/locales/cli.toml:3738-3739`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/locales/cli.toml#L3738-L3739)).
- **Daemon wire protocol version**: [`app/tern/src/daemon/wire/levels.rs:203`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/wire/levels.rs#L203) sets `pub const VERSION: u32 = 88;`. Key feature-gate levels:
  - `CONTROL_LEVEL = 34` — `Request::Control` / `tern ctl` relay in panes ([`levels.rs:531`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/wire/levels.rs#L531))
  - `SWAP_LEVEL = 62` — CAS `Request::SwapLayout` / `Reply::LayoutSwapped` ([`levels.rs:355`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/wire/levels.rs#L355))
  - The daemon never rejects clients by protocol version; unknown protobuf fields/variants are skipped/ignored ([`app/tern/proto/daemon.proto:6-22`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/proto/daemon.proto#L6-L22)).

### Binary Discovery & Installation Locations

- **Inside a Tern pane (highest priority):** Tern injects `$TERN_EXE` pointing to the exact running `tern` executable (or `tern.com` on Windows) ([`app/tern/src/settings/shell.rs:31-37, 66-73`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/settings/shell.rs#L31-L37)). Preferring `$TERN_EXE` guarantees version/build parity with the running daemon even for dev/unlinked builds.
- **macOS** ([`install.sh:17-29, 326-341, 430-472`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/install.sh#L430-L472), [`app/tern/src/firstrun.rs:14-20, 417`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/firstrun.rs#L14-L20)):
  - Bundle installed to `$TERN_INSTALL_DIR/Tern.app`, else `/Applications/Tern.app` (if writable), else `~/Applications/Tern.app`.
  - Binary inside bundle: `Tern.app/Contents/MacOS/tern`.
  - `install.sh` itself does **not** create the CLI symlink on macOS; Tern links itself on first launch (unless `tern` is already on the login shell's `PATH`) into the first usable dir on `PATH` from: `~/.local/bin`, `~/bin`, `/usr/local/bin`, `/opt/homebrew/bin` ([`docs/src/guide/getting-started.md:51-54`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/guide/getting-started.md#L51-L54)).
- **Linux** ([`install.sh:21-29, 343-349`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/install.sh#L343-L349), [`app/tern/src/firstrun.rs:21-27, 614`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/firstrun.rs#L21-L27)):
  - Installed to `${TERN_INSTALL_DIR:-$HOME/.local/share/tern/build}`.
  - Symlinked to `${TERN_BIN_DIR:-$HOME/.local/bin}/tern`.
- **Windows** ([`docs/src/guide/getting-started.md:26`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/guide/getting-started.md#L26), [`app/tern/src/main.rs:76-85`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/main.rs#L76-L85)):
  - `%LOCALAPPDATA%\Programs\Tern`; CLI launcher is `tern.com` (console subsystem wrapper around GUI-subsystem `tern.exe`).

**Recommended binary resolution order for `t3pane`:**
1. `$TERN_EXE` (if non-empty and executable)
2. `tern` on `PATH`
3. macOS fallback: `/Applications/Tern.app/Contents/MacOS/tern`, `~/Applications/Tern.app/Contents/MacOS/tern`
4. Unix fallback: `~/.local/bin/tern`

---

## 2. Environment Variables Injected by Tern

Every daemon-spawned terminal pane receives two layers of env vars:
1. Daemon layer: `Daemon::spawn_term` in [`app/tern/src/daemon/server.rs:4104-4136`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L4104-L4136)
2. PTY layer: `child_env` in [`lib/term/src/pty.rs:2100-2163`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2100-L2163)

### Complete Injected Variable Table

| Variable | Value | Set When | Source |
| --- | --- | --- | --- |
| `TERM_PROGRAM` | `"tern"` | Always (via `profile::config`) | [`app/tern/src/profile.rs:467-470`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/profile.rs#L467-L470), [`lib/term/src/pty.rs:2138-2141`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2138-L2141) |
| `TERM_PROGRAM_VERSION` | `crate::VERSION` (e.g. `"1.0.0"`, or `"0.1.0"` dev) | Always | [`app/tern/src/profile.rs:469`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/profile.rs#L469), [`lib/term/src/pty.rs:2140`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2140) |
| `TERM` | `"xterm-kitty"` (or `"xterm-256color"` if terminfo dir unavailable) | Always | [`lib/term/src/pty.rs:2108-2113`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2108-L2113), [`lib/term/src/terminfo.rs:104`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/terminfo.rs#L104) |
| `TERMINFO` | Generated terminfo directory path | When `terminfo_dir()` succeeds | [`lib/term/src/pty.rs:2108-2110`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2108-L2110) |
| `COLORTERM` | `"truecolor"` | Always | [`lib/term/src/pty.rs:2114`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2114) |
| `KITTY_WINDOW_ID` | Monotonic integer string | Always | [`lib/term/src/pty.rs:2115`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2115) |
| `KITTY_PID` | Owning process PID (daemon PID) | Always | [`lib/term/src/pty.rs:2116`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2116) |
| `KITTY_SHELL_INTEGRATION` | Shell integration flags string | Always | [`lib/term/src/pty.rs:2117`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2117) |
| `TERN_PANE` | Decimal `u64` pane ID (e.g. `"42"`) | Daemon-spawned panes | [`app/tern/src/daemon/identity.rs:32`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/identity.rs#L32), [`server.rs:4106`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L4106) |
| `TERN_PANE_SOCKET` | Daemon socket path (or pipe) | Daemon-spawned panes | [`identity.rs:35`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/identity.rs#L35), [`server.rs:4107`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L4107) |
| `TERN_WINDOW_KEY` | Window key (`""` for first window, `"2"`, `"3"`, …, `"quick"`) | Daemon-spawned panes (empty string IS meaningful!) | [`identity.rs:39`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/identity.rs#L39), [`server.rs:4109`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L4109) |
| `TERN_IDENTITY` | JSON `Identity` chain (`{"hops":[...]}`) | Daemon-spawned panes | [`identity.rs:30, 189-192`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/identity.rs#L30), [`server.rs:4105`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L4105) |
| `TERN_WINDOW_SOCKET` | Forced `""` (empty) in daemon panes; set to window socket only in non-daemon local panes | Always cleared in daemon panes | [`daemon/open.rs:76`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/open.rs#L76), [`server.rs:4112`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L4112) |
| `TERN_EXE` | Path to running `tern` binary (or `""`) | Always | [`settings/shell.rs:37, 69`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/settings/shell.rs#L37) |
| `TERN_BLOB_DIR` | Surface image blob cache directory (or `""`) | Always | [`profile.rs:418-435`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/profile.rs#L418-L435) |
| `TERN_LENSES` | `"1"` or `""` | Always | [`settings/shell.rs:17, 70`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/settings/shell.rs#L17) |
| `TERN_COMPLETE` | `"1"` or `""` | Always | [`settings/shell.rs:21, 71`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/settings/shell.rs#L21) |
| `TERN_ACP` | Path to `tern` (or `"tern"`), or `""` if `auto_acp == Some(false)` | Always | [`settings/shell.rs:44-59`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/settings/shell.rs#L44-L59) |
| `TERN_PROMPT_COLUMNS`, `TERN_PROMPT_FILE`, `TERN_PROMPT_ENV` | Native prompt integration | When `spawn.prompt.is_some()` (stripped from inherited env first) | [`pty.rs:2121-2137`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2121-L2137), [`server.rs:4125-4128`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L4125-L4128) |
| `TERN_PATH_PREPEND` | Managed tool PATH prepends | When managed tools (e.g. `omp`) installed | [`pty.rs:229, 2125`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L229), [`managed.rs:1772`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/managed.rs#L1772) |
| `TERN_DAEMON_SOCKET` | Override socket path (NOT set by Tern in normal panes) | Tests / multi-daemon setups only | [`app/tern/src/daemon/mod.rs:803`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/mod.rs#L803) |

### Detection & Stripping Caveats

- **Recommended `detectMuxCandidates` rule** in [`src/mux/detect.ts`](../../src/mux/detect.ts):
  - Primary: `env.TERM_PROGRAM === "tern" && Boolean(env.TERN_PANE) && Boolean(env.TERN_PANE_SOCKET)`
  - Fallback (if `TERM_PROGRAM` was overwritten by a wrapper, matching the `tmux`/`rex` pattern): `Boolean(env.TERN_PANE) && Boolean(env.TERN_PANE_SOCKET)`
  - **Do NOT check `Boolean(env.TERN_WINDOW_KEY)`**: the first window's key is literally the empty string `""`!
- **Env stripping / leaking**:
  - `child_env` explicitly strips `TERN_PROMPT_COLUMNS`, `TERN_PROMPT_FILE`, `TERN_PROMPT_ENV`, `TERN_PATH_PREPEND`, and the OSC 7577 resume token/file env vars (`lib/term/src/pty.rs:2121-2128`).
  - `spawn_term` explicitly overwrites `TERN_WINDOW_SOCKET`, `TERN_PANE`, `TERN_PANE_SOCKET`, `TERN_WINDOW_KEY`, `TERN_IDENTITY`, `TERN_BLOB_DIR`, `TERN_EXE`, `TERN_LENSES`, `TERN_COMPLETE`, and `TERN_ACP` — so `t3pane` does **not** need to scrub `TERN_*` variables when launching `tern` subcommands.
  - Note: **Preserve** `TERN_PANE`, `TERN_PANE_SOCKET`, `TERN_WINDOW_KEY`, and `TERN_DAEMON_SOCKET` when invoking `tern` CLI commands so `Script::connect_here_in` targets the right daemon and follows the pane if it moved to another window!
  - Caveat: `TERN_TSP=0` disables Tern Surface Protocol (`app/tern/src/acp/typed.rs:98`), and `TERN_ACP` wraps typed agent CLIs (`claude`, `codex`, etc.) inside **interactive integrated shells**. That does not affect `t3pane attach` running directly as a command, but is worth noting when launching interactive shells via `openShell`.

---

## 3. Control Plane Architecture

Tern exposes **five** distinct interfaces across `app/tern/src/daemon/` and `docs/src/`:

| Plane | Files | Transport / Framing | Capabilities |
| --- | --- | --- | --- |
| **1. Session Daemon CLI** (`tern ls`, `split`, `focus`, `close`, …) | [`daemon/cli.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs), [`daemon/script.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs) | Spawns `tern` binary which connects to daemon socket; `--json` stdout | Full session/tab/split/move/pip/dock/focus/close/wait/capture/events CRUD; works headless (no window required). |
| **2. Direct Daemon Protobuf IPC** | [`proto/daemon.proto`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/proto/daemon.proto), [`daemon/wire/frame.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/wire/frame.rs), [`daemon/wire/requests.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/wire/requests.rs), [`daemon/transport.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/transport.rs) | Unix domain socket (or Windows named pipe); **`u32` LE length prefix** + protobuf `tern.daemon.Request` / `Reply` (`MAX_FRAME = 256 MiB`) | Exact superset of CLI: adds direct `Spawn(program, args[])` without shell, CAS `SwapLayout` with arbitrary `Split.ratio` / `Pip.size` / `left`/`up` splits, and low latency (single socket connection). |
| **3. Window Control Relay** (`tern ctl`) | [`daemon/ctl.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/ctl.rs), [`docs/src/scripts/control.md`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/scripts/control.md) | Inside a Tern pane (without `--control`), relayed through daemon `Request::Control` to the attached local window; replies are 1-line JSON `{"ok":true,...}` or `{"ok":false,"error":"..."}` | Needed for `focus left\|right\|up\|down`, `resize-pane`, `pip resize/focus/expand`, `state`, `zoom`. **Fails if no local window shows the pane** (e.g. headless or remote-only). |
| **4. JSON Script Protocol** | [`daemon/json.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/json.rs) | Same `u32` LE length-prefixed framing on daemon socket, first byte `{` selects JSON instead of protobuf | **Only** serves `browser`, `fork`, and `stencil` token ops. Cannot list, split arbitrarily, focus, or close panes. **Not usable as a `MuxProvider`**. |
| **5. TSP (Tern Surface Protocol)** | [`docs/src/protocol/`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/protocol/index.md) | In-band APC escapes (`ESC _ tsp;... ESC \`) on a pane's PTY | Declarative UI protocol for programs *inside* a pane. **Out of scope** for `MuxProvider`. |

### Socket Path Discovery & Security

- **Socket lookup order** ([`app/tern/src/daemon/script.rs:89-99`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L89-L99), [`app/tern/src/daemon/mod.rs:848-878`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/mod.rs#L848-L878)):
  1. `$TERN_DAEMON_SOCKET`
  2. `$TERN_PANE_SOCKET` (in `script::socket()`)
  3. Unix default: `$XDG_RUNTIME_DIR/Tern/daemon.sock` (or settings/config dir `daemon.sock` if no runtime dir)
  4. Windows default: `\\.\pipe\tern-%USERNAME%` (with `-admin` suffix when elevated)
- **Authentication / permissions** ([`app/tern/src/daemon/transport.rs:10-20`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/transport.rs#L10-L20)):
  - Unix: socket is `0600` in a `0700` dir (or sticky root-owned dir like `/tmp`); peer UID checked on accept (same user or root). No bearer token needed for local IPC.
  - Windows: protected DACL allowing only the user's SID; remote clients refused.
- **Note on `docs/src/reference/cli.md`**: That doc page only documents `tern plugin`, `tern report`, and `tern docs`. The full scripting CLI (`ls`, `inspect`, `split`, `focus`, `close`, etc.) is defined in [`app/tern/src/daemon/cli.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs) (see `COMMANDS` at lines 31–64 and `SYNTAX` at lines 69–116).

---

## 4. Exact Operations Mapping to `MuxProvider`

### `findCurrentPane(): Promise<string | null>`

- **Mechanism**: Read `process.env.TERN_PANE` (only when `TERN_PANE_SOCKET` is also set).
- **Source**: [`app/tern/src/daemon/identity.rs:32-35`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/identity.rs#L32-L35), [`app/tern/src/daemon/script.rs:114-118`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L114-L118).
- **ID format & validation**: Unsigned 64-bit decimal integer (`/^\d+$/`, parsed as `u64` in Rust). Returned as a string (e.g. `"42"`).
- **Fallback**: `tern ls --json` can locate a pane with `focused: true` inside the `shown: true` session's `shown: true` tab, or `tern inspect --json` — note however that `TERN_PANE` uniquely identifies *this* process's pane even if unfocused, whereas `@focused` identifies the currently focused pane in the shown tab.
- **Note**: `tern whoami [--json]` returns the **identity chain** (`{"hops":[...]}`), **not** the pane ID ([`app/tern/src/daemon/whoami.rs:1-61`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/whoami.rs#L1-L61)).

### `openSplit(argv, opts): Promise<string>`

- **CLI command** ([`app/tern/src/daemon/cli.rs:74, 275, 513-536, 613-633`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs#L513-L536)):
  ```sh
  tern split <originBlock> right|down [--cwd DIR] [--keep-open] [--end-on-success] --json -- <argv...>
  ```
- **JSON response** (`Created`, [`daemon/script.rs:213-220`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L213-L220)):
  ```json
  { "session": 1, "tab": 2, "block": 17 }
  ```
  (Without `--json`, prints just the block ID `17` on stdout.)
- **Direct daemon IPC alternative**:
  1. `Request::Hello { version: 88, kind: ClientKind::Cli, window, fresh: false, every: false }` → `Reply::Welcome { ids, ... }` (allocates ID block).
  2. `Request::Inspect` → returns `layout` JSON (`Structure`), `revision`, `panes`, `clients`.
  3. `Request::Spawn(Spawn { pane, cwd, program: argv[0], args: argv[1..], cols: 80, rows: 24, keep_open: false, ... })` ([`proto/daemon.proto:214-240`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/proto/daemon.proto#L214-L240)).
  4. Mutate `Structure` JSON (`SavedTab.root` binary split tree: `{"Split":{"id":...,"axis":"Row"|"Column","ratio":<0.1..0.9>,"a":...,"b":...}}`) and commit via `Request::SwapLayout { id, base: revision, json }`.
- **Option-by-option mapping & gaps**:
  - **`direction: "right" | "down"`**: Directly supported by `tern split <origin> right|down`.
  - **`direction: "left" | "up"`**: **NOT directly accepted by `tern split`** (exits 2: `split_goes_right_down`).
    - CLI workaround: `tern split <origin> right` (or `down`) then `tern move <newBlock> left-of <origin>` (or `above <origin>`), per [`cli.rs:647-676`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs#L647-L676).
    - Direct IPC: place the new leaf as child `a` and `<origin>` as child `b` in one `SwapLayout`.
  - **`originPaneId`**: Passed as `<BLOCK>` (`opts.originPaneId ?? "@focused"`).
  - **`argv` execution & quoting**:
    - CLI `tern split ... -- argv...` quotes `argv` using `Flavor::of(&settings.shell_program())` (falling back to `browse::command_line`) and spawns `settings.shell_program()` with `profile::command_args` (e.g. `zsh -c '<quoted>'`, `bash -c '<quoted>'`, `cmd /c ...`, `wsl --shell-type login ...`) ([`cli.rs:513-536`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs#L513-L536), [`script.rs:918-935`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L918-L935), [`profile.rs:145-156`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/profile.rs#L145-L156)).
    - Direct IPC `Request::Spawn` passes `program` and `args` directly without wrapping in a shell!
  - **`cwd`**: `--cwd DIR` (defaults to origin block's cwd when omitted).
  - **`title`**: **No `--title` flag** on `tern split` or `Spawn`. Pane titles come from OSC 0/2 emitted by the running program (`PaneInfo.title`). (`tern rename` renames the *tab* or *session*, not the pane/block — [`cli.rs:716-745`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs#L716-L745).)
  - **`ratio` / `sizeCells`**: **No `--ratio` or `--size` flag** on `tern split`. Always splits 50/50 (`ratio: 0.5`, clamped to `MIN_RATIO = 0.1..=0.9`, [`layout.rs:129, 486`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/layout.rs#L129)). Direct IPC `SwapLayout` can set `Split.ratio` directly (remembering `ratio` is the share of child `a` — so for `right`/`down`, `a` is origin and `b` is new pane, meaning `Split.ratio = 1 - opts.ratio`; for `left`/`up`, `Split.ratio = opts.ratio`).
  - **`focus: true | false`**: `Structure::split` **leaves focus untouched** ([`daemon/script.rs:2513-2532`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L2513-L2532)). So `focus: false` is the default; for `focus: true`, follow up with `tern focus <newBlock>` (or set `tab.focus = newBlock` and `structure.reveal = newBlock` in `SwapLayout`).
  - **Close-on-exit behavior**: Default (`keep_open: false`) **auto-closes the pane when the program exits with status `0`**, and **keeps it open showing exit status when exiting non-zero** ([`app/tern/src/session/poll.rs:462-479`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session/poll.rs#L462-L479), [`app/tern/locales/daemon.toml:48-49`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/locales/daemon.toml#L48-L49)). Passing `--keep-open` keeps it open even on status `0`.
  - **Zoomed pane behavior**: Splitting a leaf in a zoomed tab **automatically unzooms the tab** (`tab.zoomed = false`, [`daemon/script.rs:2529`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L2529)).
  - **Error edge cases**: Fails if origin is a PiP (`"a picture in picture does not split; dock it first"`) or an indivisible block (Workplane or fullscreen plugin block) ([`script.rs:1244-1250`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L1244-L1250)).

### `openFloat(argv, opts): Promise<string>`

**Nuanced finding — verify carefully before deciding:**

- **Yes**, Tern v1 has native floating terminal panes called **Pictures in Picture (`PiP`)** ([`app/tern/src/layout/pip.rs:144-169`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/layout/pip.rs#L144-L169), [`app/tern/src/session/pip.rs:16-18, 134-156`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session/pip.rs#L16-L18)).
  - A `PiP` can host a real terminal PTY (`Body::Program`, default outer size `480×280` CSS px).
  - It is stored in `SavedTab.pips` (outside the split tree) with fields: `pane`, `owner` (a split leaf ID in the same tab), `corner` (`tl | tr | bl | br`), `size` (CSS px glance size), `focus_size` (optional CSS px focused size), `stashed` (`left | right`), `raised` (stacking recency), `home`, `natural`.
- **However, `PiP` is a poor match for `t3pane`'s `FloatOptions` via CLI:**
  - `tern pip BLOCK [--over BLOCK] [--corner tl|tr|bl|br]` ([`daemon/cli.rs:78, 681-701`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs#L681-L701)) cannot spawn a new pane directly as a float (you must `split` then `pip`, which causes a brief layout flash and unzooms the tab).
  - No `--size` / `--width` / `--height` / `--bounds` flag exists on `tern pip`.
  - No `"center"` anchor exists — PiPs always snap to one of four corners (`tl`, `tr`, `bl`, `br`) of their `owner` leaf!
  - `tern pip` leaves focus on `owner` ([`script.rs:2995`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L2995)); you must call `tern focus <pane>` if `focus: true`.
  - Geometry is in **CSS pixels** (not terminal columns/rows or `[x,y,w,h]` fractions).
  - `tern ctl pip resize [#<n>] <w> <h>` exists for resizing an existing PiP on a live window ([`docs/src/scripts/pip.md:36-40`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/scripts/pip.md#L36-L40)), using positional `#<n>` instead of pane ID.
- **Recommendation**: Set **`nativeFloats: false`** and throw `MuxUnsupportedError("tern", "nativeFloats")` so `t3pane` uses its in-pane modal fallback cleanly. (If a future enhancement adds corner PiP support via direct daemon IPC, `SwapLayout` can insert straight into `tab.pips` with `corner: "tr"` and a custom CSS-pixel `size`/`focus_size`.)

### `openShell(cwd, opts): Promise<string>`

- Same command as `openSplit`, with **no command after `--`**:
  ```sh
  tern split <originBlock> right|down --cwd <cwd> --json
  ```
- When `launch.command` is `None`, `Script::start` passes empty `args` to `settings.shell_program()` ([`daemon/script.rs:918-928`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L918-L928)), launching the user's configured interactive login shell in `cwd`.
- Same `left`/`up` (`move` workaround), `ratio`, `title`, and `focus` notes as `openSplit`.

### `focusPane(paneId): Promise<void>`

- **CLI command** ([`app/tern/src/daemon/cli.rs:81, 746-751`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs#L746-L751)):
  ```sh
  tern focus <paneId> --json
  ```
- **JSON response**: `{ "block": 17 }`.
- **Behavior** ([`daemon/script.rs:3140-3165`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L3140-L3165)):
  - Works **across tabs and sessions** within the connected window key (`s.space = space; s.active = Some(tab_id); s.reveal = Some(pane)`).
  - Unstashes a stashed PiP if focused.
  - Preserves tab zoom if the target shares the same `zoom_target()`; otherwise unzooms.
  - Idempotent when already focused (still sets `reveal = Some(pane)`).
  - Fails (exit 1) if the pane is not in any tab.

### `focusDirection(direction): Promise<void>`

- **Daemon CLI**: **No directional focus command** in `app/tern/src/daemon/cli.rs` (`tern focus` only accepts a `BLOCK`).
- **Window control relay (`tern ctl`)** ([`app/tern/src/daemon/ctl.rs:1-77`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/ctl.rs#L1-L77), [`docs/src/scripts/terminal.md:53`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/scripts/terminal.md#L53)):
  ```sh
  tern ctl focus left|right|up|down
  ```
- **Reply**: `{"ok":true}` or `{"ok":false,"error":"..."}`.
- **Wrap behavior**: `World::Focus(Step::Dir(d))` in [`app/tern/src/view/world.rs:714-716`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/world.rs#L714-L716) calls `Session::focus_dir(d)` directly — which uses `Node::neighbor_by` (edge-touching neighbor, preferring focus recency then largest overlap) and **does NOT wrap** (unlike the keyboard action `Action::Focus` in `commands.rs:3401-3408`, which respects `settings.focus_edge`).
- **PiP behavior**: From a focused PiP, moves to its owner's neighbor in `dir`, or falls back to its owner ([`app/tern/src/session.rs:2823-2825`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session.rs#L2823-L2825)).
- **Limitation**: Fails if no local Tern window is attached to the pane's window key, or if the daemon predates `CONTROL_LEVEL` (34).

### `closePane(paneId): Promise<void>`

- **CLI command** ([`app/tern/src/daemon/cli.rs:82, 752-758`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs#L752-L758)):
  ```sh
  tern close <paneId> --json
  ```
- **JSON response**: `{ "block": 17 }`.
- **Behavior** ([`daemon/script.rs:1286-1294, 2540-2578`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L2540-L2578)):
  - Removes the pane from its tab, rebinds any PiPs it owned to its heir (or lands the front PiP if it was the last leaf), closes the tab if empty, and sends `Request::Kill` to the daemon.
  - **Already-gone behavior**: `script.resolve(block)` fails with exit code `1` and stderr `tern close: no block is called \`<id>\`` ([`daemon/script.rs:2173`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L2173)). Per `MuxProvider.closePane` contract ("succeeds silently if already gone"), treat `"no block is called"` / exit 1 after verifying absence as a no-op.

### `listPanes(): Promise<ReadonlyArray<MuxPaneInfo>>`

- **CLI command** ([`app/tern/src/daemon/cli.rs:70, 567-577`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/cli.rs#L567-L577)):
  ```sh
  tern ls --json
  ```
- **Exact JSON schema** (`Tree` / `SessionView` / `TabView` / `Block` / `Floating`, [`daemon/script.rs:223-305, 382-422`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L223-L305)):
  ```json
  {
    "sessions": [
      {
        "id": 1,
        "name": "default",
        "shown": true,
        "tabs": [
          {
            "id": 2,
            "number": 1,
            "name": null,
            "shown": true,
            "zoomed": false,
            "blocks": [
              {
                "id": 17,
                "title": "zsh",
                "cwd": "/Users/me/src",
                "program": "/bin/zsh",
                "args": [],
                "command": null,
                "cols": 120,
                "rows": 36,
                "exited": null,
                "keep_open": false,
                "hibernated": false,
                "keep_awake": false,
                "focused": true,
                "live": true,
                "pip": { "owner": 10, "corner": "br", "stashed": null }
              }
            ],
            "splits": { "Leaf": 17 }
          }
        ]
      }
    ],
    "detached": []
  }
  ```
- **Mapping to `MuxPaneInfo`**:
  - `id`: `String(block.id)`
  - `focused`: `session.shown && tab.shown && block.focused` (important! `block.focused` is true on **every** tab's remembered focused block, not just the globally active one).
  - `floating`: `block.pip !== undefined && block.pip !== null`
  - `title`: `block.title || undefined`
  - Filter note: `tern ls --json` includes non-terminal blocks (browser, file, git, sqlite, notebook, board, canvas, screen, profile, procs, carly, chooser, workplane) with `live: false`. Decide whether to include all blocks or filter to `block.live` (or non-exited live panes) depending on whether `listPanes()` is used for teardown/orphan checks.
- **Alternative**: `tern inspect --json` returns the same `Tree` flattened alongside `panes: PaneInfo[]` and `clients: ClientInfo[]` (useful for discovering window keys).

---

## 5. Terminology & Edge Cases

### Domain Mapping

| Tern term | `t3pane` concept | Notes |
| --- | --- | --- |
| **Window key** (`""`, `"2"`, `"quick"`) | Mux scope / instance | Each window key owns an isolated `Structure` and pane set inside the single per-user daemon ([`daemon/mod.rs:34-70`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/mod.rs#L34-L70)). |
| **Session** (`Space` internally) | Named group of tabs | Like a tmux session, scoped inside a window key. |
| **Tab** (`SavedTab`) | Tab / layout tree | Holds binary split tree `root: Node`, `focus: u64`, `zoomed: bool`, `pips: Vec<Pip>`, `sheets: Vec<Sheet>`. |
| **Block** / **Pane** (`SavedPane` / `PaneInfo`) | Pane | Leaf in a split tree, a PiP, or a sheet/tile on a Workplane. Identified by `u64` ID. |
| **PiP** (Picture in Picture) | Corner-anchored float | Floats over an `owner` split leaf in `tl\|tr\|bl\|br`; CSS px sizes. |
| **Workplane** / **sheet** / **tile** | Freeform canvas tab | Indivisible tab; `tern split` beside a sheet lays a new sheet on the plane instead of splitting. |
| **Parked pane** | Hidden backgrounded pane | Moved into `SavedSpace.park`, outside tabs/splits. |
| **Surface** (TSP) | **Unrelated** | Structured UI protocol drawn inside a PTY; not a pane/window container. |

### Multi-Window, Multi-Session, Remote & Web Client Targeting

- Every `tern` CLI command scopes to **one window key**: `--window KEY`, else `Script::connect_here_in` which checks `$TERN_WINDOW_KEY` and **automatically follows `$TERN_PANE`** across other clients' window keys if the pane was dragged to another window ([`daemon/script.rs:471-505`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L471-L505)).
- First window key is `""` (`--window ""`). Numbered keys are `"2"`, `"3"`, etc.
- Phone/tablet clients connect with `every: true` and merge all window keys' structures; they are not window owners.
- Remote hosts (`tern remote serve`) and web clients (`tern web serve`) relay over the daemon protocol; however, **`tern ctl` only relays to a local window attached on the same machine** (`docs/src/scripts/control.md:21-26`).

### PTY Rendering Compatibility (OpenTUI)

Tern's terminal emulator (`lib/term`) is a full-featured Kitty-compatible emulator:
- **Kitty keyboard protocol**: Full stack support — `CSI > flags u` (push), `CSI < n u` (pop), `CSI = flags ; mode u` (set), `CSI ? u` (query) ([`lib/term/src/screen/csi.rs:312-331`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/screen/csi.rs#L312-L331), [`lib/term/src/keys.rs:980, 1452`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/keys.rs#L980)).
- **Truecolor**: Advertises `COLORTERM=truecolor` ([`lib/term/src/pty.rs:2114`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/pty.rs#L2114)).
- **OSC 8 hyperlinks**: Full parsing and hit-testing ([`lib/term/src/screen/osc.rs:325-336`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/screen/osc.rs#L325-L336), [`url.rs:141-190`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/screen/url.rs#L141-L190)).
- **Mouse reporting**: Supports `?1000`, `?1002`, `?1003`, `?1005`, `?1006` (SGR), `?1015`, `?1016` ([`lib/term/src/screen/modes.rs:10-16, 244-275`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/screen/modes.rs#L10-L16)).
- **Focus events (`?1004`)**: Mode tracked in `modes.focus_events` and encoded as `\x1b[I` / `\x1b[O` ([`lib/term/src/screen/modes.rs:44, 265`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/screen/modes.rs#L44), [`lib/term/src/mouse.rs:335`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/mouse.rs#L335)).
- **Bracketed paste (`?2004`) & synchronized output (`?2026`)**: Both supported ([`lib/term/src/screen/modes.rs:294-295`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/term/src/screen/modes.rs#L294-L295)).
- **Resize**: `Request::Resize { pane, cols, rows, width, height }` carries both cell and pixel dimensions ([`requests.rs:79-89`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/wire/requests.rs#L79-L89)).
- **`TERM` & SSH caveat**: Sets `TERM=xterm-kitty` with a private `TERMINFO` dir; `tern ssh` propagates it over SSH. Local panes have full terminfo support.

### TSP Relevance

TSP (Tern Surface Protocol) is **strictly out of scope** for a `MuxProvider`, because `t3pane` spawns `t3pane attach` TTY panes rendered by OpenTUI. `tern` does **not** use TSP for window/pane management. If a user ever sees unwanted TSP interception from an outer tool, `TERN_TSP=0` (or `tern plain <cmd>`) disables TSP for that process ([`app/tern/src/acp/typed.rs:98`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/acp/typed.rs#L98), [`app/tern/src/plain.rs:28`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/plain.rs#L28)).

---

## 6. Open Questions & Implementation Gaps to Decide

1. **CLI wrapper vs direct protobuf daemon client**:
   - **CLI-only** (`tern split` + `tern move` + `tern focus` + `tern close` + `tern ls --json` + `tern ctl focus`): zero new dependencies, matches `tmux`/`zellij`/`rex` provider style, easy to test with fake CLI stubs — **but** loses `ratio`/`sizeCells`, needs 2 subprocess calls for `left`/`up` splits, and wraps `argv` through the user's configured shell.
   - **Direct daemon IPC** (`proto/daemon.proto` over Unix socket): single connection, direct `Spawn(program, args)` (no shell quoting hazards), atomic `left`/`up` splits, arbitrary `Split.ratio`, and optional native corner PiP floats — **but** requires protobuf encoding/decoding (or a tiny hand-rolled proto3 codec for the ~6 messages needed) and still needs `Request::Control` for `focusDirection`.
   - Recommendation: Start with CLI-only (matching `t3pane`'s other providers), or consider a follow-up ADR if `ratio` or shell-free `argv` exec proves necessary in practice.
2. **Non-zero exit auto-close**: Because Tern leaves exited panes open when `status != 0` (even with `keep_open: false`), `t3pane` should verify `t3pane attach` exits `0` cleanly on detach/close, or call `closePane` on cleanup.
3. **Live binary check**: Since `stencil-hq/tern` has no published GitHub Releases object yet, confirm exact `tern --version` output string on an installed `v1.0.0` `Tern.app` binary during integration testing.
4. **PiP floats vs `nativeFloats: false`**: Confirm whether `t3pane` wants `nativeFloats: false` (recommended) or corner-anchored PiP floats via direct daemon IPC.
5. **CLI `tern` quoting edge case**: On Windows (PowerShell / `cmd.exe` / `wsl.exe`) `tern split -- argv...` quotes according to `settings.shell_program()`. Verify quoting behavior for `t3pane` command args containing spaces/quotes when implementing the provider.

---

## 7. Deep Dive: Protobuf Wire Schema, Layout Persistence, Control Commands & Keybindings

> **Snapshot check (`v1.0.0` vs `main`)**
>
> Comparing tag [`v1.0.0`](https://github.com/stencil-hq/tern/tree/v1.0.0) (`02e75c17b911e9dcbce7e77285e505fcf335d7f8`) to `main` (`f9b0215221e7351332d9b4a6c0fe959ce7d208ca`) shows **no functional changes** to `proto/daemon.proto`, `layout.rs`, `layout/pip.rs`, `layout/sheet.rs`, `script.rs`, `ctl.rs`, `settings/keybinds.rs`, `view/keymap.rs`, `daemon/mod.rs` socket resolution, `daemon/server.rs` `spawn_term`, or `view/world.rs` `resize-pane`. The only diffs in those files are `stencil_sys` → `stencil_os` renames, adding `LINKS_LEVEL` to `SurfaceBlind`, and `--activate-only` single-instance handling in `view/world.rs`.

### 7.1 Wire & Layout Stability Guarantees

#### Protobuf Wire Protocol (`app/tern/proto/daemon.proto`)

Verbatim compatibility contract from [`app/tern/proto/daemon.proto:6-22`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/proto/daemon.proto#L6-L22):

```protobuf
// Compatibility. Every frame is one `Request` or `Reply`, and a build never
// refuses another build's: fields it does not know are skipped, fields the
// sender does not know read as their defaults, and a message kind it does
// not know is ignored (`DecodeError::Unknown`). So:
//
// - Add a field: a new number, never a reused or renumbered one, and a
//   default (0, empty, false, unset) that means what an older sender meant.
// - Add a message kind: a new `oneof` number. An older peer ignores it, so
//   whoever sends one that expects an answer first checks the peer's
//   protocol level (`Hello.version`, `Welcome.version`).
// - Add an enum value: an older peer ignores the whole message, as for an
//   unknown kind.
// - Never change a field's type or meaning; retire a field by reserving
//   its number instead.
//
// `wire::VERSION` is the protocol level: bump it with each such addition,
// so a window can tell the user its daemon is behind.
syntax = "proto3";
```

Retired field numbers are explicitly reserved:
- `Request.kind`: `reserved 23, 29, 71;` ([`daemon.proto:1109`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/proto/daemon.proto#L1109))
- `Reply.kind`: `reserved 17, 21, 59;` ([`daemon.proto:2106`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/proto/daemon.proto#L2106))

This is a strong, explicit **append-only wire guarantee** across upgrades.

#### `Structure` JSON Persistence & Backwards Compatibility

`Structure` is **persisted to disk across daemon restarts and upgrades** — it is NOT ephemeral:
- Daemon state file manifest: `daemon.state` (`0600`) in the user's state directory (or `<socket>.state` when `$TERN_DAEMON_SOCKET` is set; `<pipe name>.state` on Windows), paired with per-pane shards in `panes/` ([`app/tern/src/daemon/state.rs:4-7, 110, 1104-1108`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/state.rs#L4-L7)).
- Stored inside protobuf `State.layouts` (`map<string, string>`, keyed by window key) in each `TDS9` `Saved` record ([`app/tern/proto/daemon.proto:2207-2220, 2246-2251`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/proto/daemon.proto#L2207-L2220)).
- **Serde compatibility** ([`app/tern/src/session/attach.rs:590-810`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session/attach.rs#L590-L810)):
  - Top-level `Structure` has `#[serde(default)]` and **no** `#[serde(deny_unknown_fields)]` anywhere in `attach.rs`, so `serde_json` ignores unknown fields written by newer builds.
  - Every field added after the initial schema carries `#[serde(default, skip_serializing_if = ...)]` with inline comments explicitly noting cross-version reads (e.g. `older structures have none`, `older versions still read the structure`).
  - **Core fields remain required inside nested structs**: `SavedSpace` (`id`, `name`), `SavedTab` (`id`, `space`, `name`, `root`, `focus`, `zoomed`), and `SavedPane` (`id`, `cwd`, `command`) do **not** have struct-level `#[serde(default)]`, so producers must always emit those required keys when writing `Structure` JSON.
  - On decode failure, both windows ([`attach.rs:1547-1553, 2890-2894`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session/attach.rs#L1547-L1553)) and scripts ([`script.rs:613-627`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L613-L627)) log a warning and ignore / default the structure rather than crashing.

### 7.2 Exact Protobuf Wire Schema & Semantics (Minimal `MuxProvider` Subset)

Every frame is a **4-byte little-endian `u32` payload length prefix** followed by one protobuf `tern.daemon.Request` (client → daemon) or `tern.daemon.Reply` (daemon → client) ([`app/tern/src/daemon/wire/frame.rs:5-27`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/wire/frame.rs#L5-L27)). A connection **must** send `Request.hello` before any request other than `Whoami` or the daemon drops it ([`app/tern/src/daemon/server.rs:2497-2501`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L2497-L2501)).

#### Wrapper `oneof` Tags (`daemon.proto`)

```protobuf
enum ClientKind {
  CLIENT_KIND_UNSPECIFIED = 0;
  CLIENT_KIND_WINDOW = 1;
  CLIENT_KIND_CLI = 2;
  CLIENT_KIND_REMOTE = 3;
  CLIENT_KIND_TRAY = 4;
}

// Relevant Request.kind oneof tags (daemon.proto:978-1108)
message Request {
  oneof kind {
    Hello hello = 1;
    Spawn spawn = 2;
    Input input = 3;
    Resize resize = 4;
    Kill kill = 5;
    Layout layout = 7;
    Inspect inspect = 15;
    Control control = 53;       // level 34+
    SwapLayout swap_layout = 74; // level 62+
  }
  reserved 23, 29, 71;
}

// Relevant Reply.kind oneof tags (daemon.proto:2014-2105)
message Reply {
  oneof kind {
    Welcome welcome = 1;
    Layout layout = 6;
    Failed failed = 7;
    Inspect inspect = 11;
    Error error = 15;
    Event event = 16;
    Control control = 44;             // level 34+
    LayoutSwapped layout_swapped = 61; // level 62+
  }
  reserved 17, 21, 59;
}
```

#### `Hello`, `Welcome` & Client-Side ID Allocation

```protobuf
message Request.Hello {          // daemon.proto:252-275
  uint32 version = 1;            // wire::VERSION = 88
  Identity identity = 2;         // unset from local client
  ClientKind kind = 3;           // CLIENT_KIND_CLI (2)
  string window = 4;             // "" for first window
  bool fresh = 5;                // false for scripts
  bool every = 6;                // false for scripts
}

message Reply.Welcome {          // daemon.proto:1331-1363
  uint64 ids = 1;                // first ID of client's exclusive 2^32 block
  optional string layout = 2;
  uint32 panes = 3;              // 0 for CLI clients
  Identity identity = 4;
  uint64 conn = 5;
  optional string build = 6;
  uint32 version = 7;            // daemon's wire::VERSION
  optional string plugins = 8;
  optional string window = 9;    // attached window key (level 16+)
  optional uint32 cpus = 10;     // level 35+
  optional uint32 memory_mib = 11; // level 35+
}
```

- **Who allocates pane / split / tab / session IDs?** **The client allocates them locally** from the exclusive range `[Welcome.ids, Welcome.ids + (1 << 32))`.
  - Daemon sets `ID_BLOCK: u64 = 1 << 32` ([`server.rs:203`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L203)), initializes `next_block: 1` ([`server.rs:1096`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L1096)), and hands out `self.windows.block()` in `hello()` ([`server.rs:3385-3386`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L3385-L3386), [`windows.rs:133-137`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server/windows.rs#L133-L137)).
  - Unused blocks are reclaimed on disconnect if they were the last block issued ([`server.rs:2348`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L2348), [`windows.rs:142-146`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server/windows.rs#L142-L146)).
  - `Script::id()` ([`script.rs:906-910`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L906-L910)) is simply:
    ```rust
    const fn id(&mut self) -> u64 {
        let id = self.next;
        self.next += 1;
        id
    }
    ```
  - Pane IDs, split IDs, tab IDs, and session IDs all draw from this single monotonic counter so they never collide.

#### `Inspect` Request/Reply & Following Moved Panes

```protobuf
message Request.Inspect { uint64 id = 1; }   // daemon.proto:368-371

message Reply.Inspect {                       // daemon.proto:1525-1536
  uint64 id = 1;
  optional string layout = 2;                 // Structure JSON
  repeated PaneInfo panes = 3;
  repeated ClientInfo clients = 4;
  uint64 revision = 5;                        // level 62+; 0 if none kept
}

message ClientInfo {                          // daemon.proto:1186-1197
  uint64 conn = 1;
  Identity identity = 2;
  ClientKind kind = 3;
  uint64 since = 4;                           // ms since Unix epoch
  optional string window = 5;
}

message PaneInfo {                            // daemon.proto:1199-1237
  uint64 pane = 1;
  string program = 2;
  repeated string args = 3;
  string cwd = 4;
  uint32 cols = 5;
  uint32 rows = 6;
  uint32 width = 7;
  uint32 height = 8;
  optional sint32 exited = 9;
  Identity identity = 10;
  bool keep_open = 11;
  string title = 12;
  bool followed = 13;
  optional string omp_session_file = 14;
  uint64 quiet_ms = 15;
  bool working = 16;
  bool hibernated = 17;
  bool keep_awake = 18;
  bool can_sleep = 19;
}
```

- **Following `TERN_PANE` across windows** ([`script.rs:514-537`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L514-L537)):
  1. Connect to `window()` (`$TERN_WINDOW_KEY`, else `""`) and run `Inspect`.
  2. Read `pane_here(socket)` (`$TERN_PANE` only if `$TERN_PANE_SOCKET == socket`).
  3. If `script.panes` already contains `pane`, done.
  4. Otherwise collect unique `c.window` values from `script.clients` where `c.window != key`, sort & dedup, connect to each in turn, run `Inspect`, and return the first connection whose `panes` contains `pane`.

#### `Spawn` Request/Reply & Empty `program` Behavior

```protobuf
message Spawn {                               // daemon.proto:214-247
  uint64 pane = 1;                            // allocated from Welcome.ids
  string cwd = 2;                             // "~" = start_folder_dir(); non-dir falls back to home
  string program = 3;                         // "" -> user's login shell!
  repeated string args = 4;
  uint32 cols = 5;
  uint32 rows = 6;
  Theme theme = 7;                            // optional
  bool keep_open = 8;
  optional string prompt = 9;
  PluginLaunch plugin = 10;
  TabLimits limits = 11;                      // level 35+
  optional uint64 reopens = 12;               // level 81+
}
```

- **Empty `program` (`""`) behavior**: **Does NOT error — spawns the user's configured Tern login shell.** Verbatim from [`app/tern/src/daemon/server.rs:4084-4088, 4369-4375`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L4084-L4088):
  ```rust
  let (mut program, mut args) = if spawn.program.is_empty() {
      login_shell(&settings, &spawn.args)
  } else {
      (spawn.program.clone(), spawn.args.clone())
  };

  fn login_shell(settings: &Settings, args: &[String]) -> (String, Vec<String>) {
      let program = settings.shell_program();
      let mut all = profile::login_args(&program);
      all.retain(|flag| !args.contains(flag));
      all.extend_from_slice(args);
      (program, all)
  }
  ```
- **Reply semantics**: `Request::Spawn` is fire-and-forget on success (no dedicated `Spawned` reply; subscribers receive `Event::PaneSpawned { pane, by }`). On error (duplicate running pane, wrong window key, exec error), the daemon sends `Reply::Failed { pane, error, terminal, restart_id }` ([`server.rs:3547-3570, 3595-3614`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L3547-L3570)).
- `Script::commit` ([`script.rs:999-1016`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L999-L1016)) sends `Request::Inspect` immediately after `Spawn` as a **fence** (because the daemon processes requests serially and emits any `Reply::Failed` before answering `Inspect`), then checks queued updates for `Update::Failed`. Note: `Spawn` does not carry `env` or `end_on_success` — `end_on_success` lives on `SavedPane` in `Structure` JSON.

#### `SwapLayout` & `LayoutSwapped` (CAS Semantics)

```protobuf
message Request.SwapLayout {                  // daemon.proto:307-313 (level 62+)
  uint64 id = 1;
  uint64 base = 2;                            // revision from Inspect / Layout / previous LayoutSwapped
  string json = 3;                            // serialized Structure JSON
}

message Reply.LayoutSwapped {                 // daemon.proto:1538-1546 (level 62+)
  uint64 id = 1;
  bool swapped = 2;                           // true = accepted, false = conflict (nothing changed)
  uint64 revision = 3;                        // current revision of the window key's structure
}

message Reply.Error {                         // daemon.proto:1572-1575
  uint64 id = 1;
  string error = 2;
}
```

- **Exact daemon CAS logic** ([`app/tern/src/daemon/server/windows.rs:965-990`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server/windows.rs#L965-L990)):
  - `let base = base.max(known);` (where `known` is the revision of this client's last accepted edit).
  - `let swapped = base == now;`
  - **On conflict**: returns `Reply::LayoutSwapped { id, swapped: false, revision: now }` (NOT `Reply::Error`); nothing is modified.
  - **On success**: stores & relays layout (assigning a new monotonic revision), sets `client.key.known = revision`, and returns `Reply::LayoutSwapped { id, swapped: true, revision }`.
  - **Client retry**: `Script::commit` ([`script.rs:86, 1017-1044`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L1017-L1044)) loops up to `SWAP_WITHIN = 10s`: on `swapped: false`, calls `self.reload()` (`Inspect`) and re-applies `edit(self)` to the fresh `Structure` (re-validating preconditions like target pane still existing). On timeout or edit failure, `abandon()` sends `Kill` for all newly spawned panes so none are orphaned.

#### `Kill` Semantics

```protobuf
message Request.Kill { uint64 pane = 1; }     // daemon.proto:290-292
```

- Fire-and-forget (no direct reply; emits `Event::PaneClosed { pane, by }` if the pane existed; no-op for shadow tmux panes, [`server.rs:2598-2607`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L2598-L2607)).
- **`Kill` does NOT modify `Structure`!** `drop_pane` ([`server/pane.rs:331-365`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server/pane.rs#L331-L365)) only removes the pane from `self.panes` and cleans up runtime state.
- Therefore, closing a pane **must remove it from `Structure` via `SwapLayout` first, then send `Request::Kill`**, matching `Script::close` / `Script::end` ([`script.rs:1084-1091, 1265-1272`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L1084-L1091)).

#### `Control` Request/Reply (Directional Focus)

```protobuf
message Request.Control {                     // daemon.proto:760-765 (level 34+)
  uint64 id = 1;
  string line = 2;                            // e.g. "focus left" | "focus right" | "focus up" | "focus down"
}

message Reply.Control {                       // daemon.proto:1674-1679 (level 34+)
  uint64 id = 1;
  string reply = 2;                           // 1-line JSON: {"ok":true} or {"ok":false,"error":"..."}
}
```

- Only honored for `ClientKind::Cli` ([`server.rs:2981-2992`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server.rs#L2981-L2992)).
- Target selection (`control_window`, [`server/windows.rs:172-181`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/server/windows.rs#L172-L181)): must satisfy `c.conn.ready && c.conn.kind == ClientKind::Window && c.offers.controls && c.key.window == window` (never a remote client). Prefers `self.windows.focused`, else the most recently greeted matching window.
- **When no local window is attached**: `Relay::control` ([`app/tern/src/daemon/relay.rs:302-305, 387-389`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/relay.rs#L302-L305)) immediately sends `Reply::Control` (NOT `Reply::Error`) with JSON:
  ```json
  {"ok":false,"error":"no Tern window on this machine shows this pane"}
  ```
- `quit` is explicitly refused in-pane with `{"ok":false,"error":"`tern ctl quit` in a pane does not quit the Tern window showing it; ..."}` ([`relay.rs:295-301`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/relay.rs#L295-L301)).

#### Exact `Structure` JSON Schema

All structs serialize with serde's default externally-tagged enum representation (`"Row"` / `"Column"`, `{"Leaf": 17}`, `{"Split": {...}}`) and exact Rust field names ([`app/tern/src/session/attach.rs:590-810`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session/attach.rs#L590-L810), [`app/tern/src/layout.rs:32-39, 192-246`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/layout.rs#L32-L39), [`app/tern/src/layout/pip.rs:23-35, 118-169`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/layout/pip.rs#L23-L35), [`app/tern/src/layout/sheet.rs:56-98`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/layout/sheet.rs#L56-L98)):

```typescript
interface Structure {
  spaces: SavedSpace[];
  space: number;                  // active session ID
  tabs: SavedTab[];
  active: number | null;          // active tab ID
  panes: SavedPane[];
  recent: [number, number][];     // [spaceId, lastTabId] pairs
  covers?: [number, number][];    // optional, omitted when empty
  shown?: unknown;                // local remote-session pointer
  reveal?: number | null;         // one-shot pane ID to focus & show (omitted if null)
  window?: [number, number];      // local content size (pts)
  window_at?: [number, number];   // local window origin (pts)
  window_zoomed?: boolean;        // omitted when false
  windows?: string[];             // daemon-only on first window's welcome
}

interface SavedSpace {
  id: number;
  name: string;
  key?: string;
  locked?: boolean;
  protected?: number[] | null;
  folded?: boolean;
  note?: string | null;
  park?: unknown;                 // omitted when empty
}

interface SavedTab {
  id: number;
  space: number;
  name: string | null;
  color?: unknown;
  limits?: unknown;
  root: Node;
  focus: number;                  // focused pane ID in this tab
  zoomed: boolean;
  pips?: Pip[];                   // omitted when empty
  sheets?: Sheet[];               // omitted when empty (Workplane tabs only)
  files?: string | null;
}

type Node =
  | { Leaf: number }
  | {
      Split: {
        id: number;               // unique split ID from same ID counter
        axis: "Row" | "Column";   // Row = side-by-side (left|right); Column = stacked (up|down)
        ratio: number;            // child `a` share, MIN_RATIO (0.1) ..= 0.9
        a: Node;                  // left or top child
        b: Node;                  // right or bottom child
      };
    };

interface SavedPane {
  id: number;
  cwd: string;
  command: string | null;
  // Block-kind discriminators (all default to null/false and omitted when unset):
  browser?: string | null;
  profile?: string | null;
  private?: boolean;
  zoom?: number | null;
  sent?: number;
  tabs?: SavedWebTabs | null;
  file?: unknown;
  procs?: unknown;
  git?: unknown;
  sqlite?: unknown;
  notebook?: unknown;
  board?: unknown;
  canvas?: unknown;
  screen?: unknown;
  profiler?: unknown;
  disasm?: unknown;
  explorer?: unknown;
  carly?: boolean;
  chooser?: boolean;
  workplane?: unknown;            // non-null => Workplane tab root
  restored?: boolean;
  note?: string | null;
  plugin?: { fullscreen?: boolean; [k: string]: unknown } | null;
  end_on_success?: boolean;
}

interface Pip {
  pane: number;
  owner: number;                  // split leaf ID in same tab
  corner: "TopLeft" | "TopRight" | "BottomLeft" | "BottomRight";
  size: { w: number; h: number }; // CSS px glance size (min 240x150)
  focus_size?: { w: number; h: number } | null;
  stashed?: "Left" | "Right" | null;
  raised: number;                 // stacking recency (from ID counter)
  home?: { split: number; dir: "Left" | "Right" | "Up" | "Down"; ratio: number; siblings: number[] } | null;
  natural?: { w: number; h: number } | null;
}

interface Sheet {
  pane: number;
  at: { x: number; y: number };
  raised: number;
  size?: { w: number; h: number };
  tiles?: { pane: number; size: { w: number; h: number } }[];
}
```

- **How `Structure::split` constructs a `Split` node** ([`script.rs:2519-2536`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L2519-L2536), [`layout.rs:575-599`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/layout.rs#L575-L599)):
  - Replaces `Node::Leaf(target)` in-place with `Node::Split(Split { id: split, axis, ratio: 0.5, a: Box::new(Node::Leaf(target)), b: Box::new(Node::Leaf(new)) })`, then calls `self.keep_shallow()` (rebalances trees deeper than `MAX_DEPTH = 32`).
  - Sets `tab.zoomed = false`, pushes `SavedPane` onto `self.panes`, and **leaves `tab.focus` unchanged**.
  - For a `left`/`up` split over direct IPC, simply swap `a` and `b` (`a: Leaf(new)`, `b: Leaf(target)`, `ratio: opts.ratio`); for `right`/`down`, keep `a: Leaf(target)`, `b: Leaf(new)`, `ratio: 1 - opts.ratio`.
- **How `Structure` distinguishes split tabs from Workplane tabs** ([`script.rs:2360-2383`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L2360-L2383)):
  - `plane_of(pane)` matches when `tab.root == Node::Leaf(plane)` AND the `SavedPane` with `id == plane` has `workplane.is_some()` (with `pane == plane` or `tab.sheet_of(pane).is_some()`).
  - `indivisible(pane)` matches when `p.workplane.is_some() || p.plugin.as_ref().is_some_and(|b| b.fullscreen)`.
  - Note: a regular terminal pane has all block-kind fields `None`/`false` (`SavedPane::is_terminal`, [`attach.rs:945-961`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session/attach.rs#L945-L961)).

### 7.3 `tern ctl resize-pane` Capabilities (Option C Verdict)

**Definitive verdict: Option C (CLI + `tern ctl resize-pane`) is NOT viable** for exact ratio or pane-ID resizing.

- Grammar & dispatch ([`app/tern/src/view/world.rs:164-166, 719-722`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/world.rs#L164-L166)):
  ```rust
  #[op("resize-pane {dir}")]
  Resize(Dir),
  // ...
  Self::Resize(d) => {
      let floor = super::stage::floor(app);
      app.session.resize(*d, floor);
  },
  ```
- Fixed step, focused pane only ([`app/tern/src/session.rs:99, 2908-2914`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session.rs#L99), [`app/tern/src/layout.rs:803-827`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/layout.rs#L803-L827)):
  - `pub const RESIZE_STEP: f32 = 0.05;` (5% per call).
  - `tab.root.resize(tab.focus, dir, RESIZE_STEP, floor)` finds `nearest_split(tab.focus, dir.axis())` and adds `+0.05` (`right`/`down`) or `-0.05` (`left`/`up`), clamped to `[MIN_RATIO, 1 - MIN_RATIO]` and `floor`.
- No other `tern ctl` command sets a split ratio or targets a split pane by ID:
  - `resize W H` resizes the window viewport, not a pane ([`docs/src/scripts/control.md:214`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/scripts/control.md#L214), [`docs/src/scripts/terminal.md:62-63`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/scripts/terminal.md#L62-L63)).
  - `equalize` evens out all splits in the active tab ([`docs/src/scripts/terminal.md:52`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/scripts/terminal.md#L52)).
  - `size_pane:third|half|two_thirds` (`Session::size_focused`, [`session.rs:2927-2932`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/session.rs#L2927-L2932)) is a keymap/palette action, not a `tern ctl` command, and only handles fixed thirds/halves on the focused pane.
  - And like all `tern ctl` commands, `resize-pane` fails when no local Tern window is attached.
- Only **direct daemon IPC (`Request::SwapLayout`)** can set an arbitrary `Split.ratio` on a specific split/pane without a live window.

### 7.4 Fallback Daemon Socket Path Resolution

> **Correction to Part 1 (§3):** `Env::runtime_dir("Tern")` **lowercases** the app name, so when `$XDG_RUNTIME_DIR` is set (and absolute), the path is **`$XDG_RUNTIME_DIR/tern/daemon.sock`** — lowercase `tern`, not `Tern`.

Verbatim resolution code from [`app/tern/src/daemon/mod.rs:848-878`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/mod.rs#L848-L878), [`app/tern/src/daemon/script.rs:89-99`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/daemon/script.rs#L89-L99), [`app/tern/src/settings.rs:55, 2141-2143`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/settings.rs#L2141-L2143), and [`lib/os/src/user.rs:43-50, 100-102, 136-140, 159-174`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/lib/os/src/user.rs#L136-L140):

```rust
// script.rs:89-99
pub fn socket() -> Option<PathBuf> {
    set("TERN_DAEMON_SOCKET")
        .or_else(|| set("TERN_PANE_SOCKET"))
        .or_else(super::socket_path)
}

// daemon/mod.rs:860-874
pub fn socket_path_in(env: Env<'_>) -> Option<PathBuf> {
    if let Some(path) = env.path(SOCKET_ENV) { return Some(path); }
    if cfg!(windows) {
        let user = env.var("USERNAME")?;
        return Some(PathBuf::from(format!(r"\\.\pipe\tern-{}", user.display())));
    }
    let dir = env
        .runtime_dir("Tern")                              // $XDG_RUNTIME_DIR/tern (absolute only)
        .or_else(|| crate::settings::config_dir_in(env))?; // $TERN_CONFIG_DIR else env.config_dir("Tern")
    Some(dir.join("daemon.sock"))
}
```

When `TERN_DAEMON_SOCKET`, `TERN_PANE_SOCKET`, `TERN_CONFIG_DIR`, and `XDG_RUNTIME_DIR` are all unset:

| Platform | Resolved Socket Path | Source |
| --- | --- | --- |
| **macOS** | `~/Library/Application Support/Tern/daemon.sock` | `CONFIG.library = "Application Support"`, keeps `"Tern"` casing (`user.rs:46, 164-168`) |
| **Linux** | `$XDG_CONFIG_HOME/tern/daemon.sock`, else `~/.config/tern/daemon.sock` | `CONFIG.xdg_default = ".config"`, lowercases `"Tern"` → `"tern"` (`user.rs:48-49, 169-173`) |
| **Windows** | `\\.\pipe\tern-%USERNAME%` (`-admin` appended if elevated and `TERN_DAEMON_SOCKET` unset) | `daemon/mod.rs:851-857, 865-868` |

### 7.5 Tern Default Keybindings vs `t3pane` Defaults

Checked directly against `DEFAULTS` in [`app/tern/src/view/keymap.rs:538-935`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keymap.rs#L538-L935), context guards in [`app/tern/src/view/keys.rs`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keys.rs), and [`docs/src/reference/actions.md`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/docs/src/reference/actions.md).

Notes on modifier mapping (`default_keys`, [`keymap.rs:1519-1554`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keymap.rs#L1519-L1554)):
- Default preset is `KeymapPreset::Tern` ([`settings/keybinds.rs:16-18`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/settings/keybinds.rs#L16-L18)).
- On **macOS / Apple**: `cmd` = `super` (⌘).
- On **Linux / Windows (PC)**: Tern moves unprefixed `cmd+` bindings (`Scope::Tern`) to `ctrl+shift+`, leaving plain `ctrl+` and `super+` free for terminal programs unless marked `pc:`.

| `t3pane` key | Intercepted on macOS? | Intercepted on PC (Linux/Win)? | Tern Default Binding & Terminal-Pane Scoping |
| --- | :---: | :---: | --- |
| `super+k` | **YES** | No | `apple:cmd+k` → `Action::Palette` (global; [`keymap.rs:540`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keymap.rs#L540)). PC palette is `Ctrl+Shift+P`. |
| `super+p` | **YES** | No | `apple:cmd+p` → `Command::OpenFile` (global; [`keymap.rs:849`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keymap.rs#L849)). PC Open File is `Ctrl+F12`. |
| `super+b` | **Conditional** | No | `apple:cmd+b` → `Command::Sidebar` (vertical tabs **only**; passes through with horizontal tabs, [`keys.rs:704`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keys.rs#L704)); also git/markdown/sqlite-only ([`keymap.rs:877-880`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keymap.rs#L877-L880)). PC sidebar is `Ctrl+Alt+Shift+\`. |
| `ctrl+k` | No | No | `editor.delete_to_line_end` only in code/hex/sql/cell editors on Apple (`Win+K` on PC); passes through in terminal panes ([`keys.rs:660-662`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keys.rs#L660-L662)). |
| `ctrl+p` | No | No | Unbound (comment in [`keymap.rs:542`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keymap.rs#L542): *"Ctrl+P is the shell's"*). |
| `ctrl+b` | No | No | `pc:ctrl+b` → `GitKey::NewBranch` (only in git block / Changes / Refs tabs, [`keys.rs:843`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keys.rs#L843)); passes through in terminal panes. *(Note: users with `keymap: "tmux"` bind `ctrl+b` as prefix by default.)* |
| `ctrl+j` | No | No | `pc:ctrl+j` → `CodeChord::JoinLines` (only in code editors, [`keys.rs:660-662`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keys.rs#L660-L662)); passes through in terminal panes. |
| `ctrl+n` | No | No | Unbound on both (`cmd+n` is `Command::NewWindow` on Apple / `Ctrl+Shift+N` on PC). |
| `ctrl+q` | No | No | Unbound on both (`apple:cmd+q` / `pc:alt+f4` is `Command::Quit`). |
| `ctrl+shift+q` | No | **YES** | `pc:ctrl+shift+q` → `Command::CloseTab` (global; [`keymap.rs:609`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keymap.rs#L609)). Apple uses `⌥⌘W`. |
| `alt+w` | No | No | Unbound on both. |
| `alt+t` | No | No | Unbound on both. |
| `alt+shift+f` | No | No | `alt+shift+f` → `Command::FormatDocument` ([`keymap.rs:862`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keymap.rs#L862)), **scoped strictly to `file.is_some_and(Mode::is_text)`** ([`keys.rs:747-749`](https://github.com/stencil-hq/tern/blob/f9b0215221e7351332d9b4a6c0fe959ce7d208ca/app/tern/src/view/keys.rs#L747-L749)) — passes through in terminal panes. |
| `alt+[` | No | No | Unbound on both (`⌘[` / `Ctrl+Shift+[` is `PrevPane`). |
| `alt+]` | No | No | Unbound on both (`⌘]` / `Ctrl+Shift+]` is `NextPane`). |
| `f6` | No | No | Unbound on both. |
| `shift+f6` | No | No | Unbound on both. |

**Key takeaway for `t3pane`:**
- On **macOS**, `super+k`, `super+p`, and (in vertical-tabs mode) `super+b` collide with Tern's defaults — the `alt+*`, `ctrl+*`, and `f6` / `shift+f6` bindings are all completely free in terminal panes.
- On **Linux/Windows**, **only `ctrl+shift+q` collides** with Tern's default `CloseTab` binding. Every other `t3pane` default key passes straight through in terminal panes.
