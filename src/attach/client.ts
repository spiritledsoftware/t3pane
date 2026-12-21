/**
 * Ultra-thin raw TTY client for `t3pane attach`.
 *
 * Keeps zero imports from `effect`, `@t3tools/*`, `@opentui/*`, or `solid-js`
 * so native multiplexer panes spawn in ~60ms with minimal RSS.
 */

import net from "node:net";
import { spawnSync } from "node:child_process";
import {
  FrameDecoder,
  FrameType,
  decodeJsonPayload,
  encodeFrame,
  encodeJsonFrame,
  encodeResizeFrame,
  type ClosePayload,
  type ControlReply,
  type ControlRequest,
  type ExecExternalPayload,
  type HelloPayload,
} from "./protocol.ts";

const FORWARDED_TERMINAL_ENV = [
  "TERM",
  "COLORTERM",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "KITTY_WINDOW_ID",
  "WEZTERM_EXECUTABLE",
  "ITERM_SESSION_ID",
  "GHOSTTY_RESOURCES_DIR",
  "REX_BLOCK",
  "REX_SESSION",
  "TERN_PANE",
  "TERN_PANE_SOCKET",
  "TERN_WINDOW_KEY",
  "TMUX",
  "ZELLIJ",
  "NO_COLOR",
  "FORCE_COLOR",
  "LANG",
  "LC_ALL",
] as const;

const PRESERVE_EMPTY_TERMINAL_ENV = new Set<string>(["TERN_WINDOW_KEY"]);

// Safety reset sequence emitted if the daemon dies unexpectedly so the terminal is never left wedged
const TERMINAL_EMERGENCY_RESET =
  "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[<u\x1b[?25h\x1b[?1049l\x1b[0m";
// OSC 7501 clear emitted on abnormal/signal exit so stale done/error records do not linger in the shell
const PROGRAM_STATUS_CLEAR = "\x1b]7501;state=clear\x1b\\";

export function collectTerminalEnv(
  sourceEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of FORWARDED_TERMINAL_ENV) {
    const val = sourceEnv[key];
    if (val !== undefined && (val.length > 0 || PRESERVE_EMPTY_TERMINAL_ENV.has(key))) {
      env[key] = val;
    }
  }
  if (!env.TERM) env.TERM = "xterm-256color";
  return env;
}

export interface AttachOptions {
  readonly socketPath: string;
  readonly surfaceId: string;
}

