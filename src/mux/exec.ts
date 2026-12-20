import net from "node:net";
import { StringDecoder } from "node:string_decoder";

export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ExecOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  readonly removeEnv?: readonly string[];
  readonly timeoutMs?: number;
  readonly stdin?: string;
}

/**
 * Run a subprocess with bounded timeout and explicit env cleanup (e.g. stripping TMUX_PANE / ZELLIJ_PANE_ID).
 */
export async function execCommand(
  argv: readonly string[],
  options: ExecOptions = {},
): Promise<ExecResult> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  if (options.removeEnv) {
    for (const key of options.removeEnv) {
      delete env[key];
    }
  }
  if (options.env) {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }

  const proc = Bun.spawn([...argv], {
    cwd: options.cwd,
    env,
    stdin: options.stdin !== undefined ? new Response(options.stdin) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  let timedOut = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill("SIGTERM");
    } catch {}
    killTimer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {}
    }, 1000);
  }, timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      throw new Error(`Command timed out after ${timeoutMs}ms: ${argv[0]}`);
    }
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timeoutTimer);
    if (killTimer) clearTimeout(killTimer);
  }
}

/**
 * Send a single newline-delimited JSON request over a Unix domain socket and read one newline-delimited JSON response.
 * Used by `herdr` (one request per connection) and `herdr-app` (`hc` core socket).
 */
export async function sendUnixJsonRpc<T = unknown>(
  socketPath: string,
  payload: unknown,
  timeoutMs = 3000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    const decoder = new StringDecoder("utf8");
    let settled = false;
    let buf = "";

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new Error(`Unix socket RPC timed out after ${timeoutMs}ms (${socketPath})`));
    }, timeoutMs);

    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      fn();
    };

    sock.on("connect", () => {
      sock.write(`${JSON.stringify(payload)}\n`);
    });

    sock.on("data", (chunk: Buffer) => {
      buf += decoder.write(chunk);
      const nl = buf.indexOf("\n");
      if (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        try {
          const parsed = JSON.parse(line) as T;
          done(() => resolve(parsed));
        } catch (err) {
          done(() => reject(new Error(`Invalid JSON from ${socketPath}: ${String(err)}`)));
        }
      }
    });

    sock.on("error", (err) => done(() => reject(err)));
    sock.on("end", () => {
      if (!settled) {
        buf += decoder.end();
        const trimmed = buf.trim();
        if (trimmed.length > 0) {
          try {
            done(() => resolve(JSON.parse(trimmed) as T));
            return;
          } catch {}
        }
        done(() => reject(new Error(`Socket closed without response (${socketPath})`)));
      }
    });
  });
}

export function parseSemverPair(text: string): { major: number; minor: number; patch: number } | null {
  const m = text.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: m[3] ? Number(m[3]) : 0,
  };
}

export function versionAtLeast(
  v: { major: number; minor: number; patch: number } | null,
  major: number,
  minor: number,
  patch = 0,
): boolean {
  if (!v) return false;
  if (v.major !== major) return v.major > major;
  if (v.minor !== minor) return v.minor > minor;
  return v.patch >= patch;
}

export function resolveUserShell(): string {
  return process.env.SHELL || "/bin/zsh";
}
