import { createCliRenderer, type CliRenderer } from "@opentui/core";
import type net from "node:net";
import { PassThrough } from "node:stream";
import { FrameType, encodeFrame, type HelloPayload } from "../attach/protocol.ts";

export interface VirtualTtyConnection {
  readonly renderer: CliRenderer;
  readonly feedInput: (data: Buffer) => void;
  readonly resize: (cols: number, rows: number) => void;
  readonly destroy: () => Promise<void>;
}

/**
 * Wraps a remote `t3tui attach` Unix socket as a virtual TTY pair and creates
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

  return {
    renderer,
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
    async destroy() {
      if (destroyed) return;
      destroyed = true;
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
