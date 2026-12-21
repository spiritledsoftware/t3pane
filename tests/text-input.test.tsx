import { describe, expect, test } from "bun:test";
import { parseColor, type ColorInput, type InputRenderable } from "@opentui/core";
import { testRender, type InputProps } from "@opentui/solid";
import { createSignal, type Accessor } from "solid-js";
import { TextInput } from "../src/ui/components/Primitives.tsx";
import { T3UiContext, type T3UiContextValue } from "../src/ui/context.tsx";
import { resolveTuiTheme, type ResolvedTuiTheme } from "../src/ui/theme/palette.ts";

function toRgbaInts(color: ColorInput): [number, number, number, number] {
  return parseColor(color).toInts();
}

async function mountTextInput(
  initialTheme: ResolvedTuiTheme,
  renderProps: () => InputProps,
) {
  let inputRef: InputRenderable | undefined;
  const [theme, setTheme] = createSignal<ResolvedTuiTheme>(initialTheme);

  const setup = await testRender(
    () => (
      <T3UiContext.Provider value={{ theme } as T3UiContextValue}>
        <TextInput
          {...renderProps()}
          ref={(el) => {
            inputRef = el;
          }}
        />
      </T3UiContext.Provider>
    ),
    { width: 40, height: 10 },
  );

  await setup.renderOnce();
  if (!inputRef) throw new Error("TextInput ref was not attached");

  const readRenderedColors = (needle: string) => {
    const frame = setup.captureSpans();
    for (const line of frame.lines) {
      for (const span of line.spans) {
        if (span.text.includes(needle)) {
          return {
            fg: toRgbaInts(span.fg),
            bg: toRgbaInts(span.bg),
          };
        }
      }
    }
    throw new Error(`Rendered span containing "${needle}" not found`);
  };

  return {
    input: inputRef,
    theme: theme as Accessor<ResolvedTuiTheme>,
    setTheme,
    renderOnce: () => setup.renderOnce(),
    readRenderedColors,
    dispose: () => setup.dispose(),
  };
}

