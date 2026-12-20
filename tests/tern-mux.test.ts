import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { MuxUnsupportedError } from "../src/mux/types.ts";
import { parseTernStructure } from "../src/mux/providers/ternLayout.ts";
import {
  TernMuxProvider,
  defaultTernDaemonSocket,
  resolveTernSocketPath,
} from "../src/mux/providers/tern.ts";
import {
  ProtoReader,
  ProtoWriter,
  TERN_CLIENT_KIND_CLI,
  TERN_PROTOCOL_VERSION,
  TernFrameDecoder,
  WIRE_LEN,
  WIRE_VARINT,
  decodeReply,
  encodeFrame,
  encodeRequest,
  type TernClientInfo,
  type TernPaneInfo,
  type TernReply,
  type TernRequest,
} from "../src/mux/providers/ternProto.ts";

// ── Test-only server-side protobuf codec helpers (daemon side) ────────────

const TERN_CLIENT_KIND_WINDOW = 1;

function writeOptionalSint32(w: ProtoWriter, fieldNumber: number, value: number | undefined): void {
  if (value === undefined) return;
  const i32 = value | 0;
  const zigzag = ((i32 << 1) ^ (i32 >> 31)) >>> 0;
  w.writeTag(fieldNumber, WIRE_VARINT);
  w.writeVarintNum(zigzag);
}

function decodeRequest(payload: Buffer): TernRequest | { readonly kind: "unknown" } {
  const outer = new ProtoReader(payload);
  while (outer.hasMore) {
    const { field, wire } = outer.readTag();
    if (wire !== WIRE_LEN) {
      outer.skipField(wire);
      continue;
    }
    const r = new ProtoReader(outer.readBytes());
    switch (field) {
      case 1: {
        let version = 0;
        let clientKind = 0;
        let window = "";
        let fresh = false;
        let every = false;
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) version = r.readVarintNum();
          else if (f === 3 && w === WIRE_VARINT) clientKind = r.readVarintNum();
          else if (f === 4 && w === WIRE_LEN) window = r.readString();
          else if (f === 5 && w === WIRE_VARINT) fresh = r.readVarintNum() !== 0;
          else if (f === 6 && w === WIRE_VARINT) every = r.readVarintNum() !== 0;
          else r.skipField(w);
        }
        return { kind: "hello", version, clientKind, window, fresh, every };
      }
      case 2: {
        let pane = 0n;
        let cwd = "";
        let program = "";
        const args: string[] = [];
        let cols = 0;
        let rows = 0;
        let keepOpen = false;
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) pane = r.readVarintBigInt();
          else if (f === 2 && w === WIRE_LEN) cwd = r.readString();
          else if (f === 3 && w === WIRE_LEN) program = r.readString();
          else if (f === 4 && w === WIRE_LEN) args.push(r.readString());
          else if (f === 5 && w === WIRE_VARINT) cols = r.readVarintNum();
          else if (f === 6 && w === WIRE_VARINT) rows = r.readVarintNum();
          else if (f === 8 && w === WIRE_VARINT) keepOpen = r.readVarintNum() !== 0;
          else r.skipField(w);
        }
        return { kind: "spawn", pane, cwd, program, args, cols, rows, keepOpen };
      }
      case 5: {
        let pane = 0n;
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) pane = r.readVarintBigInt();
          else r.skipField(w);
        }
        return { kind: "kill", pane };
      }
      case 15: {
        let id = 0n;
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) id = r.readVarintBigInt();
          else r.skipField(w);
        }
        return { kind: "inspect", id };
      }
      case 53: {
        let id = 0n;
        let line = "";
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) id = r.readVarintBigInt();
          else if (f === 2 && w === WIRE_LEN) line = r.readString();
          else r.skipField(w);
        }
        return { kind: "control", id, line };
      }
      case 74: {
        let id = 0n;
        let base = 0n;
        let json = "";
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) id = r.readVarintBigInt();
          else if (f === 2 && w === WIRE_VARINT) base = r.readVarintBigInt();
          else if (f === 3 && w === WIRE_LEN) json = r.readString();
          else r.skipField(w);
        }
        return { kind: "swap_layout", id, base, json };
      }
      default:
        break;
    }
  }
  return { kind: "unknown" };
}

function encodePaneInfo(info: TernPaneInfo): Buffer {
  const w = new ProtoWriter();
  w.writeUint64(1, info.pane);
  w.writeString(2, info.program);
  for (const arg of info.args) w.writeOptionalString(3, arg);
  w.writeString(4, info.cwd);
  w.writeUint32(5, info.cols);
  w.writeUint32(6, info.rows);
  writeOptionalSint32(w, 9, info.exited);
  w.writeBool(11, info.keepOpen);
  w.writeString(12, info.title);
  return w.finish();
}

function encodeClientInfo(info: TernClientInfo): Buffer {
  const w = new ProtoWriter();
  w.writeUint64(1, info.conn);
  w.writeUint32(3, info.clientKind);
  w.writeOptionalString(5, info.window);
  return w.finish();
}

function encodeReply(reply: TernReply): Buffer {
  const outer = new ProtoWriter();
  const inner = new ProtoWriter();
  switch (reply.kind) {
    case "welcome":
      inner.writeUint64(1, reply.ids);
      inner.writeUint32(7, reply.version);
      inner.writeOptionalString(9, reply.window);
      outer.writeMessage(1, inner.finish());
      break;
    case "layout":
      outer.writeMessage(6, inner.finish());
      break;
    case "failed":
      inner.writeUint64(1, reply.pane);
      inner.writeString(2, reply.error);
      outer.writeMessage(7, inner.finish());
      break;
    case "inspect":
      inner.writeUint64(1, reply.id);
      inner.writeOptionalString(2, reply.layout);
      for (const pane of reply.panes) inner.writeMessage(3, encodePaneInfo(pane));
      for (const client of reply.clients) inner.writeMessage(4, encodeClientInfo(client));
      inner.writeUint64(5, reply.revision);
      outer.writeMessage(11, inner.finish());
      break;
    case "error":
      inner.writeUint64(1, reply.id);
      inner.writeString(2, reply.error);
      outer.writeMessage(15, inner.finish());
      break;
    case "event":
      outer.writeMessage(16, inner.finish());
      break;
    case "control":
      inner.writeUint64(1, reply.id);
      inner.writeString(2, reply.reply);
      outer.writeMessage(44, inner.finish());
      break;
    case "layout_swapped":
      inner.writeUint64(1, reply.id);
      inner.writeBool(2, reply.swapped);
      inner.writeUint64(3, reply.revision);
      outer.writeMessage(61, inner.finish());
      break;
    case "unknown":
      break;
  }
  return outer.finish();
}

