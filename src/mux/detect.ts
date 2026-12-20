import { HerdrMuxProvider } from "./providers/herdr.ts";
import { HerdrAppMuxProvider } from "./providers/herdrApp.ts";
import { NoneMuxProvider } from "./providers/none.ts";
import { RexMuxProvider } from "./providers/rex.ts";
import { TernMuxProvider } from "./providers/tern.ts";
import { TmuxMuxProvider } from "./providers/tmux.ts";
import { ZellijMuxProvider } from "./providers/zellij.ts";
import type { MuxProvider, MuxProviderName } from "./types.ts";

/**
 * Pure environment-variable candidate detector following `neopane`'s precedence order:
 *   1. tmux      (TERM_PROGRAM == "tmux" && TMUX non-empty)
 *   2. herdr     (TERM_PROGRAM == "herdr" && HERDR_SOCKET_PATH non-empty)
 *   3. zellij    (ZELLIJ set && ZELLIJ_PANE_ID non-empty)
 *   4. herdr-app (HC_TERMINAL_ID non-empty && HC_TERMINAL_SOCKET non-empty)
 *   5. rex       (REX_SERVER set && (REX_BLOCK set || REX_SESSION set))
 *   6. tern      (TERM_PROGRAM == "tern" && TERN_PANE non-empty && (TERN_DAEMON_SOCKET || TERN_PANE_SOCKET))
 */
export function detectMuxCandidates(
  env: Readonly<Record<string, string | undefined>> = process.env,
): MuxProviderName[] {
  const candidates: MuxProviderName[] = [];

  if (env.TERM_PROGRAM === "tmux" && Boolean(env.TMUX)) {
    candidates.push("tmux");
  }
  if (env.TERM_PROGRAM === "herdr" && Boolean(env.HERDR_SOCKET_PATH)) {
    candidates.push("herdr");
  }
  if (env.ZELLIJ !== undefined && Boolean(env.ZELLIJ_PANE_ID)) {
    candidates.push("zellij");
  }
  if (Boolean(env.HC_TERMINAL_ID) && Boolean(env.HC_TERMINAL_SOCKET)) {
    candidates.push("herdr-app");
  }
  if (env.REX_SERVER !== undefined && (env.REX_BLOCK !== undefined || env.REX_SESSION !== undefined)) {
    candidates.push("rex");
  }
  const hasTernSocket = Boolean(env.TERN_DAEMON_SOCKET || env.TERN_PANE_SOCKET);
  if (env.TERM_PROGRAM === "tern" && Boolean(env.TERN_PANE) && hasTernSocket) {
    candidates.push("tern");
  }
  // Fallback convenience: if TMUX is set even when TERM_PROGRAM was overwritten by another tool
  if (!candidates.includes("tmux") && Boolean(env.TMUX) && candidates.length === 0) {
    candidates.push("tmux");
  }
  // Fallback convenience: if REX_BLOCK is set even without REX_SERVER (local auto-discovery)
  if (!candidates.includes("rex") && Boolean(env.REX_BLOCK) && candidates.length === 0) {
    candidates.push("rex");
  }
  // Fallback convenience: if TERN_PANE + socket are set even when TERM_PROGRAM was overwritten
  if (!candidates.includes("tern") && Boolean(env.TERN_PANE) && hasTernSocket && candidates.length === 0) {
    candidates.push("tern");
  }

  return candidates;
}

async function tryBuildProvider(
  name: MuxProviderName,
  env: Readonly<Record<string, string | undefined>>,
): Promise<MuxProvider | null> {
  switch (name) {
    case "none":
      return new NoneMuxProvider();
    case "tmux":
      return TmuxMuxProvider.create(env.TMUX);
    case "herdr":
      return HerdrMuxProvider.create(env.HERDR_SOCKET_PATH, env.HERDR_PANE_ID);
    case "zellij":
      return ZellijMuxProvider.create(env.ZELLIJ_SESSION_NAME, env.ZELLIJ_PANE_ID);
    case "herdr-app":
      return HerdrAppMuxProvider.create(env.HC_TERMINAL_SOCKET, env.HC_TERMINAL_ID);
    case "rex": {
      const provider = new RexMuxProvider({
        server: env.REX_SERVER,
        session: env.REX_SESSION,
        block: env.REX_BLOCK,
      });
      const current = await provider.findCurrentPane();
      if (current || env.REX_SESSION) return provider;
      return null;
    }
    case "tern":
      return TernMuxProvider.create(env);
  }
}

export async function resolveMuxProvider(options: {
  readonly single?: boolean;
  readonly preferred?: MuxProviderName | "auto";
  readonly env?: Readonly<Record<string, string | undefined>>;
}): Promise<MuxProvider> {
  if (options.single || options.preferred === "none") {
    return new NoneMuxProvider();
  }

  const env = options.env ?? process.env;

  if (options.preferred && options.preferred !== "auto") {
    const explicit = await tryBuildProvider(options.preferred, env);
    if (explicit) return explicit;
    return new NoneMuxProvider();
  }

  const candidates = detectMuxCandidates(env);
  for (const name of candidates) {
    const provider = await tryBuildProvider(name, env);
    if (provider) return provider;
  }

  return new NoneMuxProvider();
}
