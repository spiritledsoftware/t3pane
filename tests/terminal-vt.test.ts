import { describe, expect, test } from "bun:test";
import type { KeyEvent } from "@opentui/core";
import {
  VtScreen,
  keyEventToPtySequence,
  rgbIntToHex,
  xtermPaletteToHex,
} from "../src/ui/terminal/vtScreen.ts";

function fakeKey(partial: Partial<KeyEvent> & { name: string }): KeyEvent {
  return {
    name: partial.name,
    ctrl: partial.ctrl ?? false,
    meta: partial.meta ?? false,
    option: partial.option ?? false,
    shift: partial.shift ?? false,
    super: partial.super ?? false,
    sequence: partial.sequence ?? "",
    preventDefault() {},
  } as unknown as KeyEvent;
}

describe("VT100 headless terminal screen", () => {
  test("parses ANSI SGR colors, cursor overwrite, and line clear into styled runs", async () => {
    const vt = new VtScreen(40, 6);
    try {
      await vt.writeAsync(
        "\x1b[1;32mOK\x1b[0m hello \x1b[38;2;255;128;0morange\x1b[0m\r\nold-line\rnew-line\x1b[K",
      );

      const lines = vt.getPlainLines();
      expect(lines[0]).toBe("OK hello orange");
      expect(lines[1]).toBe("new-line");

      const styled = vt.renderToStyledText({
        defaultFg: "#cdd6f4",
        defaultBg: "#181825",
        cursorFg: "#181825",
        cursorBg: "#89b4fa",
        showCursor: true,
      });

      const joined = styled.chunks.map((c) => c.text).join("");
      expect(joined).toContain("OK");
      expect(joined).toContain("orange");
      expect(joined).toContain("new-line");
      // Verify distinct styled chunks were produced for colored segments
      expect(styled.chunks.length).toBeGreaterThan(4);
    } finally {
      vt.dispose();
    }
  });

  test("supports scrollback navigation and resizing", async () => {
    const vt = new VtScreen(30, 4, 100);
    try {
      let out = "";
      for (let i = 1; i <= 10; i++) out += `line-${i}\r\n`;
      await vt.writeAsync(out);

      expect(vt.getPlainLines().join("\n")).toContain("line-10");
      vt.scrollLines(-5);
      expect(vt.isScrolledUp).toBe(true);
      expect(vt.getPlainLines().join("\n")).toContain("line-3");

      vt.scrollToBottom();
      expect(vt.isScrolledUp).toBe(false);

      vt.resize(60, 10);
      expect(vt.cols).toBe(60);
      expect(vt.rows).toBe(10);
    } finally {
      vt.dispose();
    }
  });

  test("converts 256-color palette and 24-bit RGB cleanly", () => {
    expect(xtermPaletteToHex(1)).toMatch(/^#[0-9a-f]{6}$/);
    expect(xtermPaletteToHex(196)).toBe("#ff0000");
    expect(xtermPaletteToHex(232)).toBe("#080808");
    expect(rgbIntToHex(0x12ab34)).toBe("#12ab34");
  });

  test("encodes keyboard events to VT100 PTY sequences", () => {
    expect(keyEventToPtySequence(fakeKey({ name: "c", ctrl: true }))).toBe("\x03");
    expect(keyEventToPtySequence(fakeKey({ name: "d", ctrl: true }))).toBe("\x04");
    expect(keyEventToPtySequence(fakeKey({ name: "return" }))).toBe("\r");
    expect(keyEventToPtySequence(fakeKey({ name: "backspace" }))).toBe("\x7f");
    expect(keyEventToPtySequence(fakeKey({ name: "up" }), false)).toBe("\x1b[A");
    expect(keyEventToPtySequence(fakeKey({ name: "up" }), true)).toBe("\x1bOA");
    expect(keyEventToPtySequence(fakeKey({ name: "tab", shift: true }))).toBe("\x1b[Z");
    expect(keyEventToPtySequence(fakeKey({ name: "a", sequence: "a" }))).toBe("a");
    expect(keyEventToPtySequence(fakeKey({ name: "b", option: true, sequence: "b" }))).toBe("\x1bb");
  });
});
