import { execCommand } from "../exec.ts";
import {
  CENTER_FLOAT_BOUNDS_FRACTION,
  TOP_RIGHT_FLOAT_BOUNDS_FRACTION,
  type FloatBoundsFraction,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitDirection,
  type SplitOptions,
} from "../types.ts";

interface RexLayoutNode {
  readonly rect?: readonly number[];
  readonly block_id?: string | null;
  readonly split?: {
    readonly before?: RexLayoutNode;
    readonly after?: RexLayoutNode;
  };
}

interface RexSessionViewWindow {
  readonly window_id?: string | null;
  readonly tiled_zoomed_block_id?: string | null;
  readonly layers?: ReadonlyArray<{
    readonly kind?: string;
    readonly bounds?: readonly number[];
    readonly layout?: RexLayoutNode | null;
  }> | null;
}

export interface RexSessionView {
  readonly windows?: ReadonlyArray<RexSessionViewWindow> | null;
}

function isBoundsTuple(rect: readonly number[] | undefined): rect is FloatBoundsFraction {
  return (
    Array.isArray(rect) &&
    rect.length === 4 &&
    rect.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    rect[2]! > 0 &&
    rect[3]! > 0
  );
}

function findBlockRectInLayout(
  node: RexLayoutNode | null | undefined,
  blockId: string,
): FloatBoundsFraction | null {
  if (!node) return null;
  if (node.block_id === blockId && isBoundsTuple(node.rect)) {
    return node.rect;
  }
  if (node.split) {
    return (
      findBlockRectInLayout(node.split.before, blockId) ??
      findBlockRectInLayout(node.split.after, blockId)
    );
  }
  return null;
}

export function findRexBlockLocation(
  view: RexSessionView,
  blockId: string,
): { readonly windowId?: string; readonly rect: FloatBoundsFraction } | null {
  for (const win of view.windows ?? []) {
    const windowId = win.window_id ?? undefined;
    if (win.tiled_zoomed_block_id === blockId) {
      return { windowId, rect: [0, 0, 1, 1] };
    }
    for (const layer of win.layers ?? []) {
      const rect = findBlockRectInLayout(layer.layout, blockId);
      if (rect) {
        if (layer.kind === "floating" && isBoundsTuple(layer.bounds)) {
          const [lx, ly, lw, lh] = layer.bounds;
          return {
            windowId,
            rect: [lx + rect[0] * lw, ly + rect[1] * lh, rect[2] * lw, rect[3] * lh],
          };
        }
        return { windowId, rect };
      }
    }
  }
  return null;
}

export function computeRexTopRightBounds(blockRect: FloatBoundsFraction): FloatBoundsFraction {
  const [px, py, pw, ph] = blockRect;
  const marginX = Math.min(0.015, pw * 0.04);
  const marginY = Math.min(0.04, ph * 0.06);
  const maxW = Math.max(0.12, pw - marginX * 2);
  const w = Number(Math.min(1, maxW, Math.min(0.28, Math.max(0.18, pw * 0.55))).toFixed(4));
  const h = Number(Math.min(1, Math.min(0.72, Math.max(0.24, ph * 0.72))).toFixed(4));
  const x = Number(
    Math.max(0, Math.min(1 - w, Math.max(px, px + pw - w - marginX))).toFixed(4),
  );
  const y = Number(Math.max(0, Math.min(1 - h, Math.max(py, py + marginY))).toFixed(4));
  return [x, y, w, h];
}

export function buildRexFloatPayload(
  argv: readonly string[],
  opts: FloatOptions,
  resolved?: { readonly bounds?: FloatBoundsFraction; readonly windowId?: string },
): Record<string, unknown> {
  const defaultBounds =
    opts.anchor === "top-right" ? TOP_RIGHT_FLOAT_BOUNDS_FRACTION : CENTER_FLOAT_BOUNDS_FRACTION;
  const bounds = resolved?.bounds ?? opts.boundsFraction ?? defaultBounds;
  return {
    ...(resolved?.windowId ? { window_id: resolved.windowId } : {}),
    bounds: bounds.map((n) => (Number.isInteger(n) ? n : Number(n.toFixed(4)))),
    focus: opts.focus ?? true,
    layout: {
      block: {
        flavor: "com.superlogical.terminal.shell",
        label: opts.title ?? "t3pane",
        options: {
          shell: "none",
          command: [...argv],
          ...(opts.cwd ? { cwd: opts.cwd } : {}),
        },
      },
    },
  };
}

