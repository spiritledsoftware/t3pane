/**
 * Minimal zero-dependency proto3 wire codec & u32 LE framer for Tern's local daemon IPC
 * (`stencil-hq/tern` `app/tern/proto/daemon.proto`, `wire::VERSION = 88`).
 *
 * Covers only the client-side subset required by `TernMuxProvider`:
 *   Request: Hello(1), Spawn(2), Kill(5), Inspect(15), Control(53), SwapLayout(74)
 *   Reply:   Welcome(1), Layout(6), Failed(7), Inspect(11), Error(15), Event(16),
 *            Control(44), LayoutSwapped(61)
 *
 * All unknown wire fields and unknown Reply kinds are skipped cleanly per Tern's
 * append-only wire compatibility contract (`proto/daemon.proto:6-22`).
 */

export const TERN_PROTOCOL_VERSION = 88;
export const TERN_MIN_SWAP_VERSION = 62;
export const TERN_CLIENT_KIND_CLI = 2;

const MAX_FRAME_BYTES = 64 * 1024 * 1024; // 64 MiB defensive client cap (daemon max is 256 MiB)
const MAX_UINT32_BIGINT = 0xffff_ffffn;

export const WIRE_VARINT = 0;
export const WIRE_FIXED64 = 1;
export const WIRE_LEN = 2;
export const WIRE_FIXED32 = 5;

export interface TernPaneInfo {
  readonly pane: bigint;
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly exited: number | undefined;
  readonly keepOpen: boolean;
  readonly title: string;
}

export interface TernClientInfo {
  readonly conn: bigint;
  readonly clientKind: number;
  readonly window: string | undefined;
}

export type TernRequest =
  | {
      readonly kind: "hello";
      readonly version: number;
      readonly clientKind: number;
      readonly window: string;
      readonly fresh: boolean;
      readonly every: boolean;
    }
  | {
      readonly kind: "spawn";
      readonly pane: bigint;
      readonly cwd: string;
      readonly program: string;
      readonly args: readonly string[];
      readonly cols: number;
      readonly rows: number;
      readonly keepOpen: boolean;
    }
  | { readonly kind: "kill"; readonly pane: bigint }
  | { readonly kind: "inspect"; readonly id: bigint }
  | { readonly kind: "control"; readonly id: bigint; readonly line: string }
  | { readonly kind: "swap_layout"; readonly id: bigint; readonly base: bigint; readonly json: string };

export type TernReply =
  | {
      readonly kind: "welcome";
      readonly ids: bigint;
      readonly version: number;
      readonly window: string | undefined;
    }
  | { readonly kind: "layout" }
  | { readonly kind: "event" }
  | { readonly kind: "failed"; readonly pane: bigint; readonly error: string }
  | {
      readonly kind: "inspect";
      readonly id: bigint;
      readonly layout: string | undefined;
      readonly panes: readonly TernPaneInfo[];
      readonly clients: readonly TernClientInfo[];
      readonly revision: bigint;
    }
  | { readonly kind: "error"; readonly id: bigint; readonly error: string }
  | { readonly kind: "control"; readonly id: bigint; readonly reply: string }
  | {
      readonly kind: "layout_swapped";
      readonly id: bigint;
      readonly swapped: boolean;
      readonly revision: bigint;
    }
  | { readonly kind: "unknown" };

// ── Low-level protobuf writer / reader ────────────────────────────────────

export class ProtoWriter {
  private readonly chunks: Buffer[] = [];

  writeVarintBigInt(value: bigint): void {
    let v = BigInt.asUintN(64, value);
    const bytes: number[] = [];
    while (v >= 0x80n) {
      bytes.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    bytes.push(Number(v));
    this.chunks.push(Buffer.from(bytes));
  }

  writeVarintNum(value: number): void {
    this.writeVarintBigInt(BigInt(value >>> 0));
  }

  writeTag(fieldNumber: number, wireType: number): void {
    this.writeVarintNum((fieldNumber << 3) | wireType);
  }

  writeUint32(fieldNumber: number, value: number): void {
    if (value === 0) return;
    this.writeTag(fieldNumber, WIRE_VARINT);
    this.writeVarintNum(value);
  }

  writeUint64(fieldNumber: number, value: bigint): void {
    if (value === 0n) return;
    this.writeTag(fieldNumber, WIRE_VARINT);
    this.writeVarintBigInt(value);
  }

  writeBool(fieldNumber: number, value: boolean): void {
    if (!value) return;
    this.writeTag(fieldNumber, WIRE_VARINT);
    this.chunks.push(Buffer.from([1]));
  }

  writeString(fieldNumber: number, value: string): void {
    if (value.length === 0) return;
    this.writeOptionalString(fieldNumber, value);
  }

  writeOptionalString(fieldNumber: number, value: string | undefined): void {
    if (value === undefined) return;
    const bytes = Buffer.from(value, "utf8");
    this.writeTag(fieldNumber, WIRE_LEN);
    this.writeVarintNum(bytes.length);
    if (bytes.length > 0) this.chunks.push(bytes);
  }

  writeMessage(fieldNumber: number, payload: Buffer): void {
    this.writeTag(fieldNumber, WIRE_LEN);
    this.writeVarintNum(payload.length);
    if (payload.length > 0) this.chunks.push(payload);
  }

  finish(): Buffer {
    return this.chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(this.chunks);
  }
}

export class ProtoReader {
  private offset = 0;

