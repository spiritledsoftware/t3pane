# Tern Pane Provider Transport and Scope

`t3pane`'s Tern **Pane Provider** (`src/mux/providers/tern.ts`) speaks Tern's local daemon protobuf IPC directly over `$TERN_DAEMON_SOCKET` / `$TERN_PANE_SOCKET` (falling back to Tern's platform socket path) using a zero-dependency proto3 codec (`src/mux/providers/ternProto.ts`) and short-lived per-operation connections, sets `nativeFloats: false` so overlays use `t3pane`'s in-pane modal fallback, and excludes Tern Surface Protocol (TSP), Workplane canvas sheets, and non-PTY Tern blocks.

## Considered Options

- **CLI-only (`tern split`, `tern move`, `tern focus`, `tern close`, `tern ls --json`, `tern ctl focus`)**: Rejected because `tern split` hardcodes 50/50 split ratios (preventing a 22% initial sidebar), requires two subprocesses (`split` + `move`, causing a right-then-left layout flash) for `left`/`up` splits, and routes `argv` through the user's shell (`$SHELL -c`).
- **CLI + `tern ctl resize-pane` hybrid**: Rejected because `tern ctl resize-pane` only nudges the currently focused pane by a hardcoded `±5%` step (`RESIZE_STEP = 0.05`) and fails whenever no local Tern window is attached.
- **Tern Picture in Picture (PiP) for `nativeFloats: true`**: Rejected because PiP panes only anchor to corners (`tl|tr|bl|br`) of an owner split leaf in CSS pixels with no centered anchor and no terminal-cell or fractional window bounds, making them a poor fit for `t3pane`'s centered overlays (Command Palette, pickers, prompts) and cell-sized popovers.
- **Persistent socket connection / npm protobuf library**: Rejected because `MuxProvider` has no `dispose()` hook (risking idle FDs, CLI-exit hangs, and background broadcast draining), local-socket setup is sub-millisecond, and a minimal hand-rolled codec avoids adding runtime bundle weight to `bun build --compile` for ~7 request / ~8 reply message kinds.

## Consequences

- `openSplit` and `openShell` achieve first-class layout parity on frame 1: exact `Split.ratio`, atomic `left`/`up` placement with zero flash, direct `Spawn(program, args[])` without shell quoting (`program: ""` invokes Tern's configured `login_shell`), and CAS `SwapLayout` retries with `Kill` cleanup on failure.
- `TernMuxProvider` depends on Tern's documented append-only protobuf wire tags (`proto/daemon.proto`, gating on `Welcome.version >= 62` for `SwapLayout`) and disk-persisted `Structure` JSON (`daemon.state`), mutating parsed `Structure` objects in-place to preserve unknown fields written by newer Tern builds.
- `focusDirection` uses `Request::Control` (`focus left|right|up|down`) when a local Tern window is attached and falls back to geometric split-tree neighbor resolution via `SwapLayout` for remote/web/headless sessions.
- Overlays and Thread Info fall back cleanly to in-pane modals/popovers, matching `herdr` and `herdr-app`.
