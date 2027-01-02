import type { CliRenderer } from "@opentui/core";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { FrameType, encodeJsonFrame, type HelloPayload } from "../attach/protocol.ts";
import {
  MuxUnsupportedError,
  type MuxProvider,
  type SplitDirection,
} from "../mux/types.ts";
import type { T3ClientRuntime } from "../runtime/clientRuntime.ts";
import { buildEditorArgv, resolveEditorCommand } from "../runtime/editor.ts";
import { buildOscProgramStatusClear } from "../runtime/osc.ts";
import { buildSelfArgv } from "../runtime/paths.ts";
import type { AppState, OverlayMode, SurfaceKind } from "../state/appState.ts";
import { resolveSinglePaneSidebarAction } from "../state/workspaceSurfaces.ts";
import { supportsProgramStatusSurface } from "../state/programStatus.ts";
import { computeSinglePaneFocusRegions } from "../ui/paneLayout.ts";
import { createSocketRenderer, type VirtualTtyConnection } from "./virtualTty.ts";

export const DETAILS_FLOAT_WIDTH_COLS = 38;
export const DETAILS_FLOAT_HEIGHT_ROWS = 26;

export interface OpenSurfaceOptions {
  readonly id?: string;
  readonly params?: Record<string, string>;
  readonly direction?: SplitDirection;
  readonly ratio?: number;
  readonly floating?: boolean;
  readonly originSurfaceId?: string;
  readonly title?: string;
  readonly focus?: boolean;
  readonly noToggle?: boolean;
}

export interface SurfaceRecord {
  readonly id: string;
  readonly kind: SurfaceKind;
  readonly primary: boolean;
  floating: boolean;
  readonly params: Record<string, string>;
  paneId: string | null;
  socket: net.Socket | null;
  tty: VirtualTtyConnection | null;
  title: string;
}

export type SurfaceMountFn = (
  renderer: CliRenderer,
  surface: SurfaceRecord,
  context: SurfaceManagerContext,
) => Promise<void>;

export interface SurfaceManagerContext {
  readonly runtime: T3ClientRuntime;
  readonly appState: AppState;
  readonly mux: MuxProvider;
  readonly surfaceManager: SurfaceManager;
}

export function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildRunAndStayShellArgv(
  command: string,
  shell = process.env.SHELL || "/bin/sh",
): readonly string[] {
  // Separate command from `exec` with a newline so commands ending in `;` or trailing `#`
  // comments stay syntactically valid and never comment out the interactive shell handoff.
  const runAndStay = `${command}\nexec ${posixSingleQuote(shell)} -l`;
  return [shell, "-lc", runAndStay];
}

export class SurfaceManager {
  private readonly surfaces = new Map<string, SurfaceRecord>();
  private readonly shellPaneIds = new Set<string>();
  private readonly runtime: T3ClientRuntime;
  private readonly appState: AppState;
  private readonly mux: MuxProvider;
  private readonly socketPath: string;
  private readonly cliEntryPath: string;
  private readonly mountFn: SurfaceMountFn;
  private readonly createRendererFn: typeof createSocketRenderer;
  private readonly onQuit: () => Promise<void>;
  private originPaneId: string | null = null;
  private seq = 1;
  private lifecycleQueue: Promise<void> = Promise.resolve();
  private isQuit = false;
  private lastNonOverlayFocusedSurfaceId: string | null = null;

  private enqueueLifecycle<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.lifecycleQueue;
    let release!: () => void;
    this.lifecycleQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(async () => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }

  constructor(options: {
    readonly runtime: T3ClientRuntime;
    readonly appState: AppState;
    readonly mux: MuxProvider;
    readonly socketPath: string;
    readonly cliEntryPath: string;
    readonly mountFn: SurfaceMountFn;
    readonly createRendererFn?: typeof createSocketRenderer;
    readonly onQuit: () => Promise<void>;
    readonly originPaneId?: string | null;
  }) {
    this.runtime = options.runtime;
    this.appState = options.appState;
    this.mux = options.mux;
    this.socketPath = options.socketPath;
    this.cliEntryPath = options.cliEntryPath;
    this.mountFn = options.mountFn;
    this.createRendererFn = options.createRendererFn ?? createSocketRenderer;
    this.onQuit = options.onQuit;
    this.originPaneId = options.originPaneId ?? null;
  }

  get isNativeSplitMode(): boolean {
    return this.mux.capabilities.nativeSplits;
  }

  get isNativeFloatMode(): boolean {
    return this.mux.capabilities.nativeFloats;
  }

  setOriginPaneId(paneId: string | null): void {
    this.originPaneId = paneId;
  }

  getOriginPaneId(): string | null {
    return this.originPaneId;
  }

  private buildAttachArgv(surfaceId: string): string[] {
    return buildSelfArgv(this.cliEntryPath, [
      "attach",
      "--socket",
      this.socketPath,
      "--surface",
      surfaceId,
    ]);
  }

  registerSurface(options: {
    readonly id: string;
    readonly kind: SurfaceKind;
    readonly primary?: boolean;
    readonly floating?: boolean;
    readonly params?: Record<string, string>;
    readonly title?: string;
    readonly paneId?: string | null;
  }): SurfaceRecord {
    const existing = this.surfaces.get(options.id);
    if (existing) {
      if (options.paneId !== undefined) existing.paneId = options.paneId;
      return existing;
    }
    const record: SurfaceRecord = {
      id: options.id,
      kind: options.kind,
      primary: Boolean(options.primary),
      floating: Boolean(options.floating),
      params: options.params ?? {},
      paneId: options.paneId ?? null,
      socket: null,
      tty: null,
      title: options.title ?? `T3 ${options.kind}`,
    };
    this.surfaces.set(record.id, record);
    return record;
  }

