#!/usr/bin/env bun
// Populates or repairs this checkout's `vendor/t3code` submodule by borrowing objects from the main checkout's
// `.git/modules/vendor/t3code/objects` via `objects/info/alternates` instead of re-cloning t3code from scratch.
// Plain Node/Bun built-ins only: runs before `bun install`.
//
//   bun scripts/worktree-setup.ts    silent when healthy; one line when populated, repaired, or uninitialised;
//                                    exits 1 on failure.
import * as path from "node:path";

import { worktreeSetup } from "./lib/worktreeSetup.ts";

const PREFIX = "vendor/t3code setup:";
const root = path.resolve(import.meta.dirname, "..");
const result = worktreeSetup(root);

if (result.kind === "populated" || result.kind === "repaired") {
  console.log(`${PREFIX} ${result.message}`);
} else if (result.kind === "uninitialised") {
  console.error(`${PREFIX} ${result.message}`);
} else if (result.kind === "failed") {
  console.error(`${PREFIX} ${result.message}`);
  process.exit(1);
}
