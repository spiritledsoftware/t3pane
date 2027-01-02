import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface IsolatedTestEnvironment {
  readonly root: string;
  restore(): void;
}

/**
 * Creates a temp dir and points XDG_CONFIG_HOME, XDG_STATE_HOME, and T3_HOME at it.
 * `restore()` re-instates the previous env values and deletes the temp dir.
 */
export function isolateTestEnvironment(prefix: string): IsolatedTestEnvironment {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const previous = {
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
    T3_HOME: process.env.T3_HOME,
  };
  process.env.XDG_CONFIG_HOME = path.join(root, "config");
  process.env.XDG_STATE_HOME = path.join(root, "state");
  process.env.T3_HOME = path.join(root, "t3home");
  const restoreKey = (key: keyof typeof previous) => {
    const value = previous[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  return {
    root,
    restore() {
      restoreKey("XDG_CONFIG_HOME");
      restoreKey("XDG_STATE_HOME");
      restoreKey("T3_HOME");
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export interface TempDirHandle {
  readonly dir: string;
  cleanup(): void;
}

export function createTempDir(prefix: string): TempDirHandle {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
