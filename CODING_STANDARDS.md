# Coding Standards

Review checklist for recurring OpenTUI + SolidJS pitfalls and UI conventions in `t3pane`.

Terminology follows [`GLOSSARY.md`](./GLOSSARY.md) (**Surface**, **Native Pane**, **Chord**, **Key Sequence**, **Chord Prefix**, **Command**).

---

## 1. `@opentui/solid` `useKeyboard` & Shared `EventEmitter`

### 1.1 `preventDefault()` does not stop sibling listeners

- **What fails**: Calling `key.preventDefault()` in one `useKeyboard` callback does not prevent other mounted `useKeyboard` callbacks from executing for the same keypress.
- **Why**: All `useKeyboard` hooks subscribe to the renderer's single shared `EventEmitter` (`renderer.keyInput`). `preventDefault()` only flips `key.defaultPrevented = true`; it does not stop propagation. Global **Key Sequence** dispatch (`handleGlobalKeypress` in `src/ui/context.tsx`) attaches via `renderer.keyInput.prependListener("keypress", handleGlobalKeypress)` in `T3UiProvider` so it runs before child **Surface** listeners and marks handled events with `key.preventDefault()`.
- **Preferred pattern**: Guard the top of every **Surface** `useKeyboard` listener on `key.defaultPrevented`, active **Chord Prefixes**, whether the **Surface** is focused, and whether no overlay is active:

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

### 1.3 Mode-specific **Surface** `useKeyboard` branches must gate on `props.standalone`

