import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { detectMuxCandidates } from "../src/mux/detect.ts";
import { parseSemverPair, versionAtLeast } from "../src/mux/exec.ts";
import { HerdrMuxProvider } from "../src/mux/providers/herdr.ts";
import { HerdrAppMuxProvider } from "../src/mux/providers/herdrApp.ts";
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
  ZellijMuxProvider,
  buildZellijFloatArgs,
  computeZellijTopRightGeometry,
  parseZellijNumericPaneId,
} from "../src/mux/providers/zellij.ts";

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

  test("rex, zellij, and tmux float positioning support top-right anchor relative to origin pane", () => {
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

  test("honors explicit constructor options without leaking process.env.REX_*", async () => {
    const prevServer = process.env.REX_SERVER;
    const prevSession = process.env.REX_SESSION;
    const prevBlock = process.env.REX_BLOCK;
    process.env.REX_SERVER = "unix:///host/rex.sock";
    process.env.REX_SESSION = "host-session";
    process.env.REX_BLOCK = "host-block";

    try {
      const explicitCalls: Array<readonly string[]> = [];
      const explicitMux = new RexMuxProvider({
        server: undefined,
        session: undefined,
        block: undefined,
        exec: async (argv) => {
          explicitCalls.push(argv);
          return {
            exitCode: 0,
            stdout: JSON.stringify({ block_id: "whoami-block", session_id: "whoami-session" }),
            stderr: "",
          };
        },
      });

      const current = await explicitMux.findCurrentPane();
      expect(current).toBe("whoami-block");
      expect(explicitCalls).toEqual([["rex", "whoami", "--json"]]);

      // Empty string options also do not fall back to host process.env
      const scopedCalls: Array<readonly string[]> = [];
      const scopedMux = new RexMuxProvider({
        server: "",
        session: "",
        block: "custom-block",
        exec: async (argv) => {
          scopedCalls.push(argv);
          return { exitCode: 0, stdout: JSON.stringify({ block_id: "new-1" }), stderr: "" };
        },
      });
      await scopedMux.openShell("/tmp/work", { direction: "down" });
      expect(scopedCalls[0]).not.toContain("-S");
      expect(scopedCalls[0]).not.toContain("host-session");
      expect(scopedCalls[0]).not.toContain("host-block");
      expect(scopedCalls[0]).toContain("custom-block");

      // Omitting options altogether still falls back to process.env.REX_*
      const envMux = new RexMuxProvider();
      expect(await envMux.findCurrentPane()).toBe("host-block");
    } finally {
      if (prevServer === undefined) delete process.env.REX_SERVER;
      else process.env.REX_SERVER = prevServer;
      if (prevSession === undefined) delete process.env.REX_SESSION;
      else process.env.REX_SESSION = prevSession;
      if (prevBlock === undefined) delete process.env.REX_BLOCK;
      else process.env.REX_BLOCK = prevBlock;
    }
  });
});

describe("HerdrAppMuxProvider.focusPane", () => {
  test("throws when target pane is missing so SurfaceManager stale-surface recovery runs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3p-ha-"));
    const sockPath = path.join(tmpDir, "hc.sock");
    const server = net.createServer((socket) => {
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const req = JSON.parse(line) as { id: number; method: string };
          if (req.method === "doc.get") {
            socket.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  blocks: [{ id: "pane-live", content: { terminal: "term-live" } }],
                },
              })}\n`,
            );
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(sockPath, resolve));
    try {
      const mux = new HerdrAppMuxProvider(sockPath, "term-live", "/bin/true");
      await expect(mux.focusPane("term-missing")).rejects.toThrow(
        "herdr-app could not resolve pane for terminal term-missing",
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("ZellijMuxProvider invalid originPaneId guards", () => {
  test("parseZellijNumericPaneId rejects invalid non-empty IDs instead of coercing null to 0", () => {
    expect(parseZellijNumericPaneId("terminal_0")).toBe(0);
    expect(parseZellijNumericPaneId("0")).toBe(0);
    expect(parseZellijNumericPaneId("terminal_12")).toBe(12);
    expect(parseZellijNumericPaneId("plugin_1")).toBeNull();
    expect(parseZellijNumericPaneId("invalid-pane")).toBeNull();
    expect(parseZellijNumericPaneId("")).toBeNull();
    expect(parseZellijNumericPaneId(undefined)).toBeNull();
  });

  test("openSplit and openFloat do not match terminal_0 when originPaneId is invalid", async () => {
    const calls: Array<readonly string[]> = [];
    const execMock: NonNullable<ConstructorParameters<typeof ZellijMuxProvider>[2]> = async (
      argv,
    ) => {
      calls.push(argv);
      if (argv.includes("list-panes")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              id: 0,
              is_plugin: false,
              exited: false,
              tab_id: 7,
              pane_x: 10,
              pane_y: 0,
              pane_columns: 80,
              pane_rows: 40,
            },
          ]),
          stderr: "",
        };
      }
      if (argv.includes("list-tabs")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([{ tab_id: 7, are_floating_panes_visible: true }]),
          stderr: "",
        };
      }
      if (argv.includes("new-pane")) {
        return { exitCode: 0, stdout: "terminal_9\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };

    const mux = new ZellijMuxProvider("sess-1", "terminal_0", execMock);

    // Invalid originPaneId must NOT query/hide floating panes on terminal_0's tab
    await mux.openSplit(["t3pane", "attach"], {
      direction: "right",
      originPaneId: "plugin_1",
      focus: true,
    });
    expect(calls.some((c) => c.includes("hide-floating-panes"))).toBe(false);
    expect(calls.some((c) => c.includes("list-panes"))).toBe(false);

    // Invalid originPaneId must NOT resolve terminal_0's geometry for top-right float (falls back to %)
    calls.length = 0;
    await mux.openFloat(["t3pane", "attach"], {
      widthCols: 38,
      heightRows: 26,
      anchor: "top-right",
      originPaneId: "plugin_1",
      focus: true,
    });
    expect(calls.some((c) => c.includes("list-panes"))).toBe(false);
    const floatCall = calls.find((c) => c.includes("--floating"));
    expect(floatCall).toBeDefined();
    expect(floatCall!.some((arg) => arg.endsWith("%"))).toBe(true);

    // Valid terminal_0 DOES still match id === 0
    calls.length = 0;
    await mux.openSplit(["t3pane", "attach"], {
      direction: "right",
      originPaneId: "terminal_0",
      focus: true,
    });
    expect(calls.some((c) => c.includes("hide-floating-panes"))).toBe(true);
  });
});
