import { describe, expect, test } from "bun:test";
import type { CliRenderer } from "@opentui/core";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Atom, AtomRegistry } from "effect/reactivity";
import { sendControlCommand } from "../src/attach/client.ts";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  encodeFrame,
  encodeJsonFrame,
  encodeResizeFrame,
  type ControlReply,
} from "../src/attach/protocol.ts";
import { startDaemonServer } from "../src/daemon/server.ts";
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
const CSI_RE = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");
const DCS_RE = new RegExp(`${ESC}[P_^][^${ESC}]*${ESC}\\\\`, "g");
const ESC_SINGLE_RE = new RegExp(`${ESC}[@-Z\\\\-_]`, "g");

function stripAnsi(text: string): string {
  return text
    .replace(OSC_RE, "")
    .replace(CSI_RE, "")
    .replace(DCS_RE, "")
    .replace(ESC_SINGLE_RE, "");
}

function makeStubRuntime(): T3ClientRuntime {
  const registry = AtomRegistry.make();
  const emptyCatalog = Atom.make({ isReady: true, entries: new Map() });
  return {
    discovered: null,
    hasAuth: false,
    registry,
    atoms: {
      catalog: { catalogValueAtom: emptyCatalog },
      allShellSnapshotsAtom: Atom.make(new Map()),
      allServerConfigsAtom: Atom.make(new Map()),
      server: { configValueAtom: () => Atom.make(null) },
      shell: { stateValueAtom: () => Atom.make(null) },
      threadDetails: {
        threadAtom: () => Atom.make(null),
        isolatedTimelineVisibleTurnItemsAtom: () => Atom.make([]),
        pendingRequestsAtom: () => Atom.make(null),
        queueWorkflowAtom: () => Atom.make(null),
        checkpointSummariesAtom: () => Atom.make([]),
      },
    },
    notifyWakeup() {},
    async dispose() {
      await registry.dispose();
    },
  } as unknown as T3ClientRuntime;
}