- **What fails**: A **Surface** that handles standalone-only or `SinglePaneShell`-only **Chords** unconditionally fires in the wrong mounting mode, colliding with shell navigation or duplicating a **Command** across modes.
- **Why**: `mountSurface` (`src/ui/mountSurface.tsx`) wraps **both** `SinglePaneShell` and standalone **Native Panes** in `T3UiProvider`, so global `prependListener` dispatch (`handleGlobalKeypress`) runs in both modes (and relies on `key.preventDefault()` plus §1.1's `key.defaultPrevented` check to prevent double-firing). However, some **Surface**-local **Chords** apply only in a standalone **Native Pane** (e.g., `OverlaySurface` cycling appearance in standalone `theme-picker` mode) or only inside `SinglePaneShell` (e.g., `SidebarSurface` handling `Tab` to switch focus to the main region).
- **Preferred pattern**: Gate standalone-only branches on `props.standalone` and `SinglePaneShell`-only branches on `!props.standalone`:

```tsx
// Standalone Native Pane only (e.g., OverlaySurface.tsx)
if (props.standalone && !key.ctrl && !key.super && (key.option || key.meta) && key.shift && key.name.toLowerCase() === "a") {
  key.preventDefault();
  void ui.dispatchCommand("appearance.cycle");
  return;
}

// SinglePaneShell only (e.g., SidebarSurface.tsx)
if (key.name === "tab" && !props.standalone) {
  key.preventDefault();
  ui.appState.setFocusedRegion("main");
  return;
}
```

### 1.4 Multiplex `CliRenderer` `EventEmitter` listeners per renderer

- **What fails**: Calling `renderer.on(...)` or `useTerminalDimensions()` directly inside repeated components or multiple mounted **Surfaces** triggers Node/Bun's `MaxListenersExceededWarning` (and duplicates listener work) once more than 10 instances attach to the same `CliRenderer`.
- **Why**: `CliRenderer` extends `EventEmitter` with `defaultMaxListeners = 10`. Each `useTerminalDimensions()` call attaches a `"resize"` listener to the shared `CliRenderer`, and each per-component `renderer.on("capabilities", ...)` (or other event) call adds another listener on the same emitter—quickly exceeding 10 across repeated transcript items or multi-**Surface** layouts.
- **Preferred pattern**: Multiplex subscriptions per `CliRenderer` instance using a ref-counted `WeakMap<CliRenderer, ...>` subscriber set (see `subscribeRendererHyperlinks` in `src/ui/components/MarkdownView.tsx`), or share a single subscription through a provider signal (such as `PaneWidthProvider` / `usePaneWidth` in `src/ui/paneWidth.tsx` or `T3UiProvider`) rather than calling `renderer.on(...)` or `useTerminalDimensions()` per mounted component or **Surface**:

```tsx
// Ref-counted per-renderer fan-out (see src/ui/components/MarkdownView.tsx)
const subscriptions = new WeakMap<
  CliRenderer,
  { subscribers: Set<(supported: boolean) => void>; onCapabilities: (caps?: { hyperlinks?: boolean }) => void }
>();

function subscribeRendererHyperlinks(renderer: CliRenderer, notify: (supported: boolean) => void): () => void {
  let entry = subscriptions.get(renderer);
  if (!entry) {
    const subscribers = new Set<(supported: boolean) => void>();
    const onCapabilities = (caps?: { hyperlinks?: boolean }) => {
      const supported = caps?.hyperlinks === true;
      for (const subscriber of subscribers) subscriber(supported);
    };
    entry = { subscribers, onCapabilities };
    subscriptions.set(renderer, entry);
    renderer.on("capabilities", onCapabilities);
  }
  entry.subscribers.add(notify);
  return () => {
    const current = subscriptions.get(renderer);
    if (!current) return;
    current.subscribers.delete(notify);
    if (current.subscribers.size === 0) {
      renderer.off("capabilities", current.onCapabilities);
      subscriptions.delete(renderer);
    }
  };
}

// Shared provider signal instead of per-component useTerminalDimensions() (see src/ui/paneWidth.tsx)
const width = usePaneWidth(); // falls back to useTerminalDimensions() only in standalone Native Panes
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

- **What fails**: Styling inline text runs with `<span fg={c().accent}>` fails type-checking and does not apply a foreground color.
- **Why**: `@opentui/solid`'s `SpanProps` omits `fg` at the TypeScript level; foreground color styling is supported on `<text>`, not `<span>`.
- **Preferred pattern**: Follow the repo convention of composing multi-colored inline segments with a zero-gap horizontal `<box>` and `<text fg={...}>` children:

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
- **Why**: OpenTUI's `<input>` (`TextareaRenderable`) defaults `textColor` to `#FFFFFF` and `placeholderColor` to `#666666` (with focused colors falling back to the base props when omitted), leaving text and placeholders mismatched unless all five color props (`textColor`, `focusedTextColor`, `backgroundColor`, `focusedBackgroundColor`, `placeholderColor`) are explicitly bound to the active theme.
- **Preferred pattern**: Use the shared themed `TextInput` primitive from `src/ui/components/Primitives.tsx` (tracked in #8), which binds all five color props from `useT3Ui().theme().colors` while allowing per-instance overrides. If a raw `<input>` is temporarily unavoidable before migration, all five theme-bound color props must be passed explicitly:

```tsx
<TextInput
  value={query()}
  placeholder="Filter..."
  focused={filterFocused()}
  onInput={setQuery}
/>
```

---

## 5. Terminal Display-Width Column Budgeting

### 5.1 Measure and truncate terminal columns with `displayWidth` / `truncateToDisplayWidth`, not `.length` or `indexOf`

- **What fails**: Computing available column widths, padding, truncation limits, or rendered-screen alignment assertions with UTF-16 string `.length` or `line.indexOf(marker)` causes **Surface** headers, badges, toasts, and column-alignment tests to overflow or misalign by 1+ cells.
- **Why**: UTF-16 `.length` and `indexOf` count code units, not terminal columns. Several single-code-unit BMP Unicode glyphs rendered when `nerdFontIcons` is `false` (such as `☰` and `⚡`) occupy **2 terminal cells**, while combining marks occupy 0 cells and surrogate-pair glyphs occupy 2 code units. OpenTUI lays out text by terminal cell width, so any code-unit-based budget or column index drifts whenever a wide glyph precedes it on the same row.
- **Preferred pattern**: Use `displayWidth` and `truncateToDisplayWidth` from `src/ui/paneLayout.ts` (backed by `Bun.stringWidth`) for both runtime column budgeting and rendered-screen alignment assertions in tests:

```ts
import { displayWidth, truncateToDisplayWidth } from "../ui/paneLayout.ts";

// Runtime column budgeting
const label = truncateToDisplayWidth(rawTitle, Math.max(0, maxCols - displayWidth(prefix)));

// Rendered-screen alignment assertion in tests
const idx = line.indexOf(marker);
const column = displayWidth(line.slice(0, idx));
```
