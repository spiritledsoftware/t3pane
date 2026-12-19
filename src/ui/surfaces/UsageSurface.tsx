import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { UsageDay, type UsageBucket } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { formatRelativeTime, truncateText, useGlobalShortcuts, useT3Ui } from "../context.tsx";
import { KeyHintsBar, RailBlock, SurfaceHeader, TabStrip, ToastStack } from "../components/Primitives.tsx";
import { renderFractionalBar, renderSparkline } from "../visuals.ts";

type UsageTab = "cost" | "tokens" | "limits";
type UsageWindow = "24h" | "7d" | "30d" | "90d";

const WINDOWS: ReadonlyArray<UsageWindow> = ["24h", "7d", "30d", "90d"];

function toYyyyMmDd(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function windowDays(win: UsageWindow): number {
  switch (win) {
    case "24h":
      return 1;
    case "7d":
      return 7;
    case "30d":
      return 30;
    case "90d":
      return 90;
  }
}

function formatUsd(n: number): string {
  if (n >= 100) return `$${n.toFixed(0)}`;
  if (n >= 10) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(3)}`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function bucketTotalTokens(b: UsageBucket): number {
  return (
    b.totals.uncachedInputTokens +
    b.totals.cachedInputTokens +
    b.totals.cacheCreationTokens +
    b.totals.outputTokens
  );
}

export function UsageSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [tab, setTab] = createSignal<UsageTab>("cost");
  const [win, setWin] = createSignal<UsageWindow>("7d");
  const [refreshTick, setRefreshTick] = createSignal(0);

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: () => false });
  }

  const envId = () => ui.primaryEnvId();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  const dateRange = createMemo(() => {
    void refreshTick();
    const until = new Date();
    const since = new Date(until.getTime() - (windowDays(win()) - 1) * 24 * 60 * 60 * 1000);
    return {
      sinceDay: UsageDay.make(toYyyyMmDd(since)),
      untilDay: UsageDay.make(toYyyyMmDd(until)),
    };
  });

  const summaryRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      const range = dateRange();
      return ui.runtime.atoms.server.usageSummary({
        environmentId: e,
        input: {
          sinceDay: range.sinceDay,
          untilDay: range.untilDay,
          timeZone: tz,
          resolution: win() === "24h" ? "hour" : "day",
        },
      });
    },
    AsyncResult.initial(),
  );

  const summary = createMemo(() => {
    const r = summaryRes();
    return r._tag === "Success" ? r.value : null;
  });

  const totals = createMemo(() => {
    const buckets = summary()?.buckets ?? [];
    let costUsd = 0;
    let cacheSavingsUsd = 0;
    let uncachedInput = 0;
    let cachedInput = 0;
    let cacheCreation = 0;
    let output = 0;
    let reasoning = 0;
    let records = 0;
    const models = new Set<string>();
    for (const b of buckets) {
      costUsd += b.costUsd;
      cacheSavingsUsd += b.cacheSavingsUsd;
      uncachedInput += b.totals.uncachedInputTokens;
      cachedInput += b.totals.cachedInputTokens;
      cacheCreation += b.totals.cacheCreationTokens;
      output += b.totals.outputTokens;
      reasoning += b.totals.reasoningTokens;
      records += b.records;
      models.add(`${b.provider}/${b.model}`);
    }
    const sessions = (summary()?.sources ?? []).reduce((acc, s) => acc + s.distinctSessions, 0);
    const totalTokens = uncachedInput + cachedInput + cacheCreation + output;
    return {
      costUsd,
      cacheSavingsUsd,
      uncachedInput,
      cachedInput,
      cacheCreation,
      output,
      reasoning,
      totalTokens,
      records,
      sessions,
      modelCount: models.size,
    };
  });

  const byProvider = createMemo(() => {
    const map = new Map<string, { provider: string; costUsd: number; tokens: number; records: number }>();
    for (const b of summary()?.buckets ?? []) {
      const cur = map.get(b.provider) ?? { provider: b.provider, costUsd: 0, tokens: 0, records: 0 };
      cur.costUsd += b.costUsd;
      cur.tokens += bucketTotalTokens(b);
      cur.records += b.records;
      map.set(b.provider, cur);
    }
    return [...map.values()].sort((a, b) => (tab() === "tokens" ? b.tokens - a.tokens : b.costUsd - a.costUsd));
  });

  const byModel = createMemo(() => {
    const map = new Map<string, { key: string; provider: string; model: string; costUsd: number; tokens: number; records: number }>();
    for (const b of summary()?.buckets ?? []) {
      const key = `${b.provider} · ${b.model}`;
      const cur = map.get(key) ?? { key, provider: b.provider, model: b.model, costUsd: 0, tokens: 0, records: 0 };
      cur.costUsd += b.costUsd;
      cur.tokens += bucketTotalTokens(b);
      cur.records += b.records;
      map.set(key, cur);
    }
    return [...map.values()].sort((a, b) => (tab() === "tokens" ? b.tokens - a.tokens : b.costUsd - a.costUsd));
  });

  const byDay = createMemo(() => {
    const map = new Map<string, { day: string; costUsd: number; tokens: number }>();
    for (const b of summary()?.buckets ?? []) {
      const label = b.hourStart ? b.hourStart.slice(11, 16) : b.day;
      const cur = map.get(label) ?? { day: label, costUsd: 0, tokens: 0 };
      cur.costUsd += b.costUsd;
      cur.tokens += bucketTotalTokens(b);
      map.set(label, cur);
    }
    return [...map.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, 14);
  });

  const limitRows = createMemo(() => {
    const cfg = ui.activeServerConfig();
    if (!cfg) return [];
    const rows: Array<{
      readonly label: string;
      readonly subtitle: string;
      readonly windowLabel: string;
      readonly usedPercent: number;
      readonly resetsAt?: string;
    }> = [];
    for (const provider of cfg.providers) {
      const limits = provider.usageLimits;
      if (!limits || limits.windows.length === 0) continue;
      for (const w of limits.windows) {
        rows.push({
          label: provider.displayName ?? provider.instanceId,
          subtitle: provider.driver,
          windowLabel: w.label,
          usedPercent: w.usedPercent,
          resetsAt: w.resetsAt,
        });
      }
    }
    for (const src of cfg.usageLimitSources ?? []) {
      for (const acct of src.accounts) {
        for (const w of acct.usageLimits.windows) {
          rows.push({
            label: acct.email ?? acct.id,
            subtitle: `${src.label} · ${acct.driver}${acct.plan ? ` (${acct.plan})` : ""}`,
            windowLabel: w.label,
            usedPercent: w.usedPercent,
            resetsAt: w.resetsAt,
          });
        }
      }
      for (const qa of src.quotaAccounts ?? []) {
        for (const w of qa.windows) {
          rows.push({
            label: qa.label,
            subtitle: src.label,
            windowLabel: w.label,
            usedPercent: w.usedPercent,
            resetsAt: w.resetsAt,
          });
        }
      }
    }
    return rows;
  });

  const refreshUsage = () => {
    const e = envId();
    if (!e) return;
    setRefreshTick((t) => t + 1);
    const range = dateRange();
    ui.runtime.registry.refresh(
      ui.runtime.atoms.server.usageSummary({
        environmentId: e,
        input: {
          sinceDay: range.sinceDay,
          untilDay: range.untilDay,
          timeZone: tz,
          resolution: win() === "24h" ? "hour" : "day",
        },
      }),
    );
    void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.server.refreshProviders, {
      environmentId: e,
      input: { limitsOnly: true, fresh: true },
    });
    ui.appState.pushToast("Refreshing usage & quota limits…", "info");
  };

  useKeyboard((key) => {
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;
    if (ui.appState.leaderPrefix() !== null) return;
    if (key.name === "1" || key.name === "c") {
      setTab("cost");
    } else if (key.name === "2" || key.name === "t") {
      setTab("tokens");
    } else if (key.name === "3" || key.name === "l") {
      setTab("limits");
    } else if (key.name === "w") {
      const idx = WINDOWS.indexOf(win());
      setWin(WINDOWS[(idx + 1) % WINDOWS.length]!);
    } else if (key.name === "r") {
      refreshUsage();
    }
  });

  const maxProviderVal = createMemo(() => {
    const list = byProvider();
    return Math.max(0.0001, ...list.map((p) => (tab() === "tokens" ? p.tokens : p.costUsd)));
  });

  const maxDayVal = createMemo(() => {
    const list = byDay();
    return Math.max(0.0001, ...list.map((d) => (tab() === "tokens" ? d.tokens : d.costUsd)));
  });

  // Chronological sparkline series (oldest -> newest) inspired by `btop` / `bottom`
  const trendSparkline = createMemo(() => {
    const chrono = [...byDay()].reverse();
    return renderSparkline(
      chrono.map((d) => (tab() === "tokens" ? d.tokens : d.costUsd)),
      16,
    );
  });

  // Multi-color stacked token composition segments for Tokens tab.
  // Note: upstream `UsageTokenTotals` includes `reasoningTokens` inside `outputTokens`,
  // so non-reasoning output is `output - reasoning` to avoid double-counting.
  const tokenCompositionSegments = createMemo(() => {
    const t = totals();
    const nonReasoningOutput = Math.max(0, t.output - t.reasoning);
    const total = Math.max(1, t.totalTokens);
    const barWidth = Math.max(16, Math.min(48, dims().width - 12));
    const raw = [
      { label: "Uncached", count: t.uncachedInput, color: ui.theme().semantic.info },
      { label: "Cache Read", count: t.cachedInput, color: ui.theme().semantic.success },
      { label: "Cache Write", count: t.cacheCreation, color: c().warning },
      { label: "Output", count: nonReasoningOutput, color: c().accent },
      { label: "Reason", count: t.reasoning, color: ui.theme().semantic.indigo },
    ];
    const cells = raw.map((seg) =>
      seg.count > 0 ? Math.max(1, Math.round((seg.count / total) * barWidth)) : 0,
    );
    let allocated = cells.reduce((a, b) => a + b, 0);
    while (allocated > barWidth) {
      let maxIdx = -1;
      for (let i = 0; i < cells.length; i++) {
        if (cells[i]! > 1 && (maxIdx === -1 || cells[i]! > cells[maxIdx]!)) {
          maxIdx = i;
        }
      }
      if (maxIdx === -1) break;
      cells[maxIdx] = cells[maxIdx]! - 1;
      allocated--;
    }
    return raw.map((seg, i) => ({
      ...seg,
      pct: Math.round((seg.count / total) * 100),
      cells: cells[i]!,
    }));
  });

  const limitColor = (pct: number) =>
    pct >= 90 ? c().error : pct >= 70 ? c().warning : ui.theme().semantic.success;

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title={`${ui.icons().usage} Usage`}
        subtitle={`${dateRange().sinceDay.slice(5)}→${dateRange().untilDay.slice(5)}`}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={2}>
            <TabStrip
              items={[
                { id: "cost" as const, label: "Cost", keyHint: "1" },
                { id: "tokens" as const, label: "Tokens", keyHint: "2" },
                { id: "limits" as const, label: "Limits", keyHint: "3" },
              ]}
              active={tab()}
              onSelect={(t) => setTab(t)}
            />
            <text fg={c().border}>│</text>
            <TabStrip
              items={WINDOWS.map((w) => ({ id: w, label: w }))}
              active={win()}
              onSelect={(w) => setWin(w)}
            />
          </box>
        }
      />

      <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
        <box flexDirection="column" padding={1} gap={1}>
          {/* Borderless Left-Rail Hero KPI Strip */}
          <box flexDirection="row" gap={2} width="100%">
            <box flexGrow={1}>
              <RailBlock railColor={c().accent} bg={c().surfaceRaised}>
                <text fg={c().textMuted}>Total Spend</text>
                <text fg={c().accent}>
                  <strong>{formatUsd(totals().costUsd)}</strong>
                </text>
                <text fg={ui.theme().semantic.success}>
                  {`Cache saved ${formatUsd(totals().cacheSavingsUsd)}`}
                </text>
              </RailBlock>
            </box>

            <box flexGrow={1}>
              <RailBlock railColor={ui.theme().semantic.info} bg={c().surfaceRaised}>
                <text fg={c().textMuted}>Total Tokens</text>
                <text fg={c().text}>
                  <strong>{formatTokens(totals().totalTokens)}</strong>
                </text>
                <text fg={c().textMuted}>
                  {`${formatTokens(totals().output)} out · ${formatTokens(totals().reasoning)} reason`}
                </text>
              </RailBlock>
            </box>

            <box flexGrow={1}>
              <RailBlock railColor={c().border} bg={c().surfaceRaised}>
                <box flexDirection="row" justifyContent="space-between" width="100%" overflow="hidden">
                  <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                    Activity
                  </text>
                  <Show when={trendSparkline() && dims().width >= 96}>
                    <text fg={ui.theme().semantic.info} flexShrink={1} wrapMode="none">
                      {trendSparkline()}
                    </text>
                  </Show>
                </box>
                <text fg={c().text}>
                  <strong>{`${totals().sessions} sessions`}</strong>
                </text>
                <text fg={c().textMuted}>
                  {`${totals().records} turns · ${totals().modelCount} models`}
                </text>
              </RailBlock>
            </box>
          </box>

          {/* COST / TOKENS TABS */}
          <Show when={tab() === "cost" || tab() === "tokens"}>
            <Show
              when={summary() !== null}
              fallback={
                <box padding={1}>
                  <text fg={c().textMuted}>
                    {summaryRes()._tag === "Failure"
                      ? "Could not load usage summary from T3 Code server."
                      : "Scanning provider usage transcripts…"}
                  </text>
                </box>
              }
            >
              {/* Stacked multi-color Token Composition bar on Tokens tab (btop style) */}
              <Show when={tab() === "tokens"}>
                <RailBlock railColor={ui.theme().semantic.indigo}>
                  <text fg={c().text}>
                    <strong>Token Composition</strong>
                  </text>
                  <box flexDirection="row" gap={0} width="100%" overflow="hidden">
                    <For each={tokenCompositionSegments()}>
                      {(seg) => (
                        <Show when={seg.cells > 0}>
                          <text fg={seg.color} flexShrink={0} wrapMode="none">
                            {"█".repeat(seg.cells)}
                          </text>
                        </Show>
                      )}
                    </For>
                  </box>
                  <box flexDirection="row" gap={2} flexWrap="wrap">
                    <For each={tokenCompositionSegments()}>
                      {(seg) => (
                        <box flexDirection="row" gap={0} flexShrink={0}>
                          <text fg={seg.color} flexShrink={0} wrapMode="none">
                            {"■ "}
                          </text>
                          <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                            {`${seg.label} ${formatTokens(seg.count)} (${seg.pct}%)`}
                          </text>
                        </box>
                      )}
                    </For>
                  </box>
                </RailBlock>
              </Show>

              {/* By Provider Chart */}
              <RailBlock railColor={c().accent}>
                <text fg={c().text}>
                  <strong>{tab() === "tokens" ? "Tokens by Provider" : "Spend by Provider"}</strong>
                </text>
                <Show
                  when={byProvider().length > 0}
                  fallback={<text fg={c().textMuted}>No usage recorded in this window.</text>}
                >
                  <For each={byProvider()}>
                    {(row) => {
                      const val = () => (tab() === "tokens" ? row.tokens : row.costUsd);
                      return (
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <box flexDirection="row" gap={1}>
                            <text fg={c().text}>{row.provider.padEnd(13)}</text>
                            <text fg={c().accent}>{renderFractionalBar(val() / maxProviderVal(), 24)}</text>
                          </box>
                          <text fg={c().textMuted}>
                            {tab() === "tokens"
                              ? `${formatTokens(row.tokens)} (${row.records} turns)`
                              : `${formatUsd(row.costUsd)} (${formatTokens(row.tokens)})`}
                          </text>
                        </box>
                      );
                    }}
                  </For>
                </Show>
              </RailBlock>

              {/* Daily / Hourly Trend with btop-style Unicode Sparkline */}
              <RailBlock railColor={ui.theme().semantic.info}>
                <box flexDirection="row" justifyContent="space-between" width="100%">
                  <text fg={c().text}>
                    <strong>{win() === "24h" ? "Hourly Activity" : "Daily Activity"}</strong>
                  </text>
                  <Show when={trendSparkline()}>
                    <text fg={ui.theme().semantic.info} wrapMode="none">
                      {trendSparkline()}
                    </text>
                  </Show>
                </box>
                <For each={byDay()}>
                  {(d) => {
                    const val = () => (tab() === "tokens" ? d.tokens : d.costUsd);
                    return (
                      <box flexDirection="row" justifyContent="space-between" width="100%">
                        <box flexDirection="row" gap={1}>
                          <text fg={c().textMuted}>{d.day.padEnd(11)}</text>
                          <text fg={ui.theme().semantic.info}>{renderFractionalBar(val() / maxDayVal(), 26)}</text>
                        </box>
                        <text fg={c().text}>
                          {tab() === "tokens" ? formatTokens(d.tokens) : formatUsd(d.costUsd)}
                        </text>
                      </box>
                    );
                  }}
                </For>
              </RailBlock>

              {/* Top Models Table */}
              <RailBlock railColor={c().border}>
                <text fg={c().text}>
                  <strong>Models Breakdown</strong>
                </text>
                <For each={byModel().slice(0, 15)}>
                  {(m) => (
                    <box flexDirection="row" justifyContent="space-between" width="100%">
                      <text fg={c().text}>{truncateText(m.key, 44)}</text>
                      <text fg={c().textMuted}>
                        {`${formatUsd(m.costUsd).padStart(8)}  ${formatTokens(m.tokens).padStart(8)}  ${String(m.records).padStart(4)}t`}
                      </text>
                    </box>
                  )}
                </For>
              </RailBlock>
            </Show>
          </Show>

          {/* LIMITS TAB */}
          <Show when={tab() === "limits"}>
            <RailBlock railColor={c().accent} gap={1}>
              <text fg={c().text}>
                <strong>Live Provider Quotas &amp; Rate-Limit Windows</strong>
              </text>
              <Show
                when={limitRows().length > 0}
                fallback={
                  <text fg={c().textMuted}>
                    No active provider quota windows reported yet. Press `r` to probe live limits.
                  </text>
                }
              >
                <For each={limitRows()}>
                  {(row) => (
                    <box flexDirection="column" width="100%">
                      <box flexDirection="row" justifyContent="space-between" width="100%">
                        <text fg={c().text}>
                          <strong>{truncateText(`${row.label} · ${row.windowLabel}`, 44)}</strong>
                        </text>
                        <text fg={limitColor(row.usedPercent)}>
                          {`${Math.round(row.usedPercent)}% used${row.resetsAt ? ` · resets ${formatRelativeTime(row.resetsAt)}` : ""}`}
                        </text>
                      </box>
                      <box flexDirection="row" justifyContent="space-between" width="100%">
                        <text fg={limitColor(row.usedPercent)}>
                          {renderFractionalBar(row.usedPercent / 100, 32)}
                        </text>
                        <text fg={c().textMuted}>{truncateText(row.subtitle, 28)}</text>
                      </box>
                    </box>
                  )}
                </For>
              </Show>
            </RailBlock>
          </Show>
        </box>
      </scrollbox>

      <KeyHintsBar
        hints={[
          { key: "1/2/3", label: "Cost / Tokens / Limits" },
          { key: "w", label: "Window (24h/7d/30d/90d)" },
          { key: "r", label: "Refresh" },
          { key: "Alt+W", label: "Close" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
