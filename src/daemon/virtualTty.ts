import { createCliRenderer, type CliRenderer } from "@opentui/core";
import type net from "node:net";
import { PassThrough } from "node:stream";
import {
  FrameType,
  encodeFrame,
  encodeJsonFrame,
  type ExecExternalPayload,
  type ExecResultPayload,
  type HelloPayload,
} from "../attach/protocol.ts";

export interface VirtualTtyConnection {
  readonly renderer: CliRenderer;
  readonly env: Readonly<Record<string, string>>;
  readonly feedInput: (data: Buffer) => void;
  readonly resize: (cols: number, rows: number) => void;
  readonly writeRaw: (data: string | Buffer) => void;
  readonly runExternalCommand: (
    argv: ReadonlyArray<string>,
    cwd?: string,
  ) => Promise<ExecResultPayload>;
  readonly handleExecResult: (result: ExecResultPayload) => void;
  readonly destroy: () => Promise<void>;
}

/**
 * Wraps a remote `t3pane attach` Unix socket as a virtual TTY pair and creates
 * an isolated OpenTUI `CliRenderer` (`remote: true`) dedicated to that single surface.
 */
export async function createSocketRenderer(
  socket: net.Socket,
  hello: HelloPayload,
): Promise<VirtualTtyConnection> {
  const cols = Math.max(20, hello.cols || 80);
  const rows = Math.max(6, hello.rows || 24);

  const input = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    isRaw?: boolean;
    setRawMode?: (mode: boolean) => typeof input;
    ref?: () => typeof input;
    unref?: () => typeof input;
  };
  input.isTTY = true;
  input.isRaw = true;
  input.setRawMode = (mode: boolean) => {
    input.isRaw = mode;
    return input;
  };
  input.ref = () => input;
  input.unref = () => input;

  const output = new PassThrough() as PassThrough & {
    isTTY?: boolean;
    columns?: number;
    rows?: number;
    getColorDepth?: () => number;
    hasColors?: () => boolean;
  };
  output.isTTY = true;
  output.columns = cols;
  output.rows = rows;
  output.getColorDepth = () => 24;
  output.hasColors = () => true;

  output.on("data", (chunk: Buffer) => {
    if (!socket.destroyed && socket.writable) {
      socket.write(encodeFrame(FrameType.OUTPUT, chunk));
    }
  });

  const renderer = await createCliRenderer({
    stdin: input as unknown as NodeJS.ReadStream,
    stdout: output as unknown as NodeJS.WriteStream,
    width: cols,
    height: rows,
    remote: true,
    exitOnCtrlC: false,
    exitSignals: [],
    consoleMode: "disabled",
    externalOutputMode: "passthrough",
    openConsoleOnError: false,
    useMouse: true,
    enableMouseMovement: false,
    synchronizedOutput: "auto",
    useKittyKeyboard: {
      disambiguate: true,
      alternateKeys: true,
    },
    environment: {
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      ...hello.env,
    },
  });

  let destroyed = false;
  const pendingExecs = new Map<string, (res: ExecResultPayload) => void>();

  return {
    renderer,
    env: hello.env ?? {},
    feedInput(data: Buffer) {
      if (!destroyed && data.length > 0) {
        input.write(data);
      }
    },
    resize(nextCols: number, nextRows: number) {
      if (destroyed) return;
      const w = Math.max(20, nextCols);
      const h = Math.max(6, nextRows);
      output.columns = w;
      output.rows = h;
      renderer.requestResize(w, h);
    },
    writeRaw(data: string | Buffer) {
      if (destroyed || socket.destroyed || !socket.writable) return;
      socket.write(encodeFrame(FrameType.OUTPUT, data));
    },
    async runExternalCommand(
      argv: ReadonlyArray<string>,
      cwd?: string,
    ): Promise<ExecResultPayload> {
      if (destroyed || socket.destroyed || !socket.writable) {
        return { id: "", exitCode: 1, error: "Surface socket not connected" };
      }
      const id = `exec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await renderer.suspend();
      const resultPromise = new Promise<ExecResultPayload>((resolve) => {
        pendingExecs.set(id, resolve);
      });
      const payload: ExecExternalPayload = { id, argv, ...(cwd ? { cwd } : {}) };
      socket.write(encodeJsonFrame(FrameType.EXEC_EXTERNAL, payload));
      const result = await resultPromise;
      if (!destroyed) {
        await renderer.resume();
      }
      return result;
    },
    handleExecResult(result: ExecResultPayload) {
      const resolver = pendingExecs.get(result.id);
      if (resolver) {
        pendingExecs.delete(result.id);
        resolver(result);
      }
    },
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const [id, resolver] of pendingExecs) {
        pendingExecs.delete(id);
        resolver({ id, exitCode: 1, error: "Surface destroyed" });
      }
      try {
        renderer.destroy();
        await renderer.closed;
      } catch {}
      try {
        input.end();
        output.end();
      } catch {}
    },
  };
}
