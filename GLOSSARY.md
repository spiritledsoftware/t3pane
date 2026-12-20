# t3pane

Terminal-native client for T3 Code that renders workspace views inside native terminal multiplexer panes or a single-pane shell.

## Language

**Surface**:
A standalone T3 Code view—such as the thread transcript, sidebar, diff viewer, or embedded terminal—mounted either in its own **Native Pane** or inside the single-pane shell.
_Avoid_: Panel, tab, window, TSP surface

### Multiplexers

**Pane Provider**:
An integration that detects a host terminal multiplexer and manages **Native Panes** for `t3pane` **Surfaces**.
_Avoid_: Backend, driver, mux adapter

**Native Pane**:
A host-managed terminal split or floating container created and focused by a **Pane Provider** to display a **Surface**, shell, or editor.
_Avoid_: Block, tile, sheet, pane window

### Keybindings

**Command**:
A named, invocable capability in `t3pane`, drawn either from the shared T3 Code command set or from TUI-only capabilities.
_Avoid_: Action, handler

**Chord**:
A single keypress combined with zero or more modifier keys.
_Avoid_: Shortcut, hotkey, keystroke

**Key Sequence**:
An ordered series of one to four **Chords** that triggers or unbinds a **Command**.
_Avoid_: Shortcut, leader chord, combo

**Leader Key**:
A single user-configurable **Chord** (bare key or modifier combo) referenced symbolically as `<leader>` inside **Key Sequences** so remapping it relocates all leader bindings at once.
_Avoid_: Leader binding

**Chord Prefix**:
Any leading subsequence of **Chords**—such as the expanded **Leader Key**, `g`, or a nested sequence—that begins one or more longer active **Key Sequences**, holding input until the next **Chord** resolves or cancels the sequence.
_Avoid_: Leader prefix, prefix key, modal leader

**Keybinding Rule**:
An association from a **Key Sequence**—optionally guarded by a **When Expression**—either to a **Command** or to an explicit unbind that suppresses earlier rules matching that sequence or its extensions.
_Avoid_: Binding, mapping, shortcut entry

**Context Key**:
A named boolean condition describing the current workspace, **Surface** focus, input mode, platform, **Leader Key** readiness, or terminal multiplexer state.
_Avoid_: Flag, predicate key, focus state

**When Expression**:
A boolean formula over **Context Keys** that determines whether a **Keybinding Rule** is active for a given keypress.
_Avoid_: When clause, guard, condition string
