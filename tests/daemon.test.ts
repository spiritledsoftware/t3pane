import { describe, expect, test } from "bun:test";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { sendControlCommand } from "../src/attach/client.ts";
import {
  FrameDecoder,
  FrameType,
  encodeJsonFrame,
  encodeResizeFrame,
} from "../src/attach/protocol.ts";
import { startDaemonServer } from "../src/daemon/server.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";

function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[P_^][^\x1b]*\x1b\\/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "");
}

function makeStubRuntime(): T3ClientRuntime {
  return {
    discovered: null,
    hasAuth: false,
    notifyWakeup() {},
    async dispose() {},
  } as unknown as T3ClientRuntime;
}

describe("daemon Unix-socket server & multi-surface attach", () => {
  test("accepts HELLO/RESIZE/OUTPUT frames and handles control commands", async () => {
    const sockPath = path.join(os.tmpdir(), `t3tui-test-${process.pid}-${Date.now()}.sock`);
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
      // 1. Control ping & status
      const ping = await sendControlCommand(sockPath, { action: "ping" });
      expect(ping.ok).toBe(true);

      // 2. Attach two concurrent virtual sockets to two distinct surfaces
      const attachFake = (surfaceId: string) =>
        new Promise<{ socket: net.Socket; output: () => string }>((resolve, reject) => {
          const sock = net.createConnection(sockPath);
          const decoder = new FrameDecoder();
          let out = "";
          sock.on("connect", () => {
            sock.write(
              encodeJsonFrame(FrameType.HELLO, {
                surfaceId,
                cols: 80,
                rows: 24,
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

      const sidebar = await attachFake("sidebar");
      const thread = await attachFake("main-thread");

      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        if (
          stripAnsi(sidebar.output()).includes("sidebar") &&
          stripAnsi(thread.output()).includes("main-thread")
        ) {
          break;
        }
        await Bun.sleep(25);
      }

      expect(stripAnsi(sidebar.output())).toContain("t3tui");
      expect(stripAnsi(sidebar.output())).toContain("sidebar");
      expect(stripAnsi(thread.output())).toContain("main-thread");

      // 3. Resize one client cleanly
      sidebar.socket.write(encodeResizeFrame(40, 30));
      await Bun.sleep(50);

      // 4. List surfaces via control socket
      const listed = await sendControlCommand(sockPath, { action: "list-surfaces" });
      expect(listed.ok).toBe(true);
      const surfaces = listed.data as Array<{ id: string; attached: boolean }>;
      expect(surfaces.some((s) => s.id === "sidebar" && s.attached)).toBe(true);
      expect(surfaces.some((s) => s.id === "main-thread" && s.attached)).toBe(true);

      // 5. Detach leaves daemon alive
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
});
