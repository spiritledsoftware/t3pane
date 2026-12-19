import { describe, expect, test } from "bun:test";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  decodeResizePayload,
  encodeFrame,
  encodeJsonFrame,
  encodeResizeFrame,
} from "../src/attach/protocol.ts";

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
});