  constructor(private readonly buf: Buffer) {}

  get hasMore(): boolean {
    return this.offset < this.buf.length;
  }

  readVarintBigInt(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.offset < this.buf.length) {
      const byte = this.buf[this.offset++]!;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return BigInt.asUintN(64, result);
      }
      shift += 7n;
      if (shift > 63n) {
        throw new Error("Tern protobuf varint overflow");
      }
    }
    throw new Error("Truncated Tern protobuf varint");
  }

  readVarintNum(): number {
    const val = this.readVarintBigInt();
    if (val > MAX_UINT32_BIGINT) {
      throw new Error(`Tern protobuf uint32 overflow: ${val.toString()}`);
    }
    return Number(val);
  }

  readTag(): { readonly field: number; readonly wire: number } {
    const tag = this.readVarintNum();
    const field = tag >>> 3;
    if (field === 0) {
      throw new Error("Invalid Tern protobuf field number 0");
    }
    return { field, wire: tag & 0x7 };
  }

  readSint32(): number {
    const raw = this.readVarintNum();
    return (raw >>> 1) ^ -(raw & 1);
  }

  readBytes(): Buffer {
    const len = this.readVarintNum();
    if (len < 0 || this.offset + len > this.buf.length) {
      throw new Error("Truncated Tern protobuf length-delimited field");
    }
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  readString(): string {
    return this.readBytes().toString("utf8");
  }

  skipField(wireType: number): void {
    switch (wireType) {
      case WIRE_VARINT:
        this.readVarintBigInt();
        return;
      case WIRE_FIXED64:
        if (this.offset + 8 > this.buf.length) {
          throw new Error("Truncated Tern protobuf fixed64 field");
        }
        this.offset += 8;
        return;
      case WIRE_LEN:
        this.readBytes();
        return;
      case WIRE_FIXED32:
        if (this.offset + 4 > this.buf.length) {
          throw new Error("Truncated Tern protobuf fixed32 field");
        }
        this.offset += 4;
        return;
      default:
        throw new Error(`Unsupported Tern protobuf wire type: ${wireType}`);
    }
  }
}

// ── Frame encoding / decoding (4-byte little-endian length prefix) ────────

export function encodeFrame(payload: Buffer): Buffer {
  if (payload.length > MAX_FRAME_BYTES) {
    throw new Error(`Tern frame payload exceeds max length (${payload.length} > ${MAX_FRAME_BYTES})`);
  }
  const frame = Buffer.allocUnsafe(4 + payload.length);
  frame.writeUInt32LE(payload.length, 0);
  payload.copy(frame, 4);
  return frame;
}

export class TernFrameDecoder {
  private pending: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Buffer[] {
    if (chunk.length === 0) return [];
    const buf =
      this.pending.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([this.pending, chunk]);

    const frames: Buffer[] = [];
    let offset = 0;

    while (offset + 4 <= buf.length) {
      const length = buf.readUInt32LE(offset);
      if (length > MAX_FRAME_BYTES) {
        this.pending = Buffer.alloc(0);
        throw new Error(`Tern frame exceeds max length (${length} > ${MAX_FRAME_BYTES})`);
      }
      if (offset + 4 + length > buf.length) break;
      frames.push(Buffer.from(buf.subarray(offset + 4, offset + 4 + length)));
      offset += 4 + length;
    }

    this.pending = offset < buf.length ? Buffer.from(buf.subarray(offset)) : Buffer.alloc(0);
    return frames;
  }
}

// ── Client-side Request encoding & Reply decoding ─────────────────────────

export function encodeRequest(req: TernRequest): Buffer {
  const outer = new ProtoWriter();
  const inner = new ProtoWriter();

  switch (req.kind) {
    case "hello":
      inner.writeUint32(1, req.version);
      inner.writeUint32(3, req.clientKind);
      inner.writeString(4, req.window);
      inner.writeBool(5, req.fresh);
      inner.writeBool(6, req.every);
      outer.writeMessage(1, inner.finish());
      break;
    case "spawn":
      inner.writeUint64(1, req.pane);
      inner.writeString(2, req.cwd);
      inner.writeString(3, req.program);
      for (const arg of req.args) {
        inner.writeOptionalString(4, arg);
      }
      inner.writeUint32(5, req.cols);
      inner.writeUint32(6, req.rows);
      inner.writeBool(8, req.keepOpen);
      outer.writeMessage(2, inner.finish());
      break;
    case "kill":
      inner.writeUint64(1, req.pane);
      outer.writeMessage(5, inner.finish());
      break;
    case "inspect":
      inner.writeUint64(1, req.id);
      outer.writeMessage(15, inner.finish());
      break;
    case "control":
      inner.writeUint64(1, req.id);
      inner.writeString(2, req.line);
      outer.writeMessage(53, inner.finish());
      break;
    case "swap_layout":
      inner.writeUint64(1, req.id);
      inner.writeUint64(2, req.base);
      inner.writeString(3, req.json);
      outer.writeMessage(74, inner.finish());
      break;
  }

  return outer.finish();
}

