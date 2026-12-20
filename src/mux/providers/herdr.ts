import { resolveUserShell, sendUnixJsonRpc } from "../exec.ts";
import {
  MuxUnsupportedError,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitDirection,
  type SplitOptions,
} from "../types.ts";

interface HerdrResponse<T = Record<string, unknown>> {
  readonly id?: string | number;
  readonly result?: T;
  readonly error?: { readonly code?: string; readonly message?: string };
}

interface HerdrSnapshot {
  readonly focused_pane_id?: string;
  readonly tabs?: ReadonlyArray<{
    readonly tab_id: string;
    readonly workspace_id: string;
    readonly pane_ids?: ReadonlyArray<string>;
  }>;
  readonly layouts?: ReadonlyArray<{
    readonly tab_id: string;
    readonly zoomed?: boolean;
    readonly panes?: ReadonlyArray<{ readonly pane_id: string }>;
  }>;
}

export class HerdrMuxProvider implements MuxProvider {
  readonly name = "herdr" as const;
  readonly capabilities: MuxCapabilities = {
    nativeSplits: true,
    nativeFloats: false, // herdr does not support floating panes -> falls back to in-pane modal
    focusById: true,
    focusDirection: true,
    nativeShell: true,
  };

  private readonly socketPath: string;
  private readonly initialPaneId: string;
  private reqSeq = 1;

  constructor(socketPath: string, initialPaneId: string) {
    this.socketPath = socketPath;
    this.initialPaneId = initialPaneId;
  }

  static async create(
    socketPath = process.env.HERDR_SOCKET_PATH,
    paneId = process.env.HERDR_PANE_ID,
  ): Promise<HerdrMuxProvider | null> {
    if (!socketPath || !paneId) return null;
    try {
      const reply = await sendUnixJsonRpc<HerdrResponse<{ protocol?: number }>>(
        socketPath,
        { id: "ping-1", method: "ping", params: {} },
        1500,
      );
      if (reply.error) return null;
      const protocol = reply.result?.protocol ?? 0;
      if (protocol < 22) return null;
      return new HerdrMuxProvider(socketPath, paneId);
    } catch {
      return null;
    }
  }

