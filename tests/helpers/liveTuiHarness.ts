import { KeyEvent, type CliRenderer, type ParsedKey } from "@opentui/core";
import { render } from "@opentui/solid";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createComponent, type JSX } from "solid-js";
import {
  FrameDecoder,
  FrameType,
  encodeFrame,
  encodeJsonFrame,
  encodeResizeFrame,
} from "../../src/attach/protocol.ts";
import { startDaemonServer, type DaemonServerHandle } from "../../src/daemon/server.ts";
import {
  SurfaceManager,
  type SurfaceManagerContext,
  type SurfaceMountFn,
  type SurfaceRecord,
} from "../../src/daemon/surfaceManager.ts";
import {
  createSocketRenderer,
  type VirtualTtyConnection,
} from "../../src/daemon/virtualTty.ts";
import { NoneMuxProvider } from "../../src/mux/providers/none.ts";
import type { MuxProvider } from "../../src/mux/types.ts";
import type { T3ClientRuntime } from "../../src/runtime/clientRuntime.ts";
import type { TuiSettings } from "../../src/runtime/tuiSettings.ts";
import { createAppState, type AppState, type SurfaceKind } from "../../src/state/appState.ts";
import { T3UiProvider, useT3Ui, type T3UiContextValue } from "../../src/ui/context.tsx";
import { mountSurface } from "../../src/ui/mountSurface.tsx";
import { createStubRuntime } from "./mockRuntime.ts";

/** macOS `sockaddr_un.sun_path` limit (including trailing NUL byte is 104). */
export const MAX_MACOS_SUN_PATH_BYTES = 104;

/** Default fail-fast timeout well below Bun's 5000ms test timeout. */
export const DEFAULT_WAIT_TIMEOUT_MS = 2500;

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
const CSI_RE = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");
const DCS_RE = new RegExp(`${ESC}[P_^][^${ESC}]*${ESC}\\\\`, "g");
const ESC_SINGLE_RE = new RegExp(`${ESC}[@-Z\\\\-_]`, "g");

export function stripAnsi(text: string): string {
  return text
    .replace(OSC_RE, "")
    .replace(CSI_RE, "")
    .replace(DCS_RE, "")
    .replace(ESC_SINGLE_RE, "");
}

export function dumpRenderer(renderer: {
  currentRenderBuffer: { getSpanLines(): Array<{ spans: Array<{ text: string }> }> };
}): string {
  return renderer.currentRenderBuffer
    .getSpanLines()
    .map((line) => line.spans.map((s) => s.text).join(""))
    .join("\n");
}

function isOutputBusyError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.message.includes("OutputBusy") ||
    (err as { status?: number }).status === -13
  );
}

/**
 * Constructs a real OpenTUI `KeyEvent` instance from partial key fields (zero unsafe casts).
 */
export function makeKeyEvent(partial: Partial<ParsedKey> & { readonly name: string }): KeyEvent {
  return new KeyEvent({
    name: partial.name,
    ctrl: partial.ctrl ?? false,
    meta: partial.meta ?? false,
    shift: partial.shift ?? false,
    option: partial.option ?? false,
    sequence: partial.sequence ?? "",
    number: partial.number ?? false,
    raw: partial.raw ?? partial.sequence ?? "",
    eventType: partial.eventType ?? "press",
    source: partial.source ?? "raw",
    ...(partial.code !== undefined ? { code: partial.code } : {}),
    ...(partial.super !== undefined ? { super: partial.super } : {}),
    ...(partial.hyper !== undefined ? { hyper: partial.hyper } : {}),
    ...(partial.capsLock !== undefined ? { capsLock: partial.capsLock } : {}),
    ...(partial.numLock !== undefined ? { numLock: partial.numLock } : {}),
    ...(partial.baseCode !== undefined ? { baseCode: partial.baseCode } : {}),
    ...(partial.repeated !== undefined ? { repeated: partial.repeated } : {}),
  });
}

export interface ShortSocketAllocation {
  readonly dir: string;
  readonly socketPath: string;
  readonly cleanup: () => void;
}

/**
 * Allocates a short temporary directory and Unix socket path (`d.sock`) guaranteed to fit
 * comfortably under macOS's 104-byte `sockaddr_un.sun_path` limit.
 */
