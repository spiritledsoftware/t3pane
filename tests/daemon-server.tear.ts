import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  encodeFrame,
  encodeJsonFrame,
  type ControlReply,
} from "../src/attach/protocol.ts";
import { startDaemonServer, type DaemonServerHandle } from "../src/daemon/server.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import { createAppState } from "../src/state/appState.ts";
import { waitForConnectionClose } from "./helpers/daemonProbes.ts";
import { dummyRuntime } from "./helpers/surfaceManagerFixtures.ts";
import { isolateTestEnvironment } from "./helpers/testEnvironment.ts";

const isolatedEnv = isolateTestEnvironment("t3pane-tear-daemon-");
process.once("exit", () => isolatedEnv.restore());

type DaemonAct =
  | { op: "ping" }
  | { op: "list-surfaces" }
  | { op: "send-malformed-control" }
  | { op: "send-malformed-hello" }
  | { op: "send-malformed-exec-result" }
  | { op: "reconnect-control" }
  | { op: "hello-and-drop"; surfaceId: "diff" | "files" };

interface DaemonReply {
  readonly op: DaemonAct["op"];
  readonly gotReply: boolean;
  readonly socketOpen: boolean;
  readonly ok?: boolean;
}

interface DaemonApp {
  readonly tmpDir: string;
  readonly daemon: DaemonServerHandle;
  readonly mountedRenderers: Array<{ readonly surfaceId: string; readonly isDestroyed: () => boolean }>;
  controlSocket: net.Socket;
  controlDecoder: FrameDecoder;
  controlReplies: ControlReply[];
  controlClosed: boolean;
  waiters: Array<(r: ControlReply | null) => void>;
}

interface DaemonSnap {
  readonly attachedDeadSurfaces: ReadonlyArray<string>;
  readonly leakedRenderers: number;
  readonly controlClosed: boolean;
}

function connectControl(app: DaemonApp): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(app.daemon.socketPath);
    const decoder = new FrameDecoder();
    app.controlSocket = sock;
    app.controlDecoder = decoder;
    app.controlReplies = [];
    app.controlClosed = false;

    sock.once("connect", () => resolve());
    sock.once("error", (err) => {
      app.controlClosed = true;
      for (const w of app.waiters.splice(0)) w(null);
      reject(err);
    });
    sock.on("data", (chunk: Buffer) => {
      for (const f of decoder.push(chunk)) {
        if (f.type === FrameType.CONTROL_REPLY) {
          const parsed = decodeJsonPayload<ControlReply>(f.payload);
          const nextWaiter = app.waiters.shift();
          if (nextWaiter) nextWaiter(parsed);
          else app.controlReplies.push(parsed);
        }
      }
    });
    sock.on("close", () => {
      app.controlClosed = true;
      for (const w of app.waiters.splice(0)) w(null);
    });
  });
}

function waitForControlReply(app: DaemonApp, timeoutMs = 250): Promise<ControlReply | null> {
  const buffered = app.controlReplies.shift();
  if (buffered) return Promise.resolve(buffered);
  if (app.controlClosed || app.controlSocket.destroyed) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const idx = app.waiters.indexOf(onReply);
      if (idx >= 0) app.waiters.splice(idx, 1);
      resolve(null);
    }, timeoutMs);
    const onReply = (r: ControlReply | null) => {
      clearTimeout(timer);
      resolve(r);
    };
    app.waiters.push(onReply);
  });
}

let sessionSeq = 1;

