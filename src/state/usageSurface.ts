import { usageSummaryInput } from "@t3tools/client-runtime/state/usage";
import {
  USAGE_CONTRACT_VERSION,
  type EnvironmentId,
  type ServerConfig,
  type UsageModelFilter,
  type UsageProviderKind,
  type UsageResolution,
  type UsageSummary,
  type UsageSummaryInput,
} from "@t3tools/contracts";
import {
  enumerateDays,
  enumerateHourStarts,
  formatDateTimeShort,
  formatHourShort,
  makeWindow,
} from "@t3tools/shared/usageFormat";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  cursorUsageWindowDetails,
  displayLimitWindows,
  remainingPercent,
  usageLimitDisplayPercent,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import {
  isModelCostUnknown,
  mergeUsage,
  type ModelTotals,
  type ProviderTotals,
} from "@t3tools/shared/usageMerge";

import type { UsageWindow } from "./appState.ts";

export type UsageMetric = "cost" | "tokens";
export type LimitUsageTone = "success" | "warning" | "error";
export type LimitUsageIcon = "done" | "warning" | "error";

export type UsageWindowRange = Pick<
  UsageSummaryInput,
  "sinceDay" | "untilDay" | "sinceTime" | "untilTime" | "timeZone" | "resolution"
>;

export interface UsageTotalsView {
  readonly costUsd: number;
  readonly cacheSavingsUsd: number;
  readonly uncachedInput: number;
  readonly cachedInput: number;
  readonly cacheCreation: number;
  readonly output: number;
  readonly reasoning: number;
  readonly totalTokens: number;
  readonly records: number;
  readonly sessions: number;
  readonly modelCount: number;
}

export interface UsageProviderRow {
  readonly provider: UsageProviderKind;
  readonly costUsd: number;
  readonly tokens: number;
  readonly records: number;
  readonly sessions: number;
}

export interface UsageModelRow {
  readonly key: string;
  readonly provider: UsageProviderKind;
  readonly model: string;
  readonly costUsd: number;
  readonly tokens: number;
  readonly records: number;
  readonly costUnknown: boolean;
}

export interface UsageActivityRow {
  readonly key: string;
  readonly label: string;
  readonly costUsd: number;
  readonly tokens: number;
}

export interface UsageSummaryView {
  readonly totals: UsageTotalsView;
  readonly providers: readonly UsageProviderRow[];
  readonly models: readonly UsageModelRow[];
  /** Chronological active bucket series (oldest -> newest). */
  readonly activitySeries: readonly UsageActivityRow[];
  /** Bounded reverse-chronological active rows (newest -> oldest) for the activity table. */
  readonly activityTableRows: readonly UsageActivityRow[];
  /** Full-window zero-filled numeric series across all enumerated hours/days for sparklines. */
  readonly sparklineValues: readonly number[];
}

export interface UsageLimitRow {
  readonly key: string;
  readonly label: string;
  readonly subtitle: string;
  readonly windowLabel: string | null;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly resetsAt?: string | undefined;
  readonly tone: LimitUsageTone;
  readonly icon: LimitUsageIcon;
}

const EMPTY_TOTALS: UsageTotalsView = {
  costUsd: 0,
  cacheSavingsUsd: 0,
  uncachedInput: 0,
  cachedInput: 0,
  cacheCreation: 0,
  output: 0,
  reasoning: 0,
  totalTokens: 0,
  records: 0,
  sessions: 0,
  modelCount: 0,
};

function usageWindowSpec(win: UsageWindow): {
  readonly days: number;
  readonly resolution: UsageResolution;
} {
  switch (win) {
    case "24h":
      return { days: 1, resolution: "hour" };
    case "7d":
      return { days: 7, resolution: "day" };
    case "30d":
      return { days: 30, resolution: "day" };
    case "90d":
      return { days: 90, resolution: "day" };
  }
}

/**
 * Builds the `UsageSummaryInput` for a Usage window using T3 Code's `makeWindow`
 * (rolling 24h `sinceTime`/`untilTime` and DST-safe calendar arithmetic for multi-day
 * windows) combined with the environment's configured `usageModelFilter`.
 */
export function buildUsageSummaryInput(
  win: UsageWindow,
  modelFilter: UsageModelFilter | undefined,
  now = new Date(),
): UsageSummaryInput {
  const { days, resolution } = usageWindowSpec(win);
  return usageSummaryInput(makeWindow(days, now, resolution), modelFilter);
}

