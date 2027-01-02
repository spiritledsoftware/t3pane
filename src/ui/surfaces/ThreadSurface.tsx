import type { KeyBinding, ScrollBoxRenderable, TextareaRenderable } from "@opentui/core";
import { useKeyboard, usePaste, useTerminalDimensions } from "@opentui/solid";
import {
  isProviderWorkspaceSnapshotScanning,
  type ProviderWorkspaceSnapshotRefreshState,
} from "@t3tools/client-runtime/providerSkills";
import {
  secretRequestAnswerInput,
  secretRequestDisplay,
  secretRequestInputs,
  secretRequestPrivacyLabel,
  secretRequestPrivacyNote,
  secretRequestValue,
  type SecretRequestItem,
  type SecretRequestReply,
} from "@t3tools/client-runtime/secret-request";
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import { deriveThreadPendingBackgroundTasks } from "@t3tools/client-runtime/state/thread-execution";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { PendingUserInputDraftAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ThreadId,
  isOrchestrationV2WorkActive,
  type OrchestrationV2ThreadProjection,
  type ProviderApprovalDecision,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import path from "node:path";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  computeJumpToLatestBottomOffset,
  computeThreadHeaderLayout,
  computeThreadStatuslineLayout,
  truncateToDisplayWidth,
} from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";
import {
  formatDuration,
  formatRelativeTime,
  isLocalUiSlashCommand,
  toneColor,
  truncateText,
  useSurfaceKeyContext,
  useT3Ui,
} from "../context.tsx";
import { composerScopeKeyForTarget } from "../../state/appState.ts";
import { formatLeaderDisplay } from "../../state/keybindings.ts";
import {
  isThreadSettled,
  isThreadStatusConnectionPhase,
  isThreadStatusSpinning,
} from "../../state/threadStatus.ts";
import {
  canThreadSteerActiveRun,
  deriveQueuedFollowUpBarState,
  deriveStopIndicator,
  executeCancelQueuedRun,
  executeEditQueuedRun,
  isBackgroundStopActive,
  isPinnedThreadPane,
  isThreadExecutionLiveRunning,
  isThreadExecutionRunning,
  presentRunStop,
  resolveTimelineCheckpointEligibility,
  shouldSyncGlobalThreadModes,
} from "../../state/threadExecution.ts";
import { getTuiThreadVisitTracker } from "../../state/threadVisits.ts";
import {
  extractSelectionEffortLabel,
  resolveEffectiveModelSelection,
  resolveEffectiveWorkspaceMode,
  type WorkspaceMode,
} from "../../state/newThreadDefaults.ts";
import {
  APPROVAL_NOT_LIVE_MESSAGE,
  USER_INPUT_NOT_RESUMABLE_MESSAGE,
  canDismissUserInput,
  canRespondToUserInput,
  createInitialUserInputDrafts,
  executeApprovalResponse,
  executeSecretRequestAnswer,
  executeUserInputDismissal,
  executeUserInputSubmission,
  formatUserInputOptionDescription,
  hasLivePendingApproval,
  isApprovalLive,
  isUserInputOptionSelected,
  resolvePendingApprovalsBeforePrompt,
  sortPendingApprovals,
  sortPendingUserInputs,
  toggleUserInputOption,
  userInputRequestScopeKey,
} from "../../state/threadRequests.ts";
import {
  AutoScrollBox,
  DiffStatPips,
  HighlightedText,
  QuietAction,
  RailBlock,
  ShimmerText,
  TextInput,
  ToastStack,
  useElapsedClock,
  useSpinnerFrame,
} from "../components/Primitives.tsx";
import { fuzzyMatch } from "../fuzzy.ts";
import {
  resolveComposerFocusOnRouteChange,
  resolveThreadModePill,
  routeAskQuestionKey,
  routeFindInThreadKey,
} from "../thread/threadInputRouting.ts";
import {
  applyComposerTriggerReplacement,
  computeTriggerDescWidth,
  computeTriggerMaxVisible,
  computeTriggerWindow,
  detectComposerMenuTrigger,
  resolveActiveComposerProvider,
  searchComposerSkills,
  triggerDismissKey,
  wrapTriggerIndex,
  type ComposerTriggerItem,
  type ComposerTriggerKind,
} from "../thread/composerTriggers.ts";
import { useSubagentReachability } from "../thread/subagentReachability.ts";
import {
  canForkAssistantTimelineEntry,
  computeComposerLines,
  computeWorkItemTitleBudgets,
  extractBlockFileRef,
  extractBlockYankText,
  filterVisibleTimelineItems,
  findNextBlockIndex,
  groupTimelineItems,
  isTranscriptScrolledAboveBottom,
  isWorkGroupActive,
  resolveBlockCursorOnTimelineChange,
  resolveSubagentEffectiveStatus,
  resolveSubagentPresentation,
  splitReasoningSummaryAndBody,
  summarizeNotificationItem,
  summarizeUserInputRequestItem,
  summarizeWorkGroupDigest,
  summarizeWorkGroupStatus,
  summarizeWorkItem,
  type TimelineBlock,
} from "../thread/timeline.ts";
import { buildContextMeter, clampHighlightIndices, sliceInlineDiff } from "../visuals.ts";
import { MarkdownView } from "../components/MarkdownView.tsx";
import { DetailsSurface } from "./DetailsSurface.tsx";

function StreamingAssistantMarkdown(props: {
  readonly threadRef: ScopedThreadRef;
  readonly itemId: string;
  readonly fallbackText: string;
  readonly subscribeLiveText: boolean;
  readonly isStreaming: boolean;
}) {
  const ui = useT3Ui();
  const liveText = useDynamicAtom<string | null>(
    ui.runtime.registry,
    () =>
      props.subscribeLiveText
        ? ui.runtime.atoms.threadDetails.assistantMessageTextAtom(props.threadRef, props.itemId)
        : null,
    null,
  );
  const content = () => liveText() ?? props.fallbackText;

  return (
    <box flexDirection="column" width="100%">
      <MarkdownView content={content()} streaming={props.isStreaming} />
    </box>
  );
}

function StreamingReasoningWorkItem(props: {
  readonly threadRef: ScopedThreadRef;
  readonly item: Extract<
    OrchestrationV2ThreadProjection["visibleTurnItems"][number]["item"],
    { readonly type: "reasoning" }
  >;
  readonly branchGlyph: string;
  readonly spinnerFrame?: string;
  readonly liveStream: boolean;
  readonly paneWidth: number;
}) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const liveText = useDynamicAtom<string | null>(
    ui.runtime.registry,
    () =>
      props.liveStream
        ? ui.runtime.atoms.threadDetails.reasoningTextAtom(props.threadRef, props.item.id)
        : null,
    null,
  );
  const effectiveText = () => liveText() ?? props.item.text;
  const budgets = () => computeWorkItemTitleBudgets(props.paneWidth);
  const summary = () =>
    summarizeWorkItem(
      { ...props.item, text: effectiveText() },
      ui.icons(),
      props.spinnerFrame,
      { reasoningSummaryMaxChars: budgets().reasoningSummaryMaxChars },
    );
  const body = () =>
    splitReasoningSummaryAndBody(effectiveText(), budgets().reasoningSummaryMaxChars).body;

  return (
    <box flexDirection="column">
      <box flexDirection="row" justifyContent="space-between" width="100%" gap={1}>
        <box flexDirection="row" gap={0} flexShrink={1} overflow="hidden">
          <text fg={c().border} flexShrink={0} wrapMode="none">
            {`${props.branchGlyph} `}
          </text>
          <text
            fg={
              summary().isFailed
                ? c().error
                : summary().isRunning
                  ? ui.theme().semantic.info
                  : c().textMuted
            }
            wrapMode="none"
            flexShrink={1}
          >
            {`${summary().icon} ${truncateText(summary().title, budgets().titleMaxChars)}`}
          </text>
        </box>
      </box>
      <Show when={body()}>
        {(rest) => (
          <box paddingLeft={3}>
            <text fg={c().textMuted}>{truncateText(rest(), 500)}</text>
          </box>
        )}
      </Show>
    </box>
  );
}