function rexDirection(dir: SplitDirection): "left" | "right" | "above" | "below" {
  switch (dir) {
    case "left":
      return "left";
    case "right":
      return "right";
    case "up":
      return "above";
    case "down":
      return "below";
  }
}

function rexFocusDirection(dir: SplitDirection): "left" | "right" | "up" | "down" {
  return dir;
}

export class RexMuxProvider implements MuxProvider {
  readonly name = "rex" as const;
  readonly capabilities: MuxCapabilities = {
    nativeSplits: true,
    nativeFloats: true,
    focusById: true,
    focusDirection: true,
    nativeShell: true,
  };

  private readonly serverArg: readonly string[];
  private readonly exec: typeof execCommand;
  private cachedSessionId: string | null = process.env.REX_SESSION || null;
  private cachedOriginBlock: string | null = process.env.REX_BLOCK || null;

  constructor(options?: {
    readonly server?: string;
    readonly session?: string;
    readonly block?: string;
    readonly exec?: typeof execCommand;
  }) {
    const srv = options?.server ?? process.env.REX_SERVER;
    this.serverArg = srv ? ["-S", srv] : [];
    this.exec = options?.exec ?? execCommand;
    if (options?.session) this.cachedSessionId = options.session;
    if (options?.block) this.cachedOriginBlock = options.block;
  }

  private async runRex(args: readonly string[], timeoutMs = 5000): Promise<string> {
    const res = await this.exec(["rex", ...this.serverArg, ...args], { timeoutMs });
    if (res.exitCode !== 0) {
      throw new Error(`rex ${args.slice(0, 2).join(" ")} failed (${res.exitCode}): ${res.stderr.trim() || res.stdout.trim()}`);
    }
    return res.stdout;
  }

  async findCurrentPane(): Promise<string | null> {
    if (this.cachedOriginBlock) return this.cachedOriginBlock;
    try {
      const out = await this.runRex(["whoami", "--json"], 3000);
      const parsed = JSON.parse(out) as {
        block_id?: string;
        session_id?: string;
        location?: { block_id?: string; session_id?: string };
      };
      const block = parsed.block_id ?? parsed.location?.block_id ?? null;
      const session = parsed.session_id ?? parsed.location?.session_id ?? null;
      if (session) this.cachedSessionId = session;
      if (block) this.cachedOriginBlock = block;
      return block;
    } catch {
      return null;
    }
  }

  private async resolveSessionTarget(originBlock?: string): Promise<string | null> {
    if (originBlock) return originBlock;
    if (this.cachedOriginBlock) return this.cachedOriginBlock;
    if (this.cachedSessionId) return this.cachedSessionId;
    await this.findCurrentPane();
    return this.cachedOriginBlock ?? this.cachedSessionId;
  }

  async openSplit(argv: readonly string[], opts: SplitOptions): Promise<string> {
    const args: string[] = ["split", `--split=${rexDirection(opts.direction)}`, "--shell=none", "--json"];
    const origin = opts.originPaneId ?? this.cachedOriginBlock;
    if (origin) {
      this.cachedOriginBlock = origin;
      args.push("-s", origin, "-b", origin);
    } else if (this.cachedSessionId) {
      args.push("-s", this.cachedSessionId);
    }
    if (opts.ratio !== undefined) {
      const pct = Math.max(10, Math.min(90, Math.round(opts.ratio * 100)));
      args.push(`--ratio=${pct}`);
    }
    if (opts.cwd) {
      args.push("-c", opts.cwd);
    }
    if (opts.title) {
      args.push("--label", opts.title);
    }
    args.push(`--focus=${opts.focus ? "true" : "false"}`);
    args.push("--", ...argv);

    const out = await this.runRex(args, 5000);
    return this.extractBlockId(out);
  }

