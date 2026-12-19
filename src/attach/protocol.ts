/**
 * Binary length-prefixed framing for the `t3pane` daemon <-> `t3pane attach` Unix socket.
 *
 * ZERO external dependencies (Node/Bun built-ins only) so `t3pane attach` boots in ~60ms.
 *
 * Frame layout:
 *   [type: uint8][length: uint32be][payload: Buffer(length)]
 */

export const FrameType = {
  HELLO: 0x01,
  INPUT: 0x02,
  RESIZE: 0x03,
  OUTPUT: 0x04,
  DETACH: 0x05,
  CLOSE: 0x06,
  CONTROL: 0x07,
  CONTROL_REPLY: 0x08,
  EXEC_EXTERNAL: 0x09,
  EXEC_RESULT: 0x0a,
} as const;

export type FrameTypeCode = (typeof FrameType)[keyof typeof FrameType];

export interface HelloPayload {
  readonly surfaceId: string;
  readonly cols: number;
  readonly rows: number;
  readonly pid: number;
  readonly env: Readonly<Record<string, string>>;
  readonly ttyPath?: string;
}

export interface ClosePayload {
  readonly code?: number;
  readonly reason?: string;
}

export interface DetachPayload {
  readonly reason?: string;
}

export interface ExecExternalPayload {
  readonly id: string;
  readonly argv: ReadonlyArray<string>;
  readonly cwd?: string;
}

export interface ExecResultPayload {
  readonly id: string;
  readonly exitCode: number;
  readonly error?: string;
}

export type ControlRequest =
  | { readonly action: "ping" }
  | { readonly action: "status" }
  | { readonly action: "list-surfaces" }
  | {
      readonly action: "open-surface";
      readonly kind: string;
      readonly params?: Record<string, string>;
      readonly floating?: boolean;
    }
  | { readonly action: "focus-surface"; readonly surfaceId: string }
  | { readonly action: "close-surface"; readonly surfaceId: string }
  | { readonly action: "detach" }
  | { readonly action: "quit" }
  | {
      readonly action: "reattach";
      readonly originPaneId?: string;
      readonly mux?: string;
    };

export interface ControlReply {
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
}

export interface DecodedFrame {
  readonly type: FrameTypeCode;
  readonly payload: Buffer;
}

const HEADER_BYTES = 5;
const MAX_FRAME_BYTES = 16 * 1024 * 1024; // 16 MiB safety cap

export function encodeFrame(type: FrameTypeCode, payload: Buffer | Uint8Array | string = ""): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
  const frame = Buffer.allocUnsafe(HEADER_BYTES + body.length);
  frame.writeUInt8(type, 0);
  frame.writeUInt32BE(body.length, 1);
  if (body.length > 0) {
    body.copy(frame, HEADER_BYTES);
  }
  return frame;
}

export function encodeJsonFrame(type: FrameTypeCode, value: unknown): Buffer {
  return encodeFrame(type, JSON.stringify(value));
}

export function encodeResizeFrame(cols: number, rows: number): Buffer {
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt16BE(Math.max(1, Math.min(65535, Math.floor(cols))), 0);
  buf.writeUInt16BE(Math.max(1, Math.min(65535, Math.floor(rows))), 2);
  return encodeFrame(FrameType.RESIZE, buf);
}

export function decodeResizePayload(payload: Buffer): { cols: number; rows: number } {
  if (payload.length < 4) {
    return { cols: 80, rows: 24 };
  }
  return {
    cols: payload.readUInt16BE(0),
    rows: payload.readUInt16BE(2),
  };
}

export function decodeJsonPayload<T>(payload: Buffer): T {
  return JSON.parse(payload.toString("utf8")) as T;
}

/**
 * Incremental streaming decoder for length-prefixed binary frames.
 */
export class FrameDecoder {
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);

  push(chunk: Buffer | Uint8Array): DecodedFrame[] {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (incoming.length === 0) return [];
    this.buffer = this.buffer.length === 0 ? incoming : Buffer.concat([this.buffer, incoming]);

    const frames: DecodedFrame[] = [];
    let offset = 0;

    while (this.buffer.length - offset >= HEADER_BYTES) {
      const type = this.buffer.readUInt8(offset) as FrameTypeCode;
      const length = this.buffer.readUInt32BE(offset + 1);
      if (length > MAX_FRAME_BYTES) {
        this.buffer = Buffer.alloc(0);
        throw new Error(`Protocol frame exceeds max length (${length} bytes)`);
      }
      const total = HEADER_BYTES + length;
      if (this.buffer.length - offset < total) {
        break;
      }
      const payload = Buffer.from(this.buffer.subarray(offset + HEADER_BYTES, offset + total));
      frames.push({ type, payload });
      offset += total;
    }

    if (offset > 0) {
      this.buffer =
        offset === this.buffer.length
          ? Buffer.alloc(0)
          : Buffer.from(this.buffer.subarray(offset));
    }

    return frames;
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
  }
}
