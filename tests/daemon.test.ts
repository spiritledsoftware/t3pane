import { describe, expect, test } from "bun:test";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Atom, AtomRegistry } from "effect/reactivity";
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
});
