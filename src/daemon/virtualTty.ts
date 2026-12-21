import { createCliRenderer, type CliRenderer } from "@opentui/core";
import { spawnSync } from "node:child_process";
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
import { buildOscProgramStatusClear } from "../runtime/osc.ts";

export interface VirtualTtyConnection {
  readonly renderer: CliRenderer;
  readonly env: Readonly<Record<string, string>>;
  readonly feedInput: (data: Buffer) => void;
  readonly resize: (cols: number, rows: number) => void;
  readonly writeRaw: (data: string | Buffer) => void;
  readonly onResume?: (listener: () => void) => () => void;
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
  let execQueue: Promise<void> = Promise.resolve();
  const pendingExecs = new Map<string, (res: ExecResultPayload) => void>();
  const resumeListeners = new Set<() => void>();

  const notifyResumed = () => {
    for (const listener of resumeListeners) {
      try {
        listener();
      } catch {}
    }
  };

  const formatError = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

  const unavailableError = (id: string): ExecResultPayload | null => {
    if (destroyed) {
      return { id, exitCode: 1, error: "Surface destroyed" };
    }
    if (socket.destroyed || !socket.writable) {
      return { id, exitCode: 1, error: "Surface socket not connected" };
    }
    return null;
  };

  const settlePendingExecs = (error: string) => {
    for (const [id, resolver] of pendingExecs) {
      pendingExecs.delete(id);
      resolver({ id, exitCode: 1, error });
    }
  };

  const onSocketClose = () => {
    settlePendingExecs(destroyed ? "Surface destroyed" : "Surface socket not connected");
  };
  socket.once?.("close", onSocketClose);

