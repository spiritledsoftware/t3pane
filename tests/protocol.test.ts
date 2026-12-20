import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { collectTerminalEnv } from "../src/attach/client.ts";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  decodeResizePayload,
  encodeFrame,
  encodeJsonFrame,
  encodeResizeFrame,
} from "../src/attach/protocol.ts";
import { sendUnixJsonRpc } from "../src/mux/exec.ts";

describe("attach binary protocol", () => {
  test("round-trips single and coalesced frames across arbitrary chunk splits", () => {
    const f1 = encodeJsonFrame(FrameType.HELLO, {
      surfaceId: "sidebar",
      cols: 32,
      rows: 40,
      pid: 1234,
      env: { TERM: "xterm-256color" },
    });
    const f2 = encodeFrame(FrameType.INPUT, Buffer.from("hello\x1b[A", "utf8"));
    const f3 = encodeResizeFrame(140, 52);
    const f4 = encodeFrame(FrameType.OUTPUT, Buffer.from("\x1b[2Jframe", "utf8"));

    const combined = Buffer.concat([f1, f2, f3, f4]);
    const decoder = new FrameDecoder();
    const decoded = [];

    // Feed 3 bytes at a time to stress header/body boundary reassembly
    for (let i = 0; i < combined.length; i += 3) {
      decoded.push(...decoder.push(combined.subarray(i, Math.min(combined.length, i + 3))));
    }

    expect(decoded.length).toBe(4);
    expect(decoded[0]!.type).toBe(FrameType.HELLO);
    expect(decodeJsonPayload<{ surfaceId: string }>(decoded[0]!.payload).surfaceId).toBe("sidebar");
    expect(decoded[1]!.type).toBe(FrameType.INPUT);
    expect(decoded[1]!.payload.toString("utf8")).toBe("hello\x1b[A");
    expect(decoded[2]!.type).toBe(FrameType.RESIZE);
    expect(decodeResizePayload(decoded[2]!.payload)).toEqual({ cols: 140, rows: 52 });
    expect(decoded[3]!.type).toBe(FrameType.OUTPUT);
    expect(decoded[3]!.payload.toString("utf8")).toBe("\x1b[2Jframe");
  });

  test("rejects oversized frame lengths safely", () => {
    const bad = Buffer.alloc(5);
    bad.writeUInt8(FrameType.OUTPUT, 0);
    bad.writeUInt32BE(32 * 1024 * 1024, 1);
    const decoder = new FrameDecoder();
    expect(() => decoder.push(bad)).toThrow(/exceeds max length/);
  });

  test("copies partial chunks so caller buffer reuse cannot corrupt buffered frames", () => {
    const wire = encodeFrame(FrameType.OUTPUT, "surface-output-payload");
    const splitPoints = [1, 3, 5, 9];

    for (const cut of splitPoints) {
      const decoder = new FrameDecoder();
      const shared = Buffer.alloc(wire.length);
      wire.copy(shared, 0, 0, cut);

      const first = decoder.push(shared.subarray(0, cut));
      expect(first).toEqual([]);

      // Simulate socket read buffer reuse overwriting the caller's chunk in place
      shared.fill(0xff);

      const rest = Buffer.from(wire.subarray(cut));
      const second = decoder.push(rest);
      expect(second.length).toBe(1);
      expect(second[0]!.type).toBe(FrameType.OUTPUT);
      expect(second[0]!.payload.toString("utf8")).toBe("surface-output-payload");
    }
  });

  test("copies unconsumed tail when a chunk has a complete frame plus a partial frame", () => {
    const f1 = encodeFrame(FrameType.INPUT, "first");
    const f2 = encodeFrame(FrameType.OUTPUT, "second-frame");
    const combined = Buffer.concat([f1, f2]);
    const cut = f1.length + 3; // full first frame + partial header of second

    const decoder = new FrameDecoder();
    const shared = Buffer.from(combined.subarray(0, cut));
    const first = decoder.push(shared);
    expect(first.length).toBe(1);
    expect(first[0]!.payload.toString("utf8")).toBe("first");

    // Mutate caller buffer after first push
    shared.fill(0xaa);

    const second = decoder.push(Buffer.from(combined.subarray(cut)));
    expect(second.length).toBe(1);
    expect(second[0]!.type).toBe(FrameType.OUTPUT);
    expect(second[0]!.payload.toString("utf8")).toBe("second-frame");
  });

  test("normalizes non-finite, non-positive, and zero resize dimensions to positive values", () => {
    const cases: Array<{ cols: number; rows: number; expected: { cols: number; rows: number } }> = [
      { cols: Number.NaN, rows: 24, expected: { cols: 80, rows: 24 } },
      { cols: 120, rows: Number.NaN, expected: { cols: 120, rows: 24 } },
      { cols: Number.POSITIVE_INFINITY, rows: Number.NEGATIVE_INFINITY, expected: { cols: 80, rows: 24 } },
      { cols: 0, rows: -5, expected: { cols: 1, rows: 1 } },
      { cols: 70000, rows: 99999, expected: { cols: 65535, rows: 65535 } },
    ];

    for (const c of cases) {
      const decoder = new FrameDecoder();
      const wire = encodeResizeFrame(c.cols, c.rows);
      const frames = decoder.push(wire);
      expect(frames.length).toBe(1);
      expect(decodeResizePayload(frames[0]!.payload)).toEqual(c.expected);
    }

    // Direct zero-valued wire payload also decodes to positive fallback dimensions
    const zeroPayload = Buffer.alloc(4, 0);
    expect(decodeResizePayload(zeroPayload)).toEqual({ cols: 80, rows: 24 });
    const halfZero = Buffer.alloc(4, 0);
    halfZero.writeUInt16BE(100, 0);
    expect(decodeResizePayload(halfZero)).toEqual({ cols: 100, rows: 24 });
  });
});

