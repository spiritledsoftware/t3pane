import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  FrameDecoder,
  FrameType,
  decodeResizePayload,
  encodeFrame,
  encodeResizeFrame,
} from "../src/attach/protocol.ts";
import { sendUnixJsonRpc } from "../src/mux/exec.ts";

// --- Model 1: FrameDecoder buffer-reuse & resize edge cases ---

type ResizeDimInput = number | "nan" | "inf" | "-inf";

function resolveResizeDim(dim: ResizeDimInput): number {
  if (dim === "nan") return Number.NaN;
  if (dim === "inf") return Number.POSITIVE_INFINITY;
  if (dim === "-inf") return Number.NEGATIVE_INFINITY;
  return dim;
}

type FrameAct =
  | { op: "push-reused-chunk"; payload: string; splitAt: number }
  | { op: "resize-roundtrip"; cols: ResizeDimInput; rows: ResizeDimInput }
  | { op: "reset" };

type FrameReply =
  | { readonly op: "push-reused-chunk"; readonly expected: string; readonly decoded: string | null; readonly count: number }
  | { readonly op: "resize-roundtrip"; readonly cols: number; readonly rows: number }
  | { readonly op: "reset" };

const frameHost = host<FrameDecoder, FrameAct, FrameReply, null>({
  open: () => new FrameDecoder(),
  act(decoder, a): FrameReply {
    switch (a.op) {
      case "push-reused-chunk": {
        const wire = encodeFrame(FrameType.OUTPUT, a.payload);
        const cut = Math.max(1, Math.min(wire.length - 1, a.splitAt));
        const sharedBuf = Buffer.alloc(wire.length);
        wire.copy(sharedBuf, 0, 0, cut);
        const firstSlice = sharedBuf.subarray(0, cut);
        const f1 = decoder.push(firstSlice);
        // Simulate caller / socket pool reusing the buffer for the next read
        sharedBuf.fill(0xff);
        const rest = Buffer.from(wire.subarray(cut));
        const f2 = decoder.push(rest);
        const all = [...f1, ...f2];
        return {
          op: a.op,
          expected: a.payload,
          decoded: all.length === 1 ? all[0]!.payload.toString("utf8") : null,
          count: all.length,
        };
      }
      case "resize-roundtrip": {
        const wire = encodeResizeFrame(resolveResizeDim(a.cols), resolveResizeDim(a.rows));
        const frames = decoder.push(wire);
        const decoded = frames[0] ? decodeResizePayload(frames[0].payload) : { cols: 0, rows: 0 };
        return { op: a.op, cols: decoded.cols, rows: decoded.rows };
      }
      case "reset":
        decoder.reset();
        return { op: a.op };
    }
  },
  observe: () => null,
});

export const frameDecoderTest = test<FrameAct, undefined, { f: typeof frameHost }>({
  id: "protocol-frame-decoder",
  maxSteps: 8,
  hosts: { f: frameHost },
  choices(): Choice<FrameAct>[] {
    return [
      choice<FrameAct>({ op: "push-reused-chunk", payload: "hello-world", splitAt: 3 }, 2),
      choice<FrameAct>({ op: "push-reused-chunk", payload: "frame-body", splitAt: 7 }, 2),
      choice<FrameAct>({ op: "resize-roundtrip", cols: 80, rows: 24 }),
      choice<FrameAct>({ op: "resize-roundtrip", cols: 0, rows: -5 }),
      choice<FrameAct>({ op: "resize-roundtrip", cols: "nan", rows: 24 }, 2),
      choice<FrameAct>({ op: "resize-roundtrip", cols: "inf", rows: "-inf" }, 2),
      choice<FrameAct>({ op: "reset" }),
    ];
  },
  act(w, a) {
    w.hosts.f.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as FrameReply;
    if (r.op === "push-reused-chunk") {
      expect(r.count, "reused-chunk-frame-count").toEqual(1);
      expect(r.decoded, "reused-chunk-payload-intact").toEqual(r.expected);
    } else if (r.op === "resize-roundtrip") {
      assert(
        r.cols >= 1 && r.rows >= 1,
        "resize-dimensions-positive",
        `decoded invalid resize dimensions cols=${r.cols} rows=${r.rows}`,
      );
    }
  },
});

// --- Model 2: sendUnixJsonRpc chunked multi-byte UTF-8 framing ---

type RpcAct =
  | { op: "rpc"; text: string; splitByte: number; trailingNewline: boolean };

interface RpcReply {
  readonly expected: string;
  readonly received: string | null;
  readonly error?: string;
}

interface RpcApp {
  readonly tmpDir: string;
  readonly sockPath: string;
  readonly server: net.Server;
  nextResponse: { text: string; splitByte: number; trailingNewline: boolean };
}

const rpcHost = host<RpcApp, RpcAct, RpcReply, null>({
  async open() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-tear-rpc-"));
    const sockPath = path.join(tmpDir, "rpc.sock");
    const app: RpcApp = {
      tmpDir,
      sockPath,
      server: null as unknown as net.Server,
      nextResponse: { text: "ok", splitByte: 0, trailingNewline: true },
    };
    const server = net.createServer((sock) => {
      sock.once("data", () => {
        const suffix = app.nextResponse.trailingNewline ? "\n" : "";
        const line = Buffer.from(`${JSON.stringify({ text: app.nextResponse.text })}${suffix}`, "utf8");
        const cut = app.nextResponse.splitByte;
        if (cut > 0 && cut < line.length) {
          sock.write(line.subarray(0, cut));
          setTimeout(() => {
            if (!sock.destroyed) sock.end(line.subarray(cut));
          }, 5);
        } else {
          sock.end(line);
        }
      });
    });
    (app as { server: net.Server }).server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(sockPath, () => resolve());
    });
    return app;
  },
  async act(app, a): Promise<RpcReply> {
    app.nextResponse = {
      text: a.text,
      splitByte: a.splitByte,
      trailingNewline: a.trailingNewline,
    };
    try {
      const res = await sendUnixJsonRpc<{ text: string }>(app.sockPath, { id: 1 }, 1000);
      return { expected: a.text, received: res.text };
    } catch (err) {
      return { expected: a.text, received: null, error: String(err) };
    }
  },
  observe: () => null,
  async close(app) {
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    try {
      fs.rmSync(app.tmpDir, { recursive: true, force: true });
    } catch {}
  },
});

export const unixJsonRpcTest = test<RpcAct, undefined, { r: typeof rpcHost }>({
  id: "unix-json-rpc-utf8",
  maxSteps: 6,
  hosts: { r: rpcHost },
  choices(): Choice<RpcAct>[] {
    // '{"text":"🚀"}' -> UTF-8 bytes of 🚀 start at byte index 9 (4 bytes: 9,10,11,12)
    return [
      choice<RpcAct>({ op: "rpc", text: "plain-ascii", splitByte: 5, trailingNewline: true }),
      choice<RpcAct>({ op: "rpc", text: "🚀", splitByte: 10, trailingNewline: true }, 2),
      choice<RpcAct>({ op: "rpc", text: "café 日本語", splitByte: 13, trailingNewline: true }, 2),
      choice<RpcAct>({ op: "rpc", text: "🚀 café", splitByte: 10, trailingNewline: false }, 2),
    ];
  },
  act(w, a) {
    w.hosts.r.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as RpcReply;
    assert(!r.error, "rpc-no-error", `RPC failed: ${r.error}`);
    expect(r.received, "rpc-utf8-roundtrip").toEqual(r.expected);
  },
});
