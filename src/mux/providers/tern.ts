import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  MuxUnsupportedError,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitDirection,
  type SplitOptions,
} from "../types.ts";
import {
  TERN_CLIENT_KIND_CLI,
  TERN_MIN_SWAP_VERSION,
  TERN_PROTOCOL_VERSION,
  TernFrameDecoder,
  decodeReply,
  encodeFrame,
  encodeRequest,
  type TernClientInfo,
  type TernPaneInfo,
  type TernReply,
  type TernRequest,
} from "./ternProto.ts";

const PANE_ID_RE = /^\d+$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const DEFAULT_CONNECT_TIMEOUT_MS = 1500;
const DEFAULT_OP_TIMEOUT_MS = 4000;
const MAX_SWAP_RETRIES = 12;
const SWAP_DEADLINE_MS = 5000;
const MIN_SPLIT_RATIO = 0.1;
const MAX_SPLIT_RATIO = 0.9;

export type TernNode =
  | { Leaf: number }
  | {
      Split: {
        id: number;
        axis: "Row" | "Column";
        ratio: number;
        a: TernNode;
        b: TernNode;
        [key: string]: unknown;
      };
    };

export interface TernPip {
  pane: number;
  owner: number;
  corner: string;
  size: { w: number; h: number };
  stashed?: string | null;
  raised: number;
  [key: string]: unknown;
}

export interface TernSavedTab {
  id: number;
  space: number;
  name: string | null;
  root: TernNode;
  focus: number;
  zoomed: boolean;
  pips?: TernPip[];
  sheets?: unknown[];
  [key: string]: unknown;
}

export interface TernSavedPane {
  id: number;
  cwd: string;
  command: string | null;
  browser?: unknown;
  file?: unknown;
  procs?: unknown;
  git?: unknown;
  sqlite?: unknown;
  notebook?: unknown;
  board?: unknown;
  canvas?: unknown;
  screen?: unknown;
  profiler?: unknown;
  disasm?: unknown;
  explorer?: unknown;
  carly?: boolean;
  chooser?: boolean;
  workplane?: unknown;
  plugin?: { fullscreen?: boolean; [key: string]: unknown } | null;
  [key: string]: unknown;
}

export interface TernStructure {
  spaces: Array<{ id: number; name: string; [key: string]: unknown }>;
  space: number;
  tabs: TernSavedTab[];
  active: number | null;
  panes: TernSavedPane[];
  recent: Array<[number, number]>;
  reveal?: number | null;
  [key: string]: unknown;
}

export type TernInspectReply = Extract<TernReply, { readonly kind: "inspect" }>;

function parsePaneIdBigInt(raw: string | undefined): bigint | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!PANE_ID_RE.test(trimmed)) return null;
  const val = BigInt(trimmed);
  if (val < 0n || val > MAX_SAFE_BIGINT) return null;
  return val;
}

function safeIdToNumber(id: bigint): number {
  if (id < 0n || id > MAX_SAFE_BIGINT) {
    throw new Error(`Tern ID exceeds JS safe integer range: ${id.toString()}`);
  }
  return Number(id);
}

/**
 * Compute Tern's default daemon socket path matching `stencil-hq/tern`
 * (`app/tern/src/daemon/mod.rs:848-878` & `lib/os/src/user.rs:136-174`).
 */
export function defaultTernDaemonSocket(
  env: Readonly<Record<string, string | undefined>> = process.env,
  runtime?: { readonly platform?: NodeJS.Platform; readonly homedir?: string },
): string | null {
  const platform = runtime?.platform ?? process.platform;
  const home = runtime?.homedir ?? os.homedir();

  if (platform === "win32") {
    const user = env.USERNAME?.trim();
    return user ? `\\\\.\\pipe\\tern-${user}` : null;
  }

  const runtimeDir = env.XDG_RUNTIME_DIR?.trim();
  if (runtimeDir && runtimeDir.startsWith("/")) {
    return path.posix.join(runtimeDir, "tern", "daemon.sock");
  }

  const explicitConfigDir = env.TERN_CONFIG_DIR?.trim();
  if (explicitConfigDir) {
    return path.posix.join(explicitConfigDir, "daemon.sock");
  }

  if (platform === "darwin") {
    return path.posix.join(home, "Library", "Application Support", "Tern", "daemon.sock");
  }

  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  const baseConfig =
    xdgConfig && xdgConfig.startsWith("/") ? xdgConfig : path.posix.join(home, ".config");
  return path.posix.join(baseConfig, "tern", "daemon.sock");
}

/**
 * Resolve the Tern daemon socket path matching `Script::socket()` precedence:
 * `TERN_DAEMON_SOCKET` -> `TERN_PANE_SOCKET` -> platform default.
 */
export function resolveTernSocketPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  runtime?: { readonly platform?: NodeJS.Platform; readonly homedir?: string },
): string | null {
  const daemonSock = env.TERN_DAEMON_SOCKET?.trim();
  if (daemonSock) return daemonSock;
  const paneSock = env.TERN_PANE_SOCKET?.trim();
  if (paneSock) return paneSock;
  return defaultTernDaemonSocket(env, runtime);
}

function parseStructure(layoutJson: string | undefined): TernStructure | null {
  if (!layoutJson) return null;
  try {
    const parsed = JSON.parse(layoutJson) as Partial<TernStructure>;
    if (!parsed || typeof parsed !== "object") return null;
    if (!Array.isArray(parsed.tabs)) parsed.tabs = [];
    if (!Array.isArray(parsed.panes)) parsed.panes = [];
    if (!Array.isArray(parsed.spaces)) parsed.spaces = [];
    if (!Array.isArray(parsed.recent)) parsed.recent = [];
    return parsed as TernStructure;
  } catch {
    return null;
  }
}

