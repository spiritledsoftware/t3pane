import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SurfaceManager } from "../src/daemon/surfaceManager.ts";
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
  readonly name = "rex" as const;
  readonly capabilities: MuxCapabilities = {
    nativeSplits: true,
    nativeFloats: true,
    focusById: true,
    focusDirection: true,
    nativeShell: true,
  };

  readonly originPaneId = "pane-origin";
  readonly livePanes = new Map<string, FakeMuxPane>([
    ["pane-origin", { id: "pane-origin", floating: false, shell: false }],
  ]);
  readonly focusedPanes: string[] = [];
  failNextFloat = false;
  private nextId = 1;

  private async tick(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }

  async findCurrentPane(): Promise<string | null> {
    return this.originPaneId;
  }

  async openSplit(_argv: ReadonlyArray<string>, _options: SplitOptions): Promise<string> {
    await this.tick();
    const id = `pane-${this.nextId++}`;
    this.livePanes.set(id, { id, floating: false, shell: false });
    return id;
  }

  async openFloat(_argv: ReadonlyArray<string>, _options: FloatOptions): Promise<string> {
    await this.tick();
    if (this.failNextFloat) {
      this.failNextFloat = false;
      throw new MuxUnsupportedError("rex", "nativeFloats", "simulated float failure");
    }
    const id = `pane-${this.nextId++}`;
    this.livePanes.set(id, { id, floating: true, shell: false });
    return id;
  }

  async openShell(_cwd: string, _options: SplitOptions): Promise<string> {
    await this.tick();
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

function createNativeManager() {
  const mux = new FakeAsyncMuxProvider();
  const appState = createAppState();
  let quitCalled = false;
  const sm = new SurfaceManager({
    runtime: dummyRuntime,
    appState,
    mux,
    socketPath: "/tmp/unused.sock",
    cliEntryPath: "/unused/cli.ts",
    mountFn: async () => {},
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

  test("toggling off details rail while focused moves focusedRegion to main", async () => {
    const { sm, appState } = createSinglePaneManager();
    appState.updatePreferences({ detailsRailOpen: true });
    appState.setSingleMainView("thread");
    appState.setFocusedRegion("details");

    await sm.openSurface("details");
    expect(appState.preferences().detailsRailOpen).toBe(false);
    expect(appState.focusedRegion()).toBe("main");
  });

  test("switching singleMainView away from thread while details is focused moves focusedRegion to main", async () => {
    const { sm, appState } = createSinglePaneManager();
    appState.updatePreferences({ detailsRailOpen: true });
    appState.setSingleMainView("thread");
    appState.setFocusedRegion("details");

    await sm.openSurface("settings");
    expect(appState.singleMainView()).toBe("settings");
    expect(appState.focusedRegion()).toBe("main");
  });

  test("opening a right surface while details is focused moves focusedRegion away from details and focusNextSurface skips hidden details", async () => {
    const { sm, appState } = createSinglePaneManager();
    appState.updatePreferences({ detailsRailOpen: true });
    appState.setSingleMainView("thread");
    appState.setFocusedRegion("details");

    await sm.openSurface("diff");
    expect(appState.singleRightSurface()).toBe("diff");
    expect(appState.focusedRegion()).toBe("right");

    const visited = new Set<string>();
    for (let i = 0; i < 4; i++) {
      await sm.focusNextSurface(1);
      visited.add(appState.focusedRegion());
    }
    expect(visited.has("details")).toBe(false);
  });
});