describe("sendUnixJsonRpc chunked UTF-8 decoding", () => {
  async function withChunkedRpcServer(
    responseBytes: Buffer,
    splitPoints: readonly number[],
    run: (sockPath: string) => Promise<void>,
  ): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3pane-rpc-utf8-"));
    const sockPath = path.join(tmpDir, "rpc.sock");
    const server = net.createServer((sock) => {
      sock.once("data", () => {
        const offsets = [0, ...splitPoints, responseBytes.length];
        let idx = 0;
        const sendNext = () => {
          if (sock.destroyed || idx >= offsets.length - 1) {
            if (!sock.destroyed) sock.end();
            return;
          }
          const slice = responseBytes.subarray(offsets[idx]!, offsets[idx + 1]!);
          idx++;
          if (idx < offsets.length - 1) {
            sock.write(slice);
            setTimeout(sendNext, 5);
          } else {
            sock.end(slice);
          }
        };
        sendNext();
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(sockPath, () => resolve());
    });

    try {
      await run(sockPath);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  test("decodes multi-byte UTF-8 split mid-codepoint across socket chunks with trailing newline", async () => {
    const text = "🚀 café 日本語 🎉";
    const wire = Buffer.from(`${JSON.stringify({ text })}\n`, "utf8");
    // Split directly inside the 4-byte 🚀 (starts at byte 9) and inside café / 日本語
    await withChunkedRpcServer(wire, [10, 11, 16, 20], async (sockPath) => {
      const res = await sendUnixJsonRpc<{ text: string }>(sockPath, { method: "ping" }, 2000);
      expect(res.text).toBe(text);
    });
  });

  test("decodes multi-byte UTF-8 split mid-codepoint when server closes without trailing newline", async () => {
    const text = "🚀 café 日本語";
    const wire = Buffer.from(JSON.stringify({ text }), "utf8");
    await withChunkedRpcServer(wire, [10, 16, 20], async (sockPath) => {
      const res = await sendUnixJsonRpc<{ text: string }>(sockPath, { method: "ping" }, 2000);
      expect(res.text).toBe(text);
    });
  });
});

describe("collectTerminalEnv", () => {
  test("forwards Tern env vars and preserves empty TERN_WINDOW_KEY for the first window", () => {
    const collected = collectTerminalEnv({
      TERM: "xterm-kitty",
      TERM_PROGRAM: "tern",
      TERM_PROGRAM_VERSION: "1.0.0",
      TERN_PANE: "42",
      TERN_PANE_SOCKET: "/tmp/tern/daemon.sock",
      TERN_WINDOW_KEY: "",
    });
    expect(collected).toEqual({
      TERM: "xterm-kitty",
      TERM_PROGRAM: "tern",
      TERM_PROGRAM_VERSION: "1.0.0",
      TERN_PANE: "42",
      TERN_PANE_SOCKET: "/tmp/tern/daemon.sock",
      TERN_WINDOW_KEY: "",
    });

    // When TERN_WINDOW_KEY is unset, it is omitted
    const withoutKey = collectTerminalEnv({ TERM: "xterm-kitty" });
    expect("TERN_WINDOW_KEY" in withoutKey).toBe(false);
  });
});