  listSurfaces(): ReadonlyArray<{
    readonly id: string;
    readonly kind: SurfaceKind;
    readonly primary: boolean;
    readonly floating: boolean;
    readonly paneId: string | null;
    readonly attached: boolean;
    readonly title: string;
  }> {
    return [...this.surfaces.values()].map((s) => ({
      id: s.id,
      kind: s.kind,
      primary: s.primary,
      floating: s.floating,
      paneId: s.paneId,
      attached: s.socket !== null,
      title: s.title,
    }));
  }

  getSurface(id: string): SurfaceRecord | undefined {
    return this.surfaces.get(id);
  }

  /**
   * Immediately materialize the stock `[Sidebar | Active Thread]` native split on launch
   * when running inside a supported multiplexer.
   */
  async materializeInitialSplit(originPaneId: string | null): Promise<void> {
    return this.enqueueLifecycle(() => this.materializeInitialSplitUnlocked(originPaneId));
  }

  private async materializeInitialSplitUnlocked(originPaneId: string | null): Promise<void> {
    if (this.isQuit) return;
    if (originPaneId) this.originPaneId = originPaneId;

    if (!this.isNativeSplitMode) {
      this.registerSurface({
        id: "main",
        kind: "single-shell",
        primary: true,
        title: "T3 Code",
      });
      return;
    }

    this.registerSurface({
      id: "main-thread",
      kind: "thread",
      primary: true,
      paneId: this.originPaneId,
      title: "T3 Thread",
    });

    const sidebar = this.registerSurface({
      id: "sidebar",
      kind: "sidebar",
      primary: true,
      title: "T3 Sidebar",
    });

    if (!sidebar.paneId) {
      try {
        const paneId = await this.mux.openSplit(this.buildAttachArgv("sidebar"), {
          direction: "left",
          originPaneId: this.originPaneId ?? undefined,
          sizeCells: 32,
          ratio: 0.22,
          title: "T3 Sidebar",
          focus: false,
        });
        sidebar.paneId = paneId;
      } catch (err) {
        this.appState.pushToast(`Could not open native sidebar split: ${String(err)}`, "warning");
      }
    }
  }

  /**
   * Open (or focus if already open) any surface by kind.
   * Handles native split panes, native floating panes (with automatic in-pane fallback),
   * and single-pane layout switching seamlessly.
   */
  private lastRightPanelKind: SurfaceKind | null = null;

  hasOpenSurfaceKind(kind: SurfaceKind): boolean {
    if (kind === "details" && this.appState.detailsPanel().kind !== "closed") return true;
    if (!this.isNativeSplitMode) {
      return (
        this.appState.singleRightSurface() === kind ||
        this.appState.singleMainView() === kind
      );
    }
    if (kind === "terminal" && this.shellPaneIds.size > 0) return true;
    for (const surf of this.surfaces.values()) {
      if (surf.kind === kind && (surf.paneId !== null || surf.socket !== null)) {
        return true;
      }
    }
    return false;
  }

