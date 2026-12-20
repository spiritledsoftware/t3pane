import { beforeAll, describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  USAGE_CONTRACT_VERSION,
  UsageDay,
  UsageLimitSourceId,
  type ServerConfig,
  type ServerProvider,
  type UsageBucket,
  type UsageSource,
  type UsageSummary,
} from "@t3tools/contracts";

import { ensureGtInitialized } from "../src/runtime/clientRuntime.ts";
import {
  buildUsageSummaryInput,
  deriveUsageLimitRows,
  deriveUsageSummaryView,
  formatModelCost,
  limitUsageTone,
} from "../src/state/usageSurface.ts";

const ENV_ID = EnvironmentId.make("env-local");

function makeSource(overrides: Partial<UsageSource> = {}): UsageSource {
  return {
    fingerprint: {
      hostId: "host-1",
      provider: "claude",
      resolvedHomePath: "/Users/dev/.claude",
      volumeId: "dev:1",
    },
    status: "ok",
    scannedFiles: 10,
    skippedFiles: 0,
    malformedRecords: 0,
    distinctSessions: 3,
    message: null,
    ...overrides,
  };
}

function makeBucket(overrides: Partial<UsageBucket> = {}): UsageBucket {
  return {
    day: UsageDay.make("2026-05-10"),
    provider: "claude",
    model: "claude-sonnet-4",
    sourcePath: "/Users/dev/.claude",
    totals: {
      uncachedInputTokens: 1000,
      cachedInputTokens: 500,
      cacheCreationTokens: 200,
      outputTokens: 300,
      reasoningTokens: 100,
    },
    costUsd: 0.42,
    cacheSavingsUsd: 0.08,
    costSource: "modelPriced",
    records: 4,
    unpricedRecords: 0,
    sessions: 2,
    ...overrides,
  };
}

function makeSummary(overrides: Partial<UsageSummary> = {}): UsageSummary {
  return {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-05-10T12:00:00.000Z",
    timeZone: "America/New_York",
    sinceDay: UsageDay.make("2026-05-01"),
    untilDay: UsageDay.make("2026-05-10"),
    buckets: [],
    sources: [makeSource()],
    pricing: {
      status: "fresh",
      source: "litellm",
      fetchedAt: "2026-05-10T12:00:00.000Z",
      knownModels: 100,
    },
    scanDurationMs: 12,
    ...overrides,
  };
}

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("claude-default"),
    driver: "claudeAgent",
    displayName: "Claude Code",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: {
      status: "authenticated",
      email: "dev@example.com",
      label: "Max",
    },
    checkedAt: "2026-05-10T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  } as ServerProvider;
}

beforeAll(async () => {
  await ensureGtInitialized();
});

describe("buildUsageSummaryInput", () => {
  test("24h window uses rolling hour resolution with sinceTime and untilTime spanning 24h", () => {
    const now = new Date("2026-05-10T02:34:56.789Z");
    const input = buildUsageSummaryInput("24h", undefined, now);

    expect(input.resolution).toBe("hour");
    expect(input.sinceTime).toBeDefined();
    expect(input.untilTime).toBeDefined();
    const diffMs = Date.parse(input.untilTime!) - Date.parse(input.sinceTime!);
    expect(diffMs).toBe(24 * 60 * 60 * 1000);
    // Floored to whole minute
    expect(input.untilTime).toBe("2026-05-10T02:34:00.000Z");
    expect(input.sinceTime).toBe("2026-05-09T02:34:00.000Z");
    expect(input.modelFilter).toBeUndefined();
  });

  test("multi-day windows use day resolution and exact calendar arithmetic", () => {
    // March 10, 2026 is right after US spring-forward DST transition (March 8)
    const now = new Date("2026-03-10T15:00:00.000Z");
    const input7d = buildUsageSummaryInput("7d", undefined, now);
    expect(input7d.resolution).toBe("day");
    expect(input7d.sinceTime).toBeUndefined();
    expect(input7d.untilTime).toBeUndefined();
    const startMs = Date.parse(`${input7d.sinceDay}T00:00:00Z`);
    const endMs = Date.parse(`${input7d.untilDay}T00:00:00Z`);
    expect((endMs - startMs) / 86_400_000).toBe(6);

    const input30d = buildUsageSummaryInput("30d", undefined, now);
    expect(
      (Date.parse(`${input30d.untilDay}T00:00:00Z`) -
        Date.parse(`${input30d.sinceDay}T00:00:00Z`)) /
        86_400_000,
    ).toBe(29);

    const input90d = buildUsageSummaryInput("90d", undefined, now);
    expect(
      (Date.parse(`${input90d.untilDay}T00:00:00Z`) -
        Date.parse(`${input90d.sinceDay}T00:00:00Z`)) /
        86_400_000,
    ).toBe(89);
  });

  test("attaches configured usageModelFilter via usageSummaryInput", () => {
    const filter = {
      exclude: [{ provider: "claude", model: "claude-haiku-3" }],
    };
    const input = buildUsageSummaryInput("7d", filter, new Date("2026-05-10T12:00:00.000Z"));
    expect(input.modelFilter).toEqual(filter);
  });
});

