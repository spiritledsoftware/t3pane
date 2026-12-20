import { execCommand, parseSemverPair, resolveUserShell, versionAtLeast } from "../exec.ts";
import {
  MuxUnsupportedError,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitDirection,
  type SplitOptions,
} from "../types.ts";

const PANE_ID_RE = /^%\d+$/;

function isValidPaneId(id: string): boolean {
  return PANE_ID_RE.test(id);
}

export function extractTmuxSocket(tmuxEnv: string | undefined): string | null {
  if (!tmuxEnv) return null;
  const comma = tmuxEnv.indexOf(",");
  const socket = comma === -1 ? tmuxEnv : tmuxEnv.slice(0, comma);
  return socket.length > 0 ? socket : null;
}

export interface TmuxPaneGeometry {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface TmuxFloatGeometry {
  readonly width: number;
  readonly height: number;
  readonly originX: number;
  readonly originY: number;
}

export function computeTmuxFloatGeometry(input: {
  readonly winW: number;
  readonly winH: number;
  readonly pane?: TmuxPaneGeometry;
  readonly is38Plus: boolean;
  readonly opts: Pick<FloatOptions, "widthCols" | "heightRows" | "anchor">;
}): TmuxFloatGeometry {
  const winW = Math.max(20, input.winW);
  const winH = Math.max(10, input.winH);
  const paneLeft = input.pane?.left ?? 0;
  const paneTop = input.pane?.top ?? 0;
  const paneW = input.pane ? Math.max(12, input.pane.width) : winW;
  const paneH = input.pane ? Math.max(6, input.pane.height) : winH;

  // tmux 3.7 takes inner content dimensions (rendered outer frame adds +2 border cells);
  // tmux 3.8+ takes outer frame dimensions directly.
  const borderCells = input.is38Plus ? 0 : 2;
  const maxOuterW = input.opts.anchor === "top-right" ? Math.min(winW, paneW) : winW;
  const maxOuterH =
    input.opts.anchor === "top-right" ? Math.min(winH, Math.max(6, paneH - 2)) : winH;

  const width = input.is38Plus
    ? Math.min(maxOuterW, Math.max(12, input.opts.widthCols + 2))
    : Math.min(Math.max(1, Math.min(winW - 1, maxOuterW - borderCells)), Math.max(10, input.opts.widthCols));
  const height = input.is38Plus
    ? Math.min(maxOuterH, Math.max(6, input.opts.heightRows + 2))
    : Math.min(Math.max(1, Math.min(winH - 1, maxOuterH - borderCells)), Math.max(5, input.opts.heightRows));

  const frameW = width + borderCells;
  const frameH = height + borderCells;

  if (input.opts.anchor === "top-right") {
    const originX = Math.max(0, Math.min(winW - frameW, paneLeft + paneW - frameW - 1));
    const originY = Math.max(0, Math.min(winH - frameH, paneTop + 1));
    return { width, height, originX, originY };
  }

  const originX = Math.max(0, Math.floor((winW - width) / 2));
  const originY = Math.max(0, Math.floor((winH - height) / 2));
  return { width, height, originX, originY };
}

export class TmuxMuxProvider implements MuxProvider {
  readonly name = "tmux" as const;
  readonly capabilities: MuxCapabilities;

  private readonly socketPath: string;
  private readonly version: { major: number; minor: number; patch: number } | null;

  constructor(socketPath: string, version: { major: number; minor: number; patch: number } | null) {
    this.socketPath = socketPath;
    this.version = version;
    this.capabilities = {
      nativeSplits: versionAtLeast(version, 3, 2),
      // tmux 3.7+ supports `new-pane` floating panes with real %N pane IDs
      nativeFloats: versionAtLeast(version, 3, 7),
      focusById: true,
      focusDirection: true,
      nativeShell: true,
    };
  }

