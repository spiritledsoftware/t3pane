# ADR 0001: Runtime, Upstream Reuse, and Multi-Renderer Topology

- **Status:** Accepted (validated via Phase 0 spike)
- **Date:** 2026-12-19

## Context

`t3pane` is a full-parity terminal UI for T3 Code that connects directly to the existing `t3code` server (`t3 serve` local daemon, remote hosts, and linked environments) and supports both single-pane rendering (`--single` / plain terminal) and `neopane`-style native multiplexer panes (Rex, herdr, herdr-app, tmux, zellij).

Before building the application, we needed to validate two critical architectural hypotheses:
1. Whether `@opentui/core@0.9.19` + `@opentui/solid@0.9.19` can safely host multiple concurrent renderers in a single Bun daemon process (one renderer per native multiplexer surface) with zero cross-bleed in ANSI output, keyboard input, focus/blur, resize, focused `<input>` controls, and dynamic teardown/remount.
2. Whether Bun 1.5.0 can directly import upstream `@t3tools/contracts`, `@t3tools/client-runtime`, and `@t3tools/shared` from the `vendor/t3code` submodule, discover and authenticate to the live local `~/.t3` server, and stream live `ServerConfig` + `OrchestrationV2ShellSnapshot` without reimplementing wire framing or state projections.

## Spike Findings

### 1. Multi-Renderer Isolation (`spike/multi-renderer.tsx`)
Validated in Bun 1.5.0 with `@opentui/core@0.9.19`, `@opentui/solid@0.9.19`, and `solid-js@1.9.12`:
- `@opentui/core` natively supports remote/multi-renderer sessions: when `stdout !== process.stdout`, `CliRenderer` automatically enables `remote: true`, enforces per-stream ownership leases (`streamOwners`), and spawns an isolated `NativeSession` per stream.
- `@opentui/solid` is fully context-scoped (`createElement` reads Solid's `RenderableContext` / `RendererContext`, with no module-global renderer singleton).
- Configuring each surface renderer with `{ remote: true, exitOnCtrlC: false, exitSignals: [], consoleMode: "disabled", externalOutputMode: "passthrough", openConsoleOnError: false }` prevents any surface from hijacking process signals or global stdout.
- All 8 spike checks passed:
  - Distinct ANSI frames with zero cross-bleed.
  - Isolated keyboard routing across concurrent renderers and dynamic `<input>` widgets.
  - Instant cross-pane fanout from shared reactive state (differential cell updates).
  - Independent `requestResize(cols, rows)` and `onResize` dispatch.
  - Independent terminal focus/blur (`CSI I` / `CSI O`) dispatch.
  - Unix domain socket round-trip ready for daemon ↔ attach framing.
  - Clean teardown of one renderer leaves sibling renderers healthy; new renderers can mount dynamically afterward.
- Caveat noted: `@opentui/solid`'s `mountSolidRoot` attaches the default global timeline `engine` to the most recently mounted renderer; components requiring animation timelines should pass `useTimeline` (which uses `getTimelineEngine(renderer)` per-renderer) or `onAnimationTick` (which binds to `useRenderer()`).

### 2. Upstream `@t3tools/client-runtime` Connectivity (`spike/live-t3-connect.ts`)
Validated in Bun 1.5.0 against the live local T3 Code server (`0.1.18-nightly.20261219.6465` at `http://127.0.0.1:3773`):
- Listing `@t3tools/client-runtime`'s transitive workspace packages under `package.json` `workspaces.packages` + matching `workspaces.catalog` (with `effect@4.2.0` override) allows direct typed TypeScript imports without modifying `vendor/t3code` or pulling in Electron/React Native/native desktop dependencies.
- `gt-i18n` must be initialized once at daemon boot via `initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) })` before building `Connection.layerWithOptions`.
- Local server discovery reads `~/.t3/userdata/server-runtime.json`; local authentication obtains a scoped bearer session via `t3 auth session issue --json` (or `--token` / pairing / remote credentials).
- Full connection lifecycle (`available -> preparing -> opening -> synchronizing -> connected`) completed in ~67ms, streaming live `ServerConfig` (9 providers) and `OrchestrationV2ShellSnapshot` (22 projects, 50 threads, seq 1505093) with zero protocol errors and clean `AtomRegistry` disposal.
- Using TypeScript 7.1.2 (`tsc --noEmit`) with `mdast-util-math` type augmentation yields zero errors across our code and imported `vendor/t3code` sources in <1s.

### 3. Fast Attach Hot Path
- Moving `@opentui/solid/preload` to `[test]` only in `bunfig.toml` keeps `t3pane attach` cold startup at ~60ms (vs ~234ms when preloading Babel globally). The daemon dynamically imports `@opentui/solid/preload` right before importing TSX surfaces.

## Decision

**Adopt Option A (Single Daemon, Multi-Renderer):**
1. One `t3pane` daemon process owns the single `@t3tools/client-runtime` `AtomRegistry`, TUI platform persistence/discovery/auth layer, multiplexer pane-provider orchestration, and one `@opentui/solid` `CliRenderer` per active surface.
2. Each native multiplexer pane executes `t3pane attach --surface <id>` — a zero-dependency raw TTY <-> Unix domain socket client (~60ms spawn, tiny RSS).
3. All UI surfaces are written as composable SolidJS components that can mount either as standalone remote renderers (native split-pane mode) or inside `SinglePaneShell` (`--single` / plain terminal mode).

## Consequences
- Zero cross-process state serialization or RPC duplication between panes: selecting a thread in the Sidebar pane updates the Thread, Diff, and PR panes in the same microtask via shared reactive atoms.
- Every native pane inherits full OpenTUI capabilities (`<markdown>`, `<code>` tree-sitter highlighting, `<diff>`, `<textarea>`, `<scrollbox stickyScroll>`, `<image>` Kitty graphics, OSC 8 links, mouse + Kitty keyboard protocol).
- Option B fallback is not needed.
