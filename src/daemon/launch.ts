import { createCliRenderer } from "@opentui/core";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runAttach, sendControlCommand } from "../attach/client.ts";
import { resolveMuxProvider } from "../mux/detect.ts";
import type { MuxProviderName } from "../mux/types.ts";
import { createT3ClientRuntime } from "../runtime/clientRuntime.ts";
import { isProcessAlive } from "../runtime/discovery.ts";
import { buildOscProgramStatusClear } from "../runtime/osc.ts";
import { buildSelfArgv, getDefaultSocketPath, getSessionRecordPath } from "../runtime/paths.ts";
import { ensureTuiSettingsFile } from "../runtime/tuiSettings.ts";
import { createAppState } from "../state/appState.ts";
import { mountSurface } from "../ui/mountSurface.tsx";
import { startDaemonServer, type SessionRecordFile } from "./server.ts";
import { createDirectTtyConnection, type VirtualTtyConnection } from "./virtualTty.ts";

export interface LaunchOptions {
  readonly sessionName: string;
  readonly single: boolean;
  readonly mux: MuxProviderName | "auto";
  readonly url?: string;
  readonly token?: string;
  readonly pairingToken?: string;
  readonly daemonMode: boolean;
  readonly socketPath?: string;
  readonly originPaneId?: string;
  readonly cwd?: string;
}

const CLI_ENTRY_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../cli.ts");

