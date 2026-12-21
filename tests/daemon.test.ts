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
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { startLiveDaemonHarness, waitFor } from "./helpers/liveTuiHarness.ts";

describe("daemon Unix-socket server & multi-surface attach", () => {
  test("renders live SidebarSurface and ThreadSurface over concurrent Unix sockets", async () => {
    const h = await startLiveDaemonHarness();

    try {
      const ping = await sendControlCommand(h.socketPath, { action: "ping" });
      expect(ping.ok).toBe(true);

      const sidebar = await h.attachSurface("sidebar", { cols: 34, rows: 30 });
      const thread = await h.attachSurface("main-thread", { cols: 100, rows: 30 });

      await sidebar.waitFor(
        () => sidebar.getScreen().includes("T3 Code") && sidebar.getScreen().includes("PRs"),
        { description: "SidebarSurface structural landmarks (T3 Code, PRs)" },
      );
      await thread.waitFor(
        () =>
          thread.getScreen().includes("Select a thread") &&
          thread.getScreen().includes("INSERT") &&
          thread.getRawOutput().includes("\x1b]2;"),
        { description: "ThreadSurface structural landmarks (title, INSERT mode pill, OSC 2 title)" },
      );

      expect(sidebar.getScreen()).toContain("T3 Code");
      expect(sidebar.getScreen()).toContain("PRs");
      expect(thread.getScreen()).toContain("Select a thread");
      expect(thread.getScreen()).toContain("INSERT");
      expect(thread.getRawOutput()).toContain("\x1b]2;");

      // Resize sidebar independently
      sidebar.resize(40, 32);
      await Bun.sleep(50);

      // List surfaces via control socket
      const listed = await sendControlCommand(h.socketPath, { action: "list-surfaces" });
      expect(listed.ok).toBe(true);
      const surfaces = listed.data as Array<{ id: string; attached: boolean }>;
      expect(surfaces.some((s) => s.id === "sidebar" && s.attached)).toBe(true);
      expect(surfaces.some((s) => s.id === "main-thread" && s.attached)).toBe(true);

      // Detach leaves daemon warm & alive
      const detached = await sendControlCommand(h.socketPath, { action: "detach" });
      expect(detached.ok).toBe(true);
      await Bun.sleep(50);

      const pingAfterDetach = await sendControlCommand(h.socketPath, { action: "ping" });
      expect(pingAfterDetach.ok).toBe(true);

      sidebar.disconnect();
      thread.disconnect();
    } finally {
      await h.cleanup();
    }
  });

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