const daemonHost = host<DaemonApp, DaemonAct, DaemonReply, DaemonSnap>({
  async open() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-ds-"));
    const sockPath = path.join(tmpDir, "d.sock");
    const appState = createAppState();
    const mountedRenderers: Array<{ readonly surfaceId: string; readonly isDestroyed: () => boolean }> = [];
    const daemon = await startDaemonServer({
      sessionName: `tear-${process.pid}-${sessionSeq++}`,
      socketPath: sockPath,
      runtime: dummyRuntime,
      appState,
      mux: new NoneMuxProvider(),
      cliEntryPath: "/unused",
      mountFn: async (renderer, surface) => {
        mountedRenderers.push({
          surfaceId: surface.id,
          isDestroyed: () => renderer.isDestroyed,
        });
      },
    });
    const app: DaemonApp = {
      tmpDir,
      daemon,
      mountedRenderers,
      controlSocket: null as unknown as net.Socket,
      controlDecoder: new FrameDecoder(),
      controlReplies: [],
      controlClosed: false,
      waiters: [],
    };
    await connectControl(app);
    return app;
  },
  async act(app, a): Promise<DaemonReply> {
    const sendControl = async (
      op: DaemonAct["op"],
      write: (socket: net.Socket) => void,
      timeoutMs = 250,
    ): Promise<DaemonReply> => {
      if (app.controlClosed || app.controlSocket.destroyed) {
        return { op, gotReply: false, socketOpen: false };
      }
      write(app.controlSocket);
      const reply = await waitForControlReply(app, timeoutMs);
      return {
        op,
        gotReply: reply !== null,
        socketOpen: !app.controlClosed && !app.controlSocket.destroyed,
        ok: reply?.ok,
      };
    };

    switch (a.op) {
      case "ping":
        return sendControl(a.op, (sock) =>
          sock.write(encodeJsonFrame(FrameType.CONTROL, { action: "ping" })),
        );
      case "list-surfaces":
        return sendControl(a.op, (sock) =>
          sock.write(encodeJsonFrame(FrameType.CONTROL, { action: "list-surfaces" })),
        );
      case "send-malformed-control":
        return sendControl(
          a.op,
          (sock) => sock.write(encodeFrame(FrameType.CONTROL, "{malformed-json")),
          100,
        );
      case "send-malformed-hello": {
        const closed = await waitForConnectionClose(
          app.daemon.socketPath,
          (s) => s.write(encodeFrame(FrameType.HELLO, "{malformed-hello")),
        );
        return { op: a.op, gotReply: false, socketOpen: !closed };
      }
      case "send-malformed-exec-result": {
        const closed = await waitForConnectionClose(
          app.daemon.socketPath,
          (s) => {
            s.write(
              encodeJsonFrame(FrameType.HELLO, {
                surfaceId: "diff",
                cols: 80,
                rows: 24,
                pid: process.pid,
                env: { TERM: "xterm-256color" },
              }),
            );
            s.write(encodeFrame(FrameType.EXEC_RESULT, "{malformed-exec"));
          },
        );
        // Give daemon disconnect cleanup a brief tick to finish tearing down the surface
        await new Promise((r) => setTimeout(r, 30));
        return { op: a.op, gotReply: false, socketOpen: !closed };
      }
      case "reconnect-control": {
        try {
          app.controlSocket.destroy();
        } catch {}
        await connectControl(app);
        return { op: a.op, gotReply: true, socketOpen: true, ok: true };
      }
      case "hello-and-drop": {
        await new Promise<void>((resolve) => {
          const s = net.createConnection(app.daemon.socketPath);
          s.once("connect", () => {
            s.end(
              encodeJsonFrame(FrameType.HELLO, {
                surfaceId: a.surfaceId,
                cols: 80,
                rows: 24,
                pid: process.pid,
                env: { TERM: "xterm-256color" },
              }),
            );
            // Give the daemon event loop a brief moment to finish attachClient + close
            setTimeout(resolve, 120);
          });
          s.once("error", () => resolve());
        });
        return { op: a.op, gotReply: true, socketOpen: !app.controlClosed };
      }
    }
  },
  observe(app) {
    const attachedDeadSurfaces: string[] = [];
    for (const s of app.daemon.surfaceManager.listSurfaces()) {
      const rec = app.daemon.surfaceManager.getSurface(s.id);
      if (rec?.socket && (rec.socket.destroyed || !rec.socket.writable)) {
        attachedDeadSurfaces.push(s.id);
      }
    }
    const liveSurfaceIds = new Set(
      app.daemon.surfaceManager
        .listSurfaces()
        .filter((s) => s.attached)
        .map((s) => s.id),
    );
    const leakedRenderers = app.mountedRenderers.filter(
      (r) => !r.isDestroyed() && !liveSurfaceIds.has(r.surfaceId),
    ).length;
    return {
      attachedDeadSurfaces,
      leakedRenderers,
      controlClosed: app.controlClosed,
    };
  },
  async close(app) {
    try {
      app.controlSocket?.destroy();
    } catch {}
    await app.daemon.close();
    try {
      fs.rmSync(app.tmpDir, { recursive: true, force: true });
    } catch {}
  },
});

