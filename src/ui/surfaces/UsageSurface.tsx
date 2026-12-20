import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, type UsageModelFilter } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import type { UsageWindow } from "../../state/appState.ts";
import {
  buildUsageSummaryInput,
  deriveUsageLimitRows,
  deriveUsageSummaryView,
  formatModelCost,
  formatUsageTokens,
  formatUsageUsd,
  sampleSparklineSeries,
  type LimitUsageTone,
} from "../../state/usageSurface.ts";
import { formatRelativeTime, truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { KeyHintsBar, RailBlock, SurfaceHeader, TabStrip, ToastStack } from "../components/Primitives.tsx";
import { renderFractionalBar, renderSparkline } from "../visuals.ts";

const WINDOWS: ReadonlyArray<UsageWindow> = ["24h", "7d", "30d", "90d"];
const FALLBACK_ENV_ID = EnvironmentId.make("local");

export function UsageSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const tab = () => ui.appState.usageTab();
  const setTab = ui.appState.setUsageTab;
  const win = () => ui.appState.usageWindow();
  const setWin = ui.appState.setUsageWindow;
  const [refreshTick, setRefreshTick] = createSignal(0);

  useSurfaceKeyContext("usage", () => ({
    active: isFocused(),
    usagePageOpen: isFocused(),
  }));

  const envId = () => ui.primaryEnvId();

  const modelFilter = useDynamicAtom<UsageModelFilter | undefined>(
    ui.runtime.registry,
    () => {
      const e = envId();
      return e ? ui.runtime.atoms.server.usageModelFilterAtom(e) : null;
    },
    undefined,
  );

  const usageInput = createMemo(() => {
    void refreshTick();
    return buildUsageSummaryInput(win(), modelFilter());
  });

  const summaryRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.server.usageSummary({
        environmentId: e,
        input: usageInput(),
      });
    },
    AsyncResult.initial(),
  );

  const summary = createMemo(() => {
    const r = summaryRes();
    return r._tag === "Success" ? r.value : null;
  });

  const usageView = createMemo(() =>
    deriveUsageSummaryView({
      environmentId: envId() ?? FALLBACK_ENV_ID,
      summary: summary(),
      resolution: usageInput().resolution ?? "day",
      timeZone: usageInput().timeZone,
      metric: tab() === "tokens" ? "tokens" : "cost",
    }),
  );

  const totals = () => usageView().totals;
  const byProvider = () => usageView().providers;
  const byModel = () => usageView().models;
  const activityRows = () => usageView().activityTableRows;

  const limitRows = createMemo(() => {
    void refreshTick();
    const e = envId();
    if (!e) return [];
    return deriveUsageLimitRows({
      environmentId: e,
      serverConfig: ui.activeServerConfig(),
    });
  });

  const refreshUsage = () => {
    const e = envId();
    if (!e) return;
    setRefreshTick((t) => t + 1);
    ui.runtime.registry.refresh(
      ui.runtime.atoms.server.usageSummary({
        environmentId: e,
        input: usageInput(),
      }),
    );
    void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.server.refreshProviders, {
      environmentId: e,
      input: { limitsOnly: true, fresh: true },
    });
    ui.appState.pushToast("Refreshing usage & quota limits…", "info");
  };

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;
    if (key.name === "r") {
      refreshUsage();
    }
  });

  const maxProviderVal = createMemo(() => {
    const list = byProvider();
    return Math.max(0.0001, ...list.map((p) => (tab() === "tokens" ? p.tokens : p.costUsd)));
  });

  const maxActivityVal = createMemo(() => {
    const list = activityRows();
    return Math.max(0.0001, ...list.map((d) => (tab() === "tokens" ? d.tokens : d.costUsd)));
  });

  // Full-window chronological sparkline series (oldest -> newest) inspired by `btop` / `bottom`
  const kpiSparkline = createMemo(() =>
    renderSparkline(sampleSparklineSeries(usageView().sparklineValues, 16)),
  );

  const activitySparkline = createMemo(() =>
    renderSparkline(
      sampleSparklineSeries(usageView().sparklineValues, Math.max(24, dims().width - 28)),
    ),
  );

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

  const limitToneColor = (tone: LimitUsageTone) =>
    tone === "error"
      ? c().error
      : tone === "warning"
        ? c().warning
        : ui.theme().semantic.success;

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title={`${ui.icons().usage} Usage`}
        subtitle={`${usageInput().sinceDay.slice(5)}→${usageInput().untilDay.slice(5)}`}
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
                  <strong>{formatUsageUsd(totals().costUsd)}</strong>
                </text>
                <text fg={ui.theme().semantic.success}>
                  {`Cache saved ${formatUsageUsd(totals().cacheSavingsUsd)}`}
                </text>
              </RailBlock>
            </box>

            <box flexGrow={1}>
              <RailBlock railColor={ui.theme().semantic.info} bg={c().surfaceRaised}>
                <text fg={c().textMuted}>Total Tokens</text>
                <text fg={c().text}>
                  <strong>{formatUsageTokens(totals().totalTokens)}</strong>
                </text>
                <text fg={c().textMuted}>
                  {`${formatUsageTokens(totals().output)} out · ${formatUsageTokens(totals().reasoning)} reason`}
                </text>
              </RailBlock>
            </box>

            <box flexGrow={1}>
              <RailBlock railColor={c().border} bg={c().surfaceRaised}>
                <box flexDirection="row" justifyContent="space-between" width="100%" overflow="hidden">
                  <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                    Activity
                  </text>
                  <Show when={kpiSparkline() && dims().width >= 96}>
                    <text fg={ui.theme().semantic.info} flexShrink={1} wrapMode="none">
                      {kpiSparkline()}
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
                            {`${seg.label} ${formatUsageTokens(seg.count)} (${seg.pct}%)`}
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
                              ? `${formatUsageTokens(row.tokens)} (${row.records} turns)`
                              : `${formatUsageUsd(row.costUsd)} (${formatUsageTokens(row.tokens)})`}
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
                  <Show when={activitySparkline()}>
                    <text fg={ui.theme().semantic.info} wrapMode="none">
                      {activitySparkline()}
                    </text>
                  </Show>
                </box>
                <For each={activityRows()}>
                  {(d) => {
                    const val = () => (tab() === "tokens" ? d.tokens : d.costUsd);
                    return (
                      <box flexDirection="row" justifyContent="space-between" width="100%">
                        <box flexDirection="row" gap={1}>
                          <text fg={c().textMuted}>{d.label.padEnd(12)}</text>
                          <text fg={ui.theme().semantic.info}>{renderFractionalBar(val() / maxActivityVal(), 26)}</text>
                        </box>
                        <text fg={c().text}>
                          {tab() === "tokens" ? formatUsageTokens(d.tokens) : formatUsageUsd(d.costUsd)}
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
                        {`${formatModelCost(m).padStart(8)}  ${formatUsageTokens(m.tokens).padStart(8)}  ${String(m.records).padStart(4)}t`}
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
                        <text fg={limitToneColor(row.tone)}>
                          {`${ui.icons()[row.icon]} ${Math.round(row.usedPercent)}% used${row.resetsAt ? ` · resets ${formatRelativeTime(row.resetsAt)}` : ""}`}
                        </text>
                      </box>
                      <box flexDirection="row" justifyContent="space-between" width="100%">
                        <text fg={limitToneColor(row.tone)}>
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
          { key: "d/w/m/q", label: "24h/7d/30d/90d" },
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
