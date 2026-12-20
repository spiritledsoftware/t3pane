import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { detectMuxCandidates, resolveMuxProvider } from "../src/mux/detect.ts";
import { parseSemverPair, versionAtLeast } from "../src/mux/exec.ts";
import { HerdrMuxProvider } from "../src/mux/providers/herdr.ts";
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
