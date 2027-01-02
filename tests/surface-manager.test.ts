import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { HelloPayload } from "../src/attach/protocol.ts";
import {
  DETAILS_FLOAT_HEIGHT_ROWS,
  DETAILS_FLOAT_WIDTH_COLS,
  SurfaceManager,
  buildRunAndStayShellArgv,
} from "../src/daemon/surfaceManager.ts";
import type { VirtualTtyConnection } from "../src/daemon/virtualTty.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import {
  MuxUnsupportedError,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitOptions,
} from "../src/mux/types.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";

// Isolate config/state dirs so tests never touch the developer's ~/.t3 or ~/.config/t3pane
const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-sm-unit-"));
process.env.XDG_CONFIG_HOME = path.join(isolatedRoot, "config");
process.env.XDG_STATE_HOME = path.join(isolatedRoot, "state");
process.env.T3_HOME = path.join(isolatedRoot, "t3home");

interface FakeMuxPane {
  readonly id: string;
  readonly floating: boolean;
  readonly shell: boolean;
}

class FakeAsyncMuxProvider implements MuxProvider {
  readonly name: MuxProvider["name"];
  readonly capabilities: MuxCapabilities;

  readonly originPaneId = "pane-origin";
  readonly livePanes = new Map<string, FakeMuxPane>([
    ["pane-origin", { id: "pane-origin", floating: false, shell: false }],
  ]);
  readonly focusedPanes: string[] = [];
  readonly openedFloats: FloatOptions[] = [];
  readonly openedSplits: SplitOptions[] = [];
  readonly openedSplitArgvs: Array<ReadonlyArray<string>> = [];
  readonly openedShells: Array<{ readonly cwd: string; readonly options: SplitOptions }> = [];
  failNextFloat = false;
  failAllSplits = false;
  private nextId = 1;

  constructor(options?: {
    readonly name?: MuxProvider["name"];
    readonly nativeFloats?: boolean;
  }) {
    this.name = options?.name ?? "rex";
    this.capabilities = {
      nativeSplits: true,
      nativeFloats: options?.nativeFloats ?? true,
      focusById: true,
      focusDirection: true,
      nativeShell: true,
    };
  }

  private async tick(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }

  async findCurrentPane(): Promise<string | null> {
    return this.originPaneId;
  }

  async openSplit(argv: ReadonlyArray<string>, options: SplitOptions): Promise<string> {
    await this.tick();
    this.openedSplitArgvs.push(argv);
    this.openedSplits.push(options);
    if (this.failAllSplits) {
      throw new Error("simulated split failure");
    }
    const id = `pane-${this.nextId++}`;
    this.livePanes.set(id, { id, floating: false, shell: false });
    return id;
  }

  async openFloat(_argv: ReadonlyArray<string>, options: FloatOptions): Promise<string> {
    await this.tick();
    this.openedFloats.push(options);
    if (!this.capabilities.nativeFloats || this.failNextFloat) {
      this.failNextFloat = false;
      throw new MuxUnsupportedError(this.name, "nativeFloats", "simulated float failure");
    }
    const id = `pane-${this.nextId++}`;
    this.livePanes.set(id, { id, floating: true, shell: false });
    return id;
  }

  async openShell(cwd: string, options: SplitOptions): Promise<string> {
    await this.tick();
    this.openedShells.push({ cwd, options });
    const id = `pane-${this.nextId++}`;
    this.livePanes.set(id, { id, floating: false, shell: true });
    return id;
  }

  async focusPane(paneId: string): Promise<void> {
    await this.tick();
    if (!this.livePanes.has(paneId)) {
      throw new Error(`Pane not found: ${paneId}`);
    }
    this.focusedPanes.push(paneId);
  }

  async closePane(paneId: string): Promise<void> {
    await this.tick();
    this.livePanes.delete(paneId);
  }

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    return [...this.livePanes.values()].map((p) => ({
      id: p.id,
      floating: p.floating,
    }));
  }
}

