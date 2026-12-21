# Coding Standards

Review checklist for recurring OpenTUI + SolidJS pitfalls in `t3pane` that `tsc` and `oxlint` do not catch.

Terminology follows [`GLOSSARY.md`](./GLOSSARY.md) (**Surface**, **Native Pane**, **Chord**, **Key Sequence**, **Chord Prefix**, **Command**, **Context Key**, **When Expression**).

---

## 1. `@opentui/solid` `useKeyboard` & Shared `EventEmitter`

### 1.1 `preventDefault()` does not stop sibling listeners

- **What fails**: Calling `key.preventDefault()` in one `useKeyboard` callback does not prevent other mounted `useKeyboard` callbacks from executing for the same keypress.
- **Why**: All `useKeyboard` hooks subscribe to the renderer's single shared `EventEmitter` (`renderer.keyInput`). `preventDefault()` only flips `key.defaultPrevented = true`; it does not stop propagation. Global **Key Sequence** dispatch attaches via `renderer.keyInput.prependListener("keypress", ...)` in `T3UiProvider` so it runs before child **Surface** listeners.
- **Preferred pattern**: Guard the top of every **Surface** `useKeyboard` listener on `key.defaultPrevented`, active **Chord Prefixes**, and focus/overlay state:

```tsx
useKeyboard((key) => {
  if (key.defaultPrevented || ui.pendingChords().length > 0) return;
  if (!isFocused() || ui.appState.overlay().kind !== "none") return;
  // ...
});
```

### 1.2 Bare-key **Surface** `useKeyboard` branches must guard modifiers

- **What fails**: Checking `key.name === "j"` or `key.name === "a"` without checking modifiers lets modified **Chords** (e.g., `Ctrl+J`, `Alt+A`, `Cmd+A`) accidentally trigger bare-key **Surface** behavior.
- **Why**: OpenTUI populates `key.name` with the base key even when modifier flags (`ctrl`, `option`, `meta`, `super`) are active.
- **Preferred pattern**: Guard bare-key branches with `!key.ctrl && !key.option && !key.meta && !key.super` (or bail early on any modifier):

```tsx
const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
if (noModifiers && key.name === "j") {
  key.preventDefault();
  // ...
}
```

### 1.3 Standalone-only **Surface** `useKeyboard` branches must check `props.standalone`

- **What fails**: A **Surface** that handles shell-level **Chords** unconditionally double-fires when mounted inside `SinglePaneShell` alongside global keybinding dispatch (`T3UiProvider` / `useGlobalShortcuts`).
- **Why**: In a standalone **Native Pane**, the **Surface** owns pane-local navigation; inside `SinglePaneShell`, global keybinding dispatch already handles those **Commands**. Because `EventEmitter` notifies every listener, both fire unless gated.
- **Preferred pattern**: Gate standalone-only **Chord** handling with `props.standalone`:

```tsx
if (props.standalone && noModifiers && key.name === "q") {
  key.preventDefault();
  // standalone-only behavior
}
```

---

## 2. SolidJS Reactivity

### 2.1 `<Show when={...}>` without `keyed` skips truthy-to-truthy swaps

- **What fails**: When a `<Show when={selectedEntry()?.preview}>` switches from one truthy object to a different truthy object (e.g., moving between items in a preview pane), the child callback does not re-execute and renders stale content.
- **Why**: Without `keyed`, SolidJS `<Show>` memoizes the condition as a boolean (`Boolean(when)`); swapping one truthy reference for another does not change `true -> true`, so the render function runs only once.
- **Preferred pattern**: Pass `keyed` whenever the child subtree depends on the identity of the truthy value (or read the value through a reactive accessor inside the child):

```tsx
<Show when={selectedEntry()?.preview} keyed fallback={<text fg={c().textMuted}>No preview.</text>}>
  {(preview) => <LivePreview preview={preview} />}
</Show>
```

