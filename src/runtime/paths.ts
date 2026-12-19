import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function ensureDir(dirPath: string, mode = 0o700): string {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode });
  }
  return dirPath;
}

export function getT3TuiConfigDir(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return ensureDir(xdg ? path.join(xdg, "t3tui") : path.join(os.homedir(), ".config", "t3tui"));
}

export function getT3TuiStateDir(): string {
  const xdg = process.env.XDG_STATE_HOME;
  return ensureDir(
    xdg ? path.join(xdg, "t3tui") : path.join(os.homedir(), ".local", "state", "t3tui"),
  );
}

export function getT3TuiSessionsDir(): string {
  return ensureDir(path.join(getT3TuiStateDir(), "sessions"));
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

export function getDefaultSocketPath(sessionName = "default"): string {
  const safe = sessionName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48) || "default";
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return path.join(os.tmpdir(), `t3tui-${uid}-${safe}.sock`);
}

export function getSessionRecordPath(sessionName = "default"): string {
  const safe = sessionName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48) || "default";
  return path.join(getT3TuiSessionsDir(), `${safe}.json`);
}

export function getStorageDbPath(): string {
  return path.join(getT3TuiStateDir(), "runtime-cache.sqlite");
}

export function getLocalSessionAuthPath(): string {
  return path.join(getT3TuiStateDir(), "local-session.json");
}

export function getDpopKeyPath(): string {
  return path.join(getT3TuiStateDir(), "dpop-key.json");
}

export function getUserPreferencesPath(): string {
  return path.join(getT3TuiConfigDir(), "preferences.json");
}

export function getUserKeybindingsPath(): string {
  return path.join(getT3TuiConfigDir(), "keybindings.json");
}

export function writeFileAtomicSecure(filePath: string, content: string, mode = 0o600): void {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, { mode, encoding: "utf8" });
  fs.renameSync(tmp, filePath);
}