const dummyRuntime = {
  discovered: null,
  hasAuth: false,
  notifyWakeup() {},
  async dispose() {},
} as unknown as T3ClientRuntime;

function createFakeSocket() {
  let destroyed = false;
  let ended = false;
  const socket = {
    get destroyed() {
      return destroyed;
    },
    get writable() {
      return !destroyed && !ended;
    },
    write() {
      return true;
    },
    end() {
      ended = true;
      return socket;
    },
    destroy() {
      destroyed = true;
      return socket;
    },
  };
  return socket as unknown as net.Socket;
}

function createFakeHello(surfaceId: string): HelloPayload {
  return {
    surfaceId,
    cols: 120,
    rows: 40,
    pid: process.pid,
    env: {},
  };
}

function createNativeManager(options?: {
  readonly name?: MuxProvider["name"];
  readonly nativeFloats?: boolean;
  readonly createRendererFn?: (
    socket: net.Socket,
    hello: HelloPayload,
  ) => Promise<VirtualTtyConnection>;
}) {
  const mux = new FakeAsyncMuxProvider({
    name: options?.name,
    nativeFloats: options?.nativeFloats,
  });
  const appState = createAppState();
  let quitCalled = false;
  const sm = new SurfaceManager({
    runtime: dummyRuntime,
    appState,
    mux,
    socketPath: "/tmp/unused.sock",
    cliEntryPath: "/unused/cli.ts",
    mountFn: async () => {},
    createRendererFn: options?.createRendererFn as never,
    originPaneId: mux.originPaneId,
    onQuit: async () => {
      quitCalled = true;
    },
  });
  return { sm, mux, appState, getQuitCalled: () => quitCalled };
}

function createSinglePaneManager() {
  const appState = createAppState();
  const mux = new NoneMuxProvider();
  const sm = new SurfaceManager({
    runtime: dummyRuntime,
    appState,
    mux,
    socketPath: "/tmp/unused.sock",
    cliEntryPath: "/unused/cli.ts",
    mountFn: async () => {},
    onQuit: async () => {},
  });
  return { sm, appState };
}

function assertNoOrphanedOrDuplicatePanes(sm: SurfaceManager, mux: FakeAsyncMuxProvider): void {
  const tracked = new Set<string>();
  for (const s of sm.listSurfaces()) {
    if (s.paneId !== null) {
      expect(tracked.has(s.paneId)).toBe(false);
      tracked.add(s.paneId);
      const live = mux.livePanes.get(s.paneId);
      expect(live).toBeDefined();
      expect(s.floating).toBe(live!.floating);
    }
  }
  for (const pane of mux.livePanes.values()) {
    if (pane.id === mux.originPaneId || pane.shell) continue;
    expect(tracked.has(pane.id)).toBe(true);
  }
}

