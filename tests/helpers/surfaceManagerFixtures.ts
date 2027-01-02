import {
  MuxUnsupportedError,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitOptions,
} from "../../src/mux/types.ts";
import type { T3ClientRuntime } from "../../src/runtime/clientRuntime.ts";

export interface FakeMuxPane {
  readonly id: string;
  readonly floating: boolean;
  readonly shell: boolean;
}

export class FakeAsyncMuxProvider implements MuxProvider {
  readonly name: MuxProvider["name"];
  readonly capabilities: MuxCapabilities;

  readonly originPaneId = "pane-origin";
  readonly livePanes = new Map<string, FakeMuxPane>([
    ["pane-origin", { id: "pane-origin", floating: false, shell: false }],
  ]);
  readonly focusedPanes: string[] = [];
  readonly openedFloats: FloatOptions[] = [];
  readonly openedSplits: SplitOptions[] = [];
  readonly openedSplitArgvs: Array<ReadonlyArray<string>> = [];
  readonly openedShells: Array<{ readonly cwd: string; readonly options: SplitOptions }> = [];
  failNextFloat = false;
  failAllSplits = false;
  private nextId = 1;
  private readonly tickDelayMs: number;

  constructor(options?: {
    readonly name?: MuxProvider["name"];
    readonly nativeFloats?: boolean;
    readonly tickDelayMs?: number;
  }) {
    this.name = options?.name ?? "rex";
    this.tickDelayMs = options?.tickDelayMs ?? 1;
    this.capabilities = {
      nativeSplits: true,
      nativeFloats: options?.nativeFloats ?? true,
      focusById: true,
      focusDirection: true,
      nativeShell: true,
    };
  }

  private async tick(): Promise<void> {
    if (this.tickDelayMs <= 0) {
      await Promise.resolve();
    } else {
      await new Promise((resolve) => setTimeout(resolve, this.tickDelayMs));
    }
  }

  async findCurrentPane(): Promise<string | null> {
    return this.originPaneId;
  }

  async openSplit(argv: ReadonlyArray<string>, options: SplitOptions): Promise<string> {
    await this.tick();
    this.openedSplitArgvs.push(argv);
    this.openedSplits.push(options);
    if (this.failAllSplits) {
      throw new Error("simulated split failure");
    }
    const id = `pane-${this.nextId++}`;
    this.livePanes.set(id, { id, floating: false, shell: false });
    return id;
  }

  async openFloat(_argv: ReadonlyArray<string>, options: FloatOptions): Promise<string> {
    await this.tick();
    this.openedFloats.push(options);
    if (!this.capabilities.nativeFloats || this.failNextFloat) {
      this.failNextFloat = false;
      throw new MuxUnsupportedError(this.name, "nativeFloats", "simulated float failure");
    }
    const id = `pane-${this.nextId++}`;
    this.livePanes.set(id, { id, floating: true, shell: false });
    return id;
  }

  async openShell(cwd: string, options: SplitOptions): Promise<string> {
    await this.tick();
    this.openedShells.push({ cwd, options });
    const id = `pane-${this.nextId++}`;
    this.livePanes.set(id, { id, floating: false, shell: true });
    return id;
  }

  async focusPane(paneId: string): Promise<void> {
    await this.tick();
    if (!this.livePanes.has(paneId)) {
      throw new Error(`Pane not found: ${paneId}`);
    }
    this.focusedPanes.push(paneId);
  }

  async closePane(paneId: string): Promise<void> {
    await this.tick();
    this.livePanes.delete(paneId);
  }

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    return [...this.livePanes.values()].map((p) => ({
      id: p.id,
      floating: p.floating,
    }));
  }
}

export const dummyRuntime = {
  discovered: null,
  hasAuth: false,
  notifyWakeup() {},
  async dispose() {},
} as unknown as T3ClientRuntime;
