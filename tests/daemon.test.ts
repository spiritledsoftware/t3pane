import { describe, expect, test } from "bun:test";
import type { CliRenderer } from "@opentui/core";
import net from "node:net";
import { sendControlCommand } from "../src/attach/client.ts";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  encodeFrame,
  encodeJsonFrame,
  type ControlReply,
} from "../src/attach/protocol.ts";
import { tryReattachExistingDaemon } from "../src/daemon/launch.ts";
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { startLiveDaemonHarness, waitFor } from "./helpers/liveTuiHarness.ts";

describe("daemon Unix-socket server & multi-surface attach", () => {
  test("returns structured error for malformed CONTROL JSON and keeps socket usable for subsequent frames", async () => {
    const h = await startLiveDaemonHarness({ mountFn: async () => {} });

    try {
      const replies = await new Promise<ControlReply[]>((resolve, reject) => {
        const sock = net.createConnection(h.socketPath);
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
      await h.cleanup();
    }
  });

  test("handles malformed HELLO and EXEC_RESULT JSON without crashing or poisoning frame processing", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };

    const h = await startLiveDaemonHarness({ mountFn: async () => {} });

    try {
      process.on("unhandledRejection", onUnhandled);
      // 1. Malformed HELLO closes the offending connection cleanly without crashing daemon
      await new Promise<void>((resolve, reject) => {
        const sock = net.createConnection(h.socketPath);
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

      const pingAfterHello = await sendControlCommand(h.socketPath, { action: "ping" });
      expect(pingAfterHello.ok).toBe(true);

      // 2. Malformed EXEC_RESULT tears down the offending connection cleanly and leaves daemon healthy
      await new Promise<void>((resolve, reject) => {
        const sock = net.createConnection(h.socketPath);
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

      await waitFor(() => h.daemon.surfaceManager.getSurface("sidebar")?.socket === null, {
        timeoutMs: 1000,
        description: "sidebar surface socket to clear after malformed EXEC_RESULT",
      });
      expect(h.daemon.surfaceManager.getSurface("sidebar")?.socket).toBeNull();

      const pingAfterExec = await sendControlCommand(h.socketPath, { action: "ping" });
      expect(pingAfterExec.ok).toBe(true);
      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await h.cleanup();
    }
  });

  test("destroys renderer and cleans up surface when client disconnects mid-attach", async () => {
    const mountedRenderers: CliRenderer[] = [];
    let notifyMountStarted!: () => void;
    const mountStarted = new Promise<void>((resolve) => {
      notifyMountStarted = resolve;
    });
    let releaseMount!: () => void;
    const mountGate = new Promise<void>((resolve) => {
      releaseMount = resolve;
    });

    const h = await startLiveDaemonHarness({
      mountFn: async (renderer) => {
        mountedRenderers.push(renderer);
        notifyMountStarted();
        await mountGate;
      },
    });

    try {
      // Case 1: Disconnect while attachClient is awaiting mountFn
      const sock = net.createConnection(h.socketPath);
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

      await waitFor(
        () =>
          Boolean(mountedRenderers[0]?.isDestroyed) &&
          !h.daemon.surfaceManager.getSurface("diff"),
        { timeoutMs: 1000, description: "diff surface renderer to destroy on mid-attach drop" },
      );

      expect(mountedRenderers).toHaveLength(1);
      expect(mountedRenderers[0]?.isDestroyed).toBe(true);
      expect(h.daemon.surfaceManager.getSurface("diff")).toBeUndefined();
      expect(h.daemon.surfaceManager.listSurfaces().every((s) => !s.attached)).toBe(true);

      // Case 2: attachClient called with an already-destroyed socket aborts without creating a renderer
      const deadSock = new net.Socket();
      deadSock.destroy();
      const attached = await h.daemon.surfaceManager.attachClient(deadSock, {
        surfaceId: "files",
        cols: 80,
        rows: 24,
        pid: process.pid,
        env: { TERM: "xterm-256color" },
      });
      expect(attached).toBeNull();
      expect(mountedRenderers).toHaveLength(1);
      expect(h.daemon.surfaceManager.getSurface("files")).toBeUndefined();
    } finally {
      releaseMount();
      await h.cleanup();
    }
  });

  test("destroys newly created tty and skips mountFn when client disconnects during createSocketRenderer", async () => {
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

    const h = await startLiveDaemonHarness({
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
      const sock = net.createConnection(h.socketPath);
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

      await waitFor(
        () => destroyCalls > 0 && !h.daemon.surfaceManager.getSurface("files"),
        { timeoutMs: 1000, description: "files tty to destroy on init drop" },
      );

      expect(destroyCalls).toBe(1);
      expect(createdRenderers).toHaveLength(1);
      expect(createdRenderers[0]?.isDestroyed).toBe(true);
      expect(mountCalls).toBe(0);
      expect(h.daemon.surfaceManager.getSurface("files")).toBeUndefined();
      expect(h.daemon.surfaceManager.listSurfaces().every((s) => !s.attached)).toBe(true);
    } finally {
      releaseRenderer();
      await h.cleanup();
    }
  });
});

describe("tryReattachExistingDaemon error separation", () => {
  test("returns null when ping fails or reports not ok so caller may spawn a new daemon", async () => {
    let attachCalled = false;
    const onPingThrow = await tryReattachExistingDaemon({
      socketPath: "/tmp/dead.sock",
      cwd: "/tmp",
      sendControl: async () => {
        throw new Error("ECONNREFUSED");
      },
      attach: async () => {
        attachCalled = true;
        return 0;
      },
    });
    expect(onPingThrow).toBeNull();
    expect(attachCalled).toBe(false);

    const onPingFalse = await tryReattachExistingDaemon({
      socketPath: "/tmp/unhealthy.sock",
      cwd: "/tmp",
      sendControl: async () => ({ ok: false, error: "not ready" }),
      attach: async () => {
        attachCalled = true;
        return 0;
      },
    });
    expect(onPingFalse).toBeNull();
    expect(attachCalled).toBe(false);
  });

  test("propagates reattach errors after successful ping instead of falling through to spawn a duplicate daemon", async () => {
    let attachCalled = false;
    await expect(
      tryReattachExistingDaemon({
        socketPath: "/tmp/live.sock",
        originPaneId: "pane-1",
        cwd: "/repo",
        sendControl: async (_sock, req) => {
          if (req.action === "ping") return { ok: true };
          throw new Error("reattach timeout");
        },
        attach: async () => {
          attachCalled = true;
          return 0;
        },
      }),
    ).rejects.toThrow("reattach timeout");
    expect(attachCalled).toBe(false);

    await expect(
      tryReattachExistingDaemon({
        socketPath: "/tmp/live.sock",
        cwd: "/repo",
        sendControl: async (_sock, req) => {
          if (req.action === "ping") return { ok: true };
          return { ok: false, error: "mux busy" };
        },
        attach: async () => {
          attachCalled = true;
          return 0;
        },
      }),
    ).rejects.toThrow("mux busy");
    expect(attachCalled).toBe(false);
  });

  test("attaches and returns exit code when both ping and reattach succeed", async () => {
    const actions: string[] = [];
    const code = await tryReattachExistingDaemon({
      socketPath: "/tmp/live.sock",
      originPaneId: "pane-1",
      cwd: "/repo",
      sendControl: async (_sock, req) => {
        actions.push(req.action);
        return { ok: true };
      },
      attach: async (opts) => {
        expect(opts).toEqual({ socketPath: "/tmp/live.sock", surfaceId: "main-thread" });
        return 42;
      },
    });
    expect(actions).toEqual(["ping", "reattach"]);
    expect(code).toBe(42);
  });
});
