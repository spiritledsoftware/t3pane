import { execCommand, parseSemverPair, resolveUserShell, versionAtLeast } from "../exec.ts";
import {
  TOP_RIGHT_FLOAT_BOUNDS_FRACTION,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitDirection,
  type SplitOptions,
} from "../types.ts";

export interface ZellijPaneGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function computeZellijTopRightGeometry(
  pane: ZellijPaneGeometry,
  opts: Pick<FloatOptions, "widthCols" | "heightRows">,
): ZellijPaneGeometry {
  const maxW = Math.max(12, pane.width - 1);
  const maxH = Math.max(6, pane.height - 2);
  const width = Math.min(maxW, Math.max(12, opts.widthCols + 2));
  const height = Math.min(maxH, Math.max(6, opts.heightRows + 2));
  const x = Math.max(pane.x, pane.x + pane.width - width - 1);
  const y = pane.y + 1;
  return { x, y, width, height };
}

export function buildZellijFloatArgs(
  argv: readonly string[],
  opts: FloatOptions,
  originPaneGeom?: ZellijPaneGeometry,
): string[] {
  const args = ["new-pane", "--floating", "--pinned", "true", "--close-on-exit"];
  if (opts.anchor === "top-right" && !opts.boundsFraction && originPaneGeom) {
    const geom = computeZellijTopRightGeometry(originPaneGeom, opts);
    args.push(
      "--x",
      String(geom.x),
      "--y",
      String(geom.y),
      "--width",
      String(geom.width),
      "--height",
      String(geom.height),
    );
  } else {
    const bounds =
      opts.boundsFraction ??
      (opts.anchor === "top-right" ? TOP_RIGHT_FLOAT_BOUNDS_FRACTION : undefined);
    if (bounds) {
      const [bx, by, bw, bh] = bounds;
      args.push(
        "--x",
        `${Math.max(0, Math.min(95, Math.round(bx * 100)))}%`,
        "--y",
        `${Math.max(0, Math.min(95, Math.round(by * 100)))}%`,
        "--width",
        `${Math.max(10, Math.min(95, Math.round(bw * 100)))}%`,
        "--height",
        `${Math.max(10, Math.min(95, Math.round(bh * 100)))}%`,
      );
    } else {
      const width = Math.max(12, opts.widthCols + 2);
      const height = Math.max(6, opts.heightRows + 2);
      args.push("--width", String(width), "--height", String(height));
    }
  }
  if (!opts.focus) args.push("--no-focus");
  if (opts.title) args.push("--name", opts.title);
  if (opts.cwd) args.push("--cwd", opts.cwd);
  args.push("--", ...argv);
  return args;
}

const TERMINAL_ID_RE = /^terminal_(\d+)$/;

function normalizePaneId(raw: string): string | null {
  const trimmed = raw.trim();
  if (TERMINAL_ID_RE.test(trimmed)) return trimmed;
  if (/^\d+$/.test(trimmed)) return `terminal_${trimmed}`;
  return null;
}

function numericPaneId(paneId: string): string | null {
  const m = paneId.match(TERMINAL_ID_RE);
  if (m) return m[1]!;
  if (/^\d+$/.test(paneId)) return paneId;
  return null;
}