export function allocateShortSocketPath(prefix = "t3p-"): ShortSocketAllocation {
  const preferredRoot = os.tmpdir();
  // Worst-case mkdtemp suffix is 6 chars + "/d.sock" (7 chars) + NUL byte (1 char)
  const projectedBytes = Buffer.byteLength(
    path.join(preferredRoot, `${prefix}XXXXXX`, "d.sock"),
    "utf8",
  );
  const baseDir = projectedBytes < MAX_MACOS_SUN_PATH_BYTES - 4 ? preferredRoot : "/tmp";
  const dir = fs.mkdtempSync(path.join(baseDir, prefix));
  const socketPath = path.join(dir, "d.sock");
  if (Buffer.byteLength(socketPath, "utf8") >= MAX_MACOS_SUN_PATH_BYTES) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw new Error(
      `Allocated socket path exceeds ${MAX_MACOS_SUN_PATH_BYTES}-byte sun_path limit: ${socketPath}`,
    );
  }
  return {
    dir,
    socketPath,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface WaitForOptions {
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly description?: string | (() => string);
  readonly getScreen?: () => string;
  readonly onPoll?: () => void;
}

/**
 * Polls `predicate` until true or `timeoutMs` (default 2500ms) elapses.
 * On timeout, throws a diagnostic error including the last captured stripped screen output
 * (when `getScreen` is provided) so failures report immediately instead of hitting Bun's 5s timeout.
 */
export async function waitFor(
  predicate: () => boolean,
  options: WaitForOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? 4;
  const deadline = Date.now() + timeoutMs;

  while (true) {
    if (predicate()) return;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      const resolvedDesc =
        typeof options.description === "function" ? options.description() : options.description;
      const desc = resolvedDesc ? ` (${resolvedDesc})` : "";
      const screen = options.getScreen?.();
      const screenSection =
        screen !== undefined
          ? `\nLast captured screen output:\n${screen.trim().length > 0 ? screen.slice(-1500) : "(empty)"}`
          : "";
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition${desc}${screenSection}`);
    }
    options.onPoll?.();
    await Bun.sleep(Math.min(intervalMs, remainingMs));
  }
}

interface IsolatedEnvSnapshot {
  readonly t3Home: string | undefined;
  readonly xdgConfig: string | undefined;
  readonly xdgState: string | undefined;
}

interface IsolatedEnvGuard {
  readonly dir: string;
  readonly restore: () => void;
}

let baseIsolatedEnv: IsolatedEnvSnapshot | null = null;
const activeIsolatedEnvStack: Array<{ readonly dir: string }> = [];

function applyIsolatedEnvDir(dir: string): void {
  process.env.T3_HOME = dir;
  process.env.XDG_CONFIG_HOME = path.join(dir, "xdg-config");
  process.env.XDG_STATE_HOME = path.join(dir, "xdg-state");
}

function restoreIsolatedEnvSnapshot(snapshot: IsolatedEnvSnapshot): void {
  if (snapshot.t3Home === undefined) delete process.env.T3_HOME;
  else process.env.T3_HOME = snapshot.t3Home;
  if (snapshot.xdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = snapshot.xdgConfig;
  if (snapshot.xdgState === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = snapshot.xdgState;
}

function isolateTestEnv(dir: string): IsolatedEnvGuard {
  if (activeIsolatedEnvStack.length === 0) {
    baseIsolatedEnv = {
      t3Home: process.env.T3_HOME,
      xdgConfig: process.env.XDG_CONFIG_HOME,
      xdgState: process.env.XDG_STATE_HOME,
    };
  }

  const entry = { dir };
  activeIsolatedEnvStack.push(entry);
  applyIsolatedEnvDir(dir);

  let restored = false;
  return {
    dir,
    restore() {
      if (restored) return;
      restored = true;
      const idx = activeIsolatedEnvStack.indexOf(entry);
      if (idx !== -1) {
        activeIsolatedEnvStack.splice(idx, 1);
      }
      const top = activeIsolatedEnvStack[activeIsolatedEnvStack.length - 1];
      if (top) {
        applyIsolatedEnvDir(top.dir);
      } else if (baseIsolatedEnv) {
        const snapshot = baseIsolatedEnv;
        baseIsolatedEnv = null;
        restoreIsolatedEnvSnapshot(snapshot);
      }
    },
  };
}

// ─── Pattern A: Daemon Unix-Socket Harness ───────────────────────────────────

export interface AttachSurfaceOptions {
  readonly cols?: number;
  readonly rows?: number;
  readonly env?: Record<string, string>;
}

export interface AttachedSurfaceHandle {
  readonly surfaceId: string;
  readonly socket: net.Socket;
  readonly socketErrors: ReadonlyArray<Error>;
  readonly sendKeys: (data: string | Buffer) => void;
  readonly resize: (cols: number, rows: number) => void;
  readonly getRawOutput: () => string;
  /**
   * Returns the cumulative ANSI-stripped `FrameType.OUTPUT` stream received since attach
   * or the last `clearOutput()` call.
   */
  readonly getScreen: () => string;
  readonly clearOutput: () => void;
  readonly waitFor: (
    predicate: () => boolean,
    options?: Omit<WaitForOptions, "getScreen">,
  ) => Promise<void>;
  readonly waitForText: (
    needle: string,
    options?: Omit<WaitForOptions, "getScreen" | "description">,
  ) => Promise<void>;
  readonly disconnect: () => void;
}

export interface LiveDaemonHarnessOptions {
  readonly runtime?: T3ClientRuntime;
  readonly appState?: AppState;
  readonly configureAppState?: (appState: AppState) => void;
  readonly mux?: MuxProvider;
  readonly sessionName?: string;
  readonly mountFn?: SurfaceMountFn;
  readonly createRendererFn?: typeof createSocketRenderer;
  /**
   * Isolates `T3_HOME`, `XDG_CONFIG_HOME`, and `XDG_STATE_HOME` under the harness temp dir.
   * Defaults to `true` so tests never touch host session files or preferences.
   */
  readonly isolateHome?: boolean;
  readonly beforeStart?: (ctx: { readonly tempDir: string }) => void | Promise<void>;
}

export interface LiveDaemonHarness {
  readonly socketPath: string;
  readonly tempDir: string;
  readonly daemon: DaemonServerHandle;
  readonly runtime: T3ClientRuntime;
  readonly appState: AppState;
  readonly mux: MuxProvider;
  readonly attachSurface: (
    surfaceId: string,
    options?: AttachSurfaceOptions,
  ) => Promise<AttachedSurfaceHandle>;
  readonly cleanup: () => Promise<void>;
}

let daemonSeq = 0;

/**
 * Starts a real `startDaemonServer` over a short, `sun_path`-safe Unix socket with
 * `NoneMuxProvider` and `mountSurface` by default, supporting attaching one or more surfaces
 * via `FrameType.HELLO` and deterministic teardown of both client sockets and server-side renderers.
 */
export async function startLiveDaemonHarness(
  options: LiveDaemonHarnessOptions = {},
): Promise<LiveDaemonHarness> {
  const socketAlloc = allocateShortSocketPath("t3p-");
  const isolateHome = options.isolateHome ?? true;
  const envGuard = isolateHome ? isolateTestEnv(socketAlloc.dir) : null;
  const attachedSockets = new Set<net.Socket>();
  let daemon: DaemonServerHandle | null = null;
  let runtime: T3ClientRuntime | null = options.runtime ?? null;
  let cleanedUp = false;

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (daemon) {
      // Tear down and await all server-side OpenTUI renderers before closing client sockets.
      await daemon.surfaceManager.detachAll().catch(() => {});
    }
    for (const sock of attachedSockets) {
      try {
        sock.destroy();
      } catch {}
    }
    attachedSockets.clear();
    if (daemon) {
      await daemon.surfaceManager.quitAll().catch(() => {});
      await daemon.close().catch(() => {});
    }
    if (runtime) {
      await runtime.dispose().catch(() => {});
    }
    envGuard?.restore();
    socketAlloc.cleanup();
  };

  try {
    if (options.beforeStart) {
      await options.beforeStart({ tempDir: socketAlloc.dir });
    }
    runtime = runtime ?? createStubRuntime();
    const appState = options.appState ?? createAppState();
    options.configureAppState?.(appState);
    const mux = options.mux ?? new NoneMuxProvider();
    const sessionName = options.sessionName ?? `t3p-${process.pid}-${++daemonSeq}`;

    daemon = await startDaemonServer({
      sessionName,
      socketPath: socketAlloc.socketPath,
      runtime,
      appState,
      mux,
      cliEntryPath: "/unused",
      mountFn: options.mountFn ?? mountSurface,
      ...(options.createRendererFn ? { createRendererFn: options.createRendererFn } : {}),
    });

    const attachSurface = async (
      surfaceId: string,
      attachOpts: AttachSurfaceOptions = {},
    ): Promise<AttachedSurfaceHandle> => {
      const cols = attachOpts.cols ?? 120;
      const rows = attachOpts.rows ?? 36;
      const env = { TERM: "xterm-256color", ...attachOpts.env };
      let rawOutput = "";
      const socketErrors: Error[] = [];

      const socket = net.createConnection(socketAlloc.socketPath);
      attachedSockets.add(socket);
      const decoder = new FrameDecoder();

      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          if (frame.type === FrameType.OUTPUT) {
            rawOutput += frame.payload.toString("utf8");
          }
        }
      });

      await new Promise<void>((resolve, reject) => {
        const onConnect = () => {
          socket.off("error", onError);
          socket.write(
            encodeJsonFrame(FrameType.HELLO, {
              surfaceId,
              cols,
              rows,
              pid: process.pid,
              env,
            }),
          );
          resolve();
        };
        const onError = (err: Error) => {
          socket.off("connect", onConnect);
          attachedSockets.delete(socket);
          socket.destroy();
          reject(err);
        };
        socket.once("connect", onConnect);
        socket.once("error", onError);
      });

      socket.on("error", (err: Error) => {
        socketErrors.push(err);
      });

      const getScreen = () => stripAnsi(rawOutput);

      return {
        surfaceId,
        socket,
        socketErrors,
        sendKeys(data: string | Buffer) {
          socket.write(
            encodeFrame(
              FrameType.INPUT,
              typeof data === "string" ? Buffer.from(data, "utf8") : data,
            ),
          );
        },
        resize(nextCols: number, nextRows: number) {
          socket.write(encodeResizeFrame(nextCols, nextRows));
        },
        getRawOutput: () => rawOutput,
        getScreen,
        clearOutput() {
          rawOutput = "";
        },
        waitFor(predicate, waitOpts = {}) {
          return waitFor(predicate, {
            ...waitOpts,
            getScreen,
          });
        },
        waitForText(needle, waitOpts = {}) {
          return waitFor(() => getScreen().includes(needle), {
            ...waitOpts,
            description: `screen to contain ${JSON.stringify(needle)}`,
            getScreen,
          });
        },
        disconnect() {
          attachedSockets.delete(socket);
          socket.destroy();
        },
      };
    };

    return {
      socketPath: socketAlloc.socketPath,
      tempDir: socketAlloc.dir,
      daemon,
      runtime,
      appState,
      mux,
      attachSurface,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export interface LiveSurfaceHarnessOptions extends LiveDaemonHarnessOptions {
  readonly surfaceId?: string;
  readonly cols?: number;
  readonly rows?: number;
  readonly env?: Record<string, string>;
}

export interface LiveSurfaceHarness extends LiveDaemonHarness, AttachedSurfaceHandle {}

/**
 * Convenience wrapper over `startLiveDaemonHarness` that immediately attaches a single surface
 * (defaulting to `"main"`, `120x36`) and exposes `sendKeys`, `getScreen`, `getRawOutput`,
 * `clearOutput`, `resize`, `waitFor`, `waitForText`, and `cleanup` on the returned handle.
 */
export async function startLiveTuiSurface(
  options: LiveSurfaceHarnessOptions = {},
): Promise<LiveSurfaceHarness> {
  const { surfaceId = "main", cols = 120, rows = 36, env, ...daemonOpts } = options;
  const harness = await startLiveDaemonHarness(daemonOpts);
  try {
    const surface = await harness.attachSurface(surfaceId, { cols, rows, env });
    return {
      ...harness,
      ...surface,
      cleanup: harness.cleanup,
    };
  } catch (err) {
    await harness.cleanup();
    throw err;
  }
}

// ─── Pattern B: Direct SurfaceManager / Virtual-TTY Mount Harness ────────────

export interface VirtualTtyHarnessOptions {
  readonly runtime?: T3ClientRuntime;
  readonly appState?: AppState;
  readonly configureAppState?: (appState: AppState) => void;
  readonly mux?: MuxProvider;
  /**
   * Optional in-memory `TuiSettings` overrides for the harness-created `AppState`.
   * Ignored when a custom `appState` is provided.
   */
  readonly tuiSettings?: Partial<TuiSettings>;
  /**
   * Isolates `T3_HOME`, `XDG_CONFIG_HOME`, and `XDG_STATE_HOME` under a temp dir.
   * Defaults to `true` so tests never read host preferences (e.g., `boringSidebar`).
   */
  readonly isolateHome?: boolean;
  readonly beforeStart?: (ctx: { readonly tempDir: string }) => void | Promise<void>;
}

export interface MountVirtualSurfaceOptions {
  readonly id?: string;
  readonly kind: SurfaceKind;
  readonly cols?: number;
  readonly rows?: number;
  readonly primary?: boolean;
  readonly floating?: boolean;
  readonly params?: Record<string, string>;
  readonly title?: string;
  readonly env?: Record<string, string>;
}

export interface MountedVirtualSurface {
  readonly surface: SurfaceRecord;
  readonly tty: VirtualTtyConnection;
  readonly renderer: CliRenderer;
  readonly rawWrites: string[];
  /**
   * Returns the current rendered cell buffer text from `renderer.currentRenderBuffer`
   * (unlike Pattern A's `AttachedSurfaceHandle.getScreen()`, which returns cumulative stripped ANSI).
   */
  readonly getScreen: () => string;
  readonly sendKeys: (data: string | Buffer) => void;
  readonly emitKey: (partial: Partial<ParsedKey> & { readonly name: string }) => void;
  readonly resize: (cols: number, rows: number) => void;
  readonly waitFor: (
    predicate: () => boolean,
    options?: Omit<WaitForOptions, "getScreen" | "onPoll">,
  ) => Promise<void>;
  readonly waitForText: (
    needle: string,
    options?: Omit<WaitForOptions, "getScreen" | "onPoll" | "description">,
  ) => Promise<void>;
  readonly destroy: () => Promise<void>;
}

export interface MountedVirtualSurfaceWithUi extends MountedVirtualSurface {
  readonly ui: T3UiContextValue;
}

export interface VirtualTtyHarness {
  readonly runtime: T3ClientRuntime;
  readonly appState: AppState;
  readonly mux: MuxProvider;
  readonly surfaceManager: SurfaceManager;
  readonly managerContext: SurfaceManagerContext;
  readonly mountSurface: (options: MountVirtualSurfaceOptions) => Promise<MountedVirtualSurface>;
  readonly mountWithUi: (
    options: MountVirtualSurfaceOptions & {
      readonly renderChild?: () => JSX.Element;
    },
  ) => Promise<MountedVirtualSurfaceWithUi>;
  readonly cleanup: () => Promise<void>;
}

/**
 * Creates a direct `SurfaceManager` + `createSocketRenderer` virtual-TTY harness for fast,
 * deterministic in-process Surface integration tests without spinning up a Unix-socket server.
 */
export async function createVirtualTtyHarness(
  options: VirtualTtyHarnessOptions = {},
): Promise<VirtualTtyHarness> {
  const isolateHome = options.isolateHome ?? true;
  const needsTempDir = isolateHome || options.beforeStart !== undefined;
  const tempDir = needsTempDir
    ? fs.mkdtempSync(path.join(os.tmpdir(), "t3p-vtty-"))
    : null;
  const envGuard = isolateHome && tempDir ? isolateTestEnv(tempDir) : null;

  const mounted = new Set<MountedVirtualSurface>();
  let runtime: T3ClientRuntime | null = options.runtime ?? null;
  let ownedAppState: AppState | null = null;
  let cleanedUp = false;

  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    for (const item of Array.from(mounted)) {
      await item.destroy().catch(() => {});
    }
    mounted.clear();
    ownedAppState?.dispose();
    ownedAppState = null;
    if (runtime) {
      await runtime.dispose().catch(() => {});
    }
    envGuard?.restore();
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  };

  try {
    if (options.beforeStart) {
      await options.beforeStart({ tempDir: tempDir! });
    }

    runtime = runtime ?? createStubRuntime();
    const useDiskTuiSettings =
      (options.beforeStart !== undefined || options.isolateHome === false) &&
      options.tuiSettings === undefined;
    const appState =
      options.appState ??
      (ownedAppState = createAppState(
        useDiskTuiSettings
          ? undefined
          : {
              persistTuiSettings: false,
              initialTuiSettings: options.tuiSettings,
            },
      ));
    options.configureAppState?.(appState);
    const mux = options.mux ?? new NoneMuxProvider();
    const surfaceManager = new SurfaceManager({
      runtime,
      appState,
      mux,
      socketPath: "/tmp/unused.sock",
      cliEntryPath: "/unused",
      mountFn: mountSurface,
      onQuit: async () => {},
    });
    const managerContext: SurfaceManagerContext = {
      runtime,
      appState,
      mux,
      surfaceManager,
    };

    const createSurfaceShell = async (mountOpts: MountVirtualSurfaceOptions) => {
      const id = mountOpts.id ?? mountOpts.kind;
      const rawWrites: string[] = [];
      const decoder = new FrameDecoder();

      const fakeSocket = {
        destroyed: false,
        writable: true,
        write(chunk: string | Uint8Array) {
          const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
          decoder.push(buf);
          return true;
        },
      } as unknown as net.Socket;

      const baseTty = await createSocketRenderer(fakeSocket, {
        surfaceId: id,
        cols: mountOpts.cols ?? 80,
        rows: mountOpts.rows ?? 24,
        pid: process.pid,
        env: mountOpts.env ?? {},
      });

      const tty: VirtualTtyConnection = {
        ...baseTty,
        writeRaw(data: string | Buffer) {
          rawWrites.push(typeof data === "string" ? data : data.toString("utf8"));
          baseTty.writeRaw(data);
        },
      };

      const surface: SurfaceRecord = {
        id,
        kind: mountOpts.kind,
        primary: mountOpts.primary ?? false,
        floating: mountOpts.floating ?? false,
        params: mountOpts.params ?? {},
        paneId: null,
        socket: null,
        tty,
        title: mountOpts.title ?? `T3 ${mountOpts.kind}`,
      };

      let destroyed = false;
      let lastScreen = "";
      const getScreen = () => {
        try {
          lastScreen = dumpRenderer(tty.renderer);
        } catch (err) {
          if (!isOutputBusyError(err)) throw err;
        }
        return lastScreen;
      };

      const handle: MountedVirtualSurface = {
        surface,
        tty,
        renderer: tty.renderer,
        rawWrites,
        getScreen,
        sendKeys(data: string | Buffer) {
          tty.feedInput(typeof data === "string" ? Buffer.from(data, "utf8") : data);
        },
        emitKey(partial) {
          tty.renderer.keyInput.emit("keypress", makeKeyEvent(partial));
        },
        resize(cols: number, rows: number) {
          tty.resize(cols, rows);
        },
        waitFor(predicate, waitOpts = {}) {
          return waitFor(predicate, {
            ...waitOpts,
            onPoll: () => {
              tty.renderer.requestRender();
            },
            getScreen,
          });
        },
        waitForText(needle, waitOpts = {}) {
          return waitFor(() => getScreen().includes(needle), {
            ...waitOpts,
            description: `rendered surface ${id} to contain ${JSON.stringify(needle)}`,
            onPoll: () => {
              tty.renderer.requestRender();
            },
            getScreen,
          });
        },
        async destroy() {
          if (destroyed) return;
          destroyed = true;
          mounted.delete(handle);
          await tty.destroy();
        },
      };

      mounted.add(handle);
      return handle;
    };

    const mountVirtualSurface = async (
      mountOpts: MountVirtualSurfaceOptions,
    ): Promise<MountedVirtualSurface> => {
      const handle = await createSurfaceShell(mountOpts);
      await mountSurface(handle.renderer, handle.surface, managerContext);
      return handle;
    };

    const mountWithUi = async (
      mountOpts: MountVirtualSurfaceOptions & { readonly renderChild?: () => JSX.Element },
    ): Promise<MountedVirtualSurfaceWithUi> => {
      const handle = await createSurfaceShell(mountOpts);
      let capturedUi: T3UiContextValue | null = null;

      function CaptureProbe() {
        capturedUi = useT3Ui();
        return mountOpts.renderChild ? mountOpts.renderChild() : null;
      }

      await render(
        () =>
          createComponent(T3UiProvider, {
            managerContext,
            surface: handle.surface,
            get children() {
              return createComponent(CaptureProbe, {});
            },
          }),
        handle.renderer,
      );

      if (!capturedUi) {
        throw new Error(`Failed to capture T3UiContextValue for surface ${handle.surface.id}`);
      }

      return {
        ...handle,
        ui: capturedUi,
      };
    };

    return {
      runtime,
      appState,
      mux,
      surfaceManager,
      managerContext,
      mountSurface: mountVirtualSurface,
      mountWithUi,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