describe("TextInput", () => {
  const darkTheme = resolveTuiTheme("t3-code", "dark");
  const lightTheme = resolveTuiTheme("t3-code", "light");

  test("binds all 5 color props to active theme defaults in unfocused and focused states", async () => {
    const [focused, setFocused] = createSignal(false);
    const harness = await mountTextInput(darkTheme, () => ({
      focused: focused(),
      value: "hello",
      placeholder: "Type here…",
      width: 24,
    }));

    try {
      // Unfocused public getters + rendered span colors
      expect(toRgbaInts(harness.input.textColor)).toEqual(toRgbaInts(darkTheme.colors.text));
      expect(toRgbaInts(harness.input.backgroundColor)).toEqual(
        toRgbaInts(darkTheme.colors.surfaceRaised),
      );
      expect(toRgbaInts(harness.input.placeholderColor)).toEqual(
        toRgbaInts(darkTheme.colors.placeholder),
      );
      expect(harness.readRenderedColors("hello")).toEqual({
        fg: toRgbaInts(darkTheme.colors.text),
        bg: toRgbaInts(darkTheme.colors.surfaceRaised),
      });

      // Focused rendered span colors must also match the active theme
      setFocused(true);
      await harness.renderOnce();
      expect(harness.readRenderedColors("hello")).toEqual({
        fg: toRgbaInts(darkTheme.colors.text),
        bg: toRgbaInts(darkTheme.colors.surfaceRaised),
      });
    } finally {
      await harness.dispose();
    }
  });

  test("reactively updates all 5 color props when the active theme switches", async () => {
    const [focused, setFocused] = createSignal(true);
    const harness = await mountTextInput(darkTheme, () => ({
      focused: focused(),
      value: "hello",
      placeholder: "Type here…",
      width: 24,
    }));

    try {
      harness.setTheme(lightTheme);
      await harness.renderOnce();

      // Focused state in light theme
      expect(harness.readRenderedColors("hello")).toEqual({
        fg: toRgbaInts(lightTheme.colors.text),
        bg: toRgbaInts(lightTheme.colors.surfaceRaised),
      });
      expect(toRgbaInts(harness.input.textColor)).toEqual(toRgbaInts(lightTheme.colors.text));
      expect(toRgbaInts(harness.input.backgroundColor)).toEqual(
        toRgbaInts(lightTheme.colors.surfaceRaised),
      );
      expect(toRgbaInts(harness.input.placeholderColor)).toEqual(
        toRgbaInts(lightTheme.colors.placeholder),
      );

      // Unfocused state in light theme
      setFocused(false);
      await harness.renderOnce();
      expect(harness.readRenderedColors("hello")).toEqual({
        fg: toRgbaInts(lightTheme.colors.text),
        bg: toRgbaInts(lightTheme.colors.surfaceRaised),
      });

      // Sanity check: light theme colors actually differ from dark theme colors
      expect(toRgbaInts(lightTheme.colors.text)).not.toEqual(toRgbaInts(darkTheme.colors.text));
      expect(toRgbaInts(lightTheme.colors.surfaceRaised)).not.toEqual(
        toRgbaInts(darkTheme.colors.surfaceRaised),
      );
    } finally {
      await harness.dispose();
    }
  });

  test("cascades caller textColor/backgroundColor overrides into focused state while keeping other defaults reactive", async () => {
    const [overrideText, setOverrideText] = createSignal<ColorInput | undefined>("#abcdef");
    const customBg = "#123456";

    const harness = await mountTextInput(darkTheme, () => ({
      focused: true,
      value: "secret",
      placeholder: "Override test",
      width: 24,
      backgroundColor: customBg,
      textColor: overrideText(),
    }));

    try {
      // Focused state inherits caller textColor & backgroundColor overrides
      expect(harness.readRenderedColors("secret")).toEqual({
        fg: toRgbaInts("#abcdef"),
        bg: toRgbaInts(customBg),
      });
      // Untouched placeholderColor still follows active theme
      expect(toRgbaInts(harness.input.placeholderColor)).toEqual(
        toRgbaInts(darkTheme.colors.placeholder),
      );

      // Theme switch updates untouched defaults while preserving caller overrides
      harness.setTheme(lightTheme);
      await harness.renderOnce();
      expect(harness.readRenderedColors("secret")).toEqual({
        fg: toRgbaInts("#abcdef"),
        bg: toRgbaInts(customBg),
      });
      expect(toRgbaInts(harness.input.placeholderColor)).toEqual(
        toRgbaInts(lightTheme.colors.placeholder),
      );

      // Clearing a reactive caller override falls back to the active theme in both base & focused states
      setOverrideText(undefined);
      await harness.renderOnce();
      expect(toRgbaInts(harness.input.textColor)).toEqual(toRgbaInts(lightTheme.colors.text));
      expect(harness.readRenderedColors("secret")).toEqual({
        fg: toRgbaInts(lightTheme.colors.text),
        bg: toRgbaInts(customBg),
      });
    } finally {
      await harness.dispose();
    }
  });

  test("lets explicit focusedTextColor/focusedBackgroundColor override both base colors and theme defaults", async () => {
    const [focused, setFocused] = createSignal(false);
    const baseFg = "#112233";
    const baseBg = "#445566";
    const focusedFg = "#ffaa00";
    const focusedBg = "#223344";

    const harness = await mountTextInput(darkTheme, () => ({
      focused: focused(),
      value: "focus",
      placeholder: "Focus override",
      width: 24,
      textColor: baseFg,
      backgroundColor: baseBg,
      focusedTextColor: focusedFg,
      focusedBackgroundColor: focusedBg,
    }));

    try {
      // Unfocused uses base overrides
      expect(harness.readRenderedColors("focus")).toEqual({
        fg: toRgbaInts(baseFg),
        bg: toRgbaInts(baseBg),
      });

      // Focused uses explicit focused overrides independently of base overrides and theme
      setFocused(true);
      await harness.renderOnce();
      expect(harness.readRenderedColors("focus")).toEqual({
        fg: toRgbaInts(focusedFg),
        bg: toRgbaInts(focusedBg),
      });
      expect(toRgbaInts(harness.input.placeholderColor)).toEqual(
        toRgbaInts(darkTheme.colors.placeholder),
      );
    } finally {
      await harness.dispose();
    }
  });

  test("forwards standard input props, handlers, and refs", async () => {
    const [value, setValue] = createSignal("init");
    const submitted: string[] = [];

    const harness = await mountTextInput(darkTheme, () => ({
      focused: true,
      value: value(),
      placeholder: "Enter value",
      onInput: (v) => setValue(v),
      onSubmit: (v) => submitted.push(v),
      width: 24,
    }));

    try {
      expect(harness.input.value).toBe("init");
      expect(harness.input.placeholder).toBe("Enter value");

      harness.input.insertText("!");
      expect(value()).toBe("init!");

      harness.input.submit();
      expect(submitted).toEqual(["init!"]);
    } finally {
      await harness.dispose();
    }
  });
});