describe("deriveUsageSummaryView", () => {
  test("keys hourly buckets by full hourStart and preserves distinct DST fall-back repeated hours", () => {
    // Nov 1, 2026 in America/New_York: 05:00Z is 01:00 EDT, 06:00Z is 01:00 EST
    const summary = makeSummary({
      timeZone: "America/New_York",
      sinceDay: UsageDay.make("2026-10-31"),
      untilDay: UsageDay.make("2026-11-01"),
      buckets: [
        makeBucket({
          day: UsageDay.make("2026-11-01"),
          hourStart: "2026-11-01T04:00:00.000Z",
          costUsd: 1.0,
        }),
        makeBucket({
          day: UsageDay.make("2026-11-01"),
          hourStart: "2026-11-01T05:00:00.000Z",
          costUsd: 2.0,
        }),
        makeBucket({
          day: UsageDay.make("2026-11-01"),
          hourStart: "2026-11-01T06:00:00.000Z",
          costUsd: 3.0,
        }),
      ],
    });

    const view = deriveUsageSummaryView({
      environmentId: ENV_ID,
      summary,
      window: {
        sinceDay: UsageDay.make("2026-10-31"),
        untilDay: UsageDay.make("2026-11-01"),
        sinceTime: "2026-10-31T12:00:00.000Z",
        untilTime: "2026-11-01T12:00:00.000Z",
        timeZone: "America/New_York",
        resolution: "hour",
      },
      metric: "cost",
    });

    expect(view.activitySeries).toHaveLength(3);
    expect(view.activitySeries.map((r) => r.key)).toEqual([
      "2026-11-01T04:00:00.000Z",
      "2026-11-01T05:00:00.000Z",
      "2026-11-01T06:00:00.000Z",
    ]);
    expect(view.activitySeries.map((r) => r.costUsd)).toEqual([1.0, 2.0, 3.0]);
    // Repeated wall-clock hours include their short zone name and remain distinct
    expect(view.activitySeries[1]!.label).not.toBe(view.activitySeries[2]!.label);
    expect(view.activitySeries[1]!.label).toContain("EDT");
    expect(view.activitySeries[2]!.label).toContain("EST");
    // Reverse-chronological table rows
    expect(view.activityTableRows[0]!.key).toBe("2026-11-01T06:00:00.000Z");
  });

  test("zero-fills sparse 24h window across all 24 enumerated hours and disambiguates spring-forward endpoints", () => {
    // March 8, 2026 is US spring-forward in America/New_York:
    // First enumerated hour 2026-03-07T15:00:00.000Z is 10:00 EST (Mar 7)
    // Last enumerated hour 2026-03-08T14:00:00.000Z is 10:00 EDT (Mar 8)
    // Only the first hour and one mid-window hour have usage; the last hour has zero usage.
    const summary = makeSummary({
      timeZone: "America/New_York",
      sinceDay: UsageDay.make("2026-03-07"),
      untilDay: UsageDay.make("2026-03-08"),
      buckets: [
        makeBucket({
          day: UsageDay.make("2026-03-07"),
          hourStart: "2026-03-07T15:00:00.000Z",
          costUsd: 2.5,
        }),
        makeBucket({
          day: UsageDay.make("2026-03-08"),
          hourStart: "2026-03-08T00:00:00.000Z",
          costUsd: 4.0,
        }),
      ],
    });

    const view = deriveUsageSummaryView({
      environmentId: ENV_ID,
      summary,
      window: {
        sinceDay: UsageDay.make("2026-03-07"),
        untilDay: UsageDay.make("2026-03-08"),
        sinceTime: "2026-03-07T15:00:00.000Z",
        untilTime: "2026-03-08T15:00:00.000Z",
        timeZone: "America/New_York",
        resolution: "hour",
      },
      metric: "cost",
    });

    // Sparkline covers all 24 enumerated hours with zeros for idle hours
    expect(view.sparklineValues).toHaveLength(24);
    expect(view.sparklineValues[0]).toBe(2.5);
    expect(view.sparklineValues[1]).toBe(0);
    expect(view.sparklineValues[9]).toBe(4.0);
    expect(view.sparklineValues[23]).toBe(0);

    // Table stays focused on active buckets
    expect(view.activityTableRows).toHaveLength(2);
    // Spring-forward endpoint collision detected from full enumerated window even though last hour is sparse
    expect(view.activitySeries[0]!.label).toContain("Mar 7");
    expect(view.activitySeries[0]!.label).toContain("10:00");
  });

  test("zero-fills sparse 90d window across all 90 enumerated days while bounding table rows", () => {
    const summary = makeSummary({
      sinceDay: UsageDay.make("2026-03-01"),
      untilDay: UsageDay.make("2026-05-29"),
      buckets: [
        makeBucket({
          day: UsageDay.make("2026-03-01"),
          costUsd: 3.0,
        }),
        makeBucket({
          day: UsageDay.make("2026-05-29"),
          costUsd: 7.5,
        }),
      ],
    });

    const view = deriveUsageSummaryView({
      environmentId: ENV_ID,
      summary,
      window: {
        sinceDay: UsageDay.make("2026-03-01"),
        untilDay: UsageDay.make("2026-05-29"),
        timeZone: "UTC",
        resolution: "day",
      },
      metric: "cost",
      maxActivityRows: 14,
    });

    expect(view.sparklineValues).toHaveLength(90);
    expect(view.sparklineValues[0]).toBe(3.0);
    expect(view.sparklineValues[45]).toBe(0);
    expect(view.sparklineValues[89]).toBe(7.5);
    expect(view.activityTableRows).toHaveLength(2);
    expect(view.activityTableRows[0]!.key).toBe("2026-05-29");
    expect(view.activityTableRows[1]!.key).toBe("2026-03-01");
  });

  test("preserves full bucket series for sparkline without truncating to 14 entries", () => {
    const buckets: UsageBucket[] = [];
    for (let i = 1; i <= 25; i++) {
      const day = `2026-05-${String(i).padStart(2, "0")}`;
      buckets.push(
        makeBucket({
          day: UsageDay.make(day),
          costUsd: i,
        }),
      );
    }
    const summary = makeSummary({
      sinceDay: UsageDay.make("2026-05-01"),
      untilDay: UsageDay.make("2026-05-25"),
      buckets,
    });

    const view = deriveUsageSummaryView({
      environmentId: ENV_ID,
      summary,
      window: {
        sinceDay: UsageDay.make("2026-05-01"),
        untilDay: UsageDay.make("2026-05-25"),
        timeZone: "UTC",
        resolution: "day",
      },
      metric: "cost",
      maxActivityRows: 14,
    });

    expect(view.activitySeries).toHaveLength(25);
    expect(view.sparklineValues).toHaveLength(25);
    expect(view.sparklineValues[0]).toBe(1);
    expect(view.sparklineValues[24]).toBe(25);
    // Table display stays cleanly bounded at 14 newest rows
    expect(view.activityTableRows).toHaveLength(14);
    expect(view.activityTableRows[0]!.key).toBe("2026-05-25");
    expect(view.activityTableRows[13]!.key).toBe("2026-05-12");
  });

  test("excludes missing sources and deduplicates physical sources via sourceIdentity", () => {
    const summary = makeSummary({
      sources: [
        makeSource({
          fingerprint: {
            hostId: "host-win",
            provider: "claude",
            resolvedHomePath: "C:\\Users\\dev\\.claude",
            volumeId: "win:1",
            physicalSourceId: "phys-shared-1",
          },
          status: "ok",
          distinctSessions: 5,
        }),
        makeSource({
          fingerprint: {
            hostId: "host-wsl",
            provider: "claude",
            resolvedHomePath: "/mnt/c/Users/dev/.claude",
            volumeId: "wsl:9",
            physicalSourceId: "phys-shared-1",
          },
          status: "ok",
          distinctSessions: 5,
        }),
        makeSource({
          fingerprint: {
            hostId: "host-win",
            provider: "codex",
            resolvedHomePath: "C:\\Users\\dev\\.codex",
            volumeId: "win:1",
          },
          status: "missing",
          distinctSessions: 99,
        }),
      ],
      buckets: [
        makeBucket({
          provider: "claude",
          sourcePath: "C:\\Users\\dev\\.claude",
          costUsd: 1.5,
        }),
        makeBucket({
          provider: "claude",
          sourcePath: "/mnt/c/Users/dev/.claude",
          costUsd: 1.5,
        }),
        makeBucket({
          provider: "codex",
          sourcePath: "C:\\Users\\dev\\.codex",
          costUsd: 100.0,
        }),
      ],
    });

    const view = deriveUsageSummaryView({
      environmentId: ENV_ID,
      summary,
      window: {
        sinceDay: UsageDay.make("2026-05-01"),
        untilDay: UsageDay.make("2026-05-10"),
        timeZone: "UTC",
        resolution: "day",
      },
      metric: "cost",
    });

    // Only one physical claude source counted; missing codex source excluded
    expect(view.totals.sessions).toBe(5);
    expect(view.totals.costUsd).toBeCloseTo(1.5, 6);
    expect(view.providers.map((p) => p.provider)).toEqual(["claude"]);
  });

  test("marks fully unpriced models as costUnknown and formats cost as — instead of $0.000", () => {
    const summary = makeSummary({
      buckets: [
        makeBucket({
          model: "custom-local-model",
          costUsd: 0,
          costSource: "unpriced",
          records: 3,
          unpricedRecords: 3,
        }),
        makeBucket({
          model: "claude-sonnet-4",
          costUsd: 1.25,
          costSource: "modelPriced",
          records: 4,
          unpricedRecords: 1,
        }),
      ],
    });

    const view = deriveUsageSummaryView({
      environmentId: ENV_ID,
      summary,
      window: {
        sinceDay: UsageDay.make("2026-05-01"),
        untilDay: UsageDay.make("2026-05-10"),
        timeZone: "UTC",
        resolution: "day",
      },
      metric: "cost",
    });

    const unpriced = view.models.find((m) => m.model === "custom-local-model")!;
    const priced = view.models.find((m) => m.model === "claude-sonnet-4")!;
    expect(unpriced.costUnknown).toBe(true);
    expect(formatModelCost(unpriced)).toBe("—");
    expect(priced.costUnknown).toBe(false);
    expect(formatModelCost(priced)).toBe("$1.250");
  });
});