describe("ternProto framing and proto3 wire codec", () => {
  test("round-trips u32 LE length-prefixed frames across arbitrary chunk boundaries", () => {
    const req1 = encodeFrame(
      encodeRequest({
        kind: "hello",
        version: TERN_PROTOCOL_VERSION,
        clientKind: TERN_CLIENT_KIND_CLI,
        window: "",
        fresh: false,
        every: false,
      }),
    );
    const req2 = encodeFrame(
      encodeRequest({
        kind: "spawn",
        pane: 4_294_967_297n, // > 32-bit (ID_BLOCK + 1)
        cwd: "/tmp/work dir",
        program: "/usr/local/bin/t3pane",
        args: ["attach", "--surface", "sidebar"],
        cols: 80,
        rows: 24,
        keepOpen: false,
      }),
    );
    const req3 = encodeFrame(
      encodeRequest({
        kind: "swap_layout",
        id: 7n,
        base: 19n,
        json: '{"spaces":[],"space":1,"tabs":[],"active":null,"panes":[],"recent":[]}',
      }),
    );
    const req4 = encodeFrame(
      encodeRequest({
        kind: "control",
        id: 8n,
        line: "focus right",
      }),
    );
    const req5 = encodeFrame(encodeRequest({ kind: "kill", pane: 4_294_967_297n }));
    const req6 = encodeFrame(encodeRequest({ kind: "inspect", id: 9n }));

    const combined = Buffer.concat([req1, req2, req3, req4, req5, req6]);
    const decoder = new TernFrameDecoder();
    const frames: Buffer[] = [];
    for (let i = 0; i < combined.length; i += 5) {
      frames.push(...decoder.push(combined.subarray(i, Math.min(combined.length, i + 5))));
    }

    expect(frames).toHaveLength(6);
    expect(decodeRequest(frames[0]!)).toEqual({
      kind: "hello",
      version: TERN_PROTOCOL_VERSION,
      clientKind: TERN_CLIENT_KIND_CLI,
      window: "",
      fresh: false,
      every: false,
    });
    expect(decodeRequest(frames[1]!)).toEqual({
      kind: "spawn",
      pane: 4_294_967_297n,
      cwd: "/tmp/work dir",
      program: "/usr/local/bin/t3pane",
      args: ["attach", "--surface", "sidebar"],
      cols: 80,
      rows: 24,
      keepOpen: false,
    });
    expect(decodeRequest(frames[2]!)).toEqual({
      kind: "swap_layout",
      id: 7n,
      base: 19n,
      json: '{"spaces":[],"space":1,"tabs":[],"active":null,"panes":[],"recent":[]}',
    });
    expect(decodeRequest(frames[3]!)).toEqual({
      kind: "control",
      id: 8n,
      line: "focus right",
    });
    expect(decodeRequest(frames[4]!)).toEqual({
      kind: "kill",
      pane: 4_294_967_297n,
    });
    expect(decodeRequest(frames[5]!)).toEqual({
      kind: "inspect",
      id: 9n,
    });
  });

  test("decodes Reply variants including zigzag sint32 exited, BigInt ids, and skips unknown fields/kinds", () => {
    const welcome = encodeReply({
      kind: "welcome",
      ids: 8_589_934_592n, // 2 << 32
      version: 88,
      window: "",
    });
    expect(decodeReply(welcome)).toEqual({
      kind: "welcome",
      ids: 8_589_934_592n,
      version: 88,
      window: "",
    });

    const inspect = encodeReply({
      kind: "inspect",
      id: 1n,
      layout: '{"space":1}',
      revision: 42n,
      panes: [
        {
          pane: 4_294_967_297n,
          program: "/bin/zsh",
          args: ["-l"],
          cwd: "/tmp",
          cols: 120,
          rows: 40,
          exited: undefined,
          keepOpen: false,
          title: "zsh",
        },
        {
          pane: 4_294_967_298n,
          program: "/bin/false",
          args: [],
          cwd: "/tmp",
          cols: 80,
          rows: 24,
          exited: -15, // negative zigzag sint32 (signal)
          keepOpen: true,
          title: "exited",
        },
        {
          pane: 4_294_967_299n,
          program: "/bin/true",
          args: [],
          cwd: "/tmp",
          cols: 80,
          rows: 24,
          exited: 0, // explicit zero optional sint32 must be preserved as 0, not undefined
          keepOpen: false,
          title: "done",
        },
      ],
      clients: [
        { conn: 10n, clientKind: 1, window: "" },
        { conn: 11n, clientKind: 1, window: "2" },
      ],
    });

    const decodedInspect = decodeReply(inspect);
    expect(decodedInspect).toEqual({
      kind: "inspect",
      id: 1n,
      layout: '{"space":1}',
      revision: 42n,
      panes: [
        {
          pane: 4_294_967_297n,
          program: "/bin/zsh",
          args: ["-l"],
          cwd: "/tmp",
          cols: 120,
          rows: 40,
          exited: undefined,
          keepOpen: false,
          title: "zsh",
        },
        {
          pane: 4_294_967_298n,
          program: "/bin/false",
          args: [],
          cwd: "/tmp",
          cols: 80,
          rows: 24,
          exited: -15,
          keepOpen: true,
          title: "exited",
        },
        {
          pane: 4_294_967_299n,
          program: "/bin/true",
          args: [],
          cwd: "/tmp",
          cols: 80,
          rows: 24,
          exited: 0,
          keepOpen: false,
          title: "done",
        },
      ],
      clients: [
        { conn: 10n, clientKind: 1, window: "" },
        { conn: 11n, clientKind: 1, window: "2" },
      ],
    });

    // Append unknown fields of wire types 0 (varint), 1 (64-bit), 2 (len-delim), 5 (32-bit)
    // inside a LayoutSwapped reply, and also test an unknown top-level Reply kind (tag 99)
    const swapped = encodeReply({
      kind: "layout_swapped",
      id: 3n,
      swapped: true,
      revision: 55n,
    });
    expect(decodeReply(swapped)).toEqual({
      kind: "layout_swapped",
      id: 3n,
      swapped: true,
      revision: 55n,
    });

    // Unknown top-level Reply oneof tag 99 (wire type 2, 2-byte payload)
    const unknownReply = Buffer.from([0x9a, 0x06, 0x02, 0xaa, 0xbb]);
    expect(decodeReply(unknownReply)).toEqual({ kind: "unknown" });

    // Failed, Error, Control replies
    expect(decodeReply(encodeReply({ kind: "failed", pane: 5n, error: "exec ENOENT" }))).toEqual({
      kind: "failed",
      pane: 5n,
      error: "exec ENOENT",
    });
    expect(decodeReply(encodeReply({ kind: "error", id: 2n, error: "bad request" }))).toEqual({
      kind: "error",
      id: 2n,
      error: "bad request",
    });
    expect(
      decodeReply(encodeReply({ kind: "control", id: 4n, reply: '{"ok":true}' })),
    ).toEqual({
      kind: "control",
      id: 4n,
      reply: '{"ok":true}',
    });

    // Unknown inner fields of wire types 0, 1, 2, 5 inside Reply.LayoutSwapped (tag 61)
    const innerWithUnknowns = Buffer.concat([
      Buffer.from([0x08, 0x05]), // id = 5
      Buffer.from([0x50, 0x7f]), // field 10 varint (wire 0)
      Buffer.from([0x59, 1, 2, 3, 4, 5, 6, 7, 8]), // field 11 fixed64 (wire 1)
      Buffer.from([0x62, 0x03, 0x41, 0x42, 0x43]), // field 12 bytes (wire 2)
      Buffer.from([0x6d, 1, 2, 3, 4]), // field 13 fixed32 (wire 5)
      Buffer.from([0x10, 0x01]), // swapped = true
      Buffer.from([0x18, 0x09]), // revision = 9
    ]);
    const wrappedUnknowns = Buffer.concat([
      Buffer.from([0xea, 0x03, innerWithUnknowns.length]), // field 61 wire 2
      innerWithUnknowns,
    ]);
    expect(decodeReply(wrappedUnknowns)).toEqual({
      kind: "layout_swapped",
      id: 5n,
      swapped: true,
      revision: 9n,
    });
  });
});

