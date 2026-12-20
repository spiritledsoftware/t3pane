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
  applyCloseToStructure,
  applyDirectionalFocusToStructure,
  applyFocusToStructure,
  applySplitToStructure,
  clampTernRatio,
  extractLiveTerminalPanes,
  isTerminalSavedPane,
  parseTernStructure,
  structureContainsPane,
  validateSplittableOrigin,
  type TernStructure,
} from "./ternLayout.ts";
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

type TernInspectReply = Extract<TernReply, { readonly kind: "inspect" }>;
type TernWelcomeReply = Extract<TernReply, { readonly kind: "welcome" }>;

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

class TernDaemonSession {
  welcome!: TernWelcomeReply;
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
  private nextId = 0n;
  private reqSeq = 1n;

  private constructor(sock: net.Socket) {
    this.sock = sock;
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

  /**
   * Connect to the daemon using ONE persistent decoder and listener set from
   * socket creation onward, so frames coalesced with `Reply::Welcome` are never
   * dropped and no listener gap or uncaught `'error'` window exists.
   */
  static async connect(
    socketPath: string,
    windowKey: string,
    timeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  ): Promise<TernDaemonSession> {
    const sock = net.createConnection(socketPath);
    const session = new TernDaemonSession(sock);

    sock.once("connect", () => {
      if (session.closedError) return;
      try {
        session.send({
          kind: "hello",
          version: TERN_PROTOCOL_VERSION,
          clientKind: TERN_CLIENT_KIND_CLI,
          window: windowKey,
          fresh: false,
          every: false,
        });
      } catch (err) {
        session.failPending(err instanceof Error ? err : new Error(String(err)));
      }
    });

    try {
      const reply = await session.waitFor(
        (r): r is TernWelcomeReply | Extract<TernReply, { readonly kind: "error" }> =>
          r.kind === "welcome" || r.kind === "error",
        timeoutMs,
      );
      if (reply.kind === "error") {
        throw new Error(`Tern daemon rejected Hello: ${reply.error}`);
      }
      session.welcome = reply;
      session.nextId = reply.ids;
      return session;
    } catch (err) {
      await session.closeGracefully();
      throw err;
    }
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

  async control(
    line: string,
    timeoutMs = DEFAULT_OP_TIMEOUT_MS,
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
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

function collectOtherWindows(clients: readonly TernClientInfo[], currentKey: string): string[] {
  const keys = new Set<string>();
  for (const c of clients) {
    if (c.window !== undefined && c.window !== currentKey) {
      keys.add(c.window);
    }
  }
  return [...keys].sort();
}

function inspectContainsPane(inspect: TernInspectReply, paneNum: number): boolean {
  const targetBig = BigInt(paneNum);
  return (
    inspect.panes.some((p) => p.pane === targetBig) ||
    structureContainsPane(parseTernStructure(inspect.layout), paneNum)
  );
}

/**
 * Connect to `initialWindowKey`, run `Inspect`, and if `targetPaneNum` is given
 * and absent from that window, follow it across `clients[].window` matching
 * Tern's `Script::connect_here_in`.
 */
async function connectSessionForPane(options: {
  readonly socketPath: string;
  readonly initialWindowKey: string;
  readonly targetPaneNum: number | null;
  readonly timeoutMs: number;
}): Promise<{
  readonly session: TernDaemonSession;
  readonly inspect: TernInspectReply;
  readonly windowKey: string;
  readonly found: boolean;
}> {
  const { socketPath, initialWindowKey, targetPaneNum, timeoutMs } = options;
  let session = await TernDaemonSession.connect(socketPath, initialWindowKey, timeoutMs);
  try {
    const inspected = await session.inspect(timeoutMs);
    if (targetPaneNum === null || inspectContainsPane(inspected, targetPaneNum)) {
      return { session, inspect: inspected, windowKey: initialWindowKey, found: true };
    }

    const otherWindows = collectOtherWindows(inspected.clients, initialWindowKey);
    for (const candidateKey of otherWindows) {
      let candidate: TernDaemonSession | null = null;
      try {
        candidate = await TernDaemonSession.connect(socketPath, candidateKey, timeoutMs);
        const candidateInspect = await candidate.inspect(timeoutMs);
        if (inspectContainsPane(candidateInspect, targetPaneNum)) {
          await session.closeGracefully();
          session = candidate;
          candidate = null;
          return {
            session,
            inspect: candidateInspect,
            windowKey: candidateKey,
            found: true,
          };
        }
      } catch {
        // Try next window key
      } finally {
        if (candidate) await candidate.closeGracefully();
      }
    }

    return { session, inspect: inspected, windowKey: initialWindowKey, found: false };
  } catch (err) {
    await session.closeGracefully();
    throw err;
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
  private readonly initialPaneNum: number | null;

  constructor(options: {
    readonly socketPath: string;
    readonly windowKey: string;
    readonly initialPaneId: string | null;
  }) {
    this.socketPath = options.socketPath;
    this.windowKey = options.windowKey;
    this.initialPaneId = options.initialPaneId;
    const parsed = parsePaneIdBigInt(options.initialPaneId ?? undefined);
    this.initialPaneNum = parsed !== null ? safeIdToNumber(parsed) : null;
  }

  static async create(
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): Promise<TernMuxProvider | null> {
    const socketPath = resolveTernSocketPath(env);
    if (!socketPath) return null;

    // Tern's pane_here(socket) cross-daemon guard: TERN_PANE and TERN_WINDOW_KEY
    // belong to this daemon only when TERN_PANE_SOCKET is unset or matches socketPath.
    const sameDaemonAsPane =
      !env.TERN_PANE_SOCKET || env.TERN_PANE_SOCKET.trim() === socketPath;
    const initialWindowKey = sameDaemonAsPane ? (env.TERN_WINDOW_KEY ?? "") : "";
    const paneHereEnv = sameDaemonAsPane ? env.TERN_PANE : undefined;
    const paneHereId = parsePaneIdBigInt(paneHereEnv);
    if (paneHereEnv !== undefined && paneHereEnv.trim().length > 0 && paneHereId === null) {
      return null;
    }

    const targetPaneNum = paneHereId !== null ? safeIdToNumber(paneHereId) : null;

    try {
      const connected = await connectSessionForPane({
        socketPath,
        initialWindowKey,
        targetPaneNum,
        timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
      });
      try {
        if (connected.session.welcome.version < TERN_MIN_SWAP_VERSION) {
          return null;
        }
        if (paneHereId !== null && !connected.found) {
          // Stale leaked TERN_PANE not present in any window on this daemon
          return null;
        }
        return new TernMuxProvider({
          socketPath,
          windowKey: connected.windowKey,
          initialPaneId: paneHereId !== null ? paneHereId.toString() : null,
        });
      } finally {
        await connected.session.closeGracefully();
      }
    } catch {
      return null;
    }
  }

  private async withSessionForPane<T>(
    targetPaneNum: number | null,
    fn: (session: TernDaemonSession, initialInspect: TernInspectReply) => Promise<T>,
    timeoutMs = DEFAULT_OP_TIMEOUT_MS,
  ): Promise<T> {
    const connected = await connectSessionForPane({
      socketPath: this.socketPath,
      initialWindowKey: this.windowKey,
      targetPaneNum,
      timeoutMs,
    });
    if (connected.found) {
      this.windowKey = connected.windowKey;
    }
    try {
      return await fn(connected.session, connected.inspect);
    } finally {
      await connected.session.closeGracefully();
    }
  }

  private async editStructureCas<T>(
    session: TernDaemonSession,
    initialInspect: TernInspectReply,
    mutate: (
      structure: TernStructure,
      inspect: TernInspectReply,
    ) => { readonly changed: boolean; readonly result: T },
  ): Promise<T> {
    let currentInspect = initialInspect;
    const deadline = Date.now() + SWAP_DEADLINE_MS;

    for (let attempt = 0; attempt < MAX_SWAP_RETRIES; attempt++) {
      const struct = parseTernStructure(currentInspect.layout);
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

  async findCurrentPane(): Promise<string | null> {
    if (this.initialPaneId) return this.initialPaneId;
    try {
      return await this.withSessionForPane(null, async (_session, inspected) => {
        const struct = parseTernStructure(inspected.layout);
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

  private resolveRequestedOriginNum(optsOrigin: string | undefined): number | null {
    const requested = optsOrigin ?? this.initialPaneId ?? undefined;
    if (requested === undefined) return null;
    const parsed = parsePaneIdBigInt(requested);
    if (parsed === null) {
      throw new Error(`Invalid Tern origin pane ID: ${requested}`);
    }
    return safeIdToNumber(parsed);
  }

  private resolveOriginNumber(requestedNum: number | null, structure: TernStructure): number {
    if (requestedNum !== null) return requestedNum;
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
      return clampTernRatio(opts.ratio);
    }
    if (opts.sizeCells !== undefined && opts.sizeCells > 0 && originPaneInfo) {
      const dim =
        opts.direction === "left" || opts.direction === "right"
          ? originPaneInfo.cols
          : originPaneInfo.rows;
      if (dim > 0) {
        return clampTernRatio(opts.sizeCells / dim);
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
    const requestedOriginNum = this.resolveRequestedOriginNum(opts.originPaneId);

    return this.withSessionForPane(requestedOriginNum, async (session, initialInspect) => {
      const initialStruct = parseTernStructure(initialInspect.layout);
      if (!initialStruct) {
        throw new Error("Tern daemon returned no layout structure");
      }

      const originNum = this.resolveOriginNumber(requestedOriginNum, initialStruct);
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

      let spawnRejected = false;
      try {
        // Fence Spawn with Inspect inside the Kill-cleanup boundary so any fence
        // timeout/error after Spawn does not leak an orphan PTY.
        const postSpawnInspect = await session.inspect(DEFAULT_OP_TIMEOUT_MS);
        const spawnError = session.takeSpawnFailure(newPaneId);
        if (spawnError !== null) {
          spawnRejected = true;
          throw new Error(`Tern spawn failed for pane ${newPaneId}: ${spawnError}`);
        }

        return await this.editStructureCas(session, postSpawnInspect, (struct) => {
          applySplitToStructure(struct, {
            originNum,
            newPaneNum,
            splitId,
            direction: opts.direction,
            targetRatio,
            cwd,
            savedCommand,
            focus,
          });
          return { changed: true, result: newPaneId.toString() };
        });
      } catch (err) {
        if (!spawnRejected) {
          try {
            session.send({ kind: "kill", pane: newPaneId });
          } catch {}
        }
        throw err;
      }
    });
  }

  async openSplit(argv: readonly string[], opts: SplitOptions): Promise<string> {
    if (argv.length === 0 || !argv[0]) {
      throw new Error("Tern openSplit requires a non-empty command argv");
    }
    return this.spawnAndSplit(argv[0], argv.slice(1), argv.join(" "), opts, Boolean(opts.focus));
  }

  async openFloat(_argv: readonly string[], _opts: FloatOptions): Promise<string> {
    throw new MuxUnsupportedError("tern", "nativeFloats");
  }

  async openShell(cwd: string, opts: SplitOptions): Promise<string> {
    return this.spawnAndSplit("", [], null, { ...opts, cwd }, opts.focus ?? true);
  }

  async focusPane(paneId: string): Promise<void> {
    const parsed = parsePaneIdBigInt(paneId);
    if (parsed === null) {
      throw new Error(`Invalid Tern pane ID: ${paneId}`);
    }
    const paneNum = safeIdToNumber(parsed);

    await this.withSessionForPane(paneNum, async (session, initialInspect) => {
      await this.editStructureCas(session, initialInspect, (struct) => {
        applyFocusToStructure(struct, paneNum);
        return { changed: true, result: undefined };
      });
    }, 2500);
  }

  async focusDirection(direction: SplitDirection): Promise<void> {
    await this.withSessionForPane(this.initialPaneNum, async (session, initialInspect) => {
      const ctrl = await session.control(`focus ${direction}`, 2000);
      if (ctrl.ok) return;

      // Headless / remote / web fallback: resolve edge-touching neighbor in Structure
      await this.editStructureCas(session, initialInspect, (struct) => {
        const changed = applyDirectionalFocusToStructure(struct, direction);
        return { changed, result: undefined };
      });
    }, 2500);
  }

  async closePane(paneId: string): Promise<void> {
    const parsed = parsePaneIdBigInt(paneId);
    if (parsed === null) return;
    const paneNum = safeIdToNumber(parsed);

    await this.withSessionForPane(paneNum, async (session, initialInspect) => {
      if (!parseTernStructure(initialInspect.layout)) {
        if (initialInspect.panes.some((p) => p.pane === parsed)) {
          session.send({ kind: "kill", pane: parsed });
        }
        return;
      }

      const { shouldKill } = await this.editStructureCas(
        session,
        initialInspect,
        (struct, inspect) => {
          const mutated = applyCloseToStructure(struct, paneNum);
          if (!mutated) {
            return {
              changed: false,
              result: { shouldKill: inspect.panes.some((p) => p.pane === parsed) },
            };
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
      return await this.withSessionForPane(this.initialPaneNum, async (_session, inspected) => {
        const struct = parseTernStructure(inspected.layout);
        return extractLiveTerminalPanes(struct, inspected.panes);
      }, 2000);
    } catch {
      return [];
    }
  }
}
