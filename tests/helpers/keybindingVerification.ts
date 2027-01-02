import type { KeyEvent } from "@opentui/core";
import {
  getActiveContinuations,
  getCheatsheetKeybindingRows,
  stepKeySequence,
  type CompiledKeybindingRule,
  type TuiKeyContext,
} from "../../src/state/keybindings.ts";
import { makeKeyEvent } from "./liveTuiHarness.ts";

export type AssertCondition = (condition: boolean, id: string, message: string) => void;
export type AssertEqual = (
  actual: unknown,
  expected: unknown,
  id: string,
  message: string,
) => void;

export function canonicalChordToKeyEvent(canonical: string): KeyEvent {
  // Reconstruct a KeyEvent that formatKeyEventChord maps back to `canonical`
  if (canonical === "?") {
    return makeKeyEvent({ name: "/", shift: true, sequence: "?" });
  }
  if (canonical === "+") {
    return makeKeyEvent({ name: "+", sequence: "+" });
  }
  const parts = canonical.endsWith("++")
    ? [...canonical.slice(0, -2).split("+").filter(Boolean), "+"]
    : canonical.split("+");
  const keyName = parts[parts.length - 1] ?? "";
  const mods = new Set(parts.slice(0, -1));
  return makeKeyEvent({
    name: keyName === "space" ? " " : keyName,
    ctrl: mods.has("ctrl"),
    super: mods.has("super"),
    option: mods.has("alt"),
    meta: mods.has("alt"),
    shift: mods.has("shift"),
    sequence: keyName.length === 1 && mods.size === 0 ? keyName : "",
  });
}

/**
 * Verifies cheatsheet rows and live `stepKeySequence`/`getActiveContinuations` behavior
 * agree in both directions. Throws on the first mismatch.
 */
export function verifyCheatsheetMatchesLiveStepping(
  compiled: ReadonlyArray<CompiledKeybindingRule>,
  ctx: TuiKeyContext,
  assertCond: AssertCondition,
  assertEqual: AssertEqual,
): void {
  const cheatsheet = getCheatsheetKeybindingRows(compiled, ctx);
  const seenKeys = new Set<string>();

  for (const row of cheatsheet) {
    assertCond(
      !seenKeys.has(row.canonicalKey),
      "no-duplicate-cheatsheet-keys",
      `duplicate cheatsheet canonicalKey: ${row.canonicalKey}`,
    );
    seenKeys.add(row.canonicalKey);

    // Every cheatsheet Key Sequence MUST actually execute via stepKeySequence
    let pending: ReadonlyArray<string> = [];
    for (let i = 0; i < row.chordKeys.length; i++) {
      const chord = row.chordKeys[i]!;
      const ev = canonicalChordToKeyEvent(chord);
      const step = stepKeySequence(pending, ev, compiled, ctx);
      if (i < row.chordKeys.length - 1) {
        assertCond(
          step.kind === "prefix",
          "cheatsheet-prefix-step",
          `expected prefix for "${row.canonicalKey}" at chord #${i} ("${chord}"), got ${JSON.stringify(step)}`,
        );
        if (step.kind === "prefix") {
          pending = step.pendingChords;
          const conts = getActiveContinuations(pending, compiled, ctx);
          assertEqual(
            conts,
            step.continuations,
            "active-continuations-match-step",
            `active continuations for "${row.canonicalKey}" did not match step continuations`,
          );
        }
      } else {
        assertCond(
          step.kind === "command" && step.command === row.command,
          "cheatsheet-executes-command",
          `expected command "${row.command}" for "${row.canonicalKey}" (raw="${row.key}"), got ${JSON.stringify(step)}`,
        );
      }
    }
  }

  // Converse: every Key Sequence reachable via stepKeySequence (exploring continuations) MUST appear in cheatsheet!
  const cheatsheetByKey = new Map(cheatsheet.map((r) => [r.canonicalKey, r.command]));
  const reachable = new Map<string, (typeof cheatsheet)[number]["command"]>();
  const explore = (prefix: ReadonlyArray<string>) => {
    const conts = getActiveContinuations(prefix, compiled, ctx);
    for (const entry of conts) {
      const ev = canonicalChordToKeyEvent(entry.chord);
      const step = stepKeySequence(prefix, ev, compiled, ctx);
      const fullKey = [...prefix, entry.chord].join(" ");
      if (entry.kind === "command") {
        assertCond(
          step.kind === "command" && step.command === entry.command,
          "continuation-command-matches-step",
          `continuation "${fullKey}" promised ${entry.command}, step returned ${JSON.stringify(step)}`,
        );
        assertCond(
          cheatsheetByKey.get(fullKey) === entry.command,
          "reachable-command-in-cheatsheet",
          `sequence "${fullKey}" executes "${entry.command}" via stepKeySequence, but cheatsheet has ${JSON.stringify(cheatsheetByKey.get(fullKey) ?? null)}`,
        );
        reachable.set(fullKey, entry.command);
      } else {
        assertCond(
          step.kind === "prefix",
          "continuation-group-matches-step",
          `continuation group "${fullKey}" did not step to prefix: ${JSON.stringify(step)}`,
        );
        if (step.kind === "prefix") {
          explore(step.pendingChords);
        }
      }
    }
  };
  explore([]);
  assertEqual(
    cheatsheetByKey,
    reachable,
    "cheatsheet-equals-reachable",
    "cheatsheet entries and live stepKeySequence-reachable commands must match in both directions",
  );
}