// ── Mock Tern Daemon speaking real u32 LE proto3 frames ───────────────────

interface MockWindowState {
  revision: bigint;
  layout: Record<string, unknown> | undefined;
  panes: Map<bigint, TernPaneInfo>;
  hasLocalWindow: boolean;
}

interface MockTernDaemonOptions {
  readonly version?: number;
  readonly windows: Record<string, MockWindowState>;
  readonly onControl?: (windowKey: string, line: string) => string;
  readonly failNextSpawn?: string;
  readonly failInspectAfterSpawn?: string;
  readonly conflictSwapsRemaining?: number;
  readonly emitUnsolicitedEventBeforeInspect?: boolean;
  readonly coalescePartialEventWithWelcome?: boolean;
}

class MockTernDaemon {
  readonly sockPath: string;
  private readonly tmpDir: string;
  private readonly server: net.Server;
  private readonly version: number;
  readonly windows: Map<string, MockWindowState>;
  readonly spawned: Array<{ pane: bigint; cwd: string; program: string; args: readonly string[]; keepOpen: boolean }> = [];
  readonly killed: bigint[] = [];
  readonly controls: Array<{ windowKey: string; line: string }> = [];
  private nextBlock = 1n;
  private failNextSpawn: string | undefined;
  private failInspectAfterSpawn: string | undefined;
  private sawSpawn = false;
  private conflictSwapsRemaining: number;
  private readonly onControl?: (windowKey: string, line: string) => string;
  private readonly emitUnsolicitedEventBeforeInspect: boolean;
  private readonly coalescePartialEventWithWelcome: boolean;

  private constructor(tmpDir: string, sockPath: string, server: net.Server, opts: MockTernDaemonOptions) {
    this.tmpDir = tmpDir;
    this.sockPath = sockPath;
    this.server = server;
    this.version = opts.version ?? TERN_PROTOCOL_VERSION;
    this.windows = new Map(Object.entries(opts.windows));
    this.failNextSpawn = opts.failNextSpawn;
    this.failInspectAfterSpawn = opts.failInspectAfterSpawn;
    this.conflictSwapsRemaining = opts.conflictSwapsRemaining ?? 0;
    this.onControl = opts.onControl;
    this.emitUnsolicitedEventBeforeInspect = Boolean(opts.emitUnsolicitedEventBeforeInspect);
    this.coalescePartialEventWithWelcome = Boolean(opts.coalescePartialEventWithWelcome);
  }

  static async start(opts: MockTernDaemonOptions): Promise<MockTernDaemon> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tern-test-"));
    const sockPath = path.join(tmpDir, "daemon.sock");
    let daemon!: MockTernDaemon;

    const server = net.createServer((sock) => {
      const decoder = new TernFrameDecoder();
      let greeted = false;
      let windowKey = "";
      let knownRevision = 0n;
      let pendingTail: Buffer | undefined;

      sock.on("data", (chunk: Buffer) => {
        const frames = decoder.push(chunk);
        for (const frame of frames) {
          const req = decodeRequest(frame);
          if (req.kind === "unknown") continue;
          daemon.handleRequest(sock, req, {
            get greeted() {
              return greeted;
            },
            set greeted(v: boolean) {
              greeted = v;
            },
            get windowKey() {
              return windowKey;
            },
            set windowKey(v: string) {
              windowKey = v;
            },
            get knownRevision() {
              return knownRevision;
            },
            set knownRevision(v: bigint) {
              knownRevision = v;
            },
            get pendingTail() {
              return pendingTail;
            },
            set pendingTail(v: Buffer | undefined) {
              pendingTail = v;
            },
          });
        }
      });
    });

