import fs from "node:fs";
import net from "node:net";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  decodeResizePayload,
  encodeJsonFrame,
  type ControlReply,
  type ControlRequest,
  type ExecResultPayload,
  type HelloPayload,
} from "../attach/protocol.ts";
import type { MuxProvider } from "../mux/types.ts";
import type { T3ClientRuntime } from "../runtime/clientRuntime.ts";
import { getSessionRecordPath, writeFileAtomicSecure } from "../runtime/paths.ts";
import type { AppState, SurfaceKind } from "../state/appState.ts";
import { SurfaceManager, type SurfaceMountFn } from "./surfaceManager.ts";
import type { createSocketRenderer } from "./virtualTty.ts";

export interface SessionRecordFile {
  readonly sessionName: string;
  readonly pid: number;
  readonly socketPath: string;
  readonly mux: string;
  readonly startedAt: string;
}

export interface DaemonServerHandle {
  readonly socketPath: string;
  readonly surfaceManager: SurfaceManager;
  readonly close: () => Promise<void>;
}

export async function startDaemonServer(options: {
  readonly sessionName: string;
  readonly socketPath: string;
  readonly runtime: T3ClientRuntime;
  readonly appState: AppState;
  readonly mux: MuxProvider;
  readonly cliEntryPath: string;
  readonly mountFn: SurfaceMountFn;
  readonly createRendererFn?: typeof createSocketRenderer;
  readonly originPaneId?: string | null;
  readonly onShutdownComplete?: () => void;
}): Promise<DaemonServerHandle> {
  const { socketPath, sessionName, runtime, appState, mux } = options;

  try {
    fs.unlinkSync(socketPath);
  } catch {}

  let shuttingDown = false;
  let server: net.Server;

  const closeServer = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    }).catch(() => {});
    try {
      fs.unlinkSync(socketPath);
    } catch {}
    try {
      fs.unlinkSync(getSessionRecordPath(sessionName));
    } catch {}
    appState.dispose();
    await runtime.dispose().catch(() => {});
    options.onShutdownComplete?.();
  };

  const surfaceManager = new SurfaceManager({
    runtime,
    appState,
    mux,
    socketPath,
    cliEntryPath: options.cliEntryPath,
    mountFn: options.mountFn,
    createRendererFn: options.createRendererFn,
    originPaneId: options.originPaneId,
    onQuit: closeServer,
  });

  const handleControl = async (req: ControlRequest): Promise<ControlReply> => {
    switch (req.action) {
      case "ping":
        return { ok: true, data: { pid: process.pid, mux: mux.name, sessionName } };
      case "status":
        return {
          ok: true,
          data: {
            pid: process.pid,
            sessionName,
            socketPath,
            mux: mux.name,
            capabilities: mux.capabilities,
            serverUrl: runtime.discovered?.httpBaseUrl ?? null,
            surfaces: surfaceManager.listSurfaces(),
          },
        };
      case "list-surfaces":
        return { ok: true, data: surfaceManager.listSurfaces() };
      case "open-surface": {
        const opened = await surfaceManager.openSurface(req.kind as SurfaceKind, {
          params: req.params,
          floating: req.floating,
        });
        return { ok: true, data: opened ? { id: opened.id, paneId: opened.paneId } : null };
      }
      case "focus-surface": {
        const ok = await surfaceManager.focusSurface(req.surfaceId);
        return ok ? { ok: true } : { ok: false, error: `Surface not found: ${req.surfaceId}` };
      }
      case "close-surface":
        await surfaceManager.closeSurface(req.surfaceId);
        return { ok: true };
      case "reattach":
        if (typeof req.cwd === "string" && req.cwd.trim().length > 0) {
          appState.requestLaunchCwdFilter(req.cwd);
        }
        await surfaceManager.materializeInitialSplit(req.originPaneId ?? null);
        return { ok: true, data: { surfaces: surfaceManager.listSurfaces() } };
      case "detach":
        await surfaceManager.detachAll();
        return { ok: true };
      case "quit":
        setImmediate(() => {
          void surfaceManager.quitAll();
        });
        return { ok: true };
      default:
        return {
          ok: false,
          error: `Unknown control action: ${String((req as { action?: unknown }).action)}`,
        };
    }
  };

  server = net.createServer((socket) => {
    const decoder = new FrameDecoder();
    let attachedSurfaceId: string | null = null;
    let socketClosed = false;
    let processing = Promise.resolve();

    const detachAttachedSurface = async () => {
      if (attachedSurfaceId) {
        const sid = attachedSurfaceId;
        attachedSurfaceId = null;
        await surfaceManager.handleClientDisconnect(sid, socket);
      }
    };

    const scheduleDisconnect = () => {
      socketClosed = true;
      processing = processing.then(detachAttachedSurface).catch(() => {});
    };

    socket.on("data", (chunk: Buffer) => {
      let frames;
      try {
        frames = decoder.push(chunk);
      } catch {
        socket.destroy();
        return;
      }

      for (const frame of frames) {
        processing = processing
          .then(async () => {
            switch (frame.type) {
              case FrameType.HELLO: {
                if (socketClosed || socket.destroyed || !socket.writable) {
                  return;
                }
                let hello: HelloPayload;
                try {
                  hello = decodeJsonPayload<HelloPayload>(frame.payload);
                } catch {
                  socket.destroy();
                  return;
                }
                if (
                  !hello ||
                  typeof hello !== "object" ||
                  typeof hello.surfaceId !== "string" ||
                  hello.surfaceId.length === 0
                ) {
                  socket.destroy();
                  return;
                }
                attachedSurfaceId = hello.surfaceId;
                const surface = await surfaceManager.attachClient(socket, hello);
                if (!surface && attachedSurfaceId === hello.surfaceId) {
                  attachedSurfaceId = null;
                }
                break;
              }
              case FrameType.INPUT: {
                if (attachedSurfaceId) {
                  const surface = surfaceManager.getSurface(attachedSurfaceId);
                  surface?.tty?.feedInput(frame.payload);
                }
                break;
              }
              case FrameType.RESIZE: {
                if (attachedSurfaceId) {
                  const { cols, rows } = decodeResizePayload(frame.payload);
                  const surface = surfaceManager.getSurface(attachedSurfaceId);
                  surface?.tty?.resize(cols, rows);
                }
                break;
              }
              case FrameType.EXEC_RESULT: {
                let result: ExecResultPayload;
                try {
                  result = decodeJsonPayload<ExecResultPayload>(frame.payload);
                } catch {
                  socket.destroy();
                  return;
                }
                if (!result || typeof result !== "object" || typeof result.id !== "string") {
                  socket.destroy();
                  return;
                }
                if (attachedSurfaceId) {
                  const surface = surfaceManager.getSurface(attachedSurfaceId);
                  surface?.tty?.handleExecResult(result);
                }
                break;
              }
              case FrameType.DETACH: {
                await detachAttachedSurface();
                socket.end();
                break;
              }
              case FrameType.CONTROL: {
                try {
                  const req = decodeJsonPayload<ControlRequest>(frame.payload);
                  if (!req || typeof req !== "object" || typeof req.action !== "string") {
                    throw new Error("Invalid control request payload");
                  }
                  const reply = await handleControl(req);
                  if (!socket.destroyed && socket.writable) {
                    socket.write(encodeJsonFrame(FrameType.CONTROL_REPLY, reply));
                  }
                } catch (err) {
                  if (!socket.destroyed && socket.writable) {
                    socket.write(
                      encodeJsonFrame(FrameType.CONTROL_REPLY, {
                        ok: false,
                        error: String(err),
                      } satisfies ControlReply),
                    );
                  }
                }
                break;
              }
              default:
                break;
            }
          })
          .catch(() => {
            if (!socket.destroyed) {
              socket.destroy();
            }
          });
      }
    });

    socket.on("close", scheduleDisconnect);
    socket.on("error", scheduleDisconnect);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      try {
        fs.chmodSync(socketPath, 0o600);
      } catch {}
      resolve();
    });
  });

  const record: SessionRecordFile = {
    sessionName,
    pid: process.pid,
    socketPath,
    mux: mux.name,
    startedAt: new Date().toISOString(),
  };
  writeFileAtomicSecure(getSessionRecordPath(sessionName), `${JSON.stringify(record, null, 2)}\n`, 0o600);

  return {
    socketPath,
    surfaceManager,
    close: closeServer,
  };
}