  private async rpc<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 3000,
  ): Promise<T> {
    const id = `t3pane-${this.reqSeq++}`;
    const reply = await sendUnixJsonRpc<HerdrResponse<T>>(
      this.socketPath,
      { id, method, params },
      timeoutMs,
    );
    if (reply.error) {
      const err = new Error(`herdr ${method} failed (${reply.error.code ?? "error"}): ${reply.error.message ?? ""}`);
      (err as Error & { code?: string }).code = reply.error.code;
      throw err;
    }
    return (reply.result ?? {}) as T;
  }

  async findCurrentPane(): Promise<string | null> {
    return this.initialPaneId;
  }

  private async findOriginContext(originPaneId: string) {
    const res = await this.rpc<{ snapshot?: HerdrSnapshot }>("session.snapshot", {});
    const snap = res.snapshot ?? (res as unknown as HerdrSnapshot);
    const tabs = snap.tabs ?? [];
    for (const tab of tabs) {
      if (tab.pane_ids?.includes(originPaneId)) {
        const layout = snap.layouts?.find((l) => l.tab_id === tab.tab_id);
        return {
          tabId: tab.tab_id,
          workspaceId: tab.workspace_id,
          zoomed: Boolean(layout?.zoomed),
          focusedPaneId: snap.focused_pane_id,
        };
      }
    }
    // Fallback: search layout panes
    for (const layout of snap.layouts ?? []) {
      if (layout.panes?.some((p) => p.pane_id === originPaneId)) {
        const tab = tabs.find((t) => t.tab_id === layout.tab_id);
        if (tab) {
          return {
            tabId: tab.tab_id,
            workspaceId: tab.workspace_id,
            zoomed: Boolean(layout.zoomed),
            focusedPaneId: snap.focused_pane_id,
          };
        }
      }
    }
    throw new Error(`herdr origin pane ${originPaneId} not found in session.snapshot`);
  }

  async openSplit(argv: readonly string[], opts: SplitOptions): Promise<string> {
    const origin = opts.originPaneId ?? this.initialPaneId;
    const ctx = await this.findOriginContext(origin);
    if (ctx.zoomed) {
      throw new Error("Cannot split a zoomed herdr tab");
    }

    // herdr pane.split takes no argv, so create a temporary tab with layout.apply and move it beside origin
    const applied = await this.rpc<{ layout?: { root?: { pane_id?: string } } }>("layout.apply", {
      workspace_id: ctx.workspaceId,
      focus: false,
      ...(opts.title ? { tab_label: opts.title } : {}),
      root: {
        type: "pane",
        command: [...argv],
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
      },
    });
    const newPaneId = applied.layout?.root?.pane_id;
    if (!newPaneId) {
      throw new Error("herdr layout.apply did not return a pane_id");
    }

    try {
      const before = opts.direction === "left" || opts.direction === "up";
      const splitAxis = opts.direction === "left" || opts.direction === "right" ? "right" : "down";
      const desiredRatio = Math.max(0.1, Math.min(0.9, opts.ratio ?? 0.5));
      // herdr ratio is always the first pane's share
      const firstRatio = before ? desiredRatio : 1 - desiredRatio;

      await this.rpc("pane.move", {
        pane_id: newPaneId,
        focus: Boolean(opts.focus),
        destination: {
          type: "tab",
          tab_id: ctx.tabId,
          target_pane_id: origin,
          split: splitAxis,
          ratio: firstRatio,
        },
      });

      if (before) {
        await this.rpc("pane.swap", {
          source_pane_id: newPaneId,
          target_pane_id: origin,
        });
        if (!opts.focus && ctx.focusedPaneId) {
          await this.rpc("pane.focus", { pane_id: ctx.focusedPaneId }).catch(() => {});
        }
      }

      return newPaneId;
    } catch (err) {
      await this.closePane(newPaneId).catch(() => {});
      throw err;
    }
  }

  async openFloat(_argv: readonly string[], _opts: FloatOptions): Promise<string> {
    throw new MuxUnsupportedError("herdr", "nativeFloats");
  }

  async openShell(cwd: string, opts: SplitOptions): Promise<string> {
    const shell = resolveUserShell();
    return this.openSplit([shell, "-l"], { ...opts, cwd, focus: opts.focus ?? true });
  }

  async focusPane(paneId: string): Promise<void> {
    await this.rpc("pane.focus", { pane_id: paneId }, 2000);
  }

  async focusDirection(direction: SplitDirection): Promise<void> {
    const res = await this.rpc<{ snapshot?: HerdrSnapshot }>("session.snapshot", {});
    const snap = res.snapshot ?? (res as unknown as HerdrSnapshot);
    const from = snap.focused_pane_id ?? this.initialPaneId;
    await this.rpc("pane.focus_direction", { pane_id: from, direction }, 2000);
  }

  async closePane(paneId: string): Promise<void> {
    try {
      await this.rpc("pane.close", { pane_id: paneId }, 2000);
    } catch (err) {
      if ((err as Error & { code?: string }).code === "pane_not_found") return;
      throw err;
    }
  }

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    try {
      const res = await this.rpc<{ snapshot?: HerdrSnapshot }>("session.snapshot", {}, 2000);
      const snap = res.snapshot ?? (res as unknown as HerdrSnapshot);
      const paneIds = new Set<string>();
      for (const tab of snap.tabs ?? []) {
        for (const id of tab.pane_ids ?? []) {
          if (typeof id === "string" && id.length > 0) {
            paneIds.add(id);
          }
        }
      }
      for (const layout of snap.layouts ?? []) {
        for (const pane of layout.panes ?? []) {
          const id = pane?.pane_id;
          if (typeof id === "string" && id.length > 0) {
            paneIds.add(id);
          }
        }
      }
      return [...paneIds].map((id) => ({
        id,
        focused: id === snap.focused_pane_id,
      }));
    } catch {
      return [];
    }
  }
}
