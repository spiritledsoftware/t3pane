import {
  dedupeProviderSkillsByName,
  isProviderSkillUserInvocable,
  resolveProviderSkillsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import type {
  ProviderInstanceId,
  ServerConfig,
  ServerProvider,
  ServerProviderSkill,
} from "@t3tools/contracts";
import {
  detectComposerTrigger,
  isTriggerAtPromptStart,
  replaceTextRange,
} from "@t3tools/shared/composerTrigger";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { fuzzyMatch } from "../fuzzy.ts";

export interface DetectedComposerMenuTrigger {
  readonly kind: "/" | "@" | "$";
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

export interface ComposerTriggerSkillItem {
  readonly skill: ServerProviderSkill;
  readonly label: string;
  readonly insert: string;
  readonly desc?: string;
  readonly matchIndices?: ReadonlyArray<number>;
}

/**
 * Resolves the active provider for composer suggestions, matching `resolveModelSelectionForSend`
 * precedence: explicit picker selection -> thread model selection -> first enabled provider.
 */
export function resolveActiveComposerProvider(
  cfg: ServerConfig | null | undefined,
  selectedProviderId: string | null | undefined,
  threadProviderId: ProviderInstanceId | string | null | undefined,
): ServerProvider | null {
  const providers = cfg?.providers;
  if (!providers || providers.length === 0) return null;

  if (selectedProviderId) {
    const picked = providers.find((p) => p.instanceId === selectedProviderId);
    if (picked) return picked;
  }

  if (threadProviderId) {
    const existing = providers.find((p) => p.instanceId === threadProviderId);
    if (existing) return existing;
  }

  return (
    providers.find((p) => p.enabled && p.models.length > 0) ??
    providers.find((p) => p.enabled) ??
    providers[0] ??
    null
  );
}

/**
 * Detects an active composer completion trigger (`/`, `@`, or `$`) at `cursor` (UTF-16 index).
 * Delegates boundary rules and currency-amount exclusion (`$5`, `$10k`, `$9.99`) to
 * `@t3tools/shared/composerTrigger`.
 */
export function detectComposerMenuTrigger(
  text: string,
  cursor: number,
): DetectedComposerMenuTrigger | null {
  const trigger = detectComposerTrigger(text, cursor);
  if (!trigger) return null;

  if (trigger.kind === "skill") {
    // Only currency-sign skill mentions (`$...`); leave `:` free for prose and Vim commands.
    if (text[trigger.rangeStart] === ":") return null;
    return {
      kind: "$",
      query: trigger.query,
      rangeStart: trigger.rangeStart,
      rangeEnd: trigger.rangeEnd,
    };
  }

  if (trigger.kind === "path") {
    return {
      kind: "@",
      query: trigger.query,
      rangeStart: trigger.rangeStart,
      rangeEnd: trigger.rangeEnd,
    };
  }

  if (trigger.kind === "slash-command") {
    if (!isTriggerAtPromptStart(text, trigger)) return null;
    if (text.includes("\n") || text.slice(trigger.rangeStart).includes(" ")) return null;
    return {
      kind: "/",
      query: trigger.query,
      rangeStart: trigger.rangeStart,
      rangeEnd: trigger.rangeEnd,
    };
  }

  return null;
}

function normalizeDescription(skill: ServerProviderSkill): string | undefined {
  const raw =
    skill.shortDescription?.trim() ||
    skill.description?.trim() ||
    (skill.scope?.trim() ? `${skill.scope.trim()} skill` : "");
  if (!raw) return undefined;
  return raw.replace(/\s+/g, " ");
}

/**
 * Filters, deduplicates, and ranks user-invocable provider skills for the active cwd.
 */
export function searchComposerSkills(
  provider: ServerProvider | null | undefined,
  cwd: string | null | undefined,
  rawQuery: string,
): ComposerTriggerSkillItem[] {
  if (!provider) return [];
  const rawSkills = resolveProviderSkillsForCwd(provider, cwd);
  const invocable = dedupeProviderSkillsByName(rawSkills.filter(isProviderSkillUserInvocable));
  const query = rawQuery.trim().replace(/^\p{Sc}+/u, "");

  if (!query) {
    return invocable.map((skill) => ({
      skill,
      label: `$${skill.name}`,
      insert: `$${skill.name}`,
      desc: normalizeDescription(skill),
    }));
  }

  const ranked: Array<{
    readonly item: ComposerTriggerSkillItem;
    readonly score: number;
    readonly origIdx: number;
  }> = [];

  for (let i = 0; i < invocable.length; i++) {
    const skill = invocable[i]!;
    const nameMatch = fuzzyMatch(query, skill.name);
    const displayName = formatProviderSkillDisplayName(skill);
    const displayMatch = displayName !== skill.name ? fuzzyMatch(query, displayName) : null;
    const desc = normalizeDescription(skill);
    const descMatch = !nameMatch && !displayMatch && desc ? fuzzyMatch(query, desc) : null;
    const scopeMatch =
      !nameMatch && !displayMatch && !descMatch && skill.scope
        ? fuzzyMatch(query, skill.scope)
        : null;

    let score: number | null = null;
    let matchIndices: ReadonlyArray<number> | undefined;

    if (nameMatch) {
      score = nameMatch.score + 40;
      matchIndices = nameMatch.indices.map((idx) => idx + 1);
    } else if (displayMatch) {
      score = displayMatch.score + 20;
    } else if (descMatch) {
      score = descMatch.score;
    } else if (scopeMatch) {
      score = scopeMatch.score - 10;
    }

    if (score !== null) {
      ranked.push({
        item: {
          skill,
          label: `$${skill.name}`,
          insert: `$${skill.name}`,
          desc,
          matchIndices,
        },
        score,
        origIdx: i,
      });
    }
  }

  ranked.sort((a, b) => b.score - a.score || a.origIdx - b.origIdx);
  return ranked.map((entry) => entry.item);
}

/**
 * Replaces `[rangeStart, rangeEnd)` with `${insert} `, avoiding double spaces if a trailing
 * space is already present after the trigger token.
 */
export function applyComposerTriggerReplacement(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  insert: string,
): { readonly text: string; readonly cursor: number } {
  const replacement = `${insert} `;
  const extendedEnd =
    text[rangeEnd] === " " && replacement.endsWith(" ") ? rangeEnd + 1 : rangeEnd;
  return replaceTextRange(text, rangeStart, extendedEnd, replacement);
}

/**
 * Computes a sliding viewport `[start, end)` around the active selection index so long lists
 * (e.g. 50+ skills) remain scrollable inside a compact popover.
 */
export function computeTriggerWindow(
  total: number,
  selectedIndex: number,
  maxVisible = 8,
): { readonly start: number; readonly end: number; readonly activeIndex: number } {
  if (total <= 0) return { start: 0, end: 0, activeIndex: 0 };
  const activeIndex = ((selectedIndex % total) + total) % total;
  if (total <= maxVisible) {
    return { start: 0, end: total, activeIndex };
  }
  const half = Math.floor(maxVisible / 2);
  let start = Math.max(0, activeIndex - half);
  let end = start + maxVisible;
  if (end > total) {
    end = total;
    start = Math.max(0, end - maxVisible);
  }
  return { start, end, activeIndex };
}
