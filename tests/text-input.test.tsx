import { describe, expect, test } from "bun:test";
import { parseColor, type ColorInput, type InputRenderable } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import { TextInput } from "../src/ui/components/Primitives.tsx";
import { T3UiContext, type T3UiContextValue } from "../src/ui/context.tsx";
import { resolveTuiTheme, type ResolvedTuiTheme } from "../src/ui/theme/palette.ts";

function toRgbaInts(color: ColorInput): [number, number, number, number] {
  return parseColor(color).toInts();
}

function readInputColors(input: InputRenderable) {
  const raw = input as unknown as {
    _focusedTextColor: ColorInput;
    _focusedBackgroundColor: ColorInput;
    _textColor: ColorInput;
    _backgroundColor: ColorInput;
  };
  return {
    textColor: toRgbaInts(input.textColor),
    focusedTextColor: toRgbaInts(raw._focusedTextColor),
    backgroundColor: toRgbaInts(input.backgroundColor),
    focusedBackgroundColor: toRgbaInts(raw._focusedBackgroundColor),
    placeholderColor: toRgbaInts(input.placeholderColor),
    activeTextColor: toRgbaInts(raw._textColor),
    activeBackgroundColor: toRgbaInts(raw._backgroundColor),
  };
}

describe("TextInput", () => {
  const darkTheme = resolveTuiTheme("t3-code", "dark");
  const lightTheme = resolveTuiTheme("t3-code", "light");

  test("binds all 5 color props to active theme defaults", async () => {
    let inputRef: InputRenderable | undefined;
    const [theme] = createSignal<ResolvedTuiTheme>(darkTheme);

    const setup = await testRender(
      () => (
        <T3UiContext.Provider value={{ theme } as T3UiContextValue}>
          <TextInput
            ref={(el) => {
              inputRef = el;
            }}
            focused={true}
            value="hello"
            placeholder="Type here…"
            width={24}
          />
        </T3UiContext.Provider>
      ),
      { width: 40, height: 10 },
    );

    try {
      await setup.renderOnce();
      expect(inputRef).toBeDefined();
      const colors = readInputColors(inputRef!);
      expect(colors.textColor).toEqual(toRgbaInts(darkTheme.colors.text));
      expect(colors.focusedTextColor).toEqual(toRgbaInts(darkTheme.colors.text));
      expect(colors.backgroundColor).toEqual(toRgbaInts(darkTheme.colors.surfaceRaised));
      expect(colors.focusedBackgroundColor).toEqual(toRgbaInts(darkTheme.colors.surfaceRaised));
      expect(colors.placeholderColor).toEqual(toRgbaInts(darkTheme.colors.placeholder));
      expect(colors.activeTextColor).toEqual(toRgbaInts(darkTheme.colors.text));
      expect(colors.activeBackgroundColor).toEqual(toRgbaInts(darkTheme.colors.surfaceRaised));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("reactively updates all 5 color props when the active theme switches", async () => {
    let inputRef: InputRenderable | undefined;
    const [theme, setTheme] = createSignal<ResolvedTuiTheme>(darkTheme);

    const setup = await testRender(
      () => (
        <T3UiContext.Provider value={{ theme } as T3UiContextValue}>
          <TextInput
            ref={(el) => {
              inputRef = el;
            }}
            focused={true}
            value="hello"
            placeholder="Type here…"
            width={24}
          />
        </T3UiContext.Provider>
      ),
      { width: 40, height: 10 },
    );

    try {
      await setup.renderOnce();
      expect(inputRef).toBeDefined();

      setTheme(lightTheme);
      await setup.renderOnce();

      const lightColors = readInputColors(inputRef!);
      expect(lightColors.textColor).toEqual(toRgbaInts(lightTheme.colors.text));
      expect(lightColors.focusedTextColor).toEqual(toRgbaInts(lightTheme.colors.text));
      expect(lightColors.backgroundColor).toEqual(toRgbaInts(lightTheme.colors.surfaceRaised));
      expect(lightColors.focusedBackgroundColor).toEqual(
        toRgbaInts(lightTheme.colors.surfaceRaised),
      );
      expect(lightColors.placeholderColor).toEqual(toRgbaInts(lightTheme.colors.placeholder));
      expect(lightColors.activeTextColor).toEqual(toRgbaInts(lightTheme.colors.text));
      expect(lightColors.activeBackgroundColor).toEqual(
        toRgbaInts(lightTheme.colors.surfaceRaised),
      );
      expect(lightColors.textColor).not.toEqual(toRgbaInts(darkTheme.colors.text));
      expect(lightColors.backgroundColor).not.toEqual(
        toRgbaInts(darkTheme.colors.surfaceRaised),
      );
    } finally {
      setup.renderer.destroy();
    }
  });

  test("lets caller overrides win while preserving other theme defaults and reactivity", async () => {
    let inputRef: InputRenderable | undefined;
    const [theme, setTheme] = createSignal<ResolvedTuiTheme>(darkTheme);
    const [overrideText, setOverrideText] = createSignal<ColorInput | undefined>("#abcdef");
    const customBg = "#123456";

    const setup = await testRender(
      () => (
        <T3UiContext.Provider value={{ theme } as T3UiContextValue}>
          <TextInput
            ref={(el) => {
              inputRef = el;
            }}
            focused={false}
            value="secret"
            placeholder="Override test"
            width={24}
            backgroundColor={customBg}
            textColor={overrideText()}
          />
        </T3UiContext.Provider>
      ),
      { width: 40, height: 10 },
    );

    try {
      await setup.renderOnce();
      expect(inputRef).toBeDefined();

      const darkColors = readInputColors(inputRef!);
      expect(darkColors.backgroundColor).toEqual(toRgbaInts(customBg));
      expect(darkColors.textColor).toEqual(toRgbaInts("#abcdef"));
      expect(darkColors.focusedTextColor).toEqual(toRgbaInts(darkTheme.colors.text));
      expect(darkColors.focusedBackgroundColor).toEqual(
        toRgbaInts(darkTheme.colors.surfaceRaised),
      );
      expect(darkColors.placeholderColor).toEqual(toRgbaInts(darkTheme.colors.placeholder));

      setTheme(lightTheme);
      await setup.renderOnce();

      const lightColors = readInputColors(inputRef!);
      expect(lightColors.backgroundColor).toEqual(toRgbaInts(customBg));
      expect(lightColors.textColor).toEqual(toRgbaInts("#abcdef"));
      expect(lightColors.focusedTextColor).toEqual(toRgbaInts(lightTheme.colors.text));
      expect(lightColors.focusedBackgroundColor).toEqual(
        toRgbaInts(lightTheme.colors.surfaceRaised),
      );
      expect(lightColors.placeholderColor).toEqual(toRgbaInts(lightTheme.colors.placeholder));

      // Clearing a reactive caller override falls back to the active theme default
      setOverrideText(undefined);
      await setup.renderOnce();
      expect(readInputColors(inputRef!).textColor).toEqual(toRgbaInts(lightTheme.colors.text));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("forwards standard input props, handlers, and refs", async () => {
    let inputRef: InputRenderable | undefined;
    const [theme] = createSignal<ResolvedTuiTheme>(darkTheme);
    const [value, setValue] = createSignal("init");
    const submitted: string[] = [];

    const setup = await testRender(
      () => (
        <T3UiContext.Provider value={{ theme } as T3UiContextValue}>
          <TextInput
            ref={(el) => {
              inputRef = el;
            }}
            focused={true}
            value={value()}
            placeholder="Enter value"
            onInput={(v) => setValue(v)}
            onSubmit={(v) => submitted.push(v)}
            width={24}
          />
        </T3UiContext.Provider>
      ),
      { width: 40, height: 10 },
    );

    try {
      await setup.renderOnce();
      expect(inputRef).toBeDefined();
      expect(inputRef!.value).toBe("init");
      expect(inputRef!.placeholder).toBe("Enter value");

      inputRef!.insertText("!");
      expect(value()).toBe("init!");

      inputRef!.submit();
      expect(submitted).toEqual(["init!"]);
    } finally {
      setup.renderer.destroy();
    }
  });
});