  hasOpenRightPanel(): boolean {
    if (!this.isNativeSplitMode) {
      return this.appState.singleRightSurface() !== null;
    }
    const secondaryKinds: ReadonlySet<SurfaceKind> = new Set([
      "diff",
      "files",
      "terminal",
      "preview",
    ]);
    if (this.shellPaneIds.size > 0) return true;
    for (const surf of this.surfaces.values()) {
      if (secondaryKinds.has(surf.kind) && (surf.paneId !== null || surf.socket !== null)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Toggle maximized right split panel in single-pane mode, keeping focus and
   * in-pane details popover invariants consistent in one place.
   */
  toggleRightPanelMaximized(): boolean {
    if (this.isNativeSplitMode) return false;
    const next = !this.appState.rightPanelMaximized();
    if (!this.appState.singleRightSurface()) {
      this.appState.setSingleRightSurface("diff");
    }
    if (next) {
      this.appState.setFocusedRegion("right");
    }
    this.appState.setRightPanelMaximized(next);
    return next;
  }

  async cycleRightPanel(): Promise<void> {
    return this.enqueueLifecycle(() => this.cycleRightPanelUnlocked());
  }

  private async cycleRightPanelUnlocked(): Promise<void> {
    if (this.isQuit) return;
    const cycle: ReadonlyArray<SurfaceKind> = ["diff", "files", "terminal", "preview"];
    const cur = this.isNativeSplitMode
      ? this.lastRightPanelKind
      : this.appState.singleRightSurface();
    const next = cur ? cycle[(cycle.indexOf(cur) + 1) % cycle.length]! : "diff";
    this.lastRightPanelKind = next;
    await this.openSurfaceUnlocked(next, { noToggle: true });
  }

  async openSurface(kind: SurfaceKind, options?: OpenSurfaceOptions): Promise<SurfaceRecord | null> {
    return this.enqueueLifecycle(() => this.openSurfaceUnlocked(kind, options));
  }

  private async destroySurfaceTty(
    surface: SurfaceRecord,
    tty: VirtualTtyConnection | null,
  ): Promise<void> {
    if (!tty) return;
    if (supportsProgramStatusSurface(surface.kind)) {
      tty.writeRaw?.(buildOscProgramStatusClear());
    }
    await tty.destroy();
  }

  private async teardownStaleSurface(surface: SurfaceRecord): Promise<void> {
    surface.paneId = null;
    const oldSock = surface.socket;
    const oldTty = surface.tty;
    surface.socket = null;
    surface.tty = null;
    await this.destroySurfaceTty(surface, oldTty);
    if (oldSock && !oldSock.destroyed && oldSock.writable) {
      try {
        oldSock.write(encodeJsonFrame(FrameType.DETACH, { reason: "replaced" }));
        oldSock.end();
      } catch {}
    }
  }

  private async focusSurfaceOrMainUnlocked(surfaceId?: string): Promise<void> {
    const targetId =
      surfaceId && this.surfaces.get(surfaceId)?.paneId ? surfaceId : "main-thread";
    const paneId = this.surfaces.get(targetId)?.paneId;
    if (!paneId) return;
    await this.mux.focusPane(paneId).catch(() => {});
    this.appState.setFocusedSurfaceId(targetId);
  }

  private resolveDetailsOriginSurfaceId(originSurfaceId?: string): string {
    if (!this.isNativeSplitMode) return "main";
    if (originSurfaceId) {
      const origin = this.surfaces.get(originSurfaceId);
      if (origin && origin.kind === "thread" && (origin.paneId !== null || origin.socket !== null)) {
        return origin.id;
      }
    }
    return "main-thread";
  }

  private async openInPaneDetailsPopoverUnlocked(originSurfaceId: string): Promise<null> {
    if (!this.isNativeSplitMode) {
      if (this.appState.singleMainView() !== "thread") {
        this.appState.setSingleMainView("thread");
      }
      if (this.appState.rightPanelMaximized()) {
        this.appState.setRightPanelMaximized(false);
      }
      this.appState.setFocusedRegion("main");
      this.appState.setDetailsPanel({ kind: "popover", surfaceId: "main" });
      return null;
    }
    if (this.appState.focusedSurfaceId() !== originSurfaceId) {
      await this.focusSurfaceOrMainUnlocked(originSurfaceId);
    }
    this.appState.setDetailsPanel({ kind: "popover", surfaceId: originSurfaceId });
    return null;
  }

  private async toggleDetailsUnlocked(options?: OpenSurfaceOptions): Promise<SurfaceRecord | null> {
    const originSurfaceId = this.resolveDetailsOriginSurfaceId(options?.originSurfaceId);
    const currentDetails = this.appState.detailsPanel();

    if (currentDetails.kind === "popover") {
      if (currentDetails.surfaceId === originSurfaceId) {
        if (!options?.noToggle) {
          this.appState.setDetailsPanel({ kind: "closed" });
        }
        return null;
      }
      this.appState.setDetailsPanel({ kind: "closed" });
    }

    if (this.isNativeSplitMode && this.isNativeFloatMode) {
      const id = options?.id ?? "details";
      const existing = this.surfaces.get(id);
      if (existing?.paneId) {
        const sameOrigin =
          currentDetails.kind !== "float" || currentDetails.originSurfaceId === originSurfaceId;
        if (!sameOrigin) {
          await this.closeSurfaceUnlocked(id);
        } else if (!options?.noToggle) {
          await this.closeSurfaceUnlocked(id);
          return null;
        } else {
          try {
            await this.mux.focusPane(existing.paneId);
            this.appState.setFocusedSurfaceId(existing.id);
            return existing;
          } catch {
            await this.teardownStaleSurface(existing);
          }
        }
      }

      const record = this.registerSurface({
        id,
        kind: "details",
        primary: false,
        floating: false,
        params: options?.params,
        title: options?.title ?? "Thread Info",
      });

      const argv = this.buildAttachArgv(record.id);
      const anchor =
        this.surfaces.get(originSurfaceId)?.paneId ??
        this.surfaces.get("main-thread")?.paneId ??
        this.originPaneId ??
        undefined;

      try {
        record.paneId = await this.mux.openFloat(argv, {
          originPaneId: anchor,
          widthCols: DETAILS_FLOAT_WIDTH_COLS,
          heightRows: DETAILS_FLOAT_HEIGHT_ROWS,
          anchor: "top-right",
          title: record.title,
          focus: options?.focus ?? true,
        });
        record.floating = true;
        this.appState.setDetailsPanel({
          kind: "float",
          surfaceId: record.id,
          originSurfaceId,
        });
        this.appState.setFocusedSurfaceId(record.id);
        return record;
      } catch (err) {
        this.surfaces.delete(record.id);
        this.appState.setDetailsPanel({ kind: "closed" });
        if (!(err instanceof MuxUnsupportedError)) {
          this.appState.pushToast(`Float fallback: ${String(err)}`, "warning");
        }
        return this.openInPaneDetailsPopoverUnlocked(originSurfaceId);
      }
    }

    return this.openInPaneDetailsPopoverUnlocked(originSurfaceId);
  }

  private async openSurfaceUnlocked(
    kind: SurfaceKind,
    options?: OpenSurfaceOptions,
  ): Promise<SurfaceRecord | null> {
    if (this.isQuit) return null;

    if (kind === "details") {
      return this.toggleDetailsUnlocked(options);
    }

    if (!this.isNativeSplitMode) {
      // Single-pane mode routes inside SinglePaneShell
      if (kind === "sidebar") {
        const next = resolveSinglePaneSidebarAction(
          {
            sidebarVisible: this.appState.sidebarVisible(),
            focusedRegion: this.appState.focusedRegion(),
            rightPanelMaximized: this.appState.rightPanelMaximized(),
          },
          options?.noToggle ? "focus" : "toggle",
        );
        this.appState.setRightPanelMaximized(next.rightPanelMaximized);
        this.appState.setSidebarVisible(next.sidebarVisible);
        this.appState.setFocusedRegion(next.focusedRegion);
        return null;
      }
      if (
        kind === "pull-requests" ||
        kind === "issues" ||
        kind === "workflows" ||
        kind === "usage" ||
        kind === "settings" ||
        kind === "connections" ||
        kind === "scheduled-tasks"
      ) {
        this.appState.setSingleMainView(kind);
        this.appState.setFocusedRegion("main");
        return null;
      }
      if (kind === "thread") {
        if (options?.params?.environmentId && options?.params?.threadId) {
          const envId = EnvironmentId.make(options.params.environmentId);
          const threadId = ThreadId.make(options.params.threadId);
          const viaEnvironmentId = options.params.viaEnvironmentId
            ? EnvironmentId.make(options.params.viaEnvironmentId)
            : undefined;
          this.appState.selectThread(
            envId,
            threadId,
            true,
            viaEnvironmentId === undefined,
            viaEnvironmentId
              ? {
                  viaEnvironmentId,
                  ...(options.params.linkedLabel ? { label: options.params.linkedLabel } : {}),
                }
              : undefined,
          );
        }
        this.appState.setSingleMainView("thread");
        this.appState.setFocusedRegion("main");
        return null;
      }
      // Secondary right-panel surfaces: diff, files, terminal, preview
      if (this.appState.singleRightSurface() === kind) {
        if (options?.noToggle) {
          this.appState.setFocusedRegion("right");
        } else {
          this.appState.recordClosedView(kind);
          this.appState.setSingleRightSurface(null);
          this.appState.setRightPanelMaximized(false);
          this.appState.setFocusedRegion("main");
        }
      } else {
        this.appState.setSingleRightSurface(kind);
        this.appState.setFocusedRegion("right");
      }
      return null;
    }

    if (kind === "diff" || kind === "files" || kind === "terminal" || kind === "preview") {
      this.lastRightPanelKind = kind;
    }

    const id = options?.id ?? (kind === "thread" ? `thread-${this.seq++}` : kind);
    const existing = this.surfaces.get(id);
    if (existing?.paneId) {
      try {
        await this.mux.focusPane(existing.paneId);
        this.appState.setFocusedSurfaceId(existing.id);
        return existing;
      } catch {
        // Stale pane ID -> tear down old socket/renderer before reopening so a late
        // handleClientDisconnect(id, oldSocket) cannot wipe the newly spawned pane.
        await this.teardownStaleSurface(existing);
      }
    }

    const wantFloat = Boolean(options?.floating);
    const record = this.registerSurface({
      id,
      kind,
      primary: id === "sidebar" || id === "main-thread",
      floating: false,
      params: options?.params,
      title: options?.title ?? `T3 ${kind}`,
    });

    const argv = this.buildAttachArgv(record.id);
    const anchor = this.surfaces.get("main-thread")?.paneId ?? this.originPaneId ?? undefined;

    if (wantFloat && this.isNativeFloatMode) {
      try {
        record.paneId = await this.mux.openFloat(argv, {
          originPaneId: anchor,
          widthCols: 108,
          heightRows: 30,
          title: record.title,
          focus: options?.focus ?? true,
        });
        record.floating = true;
        this.appState.setFocusedSurfaceId(record.id);
        return record;
      } catch (err) {
        if (!(err instanceof MuxUnsupportedError)) {
          this.appState.pushToast(`Float fallback: ${String(err)}`, "warning");
        }
      }
    }

    try {
      const direction: SplitDirection =
        options?.direction ?? (kind === "terminal" ? "down" : kind === "sidebar" ? "left" : "right");
      const ratio = options?.ratio ?? (kind === "sidebar" ? 0.22 : kind === "terminal" ? 0.32 : 0.42);
      record.paneId = await this.mux.openSplit(argv, {
        direction,
        originPaneId: anchor,
        ratio,
        title: record.title,
        focus: options?.focus ?? true,
      });
      record.floating = false;
      this.appState.setFocusedSurfaceId(record.id);
      return record;
    } catch (err) {
      this.surfaces.delete(record.id);
      this.appState.pushToast(`Could not open ${kind} pane: ${String(err)}`, "error");
      return null;
    }
  }

  /**
   * Open an overlay (Command Palette, Pickers, Prompts):
   * - Uses a native floating pane when the multiplexer supports native floats (`rex`, `zellij`, `tmux >= 3.7`).
   * - Falls back cleanly to an in-pane modal overlay (`appState.setOverlay`) on `tern`, `herdr`, `herdr-app`, `tmux < 3.7`, and `--single`.
   */
  async openOverlay(mode: OverlayMode): Promise<void> {
    return this.enqueueLifecycle(() => this.openOverlayUnlocked(mode));
  }

  private async openOverlayUnlocked(mode: OverlayMode): Promise<void> {
    if (this.isQuit) return;
    if (mode.kind !== "none") {
      const curFocused = this.appState.focusedSurfaceId();
      if (curFocused && curFocused !== "overlay") {
        this.lastNonOverlayFocusedSurfaceId = curFocused;
      }
    }
    this.appState.setOverlay(mode);
    if (mode.kind === "none") {
      await this.closeSurfaceUnlocked("overlay");
      this.lastNonOverlayFocusedSurfaceId = null;
      return;
    }
    if (this.isNativeSplitMode && this.isNativeFloatMode) {
      const titleMap: Record<OverlayMode["kind"], string> = {
        none: "T3",
        "command-palette": "Command Palette",
        "project-picker": "Switch Project",
        "thread-switcher": "Switch Thread",
        "file-picker": "Go to File",
        "content-search": "Search Project Contents",
        "pr-picker": "Pull Requests",
        "model-picker": "Select Model",
        "effort-picker": "Reasoning Effort",
        "branch-picker": "Select Branch",
        "environment-picker": "Select Environment / Host",
        "stash-picker": "Prompt Stash",
        "theme-picker": "Select Theme",
        "keymap-cheatsheet": "Keymap & Key Sequences",
        "add-project": "Add Project",
        handoff: "Hand Off Thread",
        "thread-context-menu": "Thread Actions",
        confirm: "Confirm",
      };
      await this.openSurfaceUnlocked("overlay", {
        id: "overlay",
        floating: true,
        title: titleMap[mode.kind] ?? "T3 Overlay",
        focus: true,
      });
    }
  }

  async closeOverlay(): Promise<void> {
    return this.enqueueLifecycle(() => this.closeOverlayUnlocked());
  }

  private async closeOverlayUnlocked(): Promise<void> {
    if (this.isQuit) return;
    this.appState.setOverlay({ kind: "none" });
    const restoreTarget = this.lastNonOverlayFocusedSurfaceId;
    this.lastNonOverlayFocusedSurfaceId = null;
    if (this.surfaces.has("overlay")) {
      const wasOverlayFocused = this.appState.focusedSurfaceId() === "overlay";
      await this.closeSurfaceUnlocked("overlay");
      if (wasOverlayFocused) {
        await this.focusSurfaceOrMainUnlocked(restoreTarget ?? "main-thread");
      }
    }
  }

  /**
   * Open terminal for a thread:
   * - Local environment in native split mode -> real interactive shell pane in thread worktree `cwd`!
   * - Single-pane mode or remote/linked environment -> T3 server-backed PTY surface (`TerminalSurface`).
   */
  async openTerminal(options: {
    readonly cwd: string;
    readonly isLocalEnvironment: boolean;
    readonly title?: string;
    readonly command?: string;
  }): Promise<void> {
    return this.enqueueLifecycle(() => this.openTerminalUnlocked(options));
  }

  private async openTerminalUnlocked(options: {
    readonly cwd: string;
    readonly isLocalEnvironment: boolean;
    readonly title?: string;
    readonly command?: string;
  }): Promise<void> {
    if (this.isQuit) return;
    const command = options.command?.trim();
    if (command) {
      if (this.isNativeSplitMode && options.isLocalEnvironment) {
        const openedNative = await this.openNativeShellSplitUnlocked({
          cwd: options.cwd,
          isLocalEnvironment: true,
          direction: "down",
          ratio: 0.32,
          title: options.title ?? "Script",
          command,
        });
        if (openedNative) return;
        this.appState.pushToast("Native shell failed, using T3 PTY", "warning");
      }
      const opened = await this.openSurfaceUnlocked("terminal", {
        direction: "down",
        ratio: 0.35,
        title: options.title ?? "T3 Terminal",
        noToggle: true,
      });
      if (!this.isNativeSplitMode || opened !== null) {
        this.appState.emitTerminalCommand("new", { commandText: `${command}\r` });
      }
      return;
    }

    if (this.isNativeSplitMode && options.isLocalEnvironment && this.mux.capabilities.nativeShell) {
      try {
        const anchor = this.surfaces.get("main-thread")?.paneId ?? this.originPaneId ?? undefined;
        const paneId = await this.mux.openShell(options.cwd, {
          direction: "down",
          originPaneId: anchor,
          ratio: 0.32,
          title: options.title ?? "Shell",
          focus: true,
        });
        this.shellPaneIds.add(paneId);
        return;
      } catch (err) {
        this.appState.pushToast(`Native shell failed, using T3 PTY: ${String(err)}`, "warning");
      }
    }
    await this.openSurfaceUnlocked("terminal", {
      direction: "down",
      ratio: 0.35,
      title: options.title ?? "T3 Terminal",
    });
  }

  async openNativeShellSplit(options: {
    readonly cwd: string;
    readonly isLocalEnvironment: boolean;
    readonly direction: SplitDirection;
    readonly ratio?: number;
    readonly title?: string;
    readonly command?: string;
  }): Promise<boolean> {
    return this.enqueueLifecycle(() => this.openNativeShellSplitUnlocked(options));
  }

  private async openNativeShellSplitUnlocked(options: {
    readonly cwd: string;
    readonly isLocalEnvironment: boolean;
    readonly direction: SplitDirection;
    readonly ratio?: number;
    readonly title?: string;
    readonly command?: string;
  }): Promise<boolean> {
    if (this.isQuit) return false;
    if (!this.isNativeSplitMode || !options.isLocalEnvironment) return false;
    const anchor = this.surfaces.get("main-thread")?.paneId ?? this.originPaneId ?? undefined;
    if (options.command) {
      const argv = buildRunAndStayShellArgv(options.command);
      try {
        const paneId = await this.mux.openSplit(argv, {
          direction: options.direction,
          originPaneId: anchor,
          ratio: options.ratio ?? 0.35,
          cwd: options.cwd,
          title: options.title ?? "Script",
          focus: true,
        });
        this.shellPaneIds.add(paneId);
        return true;
      } catch {
        return false;
      }
    }
    if (!this.mux.capabilities.nativeShell) return false;
    try {
      const paneId = await this.mux.openShell(options.cwd, {
        direction: options.direction,
        originPaneId: anchor,
        ratio: options.ratio ?? 0.4,
        title: options.title ?? "Shell",
        focus: true,
      });
      this.shellPaneIds.add(paneId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Open `filePath` (at optional 1-based `line`) in `$VISUAL`/`$EDITOR`:
   * - In native multiplexer split mode: spawns `$EDITOR` in a sibling pane alongside T3.
   * - In `--single` mode: cleanly suspends the TUI TTY, runs `$EDITOR`, and resumes on exit.
   */
  async openInTerminalEditor(options: {
    readonly surfaceId: string;
    readonly filePath: string;
    readonly line?: number;
    readonly cwd?: string;
  }): Promise<boolean> {
    const editor = resolveEditorCommand(process.env);
    const argv = buildEditorArgv(editor, options.filePath, options.line);
    const title = path.basename(options.filePath);

    if (this.isNativeSplitMode) {
      const opened = await this.enqueueLifecycle(async () => {
        if (this.isQuit) return null;
        try {
          const anchor = this.surfaces.get("main-thread")?.paneId ?? this.originPaneId ?? undefined;
          const paneId = await this.mux.openSplit(argv, {
            direction: "right",
            originPaneId: anchor,
            ratio: 0.48,
            title,
            cwd: options.cwd ?? path.dirname(options.filePath),
            focus: true,
          });
          this.shellPaneIds.add(paneId);
          return true;
        } catch (err) {
          this.appState.pushToast(`Split editor failed: ${String(err)}`, "warning");
          return false;
        }
      });
      if (opened === null) return false;
      if (opened) return true;
    }

    const surface = this.surfaces.get(options.surfaceId);
    if (!surface?.tty) return false;
    const res = await surface.tty.runExternalCommand(
      argv,
      options.cwd ?? path.dirname(options.filePath),
    );
    if (res.error) {
      this.appState.pushToast(`$EDITOR failed: ${res.error}`, "error");
      return false;
    }
    return res.exitCode === 0;
  }

  /**
   * Open the current composer draft in `$VISUAL`/`$EDITOR` on a temporary `.md` file
   * and sync saved changes back into the composer.
   */
  async editDraftInEditor(options: {
    readonly surfaceId: string;
    readonly initialText: string;
    readonly cwd?: string;
    readonly onSync: (nextText: string) => void;
  }): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-draft-"));
    const draftFile = path.join(tmpDir, "prompt.md");
    fs.writeFileSync(draftFile, options.initialText, "utf8");

    const editor = resolveEditorCommand(process.env);
    const argv = buildEditorArgv(editor, draftFile);

    if (this.isNativeSplitMode) {
      const doneMarker = path.join(tmpDir, ".done");
      const escapedCmd = argv.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" ");
      const shellWrap = [
        "/bin/sh",
        "-c",
        `${escapedCmd}; touch '${doneMarker.replace(/'/g, "'\\''")}'`,
      ];

      let lastContent = options.initialText;
      const readAndSync = () => {
        try {
          if (!fs.existsSync(draftFile)) return;
          const next = fs.readFileSync(draftFile, "utf8").replace(/\n$/, "");
          if (next !== lastContent) {
            lastContent = next;
            options.onSync(next);
          }
        } catch {}
      };

      const watcher = fs.watch(tmpDir, () => {
        readAndSync();
        if (fs.existsSync(doneMarker)) {
          try {
            watcher.close();
          } catch {}
          setTimeout(() => {
            readAndSync();
            try {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            } catch {}
          }, 100);
        }
      });
      watcher.unref?.();

      const opened = await this.enqueueLifecycle(async () => {
        if (this.isQuit) return "quit" as const;
        try {
          const anchor = this.surfaces.get("main-thread")?.paneId ?? this.originPaneId ?? undefined;
          const paneId = await this.mux.openSplit(shellWrap, {
            direction: "down",
            originPaneId: anchor,
            ratio: 0.45,
            title: "Compose ($EDITOR)",
            cwd: options.cwd ?? process.cwd(),
            focus: true,
          });
          this.shellPaneIds.add(paneId);
          this.appState.pushToast(`Editing draft in ${path.basename(editor.cmd)} (live sync on save)`, "info");
          return "opened" as const;
        } catch {
          return "failed" as const;
        }
      });
      if (opened === "opened") return;
      try {
        watcher.close();
      } catch {}
      if (opened === "quit") {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {}
        return;
      }
    }

    // Single-pane (or split fallback): cleanly suspend TTY, run $EDITOR, sync on exit
    const surface = this.surfaces.get(options.surfaceId);
    if (!surface?.tty) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
      return;
    }

    try {
      const res = await surface.tty.runExternalCommand(argv, options.cwd ?? process.cwd());
      if (res.error) {
        this.appState.pushToast(`$EDITOR failed: ${res.error}`, "error");
        return;
      }
      if (fs.existsSync(draftFile)) {
        const edited = fs.readFileSync(draftFile, "utf8").replace(/\n$/, "");
        options.onSync(edited);
        this.appState.pushToast("Synced draft from $EDITOR", "success");
      }
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  }

  async focusSurface(surfaceId: string): Promise<boolean> {
    return this.enqueueLifecycle(() => this.focusSurfaceUnlocked(surfaceId));
  }

  private async focusSurfaceUnlocked(surfaceId: string): Promise<boolean> {
    if (this.isQuit) return false;
    const surface = this.surfaces.get(surfaceId);
    if (!surface?.paneId) return false;
    await this.mux.focusPane(surface.paneId);
    this.appState.setFocusedSurfaceId(surfaceId);
    return true;
  }

  async focusNextSurface(delta: 1 | -1 = 1): Promise<void> {
    return this.enqueueLifecycle(() => this.focusNextSurfaceUnlocked(delta));
  }

  private async focusNextSurfaceUnlocked(delta: 1 | -1 = 1): Promise<void> {
    if (this.isQuit) return;
    if (!this.isNativeSplitMode) {
      const termW = this.appState.singlePaneTerminalWidth();
      const regions =
        termW !== null
          ? computeSinglePaneFocusRegions({
              terminalWidth: termW,
              sidebarRequested: this.appState.sidebarVisible(),
              hasRightPanel: this.appState.singleRightSurface() !== null,
              rightMaximized:
                this.appState.singleRightSurface() !== null && this.appState.rightPanelMaximized(),
            })
          : ([
              ...(this.appState.sidebarVisible() ? (["sidebar"] as const) : []),
              "main",
              ...(this.appState.singleRightSurface() !== null ? (["right"] as const) : []),
            ] as ReadonlyArray<"sidebar" | "main" | "right">);
      if (regions.length <= 1) return;
      const idx = Math.max(0, regions.indexOf(this.appState.focusedRegion()));
      const next = regions[(idx + delta + regions.length) % regions.length] ?? regions[0]!;
      this.appState.setFocusedRegion(next);
      return;
    }

    const open = [...this.surfaces.values()].filter((s) => s.paneId && !s.floating);
    if (open.length <= 1) return;
    const idx = Math.max(0, open.findIndex((s) => s.id === this.appState.focusedSurfaceId()));
    const target = open[(idx + delta + open.length) % open.length];
    if (target?.paneId) {
      await this.mux.focusPane(target.paneId).catch(() => {});
      this.appState.setFocusedSurfaceId(target.id);
    }
  }

  /**
   * Attach a newly connected `t3pane attach` socket to a registered surface (creating its isolated OpenTUI renderer).
   */
  async attachClient(socket: net.Socket, hello: HelloPayload): Promise<SurfaceRecord | null> {
    if (this.isQuit || socket.destroyed || !socket.writable) {
      return null;
    }

    let surface = this.surfaces.get(hello.surfaceId);
    if (!surface) {
      const inferredKind: SurfaceKind =
        hello.surfaceId === "main"
          ? "single-shell"
          : hello.surfaceId === "sidebar"
            ? "sidebar"
            : hello.surfaceId === "main-thread"
              ? "thread"
              : hello.surfaceId === "overlay"
                ? "overlay"
                : hello.surfaceId === "details"
                  ? "details"
                  : "thread";
      surface = this.registerSurface({
        id: hello.surfaceId,
        kind: inferredKind,
        primary: hello.surfaceId === "main" || hello.surfaceId === "sidebar" || hello.surfaceId === "main-thread",
      });
    }

    // If a previous attach client was connected to the same surface ID, detach it cleanly first
    const prevSocket = surface.socket;
    const prevTty = surface.tty;
    surface.socket = socket;
    surface.tty = null;

    await this.destroySurfaceTty(surface, prevTty);
    if (prevSocket && prevSocket !== socket) {
      try {
        prevSocket.write(encodeJsonFrame(FrameType.DETACH, { reason: "replaced" }));
        prevSocket.end();
      } catch {}
    }

    const isStale = () =>
      this.isQuit ||
      socket.destroyed ||
      !socket.writable ||
      surface.socket !== socket ||
      this.surfaces.get(surface.id) !== surface;

    const abortAttach = async (ttyToDestroy?: VirtualTtyConnection) => {
      if (ttyToDestroy) {
        if (surface.tty === ttyToDestroy) {
          surface.tty = null;
        }
        await ttyToDestroy.destroy();
      }
      await this.handleClientDisconnect(surface.id, socket);
    };

    if (isStale()) {
      await abortAttach();
      return null;
    }

    const tty = await this.createRendererFn(socket, hello);

    if (isStale()) {
      await abortAttach(tty);
      return null;
    }

    surface.tty = tty;

    tty.renderer.on("focus", () => {
      this.appState.setFocusedSurfaceId(surface.id);
      this.runtime.notifyWakeup("application-focused");
    });

    try {
      await this.mountFn(tty.renderer, surface, {
        runtime: this.runtime,
        appState: this.appState,
        mux: this.mux,
        surfaceManager: this,
      });
    } catch (err) {
      await abortAttach(tty);
      throw err;
    }

    if (isStale()) {
      await abortAttach(tty);
      return null;
    }

    return surface;
  }

  /**
   * Detach a single client socket (e.g., user closed a secondary pane in their multiplexer).
   * Closing a secondary pane detaches ONLY that surface; closing does NOT kill the daemon!
   */
  async handleClientDisconnect(surfaceId: string, socket: net.Socket): Promise<void> {
    const surface = this.surfaces.get(surfaceId);
    if (!surface || surface.socket !== socket) return;

    surface.socket = null;
    const tty = surface.tty;
    surface.tty = null;
    if (tty) {
      await tty.destroy();
    }

    if (surface.id === "overlay") {
      this.appState.setOverlay({ kind: "none" });
    }
    const curDetails = this.appState.detailsPanel();
    if (
      (curDetails.kind === "float" && curDetails.surfaceId === surface.id) ||
      (curDetails.kind === "popover" && curDetails.surfaceId === surface.id)
    ) {
      this.appState.setDetailsPanel({ kind: "closed" });
    }

    if (!surface.primary) {
      if (surface.kind !== "overlay" && surface.kind !== "details") {
        this.appState.recordClosedView(surface.kind);
      }
      this.surfaces.delete(surface.id);
    } else {
      surface.paneId = null;
    }
  }

  /**
   * Close the active secondary Surface (called by `rightPanel.close` / `Close Active Secondary Pane`).
   * Works cleanly both when invoked directly from a Surface and when triggered from the Command
   * Palette overlay in either single-pane or native split mode.
   */
  async closeActiveSecondarySurface(originSurfaceId?: string): Promise<void> {
    return this.enqueueLifecycle(() => this.closeActiveSecondarySurfaceUnlocked(originSurfaceId));
  }

  private async closeActiveSecondarySurfaceUnlocked(originSurfaceId?: string): Promise<void> {
    if (this.isQuit) return;
    if (!this.isNativeSplitMode) {
      if (this.appState.overlay().kind !== "none") {
        this.appState.setOverlay({ kind: "none" });
      }
      const hasDetailsPopover = this.appState.detailsPanel().kind === "popover";
      if (hasDetailsPopover && this.appState.focusedRegion() !== "right") {
        this.appState.closeDetailsPopover();
        return;
      }
      const right = this.appState.singleRightSurface();
      if (right) {
        this.appState.recordClosedView(right);
        this.appState.setSingleRightSurface(null);
        this.appState.setRightPanelMaximized(false);
        this.appState.setFocusedRegion("main");
        return;
      }
      if (hasDetailsPopover) {
        this.appState.closeDetailsPopover();
        return;
      }
      if (this.appState.singleMainView() !== "thread") {
        this.appState.recordClosedView(this.appState.singleMainView());
        this.appState.setSingleMainView("thread");
      }
      return;
    }

    const hadOverlay =
      originSurfaceId === "overlay" ||
      this.surfaces.has("overlay") ||
      this.appState.overlay().kind !== "none";
    const prevFocused = this.lastNonOverlayFocusedSurfaceId;
    this.lastNonOverlayFocusedSurfaceId = null;

    if (hadOverlay) {
      this.appState.setOverlay({ kind: "none" });
      if (this.surfaces.has("overlay")) {
        await this.closeSurfaceUnlocked("overlay");
      }
    }

    const isSecondary = (id: string | null | undefined): SurfaceRecord | null => {
      if (!id || id === "overlay") return null;
      const surface = this.surfaces.get(id);
      if (!surface || surface.primary || surface.kind === "overlay") return null;
      return surface;
    };

    const target =
      isSecondary(originSurfaceId) ??
      isSecondary(prevFocused) ??
      isSecondary(this.appState.focusedSurfaceId());

    if (target) {
      const wasFloatingDetails = target.kind === "details" && target.floating;
      await this.closeSurfaceUnlocked(target.id);
      if (!wasFloatingDetails) {
        await this.focusSurfaceOrMainUnlocked("main-thread");
      }
      return;
    }

    if (this.appState.detailsPanel().kind === "popover") {
      this.appState.setDetailsPanel({ kind: "closed" });
      await this.focusSurfaceOrMainUnlocked(prevFocused ?? "main-thread");
      return;
    }

    const fallbackSecondary = [...this.surfaces.values()]
      .filter((s) => !s.primary && s.kind !== "overlay")
      .at(-1);
    if (fallbackSecondary) {
      const wasFloatingDetails = fallbackSecondary.kind === "details" && fallbackSecondary.floating;
      await this.closeSurfaceUnlocked(fallbackSecondary.id);
      if (!wasFloatingDetails) {
        await this.focusSurfaceOrMainUnlocked("main-thread");
      }
      return;
    }

    if (hadOverlay) {
      await this.focusSurfaceOrMainUnlocked(prevFocused ?? "main-thread");
    }
  }

  /** Close a specific secondary surface and its native multiplexer pane. */
  async closeSurface(surfaceId: string): Promise<void> {
    return this.enqueueLifecycle(() => this.closeSurfaceUnlocked(surfaceId));
  }

  private async closeSurfaceUnlocked(surfaceId: string): Promise<void> {
    if (this.isQuit) return;
    if (!this.isNativeSplitMode) {
      if (surfaceId === "details") {
        this.appState.closeDetailsPopover();
        return;
      }
      const right = this.appState.singleRightSurface();
      if (right) {
        this.appState.recordClosedView(right);
        this.appState.setSingleRightSurface(null);
        this.appState.setRightPanelMaximized(false);
        this.appState.setFocusedRegion("main");
      } else if (this.appState.singleMainView() !== "thread") {
        this.appState.recordClosedView(this.appState.singleMainView());
        this.appState.setSingleMainView("thread");
      }
      return;
    }

    if (surfaceId === "details" && this.appState.detailsPanel().kind === "popover") {
      this.appState.setDetailsPanel({ kind: "closed" });
    }

    const surface = this.surfaces.get(surfaceId);
    if (!surface) return;
    const paneId = surface.paneId;
    const sock = surface.socket;
    const tty = surface.tty;
    const wasFloatingDetails = surface.kind === "details" && surface.floating;
    const prevDetails = this.appState.detailsPanel();
    const detailsOriginSurfaceId =
      prevDetails.kind === "float" && prevDetails.surfaceId === surface.id
        ? prevDetails.originSurfaceId
        : undefined;

    surface.socket = null;
    surface.tty = null;
    surface.paneId = null;

    if (
      surface.kind === "details" ||
      (prevDetails.kind === "popover" && prevDetails.surfaceId === surface.id)
    ) {
      this.appState.setDetailsPanel({ kind: "closed" });
    }

    if (!surface.primary) {
      if (surface.kind !== "overlay" && surface.kind !== "details") {
        this.appState.recordClosedView(surface.kind);
      }
      this.surfaces.delete(surface.id);
    }

    await this.destroySurfaceTty(surface, tty);
    if (sock && !sock.destroyed) {
      try {
        sock.write(encodeJsonFrame(FrameType.CLOSE, { code: 0 }));
        sock.end();
      } catch {}
    }
    if (paneId) {
      await this.mux.closePane(paneId).catch(() => {});
    }
    if (wasFloatingDetails) {
      await this.focusSurfaceOrMainUnlocked(detailsOriginSurfaceId);
    }
  }

  /** Detach all clients while keeping the daemon + `@t3tools/client-runtime` warm in RAM. */
  async detachAll(): Promise<void> {
    return this.enqueueLifecycle(() => this.detachAllUnlocked());
  }

  private async detachAllUnlocked(): Promise<void> {
    if (this.isQuit) return;
    this.appState.setDetailsPanel({ kind: "closed" });
    const snapshot = Array.from(this.surfaces.values());
    for (const surface of snapshot) {
      const tty = surface.tty;
      const sock = surface.socket;
      const paneId = surface.paneId;
      surface.tty = null;
      surface.socket = null;
      surface.paneId = null;
      if (!surface.primary) {
        this.surfaces.delete(surface.id);
      }
      await this.destroySurfaceTty(surface, tty);
      if (sock && !sock.destroyed) {
        try {
          sock.write(encodeJsonFrame(FrameType.DETACH, { reason: "session-detach" }));
          sock.end();
        } catch {}
      }
      if (!surface.primary) {
        if (paneId) {
          await this.mux.closePane(paneId).catch(() => {});
        }
      } else {
        // Close spawned sidebar pane so reattach cleanly recreates `[Sidebar | Thread]`
        if (surface.id === "sidebar" && paneId) {
          await this.mux.closePane(paneId).catch(() => {});
        }
      }
    }
  }

  /** Quit the entire `t3pane` session: close all tracked panes and shut down the daemon cleanly. */
  async quitAll(): Promise<void> {
    return this.enqueueLifecycle(() => this.quitAllUnlocked());
  }

  private async quitAllUnlocked(): Promise<void> {
    if (this.isQuit) return;
    this.isQuit = true;
    this.appState.setDetailsPanel({ kind: "closed" });
    const panesToClose = new Set<string>();
    for (const surface of this.surfaces.values()) {
      if (surface.paneId) panesToClose.add(surface.paneId);
      const tty = surface.tty;
      const sock = surface.socket;
      surface.tty = null;
      surface.socket = null;
      await this.destroySurfaceTty(surface, tty);
      if (sock && !sock.destroyed) {
        try {
          sock.write(encodeJsonFrame(FrameType.CLOSE, { code: 0 }));
          sock.end();
        } catch {}
      }
    }
    for (const shellPane of this.shellPaneIds) {
      panesToClose.add(shellPane);
    }
    // Close non-origin panes first, then origin pane last so quit completes cleanly
    for (const paneId of panesToClose) {
      if (paneId === this.originPaneId) continue;
      await this.mux.closePane(paneId).catch(() => {});
    }
    this.surfaces.clear();
    this.shellPaneIds.clear();
    await this.onQuit();
  }
}