const SLASH_SUGGESTIONS = [
  { cmd: "/project", desc: "Switch project" },
  { cmd: "/model", desc: "Switch model & provider" },
  { cmd: "/theme", desc: "Preview & switch color theme" },
  { cmd: "/clear", desc: "Start a fresh draft thread" },
  { cmd: "/diff", desc: "Open Diffs pane" },
  { cmd: "/files", desc: "Open Files explorer" },
  { cmd: "/pr", desc: "Open Pull Requests" },
  { cmd: "/issues", desc: "Open Issues" },
  { cmd: "/usage", desc: "Open Usage & Quotas" },
  { cmd: "/workflows", desc: "Open Workflows" },
  { cmd: "/settings", desc: "Open Settings" },
  { cmd: "/detach", desc: "Detach session (keep daemon warm)" },
  { cmd: "/quit", desc: "Quit t3pane session" },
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
  const showDetailsPopover = () => {
    const details = ui.appState.detailsPanel();
    return details.kind === "popover" && details.surfaceId === ui.surface.id;
  };
  const isDetailsOpen = () => {
    const details = ui.appState.detailsPanel();
    return (
      (details.kind === "popover" && details.surfaceId === ui.surface.id) ||
      (details.kind === "float" && details.originSurfaceId === ui.surface.id)
    );
  };

  // Bind to explicit split-pane thread params if provided, else track active workspace selection
  const threadRef = createMemo<ScopedThreadRef | null>(
    () => {
      if (props.boundThread) return props.boundThread;
      if (ui.surface.params?.environmentId && ui.surface.params?.threadId) {
        return {
          environmentId: EnvironmentId.make(ui.surface.params.environmentId),
          threadId: ThreadId.make(ui.surface.params.threadId),
        };
      }
      return ui.appState.activeThread();
    },
    null,
    {
      equals: (a, b) => a?.environmentId === b?.environmentId && a?.threadId === b?.threadId,
    },
  );

  const hasPinnedSurfaceThread = () =>
    Boolean(ui.surface.params?.environmentId && ui.surface.params?.threadId);

  const isPinnedPane = createMemo(() =>
    isPinnedThreadPane({
      boundThread: props.boundThread,
      surfaceKind: ui.surface.kind,
      surfaceParams: ui.surface.params,
    }),
  );

  // Register explicit props.boundThread only while this pane is focused so unfocused panes never hijack commands
  createEffect(() => {
    if (!props.boundThread || !isFocused()) return;
    const unregister = ui.registerBoundThread(() => props.boundThread ?? null);
    onCleanup(unregister);
  });

  const linkedViaEnvId = createMemo<EnvironmentId | null>(() => {
    if (props.boundThread) return null;
    if (hasPinnedSurfaceThread()) {
      return ui.surface.params?.viaEnvironmentId
        ? EnvironmentId.make(ui.surface.params.viaEnvironmentId)
        : null;
    }
    return ui.appState.activeThread()?.viaEnvironmentId ?? null;
  });

  const linkedLabel = createMemo<string | null>(() => {
    if (props.boundThread) return null;
    if (hasPinnedSurfaceThread()) {
      return ui.surface.params?.linkedLabel ?? null;
    }
    return ui.appState.activeThread()?.linkedLabel ?? null;
  });

  const isLinkedReadOnly = createMemo(() => linkedViaEnvId() !== null);

  // Sync thread opens and visit watermarks while this surface views a direct thread
  createEffect(() => {
    const ref = threadRef();
    if (!ref || isLinkedReadOnly()) return;
    const tracker = getTuiThreadVisitTracker(ui.runtime);
    if (!tracker) return;
    const unmount = ui.runtime.registry.mount(tracker(ref));
    onCleanup(unmount);
  });

  const scopedShell = createMemo(() => {
    const ref = threadRef();
    if (!ref || isLinkedReadOnly()) return null;
    return (
      ui
        .allThreads()
        .find((t) => t.environmentId === ref.environmentId && t.thread.id === ref.threadId) ?? null
    );
  });

  // Subscribe to thread detail projection & fine-grained streaming atoms (direct or peer-linked)
  const threadDetail = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref && !isLinkedReadOnly() ? ui.runtime.atoms.threadDetails.threadAtom(ref) : null;
    },
    null,
  );

  const linkedThreadViewRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      const via = linkedViaEnvId();
      if (!ref || !via || !ui.runtime.atoms.peerLinks?.threadView) return null;
      return ui.runtime.atoms.peerLinks.threadView({
        environmentId: via,
        input: { environmentId: ref.environmentId, threadId: ref.threadId },
      });
    },
    AsyncResult.initial(),
  );

  const linkedProjection = createMemo(() => {
    const res = linkedThreadViewRes();
    return res._tag === "Success" ? res.value.thread.projection : null;
  });

  const effectiveProjection = createMemo(() =>
    isLinkedReadOnly() ? linkedProjection() : (threadDetail()?.projection ?? null),
  );

  const directVisibleItems = useDynamicAtom<OrchestrationV2ThreadProjection["visibleTurnItems"]>(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref && !isLinkedReadOnly()
        ? ui.runtime.atoms.threadDetails.isolatedTimelineVisibleTurnItemsAtom(ref)
        : null;
    },
    [],
  );

  const visibleItems = createMemo<OrchestrationV2ThreadProjection["visibleTurnItems"]>(() =>
    isLinkedReadOnly() ? (linkedProjection()?.visibleTurnItems ?? []) : directVisibleItems(),
  );

  const pendingRequests = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref && !isLinkedReadOnly()
        ? ui.runtime.atoms.threadDetails.pendingRequestsAtom(ref)
        : null;
    },
    null,
  );

  const queueWorkflow = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref && !isLinkedReadOnly() && ui.runtime.atoms.threadDetails?.queueWorkflowAtom
        ? ui.runtime.atoms.threadDetails.queueWorkflowAtom(ref)
        : null;
    },
    null,
  );

  const runStopState = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref && !isLinkedReadOnly() && ui.runtime.atoms.threadDetails?.runStopAtom
        ? ui.runtime.atoms.threadDetails.runStopAtom(ref)
        : null;
    },
    null,
  );

  const effectiveRunStop = createMemo(() => {
    const direct = runStopState();
    if (direct) return direct;
    const proj = effectiveProjection();
    return proj ? presentRunStop(proj) : null;
  });

  const queuedBar = createMemo(() => deriveQueuedFollowUpBarState(queueWorkflow()));

  const checkpoints = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const ref = threadRef();
      return ref && !isLinkedReadOnly()
        ? ui.runtime.atoms.threadDetails.checkpointSummariesAtom(ref)
        : null;
    },
    [],
  );

  const [composerFocused, setComposerFocused] = createSignal(true);
  const [composerText, setComposerText] = createSignal("");
  const [composerCursorIndex, setComposerCursorIndex] = createSignal(0);
  const [historyCursor, setHistoryCursor] = createSignal<number | null>(null);
  const [historyDraftBackup, setHistoryDraftBackup] = createSignal("");
  const [blockCursor, setBlockCursor] = createSignal(0);
  const [pendingMotion, setPendingMotion] = createSignal<"[" | "]" | "z" | null>(null);
  const [expandedWorkGroups, setExpandedWorkGroups] = createSignal<ReadonlySet<string>>(new Set());
  const [expandedPlans, setExpandedPlans] = createSignal<ReadonlySet<string>>(new Set());
  const [userInputStep, setUserInputStep] = createSignal(0);
  const [userInputDrafts, setUserInputDrafts] = createSignal<
    Record<string, PendingUserInputDraftAnswer>
  >({});
  const inFlightApprovalIds = new Set<string>();
  const inFlightUserInputIds = new Set<string>();

  const pendingApprovals = createMemo(() =>
    isLinkedReadOnly() ? [] : sortPendingApprovals(pendingRequests()?.approvals ?? []),
  );
  const pendingUserInputs = createMemo(() =>
    isLinkedReadOnly() ? [] : sortPendingUserInputs(pendingRequests()?.userInputs ?? []),
  );

  createEffect(() => {
    if (isLinkedReadOnly()) {
      setComposerFocused(false);
    }
  });
  const activePendingApproval = createMemo(() => pendingApprovals()[0] ?? null);
  const activePendingUserInput = createMemo(() => pendingUserInputs()[0] ?? null);
  const hasPendingApproval = () => hasLivePendingApproval(pendingApprovals());
  const hasResumableUserInput = () => canRespondToUserInput(activePendingUserInput());
  const isFindOpen = () => ui.appState.threadFindQuery() !== null;
  const isSurfaceInteractive = () =>
    isFocused() && ui.appState.overlay().kind === "none" && !showDetailsPopover();
  const [activeSecretInput, setActiveSecretInput] = createSignal<{
    readonly itemId: string;
    readonly fieldKey: string;
  } | null>(null);
  const isSecretInputActive = () => {
    const active = activeSecretInput();
    return active !== null && pendingSecretRequestItems().has(active.itemId);
  };
  const isComposerActive = () =>
    composerFocused() && !isFindOpen() && !hasResumableUserInput() && !isSecretInputActive();

  const activeUserInputScopeKey = createMemo(() =>
    userInputRequestScopeKey(threadRef(), activePendingUserInput()?.requestId),
  );
  createEffect(
    on(activeUserInputScopeKey, () => {
      setUserInputStep(0);
      setUserInputDrafts(createInitialUserInputDrafts(untrack(activePendingUserInput)));
    }),
  );
  const [triggerIndex, setTriggerIndex] = createSignal(0);
  const [triggerMenuArmed, setTriggerMenuArmed] = createSignal(false);
  const [dismissedTriggerKey, setDismissedTriggerKey] = createSignal<string | null>(null);
  const [secretDrafts, setSecretDrafts] = createSignal<
    Record<string, Readonly<Record<string, string>>>
  >({});
  const [secretRevealed, setSecretRevealed] = createSignal<Record<string, boolean>>({});
  const [secretErrors, setSecretErrors] = createSignal<Record<string, string>>({});
  const [secretSubmitting, setSecretSubmitting] = createSignal<ReadonlySet<string>>(new Set());
  const inFlightSecretIds = new Set<string>();
  const [scrolledAboveBottom, setScrolledAboveBottom] = createSignal(false);
  const [transcriptViewportHeight, setTranscriptViewportHeight] = createSignal<number | null>(null);
  let textareaRef: TextareaRenderable | undefined;
  let scrollboxRef: ScrollBoxRenderable | undefined;
  let suppressProgrammaticContentChange = false;

  const syncScrolledAboveBottom = () => {
    const sb = scrollboxRef;
    if (!sb || sb.isDestroyed) return;
    if (sb.viewport.height > 0 && untrack(transcriptViewportHeight) !== sb.viewport.height) {
      setTranscriptViewportHeight(sb.viewport.height);
    }
    const nextAbove = isTranscriptScrolledAboveBottom(
      sb.scrollTop,
      sb.scrollHeight,
      sb.viewport.height,
    );
    const wasAbove = untrack(scrolledAboveBottom);
    setScrolledAboveBottom(nextAbove);
    if (wasAbove && !nextAbove) {
      const len = untrack(timelineBlocks).length;
      if (len > 0) setBlockCursor(len - 1);
    }
  };

  const jumpTranscriptToLatest = () => {
    setBlockCursor(Math.max(0, untrack(timelineBlocks).length - 1));
    const sb = scrollboxRef;
    if (sb && !sb.isDestroyed) {
      sb.scrollTo(Infinity);
    }
    setScrolledAboveBottom(false);
  };

  const scrollTranscriptBy = (delta: number) => {
    scrollboxRef?.scrollBy(delta);
    syncScrolledAboveBottom();
  };

  const readComposerCursorIndex = (fallbackText: string): number => {
    const ta = textareaRef;
    if (!ta) return fallbackText.length;
    try {
      return ta.editBuffer.cellOffsetToStringIndex(ta.cursorOffset);
    } catch {
      return fallbackText.length;
    }
  };

  const syncTextareaCursorOffset = (ta: TextareaRenderable, index: number) => {
    try {
      ta.cursorOffset = ta.editBuffer.stringIndexToCellOffset(index);
    } catch {
      // Ignore cursor positioning errors if buffer is being torn down
    }
  };

  const applyComposerText = (next: string, cursorIndex?: number) => {
    const targetCursor = Math.max(0, Math.min(next.length, cursorIndex ?? next.length));
    setTriggerMenuArmed(false);
    // Mutate the textarea before updating appState draftTexts so the draft-sync effect
    // observes `plainText === saved` and does not call `setText` (which would wipe undo history).
    if (textareaRef) {
      suppressProgrammaticContentChange = true;
      try {
        if (textareaRef.plainText !== next) {
          textareaRef.replaceText(next);
        }
        syncTextareaCursorOffset(textareaRef, targetCursor);
      } finally {
        suppressProgrammaticContentChange = false;
      }
    }
    setComposerText(next);
    setComposerCursorIndex(targetCursor);
    ui.appState.setDraftText(draftKey(), next);
  };

  const activeEnvId = createMemo(() => threadRef()?.environmentId ?? ui.primaryEnvId());
  const isPinnedToForeignEnv = createMemo(() => {
    const envId = activeEnvId();
    const primary = ui.primaryEnvId();
    return Boolean(envId && primary && envId !== primary);
  });

  const activeCwd = createMemo(() => {
    const sh = scopedShell();
    if (sh) {
      return sh.thread.worktreePath ?? sh.project?.workspaceRoot ?? null;
    }
    const envId = activeEnvId();
    const draft = ui.appState.activeDraft();
    if (draft && (!envId || draft.environmentId === envId) && draft.worktreePath) {
      return draft.worktreePath;
    }
    const proj = ui.activeProject();
    if (proj && (!envId || proj.environmentId === envId)) {
      return proj.project.workspaceRoot;
    }
    return null;
  });

  const threadServerConfig = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const envId = activeEnvId();
      if (!envId || isLinkedReadOnly() || !ui.runtime.atoms.server?.configValueAtom) return null;
      return ui.runtime.atoms.server.configValueAtom(envId);
    },
    null,
  );

  const isPinnedToDifferentThread = createMemo(() => {
    if (isPinnedToForeignEnv()) return true;
    const ref = threadRef();
    if (!ref) return false;
    const globalActive = ui.appState.activeThread();
    return (
      globalActive === null ||
      globalActive.environmentId !== ref.environmentId ||
      globalActive.threadId !== ref.threadId
    );
  });

  const effectiveServerConfig = createMemo(
    () => threadServerConfig() ?? (isPinnedToForeignEnv() ? null : ui.activeServerConfig()),
  );

  const activeProvider = createMemo(() =>
    resolveActiveComposerProvider(
      effectiveServerConfig(),
      isPinnedToDifferentThread() ? null : ui.appState.selectedProvider(),
      scopedShell()?.thread.modelSelection?.instanceId ??
        effectiveProjection()?.thread.modelSelection?.instanceId,
      isPinnedToDifferentThread()
        ? (scopedShell()?.project ?? null)
        : (scopedShell()?.project ?? ui.activeProject()?.project ?? null),
    ),
  );

  // Keep the active provider's per-cwd skills/slashCommands workspace snapshot fresh on demand
  const providerSnapshotRefreshAtom = createMemo(() => {
    const envId = activeEnvId();
    const provider = activeProvider();
    const cwd = activeCwd();
    if (!envId || !provider || !cwd || !ui.runtime.atoms.providerWorkspaceSnapshotRefresh) {
      return null;
    }
    return ui.runtime.atoms.providerWorkspaceSnapshotRefresh({
      environmentId: envId,
      instanceId: provider.instanceId,
      cwd,
    });
  });

  const providerSnapshotRefreshState = useDynamicAtom<
    ProviderWorkspaceSnapshotRefreshState | undefined
  >(ui.runtime.registry, providerSnapshotRefreshAtom, undefined);

  const workspaceSkillsScanning = () =>
    isProviderWorkspaceSnapshotScanning(providerSnapshotRefreshState());

  const refreshProviderWorkspaceSnapshot = () => {
    const atom = providerSnapshotRefreshAtom();
    if (atom) {
      ui.runtime.registry.refresh(atom);
    }
  };

  // Live working-tree diff stat badge (`+add -del`) for statusline (OpenCode / Oh-My-Pi style)
  const vcsStatusRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const envId = activeEnvId();
      const dir = activeCwd();
      if (!envId || !dir || !ui.runtime.atoms.vcs?.status) return null;
      return ui.runtime.atoms.vcs.status({
        environmentId: envId,
        input: { cwd: dir, omitWorkingTreeFiles: true },
      });
    },
    AsyncResult.initial(),
  );

  const workingTreeDelta = createMemo(() => {
    const r = vcsStatusRes();
    if (r._tag !== "Success") return null;
    const wt = r.value.workingTree;
    if (wt.insertions === 0 && wt.deletions === 0) return null;
    return {
      insertions: wt.insertions,
      deletions: wt.deletions,
    };
  });

  // Live context window meter (Claude Code / OpenCode / Codex CLI style)
  const contextMeter = createMemo(() => {
    const proj = effectiveProjection();
    if (!proj) return null;
    const activeProviderThread =
      proj.providerThreads.find((pt) => pt.id === proj.thread.activeProviderThreadId) ?? null;
    const turns = keptProviderTurns(proj);
    const liveUsage = latestProviderTurnTokenUsage(turns, proj, activeProviderThread);
    const snap = deriveLatestContextWindowSnapshot(
      proj.visibleTurnItems,
      liveUsage,
      activeProviderThread,
    );
    if (!snap) return null;
    return buildContextMeter(snap.usedTokens, snap.maxTokens ?? null, snap.usedPercentage ?? null, 5);
  });

  // Cursor-aware inline trigger detection (`/` commands, `@` files/threads/projects, `$` skills).
  // Only armed on user text edits so pure cursor motion, draft restores, and history recall never
  // hijack Up/Down navigation.
  const detectedTrigger = createMemo(() =>
    triggerMenuArmed() ? detectComposerMenuTrigger(composerText(), composerCursorIndex()) : null,
  );

  const detectedTriggerTokenKey = createMemo(() => {
    const t = detectedTrigger();
    return t ? triggerDismissKey(t) : null;
  });

  const detectedTriggerQueryKey = createMemo(() => {
    const t = detectedTrigger();
    return t ? `${triggerDismissKey(t)}:${t.query}` : null;
  });

  createEffect(
    on(detectedTriggerTokenKey, (tokenKey) => {
      if (tokenKey === null) {
        setTriggerMenuArmed(false);
        setDismissedTriggerKey(null);
      } else if (dismissedTriggerKey() !== tokenKey) {
        setDismissedTriggerKey(null);
      }
      if (detectedTrigger()?.kind === "$") {
        refreshProviderWorkspaceSnapshot();
      }
    }),
  );

  createEffect(
    on(detectedTriggerQueryKey, () => {
      setTriggerIndex(0);
    }),
  );

  // Live workspace file search when typing `@...` in composer (OpenCode / Claude Code style)
  const activeAtQuery = createMemo<string | null>(() => {
    const t = detectedTrigger();
    return t?.kind === "@" ? t.query : null;
  });

  const atFileSearchRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const q = activeAtQuery();
      if (q === null) return null;
      const envId = activeEnvId();
      const dir = activeCwd();
      if (!envId || !dir || !ui.runtime.atoms.projects?.searchEntries) return null;
      return ui.runtime.atoms.projects.searchEntries({
        environmentId: envId,
        input: { cwd: dir, query: q, limit: 12 },
      });
    },
    AsyncResult.initial(),
  );

  // Keep shared modal mode in sync so SinglePaneShell & global leader chords know INSERT vs NORMAL
  createEffect(() => {
    ui.appState.setThreadMode(composerFocused() ? "insert" : "normal");
  });

  // Sync composer draft per thread key
  const draftKey = createMemo(
    () => threadRef()?.threadId ?? ui.appState.activeDraft()?.draftId ?? "global",
  );
  const composerScopeKey = createMemo(() =>
    composerScopeKeyForTarget(
      threadRef(),
      isPinnedPane() ? null : (ui.appState.activeDraft()?.draftId ?? null),
    ),
  );
  const scopedReplyQuote = () => ui.appState.getReplyQuote(composerScopeKey());
  const scopedComposerAttachments = () => ui.appState.getComposerAttachments(composerScopeKey());
  const quoteIntoComposer = (quote: string) => {
    ui.appState.setReplyQuoteForKey(composerScopeKey(), quote);
    setComposerFocused(true);
  };

  // Reset prompt history browsing and trigger menu ONLY when switching threads/drafts,
  // and immediately focus composer in INSERT mode when entering a draft route.
  createEffect(
    on(draftKey, () => {
      setHistoryCursor(null);
      setHistoryDraftBackup("");
      setTriggerMenuArmed(false);
      setDismissedTriggerKey(null);
      setActiveSecretInput(null);
      setSecretDrafts({});
      setSecretRevealed({});
      setSecretErrors({});
      setSecretSubmitting(new Set<string>());
      const nextFocused = resolveComposerFocusOnRouteChange({
        currentFocused: untrack(composerFocused),
        isDraftRoute:
          !untrack(isPinnedPane) &&
          untrack(threadRef) === null &&
          untrack(ui.appState.activeDraft) !== null,
        isLinkedReadOnly: untrack(isLinkedReadOnly),
      });
      if (nextFocused !== untrack(composerFocused)) {
        setComposerFocused(nextFocused);
      }
    }),
  );
  createEffect(() => {
    const key = draftKey();
    const saved = ui.appState.getDraftText(key);
    if (untrack(composerText) !== saved) {
      setTriggerMenuArmed(false);
      setComposerText(saved);
      setComposerCursorIndex(saved.length);
    }
    if (textareaRef && textareaRef.plainText !== saved) {
      suppressProgrammaticContentChange = true;
      try {
        textareaRef.setText(saved);
        syncTextareaCursorOffset(textareaRef, saved.length);
      } finally {
        suppressProgrammaticContentChange = false;
      }
    }
  });

  const syncsGlobalModes = () =>
    shouldSyncGlobalThreadModes({
      isPinnedPane: isPinnedPane(),
      isPinnedToDifferentThread: isPinnedToDifferentThread(),
    });

  const effectiveRuntimeMode = createMemo(() => {
    if (!syncsGlobalModes()) {
      return (
        scopedShell()?.thread.runtimeMode ??
        effectiveProjection()?.thread.runtimeMode ??
        "auto"
      );
    }
    return ui.appState.runtimeMode();
  });

  const effectiveInteractionMode = createMemo(() => {
    if (!syncsGlobalModes()) {
      return (
        scopedShell()?.thread.interactionMode ??
        effectiveProjection()?.thread.interactionMode ??
        "default"
      );
    }
    return ui.appState.interactionMode();
  });

  const effectiveWorktreePath = createMemo(
    () =>
      scopedShell()?.thread.worktreePath ??
      effectiveProjection()?.thread.worktreePath ??
      null,
  );

  // Sync runtimeMode/interactionMode from selected thread (only when not pinned to another thread)
  createEffect(() => {
    const sh = scopedShell();
    if (sh && syncsGlobalModes()) {
      ui.appState.setRuntimeMode(sh.thread.runtimeMode);
      ui.appState.setInteractionMode(sh.thread.interactionMode);
    }
  });

  const subagentsById = createMemo(
    () => new Map((effectiveProjection()?.subagents ?? []).map((s) => [s.id, s] as const)),
  );

  const subagentReachability = useSubagentReachability({
    threadEnvironmentId: () => threadRef()?.environmentId ?? null,
    linkedContext: () => {
      const via = linkedViaEnvId();
      const ref = threadRef();
      return via && ref ? { viaEnvironmentId: via, label: linkedLabel() ?? ref.environmentId } : null;
    },
    remoteEnvIds: () => {
      const wanted = new Set<EnvironmentId>();
      for (const s of subagentsById().values()) {
        if (s.remoteChild) wanted.add(s.remoteChild.environmentId);
      }
      for (const { item } of visibleItems()) {
        if (item.type === "subagent" && item.remoteChild) {
          wanted.add(item.remoteChild.environmentId);
        }
      }
      return [...wanted];
    },
  });

  const resolveSubagentShell = (
    item: Extract<
      OrchestrationV2ThreadProjection["visibleTurnItems"][number]["item"],
      { readonly type: "subagent" }
    >,
  ) => subagentReachability.resolveChildShell(item, subagentsById().get(item.subagentId));

  const resolveSubagentTarget = (
    item: Extract<
      OrchestrationV2ThreadProjection["visibleTurnItems"][number]["item"],
      { readonly type: "subagent" }
    >,
  ) => subagentReachability.resolveOpenTarget(item, subagentsById().get(item.subagentId));

  const timelineBlocks = createMemo(() => {
    const items = filterVisibleTimelineItems(visibleItems());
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
          if (item.type === "notification") {
            return (
              item.summary.toLowerCase().includes(q) ||
              (item.detail ?? "").toLowerCase().includes(q)
            );
          }
          if (item.type === "user_input_request") {
            const summary = summarizeUserInputRequestItem(item);
            return summary.entries.some(
              (entry) =>
                entry.question.toLowerCase().includes(q) ||
                (entry.answer ?? "").toLowerCase().includes(q),
            );
          }
          return false;
        })
      : items;
    return groupTimelineItems(filtered, { prefiltered: true });
  });

  const pendingSecretRequestItems = createMemo(() => {
    const map = new Map<string, SecretRequestItem>();
    if (isLinkedReadOnly()) return map;
    for (const entry of visibleItems()) {
      const item = entry.item;
      if (
        item.type === "secret_request" &&
        secretRequestDisplay(item, entry.visibility).kind === "pending"
      ) {
        map.set(item.id, item);
      }
    }
    return map;
  });

  const pruneRevealedForItems = (
    prev: Record<string, boolean>,
    shouldKeepItem: (itemId: string) => boolean,
  ): Record<string, boolean> => {
    let changed = false;
    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(prev)) {
      const sep = key.indexOf("\u0000");
      const itemId = sep === -1 ? key : key.slice(0, sep);
      if (shouldKeepItem(itemId)) {
        next[key] = value;
      } else {
        changed = true;
      }
    }
    return changed ? next : prev;
  };

  // Prune per-item secret drafts, reveal toggles, errors, and focus when a request leaves "pending"
  createEffect(() => {
    const pending = pendingSecretRequestItems();
    const active = untrack(activeSecretInput);
    if (active !== null && !pending.has(active.itemId)) {
      setActiveSecretInput(null);
    }
    setSecretDrafts((prev) => {
      let changed = false;
      const next: Record<string, Readonly<Record<string, string>>> = {};
      for (const [itemId, values] of Object.entries(prev)) {
        if (pending.has(itemId)) {
          next[itemId] = values;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    setSecretRevealed((prev) => pruneRevealedForItems(prev, (itemId) => pending.has(itemId)));
    setSecretErrors((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [itemId, err] of Object.entries(prev)) {
        if (pending.has(itemId)) {
          next[itemId] = err;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  });

  let secretStateDisposed = false;
  onCleanup(() => {
    secretStateDisposed = true;
    setActiveSecretInput(null);
    setSecretDrafts({});
    setSecretRevealed({});
    setSecretErrors({});
    setSecretSubmitting(new Set<string>());
    inFlightSecretIds.clear();
  });

  const scrollResetKey = createMemo(() => {
    const ref = threadRef();
    return ref ? threadKey(ref) : draftKey();
  });

  // Re-anchor transcript scroll and block cursor to bottom ONLY when switching threads/drafts
  createEffect(
    on(scrollResetKey, () => {
      jumpTranscriptToLatest();
    }),
  );

  // Clamp or follow tail block cursor cleanly when timeline grows/changes
  createEffect<{ readonly key: string; readonly len: number }>((prev) => {
    const len = timelineBlocks().length;
    const key = untrack(scrollResetKey);
    const prevLen = prev && prev.key === key ? prev.len : 0;
    setBlockCursor((cur) =>
      resolveBlockCursorOnTimelineChange({
        currentCursor: cur,
        prevLength: prevLen,
        nextLength: len,
        scrolledAboveBottom: untrack(scrolledAboveBottom),
      }),
    );
    return { key, len };
  });

  const openFocusedBlockFile = (): boolean => {
    const block = timelineBlocks()[blockCursor()];
    if (!block) return false;
    const ref = extractBlockFileRef(block);
    if (!ref) return false;
    const root =
      scopedShell()?.thread.worktreePath ?? ui.activeProject()?.project.workspaceRoot ?? null;
    const rel =
      root && path.isAbsolute(ref.path) && ref.path.startsWith(root)
        ? path.relative(root, ref.path)
        : ref.path;
    ui.appState.setSelectedFilePath(rel, root);
    void ui.openFileInEditor(ref.path, ref.line);
    ui.appState.pushToast(
      `Opening ${rel}${ref.line ? `:${ref.line}` : ""} in $EDITOR`,
      "info",
    );
    return true;
  };

  useSurfaceKeyContext("thread", () => {
    const findOpen = isFindOpen();
    const askActive = hasResumableUserInput();
    const secretActive = isSecretInputActive();
    const activeComposer = isComposerActive();
    return {
      active: isFocused(),
      threadFocus: isFocused() && !showDetailsPopover(),
      editableFocus:
        isFocused() &&
        !showDetailsPopover() &&
        (findOpen || activeComposer || askActive || secretActive),
      composerFocus: isFocused() && !showDetailsPopover() && activeComposer,
      composerEmpty: composerText().trim().length === 0,
      composerMenuOpen: isFocused() && !showDetailsPopover() && activeComposer && activeTrigger() !== null,
      normalMode:
        !showDetailsPopover() && !composerFocused() && !findOpen && !askActive && !secretActive,
      insertMode: !showDetailsPopover() && activeComposer,
      turnRunning: isRunning(),
    };
  });

  const editQueuedRun = (
    queued: NonNullable<ReturnType<typeof queueWorkflow>>["queuedRuns"][number] | undefined,
  ) => {
    if (isLinkedReadOnly()) return;
    const ref = threadRef();
    if (!ref) {
      ui.appState.pushToast("No queued follow-up message to edit", "info");
      return;
    }
    void executeEditQueuedRun({
      queued,
      cancel: (runId) =>
        runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.cancelQueuedRun, {
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, runId },
        }),
      onLoaded: (text) => {
        applyComposerText(text);
        setComposerFocused(true);
      },
      pushToast: ui.appState.pushToast,
    });
  };

  // React to global thread/composer commands dispatched via `appState.threadCommand` (surface-scoped)
  let lastThreadCmdSeq = untrack(() => ui.appState.threadCommand()?.seq ?? 0);
  createEffect(() => {
    const cmd = ui.appState.threadCommand();
    if (!cmd || cmd.seq === lastThreadCmdSeq) return;
    lastThreadCmdSeq = cmd.seq;
    if (cmd.targetSurfaceId !== ui.surface.id || !isFocused() || showDetailsPopover()) return;
    ui.appState.consumeThreadCommand(cmd.seq);

    const blocks = timelineBlocks();
    const total = blocks.length;
    switch (cmd.kind) {
      case "scrollTop":
        if (composerFocused()) return;
        setBlockCursor(0);
        scrollboxRef?.scrollTo(0);
        syncScrolledAboveBottom();
        return;
      case "scrollHalfDown": {
        if (composerFocused()) return;
        const half = Math.max(4, Math.floor(dims().height / 2));
        scrollTranscriptBy(half);
        if (total > 0) setBlockCursor((i) => Math.min(total - 1, i + 2));
        return;
      }
      case "scrollHalfUp": {
        if (composerFocused()) return;
        const half = Math.max(4, Math.floor(dims().height / 2));
        scrollTranscriptBy(-half);
        setBlockCursor((i) => Math.max(0, i - 2));
        return;
      }
      case "prevTurn":
        setBlockCursor((cur) => findNextBlockIndex(blocks, cur, -1, "turn"));
        scrollTranscriptBy(-6);
        return;
      case "nextTurn":
        setBlockCursor((cur) => findNextBlockIndex(blocks, cur, 1, "turn"));
        scrollTranscriptBy(6);
        return;
      case "goToFile":
        if (composerFocused()) return;
        if (!openFocusedBlockFile()) {
          void ui.dispatchCommand("files.toggle");
        }
        return;
      case "citeSelection": {
        const block = blocks[blockCursor()];
        const yanked = block ? extractBlockYankText(block) : null;
        if (!yanked) {
          ui.appState.pushToast("No focused block to cite", "info");
          return;
        }
        quoteIntoComposer(yanked.text.slice(0, 600));
        ui.appState.pushToast("Cited focused block into composer", "success");
        return;
      }
      case "sendAlternate": {
        const running = isRunning();
        const altSteer = running && ui.appState.preferences().followUpBehavior !== "steer";
        const altQueue = running && ui.appState.preferences().followUpBehavior === "steer";
        void handleSubmitPrompt({ steer: altSteer, queue: altQueue });
        return;
      }
      case "sendBackground":
        void handleSubmitPrompt({ queue: isRunning(), background: true });
        return;
      case "sendAndNewThread":
        void handleSubmitPrompt().then((ok) => {
          if (ok) void ui.dispatchCommand("chat.new");
        });
        return;
      case "sendAndNextThread":
        void handleSubmitPrompt().then((ok) => {
          if (ok) void ui.dispatchCommand("thread.next");
        });
        return;
      case "editQueuedMessage": {
        const wf = queueWorkflow();
        editQueuedRun(wf?.queuedRuns[wf.queuedRuns.length - 1]);
        return;
      }
    }
  });

  // Inline `@` (files/threads/projects), `$` (provider skills), and `/` trigger completions
  const activeTrigger = createMemo<{
    kind: ComposerTriggerKind;
    dismissKey: string;
    query: string;
    rangeStart: number;
    rangeEnd: number;
    emptyMessage?: string;
    scanning?: boolean;
    items: ReadonlyArray<ComposerTriggerItem>;
  } | null>(() => {
    const trig = detectedTrigger();
    if (!trig) return null;
    const dismissKey = triggerDismissKey(trig);
    if (dismissedTriggerKey() === dismissKey) return null;

    if (trig.kind === "/") {
      const q = trig.query.toLowerCase();
      const matched: Array<ComposerTriggerItem & { score: number }> = [];
      for (const s of SLASH_SUGGESTIONS) {
        const fm = q.length > 0 ? fuzzyMatch(q, s.cmd.slice(1)) : { score: 0, indices: [] };
        if (fm) {
          matched.push({
            label: s.cmd,
            insert: s.cmd,
            desc: s.desc,
            matchIndices: fm.indices.map((i) => i + 1),
            score: fm.score,
          });
        }
      }
      matched.sort((a, b) => b.score - a.score);
      if (matched.length > 0) {
        return {
          kind: "/",
          dismissKey,
          query: trig.query,
          rangeStart: trig.rangeStart,
          rangeEnd: trig.rangeEnd,
          items: matched,
        };
      }
      return null;
    }

    if (trig.kind === "$") {
      const skillItems = searchComposerSkills(activeProvider(), activeCwd(), trig.query);
      const scanning = workspaceSkillsScanning();
      return {
        kind: "$",
        dismissKey,
        query: trig.query,
        rangeStart: trig.rangeStart,
        rangeEnd: trig.rangeEnd,
        scanning,
        emptyMessage: scanning
          ? "Scanning skills…"
          : trig.query
            ? `No skills matching "${trig.query}"`
            : "No skills available for this provider",
        items: skillItems,
      };
    }

    if (trig.kind === "@") {
      const q = trig.query.trim();
      const candidates: Array<ComposerTriggerItem> = [];

      // 1. Live workspace files & directories first (OpenCode / Claude Code style)
      const fileRes = atFileSearchRes();
      if (fileRes._tag === "Success") {
        for (const entry of fileRes.value.entries.slice(0, 8)) {
          const icon = ui.fileIcon(entry.path, entry.kind === "directory");
          const prefix = icon.trim() ? `${icon} ` : "";
          const label = `${prefix}${entry.path}`;
          const fm = q ? fuzzyMatch(q, entry.path) : null;
          candidates.push({
            label,
            insert: `@${entry.path}`,
            desc: entry.kind === "directory" ? "dir" : "file",
            matchIndices: fm ? fm.indices.map((i) => i + prefix.length) : undefined,
          });
        }
      }

      // 2. Threads & projects as secondary `@` references
      for (const t of ui.listedThreads().slice(0, 12)) {
        const fm = q ? fuzzyMatch(q, t.thread.title) : { score: 0, indices: [] };
        if (fm) {
          candidates.push({
            label: `@${truncateText(t.thread.title, 36)}`,
            insert: `@thread:${t.thread.id}`,
            desc: t.project?.title ?? "thread",
            matchIndices: clampHighlightIndices(fm.indices, t.thread.title.length, 36, 1),
          });
        }
      }
      for (const p of ui.allProjects().slice(0, 8)) {
        const fm = q ? fuzzyMatch(q, p.project.title) : { score: 0, indices: [] };
        if (fm) {
          candidates.push({
            label: `@${p.project.title}`,
            insert: `@project:${p.project.workspaceRoot}`,
            desc: "project",
            matchIndices: fm.indices.map((i) => i + 1),
          });
        }
      }
      if (candidates.length > 0) {
        return {
          kind: "@",
          dismissKey,
          query: q,
          rangeStart: trig.rangeStart,
          rangeEnd: trig.rangeEnd,
          items: candidates.slice(0, 10),
        };
      }
    }
    return null;
  });

  const acceptTriggerItem = (
    trig: NonNullable<ReturnType<typeof activeTrigger>>,
    itemIndex: number,
  ) => {
    if (trig.items.length === 0) return;
    const chosen = trig.items[wrapTriggerIndex(itemIndex, trig.items.length)];
    if (!chosen) return;
    const cur = textareaRef ? textareaRef.plainText : composerText();
    const { text: nextText, cursor: nextCursor } = applyComposerTriggerReplacement(
      cur,
      trig.rangeStart,
      trig.rangeEnd,
      chosen.insert,
    );
    setDismissedTriggerKey(null);
    applyComposerText(nextText, nextCursor);
  };

  const clearComposerAfterSend = (key: string) => {
    setHistoryCursor(null);
    setHistoryDraftBackup("");
    setTriggerMenuArmed(false);
    setComposerText("");
    setComposerCursorIndex(0);
    setDismissedTriggerKey(null);
    ui.appState.setDraftText(key, "");
    if (textareaRef) {
      suppressProgrammaticContentChange = true;
      try {
        textareaRef.clear();
      } finally {
        suppressProgrammaticContentChange = false;
      }
    }
  };

  let submitInFlight = false;
  const handleSubmitPrompt = async (opts?: {
    steer?: boolean;
    queue?: boolean;
    background?: boolean;
  }): Promise<boolean> => {
    if (submitInFlight || isLinkedReadOnly()) return false;
    const text = textareaRef ? textareaRef.plainText : composerText();
    if (!text.trim()) return false;
    const key = draftKey();
    const ref = threadRef();
    submitInFlight = true;
    try {
      let shouldSteerAfterDecline = false;
      if (ref && !isLinkedReadOnly()) {
        const redirectRes = await resolvePendingApprovalsBeforePrompt(
          pendingApprovals(),
          text,
          (requestId, decision, feedback) =>
            runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.respondToApproval, {
              environmentId: ref.environmentId,
              input: {
                threadId: ref.threadId,
                requestId,
                decision,
                ...(feedback === undefined ? {} : { feedback }),
              },
            }),
        );
        if (redirectRes.outcome === "failed") {
          if (!redirectRes.interrupted) {
            ui.appState.pushToast(
              `Failed to decline pending approval: ${redirectRes.errorMessage}`,
              "error",
            );
          }
          return false;
        }
        if (redirectRes.outcome === "feedback_sent") {
          clearComposerAfterSend(key);
          jumpTranscriptToLatest();
          ui.appState.pushToast("Sent approval feedback", "info");
          return true;
        }
        shouldSteerAfterDecline = redirectRes.shouldSteer;
      }
      const ok = await ui.sendPrompt({
        text,
        steer: shouldSteerAfterDecline ? (opts?.queue ? opts?.steer : true) : opts?.steer,
        queue: opts?.queue,
        background: opts?.background,
        targetThread: isPinnedPane() ? ref : undefined,
        runtimeMode: effectiveRuntimeMode(),
        interactionMode: effectiveInteractionMode(),
      });
      if (ok) {
        clearComposerAfterSend(key);
        if (!isLocalUiSlashCommand(text)) {
          jumpTranscriptToLatest();
        }
      }
      return ok;
    } finally {
      submitInFlight = false;
    }
  };

  const handleApproval = async (
    approval: ThreadPendingApproval,
    decision: ProviderApprovalDecision,
  ): Promise<boolean> => {
    const ref = threadRef();
    if (!ref || isLinkedReadOnly()) return false;
    return executeApprovalResponse({
      approval,
      decision,
      inFlightIds: inFlightApprovalIds,
      execute: () =>
        runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.respondToApproval, {
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            requestId: approval.requestId,
            decision,
          },
        }),
      pushToast: ui.appState.pushToast,
    });
  };

  const handleSubmitUserInput = async (): Promise<boolean> => {
    const ref = threadRef();
    const req = activePendingUserInput();
    if (!ref || !req || isLinkedReadOnly()) return false;
    const scopeKeyAtCall = activeUserInputScopeKey();
    return executeUserInputSubmission({
      request: req,
      drafts: userInputDrafts(),
      scopeKeyAtCall,
      getCurrentScopeKey: activeUserInputScopeKey,
      inFlightIds: inFlightUserInputIds,
      execute: (answers) =>
        runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.respondToUserInput, {
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            requestId: req.requestId,
            answers,
          },
        }),
      onIncomplete: (index) => setUserInputStep(index),
      onReset: () => {
        setUserInputDrafts({});
        setUserInputStep(0);
      },
      pushToast: ui.appState.pushToast,
    });
  };

  const handleDismissUserInput = async (): Promise<boolean> => {
    const ref = threadRef();
    const req = activePendingUserInput();
    if (!ref || !req || isLinkedReadOnly()) return false;
    const scopeKeyAtCall = activeUserInputScopeKey();
    return executeUserInputDismissal({
      request: req,
      scopeKeyAtCall,
      getCurrentScopeKey: activeUserInputScopeKey,
      inFlightIds: inFlightUserInputIds,
      execute: () =>
        runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.dismissUserInput, {
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            requestId: req.requestId,
          },
        }),
      onReset: () => {
        setUserInputDrafts({});
        setUserInputStep(0);
      },
      pushToast: ui.appState.pushToast,
    });
  };

  const presentedThread = createMemo(() => {
    const sh = scopedShell();
    return sh ? ui.presentThread(sh) : null;
  });

  const pendingBackgroundTasks = createMemo(() =>
    deriveThreadPendingBackgroundTasks(effectiveProjection(), presentedThread()),
  );

  const isRunning = () => isThreadExecutionRunning(presentedThread(), effectiveProjection());

  const statusBadge = createMemo(() => {
    const sh = scopedShell();
    return sh ? ui.resolveThreadBadge(sh) : null;
  });

  const isHeaderSpinning = createMemo(() => {
    const b = statusBadge();
    return b !== null && isThreadStatusSpinning(b.kind);
  });

  const isDisconnected = createMemo(() => {
    const b = statusBadge();
    return b !== null && isThreadStatusConnectionPhase(b.kind);
  });

  const isLiveRunning = createMemo(() =>
    isThreadExecutionLiveRunning({
      presented: presentedThread(),
      projection: effectiveProjection(),
      nowMs: ui.snoozeWakeClock(),
    }),
  );

  const canSteer = createMemo(() =>
    canThreadSteerActiveRun(effectiveProjection(), presentedThread()),
  );

  const canForceStop = createMemo(
    () => effectiveServerConfig()?.environment?.capabilities?.threadForceStop === true,
  );

  const hasActiveTimelineWork = createMemo(() => {
    for (const block of timelineBlocks()) {
      if (block.kind === "work-group") {
        if (isWorkGroupActive(block.items)) return true;
        continue;
      }
      const item = block.entry.item;
      if (item.type === "assistant_message" && isOrchestrationV2WorkActive(item.status)) {
        return true;
      }
      if (item.type === "subagent") {
        const projected = subagentsById().get(item.subagentId);
        const effectiveStatus = resolveSubagentEffectiveStatus(
          item,
          projected,
          resolveSubagentShell(item),
        );
        if (isActiveSubagentStatus(effectiveStatus)) return true;
      }
    }
    return false;
  });

  const spinner = useSpinnerFrame(
    () => !isDisconnected() && (isRunning() || isHeaderSpinning() || hasActiveTimelineWork()),
  );

  const currentBgStopRequest = createMemo(() => {
    const ref = threadRef();
    return ref ? ui.appState.getBackgroundWorkStopRequest(threadKey(ref)) : null;
  });

  const hasPendingBgStop = createMemo(() => {
    if (isDisconnected()) return false;
    const ref = threadRef();
    if (!ref) return false;
    return isBackgroundStopActive(
      currentBgStopRequest(),
      threadKey(ref),
      pendingBackgroundTasks(),
      Date.now(),
    );
  });

  const nowClock = useElapsedClock(() => isLiveRunning() || hasPendingBgStop());

  // Prune finished or expired background-work stop requests so useElapsedClock drops to 0 when idle
  createEffect(() => {
    const ref = threadRef();
    const req = currentBgStopRequest();
    if (!ref || !req) return;
    const key = threadKey(ref);
    const effectiveNowMs = Math.max(nowClock(), Date.now());
    if (!isBackgroundStopActive(req, key, pendingBackgroundTasks(), effectiveNowMs)) {
      ui.appState.setBackgroundWorkStopRequest(key, null);
    }
  });

  const stopIndicator = createMemo(() => {
    const ref = threadRef();
    return deriveStopIndicator({
      runStop: effectiveRunStop(),
      canForceStop: canForceStop(),
      backgroundStopRequest: currentBgStopRequest(),
      threadKey: ref ? threadKey(ref) : null,
      pendingBackgroundTasks: pendingBackgroundTasks(),
      nowMs: Math.max(nowClock(), Date.now()),
      isLiveRunning: isLiveRunning(),
    });
  });

  const confirmTimelineCheckpointRevert = (checkpointId: string, scopeId?: string) => {
    if (isLinkedReadOnly()) return;
    const ref = threadRef();
    if (!ref) return;
    const eligibility = resolveTimelineCheckpointEligibility({
      projection: effectiveProjection(),
      checkpointId,
      scopeId,
      worktreePath: effectiveWorktreePath(),
      isRunning: isRunning(),
    });
    void ui.confirmAndRevertCheckpoint(ref, eligibility);
  };

  const elapsedLabel = createMemo(() => {
    if (!isLiveRunning()) return "";
    const started = scopedShell()?.thread.activityRunStartedAt;
    if (!started) return "running";
    const diff = Math.max(0, nowClock() - DateTime.toEpochMillis(started));
    return formatDuration(diff);
  });

  const effectiveModelSelection = createMemo(() => {
    if (isPinnedToDifferentThread()) {
      return resolveEffectiveModelSelection({
        config: effectiveServerConfig(),
        project: scopedShell()?.project ?? null,
        existingSelection:
          scopedShell()?.thread.modelSelection ??
          effectiveProjection()?.thread.modelSelection ??
          null,
      });
    }
    return ui.resolvedModelSelection();
  });

  const activeModelLabel = createMemo(() => {
    const hasThread = Boolean(scopedShell() || effectiveProjection());
    if (!hasThread && !ui.appState.selectedModel() && !effectiveServerConfig()) return "default";
    return effectiveModelSelection().model;
  });

  const activeEffortLabel = createMemo(() =>
    extractSelectionEffortLabel(
      effectiveModelSelection(),
      isPinnedToDifferentThread() ? null : ui.appState.selectedEffort(),
      effectiveServerConfig(),
    ),
  );

  const effectiveWorkspaceMode = createMemo<WorkspaceMode>(() => {
    const sh = scopedShell();
    if (sh) return sh.thread.worktreePath ? "worktree" : "local";
    return resolveEffectiveWorkspaceMode({
      draftMode: ui.appState.activeDraft()?.workspaceMode ?? null,
      workspaceModeExplicit: ui.appState.workspaceModeExplicit(),
      workspaceMode: ui.appState.workspaceMode(),
      config: effectiveServerConfig(),
      project: ui.activeProject()?.project ?? null,
      localFallback: ui.appState.preferences().defaultWorkspaceMode,
    });
  });

  const workspaceBadgeIcon = () =>
    effectiveWorkspaceMode() === "worktree" ? ui.icons().worktree : ui.icons().branch;

  const toggleAllWorkGroups = (force?: "expand" | "collapse") => {
    const allKeys = timelineBlocks()
      .filter((b): b is Extract<TimelineBlock, { kind: "work-group" }> => b.kind === "work-group")
      .map((b) => b.key);
    setExpandedWorkGroups((prev) => {
      if (force === "collapse") return new Set<string>();
      if (force === "expand") return new Set<string>(allKeys);
      return prev.size > 0 ? new Set<string>() : new Set<string>(allKeys);
    });
  };

  const toggleBlockFold = (block: TimelineBlock | undefined) => {
    if (!block) return;
    if (block.kind === "work-group") {
      setExpandedWorkGroups((prev) => {
        const next = new Set(prev);
        if (next.has(block.key)) next.delete(block.key);
        else next.add(block.key);
        return next;
      });
      return;
    }
    const item = block.entry.item;
    if (item.type === "proposed_plan") {
      setExpandedPlans((prev) => {
        const next = new Set(prev);
        if (next.has(item.id)) next.delete(item.id);
        else next.add(item.id);
        return next;
      });
      return;
    }
    if (item.type === "subagent") {
      const target = resolveSubagentTarget(item);
      if (!target) return;
      subagentReachability.openSubagentTarget(target, item.driver);
      return;
    }
    if (
      item.type === "secret_request" &&
      !isLinkedReadOnly() &&
      secretRequestDisplay(item, block.entry.visibility).kind === "pending"
    ) {
      const firstInput = secretRequestInputs(item)[0];
      if (firstInput) {
        setComposerFocused(false);
        setActiveSecretInput({ itemId: item.id, fieldKey: firstInput.key });
      }
    }
  };

  const secretFieldRevealKey = (itemId: string, fieldKey: string) => `${itemId}\u0000${fieldKey}`;

  const getSecretItemValues = (itemId: string): Readonly<Record<string, string>> =>
    secretDrafts()[itemId] ?? {};

  const setSecretFieldValue = (itemId: string, fieldKey: string, value: string) => {
    setSecretDrafts((prev) => ({
      ...prev,
      [itemId]: { ...prev[itemId], [fieldKey]: value },
    }));
    setSecretErrors((prev) => {
      if (!(itemId in prev)) return prev;
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
  };

  const isSecretFieldRevealed = (itemId: string, fieldKey: string): boolean =>
    Boolean(secretRevealed()[secretFieldRevealKey(itemId, fieldKey)]);

  const toggleSecretFieldRevealed = (itemId: string, fieldKey: string) => {
    const key = secretFieldRevealKey(itemId, fieldKey);
    setSecretRevealed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const findPendingSecretRequestItem = (itemId: string): SecretRequestItem | null =>
    pendingSecretRequestItems().get(itemId) ?? null;

  const clearSecretItemState = (itemId: string) => {
    setSecretDrafts((prev) => {
      if (!(itemId in prev)) return prev;
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    setSecretRevealed((prev) => pruneRevealedForItems(prev, (id) => id !== itemId));
    setSecretErrors((prev) => {
      if (!(itemId in prev)) return prev;
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
    if (activeSecretInput()?.itemId === itemId) {
      setActiveSecretInput(null);
    }
  };

  const submitSecretRequestAnswer = async (
    item: SecretRequestItem,
    reply: SecretRequestReply,
  ) => {
    const ref = threadRef();
    if (!ref || isLinkedReadOnly() || inFlightSecretIds.has(item.id)) return;
    const draftScopeAtCall = draftKey();
    setSecretErrors((prev) => {
      if (!(item.id in prev)) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    setSecretSubmitting((prev) => {
      const next = new Set(prev);
      next.add(item.id);
      return next;
    });
    try {
      const res = await executeSecretRequestAnswer({
        item,
        reply,
        inFlightIds: inFlightSecretIds,
        execute: (payload) =>
          runAtomCommand(
            ui.runtime.registry,
            ui.runtime.atoms.server.answerSecretRequest,
            { environmentId: ref.environmentId, input: payload },
            { reportFailure: false, reportDefect: false },
          ),
        onSuccess: () => {
          if (!secretStateDisposed && draftKey() === draftScopeAtCall) {
            clearSecretItemState(item.id);
          }
        },
        pushToast: ui.appState.pushToast,
      });
      if (
        !secretStateDisposed &&
        !res.ok &&
        res.errorMessage &&
        draftKey() === draftScopeAtCall &&
        pendingSecretRequestItems().has(item.id)
      ) {
        setSecretErrors((prev) => ({ ...prev, [item.id]: res.errorMessage! }));
      }
    } finally {
      if (!secretStateDisposed) {
        setSecretSubmitting((prev) => {
          if (!prev.has(item.id)) return prev;
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      }
    }
  };

  const pasteDecoder = new TextDecoder();
  usePaste((event) => {
    if (event.defaultPrevented || !isSurfaceInteractive()) return;
    const active = activeSecretInput();
    if (!active) return;
    const item = findPendingSecretRequestItem(active.itemId);
    if (!item) {
      setActiveSecretInput(null);
      return;
    }
    if (secretSubmitting().has(item.id)) {
      event.preventDefault();
      return;
    }
    const field = secretRequestInputs(item).find((f) => f.key === active.fieldKey);
    if (!field || !field.secret || isSecretFieldRevealed(item.id, field.key)) return;
    const pasted = pasteDecoder.decode(event.bytes).replace(/[\r\n]+/g, "");
    if (!pasted) return;
    event.preventDefault();
    const current = secretRequestValue(getSecretItemValues(item.id), field.key);
    setSecretFieldValue(item.id, field.key, current + pasted);
  });

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isSurfaceInteractive()) return;

    // Isolate all keys while Find-in-Thread bar (`Ctrl+F`) is open
    const findAction = routeFindInThreadKey(isFindOpen(), key);
    if (findAction !== null) {
      if (findAction.kind === "close") {
        key.preventDefault();
        ui.appState.setThreadFindQuery(null);
      }
      return;
    }

    // Isolate keys while a pending secret_request field is focused
    const activeSecret = activeSecretInput();
    if (activeSecret !== null) {
      const secretItem = findPendingSecretRequestItem(activeSecret.itemId);
      if (!secretItem) {
        setActiveSecretInput(null);
      } else {
        const fields = secretRequestInputs(secretItem);
        const fieldIdx = Math.max(
          0,
          fields.findIndex((f) => f.key === activeSecret.fieldKey),
        );
        const activeField = fields[fieldIdx];
        const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
        const itemSubmitting = secretSubmitting().has(secretItem.id);
        if (noModifiers && key.name === "escape") {
          key.preventDefault();
          setActiveSecretInput(null);
          return;
        }
        if (noModifiers && key.name === "tab" && fields.length > 1) {
          key.preventDefault();
          if (!itemSubmitting) {
            const delta = key.shift ? -1 : 1;
            const nextField = fields[(fieldIdx + delta + fields.length) % fields.length]!;
            setActiveSecretInput({ itemId: secretItem.id, fieldKey: nextField.key });
          }
          return;
        }
        if (noModifiers && key.name === "return") {
          key.preventDefault();
          if (itemSubmitting) return;
          if (fieldIdx + 1 < fields.length) {
            setActiveSecretInput({
              itemId: secretItem.id,
              fieldKey: fields[fieldIdx + 1]!.key,
            });
          } else {
            void submitSecretRequestAnswer(secretItem, {
              type: "save",
              values: getSecretItemValues(secretItem.id),
            });
          }
          return;
        }
        if (activeField && activeField.secret && !isSecretFieldRevealed(secretItem.id, activeField.key)) {
          key.preventDefault();
          if (itemSubmitting) return;
          const current = secretRequestValue(getSecretItemValues(secretItem.id), activeField.key);
          if (noModifiers && key.name === "backspace") {
            const chars = Array.from(current);
            if (chars.length > 0) {
              setSecretFieldValue(secretItem.id, activeField.key, chars.slice(0, -1).join(""));
            }
          } else if (key.ctrl && !key.option && !key.meta && !key.super && key.name === "u") {
            if (current.length > 0) {
              setSecretFieldValue(secretItem.id, activeField.key, "");
            }
          } else if (
            noModifiers &&
            key.sequence &&
            key.sequence.length > 0 &&
            Array.from(key.sequence).every((ch) => {
              const code = ch.codePointAt(0) ?? 0;
              return code >= 0x20 && code !== 0x7f;
            })
          ) {
            setSecretFieldValue(secretItem.id, activeField.key, current + key.sequence);
          }
          return;
        }
        if (itemSubmitting) {
          key.preventDefault();
          return;
        }
        // Unmasked TextInput handles its own typing/editing keys directly.
        return;
      }
    }

    // Ctrl+O toggles all work groups in either INSERT or NORMAL mode
    if (key.ctrl && !key.option && !key.shift && key.name === "o") {
      key.preventDefault();
      toggleAllWorkGroups();
      return;
    }

    // Ctrl+G in composer opens current draft in $VISUAL / $EDITOR
    if (!isLinkedReadOnly() && key.ctrl && !key.option && !key.shift && key.name === "g") {
      key.preventDefault();
      const curText = textareaRef ? textareaRef.plainText : composerText();
      const keyForDraft = draftKey();
      void ui.editDraftInExternalEditor(curText, (nextText) => {
        if (draftKey() === keyForDraft) {
          applyComposerText(nextText);
        } else {
          ui.appState.setDraftText(keyForDraft, nextText);
        }
      });
      return;
    }

    // Pending approvals single-key Chords when composer is inactive or empty
    const firstApproval = activePendingApproval();
    if (
      firstApproval &&
      isApprovalLive(firstApproval) &&
      (!isComposerActive() || composerText().trim().length === 0)
    ) {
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

    // Pending user input (`ask_question`) full keyboard routing
    const firstUserInput = activePendingUserInput();
    const askAction = routeAskQuestionKey({
      request: firstUserInput,
      step: userInputStep(),
      key,
    });
    if (askAction !== null && firstUserInput) {
      key.preventDefault();
      switch (askAction.kind) {
        case "select_option": {
          const q = firstUserInput.questions[askAction.questionIndex];
          const opt = q?.options[askAction.optionIndex];
          if (q && opt) {
            setUserInputDrafts((prev) => toggleUserInputOption(q, prev, opt));
            if (askAction.nextStep !== userInputStep()) {
              setUserInputStep(askAction.nextStep);
            }
          }
          return;
        }
        case "step":
          setUserInputStep(askAction.nextStep);
          return;
        case "scroll": {
          const total = timelineBlocks().length;
          if (askAction.direction === "down") {
            if (total > 0) setBlockCursor((i) => Math.min(total - 1, i + 1));
            scrollTranscriptBy(3);
          } else if (askAction.direction === "up") {
            setBlockCursor((i) => Math.max(0, i - 1));
            scrollTranscriptBy(-3);
          } else {
            jumpTranscriptToLatest();
          }
          return;
        }
        case "submit":
          void handleSubmitUserInput();
          return;
        case "dismiss":
          void handleDismissUserInput();
          return;
        case "consume":
          return;
      }
    }

    // Inline @ / $ / / trigger completion navigation
    const trig = activeTrigger();
    if (trig && isComposerActive()) {
      if (key.name === "escape" && !key.ctrl && !key.option && !key.meta && !key.super) {
        key.preventDefault();
        setDismissedTriggerKey(trig.dismissKey);
        return;
      }
      if (trig.items.length > 0) {
        if (
          (key.name === "down" && !key.ctrl && !key.option && !key.meta && !key.shift && !key.super) ||
          (key.ctrl && !key.option && !key.meta && !key.shift && !key.super && key.name === "n")
        ) {
          key.preventDefault();
          setTriggerIndex((i) => wrapTriggerIndex(i + 1, trig.items.length));
          return;
        }
        if (
          (key.name === "up" && !key.ctrl && !key.option && !key.meta && !key.shift && !key.super) ||
          (key.ctrl && !key.option && !key.meta && !key.shift && !key.super && key.name === "p")
        ) {
          key.preventDefault();
          setTriggerIndex((i) => wrapTriggerIndex(i - 1, trig.items.length));
          return;
        }
        const isTab = key.name === "tab";
        const isEnter = key.name === "return" || key.name === "kpenter";
        if (
          (isTab || isEnter) &&
          !key.ctrl &&
          !key.option &&
          !key.meta &&
          !key.super &&
          !key.shift
        ) {
          const chosen = trig.items[wrapTriggerIndex(triggerIndex(), trig.items.length)];
          // Preserve single-Enter execution for `/` commands and exact trailing `@` mentions
          if (isEnter && trig.kind === "/") {
            return;
          }
          if (isEnter && trig.kind === "@" && chosen) {
            const typedToken = (textareaRef ? textareaRef.plainText : composerText()).slice(
              trig.rangeStart,
              trig.rangeEnd,
            );
            if (typedToken === chosen.insert) {
              return;
            }
          }
          key.preventDefault();
          acceptTriggerItem(trig, triggerIndex());
          return;
        }
      }
    }

    // Composer Prompt History Recall (Up on empty or row 0 while browsing; Down on last row)
    if (
      isComposerActive() &&
      !trig &&
      !key.ctrl &&
      !key.option &&
      !key.meta &&
      !key.super &&
      !key.shift
    ) {
      const history = ui.appState.promptHistory();
      const row = textareaRef?.logicalCursor.row ?? 0;
      const lastRow = Math.max(0, (textareaRef?.lineCount ?? 1) - 1);
      if (
        key.name === "up" &&
        history.length > 0 &&
        (composerText().length === 0 || (historyCursor() !== null && row === 0))
      ) {
        key.preventDefault();
        const cur = historyCursor();
        if (cur === null) {
          setHistoryDraftBackup(composerText());
          const nextIdx = history.length - 1;
          setHistoryCursor(nextIdx);
          applyComposerText(history[nextIdx]!);
        } else if (cur > 0) {
          const nextIdx = cur - 1;
          setHistoryCursor(nextIdx);
          applyComposerText(history[nextIdx]!);
        }
        return;
      }
      if (key.name === "down" && historyCursor() !== null && row >= lastRow) {
        key.preventDefault();
        const cur = historyCursor()!;
        if (cur + 1 < history.length) {
          const nextIdx = cur + 1;
          setHistoryCursor(nextIdx);
          applyComposerText(history[nextIdx]!);
        } else {
          setHistoryCursor(null);
          applyComposerText(historyDraftBackup());
        }
        return;
      }
    }

    // Esc: clear pending motion, enter NORMAL mode from INSERT, or stop run when running in NORMAL
    if (key.name === "escape") {
      key.preventDefault();
      if (pendingMotion() !== null) {
        setPendingMotion(null);
        return;
      }
      if (composerFocused()) {
        setComposerFocused(false);
        setBlockCursor(Math.max(0, timelineBlocks().length - 1));
      } else if (!isLinkedReadOnly() && (isRunning() || stopIndicator().canStop)) {
        void ui.dispatchCommand("thread.stop", {
          targetThread: isPinnedPane() ? threadRef() : undefined,
        });
      }
      return;
    }

    // Ctrl+Enter: steer immediately when running
    if (key.name === "return" && key.ctrl) {
      key.preventDefault();
      void handleSubmitPrompt({ steer: true });
      return;
    }

    // ─── NORMAL MODE (Transcript Block Cursor & Vim Navigation) ───
    if (!composerFocused()) {
      const blocks = timelineBlocks();
      const total = blocks.length;
      const motion = pendingMotion();

      // Complete 2-key motions: `[[`, `]]`, `[t`, `]t`, `za`, `zM`, `zR`
      if (motion !== null) {
        setPendingMotion(null);
        key.preventDefault();
        if (motion === "]" && key.name === "]") {
          setBlockCursor((cur) => findNextBlockIndex(blocks, cur, 1, "turn"));
          scrollTranscriptBy(6);
          return;
        }
        if (motion === "[" && key.name === "[") {
          setBlockCursor((cur) => findNextBlockIndex(blocks, cur, -1, "turn"));
          scrollTranscriptBy(-6);
          return;
        }
        if (motion === "]" && key.name === "t") {
          setBlockCursor((cur) => findNextBlockIndex(blocks, cur, 1, "work-group"));
          scrollTranscriptBy(4);
          return;
        }
        if (motion === "[" && key.name === "t") {
          setBlockCursor((cur) => findNextBlockIndex(blocks, cur, -1, "work-group"));
          scrollTranscriptBy(-4);
          return;
        }
        if (motion === "z" && key.name === "a") {
          toggleBlockFold(blocks[blockCursor()]);
          return;
        }
        if (motion === "z" && key.name === "m" && key.shift) {
          toggleAllWorkGroups("collapse");
          ui.appState.pushToast("Folded all work logs", "info");
          return;
        }
        if (motion === "z" && key.name === "r" && key.shift) {
          toggleAllWorkGroups("expand");
          ui.appState.pushToast("Unfolded all work logs", "info");
          return;
        }
        return;
      }

      // Return to INSERT mode
      if (!key.ctrl && !key.option && (key.name === "i" || key.name === "a")) {
        key.preventDefault();
        if (!isLinkedReadOnly()) {
          setComposerFocused(true);
        }
        return;
      }

      // Start 2-key Vim motions
      if (!key.ctrl && !key.option && (key.name === "[" || key.name === "]" || key.name === "z")) {
        key.preventDefault();
        setPendingMotion(key.name);
        return;
      }

      // Stepping & scrolling: j/k, Down/Up, Ctrl+d/Ctrl+u, G
      if (!key.ctrl && !key.option && (key.name === "j" || key.name === "down")) {
        key.preventDefault();
        if (total > 0) setBlockCursor((i) => Math.min(total - 1, i + 1));
        scrollTranscriptBy(3);
        return;
      }
      if (!key.ctrl && !key.option && (key.name === "k" || key.name === "up")) {
        key.preventDefault();
        setBlockCursor((i) => Math.max(0, i - 1));
        scrollTranscriptBy(-3);
        return;
      }
      if (!key.ctrl && !key.option && key.name === "g" && key.shift) {
        key.preventDefault();
        jumpTranscriptToLatest();
        return;
      }

      // Enter toggles fold on focused work-group/plan or opens subagent
      if (key.name === "return" && !key.ctrl && !key.option) {
        key.preventDefault();
        toggleBlockFold(blocks[blockCursor()]);
        return;
      }

      // `w` quick toggle all work logs
      if (!key.ctrl && !key.option && key.name === "w") {
        key.preventDefault();
        toggleAllWorkGroups();
        return;
      }

      // Contextual block actions: y (yank), r (reply/quote), u (undo/revert), o (open file)
      const focusedBlock = blocks[blockCursor()];
      if (!key.ctrl && !key.option && key.name === "y" && focusedBlock) {
        key.preventDefault();
        const yanked = extractBlockYankText(focusedBlock);
        if (yanked) {
          ui.copyToClipboard(yanked.text, yanked.label);
        } else {
          ui.appState.pushToast("Nothing yankable in focused block", "info");
        }
        return;
      }
      if (!key.ctrl && !key.option && key.name === "r" && focusedBlock) {
        key.preventDefault();
        if (isLinkedReadOnly()) return;
        if (focusedBlock.kind === "item") {
          const it = focusedBlock.entry.item;
          const raw =
            it.type === "assistant_message" || it.type === "user_message"
              ? it.text
              : it.type === "proposed_plan"
                ? (it.markdown ?? "")
                : "";
          if (raw) {
            quoteIntoComposer(truncateText(raw.replace(/\s+/g, " "), 120));
            ui.appState.pushToast("Quoted focused turn", "info");
          }
        }
        return;
      }
      if (!key.ctrl && !key.option && key.name === "u") {
        key.preventDefault();
        if (isLinkedReadOnly()) return;
        if (
          focusedBlock?.kind === "item" &&
          focusedBlock.entry.item.type === "checkpoint"
        ) {
          const cp = focusedBlock.entry.item;
          confirmTimelineCheckpointRevert(cp.checkpointId, cp.scopeId);
        } else {
          void ui.dispatchCommand("thread.undo", {
            targetThread: isPinnedPane() ? threadRef() : undefined,
          });
        }
        return;
      }
      if (!key.ctrl && !key.option && key.name === "o") {
        key.preventDefault();
        if (!openFocusedBlockFile()) {
          // Fall back to opening focused subagent or entering INSERT
          if (
            focusedBlock?.kind === "item" &&
            focusedBlock.entry.item.type === "subagent" &&
            resolveSubagentTarget(focusedBlock.entry.item)
          ) {
            toggleBlockFold(focusedBlock);
          } else if (!isLinkedReadOnly()) {
            setComposerFocused(true);
          }
        }
        return;
      }
    }
  });

  const headerProjectTitle = () =>
    isLinkedReadOnly()
      ? (linkedLabel() ?? "Linked")
      : (scopedShell()?.project?.title ?? ui.activeProject()?.project.title ?? "T3 Code");
  const headerThreadTitle = () =>
    isLinkedReadOnly()
      ? (linkedProjection()?.thread.title ?? "Linked thread")
      : (scopedShell()?.thread.title ??
          effectiveProjection()?.thread.title ??
          (ui.appState.activeDraft() ? "New thread" : "Select a thread"));
  const branchBadge = () => {
    const sh = scopedShell();
    if (sh) return sh.thread.branch ?? null;
    const proj = effectiveProjection();
    if (proj) return proj.thread.branch ?? null;
    const draft = ui.appState.activeDraft();
    return draft ? draft.baseBranch : ui.appState.baseBranch();
  };
  const isSettled = () => {
    const t = scopedShell()?.thread;
    return Boolean(t && isThreadSettled(t));
  };

  const paneWidth = usePaneWidth();

  const composerLines = createMemo(() =>
    computeComposerLines(composerText(), Math.max(20, paneWidth() - 6), 8),
  );

  // Enter sends & Shift+Enter (plus Alt+Enter / Ctrl+J fallback) inserts newline when sendOnEnter is enabled
  const composerKeyBindings = createMemo<KeyBinding[]>(() =>
    ui.appState.preferences().sendOnEnter
      ? [
          { name: "return", action: "submit" },
          { name: "kpenter", action: "submit" },
          { name: "return", shift: true, action: "newline" },
          { name: "kpenter", shift: true, action: "newline" },
          { name: "return", meta: true, action: "newline" },
          { name: "kpenter", meta: true, action: "newline" },
          { name: "linefeed", action: "newline" },
        ]
      : [
          { name: "return", action: "newline" },
          { name: "kpenter", action: "newline" },
          { name: "return", meta: true, action: "submit" },
          { name: "kpenter", meta: true, action: "submit" },
        ],
  );

  const isStreamingActive = () => isLiveRunning() || hasActiveTimelineWork();
  const jumpPillColor = () => (isStreamingActive() ? ui.theme().semantic.info : c().accent);

  const isModeBadgeFocused = () => {
    if (!props.standalone) return isFocused();
    if (!ui.surfaceManager.isNativeSplitMode) return true;
    const focusedId = ui.appState.focusedSurfaceId();
    return focusedId === null || focusedId === ui.surface.id;
  };
  const modePill = createMemo(() =>
    resolveThreadModePill({
      focused: isModeBadgeFocused(),
      hasLiveApproval: hasPendingApproval(),
      hasResumableUserInput: hasResumableUserInput(),
      composerFocused: composerFocused(),
      pendingMotion: pendingMotion(),
    }),
  );
  const modePillLabel = () => modePill().label;
  const modePillBg = () => {
    const tone = modePill().tone;
    return tone === "unfocused" ? c().surfaceRaised : toneColor(ui.theme(), tone);
  };
  const modePillFg = () =>
    modePill().tone === "unfocused" ? c().textMuted : c().accentSurfaceForeground;

  const envLabel = () => {
    const id = threadRef()?.environmentId ?? ui.primaryEnvId();
    return id ? (ui.environmentLabels().get(id) ?? id) : "";
  };

  const compactHeader = () => ui.compactChrome() || dims().height < 20;

  const headerVisible = () => !(ui.compactChrome() && dims().height < 12);

  const headerLayout = createMemo(() => {
    const icons = ui.icons();
    const badge = statusBadge();
    return computeThreadHeaderLayout({
      paneWidth: paneWidth(),
      projectTitle: headerProjectTitle(),
      threadTitle: headerThreadTitle(),
      statusIcon: badge ? badge.icon : null,
      diffLabel: `${icons.diff} Diff`,
      filesLabel: `${icons.files} Files`,
      termLabel: `${icons.terminal} Term`,
      infoLabel: `${icons.info} Info`,
    });
  });

  const jumpPillBottom = createMemo(() => {
    const topChromeRows = (headerVisible() ? 1 : 0) + (isFindOpen() ? 1 : 0);
    return computeJumpToLatestBottomOffset({
      toastCount: ui.appState.toasts().length,
      composerLines: composerLines(),
      isLinkedReadOnly: isLinkedReadOnly(),
      viewportHeight: dims().height,
      transcriptViewportHeight: transcriptViewportHeight(),
      topChromeRows,
      toastOverlapsThread: props.standalone || ui.appState.singleRightSurface() === null,
    });
  });

  const statuslineLayout = createMemo(() => {
    const icons = ui.icons();
    const branch = branchBadge();
    const isDraftOrEmpty = scopedShell() === null;
    const delta = workingTreeDelta();
    const meter = contextMeter();
    const stop = stopIndicator();
    const queuedCount = queueWorkflow()?.queuedRuns.length ?? 0;
    const leaderDisplay =
      ui.appState.tuiSettings().leaderKey === "space"
        ? "Space"
        : formatLeaderDisplay(ui.appState.tuiSettings().leaderKey);

    return computeThreadStatuslineLayout({
      paneWidth: paneWidth(),
      modeLabel: modePillLabel(),
      branchPrefix: isDraftOrEmpty
        ? branch
          ? `${workspaceBadgeIcon()} ${effectiveWorkspaceMode()}:`
          : null
        : `${workspaceBadgeIcon()} `,
      branchName: branch,
      branchMaxCells: isDraftOrEmpty ? 12 : 16,
      branchFallback:
        isDraftOrEmpty && !branch ? `${workspaceBadgeIcon()} ${effectiveWorkspaceMode()}` : null,
      envIcon: ui.environmentIds().length > 1 && envLabel() ? icons.server : null,
      envLabel: ui.environmentIds().length > 1 && envLabel() ? envLabel() : null,
      modelIcon: icons.model,
      modelLabel: activeModelLabel(),
      effortText: activeEffortLabel() ? `${icons.effort} ${activeEffortLabel()}` : null,
      permissionText:
        effectiveInteractionMode() === "plan"
          ? `${icons.plan} plan`
          : effectiveRuntimeMode(),
      diffDeltaText: delta ? `+${delta.insertions} -${delta.deletions}` : null,
      contextMeterFullText: meter
        ? meter.bar
          ? `${meter.bar} ${meter.label}`
          : meter.label
        : null,
      contextMeterCompactText: meter ? meter.label : null,
      blockPositionText:
        !composerFocused() && timelineBlocks().length > 0
          ? `[${blockCursor() + 1}/${timelineBlocks().length}]`
          : null,
      stashText:
        ui.appState.stashes().length > 0
          ? `${icons.stash}${ui.appState.stashes().length}`
          : null,
      queueText: queuedCount > 0 ? `${icons.queued}${queuedCount}` : null,
      checkpointText:
        checkpoints().length > 0 ? `${icons.checkpoint}${checkpoints().length}` : null,
      stopIndicatorText:
        stop.state === "idle"
          ? null
          : stop.state === "running"
            ? `⠋ ${elapsedLabel()}`
            : `${stop.state === "unresponsive" ? icons.error : icons.warning} ${stop.label}`,
      stopIndicatorCompactText:
        stop.state === "idle"
          ? null
          : stop.state === "running"
            ? "⠋"
            : stop.state === "unresponsive"
              ? icons.error
              : icons.warning,
      fullHelpHintText: `${leaderDisplay} leader · ?`,
      compactHelpHintText: "? help",
    });
  });

  return (
    <box
      position="relative"
      flexDirection="column"
      flexGrow={1}
      width="100%"
      height="100%"
      backgroundColor={c().canvas}
    >
      {/* Slim Borderless Thread Header (collapses cleanly in compact/short panes) */}
      <Show when={headerVisible()}>
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          gap={1}
          width="100%"
          height={1}
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={compactHeader() ? c().canvas : c().toolbar}
          overflow="hidden"
        >
          <box
            flexDirection="row"
            gap={1}
            flexShrink={1}
            overflow="hidden"
            onMouseDown={() => ui.appState.closeDetailsPopover()}
          >
            <Show when={headerLayout().showProject}>
              <text
                fg={threadRef() === null && ui.appState.activeDraft() ? c().accent : c().textMuted}
                flexShrink={0}
                wrapMode="none"
                onMouseDown={() => void ui.dispatchCommand("projectPicker.toggle")}
              >
                {headerLayout().projectText}
              </text>
              <text fg={c().border} flexShrink={0} wrapMode="none">
                /
              </text>
            </Show>
            <Show when={statusBadge()}>
              {(b) => (
                <text fg={toneColor(ui.theme(), b().tone)} flexShrink={0} wrapMode="none">
                  {isThreadStatusSpinning(b().kind) ? spinner() : b().icon}
                </text>
              )}
            </Show>
            <text fg={c().toolbarForeground} flexShrink={1} wrapMode="none">
              <strong>{headerLayout().titleText}</strong>
            </text>
          </box>

          {/* Quiet typographic nav tabs — no `[Bracket]` pills, hidden on narrow panes */}
          <Show when={headerLayout().showActions}>
            <box flexDirection="row" gap={headerLayout().actionsGap} flexShrink={0}>
              <QuietAction
                label={headerLayout().diffLabel}
                onPress={() => void ui.dispatchCommand("diff.toggle")}
              />
              <QuietAction
                label={headerLayout().filesLabel}
                onPress={() => void ui.dispatchCommand("files.toggle")}
              />
              <QuietAction
                label={headerLayout().termLabel}
                onPress={() => void ui.dispatchCommand("terminal.toggle")}
              />
              <QuietAction
                label={headerLayout().infoLabel}
                color={isDetailsOpen() ? c().accent : undefined}
                bold={isDetailsOpen()}
                onPress={() => void ui.dispatchCommand("threadPanel.toggle")}
              />
            </box>
          </Show>
        </box>
      </Show>

      {/* Find-in-Thread Bar (Ctrl+F) */}
      <Show when={ui.appState.threadFindQuery() !== null}>
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          height={1}
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={c().surfaceRaised}
        >
          <box flexDirection="row" gap={1} flexGrow={1}>
            <text fg={c().accent}>{`${ui.icons().search}`}</text>
            <TextInput
              focused={isSurfaceInteractive()}
              value={ui.appState.threadFindQuery() ?? ""}
              onInput={(v) => ui.appState.setThreadFindQuery(v)}
              width={Math.min(40, Math.max(16, paneWidth() - 22))}
            />
          </box>
          <text fg={c().textMuted} flexShrink={0}>
            {`${timelineBlocks().length} · Esc`}
          </text>
        </box>
      </Show>

      {/* Transcript Scroll Area (relative wrapper anchors floating Jump-to-Latest pill cleanly above docks) */}
      <box position="relative" flexGrow={1} width="100%">
        <AutoScrollBox
          ref={(el) => {
            scrollboxRef = el;
          }}
          flexGrow={1}
          width="100%"
          height="100%"
          stickyScroll={true}
          stickyStart="bottom"
          verticalScrollbarOptions={{ onChange: syncScrolledAboveBottom }}
          contentOptions={{ onSizeChange: syncScrolledAboveBottom }}
          viewportOptions={{ onSizeChange: syncScrolledAboveBottom }}
          onMouseDown={() => {
            ui.appState.closeDetailsPopover();
            setComposerFocused(false);
            syncScrolledAboveBottom();
          }}
        >
        <box
          flexDirection="column"
          width="100%"
          paddingLeft={paneWidth() < 60 ? 1 : 2}
          paddingRight={paneWidth() < 60 ? 1 : 2}
          paddingTop={1}
          gap={1}
        >
          <Show
            when={threadRef() !== null}
            fallback={
              <box flexDirection="column" paddingTop={dims().height < 22 ? 0 : 1} gap={1} width="100%">
                {/* Crisp TUI Welcome Card (inspired by Charm Crush, OpenCode, & Posting) */}
                <RailBlock railColor={c().accent} bg={c().surfaceRaised} paddingTop={0} paddingBottom={0}>
                  <box flexDirection="row" justifyContent="space-between" width="100%">
                    <text fg={c().accent}>
                      <strong>
                        {ui.appState.activeDraft() ? `${ui.icons().draft} New Thread` : `${ui.icons().brand} t3pane`}
                      </strong>
                    </text>
                    <text fg={c().textMuted}>
                      {`${effectiveWorkspaceMode()} · ${activeModelLabel()}`}
                    </text>
                  </box>
                  <box flexDirection="row" columnGap={2} rowGap={0} flexWrap="wrap">
                    <text
                      fg={ui.appState.activeDraft() ? c().accent : c().text}
                      wrapMode="none"
                      onMouseDown={() => void ui.dispatchCommand("projectPicker.toggle")}
                    >
                      {headerProjectTitle()}
                    </text>
                    <Show when={branchBadge()}>
                      <text fg={c().accent} wrapMode="none">
                        {`${ui.icons().branch} ${branchBadge()}`}
                      </text>
                    </Show>
                  </box>
                  <Show when={activeCwd()}>
                    <text fg={c().textMuted}>{truncateText(activeCwd()!, Math.max(24, paneWidth() - 8))}</text>
                  </Show>
                </RailBlock>

                {/* Quick-Start Actions */}
                <Show when={dims().height >= 16}>
                  <box flexDirection="row" columnGap={3} rowGap={0} flexWrap="wrap" paddingLeft={1}>
                    <QuietAction
                      keyHint="Alt+O"
                      label="Switch project"
                      onPress={() => void ui.dispatchCommand("projectPicker.toggle")}
                    />
                    <QuietAction
                      keyHint="SPC t"
                      label="Switch thread"
                      onPress={() => void ui.surfaceManager.openOverlay({ kind: "thread-switcher" })}
                    />
                    <QuietAction
                      keyHint="SPC f"
                      label="Open file"
                      onPress={() => void ui.surfaceManager.openOverlay({ kind: "file-picker" })}
                    />
                    <QuietAction
                      keyHint="g d"
                      label="Diffs"
                      onPress={() => void ui.dispatchCommand("diff.toggle")}
                    />
                    <QuietAction
                      keyHint="SPC m"
                      label="Model"
                      onPress={() => void ui.dispatchCommand("modelPicker.toggle")}
                    />
                    <QuietAction
                      keyHint="?"
                      label="Keymap"
                      onPress={() => void ui.dispatchCommand("keymap.open")}
                    />
                  </box>
                </Show>

                {/* Recent Threads Quick-Jump when not in a draft */}
                <Show when={!ui.appState.activeDraft() && ui.listedThreads().length > 0 && dims().height >= 20}>
                  <box flexDirection="column" gap={0} paddingLeft={1}>
                    <text fg={c().textMuted}>
                      <strong>Recent threads</strong>
                    </text>
                    <For each={ui.listedThreads().slice(0, 5)}>
                      {(entry) => {
                        const b = () => ui.resolveThreadBadge(entry);
                        return (
                          <box
                            flexDirection="row"
                            justifyContent="space-between"
                            width="100%"
                            onMouseDown={() =>
                              ui.appState.selectThread(entry.environmentId, entry.thread.id)
                            }
                          >
                            <box flexDirection="row" gap={0} flexShrink={1} overflow="hidden">
                              <text fg={toneColor(ui.theme(), b().tone)} flexShrink={0} wrapMode="none">
                                {`${b().icon} `}
                              </text>
                              <text fg={c().text} wrapMode="none">
                                {truncateText(entry.thread.title, Math.max(18, paneWidth() - 22))}
                              </text>
                            </box>
                            <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                              {formatRelativeTime(entry.thread.updatedAt)}
                            </text>
                          </box>
                        );
                      }}
                    </For>
                  </box>
                </Show>
              </box>
            }
          >
            <Show
              when={timelineBlocks().length > 0}
              fallback={
                <box paddingTop={1}>
                  <text
                    fg={
                      isLinkedReadOnly() && linkedThreadViewRes()._tag === "Failure"
                        ? c().error
                        : c().textMuted
                    }
                  >
                    {isLinkedReadOnly() && linkedThreadViewRes()._tag === "Failure"
                      ? "Unable to load linked thread — check peer connection."
                      : effectiveProjection()
                        ? isLinkedReadOnly()
                          ? "Empty linked thread."
                          : "Empty thread — write a prompt below to begin."
                        : "Loading transcript…"}
                  </text>
                </box>
              }
            >
              <For each={timelineBlocks()}>
                {(block, idx) => {
                  const isBlockSelected = () =>
                    !composerFocused() && isFocused() && blockCursor() === idx();

                  // 0. Compact 1-Line Collapsible Work Group
                  if (block.kind === "work-group") {
                    const isActiveWork = createMemo(() => isWorkGroupActive(block.items));
                    const groupStatus = createMemo(() =>
                      summarizeWorkGroupStatus(block.items, ui.icons()),
                    );
                    const expanded = () =>
                      expandedWorkGroups().has(block.key) || isActiveWork();
                    const firstTime = DateTime.toEpochMillis(block.items[0]!.item.updatedAt);
                    const lastTime = DateTime.toEpochMillis(
                      block.items[block.items.length - 1]!.item.updatedAt,
                    );
                    const dur = Math.max(0, lastTime - firstTime);
                    const digest = () => summarizeWorkGroupDigest(block.items);

                    return (
                      <RailBlock
                        railColor={
                          isBlockSelected()
                            ? c().accent
                            : isActiveWork()
                              ? ui.theme().semantic.info
                              : groupStatus().tone === "error"
                                ? c().error
                                : c().border
                        }
                        bg={isBlockSelected() ? c().surfaceRaised : undefined}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <box
                          flexDirection="row"
                          justifyContent="space-between"
                          width="100%"
                          onMouseDown={() => toggleBlockFold(block)}
                        >
                          <Show
                            when={isActiveWork()}
                            fallback={
                              <text
                                fg={
                                  isBlockSelected()
                                    ? c().text
                                    : groupStatus().tone === "error"
                                      ? c().error
                                      : c().textMuted
                                }
                                wrapMode="none"
                              >
                                {`${expanded() ? ui.icons().chevronDown : ui.icons().chevronRight} ${groupStatus().icon} ${block.items.length} step${block.items.length === 1 ? "" : "s"} (${formatDuration(dur)})${digest() ? ` · ${digest()}` : ""}`}
                              </text>
                            }
                          >
                            <box flexDirection="row" gap={0} flexShrink={1} overflow="hidden">
                              <text fg={ui.theme().semantic.info} flexShrink={0} wrapMode="none">
                                {`${expanded() ? ui.icons().chevronDown : ui.icons().chevronRight} ${spinner()} `}
                              </text>
                              <ShimmerText
                                text={`Working (${block.items.length})${digest() ? ` · ${digest()}` : ""}`}
                                active={true}
                                baseFg={ui.theme().semantic.info}
                                peakFg={c().accent}
                                midFg={c().text}
                              />
                            </box>
                          </Show>
                          <Show when={isBlockSelected()}>
                            <text fg={c().textMuted} flexShrink={0}>
                              za fold · y yank
                            </text>
                          </Show>
                        </box>
                        <Show when={expanded()}>
                          <box flexDirection="column" paddingLeft={1} gap={0}>
                            <For each={block.items}>
                              {(workEntry, wIdx) => {
                                const isLastWork = () => wIdx() === block.items.length - 1;
                                const branchGlyph = () => (isLastWork() ? "└─" : "├─");
                                const contGlyph = () => (isLastWork() ? "   " : "│  ");
                                const budgets = () => computeWorkItemTitleBudgets(paneWidth());
                                const summary = () =>
                                  summarizeWorkItem(
                                    workEntry.item,
                                    ui.icons(),
                                    isActiveWork() ? spinner() : undefined,
                                    { reasoningSummaryMaxChars: budgets().reasoningSummaryMaxChars },
                                  );
                                const fileDiffPreview = createMemo(() => {
                                  const wi = workEntry.item;
                                  if (wi.type !== "file_change" || !wi.diffStr) return null;
                                  const sliced = sliceInlineDiff(wi.diffStr, 8);
                                  return sliced.lines.length > 0 ? sliced : null;
                                });
                                return (
                                  <box flexDirection="column">
                                    <Show
                                      when={
                                        workEntry.item.type === "reasoning" && threadRef()
                                          ? { ref: threadRef()!, item: workEntry.item }
                                          : null
                                      }
                                      fallback={
                                        <>
                                          <box
                                            flexDirection="row"
                                            justifyContent="space-between"
                                            width="100%"
                                            gap={1}
                                          >
                                            <box flexDirection="row" gap={0} flexShrink={1} overflow="hidden">
                                              <text fg={c().border} flexShrink={0} wrapMode="none">
                                                {`${branchGlyph()} `}
                                              </text>
                                              <text
                                                fg={
                                                  summary().isFailed
                                                    ? c().error
                                                    : summary().isRunning
                                                      ? ui.theme().semantic.info
                                                      : c().textMuted
                                                }
                                                wrapMode="none"
                                                flexShrink={1}
                                              >
                                                {`${summary().icon} ${truncateText(summary().title, budgets().titleMaxChars)}`}
                                              </text>
                                            </box>
                                            <Show when={workEntry.item.type === "file_change"}>
                                              <DiffStatPips
                                                insertions={
                                                  workEntry.item.type === "file_change"
                                                    ? (workEntry.item.additions ?? 0)
                                                    : 0
                                                }
                                                deletions={
                                                  workEntry.item.type === "file_change"
                                                    ? (workEntry.item.deletions ?? 0)
                                                    : 0
                                                }
                                                maxPips={5}
                                              />
                                            </Show>
                                          </box>
                                          <Show when={summary().detail}>
                                            <box flexDirection="row" gap={0} overflow="hidden">
                                              <text fg={c().border} flexShrink={0} wrapMode="none">
                                                {contGlyph()}
                                              </text>
                                              <text fg={c().textMuted} wrapMode="none">
                                                {truncateText(summary().detail!, Math.max(20, paneWidth() - 14))}
                                              </text>
                                            </box>
                                          </Show>
                                        </>
                                      }
                                    >
                                      {(reasoning) => (
                                        <StreamingReasoningWorkItem
                                          threadRef={reasoning().ref}
                                          item={reasoning().item}
                                          branchGlyph={branchGlyph()}
                                          spinnerFrame={isActiveWork() ? spinner() : undefined}
                                          liveStream={!isLinkedReadOnly()}
                                          paneWidth={paneWidth()}
                                        />
                                      )}
                                    </Show>
                                    {/* Inline step-by-step checklist for todo_list items (Claude Code / OpenCode style) */}
                                    <Show
                                      when={
                                        workEntry.item.type === "todo_list" &&
                                        (workEntry.item.steps?.length ?? 0) > 0
                                      }
                                    >
                                      <box flexDirection="column">
                                        <For
                                          each={
                                            workEntry.item.type === "todo_list"
                                              ? workEntry.item.steps.slice(0, 8)
                                              : []
                                          }
                                        >
                                          {(step) => {
                                            const sIcon = () =>
                                              step.status === "completed"
                                                ? ui.icons().done
                                                : step.status === "running"
                                                  ? spinner()
                                                  : ui.icons().idle;
                                            const sColor = () =>
                                              step.status === "completed"
                                                ? ui.theme().semantic.success
                                                : step.status === "running"
                                                  ? ui.theme().semantic.info
                                                  : c().textMuted;
                                            return (
                                              <box flexDirection="row" gap={0} overflow="hidden">
                                                <text fg={c().border} flexShrink={0} wrapMode="none">
                                                  {contGlyph()}
                                                </text>
                                                <text fg={sColor()} wrapMode="none">
                                                  {`${sIcon()} ${truncateText(step.text, Math.max(18, paneWidth() - 14))}`}
                                                </text>
                                              </box>
                                            );
                                          }}
                                        </For>
                                        <Show
                                          when={
                                            workEntry.item.type === "todo_list" &&
                                            workEntry.item.steps.length > 8
                                          }
                                        >
                                          <box flexDirection="row" gap={0} overflow="hidden">
                                            <text fg={c().border} flexShrink={0} wrapMode="none">
                                              {contGlyph()}
                                            </text>
                                            <text fg={c().textMuted} wrapMode="none">
                                              {`… +${workEntry.item.type === "todo_list" ? workEntry.item.steps.length - 8 : 0} more steps`}
                                            </text>
                                          </box>
                                        </Show>
                                      </box>
                                    </Show>
                                    {/* Inline compact diff snippet for file_change items when diffStr is available */}
                                    <Show when={fileDiffPreview()}>
                                      {(slice) => (
                                        <box flexDirection="row" gap={0} width="100%">
                                          <text fg={c().border} flexShrink={0} wrapMode="none">
                                            {contGlyph()}
                                          </text>
                                          <box
                                            flexDirection="column"
                                            flexGrow={1}
                                            backgroundColor={c().codeBackground}
                                            paddingLeft={1}
                                            paddingRight={1}
                                          >
                                            <For each={slice().lines}>
                                              {(dl) => (
                                                <text
                                                  fg={
                                                    dl.kind === "added"
                                                      ? ui.theme().semantic.diffAddFg
                                                      : dl.kind === "deleted"
                                                        ? ui.theme().semantic.diffRemoveFg
                                                        : dl.kind === "hunk"
                                                          ? ui.theme().semantic.info
                                                          : c().textMuted
                                                  }
                                                  bg={
                                                    dl.kind === "added"
                                                      ? ui.theme().semantic.diffAddBg
                                                      : dl.kind === "deleted"
                                                        ? ui.theme().semantic.diffRemoveBg
                                                        : undefined
                                                  }
                                                  wrapMode="none"
                                                >
                                                  {truncateText(dl.text, Math.max(20, paneWidth() - 16))}
                                                </text>
                                              )}
                                            </For>
                                            <Show when={slice().truncatedCount > 0}>
                                              <text
                                                fg={c().textMuted}
                                                onMouseDown={() => void ui.dispatchCommand("diff.toggle")}
                                              >
                                                {`… +${slice().truncatedCount} more lines · g d full diff`}
                                              </text>
                                            </Show>
                                          </box>
                                        </box>
                                      )}
                                    </Show>
                                  </box>
                                );
                              }}
                            </For>
                          </box>
                        </Show>
                      </RailBlock>
                    );
                  }

                  const item = block.entry.item;
                  const ref = threadRef()!;

                  // 1. User message — borderless left accent rail + quiet tint
                  if (item.type === "user_message") {
                    return (
                      <RailBlock
                        railColor={isBlockSelected() ? ui.theme().semantic.info : c().accent}
                        bg={isBlockSelected() ? c().surfaceRaised : c().messageSurface}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={c().accent}>
                            <strong>You</strong>
                          </text>
                          <box flexDirection="row" gap={2}>
                            <Show when={isBlockSelected()}>
                              <QuietAction
                                label="yank"
                                keyHint="y"
                                onPress={() => ui.copyToClipboard(item.text, "Yanked message")}
                              />
                            </Show>
                            <text fg={c().textMuted}>{formatRelativeTime(item.updatedAt)}</text>
                          </box>
                        </box>
                        <text fg={c().messageForeground}>{item.text}</text>
                      </RailBlock>
                    );
                  }

                  // 2. Assistant Markdown — clean borderless prose (left rail appears only on NORMAL cursor focus)
                  if (item.type === "assistant_message") {
                    return (
                      <box
                        flexDirection="column"
                        width="100%"
                        border={isBlockSelected() ? ["left"] : []}
                        borderColor={c().accent}
                        paddingLeft={isBlockSelected() ? 1 : 0}
                        gap={0}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={c().textMuted}>
                            <strong>T3</strong>
                            {isOrchestrationV2WorkActive(item.status) ? ` ${spinner()}` : ""}
                          </text>
                          <box flexDirection="row" gap={2}>
                            <Show when={isBlockSelected()}>
                              <QuietAction
                                label="yank"
                                keyHint="y"
                                onPress={() => {
                                  const y = extractBlockYankText(block);
                                  if (y) ui.copyToClipboard(y.text, y.label);
                                }}
                              />
                              <Show when={!isLinkedReadOnly()}>
                                <QuietAction
                                  label="reply"
                                  keyHint="r"
                                  onPress={() => {
                                    quoteIntoComposer(
                                      truncateText(item.text.replace(/\s+/g, " "), 120),
                                    );
                                  }}
                                />
                              </Show>
                              <Show
                                when={
                                  !isLinkedReadOnly() &&
                                  canForkAssistantTimelineEntry(block.entry, effectiveProjection())
                                }
                              >
                                <QuietAction
                                  label="fork"
                                  onPress={() => {
                                    if (
                                      isLinkedReadOnly() ||
                                      !canForkAssistantTimelineEntry(
                                        block.entry,
                                        effectiveProjection(),
                                      ) ||
                                      !item.runId
                                    ) {
                                      return;
                                    }
                                    const newId = ThreadId.make(crypto.randomUUID());
                                    void runAtomCommand(
                                      ui.runtime.registry,
                                      ui.runtime.atoms.threadCommands.forkFromRun,
                                      {
                                        environmentId: ref.environmentId,
                                        input: {
                                          sourceThreadId: block.entry.sourceThreadId,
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
                                />
                              </Show>
                            </Show>
                            <text fg={c().textMuted}>{formatRelativeTime(item.updatedAt)}</text>
                          </box>
                        </box>
                        <StreamingAssistantMarkdown
                          threadRef={ref}
                          itemId={item.id}
                          fallbackText={item.text}
                          subscribeLiveText={!isLinkedReadOnly()}
                          isStreaming={!isLinkedReadOnly() && Boolean(item.streaming)}
                        />
                      </box>
                    );
                  }

                  // 3. Proposed Plan — left indigo rail (no box-in-box rounded border)
                  if (item.type === "proposed_plan") {
                    const isOpen = () =>
                      expandedPlans().has(item.id) || (item.markdown?.length ?? 0) < 600;
                    return (
                      <RailBlock
                        railColor={isBlockSelected() ? c().accent : ui.theme().semantic.indigo}
                        bg={c().surfaceRaised}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={ui.theme().semantic.indigo}>
                            <strong>{`${ui.icons().plan} Proposed Plan`}</strong>
                          </text>
                          <box flexDirection="row" gap={2}>
                            <QuietAction
                              label="yank"
                              keyHint="y"
                              onPress={() => ui.copyToClipboard(item.markdown ?? "", "Copied plan")}
                            />
                            <QuietAction
                              label={isOpen() ? "fold" : "expand"}
                              keyHint="za"
                              onPress={() => toggleBlockFold(block)}
                            />
                          </box>
                        </box>
                        <Show when={isOpen()}>
                          <MarkdownView
                            content={item.markdown ?? ""}
                            streaming={!isLinkedReadOnly() && Boolean(item.streaming)}
                          />
                        </Show>
                      </RailBlock>
                    );
                  }

                  // 4. Subagent / Delegated Child Thread — clean left rail
                  if (item.type === "subagent") {
                    const subagentTarget = createMemo(() => resolveSubagentTarget(item));
                    const effectiveRemoteChild = createMemo(
                      () => subagentsById().get(item.subagentId)?.remoteChild ?? item.remoteChild,
                    );
                    const subagentPres = createMemo(() => {
                      const projected = subagentsById().get(item.subagentId);
                      const effectiveStatus = resolveSubagentEffectiveStatus(
                        item,
                        projected,
                        resolveSubagentShell(item),
                      );
                      return resolveSubagentPresentation(
                        effectiveStatus,
                        ui.icons(),
                        isActiveSubagentStatus(effectiveStatus) ? spinner() : undefined,
                      );
                    });
                    const subagentColor = () => toneColor(ui.theme(), subagentPres().tone);
                    return (
                      <RailBlock
                        railColor={isBlockSelected() ? c().accent : subagentColor()}
                        bg={c().surfaceRaised}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={subagentColor()}>
                            <strong>
                              {`${subagentPres().icon} Subagent (${item.driver}) · ${subagentPres().status}${effectiveRemoteChild() ? ` · ${effectiveRemoteChild()!.label}` : ""}`}
                            </strong>
                          </text>
                          <Show when={subagentTarget()}>
                            {(target) => (
                              <QuietAction
                                label={target().linked ? `open (${target().linked!.label})` : "open split"}
                                keyHint="Enter"
                                color={c().accent}
                                bold={true}
                                onPress={() => toggleBlockFold(block)}
                              />
                            )}
                          </Show>
                        </box>
                        <Show when={item.prompt}>
                          <text fg={c().textMuted}>
                            {truncateText(item.prompt.replace(/\s+/g, " "), 140)}
                          </text>
                        </Show>
                        <Show when={item.result}>
                          <text fg={c().text}>
                            {truncateText(item.result!.replace(/\s+/g, " "), 180)}
                          </text>
                        </Show>
                      </RailBlock>
                    );
                  }

                  // 5. Checkpoint Hairline Divider
                  if (item.type === "checkpoint") {
                    const fileCount = item.filesTotal?.count ?? item.files.length;
                    const cpEligibility = createMemo(() =>
                      resolveTimelineCheckpointEligibility({
                        projection: effectiveProjection(),
                        checkpointId: item.checkpointId,
                        scopeId: item.scopeId,
                        worktreePath: effectiveWorktreePath(),
                      }),
                    );
                    return (
                      <box
                        flexDirection="row"
                        justifyContent="space-between"
                        width="100%"
                        backgroundColor={isBlockSelected() ? c().surfaceRaised : undefined}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <text fg={isBlockSelected() ? c().accent : c().textMuted}>
                          {`── ${ui.icons().checkpoint} checkpoint · ${fileCount} file${fileCount === 1 ? "" : "s"}`}
                        </text>
                        <Show when={!isLinkedReadOnly() && cpEligibility().eligible}>
                          <QuietAction
                            label="revert"
                            keyHint="u"
                            color={c().warning}
                            onPress={() => {
                              confirmTimelineCheckpointRevert(item.checkpointId, item.scopeId);
                            }}
                          />
                        </Show>
                      </box>
                    );
                  }

                  // 6. Secret Request Rail
                  if (item.type === "secret_request") {
                    const display = () => secretRequestDisplay(item, block.entry.visibility);
                    const isPendingLocal = () =>
                      !isLinkedReadOnly() && display().kind === "pending";
                    const fields = secretRequestInputs(item);
                    const itemValues = () => getSecretItemValues(item.id);
                    const isSubmitting = () => secretSubmitting().has(item.id);
                    const itemError = () => secretErrors()[item.id] ?? null;
                    const canSave = () =>
                      !isSubmitting() &&
                      secretRequestAnswerInput(item, { type: "save", values: itemValues() }) !==
                        null;
                    const isCardActive = () => activeSecretInput()?.itemId === item.id;
                    const inputWidth = () => Math.max(16, Math.min(36, paneWidth() - 24));
                    const railColor = () => {
                      const d = display();
                      if (isBlockSelected() || isCardActive()) return c().accent;
                      if (d.kind === "answered") {
                        return d.outcome === "saved" ? ui.theme().semantic.success : c().border;
                      }
                      return c().warning;
                    };
                    const cardBg = () =>
                      display().kind === "answered" ? c().surfaceRaised : c().warningSurface;

                    return (
                      <RailBlock
                        railColor={railColor()}
                        bg={cardBg()}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" gap={1} width="100%">
                          <text
                            fg={
                              display().kind === "answered"
                                ? c().text
                                : c().warning
                            }
                          >
                            <strong>{`${ui.icons().key} Secret Request · ${item.label}`}</strong>
                          </text>
                          <text fg={c().textMuted} flexShrink={0}>
                            {secretRequestPrivacyLabel(item)}
                          </text>
                        </box>
                        <Show when={item.reason}>
                          <text fg={c().textMuted}>{item.reason}</text>
                        </Show>
                        <Show
                          when={isPendingLocal()}
                          fallback={
                            <text fg={c().textMuted}>
                              {(() => {
                                const d = display();
                                if (d.kind === "answered" || d.kind === "pending-elsewhere") {
                                  return d.label;
                                }
                                return "Open the original thread to answer this secret request.";
                              })()}
                            </text>
                          }
                        >
                          <text fg={c().textMuted}>{secretRequestPrivacyNote(item)}</text>
                          <box flexDirection="column" gap={1}>
                            <For each={fields}>
                              {(field) => {
                                const val = () => secretRequestValue(itemValues(), field.key);
                                const revealed = () =>
                                  !field.secret || isSecretFieldRevealed(item.id, field.key);
                                const isFieldFocused = () =>
                                  activeSecretInput()?.itemId === item.id &&
                                  activeSecretInput()?.fieldKey === field.key;
                                const fieldLabel =
                                  fields.length > 1 ? `${field.label}:` : "Value:";
                                return (
                                  <box flexDirection="row" gap={1} alignItems="center">
                                    <text
                                      fg={isFieldFocused() ? c().accent : c().text}
                                      flexShrink={0}
                                    >
                                      {fieldLabel}
                                    </text>
                                    <Show
                                      when={revealed()}
                                      fallback={
                                        <box
                                          width={inputWidth()}
                                          paddingLeft={1}
                                          paddingRight={1}
                                          backgroundColor={
                                            isFieldFocused() ? c().surfaceOverlay : c().surface
                                          }
                                          onMouseDown={() => {
                                            setBlockCursor(idx());
                                            setComposerFocused(false);
                                            setActiveSecretInput({
                                              itemId: item.id,
                                              fieldKey: field.key,
                                            });
                                          }}
                                        >
                                          <text
                                            fg={
                                              val().length > 0
                                                ? c().text
                                                : c().placeholder
                                            }
                                            wrapMode="none"
                                          >
                                            {(() => {
                                              const maxCells = Math.max(1, inputWidth() - 3);
                                              const caret = isFieldFocused() ? "▏" : "";
                                              const charCount = Array.from(val()).length;
                                              if (charCount > 0) {
                                                return `${"•".repeat(Math.min(charCount, maxCells))}${caret}`;
                                              }
                                              return `${truncateToDisplayWidth(field.placeholder, maxCells)}${caret}`;
                                            })()}
                                          </text>
                                        </box>
                                      }
                                    >
                                      <box
                                        width={inputWidth()}
                                        onMouseDown={() => {
                                          setBlockCursor(idx());
                                          setComposerFocused(false);
                                          setActiveSecretInput({
                                            itemId: item.id,
                                            fieldKey: field.key,
                                          });
                                        }}
                                      >
                                        <TextInput
                                          focused={isFieldFocused() && !isSubmitting()}
                                          value={val()}
                                          onInput={(v) => {
                                            if (!isSubmitting()) {
                                              setSecretFieldValue(item.id, field.key, v);
                                            }
                                          }}
                                          placeholder={field.placeholder}
                                          width="100%"
                                          backgroundColor={c().surface}
                                        />
                                      </box>
                                    </Show>
                                    <Show when={field.secret}>
                                      <QuietAction
                                        label={revealed() ? "hide" : "show"}
                                        onPress={() =>
                                          toggleSecretFieldRevealed(item.id, field.key)
                                        }
                                      />
                                    </Show>
                                  </box>
                                );
                              }}
                            </For>
                            <box flexDirection="row" gap={2} alignItems="center">
                              <QuietAction
                                label={isSubmitting() ? "Saving…" : "Save securely"}
                                color={canSave() ? c().accent : c().textMuted}
                                bold={canSave()}
                                onPress={() =>
                                  void submitSecretRequestAnswer(item, {
                                    type: "save",
                                    values: itemValues(),
                                  })
                                }
                              />
                              <QuietAction
                                label="Decline"
                                color={c().textMuted}
                                onPress={() =>
                                  void submitSecretRequestAnswer(item, { type: "decline" })
                                }
                              />
                              <text fg={c().textMuted}>
                                {isCardActive()
                                  ? fields.length > 1
                                    ? "Tab next · Enter save · Esc blur"
                                    : "Enter save · Esc blur"
                                  : "Click or Enter to type"}
                              </text>
                            </box>
                            <Show when={itemError()}>
                              {(err) => (
                                <text fg={c().error}>{`${ui.icons().error} ${err()}`}</text>
                              )}
                            </Show>
                          </box>
                        </Show>
                      </RailBlock>
                    );
                  }

                  // 7. Handoff / Error / Compaction / Notices
                  if (item.type === "handoff_request") {
                    return (
                      <RailBlock railColor={ui.theme().semantic.info} bg={c().surfaceRaised}>
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={ui.theme().semantic.info}>
                            {`${ui.icons().link} Handoff requested${item.label ? ` · ${item.label}` : ""}`}
                          </text>
                          <QuietAction
                            label="review handoff"
                            color={c().accent}
                            bold={true}
                            onPress={() =>
                              void ui.surfaceManager.openOverlay({
                                kind: "handoff",
                                environmentId: ref.environmentId,
                                threadId: ref.threadId,
                              })
                            }
                          />
                        </box>
                      </RailBlock>
                    );
                  }

                  if (item.type === "error") {
                    return (
                      <RailBlock railColor={c().error} bg={c().errorSurface}>
                        <text fg={c().error}>
                          <strong>{`${ui.icons().error} ${item.failure.message}`}</strong>
                        </text>
                      </RailBlock>
                    );
                  }

                  if (item.type === "compaction") {
                    return (
                      <text fg={c().textMuted}>
                        {`── ${ui.icons().toolCompact} context compacted (${item.status})`}
                      </text>
                    );
                  }

                  if (item.type === "run_interrupt_result") {
                    return <text fg={c().warning}>── run interrupted</text>;
                  }

                  if (item.type === "fork") {
                    return (
                      <text fg={c().textMuted}>
                        {`── forked conversation (${item.targetThreadId})`}
                      </text>
                    );
                  }

                  if (item.type === "system_notice") {
                    return <text fg={c().textMuted}>{`${ui.icons().info} ${item.message}`}</text>;
                  }

                  if (item.type === "notification") {
                    const summary = createMemo(() => summarizeNotificationItem(item, ui.icons()));
                    const notifColor = () => toneColor(ui.theme(), summary().tone);
                    return (
                      <RailBlock
                        railColor={isBlockSelected() ? c().accent : notifColor()}
                        bg={summary().tone === "error" ? c().errorSurface : c().surfaceRaised}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={notifColor()} flexShrink={1}>
                            <strong>{`${summary().icon} ${summary().summary}`}</strong>
                          </text>
                          <text fg={c().textMuted} flexShrink={0}>
                            {formatRelativeTime(item.updatedAt)}
                          </text>
                        </box>
                        <Show when={summary().detail}>
                          <text fg={c().textMuted}>
                            {truncateText(summary().detail!.replace(/\s+/g, " "), 220)}
                          </text>
                        </Show>
                      </RailBlock>
                    );
                  }

                  if (item.type === "user_input_request") {
                    const summary = createMemo(() => summarizeUserInputRequestItem(item));
                    const qaColor = () =>
                      item.questionAnswer ? ui.theme().semantic.indigo : c().textMuted;
                    return (
                      <RailBlock
                        railColor={isBlockSelected() ? c().accent : qaColor()}
                        bg={c().surfaceRaised}
                        onMouseDown={() => {
                          setBlockCursor(idx());
                          setComposerFocused(false);
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <text fg={qaColor()}>
                            <strong>{`${ui.icons().question} ${summary().statusLabel}`}</strong>
                          </text>
                          <text fg={c().textMuted}>{formatRelativeTime(item.updatedAt)}</text>
                        </box>
                        <For each={summary().entries}>
                          {(qa) => (
                            <box flexDirection="column" gap={0}>
                              <text fg={c().textMuted}>
                                {truncateText(
                                  qa.header ? `${qa.header}: ${qa.question}` : qa.question,
                                  Math.max(24, paneWidth() - 10),
                                )}
                              </text>
                              <Show when={qa.answer}>
                                <text fg={c().text}>
                                  {`${ui.icons().done} ${truncateText(qa.answer!, Math.max(24, paneWidth() - 12))}`}
                                </text>
                              </Show>
                            </box>
                          )}
                        </For>
                      </RailBlock>
                    );
                  }

                  return null;
                }}
              </For>
            </Show>

            {/* Settled Banner */}
            <Show when={isSettled()}>
              <box flexDirection="row" justifyContent="center" gap={2} paddingTop={1} paddingBottom={1}>
                <text fg={c().textMuted}>{`${ui.icons().done} Thread settled`}</text>
                <QuietAction
                  label="reopen"
                  color={c().accent}
                  onPress={() => void ui.dispatchCommand("thread.settle")}
                />
              </box>
            </Show>
          </Show>
        </box>
        </AutoScrollBox>

        {/* Floating "Jump to Latest" Pill anchored inside transcript viewport (never overlaps docks or toasts) */}
        <Show when={timelineBlocks().length > 0 && scrolledAboveBottom()}>
          <box
            position="absolute"
            right={2}
            bottom={jumpPillBottom()}
            zIndex={40}
            border={true}
            borderStyle="rounded"
            borderColor={jumpPillColor()}
            backgroundColor={c().surfaceOverlay}
            paddingLeft={1}
            paddingRight={1}
            onMouseDown={() => {
              jumpTranscriptToLatest();
            }}
          >
            <text fg={jumpPillColor()} wrapMode="none">
              <strong>
                {isStreamingActive()
                  ? `${spinner()} Streaming below${composerFocused() ? "" : " · G"}`
                  : composerFocused()
                    ? "↓ Latest"
                    : `↓ Latest (${blockCursor() + 1}/${timelineBlocks().length}) · G`}
              </strong>
            </text>
          </box>
        </Show>
      </box>

      {/* Interactive Interrupt Dock 1: Pending Approvals (left warning rail) */}
      <Show when={activePendingApproval()}>
        {(approval) => (
          <box paddingLeft={1} paddingRight={1} flexShrink={0}>
            <RailBlock railColor={c().warning} bg={c().warningSurface}>
              <text fg={c().warning}>
                <strong>{`${ui.icons().warning} Approval Required · ${approval().requestKind}`}</strong>
              </text>
              <Show when={approval().detail}>
                <text fg={c().text}>{truncateText(approval().detail!, 200)}</text>
              </Show>
              <Show when={approval().reason}>
                <text fg={c().textMuted}>{truncateText(approval().reason!, 160)}</text>
              </Show>
              <Show
                when={isApprovalLive(approval())}
                fallback={<text fg={c().textMuted}>{APPROVAL_NOT_LIVE_MESSAGE}</text>}
              >
                <box flexDirection="row" gap={3}>
                  <QuietAction
                    keyHint="y"
                    label="Approve"
                    color={ui.theme().semantic.success}
                    bold={true}
                    onPress={() => void handleApproval(approval(), "accept")}
                  />
                  <QuietAction
                    keyHint="a"
                    label="Allow Session"
                    color={ui.theme().semantic.info}
                    onPress={() => void handleApproval(approval(), "acceptForSession")}
                  />
                  <QuietAction
                    keyHint="n"
                    label="Decline"
                    color={c().error}
                    onPress={() => void handleApproval(approval(), "decline")}
                  />
                  <QuietAction
                    keyHint="c"
                    label="Cancel"
                    onPress={() => void handleApproval(approval(), "cancel")}
                  />
                </box>
              </Show>
            </RailBlock>
          </box>
        )}
      </Show>

      {/* Interactive Interrupt Dock 2: Pending User Input (`ask_question`) */}
      <Show when={activePendingUserInput()}>
        {(req) => {
          const q = () => req().questions[userInputStep()] ?? req().questions[0];
          const resumable = () => canRespondToUserInput(req());
          return (
            <Show when={q()}>
              {(question) => {
                const draft = () => userInputDrafts()[question().id];
                return (
                  <box paddingLeft={1} paddingRight={1} flexShrink={0}>
                    <RailBlock railColor={ui.theme().semantic.indigo} bg={c().surfaceOverlay}>
                      <box flexDirection="row" justifyContent="space-between" width="100%">
                        <text fg={ui.theme().semantic.indigo}>
                          <strong>
                            {`${ui.icons().question} Question ${userInputStep() + 1}/${req().questions.length} · ${question().header}`}
                          </strong>
                        </text>
                        <Show when={canDismissUserInput(req())}>
                          <QuietAction
                            keyHint={resumable() ? "Esc" : undefined}
                            label="dismiss"
                            onPress={() => void handleDismissUserInput()}
                          />
                        </Show>
                      </box>
                      <text fg={c().text}>{question().question}</text>
                      <Show when={draft()?.customAnswer}>
                        <text fg={c().textMuted}>
                          {`Default: ${truncateText(draft()!.customAnswer!, 80)}`}
                        </text>
                      </Show>
                      <For each={question().options}>
                        {(opt, idx) => {
                          const chosen = () =>
                            isUserInputOptionSelected(question(), draft(), opt);
                          const optionDesc = () => formatUserInputOptionDescription(opt);
                          return (
                            <box
                              flexDirection="row"
                              gap={1}
                              onMouseDown={() => {
                                if (!resumable()) {
                                  ui.appState.pushToast(USER_INPUT_NOT_RESUMABLE_MESSAGE, "warning");
                                  return;
                                }
                                setUserInputDrafts((prev) =>
                                  toggleUserInputOption(question(), prev, opt),
                                );
                              }}
                            >
                              <text fg={chosen() ? c().accent : c().textMuted}>
                                {`${idx() + 1} ${chosen() ? "●" : "○"} ${opt.label}`}
                              </text>
                              <Show when={optionDesc()}>
                                {(desc) => (
                                  <text fg={c().textMuted}>
                                    {`— ${truncateText(desc(), 60)}`}
                                  </text>
                                )}
                              </Show>
                            </box>
                          );
                        }}
                      </For>
                      <Show
                        when={resumable()}
                        fallback={
                          <text fg={c().warning}>
                            {`${ui.icons().warning} ${USER_INPUT_NOT_RESUMABLE_MESSAGE}`}
                          </text>
                        }
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%">
                          <box flexDirection="row" gap={2}>
                            <Show when={userInputStep() > 0}>
                              <QuietAction
                                keyHint="←"
                                label="prev"
                                onPress={() => setUserInputStep((s) => Math.max(0, s - 1))}
                              />
                            </Show>
                            <Show when={userInputStep() + 1 < req().questions.length}>
                              <QuietAction
                                keyHint="→"
                                label="next"
                                color={c().accent}
                                onPress={() => setUserInputStep((s) => s + 1)}
                              />
                            </Show>
                          </box>
                          <QuietAction
                            keyHint="Enter"
                            label="submit"
                            color={ui.theme().semantic.success}
                            bold={true}
                            onPress={() => void handleSubmitUserInput()}
                          />
                        </box>
                      </Show>
                    </RailBlock>
                  </box>
                );
              }}
            </Show>
          );
        }}
      </Show>

      {/* Queued Runs Bar */}
      <Show when={!isLinkedReadOnly() && (queuedBar().totalCount > 0 || queuedBar().isHeld)}>
        <box
          flexDirection="column"
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          border={["top"]}
          borderColor={queuedBar().isHeld ? c().warning : c().border}
          backgroundColor={c().surfaceRaised}
        >
          <Show when={queuedBar().isHeld}>
            <box flexDirection="row" justifyContent="space-between" width="100%">
              <text fg={c().warning}>
                {queuedBar().totalCount > 0
                  ? `${ui.icons().warning} Queue held (${queuedBar().totalCount})`
                  : `${ui.icons().warning} Queue held`}
              </text>
              <Show when={queuedBar().canSendNow}>
                <QuietAction
                  label="resume"
                  keyHint="Alt+Shift+R"
                  color={c().accent}
                  onPress={() => {
                    void ui.dispatchCommand("thread.resumeQueue", {
                      targetThread: isPinnedPane() ? threadRef() : undefined,
                    });
                  }}
                />
              </Show>
            </box>
          </Show>
          <For each={queuedBar().items}>
            {(entry) => (
              <box flexDirection="row" justifyContent="space-between" width="100%">
                <text fg={c().textMuted}>
                  {`${ui.icons().queued} Queued · ${truncateText(entry.text, Math.max(20, paneWidth() - 32))}`}
                </text>
                <box flexDirection="row" gap={2}>
                  <Show when={entry.editable}>
                    <QuietAction
                      label="edit"
                      keyHint="Alt+Shift+U"
                      color={c().textMuted}
                      onPress={() => editQueuedRun(entry.queued)}
                    />
                  </Show>
                  <Show
                    when={
                      entry.promotionAction.kind !== "blocked" ? entry.promotionAction : null
                    }
                  >
                    {(action) => (
                      <QuietAction
                        label={action().label}
                        color={c().accent}
                        onPress={() => {
                          const ref = threadRef();
                          if (!ref) return;
                          void ui.promoteOrResumeQueuedRun(ref, queueWorkflow(), entry.queued);
                        }}
                      />
                    )}
                  </Show>
                  <QuietAction
                    label={ui.icons().close}
                    color={c().error}
                    onPress={() => {
                      const ref = threadRef();
                      if (!ref) return;
                      void executeCancelQueuedRun({
                        runId: entry.queued.run.id,
                        cancel: (runId) =>
                          runAtomCommand(
                            ui.runtime.registry,
                            ui.runtime.atoms.threadCommands.cancelQueuedRun,
                            {
                              environmentId: ref.environmentId,
                              input: { threadId: ref.threadId, runId },
                            },
                          ),
                        pushToast: ui.appState.pushToast,
                      });
                    }}
                  />
                </box>
              </box>
            )}
          </For>
        </box>
      </Show>

      {/* Inline @ / $ / / Trigger Floating Popover with Fuzzy Match Highlights */}
      <Show when={isComposerActive() ? activeTrigger() : null}>
        {(trig) => {
          const maxVisible = createMemo(() => computeTriggerMaxVisible(dims().height));
          const win = createMemo(() =>
            computeTriggerWindow(trig().items.length, triggerIndex(), maxVisible()),
          );
          const windowStart = createMemo(() => win().start);
          const windowEnd = createMemo(() => win().end);
          const visibleItems = createMemo(() => trig().items.slice(windowStart(), windowEnd()));
          return (
            <box
              flexDirection="column"
              flexShrink={0}
              marginLeft={1}
              marginRight={1}
              border={true}
              borderStyle="rounded"
              borderColor={c().accent}
              backgroundColor={c().surfaceOverlay}
              paddingLeft={1}
              paddingRight={1}
            >
              <Show
                when={
                  trig().kind === "$" &&
                  (trig().items.length > maxVisible() || trig().scanning)
                }
              >
                <box flexDirection="row" justifyContent="space-between" flexShrink={0} overflow="hidden">
                  <text fg={c().textMuted} wrapMode="none">
                    {trig().scanning
                      ? "Skills · scanning…"
                      : `Skills (${win().activeIndex + 1}/${trig().items.length})`}
                  </text>
                  <Show when={paneWidth() >= 60}>
                    <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                      {"↑↓ · Tab/Enter insert · Esc close"}
                    </text>
                  </Show>
                </box>
              </Show>
              <Show
                when={trig().items.length > 0}
                fallback={
                  <text fg={c().textMuted} wrapMode="none">
                    {trig().emptyMessage ?? "No matches"}
                  </text>
                }
              >
                <For each={visibleItems()}>
                  {(item, idx) => {
                    const absIdx = () => windowStart() + idx();
                    const active = () => absIdx() === win().activeIndex;
                    const descWidth = () => computeTriggerDescWidth(paneWidth(), item.label.length);
                    return (
                      <box
                        flexDirection="row"
                        flexShrink={0}
                        justifyContent="space-between"
                        backgroundColor={active() ? c().sidebarRowActive : undefined}
                        onMouseDown={() => {
                          if (trig().kind === "/") {
                            applyComposerText(item.insert);
                            void handleSubmitPrompt();
                          } else {
                            acceptTriggerItem(trig(), absIdx());
                          }
                        }}
                      >
                        <HighlightedText
                          text={item.label}
                          indices={item.matchIndices}
                          fg={active() ? c().text : c().sidebarForeground}
                          matchFg={c().accent}
                          bold={active()}
                        />
                        <Show when={item.desc && descWidth() > 0}>
                          <text fg={c().textMuted} flexShrink={1} wrapMode="none">
                            {` ${truncateText(item.desc!, descWidth())}`}
                          </text>
                        </Show>
                      </box>
                    );
                  }}
                </For>
              </Show>
            </box>
          );
        }}
      </Show>

      {/* Reply Quote / Attachments Context Strip */}
      <Show when={scopedReplyQuote() || scopedComposerAttachments().length > 0}>
        <box flexDirection="row" gap={2} paddingLeft={2} paddingRight={2} flexShrink={0}>
          <Show when={scopedReplyQuote()}>
            <text
              fg={ui.theme().semantic.info}
              onMouseDown={() => ui.appState.setReplyQuoteForKey(composerScopeKey(), null)}
            >
              {`${ui.icons().reply} "${truncateText(scopedReplyQuote()!, 42)}" ${ui.icons().close}`}
            </text>
          </Show>
          <Show when={scopedComposerAttachments().length > 0}>
            <text
              fg={c().accent}
              onMouseDown={() => ui.appState.setComposerAttachmentsForKey(composerScopeKey(), [])}
            >
              {`${ui.icons().attachment} ${scopedComposerAttachments().length} file${scopedComposerAttachments().length === 1 ? "" : "s"} ${ui.icons().close}`}
            </text>
          </Show>
        </box>
      </Show>

      {/* Borderless Auto-Growing Composer Dock (1–8 lines, hairline top + left rail) */}
      <Show
        when={!isLinkedReadOnly()}
        fallback={
          <box
            flexDirection="row"
            justifyContent="space-between"
            flexShrink={0}
            width="100%"
            border={["top"]}
            borderColor={c().border}
            backgroundColor={c().surface}
            paddingLeft={1}
            paddingRight={1}
          >
            <text fg={c().textMuted} wrapMode="none">
              {`${ui.icons().link} Read-only linked thread${linkedLabel() ? ` (${linkedLabel()})` : ""} · j/k navigate · y yank`}
            </text>
          </box>
        }
      >
        <box
          flexDirection="column"
          flexShrink={0}
          width="100%"
          border={["top"]}
          borderColor={composerFocused() && isFocused() ? c().accent : c().border}
          backgroundColor={c().surface}
          paddingLeft={1}
          paddingRight={1}
          onMouseDown={() => {
            ui.appState.closeDetailsPopover();
            setActiveSecretInput(null);
            setComposerFocused(true);
          }}
        >
          <box
            flexDirection="row"
            width="100%"
            border={["left"]}
            borderColor={composerFocused() && isFocused() ? c().accent : c().border}
            paddingLeft={1}
          >
            <textarea
              ref={(el) => {
                textareaRef = el;
              }}
              focused={isComposerActive() && isSurfaceInteractive()}
              initialValue={composerText()}
              placeholder={
                isRunning()
                  ? canSteer()
                    ? "Queue follow-up or Ctrl+Enter to steer…"
                    : "Queue follow-up…"
                  : composerFocused()
                    ? "Ask anything… (@ files, $ skills, / cmds, Ctrl+G $EDITOR, Esc normal)"
                    : "Press i to compose · j/k navigate · Space leader · ? keymap"
              }
              height={composerLines()}
              width="100%"
              keyBindings={composerKeyBindings()}
              textColor={c().text}
              backgroundColor={c().surface}
              onContentChange={() => {
                if (suppressProgrammaticContentChange) return;
                const val = textareaRef?.plainText ?? "";
                if (val !== composerText()) {
                  setHistoryCursor(null);
                  refreshProviderWorkspaceSnapshot();
                  setTriggerMenuArmed(true);
                }
                setComposerText(val);
                setComposerCursorIndex(readComposerCursorIndex(val));
                ui.appState.setDraftText(draftKey(), val);
              }}
              onCursorChange={() => {
                if (suppressProgrammaticContentChange) return;
                const val = textareaRef?.plainText ?? composerText();
                setComposerCursorIndex(readComposerCursorIndex(val));
              }}
              onSubmit={() => {
                void handleSubmitPrompt();
              }}
            />
          </box>
        </box>
      </Show>

      {/* Unified 1-Line Powerline / Neovim-Style Statusline */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        gap={1}
        width="100%"
        height={1}
        flexShrink={0}
        backgroundColor={ui.compactChrome() ? c().canvas : c().chrome}
        overflow="hidden"
      >
        {/* Left: Mode Pill + Branch/Worktree/Env + Model/Effort/Permission */}
        <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
          <box
            backgroundColor={modePillBg()}
            flexShrink={0}
            onMouseDown={() => {
              if (!isLinkedReadOnly()) setComposerFocused((f) => !f);
            }}
          >
            <text fg={modePillFg()} wrapMode="none">
              <strong>{modePillLabel()}</strong>
            </text>
          </box>

          <Show when={statuslineLayout().showBranch}>
            <text
              fg={effectiveWorkspaceMode() === "worktree" ? c().accent : c().textMuted}
              flexShrink={0}
              wrapMode="none"
              onMouseDown={() =>
                void ui.dispatchCommand(
                  scopedShell() === null && !branchBadge() ? "composer.workspace" : "composer.branch",
                )
              }
            >
              {statuslineLayout().branchText}
            </text>
          </Show>

          <Show when={statuslineLayout().showEnv}>
            <text fg={c().textMuted} flexShrink={0} wrapMode="none">
              {statuslineLayout().envText}
            </text>
          </Show>

          <Show when={statuslineLayout().showModel}>
            <text
              fg={c().accent}
              flexShrink={0}
              wrapMode="none"
              onMouseDown={() => void ui.dispatchCommand("modelPicker.toggle")}
            >
              {statuslineLayout().modelText}
            </text>
          </Show>

          <Show when={statuslineLayout().showEffort}>
            <text
              fg={c().textMuted}
              flexShrink={0}
              wrapMode="none"
              onMouseDown={() => void ui.dispatchCommand("composer.effort")}
            >
              {statuslineLayout().effortText}
            </text>
          </Show>

          <Show when={statuslineLayout().showPermission}>
            <text
              fg={
                effectiveInteractionMode() === "plan"
                  ? ui.theme().semantic.indigo
                  : c().textMuted
              }
              flexShrink={0}
              wrapMode="none"
              onMouseDown={() => {
                if (isLinkedReadOnly()) return;
                void ui.dispatchCommand(
                  effectiveInteractionMode() === "plan"
                    ? "composer.togglePlanMode"
                    : "composer.mode",
                  { targetThread: isPinnedPane() ? threadRef() : undefined },
                );
              }}
            >
              {statuslineLayout().permissionText}
            </text>
          </Show>
        </box>

        {/* Right: Diff Delta · Context Meter · Block Pos · Stash · Queue · Live Spinner */}
        <Show when={statuslineLayout().rightWidth > 0}>
          <box flexDirection="row" gap={1} flexShrink={0} paddingRight={1}>
            <Show when={statuslineLayout().showDiffDelta ? workingTreeDelta() : null}>
              {(delta) => (
                <box
                  flexDirection="row"
                  gap={0}
                  flexShrink={0}
                  onMouseDown={() => void ui.dispatchCommand("diff.toggle")}
                >
                  <text fg={ui.theme().semantic.success} wrapMode="none">
                    {`+${delta().insertions}`}
                  </text>
                  <text fg={c().error} wrapMode="none">
                    {` -${delta().deletions}`}
                  </text>
                </box>
              )}
            </Show>
            <Show when={statuslineLayout().contextMeterMode !== "hidden" ? contextMeter() : null}>
              {(meter) => {
                const meterColor = () =>
                  meter().tone === "error"
                    ? c().error
                    : meter().tone === "warning"
                      ? c().warning
                      : ui.theme().semantic.success;
                return (
                  <text
                    fg={meterColor()}
                    flexShrink={0}
                    wrapMode="none"
                    onMouseDown={() => void ui.dispatchCommand("usage.open")}
                  >
                    {statuslineLayout().contextMeterText}
                  </text>
                );
              }}
            </Show>
            <Show when={statuslineLayout().showBlockPosition}>
              <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                {statuslineLayout().blockPositionText}
              </text>
            </Show>
            <Show when={statuslineLayout().showStash}>
              <text
                fg={c().textMuted}
                flexShrink={0}
                wrapMode="none"
                onMouseDown={() => void ui.surfaceManager.openOverlay({ kind: "stash-picker" })}
              >
                {statuslineLayout().stashText}
              </text>
            </Show>
            <Show when={statuslineLayout().showQueue}>
              <text fg={c().warning} flexShrink={0} wrapMode="none">
                {statuslineLayout().queueText}
              </text>
            </Show>
            <Show when={statuslineLayout().showCheckpoints}>
              <text
                fg={c().textMuted}
                flexShrink={0}
                wrapMode="none"
                onMouseDown={() => {
                  if (isLinkedReadOnly()) return;
                  void ui.dispatchCommand("thread.undo", {
                    targetThread: isPinnedPane() ? threadRef() : undefined,
                  });
                }}
              >
                {statuslineLayout().checkpointText}
              </text>
            </Show>
            <Show
              when={statuslineLayout().showStopIndicator}
              fallback={
                <Show when={statuslineLayout().helpHintMode !== "hidden"}>
                  <text
                    fg={c().textMuted}
                    flexShrink={0}
                    wrapMode="none"
                    onMouseDown={() => void ui.dispatchCommand("keymap.open")}
                  >
                    {statuslineLayout().helpHintText}
                  </text>
                </Show>
              }
            >
              <text
                fg={toneColor(ui.theme(), stopIndicator().tone)}
                flexShrink={0}
                wrapMode="none"
                onMouseDown={() => {
                  if (isLinkedReadOnly() || !stopIndicator().canStop) return;
                  void ui.dispatchCommand("thread.stop", {
                    targetThread: isPinnedPane() ? threadRef() : undefined,
                  });
                }}
              >
                <strong>
                  {stopIndicator().state === "running"
                    ? statuslineLayout().stopIndicatorCompact
                      ? spinner()
                      : `${spinner()} ${elapsedLabel()}`
                    : statuslineLayout().stopIndicatorText}
                </strong>
              </text>
            </Show>
          </box>
        </Show>
      </box>

      <Show when={showDetailsPopover()}>
        <DetailsSurface
          focused={isFocused()}
          boundThread={threadRef()}
          paneWidth={paneWidth()}
          headerVisible={headerVisible()}
        />
      </Show>

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
