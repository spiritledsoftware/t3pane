import fs from "node:fs";
import path from "node:path";
import { getLocalSessionAuthPath, getT3HomeDir, writeFileAtomicSecure } from "./paths.ts";

export interface LocalServerRuntimeInfo {
  readonly version: number;
  readonly pid: number;
  readonly host?: string;
  readonly port: number;
  readonly origin: string;
  readonly startedAt?: string;
  readonly serverVersion?: string;
  readonly ownerId?: string;
}

export interface DiscoveredServerTarget {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly source: "flag" | "env" | "local-runtime";
  readonly serverVersion?: string;
  readonly pid?: number;
}

interface StoredLocalSession {
  readonly origin: string;
  readonly sessionId: string;
  readonly token: string;
  readonly expiresAt?: string;
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readLocalServerRuntime(t3Home = getT3HomeDir()): LocalServerRuntimeInfo | null {
  const runtimePath = path.join(t3Home, "userdata", "server-runtime.json");
  if (!fs.existsSync(runtimePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(runtimePath, "utf8")) as LocalServerRuntimeInfo;
    if (!parsed.origin || typeof parsed.port !== "number") return null;
    if (parsed.pid && !isProcessAlive(parsed.pid)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function toWsBaseUrl(httpBaseUrl: string): string {
  const url = new URL(httpBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString().replace(/\/+$/, "");
}

export function normalizeHttpBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return new URL(withProto).toString().replace(/\/+$/, "");
}

export function discoverPrimaryServer(options?: {
  readonly url?: string;
  readonly t3Home?: string;
}): DiscoveredServerTarget | null {
  if (options?.url) {
    const httpBaseUrl = normalizeHttpBaseUrl(options.url);
    return { httpBaseUrl, wsBaseUrl: toWsBaseUrl(httpBaseUrl), source: "flag" };
  }
  const envUrl = process.env.T3_SERVER_URL;
  if (envUrl) {
    const httpBaseUrl = normalizeHttpBaseUrl(envUrl);
    return { httpBaseUrl, wsBaseUrl: toWsBaseUrl(httpBaseUrl), source: "env" };
  }
  const local = readLocalServerRuntime(options?.t3Home);
  if (local) {
    const httpBaseUrl = normalizeHttpBaseUrl(local.origin);
    return {
      httpBaseUrl,
      wsBaseUrl: toWsBaseUrl(httpBaseUrl),
      source: "local-runtime",
      serverVersion: local.serverVersion,
      pid: local.pid,
    };
  }
  return null;
}

async function verifyBearerToken(httpBaseUrl: string, token: string): Promise<boolean> {
  try {
    const res = await fetch(`${httpBaseUrl}/api/auth/session`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { authenticated?: boolean };
    return data.authenticated === true;
  } catch {
    return false;
  }
}

function readCachedLocalSession(origin: string): StoredLocalSession | null {
  const filePath = getLocalSessionAuthPath();
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as StoredLocalSession;
    if (parsed.origin !== origin || !parsed.token) return null;
    if (parsed.expiresAt && Date.parse(parsed.expiresAt) <= Date.now() + 60_000) return null;
    return parsed;
  } catch {
    return null;
  }
}

function findT3CliBinary(t3Home = getT3HomeDir()): string | null {
  const fromPath = Bun.which("t3");
  if (fromPath) return fromPath;
  const homeBin = path.join(t3Home, "bin", "t3");
  if (fs.existsSync(homeBin)) return homeBin;
  return null;
}

function issueLocalBearerSession(origin: string, t3Home = getT3HomeDir()): StoredLocalSession | null {
  const cli = findT3CliBinary(t3Home);
  if (!cli) return null;
  const proc = Bun.spawnSync(
    [cli, "auth", "session", "issue", "--json", "--ttl", "30d", "--label", "t3pane"],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (proc.exitCode !== 0) return null;
  try {
    const parsed = JSON.parse(proc.stdout.toString("utf8")) as {
      sessionId?: string;
      token?: string;
      expiresAt?: string;
    };
    if (!parsed.sessionId || !parsed.token) return null;
    const stored: StoredLocalSession = {
      origin,
      sessionId: parsed.sessionId,
      token: parsed.token,
      expiresAt: parsed.expiresAt,
    };
    writeFileAtomicSecure(getLocalSessionAuthPath(), `${JSON.stringify(stored, null, 2)}\n`, 0o600);
    return stored;
  } catch {
    return null;
  }
}

async function exchangePairingToken(httpBaseUrl: string, pairingToken: string): Promise<string | null> {
  try {
    const res = await fetch(`${httpBaseUrl}/api/auth/bootstrap/bearer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credential: pairingToken,
        clientMetadata: { label: "t3pane", deviceType: "desktop", os: process.platform },
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; session_id?: string };
    if (!data.access_token) return null;
    writeFileAtomicSecure(
      getLocalSessionAuthPath(),
      `${JSON.stringify({ origin: httpBaseUrl, sessionId: data.session_id ?? "paired", token: data.access_token }, null, 2)}\n`,
      0o600,
    );
    return data.access_token;
  } catch {
    return null;
  }
}

/**
 * Resolve a valid bearer token for the discovered primary T3 Code server:
 *   1. Explicit `--token` or `T3_AUTH_TOKEN`
 *   2. Explicit `--pair` one-time pairing token
 *   3. Cached valid session in `~/.local/state/t3pane/local-session.json`
 *   4. Auto-issued local session via `t3 auth session issue` (only for local-runtime servers)
 */
export async function resolvePrimaryBearerToken(
  target: DiscoveredServerTarget,
  options?: { readonly token?: string; readonly pairingToken?: string; readonly t3Home?: string },
): Promise<string | null> {
  const explicitToken = options?.token ?? process.env.T3_AUTH_TOKEN;
  if (explicitToken) return explicitToken;

  if (options?.pairingToken) {
    const exchanged = await exchangePairingToken(target.httpBaseUrl, options.pairingToken);
    if (exchanged) return exchanged;
  }

  const cached = readCachedLocalSession(target.httpBaseUrl);
  if (cached && (await verifyBearerToken(target.httpBaseUrl, cached.token))) {
    return cached.token;
  }

  if (target.source === "local-runtime") {
    const issued = issueLocalBearerSession(target.httpBaseUrl, options?.t3Home);
    if (issued) return issued.token;
  }

  return null;
}
