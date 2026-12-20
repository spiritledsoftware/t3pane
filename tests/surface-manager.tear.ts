import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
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
import { createAppState, type AppState, type SurfaceKind } from "../src/state/appState.ts";

// Isolate config/state dirs so trials never touch the developer's ~/.t3 or ~/.config/t3pane
const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-sm-"));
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
  failNextFloat = false;
  private nextId = 1;

  private async tick(): Promise<void> {
    await Promise.resolve();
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

// --- Model 1: Native Split + Float Mode (with concurrency) ---

type NativeAct =
  | { op: "materialize" }
  | { op: "open"; kind: "diff" | "files"; floating?: boolean }
  | { op: "open-overlay" }
  | { op: "close-overlay" }
  | { op: "close"; surfaceId: "diff" | "files" | "overlay" }
  | { op: "open-terminal" }
  | { op: "focus-next" }
  | { op: "fail-next-float" }
  | { op: "detach-all" }
  | { op: "quit-all" };

interface NativeReply {
  readonly op: NativeAct["op"];
  readonly focusedSurfaceId: string;
  readonly nonFloatingOpen: ReadonlyArray<string>;
}

interface NativeApp {
  readonly sm: SurfaceManager;
  readonly mux: FakeAsyncMuxProvider;
  readonly appState: AppState;
  quitCalled: boolean;
}

interface NativeSnap {
  readonly surfaces: ReadonlyArray<{
    readonly id: string;
    readonly kind: SurfaceKind;
    readonly primary: boolean;
    readonly floating: boolean;
    readonly paneId: string | null;
  }>;
  readonly livePanes: ReadonlyArray<FakeMuxPane>;
  readonly focusedSurfaceId: string;
  readonly overlayKind: string;
  readonly quitCalled: boolean;
}

const nativeHost = host<NativeApp, NativeAct, NativeReply | null, NativeSnap>({
  open() {
    const mux = new FakeAsyncMuxProvider();
    const appState = createAppState();
    const app: NativeApp = {
      mux,
      appState,
      quitCalled: false,
      sm: null as unknown as SurfaceManager,
    };
    const sm = new SurfaceManager({
      runtime: dummyRuntime,
      appState,
      mux,
      socketPath: "/tmp/unused.sock",
      cliEntryPath: "/unused/cli.ts",
      mountFn: async () => {},
      originPaneId: mux.originPaneId,
      onQuit: async () => {
        app.quitCalled = true;
      },
    });
    (app as { sm: SurfaceManager }).sm = sm;
    return app;
  },
  async act(app, a) {
    switch (a.op) {
      case "materialize":
        await app.sm.materializeInitialSplit(app.mux.originPaneId);
        break;
      case "open":
        await app.sm.openSurface(a.kind, { floating: a.floating });
        break;
      case "open-overlay":
        await app.sm.openOverlay({ kind: "command-palette" });
        break;
      case "close-overlay":
        await app.sm.closeOverlay();
        break;
      case "close":
        await app.sm.closeSurface(a.surfaceId);
        break;
      case "open-terminal":
        await app.sm.openTerminal({ cwd: "/tmp", isLocalEnvironment: true });
        break;
      case "focus-next": {
        await app.sm.focusNextSurface(1);
        const nonFloatingOpen = app.sm
          .listSurfaces()
          .filter((s) => s.paneId !== null && app.mux.livePanes.get(s.paneId)?.floating === false)
          .map((s) => s.id);
        return {
          op: "focus-next",
          focusedSurfaceId: app.appState.focusedSurfaceId(),
          nonFloatingOpen,
        };
      }
      case "fail-next-float":
        app.mux.failNextFloat = true;
        break;
      case "detach-all":
        await app.sm.detachAll();
        break;
      case "quit-all":
        await app.sm.quitAll();
        break;
    }
    return null;
  },
  observe(app) {
    return {
      surfaces: app.sm.listSurfaces().map((s) => ({
        id: s.id,
        kind: s.kind,
        primary: s.primary,
        floating: s.floating,
        paneId: s.paneId,
      })),
      livePanes: [...app.mux.livePanes.values()],
      focusedSurfaceId: app.appState.focusedSurfaceId(),
      overlayKind: app.appState.overlay().kind,
      quitCalled: app.quitCalled,
    };
  },
});

export const nativeSurfaceManagerTest = test<NativeAct, undefined, { sm: typeof nativeHost }>({
  id: "surface-manager-native",
  maxSteps: 12,
  concurrency: 2,
  hosts: { sm: nativeHost },
  choices(w): Choice<NativeAct>[] {
    if (w.snapshots.sm.quitCalled) return [];
    return [
      choice<NativeAct>({ op: "materialize" }),
      choice<NativeAct>({ op: "open", kind: "diff" }, 2),
      choice<NativeAct>({ op: "open", kind: "diff", floating: true }),
      choice<NativeAct>({ op: "open", kind: "files" }),
      choice<NativeAct>({ op: "open-overlay" }),
      choice<NativeAct>({ op: "close-overlay" }),
      choice<NativeAct>({ op: "close", surfaceId: "diff" }, 2),
      choice<NativeAct>({ op: "close", surfaceId: "files" }),
      choice<NativeAct>({ op: "close", surfaceId: "overlay" }),
      choice<NativeAct>({ op: "open-terminal" }),
      choice<NativeAct>({ op: "focus-next" }),
      choice<NativeAct>({ op: "fail-next-float" }),
      choice<NativeAct>({ op: "detach-all" }),
      choice<NativeAct>({ op: "quit-all" }),
    ];
  },
  act(w, a) {
    w.hosts.sm.send(a);
  },
  reply(_w, sent, reply) {
    if (sent.action.op === "focus-next" && reply) {
      const r = reply as NativeReply;
      if (r.nonFloatingOpen.length >= 2) {
        assert(
          r.nonFloatingOpen.includes(r.focusedSurfaceId),
          "focus-next-targets-non-floating-surface",
          `focusNextSurface focused ${r.focusedSurfaceId} which is not in open non-floating surfaces [${r.nonFloatingOpen.join(", ")}]`,
        );
      }
    }
  },
  check(w) {
    const snap = w.snapshots.sm;
    const liveById = new Map(snap.livePanes.map((p) => [p.id, p]));
    const trackedPaneIds = new Set<string>();

    for (const s of snap.surfaces) {
      if (s.paneId !== null) {
        assert(
          !trackedPaneIds.has(s.paneId),
          "no-duplicate-pane-ids",
          `pane ${s.paneId} tracked by multiple surfaces`,
        );
        trackedPaneIds.add(s.paneId);
        const live = liveById.get(s.paneId);
        assert(
          live !== undefined,
          "surface-pane-exists-in-mux",
          `surface ${s.id} points to missing pane ${s.paneId}`,
        );
        expect(s.floating, "floating-flag-matches-mux").toEqual(live.floating);
      }
    }

    for (const pane of snap.livePanes) {
      if (pane.id === "pane-origin") continue;
      if (pane.shell) {
        assert(
          !snap.quitCalled,
          "no-leaked-shell-panes-after-quit",
          `shell pane ${pane.id} remained live after quitAll`,
        );
        continue;
      }
      assert(
        trackedPaneIds.has(pane.id),
        "no-orphaned-mux-panes",
        `non-shell mux pane ${pane.id} is live but not tracked by any surface`,
      );
    }

    if (snap.quitCalled) {
      expect(snap.surfaces.length, "no-surfaces-after-quit").toEqual(0);
    }
  },
});

// --- Model 2: Single-Pane Mode ---

type SingleAct =
  | {
      op: "open";
      kind: "diff" | "files" | "terminal" | "settings" | "thread" | "sidebar" | "details";
    }
  | { op: "close" }
  | { op: "cycle-right" }
  | { op: "maximize-right" }
  | { op: "focus-next" };

interface SingleApp {
  readonly sm: SurfaceManager;
  readonly appState: AppState;
}

interface SingleSnap {
  readonly sidebarVisible: boolean;
  readonly detailsPopoverOpen: boolean;
  readonly singleMainView: SurfaceKind;
  readonly singleRightSurface: SurfaceKind | null;
  readonly rightPanelMaximized: boolean;
  readonly focusedRegion: "sidebar" | "main" | "right";
  readonly hasOpenRightPanel: boolean;
}

const singleHost = host<SingleApp, SingleAct, null, SingleSnap>({
  open() {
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
  },
  async act(app, a) {
    switch (a.op) {
      case "open":
        await app.sm.openSurface(a.kind);
        break;
      case "close":
        await app.sm.closeSurface("active");
        break;
      case "cycle-right":
        await app.sm.cycleRightPanel();
        break;
      case "maximize-right":
        if (app.appState.singleRightSurface() !== null) {
          const next = !app.appState.rightPanelMaximized();
          app.appState.setRightPanelMaximized(next);
          if (next) {
            app.appState.setFocusedRegion("right");
            app.appState.setDetailsPopoverOpen(false);
          }
        }
        break;
      case "focus-next":
        await app.sm.focusNextSurface(1);
        break;
    }
    return null;
  },
  observe(app) {
    return {
      sidebarVisible: app.appState.sidebarVisible(),
      detailsPopoverOpen: app.appState.detailsPopoverOpen(),
      singleMainView: app.appState.singleMainView(),
      singleRightSurface: app.appState.singleRightSurface(),
      rightPanelMaximized: app.appState.rightPanelMaximized(),
      focusedRegion: app.appState.focusedRegion(),
      hasOpenRightPanel: app.sm.hasOpenRightPanel(),
    };
  },
});

export const singlePaneSurfaceManagerTest = test<SingleAct, undefined, { sm: typeof singleHost }>({
  id: "surface-manager-single-pane",
  maxSteps: 12,
  hosts: { sm: singleHost },
  choices(): Choice<SingleAct>[] {
    return [
      choice<SingleAct>({ op: "open", kind: "diff" }),
      choice<SingleAct>({ op: "open", kind: "files" }),
      choice<SingleAct>({ op: "open", kind: "terminal" }),
      choice<SingleAct>({ op: "open", kind: "settings" }),
      choice<SingleAct>({ op: "open", kind: "thread" }),
      choice<SingleAct>({ op: "open", kind: "sidebar" }),
      choice<SingleAct>({ op: "open", kind: "details" }),
      choice<SingleAct>({ op: "close" }),
      choice<SingleAct>({ op: "cycle-right" }),
      choice<SingleAct>({ op: "maximize-right" }),
      choice<SingleAct>({ op: "focus-next" }),
    ];
  },
  act(w, a) {
    w.hosts.sm.send(a);
  },
  check(w) {
    const s = w.snapshots.sm;
    expect(s.hasOpenRightPanel, "has-open-right-panel-consistent").toEqual(
      s.singleRightSurface !== null,
    );
    if (s.rightPanelMaximized) {
      assert(
        s.singleRightSurface !== null,
        "maximized-requires-right-surface",
        "rightPanelMaximized is true while singleRightSurface is null",
      );
    }
    if (s.focusedRegion === "sidebar") {
      assert(s.sidebarVisible, "focused-sidebar-is-visible", "focusedRegion is sidebar while sidebar is hidden");
    }
    if (s.focusedRegion === "right") {
      assert(
        s.singleRightSurface !== null,
        "focused-right-has-surface",
        "focusedRegion is right while singleRightSurface is null",
      );
    }
    if (s.detailsPopoverOpen) {
      assert(
        s.singleMainView === "thread" && !s.rightPanelMaximized,
        "details-popover-on-visible-thread",
        `detailsPopoverOpen is true while singleMainView=${s.singleMainView} and rightPanelMaximized=${s.rightPanelMaximized}`,
      );
    }
  },
});