  static async create(tmuxEnv = process.env.TMUX): Promise<TmuxMuxProvider | null> {
    const socket = extractTmuxSocket(tmuxEnv);
    if (!socket) return null;
    try {
      const res = await execCommand(["tmux", "-V"], { removeEnv: ["TMUX_PANE"], timeoutMs: 2000 });
      if (res.exitCode !== 0) return null;
      const version = parseSemverPair(res.stdout);
      if (!versionAtLeast(version, 3, 2)) return null;
      return new TmuxMuxProvider(socket, version);
    } catch {
      return null;
    }
  }

  private async runTmux(args: readonly string[], timeoutMs = 4000): Promise<string> {
    const res = await execCommand(["tmux", "-S", this.socketPath, ...args], {
      removeEnv: ["TMUX_PANE"],
      timeoutMs,
    });
    if (res.exitCode !== 0) {
      throw new Error(`tmux ${args[0]} failed (${res.exitCode}): ${res.stderr.trim()}`);
    }
    return res.stdout;
  }

  async findCurrentPane(): Promise<string | null> {
    // Prefer matching current active pane via display-message rather than relying on leaked TMUX_PANE
    try {
      const envPane = process.env.TMUX_PANE;
      if (envPane && isValidPaneId(envPane)) {
        // Verify this pane actually exists on this socket
        const panes = await this.listPanes();
        if (panes.some((p) => p.id === envPane)) {
          return envPane;
        }
      }
      const out = await this.runTmux(["display-message", "-p", "#{pane_id}"], 2000);
      const id = out.trim();
      return isValidPaneId(id) ? id : null;
    } catch {
      return null;
    }
  }

  async openSplit(argv: readonly string[], opts: SplitOptions): Promise<string> {
    if (!this.capabilities.nativeSplits) {
      throw new MuxUnsupportedError("tmux", "nativeSplits", "tmux >= 3.2 required");
    }
    const args: string[] = ["split-window"];
    if (!opts.focus) args.push("-d");
    switch (opts.direction) {
      case "left":
        args.push("-h", "-b");
        break;
      case "right":
        args.push("-h");
        break;
      case "up":
        args.push("-v", "-b");
        break;
      case "down":
        args.push("-v");
        break;
    }
    if (opts.sizeCells !== undefined && opts.sizeCells > 0) {
      args.push("-l", String(Math.floor(opts.sizeCells)));
    } else if (opts.ratio !== undefined) {
      const pct = Math.max(10, Math.min(90, Math.round(opts.ratio * 100)));
      args.push("-l", `${pct}%`);
    }
    if (opts.cwd) {
      args.push("-c", opts.cwd);
    }
    if (opts.originPaneId && isValidPaneId(opts.originPaneId)) {
      args.push("-t", opts.originPaneId);
    }
    args.push("-P", "-F", "#{pane_id}");
    // tmux requires >= 2 words for direct execvp (1 word goes through sh -c)
    if (argv.length === 1) {
      args.push("env", argv[0]!);
    } else {
      args.push(...argv);
    }

    const out = await this.runTmux(args, 5000);
    const id = out.trim();
    if (!isValidPaneId(id)) {
      throw new Error(`Unexpected tmux split-window output: ${id}`);
    }
    if (opts.title) {
      try {
        await this.runTmux(["select-pane", "-t", id, "-T", opts.title], 1500);
      } catch {}
    }
    return id;
  }

