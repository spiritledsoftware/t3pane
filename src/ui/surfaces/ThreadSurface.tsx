import type { TextareaRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ProviderApprovalDecision,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  formatDuration,
  formatRelativeTime,
  resolveThreadStatusBadge,
  toneColor,
  truncateText,
  useGlobalShortcuts,
  useT3Ui,
} from "../context.tsx";
import { KeyHintsBar, ToastStack } from "../components/Primitives.tsx";
import type { TuiIcons } from "../theme/icons.ts";

type ProjectedVisibleItem = OrchestrationV2ThreadProjection["visibleTurnItems"][number];

type TimelineBlock =
  | { readonly kind: "item"; readonly key: string; readonly entry: ProjectedVisibleItem }
  | {
      readonly kind: "work-group";
      readonly key: string;
      readonly items: ReadonlyArray<ProjectedVisibleItem>;
    };

const WORK_ITEM_TYPES = new Set<OrchestrationV2TurnItem["type"]>([
  "reasoning",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "todo_list",
]);

function groupTimelineItems(items: ReadonlyArray<ProjectedVisibleItem>): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let workBuf: ProjectedVisibleItem[] = [];

  const flushWork = () => {
    if (workBuf.length === 0) return;
    blocks.push({
      kind: "work-group",
      key: `wg:${workBuf[0]!.item.id}`,
      items: workBuf,
    });
    workBuf = [];
  };

  for (const entry of items) {
    if (WORK_ITEM_TYPES.has(entry.item.type)) {
      workBuf.push(entry);
    } else {
      flushWork();
      blocks.push({ kind: "item", key: entry.item.id, entry });
    }
  }
  flushWork();
  return blocks;
}

function summarizeWorkItem(
  item: OrchestrationV2TurnItem,
  icons: TuiIcons,
): { icon: string; title: string; detail?: string } {
  switch (item.type) {
    case "reasoning":
      return {
        icon: icons.toolReasoning,
        title: "Thinking",
        detail: item.text ? truncateText(item.text.replace(/\s+/g, " ").trim(), 120) : undefined,
      };
    case "command_execution":
      return {
        icon:
          item.status === "failed"
            ? icons.error
            : item.status === "completed"
              ? icons.done
              : icons.toolCommand,
        title: `${icons.toolCommand} ${truncateText(item.input || item.description || "command", 90)}`,
        detail: item.output ? truncateText(item.output.trim(), 160) : undefined,
      };
    case "file_change":
      return {
        icon: icons.toolFileEdit,
        title: `Edited ${item.fileName}${item.additions || item.deletions ? ` (+${item.additions ?? 0} -${item.deletions ?? 0})` : ""}`,
        detail:
          (item.changes ?? [])
            .slice(0, 4)
            .map((ch) => ch.path)
            .join(", ") || undefined,
      };
    case "file_search":
      return {
        icon: icons.toolSearch,
        title: `Search: ${truncateText(item.pattern ?? "", 80)}`,
      };
    case "web_search":
      return {
        icon: icons.toolWeb,
        title: `Web: ${truncateText((item.patterns ?? []).join(", "), 80)}`,
      };
    case "dynamic_tool":
      return {
        icon: item.status === "failed" ? icons.error : icons.toolMcp,
        title: item.toolName ?? "tool",
        detail:
          item.input !== undefined
            ? truncateText(
                typeof item.input === "string" ? item.input : JSON.stringify(item.input),
                100,
              )
            : undefined,
      };
    case "todo_list":
      return {
        icon: icons.toolTodo,
        title: `Checklist (${item.steps?.length ?? 0} steps)`,
      };
    default:
      return { icon: icons.idle, title: item.type };
  }
}

function StreamingAssistantMarkdown(props: {
  readonly threadRef: ScopedThreadRef;
  readonly itemId: string;
  readonly fallbackText: string;
  readonly findQuery: string | null;
}) {
  const ui = useT3Ui();
  const liveText = useDynamicAtom<string | null>(
    ui.runtime.registry,
    () => ui.runtime.atoms.threadDetails.assistantMessageTextAtom(props.threadRef, props.itemId),
    null,
  );
  const content = () => liveText() ?? props.fallbackText;

  return (
    <box flexDirection="column" width="100%">
      <markdown
        content={content()}
        syntaxStyle={ui.syntaxStyle()}
        conceal={false}
        streaming={true}
      />
    </box>
  );
}

function StreamingReasoningTrace(props: {
  readonly threadRef: ScopedThreadRef;
  readonly itemId: string;
  readonly fallbackText: string;
}) {
  const ui = useT3Ui();
  const liveText = useDynamicAtom<string | null>(
    ui.runtime.registry,
    () => ui.runtime.atoms.threadDetails.reasoningTextAtom(props.threadRef, props.itemId),
    null,
  );
  const text = () => (liveText() ?? props.fallbackText).trim();
  return (
    <Show when={text().length > 0}>
      <text fg={ui.theme().colors.textMuted}>{truncateText(text(), 500)}</text>
    </Show>
  );
}

const SLASH_SUGGESTIONS = [
  { cmd: "/model", desc: "Switch model & provider" },
  { cmd: "/clear", desc: "Start a fresh draft thread" },
  { cmd: "/diff", desc: "Open Diffs pane" },
  { cmd: "/files", desc: "Open Files explorer" },
  { cmd: "/pr", desc: "Open Pull Requests" },
  { cmd: "/issues", desc: "Open Issues" },
  { cmd: "/usage", desc: "Open Usage & Quotas" },
  { cmd: "/workflows", desc: "Open Workflows" },
  { cmd: "/settings", desc: "Open Settings" },
  { cmd: "/detach", desc: "Detach session (keep daemon warm)" },
  { cmd: "/quit", desc: "Quit t3tui session" },
] as const;