export function parseZellijNumericPaneId(paneId?: string): number | null {
  if (!paneId) return null;
  const raw = numericPaneId(paneId);
  if (raw === null) return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

interface ZellijPaneRow {
  readonly id: number;
  readonly is_plugin?: boolean;
  readonly is_floating?: boolean;
  readonly exited?: boolean;
  readonly tab_id?: number;
  readonly title?: string;
  readonly pane_x?: number;
  readonly pane_y?: number;
  readonly pane_columns?: number;
  readonly pane_rows?: number;
  readonly pane_content_x?: number;
  readonly pane_content_y?: number;
  readonly pane_content_columns?: number;
  readonly pane_content_rows?: number;
}

interface ZellijTabRow {
  readonly tab_id: number;
  readonly are_floating_panes_visible?: boolean;
}

export class ZellijMuxProvider implements MuxProvider {
  readonly name = "zellij" as const;
  readonly capabilities: MuxCapabilities = {
    nativeSplits: true,
    nativeFloats: true,
    focusById: true,
    focusDirection: true,
    nativeShell: true,
  };

  private readonly sessionName: string;
  private readonly initialPaneId: string | null;
  private readonly exec: typeof execCommand;

  constructor(
    sessionName: string,
    initialPaneId: string | null,
    exec: typeof execCommand = execCommand,
  ) {
    this.sessionName = sessionName;
    this.initialPaneId = initialPaneId;
    this.exec = exec;
  }

  static async create(
    sessionName = process.env.ZELLIJ_SESSION_NAME,
    paneIdEnv = process.env.ZELLIJ_PANE_ID,
  ): Promise<ZellijMuxProvider | null> {
    if (!sessionName || !paneIdEnv) return null;
    const normalized = normalizePaneId(paneIdEnv);
    if (!normalized) return null;
    try {
      const res = await execCommand(["zellij", "--version"], {
        removeEnv: ["ZELLIJ_PANE_ID"],
        timeoutMs: 2000,
      });
      if (res.exitCode !== 0) return null;
      const version = parseSemverPair(res.stdout);
      // neopane requires zellij >= 0.46.0 for reliable new-pane beside target
      if (!versionAtLeast(version, 0, 46, 0)) return null;
      return new ZellijMuxProvider(sessionName, normalized);
    } catch {
      return null;
    }
  }

  private async runZellij(
    actionArgs: readonly string[],
    options?: { readonly originPaneId?: string; readonly timeoutMs?: number; readonly cwd?: string },
  ) {
    const env: Record<string, string | undefined> = {};
    if (options?.originPaneId) {
      const num = numericPaneId(options.originPaneId);
      if (num) env.ZELLIJ_PANE_ID = num;
    }
    return this.exec(["zellij", "--session", this.sessionName, "action", ...actionArgs], {
      removeEnv: options?.originPaneId ? [] : ["ZELLIJ_PANE_ID"],
      env,
      cwd: options?.cwd,
      timeoutMs: options?.timeoutMs ?? 4000,
    });
  }

  async findCurrentPane(): Promise<string | null> {
    return this.initialPaneId;
  }

  private async fetchRawPanes(): Promise<ZellijPaneRow[]> {
    const res = await this.runZellij(["list-panes", "--json", "--all"], { timeoutMs: 2000 });
    if (res.exitCode !== 0) return [];
    try {
      return JSON.parse(res.stdout) as ZellijPaneRow[];
    } catch {
      return [];
    }
  }

  private async resolveOriginPaneGeometry(originPaneId?: string): Promise<ZellijPaneGeometry | undefined> {
    const num = parseZellijNumericPaneId(originPaneId);
    if (num === null) return undefined;
    const panes = await this.fetchRawPanes();
    const row = panes.find((p) => !p.is_plugin && !p.exited && p.id === num);
    if (!row) return undefined;
    const x = row.pane_x ?? row.pane_content_x;
    const y = row.pane_y ?? row.pane_content_y;
    const width = row.pane_columns ?? row.pane_content_columns;
    const height = row.pane_rows ?? row.pane_content_rows;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      width < 12 ||
      height < 6
    ) {
      return undefined;
    }
    return { x, y, width, height };
  }

  private async findVisibleFloatTabForOrigin(originPaneId?: string): Promise<number | null> {
    const num = parseZellijNumericPaneId(originPaneId);
    if (num === null) return null;
    const panes = await this.fetchRawPanes();
    const row = panes.find((p) => !p.is_plugin && p.id === num);
    if (row?.tab_id === undefined) return null;
    const tabsRes = await this.runZellij(["list-tabs", "--json", "--all"], { timeoutMs: 2000 });
    if (tabsRes.exitCode !== 0) return null;
    try {
      const tabs = JSON.parse(tabsRes.stdout) as ZellijTabRow[];
      const tab = tabs.find((t) => t.tab_id === row.tab_id);
      return tab?.are_floating_panes_visible ? row.tab_id : null;
    } catch {
      return null;
    }
  }

  async openSplit(argv: readonly string[], opts: SplitOptions): Promise<string> {
    const origin = opts.originPaneId ?? this.initialPaneId ?? undefined;
    // Zellij splits fail if floating panes are currently visible on the origin tab
    const hiddenFloatTab = await this.findVisibleFloatTabForOrigin(origin);
    if (hiddenFloatTab !== null) {
      await this.runZellij(["hide-floating-panes", "--tab-id", String(hiddenFloatTab)], {
        timeoutMs: 1500,
      });
    }

    try {
      const zellijDir = opts.direction === "left" || opts.direction === "right" ? "right" : "down";
      const args = ["new-pane", "--close-on-exit", "--direction", zellijDir];
      if (!opts.focus) args.push("--no-focus");
      if (opts.title) args.push("--name", opts.title);
      if (opts.cwd) args.push("--cwd", opts.cwd);
      args.push("--", ...argv);

      const res = await this.runZellij(args, { originPaneId: origin, timeoutMs: 3500 });
      if (res.exitCode !== 0) {
        throw new Error(`zellij new-pane failed (${res.exitCode}): ${res.stderr.trim()}`);
      }
      const firstLine = res.stdout.split("\n")[0] ?? "";
      const newId = normalizePaneId(firstLine);
      if (!newId) {
        throw new Error(`Unexpected zellij new-pane output: ${res.stdout.trim()}`);
      }

      // For left/up, swap the newly created pane to the requested side
      if (opts.direction === "left" || opts.direction === "up") {
        try {
          await this.runZellij(["move-pane", "--pane-id", newId, opts.direction], { timeoutMs: 2000 });
        } catch {}
      }

      return newId;
    } finally {
      if (hiddenFloatTab !== null) {
        await this.runZellij(["show-floating-panes", "--tab-id", String(hiddenFloatTab)], {
          timeoutMs: 1000,
        }).catch(() => {});
      }
    }
  }

  async openFloat(argv: readonly string[], opts: FloatOptions): Promise<string> {
    const origin = opts.originPaneId ?? this.initialPaneId ?? undefined;
    const originPaneGeom =
      opts.anchor === "top-right" && !opts.boundsFraction
        ? await this.resolveOriginPaneGeometry(origin)
        : undefined;
    const args = buildZellijFloatArgs(argv, opts, originPaneGeom);

    const res = await this.runZellij(args, { originPaneId: origin, timeoutMs: 4000 });
    if (res.exitCode !== 0) {
      throw new Error(`zellij floating new-pane failed (${res.exitCode}): ${res.stderr.trim()}`);
    }
    const newId = normalizePaneId((res.stdout.split("\n")[0] ?? "").trim());
    if (!newId) {
      throw new Error(`Unexpected zellij float output: ${res.stdout.trim()}`);
    }
    return newId;
  }

  async openShell(cwd: string, opts: SplitOptions): Promise<string> {
    const shell = resolveUserShell();
    return this.openSplit([shell, "-l"], { ...opts, cwd, focus: opts.focus ?? true });
  }

  async focusPane(paneId: string): Promise<void> {
    const normalized = normalizePaneId(paneId);
    if (!normalized) return;
    const res = await this.runZellij(["focus-pane-id", normalized], { timeoutMs: 2000 });
    if (res.exitCode !== 0) {
      // Zellij exits with code 2 when the pane is already focused
      if (res.exitCode === 2 && res.stderr.toLowerCase().includes("already focused")) {
        return;
      }
      throw new Error(`zellij focus-pane-id failed (${res.exitCode}): ${res.stderr.trim()}`);
    }
  }

  async focusDirection(direction: SplitDirection): Promise<void> {
    await this.runZellij(["move-focus", direction], { timeoutMs: 2000 });
  }

  async closePane(paneId: string): Promise<void> {
    const normalized = normalizePaneId(paneId);
    if (!normalized) return;
    const res = await this.runZellij(["close-pane", "--pane-id", normalized], { timeoutMs: 2000 });
    if (res.exitCode !== 0) {
      const msg = res.stderr.toLowerCase();
      if (msg.includes("no active session") || msg.includes("not found")) return;
      const panes = await this.listPanes();
      if (!panes.some((p) => p.id === normalized)) return;
      throw new Error(`zellij close-pane failed (${res.exitCode}): ${res.stderr.trim()}`);
    }
  }

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    const raw = await this.fetchRawPanes();
    return raw
      .filter((p) => !p.is_plugin && !p.exited)
      .map((p) => ({
        id: `terminal_${p.id}`,
        floating: Boolean(p.is_floating),
        title: p.title,
      }));
  }
}
