#!/usr/bin/env bun
/**
 * Ultra-thin CLI entry point for `t3pane`.
 *
 * CRITICAL HOT-PATH RULE:
 * Do NOT statically import `effect`, `@t3tools/*`, `@opentui/*`, or `solid-js` here!
 * `t3pane attach` and control subcommands (`status`, `quit`, `detach`, `open`) run
 * directly on Node/Bun built-ins in ~60ms. Only the daemon / direct-UI launch path
 * dynamically registers `@opentui/solid/preload` and loads the full UI stack.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pkg from "../packages/t3pane/package.json";
import { runAttach, sendControlCommand } from "./attach/client.ts";
import type { MuxProviderName } from "./mux/types.ts";

const VERSION = pkg.version;

function defaultSocketPath(sessionName = "default"): string {
  const safe = sessionName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48) || "default";
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return path.join(os.tmpdir(), `t3pane-${uid}-${safe}.sock`);
}

function printHelp(): void {
  process.stdout.write(`t3pane — Full-parity Terminal UI for T3 Code

Usage:
  t3pane [options]                    Launch (auto-splits in Rex/Tern/herdr/herdr-app/tmux/zellij)
  t3pane --single [options]           Launch in single-pane mode
  t3pane attach --surface <id>        Attach raw TTY client to a running daemon surface
  t3pane status [--session <name>]    Inspect running t3pane session & surfaces
  t3pane open <surface> [--float]     Open or focus a surface (diff|files|pull-requests|issues|usage|workflows|settings|terminal|preview)
  t3pane detach [--session <name>]    Detach panes while keeping daemon warm
  t3pane quit [--session <name>]      Close all session panes and stop daemon

Options:
  --single                           Force single-pane mode (disable native mux splits)
  --mux <auto|rex|tern|herdr|herdr-app|tmux|zellij|none>
  --url <http://host:port>           Connect to a specific T3 Code server URL
  --token <bearer-token>             Use an explicit bearer token
  --pair <pairing-token>             Bootstrap auth with a one-time pairing token
  --session <name>                   Named t3pane session (default: "default")
  --socket <path>                    Explicit daemon Unix socket path
  -v, --version                      Print t3pane version
  -h, --help                         Show this help
`);
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
}

function hasFlag(args: string[], ...names: string[]): boolean {
  return names.some((n) => args.includes(n));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (hasFlag(args, "-v", "--version")) {
    process.stdout.write(`t3pane ${VERSION}\n`);
    process.exit(0);
  }
  if (hasFlag(args, "-h", "--help")) {
    printHelp();
    process.exit(0);
  }

  const sub = args[0] && !args[0].startsWith("-") ? args[0] : undefined;
  const sessionName = getFlag(args, "--session") ?? "default";
  const socketPath = getFlag(args, "--socket") ?? defaultSocketPath(sessionName);

  // Fast hot path 1: `t3pane attach` (ZERO heavy imports!)
  if (sub === "attach") {
    const surfaceId = getFlag(args, "--surface") ?? "main-thread";
    const code = await runAttach({ socketPath, surfaceId });
    process.exit(code);
  }

  // Fast hot path 2: lightweight control commands
  if (sub === "status" || sub === "detach" || sub === "quit" || sub === "open") {
    if (!fs.existsSync(socketPath)) {
      process.stderr.write(`No running t3pane session found at ${socketPath}\n`);
      process.exit(1);
    }
    try {
      const reply =
        sub === "open"
          ? await sendControlCommand(socketPath, {
              action: "open-surface",
              kind: args[1] ?? "diff",
              floating: hasFlag(args, "--float"),
            })
          : await sendControlCommand(socketPath, { action: sub });
      if (!reply.ok) {
        process.stderr.write(`${reply.error ?? "Command failed"}\n`);
        process.exit(1);
      }
      if (sub === "status") {
        process.stdout.write(`${JSON.stringify(reply.data, null, 2)}\n`);
      }
      process.exit(0);
    } catch (err) {
      process.stderr.write(`t3pane ${sub} failed: ${String(err)}\n`);
      process.exit(1);
    }
  }

  // Heavy path: register SolidJS JSX transform in source mode; compiled/bundled builds already transformed JSX
  if (typeof __T3PANE_BUNDLED__ === "undefined" || !__T3PANE_BUNDLED__) {
    await import("@opentui/solid/preload");
  }
  const { launchT3Pane } = await import("./daemon/launch.ts");

  const muxArg = (getFlag(args, "--mux") ?? "auto") as MuxProviderName | "auto";

  const code = await launchT3Pane({
    sessionName,
    single: hasFlag(args, "--single"),
    mux: muxArg,
    url: getFlag(args, "--url"),
    token: getFlag(args, "--token"),
    pairingToken: getFlag(args, "--pair"),
    daemonMode: sub === "__daemon",
    socketPath: getFlag(args, "--socket"),
    originPaneId: getFlag(args, "--origin-pane"),
    cwd: getFlag(args, "--cwd") ?? process.cwd(),
  });
  process.exit(code);
}

main().catch((err) => {
  process.stderr.write(`t3pane error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