  async openFloat(argv: readonly string[], opts: FloatOptions): Promise<string> {
    if (!this.capabilities.nativeFloats) {
      throw new MuxUnsupportedError("tmux", "nativeFloats", "tmux >= 3.7 required for floating panes");
    }
    const target = opts.originPaneId && isValidPaneId(opts.originPaneId) ? opts.originPaneId : undefined;
    const geomFormat =
      opts.anchor === "top-right"
        ? "#{window_width} #{window_height} #{pane_left} #{pane_top} #{pane_width} #{pane_height}"
        : "#{window_width} #{window_height}";
    const geomArgs = target
      ? ["display-message", "-p", "-t", target, geomFormat]
      : ["display-message", "-p", geomFormat];
    const geomOut = (await this.runTmux(geomArgs, 2000)).trim().split(/\s+/);
    const winW = Math.max(20, Number(geomOut[0]) || 120);
    const winH = Math.max(10, Number(geomOut[1]) || 40);
    const hasPaneGeom = geomOut.length >= 6 && geomOut.slice(2, 6).every((v) => /^\d+$/.test(v));

    const is38Plus = versionAtLeast(this.version, 3, 8);
    const geom = computeTmuxFloatGeometry({
      winW,
      winH,
      ...(hasPaneGeom
        ? {
            pane: {
              left: Number(geomOut[2]),
              top: Number(geomOut[3]),
              width: Number(geomOut[4]),
              height: Number(geomOut[5]),
            },
          }
        : {}),
      is38Plus,
      opts,
    });

    const args: string[] = ["new-pane"];
    if (!opts.focus) args.push("-d");
    args.push(
      "-x",
      String(geom.width),
      "-y",
      String(geom.height),
      "-X",
      String(geom.originX),
      "-Y",
      String(geom.originY),
    );
    if (target) args.push("-t", target);
    if (opts.cwd) args.push("-c", opts.cwd);
    args.push("-P", "-F", "#{pane_id}");
    if (argv.length === 1) {
      args.push("env", argv[0]!);
    } else {
      args.push(...argv);
    }

    const out = await this.runTmux(args, 5000);
    const id = out.trim();
    if (!isValidPaneId(id)) {
      throw new Error(`Unexpected tmux new-pane output: ${id}`);
    }
    if (opts.title) {
      try {
        await this.runTmux(["select-pane", "-t", id, "-T", opts.title], 1500);
      } catch {}
    }
    return id;
  }

  async openShell(cwd: string, opts: SplitOptions): Promise<string> {
    const shell = resolveUserShell();
    return this.openSplit([shell, "-l"], { ...opts, cwd, focus: opts.focus ?? true });
  }

  async focusPane(paneId: string): Promise<void> {
    if (!isValidPaneId(paneId)) return;
    await this.runTmux(["select-window", "-t", paneId, ";", "select-pane", "-t", paneId], 2000);
  }

  async focusDirection(direction: SplitDirection): Promise<void> {
    const flagMap: Record<SplitDirection, { guard: string; flag: string }> = {
      left: { guard: "#{pane_at_left}", flag: "-L" },
      right: { guard: "#{pane_at_right}", flag: "-R" },
      up: { guard: "#{pane_at_top}", flag: "-U" },
      down: { guard: "#{pane_at_bottom}", flag: "-D" },
    };
    const { guard, flag } = flagMap[direction];
    await this.runTmux(["if-shell", "-F", guard, "", `select-pane ${flag}`], 2000);
  }

  async closePane(paneId: string): Promise<void> {
    if (!isValidPaneId(paneId)) return;
    try {
      await this.runTmux(["kill-pane", "-t", paneId], 2000);
    } catch {
      // Treat already-gone pane or closed server as success
      const live = await this.listPanes();
      if (live.some((p) => p.id === paneId)) {
        throw new Error(`Failed to close tmux pane ${paneId}`);
      }
    }
  }

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    try {
      const out = await this.runTmux(
        ["list-panes", "-a", "-F", "#{pane_id}\t#{pane_active}\t#{?pane_floating_flag,1,0}\t#{pane_title}"],
        2000,
      );
      return out
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => {
          const [id = "", active = "0", floating = "0", ...titleParts] = line.split("\t");
          return {
            id,
            focused: active === "1",
            floating: floating === "1",
            title: titleParts.join("\t") || undefined,
          };
        })
        .filter((p) => isValidPaneId(p.id));
    } catch {
      return [];
    }
  }
}