  const runExternalCommandUnlocked = async (
    argv: ReadonlyArray<string>,
    cwd?: string,
  ): Promise<ExecResultPayload> => {
    const precheck = unavailableError("");
    if (precheck) return precheck;

    const id = `exec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    try {
      await renderer.suspend();
    } catch (error) {
      return {
        id,
        exitCode: 1,
        error: destroyed ? "Surface destroyed" : formatError(error),
      };
    }

    const postSuspend = unavailableError(id);
    if (postSuspend) return postSuspend;

    const resultPromise = new Promise<ExecResultPayload>((resolve) => {
      pendingExecs.set(id, resolve);
    });
    const payload: ExecExternalPayload = { id, argv, ...(cwd ? { cwd } : {}) };

    try {
      socket.write(encodeJsonFrame(FrameType.EXEC_EXTERNAL, payload));
    } catch (error) {
      pendingExecs.delete(id);
      if (!unavailableError(id)) {
        try {
          await renderer.resume();
        } catch {}
      }
      return {
        id,
        exitCode: 1,
        error: destroyed ? "Surface destroyed" : formatError(error),
      };
    }

    const result = await resultPromise;

    if (!unavailableError(id)) {
      try {
        await renderer.resume();
        notifyResumed();
      } catch (error) {
        if (destroyed) {
          return { id, exitCode: 1, error: "Surface destroyed" };
        }
        if (!result.error) {
          return {
            id,
            exitCode: result.exitCode || 1,
            error: formatError(error),
          };
        }
      }
    }

    return result;
  };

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
    onResume(listener: () => void) {
      resumeListeners.add(listener);
      return () => {
        resumeListeners.delete(listener);
      };
    },
    runExternalCommand(
      argv: ReadonlyArray<string>,
      cwd?: string,
    ): Promise<ExecResultPayload> {
      const run = execQueue.then(() => runExternalCommandUnlocked(argv, cwd));
      execQueue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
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
      resumeListeners.clear();
      socket.off?.("close", onSocketClose);
      settlePendingExecs("Surface destroyed");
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

export interface DirectTtyOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly writeStdout?: (data: string | Buffer) => void;
  readonly isStdoutTty?: () => boolean;
  readonly spawnExternal?: (
    cmd: string,
    args: ReadonlyArray<string>,
    cwd?: string,
  ) => { readonly exitCode: number; readonly error?: string };
}

/**
 * Wraps a direct single-pane `CliRenderer` (`--single`, plain terminal, or mux fallback)
 * as a `VirtualTtyConnection` so OSC 2 titles, OSC 9/777 notifications, OSC 52 clipboard,
 * OSC 7501 Program Status, and inline `$EDITOR` suspend/resume work identically to attached mode.
 */
export function createDirectTtyConnection(
  renderer: CliRenderer,
  options: DirectTtyOptions = {},
): VirtualTtyConnection {
  const sourceEnv = options.env ?? process.env;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (v !== undefined) env[k] = v;
  }

  const isStdoutTty = options.isStdoutTty ?? (() => Boolean(process.stdout.isTTY));
  const writeStdout =
    options.writeStdout ??
    ((data: string | Buffer) => {
      if (!isStdoutTty()) return;
      try {
        process.stdout.write(data);
      } catch {}
    });
  const spawnExternal =
    options.spawnExternal ??
    ((cmd: string, args: ReadonlyArray<string>, cwd?: string) => {
      const res = spawnSync(cmd, [...args], {
        cwd,
        stdio: "inherit",
        env: process.env,
      });
      return {
        exitCode: res.status ?? 1,
        ...(res.error ? { error: res.error.message } : {}),
      };
    });

  let destroyed = false;
  let clearedOnExit = false;
  let execQueue: Promise<void> = Promise.resolve();
  const resumeListeners = new Set<() => void>();

  const notifyResumed = () => {
    for (const listener of resumeListeners) {
      try {
        listener();
      } catch {}
    }
  };

  const clearOnce = () => {
    if (clearedOnExit) return;
    clearedOnExit = true;
    writeStdout(buildOscProgramStatusClear());
  };

  const runExternalCommandUnlocked = async (
    argv: ReadonlyArray<string>,
    cwd?: string,
  ): Promise<ExecResultPayload> => {
    const id = `direct-exec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (destroyed) {
      return { id, exitCode: 1, error: "Surface destroyed" };
    }
    const [cmd, ...args] = argv;
    if (!cmd) {
      return { id, exitCode: 1, error: "Empty command" };
    }
    try {
      await renderer.suspend();
    } catch (error) {
      return {
        id,
        exitCode: 1,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    let exitCode = 1;
    let errMsg: string | undefined;
    try {
      const res = spawnExternal(cmd, args, cwd);
      exitCode = res.exitCode;
      errMsg = res.error;
    } catch (error) {
      errMsg = error instanceof Error ? error.message : String(error);
    }

    if (!destroyed) {
      try {
        await renderer.resume();
        notifyResumed();
      } catch (error) {
        if (!errMsg) {
          exitCode = exitCode || 1;
          errMsg = error instanceof Error ? error.message : String(error);
        }
      }
    }

    return {
      id,
      exitCode,
      ...(errMsg ? { error: errMsg } : {}),
    };
  };

  return {
    renderer,
    env,
    feedInput() {},
    resize(nextCols: number, nextRows: number) {
      if (destroyed) return;
      renderer.requestResize(Math.max(20, nextCols), Math.max(6, nextRows));
    },
    writeRaw(data: string | Buffer) {
      if (destroyed) return;
      writeStdout(data);
    },
    onResume(listener: () => void) {
      resumeListeners.add(listener);
      return () => {
        resumeListeners.delete(listener);
      };
    },
    runExternalCommand(
      argv: ReadonlyArray<string>,
      cwd?: string,
    ): Promise<ExecResultPayload> {
      const run = execQueue.then(() => runExternalCommandUnlocked(argv, cwd));
      execQueue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    handleExecResult() {},
    async destroy() {
      if (destroyed) return;
      destroyed = true;
      resumeListeners.clear();
      clearOnce();
      try {
        if (!renderer.isDestroyed) {
          renderer.destroy();
          await renderer.closed;
        }
      } catch {}
    },
  };
}
