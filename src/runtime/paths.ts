import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function ensureDir(dirPath: string, mode = 0o700): string {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode });
  }
  return dirPath;
}

export function getT3PaneConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return ensureDir(xdg ? path.join(xdg, "t3pane") : path.join(os.homedir(), ".config", "t3pane"));
}

export function getT3PaneStateDir(): string {
  const xdg = process.env.XDG_STATE_HOME;
  return ensureDir(
    xdg ? path.join(xdg, "t3pane") : path.join(os.homedir(), ".local", "state", "t3pane"),
  );
}

export function getT3PaneSessionsDir(): string {
  return ensureDir(path.join(getT3PaneStateDir(), "sessions"));
}

export function getT3HomeDir(): string {
  return process.env.T3_HOME || path.join(os.homedir(), ".t3");
}

export function getT3UserdataDir(): string {
  return path.join(getT3HomeDir(), "userdata");
}

export function getTuiSettingsPath(): string {
  return path.join(getT3UserdataDir(), "tui-settings.json");
}

export function getTuiKeybindingsPath(): string {
  return path.join(getT3UserdataDir(), "tui-keybindings.json");
}

export function getLegacyUserKeybindingsPath(): string {
  return path.join(getT3PaneConfigDir(), "keybindings.json");
}

export function getDefaultSocketPath(sessionName = "default"): string {
  const safe = sessionName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48) || "default";
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return path.join(os.tmpdir(), `t3pane-${uid}-${safe}.sock`);
}

export function getSessionRecordPath(sessionName = "default"): string {
  const safe = sessionName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48) || "default";
  return path.join(getT3PaneSessionsDir(), `${safe}.json`);
}

export function getStorageDbPath(): string {
  return path.join(getT3PaneStateDir(), "runtime-cache.sqlite");
}

export function getLocalSessionAuthPath(): string {
  return path.join(getT3PaneStateDir(), "local-session.json");
}

export function getDpopKeyPath(): string {
  return path.join(getT3PaneStateDir(), "dpop-key.json");
}

export function getUserPreferencesPath(): string {
  return path.join(getT3PaneConfigDir(), "preferences.json");
}

export function getUserKeybindingsPath(): string {
  return getTuiKeybindingsPath();
}

export function writeFileAtomicSecure(filePath: string, content: string, mode = 0o600): void {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, { mode, encoding: "utf8" });
  fs.renameSync(tmp, filePath);
}

/**
 * Build argv for spawning another `t3pane` subcommand (`__daemon`, `attach`):
 * - In compiled standalone binaries (`bun build --compile`), `process.execPath` IS `t3pane`,
 *   so we execute `[process.execPath, ...args]` directly.
 * - Under `bun run src/cli.ts` or `bunx t3pane`, we execute `[process.execPath, cliEntryPath, ...args]`.
 */
export function buildSelfArgv(cliEntryPath: string, args: ReadonlyArray<string>): string[] {
  const isCompiledBinary =
    cliEntryPath.startsWith("/$bunfs/") ||
    cliEntryPath.startsWith("B:/~BUN/") ||
    !/^bun(?:\.exe)?$/i.test(path.basename(process.execPath));
  return isCompiledBinary
    ? [process.execPath, ...args]
    : [process.execPath, cliEntryPath, ...args];
}