function isTerminalSavedPane(pane: TernSavedPane | undefined): boolean {
  if (!pane) return true;
  return (
    pane.browser == null &&
    pane.file == null &&
    pane.procs == null &&
    pane.git == null &&
    pane.sqlite == null &&
    pane.notebook == null &&
    pane.board == null &&
    pane.canvas == null &&
    pane.screen == null &&
    pane.profiler == null &&
    pane.disasm == null &&
    pane.explorer == null &&
    !pane.carly &&
    !pane.chooser &&
    pane.workplane == null &&
    pane.plugin == null
  );
}

function collectLeafIds(node: TernNode | undefined, out: number[]): void {
  if (!node) return;
  if ("Leaf" in node) {
    out.push(node.Leaf);
  } else if ("Split" in node && node.Split) {
    collectLeafIds(node.Split.a, out);
    collectLeafIds(node.Split.b, out);
  }
}

function structureContainsPane(structure: TernStructure | null, paneNum: number): boolean {
  if (!structure) return false;
  for (const tab of structure.tabs) {
    const leaves: number[] = [];
    collectLeafIds(tab.root, leaves);
    if (leaves.includes(paneNum)) return true;
    if (tab.pips?.some((pip) => pip.pane === paneNum)) return true;
  }
  return false;
}

function clampRatio(ratio: number): number {
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, Number.isFinite(ratio) ? ratio : 0.5));
}

function upsertRecentTab(structure: TernStructure, spaceId: number, tabId: number): void {
  const existing = structure.recent.find((pair) => pair[0] === spaceId);
  if (existing) {
    existing[1] = tabId;
  } else {
    structure.recent.push([spaceId, tabId]);
  }
}

function findTabForPane(
  structure: TernStructure,
  paneNum: number,
): { readonly tab: TernSavedTab; readonly isPip: boolean } | null {
  for (const tab of structure.tabs) {
    const leaves: number[] = [];
    collectLeafIds(tab.root, leaves);
    if (leaves.includes(paneNum)) {
      return { tab, isPip: false };
    }
    if (tab.pips?.some((pip) => pip.pane === paneNum)) {
      return { tab, isPip: true };
    }
  }
  return null;
}

function replaceLeafWithSplit(
  node: TernNode,
  targetLeaf: number,
  splitNode: TernNode,
): { readonly replaced: boolean; readonly next: TernNode } {
  if ("Leaf" in node) {
    if (node.Leaf === targetLeaf) {
      return { replaced: true, next: splitNode };
    }
    return { replaced: false, next: node };
  }
  const left = replaceLeafWithSplit(node.Split.a, targetLeaf, splitNode);
  if (left.replaced) {
    node.Split.a = left.next;
    return { replaced: true, next: node };
  }
  const right = replaceLeafWithSplit(node.Split.b, targetLeaf, splitNode);
  if (right.replaced) {
    node.Split.b = right.next;
    return { replaced: true, next: node };
  }
  return { replaced: false, next: node };
}

function firstLeafId(node: TernNode | undefined): number | null {
  if (!node) return null;
  if ("Leaf" in node) return node.Leaf;
  return firstLeafId(node.Split.a) ?? firstLeafId(node.Split.b);
}

function removeLeafFromTree(
  node: TernNode,
  targetLeaf: number,
): { readonly found: boolean; readonly next: TernNode | null; readonly heir: number | null } {
  if ("Leaf" in node) {
    if (node.Leaf === targetLeaf) {
      return { found: true, next: null, heir: null };
    }
    return { found: false, next: node, heir: null };
  }

  const left = removeLeafFromTree(node.Split.a, targetLeaf);
  if (left.found) {
    if (left.next === null) {
      return { found: true, next: node.Split.b, heir: firstLeafId(node.Split.b) };
    }
    node.Split.a = left.next;
    return { found: true, next: node, heir: left.heir };
  }

  const right = removeLeafFromTree(node.Split.b, targetLeaf);
  if (right.found) {
    if (right.next === null) {
      return { found: true, next: node.Split.a, heir: firstLeafId(node.Split.a) };
    }
    node.Split.b = right.next;
    return { found: true, next: node, heir: right.heir };
  }

  return { found: false, next: node, heir: null };
}

interface NormalizedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function computeLeafRects(
  node: TernNode,
  rect: NormalizedRect,
  out: Map<number, NormalizedRect>,
): void {
  if ("Leaf" in node) {
    out.set(node.Leaf, rect);
    return;
  }
  const ratio = clampRatio(node.Split.ratio);
  if (node.Split.axis === "Row") {
    const aw = rect.w * ratio;
    computeLeafRects(node.Split.a, { x: rect.x, y: rect.y, w: aw, h: rect.h }, out);
    computeLeafRects(node.Split.b, { x: rect.x + aw, y: rect.y, w: rect.w - aw, h: rect.h }, out);
  } else {
    const ah = rect.h * ratio;
    computeLeafRects(node.Split.a, { x: rect.x, y: rect.y, w: rect.w, h: ah }, out);
    computeLeafRects(node.Split.b, { x: rect.x, y: rect.y + ah, w: rect.w, h: rect.h - ah }, out);
  }
}

