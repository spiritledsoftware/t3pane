import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { detectMuxCandidates, resolveMuxProvider } from "../src/mux/detect.ts";
import { parseSemverPair, versionAtLeast } from "../src/mux/exec.ts";
import { HerdrMuxProvider } from "../src/mux/providers/herdr.ts";
import { HerdrAppMuxProvider } from "../src/mux/providers/herdrApp.ts";
import { TernMuxProvider } from "../src/mux/providers/tern.ts";
import {
  RexMuxProvider,
  buildRexFloatPayload,
  computeRexTopRightBounds,
  findRexBlockLocation,
} from "../src/mux/providers/rex.ts";
import {
  TmuxMuxProvider,
  computeTmuxFloatGeometry,
  extractTmuxSocket,
} from "../src/mux/providers/tmux.ts";
import {
  buildZellijFloatArgs,
  computeZellijTopRightGeometry,
} from "../src/mux/providers/zellij.ts";
import {
  CENTER_FLOAT_BOUNDS_FRACTION,
  TOP_RIGHT_FLOAT_BOUNDS_FRACTION,
} from "../src/mux/types.ts";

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
    expect(
      detectMuxCandidates({
        TERM_PROGRAM: "tern",
        TERN_PANE: "42",
        TERN_PANE_SOCKET: "/tmp/tern/daemon.sock",
        TERN_WINDOW_KEY: "",
      }),
    ).toEqual(["tern"]);
    expect(
      detectMuxCandidates({
        TERM_PROGRAM: "tern",
        TERN_PANE: "42",
        TERN_DAEMON_SOCKET: "/tmp/custom-tern.sock",
      }),
    ).toEqual(["tern"]);
    // Zero-candidates fallback when TERM_PROGRAM was clobbered
    expect(
      detectMuxCandidates({
        TERM_PROGRAM: "xterm",
        TERN_PANE: "42",
        TERN_PANE_SOCKET: "/tmp/tern/daemon.sock",
      }),
    ).toEqual(["tern"]);
    // Nested tmux or zellij inside Tern: inner terminal mux always beats outer Tern
    expect(
      detectMuxCandidates({
        TERM_PROGRAM: "tmux",
        TMUX: "/tmp/tmux-501/default,1,0",
        TERN_PANE: "42",
        TERN_PANE_SOCKET: "/tmp/tern/daemon.sock",
      }),
    ).toEqual(["tmux"]);
    expect(
      detectMuxCandidates({
        TERM_PROGRAM: "tern",
        ZELLIJ: "0",
        ZELLIJ_PANE_ID: "3",
        TERN_PANE: "42",
        TERN_PANE_SOCKET: "/tmp/tern/daemon.sock",
      }),
    ).toEqual(["zellij", "tern"]);
    // Nested tmux with clobbered TERM_PROGRAM still beats outer Tern fallback
    expect(
      detectMuxCandidates({
        TMUX: "/tmp/tmux-501/default,1,0",
        TERN_PANE: "42",
        TERN_PANE_SOCKET: "/tmp/tern/daemon.sock",
      }),
    ).toEqual(["tmux"]);

    // Nested: tmux + zellij + rex + tern returns in exact precedence order
    expect(
      detectMuxCandidates({
        TERM_PROGRAM: "tmux",
        TMUX: "/tmp/tmux-501/default,1,0",
        ZELLIJ: "",
        ZELLIJ_PANE_ID: "1",
        REX_SERVER: "",
        REX_BLOCK: "block:abc",
        TERN_PANE: "42",
        TERN_PANE_SOCKET: "/tmp/tern/daemon.sock",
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

    const herdr = new HerdrMuxProvider("/tmp/herdr.sock", "pane-1");
    expect(herdr.capabilities.nativeSplits).toBe(true);
    expect(herdr.capabilities.nativeFloats).toBe(false);

    const herdrApp = new HerdrAppMuxProvider("/tmp/hc.sock", "term-1", "/usr/local/bin/herdr-app");
    expect(herdrApp.capabilities.nativeSplits).toBe(true);
    expect(herdrApp.capabilities.nativeFloats).toBe(false);

    const tern = new TernMuxProvider({
      socketPath: "/tmp/tern/daemon.sock",
      windowKey: "",
      initialPaneId: "42",
    });
    expect(tern.name).toBe("tern");
    expect(tern.capabilities).toEqual({
      nativeSplits: true,
      nativeFloats: false,
      focusById: true,
      focusDirection: true,
      nativeShell: true,
    });
  });

  test("rex, zellij, and tmux float positioning support top-right anchor relative to origin pane", () => {
    const rexCenter = buildRexFloatPayload(["t3pane", "attach"], {
      widthCols: 108,
      heightRows: 30,
      title: "Overlay",
    });
    expect(rexCenter.bounds).toEqual([...CENTER_FLOAT_BOUNDS_FRACTION]);

    const rexTopRight = buildRexFloatPayload(["t3pane", "attach"], {
      widthCols: 38,
      heightRows: 26,
      anchor: "top-right",
      title: "Thread Info",
    });
    expect(rexTopRight.bounds).toEqual([...TOP_RIGHT_FLOAT_BOUNDS_FRACTION]);

    // Rex session.view lookup places float inside main-thread even when a right split is open
    const rexView = {
      windows: [
        {
          window_id: "window:1",
          layers: [
            {
              kind: "tiled",
              bounds: [0, 0, 1, 1],
              layout: {
                rect: [0, 0, 1, 1],
                split: {
                  before: { rect: [0, 0, 0.22, 1], block_id: "block:sidebar" },
                  after: {
                    rect: [0.22, 0, 0.78, 1],
                    split: {
                      before: { rect: [0.22, 0, 0.452, 1], block_id: "block:main" },
                      after: { rect: [0.672, 0, 0.328, 1], block_id: "block:diff" },
                    },
                  },
                },
              },
            },
          ],
        },
      ],
    };
    const loc = findRexBlockLocation(rexView, "block:main");
    expect(loc).toEqual({ windowId: "window:1", rect: [0.22, 0, 0.452, 1] });
    const rexPaneBounds = computeRexTopRightBounds(loc!.rect);
    expect(rexPaneBounds[0]).toBeGreaterThanOrEqual(0.22);
    expect(rexPaneBounds[0] + rexPaneBounds[2]).toBeLessThanOrEqual(0.672);
    const rexResolvedPayload = buildRexFloatPayload(
      ["t3pane", "attach"],
      { widthCols: 38, heightRows: 26, anchor: "top-right", title: "Thread Info" },
      { bounds: rexPaneBounds, windowId: loc!.windowId },
    );
    expect(rexResolvedPayload.window_id).toBe("window:1");
    expect(rexResolvedPayload.bounds).toEqual([...rexPaneBounds]);

    // Rex zoomed block resolves to full window
    expect(
      findRexBlockLocation(
        { windows: [{ window_id: "window:2", tiled_zoomed_block_id: "block:main", layers: [] }] },
        "block:main",
      ),
    ).toEqual({ windowId: "window:2", rect: [0, 0, 1, 1] });

    // Rex narrow right-edge and short bottom-edge panes stay strictly within [0, 1] window bounds
    const narrowRight = computeRexTopRightBounds([0.9, 0, 0.1, 1]);
    expect(narrowRight[0]).toBeGreaterThanOrEqual(0);
    expect(narrowRight[0] + narrowRight[2]).toBeLessThanOrEqual(1);
    const shortBottom = computeRexTopRightBounds([0, 0.8, 1, 0.2]);
    expect(shortBottom[1]).toBeGreaterThanOrEqual(0);
    expect(shortBottom[1] + shortBottom[3]).toBeLessThanOrEqual(1);

    const zellijCenter = buildZellijFloatArgs(["t3pane", "attach"], {
      widthCols: 108,
      heightRows: 30,
      focus: true,
    });
    expect(zellijCenter).toContain("--width");
    expect(zellijCenter).toContain("110");
    expect(zellijCenter).not.toContain("--x");

    // Zellij with origin pane geometry uses exact cell coords anchored inside main-thread
    expect(
      computeZellijTopRightGeometry(
        { x: 33, y: 0, width: 70, height: 45 },
        { widthCols: 38, heightRows: 26 },
      ),
    ).toEqual({
      x: 62,
      y: 1,
      width: 40,
      height: 28,
    });

    const zellijCellTopRight = buildZellijFloatArgs(
      ["t3pane", "attach"],
      {
        widthCols: 38,
        heightRows: 26,
        anchor: "top-right",
        title: "Thread Info",
        focus: true,
      },
      { x: 33, y: 0, width: 70, height: 45 },
    );
    expect(zellijCellTopRight).toEqual([
      "new-pane",
      "--floating",
      "--pinned",
      "true",
      "--close-on-exit",
      "--x",
      "62",
      "--y",
      "1",
      "--width",
      "40",
      "--height",
      "28",
      "--name",
      "Thread Info",
      "--",
      "t3pane",
      "attach",
    ]);

    // Zellij without origin pane geometry falls back to percentage coordinates
    const zellijPctTopRight = buildZellijFloatArgs(["t3pane", "attach"], {
      widthCols: 38,
      heightRows: 26,
      anchor: "top-right",
      title: "Thread Info",
      focus: true,
    });
    expect(zellijPctTopRight).toEqual([
      "new-pane",
      "--floating",
      "--pinned",
      "true",
      "--close-on-exit",
      "--x",
      "70%",
      "--y",
      "4%",
      "--width",
      "28%",
      "--height",
      "72%",
      "--name",
      "Thread Info",
      "--",
      "t3pane",
      "attach",
    ]);

    // tmux 3.8+ top-right anchored to main thread pane (right of 32-col sidebar)
    expect(
      computeTmuxFloatGeometry({
        winW: 160,
        winH: 45,
        pane: { left: 33, top: 0, width: 127, height: 45 },
        is38Plus: true,
        opts: { widthCols: 38, heightRows: 26, anchor: "top-right" },
      }),
    ).toEqual({
      width: 40,
      height: 28,
      originX: 119,
      originY: 1,
    });

    // tmux 3.7 accounts for +2 border frame cells so frame (62..101) stays inside main-thread (33..102)
    expect(
      computeTmuxFloatGeometry({
        winW: 160,
        winH: 45,
        pane: { left: 33, top: 0, width: 70, height: 45 },
        is38Plus: false,
        opts: { widthCols: 38, heightRows: 26, anchor: "top-right" },
      }),
    ).toEqual({
      width: 38,
      height: 26,
      originX: 62,
      originY: 1,
    });

    // tmux 3.7 on full right-edge pane never overflows window width (119 + 40 = 159 < 160)
    const tmux37RightEdge = computeTmuxFloatGeometry({
      winW: 160,
      winH: 45,
      pane: { left: 33, top: 0, width: 127, height: 45 },
      is38Plus: false,
      opts: { widthCols: 38, heightRows: 26, anchor: "top-right" },
    });
    expect(tmux37RightEdge).toEqual({
      width: 38,
      height: 26,
      originX: 119,
      originY: 1,
    });
    expect(tmux37RightEdge.originX + tmux37RightEdge.width + 2).toBeLessThan(160);

    // tmux centered default unchanged
    expect(
      computeTmuxFloatGeometry({
        winW: 160,
        winH: 45,
        is38Plus: true,
        opts: { widthCols: 108, heightRows: 30 },
      }),
    ).toEqual({
      width: 110,
      height: 32,
      originX: 25,
      originY: 6,
    });
  });
});

