import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { reportedScheduledRunStatus, type ScheduledTask } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { resolveDefaultNewThreadModelSelection } from "../../state/newThreadDefaults.ts";
import {
  deriveScheduledTaskStatusPresentation,
  formatScheduledTaskSchedule,
  parseScheduledTaskScheduleInput,
} from "../../state/scheduledTasksSurface.ts";
import { clampSelectionIndex } from "../../state/secondarySurfaces.ts";
import { runCheckedAtomCommand } from "../../state/threadExecution.ts";
import { formatRelativeTime, toneColor, truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { MarkdownView } from "../components/MarkdownView.tsx";
import { AutoScrollBox, KeyHintsBar, QuietAction, RailBlock, SurfaceHeader, TextInput, ToastStack } from "../components/Primitives.tsx";
import { computeTwoColumnLayout } from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";

export function ScheduledTasksSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
}) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;
  const splitLayout = createMemo(() => computeTwoColumnLayout(paneWidth(), dims().height));

  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [createOpen, setCreateOpen] = createSignal(false);
  const [createField, setCreateField] = createSignal<"title" | "schedule" | "prompt">("title");
  const [newTitle, setNewTitle] = createSignal("");
  const [newSchedule, setNewSchedule] = createSignal("60m");
  const [newPrompt, setNewPrompt] = createSignal("");
  const [createError, setCreateError] = createSignal<string | null>(null);

  useSurfaceKeyContext("scheduled-tasks", () => ({
    active: isFocused(),
    editableFocus: isFocused() && createOpen(),
  }));

  const envId = () => ui.primaryEnvId();

  const tasksRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.server.scheduledTasksLive({ environmentId: e, input: {} });
    },
    AsyncResult.initial(),
  );

  const tasks = createMemo<ReadonlyArray<ScheduledTask>>(() => {
    const r = tasksRes();
    return r._tag === "Success" ? r.value.tasks : [];
  });

  createEffect(() => {
    const count = tasks().length;
    setSelectedIdx((i) => clampSelectionIndex(i, count));
  });

  const selectedTask = () => tasks()[selectedIdx()] ?? null;

  const toggleEnabled = async (task: ScheduledTask) => {
    const e = envId();
    if (!e) return;
    const res = await runCheckedAtomCommand({
      execute: () =>
        runAtomCommand(ui.runtime.registry, ui.runtime.atoms.server.setScheduledTaskEnabled, {
          environmentId: e,
          input: { id: task.id, enabled: !task.enabled },
        }),
      errorPrefix: `Could not ${task.enabled ? "pause" : "enable"} task "${task.title}"`,
      pushToast: ui.appState.pushToast,
    });
    if (!res.ok) return;
    ui.appState.pushToast(
      `${task.enabled ? "Paused" : "Enabled"} task "${task.title}"`,
      "success",
    );
  };

  const runNow = async (task: ScheduledTask) => {
    const e = envId();
    if (!e) return;
    const res = await runCheckedAtomCommand({
      execute: () =>
        runAtomCommand(ui.runtime.registry, ui.runtime.atoms.server.runScheduledTaskNow, {
          environmentId: e,
          input: { id: task.id },
        }),
      errorPrefix: `Could not trigger "${task.title}"`,
      pushToast: ui.appState.pushToast,
    });
    if (!res.ok) return;
    ui.appState.pushToast(`Triggered "${task.title}"`, "success");
  };

  const deleteTask = (task: ScheduledTask) => {
    const e = envId();
    if (!e) return;
    ui.appState.setOverlay({
      kind: "confirm",
      title: "Delete Scheduled Task",
      message: `Permanently delete scheduled task "${task.title}"?`,
      confirmLabel: "Delete",
      onConfirm: () => {
        void (async () => {
          const res = await runCheckedAtomCommand({
            execute: () =>
              runAtomCommand(ui.runtime.registry, ui.runtime.atoms.server.deleteScheduledTask, {
                environmentId: e,
                input: { id: task.id },
              }),
            errorPrefix: `Could not delete task "${task.title}"`,
            pushToast: ui.appState.pushToast,
          });
          if (!res.ok) return;
          ui.appState.pushToast(`Deleted task "${task.title}"`, "info");
        })();
      },
    });
  };

  let createSubmitting = false;
  const submitCreate = async () => {
    if (createSubmitting) return;
    const e = envId();
    const project = ui.activeProject()?.project ?? ui.allProjects()[0]?.project;
    const cfg = ui.activeServerConfig();
    const title = newTitle().trim();
    const prompt = newPrompt().trim();
    const schedStr = newSchedule().trim();
    if (!e || !project || !title || !prompt) {
      setCreateError(null);
      ui.appState.pushToast("Provide title, prompt, and have an active project", "warning");
      return;
    }

    const defaultSelection = resolveDefaultNewThreadModelSelection(cfg, project);
    if (!defaultSelection) {
      setCreateError(null);
      ui.appState.pushToast("No enabled provider available for scheduled task", "warning");
      return;
    }

    const parsedSchedule = parseScheduledTaskScheduleInput(schedStr);
    if (!parsedSchedule.ok) {
      setCreateError(parsedSchedule.error);
      setCreateField("schedule");
      ui.appState.pushToast(parsedSchedule.error, "error");
      return;
    }

    setCreateError(null);
    createSubmitting = true;
    try {
      const res = await runAtomCommand(
        ui.runtime.registry,
        ui.runtime.atoms.server.upsertScheduledTask,
        {
          environmentId: e,
          input: {
            title,
            prompt,
            enabled: true,
            schedule: parsedSchedule.schedule,
            projectId: project.id,
            workspaceStrategy: { type: "root" },
            modelSelection: defaultSelection,
            runtimeMode: ui.appState.runtimeMode(),
            interactionMode: ui.appState.interactionMode(),
          },
        },
      );
      if (res._tag === "Failure") {
        if (!isAtomCommandInterrupted(res)) {
          const message = atomCommandFailureMessage(res);
          setCreateError(message);
          ui.appState.pushToast(`Could not create scheduled task "${title}": ${message}`, "error");
        }
        return;
      }
      setCreateOpen(false);
      setNewTitle("");
      setNewPrompt("");
      ui.appState.pushToast(`Created scheduled task "${title}"`, "success");
    } finally {
      createSubmitting = false;
    }
  };

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (createOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setCreateOpen(false);
        setCreateError(null);
      } else if (key.name === "tab") {
        key.preventDefault();
        setCreateField((f) => (f === "title" ? "schedule" : f === "schedule" ? "prompt" : "title"));
      } else if (key.name === "return" && createField() === "prompt") {
        key.preventDefault();
        void submitCreate();
      }
      return;
    }

    const list = tasks();
    if (key.name === "down" || key.name === "j") {
      if (list.length > 0) setSelectedIdx((i) => Math.min(list.length - 1, i + 1));
    } else if (key.name === "up" || key.name === "k") {
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (key.name === "n") {
      key.preventDefault();
      setCreateError(null);
      setCreateField("title");
      setCreateOpen(true);
    } else if ((key.name === "e" || key.name === "space") && selectedTask()) {
      key.preventDefault();
      void toggleEnabled(selectedTask()!);
    } else if ((key.name === "r" || key.name === "return") && selectedTask()) {
      key.preventDefault();
      void runNow(selectedTask()!);
    } else if (key.name === "d" && selectedTask()) {
      key.preventDefault();
      deleteTask(selectedTask()!);
    } else if (key.name === "t" && selectedTask()?.threadId && envId()) {
      key.preventDefault();
      ui.appState.selectThread(envId()!, selectedTask()!.threadId!);
      void ui.surfaceManager.openSurface("thread");
    }
  });

  const projectTitle = (projectId: string) =>
    ui.allProjects().find((p) => p.project.id === projectId)?.project.title ?? projectId;

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Scheduled Tasks"
        subtitle={`${tasks().length} task(s)`}
        active={isFocused()}
        right={
          <QuietAction
            keyHint="n"
            label="New Task"
            color={c().accent}
            onPress={() => {
              setCreateError(null);
              setCreateField("title");
              setCreateOpen(true);
            }}
          />
        }
      />

      {/* Inline Create Task Form */}
      <Show when={createOpen()}>
        <box
          flexDirection="column"
          flexShrink={0}
          padding={1}
          gap={1}
          backgroundColor={c().surfaceOverlay}
          border={["bottom"]}
          borderColor={c().accent}
        >
          <text fg={c().accent}>
            <strong>New Scheduled Task</strong> (Tab cycles fields · Enter on Prompt saves · Esc cancels)
          </text>
          <box flexDirection="row" gap={1}>
            <text fg={createField() === "title" ? c().accent : c().textMuted}>Title:   </text>
            <TextInput
              focused={createField() === "title"}
              value={newTitle()}
              onInput={(v) => {
                setNewTitle(v);
                if (createError()) setCreateError(null);
              }}
              placeholder="Daily dependency audit"
              width="100%"
              backgroundColor={c().surface}
            />
          </box>
          <box flexDirection="row" gap={1}>
            <text fg={createField() === "schedule" ? c().accent : c().textMuted}>Schedule:</text>
            <TextInput
              focused={createField() === "schedule"}
              value={newSchedule()}
              onInput={(v) => {
                setNewSchedule(v);
                if (createError()) setCreateError(null);
              }}
              placeholder="60m, 4h, or 09:00"
              width="100%"
              backgroundColor={c().surface}
            />
          </box>
          <Show when={createError()}>
            {(err) => (
              <text fg={c().error}>{`${ui.icons().error} ${err()}`}</text>
            )}
          </Show>
          <box flexDirection="row" gap={1}>
            <text fg={createField() === "prompt" ? c().accent : c().textMuted}>Prompt:  </text>
            <TextInput
              focused={createField() === "prompt"}
              value={newPrompt()}
              onInput={(v) => {
                setNewPrompt(v);
                if (createError()) setCreateError(null);
              }}
              placeholder="Check outdated packages and summarize…"
              width="100%"
              backgroundColor={c().surface}
            />
          </box>
        </box>
      </Show>

      <box flexDirection={splitLayout().mode === "stacked" ? "column" : "row"} flexGrow={1} width="100%">
        {/* Task List */}
        <box
          flexDirection="column"
          width={splitLayout().mode === "stacked" ? "100%" : splitLayout().listWidth}
          height={splitLayout().mode === "stacked" ? splitLayout().stackedListHeight : "100%"}
          flexShrink={0}
          border={splitLayout().mode === "stacked" ? ["bottom"] : ["right"]}
          borderColor={c().border}
          backgroundColor={c().sidebar}
        >
          <AutoScrollBox flexGrow={1} width="100%">
            <Show
              when={tasks().length > 0}
              fallback={
                <box padding={1}>
                  <text fg={c().textMuted}>
                    {tasksRes()._tag === "Initial"
                      ? "Loading scheduled tasks…"
                      : "No scheduled tasks configured. Press `n` to create one."}
                  </text>
                </box>
              }
            >
              <For each={tasks()}>
                {(task, idx) => {
                  const active = () => selectedIdx() === idx();
                  const statusPres = deriveScheduledTaskStatusPresentation(task);
                  const isBlocked = task.blockedByPolicy !== undefined;
                  const titleMax = () => Math.max(10, splitLayout().listWidth - statusPres.label.length - 8);
                  return (
                    <box
                      flexDirection="column"
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => setSelectedIdx(idx())}
                    >
                      <box flexDirection="row" justifyContent="space-between" gap={1} overflow="hidden">
                        <text fg={task.enabled && !isBlocked ? c().text : c().textMuted} flexShrink={1} wrapMode="none">
                          <strong>{`${isBlocked ? ui.icons().warning : task.enabled ? ui.icons().schedule : ui.icons().idle} ${truncateText(task.title, titleMax())}`}</strong>
                        </text>
                        <text fg={toneColor(ui.theme(), statusPres.tone)} flexShrink={0} wrapMode="none">
                          {`${ui.icons()[statusPres.icon]} ${statusPres.label}`}
                        </text>
                      </box>
                      <text fg={c().sidebarMutedForeground} wrapMode="none">
                        {truncateText(`${formatScheduledTaskSchedule(task.schedule)} · ${task.runCount} runs`, Math.max(14, splitLayout().listWidth - 2))}
                      </text>
                    </box>
                  );
                }}
              </For>
            </Show>
          </AutoScrollBox>
        </box>

        {/* Task Detail */}
        <AutoScrollBox flexGrow={1} height="100%">
          <Show
            when={selectedTask()}
            fallback={
              <box padding={2}>
                <text fg={c().textMuted}>Select a scheduled task to inspect or run it.</text>
              </box>
            }
          >
            {(task) => (
              <box flexDirection="column" padding={1} gap={1}>
                <box
                  flexDirection={splitLayout().detailWidth < 36 ? "column" : "row"}
                  justifyContent="space-between"
                  gap={splitLayout().detailWidth < 36 ? 0 : 1}
                  overflow="hidden"
                >
                  <text fg={c().text} flexShrink={1} wrapMode="none">
                    <strong>
                      {truncateText(
                        task().title,
                        splitLayout().detailWidth < 36
                          ? Math.max(12, splitLayout().detailWidth - 2)
                          : Math.max(12, splitLayout().detailWidth - 28),
                      )}
                    </strong>
                  </text>
                  <box flexDirection="row" gap={splitLayout().detailWidth < 50 ? 1 : 2} flexShrink={0}>
                    <QuietAction
                      keyHint="e"
                      label={task().enabled ? "Pause" : "Enable"}
                      color={c().accent}
                      onPress={() => void toggleEnabled(task())}
                    />
                    <QuietAction
                      keyHint="r"
                      label="Run"
                      color={ui.theme().semantic.success}
                      onPress={() => void runNow(task())}
                    />
                    <QuietAction
                      keyHint="d"
                      label="Delete"
                      color={c().error}
                      onPress={() => deleteTask(task())}
                    />
                  </box>
                </box>

                <text fg={c().textMuted}>
                  {`Schedule: ${formatScheduledTaskSchedule(task().schedule)} · Project: ${projectTitle(task().projectId)}`}
                </text>
                <text fg={c().textMuted}>
                  {`Model: ${task().modelSelection.instanceId}/${task().modelSelection.model} · Mode: ${task().runtimeMode} · Runs: ${task().runCount}`}
                </text>
                <text fg={c().textMuted}>
                  {`Next: ${task().blockedByPolicy !== undefined ? "blocked by policy" : task().nextRunAt ? formatRelativeTime(task().nextRunAt!) : "—"} · Last: ${task().lastRunAt ? formatRelativeTime(task().lastRunAt!) : "never"} (${reportedScheduledRunStatus(task())})`}
                </text>

                <Show when={task().blockedByPolicy !== undefined}>
                  <RailBlock railColor={c().warning} bg={c().warningSurface}>
                    <text fg={c().warning}>
                      {`${ui.icons().warning} Blocked by policy: ${task().blockedByPolicy}`}
                    </text>
                  </RailBlock>
                </Show>

                <Show when={task().threadId}>
                  <QuietAction
                    keyHint="t"
                    label={`Open Bound Thread ${task().threadId!.slice(0, 12)}`}
                    color={c().accent}
                    bold={true}
                    onPress={() => {
                      const e = envId();
                      if (e && task().threadId) {
                        ui.appState.selectThread(e, task().threadId!);
                        void ui.surfaceManager.openSurface("thread");
                      }
                    }}
                  />
                </Show>

                <Show when={task().lastRunError}>
                  <RailBlock railColor={c().error} bg={c().errorSurface}>
                    <text fg={c().error}>{`Last Error: ${task().lastRunError}`}</text>
                  </RailBlock>
                </Show>

                <RailBlock railColor={c().border}>
                  <text fg={c().textMuted}>
                    <strong>Prompt</strong>
                  </text>
                  <MarkdownView content={task().prompt} />
                </RailBlock>
              </box>
            )}
          </Show>
        </AutoScrollBox>
      </box>

      <KeyHintsBar
        hints={[
          { key: "j/k", label: "Select" },
          { key: "e", label: "Enable/Pause" },
          { key: "r", label: "Run Now" },
          { key: "n", label: "New Task" },
          { key: "d", label: "Delete" },
          { key: "t", label: "Thread" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