function findGeometricNeighbor(
  tab: TernSavedTab,
  direction: SplitDirection,
): number | null {
  const rects = new Map<number, NormalizedRect>();
  computeLeafRects(tab.root, { x: 0, y: 0, w: 1, h: 1 }, rects);

  const focusedPip = tab.pips?.find((p) => p.pane === tab.focus);
  const originLeaf = focusedPip ? focusedPip.owner : tab.focus;
  const cur = rects.get(originLeaf);
  if (!cur) return null;

  const eps = 1e-4;
  let bestId: number | null = null;
  let bestOverlap = 0;

  for (const [id, cand] of rects.entries()) {
    if (id === originLeaf) continue;
    let touches = false;
    let overlap = 0;

    switch (direction) {
      case "right":
        touches = Math.abs(cand.x - (cur.x + cur.w)) < eps;
        overlap = Math.min(cur.y + cur.h, cand.y + cand.h) - Math.max(cur.y, cand.y);
        break;
      case "left":
        touches = Math.abs(cand.x + cand.w - cur.x) < eps;
        overlap = Math.min(cur.y + cur.h, cand.y + cand.h) - Math.max(cur.y, cand.y);
        break;
      case "down":
        touches = Math.abs(cand.y - (cur.y + cur.h)) < eps;
        overlap = Math.min(cur.x + cur.w, cand.x + cand.w) - Math.max(cur.x, cand.x);
        break;
      case "up":
        touches = Math.abs(cand.y + cand.h - cur.y) < eps;
        overlap = Math.min(cur.x + cur.w, cand.x + cand.w) - Math.max(cur.x, cand.x);
        break;
    }

    if (touches && overlap > eps && overlap > bestOverlap) {
      bestOverlap = overlap;
      bestId = id;
    }
  }

  if (bestId !== null) return bestId;
  // From a focused PiP with no neighbor in that direction, fall back to its owner leaf
  if (focusedPip) return focusedPip.owner;
  return null;
}

function zoomTargetOf(tab: TernSavedTab, paneId: number): number {
  const pip = tab.pips?.find((p) => p.pane === paneId);
  return pip ? pip.owner : paneId;
}

function validateSplittableOrigin(
  structure: TernStructure,
  originNum: number,
): { readonly tab: TernSavedTab; readonly savedPane: TernSavedPane | undefined } {
  const located = findTabForPane(structure, originNum);
  if (!located) {
    throw new Error(`Tern origin pane ${originNum} not found in layout`);
  }
  if (located.isPip) {
    throw new Error(`Tern pane ${originNum} is a picture in picture (PiP) and cannot be split`);
  }
  const savedPane = structure.panes.find((p) => p.id === originNum);
  if (
    savedPane?.workplane != null ||
    (Array.isArray(located.tab.sheets) && located.tab.sheets.length > 0)
  ) {
    throw new Error(`Tern pane ${originNum} is inside a Workplane tab and cannot be split`);
  }
  if (savedPane?.plugin?.fullscreen) {
    throw new Error(`Tern pane ${originNum} is a fullscreen plugin block and cannot be split`);
  }
  return { tab: located.tab, savedPane };
}

class TernDaemonSession {
  readonly welcome: Extract<TernReply, { readonly kind: "welcome" }>;
  private readonly sock: net.Socket;
  private readonly decoder = new TernFrameDecoder();
  private readonly inbox: TernReply[] = [];
  private readonly failedSpawns: Array<{ readonly pane: bigint; readonly error: string }> = [];
  private waiter:
    | {
        readonly match: (reply: TernReply) => boolean;
        readonly resolve: (reply: TernReply) => void;
        readonly reject: (err: Error) => void;
        readonly timer: ReturnType<typeof setTimeout>;
      }
    | null = null;
  private closedError: Error | null = null;
  private nextId: bigint;
  private reqSeq = 1n;

  private constructor(sock: net.Socket, welcome: Extract<TernReply, { readonly kind: "welcome" }>) {
    this.sock = sock;
    this.welcome = welcome;
    this.nextId = welcome.ids;
  }

  static async connect(
    socketPath: string,
    windowKey: string,
    timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  ): Promise<TernDaemonSession> {
    const sock = net.createConnection(socketPath);
    const decoder = new TernFrameDecoder();

    const welcome = await new Promise<Extract<TernReply, { readonly kind: "welcome" }>>(
      (resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          sock.destroy();
          reject(new Error(`Tern daemon handshake timed out after ${timeoutMs}ms (${socketPath})`));
        }, timeoutMs);

        const cleanupListeners = () => {
          sock.off("connect", onConnect);
          sock.off("data", onData);
          sock.off("error", onError);
          sock.off("close", onClose);
        };

        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          cleanupListeners();
          sock.destroy();
          reject(err);
        };

        const onConnect = () => {
          const hello = encodeFrame(
            encodeRequest({
              kind: "hello",
              version: TERN_PROTOCOL_VERSION,
              clientKind: TERN_CLIENT_KIND_CLI,
              window: windowKey,
              fresh: false,
              every: false,
            }),
          );
          sock.write(hello);
        };

        const onData = (chunk: Buffer) => {
          let frames: Buffer[];
          try {
            frames = decoder.push(chunk);
          } catch (err) {
            fail(err instanceof Error ? err : new Error(String(err)));
            return;
          }
          for (const frame of frames) {
            let reply: TernReply;
            try {
              reply = decodeReply(frame);
            } catch (err) {
              fail(err instanceof Error ? err : new Error(String(err)));
              return;
            }
            if (reply.kind === "welcome") {
              settled = true;
              clearTimeout(timer);
              cleanupListeners();
              resolve(reply);
              return;
            }
            if (reply.kind === "error") {
              fail(new Error(`Tern daemon rejected Hello: ${reply.error}`));
              return;
            }
          }
        };

