import { useKeyboard } from "@opentui/solid";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { formatRelativeTime, truncateText, useGlobalShortcuts, useT3Ui } from "../context.tsx";
import { KeyHintsBar, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";

export function WorkflowsSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [viewMode, setViewMode] = createSignal<"all" | "queue">("all");
  const [selectedIdx, setSelectedIdx] = createSignal(0);

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: () => false });
  }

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

  const runs = createMemo(() => {
    const snap = snapshot();
    if (!snap) return [];
    const list = snap.runs;
    if (viewMode() === "queue") {
      const qRunIds = new Set(snap.questions.map((q) => q.runId));
      return list.filter(
        (r) => qRunIds.has(r.runId) || r.status === "paused" || r.status === "waiting",
      );
    }
    return list;
  });

  const selectedRun = () => runs()[selectedIdx()] ?? null;

  const linkedThreadIdForRun = (runId: string): string | null => {
    const q = snapshot()?.questions.find((item) => item.runId === runId);
    if (q?.thread?.threadId) return q.thread.threadId;
    const run = runs().find((r) => r.runId === runId);
    if (run?.subject?.kind === "thread" && run.subject.key) return run.subject.key;
    return null;
  };

  useKeyboard((key) => {
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;
    const list = runs();
    if (key.name === "down" || key.name === "j") {
      if (list.length > 0) setSelectedIdx((i) => Math.min(list.length - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "1") {
      setViewMode("all");
      setSelectedIdx(0);
    } else if (key.name === "2") {
      setViewMode("queue");
      setSelectedIdx(0);
    } else if (key.name === "return") {
      const run = selectedRun();
      const e = envId();
      const tid = run ? linkedThreadIdForRun(run.runId) : null;
      if (tid && e) {
        ui.appState.selectThread(e, tid as import("@t3tools/contracts").ThreadId);
        void ui.surfaceManager.openSurface("thread");
      }
    }
  });

  const statusColor = (status: string) => {
    if (status === "completed") return ui.theme().semantic.success;
    if (status === "failed" || status === "cancelled" || status === "stopped") return c().error;
    if (status === "running") return ui.theme().semantic.info;
    return c().warning;
  };

  const statusIcon = (status: string) => {
    const ic = ui.icons();
    if (status === "completed") return ic.done;
    if (status === "failed" || status === "cancelled" || status === "stopped") return ic.error;
    if (status === "running") return ic.running;
    if (status === "skipped") return ic.idle;
    return ic.warning;
  };

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title={`${ui.icons().workflow} Workflows`}
        subtitle={`${runs().length} run(s) · ${snapshot()?.questions.length ?? 0} awaiting input`}
        active={isFocused()}
        right={
          <box flexDirection="row" gap={1}>
            <text
              fg={viewMode() === "all" ? c().accent : c().textMuted}
              onMouseDown={() => setViewMode("all")}
            >
              [1:All]
            </text>
            <text
              fg={viewMode() === "queue" ? c().accent : c().textMuted}
              onMouseDown={() => setViewMode("queue")}
            >
              [2:Needs You]
            </text>
          </box>
        }
      />

      <box flexDirection="row" flexGrow={1} width="100%">
        {/* Left Run Feed */}
        <box
          flexDirection="column"
          width={38}
          height="100%"
          border={["right"]}
          borderColor={c().border}
          backgroundColor={c().sidebar}
        >
          <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }}>
            <Show
              when={runs().length > 0}
              fallback={
                <box padding={1}>
                  <text fg={c().textMuted}>
                    {snapshot() ? "No workflow runs in this view." : "Loading workflows…"}
                  </text>
                </box>
              }
            >
              <For each={runs()}>
                {(run, idx) => {
                  const active = () => selectedIdx() === idx();
                  return (
                    <box
                      flexDirection="column"
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => setSelectedIdx(idx())}
                    >
                      <box flexDirection="row" justifyContent="space-between">
                        <text fg={statusColor(run.status)}>
                          <strong>
                            {`${statusIcon(run.status)} ${truncateText(run.title || run.workflow, 24)}`}
                          </strong>
                        </text>
                        <text fg={c().textMuted}>{formatRelativeTime(run.updatedAt)}</text>
                      </box>
                      <text fg={c().sidebarMutedForeground}>
                        {`${run.status} · ${run.workflow}@v${run.version}`}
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
            when={selectedRun()}
            fallback={
              <box padding={2} flexDirection="column" gap={1}>
                <text fg={c().text}>
                  <strong>Registered Workflow Definitions</strong>
                </text>
                <For each={snapshot()?.workflows ?? []}>
                  {(wf) => (
                    <text fg={c().textMuted}>
                      {`• ${wf.name} v${wf.version}${wf.triggers.length > 0 ? ` (${wf.triggers.join(", ")})` : ""}`}
                    </text>
                  )}
                </For>
              </box>
            }
          >
            {(run) => {
              const linkedTid = () => linkedThreadIdForRun(run().runId);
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
                    <text fg={statusColor(run().status)}>{run().status.toUpperCase()}</text>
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
                  <Show when={linkedTid()}>
                    {(tid) => (
                      <text
                        fg={c().accent}
                        onMouseDown={() => {
                          const e = envId();
                          if (e) {
                            ui.appState.selectThread(e, tid() as import("@t3tools/contracts").ThreadId);
                            void ui.surfaceManager.openSurface("thread");
                          }
                        }}
                      >
                        <strong>[Enter: Open Linked Thread]</strong>
                      </text>
                    )}
                  </Show>
                  <Show when={run().detail}>
                    <markdown content={run().detail!} syntaxStyle={ui.syntaxStyle()} conceal={false} />
                  </Show>
                  <Show when={resultText()}>
                    {(res) => (
                      <box flexDirection="column" border={true} borderStyle="rounded" borderColor={c().border} padding={1}>
                        <text fg={c().textMuted}>
                          <strong>Result</strong>
                        </text>
                        <text fg={c().text}>{res()}</text>
                      </box>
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