describe("daemon Unix-socket server & multi-surface attach", () => {
  test("renders live SidebarSurface and ThreadSurface over concurrent Unix sockets", async () => {
    const sockPath = path.join(os.tmpdir(), `t3pane-test-${process.pid}-${Date.now()}.sock`);
    const appState = createAppState();
    const mux = new NoneMuxProvider();

    const daemon = await startDaemonServer({
      sessionName: `test-${process.pid}`,
      socketPath: sockPath,
      runtime: makeStubRuntime(),
      appState,
      mux,
      cliEntryPath: "/unused",
      mountFn: mountSurface,
    });

    try {
      const ping = await sendControlCommand(sockPath, { action: "ping" });
      expect(ping.ok).toBe(true);

      const attachFake = (surfaceId: string, cols: number, rows: number) =>
        new Promise<{ socket: net.Socket; output: () => string }>((resolve, reject) => {
          const sock = net.createConnection(sockPath);
          const decoder = new FrameDecoder();
          let out = "";
          sock.on("connect", () => {
            sock.write(
              encodeJsonFrame(FrameType.HELLO, {
                surfaceId,
                cols,
                rows,
                pid: process.pid,
                env: { TERM: "xterm-256color" },
              }),
            );
            resolve({ socket: sock, output: () => out });
          });
          sock.on("data", (chunk: Buffer) => {
            for (const f of decoder.push(chunk)) {
              if (f.type === FrameType.OUTPUT) {
                out += f.payload.toString("utf8");
              }
            }
          });
          sock.on("error", reject);
        });

      const sidebar = await attachFake("sidebar", 34, 30);
      const thread = await attachFake("main-thread", 100, 30);

      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (
          stripAnsi(sidebar.output()).includes("T3 Code") &&
          stripAnsi(thread.output()).includes("INSERT") &&
          stripAnsi(thread.output()).includes("Space leader")
        ) {
          break;
        }
        await Bun.sleep(25);
      }

      expect(stripAnsi(sidebar.output())).toContain("T3 Code");
      expect(stripAnsi(sidebar.output())).toContain("PRs");
      expect(stripAnsi(thread.output())).toContain("INSERT");
      expect(stripAnsi(thread.output())).toContain("Space leader");
      expect(thread.output()).toContain("\x1b]2;");

      // Resize sidebar independently
      sidebar.socket.write(encodeResizeFrame(40, 32));
      await Bun.sleep(50);

      // List surfaces via control socket
      const listed = await sendControlCommand(sockPath, { action: "list-surfaces" });
      expect(listed.ok).toBe(true);
      const surfaces = listed.data as Array<{ id: string; attached: boolean }>;
      expect(surfaces.some((s) => s.id === "sidebar" && s.attached)).toBe(true);
      expect(surfaces.some((s) => s.id === "main-thread" && s.attached)).toBe(true);

      // Detach leaves daemon warm & alive
      const detached = await sendControlCommand(sockPath, { action: "detach" });
      expect(detached.ok).toBe(true);
      await Bun.sleep(50);

      const pingAfterDetach = await sendControlCommand(sockPath, { action: "ping" });
      expect(pingAfterDetach.ok).toBe(true);

      sidebar.socket.destroy();
      thread.socket.destroy();
    } finally {
      await daemon.close();
    }
  });

  test("returns structured error for malformed CONTROL JSON and keeps socket usable for subsequent frames", async () => {
    const sockPath = path.join(os.tmpdir(), `t3pane-test-ctrl-${process.pid}-${Date.now()}.sock`);
    const daemon = await startDaemonServer({
      sessionName: `test-ctrl-${process.pid}`,
      socketPath: sockPath,
      runtime: makeStubRuntime(),
      appState: createAppState(),
      mux: new NoneMuxProvider(),
      cliEntryPath: "/unused",
      mountFn: async () => {},
    });

    try {
      const replies = await new Promise<ControlReply[]>((resolve, reject) => {
        const sock = net.createConnection(sockPath);
        const decoder = new FrameDecoder();
        const collected: ControlReply[] = [];
        const timer = setTimeout(() => {
          sock.destroy();
          reject(new Error(`Timed out waiting for control replies (got ${collected.length})`));
        }, 2000);

        sock.on("connect", () => {
          sock.write(encodeFrame(FrameType.CONTROL, "{malformed-json"));
          sock.write(encodeJsonFrame(FrameType.CONTROL, { action: "ping" }));
        });
        sock.on("data", (chunk: Buffer) => {
          for (const frame of decoder.push(chunk)) {
            if (frame.type === FrameType.CONTROL_REPLY) {
              collected.push(decodeJsonPayload<ControlReply>(frame.payload));
              if (collected.length === 2) {
                clearTimeout(timer);
                sock.destroy();
                resolve(collected);
              }
            }
          }
        });
        sock.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(replies).toHaveLength(2);
      expect(replies[0]?.ok).toBe(false);
      expect(typeof replies[0]?.error).toBe("string");
      expect((replies[0]?.error ?? "").length).toBeGreaterThan(0);
      expect(replies[1]?.ok).toBe(true);
    } finally {
      await daemon.close();
    }
  });

  test("handles malformed HELLO and EXEC_RESULT JSON without crashing or poisoning frame processing", async () => {
    const sockPath = path.join(os.tmpdir(), `t3pane-test-malformed-${process.pid}-${Date.now()}.sock`);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    const daemon = await startDaemonServer({
      sessionName: `test-malformed-${process.pid}`,
      socketPath: sockPath,
      runtime: makeStubRuntime(),
      appState: createAppState(),
      mux: new NoneMuxProvider(),
      cliEntryPath: "/unused",
      mountFn: async () => {},
    });

    try {
      // 1. Malformed HELLO closes the offending connection cleanly without crashing daemon
      await new Promise<void>((resolve, reject) => {
        const sock = net.createConnection(sockPath);
        const timer = setTimeout(() => {
          sock.destroy();
          reject(new Error("Timed out waiting for malformed HELLO socket to close"));
        }, 2000);
        sock.on("connect", () => {
          sock.write(encodeFrame(FrameType.HELLO, "{not-valid-json"));
        });
        sock.on("close", () => {
          clearTimeout(timer);
          resolve();
        });
        sock.on("error", () => {});
      });

      const pingAfterHello = await sendControlCommand(sockPath, { action: "ping" });
      expect(pingAfterHello.ok).toBe(true);

      // 2. Malformed EXEC_RESULT tears down the offending connection cleanly and leaves daemon healthy
      await new Promise<void>((resolve, reject) => {
        const sock = net.createConnection(sockPath);
        const timer = setTimeout(() => {
          sock.destroy();
          reject(new Error("Timed out waiting for malformed EXEC_RESULT socket to close"));
        }, 2000);
        sock.resume();
        sock.on("connect", () => {
          sock.write(
            encodeJsonFrame(FrameType.HELLO, {
              surfaceId: "sidebar",
              cols: 80,
              rows: 24,
              pid: process.pid,
              env: { TERM: "xterm-256color" },
            }),
          );
          sock.write(encodeFrame(FrameType.EXEC_RESULT, "{bad-exec-json"));
        });
        sock.on("close", () => {
          clearTimeout(timer);
          resolve();
        });
        sock.on("error", () => {});
      });

      const detachDeadline = Date.now() + 1000;
      while (Date.now() < detachDeadline && daemon.surfaceManager.getSurface("sidebar")?.socket !== null) {
        await Bun.sleep(20);
      }
      expect(daemon.surfaceManager.getSurface("sidebar")?.socket).toBeNull();

      const pingAfterExec = await sendControlCommand(sockPath, { action: "ping" });
      expect(pingAfterExec.ok).toBe(true);
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await daemon.close();
    }
  });

  test("destroys renderer and cleans up surface when client disconnects mid-attach", async () => {
    const sockPath = path.join(os.tmpdir(), `t3pane-test-early-drop-${process.pid}-${Date.now()}.sock`);
    const mountedRenderers: CliRenderer[] = [];
    let notifyMountStarted!: () => void;
    const mountStarted = new Promise<void>((resolve) => {
      notifyMountStarted = resolve;
    });
    let releaseMount!: () => void;
    const mountGate = new Promise<void>((resolve) => {
      releaseMount = resolve;
    });

    const daemon = await startDaemonServer({
      sessionName: `test-early-drop-${process.pid}`,
      socketPath: sockPath,
      runtime: makeStubRuntime(),
      appState: createAppState(),
      mux: new NoneMuxProvider(),
      cliEntryPath: "/unused",
      mountFn: async (renderer) => {
        mountedRenderers.push(renderer);
        notifyMountStarted();
        await mountGate;
      },
    });

    try {
      // Case 1: Disconnect while attachClient is awaiting mountFn
      const sock = net.createConnection(sockPath);
      await new Promise<void>((resolve, reject) => {
        sock.once("connect", resolve);
        sock.once("error", reject);
      });
      sock.write(
        encodeJsonFrame(FrameType.HELLO, {
          surfaceId: "diff",
          cols: 80,
          rows: 24,
          pid: process.pid,
          env: { TERM: "xterm-256color" },
        }),
      );

      await mountStarted;

      const closed = new Promise<void>((resolve) => {
        sock.once("close", () => resolve());
      });
      sock.destroy();
      await closed;

      // Allow daemon close handler to fire before mountFn finishes
      await Bun.sleep(30);
      releaseMount();

      const deadline = Date.now() + 1000;
      while (Date.now() < deadline) {
        if (mountedRenderers[0]?.isDestroyed && !daemon.surfaceManager.getSurface("diff")) {
          break;
        }
        await Bun.sleep(20);
      }

      expect(mountedRenderers).toHaveLength(1);
      expect(mountedRenderers[0]?.isDestroyed).toBe(true);
      expect(daemon.surfaceManager.getSurface("diff")).toBeUndefined();
      expect(daemon.surfaceManager.listSurfaces().every((s) => !s.attached)).toBe(true);

      // Case 2: attachClient called with an already-destroyed socket aborts without creating a renderer
      const deadSock = new net.Socket();
      deadSock.destroy();
      const attached = await daemon.surfaceManager.attachClient(deadSock, {
        surfaceId: "files",
        cols: 80,
        rows: 24,
        pid: process.pid,
        env: { TERM: "xterm-256color" },
      });
      expect(attached).toBeNull();
      expect(mountedRenderers).toHaveLength(1);
      expect(daemon.surfaceManager.getSurface("files")).toBeUndefined();
    } finally {
      releaseMount();
      await daemon.close();
    }
  });

  test("destroys newly created tty and skips mountFn when client disconnects during createSocketRenderer", async () => {
    const sockPath = path.join(os.tmpdir(), `t3pane-test-init-drop-${process.pid}-${Date.now()}.sock`);
    let mountCalls = 0;
    let destroyCalls = 0;
    const createdRenderers: CliRenderer[] = [];
    let notifyRendererCreating!: () => void;
    const rendererCreating = new Promise<void>((resolve) => {
      notifyRendererCreating = resolve;
    });
    let releaseRenderer!: () => void;
    const rendererGate = new Promise<void>((resolve) => {
      releaseRenderer = resolve;
    });

    const daemon = await startDaemonServer({
      sessionName: `test-init-drop-${process.pid}`,
      socketPath: sockPath,
      runtime: makeStubRuntime(),
      appState: createAppState(),
      mux: new NoneMuxProvider(),
      cliEntryPath: "/unused",
      createRendererFn: async (socket, hello) => {
        const tty = await createSocketRenderer(socket, hello);
        createdRenderers.push(tty.renderer);
        notifyRendererCreating();
        await rendererGate;
        return {
          ...tty,
          async destroy() {
            destroyCalls += 1;
            await tty.destroy();
          },
        };
      },
      mountFn: async () => {
        mountCalls += 1;
      },
    });

    try {
      const sock = net.createConnection(sockPath);
      await new Promise<void>((resolve, reject) => {
        sock.once("connect", resolve);
        sock.once("error", reject);
      });
      sock.write(
        encodeJsonFrame(FrameType.HELLO, {
          surfaceId: "files",
          cols: 80,
          rows: 24,
          pid: process.pid,
          env: { TERM: "xterm-256color" },
        }),
      );

      await rendererCreating;

      const closed = new Promise<void>((resolve) => {
        sock.once("close", () => resolve());
      });
      sock.destroy();
      await closed;

      // Allow daemon close handler to run while createRendererFn is still awaiting
      await Bun.sleep(30);
      releaseRenderer();

      const deadline = Date.now() + 1000;
      while (Date.now() < deadline) {
        if (destroyCalls > 0 && !daemon.surfaceManager.getSurface("files")) {
          break;
        }
        await Bun.sleep(20);
      }

      expect(destroyCalls).toBe(1);
      expect(createdRenderers).toHaveLength(1);
      expect(createdRenderers[0]?.isDestroyed).toBe(true);
      expect(mountCalls).toBe(0);
      expect(daemon.surfaceManager.getSurface("files")).toBeUndefined();
      expect(daemon.surfaceManager.listSurfaces().every((s) => !s.attached)).toBe(true);
    } finally {
      releaseRenderer();
      await daemon.close();
    }
  });
});
