import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  deriveWorkflowDefinitionsEmptyState,
  deriveWorkflowNodePresentation,
  deriveWorkflowRunFeed,
  resolveServerSettings,
  resolveWorkflowLinkedThread,
  type WorkflowsViewMode,
} from "../../state/secondarySurfaces.ts";
import { formatRelativeTime, toneColor, truncateText, useT3Ui } from "../context.tsx";
import { KeyHintsBar, QuietAction, RailBlock, SurfaceHeader, TabStrip, ToastStack } from "../components/Primitives.tsx";
import { computeTwoColumnLayout } from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";

export function WorkflowsSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
}) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;
  const splitLayout = createMemo(() => computeTwoColumnLayout(paneWidth(), dims().height));

  const [viewMode, setViewMode] = createSignal<WorkflowsViewMode>("all");
  const [selectedIdx, setSelectedIdx] = createSignal(0);

  const envId = () => ui.primaryEnvId();

  const workflowsRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.server.workflowsLive({ environmentId: e, input: {} });
    },
    AsyncResult.initial(),
  );

  const snapshot = createMemo(() => {
    const r = workflowsRes();
    return r._tag === "Success" ? r.value : null;
  });

  const workflowsEnabled = createMemo(
    () => resolveServerSettings(ui.activeServerConfig()?.settings ?? null).workflowsEnabled,
  );

  const definitionsEmptyState = createMemo(() =>
    deriveWorkflowDefinitionsEmptyState({
      loaded: snapshot() !== null,
      workflowCount: snapshot()?.workflows.length ?? 0,
      workflowsEnabled: workflowsEnabled(),
    }),
  );

  const nodes = createMemo(() => deriveWorkflowRunFeed(snapshot(), viewMode()));

  const selectedNode = () => nodes()[selectedIdx()] ?? null;

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;
    const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
    if (!noModifiers) return;
    const list = nodes();
    if (key.name === "down" || (!key.shift && key.name === "j")) {
      key.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => Math.min(list.length - 1, i + 1));
    } else if (key.name === "up" || (!key.shift && key.name === "k")) {
      key.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "1") {
      key.preventDefault();
      setViewMode("all");
      setSelectedIdx(0);
    } else if (key.name === "2") {
      key.preventDefault();
      setViewMode("needs-you");
      setSelectedIdx(0);
    } else if (key.name === "return") {
      const node = selectedNode();
      const target = node ? resolveWorkflowLinkedThread(node, envId()) : null;
      if (target) {
        key.preventDefault();
        ui.appState.selectThread(target.environmentId, target.threadId);
        void ui.surfaceManager.openSurface("thread");
      }
    }
  });

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title={`${ui.icons().workflow} Workflows`}
        subtitle={
          paneWidth() >= 58
            ? `${nodes().length} run(s) · ${snapshot()?.questions.length ?? 0} awaiting input`
            : `${nodes().length} run(s)`
        }
        active={isFocused()}
        right={
          <TabStrip
            compact={paneWidth() < 56}
            items={[
              { id: "all" as const, label: "All", keyHint: "1" },
              { id: "needs-you" as const, label: paneWidth() < 52 ? "Queue" : "Needs You", keyHint: "2" },
            ]}
            active={viewMode()}
            onSelect={(id) => {
              setViewMode(id);
              setSelectedIdx(0);
            }}
          />
        }
      />

      <box flexDirection={splitLayout().mode === "stacked" ? "column" : "row"} flexGrow={1} width="100%">
        {/* Left Run Feed */}
        <box
          flexDirection="column"
          width={splitLayout().mode === "stacked" ? "100%" : splitLayout().listWidth}
          height={splitLayout().mode === "stacked" ? splitLayout().stackedListHeight : "100%"}
          flexShrink={0}
          border={splitLayout().mode === "stacked" ? ["bottom"] : ["right"]}
          borderColor={c().border}
          backgroundColor={c().sidebar}
        >
          <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }}>
            <Show
              when={nodes().length > 0}
              fallback={
                <box padding={1}>
                  <text fg={c().textMuted}>
                    {snapshot() ? "No workflow runs in this view." : "Loading workflows…"}
                  </text>
                </box>
              }
            >
              <For each={nodes()}>
                {(node, idx) => {
                  const active = () => selectedIdx() === idx();
                  const pres = () => deriveWorkflowNodePresentation(node);
                  const titleMax = () => Math.max(10, splitLayout().listWidth - 12);
                  return (
                    <box
                      flexDirection="column"
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => setSelectedIdx(idx())}
                    >
                      <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                        <text fg={toneColor(ui.theme(), pres().tone)} flexShrink={1} wrapMode="none">
                          <strong>
                            {`${ui.icons()[pres().icon]} ${truncateText(node.run.title || node.run.workflow, titleMax())}`}
                          </strong>
                        </text>
                        <text fg={c().textMuted} flexShrink={0} wrapMode="none">{formatRelativeTime(node.run.updatedAt)}</text>
                      </box>
                      <text fg={c().sidebarMutedForeground} wrapMode="none">
                        {truncateText(`${pres().word} · ${node.run.workflow}@v${node.run.version}`, Math.max(14, splitLayout().listWidth - 2))}
                      </text>
                    </box>
                  );
                }}
              </For>
            </Show>
          </scrollbox>
        </box>

        {/* Right Run Detail */}
        <scrollbox flexGrow={1} height="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
          <Show
            when={selectedNode()}
            fallback={
              <box padding={2} flexDirection="column" gap={1}>
                <text fg={c().text}>
                  <strong>Registered Workflow Definitions</strong>
                </text>
                <Show
                  when={(snapshot()?.workflows.length ?? 0) > 0}
                  fallback={
                    <Show when={definitionsEmptyState()}>
                      {(empty) => (
                        <RailBlock
                          railColor={empty().tone === "warning" ? c().warning : c().border}
                        >
                          <text fg={toneColor(ui.theme(), empty().tone)}>{empty().message}</text>
                          <Show when={empty().hint}>
                            {(hint) => <text fg={c().textMuted}>{hint()}</text>}
                          </Show>
                        </RailBlock>
                      )}
                    </Show>
                  }
                >
                  <For each={snapshot()?.workflows ?? []}>
                    {(wf) => (
                      <text fg={c().textMuted}>
                        {`• ${wf.name} v${wf.version}${wf.triggers.length > 0 ? ` (${wf.triggers.join(", ")})` : ""}`}
                      </text>
                    )}
                  </For>
                </Show>
              </box>
            }
          >
            {(node) => {
              const run = () => node().run;
              const pres = () => deriveWorkflowNodePresentation(node());
              const linkedTarget = () => resolveWorkflowLinkedThread(node(), envId());
              const resultText = () =>
                run().result === null
                  ? null
                  : typeof run().result === "string"
                    ? (run().result as string)
                    : JSON.stringify(run().result, null, 2);
              return (
                <box flexDirection="column" padding={1} gap={1}>
                  <box flexDirection="row" justifyContent="space-between">
                    <text fg={c().text}>
                      <strong>{run().title || run().workflow}</strong>
                    </text>
                    <text fg={toneColor(ui.theme(), pres().tone)}>
                      {`${ui.icons()[pres().icon]} ${pres().word.toUpperCase()}`}
                    </text>
                  </box>
                  <text fg={c().textMuted}>
                    {`${run().workflow}@v${run().version} · run ${run().runId.slice(0, 12)}`}
                  </text>
                  <Show when={run().progress}>
                    {(prog) => (
                      <text fg={c().textMuted}>
                        {`Progress: ${prog().done} done, ${prog().failed} failed${prog().step ? ` · current: ${prog().step!.name} (${prog().step!.status})` : ""}`}
                      </text>
                    )}
                  </Show>
                  <Show when={linkedTarget()}>
                    {(target) => (
                      <QuietAction
                        keyHint="Enter"
                        label="Open Linked Thread"
                        color={c().accent}
                        bold={true}
                        onPress={() => {
                          ui.appState.selectThread(target().environmentId, target().threadId);
                          void ui.surfaceManager.openSurface("thread");
                        }}
                      />
                    )}
                  </Show>
                  <Show when={run().detail}>
                    <markdown content={run().detail!} syntaxStyle={ui.syntaxStyle()} conceal={false} />
                  </Show>
                  <Show when={resultText()}>
                    {(res) => (
                      <RailBlock railColor={c().border}>
                        <text fg={c().textMuted}>
                          <strong>Result</strong>
                        </text>
                        <text fg={c().text}>{res()}</text>
                      </RailBlock>
                    )}
                  </Show>
                </box>
              );
            }}
          </Show>
        </scrollbox>
      </box>

      <KeyHintsBar
        hints={[
          { key: "j/k", label: "Select Run" },
          { key: "1/2", label: "All / Queue" },
          { key: "Enter", label: "Open Thread" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