        const onError = (err: Error) => fail(err);
        const onClose = () => fail(new Error(`Tern daemon closed socket before Welcome (${socketPath})`));

        sock.on("connect", onConnect);
        sock.on("data", onData);
        sock.on("error", onError);
        sock.on("close", onClose);
      },
    );

    const session = new TernDaemonSession(sock, welcome);
    session.attachPersistentListeners();
    return session;
  }

  private attachPersistentListeners(): void {
    this.sock.on("data", (chunk: Buffer) => {
      let frames: Buffer[];
      try {
        frames = this.decoder.push(chunk);
      } catch (err) {
        this.failPending(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      for (const frame of frames) {
        let reply: TernReply;
        try {
          reply = decodeReply(frame);
        } catch (err) {
          this.failPending(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        this.deliverReply(reply);
      }
    });

    this.sock.on("error", (err) => {
      this.failPending(err);
    });

    this.sock.on("close", () => {
      this.failPending(new Error("Tern daemon closed connection unexpectedly"));
    });
  }

  private deliverReply(reply: TernReply): void {
    if (reply.kind === "layout" || reply.kind === "event" || reply.kind === "unknown") {
      return;
    }
    if (reply.kind === "failed") {
      this.failedSpawns.push({ pane: reply.pane, error: reply.error });
    }
    if (this.waiter && this.waiter.match(reply)) {
      const w = this.waiter;
      this.waiter = null;
      clearTimeout(w.timer);
      w.resolve(reply);
      return;
    }
    if (reply.kind !== "failed") {
      this.inbox.push(reply);
    }
  }

  private failPending(err: Error): void {
    if (!this.closedError) this.closedError = err;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  allocId(): bigint {
    const id = this.nextId;
    this.nextId += 1n;
    safeIdToNumber(id);
    return id;
  }

  nextReqId(): bigint {
    const id = this.reqSeq;
    this.reqSeq += 1n;
    return id;
  }

  takeSpawnFailure(pane: bigint): string | null {
    const idx = this.failedSpawns.findIndex((f) => f.pane === pane);
    if (idx === -1) return null;
    const [entry] = this.failedSpawns.splice(idx, 1);
    return entry?.error ?? null;
  }

  send(req: TernRequest): void {
    if (this.closedError) throw this.closedError;
    this.sock.write(encodeFrame(encodeRequest(req)));
  }

  async waitFor<T extends TernReply>(
    match: (reply: TernReply) => reply is T,
    timeoutMs = DEFAULT_OP_TIMEOUT_MS,
  ): Promise<T> {
    const existingIdx = this.inbox.findIndex((r) => match(r));
    if (existingIdx !== -1) {
      const [found] = this.inbox.splice(existingIdx, 1);
      return found as T;
    }
    if (this.closedError) throw this.closedError;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter?.resolve === onResolve) {
          this.waiter = null;
        }
        reject(new Error(`Tern daemon RPC timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const onResolve = (reply: TernReply) => resolve(reply as T);
      this.waiter = { match, resolve: onResolve, reject, timer };
    });
  }

  async inspect(timeoutMs = DEFAULT_OP_TIMEOUT_MS): Promise<TernInspectReply> {
    const id = this.nextReqId();
    this.send({ kind: "inspect", id });
    const reply = await this.waitFor(
      (r): r is TernInspectReply | Extract<TernReply, { readonly kind: "error" }> =>
        (r.kind === "inspect" || r.kind === "error") && r.id === id,
      timeoutMs,
    );
    if (reply.kind === "error") {
      throw new Error(`Tern inspect failed: ${reply.error}`);
    }
    return reply;
  }

  async swapLayout(
    base: bigint,
    json: string,
    timeoutMs = DEFAULT_OP_TIMEOUT_MS,
  ): Promise<{ readonly swapped: boolean; readonly revision: bigint }> {
    const id = this.nextReqId();
    this.send({ kind: "swap_layout", id, base, json });
    const reply = await this.waitFor(
      (
        r,
      ): r is
        | Extract<TernReply, { readonly kind: "layout_swapped" }>
        | Extract<TernReply, { readonly kind: "error" }> =>
        (r.kind === "layout_swapped" || r.kind === "error") && r.id === id,
      timeoutMs,
    );
    if (reply.kind === "error") {
      throw new Error(`Tern SwapLayout failed: ${reply.error}`);
    }
    return { swapped: reply.swapped, revision: reply.revision };
  }

  async control(line: string, timeoutMs = DEFAULT_OP_TIMEOUT_MS): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const id = this.nextReqId();
    this.send({ kind: "control", id, line });
    const reply = await this.waitFor(
      (
        r,
      ): r is
        | Extract<TernReply, { readonly kind: "control" }>
        | Extract<TernReply, { readonly kind: "error" }> =>
        (r.kind === "control" || r.kind === "error") && r.id === id,
      timeoutMs,
    );
    if (reply.kind === "error") {
      return { ok: false, error: reply.error };
    }
    try {
      const parsed = JSON.parse(reply.reply) as { ok?: boolean; error?: string };
      return { ok: Boolean(parsed.ok), error: parsed.error };
    } catch {
      return { ok: false, error: `Invalid Tern control reply: ${reply.reply}` };
    }
  }

  async closeGracefully(): Promise<void> {
    if (this.sock.destroyed) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!this.sock.destroyed) this.sock.destroy();
        resolve();
      };
      const timer = setTimeout(finish, 250);
      this.sock.once("close", finish);
      try {
        this.sock.end();
      } catch {
        finish();
      }
    });
  }
}

export class TernMuxProvider implements MuxProvider {
  readonly name = "tern" as const;
  readonly capabilities: MuxCapabilities = {
    nativeSplits: true,
    nativeFloats: false, // Tern PiP is corner-anchored CSS-px only -> graceful in-pane modal fallback
    focusById: true,
    focusDirection: true,
    nativeShell: true,
  };

  private readonly socketPath: string;
  private windowKey: string;
  private readonly initialPaneId: string | null;

  constructor(options: {
    readonly socketPath: string;
    readonly windowKey: string;
    readonly initialPaneId: string | null;
  }) {
    this.socketPath = options.socketPath;
    this.windowKey = options.windowKey;
    this.initialPaneId = options.initialPaneId;
  }

  static async create(
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): Promise<TernMuxProvider | null> {
    const socketPath = resolveTernSocketPath(env);
    if (!socketPath) return null;

    const initialWindowKey = env.TERN_WINDOW_KEY ?? "";
    // Tern's pane_here(socket) guard: only treat TERN_PANE as belonging to this daemon
    // when TERN_PANE_SOCKET is unset or matches the resolved socket path.
    const paneHereEnv =
      !env.TERN_PANE_SOCKET || env.TERN_PANE_SOCKET.trim() === socketPath
        ? env.TERN_PANE
        : undefined;
    const paneHereId = parsePaneIdBigInt(paneHereEnv);
    if (paneHereEnv !== undefined && paneHereEnv.trim().length > 0 && paneHereId === null) {
      return null;
    }

    let session: TernDaemonSession | null = null;
    try {
      session = await TernDaemonSession.connect(socketPath, initialWindowKey, DEFAULT_CONNECT_TIMEOUT_MS);
      if (session.welcome.version < TERN_MIN_SWAP_VERSION) {
        return null;
      }

      if (paneHereId !== null) {
        const inspected = await session.inspect(DEFAULT_CONNECT_TIMEOUT_MS);
        const paneNum = safeIdToNumber(paneHereId);
        const struct = parseStructure(inspected.layout);
        const inInitial =
          inspected.panes.some((p) => p.pane === paneHereId) ||
          structureContainsPane(struct, paneNum);

        if (inInitial) {
          return new TernMuxProvider({
            socketPath,
            windowKey: initialWindowKey,
            initialPaneId: paneHereId.toString(),
          });
        }

        const otherWindows = TernMuxProvider.collectOtherWindows(inspected.clients, initialWindowKey);
        await session.closeGracefully();
        session = null;

        for (const candidateKey of otherWindows) {
          let candidateSession: TernDaemonSession | null = null;
          try {
            candidateSession = await TernDaemonSession.connect(
              socketPath,
              candidateKey,
              DEFAULT_CONNECT_TIMEOUT_MS,
            );
            const candidateInspect = await candidateSession.inspect(DEFAULT_CONNECT_TIMEOUT_MS);
            const candidateStruct = parseStructure(candidateInspect.layout);
            const found =
              candidateInspect.panes.some((p) => p.pane === paneHereId) ||
              structureContainsPane(candidateStruct, paneNum);
            if (found) {
              return new TernMuxProvider({
                socketPath,
                windowKey: candidateKey,
                initialPaneId: paneHereId.toString(),
              });
            }
          } catch {
            // Try next window key
          } finally {
            if (candidateSession) await candidateSession.closeGracefully();
          }
        }

        // Stale leaked TERN_PANE not found in any window on this daemon
        return null;
      }

      return new TernMuxProvider({
        socketPath,
        windowKey: initialWindowKey,
        initialPaneId: null,
      });
    } catch {
      return null;
    } finally {
      if (session) await session.closeGracefully();
    }
  }

  private static collectOtherWindows(
    clients: readonly TernClientInfo[],
    currentKey: string,
  ): string[] {
    const keys = new Set<string>();
    for (const c of clients) {
      if (c.window !== undefined && c.window !== currentKey) {
        keys.add(c.window);
      }
    }
    return [...keys].sort();
  }

  private async withSession<T>(
    fn: (session: TernDaemonSession) => Promise<T>,
    timeoutMs = DEFAULT_OP_TIMEOUT_MS,
  ): Promise<T> {
    const session = await TernDaemonSession.connect(this.socketPath, this.windowKey, timeoutMs);
    try {
      return await fn(session);
    } finally {
      await session.closeGracefully();
    }
  }

  async findCurrentPane(): Promise<string | null> {
    if (this.initialPaneId) return this.initialPaneId;
    try {
      return await this.withSession(async (session) => {
        const inspected = await session.inspect(2000);
        const struct = parseStructure(inspected.layout);
        if (!struct || struct.active === null) return null;
        const activeTab = struct.tabs.find(
          (t) => t.space === struct.space && t.id === struct.active,
        );
        if (!activeTab) return null;
        const focusedBig = BigInt(activeTab.focus);
        const livePane = inspected.panes.find(
          (p) => p.pane === focusedBig && p.exited === undefined,
        );
        if (!livePane) return null;
        const saved = struct.panes.find((p) => p.id === activeTab.focus);
        if (!isTerminalSavedPane(saved)) return null;
        return focusedBig.toString();
      }, 2000);
    } catch {
      return null;
    }
  }

  private async withSessionForPane<T>(
    targetPaneNum: number | null,
    fn: (session: TernDaemonSession, initialInspect: TernInspectReply) => Promise<T>,
    timeoutMs = DEFAULT_OP_TIMEOUT_MS,
  ): Promise<T> {
    let session = await TernDaemonSession.connect(this.socketPath, this.windowKey, timeoutMs);
    try {
      let inspected = await session.inspect(timeoutMs);
      if (targetPaneNum !== null) {
        const targetBig = BigInt(targetPaneNum);
        const struct = parseStructure(inspected.layout);
        const inCurrent =
          inspected.panes.some((p) => p.pane === targetBig) ||
          structureContainsPane(struct, targetPaneNum);

        if (!inCurrent) {
          const otherWindows = TernMuxProvider.collectOtherWindows(inspected.clients, this.windowKey);
          for (const candidateKey of otherWindows) {
            let candidate: TernDaemonSession | null = null;
            try {
              candidate = await TernDaemonSession.connect(this.socketPath, candidateKey, timeoutMs);
              const candidateInspect = await candidate.inspect(timeoutMs);
              const candidateStruct = parseStructure(candidateInspect.layout);
              const found =
                candidateInspect.panes.some((p) => p.pane === targetBig) ||
                structureContainsPane(candidateStruct, targetPaneNum);
              if (found) {
                await session.closeGracefully();
                session = candidate;
                candidate = null;
                inspected = candidateInspect;
                this.windowKey = candidateKey;
                break;
              }
            } catch {
              // Try next window key
            } finally {
              if (candidate) await candidate.closeGracefully();
            }
          }
        }
      }
      return await fn(session, inspected);
    } finally {
      await session.closeGracefully();
    }
  }

  private resolveOriginNumber(
    optsOrigin: string | undefined,
    structure: TernStructure,
  ): number {
    const requested = optsOrigin ?? this.initialPaneId ?? undefined;
    if (requested !== undefined) {
      const parsed = parsePaneIdBigInt(requested);
      if (parsed === null) {
        throw new Error(`Invalid Tern origin pane ID: ${requested}`);
      }
      return safeIdToNumber(parsed);
    }
    if (structure.active !== null) {
      const activeTab = structure.tabs.find(
        (t) => t.space === structure.space && t.id === structure.active,
      );
      if (activeTab) return activeTab.focus;
    }
    const firstTab = structure.tabs[0];
    if (firstTab) return firstTab.focus;
    throw new Error("Tern layout has no origin pane to split");
  }

  private resolveTargetRatio(
    opts: SplitOptions,
    originPaneInfo: TernPaneInfo | undefined,
  ): number {
    if (opts.ratio !== undefined) {
      return clampRatio(opts.ratio);
    }
    if (opts.sizeCells !== undefined && opts.sizeCells > 0 && originPaneInfo) {
      const dim =
        opts.direction === "left" || opts.direction === "right"
          ? originPaneInfo.cols
          : originPaneInfo.rows;
      if (dim > 0) {
        return clampRatio(opts.sizeCells / dim);
      }
    }
    return 0.5;
  }

  private async spawnAndSplit(
    program: string,
    args: readonly string[],
    savedCommand: string | null,
    opts: SplitOptions,
    focus: boolean,
  ): Promise<string> {
    const requestedOrigin = opts.originPaneId ?? this.initialPaneId ?? undefined;
    const requestedOriginBig = requestedOrigin ? parsePaneIdBigInt(requestedOrigin) : null;
    if (requestedOrigin !== undefined && requestedOriginBig === null) {
      throw new Error(`Invalid Tern origin pane ID: ${requestedOrigin}`);
    }
    const requestedOriginNum = requestedOriginBig !== null ? safeIdToNumber(requestedOriginBig) : null;

    return this.withSessionForPane(requestedOriginNum, async (session, initialInspect) => {
      const initialStruct = parseStructure(initialInspect.layout);
      if (!initialStruct) {
        throw new Error("Tern daemon returned no layout structure");
      }

      const originNum = this.resolveOriginNumber(opts.originPaneId, initialStruct);
      const { savedPane: originSaved } = validateSplittableOrigin(initialStruct, originNum);
      const originInfo = initialInspect.panes.find((p) => p.pane === BigInt(originNum));
      const cwd = opts.cwd ?? originSaved?.cwd ?? originInfo?.cwd ?? process.cwd();
      const targetRatio = this.resolveTargetRatio(opts, originInfo);

      const newPaneId = session.allocId();
      const newPaneNum = safeIdToNumber(newPaneId);
      const splitId = safeIdToNumber(session.allocId());

      session.send({
        kind: "spawn",
        pane: newPaneId,
        cwd,
        program,
        args,
        cols: 80,
        rows: 24,
        keepOpen: false,
      });

      // Fence Spawn with Inspect so any Reply::Failed is observed before mutating layout
      let currentInspect = await session.inspect(DEFAULT_OP_TIMEOUT_MS);
      const spawnError = session.takeSpawnFailure(newPaneId);
      if (spawnError !== null) {
        throw new Error(`Tern spawn failed for pane ${newPaneId}: ${spawnError}`);
      }

      const before = opts.direction === "left" || opts.direction === "up";
      const axis: "Row" | "Column" =
        opts.direction === "left" || opts.direction === "right" ? "Row" : "Column";
      const childARatio = Number((before ? targetRatio : 1 - targetRatio).toFixed(6));

      const deadline = Date.now() + SWAP_DEADLINE_MS;
      try {
        for (let attempt = 0; attempt < MAX_SWAP_RETRIES; attempt++) {
          const struct = parseStructure(currentInspect.layout);
          if (!struct) {
            throw new Error("Tern daemon returned no layout structure during split");
          }

          const { tab } = validateSplittableOrigin(struct, originNum);
          const splitNode: TernNode = {
            Split: {
              id: splitId,
              axis,
              ratio: childARatio,
              a: { Leaf: before ? newPaneNum : originNum },
              b: { Leaf: before ? originNum : newPaneNum },
            },
          };
          const replaced = replaceLeafWithSplit(tab.root, originNum, splitNode);
          if (!replaced.replaced) {
            throw new Error(`Tern origin pane ${originNum} disappeared from split tree`);
          }
          tab.root = replaced.next;
          tab.zoomed = false;
          if (focus) {
            tab.focus = newPaneNum;
            struct.space = tab.space;
            struct.active = tab.id;
            struct.reveal = newPaneNum;
            upsertRecentTab(struct, tab.space, tab.id);
          }

          if (!struct.panes.some((p) => p.id === newPaneNum)) {
            struct.panes.push({ id: newPaneNum, cwd, command: savedCommand });
          }

          const swapRes = await session.swapLayout(
            currentInspect.revision,
            JSON.stringify(struct),
            DEFAULT_OP_TIMEOUT_MS,
          );
          if (swapRes.swapped) {
            return newPaneId.toString();
          }

          if (Date.now() >= deadline) break;
          currentInspect = await session.inspect(DEFAULT_OP_TIMEOUT_MS);
        }

        throw new Error(`Tern SwapLayout conflict limit exceeded while splitting pane ${originNum}`);
      } catch (err) {
        // Abandon spawned pane so no orphan PTY leaks
        try {
          session.send({ kind: "kill", pane: newPaneId });
        } catch {}
        throw err;
      }
    });
  }

  async openSplit(argv: readonly string[], opts: SplitOptions): Promise<string> {
    if (argv.length === 0 || !argv[0]) {
      throw new Error("Tern openSplit requires a non-empty command argv");
    }
    return this.spawnAndSplit(
      argv[0],
      argv.slice(1),
      argv.join(" "),
      opts,
      Boolean(opts.focus),
    );
  }

  async openFloat(_argv: readonly string[], _opts: FloatOptions): Promise<string> {
    throw new MuxUnsupportedError("tern", "nativeFloats");
  }

  async openShell(cwd: string, opts: SplitOptions): Promise<string> {
    return this.spawnAndSplit("", [], null, { ...opts, cwd }, opts.focus ?? true);
  }

  private async editStructureCas<T>(
    session: TernDaemonSession,
    initialInspect: TernInspectReply,
    mutate: (structure: TernStructure, inspect: TernInspectReply) => { readonly changed: boolean; readonly result: T },
  ): Promise<T> {
    let currentInspect = initialInspect;
    const deadline = Date.now() + SWAP_DEADLINE_MS;

    for (let attempt = 0; attempt < MAX_SWAP_RETRIES; attempt++) {
      const struct = parseStructure(currentInspect.layout);
      if (!struct) {
        throw new Error("Tern daemon returned no layout structure");
      }

      const { changed, result } = mutate(struct, currentInspect);
      if (!changed) {
        return result;
      }

      const swapRes = await session.swapLayout(
        currentInspect.revision,
        JSON.stringify(struct),
        DEFAULT_OP_TIMEOUT_MS,
      );
      if (swapRes.swapped) {
        return result;
      }

      if (Date.now() >= deadline) break;
      currentInspect = await session.inspect(DEFAULT_OP_TIMEOUT_MS);
    }

    throw new Error("Tern SwapLayout conflict limit exceeded");
  }

  async focusPane(paneId: string): Promise<void> {
    const parsed = parsePaneIdBigInt(paneId);
    if (parsed === null) {
      throw new Error(`Invalid Tern pane ID: ${paneId}`);
    }
    const paneNum = safeIdToNumber(parsed);

    await this.withSessionForPane(paneNum, async (session, initialInspect) => {
      await this.editStructureCas(session, initialInspect, (struct) => {
        const located = findTabForPane(struct, paneNum);
        if (!located) {
          throw new Error(`Tern pane ${paneId} not found in layout`);
        }
        const { tab } = located;
        const prevZoomTarget = zoomTargetOf(tab, tab.focus);
        const nextZoomTarget = zoomTargetOf(tab, paneNum);
        if (tab.zoomed && prevZoomTarget !== nextZoomTarget) {
          tab.zoomed = false;
        }
        const pip = tab.pips?.find((p) => p.pane === paneNum);
        if (pip && pip.stashed != null) {
          pip.stashed = null;
        }
        tab.focus = paneNum;
        struct.space = tab.space;
        struct.active = tab.id;
        struct.reveal = paneNum;
        upsertRecentTab(struct, tab.space, tab.id);
        return { changed: true, result: undefined };
      });
    }, 2500);
  }

  async focusDirection(direction: SplitDirection): Promise<void> {
    await this.withSession(async (session) => {
      const ctrl = await session.control(`focus ${direction}`, 2000);
      if (ctrl.ok) return;

      // Headless / remote / web fallback: resolve edge-touching neighbor in Structure
      const initialInspect = await session.inspect(2000);
      await this.editStructureCas(session, initialInspect, (struct) => {
        if (struct.active === null) return { changed: false, result: undefined };
        const tab = struct.tabs.find(
          (t) => t.space === struct.space && t.id === struct.active,
        );
        if (!tab || tab.zoomed) return { changed: false, result: undefined };
        const neighbor = findGeometricNeighbor(tab, direction);
        if (neighbor === null || neighbor === tab.focus) {
          return { changed: false, result: undefined };
        }
        tab.focus = neighbor;
        struct.reveal = neighbor;
        return { changed: true, result: undefined };
      });
    }, 2500);
  }

  async closePane(paneId: string): Promise<void> {
    const parsed = parsePaneIdBigInt(paneId);
    if (parsed === null) return;
    const paneNum = safeIdToNumber(parsed);

    await this.withSessionForPane(paneNum, async (session, initialInspect) => {
      const { shouldKill } = await this.editStructureCas(
        session,
        initialInspect,
        (struct, inspect) => {
          const located = findTabForPane(struct, paneNum);
          if (!located) {
            const existsLive = inspect.panes.some((p) => p.pane === parsed);
            return { changed: false, result: { shouldKill: existsLive } };
          }

          const { tab, isPip } = located;
          if (isPip) {
            const pips = tab.pips ?? [];
            const pipIdx = pips.findIndex((p) => p.pane === paneNum);
            const removed = pipIdx !== -1 ? pips.splice(pipIdx, 1)[0] : undefined;
            if (tab.focus === paneNum && removed) {
              tab.focus = removed.owner;
            }
          } else {
            const removed = removeLeafFromTree(tab.root, paneNum);
            if (removed.found) {
              if (removed.next !== null) {
                tab.root = removed.next;
                const heir = removed.heir ?? firstLeafId(tab.root);
                if (heir !== null) {
                  for (const pip of tab.pips ?? []) {
                    if (pip.owner === paneNum) {
                      pip.owner = heir;
                    }
                  }
                  if (tab.focus === paneNum) {
                    tab.focus = heir;
                    tab.zoomed = false;
                  }
                }
              } else {
                // Last leaf in tab: promote highest-raised PiP if any, else remove tab
                const pips = tab.pips ?? [];
                if (pips.length > 0) {
                  let frontIdx = 0;
                  for (let i = 1; i < pips.length; i++) {
                    if (pips[i]!.raised > pips[frontIdx]!.raised) {
                      frontIdx = i;
                    }
                  }
                  const promoted = pips.splice(frontIdx, 1)[0]!;
                  tab.root = { Leaf: promoted.pane };
                  for (const pip of pips) {
                    if (pip.owner === paneNum) {
                      pip.owner = promoted.pane;
                    }
                  }
                  tab.focus = promoted.pane;
                  tab.zoomed = false;
                } else {
                  const tabIdx = struct.tabs.findIndex((t) => t.id === tab.id);
                  if (tabIdx !== -1) struct.tabs.splice(tabIdx, 1);

                  // Repair recent & active tab pointers
                  struct.recent = struct.recent.filter(([, tid]) => tid !== tab.id);
                  if (struct.active === tab.id) {
                    const sameSpaceTab = struct.tabs.find((t) => t.space === tab.space);
                    if (sameSpaceTab) {
                      struct.active = sameSpaceTab.id;
                      upsertRecentTab(struct, sameSpaceTab.space, sameSpaceTab.id);
                    } else if (struct.tabs.length > 0) {
                      const nextTab = struct.tabs[0]!;
                      struct.space = nextTab.space;
                      struct.active = nextTab.id;
                      upsertRecentTab(struct, nextTab.space, nextTab.id);
                    } else {
                      struct.active = null;
                    }
                  }
                }
              }
            }
          }

          struct.panes = struct.panes.filter((p) => p.id !== paneNum);
          if (struct.reveal === paneNum) {
            struct.reveal = null;
          }

          return { changed: true, result: { shouldKill: true } };
        },
      );

      if (shouldKill) {
        session.send({ kind: "kill", pane: parsed });
      }
    }, 2500);
  }

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    try {
      return await this.withSession(async (session) => {
        const inspected = await session.inspect(2000);
        const struct = parseStructure(inspected.layout);
        const liveById = new Map<number, TernPaneInfo>();
        for (const p of inspected.panes) {
          if (p.exited === undefined && p.pane <= MAX_SAFE_BIGINT) {
            liveById.set(Number(p.pane), p);
          }
        }
        if (!struct) {
          return [...liveById.values()].map((p) => ({
            id: p.pane.toString(),
            focused: false,
            floating: false,
            title: p.title || undefined,
          }));
        }

        const savedById = new Map<number, TernSavedPane>();
        for (const sp of struct.panes) {
          savedById.set(sp.id, sp);
        }

        const seen = new Set<number>();
        const result: MuxPaneInfo[] = [];

        for (const tab of struct.tabs) {
          const isActiveTab = tab.space === struct.space && tab.id === struct.active;
          const leaves: number[] = [];
          collectLeafIds(tab.root, leaves);

          for (const leafId of leaves) {
            if (seen.has(leafId)) continue;
            const live = liveById.get(leafId);
            if (!live) continue;
            if (!isTerminalSavedPane(savedById.get(leafId))) continue;
            seen.add(leafId);
            result.push({
              id: String(leafId),
              focused: isActiveTab && tab.focus === leafId,
              floating: false,
              title: live.title || undefined,
            });
          }

          for (const pip of tab.pips ?? []) {
            if (seen.has(pip.pane)) continue;
            const live = liveById.get(pip.pane);
            if (!live) continue;
            if (!isTerminalSavedPane(savedById.get(pip.pane))) continue;
            seen.add(pip.pane);
            result.push({
              id: String(pip.pane),
              focused: isActiveTab && tab.focus === pip.pane,
              floating: true,
              title: live.title || undefined,
            });
          }
        }

        return result;
      }, 2000);
    } catch {
      return [];
    }
  }
}
