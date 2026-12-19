import {
  MuxUnsupportedError,
  type FloatOptions,
  type MuxCapabilities,
  type MuxPaneInfo,
  type MuxProvider,
  type SplitOptions,
} from "../types.ts";

export class NoneMuxProvider implements MuxProvider {
  readonly name = "none" as const;
  readonly capabilities: MuxCapabilities = {
    nativeSplits: false,
    nativeFloats: false,
    focusById: false,
    focusDirection: false,
    nativeShell: false,
  };

  async findCurrentPane(): Promise<string | null> {
    return null;
  }

  async openSplit(_argv: readonly string[], _opts: SplitOptions): Promise<string> {
    throw new MuxUnsupportedError("none", "nativeSplits");
  }

  async openFloat(_argv: readonly string[], _opts: FloatOptions): Promise<string> {
    throw new MuxUnsupportedError("none", "nativeFloats");
  }

  async openShell(_cwd: string, _opts: SplitOptions): Promise<string> {
    throw new MuxUnsupportedError("none", "nativeShell");
  }

  async focusPane(_paneId: string): Promise<void> {}

  async closePane(_paneId: string): Promise<void> {}

  async listPanes(): Promise<ReadonlyArray<MuxPaneInfo>> {
    return [];
  }
}