function decodePaneInfo(buf: Buffer): TernPaneInfo {
  const r = new ProtoReader(buf);
  let pane = 0n;
  let program = "";
  const args: string[] = [];
  let cwd = "";
  let cols = 0;
  let rows = 0;
  let exited: number | undefined;
  let keepOpen = false;
  let title = "";
  while (r.hasMore) {
    const { field, wire } = r.readTag();
    if (field === 1 && wire === WIRE_VARINT) pane = r.readVarintBigInt();
    else if (field === 2 && wire === WIRE_LEN) program = r.readString();
    else if (field === 3 && wire === WIRE_LEN) args.push(r.readString());
    else if (field === 4 && wire === WIRE_LEN) cwd = r.readString();
    else if (field === 5 && wire === WIRE_VARINT) cols = r.readVarintNum();
    else if (field === 6 && wire === WIRE_VARINT) rows = r.readVarintNum();
    else if (field === 9 && wire === WIRE_VARINT) exited = r.readSint32();
    else if (field === 11 && wire === WIRE_VARINT) keepOpen = r.readVarintNum() !== 0;
    else if (field === 12 && wire === WIRE_LEN) title = r.readString();
    else r.skipField(wire);
  }
  return { pane, program, args, cwd, cols, rows, exited, keepOpen, title };
}

function decodeClientInfo(buf: Buffer): TernClientInfo {
  const r = new ProtoReader(buf);
  let conn = 0n;
  let clientKind = 0;
  let window: string | undefined;
  while (r.hasMore) {
    const { field, wire } = r.readTag();
    if (field === 1 && wire === WIRE_VARINT) conn = r.readVarintBigInt();
    else if (field === 3 && wire === WIRE_VARINT) clientKind = r.readVarintNum();
    else if (field === 5 && wire === WIRE_LEN) window = r.readString();
    else r.skipField(wire);
  }
  return { conn, clientKind, window };
}

export function decodeReply(payload: Buffer): TernReply {
  const outer = new ProtoReader(payload);
  while (outer.hasMore) {
    const { field, wire } = outer.readTag();
    if (wire !== WIRE_LEN) {
      outer.skipField(wire);
      continue;
    }
    const innerBuf = outer.readBytes();
    const r = new ProtoReader(innerBuf);

    switch (field) {
      case 1: {
        let ids = 0n;
        let version = 0;
        let window: string | undefined;
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) ids = r.readVarintBigInt();
          else if (f === 7 && w === WIRE_VARINT) version = r.readVarintNum();
          else if (f === 9 && w === WIRE_LEN) window = r.readString();
          else r.skipField(w);
        }
        return { kind: "welcome", ids, version, window };
      }
      case 6:
        return { kind: "layout" };
      case 7: {
        let pane = 0n;
        let error = "";
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) pane = r.readVarintBigInt();
          else if (f === 2 && w === WIRE_LEN) error = r.readString();
          else r.skipField(w);
        }
        return { kind: "failed", pane, error };
      }
      case 11: {
        let id = 0n;
        let layout: string | undefined;
        const panes: TernPaneInfo[] = [];
        const clients: TernClientInfo[] = [];
        let revision = 0n;
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) id = r.readVarintBigInt();
          else if (f === 2 && w === WIRE_LEN) layout = r.readString();
          else if (f === 3 && w === WIRE_LEN) panes.push(decodePaneInfo(r.readBytes()));
          else if (f === 4 && w === WIRE_LEN) clients.push(decodeClientInfo(r.readBytes()));
          else if (f === 5 && w === WIRE_VARINT) revision = r.readVarintBigInt();
          else r.skipField(w);
        }
        return { kind: "inspect", id, layout, panes, clients, revision };
      }
      case 15: {
        let id = 0n;
        let error = "";
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) id = r.readVarintBigInt();
          else if (f === 2 && w === WIRE_LEN) error = r.readString();
          else r.skipField(w);
        }
        return { kind: "error", id, error };
      }
      case 16:
        return { kind: "event" };
      case 44: {
        let id = 0n;
        let reply = "";
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) id = r.readVarintBigInt();
          else if (f === 2 && w === WIRE_LEN) reply = r.readString();
          else r.skipField(w);
        }
        return { kind: "control", id, reply };
      }
      case 61: {
        let id = 0n;
        let swapped = false;
        let revision = 0n;
        while (r.hasMore) {
          const { field: f, wire: w } = r.readTag();
          if (f === 1 && w === WIRE_VARINT) id = r.readVarintBigInt();
          else if (f === 2 && w === WIRE_VARINT) swapped = r.readVarintNum() !== 0;
          else if (f === 3 && w === WIRE_VARINT) revision = r.readVarintBigInt();
          else r.skipField(w);
        }
        return { kind: "layout_swapped", id, swapped, revision };
      }
      default:
        break;
    }
  }
  return { kind: "unknown" };
}
