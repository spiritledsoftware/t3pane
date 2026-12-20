# t3pane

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