### 2.2 Eager signal reads inside `<For>` freeze spinners and themes

- **What fails**: Animated Braille spinners (`useSpinnerFrame`), live clocks (`useElapsedClock`), or theme colors (`ui.theme().colors`) freeze at their initial value inside `<For>` rows.
- **Why**: SolidJS runs a `<For>` item callback once per item reference to build its DOM/TUI subtree. Evaluating a signal eagerly into a local `const` in the callback body captures a snapshot outside any reactive tracking scope.
- **Preferred pattern**: Read reactive signals lazily inside JSX expressions or child accessors so SolidJS tracks them per-expression:

```tsx
// Avoid: freezes at initial render
<For each={items()}>
  {(item) => {
    const frame = spinnerFrame();
    const color = c().accent;
    return <text fg={color}>{frame} {item.title}</text>;
  }}
</For>

// Preferred: tracks reactively on every tick and theme change
<For each={items()}>
  {(item) => (
    <text fg={c().accent}>
      {spinnerFrame()} {item.title}
    </text>
  )}
</For>
```

### 2.3 Separate store-sync `createEffect` from one-time key-switch resets

- **What fails**: Resetting transient UI state (e.g., prompt history cursor, trigger menu state, or scroll position) inside the same `createEffect` that syncs a reactive store (e.g., `draftTexts`) wipes transient state on every keypress or store update.
- **Why**: `createEffect` tracks every signal read during its execution. Reading both `draftKey()` and `ui.appState.getDraftText(key)` in one effect re-runs the entire body whenever the draft text changes, not just when the active key switches.
- **Preferred pattern**: Isolate one-time resets in a dedicated `createEffect(on(key, ...))` and keep continuous store synchronization in its own effect:

```tsx
// One-time reset ONLY when switching threads/drafts
createEffect(
  on(draftKey, () => {
    setHistoryCursor(null);
    setScrolledAboveBottom(false);
  }),
);

// Continuous store sync
createEffect(() => {
  const saved = ui.appState.getDraftText(draftKey());
  if (untrack(composerText) !== saved) {
    setComposerText(saved);
  }
});
```

---

## 3. OpenTUI Inline Text Styling

### 3.1 Prefer row `<box>` + `<text fg={...}>` over `<span fg={...}>`

- **What fails**: Styling inline text runs with `<span fg={c().accent}>` drops the foreground color (and fails type-checking or silently renders unstyled depending on props).
- **Why**: OpenTUI's `SpanProps` omits `fg`; foreground color styling is supported on `<text>`, not `<span>`.
- **Preferred pattern**: Compose multi-colored inline segments with a zero-gap horizontal `<box>` and `<text fg={...}>` children:

```tsx
<box flexDirection="row" gap={0}>
  <text fg={c().accent}>{prefix}</text>
  <text fg={c().text}>{label}</text>
</box>
```

---

## 4. Themed Input Contrast

### 4.1 Prefer the shared themed `TextInput` primitive over raw `<input>`

- **What fails**: Raw OpenTUI `<input>` elements render with low-contrast or unreadable text and placeholders on light themes and ANSI-16 palettes.
- **Why**: OpenTUI's `<input>` defaults to hardcoded `#FFFFFF` text and `#666666` placeholder colors unless all five color props (`textColor`, `focusedTextColor`, `backgroundColor`, `focusedBackgroundColor`, `placeholderColor`) are explicitly supplied on every instance.
- **Preferred pattern**: Use the shared themed `TextInput` primitive from `src/ui/components/Primitives.tsx` (tracked in #8), which binds all five color props from `useT3Ui().theme().colors` while allowing per-instance overrides. If a raw `<input>` is temporarily unavoidable before migration, all five theme-bound color props must be passed explicitly:

```tsx
<TextInput
  value={query()}
  placeholder="Filter..."
  focused={filterFocused()}
  onInput={setQuery}
/>
```
