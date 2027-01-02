import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execCommand, resolveUserShell, sendUnixJsonRpc } from "../exec.ts";
import {
  MuxUnsupportedError,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitDirection,
  type SplitOptions,
} from "../types.ts";

interface HcRpcReply<T = Record<string, unknown>> {
  readonly jsonrpc?: string;
  readonly id?: number;
  readonly result?: T;
  readonly error?: { readonly code?: number; readonly message?: string; readonly data?: { readonly kind?: string } };
}

interface HerdrAppDocBlock {
  readonly id?: string;
  readonly pane?: string;
  readonly content?: { readonly terminal?: string };
}

function findHerdrAppBinary(): string | null {
  const localBin = path.join(os.homedir(), ".local", "bin", "herdr-app");
  const fromPath = Bun.which("herdr-app");
  if (fromPath) return fromPath;
  if (fs.existsSync(localBin)) return localBin;
  return null;
}

export class HerdrAppMuxProvider implements MuxProvider {
  readonly name = "herdr-app" as const;
  readonly capabilities: MuxCapabilities = {
    nativeSplits: true,
    nativeFloats: false, // herdr-app does not support floating panes -> graceful in-pane modal fallback
    focusById: true,
    focusDirection: true,
    nativeShell: true,
  };

  private readonly socketPath: string;
  private readonly initialTerminalId: string;
  private readonly cliPath: string;
  private rpcSeq = 1;

  constructor(socketPath: string, initialTerminalId: string, cliPath: string) {
    this.socketPath = socketPath;
    this.initialTerminalId = initialTerminalId;
    this.cliPath = cliPath;
  }

  static async create(
    socketPath = process.env.HC_TERMINAL_SOCKET,
    terminalId = process.env.HC_TERMINAL_ID,
  ): Promise<HerdrAppMuxProvider | null> {
    if (!socketPath || !terminalId || terminalId.includes("/")) return null;
    const cli = findHerdrAppBinary();
    if (!cli) return null;
    try {
      const hello = await sendUnixJsonRpc<HcRpcReply<{ generation?: number; methods?: string[] }>>(
        socketPath,
        { jsonrpc: "2.0", id: 1, method: "hello", params: {} },
        1500,
      );
      if (hello.error || hello.result?.generation !== 1) return null;
      const methods = hello.result.methods ?? [];
      if (!methods.includes("terminal.get") || !methods.includes("doc.get")) return null;
      const status = await execCommand([cli, "status"], { timeoutMs: 1500 });
      if (status.exitCode !== 0) return null;
      return new HerdrAppMuxProvider(socketPath, terminalId, cli);
    } catch {
      return null;
    }
  }