    daemon = new MockTernDaemon(tmpDir, sockPath, server, opts);

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(sockPath, () => resolve());
    });
    return daemon;
  }

  private handleRequest(
    sock: net.Socket,
    req: TernRequest,
    conn: { greeted: boolean; windowKey: string; knownRevision: bigint; pendingTail?: Buffer },
  ): void {
    if (!conn.greeted) {
      if (req.kind !== "hello") {
        sock.destroy();
        return;
      }
      conn.greeted = true;
      conn.windowKey = req.window;
      const ids = this.nextBlock << 32n;
      this.nextBlock += 1n;
      const welcomeFrame = encodeFrame(
        encodeReply({
          kind: "welcome",
          ids,
          version: this.version,
          window: req.window,
        }),
      );
      if (this.coalescePartialEventWithWelcome) {
        // Coalesce Welcome + first half of an Event frame in one write;
        // stash the remainder so the server flushes it in-order before the next reply.
        const eventFrame = encodeFrame(encodeReply({ kind: "event" }));
        const splitAt = Math.max(1, Math.floor(eventFrame.length / 2));
        sock.write(Buffer.concat([welcomeFrame, eventFrame.subarray(0, splitAt)]));
        conn.pendingTail = eventFrame.subarray(splitAt);
      } else {
        sock.write(welcomeFrame);
      }
      return;
    }

    if (conn.pendingTail) {
      sock.write(conn.pendingTail);
      conn.pendingTail = undefined;
    }

    const win = this.windows.get(conn.windowKey);

    switch (req.kind) {
      case "inspect": {
        if (this.sawSpawn && this.failInspectAfterSpawn) {
          const error = this.failInspectAfterSpawn;
          this.failInspectAfterSpawn = undefined;
          sock.write(encodeFrame(encodeReply({ kind: "error", id: req.id, error })));
          return;
        }
        if (this.emitUnsolicitedEventBeforeInspect) {
          sock.write(encodeFrame(encodeReply({ kind: "event" })));
          sock.write(encodeFrame(encodeReply({ kind: "layout" })));
        }
        const clients = [...this.windows.entries()]
          .filter(([, w]) => w.hasLocalWindow)
          .map(([wk], idx) => ({
            conn: BigInt(idx + 1),
            clientKind: TERN_CLIENT_KIND_WINDOW,
            window: wk,
          }));
        sock.write(
          encodeFrame(
            encodeReply({
              kind: "inspect",
              id: req.id,
              layout: win?.layout ? JSON.stringify(win.layout) : undefined,
              panes: win ? [...win.panes.values()] : [],
              clients,
              revision: win ? win.revision : 0n,
            }),
          ),
        );
        return;
      }
      case "spawn": {
        if (this.failNextSpawn) {
          const error = this.failNextSpawn;
          this.failNextSpawn = undefined;
          sock.write(encodeFrame(encodeReply({ kind: "failed", pane: req.pane, error })));
          return;
        }
        this.sawSpawn = true;
        this.spawned.push({
          pane: req.pane,
          cwd: req.cwd,
          program: req.program,
          args: req.args,
          keepOpen: req.keepOpen,
        });
        if (win) {
          win.panes.set(req.pane, {
            pane: req.pane,
            program: req.program || "/bin/zsh",
            args: req.args,
            cwd: req.cwd,
            cols: req.cols,
            rows: req.rows,
            exited: undefined,
            keepOpen: req.keepOpen,
            title: req.program ? path.basename(req.program) : "zsh",
          });
        }
        return;
      }
      case "swap_layout": {
        if (!win) {
          sock.write(encodeFrame(encodeReply({ kind: "error", id: req.id, error: "no window" })));
          return;
        }
        const effectiveBase = req.base > conn.knownRevision ? req.base : conn.knownRevision;
        if (this.conflictSwapsRemaining > 0) {
          this.conflictSwapsRemaining -= 1;
          win.revision += 1n;
          sock.write(
            encodeFrame(
              encodeReply({
                kind: "layout_swapped",
                id: req.id,
                swapped: false,
                revision: win.revision,
              }),
            ),
          );
          return;
        }
        if (effectiveBase !== win.revision) {
          sock.write(
            encodeFrame(
              encodeReply({
                kind: "layout_swapped",
                id: req.id,
                swapped: false,
                revision: win.revision,
              }),
            ),
          );
          return;
        }
        win.layout = JSON.parse(req.json) as Record<string, unknown>;
        win.revision += 1n;
        conn.knownRevision = win.revision;
        sock.write(
          encodeFrame(
            encodeReply({
              kind: "layout_swapped",
              id: req.id,
              swapped: true,
              revision: win.revision,
            }),
          ),
        );
        return;
      }
      case "kill": {
        this.killed.push(req.pane);
        if (win) win.panes.delete(req.pane);
        return;
      }
      case "control": {
        this.controls.push({ windowKey: conn.windowKey, line: req.line });
        if (!win?.hasLocalWindow) {
          sock.write(
            encodeFrame(
              encodeReply({
                kind: "control",
                id: req.id,
                reply: JSON.stringify({
                  ok: false,
                  error: "no Tern window on this machine shows this pane",
                }),
              }),
            ),
          );
          return;
        }
        const reply = this.onControl
          ? this.onControl(conn.windowKey, req.line)
          : JSON.stringify({ ok: true });
        sock.write(encodeFrame(encodeReply({ kind: "control", id: req.id, reply })));
        return;
      }
      default:
        return;
    }
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    fs.rmSync(this.tmpDir, { recursive: true, force: true });
  }
}

function makeBaseWindowState(
  paneId: bigint,
  extra?: Partial<MockWindowState>,
): MockWindowState & { layout: Record<string, unknown> } {
  const numId = Number(paneId);
  return {
    revision: 1n,
    hasLocalWindow: true,
    layout: {
      spaces: [{ id: 1, name: "default", unknown_space_flag: "keep-me" }],
      space: 1,
      tabs: [
        {
          id: 2,
          space: 1,
          name: null,
          root: { Leaf: numId },
          focus: numId,
          zoomed: false,
          unknown_tab_meta: 42,
        },
      ],
      active: 2,
      panes: [{ id: numId, cwd: "/repo/main", command: null, unknown_pane_flag: true }],
      recent: [[1, 2]],
      unknown_root_key: "preserve-across-upgrades",
    },
    panes: new Map([
      [
        paneId,
        {
          pane: paneId,
          program: "/bin/zsh",
          args: ["-l"],
          cwd: "/repo/main",
          cols: 120,
          rows: 40,
          exited: undefined,
          keepOpen: false,
          title: "main-shell",
        },
      ],
    ]),
    ...extra,
  } as MockWindowState & { layout: Record<string, unknown> };
}

