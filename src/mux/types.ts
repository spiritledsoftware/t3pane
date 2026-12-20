export type MuxProviderName = "rex" | "herdr" | "herdr-app" | "tmux" | "zellij" | "none";

export type SplitDirection = "left" | "right" | "up" | "down";

export type FloatAnchor = "center" | "top-right";

export const TOP_RIGHT_FLOAT_BOUNDS_FRACTION: readonly [number, number, number, number] = [
  0.7,
  0.04,
  0.28,
  0.72,
];

export const CENTER_FLOAT_BOUNDS_FRACTION: readonly [number, number, number, number] = [
  0.14,
  0.12,
  0.72,
  0.74,
];

export interface MuxCapabilities {
  readonly nativeSplits: boolean;
  readonly nativeFloats: boolean;
  readonly focusById: boolean;
  readonly focusDirection: boolean;
  readonly nativeShell: boolean;
}

export interface SplitOptions {
  readonly direction: SplitDirection;
  readonly originPaneId?: string;
  /** Desired column/row count for the new pane (when supported by mux). */
  readonly sizeCells?: number;
  /** Desired split ratio in (0, 1) for the new pane (e.g. 0.22 for a 22% sidebar). */
  readonly ratio?: number;
  readonly title?: string;
  readonly cwd?: string;
  readonly focus?: boolean;
}

export interface FloatOptions {
  readonly originPaneId?: string;
  readonly widthCols: number;
  readonly heightRows: number;
  /** Positioning anchor within the window/pane (defaults to `"center"`). */
  readonly anchor?: FloatAnchor;
  /** Fractional [x, y, w, h] hint for percentage-based floating layers (Rex, Zellij). */
  readonly boundsFraction?: readonly [number, number, number, number];
  readonly title?: string;
  readonly cwd?: string;
  readonly focus?: boolean;
}

export interface MuxPaneInfo {
  readonly id: string;
  readonly focused?: boolean;
  readonly floating?: boolean;
  readonly title?: string;
}

export class MuxUnsupportedError extends Error {
  readonly provider: MuxProviderName;
  readonly capability: string;

  constructor(provider: MuxProviderName, capability: string, detail?: string) {
    super(detail ?? `${provider} does not support ${capability}`);
    this.name = "MuxUnsupportedError";
    this.provider = provider;
    this.capability = capability;
  }
}

export interface MuxProvider {
  readonly name: MuxProviderName;
  readonly capabilities: MuxCapabilities;
  /** Identify the pane ID hosting the current terminal, if determinable. */
  findCurrentPane(): Promise<string | null>;
  /** Open a new split pane running `argv` and return its native pane ID. */
  openSplit(argv: readonly string[], opts: SplitOptions): Promise<string>;
  /** Open a floating/popup pane running `argv` and return its native pane ID. */
  openFloat(argv: readonly string[], opts: FloatOptions): Promise<string>;
  /** Spawn a real interactive user shell inside a split pane in `cwd`. */
  openShell(cwd: string, opts: SplitOptions): Promise<string>;
  /** Focus an existing native pane by ID. */
  focusPane(paneId: string): Promise<void>;
  /** Move native focus one step in a direction, if supported. */
  focusDirection?(direction: SplitDirection): Promise<void>;
  /** Close/kill a native pane by ID (succeeds silently if already gone). */
  closePane(paneId: string): Promise<void>;
  /** List currently live panes visible to this provider. */
  listPanes(): Promise<ReadonlyArray<MuxPaneInfo>>;
}
