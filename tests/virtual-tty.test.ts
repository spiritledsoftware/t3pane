import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  type ExecExternalPayload,
} from "../src/attach/protocol.ts";
import { createSocketRenderer, type VirtualTtyConnection } from "../src/daemon/virtualTty.ts";

interface SocketHarness {
  readonly tty: VirtualTtyConnection;
  readonly clientSock: net.Socket;
  readonly serverSock: net.Socket;
  readonly receivedExecs: ExecExternalPayload[];
  readonly waitForExecCount: (count: number, timeoutMs?: number) => Promise<void>;
  readonly cleanup: () => Promise<void>;
}

async function createHarness(): Promise<SocketHarness> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-vtty-test-"));
  const sockPath = path.join(tmpDir, "vtty.sock");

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
    surfaceId: "vtty-unit-test",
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
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for ${count} EXEC_EXTERNAL frame(s), got ${receivedExecs.length}`));
        }, timeoutMs);
        waiters.push({
          count,
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
        });
      });
    },
    async cleanup() {
      await tty.destroy();
      try {
        clientSock.destroy();
      } catch {}
      try {
        serverSock.destroy();
      } catch {}
      await new Promise<void>((resolve) => server.close(() => resolve()));
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    },
  };
}

describe("VirtualTtyConnection.runExternalCommand", () => {
  test("serializes overlapping external commands without concurrent suspend or premature resume", async () => {
    const h = await createHarness();
    try {
      let suspendInFlight = 0;
      let maxConcurrentSuspends = 0;
      let suspendCount = 0;
      let resumeCount = 0;
      let completedExecs = 0;
      let resumedWhileExecPending = false;

      const origSuspend = h.tty.renderer.suspend.bind(h.tty.renderer);
      const origResume = h.tty.renderer.resume.bind(h.tty.renderer);

      h.tty.renderer.suspend = async () => {
        suspendInFlight++;
        maxConcurrentSuspends = Math.max(maxConcurrentSuspends, suspendInFlight);
        suspendCount++;
        try {
          await origSuspend();
        } finally {
          suspendInFlight--;
        }
      };

      h.tty.renderer.resume = async () => {
        if (h.receivedExecs.length > completedExecs) {
          resumedWhileExecPending = true;
        }
        resumeCount++;
        await origResume();
      };

      const p1 = h.tty.runExternalCommand(["/usr/bin/true", "first"], "/tmp");
      const p2 = h.tty.runExternalCommand(["/usr/bin/true", "second"], "/tmp");

      await h.waitForExecCount(1);
      // Give the event loop a tick to verify the second command has not written yet
      await new Promise((r) => setTimeout(r, 30));

      expect(h.receivedExecs.length).toBe(1);
      expect(suspendCount).toBe(1);
      expect(maxConcurrentSuspends).toBe(1);

      const firstExec = h.receivedExecs[0]!;
      completedExecs++;
      h.tty.handleExecResult({ id: firstExec.id, exitCode: 0 });

      const r1 = await p1;
      expect(r1).toEqual({ id: firstExec.id, exitCode: 0 });

      await h.waitForExecCount(2);
      const secondExec = h.receivedExecs[1]!;
      expect(secondExec.argv).toEqual(["/usr/bin/true", "second"]);
      expect(suspendCount).toBe(2);
      expect(resumeCount).toBe(1);

      completedExecs++;
      h.tty.handleExecResult({ id: secondExec.id, exitCode: 42 });

      const r2 = await p2;
      expect(r2).toEqual({ id: secondExec.id, exitCode: 42 });
      expect(maxConcurrentSuspends).toBe(1);
      expect(resumedWhileExecPending).toBe(false);
      expect(resumeCount).toBe(2);
    } finally {
      await h.cleanup();
    }
  });

  test("returns error cleanly when Surface is destroyed before runExternalCommand", async () => {
    const h = await createHarness();
    try {
      let suspendCalled = false;
      let resumeCalled = false;
      h.tty.renderer.suspend = async () => {
        suspendCalled = true;
      };
      h.tty.renderer.resume = async () => {
        resumeCalled = true;
      };

      await h.tty.destroy();
      const res = await h.tty.runExternalCommand(["/usr/bin/true"]);

      expect(res.exitCode).toBe(1);
      expect(res.error).toBeTruthy();
      expect(suspendCalled).toBe(false);
      expect(resumeCalled).toBe(false);
      expect(h.receivedExecs.length).toBe(0);
    } finally {
      await h.cleanup();
    }
  });

  test("settles cleanly without writing frame or resuming when destroy interrupts suspend with rejection", async () => {
    const h = await createHarness();
    try {
      let resumeCalled = false;
      let rejectSuspend!: (err: Error) => void;
      let suspendStarted!: () => void;
      const suspendStartedPromise = new Promise<void>((r) => {
        suspendStarted = r;
      });

      h.tty.renderer.suspend = () => {
        suspendStarted();
        return new Promise<void>((_resolve, reject) => {
          rejectSuspend = reject;
        });
      };
      h.tty.renderer.resume = async () => {
        resumeCalled = true;
      };

      const execPromise = h.tty.runExternalCommand(["/usr/bin/true"]);
      await suspendStartedPromise;

      const destroyPromise = h.tty.destroy();
      rejectSuspend(new Error("NativeSession terminal transition interrupted by close"));
      await destroyPromise;

      const res = await execPromise;
      await new Promise((r) => setTimeout(r, 20));

      expect(res.exitCode).toBe(1);
      expect(res.error).toBe("Surface destroyed");
      expect(h.receivedExecs.length).toBe(0);
      expect(resumeCalled).toBe(false);
    } finally {
      await h.cleanup();
    }
  });

  test("does not write frame or resume when destroy happens during suspend and suspend resolves", async () => {
    const h = await createHarness();
    try {
      let resumeCalled = false;
      let resolveSuspend!: () => void;
      let suspendStarted!: () => void;
      const suspendStartedPromise = new Promise<void>((r) => {
        suspendStarted = r;
      });

      h.tty.renderer.suspend = () => {
        suspendStarted();
        return new Promise<void>((resolve) => {
          resolveSuspend = resolve;
        });
      };
      h.tty.renderer.resume = async () => {
        resumeCalled = true;
      };

      const execPromise = h.tty.runExternalCommand(["/usr/bin/true"]);
      await suspendStartedPromise;

      const destroyPromise = h.tty.destroy();
      resolveSuspend();
      await destroyPromise;

      const res = await execPromise;
      await new Promise((r) => setTimeout(r, 20));

      expect(res.exitCode).toBe(1);
      expect(res.error).toBe("Surface destroyed");
      expect(h.receivedExecs.length).toBe(0);
      expect(resumeCalled).toBe(false);
    } finally {
      await h.cleanup();
    }
  });

  test("settles both active and queued external commands when Surface is destroyed", async () => {
    const h = await createHarness();
    try {
      let suspendCount = 0;
      let resumeCount = 0;
      const origSuspend = h.tty.renderer.suspend.bind(h.tty.renderer);
      const origResume = h.tty.renderer.resume.bind(h.tty.renderer);

      h.tty.renderer.suspend = async () => {
        suspendCount++;
        await origSuspend();
      };
      h.tty.renderer.resume = async () => {
        resumeCount++;
        await origResume();
      };

      const p1 = h.tty.runExternalCommand(["/usr/bin/true", "first"]);
      const p2 = h.tty.runExternalCommand(["/usr/bin/true", "second"]);

      await h.waitForExecCount(1);
      await h.tty.destroy();

      const [r1, r2] = await Promise.all([p1, p2]);

      expect(r1.exitCode).toBe(1);
      expect(r1.error).toBe("Surface destroyed");
      expect(r2.exitCode).toBe(1);
      expect(r2.error).toBe("Surface destroyed");
      expect(suspendCount).toBe(1);
      expect(resumeCount).toBe(0);
      expect(h.receivedExecs.length).toBe(1);
    } finally {
      await h.cleanup();
    }
  });

  test("settles cleanly when destroy interrupts renderer.resume with rejection", async () => {
    const h = await createHarness();
    try {
      let rejectResume!: (err: Error) => void;
      let resumeStarted!: () => void;
      const resumeStartedPromise = new Promise<void>((r) => {
        resumeStarted = r;
      });

      h.tty.renderer.resume = () => {
        resumeStarted();
        return new Promise<void>((_resolve, reject) => {
          rejectResume = reject;
        });
      };

      const execPromise = h.tty.runExternalCommand(["/usr/bin/true"]);
      await h.waitForExecCount(1);
      const req = h.receivedExecs[0]!;
      h.tty.handleExecResult({ id: req.id, exitCode: 0 });

      await resumeStartedPromise;
      const destroyPromise = h.tty.destroy();
      rejectResume(new Error("NativeSession terminal transition interrupted by close"));
      await destroyPromise;

      const res = await execPromise;
      expect(res.exitCode).toBe(1);
      expect(res.error).toBe("Surface destroyed");
    } finally {
      await h.cleanup();
    }
  });

  test("settles pending external command if socket closes before EXEC_RESULT arrives", async () => {
    const h = await createHarness();
    try {
      let resumeCalled = false;
      const origResume = h.tty.renderer.resume.bind(h.tty.renderer);
      h.tty.renderer.resume = async () => {
        resumeCalled = true;
        await origResume();
      };

      const execPromise = h.tty.runExternalCommand(["/usr/bin/true"]);
      await h.waitForExecCount(1);

      h.clientSock.destroy();
      const res = await execPromise;

      expect(res.exitCode).toBe(1);
      expect(res.error).toBeTruthy();
      expect(resumeCalled).toBe(false);
    } finally {
      await h.cleanup();
    }
  });

  test("does not write frame or resume if socket closes during renderer.suspend", async () => {
    const h = await createHarness();
    try {
      let resumeCalled = false;
      let resolveSuspend!: () => void;
      let suspendStarted!: () => void;
      const suspendStartedPromise = new Promise<void>((r) => {
        suspendStarted = r;
      });

      h.tty.renderer.suspend = () => {
        suspendStarted();
        return new Promise<void>((resolve) => {
          resolveSuspend = resolve;
        });
      };
      h.tty.renderer.resume = async () => {
        resumeCalled = true;
      };

      const execPromise = h.tty.runExternalCommand(["/usr/bin/true"]);
      await suspendStartedPromise;

      const serverClosed = new Promise<void>((resolve) => h.serverSock.once("close", () => resolve()));
      h.clientSock.destroy();
      await serverClosed;

      resolveSuspend();
      const res = await execPromise;

      expect(res.exitCode).toBe(1);
      expect(res.error).toBeTruthy();
      expect(h.receivedExecs.length).toBe(0);
      expect(resumeCalled).toBe(false);
    } finally {
      await h.cleanup();
    }
  });
});