describe("TernMuxProvider socket discovery, create(), capabilities, and listPanes()", () => {
  test("resolves socket paths following Tern's exact platform & env precedence", () => {
    expect(
      resolveTernSocketPath({
        TERN_DAEMON_SOCKET: "/custom/daemon.sock",
        TERN_PANE_SOCKET: "/pane/daemon.sock",
      }),
    ).toBe("/custom/daemon.sock");

    expect(resolveTernSocketPath({ TERN_PANE_SOCKET: "/pane/daemon.sock" })).toBe(
      "/pane/daemon.sock",
    );

    // Absolute XDG_RUNTIME_DIR uses lowercase `tern`
    expect(
      defaultTernDaemonSocket({ XDG_RUNTIME_DIR: "/run/user/1000" }, { platform: "linux", homedir: "/home/alice" }),
    ).toBe("/run/user/1000/tern/daemon.sock");

    // Relative XDG_RUNTIME_DIR is ignored (matches Tern Env::runtime_dir)
    expect(
      defaultTernDaemonSocket(
        { XDG_RUNTIME_DIR: "relative/run", TERN_CONFIG_DIR: "/etc/tern-cfg" },
        { platform: "linux", homedir: "/home/alice" },
      ),
    ).toBe("/etc/tern-cfg/daemon.sock");

    // macOS fallback keeps capital `Tern` under Application Support
    expect(defaultTernDaemonSocket({}, { platform: "darwin", homedir: "/Users/alice" })).toBe(
      "/Users/alice/Library/Application Support/Tern/daemon.sock",
    );

    // Linux fallback uses XDG_CONFIG_HOME or ~/.config with lowercase `tern`
    expect(
      defaultTernDaemonSocket({ XDG_CONFIG_HOME: "/home/alice/.cfg" }, { platform: "linux", homedir: "/home/alice" }),
    ).toBe("/home/alice/.cfg/tern/daemon.sock");
    expect(defaultTernDaemonSocket({}, { platform: "linux", homedir: "/home/alice" })).toBe(
      "/home/alice/.config/tern/daemon.sock",
    );

    // Windows named pipe
    expect(
      defaultTernDaemonSocket({ USERNAME: "alice" }, { platform: "win32", homedir: "C:\\Users\\alice" }),
    ).toBe("\\\\.\\pipe\\tern-alice");
  });

  test("gates on Welcome.version >= 62, follows dragged panes across window keys, and rejects stale TERN_PANE", async () => {
    // Pre-CAS daemon (version 61) -> returns null
    const oldDaemon = await MockTernDaemon.start({
      version: 61,
      windows: { "": makeBaseWindowState(10n) },
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: oldDaemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      expect(mux).toBeNull();
    } finally {
      await oldDaemon.close();
    }

    // Dragged pane: TERN_WINDOW_KEY="" but pane 20 moved to window "2"
    const daemon = await MockTernDaemon.start({
      emitUnsolicitedEventBeforeInspect: true,
      windows: {
        "": makeBaseWindowState(10n),
        "2": makeBaseWindowState(20n),
      },
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "20",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      expect(mux).not.toBeNull();
      expect(mux!.name).toBe("tern");
      expect(mux!.capabilities).toEqual({
        nativeSplits: true,
        nativeFloats: false,
        focusById: true,
        focusDirection: true,
        nativeShell: true,
      });
      expect(await mux!.findCurrentPane()).toBe("20");

      // openFloat throws MuxUnsupportedError
      await expect(
        mux!.openFloat(["t3pane", "attach"], { widthCols: 100, heightRows: 30 }),
      ).rejects.toBeInstanceOf(MuxUnsupportedError);

      // Stale TERN_PANE not present in any window -> returns null
      const stale = await TernMuxProvider.create({
        TERN_PANE: "999",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      expect(stale).toBeNull();

      // Explicit --mux tern without TERN_PANE resolves active tab's focused live terminal pane
      const explicit = await TernMuxProvider.create({
        TERN_DAEMON_SOCKET: daemon.sockPath,
      });
      expect(explicit).not.toBeNull();
      expect(await explicit!.findCurrentPane()).toBe("10");
    } finally {
      await daemon.close();
    }
  });

  test("listPanes filters to live terminal panes and marks focus only on active session + active tab", async () => {
    const win = makeBaseWindowState(10n);
    // Add: (1) an exited terminal pane 11, (2) a PiP live pane 12, (3) a non-terminal browser block 13,
    // (4) a second inactive tab whose own remembered focus is pane 14
    win.layout = {
      spaces: [{ id: 1, name: "default" }],
      space: 1,
      tabs: [
        {
          id: 2,
          space: 1,
          name: null,
          root: { Split: { id: 90, axis: "Row", ratio: 0.5, a: { Leaf: 10 }, b: { Leaf: 11 } } },
          focus: 10,
          zoomed: false,
          pips: [
            {
              pane: 12,
              owner: 10,
              corner: "BottomRight",
              size: { w: 480, h: 280 },
              raised: 91,
            },
          ],
        },
        {
          id: 3,
          space: 1,
          name: "other",
          root: { Split: { id: 92, axis: "Row", ratio: 0.5, a: { Leaf: 13 }, b: { Leaf: 14 } } },
          focus: 14,
          zoomed: false,
        },
      ],
      active: 2,
      panes: [
        { id: 10, cwd: "/repo", command: null },
        { id: 11, cwd: "/repo", command: null },
        { id: 12, cwd: "/repo", command: null },
        { id: 13, cwd: "/repo", command: null, browser: "https://example.com" },
        { id: 14, cwd: "/repo", command: null },
      ],
      recent: [[1, 2]],
    };
    win.panes.set(11n, {
      pane: 11n,
      program: "/bin/false",
      args: [],
      cwd: "/repo",
      cols: 80,
      rows: 24,
      exited: 1,
      keepOpen: true,
      title: "crashed",
    });
    win.panes.set(12n, {
      pane: 12n,
      program: "/bin/zsh",
      args: [],
      cwd: "/repo",
      cols: 60,
      rows: 18,
      exited: undefined,
      keepOpen: false,
      title: "pip-shell",
    });
    win.panes.set(14n, {
      pane: 14n,
      program: "/bin/zsh",
      args: [],
      cwd: "/repo",
      cols: 120,
      rows: 40,
      exited: undefined,
      keepOpen: false,
      title: "bg-tab-shell",
    });

    const daemon = await MockTernDaemon.start({ windows: { "": win } });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      expect(mux).not.toBeNull();
      const panes = await mux!.listPanes();
      expect(panes).toEqual([
        { id: "10", focused: true, floating: false, title: "main-shell" },
        { id: "12", focused: false, floating: true, title: "pip-shell" },
        { id: "14", focused: false, floating: false, title: "bg-tab-shell" },
      ]);
    } finally {
      await daemon.close();
    }
  });
});

describe("TernMuxProvider openSplit() and openShell()", () => {
  test("creates atomic left/right/up/down splits with exact ratio, sizeCells fallback, focus control, and unknown-field preservation", async () => {
    const win = makeBaseWindowState(10n);
    (win.layout.tabs as Array<Record<string, unknown>>)[0]!.zoomed = true;
    const daemon = await MockTernDaemon.start({ windows: { "": win } });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });

      // Left split at ratio 0.22, focus: false (sidebar)
      const sidebarId = await mux!.openSplit(["/bin/t3pane", "attach", "--surface", "sidebar"], {
        direction: "left",
        originPaneId: "10",
        sizeCells: 32,
        ratio: 0.22,
        focus: false,
      });
      const sidebarNum = Number(sidebarId);
      expect(sidebarNum).toBeGreaterThan(0);
      expect(daemon.spawned[0]).toEqual({
        pane: BigInt(sidebarId),
        cwd: "/repo/main",
        program: "/bin/t3pane",
        args: ["attach", "--surface", "sidebar"],
        keepOpen: false,
      });

      const tabAfterLeft = (win.layout.tabs as Array<Record<string, unknown>>)[0]!;
      expect(tabAfterLeft.zoomed).toBe(false);
      expect(tabAfterLeft.focus).toBe(10); // focus: false leaves origin focused
      expect(tabAfterLeft.unknown_tab_meta).toBe(42);
      expect(win.layout.unknown_root_key).toBe("preserve-across-upgrades");
      expect((win.layout.spaces as Array<Record<string, unknown>>)[0]!.unknown_space_flag).toBe("keep-me");
      const rootAfterLeft = tabAfterLeft.root as { Split: { axis: string; ratio: number; a: { Leaf: number }; b: { Leaf: number } } };
      expect(rootAfterLeft.Split.axis).toBe("Row");
      expect(rootAfterLeft.Split.ratio).toBeCloseTo(0.22, 4);
      expect(rootAfterLeft.Split.a).toEqual({ Leaf: sidebarNum });
      expect(rootAfterLeft.Split.b).toEqual({ Leaf: 10 });

      // Right split with ratio 0.42, focus: true -> child a gets 0.58, focus moves to new pane
      const diffId = await mux!.openSplit(["/bin/t3pane", "attach", "--surface", "diff"], {
        direction: "right",
        originPaneId: "10",
        ratio: 0.42,
        focus: true,
      });
      const diffNum = Number(diffId);
      const tabAfterRight = (win.layout.tabs as Array<Record<string, unknown>>)[0]!;
      expect(tabAfterRight.focus).toBe(diffNum);
      expect(win.layout.reveal).toBe(diffNum);
      const rightSplit = (
        tabAfterRight.root as {
          Split: { b: { Split: { axis: string; ratio: number; a: { Leaf: number }; b: { Leaf: number } } } };
        }
      ).Split.b.Split;
      expect(rightSplit.axis).toBe("Row");
      expect(rightSplit.ratio).toBeCloseTo(0.58, 4);
      expect(rightSplit.a).toEqual({ Leaf: 10 });
      expect(rightSplit.b).toEqual({ Leaf: diffNum });

      // Up split using sizeCells without ratio (10 / 40 rows = 0.25)
      const upId = await mux!.openSplit(["/bin/t3pane", "attach", "--surface", "logs"], {
        direction: "up",
        originPaneId: "10",
        sizeCells: 10,
        focus: false,
      });
      const upSplit = (
        (win.layout.tabs as Array<Record<string, unknown>>)[0]!.root as {
          Split: { b: { Split: { a: { Split: { axis: string; ratio: number; a: { Leaf: number }; b: { Leaf: number } } } } } };
        }
      ).Split.b.Split.a.Split;
      expect(upSplit.axis).toBe("Column");
      expect(upSplit.ratio).toBeCloseTo(0.25, 4);
      expect(upSplit.a).toEqual({ Leaf: Number(upId) });
      expect(upSplit.b).toEqual({ Leaf: 10 });
    } finally {
      await daemon.close();
    }
  });

  test("openShell passes empty program so Tern spawns its configured login_shell in cwd", async () => {
    const win = makeBaseWindowState(10n);
    const daemon = await MockTernDaemon.start({ windows: { "": win } });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      const shellId = await mux!.openShell("/repo/worktree-a", {
        direction: "down",
        originPaneId: "10",
        ratio: 0.32,
      });
      expect(daemon.spawned[0]).toEqual({
        pane: BigInt(shellId),
        cwd: "/repo/worktree-a",
        program: "",
        args: [],
        keepOpen: false,
      });
      const tab = (win.layout.tabs as Array<Record<string, unknown>>)[0]!;
      expect(tab.focus).toBe(Number(shellId)); // openShell defaults to focus: true
      const root = tab.root as { Split: { axis: string; ratio: number; a: { Leaf: number }; b: { Leaf: number } } };
      expect(root.Split.axis).toBe("Column");
      expect(root.Split.ratio).toBeCloseTo(0.68, 4);
      expect(root.Split.a).toEqual({ Leaf: 10 });
      expect(root.Split.b).toEqual({ Leaf: Number(shellId) });
    } finally {
      await daemon.close();
    }
  });

  test("rejects Workplane, fullscreen plugin, and PiP origins before spawning", async () => {
    const win = makeBaseWindowState(10n);
    win.layout = {
      spaces: [{ id: 1, name: "default" }],
      space: 1,
      tabs: [
        {
          id: 2,
          space: 1,
          name: "workplane",
          root: { Leaf: 10 },
          focus: 10,
          zoomed: false,
          sheets: [{ pane: 11, at: { x: 0, y: 0 }, raised: 1 }],
        },
        {
          id: 3,
          space: 1,
          name: "plugin",
          root: { Leaf: 12 },
          focus: 12,
          zoomed: false,
          pips: [{ pane: 13, owner: 12, corner: "TopRight", size: { w: 400, h: 250 }, raised: 2 }],
        },
      ],
      active: 2,
      panes: [
        { id: 10, cwd: "/repo", command: null, workplane: {} },
        { id: 12, cwd: "/repo", command: null, plugin: { fullscreen: true } },
        { id: 13, cwd: "/repo", command: null },
      ],
      recent: [[1, 2]],
    };
    win.panes.set(12n, {
      pane: 12n,
      program: "plugin",
      args: [],
      cwd: "/repo",
      cols: 100,
      rows: 30,
      exited: undefined,
      keepOpen: false,
      title: "plugin",
    });
    win.panes.set(13n, {
      pane: 13n,
      program: "/bin/zsh",
      args: [],
      cwd: "/repo",
      cols: 60,
      rows: 20,
      exited: undefined,
      keepOpen: false,
      title: "pip",
    });

    const daemon = await MockTernDaemon.start({ windows: { "": win } });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      await expect(
        mux!.openSplit(["/bin/true"], { direction: "right", originPaneId: "10" }),
      ).rejects.toThrow(/workplane/i);
      await expect(
        mux!.openSplit(["/bin/true"], { direction: "right", originPaneId: "12" }),
      ).rejects.toThrow(/fullscreen plugin/i);
      await expect(
        mux!.openSplit(["/bin/true"], { direction: "right", originPaneId: "13" }),
      ).rejects.toThrow(/picture in picture|pip/i);
      expect(daemon.spawned).toHaveLength(0);
    } finally {
      await daemon.close();
    }
  });

  test("retries SwapLayout on CAS conflict, surfaces Spawn Failed at fence, and abandons spawned pane on CAS failure", async () => {
    const win = makeBaseWindowState(10n);
    const daemon = await MockTernDaemon.start({
      windows: { "": win },
      conflictSwapsRemaining: 2,
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      // Succeeds after 2 CAS conflicts
      const created = await mux!.openSplit(["/bin/true"], {
        direction: "right",
        originPaneId: "10",
        ratio: 0.3,
      });
      expect(Number(created)).toBeGreaterThan(0);
      expect(daemon.killed).toHaveLength(0);
    } finally {
      await daemon.close();
    }

    // Spawn Reply::Failed caught at fence Inspect
    const failSpawnDaemon = await MockTernDaemon.start({
      windows: { "": makeBaseWindowState(10n) },
      failNextSpawn: "exec ENOENT",
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: failSpawnDaemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      await expect(
        mux!.openSplit(["/no/such/bin"], { direction: "right", originPaneId: "10" }),
      ).rejects.toThrow(/exec ENOENT/);
    } finally {
      await failSpawnDaemon.close();
    }

    // Infinite CAS conflicts -> times out/exhausts retries and sends Kill to abandon spawned pane
    const abandonDaemon = await MockTernDaemon.start({
      windows: { "": makeBaseWindowState(10n) },
      conflictSwapsRemaining: 100,
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: abandonDaemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      await expect(
        mux!.openSplit(["/bin/true"], { direction: "right", originPaneId: "10" }),
      ).rejects.toThrow(/conflict|swap/i);
      expect(abandonDaemon.spawned).toHaveLength(1);
      expect(abandonDaemon.killed).toEqual([abandonDaemon.spawned[0]!.pane]);
    } finally {
      await abandonDaemon.close();
    }
  });
});

describe("TernMuxProvider focusPane(), closePane(), and focusDirection()", () => {
  test("focusPane switches tabs/spaces, unstashes PiPs, preserves zoom for owner<->PiP, and throws on missing pane", async () => {
    const win = makeBaseWindowState(10n);
    win.layout = {
      spaces: [
        { id: 1, name: "one" },
        { id: 2, name: "two" },
      ],
      space: 1,
      tabs: [
        {
          id: 2,
          space: 1,
          name: "t1",
          root: { Split: { id: 90, axis: "Row", ratio: 0.5, a: { Leaf: 10 }, b: { Leaf: 11 } } },
          focus: 10,
          zoomed: true,
          pips: [
            {
              pane: 12,
              owner: 10,
              corner: "BottomRight",
              size: { w: 480, h: 280 },
              stashed: "Right",
              raised: 5,
            },
          ],
        },
        {
          id: 3,
          space: 2,
          name: "t2",
          root: { Leaf: 20 },
          focus: 20,
          zoomed: false,
        },
      ],
      active: 2,
      panes: [
        { id: 10, cwd: "/repo", command: null },
        { id: 11, cwd: "/repo", command: null },
        { id: 12, cwd: "/repo", command: null },
        { id: 20, cwd: "/repo", command: null },
      ],
      recent: [[1, 2]],
    };

    const daemon = await MockTernDaemon.start({ windows: { "": win } });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });

      // Focus PiP owned by currently zoomed pane 10 -> unstashes PiP & preserves zoomed: true
      await mux!.focusPane("12");
      let tab0 = (win.layout.tabs as Array<Record<string, unknown>>)[0]!;
      expect(tab0.focus).toBe(12);
      expect(tab0.zoomed).toBe(true);
      expect((tab0.pips as Array<Record<string, unknown>>)[0]!.stashed).toBeNull();
      expect(win.layout.reveal).toBe(12);

      // Focus sibling leaf 11 -> unzooms tab
      await mux!.focusPane("11");
      tab0 = (win.layout.tabs as Array<Record<string, unknown>>)[0]!;
      expect(tab0.focus).toBe(11);
      expect(tab0.zoomed).toBe(false);

      // Focus pane 20 in space 2 / tab 3 -> switches space, active tab, and recent
      await mux!.focusPane("20");
      expect(win.layout.space).toBe(2);
      expect(win.layout.active).toBe(3);
      expect(win.layout.reveal).toBe(20);
      expect(win.layout.recent).toEqual([
        [1, 2],
        [2, 3],
      ]);

      // Missing or malformed pane throws so SurfaceManager can recreate stale surfaces
      await expect(mux!.focusPane("9999")).rejects.toThrow(/not found/i);
      await expect(mux!.focusPane("not-a-number")).rejects.toThrow(/invalid/i);
    } finally {
      await daemon.close();
    }
  });

  test("closePane collapses splits, rebinds owned PiPs, promotes PiP or removes empty tab, flushes Kill, and is idempotent", async () => {
    const win = makeBaseWindowState(10n);
    win.layout = {
      spaces: [{ id: 1, name: "default" }],
      space: 1,
      tabs: [
        {
          id: 2,
          space: 1,
          name: "main",
          root: { Split: { id: 90, axis: "Row", ratio: 0.3, a: { Leaf: 10 }, b: { Leaf: 11 } } },
          focus: 10,
          zoomed: false,
          pips: [
            { pane: 12, owner: 10, corner: "TopRight", size: { w: 400, h: 250 }, raised: 10 },
          ],
        },
        {
          id: 3,
          space: 1,
          name: "solo",
          root: { Leaf: 20 },
          focus: 20,
          zoomed: false,
        },
      ],
      active: 2,
      panes: [
        { id: 10, cwd: "/repo", command: null },
        { id: 11, cwd: "/repo", command: null },
        { id: 12, cwd: "/repo", command: null },
        { id: 20, cwd: "/repo", command: null },
      ],
      recent: [[1, 2]],
      reveal: 10,
    };
    for (const id of [11n, 12n, 20n, 30n]) {
      win.panes.set(id, {
        pane: id,
        program: "/bin/zsh",
        args: [],
        cwd: "/repo",
        cols: 80,
        rows: 24,
        exited: undefined,
        keepOpen: false,
        title: `p${id}`,
      });
    }

    const daemon = await MockTernDaemon.start({ windows: { "": win } });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: daemon.sockPath,
        TERN_WINDOW_KEY: "",
      });

      // Close pane 10 (owner of PiP 12) -> root collapses to Leaf 11, PiP 12 rebinds owner to 11, Kill sent
      await mux!.closePane("10");
      let tab2 = (win.layout.tabs as Array<Record<string, unknown>>)[0]!;
      expect(tab2.root).toEqual({ Leaf: 11 });
      expect(tab2.focus).toBe(11);
      expect((tab2.pips as Array<Record<string, unknown>>)[0]!.owner).toBe(11);
      expect(win.layout.reveal).toBeNull();
      expect(daemon.killed).toContain(10n);

      // Close last leaf 11 in tab 2 while PiP 12 exists -> promotes PiP 12 to root Leaf
      await mux!.closePane("11");
      tab2 = (win.layout.tabs as Array<Record<string, unknown>>)[0]!;
      expect(tab2.root).toEqual({ Leaf: 12 });
      expect(tab2.pips).toEqual([]);
      expect(tab2.focus).toBe(12);
      expect(daemon.killed).toContain(11n);

      // Close solo leaf 20 in tab 3 -> removes tab 3
      await mux!.closePane("20");
      expect((win.layout.tabs as Array<Record<string, unknown>>).map((t) => t.id)).toEqual([2]);
      expect(daemon.killed).toContain(20n);

      // Close orphan pane 30 (present in Inspect.panes but absent from Structure) -> kills orphan silently
      await mux!.closePane("30");
      expect(daemon.killed).toContain(30n);

      // Already-gone pane & malformed ID -> silent no-op
      await mux!.closePane("9999");
      await mux!.closePane("bad-id");
    } finally {
      await daemon.close();
    }
  });

  test("focusDirection uses Request::Control when a local window is attached and falls back to split-tree geometry when headless", async () => {
    // 1. Local window attached -> sends Request::Control
    const localWin = makeBaseWindowState(10n);
    const localDaemon = await MockTernDaemon.start({ windows: { "": localWin } });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: localDaemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      await mux!.focusDirection("right");
      expect(localDaemon.controls).toEqual([{ windowKey: "", line: "focus right" }]);
    } finally {
      await localDaemon.close();
    }

    // 2. Headless / remote (no local window) -> falls back to Structure split-tree neighbor via SwapLayout
    const headlessWin = makeBaseWindowState(10n, { hasLocalWindow: false });
    headlessWin.layout = {
      spaces: [{ id: 1, name: "default" }],
      space: 1,
      tabs: [
        {
          id: 2,
          space: 1,
          name: "main",
          // [ 10 (0..0.25) | [ 11 (top 0.6) / 12 (bottom 0.4) ] (0.25..1.0) ]
          root: {
            Split: {
              id: 90,
              axis: "Row",
              ratio: 0.25,
              a: { Leaf: 10 },
              b: {
                Split: {
                  id: 91,
                  axis: "Column",
                  ratio: 0.6,
                  a: { Leaf: 11 },
                  b: { Leaf: 12 },
                },
              },
            },
          },
          focus: 10,
          zoomed: false,
        },
      ],
      active: 2,
      panes: [
        { id: 10, cwd: "/repo", command: null },
        { id: 11, cwd: "/repo", command: null },
        { id: 12, cwd: "/repo", command: null },
      ],
      recent: [[1, 2]],
    };
    const headlessDaemon = await MockTernDaemon.start({ windows: { "": headlessWin } });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: headlessDaemon.sockPath,
        TERN_WINDOW_KEY: "",
      });

      // Left from leftmost pane 10 -> edge no-op (no wrap)
      await mux!.focusDirection("left");
      expect((headlessWin.layout.tabs as Array<Record<string, unknown>>)[0]!.focus).toBe(10);

      // Right from 10 -> largest vertical overlap neighbor is 11 (0.6 vs 0.4)
      await mux!.focusDirection("right");
      expect((headlessWin.layout.tabs as Array<Record<string, unknown>>)[0]!.focus).toBe(11);

      // Down from 11 -> 12
      await mux!.focusDirection("down");
      expect((headlessWin.layout.tabs as Array<Record<string, unknown>>)[0]!.focus).toBe(12);

      // Left from 12 -> back to 10
      await mux!.focusDirection("left");
      expect((headlessWin.layout!.tabs as Array<Record<string, unknown>>)[0]!.focus).toBe(10);
    } finally {
      await headlessDaemon.close();
    }
  });

  test("preserves coalesced partial frames after Welcome, cleans up Spawn on fence Inspect error, handles missing layout in closePane, guards cross-daemon window key, and re-follows mid-session drags", async () => {
    // 1. ProtoReader rejects >32-bit length varints & field 0; parseTernStructure rejects arrays
    const overflowReader = new ProtoReader(Buffer.from([0x80, 0x80, 0x80, 0x80, 0x10])); // 1 << 32
    expect(() => overflowReader.readVarintNum()).toThrow(/uint32 overflow/i);
    expect(() => decodeReply(Buffer.from([0x02, 0x00]))).toThrow(/field number 0/i);
    expect(parseTernStructure("[]")).toBeNull();

    // 2. Coalesced partial Event frame written in same chunk as Welcome does not desync framing
    const coalescedDaemon = await MockTernDaemon.start({
      windows: { "": makeBaseWindowState(10n) },
      coalescePartialEventWithWelcome: true,
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: coalescedDaemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      expect(mux).not.toBeNull();
      const panes = await mux!.listPanes();
      expect(panes.map((p) => p.id)).toEqual(["10"]);
    } finally {
      await coalescedDaemon.close();
    }

    // 3. Post-Spawn fence Inspect error abandons spawned pane via Kill
    const fenceFailDaemon = await MockTernDaemon.start({
      windows: { "": makeBaseWindowState(10n) },
      failInspectAfterSpawn: "transient inspect failure",
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: fenceFailDaemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      await expect(
        mux!.openSplit(["/bin/true"], { direction: "right", originPaneId: "10" }),
      ).rejects.toThrow(/transient inspect failure/);
      expect(fenceFailDaemon.spawned).toHaveLength(1);
      expect(fenceFailDaemon.killed).toEqual([fenceFailDaemon.spawned[0]!.pane]);
    } finally {
      await fenceFailDaemon.close();
    }

    // 4. closePane succeeds silently when layout is absent (kills orphan if live, no-ops if absent)
    const emptyLayoutWin: MockWindowState = {
      revision: 0n,
      layout: undefined,
      hasLocalWindow: true,
      panes: new Map([
        [
          55n,
          {
            pane: 55n,
            program: "/bin/zsh",
            args: [],
            cwd: "/repo",
            cols: 80,
            rows: 24,
            exited: undefined,
            keepOpen: false,
            title: "orphan",
          },
        ],
      ]),
    };
    const emptyLayoutDaemon = await MockTernDaemon.start({ windows: { "": emptyLayoutWin } });
    try {
      const mux = await TernMuxProvider.create({ TERN_DAEMON_SOCKET: emptyLayoutDaemon.sockPath });
      expect(mux).not.toBeNull();
      await mux!.closePane("55");
      expect(emptyLayoutDaemon.killed).toEqual([55n]);
      await mux!.closePane("999"); // already gone with no layout -> silent no-op
    } finally {
      await emptyLayoutDaemon.close();
    }

    // 5. Cross-daemon TERN_DAEMON_SOCKET ignores BOTH outer TERN_PANE and outer TERN_WINDOW_KEY
    const targetDaemon = await MockTernDaemon.start({
      windows: {
        "": makeBaseWindowState(77n),
        "2": makeBaseWindowState(88n),
      },
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_DAEMON_SOCKET: targetDaemon.sockPath,
        TERN_PANE_SOCKET: "/other/daemon.sock",
        TERN_PANE: "999",
        TERN_WINDOW_KEY: "2",
      });
      expect(mux).not.toBeNull();
      // Connected to window "" (not outer daemon's "2") and resolved its active pane 77
      expect(await mux!.findCurrentPane()).toBe("77");
    } finally {
      await targetDaemon.close();
    }

    // 6. Mid-session pane drag from window "" to window "2": listPanes & focusDirection re-follow!
    const dragWin1 = makeBaseWindowState(10n);
    const dragWin2 = makeBaseWindowState(20n);
    const dragDaemon = await MockTernDaemon.start({
      windows: { "": dragWin1, "2": dragWin2 },
    });
    try {
      const mux = await TernMuxProvider.create({
        TERN_PANE: "10",
        TERN_PANE_SOCKET: dragDaemon.sockPath,
        TERN_WINDOW_KEY: "",
      });
      expect(mux).not.toBeNull();

      // Simulate user dragging pane 10 from window "" into window "2" mid-session
      const movedPaneInfo = dragWin1.panes.get(10n)!;
      dragWin1.panes.delete(10n);
      dragWin1.layout = {
        spaces: [{ id: 1, name: "default" }],
        space: 1,
        tabs: [{ id: 2, space: 1, name: null, root: { Leaf: 99 }, focus: 99, zoomed: false }],
        active: 2,
        panes: [{ id: 99, cwd: "/other", command: null }],
        recent: [[1, 2]],
      };
      dragWin2.panes.set(10n, movedPaneInfo);
      dragWin2.layout = {
        spaces: [{ id: 1, name: "default" }],
        space: 1,
        tabs: [
          {
            id: 4,
            space: 1,
            name: null,
            root: { Split: { id: 90, axis: "Row", ratio: 0.5, a: { Leaf: 20 }, b: { Leaf: 10 } } },
            focus: 10,
            zoomed: false,
          },
        ],
        active: 4,
        panes: [
          { id: 20, cwd: "/repo", command: null },
          { id: 10, cwd: "/repo/main", command: null },
        ],
        recent: [[1, 4]],
      };

      const panesAfterDrag = await mux!.listPanes();
      expect(panesAfterDrag.map((p) => p.id)).toEqual(["20", "10"]);

      await mux!.focusDirection("left");
      expect(dragDaemon.controls).toEqual([{ windowKey: "2", line: "focus left" }]);
    } finally {
      await dragDaemon.close();
    }
  });
});
