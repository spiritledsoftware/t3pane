# t3pane

## 0.5.3

### Patch Changes

- [#129](https://github.com/spiritledsoftware/t3pane/pull/129) [`355a4f1`](https://github.com/spiritledsoftware/t3pane/commit/355a4f184f4e22741cb596cfb4dc8dbfbb0990c9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Fix `HerdrAppMuxProvider.focusPane` stale-surface recovery and verified mux, daemon, state, and surface runtime bugs (reattach error handling, Rex constructor env isolation, Zellij pane ID coercion, settings write safety, appState watcher lifecycle, `/project` slash-command parity, project script execution, async/cancelable local git diff and commands, preview URL validation and thread media reset, terminal initial-command timer cleanup, and thread file-path/approval-modifier guards).

- [#127](https://github.com/spiritledsoftware/t3pane/pull/127) [`b4be1e2`](https://github.com/spiritledsoftware/t3pane/commit/b4be1e296d02fcffb10ddcc7aba981b88deb8a92) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Surface command failures cleanly across Pull Requests, Scheduled Tasks, Issues, Overlays, and Thread actions without discarding user drafts on error, and wire inline secret requests to the real `secrets.answerRequest` RPC with masked input and decline support.

- [#132](https://github.com/spiritledsoftware/t3pane/pull/132) [`3385d08`](https://github.com/spiritledsoftware/t3pane/commit/3385d0864db353e522e76ba8d9184692e68ac5cc) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Replace the hand-rolled greedy fuzzy matcher in `src/ui/fuzzy.ts` with `fuzzysort` v4.1.0 (preserving smart-case semantics) for faster picker filtering and multi-term/Unicode-aware matching.

## 0.5.2

### Patch Changes

- [#114](https://github.com/spiritledsoftware/t3pane/pull/114) [`2ef91e5`](https://github.com/spiritledsoftware/t3pane/commit/2ef91e552e5901509e49b7a78c6bc590ec9c6a27) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Coalesce bursty VT100 terminal screen renders with a 16ms leading+trailing scheduler while preserving 0ms idle echo latency.

## 0.5.1

### Patch Changes

- [#102](https://github.com/spiritledsoftware/t3pane/pull/102) [`3a5252b`](https://github.com/spiritledsoftware/t3pane/commit/3a5252b67d79ff44557580491c55e8ef1982835a) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Enable concealed Markdown rendering across Thread, Issues, Pull Requests, Workflows, and Scheduled Tasks Surfaces.

- [#101](https://github.com/spiritledsoftware/t3pane/pull/101) [`2d3dee9`](https://github.com/spiritledsoftware/t3pane/commit/2d3dee96cbf8abb79d089ecc055c075ead7abddb) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align the Connections and Settings surfaces with borderless-interior design rules, fix Settings left-navigation and keybindings text clipping across standard and narrow pane widths, vertically align theme color swatches with an active ANSI-16 indicator, and replace in-pane rounded boxes and `[Bracket]` pill chrome with quiet typographic tabs, inline actions, and left-rail blocks.

- [#96](https://github.com/spiritledsoftware/t3pane/pull/96) [`b56ac89`](https://github.com/spiritledsoftware/t3pane/commit/b56ac89d3e359225264e9696d132eac0c74a498c) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Fix Sidebar Surface focus routing (`Ctrl+B` open-and-focus and `Alt+B` focus), unfocused Thread Surface mode badge, shelves-mode ungrouped thread separator, archive-and-advance selection (`a`), environment filter project-scope preservation (`e`), bottom utility bar padding, and initial workspace project scoping on startup.

- [#99](https://github.com/spiritledsoftware/t3pane/pull/99) [`922e688`](https://github.com/spiritledsoftware/t3pane/commit/922e68805cf5c748ef5f68c10d27bc6467890803) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Fix Telescope picker metadata visibility (file paths in project search, providers in model picker, repositories in PR picker), Go to File initial state and middle-truncated paths, Switch Project thread counts and pluralization, Reasoning Effort full descriptions and active indicator, Select Branch duplicate badge, Command Palette `Close Active Secondary Pane` entry, and Keymap Cheat-Sheet column alignment.

- [#97](https://github.com/spiritledsoftware/t3pane/pull/97) [`9adb3df`](https://github.com/spiritledsoftware/t3pane/commit/9adb3df112c6d984489a4d4676228ec95c4d6dbf) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Focus the Thread Surface composer in INSERT mode when starting a new draft thread, scope reply quotes and attachments per thread/draft, tighten wrapped quick-start action spacing, and avoid duplicating the opening sentence in expanded reasoning traces.

- [#93](https://github.com/spiritledsoftware/t3pane/pull/93) [`87928b8`](https://github.com/spiritledsoftware/t3pane/commit/87928b881c05a8e8d407b8432d4e63b25353b3ab) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Fix Find-in-Thread key isolation in NORMAL mode and make interactive `ask_question` prompts keyboard-complete with an active `INPUT` statusline badge, duplicate option description suppression, and clean work-group summaries.

- [#103](https://github.com/spiritledsoftware/t3pane/pull/103) [`24a2862`](https://github.com/spiritledsoftware/t3pane/commit/24a2862d9e371c77e57c8926bcb280ffc04cc1e4) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Hide vertical scrollbars on non-overflowing scrollable containers across surfaces and overlays so scrollbars only appear when vertical scrolling is available.

- [#98](https://github.com/spiritledsoftware/t3pane/pull/98) [`98a744b`](https://github.com/spiritledsoftware/t3pane/commit/98a744b517398ecd4eb5bfbd1b86277ab83a2982) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Add keyboard filter cycling (`f` for state, `w` for involvement) with inline hints on the Pull Requests and Issues Surfaces, display repository scope in Issues list rows while keeping `o open` unclipped in the detail header, and show a helpful empty state (including a Settings hint when disabled) under Registered Workflow Definitions on the Workflows Surface.

- [#95](https://github.com/spiritledsoftware/t3pane/pull/95) [`a11b71f`](https://github.com/spiritledsoftware/t3pane/commit/a11b71fce66d051cd10784c7d96e21e83d12c665) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Make Single-Pane Shell and secondary Surfaces (`Diffs`, `Files`, `Usage`, `Scheduled Tasks`, `Pull Requests`, `Issues`, `Workflows`, `Terminal`) responsive to their actual rendered pane width so narrow terminals and split layouts avoid crushed columns, colliding toolbars, and wrapped bar charts.

- [#100](https://github.com/spiritledsoftware/t3pane/pull/100) [`8f6609b`](https://github.com/spiritledsoftware/t3pane/commit/8f6609b76fbf8cb7075e5ba422770ccbb88974b2) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Fix Thread Surface header truncation, powerline statusline overflow budgeting, and floating overlay collisions between `↓ Latest`, `ToastStack`, and `WhichKeyBar`.

## 0.5.0

### Minor Changes

- [#80](https://github.com/spiritledsoftware/t3pane/pull/80) [`8ae34f2`](https://github.com/spiritledsoftware/t3pane/commit/8ae34f2c57f5e48725c06ccb365230256053831b) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Implement the OSC 7501 Program Status Protocol so multiplexers such as Rex and herdr display live working, blocked (`permission`, `question`, `auth`), completed, error, and idle indicators across native split panes, pinned/peer-linked thread panes, and direct single-pane mode, with clean teardown clearing.

- [#82](https://github.com/spiritledsoftware/t3pane/pull/82) [`43016d6`](https://github.com/spiritledsoftware/t3pane/commit/43016d61a2659886a3919bba7edbcbc8ba5bc83a) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Add a Telescope-style Project Switcher (`Alt+O` / `<leader> o` / sidebar `Shift+P` or `Shift+F` / `/project`) with live project previews, draft retargeting, and automatic project thread filtering when launching or reattaching `t3pane` inside a project directory or git worktree.

### Patch Changes

- [#77](https://github.com/spiritledsoftware/t3pane/pull/77) [`7152855`](https://github.com/spiritledsoftware/t3pane/commit/7152855f126b25bd86f153b605acfbad07fa94c0) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Fix Rex native terminal pane splits failing with `--interactive requires a command run through a shell` by omitting `--interactive` when opening a default shell split.

- [#79](https://github.com/spiritledsoftware/t3pane/pull/79) [`222115e`](https://github.com/spiritledsoftware/t3pane/commit/222115ebd76d79d37b6820e999d380666b3c5de5) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Keep the thread transcript locked to the bottom while an agent is working or streaming across INSERT, NORMAL, and read-only linked modes, while still yielding when the user scrolls up and re-locking on `G`, Jump-to-Latest, prompt submission, or thread switch.

## 0.4.1

### Patch Changes

- [#74](https://github.com/spiritledsoftware/t3pane/pull/74) [`4d67b09`](https://github.com/spiritledsoftware/t3pane/commit/4d67b097cdd3d8a5391d8b047654a1d27567c10d) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Extract themed `TextInput` primitive in `Primitives.tsx` and migrate all surface inputs to prevent light-theme focused and placeholder contrast regressions.

## 0.4.0

### Minor Changes

- [#68](https://github.com/spiritledsoftware/t3pane/pull/68) [`be178d0`](https://github.com/spiritledsoftware/t3pane/commit/be178d0ddb4c07f83f4cd80b61d693948bce6d12) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Add first-class Tern v1 (`stencil.so/tern`) pane provider with auto-detection, `--mux tern`, direct daemon protobuf IPC for atomic splits/ratios/focus/close, native Tern login shell splits, and the `mux.tern` keybinding context key.

## 0.3.0

### Minor Changes

- [#45](https://github.com/spiritledsoftware/t3pane/pull/45) [`87c0f77`](https://github.com/spiritledsoftware/t3pane/commit/87c0f7749af2befc77105713d1725f49c9639a19) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Open the thread info pane as a top-right floating pane above the main thread pane (using native floating panes in Rex, Zellij, and tmux 3.7+, and an in-pane top-right floating popover in Herdr, Herdr App, tmux < 3.7, and single-pane mode) with toggle and Esc/q dismissal matching T3 Code.

### Patch Changes

- [#66](https://github.com/spiritledsoftware/t3pane/pull/66) [`0f7b35c`](https://github.com/spiritledsoftware/t3pane/commit/0f7b35ce289a3111e1d07c3ddcda21bfc584defa) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Surface environment connection phases (`Connecting`, `Reconnecting`, `Offline`) on active and waiting threads without spinning, and align per-thread OSC pane titles and desktop notifications with T3 Code's status semantics.

- [#67](https://github.com/spiritledsoftware/t3pane/pull/67) [`4efc481`](https://github.com/spiritledsoftware/t3pane/commit/4efc48163e127c3d8238daa1c7f93e7fba43a4bf) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align thread execution running state, follow-up steering/queue downgrade, queued follow-up management, stop/interrupt handling, checkpoint revert eligibility, plan statusline toggling, and pinned split-pane thread targeting with T3 Code.

- [#47](https://github.com/spiritledsoftware/t3pane/pull/47) [`c2b5ea5`](https://github.com/spiritledsoftware/t3pane/commit/c2b5ea55817d90f1a72c0dfe2158f91f350d06c8) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Fix new-thread worktree launches and honor server/project default model selection on new threads in the TUI.

- [#59](https://github.com/spiritledsoftware/t3pane/pull/59) [`5886f2e`](https://github.com/spiritledsoftware/t3pane/commit/5886f2e27b830d7b1f2db4dc2fb420ef1a8fa840) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align pending user-input and approval request handling in ThreadSurface with T3 Code: sort pending requests oldest-first, submit option values instead of labels, seed and reset user-input drafts per request/thread, enforce required/minSelections and dismissible/resumable guards, surface RPC failure toasts, gate non-live approvals, and decline live approvals before dispatching a redirect prompt.

- [#65](https://github.com/spiritledsoftware/t3pane/pull/65) [`2dabdc1`](https://github.com/spiritledsoftware/t3pane/commit/2dabdc144087b4c5281f3c64d41f13d0ec34e352) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align Pull Requests, Scheduled Tasks, Diffs, Files, and Issues surface state with T3 Code: distinguish all 7 PR check statuses, surface AI Review Guide stale/rewriting/failed states, include overview threads, gate PR merge methods and lifecycle actions on capabilities and permissions, preserve URL-keyed PR selection while resetting composers on switch, show blocked-by-policy scheduled tasks with sub-minute second formatting and validated schedule input, avoid querying thread diffs without checkpoints, separate Files cursor vs active highlights with stale selection reset across workspace changes, and clamp Issues selection while closing comment drafts on issue switch.

- [#64](https://github.com/spiritledsoftware/t3pane/pull/64) [`9757115`](https://github.com/spiritledsoftware/t3pane/commit/9757115905ab614834bd3df192027ddf8d492522) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align sidebar shelf sorting, pinned thread groups, PR badges and copy commands, snooze/archive guards with one-shot wake timer, and row timestamps/durations with T3 Code.

- [#49](https://github.com/spiritledsoftware/t3pane/pull/49) [`699678e`](https://github.com/spiritledsoftware/t3pane/commit/699678e3c1aa6b322023a253cf53839bb2c9f148) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Show threads with running subagents or awaited background work as "Waiting" in the sidebar instead of "Done", matching the T3 Code GUI app.

- [#61](https://github.com/spiritledsoftware/t3pane/pull/61) [`cd79000`](https://github.com/spiritledsoftware/t3pane/commit/cd79000887fad2ac1b41741eba476bb0bdf1a3ce) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Sync thread visit tracking on view, share cross-thread status context across surfaces, align read-toggle and settled/plan-mode parity with T3 Code, and scope multi-environment actions accurately.

- [#63](https://github.com/spiritledsoftware/t3pane/pull/63) [`4bac4c5`](https://github.com/spiritledsoftware/t3pane/commit/4bac4c50b6800beb4b095d828640ff9b7cd55bd8) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align transcript filtering, notification and resolved Q&A rendering, subagent status and remote child opening, work-item status handling, assistant fork guards, and 0-token context window meter with T3 Code.

- [#62](https://github.com/spiritledsoftware/t3pane/pull/62) [`907a0f8`](https://github.com/spiritledsoftware/t3pane/commit/907a0f8132668cd808e768ba8f65afcfb1a6213b) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align the Usage surface with T3 Code for rolling 24h and DST-safe multi-day windows, local-timezone hourly bucketing, full-window sparklines, configured model filters, physical source deduplication, unknown model cost display, and provider limit pool rules.

- [#60](https://github.com/spiritledsoftware/t3pane/pull/60) [`8a5cfb6`](https://github.com/spiritledsoftware/t3pane/commit/8a5cfb6cbdcdc5b52703ca765c88364913e64d3e) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align Workflows, Connections, and Settings surfaces with T3 Code client-runtime state: use workflow grouping/status helpers and linked-thread environment IDs in Workflows, use `presentConnectionState` and `peerLinkHealth` in Connections, and align server setting defaults, provider status badges, and archived-thread list clamping in Settings.

## 0.2.0

### Minor Changes

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Add configurable TUI keybindings (`~/.t3/userdata/tui-keybindings.json`), customizable Leader Key, Keymap Cheatsheet, interactive keybinding editor in Settings, and full GUI command parity ([#7](https://github.com/spiritledsoftware/t3pane/issues/7)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Add TUI UX upgrades: fuzzy match highlights in pickers, live theme preview, context window meter, inline diffs in thread turns, and btop/diffnav-inspired visuals across Diffs, Files, Thread, and Usage surfaces ([#4](https://github.com/spiritledsoftware/t3pane/issues/4)).

### Patch Changes

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Align Keymap Cheatsheet prefix shadowing with live sequence stepping and reject bare Escape continuation chords ([#22](https://github.com/spiritledsoftware/t3pane/issues/22)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Canonicalize Key Sequence matching and reorder upserted keybinding rules to preserve precedence ([#31](https://github.com/spiritledsoftware/t3pane/issues/31)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Clamp `VtScreen` scrollback viewport offset when scrollback shrinks or alt-screen activates ([#21](https://github.com/spiritledsoftware/t3pane/issues/21)).

- [#41](https://github.com/spiritledsoftware/t3pane/pull/41) [`e405ffb`](https://github.com/spiritledsoftware/t3pane/commit/e405ffb262fc8a4efecbabadfd58595d5fe143df) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Wire the `$` skill picker popover, on-demand workspace skill refresh, and prompt history cursor preservation in the thread composer ([#37](https://github.com/spiritledsoftware/t3pane/issues/37)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Persist profile, credential, and token updates in local storage and isolate prefix deletes from wildcard collisions ([#19](https://github.com/spiritledsoftware/t3pane/issues/19)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Serialize native multiplexer surface lifecycle, fix float fallback, and reset single-pane maximize and focus state ([#20](https://github.com/spiritledsoftware/t3pane/issues/20)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Copy retained attach protocol chunks, validate resize dimensions, and decode UTF-8 incrementally across frame boundaries ([#30](https://github.com/spiritledsoftware/t3pane/issues/30)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Harden daemon Unix socket frame handling and early-disconnect teardown ([#17](https://github.com/spiritledsoftware/t3pane/issues/17)).

- [#38](https://github.com/spiritledsoftware/t3pane/pull/38) [`191d3ba`](https://github.com/spiritledsoftware/t3pane/commit/191d3ba0050cde1ddf7cf707a63fb106745e8c24) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Harden unified diff parsing for CRLF line endings, commit preambles, git-quoted paths, ` b/` paths, `copy` headers, and bounded hunk line counts.

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Collect panes from the `layouts` fallback in herdr's `listPanes` ([#34](https://github.com/spiritledsoftware/t3pane/issues/34)).

- [#40](https://github.com/spiritledsoftware/t3pane/pull/40) [`e5364db`](https://github.com/spiritledsoftware/t3pane/commit/e5364db8c846ae109605c99d5e70438562cfae52) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Hide subagent, side-chat, workflow-step, live-parent delegated, and in-scope departed handoff threads from the main sidebar and thread pickers while preserving direct subagent pane lookups and ancestor row highlighting.

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Preserve existing TUI settings when patching with an invalid Leader Key or undefined patch fields ([#32](https://github.com/spiritledsoftware/t3pane/issues/32)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Restore draft entries when navigating back and forward through thread history ([#18](https://github.com/spiritledsoftware/t3pane/issues/18)).

- [#36](https://github.com/spiritledsoftware/t3pane/pull/36) [`604f732`](https://github.com/spiritledsoftware/t3pane/commit/604f7329dd95115fc5913b5ad5f28df00f2cfea9) Thanks [@ian-pascoe](https://github.com/ian-pascoe)! - Serialize and guard `VirtualTtyConnection` external command suspension and socket close teardown ([#33](https://github.com/spiritledsoftware/t3pane/issues/33)).
