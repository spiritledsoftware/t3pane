import net from "node:net";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  type ExecExternalPayload,
} from "../../src/attach/protocol.ts";
import { createSocketRenderer, type VirtualTtyConnection } from "../../src/daemon/virtualTty.ts";
import { allocateShortSocketPath } from "./liveTuiHarness.ts";

export interface VirtualTtyLoopback {
  readonly tty: VirtualTtyConnection;
  readonly clientSock: net.Socket;
  readonly serverSock: net.Socket;
  readonly receivedExecs: ExecExternalPayload[];
  readonly waitForExecCount: (count: number, timeoutMs?: number) => Promise<void>;
  readonly cleanup: () => Promise<void>;
}

export async function createVirtualTtyLoopback(options: {
  readonly prefix?: string;
  readonly surfaceId: string;
}): Promise<VirtualTtyLoopback> {
  const socketAlloc = allocateShortSocketPath(options.prefix ?? "t3p-vt-");
  const sockPath = socketAlloc.socketPath;

  let server!: net.Server;
  const serverConnected = new Promise<net.Socket>((resolve) => {
    server = net.createServer((s) => resolve(s));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(sockPath, () => resolve());
  });

  const clientSock = net.createConnection(sockPath);
  await new Promise<void>((resolve, reject) => {
    clientSock.once("connect", () => resolve());
    clientSock.once("error", reject);
  });
  const serverSock = await serverConnected;

  const receivedExecs: ExecExternalPayload[] = [];
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  const decoder = new FrameDecoder();

  clientSock.on("data", (chunk: Buffer) => {
    for (const frame of decoder.push(chunk)) {
      if (frame.type === FrameType.EXEC_EXTERNAL) {
        receivedExecs.push(decodeJsonPayload<ExecExternalPayload>(frame.payload));
        for (let i = waiters.length - 1; i >= 0; i--) {
          const waiter = waiters[i];
          if (waiter && receivedExecs.length >= waiter.count) {
            waiters.splice(i, 1);
            waiter.resolve();
          }
        }
      }
    }
  });

  const tty = await createSocketRenderer(serverSock, {
    surfaceId: options.surfaceId,
    cols: 80,
    rows: 24,
    pid: process.pid,
    env: { TERM: "xterm-256color" },
  });

  return {
    tty,
    clientSock,
    serverSock,
    receivedExecs,
    waitForExecCount(count: number, timeoutMs = 2000) {
      if (receivedExecs.length >= count) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const waiter = {
          count,
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
        };
        const timer = setTimeout(() => {
          const idx = waiters.indexOf(waiter);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(
            new Error(
              `Timed out waiting for ${count} EXEC_EXTERNAL frame(s), got ${receivedExecs.length}`,
            ),
          );
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    async cleanup() {
      await tty.destroy();
      clientSock.destroy();
      serverSock.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      socketAlloc.cleanup();
    },
  };
}
