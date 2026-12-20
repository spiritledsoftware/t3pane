import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  type ExecExternalPayload,
} from "../src/attach/protocol.ts";
import { createSocketRenderer, type VirtualTtyConnection } from "../src/daemon/virtualTty.ts";

type VttyAct =
  | { op: "start-exec"; tag: "e1" | "e2" }
  | { op: "finish-exec"; index: 0 | 1 }
  | { op: "resize"; cols: number; rows: number }
  | { op: "feed-input" }
  | { op: "destroy" };

interface VttyReply {
  readonly op: VttyAct["op"];
  readonly settled?: boolean;
  readonly error?: string;
}

interface VttyApp {
  readonly tmpDir: string;
  readonly server: net.Server;
  readonly serverSock: net.Socket;
  readonly clientSock: net.Socket;
  readonly tty: VirtualTtyConnection;
  readonly receivedExecs: ExecExternalPayload[];
  readonly activeExecPromises: Map<string, { resolved: boolean; promise: Promise<void> }>;
  suspendInFlight: number;
  concurrentSuspendDetected: boolean;
  suspendCount: number;
  resumeCount: number;
  isSuspended: boolean;
  resumedWhileExecPending: boolean;
  resumedAfterDestroy: boolean;
  execWrittenAfterDestroy: boolean;
  execRejections: string[];
  destroyed: boolean;
}

interface VttySnap {
  readonly destroyed: boolean;
  readonly pendingExecCount: number;
  readonly receivedExecCount: number;
  readonly isSuspended: boolean;
  readonly concurrentSuspendDetected: boolean;
  readonly resumedWhileExecPending: boolean;
  readonly resumedAfterDestroy: boolean;
  readonly execWrittenAfterDestroy: boolean;
  readonly execRejectionCount: number;
  readonly unresolvedAfterDestroy: number;
}

const vttyHost = host<VttyApp, VttyAct, VttyReply, VttySnap>({
  async open() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-vtty-"));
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
    const decoder = new FrameDecoder();
    clientSock.on("data", (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) {
        if (frame.type === FrameType.EXEC_EXTERNAL) {
          receivedExecs.push(decodeJsonPayload<ExecExternalPayload>(frame.payload));
        }
      }
    });

    const tty = await createSocketRenderer(serverSock, {
      surfaceId: "vtty-test",
      cols: 80,
      rows: 24,
      pid: process.pid,
      env: { TERM: "xterm-256color" },
    });

    const app: VttyApp = {
      tmpDir,
      server,
      serverSock,
      clientSock,
      tty,
      receivedExecs,
      activeExecPromises: new Map(),
      suspendInFlight: 0,
      concurrentSuspendDetected: false,
      suspendCount: 0,
      resumeCount: 0,
      isSuspended: false,
      resumedWhileExecPending: false,
      resumedAfterDestroy: false,
      execWrittenAfterDestroy: false,
      execRejections: [],
      destroyed: false,
    };

    const origWrite = serverSock.write.bind(serverSock);
    serverSock.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (
        app.destroyed &&
        Buffer.isBuffer(chunk) &&
        chunk.length >= 1 &&
        chunk[0] === FrameType.EXEC_EXTERNAL
      ) {
        app.execWrittenAfterDestroy = true;
      }
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof serverSock.write;

    // Observe renderer.suspend and renderer.resume without altering timing so OpenTUI's real async transitions run verbatim
    const origSuspend = tty.renderer.suspend.bind(tty.renderer);
    tty.renderer.suspend = async () => {
      if (app.suspendInFlight > 0 || app.isSuspended) {
        app.concurrentSuspendDetected = true;
      }
      app.suspendInFlight++;
      app.suspendCount++;
      try {
        await origSuspend();
        app.isSuspended = true;
      } finally {
        app.suspendInFlight--;
      }
    };

    const origResume = tty.renderer.resume.bind(tty.renderer);
    tty.renderer.resume = async () => {
      if (app.destroyed) {
        app.resumedAfterDestroy = true;
      }
      if (app.receivedExecs.length > 0) {
        app.resumedWhileExecPending = true;
      }
      app.resumeCount++;
      app.isSuspended = false;
      await origResume();
    };

    return app;
  },
  async act(app, a): Promise<VttyReply> {
    switch (a.op) {
      case "start-exec": {
        const key = `${a.tag}-${app.activeExecPromises.size}`;
        const entry = { resolved: false, promise: Promise.resolve() };
        entry.promise = app.tty
          .runExternalCommand(["/usr/bin/true"], "/tmp")
          .then(
            () => {
              entry.resolved = true;
            },
            (err) => {
              app.execRejections.push(err instanceof Error ? err.message : String(err));
              entry.resolved = true;
            },
          );
        app.activeExecPromises.set(key, entry);
        // Yield briefly so EXEC_EXTERNAL flushes over the loopback socket
        await new Promise((r) => setTimeout(r, 15));
        return { op: a.op, settled: entry.resolved };
      }
      case "finish-exec": {
        const idx = Math.min(a.index, app.receivedExecs.length - 1);
        if (idx < 0) return { op: a.op, settled: false };
        const [req] = app.receivedExecs.splice(idx, 1);
        if (!req) return { op: a.op, settled: false };
        app.tty.handleExecResult({ id: req.id, exitCode: 0 });
        await new Promise((r) => setTimeout(r, 15));
        return { op: a.op, settled: true };
      }
      case "resize":
        app.tty.resize(a.cols, a.rows);
        return { op: a.op };
      case "feed-input":
        app.tty.feedInput(Buffer.from("x"));
        return { op: a.op };
      case "destroy":
        app.destroyed = true;
        await app.tty.destroy();
        // Wait briefly to verify all in-flight runExternalCommand promises settle cleanly
        await new Promise((r) => setTimeout(r, 20));
        return { op: a.op };
    }
  },
  observe(app) {
    let unresolved = 0;
    for (const entry of app.activeExecPromises.values()) {
      if (!entry.resolved) unresolved++;
    }
    return {
      destroyed: app.destroyed,
      pendingExecCount: unresolved,
      receivedExecCount: app.receivedExecs.length,
      isSuspended: app.isSuspended,
      concurrentSuspendDetected: app.concurrentSuspendDetected,
      resumedWhileExecPending: app.resumedWhileExecPending,
      resumedAfterDestroy: app.resumedAfterDestroy,
      execWrittenAfterDestroy: app.execWrittenAfterDestroy,
      execRejectionCount: app.execRejections.length,
      unresolvedAfterDestroy: app.destroyed ? unresolved : 0,
    };
  },
  async close(app) {
    await app.tty.destroy();
    try {
      app.clientSock.destroy();
    } catch {}
    try {
      app.serverSock.destroy();
    } catch {}
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    try {
      fs.rmSync(app.tmpDir, { recursive: true, force: true });
    } catch {}
  },
});

