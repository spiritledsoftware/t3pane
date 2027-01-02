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
  let server: net.Server | undefined;
  let clientSock: net.Socket | undefined;
  let serverSock: net.Socket | undefined;
  let tty: VirtualTtyConnection | undefined;

  const closeServer = async (srv: net.Server | undefined): Promise<void> => {
    if (!srv?.listening) return;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  };

  try {
    let resolveServer!: (socket: net.Socket) => void;
    const serverConnected = new Promise<net.Socket>((resolve) => {
      resolveServer = resolve;
    });
    server = net.createServer((socket) => resolveServer(socket));
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(sockPath, () => resolve());
    });

    const connectedClientSock = net.createConnection(sockPath);
    clientSock = connectedClientSock;
    await new Promise<void>((resolve, reject) => {
      connectedClientSock.once("connect", () => resolve());
      connectedClientSock.once("error", reject);
    });
    const acceptedServerSock = await serverConnected;
    serverSock = acceptedServerSock;

    const receivedExecs: ExecExternalPayload[] = [];
    const waiters: Array<{ count: number; resolve: () => void }> = [];
    const decoder = new FrameDecoder();

    connectedClientSock.on("data", (chunk: Buffer) => {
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

    const connectedTty = await createSocketRenderer(acceptedServerSock, {
      surfaceId: options.surfaceId,
      cols: 80,
      rows: 24,
      pid: process.pid,
      env: { TERM: "xterm-256color" },
    });
    tty = connectedTty;

    return {
      tty: connectedTty,
      clientSock: connectedClientSock,
      serverSock: acceptedServerSock,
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
        try {
          await connectedTty.destroy();
        } finally {
          try {
            connectedClientSock.destroy();
          } finally {
            try {
              acceptedServerSock.destroy();
            } finally {
              try {
                await closeServer(server);
              } finally {
                socketAlloc.cleanup();
              }
            }
          }
        }
      },
    };
  } catch (error) {
    try {
      if (tty) await tty.destroy();
    } finally {
      clientSock?.destroy();
      serverSock?.destroy();
      try {
        await closeServer(server);
      } finally {
        socketAlloc.cleanup();
      }
    }
    throw error;
  }
}
