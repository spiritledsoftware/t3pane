#!/usr/bin/env bun
// Populates or repairs this checkout's `vendor/t3code` submodule by borrowing objects from the main checkout's
// `.git/modules/vendor/t3code/objects` via `objects/info/alternates` instead of re-cloning t3code from scratch.
// Falls back to `git submodule update --init vendor/t3code` when uninitialised, exiting 1 if setup cannot complete.
// Plain Node/Bun built-ins only: runs before `bun install`.
//
//   bun scripts/worktree-setup.ts    silent when healthy; one line when populated, repaired, or initialised;
//                                    exits 1 on failure.
import * as path from "node:path";

import { initSubmodule, worktreeSetup, type WorktreeSetupResult } from "./lib/worktreeSetup.ts";

const PREFIX = "vendor/t3code setup:";

export type RunWorktreeSetupResult = {
  readonly exitCode: 0 | 1;
  readonly result: WorktreeSetupResult;
};

export const runWorktreeSetup = (
  root: string,
  io: {
    readonly log: (line: string) => void;
    readonly error: (line: string) => void;
  } = console,
): RunWorktreeSetupResult => {
  let result = worktreeSetup(root);

  if (result.kind === "uninitialised") {
    result = initSubmodule(root, result.message);
  }

  if (result.kind === "healthy") {
    return { exitCode: 0, result };
  }
  if (result.kind === "populated" || result.kind === "repaired") {
    io.log(`${PREFIX} ${result.message}`);
    return { exitCode: 0, result };
  }

  io.error(`${PREFIX} ${result.message}`);
  return { exitCode: 1, result };
};

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, "..");
  const { exitCode } = runWorktreeSetup(root);
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