describe("SurfaceManager native split lifecycle", () => {
  test("concurrent openSurface + closeSurface leaves zero orphaned mux panes", async () => {
    const { sm, mux } = createNativeManager();
    await Promise.all([sm.openSurface("diff"), sm.closeSurface("diff")]);
    assertNoOrphanedOrDuplicatePanes(sm, mux);
    expect(sm.listSurfaces().filter((s) => s.id === "diff")).toHaveLength(0);
    expect([...mux.livePanes.keys()]).toEqual([mux.originPaneId]);
  });

  test("concurrent openSurface + openSurface on the same surface creates one pane without duplicates", async () => {
    const { sm, mux } = createNativeManager();
    const [first, second] = await Promise.all([sm.openSurface("diff"), sm.openSurface("diff")]);
    assertNoOrphanedOrDuplicatePanes(sm, mux);
    expect(first?.paneId).toBeTruthy();
    expect(second?.paneId).toBe(first?.paneId);
    const nonOriginPanes = [...mux.livePanes.keys()].filter((id) => id !== mux.originPaneId);
    expect(nonOriginPanes).toHaveLength(1);
  });

  test("concurrent openSurface + detachAll leaves zero orphaned mux panes", async () => {
    const { sm, mux } = createNativeManager();
    await Promise.all([sm.openSurface("diff"), sm.detachAll()]);
    assertNoOrphanedOrDuplicatePanes(sm, mux);
    expect([...mux.livePanes.keys()]).toEqual([mux.originPaneId]);
  });

  test("concurrent openSurface + openTerminal + quitAll closes all panes and prevents post-quit opens", async () => {
    const { sm, mux, getQuitCalled } = createNativeManager();
    await Promise.all([
      sm.openSurface("diff"),
      sm.openTerminal({ cwd: "/tmp", isLocalEnvironment: true }),
      sm.quitAll(),
      sm.openSurface("files"),
    ]);
    expect(getQuitCalled()).toBe(true);
    expect(sm.listSurfaces()).toHaveLength(0);
    expect([...mux.livePanes.keys()]).toEqual([mux.originPaneId]);
  });

  test("native float fallback to split sets floating=false so focusNextSurface reaches it", async () => {
    const { sm, mux, appState } = createNativeManager();
    await sm.materializeInitialSplit(mux.originPaneId);
    appState.setFocusedSurfaceId("main-thread");

    mux.failNextFloat = true;
    const record = await sm.openSurface("diff", { floating: true });
    expect(record).not.toBeNull();
    expect(record!.paneId).not.toBeNull();
    expect(record!.floating).toBe(false);
    expect(mux.livePanes.get(record!.paneId!)?.floating).toBe(false);

    // Cycle focus across open non-floating surfaces and confirm "diff" is reachable
    const visited = new Set<string>([appState.focusedSurfaceId()]);
    for (let i = 0; i < 4; i++) {
      await sm.focusNextSurface(1);
      visited.add(appState.focusedSurfaceId());
    }
    expect(visited.has("diff")).toBe(true);
  });

  test("reopening a surface with a dead pane while old socket disconnects keeps new pane tracked", async () => {
    let oldTtyDestroyed = false;
    const { sm, mux } = createNativeManager({
      createRendererFn: async () =>
        ({
          renderer: { on() {} },
          async destroy() {
            await new Promise((resolve) => setTimeout(resolve, 1));
            oldTtyDestroyed = true;
          },
        }) as unknown as VirtualTtyConnection,
    });

    const first = await sm.openSurface("diff");
    expect(first?.paneId).toBeTruthy();
    const oldPaneId = first!.paneId!;

    const oldSocket = createFakeSocket();
    const attached = await sm.attachClient(oldSocket, createFakeHello("diff"));
    expect(attached?.socket).toBe(oldSocket);

    // Simulate the old mux pane dying externally before reopen
    mux.livePanes.delete(oldPaneId);

    const [reopened] = await Promise.all([
      sm.openSurface("diff"),
      sm.handleClientDisconnect("diff", oldSocket),
    ]);

    expect(oldTtyDestroyed).toBe(true);
    expect(reopened).not.toBeNull();
    expect(reopened!.paneId).toBeTruthy();
    expect(reopened!.paneId).not.toBe(oldPaneId);
    expect(sm.getSurface("diff")?.paneId).toBe(reopened!.paneId);
    assertNoOrphanedOrDuplicatePanes(sm, mux);
  });

  test("late attachClient after quitAll returns null without registering a surface or leaking a renderer", async () => {
    let rendererCreated = 0;
    let rendererDestroyed = 0;
    const { sm } = createNativeManager({
      createRendererFn: async () => {
        rendererCreated++;
        return {
          renderer: { on() {} },
          async destroy() {
            rendererDestroyed++;
          },
        } as unknown as VirtualTtyConnection;
      },
    });

    await sm.quitAll();

    const lateSocket = createFakeSocket();
    const result = await sm.attachClient(lateSocket, createFakeHello("diff"));
    expect(result).toBeNull();
    expect(sm.listSurfaces()).toHaveLength(0);
    expect(rendererCreated).toBe(0);
    expect(rendererDestroyed).toBe(0);
  });
});