export async function runAttach(options: AttachOptions): Promise<number> {
  const { socketPath, surfaceId } = options;

  return new Promise<number>((resolve) => {
    const socket = net.createConnection(socketPath);
    const decoder = new FrameDecoder();

    let finished = false;
    let receivedGracefulEnd = false;
    let rawModeEnabled = false;

    const cleanup = (exitCode: number, message?: string) => {
      if (finished) return;
      finished = true;

      process.stdin.off("data", onStdinData);
      process.stdout.off("resize", onResize);
      process.off("SIGWINCH", onResize);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      process.off("SIGHUP", onSignal);

      if (rawModeEnabled && process.stdin.isTTY) {
        try {
          process.stdin.setRawMode(false);
        } catch {}
        rawModeEnabled = false;
      }
      try {
        process.stdin.pause();
      } catch {}

      if (!receivedGracefulEnd && process.stdout.isTTY) {
        try {
          process.stdout.write(TERMINAL_EMERGENCY_RESET + PROGRAM_STATUS_CLEAR);
        } catch {}
      }

      if (message) {
        process.stderr.write(`${message}\n`);
      }

      try {
        socket.destroy();
      } catch {}

      resolve(exitCode);
    };

    const onStdinData = (chunk: Buffer) => {
      if (!socket.destroyed && socket.writable) {
        socket.write(encodeFrame(FrameType.INPUT, chunk));
      }
    };

    const onResize = () => {
      if (!socket.destroyed && socket.writable) {
        const cols = process.stdout.columns || 80;
        const rows = process.stdout.rows || 24;
        socket.write(encodeResizeFrame(cols, rows));
      }
    };

    const onSignal = () => {
      if (!socket.destroyed && socket.writable) {
        try {
          socket.write(encodeJsonFrame(FrameType.DETACH, { reason: "signal" }));
        } catch {}
      }
      cleanup(0);
    };

    socket.on("connect", () => {
      if (process.stdin.isTTY) {
        try {
          process.stdin.setRawMode(true);
          rawModeEnabled = true;
        } catch {}
      }
      process.stdin.resume();
      process.stdin.on("data", onStdinData);
      process.stdout.on("resize", onResize);
      process.on("SIGWINCH", onResize);
      process.on("SIGINT", onSignal);
      process.on("SIGTERM", onSignal);
      process.on("SIGHUP", onSignal);

      const hello: HelloPayload = {
        surfaceId,
        cols: process.stdout.columns || 80,
        rows: process.stdout.rows || 24,
        pid: process.pid,
        env: collectTerminalEnv(),
      };
      socket.write(encodeJsonFrame(FrameType.HELLO, hello));
    });

    socket.on("data", (chunk: Buffer) => {
      let frames;
      try {
        frames = decoder.push(chunk);
      } catch (err) {
        cleanup(1, `t3pane attach protocol error: ${String(err)}`);
        return;
      }

      for (const frame of frames) {
        switch (frame.type) {
          case FrameType.OUTPUT:
            if (frame.payload.length > 0) {
              process.stdout.write(frame.payload);
            }
            break;
          case FrameType.EXEC_EXTERNAL: {
            let req: ExecExternalPayload;
            try {
              req = decodeJsonPayload<ExecExternalPayload>(frame.payload);
            } catch {
              break;
            }
            // Temporarily hand the real TTY cleanly to `$EDITOR` (no raw mode, normal screen)
            process.stdin.off("data", onStdinData);
            if (rawModeEnabled && process.stdin.isTTY) {
              try {
                process.stdin.setRawMode(false);
              } catch {}
              rawModeEnabled = false;
            }
            try {
              process.stdin.pause();
            } catch {}
            if (process.stdout.isTTY) {
              try {
                process.stdout.write(TERMINAL_EMERGENCY_RESET);
              } catch {}
            }

            let exitCode = 1;
            let errMsg: string | undefined;
            try {
              const [cmd, ...args] = req.argv;
              if (cmd) {
                const res = spawnSync(cmd, args, {
                  cwd: req.cwd,
                  stdio: "inherit",
                  env: process.env,
                });
                exitCode = res.status ?? 1;
                if (res.error) errMsg = res.error.message;
              }
            } catch (err) {
              errMsg = err instanceof Error ? err.message : String(err);
            }

            // Re-enter raw mode & notify daemon to resume OpenTUI
            if (process.stdin.isTTY) {
              try {
                process.stdin.setRawMode(true);
                rawModeEnabled = true;
              } catch {}
            }
            process.stdin.resume();
            process.stdin.on("data", onStdinData);
            if (!socket.destroyed && socket.writable) {
              socket.write(
                encodeJsonFrame(FrameType.EXEC_RESULT, {
                  id: req.id,
                  exitCode,
                  ...(errMsg ? { error: errMsg } : {}),
                }),
              );
              onResize();
            }
            break;
          }
          case FrameType.DETACH:
            receivedGracefulEnd = true;
            cleanup(0);
            return;
          case FrameType.CLOSE: {
            receivedGracefulEnd = true;
            let payload: ClosePayload = {};
            if (frame.payload.length > 0) {
              try {
                payload = decodeJsonPayload<ClosePayload>(frame.payload);
              } catch {}
            }
            cleanup(payload.code ?? 0, payload.reason);
            return;
          }
          default:
            break;
        }
      }
    });

    socket.on("error", (err) => {
      cleanup(1, `t3pane attach failed (${socketPath}): ${err.message}`);
    });

    socket.on("close", () => {
      cleanup(receivedGracefulEnd ? 0 : 1);
    });
  });
}

export async function sendControlCommand(
  socketPath: string,
  request: ControlRequest,
  timeoutMs = 5000,
): Promise<ControlReply> {
  return new Promise<ControlReply>((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    const decoder = new FrameDecoder();
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(new Error(`Timed out waiting for daemon control reply (${request.action})`));
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn();
    };

    socket.on("connect", () => {
      socket.write(encodeJsonFrame(FrameType.CONTROL, request));
    });

    socket.on("data", (chunk: Buffer) => {
      try {
        const frames = decoder.push(chunk);
        for (const frame of frames) {
          if (frame.type === FrameType.CONTROL_REPLY) {
            const reply = decodeJsonPayload<ControlReply>(frame.payload);
            finish(() => resolve(reply));
            return;
          }
        }
      } catch (err) {
        finish(() => reject(err));
      }
    });

    socket.on("error", (err) => {
      finish(() => reject(err));
    });

    socket.on("close", () => {
      if (!settled) {
        finish(() => reject(new Error("Daemon closed socket before replying")));
      }
    });
  });
}
