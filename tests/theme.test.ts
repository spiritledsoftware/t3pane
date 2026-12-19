import { describe, expect, test } from "bun:test";
import { cssColorToHex, listAvailableThemes, resolveTuiTheme } from "../src/ui/theme/palette.ts";

describe("theme palette resolution", () => {
  test("converts hex and OKLCH CSS colors to lowercase 6-digit hex", () => {
    expect(cssColorToHex("#ABC", "#000000")).toBe("#aabbcc");
    expect(cssColorToHex("#18181B", "#000000")).toBe("#18181b");
    const fromOklch = cssColorToHex("oklch(0.65 0.18 260)", "#000000");
    expect(fromOklch).toMatch(/^#[0-9a-f]{6}$/);
    expect(fromOklch).not.toBe("#000000");
    expect(cssColorToHex("not-a-color", "#123456")).toBe("#123456");
  });

  test("resolves stock T3 Code dark and light palettes with valid hex colors", () => {
    const dark = resolveTuiTheme("t3-code", "dark");
    const light = resolveTuiTheme("t3-code", "light");

    expect(dark.id).toBe("t3-code");
    expect(dark.appearance).toBe("dark");
    expect(light.appearance).toBe("light");
    expect(dark.colors.canvas).not.toBe(light.colors.canvas);
    expect(dark.colors.text).toMatch(/^#[0-9a-f]{6}$/);
    expect(light.colors.accent).toMatch(/^#[0-9a-f]{6}$/);
    expect(dark.semantic.diffAddBg).toMatch(/^#[0-9a-f]{6}$/);
    expect(light.semantic.diffRemoveFg).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("lists and resolves all upstream built-in themes", () => {
    const themes = listAvailableThemes();
    expect(themes.length).toBeGreaterThanOrEqual(5);
    expect(themes.some((t) => t.id === "t3-code")).toBe(true);

    for (const theme of themes) {
      const resolved = resolveTuiTheme(theme.id, "dark");
      expect(resolved.id).toBe(theme.id);
      expect(resolved.colors.canvas).toMatch(/^#[0-9a-f]{6}$/);
      expect(resolved.colors.sidebar).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  test("supports transparent terminal backgrounds and ANSI-16 indexed palette mode", () => {
    const transparent = resolveTuiTheme("t3-code", "dark", [], {
      transparentBackground: true,
    });
    expect(transparent.transparentBackground).toBe(true);
    expect(transparent.colors.canvas).toBe("transparent");
    expect(transparent.colors.sidebar).toBe("transparent");
    expect(transparent.colors.surface).toBe("transparent");

    const ansi = resolveTuiTheme("t3-code", "dark", [], {
      ansiColors: true,
      transparentBackground: true,
    });
    expect(ansi.ansiColors).toBe(true);
    expect(ansi.id).toBe("ansi-16");
    expect(ansi.colors.canvas).toBe("transparent");
    expect(typeof ansi.colors.accent).toBe("object");
  });
});