/**
 * Formats an hourly bucket label in the viewer's local `timeZone` using `formatHourShort`.
 * Mirrors T3 Code's `breakdownHourLabel`: when a 24h rolling window's first and last buckets
 * land on the same wall-clock hour (e.g. across spring-forward), includes the date on those
 * two endpoints so they remain distinguishable.
 */
function formatActivityHourLabel(
  hourStart: string,
  hours: readonly string[],
  timeZone: string,
): string {
  const format = (hour: string) => formatHourShort(hour, timeZone, false);
  const first = hours[0];
  const last = hours.at(-1);
  const endsCollide =
    first !== undefined && last !== undefined && first !== last && format(first) === format(last);
  return endsCollide && (hourStart === first || hourStart === last)
    ? formatDateTimeShort(hourStart, timeZone, false)
    : format(hourStart);
}

export function formatUsageUsd(n: number): string {
  if (n >= 100) return `$${n.toFixed(0)}`;
  if (n >= 10) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(3)}`;
}

export function formatModelCost(model: Pick<UsageModelRow, "costUsd" | "costUnknown">): string {
  return model.costUnknown ? "—" : formatUsageUsd(model.costUsd);
}

export function formatUsageTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function compareByUsageMetric(
  left: { readonly costUsd: number; readonly totalTokens: number },
  right: { readonly costUsd: number; readonly totalTokens: number },
  metric: UsageMetric,
): number {
  return metric === "tokens"
    ? right.totalTokens - left.totalTokens || right.costUsd - left.costUsd
    : right.costUsd - left.costUsd || right.totalTokens - left.totalTokens;
}

function sortProviders(
  providers: readonly ProviderTotals[],
  metric: UsageMetric,
): readonly UsageProviderRow[] {
  return [...providers]
    .sort((left, right) => compareByUsageMetric(left, right, metric))
    .map((p) => ({
      provider: p.provider,
      costUsd: p.costUsd,
      tokens: p.totalTokens,
      records: p.records,
      sessions: p.sessions,
    }));
}

function sortModels(
  models: readonly ModelTotals[],
  metric: UsageMetric,
): readonly UsageModelRow[] {
  return [...models]
    .sort((left, right) => compareByUsageMetric(left, right, metric))
    .map((m) => ({
      key: `${m.provider} · ${m.model}`,
      provider: m.provider,
      model: m.model,
      costUsd: m.costUsd,
      tokens: m.totalTokens,
      records: m.records,
      costUnknown: isModelCostUnknown(m),
    }));
}

/**
 * Derives totals, provider/model breakdowns, active activity rows, and a full-window
 * zero-filled sparkline series from a `UsageSummary` via `mergeUsage`.
 */
export function deriveUsageSummaryView(input: {
  readonly environmentId: EnvironmentId;
  readonly summary: UsageSummary | null;
  readonly window: UsageWindowRange;
  readonly metric: UsageMetric;
  readonly maxActivityRows?: number;
}): UsageSummaryView {
  if (!input.summary) {
    return {
      totals: EMPTY_TOTALS,
      providers: [],
      models: [],
      activitySeries: [],
      activityTableRows: [],
      sparklineValues: [],
    };
  }

  const merged = mergeUsage(
    [
      {
        environmentId: input.environmentId,
        label: String(input.environmentId),
        summary: input.summary,
      },
    ],
    USAGE_CONTRACT_VERSION,
  );

  const resolution = input.window.resolution ?? "day";
  const timeZone = input.window.timeZone;
  const pickMetric = (entry: { readonly costUsd: number; readonly totalTokens: number }) =>
    input.metric === "tokens" ? entry.totalTokens : entry.costUsd;

  const enumeratedHours =
    resolution === "hour" &&
    input.window.sinceTime !== undefined &&
    input.window.untilTime !== undefined
      ? enumerateHourStarts(input.window.sinceTime, input.window.untilTime)
      : [];
  const useHourly = resolution === "hour" && (enumeratedHours.length > 0 || merged.hourly.length > 0);

  let activitySeries: readonly UsageActivityRow[];
  let sparklineValues: readonly number[];

  if (useHourly) {
    const labelHours =
      enumeratedHours.length > 0 ? enumeratedHours : merged.hourly.map((entry) => entry.hourStart);
    activitySeries = merged.hourly.map((entry) => ({
      key: entry.hourStart,
      label: formatActivityHourLabel(entry.hourStart, labelHours, timeZone),
      costUsd: entry.costUsd,
      tokens: entry.totalTokens,
    }));
    if (enumeratedHours.length > 0) {
      const hourlyByStart = new Map(merged.hourly.map((entry) => [entry.hourStart, entry]));
      sparklineValues = enumeratedHours.map((hourStart) => {
        const entry = hourlyByStart.get(hourStart);
        return entry ? pickMetric(entry) : 0;
      });
    } else {
      sparklineValues = merged.hourly.map(pickMetric);
    }
  } else {
    activitySeries = merged.daily.map((entry) => ({
      key: entry.day,
      label: entry.day,
      costUsd: entry.costUsd,
      tokens: entry.totalTokens,
    }));
    const enumeratedDays = enumerateDays(input.window.sinceDay, input.window.untilDay);
    if (enumeratedDays.length > 0) {
      const dailyByDay = new Map(merged.daily.map((entry) => [entry.day, entry]));
      sparklineValues = enumeratedDays.map((day) => {
        const entry = dailyByDay.get(day);
        return entry ? pickMetric(entry) : 0;
      });
    } else {
      sparklineValues = merged.daily.map(pickMetric);
    }
  }

  const maxRows = input.maxActivityRows ?? (useHourly ? 24 : 14);
  const activityTableRows = [...activitySeries].reverse().slice(0, maxRows);

  return {
    totals: {
      costUsd: merged.costUsd,
      cacheSavingsUsd: merged.costQuality.cacheSavingsUsd,
      uncachedInput: merged.uncachedInputTokens,
      cachedInput: merged.cachedInputTokens,
      cacheCreation: merged.cacheCreationTokens,
      output: merged.outputTokens,
      reasoning: merged.reasoningTokens,
      totalTokens: merged.totalTokens,
      records: merged.records,
      sessions: merged.sessions,
      modelCount: merged.models.length,
    },
    providers: sortProviders(merged.providers, input.metric),
    models: sortModels(merged.models, input.metric),
    activitySeries,
    activityTableRows,
    sparklineValues,
  };
}

export function limitUsageTone(usedPercent: number): {
  readonly tone: LimitUsageTone;
  readonly icon: LimitUsageIcon;
} {
  if (usedPercent >= 90) return { tone: "error", icon: "error" };
  if (usedPercent >= 70) return { tone: "warning", icon: "warning" };
  return { tone: "success", icon: "done" };
}

/**
 * Derives provider quota and rate-limit rows using T3 Code's `collectLimitAccounts`,
 * `collectLimitPools`, `displayLimitWindows`, and `collectHttpQuotaSources`.
 */
export function deriveUsageLimitRows(input: {
  readonly environmentId: EnvironmentId;
  readonly serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> | null;
  readonly now?: number;
}): readonly UsageLimitRow[] {
  if (!input.serverConfig) return [];
  const now = input.now ?? Date.now();
  const presentations: LimitPresentations = new Map([
    [
      input.environmentId,
      {
        entry: { target: { label: String(input.environmentId) } },
        serverConfig: input.serverConfig,
      },
    ],
  ]);

  const accounts = collectLimitAccounts(presentations);
  const pools = collectLimitPools(accounts, now);
  const rows: UsageLimitRow[] = [];

  for (const pool of pools) {
    for (const poolWindow of displayLimitWindows(pool)) {
      const cursorDetails =
        pool.driver === "cursor" ? cursorUsageWindowDetails(poolWindow.id, pool) : undefined;
      for (const member of poolWindow.members) {
        const account = member.account;
        const remaining = remainingPercent(member.window);
        const usedPercent = usageLimitDisplayPercent(remaining, true);
        const subtitlePrefix = account.sourceLabel ? `${account.sourceLabel} · ` : "";
        const planSuffix = account.plan ? ` (${account.plan})` : "";
        rows.push({
          key: `${pool.driver}:${account.key}:${poolWindow.id}:${member.window.id}`,
          label: account.displayName ?? account.email ?? account.key,
          subtitle: `${subtitlePrefix}${account.driver}${planSuffix}`,
          windowLabel: cursorDetails !== undefined ? cursorDetails.label : member.window.label,
          usedPercent,
          remainingPercent: remaining,
          resetsAt: member.window.resetsAt,
          ...limitUsageTone(usedPercent),
        });
      }
    }
  }

  for (const source of collectHttpQuotaSources(presentations)) {
    for (const qa of source.quotaAccounts ?? []) {
      for (const w of qa.windows) {
        const remaining = remainingPercent(w);
        const usedPercent = usageLimitDisplayPercent(remaining, true);
        rows.push({
          key: `http:${source.key}:${qa.id}:${w.id}`,
          label: qa.label,
          subtitle: source.label,
          windowLabel: w.label,
          usedPercent,
          remainingPercent: remaining,
          resetsAt: w.resetsAt,
          ...limitUsageTone(usedPercent),
        });
      }
    }
  }

  return rows;
}
