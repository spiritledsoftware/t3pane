import { describe, expect, test } from "bun:test";
import { detectMuxCandidates, resolveMuxProvider } from "../src/mux/detect.ts";
import { parseSemverPair, versionAtLeast } from "../src/mux/exec.ts";
import { TmuxMuxProvider, extractTmuxSocket } from "../src/mux/providers/tmux.ts";

describe("mux detection & capabilities", () => {
  test("detects providers in neopane precedence order", () => {
    expect(detectMuxCandidates({})).toEqual([]);
    expect(detectMuxCandidates({ TERM_PROGRAM: "tmux", TMUX: "/tmp/tmux-501/default,123,0" })).toEqual([
      "tmux",
    ]);
    expect(
      detectMuxCandidates({ TERM_PROGRAM: "herdr", HERDR_SOCKET_PATH: "/tmp/herdr.sock" }),
    ).toEqual(["herdr"]);
    expect(detectMuxCandidates({ ZELLIJ: "0", ZELLIJ_PANE_ID: "3" })).toEqual(["zellij"]);
    expect(
      detectMuxCandidates({
        TERM_PROGRAM: "ghostty",
        HC_TERMINAL_ID: "t7",
        HC_TERMINAL_SOCKET: "/tmp/hc.sock",
      }),
    ).toEqual(["herdr-app"]);
    expect(
      detectMuxCandidates({
        REX_SERVER: "unix:///tmp/rex.sock",
        REX_BLOCK: "block:01900000-0000-7000-8000-000000000001",
      }),
    ).toEqual(["rex"]);

    // Nested: tmux + zellij + rex returns in exact precedence order
    expect(
      detectMuxCandidates({
        TERM_PROGRAM: "tmux",
        TMUX: "/tmp/tmux-501/default,1,0",
        ZELLIJ: "",
        ZELLIJ_PANE_ID: "1",
        REX_SERVER: "",
        REX_BLOCK: "block:abc",
      }),
    ).toEqual(["tmux", "zellij", "rex"]);
  });

  test("--single always resolves to none provider", async () => {
    const mux = await resolveMuxProvider({
      single: true,
      env: { REX_SERVER: "unix:///tmp/rex.sock", REX_BLOCK: "block:1" },
    });
    expect(mux.name).toBe("none");
    expect(mux.capabilities.nativeSplits).toBe(false);
    expect(mux.capabilities.nativeFloats).toBe(false);
  });

  test("tmux socket parsing and version gating (3.2 splits, 3.7+ floats)", () => {
    expect(extractTmuxSocket("/tmp/tmux-501/default,12345,0")).toBe("/tmp/tmux-501/default");
    expect(extractTmuxSocket(undefined)).toBeNull();

    const v36 = parseSemverPair("tmux 3.6a");
    const v37 = parseSemverPair("tmux 3.7");
    expect(versionAtLeast(v36, 3, 2)).toBe(true);
    expect(versionAtLeast(v36, 3, 7)).toBe(false);
    expect(versionAtLeast(v37, 3, 7)).toBe(true);

    const p36 = new TmuxMuxProvider("/tmp/sock", v36);
    expect(p36.capabilities.nativeSplits).toBe(true);
    expect(p36.capabilities.nativeFloats).toBe(false);

    const p37 = new TmuxMuxProvider("/tmp/sock", v37);
    expect(p37.capabilities.nativeSplits).toBe(true);
    expect(p37.capabilities.nativeFloats).toBe(true);
  });
});