  private async hcRpc<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 2500,
  ): Promise<T> {
    const reply = await sendUnixJsonRpc<HcRpcReply<T>>(
      this.socketPath,
      { jsonrpc: "2.0", id: this.rpcSeq++, method, params },
      timeoutMs,
    );
    if (reply.error) {
      const err = new Error(`hc ${method} failed: ${reply.error.message ?? "error"}`);
      (err as Error & { kind?: string }).kind = reply.error.data?.kind;
      throw err;
    }
    return (reply.result ?? {}) as T;
  }

  private async runAppDo(command: string, payload: Record<string, unknown>, timeoutMs = 4000): Promise<string> {
    const res = await execCommand([this.cliPath, "do", command, JSON.stringify(payload)], { timeoutMs });
    if (res.exitCode !== 0) {
      throw new Error(`herdr-app do ${command} failed (${res.exitCode}): ${res.stderr.trim()}`);
    }
    return res.stdout;
  }

  private extractBlocks(doc: unknown): HerdrAppDocBlock[] {
    const found: HerdrAppDocBlock[] = [];
    const visit = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      const rec = node as Record<string, unknown>;
      if (rec.content && typeof rec.content === "object" && "terminal" in rec.content) {
        found.push(rec as unknown as HerdrAppDocBlock);
      }
      for (const val of Object.values(rec)) {
        if (val && typeof val === "object") visit(val);
      }
    };
    visit(doc);
    return found;
  }

  private async resolveBlockPaneForTerminal(terminalId: string, timeoutMs = 1000): Promise<string | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const doc = await this.hcRpc("doc.get", { name: "herdr-app" }, 1500);
      const blocks = this.extractBlocks(doc);
      const match = blocks.find((b) => b.content?.terminal === terminalId);
      const paneId = match?.pane ?? match?.id;
      if (paneId) return paneId;
      await Bun.sleep(25);
    }
    return null;
  }

  async findCurrentPane(): Promise<string | null> {
    return this.initialTerminalId;
  }

  async openSplit(argv: readonly string[], opts: SplitOptions): Promise<string> {
    const originTerminal = opts.originPaneId ?? this.initialTerminalId;
    const originPane = await this.resolveBlockPaneForTerminal(originTerminal, 1000);
    if (!originPane) {
      throw new Error(`herdr-app could not resolve pane for terminal ${originTerminal}`);
    }

    const before = opts.direction === "left" || opts.direction === "up";
    const splitDir = opts.direction === "left" || opts.direction === "right" ? "right" : "down";
    const out = await this.runAppDo("pane.split", {
      direction: splitDir,
      pane: originPane,
      argv: [...argv],
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
    });

    const parsed = JSON.parse(out) as { terminal?: string };
    const newTerminal = parsed.terminal;
    if (!newTerminal) {
      throw new Error(`Unexpected herdr-app pane.split output: ${out.trim()}`);
    }

    // Do not respawn a shell when `t3pane attach` exits
    await this.hcRpc("terminal.keep", { terminal: newTerminal, keep: false }).catch(() => {});

    const newPane = await this.resolveBlockPaneForTerminal(newTerminal, 1000);
    if (!newPane) {
      await this.closePane(newTerminal).catch(() => {});
      throw new Error(`herdr-app pane for ${newTerminal} did not appear in doc.get`);
    }

    if (before) {
      await this.runAppDo("pane.swap", { pane: newPane, direction: opts.direction }).catch(() => {});
    }

    if (opts.ratio !== undefined) {
      const clamped = Math.max(0.1, Math.min(0.9, opts.ratio));
      const weight = clamped / (1 - clamped);
      await this.runAppDo("layout.resize", { id: newPane, weight }).catch(() => {});
    }

    return newTerminal;
  }

  async openFloat(_argv: readonly string[], _opts: FloatOptions): Promise<string> {
    throw new MuxUnsupportedError("herdr-app", "nativeFloats");
  }

  async openShell(cwd: string, opts: SplitOptions): Promise<string> {
    const shell = resolveUserShell();
    return this.openSplit([shell, "-l"], { ...opts, cwd, focus: opts.focus ?? true });
  }

  async focusPane(paneId: string): Promise<void> {
    const appPane = await this.resolveBlockPaneForTerminal(paneId, 500);
    if (!appPane) {
      throw new Error(`herdr-app could not resolve pane for terminal ${paneId}`);
    }
    await this.runAppDo("pane.focus", { pane: appPane }, 2000);
  }

  async focusDirection(direction: SplitDirection): Promise<void> {
    await this.runAppDo("pane.go", { direction }, 2000);
  }

  async closePane(paneId: string): Promise<void> {
    try {
      await this.hcRpc("terminal.kill", { terminal: paneId }, 2000);
    } catch (err) {
      if ((err as Error & { kind?: string }).kind === "not_found") return;
      throw err;
    }
  }

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    try {
      const res = await this.hcRpc<{ terminals?: ReadonlyArray<{ id?: string; terminal?: string }> }>(
        "terminal.list",
        {},
        2000,
      );
      return (res.terminals ?? [])
        .map((t) => ({ id: t.terminal ?? t.id ?? "" }))
        .filter((t) => t.id.length > 0);
    } catch {
      return [];
    }
  }
}