export default test<VttyAct, undefined, { v: typeof vttyHost }>({
  id: "virtual-tty-external-exec",
  maxSteps: 8,
  concurrency: 2,
  hosts: { v: vttyHost },
  choices(w): Choice<VttyAct>[] {
    const s = w.snapshots.v;
    if (s.destroyed) return [];
    const list: Choice<VttyAct>[] = [
      choice<VttyAct>({ op: "start-exec", tag: "e1" }, 2),
      choice<VttyAct>({ op: "start-exec", tag: "e2" }, 2),
      choice<VttyAct>({ op: "resize", cols: 100, rows: 30 }),
      choice<VttyAct>({ op: "feed-input" }),
      choice<VttyAct>({ op: "destroy" }),
    ];
    if (s.receivedExecCount > 0) {
      list.push(choice<VttyAct>({ op: "finish-exec", index: 0 }, 3));
    }
    if (s.receivedExecCount > 1) {
      list.push(choice<VttyAct>({ op: "finish-exec", index: 1 }, 2));
    }
    return list;
  },
  act(w, a) {
    w.hosts.v.send(a);
  },
  check(w) {
    const s = w.snapshots.v;
    assert(
      !s.concurrentSuspendDetected,
      "never-concurrent-suspend",
      "renderer.suspend() was invoked while another suspend transition or external command was active",
    );
    assert(
      !s.resumedWhileExecPending,
      "never-resume-while-exec-pending",
      "renderer.resume() was called while another external command was still running",
    );
    assert(
      !s.resumedAfterDestroy,
      "never-resume-after-destroy",
      "renderer.resume() was called after Surface destroy()",
    );
    assert(
      !s.execWrittenAfterDestroy,
      "never-write-exec-after-destroy",
      "EXEC_EXTERNAL frame was written to the socket after Surface destroy()",
    );
    assert(
      s.execRejectionCount === 0,
      "never-reject-external-exec",
      `${s.execRejectionCount} runExternalCommand call(s) rejected with an uncaught error`,
    );
    assert(
      s.unresolvedAfterDestroy === 0,
      "destroy-settles-all-pending-execs",
      `${s.unresolvedAfterDestroy} runExternalCommand promise(s) stayed hung after destroy()`,
    );
  },
});
