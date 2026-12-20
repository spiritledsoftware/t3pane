import {
  dedupeProviderSkillsByName,
  isProviderSkillUserInvocable,
  providerSkillSearchText,
  resolveProviderSkillsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import type {
  ProviderInstanceId,
  ServerConfig,
  ServerProvider,
  ServerProviderSkill,
} from "@t3tools/contracts";
import {
  resolveDefaultNewThreadModelSelection,
  type ProjectDefaultsSource,
} from "../../state/newThreadDefaults.ts";
import {
  detectComposerTrigger,
  isTriggerAtPromptStart,
  replaceTextRange,
} from "@t3tools/shared/composerTrigger";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { fuzzyMatch } from "../fuzzy.ts";

export type ComposerTriggerKind = "/" | "@" | "$";

export interface DetectedComposerMenuTrigger {
  readonly kind: ComposerTriggerKind;
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

export interface ComposerTriggerItem {
  readonly label: string;
  readonly insert: string;
  readonly desc?: string;
  readonly matchIndices?: ReadonlyArray<number>;
}

/**
 * Stable identity for dismissing a trigger token via Escape: keyed by `(kind, rangeStart)`
 * without `query` so typing more characters into a dismissed token (e.g. `echo $HOME`) does not
 * re-open the popover until the caret leaves the token.
 */
export function triggerDismissKey(
  trigger: Pick<DetectedComposerMenuTrigger, "kind" | "rangeStart">,
): string {
  return `${trigger.kind}:${trigger.rangeStart}`;
}

export function wrapTriggerIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  return ((index % total) + total) % total;
}

/**
 * Resolves the active provider for composer suggestions, matching `resolveEffectiveModelSelection`
 * precedence: explicit picker selection -> thread model selection -> server/project default
 * model selection -> first enabled provider.
 */
export function resolveActiveComposerProvider(
  cfg: ServerConfig | null | undefined,
  selectedProviderId: string | null | undefined,
  threadProviderId: ProviderInstanceId | string | null | undefined,
  project?: ProjectDefaultsSource | null,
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

  const defaultSelection = resolveDefaultNewThreadModelSelection(cfg, project);
  if (defaultSelection) {
    const defaultProvider = providers.find((p) => p.instanceId === defaultSelection.instanceId);
    if (defaultProvider) return defaultProvider;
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
 * Case-insensitive + NFC-normalized matching matches upstream `providerSkillSearch`:
 * fuzzy subsequence matching applies to skill names/displayNames, while descriptions and
 * scopes require contiguous substring matches so short `$var` prose does not hijack Enter.
 */
export function searchComposerSkills(
  provider: ServerProvider | null | undefined,
  cwd: string | null | undefined,
  rawQuery: string,
): ComposerTriggerItem[] {
  if (!provider) return [];
  const rawSkills = resolveProviderSkillsForCwd(provider, cwd);
  const invocable = dedupeProviderSkillsByName(rawSkills.filter(isProviderSkillUserInvocable));
  const query = providerSkillSearchText(rawQuery.trim().replace(/^\p{Sc}+/u, ""));

  if (!query) {
    return invocable.map((skill) => ({
      label: `$${skill.name}`,
      insert: `$${skill.name}`,
      desc: normalizeDescription(skill),
    }));
  }

  const ranked: Array<{
    readonly item: ComposerTriggerItem;
    readonly score: number;
    readonly origIdx: number;
  }> = [];

  for (let i = 0; i < invocable.length; i++) {
    const skill = invocable[i]!;
    const normalizedName = providerSkillSearchText(skill.name);
    const nameMatch = fuzzyMatch(query, normalizedName);
    const desc = normalizeDescription(skill);

    let score: number | null = null;
    let matchIndices: ReadonlyArray<number> | undefined;

    if (nameMatch) {
      score = nameMatch.score + 40;
      if (normalizedName.length === skill.name.length) {
        matchIndices = nameMatch.indices.map((idx) => idx + 1);
      }
    } else {
      const displayName = formatProviderSkillDisplayName(skill);
      const displayMatch =
        displayName !== skill.name
          ? fuzzyMatch(query, providerSkillSearchText(displayName))
          : null;
      if (displayMatch) {
        score = displayMatch.score + 20;
      } else if (skill.shortDescription && providerSkillSearchText(skill.shortDescription).includes(query)) {
        score = 12;
      } else if (skill.description && providerSkillSearchText(skill.description).includes(query)) {
        score = 8;
      } else if (skill.scope && providerSkillSearchText(skill.scope).includes(query)) {
        score = 0;
      }
    }

    if (score !== null) {
      ranked.push({
        item: {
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
 * Replaces the full trigger token starting at `rangeStart` (extending past any non-whitespace
 * tail after `rangeEnd` so mid-token completions never leave suffix fragments behind) with
 * `${insert} `, avoiding double spaces if a trailing space already follows the token.
 */
export function applyComposerTriggerReplacement(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  insert: string,
): { readonly text: string; readonly cursor: number } {
  let tokenEnd = Math.max(rangeStart, Math.min(text.length, rangeEnd));
  while (tokenEnd < text.length && !/\s/.test(text[tokenEnd]!)) {
    tokenEnd += 1;
  }
  const extendedEnd = text[tokenEnd] === " " ? tokenEnd + 1 : tokenEnd;
  return replaceTextRange(text, rangeStart, extendedEnd, `${insert} `);
}

/**
 * Responsive row cap for the floating trigger popover based on terminal height so short panes
 * never crush the composer or transcript.
 */
export function computeTriggerMaxVisible(terminalHeight: number): number {
  if (terminalHeight < 16) return 3;
  if (terminalHeight < 22) return 5;
  return 8;
}

/**
 * Available description width inside a trigger popover row, returning `0` when showing a
 * description would crowd or clip the primary label.
 */
export function computeTriggerDescWidth(paneWidth: number, labelLength: number): number {
  if (paneWidth < 48) return 0;
  const available = paneWidth - labelLength - 10;
  return available >= 12 ? available : 0;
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
  const cap = Math.max(1, maxVisible);
  const activeIndex = wrapTriggerIndex(selectedIndex, total);
  if (total <= cap) {
    return { start: 0, end: total, activeIndex };
  }
  const half = Math.floor(cap / 2);
  let start = Math.max(0, activeIndex - half);
  let end = start + cap;
  if (end > total) {
    end = total;
    start = Math.max(0, end - cap);
  }
  return { start, end, activeIndex };
}