async function withMockHerdrSnapshot<T>(
  snapshot: Record<string, unknown>,
  fn: (mux: HerdrMuxProvider) => Promise<T>,
): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-herdr-test-"));
  const sockPath = path.join(tmpDir, "herdr.sock");
  const server = net.createServer((sock) => {
    let buf = "";
    sock.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl)) as { id: string; method: string };
      if (req.method === "session.snapshot") {
        sock.end(`${JSON.stringify({ id: req.id, result: { snapshot } })}\n`);
      } else {
        sock.end(`${JSON.stringify({ id: req.id, error: { code: "unknown_method", message: req.method } })}\n`);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(sockPath, () => resolve());
  });

  try {
    return await fn(new HerdrMuxProvider(sockPath, "pane-1"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("HerdrMuxProvider.listPanes", () => {
  test("lists panes from standard snapshot pane_ids with accurate focus", async () => {
    const panes = await withMockHerdrSnapshot(
      {
        focused_pane_id: "pane-2",
        tabs: [
          { tab_id: "t-1", workspace_id: "ws-1", pane_ids: ["pane-1", "pane-2"] },
          { tab_id: "t-2", workspace_id: "ws-1", pane_ids: ["pane-3"] },
        ],
      },
      (mux) => mux.listPanes(),
    );

    expect(panes).toEqual([
      { id: "pane-1", focused: false },
      { id: "pane-2", focused: true },
      { id: "pane-3", focused: false },
    ]);
  });

  test("falls back to layouts panes when snapshot omits pane_ids", async () => {
    const panes = await withMockHerdrSnapshot(
      {
        focused_pane_id: "pane-2",
        tabs: [{ tab_id: "t-1", workspace_id: "ws-1" }],
        layouts: [
          {
            tab_id: "t-1",
            zoomed: false,
            panes: [{ pane_id: "pane-1" }, { pane_id: "pane-2" }],
          },
        ],
      },
      (mux) => mux.listPanes(),
    );

    expect(panes).toEqual([
      { id: "pane-1", focused: false },
      { id: "pane-2", focused: true },
    ]);
  });

  test("deduplicates panes when both pane_ids and layouts panes are present", async () => {
    const panes = await withMockHerdrSnapshot(
      {
        focused_pane_id: "pane-3",
        tabs: [{ tab_id: "t-1", workspace_id: "ws-1", pane_ids: ["pane-1", "pane-2"] }],
        layouts: [
          {
            tab_id: "t-1",
            zoomed: false,
            panes: [{ pane_id: "pane-2" }, { pane_id: "pane-1" }, { pane_id: "pane-3" }],
          },
        ],
      },
      (mux) => mux.listPanes(),
    );

    expect(panes).toEqual([
      { id: "pane-1", focused: false },
      { id: "pane-2", focused: false },
      { id: "pane-3", focused: true },
    ]);
  });

  test("ignores empty or non-string pane IDs across both sources", async () => {
    const panes = await withMockHerdrSnapshot(
      {
        focused_pane_id: "pane-1",
        tabs: [{ tab_id: "t-1", workspace_id: "ws-1", pane_ids: ["", "pane-1", null] }],
        layouts: [
          {
            tab_id: "t-1",
            panes: [{ pane_id: "" }, { pane_id: "pane-2" }, { pane_id: undefined }],
          },
        ],
      },
      (mux) => mux.listPanes(),
    );

    expect(panes).toEqual([
      { id: "pane-1", focused: true },
      { id: "pane-2", focused: false },
    ]);
  });
});

describe("RexMuxProvider.openShell", () => {
  test("omits --interactive when opening a default shell split without a command", async () => {
    const calls: Array<readonly string[]> = [];
    const mux = new RexMuxProvider({
      server: "",
      block: "block:origin",
      exec: async (argv) => {
        calls.push(argv);
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            anchor_id: "block:origin",
            block_ids: ["block:new-shell"],
          }),
          stderr: "",
        };
      },
    });

    const paneId = await mux.openShell("/tmp/worktree", {
      direction: "down",
      originPaneId: "block:origin",
      ratio: 0.32,
      title: "Shell",
      focus: true,
    });

    expect(paneId).toBe("block:new-shell");
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("--interactive");
    expect(calls[0]).toEqual([
      "rex",
      "split",
      "--split=below",
      "-c",
      "/tmp/worktree",
      "--json",
      "-s",
      "block:origin",
      "-b",
      "block:origin",
      "--ratio=32",
      "--label",
      "Shell",
      "--focus=true",
    ]);
  });
});