export function ThreadSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
  readonly boundThread?: ScopedThreadRef;
}) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  // Bind to explicit split-pane thread params if provided, else track active workspace selection
  const threadRef = createMemo<ScopedThreadRef | null>(() => {
    if (props.boundThread) return props.boundThread;
    if (ui.surface.params?.environmentId && ui.surface.params?.threadId) {
      return {
        environmentId: EnvironmentId.make(ui.surface.params.environmentId),
        threadId: ThreadId.make(ui.surface.params.threadId),
      };
    }
    return ui.appState.activeThread();
  });

  const scopedShell = createMemo(() => {
    const ref = threadRef();
    if (!ref) return null;
    return (
      ui
        .allThreads()
        .find((t) => t.environmentId === ref.environmentId && t.thread.id === ref.threadId) ?? null
    );
  });

  // Subscribe to thread detail projection & fine-grained streaming atoms
  const threadDetail = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref ? ui.runtime.atoms.threadDetails.threadAtom(ref) : null;
    },
    null,
  );

  const visibleItems = useDynamicAtom<OrchestrationV2ThreadProjection["visibleTurnItems"]>(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref ? ui.runtime.atoms.threadDetails.isolatedTimelineVisibleTurnItemsAtom(ref) : null;
    },
    [],
  );

  const pendingRequests = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref ? ui.runtime.atoms.threadDetails.pendingRequestsAtom(ref) : null;
    },
    null,
  );

  const queueWorkflow = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref ? ui.runtime.atoms.threadDetails.queueWorkflowAtom(ref) : null;
    },
    null,
  );

  const checkpoints = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref ? ui.runtime.atoms.threadDetails.checkpointSummariesAtom(ref) : null;
    },
    [],
  );

  const [composerFocused, setComposerFocused] = createSignal(true);
  const [composerText, setComposerText] = createSignal("");
  const [expandedWorkGroups, setExpandedWorkGroups] = createSignal<ReadonlySet<string>>(new Set());
  const [expandedPlans, setExpandedPlans] = createSignal<ReadonlySet<string>>(new Set());
  const [userInputStep, setUserInputStep] = createSignal(0);
  const [userInputAnswers, setUserInputAnswers] = createSignal<Record<string, string | string[]>>({});
  const [triggerIndex, setTriggerIndex] = createSignal(0);
  const [secretInputText, setSecretInputText] = createSignal("");
  const [revealSecret, setRevealSecret] = createSignal(false);
  let textareaRef: TextareaRenderable | undefined;

  // Sync composer draft per thread key
  const draftKey = createMemo(
    () => threadRef()?.threadId ?? ui.appState.activeDraft()?.draftId ?? "global",
  );
  createEffect(() => {
    const key = draftKey();
    const saved = ui.appState.getDraftText(key);
    setComposerText(saved);
    if (textareaRef && textareaRef.plainText !== saved) {
      textareaRef.setText(saved);
    }
  });

  // Sync runtimeMode/interactionMode from selected thread
  createEffect(() => {
    const sh = scopedShell();
    if (sh) {
      ui.appState.setRuntimeMode(sh.thread.runtimeMode);
      ui.appState.setInteractionMode(sh.thread.interactionMode);
    }
  });

  if (props.standalone) {
    useGlobalShortcuts({
      inEditor: () =>
        composerFocused() ||
        ui.appState.threadFindQuery() !== null ||
        ui.appState.overlay().kind !== "none",
    });
  }

  const timelineBlocks = createMemo(() => {
    const items = visibleItems();
    const q = ui.appState.threadFindQuery()?.trim().toLowerCase();
    const filtered = q
      ? items.filter(({ item }) => {
          if (item.type === "assistant_message" || item.type === "reasoning" || item.type === "user_message") {
            return (item.text ?? "").toLowerCase().includes(q);
          }
          if (item.type === "proposed_plan") {
            return (item.markdown ?? "").toLowerCase().includes(q);
          }
          if (item.type === "command_execution") {
            return (item.input ?? "").toLowerCase().includes(q);
          }
          return false;
        })
      : items;
    return groupTimelineItems(filtered);
  });

  // Inline `@` / `/` trigger completions
  const activeTrigger = createMemo<{ kind: "/" | "@"; query: string; items: Array<{ label: string; insert: string; desc?: string }> } | null>(() => {
    const text = composerText();
    if (text.startsWith("/") && !text.includes("\n") && !text.includes(" ")) {
      const q = text.toLowerCase();
      const matched = SLASH_SUGGESTIONS.filter((s) => s.cmd.startsWith(q));
      if (matched.length > 0) {
        return {
          kind: "/",
          query: q,
          items: matched.map((m) => ({ label: m.cmd, insert: m.cmd, desc: m.desc })),
        };
      }
    }
    const atMatch = text.match(/(?:^|\s)@([^\s]*)$/);
    if (atMatch) {
      const q = (atMatch[1] ?? "").toLowerCase();
      const candidates: Array<{ label: string; insert: string; desc?: string }> = [];
      for (const t of ui.allThreads().slice(0, 12)) {
        if (!q || t.thread.title.toLowerCase().includes(q)) {
          candidates.push({
            label: `@${truncateText(t.thread.title, 36)}`,
            insert: `@thread:${t.thread.id}`,
            desc: t.project?.title ?? "thread",
          });
        }
      }
      for (const p of ui.allProjects().slice(0, 8)) {
        if (!q || p.project.title.toLowerCase().includes(q)) {
          candidates.push({
            label: `@${p.project.title}`,
            insert: `@project:${p.project.workspaceRoot}`,
            desc: "project",
          });
        }
      }
      if (candidates.length > 0) {
        return { kind: "@", query: q, items: candidates.slice(0, 8) };
      }
    }
    return null;
  });

  const handleSubmitPrompt = async (opts?: { steer?: boolean; queue?: boolean }) => {
    const text = textareaRef ? textareaRef.plainText : composerText();
    if (!text.trim()) return;
    const key = draftKey();
    const ok = await ui.sendPrompt({ text, steer: opts?.steer, queue: opts?.queue });
    if (ok) {
      setComposerText("");
      ui.appState.setDraftText(key, "");
      if (textareaRef) textareaRef.clear();
    }
  };

  const handleApproval = async (
    approval: ThreadPendingApproval,
    decision: ProviderApprovalDecision,
  ) => {
    const ref = threadRef();
    if (!ref) return;
    await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.respondToApproval, {
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        requestId: approval.requestId,
        decision,
      },
    });
    ui.appState.pushToast(`Approval: ${decision}`, decision === "decline" || decision === "cancel" ? "warning" : "success");
  };

  const handleSubmitUserInput = async () => {
    const ref = threadRef();
    const req = pendingRequests()?.userInputs[0];
    if (!ref || !req) return;
    await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.respondToUserInput, {
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        requestId: req.requestId,
        answers: userInputAnswers(),
      },
    });
    setUserInputAnswers({});
    setUserInputStep(0);
    ui.appState.pushToast("Response submitted", "success");
  };

  const handleDismissUserInput = async () => {
    const ref = threadRef();
    const req = pendingRequests()?.userInputs[0];
    if (!ref || !req) return;
    await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.dismissUserInput, {
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        requestId: req.requestId,
      },
    });
    setUserInputAnswers({});
    setUserInputStep(0);
    ui.appState.pushToast("Question dismissed", "info");
  };

  const isRunning = () => {
    const sh = scopedShell();
    return Boolean(sh?.thread.activeRunId || sh?.thread.status === "running");
  };

  const activeModelLabel = createMemo(() => {
    const picked = ui.appState.selectedModel();
    if (picked) return picked;
    const sh = scopedShell();
    if (sh?.thread.modelSelection?.model) return sh.thread.modelSelection.model;
    const cfg = ui.activeServerConfig();
    return cfg?.providers.find((p) => p.enabled)?.models[0]?.slug ?? "default model";
  });

  const activeEffortLabel = createMemo(() => {
    const picked = ui.appState.selectedEffort();
    if (picked) return picked;
    const opts = scopedShell()?.thread.modelSelection?.options;
    const eff = opts?.find((o) => o.id === "effort");
    if (eff && typeof eff.value === "string") return eff.value;
    return "default";
  });

  useKeyboard((key) => {
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    // Handle active Find-in-Thread bar
    if (ui.appState.threadFindQuery() !== null && key.name === "escape") {
      key.preventDefault();
      ui.appState.setThreadFindQuery(null);
      return;
    }

    // Handle pending approvals with single-key shortcuts when composer is empty or unfocused
    const firstApproval = pendingRequests()?.approvals[0];
    if (firstApproval && (!composerFocused() || composerText().trim().length === 0)) {
      if (key.name === "y" && !key.ctrl && !key.option) {
        key.preventDefault();
        void handleApproval(firstApproval, "accept");
        return;
      }
      if (key.name === "a" && !key.ctrl && !key.option) {
        key.preventDefault();
        void handleApproval(firstApproval, "acceptForSession");
        return;
      }
      if (key.name === "n" && !key.ctrl && !key.option) {
        key.preventDefault();
        void handleApproval(firstApproval, "decline");
        return;
      }
      if (key.name === "c" && !key.ctrl && !key.option) {
        key.preventDefault();
        void handleApproval(firstApproval, "cancel");
        return;
      }
    }

    // Handle pending user input (`ask_question`) 1..9 quick option selection
    const firstUserInput = pendingRequests()?.userInputs[0];
    if (firstUserInput && (!composerFocused() || (key.option && /^[1-9]$/.test(key.name)))) {
      const q = firstUserInput.questions[userInputStep()];
      if (q && /^[1-9]$/.test(key.name)) {
        const opt = q.options[Number(key.name) - 1];
        if (opt) {
          key.preventDefault();
          setUserInputAnswers((prev) => {
            if (q.multiSelect) {
              const cur = Array.isArray(prev[q.id]) ? (prev[q.id] as string[]) : [];
              const next = cur.includes(opt.label)
                ? cur.filter((x) => x !== opt.label)
                : [...cur, opt.label];
              return { ...prev, [q.id]: next };
            }
            return { ...prev, [q.id]: opt.label };
          });
          if (!q.multiSelect && userInputStep() + 1 < firstUserInput.questions.length) {
            setUserInputStep((s) => s + 1);
          }
          return;
        }
      }
    }

    // Inline @ / / trigger completion navigation
    const trig = activeTrigger();
    if (trig && composerFocused()) {
      if (key.name === "down") {
        key.preventDefault();
        setTriggerIndex((i) => (i + 1) % trig.items.length);
        return;
      }
      if (key.name === "up") {
        key.preventDefault();
        setTriggerIndex((i) => (i - 1 + trig.items.length) % trig.items.length);
        return;
      }
      if (key.name === "tab") {
        key.preventDefault();
        const chosen = trig.items[triggerIndex() % trig.items.length];
        if (chosen) {
          const cur = composerText();
          const replaced =
            trig.kind === "/"
              ? `${chosen.insert} `
              : cur.replace(/(?:^|\s)@[^\s]*$/, (m) => (m.startsWith(" ") ? ` ${chosen.insert} ` : `${chosen.insert} `));
          setComposerText(replaced);
          ui.appState.setDraftText(draftKey(), replaced);
          textareaRef?.setText(replaced);
        }
        return;
      }
    }

    // Esc: stop active run if composer empty or unfocused, otherwise toggle composer focus
    if (key.name === "escape") {
      key.preventDefault();
      if (isRunning() && (!composerFocused() || composerText().trim().length === 0)) {
        void ui.dispatchCommand("thread.stop");
      } else {
        setComposerFocused((f) => !f);
      }
      return;
    }

    // Ctrl+Enter: steer immediately when running
    if (key.name === "return" && key.ctrl) {
      key.preventDefault();
      void handleSubmitPrompt({ steer: true });
      return;
    }

    // When browsing transcript (composer unfocused): `i` focuses composer, `w` toggles all work logs
    if (!composerFocused()) {
      if (key.name === "i" && !key.ctrl && !key.option) {
        key.preventDefault();
        setComposerFocused(true);
        return;
      }
      if (key.name === "w" && !key.ctrl && !key.option) {
        key.preventDefault();
        const allKeys = timelineBlocks()
          .filter((b): b is Extract<TimelineBlock, { kind: "work-group" }> => b.kind === "work-group")
          .map((b) => b.key);
        setExpandedWorkGroups((prev) => (prev.size > 0 ? new Set<string>() : new Set<string>(allKeys)));
        return;
      }
    }
  });

  const headerProjectTitle = () =>
    scopedShell()?.project?.title ?? ui.activeProject()?.project.title ?? "T3 Code";
  const headerThreadTitle = () =>
    scopedShell()?.thread.title ?? (ui.appState.activeDraft() ? "New thread" : "Select a thread");
  const branchBadge = () =>
    scopedShell()?.thread.branch ?? ui.appState.baseBranch() ?? null;
  const isSettled = () => {
    const t = scopedShell()?.thread;
    return Boolean(t && (t.settledAt || t.settledOverride === "settled"));
  };
  const statusBadge = createMemo(() => {
    const t = scopedShell()?.thread;
    return t ? resolveThreadStatusBadge(t, ui.icons()) : null;
  });

  const approxHeaderBudget = () => {
    if (props.standalone) return Math.max(16, dims().width - 44);
    const sidebarW = ui.appState.sidebarVisible() ? (dims().width < 90 ? 24 : 30) : 0;
    const rightW =
      ui.appState.singleRightSurface() !== null
        ? Math.max(42, Math.floor(dims().width * 0.42))
        : ui.appState.preferences().detailsRailOpen && dims().width >= 132
          ? 32
          : 0;
    return Math.max(10, dims().width - sidebarW - rightW - 44);
  };

  return (
    <box
      flexDirection="column"
      flexGrow={1}
      width="100%"
      height="100%"
      backgroundColor={c().canvas}
    >
      {/* Thread Breadcrumb Header */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        width="100%"
        height={2}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={c().toolbar}
        border={["bottom"]}
        borderColor={c().toolbarBorder}
        overflow="hidden"
      >
        <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
          <Show when={approxHeaderBudget() >= 22}>
            <text
              fg={c().textMuted}
              flexShrink={0}
              wrapMode="none"
              onMouseDown={() => void ui.dispatchCommand("chat.new")}
            >
              {truncateText(headerProjectTitle(), 14)}
            </text>
            <text fg={c().border} flexShrink={0} wrapMode="none">
              /
            </text>
          </Show>
          <Show when={statusBadge()}>
            {(b) => (
              <text fg={toneColor(ui.theme(), b().tone)} flexShrink={0} wrapMode="none">
                {b().icon}
              </text>
            )}
          </Show>
          <text fg={c().toolbarForeground} flexShrink={1} wrapMode="none">
            <strong>{truncateText(headerThreadTitle(), Math.max(10, approxHeaderBudget() - (approxHeaderBudget() >= 22 ? 18 : 2)))}</strong>
          </text>
          <Show when={branchBadge() && approxHeaderBudget() >= 36}>
            <text fg={c().textMuted} flexShrink={0} wrapMode="none">
              {`${ui.icons().branch} ${truncateText(branchBadge()!, 14)}`}
            </text>
          </Show>
        </box>

        <box flexDirection="row" gap={1} flexShrink={0}>
          <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("diff.toggle")}>
            {`[${ui.icons().diff} Diff]`}
          </text>
          <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("files.toggle")}>
            {`[${ui.icons().files} Files]`}
          </text>
          <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("terminal.toggle")}>
            {`[${ui.icons().terminal} Term]`}
          </text>
          <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("threadPanel.toggle")}>
            {`[${ui.icons().info} Info]`}
          </text>
        </box>
      </box>

      {/* Find-in-Thread Bar (Ctrl+F) */}
      <Show when={ui.appState.threadFindQuery() !== null}>
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          height={2}
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={c().surfaceRaised}
          border={["bottom"]}
          borderColor={c().border}
        >
          <box flexDirection="row" gap={1} flexGrow={1}>
            <text fg={c().accent}>Find:</text>
            <input
              focused={true}
              value={ui.appState.threadFindQuery() ?? ""}
              onInput={(v) => ui.appState.setThreadFindQuery(v)}
              width={40}
              textColor={c().text}
              backgroundColor={c().surfaceRaised}
            />
          </box>
          <text fg={c().textMuted}>{`${timelineBlocks().length} block(s) · Esc close`}</text>
        </box>
      </Show>

      {/* Transcript Scroll Area */}
      <scrollbox
        flexGrow={1}
        width="100%"
        stickyScroll={true}
        stickyStart="bottom"
        scrollX={false}
        horizontalScrollbarOptions={{ visible: false }}
        verticalScrollbarOptions={{ visible: true }}
        onMouseDown={() => setComposerFocused(false)}
      >
        <box flexDirection="column" width="100%" paddingLeft={2} paddingRight={2} paddingTop={1} gap={1}>
          <Show
            when={threadRef() !== null}
            fallback={
              <box flexDirection="column" paddingTop={2} gap={1}>
                <text fg={c().text}>
                  <strong>{ui.appState.activeDraft() ? "Start a new thread" : "Welcome to T3 Code"}</strong>
                </text>
                <text fg={c().textMuted}>
                  {ui.appState.activeDraft()
                    ? `Project: ${headerProjectTitle()} · Mode: ${ui.appState.workspaceMode()} · Model: ${activeModelLabel()}`
                    : "Select a thread in the sidebar or type below to start a new conversation."}
                </text>
                <text fg={c().textMuted}>
                  {"Press Ctrl+K for Command Palette · Ctrl+P Go to File · Alt+M Model · Alt+D Diffs"}
                </text>
              </box>
            }
          >
            <Show
              when={timelineBlocks().length > 0}
              fallback={
                <box paddingTop={1}>
                  <text fg={c().textMuted}>
                    {threadDetail() ? "Empty thread — send a prompt below to get started." : "Loading thread transcript…"}
                  </text>
                </box>
              }
            >
              <For each={timelineBlocks()}>
                {(block) => {
                  if (block.kind === "work-group") {
                    const expanded = () =>
                      expandedWorkGroups().has(block.key) ||
                      block.items.some((e) => e.item.status === "running" || e.item.status === "pending");
                    const isActiveWork = () =>
                      block.items.some((e) => e.item.status === "running" || e.item.status === "pending");
                    const firstTime = DateTime.toEpochMillis(block.items[0]!.item.updatedAt);
                    const lastTime = DateTime.toEpochMillis(
                      block.items[block.items.length - 1]!.item.updatedAt,
                    );
                    const dur = Math.max(0, lastTime - firstTime);

                    return (
                      <box flexDirection="column" width="100%" paddingLeft={1} border={["left"]} borderColor={c().border}>
                        <box
                          flexDirection="row"
                          gap={1}
                          onMouseDown={() => {
                            setExpandedWorkGroups((prev) => {
                              const next = new Set(prev);
                              if (next.has(block.key)) next.delete(block.key);
                              else next.add(block.key);
                              return next;
                            });
                          }}
                        >
                          <text fg={isActiveWork() ? ui.theme().semantic.info : c().textMuted}>
                            {`${expanded() ? ui.icons().chevronDown : ui.icons().chevronRight} ${
                              isActiveWork()
                                ? `Working (${block.items.length} step${block.items.length === 1 ? "" : "s"})…`
                                : `Worked for ${formatDuration(dur)} (${block.items.length} step${block.items.length === 1 ? "" : "s"})`
                            }`}
                          </text>
                        </box>
                        <Show when={expanded()}>
                          <box flexDirection="column" paddingLeft={2} gap={0}>
                            <For each={block.items}>
                              {(workEntry) => {
                                const summary = () => summarizeWorkItem(workEntry.item, ui.icons());
                                return (
                                  <box flexDirection="column">
                                    <text fg={workEntry.item.status === "failed" ? c().error : c().textMuted}>
                                      {`${summary().icon} ${summary().title}`}
                                    </text>
                                    <Show
                                      when={workEntry.item.type === "reasoning" && threadRef()}
                                      fallback={
                                        <Show when={summary().detail}>
                                          <text fg={c().textMuted}>{`   ${summary().detail}`}</text>
                                        </Show>
                                      }
                                    >
                                      <box paddingLeft={2}>
                                        <StreamingReasoningTrace
                                          threadRef={threadRef()!}
                                          itemId={workEntry.item.id}
                                          fallbackText={
                                            workEntry.item.type === "reasoning" ? workEntry.item.text : ""
                                          }
                                        />
                                      </box>
                                    </Show>
                                  </box>
                                );
                              }}
                            </For>
                          </box>
                        </Show>
                      </box>
                    );
                  }

                  const item = block.entry.item;
                  const ref = threadRef()!;

                  // 1. User message card
                  if (item.type === "user_message") {
                    return (
                      <box
                        flexDirection="column"
                        width="100%"
                        paddingLeft={1}
                        paddingRight={1}
                        backgroundColor={c().messageSurface}
                        border={["left"]}
                        borderColor={c().accent}
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={c().accent}>
                            <strong>You</strong>
                          </text>
                          <box flexDirection="row" gap={2}>
                            <text
                              fg={c().textMuted}
                              onMouseDown={() => ui.copyToClipboard(item.text, "Copied message")}
                            >
                              [Copy]
                            </text>
                            <text fg={c().textMuted}>{formatRelativeTime(item.updatedAt)}</text>
                          </box>
                        </box>
                        <text fg={c().messageForeground}>{item.text}</text>
                      </box>
                    );
                  }

                  // 2. Assistant Markdown response
                  if (item.type === "assistant_message") {
                    return (
                      <box flexDirection="column" width="100%" gap={0}>
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={c().textMuted}>
                            <strong>T3 Code</strong>
                            {item.status === "running" ? " · streaming…" : ""}
                          </text>
                          <box flexDirection="row" gap={2}>
                            <text
                              fg={c().textMuted}
                              onMouseDown={() => ui.copyToClipboard(item.text, "Copied response")}
                            >
                              [Copy]
                            </text>
                            <text
                              fg={c().textMuted}
                              onMouseDown={() => {
                                ui.appState.setReplyQuote(truncateText(item.text.replace(/\s+/g, " "), 120));
                                setComposerFocused(true);
                                ui.appState.pushToast("Replying to response", "info");
                              }}
                            >
                              [Reply]
                            </text>
                            <Show when={item.runId}>
                              <text
                                fg={c().textMuted}
                                onMouseDown={() => {
                                  if (!item.runId) return;
                                  const newId = ThreadId.make(crypto.randomUUID());
                                  void runAtomCommand(
                                    ui.runtime.registry,
                                    ui.runtime.atoms.threadCommands.forkFromRun,
                                    {
                                      environmentId: ref.environmentId,
                                      input: {
                                        sourceThreadId: ref.threadId,
                                        targetThreadId: newId,
                                        runId: item.runId,
                                      },
                                    },
                                  ).then((res) => {
                                    if (res._tag === "Success") {
                                      ui.appState.selectThread(ref.environmentId, newId);
                                      ui.appState.pushToast("Forked thread", "success");
                                    }
                                  });
                                }}
                              >
                                [Fork]
                              </text>
                            </Show>
                            <text fg={c().textMuted}>{formatRelativeTime(item.updatedAt)}</text>
                          </box>
                        </box>
                        <StreamingAssistantMarkdown
                          threadRef={ref}
                          itemId={item.id}
                          fallbackText={item.text}
                          findQuery={ui.appState.threadFindQuery()}
                        />
                      </box>
                    );
                  }

                  // 3. Proposed Plan Card
                  if (item.type === "proposed_plan") {
                    const isOpen = () => expandedPlans().has(item.id) || (item.markdown?.length ?? 0) < 600;
                    return (
                      <box
                        flexDirection="column"
                        border={true}
                        borderStyle="rounded"
                        borderColor={ui.theme().semantic.indigo}
                        backgroundColor={c().surfaceRaised}
                        paddingLeft={1}
                        paddingRight={1}
                      >
                        <box flexDirection="row" justifyContent="space-between">
                          <text fg={ui.theme().semantic.indigo}>
                            <strong>{`${ui.icons().plan} Proposed Plan`}</strong>
                          </text>
                          <box flexDirection="row" gap={2}>
                            <text
                              fg={c().textMuted}
                              onMouseDown={() => ui.copyToClipboard(item.markdown ?? "", "Copied plan")}
                            >
                              [Copy]
                            </text>
                            <text
                              fg={c().textMuted}
                              onMouseDown={() =>
                                setExpandedPlans((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(item.id)) next.delete(item.id);
                                  else next.add(item.id);
                                  return next;
                                })
                              }
                            >
                              {isOpen() ? "[Collapse]" : "[Expand]"}
                            </text>
                          </box>
                        </box>
                        <Show when={isOpen()}>
                          <markdown content={item.markdown ?? ""} syntaxStyle={ui.syntaxStyle()} conceal={false} />
                        </Show>
                      </box>
                    );
                  }

                  // 4. Subagent / Delegated Child Thread Card (with Open in Split Pane!)
                  if (item.type === "subagent") {
                    const statusIcon =
                      item.status === "completed"
                        ? ui.icons().done
                        : item.status === "failed"
                          ? ui.icons().error
                          : ui.icons().running;
                    const statusColor =
                      item.status === "completed"
                        ? ui.theme().semantic.success
                        : item.status === "failed"
                          ? c().error
                          : ui.theme().semantic.info;
                    return (
                      <box
                        flexDirection="column"
                        border={true}
                        borderStyle="rounded"
                        borderColor={c().border}
                        backgroundColor={c().surfaceRaised}
                        paddingLeft={1}
                        paddingRight={1}
                      >
                        <box flexDirection="row" justifyContent="space-between">
                          <text fg={statusColor}>
                            <strong>{`${statusIcon} Subagent (${item.driver}) · ${item.status}`}</strong>
                          </text>
                          <Show when={item.childThreadId}>
                            <text
                              fg={c().accent}
                              onMouseDown={() => {
                                if (!item.childThreadId) return;
                                void ui.surfaceManager.openSurface("thread", {
                                  id: `subagent-${item.childThreadId}`,
                                  params: {
                                    environmentId: ref.environmentId,
                                    threadId: item.childThreadId,
                                  },
                                  title: `Subagent (${item.driver})`,
                                });
                              }}
                            >
                              <strong>[Open in Split Pane]</strong>
                            </text>
                          </Show>
                        </box>
                        <Show when={item.prompt}>
                          <text fg={c().textMuted}>{truncateText(item.prompt.replace(/\s+/g, " "), 140)}</text>
                        </Show>
                        <Show when={item.result}>
                          <text fg={c().text}>{truncateText(item.result!.replace(/\s+/g, " "), 180)}</text>
                        </Show>
                      </box>
                    );
                  }

                  // 5. Checkpoint Divider
                  if (item.type === "checkpoint") {
                    const fileCount = item.filesTotal?.count ?? item.files.length;
                    return (
                      <box flexDirection="row" justifyContent="space-between" width="100%">
                        <text fg={c().textMuted}>
                          {`─── ${ui.icons().checkpoint} Checkpoint · ${fileCount} file(s) ───`}
                        </text>
                        <text
                          fg={c().warning}
                          onMouseDown={() => {
                            void ui.surfaceManager.openOverlay({
                              kind: "confirm",
                              title: "Revert Checkpoint",
                              message: `Revert workspace back to checkpoint ${item.checkpointId}?`,
                              confirmLabel: "Revert",
                              onConfirm: () => {
                                void runAtomCommand(
                                  ui.runtime.registry,
                                  ui.runtime.atoms.threadCommands.revertCheckpoint,
                                  {
                                    environmentId: ref.environmentId,
                                    input: {
                                      threadId: ref.threadId,
                                      checkpointId: item.checkpointId,
                                      scopeId: item.scopeId,
                                    },
                                  },
                                );
                                ui.appState.pushToast("Reverted checkpoint", "success");
                              },
                            });
                          }}
                        >
                          [Revert]
                        </text>
                      </box>
                    );
                  }

                  // 6. Secret Request Card (masked input!)
                  if (item.type === "secret_request") {
                    const resolved = item.status === "completed" || item.status === "cancelled";
                    return (
                      <box
                        flexDirection="column"
                        border={true}
                        borderStyle="rounded"
                        borderColor={c().warning}
                        backgroundColor={c().warningSurface}
                        paddingLeft={1}
                        paddingRight={1}
                        gap={0}
                      >
                        <text fg={c().warning}>
                          <strong>{`${ui.icons().key} Secret Request: ${item.label}`}</strong>
                        </text>
                        <Show when={item.reason}>
                          <text fg={c().textMuted}>{item.reason}</text>
                        </Show>
                        <Show
                          when={!resolved}
                          fallback={<text fg={c().textMuted}>{`Status: ${item.status}`}</text>}
                        >
                          <box flexDirection="row" gap={1} alignItems="center">
                            <text fg={c().text}>Value:</text>
                            <input
                              value={secretInputText()}
                              onInput={(v) => setSecretInputText(v)}
                              placeholder="Enter secret…"
                              width={32}
                              textColor={revealSecret() ? c().text : c().warning}
                              backgroundColor={c().surface}
                            />
                            <text
                              fg={c().textMuted}
                              onMouseDown={() => setRevealSecret((r) => !r)}
                            >
                              {revealSecret() ? "[Hide]" : `[${"•".repeat(Math.min(8, secretInputText().length || 4))}]`}
                            </text>
                            <text
                              fg={c().accent}
                              onMouseDown={() => {
                                if (!secretInputText()) return;
                                setSecretInputText("");
                                ui.appState.pushToast(
                                  "Secret captured (use T3 Desktop or `t3` CLI to persist encrypted vault entry)",
                                  "info",
                                );
                              }}
                            >
                              [Save]
                            </text>
                          </box>
                        </Show>
                      </box>
                    );
                  }

                  // 7. Handoff / Link / Feedback / Error / System notices
                  if (item.type === "handoff_request") {
                    return (
                      <box
                        flexDirection="row"
                        justifyContent="space-between"
                        border={true}
                        borderStyle="rounded"
                        borderColor={ui.theme().semantic.info}
                        paddingLeft={1}
                        paddingRight={1}
                      >
                        <text fg={ui.theme().semantic.info}>
                          {`${ui.icons().link} Handoff requested${item.label ? `: ${item.label}` : ""}`}
                        </text>
                        <text
                          fg={c().accent}
                          onMouseDown={() =>
                            void ui.surfaceManager.openOverlay({
                              kind: "handoff",
                              environmentId: ref.environmentId,
                              threadId: ref.threadId,
                            })
                          }
                        >
                          [Review Handoff]
                        </text>
                      </box>
                    );
                  }

                  if (item.type === "error") {
                    return (
                      <box
                        flexDirection="column"
                        border={true}
                        borderStyle="rounded"
                        borderColor={c().error}
                        backgroundColor={c().errorSurface}
                        paddingLeft={1}
                        paddingRight={1}
                      >
                        <text fg={c().error}>
                          <strong>{`${ui.icons().error} Error: ${item.failure.message}`}</strong>
                        </text>
                      </box>
                    );
                  }

                  if (item.type === "compaction") {
                    return (
                      <text fg={c().textMuted}>
                        {`─── ${ui.icons().toolCompact} Context compacted (${item.status}) ───`}
                      </text>
                    );
                  }

                  if (item.type === "run_interrupt_result") {
                    return <text fg={c().warning}>─── Run interrupted ───</text>;
                  }

                  if (item.type === "fork") {
                    return (
                      <text fg={c().textMuted}>
                        {`─── Forked conversation (${item.targetThreadId}) ───`}
                      </text>
                    );
                  }

                  if (item.type === "system_notice") {
                    return <text fg={c().textMuted}>{`${ui.icons().info} ${item.message}`}</text>;
                  }

                  return null;
                }}
              </For>
            </Show>

            {/* Settled Banner at end of transcript */}
            <Show when={isSettled()}>
              <box flexDirection="row" justifyContent="center" gap={2} paddingTop={1} paddingBottom={1}>
                <text fg={c().textMuted}>{`${ui.icons().done} Thread settled`}</text>
                <text fg={c().accent} onMouseDown={() => void ui.dispatchCommand("thread.settle")}>
                  [Un-settle]
                </text>
              </box>
            </Show>
          </Show>
        </box>
      </scrollbox>

      {/* Interactive Interrupt Dock 1: Pending Approvals */}
      <Show when={(pendingRequests()?.approvals.length ?? 0) > 0}>
        <For each={pendingRequests()!.approvals.slice(0, 1)}>
          {(approval) => (
            <box
              flexDirection="column"
              border={true}
              borderStyle="rounded"
              borderColor={c().warning}
              backgroundColor={c().warningSurface}
              marginLeft={1}
              marginRight={1}
              paddingLeft={1}
              paddingRight={1}
            >
              <text fg={c().warning}>
                <strong>{`${ui.icons().warning} Approval Required (${approval.requestKind})`}</strong>
              </text>
              <Show when={approval.detail}>
                <text fg={c().text}>{truncateText(approval.detail!, 200)}</text>
              </Show>
              <Show when={approval.reason}>
                <text fg={c().textMuted}>{truncateText(approval.reason!, 160)}</text>
              </Show>
              <box flexDirection="row" gap={2} paddingTop={0}>
                <text
                  fg={ui.theme().semantic.success}
                  onMouseDown={() => void handleApproval(approval, "accept")}
                >
                  <strong>[y] Approve</strong>
                </text>
                <text
                  fg={ui.theme().semantic.info}
                  onMouseDown={() => void handleApproval(approval, "acceptForSession")}
                >
                  [a] Allow Session
                </text>
                <text
                  fg={c().error}
                  onMouseDown={() => void handleApproval(approval, "decline")}
                >
                  [n] Decline
                </text>
                <text
                  fg={c().textMuted}
                  onMouseDown={() => void handleApproval(approval, "cancel")}
                >
                  [c] Cancel
                </text>
              </box>
            </box>
          )}
        </For>
      </Show>

      {/* Interactive Interrupt Dock 2: Pending User Input (`ask_question`) */}
      <Show when={(pendingRequests()?.userInputs.length ?? 0) > 0}>
        {(() => {
          const req = () => pendingRequests()!.userInputs[0]!;
          const q = () => req().questions[userInputStep()] ?? req().questions[0];
          return (
            <Show when={q()}>
              {(question) => (
                <box
                  flexDirection="column"
                  border={true}
                  borderStyle="rounded"
                  borderColor={ui.theme().semantic.indigo}
                  backgroundColor={c().surfaceOverlay}
                  marginLeft={1}
                  marginRight={1}
                  paddingLeft={1}
                  paddingRight={1}
                >
                  <box flexDirection="row" justifyContent="space-between">
                    <text fg={ui.theme().semantic.indigo}>
                      <strong>
                        {`${ui.icons().question} Question (${userInputStep() + 1}/${req().questions.length}): ${question().header}`}
                      </strong>
                    </text>
                    <text fg={c().textMuted} onMouseDown={() => void handleDismissUserInput()}>
                      [Dismiss]
                    </text>
                  </box>
                  <text fg={c().text}>{question().question}</text>
                  <For each={question().options}>
                    {(opt, idx) => {
                      const ans = () => userInputAnswers()[question().id];
                      const chosen = () =>
                        Array.isArray(ans()) ? (ans() as string[]).includes(opt.label) : ans() === opt.label;
                      return (
                        <box
                          flexDirection="row"
                          gap={1}
                          onMouseDown={() => {
                            setUserInputAnswers((prev) => {
                              if (question().multiSelect) {
                                const cur = Array.isArray(prev[question().id])
                                  ? (prev[question().id] as string[])
                                  : [];
                                return {
                                  ...prev,
                                  [question().id]: cur.includes(opt.label)
                                    ? cur.filter((x) => x !== opt.label)
                                    : [...cur, opt.label],
                                };
                              }
                              return { ...prev, [question().id]: opt.label };
                            });
                          }}
                        >
                          <text fg={chosen() ? c().accent : c().textMuted}>
                            {`[${idx() + 1}] ${chosen() ? "●" : "○"} ${opt.label}`}
                          </text>
                          <Show when={opt.description}>
                            <text fg={c().textMuted}>{`— ${truncateText(opt.description, 60)}`}</text>
                          </Show>
                        </box>
                      );
                    }}
                  </For>
                  <box flexDirection="row" justifyContent="space-between" paddingTop={0}>
                    <box flexDirection="row" gap={2}>
                      <Show when={userInputStep() > 0}>
                        <text fg={c().textMuted} onMouseDown={() => setUserInputStep((s) => Math.max(0, s - 1))}>
                          [← Prev]
                        </text>
                      </Show>
                      <Show when={userInputStep() + 1 < req().questions.length}>
                        <text
                          fg={c().accent}
                          onMouseDown={() => setUserInputStep((s) => s + 1)}
                        >
                          [Next →]
                        </text>
                      </Show>
                    </box>
                    <text fg={ui.theme().semantic.success} onMouseDown={() => void handleSubmitUserInput()}>
                      <strong>[Submit Answers]</strong>
                    </text>
                  </box>
                </box>
              )}
            </Show>
          );
        })()}
      </Show>

      {/* Queued Runs Bar */}
      <Show when={(queueWorkflow()?.queuedRuns.length ?? 0) > 0}>
        <box
          flexDirection="column"
          marginLeft={1}
          marginRight={1}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={c().surfaceRaised}
          border={["top", "left", "right"]}
          borderColor={c().border}
        >
          <For each={queueWorkflow()!.queuedRuns.slice(0, 3)}>
            {(queued) => (
              <box flexDirection="row" justifyContent="space-between">
                <text fg={c().textMuted}>
                  {`${ui.icons().queued} Queued: ${truncateText(queued.message?.text ?? "message", 60)}`}
                </text>
                <box flexDirection="row" gap={2}>
                  <text
                    fg={c().accent}
                    onMouseDown={() => {
                      const ref = threadRef();
                      const activeRun = queueWorkflow()?.activeRun;
                      if (!ref || !activeRun) return;
                      void runAtomCommand(
                        ui.runtime.registry,
                        ui.runtime.atoms.threadCommands.promoteQueuedRun,
                        {
                          environmentId: ref.environmentId,
                          input: {
                            threadId: ref.threadId,
                            queuedRunId: queued.run.id,
                            targetRunId: activeRun.id,
                          },
                        },
                      );
                    }}
                  >
                    [Steer Now]
                  </text>
                  <text
                    fg={c().error}
                    onMouseDown={() => {
                      const ref = threadRef();
                      if (!ref) return;
                      void runAtomCommand(
                        ui.runtime.registry,
                        ui.runtime.atoms.threadCommands.cancelQueuedRun,
                        {
                          environmentId: ref.environmentId,
                          input: { threadId: ref.threadId, runId: queued.run.id },
                        },
                      );
                    }}
                  >
                    {`[${ui.icons().close}]`}
                  </text>
                </box>
              </box>
            )}
          </For>
        </box>
      </Show>

      {/* Inline @ / / Trigger Popover */}
      <Show when={composerFocused() ? activeTrigger() : null}>
        {(trig) => (
          <box
            flexDirection="column"
            marginLeft={1}
            marginRight={1}
            border={true}
            borderStyle="rounded"
            borderColor={c().accent}
            backgroundColor={c().surfaceOverlay}
            paddingLeft={1}
            paddingRight={1}
          >
            <For each={trig().items}>
              {(item, idx) => (
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  backgroundColor={idx() === triggerIndex() % trig().items.length ? c().sidebarRowActive : undefined}
                >
                  <text fg={c().text}>{item.label}</text>
                  <Show when={item.desc}>
                    <text fg={c().textMuted}>{item.desc}</text>
                  </Show>
                </box>
              )}
            </For>
          </box>
        )}
      </Show>

      {/* Reply Quote / Attachments Chip Strip */}
      <Show when={ui.appState.replyQuote() || ui.appState.composerAttachments().length > 0}>
        <box flexDirection="row" gap={2} paddingLeft={2} paddingRight={2}>
          <Show when={ui.appState.replyQuote()}>
            <text fg={ui.theme().semantic.info} onMouseDown={() => ui.appState.setReplyQuote(null)}>
              {`${ui.icons().reply} Replying: "${truncateText(ui.appState.replyQuote()!, 40)}" [${ui.icons().close}]`}
            </text>
          </Show>
          <Show when={ui.appState.composerAttachments().length > 0}>
            <text fg={c().accent} onMouseDown={() => ui.appState.setComposerAttachments([])}>
              {`${ui.icons().attachment} ${ui.appState.composerAttachments().length} file(s) [${ui.icons().close}]`}
            </text>
          </Show>
        </box>
      </Show>

      {/* Composer Box (matching stock T3 Code Desktop composer dock) */}
      <box
        flexDirection="column"
        flexShrink={0}
        height={5}
        marginLeft={1}
        marginRight={1}
        border={true}
        borderStyle="rounded"
        borderColor={composerFocused() && isFocused() ? c().accent : c().border}
        backgroundColor={c().surface}
        paddingLeft={1}
        paddingRight={1}
        onMouseDown={() => setComposerFocused(true)}
      >
        <textarea
          ref={(el) => {
            textareaRef = el;
          }}
          focused={composerFocused() && isFocused() && ui.appState.overlay().kind === "none"}
          initialValue={composerText()}
          placeholder={
            isRunning()
              ? "Queue follow-up or Ctrl+Enter to steer… (@ files, / commands)"
              : "Ask anything… (@ files/threads, / commands, Enter send)"
          }
          height={2}
          textColor={c().text}
          backgroundColor={c().surface}
          onContentChange={() => {
            const val = textareaRef?.plainText ?? "";
            setComposerText(val);
            ui.appState.setDraftText(draftKey(), val);
          }}
          onSubmit={() => {
            if (ui.appState.preferences().sendOnEnter) {
              void handleSubmitPrompt();
            }
          }}
        />

        {/* Composer Footer Controls Bar */}
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          width="100%"
          height={1}
          flexShrink={0}
          overflow="hidden"
        >
          <box flexDirection="row" gap={2} flexShrink={1} overflow="hidden">
            <text
              fg={c().accent}
              flexShrink={0}
              onMouseDown={() => void ui.dispatchCommand("modelPicker.toggle")}
            >
              {`${ui.icons().model} ${truncateText(activeModelLabel(), 22)}`}
            </text>
            <text
              fg={c().textMuted}
              flexShrink={0}
              onMouseDown={() => void ui.dispatchCommand("composer.effort")}
            >
              {`${ui.icons().effort} ${activeEffortLabel()}`}
            </text>
            <text
              fg={c().textMuted}
              flexShrink={0}
              onMouseDown={() => void ui.dispatchCommand("composer.mode")}
            >
              {`${ui.icons().shield} ${ui.appState.runtimeMode()}`}
            </text>
            <text
              fg={ui.appState.interactionMode() === "plan" ? ui.theme().semantic.indigo : c().textMuted}
              flexShrink={0}
              onMouseDown={() => {
                const next = ui.appState.interactionMode() === "plan" ? "default" : "plan";
                ui.appState.setInteractionMode(next);
                const ref = threadRef();
                if (ref) {
                  void runAtomCommand(
                    ui.runtime.registry,
                    ui.runtime.atoms.threadCommands.setInteractionMode,
                    { environmentId: ref.environmentId, input: { threadId: ref.threadId, interactionMode: next } },
                  );
                }
              }}
            >
              {ui.appState.interactionMode() === "plan" ? `[${ui.icons().plan} Plan]` : "[Default]"}
            </text>
            <Show when={ui.appState.stashes().length > 0}>
              <text
                fg={c().textMuted}
                flexShrink={0}
                onMouseDown={() => void ui.surfaceManager.openOverlay({ kind: "stash-picker" })}
              >
                {`${ui.icons().stash} ${ui.appState.stashes().length}`}
              </text>
            </Show>
          </box>

          <box flexDirection="row" gap={2} flexShrink={0}>
            <Show when={isRunning()}>
              <text fg={c().error} onMouseDown={() => void ui.dispatchCommand("thread.stop")}>
                <strong>{`${ui.icons().stop} Stop`}</strong>
              </text>
            </Show>
            <text fg={c().accent} onMouseDown={() => void handleSubmitPrompt()}>
              <strong>{isRunning() ? `${ui.icons().queued} Queue` : `${ui.icons().send} Send`}</strong>
            </text>
          </box>
        </box>
      </box>

      {/* Bottom Workspace Context Strip (Environment · Local/Worktree · Branch · Hints) */}
      <KeyHintsBar
        hints={[
          { key: "Ctrl+K", label: "Palette" },
          { key: "Alt+M", label: "Model" },
          { key: "Alt+X", label: ui.appState.workspaceMode() },
          { key: "Alt+G", label: branchBadge() ? truncateText(branchBadge()!, 16) : "Branch" },
          ...(checkpoints().length > 0 ? [{ key: "Alt+Z", label: `Undo (${checkpoints().length})` }] : []),
        ]}
        statusRight={`${ui.environmentLabels().get(ui.primaryEnvId()!) ?? "offline"} · mux:${ui.mux.name}`}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