describe("deriveUsageLimitRows", () => {
  const NOW = Date.parse("2026-05-10T12:00:00.000Z");

  test("excludes disabled, uninstalled, unavailable, and failed-probe providers", () => {
    const serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> = {
      providers: [
        makeProvider({
          instanceId: ProviderInstanceId.make("disabled"),
          enabled: false,
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 10 }],
          },
        }),
        makeProvider({
          instanceId: ProviderInstanceId.make("uninstalled"),
          installed: false,
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 20 }],
          },
        }),
        makeProvider({
          instanceId: ProviderInstanceId.make("unavailable"),
          availability: "unavailable",
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 30 }],
          },
        }),
        makeProvider({
          instanceId: ProviderInstanceId.make("probe-failed"),
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            unavailable: { reason: "probeFailed", message: "timeout" },
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 40 }],
          },
        }),
        makeProvider({
          instanceId: ProviderInstanceId.make("healthy"),
          displayName: "Healthy Claude",
          auth: { status: "authenticated", email: "healthy@example.com", label: "Pro" },
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 45 }],
          },
        }),
      ],
      usageLimitSources: [],
    };

    const rows = deriveUsageLimitRows({
      environmentId: ENV_ID,
      serverConfig,
      now: NOW,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe("Healthy Claude");
    expect(rows[0]!.usedPercent).toBe(45);
    expect(rows[0]!.remainingPercent).toBe(55);
    expect(rows[0]!.tone).toBe("success");
    expect(rows[0]!.icon).toBe("done");
  });

  test("deduplicates native and hub accounts sharing the same email", () => {
    const serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> = {
      providers: [
        makeProvider({
          instanceId: ProviderInstanceId.make("claude-native"),
          displayName: "Claude Code",
          auth: { status: "authenticated", email: "alice@example.com", label: "Max" },
          usageLimits: {
            checkedAt: "2026-05-10T11:50:00.000Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 30 }],
          },
        }),
      ],
      usageLimitSources: [
        {
          id: UsageLimitSourceId.make("hub-1"),
          kind: "cliproxy",
          label: "CLI Proxy",
          checkedAt: "2026-05-10T11:55:00.000Z",
          accounts: [
            {
              id: "alice.json",
              driver: ProviderDriverKind.make("claudeAgent"),
              email: "ALICE@example.com",
              plan: "Max",
              usageLimits: {
                checkedAt: "2026-05-10T11:55:00.000Z",
                windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 75 }],
              },
            },
          ],
        },
      ],
    };

    const rows = deriveUsageLimitRows({
      environmentId: ENV_ID,
      serverConfig,
      now: NOW,
    });

    expect(rows).toHaveLength(1);
    // Fresher hub read wins (75% vs 30%)
    expect(rows[0]!.usedPercent).toBe(75);
    expect(rows[0]!.tone).toBe("warning");
    expect(rows[0]!.icon).toBe("warning");
  });

  test("suppresses session window to 100% used when weekly pool is exhausted", () => {
    const serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> = {
      providers: [
        makeProvider({
          instanceId: ProviderInstanceId.make("claude-weekly-capped"),
          displayName: "Claude Code",
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Session",
                usedPercent: 12,
                resetsAt: "2026-05-10T15:00:00.000Z",
              },
              {
                id: "seven_day",
                kind: "weekly",
                label: "Weekly",
                usedPercent: 100,
                resetsAt: "2026-05-12T00:00:00.000Z",
              },
            ],
          },
        }),
      ],
      usageLimitSources: [],
    };

    const rows = deriveUsageLimitRows({
      environmentId: ENV_ID,
      serverConfig,
      now: NOW,
    });

    const sessionRow = rows.find((r) => r.windowLabel === "Session")!;
    const weeklyRow = rows.find((r) => r.windowLabel === "Weekly")!;
    expect(sessionRow.usedPercent).toBe(100);
    expect(sessionRow.remainingPercent).toBe(0);
    expect(sessionRow.tone).toBe("error");
    expect(sessionRow.icon).toBe("error");
    expect(sessionRow.resetsAt).toBe("2026-05-12T00:00:00.000Z");
    expect(weeklyRow.usedPercent).toBe(100);
  });

  test("hides Cursor duplicate totalPercentUsed window when auto + api windows exist", () => {
    const serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> = {
      providers: [
        makeProvider({
          instanceId: ProviderInstanceId.make("cursor-default"),
          driver: ProviderDriverKind.make("cursor"),
          displayName: "Cursor",
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            windows: [
              { id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 50 },
              { id: "autoPercentUsed", kind: "monthly", label: "Auto", usedPercent: 40 },
              { id: "apiPercentUsed", kind: "monthly", label: "API", usedPercent: 60 },
            ],
          },
        }),
      ],
      usageLimitSources: [],
    };

    const rows = deriveUsageLimitRows({
      environmentId: ENV_ID,
      serverConfig,
      now: NOW,
    });

    expect(rows.map((r) => r.windowLabel)).toEqual(["Cursor Models", "Other Models"]);
  });

  test("hides Cursor duplicate totalPercentUsed and suppresses label to null in 2-window hasDuplicateCursorTotal case", () => {
    const serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> = {
      providers: [
        makeProvider({
          instanceId: ProviderInstanceId.make("cursor-dup-total"),
          driver: ProviderDriverKind.make("cursor"),
          displayName: "Cursor",
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            windows: [
              {
                id: "totalPercentUsed",
                kind: "monthly",
                label: "Overall",
                usedPercent: 40,
                resetsAt: "2026-06-01T00:00:00.000Z",
              },
              {
                id: "autoPercentUsed",
                kind: "monthly",
                label: "Auto",
                usedPercent: 40,
                resetsAt: "2026-06-01T00:00:00.000Z",
              },
            ],
          },
        }),
      ],
      usageLimitSources: [],
    };

    const rows = deriveUsageLimitRows({
      environmentId: ENV_ID,
      serverConfig,
      now: NOW,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe("Cursor");
    expect(rows[0]!.windowLabel).toBeNull();
    expect(rows[0]!.usedPercent).toBe(40);
  });

  test("rounds usedPercent consistently with remainingPercent at 70%/90% tone boundaries", () => {
    const serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> = {
      providers: [
        makeProvider({
          instanceId: ProviderInstanceId.make("claude-boundaries"),
          displayName: "Claude Code",
          usageLimits: {
            checkedAt: "2026-05-10T11:55:00.000Z",
            windows: [
              { id: "five_hour", kind: "session", label: "Session", usedPercent: 69.6 },
              { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 89.6 },
            ],
          },
        }),
      ],
      usageLimitSources: [],
    };

    const rows = deriveUsageLimitRows({
      environmentId: ENV_ID,
      serverConfig,
      now: NOW,
    });

    const sessionRow = rows.find((r) => r.windowLabel === "Session")!;
    expect(sessionRow.usedPercent).toBe(70);
    expect(sessionRow.remainingPercent).toBe(30);
    expect(sessionRow.tone).toBe("warning");
    expect(sessionRow.icon).toBe("warning");

    const weeklyRow = rows.find((r) => r.windowLabel === "Weekly")!;
    expect(weeklyRow.usedPercent).toBe(90);
    expect(weeklyRow.remainingPercent).toBe(10);
    expect(weeklyRow.tone).toBe("error");
    expect(weeklyRow.icon).toBe("error");
  });

  test("maps limit usage thresholds to Symbol-Plus-Color tones and icons", () => {
    expect(limitUsageTone(0)).toEqual({ tone: "success", icon: "done" });
    expect(limitUsageTone(69)).toEqual({ tone: "success", icon: "done" });
    expect(limitUsageTone(70)).toEqual({ tone: "warning", icon: "warning" });
    expect(limitUsageTone(89)).toEqual({ tone: "warning", icon: "warning" });
    expect(limitUsageTone(90)).toEqual({ tone: "error", icon: "error" });
    expect(limitUsageTone(100)).toEqual({ tone: "error", icon: "error" });
  });

  test("excludes failed-probe hub accounts and preserves HTTP quota accounts", () => {
    const serverConfig: Pick<ServerConfig, "providers" | "usageLimitSources"> = {
      providers: [],
      usageLimitSources: [
        {
          id: UsageLimitSourceId.make("hub-failed"),
          kind: "cliproxy",
          label: "CLI Proxy",
          checkedAt: "2026-05-10T11:55:00.000Z",
          accounts: [
            {
              id: "broken.json",
              driver: ProviderDriverKind.make("codex"),
              email: "broken@example.com",
              usageLimits: {
                checkedAt: "2026-05-10T11:55:00.000Z",
                unavailable: { reason: "probeFailed", message: "401" },
                windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 50 }],
              },
            },
          ],
        },
        {
          id: UsageLimitSourceId.make("http-quota"),
          kind: "http",
          label: "Relay Quota",
          checkedAt: "2026-05-10T11:55:00.000Z",
          accounts: [],
          quotaAccounts: [
            {
              id: "acct-1",
              label: "Team Pool",
              windows: [{ id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 92 }],
            },
          ],
        },
      ],
    };

    const rows = deriveUsageLimitRows({
      environmentId: ENV_ID,
      serverConfig,
      now: NOW,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]!.label).toBe("Team Pool");
    expect(rows[0]!.subtitle).toBe("Relay Quota");
    expect(rows[0]!.usedPercent).toBe(92);
    expect(rows[0]!.tone).toBe("error");
    expect(rows[0]!.icon).toBe("error");
  });
});