describe("SurfaceManager single-pane maximize and focus consistency", () => {
  test("closeSurface resets rightPanelMaximized to false", async () => {
    const { sm, appState } = createSinglePaneManager();
    await sm.openSurface("diff");
    appState.setRightPanelMaximized(true);
    expect(appState.rightPanelMaximized()).toBe(true);

    await sm.closeSurface("active");
    expect(appState.singleRightSurface()).toBeNull();
    expect(appState.rightPanelMaximized()).toBe(false);
    expect(appState.focusedRegion()).toBe("main");
  });

  test("toggling off sidebar while focused moves focusedRegion to main", async () => {
    const { sm, appState } = createSinglePaneManager();
    appState.setSidebarVisible(true);
    appState.setFocusedRegion("sidebar");

    await sm.openSurface("sidebar");
    expect(appState.sidebarVisible()).toBe(false);
    expect(appState.focusedRegion()).toBe("main");
  });

  test("toggling details in native float mode opens top-right floating pane and toggles closed cleanly", async () => {
    const { sm, mux, appState } = createNativeManager();
    await sm.materializeInitialSplit(mux.originPaneId);
    appState.setFocusedSurfaceId("main-thread");

    const opened = await sm.openSurface("details", { title: "Thread Info" });
    expect(opened).not.toBeNull();
    expect(opened!.floating).toBe(true);
    expect(opened!.paneId).toBeTruthy();
    expect(appState.detailsPanel()).toEqual({
      kind: "float",
      surfaceId: "details",
      originSurfaceId: "main-thread",
    });
    expect(sm.hasOpenSurfaceKind("details")).toBe(true);
    expect(sm.hasOpenRightPanel()).toBe(false);
    expect(mux.openedFloats).toHaveLength(1);
    expect(mux.openedFloats[0]).toEqual({
      originPaneId: mux.originPaneId,
      anchor: "top-right",
      widthCols: DETAILS_FLOAT_WIDTH_COLS,
      heightRows: DETAILS_FLOAT_HEIGHT_ROWS,
      title: "Thread Info",
      focus: true,
    });
    assertNoOrphanedOrDuplicatePanes(sm, mux);

    // noToggle focuses the open float instead of closing it
    const refocused = await sm.openSurface("details", { noToggle: true });
    expect(refocused?.paneId).toBe(opened!.paneId);
    expect(appState.detailsPanel().kind).toBe("float");

    // Toggling again closes the floating pane and restores focus to main-thread
    const closed = await sm.openSurface("details");
    expect(closed).toBeNull();
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });
    expect(sm.hasOpenSurfaceKind("details")).toBe(false);
    expect(appState.focusedSurfaceId()).toBe("main-thread");
    expect(mux.focusedPanes[mux.focusedPanes.length - 1]).toBe(mux.originPaneId);
    assertNoOrphanedOrDuplicatePanes(sm, mux);
  });

  test("popped-out thread pane anchors details float to itself, preserves params, and restores focus to it", async () => {
    const { sm, mux, appState } = createNativeManager();
    await sm.materializeInitialSplit(mux.originPaneId);

    const popout = await sm.openSurface("thread", {
      id: "thread-popout-1",
      params: { environmentId: "env-2", threadId: "t-99" },
      title: "Popout Thread",
    });
    expect(popout?.paneId).toBeTruthy();

    const details = await sm.openSurface("details", {
      originSurfaceId: popout!.id,
      params: popout!.params,
      title: "Thread Info",
    });
    expect(details?.floating).toBe(true);
    expect(details?.params).toEqual({ environmentId: "env-2", threadId: "t-99" });
    expect(mux.openedFloats[mux.openedFloats.length - 1]?.originPaneId).toBe(popout!.paneId!);
    expect(appState.detailsPanel()).toEqual({
      kind: "float",
      surfaceId: "details",
      originSurfaceId: popout!.id,
    });

    await sm.closeSurface("details");
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });
    expect(appState.focusedSurfaceId()).toBe(popout!.id);
    expect(mux.focusedPanes[mux.focusedPanes.length - 1]).toBe(popout!.paneId!);
    assertNoOrphanedOrDuplicatePanes(sm, mux);
  });

  test("native float failure on details falls back to in-pane popover rather than opening a split pane", async () => {
    const { sm, mux, appState } = createNativeManager();
    await sm.materializeInitialSplit(mux.originPaneId);
    const splitsBefore = mux.openedSplits.length;

    mux.failNextFloat = true;
    const res = await sm.openSurface("details");
    expect(res).toBeNull();
    expect(mux.openedSplits.length).toBe(splitsBefore);
    expect(appState.detailsPanel()).toEqual({ kind: "popover", surfaceId: "main-thread" });
    expect(sm.hasOpenSurfaceKind("details")).toBe(true);
    assertNoOrphanedOrDuplicatePanes(sm, mux);

    // Second toggle closes the fallback popover
    await sm.openSurface("details");
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });
    expect(sm.hasOpenSurfaceKind("details")).toBe(false);
  });

  test("opening details from overlay keeps focus on details when overlay closes", async () => {
    const { sm, mux, appState } = createNativeManager();
    await sm.materializeInitialSplit(mux.originPaneId);

    await sm.openOverlay({ kind: "command-palette" });
    expect(appState.focusedSurfaceId()).toBe("overlay");

    const details = await sm.openSurface("details");
    expect(details?.floating).toBe(true);
    expect(appState.focusedSurfaceId()).toBe("details");

    await sm.closeOverlay();
    expect(appState.focusedSurfaceId()).toBe("details");
    expect(appState.detailsPanel().kind).toBe("float");
    assertNoOrphanedOrDuplicatePanes(sm, mux);
  });

  test("herdr / non-native-float split mode toggles in-pane details popover on origin thread without creating a split pane", async () => {
    const { sm, mux, appState } = createNativeManager({ name: "herdr", nativeFloats: false });
    await sm.materializeInitialSplit(mux.originPaneId);
    const splitsBefore = mux.openedSplits.length;
    appState.setFocusedSurfaceId("sidebar");

    const opened = await sm.openSurface("details");
    expect(opened).toBeNull();
    expect(mux.openedSplits.length).toBe(splitsBefore);
    expect(mux.openedFloats).toHaveLength(0);
    expect(appState.detailsPanel()).toEqual({ kind: "popover", surfaceId: "main-thread" });
    expect(sm.hasOpenSurfaceKind("details")).toBe(true);
    expect(appState.focusedSurfaceId()).toBe("main-thread");
    expect(mux.focusedPanes[mux.focusedPanes.length - 1]).toBe(mux.originPaneId);

    // Popped-out thread pane in herdr opens popover on itself without stealing focus to main-thread
    const popout = await sm.openSurface("thread", {
      id: "subagent-1",
      params: { environmentId: "env-1", threadId: "t-sub" },
    });
    expect(popout?.paneId).toBeTruthy();
    await sm.openSurface("details", { originSurfaceId: popout!.id });
    expect(appState.detailsPanel()).toEqual({ kind: "popover", surfaceId: popout!.id });
    expect(appState.focusedSurfaceId()).toBe(popout!.id);

    // Moving focus to another pane in herdr dismisses the in-pane popover (focus-out)
    await sm.focusNextSurface(1);
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });

    // Reopen popover on popped-out pane, then close the popped-out pane -> popover resets cleanly
    await sm.openSurface("details", { originSurfaceId: popout!.id });
    expect(appState.detailsPanel()).toEqual({ kind: "popover", surfaceId: popout!.id });
    await sm.closeSurface(popout!.id);
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });
    expect(sm.hasOpenSurfaceKind("details")).toBe(false);
    assertNoOrphanedOrDuplicatePanes(sm, mux);
  });

  test("toggling details in single-pane mode opens floating popover on main thread without creating a right split", async () => {
    const { sm, appState } = createSinglePaneManager();
    appState.setSingleMainView("settings");
    appState.setFocusedRegion("sidebar");

    await sm.openSurface("details");
    expect(appState.detailsPanel()).toEqual({ kind: "popover", surfaceId: "main" });
    expect(appState.singleMainView()).toBe("thread");
    expect(appState.singleRightSurface()).toBeNull();
    expect(appState.focusedRegion()).toBe("main");
    expect(sm.hasOpenSurfaceKind("details")).toBe(true);
    expect(sm.hasOpenRightPanel()).toBe(false);

    // Second toggle closes the popover
    await sm.openSurface("details");
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });
    expect(sm.hasOpenSurfaceKind("details")).toBe(false);
  });

  test("single-pane popover dismisses on view switch, focus change, thread switch, and history navigation", async () => {
    const { sm, appState } = createSinglePaneManager();
    appState.selectThread(EnvironmentId.make("env-1"), ThreadId.make("t-1"));

    // View switch closes popover
    await sm.openSurface("details");
    expect(appState.detailsPanel().kind).toBe("popover");
    await sm.openSurface("settings");
    expect(appState.singleMainView()).toBe("settings");
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });

    // Moving focus away from main closes popover (focus-out dismissal)
    await sm.openSurface("details");
    expect(appState.detailsPanel().kind).toBe("popover");
    await sm.focusNextSurface(1);
    expect(appState.focusedRegion()).toBe("sidebar");
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });

    // Switching threads closes popover
    await sm.openSurface("details");
    expect(appState.detailsPanel().kind).toBe("popover");
    appState.selectThread(EnvironmentId.make("env-1"), ThreadId.make("t-2"));
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });

    // goBack() closes popover
    await sm.openSurface("details");
    expect(appState.detailsPanel().kind).toBe("popover");
    appState.goBack();
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });
  });

  test("opening details unmaximizes a maximized right panel and toggleRightPanelMaximized closes open popover", async () => {
    const { sm, appState } = createSinglePaneManager();
    await sm.openSurface("diff");
    expect(sm.toggleRightPanelMaximized()).toBe(true);
    expect(appState.rightPanelMaximized()).toBe(true);

    await sm.openSurface("details");
    expect(appState.detailsPanel()).toEqual({ kind: "popover", surfaceId: "main" });
    expect(appState.rightPanelMaximized()).toBe(false);
    expect(appState.singleRightSurface()).toBe("diff");
    expect(appState.focusedRegion()).toBe("main");

    // Re-maximizing closes the popover and moves focus to right
    expect(sm.toggleRightPanelMaximized()).toBe(true);
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });
    expect(appState.focusedRegion()).toBe("right");

    await sm.openSurface("details");
    await sm.closeSurface("details");
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });
    expect(appState.singleRightSurface()).toBe("diff");
  });

  test("focusNextSurface skips auto-hidden Sidebar at narrow widths (F6 / Shift+F6)", async () => {
    const { sm, appState } = createSinglePaneManager();
    appState.setSidebarVisible(true);
    await sm.openSurface("diff");
    expect(appState.focusedRegion()).toBe("right");

    // At 80 cols with Diffs open, Sidebar is auto-hidden even though sidebarVisible() is true
    appState.setSinglePaneTerminalWidth(80);
    await sm.focusNextSurface(1);
    expect(appState.focusedRegion()).toBe("main");
    await sm.focusNextSurface(1);
    expect(appState.focusedRegion()).toBe("right");
    await sm.focusNextSurface(-1);
    expect(appState.focusedRegion()).toBe("main");

    // At 130 cols with Diffs open, Sidebar is visible and included in the focus cycle
    appState.setSinglePaneTerminalWidth(130);
    await sm.focusNextSurface(-1);
    expect(appState.focusedRegion()).toBe("sidebar");
    await sm.focusNextSurface(1);
    expect(appState.focusedRegion()).toBe("main");
    await sm.focusNextSurface(1);
    expect(appState.focusedRegion()).toBe("right");
  });

  test("closeActiveSecondarySurface closes open Details popover, right panel, or secondary view from Command Palette in single-pane mode", async () => {
    const { sm, appState } = createSinglePaneManager();

    // 1. Open right panel + Command Palette -> closes overlay and right panel
    await sm.openSurface("diff");
    expect(appState.singleRightSurface()).toBe("diff");
    await sm.openOverlay({ kind: "command-palette" });
    expect(appState.overlay().kind).toBe("command-palette");

    await sm.closeActiveSecondarySurface("single");
    expect(appState.overlay().kind).toBe("none");
    expect(appState.singleRightSurface()).toBeNull();
    expect(appState.focusedRegion()).toBe("main");

    // 2. Open in-pane Details popover + Command Palette -> closes overlay and Details popover
    await sm.openSurface("details");
    expect(appState.detailsPanel()).toEqual({ kind: "popover", surfaceId: "main" });
    await sm.openOverlay({ kind: "command-palette" });

    await sm.closeActiveSecondarySurface("single");
    expect(appState.overlay().kind).toBe("none");
    expect(appState.detailsPanel()).toEqual({ kind: "closed" });

    // 3. Open secondary main view (PRs) + Command Palette -> closes overlay and returns to thread
    await sm.openSurface("pull-requests");
    expect(appState.singleMainView()).toBe("pull-requests");
    await sm.openOverlay({ kind: "command-palette" });

    await sm.closeActiveSecondarySurface("single");
    expect(appState.overlay().kind).toBe("none");
    expect(appState.singleMainView()).toBe("thread");
  });

  test("closeActiveSecondarySurface from Command Palette closes the active secondary pane in native split mode", async () => {
    const { sm, mux, appState } = createNativeManager({ name: "rex", nativeFloats: true });
    await sm.materializeInitialSplit(mux.originPaneId);

    // Open a secondary Diff pane (now focused)
    const diff = await sm.openSurface("diff");
    expect(diff).not.toBeNull();
    expect(appState.focusedSurfaceId()).toBe(diff!.id);
    expect(sm.listSurfaces().some((s) => s.id === diff!.id)).toBe(true);

    // Open Command Palette floating overlay (focus shifts to "overlay")
    await sm.openOverlay({ kind: "command-palette" });
    expect(appState.focusedSurfaceId()).toBe("overlay");
    expect(sm.listSurfaces().some((s) => s.id === "overlay")).toBe(true);

    // Execute Close Active Secondary Pane from the Command Palette overlay
    await sm.closeActiveSecondarySurface("overlay");
    expect(appState.overlay().kind).toBe("none");
    expect(sm.listSurfaces().some((s) => s.id === "overlay")).toBe(false);
    expect(sm.listSurfaces().some((s) => s.id === diff!.id)).toBe(false);
    expect(mux.livePanes.has(diff!.paneId!)).toBe(false);
    expect(appState.focusedSurfaceId()).toBe("main-thread");

    // Also works when Command Palette was opened from main-thread while a secondary pane is open
    const files = await sm.openSurface("files");
    expect(files).not.toBeNull();
    appState.setFocusedSurfaceId("main-thread");
    await sm.openOverlay({ kind: "command-palette" });
    await sm.closeActiveSecondarySurface("overlay");
    expect(sm.listSurfaces().some((s) => s.id === files!.id)).toBe(false);
    expect(appState.focusedSurfaceId()).toBe("main-thread");
  });

  test("openTerminal executes command in native split or T3 PTY while preserving command-less behavior", async () => {
    // 1. Native split + local environment with command -> runs command via openSplit (not idle openShell)
    const native = createNativeManager();
    await native.sm.openTerminal({
      cwd: "/repo/app",
      isLocalEnvironment: true,
      title: "Script: dev",
      command: "bun run dev",
    });
    expect(native.mux.openedShells).toHaveLength(0);
    expect(native.mux.openedSplitArgvs).toHaveLength(1);
    expect(native.mux.openedSplitArgvs[0]?.[1]).toBe("-lc");
    expect(native.mux.openedSplitArgvs[0]?.[2]).toContain("bun run dev");
    expect(native.mux.openedSplits[0]?.cwd).toBe("/repo/app");

    // 2. Native split + local environment WITHOUT command -> preserves openShell behavior
    await native.sm.openTerminal({
      cwd: "/repo/app",
      isLocalEnvironment: true,
      title: "Shell",
    });
    expect(native.mux.openedShells).toHaveLength(1);
    expect(native.mux.openedShells[0]?.cwd).toBe("/repo/app");

    // 3. Single-pane mode with command -> opens terminal with noToggle and emits terminalCommand
    const single = createSinglePaneManager();
    single.appState.setSingleRightSurface("terminal");
    await single.sm.openTerminal({
      cwd: "/repo/app",
      isLocalEnvironment: false,
      title: "Script: test",
      command: "bun test",
    });
    expect(single.appState.singleRightSurface()).toBe("terminal");
    expect(single.appState.focusedRegion()).toBe("right");
    expect(single.appState.terminalCommand()).toMatchObject({
      kind: "new",
      commandText: "bun test\r",
    });

    // 4. Single-pane mode WITHOUT command -> still toggles existing terminal closed
    await single.sm.openTerminal({
      cwd: "/repo/app",
      isLocalEnvironment: false,
      title: "T3 Terminal",
    });
    expect(single.appState.singleRightSurface()).toBeNull();

    // 5. Native-split fallback: if opening the fallback terminal surface fails (returns null),
    // do NOT queue a stale terminalCommand
    const failingNative = createNativeManager();
    failingNative.mux.failAllSplits = true;
    await failingNative.sm.openTerminal({
      cwd: "/repo/app",
      isLocalEnvironment: true,
      title: "Script: build",
      command: "bun run build",
    });
    expect(failingNative.appState.terminalCommand()).toBeNull();
  });

  test("buildRunAndStayShellArgv handles trailing semicolons, comments, and $SHELL paths with spaces", () => {
    const withSemi = buildRunAndStayShellArgv("echo hi;", "/bin/sh");
    expect(withSemi).toEqual(["/bin/sh", "-lc", "echo hi;\nexec '/bin/sh' -l"]);
    expect(Bun.spawnSync(["/bin/sh", "-n", "-c", withSemi[2]!]).exitCode).toBe(0);

    const withComment = buildRunAndStayShellArgv("echo hi # trailing comment", "/bin/sh");
    expect(withComment).toEqual([
      "/bin/sh",
      "-lc",
      "echo hi # trailing comment\nexec '/bin/sh' -l",
    ]);
    expect(Bun.spawnSync(["/bin/sh", "-n", "-c", withComment[2]!]).exitCode).toBe(0);

    const withSpacesAndQuote = buildRunAndStayShellArgv(
      "bun run dev",
      "/Users/my user/it's/zsh",
    );
    expect(withSpacesAndQuote).toEqual([
      "/Users/my user/it's/zsh",
      "-lc",
      "bun run dev\nexec '/Users/my user/it'\\''s/zsh' -l",
    ]);
    expect(Bun.spawnSync(["/bin/sh", "-n", "-c", withSpacesAndQuote[2]!]).exitCode).toBe(0);
  });
});