function readLiveSession(sessionName: string): SessionRecordFile | null {
  const recordPath = getSessionRecordPath(sessionName);
  if (!fs.existsSync(recordPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(recordPath, "utf8")) as SessionRecordFile;
    if (!parsed.pid || !parsed.socketPath) return null;
    if (!isProcessAlive(parsed.pid)) return null;
    if (!fs.existsSync(parsed.socketPath)) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function waitForDaemonReady(socketPath: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(socketPath)) {
      try {
        const res = await sendControlCommand(socketPath, { action: "ping" }, 1000);
        if (res.ok) return;
      } catch {}
    }
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for t3pane daemon at ${socketPath}`);
}

/**
 * Runs inside the background daemon process (`t3pane __daemon ...`).
 */
export async function runDaemonProcess(options: LaunchOptions): Promise<void> {
  const socketPath = options.socketPath ?? getDefaultSocketPath(options.sessionName);
  const mux = await resolveMuxProvider({
    single: options.single,
    preferred: options.mux,
  });
  const originPaneId = options.originPaneId ?? (await mux.findCurrentPane());

  const runtime = await createT3ClientRuntime({
    url: options.url,
    token: options.token,
    pairingToken: options.pairingToken,
  });
  ensureTuiSettingsFile();
  const appState = createAppState({ launchCwd: options.cwd ?? process.cwd() });

  const handle = await startDaemonServer({
    sessionName: options.sessionName,
    socketPath,
    runtime,
    appState,
    mux,
    cliEntryPath: CLI_ENTRY_PATH,
    mountFn: mountSurface,
    originPaneId,
    onShutdownComplete: () => {
      process.exit(0);
    },
  });

  if (mux.capabilities.nativeSplits) {
    await handle.surfaceManager.materializeInitialSplit(originPaneId);
  }

  const onSignal = () => {
    void handle.surfaceManager.quitAll();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);

  // Keep event loop alive while socket server listens
  await new Promise<void>(() => {});
}

/**
 * Direct single-pane interactive runner (`--single` or plain terminal without multiplexer).
 * Renders directly onto `process.stdin`/`process.stdout` with zero socket overhead,
 * while also exposing the control socket so `t3pane status` / `t3pane open` / `t3pane quit` work.
 */
async function runDirectSinglePane(options: LaunchOptions): Promise<number> {
  const socketPath = options.socketPath ?? getDefaultSocketPath(options.sessionName);
  const mux = await resolveMuxProvider({ single: true });
  const runtime = await createT3ClientRuntime({
    url: options.url,
    token: options.token,
    pairingToken: options.pairingToken,
  });
  ensureTuiSettingsFile();
  const appState = createAppState({ launchCwd: options.cwd ?? process.cwd() });

  let resolveExit: ((code: number) => void) | null = null;
  const exitPromise = new Promise<number>((res) => {
    resolveExit = res;
  });

  const daemon = await startDaemonServer({
    sessionName: options.sessionName,
    socketPath,
    runtime,
    appState,
    mux,
    cliEntryPath: CLI_ENTRY_PATH,
    mountFn: mountSurface,
    onShutdownComplete: () => {
      resolveExit?.(0);
    },
  });

  const surface = daemon.surfaceManager.registerSurface({
    id: "main",
    kind: "single-shell",
    primary: true,
    title: "T3 Code",
  });

  let directTty: VirtualTtyConnection | null = null;
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    exitSignals: ["SIGTERM", "SIGHUP"],
    consoleMode: "disabled",
    externalOutputMode: "passthrough",
    openConsoleOnError: false,
    useMouse: true,
    enableMouseMovement: false,
    synchronizedOutput: "auto",
    useKittyKeyboard: {
      disambiguate: true,
      alternateKeys: true,
    },
    onDestroy: () => {
      void directTty?.destroy();
      void daemon.close();
    },
  });

  directTty = createDirectTtyConnection(renderer, {
    // Signal/abnormal teardown bypasses SurfaceManager.destroySurfaceTty (which clears surface.tty
    // before calling destroy()), so emit state=clear here only if SurfaceManager has not done so.
    onBeforeDestroy: () => {
      if (surface.tty === directTty) {
        directTty?.writeRaw(buildOscProgramStatusClear());
      }
    },
  });
  surface.tty = directTty;

  await mountSurface(renderer, surface, {
    runtime,
    appState,
    mux,
    surfaceManager: daemon.surfaceManager,
  });

  const code = await exitPromise;
  await directTty.destroy().catch(() => {});
  return code;
}

export async function tryReattachExistingDaemon(options: {
  readonly socketPath: string;
  readonly originPaneId?: string | null;
  readonly cwd: string;
  readonly sendControl?: typeof sendControlCommand;
  readonly attach?: typeof runAttach;
}): Promise<number | null> {
  const sendControl = options.sendControl ?? sendControlCommand;
  const attach = options.attach ?? runAttach;

  let pingOk = false;
  try {
    const ping = await sendControl(options.socketPath, { action: "ping" }, 1000);
    pingOk = ping.ok;
  } catch {
    return null;
  }
  if (!pingOk) return null;

  // Ping succeeded: a live daemon owns this socket. Propagate any reattach/attach
  // failure instead of spawning a second daemon that would unlink the live socket.
  const reattach = await sendControl(
    options.socketPath,
    {
      action: "reattach",
      originPaneId: options.originPaneId ?? undefined,
      cwd: options.cwd,
    },
    5000,
  );
  if (!reattach.ok) {
    throw new Error(
      `Failed to reattach to running t3pane daemon: ${reattach.error ?? "reattach failed"}`,
    );
  }
  return attach({ socketPath: options.socketPath, surfaceId: "main-thread" });
}

/**
 * Primary user entry point for `t3pane`.
 * - In `--single` or plain terminal: runs direct single-pane mode.
 * - Inside Rex / Tern / herdr / herdr-app / tmux / zellij:
 *   1. Reattaches immediately if a warm daemon already exists for this session.
 *   2. Otherwise spawns a background daemon, which materializes `[Sidebar | Active Thread]`
 *      natively, and attaches this terminal directly to `main-thread`!
 */
export async function launchT3Pane(options: LaunchOptions): Promise<number> {
  if (options.daemonMode) {
    await runDaemonProcess(options);
    return 0;
  }

  const mux = await resolveMuxProvider({
    single: options.single,
    preferred: options.mux,
  });

  if (!mux.capabilities.nativeSplits) {
    return runDirectSinglePane(options);
  }

  const originPaneId = await mux.findCurrentPane();
  const socketPath = options.socketPath ?? getDefaultSocketPath(options.sessionName);
  const existing = readLiveSession(options.sessionName);

  if (existing) {
    const reattachCode = await tryReattachExistingDaemon({
      socketPath: existing.socketPath,
      originPaneId,
      cwd: options.cwd ?? process.cwd(),
    });
    if (reattachCode !== null) {
      return reattachCode;
    }
  }

  // Spawn background daemon detached so `Detach` keeps `@t3tools/client-runtime` warm in RAM
  const launchCwd = options.cwd ?? process.cwd();
  const subArgs: string[] = [
    "__daemon",
    "--session",
    options.sessionName,
    "--socket",
    socketPath,
    "--mux",
    mux.name,
    "--cwd",
    launchCwd,
  ];
  if (originPaneId) subArgs.push("--origin-pane", originPaneId);
  if (options.url) subArgs.push("--url", options.url);
  if (options.token) subArgs.push("--token", options.token);
  if (options.pairingToken) subArgs.push("--pair", options.pairingToken);
  const daemonArgs = buildSelfArgv(CLI_ENTRY_PATH, subArgs);

  const daemonProc = Bun.spawn(daemonArgs, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
  });
  daemonProc.unref();

  await waitForDaemonReady(socketPath);
  return runAttach({ socketPath, surfaceId: "main-thread" });
}