  async openFloat(argv: readonly string[], opts: FloatOptions): Promise<string> {
    const sessionRef = await this.resolveSessionTarget(opts.originPaneId);
    let resolved: { readonly bounds?: FloatBoundsFraction; readonly windowId?: string } | undefined;
    if (opts.anchor === "top-right" && !opts.boundsFraction && opts.originPaneId) {
      try {
        const viewArgs = ["api", "call"];
        if (sessionRef) viewArgs.push("-s", sessionRef);
        viewArgs.push("session.view", "{}");
        const viewOut = await this.runRex(viewArgs, 1500);
        const view = JSON.parse(viewOut) as RexSessionView;
        const loc = findRexBlockLocation(view, opts.originPaneId);
        if (loc) {
          resolved = {
            bounds: computeRexTopRightBounds(loc.rect),
            windowId: loc.windowId,
          };
        }
      } catch {}
    }

    const payload = buildRexFloatPayload(argv, opts, resolved);

    const apiArgs = ["api", "call"];
    if (sessionRef) apiArgs.push("-s", sessionRef);
    apiArgs.push("session.new_layer", JSON.stringify(payload));

    const out = await this.runRex(apiArgs, 5000);
    const blockId = this.extractBlockId(out);

    // Best-effort disown so Rex manages geometry cleanly
    try {
      const disownArgs = ["api", "call"];
      if (sessionRef) disownArgs.push("-s", sessionRef);
      disownArgs.push("session.disown_block", JSON.stringify({ block_ids: [blockId] }));
      await this.runRex(disownArgs, 2000);
    } catch {}

    return blockId;
  }

  async openShell(cwd: string, opts: SplitOptions): Promise<string> {
    const args: string[] = [
      "split",
      `--split=${rexDirection(opts.direction)}`,
      "-c",
      cwd,
      "--json",
    ];
    const origin = opts.originPaneId ?? this.cachedOriginBlock;
    if (origin) {
      this.cachedOriginBlock = origin;
      args.push("-s", origin, "-b", origin);
    } else if (this.cachedSessionId) {
      args.push("-s", this.cachedSessionId);
    }
    if (opts.ratio !== undefined) {
      const pct = Math.max(10, Math.min(90, Math.round(opts.ratio * 100)));
      args.push(`--ratio=${pct}`);
    }
    if (opts.title) {
      args.push("--label", opts.title);
    }
    args.push(`--focus=${opts.focus ?? true ? "true" : "false"}`);

    const out = await this.runRex(args, 5000);
    return this.extractBlockId(out);
  }

  async focusPane(paneId: string): Promise<void> {
    await this.runRex(["block", "focus", paneId], 2000);
  }

  async focusDirection(direction: SplitDirection): Promise<void> {
    const sessionRef = await this.resolveSessionTarget();
    const args = ["api", "call"];
    if (sessionRef) args.push("-s", sessionRef);
    args.push(
      "session.focus_direction",
      JSON.stringify({ direction: rexFocusDirection(direction), wrap: false }),
    );
    await this.runRex(args, 2000);
  }

  async closePane(paneId: string): Promise<void> {
    try {
      await this.runRex(["block", "close", paneId], 2000);
    } catch (err) {
      const msg = String(err).toLowerCase();
      if (msg.includes("not found") || msg.includes("not_found") || msg.includes("no such")) {
        return;
      }
      throw err;
    }
  }

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    try {
      const args = ["block", "ls", "--json"];
      const sessionRef = await this.resolveSessionTarget();
      if (sessionRef) args.push("-s", sessionRef);
      const out = await this.runRex(args, 2000);
      type RexBlockItem = { block_id?: string; id?: string; label?: string; focused?: boolean };
      const parsed = JSON.parse(out) as
        | ReadonlyArray<RexBlockItem>
        | { readonly blocks?: ReadonlyArray<RexBlockItem> };
      const blocks: ReadonlyArray<RexBlockItem> = Array.isArray(parsed)
        ? parsed
        : ("blocks" in parsed && parsed.blocks ? parsed.blocks : []);
      return blocks
        .map((b) => ({
          id: b.block_id ?? b.id ?? "",
          title: b.label,
          focused: b.focused,
        }))
        .filter((b) => b.id.length > 0);
    } catch {
      return [];
    }
  }

  private extractBlockId(stdout: string): string {
    const parsed = JSON.parse(stdout) as {
      block_id?: string;
      block?: { block_id?: string; id?: string };
      block_ids?: string[];
      id?: string;
    };
    const id = parsed.block_id ?? parsed.block?.block_id ?? parsed.block?.id ?? parsed.block_ids?.[0] ?? parsed.id;
    if (!id) {
      throw new Error(`Unexpected rex JSON response (missing block_id): ${stdout.trim()}`);
    }
    return id;
  }
}