function assertDaemonClean(w: { readonly snapshots: { readonly d: DaemonSnap } }): void {
  assert(
    w.snapshots.d.attachedDeadSurfaces.length === 0,
    "no-attached-dead-sockets",
    `surfaces still attached to destroyed sockets: ${w.snapshots.d.attachedDeadSurfaces.join(", ")}`,
  );
  assert(
    w.snapshots.d.leakedRenderers === 0,
    "no-leaked-renderers",
    `${w.snapshots.d.leakedRenderers} mounted renderer(s) were never destroyed after client disconnect`,
  );
}

export const daemonServerProtocolTest = test<DaemonAct, undefined, { d: typeof daemonHost }>({
  id: "daemon-server-protocol",
  maxSteps: 8,
  hosts: { d: daemonHost },
  choices(w): Choice<DaemonAct>[] {
    if (w.snapshots.d.controlClosed) {
      return [choice<DaemonAct>({ op: "reconnect-control" })];
    }
    return [
      choice<DaemonAct>({ op: "ping" }, 2),
      choice<DaemonAct>({ op: "list-surfaces" }),
      choice<DaemonAct>({ op: "send-malformed-control" }),
      choice<DaemonAct>({ op: "send-malformed-hello" }),
      choice<DaemonAct>({ op: "send-malformed-exec-result" }),
    ];
  },
  act(w, a) {
    w.hosts.d.send(a);
  },
  reply(_w, sent, reply) {
    const r = reply as DaemonReply;
    if (sent.action.op === "ping" || sent.action.op === "list-surfaces") {
      // If the socket stayed open, a valid CONTROL request MUST receive a CONTROL_REPLY
      assert(
        r.gotReply || !r.socketOpen,
        "open-control-socket-replies",
        `control socket stayed open after ${sent.action.op} but never sent CONTROL_REPLY`,
      );
    } else if (sent.action.op === "send-malformed-control") {
      assert(
        (r.gotReply && r.ok === false) || !r.socketOpen,
        "malformed-control-error-or-close",
        `malformed CONTROL neither returned { ok: false } nor closed the socket`,
      );
    } else if (sent.action.op === "send-malformed-hello") {
      assert(
        !r.socketOpen,
        "malformed-hello-closes-socket",
        `malformed HELLO did not close the offending socket`,
      );
    } else if (sent.action.op === "send-malformed-exec-result") {
      assert(
        !r.socketOpen,
        "malformed-exec-result-closes-socket",
        `malformed EXEC_RESULT did not close the offending socket`,
      );
    }
  },
  check(w) {
    assertDaemonClean(w);
  },
});

export const daemonHelloDropTest = test<DaemonAct, undefined, { d: typeof daemonHost }>({
  id: "daemon-hello-drop",
  maxSteps: 6,
  hosts: { d: daemonHost },
  choices(): Choice<DaemonAct>[] {
    return [
      choice<DaemonAct>({ op: "hello-and-drop", surfaceId: "diff" }, 2),
      choice<DaemonAct>({ op: "hello-and-drop", surfaceId: "files" }),
      choice<DaemonAct>({ op: "ping" }),
    ];
  },
  act(w, a) {
    w.hosts.d.send(a);
  },
  check(w) {
    assertDaemonClean(w);
  },
});
