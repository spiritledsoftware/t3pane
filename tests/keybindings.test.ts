import { describe, expect, test } from "bun:test";
import type { KeyEvent } from "@opentui/core";
import {
  DEFAULT_TUI_KEYBINDINGS,
  formatKeyEventChord,
  matchKeybinding,
} from "../src/state/keybindings.ts";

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

describe("TUI keybinding chords & matching", () => {
  test("formats chords across ctrl, alt/option, super, and shift", () => {
    expect(formatKeyEventChord(fakeKey({ name: "k", ctrl: true }))).toBe("ctrl+k");
    expect(formatKeyEventChord(fakeKey({ name: "k", super: true }))).toBe("super+k");
    expect(formatKeyEventChord(fakeKey({ name: "m", option: true }))).toBe("alt+m");
    expect(formatKeyEventChord(fakeKey({ name: "p", meta: true, shift: true }))).toBe("alt+shift+p");
    expect(formatKeyEventChord(fakeKey({ name: "f6", shift: true }))).toBe("shift+f6");
    expect(formatKeyEventChord(fakeKey({ name: "q", ctrl: true, shift: true }))).toBe("ctrl+shift+q");
  });

  test("respects allowInEditor for editor-safe vs navigation-only bindings", () => {
    expect(
      matchKeybinding(fakeKey({ name: "k", ctrl: true }), DEFAULT_TUI_KEYBINDINGS, {
        inEditor: true,
      }),
    ).toBe("commandPalette.toggle");

    // Ctrl+D is disabled inside composer editor so terminal kill/EOF isn't hijacked
    expect(
      matchKeybinding(fakeKey({ name: "d", ctrl: true }), DEFAULT_TUI_KEYBINDINGS, {
        inEditor: true,
      }),
    ).toBeNull();
    expect(
      matchKeybinding(fakeKey({ name: "d", ctrl: true }), DEFAULT_TUI_KEYBINDINGS, {
        inEditor: false,
      }),
    ).toBe("diff.toggle");

    // Alt+D works everywhere
    expect(
      matchKeybinding(fakeKey({ name: "d", option: true }), DEFAULT_TUI_KEYBINDINGS, {
        inEditor: true,
      }),
    ).toBe("diff.toggle");
  });

  test("covers session detach and quit chords cleanly", () => {
    expect(
      matchKeybinding(fakeKey({ name: "q", ctrl: true }), DEFAULT_TUI_KEYBINDINGS, {
        inEditor: true,
      }),
    ).toBe("session.quit");
    expect(
      matchKeybinding(fakeKey({ name: "q", ctrl: true, shift: true }), DEFAULT_TUI_KEYBINDINGS, {
        inEditor: true,
      }),
    ).toBe("session.detach");
  });
});
