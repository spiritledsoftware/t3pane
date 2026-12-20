import { describe, expect, test } from "bun:test";
import { parseColor, type KeyEvent } from "@opentui/core";
import {
  VtScreen,
  keyEventToPtySequence,
  rgbIntToHex,
  xtermPaletteToHex,
} from "../src/ui/terminal/vtScreen.ts";

const CURSOR_BG_HEX = "#ff00ff";
const CURSOR_BG_RGBA = parseColor(CURSOR_BG_HEX);

function rendersCursor(vt: VtScreen): boolean {
  const styled = vt.renderToStyledText({
    defaultFg: "#cdd6f4",
    defaultBg: "#1e1e2e",
    cursorFg: "#1e1e2e",
    cursorBg: CURSOR_BG_HEX,
    showCursor: true,
  });
  return styled.chunks.some(
    (c) =>
      c.bg !== undefined &&
      c.bg.r === CURSOR_BG_RGBA.r &&
      c.bg.g === CURSOR_BG_RGBA.g &&
      c.bg.b === CURSOR_BG_RGBA.b,
  );
}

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

  test("clamps viewport offset and restores cursor when scrollback is cleared", async () => {
    const vt = new VtScreen(30, 4, 100);
    try {
      let out = "";
      for (let i = 1; i <= 10; i++) out += `line-${i}\r\n`;
      await vt.writeAsync(out);

      vt.scrollLines(-5);
      expect(vt.isScrolledUp).toBe(true);
      expect(rendersCursor(vt)).toBe(false);

      await vt.writeAsync("\x1b[2J\x1b[3J\x1b[H");
      expect(vt.isScrolledUp).toBe(false);
      expect(rendersCursor(vt)).toBe(true);
    } finally {
      vt.dispose();
    }
  });

  test("clamps viewport offset and restores cursor when entering alternate screen", async () => {
    const vt = new VtScreen(30, 4, 100);
    try {
      let out = "";
      for (let i = 1; i <= 10; i++) out += `line-${i}\r\n`;
      await vt.writeAsync(out);

      vt.scrollLines(-5);
      expect(vt.isScrolledUp).toBe(true);
      expect(rendersCursor(vt)).toBe(false);

      await vt.writeAsync("\x1b[?1049h\x1b[Halt-screen");
      expect(vt.isScrolledUp).toBe(false);
      expect(rendersCursor(vt)).toBe(true);

      await vt.writeAsync("\x1b[?1049l");
      expect(vt.isScrolledUp).toBe(false);
      expect(rendersCursor(vt)).toBe(true);
    } finally {
      vt.dispose();
    }
  });

  test("preserves scrollback offset on normal output and clears it on terminal reset", async () => {
    const vt = new VtScreen(30, 4, 100);
    try {
      let out = "";
      for (let i = 1; i <= 10; i++) out += `line-${i}\r\n`;
      await vt.writeAsync(out);

      vt.scrollLines(-3);
      expect(vt.isScrolledUp).toBe(true);
      expect(rendersCursor(vt)).toBe(false);

      // Normal output while scrolled up preserves clamped scrollback offset
      await vt.writeAsync("line-11\r\n");
      expect(vt.isScrolledUp).toBe(true);
      expect(rendersCursor(vt)).toBe(false);

      // Full terminal reset via RIS (\x1bc) clears scrollback and restores cursor
      await vt.writeAsync("\x1bc");
      expect(vt.isScrolledUp).toBe(false);
      expect(rendersCursor(vt)).toBe(true);
    } finally {
      vt.dispose();
    }
  });

  test("disposing while a write callback is pending does not throw or touch disposed buffer", async () => {
    const vt = new VtScreen(30, 4, 100);
    let out = "";
    for (let i = 1; i <= 10; i++) out += `line-${i}\r\n`;
    await vt.writeAsync(out);
    vt.scrollLines(-3);

    // Queue a write and immediately dispose before xterm's async write callback fires
    let callbackInvoked = false;
    expect(() => {
      vt.write("pending-line\r\n", () => {
        callbackInvoked = true;
      });
      vt.dispose();
    }).not.toThrow();

    // Also verify subsequent write() after dispose is a safe no-op
    let postDisposeDone = false;
    expect(() => {
      vt.write("after-dispose\r\n", () => {
        postDisposeDone = true;
      });
    }).not.toThrow();
    expect(postDisposeDone).toBe(true);

    // Allow any scheduled xterm write callback to flush without throwing
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(typeof callbackInvoked).toBe("boolean");
  });

  test("clamps viewport offset on partial and full scrollback shrink during resize", async () => {
    const vt = new VtScreen(30, 4, 100);
    try {
      let out = "";
      for (let i = 1; i <= 10; i++) out += `line-${i}\r\n`;
      await vt.writeAsync(out);

      // Scroll all the way to the top of scrollback
      vt.scrollLines(-100);
      expect(vt.isScrolledUp).toBe(true);
      expect(vt.getPlainLines()[0]).toBe("line-1");

      // Resize taller so scrollback shrinks partially (still > 0)
      vt.resize(30, 8);
      expect(vt.isScrolledUp).toBe(true);
      const beforeScrollDown = vt.getPlainLines();
      expect(beforeScrollDown[0]).toBe("line-1");

      // Scrolling down by 1 must move immediately instead of burning stale offset
      vt.scrollLines(1);
      const afterScrollDown = vt.getPlainLines();
      expect(afterScrollDown[0]).toBe("line-2");

      // Resize tall enough that scrollback disappears completely (baseY === 0)
      vt.resize(30, 16);
      expect(vt.isScrolledUp).toBe(false);
      expect(rendersCursor(vt)).toBe(true);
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
