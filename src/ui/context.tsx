import { useRenderer, useTerminalDimensions } from "@opentui/solid";
import type { SupervisorConnectionState } from "@t3tools/client-runtime/connection";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import {
  CommandId,
  MessageId,
  ThreadId,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerConfig,
} from "@t3tools/contracts";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import * as DateTime from "effect/DateTime";
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  useContext,
  type Accessor,
  type ParentComponent,
} from "solid-js";
import type { SurfaceManagerContext, SurfaceRecord } from "../daemon/surfaceManager.ts";
import {
  buildOsc52Clipboard,
  buildOscNotification,
  buildOscTitle,
} from "../runtime/osc.ts";
import { useAtom, useDynamicAtom } from "../runtime/solidBridge.ts";
import type { SurfaceKind } from "../state/appState.ts";
import {
  extractScriptCommandId,
  getCommandMetadata,
} from "../state/keybindingCommands.ts";
import {
  createTuiKeyContext,
  stepKeySequence,
  type TuiCommandId,
  type TuiKeyContext,
  type TuiKeyContextInput,
} from "../state/keybindings.ts";
import {
  applyReasoningEffortOption,
  buildNewThreadStartTurnBootstrap,
  extractSelectionEffortLabel,
  resolveEffectiveModelSelection,
  resolveEffectiveWorkspaceMode,
  resolveReasoningOptionDescriptor,
  resolveWorktreeBaseBranch,
  resolveWorktreeStartFromOrigin,
  type DraftThreadOptions,
} from "../state/newThreadDefaults.ts";
import { filterListedThreads, stepListedThread } from "../state/threadVisibility.ts";
import {
  computeNextSnoozeWakeDelayMs,
  partitionPresentedSidebarThreads,
  presentSidebarThreads,
  resolveArchiveActionState,
  resolveNextSnoozeWakeAtFromPresented,
  resolveSnoozeActionState,
  resolveThreadPullRequestSummary,
} from "../state/sidebarThreads.ts";
import {
  createOscTrackerState,
  formatThreadOscTitle,
  stepOscTrackerBatch,
} from "../state/oscStatus.ts";
import {
  buildThreadStatusContext,
  isThreadSettled,
  presentThreadForStatus,
  resolveThreadStatusBadge,
  type ThreadStatusBadge,
  type ThreadStatusContext,
} from "../state/threadStatus.ts";
import {
  canThreadSteerActiveRun,
  executePromoteOrResumeQueuedRun,
  executeRevertCheckpoint,
  executeStopThreadTurn,
  isThreadExecutionRunning,
  presentRunStop,
  resolvePinnedSurfaceThreadRef,
  resolveThreadComposerDispatchMode,
  resolveUndoCheckpointEligibility,
  type BackgroundWorkStopRequest,
} from "../state/threadExecution.ts";
import { resolveToggleReadAction } from "../state/threadVisits.ts";
import { isSelectedFileStaleForCwd } from "../state/workspaceSurfaces.ts";
import {
  buildSyntaxStyleForRenderer,
  resolveTuiTheme,
  type ResolvedTuiTheme,
} from "./theme/palette.ts";
import { getFileIcon, getIcons, type TuiIcons } from "./theme/icons.ts";
import type { ColorInput, KeyEvent, SyntaxStyle } from "@opentui/core";

export { resolveThreadStatusBadge, type ThreadStatusBadge };

export interface ScopedProject {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly project: OrchestrationProjectShell;
}

export interface ScopedThread {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly thread: OrchestrationV2ThreadShell;
  readonly project: OrchestrationProjectShell | null;
}

export function formatRelativeTime(
  input: DateTime.Utc | string | number | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!input) return "";
  const ms =
    typeof input === "number"
      ? input
      : typeof input === "string"
        ? Date.parse(input)
        : DateTime.toEpochMillis(input);
  if (!Number.isFinite(ms)) return "";
  const rawDiffSec = Math.floor((nowMs - ms) / 1000);
  if (rawDiffSec < 0) {
    const ahead = -rawDiffSec;
    if (ahead < 60) return "in <1m";
    if (ahead < 3600) return `in ${Math.floor(ahead / 60)}m`;
    if (ahead < 86400) return `in ${Math.floor(ahead / 3600)}h`;
    return `in ${Math.floor(ahead / 86400)}d`;
  }
  if (rawDiffSec < 45) return "now";
  if (rawDiffSec < 3600) return `${Math.floor(rawDiffSec / 60)}m`;
  if (rawDiffSec < 86400) return `${Math.floor(rawDiffSec / 3600)}h`;
  if (rawDiffSec < 86400 * 14) return `${Math.floor(rawDiffSec / 86400)}d`;
  return `${Math.floor(rawDiffSec / (86400 * 7))}w`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return `${min}m ${remSec}s`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h ${remMin}m`;
}

export function truncateText(text: string, max: number): string {
  if (max <= 1) return text.slice(0, Math.max(0, max));
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export function toneColor(theme: ResolvedTuiTheme, tone: ThreadStatusBadge["tone"]): ColorInput {
  switch (tone) {
    case "info":
      return theme.semantic.info;
    case "warning":
      return theme.colors.warning;
    case "indigo":
      return theme.semantic.indigo;
    case "error":
      return theme.colors.error;
    case "success":
      return theme.semantic.success;
    case "guest":
      return theme.semantic.guest;
    case "muted":
      return theme.colors.textMuted;
  }
}

export interface T3UiContextValue extends SurfaceManagerContext {
  readonly surface: SurfaceRecord;
  readonly theme: Accessor<ResolvedTuiTheme>;
  readonly compactChrome: Accessor<boolean>;
  readonly icons: Accessor<TuiIcons>;
  readonly fileIcon: (filePath: string, isDirectory?: boolean) => string;
  readonly syntaxStyle: Accessor<SyntaxStyle>;
  readonly environmentIds: Accessor<ReadonlyArray<EnvironmentId>>;
  readonly environmentLabels: Accessor<ReadonlyMap<EnvironmentId, string>>;
  readonly primaryEnvId: Accessor<EnvironmentId | null>;
  readonly activeServerConfig: Accessor<ServerConfig | null>;
  readonly serverConfigsByEnv: Accessor<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly connectionStatesByEnv: Accessor<ReadonlyMap<EnvironmentId, SupervisorConnectionState>>;
  readonly shellSnapshotsByEnv: Accessor<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>;
  readonly activeShellSnapshot: Accessor<OrchestrationV2ShellSnapshot | null>;
  readonly allProjects: Accessor<ReadonlyArray<ScopedProject>>;
  readonly allThreads: Accessor<ReadonlyArray<ScopedThread>>;
  readonly threadStatusContext: Accessor<ThreadStatusContext>;
  readonly snoozeWakeClock: Accessor<number>;
  readonly resolveThreadBadge: (
    scoped: Pick<ScopedThread, "environmentId" | "thread">,
  ) => ThreadStatusBadge;
  readonly listedThreads: Accessor<ReadonlyArray<ScopedThread>>;
  readonly snoozeThread: (
    presented: EnvironmentThreadShell,
    durationMs: number,
    toastLabel: string,
  ) => boolean;
  readonly unsnoozeThread: (presented: EnvironmentThreadShell) => void;
  readonly archiveThread: (presented: EnvironmentThreadShell) => boolean;
  readonly activeThreadShell: Accessor<ScopedThread | null>;
  readonly activeProject: Accessor<ScopedProject | null>;
  readonly resolvedModelSelection: Accessor<ModelSelection>;
  readonly startNewDraftForProject: (
    envId: EnvironmentId,
    projectId: ProjectId | null,
    options?: DraftThreadOptions,
  ) => void;
  readonly dispatchCommand: (
    command: TuiCommandId,
    options?: { readonly targetThread?: ScopedThreadRef | null },
  ) => Promise<void>;
  readonly presentThread: (scoped: ScopedThread) => EnvironmentThreadShell;
  readonly backgroundWorkStopRequest: Accessor<BackgroundWorkStopRequest | null>;
  readonly registerBoundThread: (getRef: Accessor<ScopedThreadRef | null>) => () => void;
  readonly copyToClipboard: (text: string, label?: string) => void;
  readonly openExternalUrl: (url: string) => void;
  readonly openFileInEditor: (filePath: string, line?: number) => Promise<void>;
  readonly switchEnvironment: (envId: EnvironmentId) => void;
  readonly editDraftInExternalEditor: (
    initialText: string,
    onSync: (nextText: string) => void,
  ) => Promise<void>;
  readonly sendPrompt: (options: {
    readonly text: string;
    readonly steer?: boolean;
    readonly queue?: boolean;
    readonly background?: boolean;
    readonly targetThread?: ScopedThreadRef | null;
    readonly runtimeMode?: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
  }) => Promise<boolean>;
  readonly pendingChords: Accessor<ReadonlyArray<string>>;
  readonly clearPendingChords: () => void;
  readonly evaluateWhenContext: () => TuiKeyContext;
  readonly registerSurfaceKeyContext: (
    id: string,
    getContextKeys: Accessor<Partial<TuiKeyContextInput> & { readonly active?: boolean }>,
  ) => () => void;
}

const T3UiContext = createContext<T3UiContextValue>();

export function useT3Ui(): T3UiContextValue {
  const ctx = useContext(T3UiContext);
  if (!ctx) throw new Error("useT3Ui must be called inside <T3UiProvider>");
  return ctx;
}

export const T3UiProvider: ParentComponent<{
  readonly managerContext: SurfaceManagerContext;
  readonly surface: SurfaceRecord;
}> = (props) => {
  const renderer = useRenderer();
  const dims = useTerminalDimensions();
  const { runtime, appState, surfaceManager, mux } = props.managerContext;

  const catalog = useAtom(runtime.registry, runtime.atoms.catalog.catalogValueAtom);

  const environmentIds = createMemo<ReadonlyArray<EnvironmentId>>(() => [
    ...enabledEnvironmentIds(catalog()),
  ]);

  const environmentLabels = createMemo<ReadonlyMap<EnvironmentId, string>>(() => {
    const map = new Map<EnvironmentId, string>();
    for (const [id, entry] of catalog().entries) {
      map.set(id, entry.target.label || id);
    }
    return map;
  });

  const primaryEnvId = createMemo<EnvironmentId | null>(() => {
    const activeThreadEnv = appState.activeThread()?.environmentId;
    const activeDraftEnv = appState.activeDraft()?.environmentId;
    const selected = appState.activeEnvironmentId();
    const ids = environmentIds();
    if (activeThreadEnv && ids.includes(activeThreadEnv)) return activeThreadEnv;
    if (activeDraftEnv && ids.includes(activeDraftEnv)) return activeDraftEnv;
    if (selected && ids.includes(selected)) return selected;
    return ids[0] ?? null;
  });

  const isNotificationOwner =
    props.surface.primary &&
    (props.surface.kind === "single-shell" || props.surface.kind === "thread");
  const hasShellSnapshotStatusAtom = runtime.atoms.allShellSnapshotStatusesAtom != null;

  const shellSnapshotsByEnv = useDynamicAtom<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>(
    runtime.registry,
    () => runtime.atoms.allShellSnapshotsAtom ?? null,
    new Map(),
  );

  const shellSnapshotStatusesByEnv = useDynamicAtom<
    ReadonlyMap<EnvironmentId, EnvironmentShellState["status"]>
  >(
    runtime.registry,
    () => (isNotificationOwner ? (runtime.atoms.allShellSnapshotStatusesAtom ?? null) : null),
    new Map(),
  );

  const serverConfigsByEnv = useDynamicAtom<ReadonlyMap<EnvironmentId, ServerConfig>>(
    runtime.registry,
    () => runtime.atoms.allServerConfigsAtom ?? null,
    new Map(),
  );

  const connectionStatesByEnv = useDynamicAtom<
    ReadonlyMap<EnvironmentId, SupervisorConnectionState>
  >(
    runtime.registry,
    () => runtime.atoms.allConnectionStatesAtom ?? null,
    new Map(),
  );

  const activeServerConfig = createMemo<ServerConfig | null>(() => {
    const id = primaryEnvId();
    if (!id) return null;
    return serverConfigsByEnv().get(id) ?? null;
  });

  const activeShellSnapshot = createMemo<OrchestrationV2ShellSnapshot | null>(() => {
    const id = primaryEnvId();
    if (!id) return null;
    return shellSnapshotsByEnv().get(id) ?? null;
  });

  const allProjects = createMemo<ReadonlyArray<ScopedProject>>(() => {
    const snaps = shellSnapshotsByEnv();
    const labels = environmentLabels();
    const out: ScopedProject[] = [];
    for (const [envId, snap] of snaps) {
      const label = labels.get(envId) ?? envId;
      for (const project of snap.projects) {
        if (project.archivedAt) continue;
        out.push({ environmentId: envId, environmentLabel: label, project });
      }
    }
    return out;
  });

  const allThreads = createMemo<ReadonlyArray<ScopedThread>>(() => {
    const snaps = shellSnapshotsByEnv();
    const labels = environmentLabels();
    const out: ScopedThread[] = [];
    for (const [envId, snap] of snaps) {
      const label = labels.get(envId) ?? envId;
      const byProject = new Map(snap.projects.map((p) => [p.id, p]));
      for (const thread of snap.threads) {
        if (thread.deletedAt || thread.archivedAt) continue;
        out.push({
          environmentId: envId,
          environmentLabel: label,
          thread,
          project: byProject.get(thread.projectId) ?? null,
        });
      }
    }
    return out;
  });

  const threadStatusContext = createMemo<ThreadStatusContext>(() =>
    buildThreadStatusContext(allThreads(), {
      connectionStatesByEnv: connectionStatesByEnv(),
    }),
  );

  // Hoisted one-shot snooze wake clock shared across SidebarSurface, DetailsSurface, OverlaySurface,
  // listedThreads, and thread.jump.1..9. Exposes `Math.max(Date.now(), snoozeWakeTick())` so reactive
  // readers subscribe to wake ticks AND always observe fresh wall-clock time without freezing at mount.
  const [snoozeWakeTick, setSnoozeWakeTick] = createSignal(Date.now(), { equals: false });
  const snoozeWakeClock = () => Math.max(Date.now(), snoozeWakeTick());

  const presentedListedThreads = createMemo(() =>
    presentSidebarThreads(filterListedThreads(allThreads()), threadStatusContext()),
  );

  const nextSnoozeWakeAt = createMemo(() =>
    resolveNextSnoozeWakeAtFromPresented(presentedListedThreads(), snoozeWakeClock()),
  );
  createEffect(() => {
    const nowMs = Math.max(Date.now(), snoozeWakeTick());
    const delay = computeNextSnoozeWakeDelayMs(nextSnoozeWakeAt(), nowMs);
    if (delay === null) return;
    const timer = setTimeout(() => {
      setSnoozeWakeTick(Date.now());
    }, delay);
    onCleanup(() => clearTimeout(timer));
  });

  const resolveThreadBadge = (
    scoped: Pick<ScopedThread, "environmentId" | "thread">,
  ): ThreadStatusBadge =>
    resolveThreadStatusBadge(scoped.thread, icons(), {
      environmentId: scoped.environmentId,
      context: threadStatusContext(),
      nowMs: snoozeWakeClock(),
    });

  const listedThreads = createMemo<ReadonlyArray<ScopedThread>>(() =>
    partitionPresentedSidebarThreads(presentedListedThreads(), {
      nowMs: snoozeWakeClock(),
      boringSidebar: appState.preferences().boringSidebar,
    }).ordered.map((entry) => entry.item),
  );

  const snoozeThread = (
    presented: EnvironmentThreadShell,
    durationMs: number,
    toastLabel: string,
  ): boolean => {
    const nowMs = Date.now();
    const state = resolveSnoozeActionState(presented, nowMs);
    if (!state.canSnooze) {
      appState.pushToast(state.blockedReason, "warning");
      return false;
    }
    void runAtomCommand(runtime.registry, runtime.atoms.threadCommands.snooze, {
      environmentId: presented.environmentId,
      input: {
        threadId: presented.id,
        snoozedUntil: new Date(nowMs + durationMs).toISOString(),
      },
    });
    appState.pushToast(toastLabel, "info");
    return true;
  };

  const unsnoozeThread = (presented: EnvironmentThreadShell): void => {
    void runAtomCommand(runtime.registry, runtime.atoms.threadCommands.unsnooze, {
      environmentId: presented.environmentId,
      input: { threadId: presented.id, reason: "user" },
    });
    appState.pushToast("Thread woken", "info");
  };

  const archiveThread = (presented: EnvironmentThreadShell): boolean => {
    const state = resolveArchiveActionState(presented);
    if (!state.canArchive) {
      appState.pushToast(state.blockedReason, "warning");
      return false;
    }
    void runAtomCommand(runtime.registry, runtime.atoms.threadCommands.archive, {
      environmentId: presented.environmentId,
      input: { threadId: presented.id },
    });
    appState.pushToast("Archived thread", "info");
    return true;
  };

  // Auto-select first environment and first active listed thread across all connected environments
  createEffect(() => {
    const id = primaryEnvId();
    if (id && appState.activeEnvironmentId() !== id) {
      appState.setActiveEnvironmentId(id);
    }
    if (!appState.activeThread() && !appState.activeDraft()) {
      const candidates = listedThreads();
      const firstActive = candidates.find((t) => !isThreadSettled(t.thread)) ?? candidates[0];
      if (firstActive) {
        appState.selectThread(firstActive.environmentId, firstActive.thread.id, false);
      }
    }
  });

  const activeThreadShell = createMemo<ScopedThread | null>(() => {
    const sel = appState.activeThread();
    if (!sel) return null;
    return (
      allThreads().find(
        (t) => t.environmentId === sel.environmentId && t.thread.id === sel.threadId,
      ) ?? null
    );
  });

  const activeProject = createMemo<ScopedProject | null>(() => {
    const thread = activeThreadShell();
    if (thread?.project) {
      return {
        environmentId: thread.environmentId,
        environmentLabel: thread.environmentLabel,
        project: thread.project,
      };
    }
    const draft = appState.activeDraft();
    if (draft?.projectId) {
      return (
        allProjects().find(
          (p) => p.environmentId === draft.environmentId && p.project.id === draft.projectId,
        ) ??
        allProjects().find((p) => p.project.id === draft.projectId) ??
        null
      );
    }
    const filterProj = appState.selectedProjectId();
    if (filterProj) {
      return allProjects().find((p) => p.project.id === filterProj) ?? null;
    }
    return allProjects()[0] ?? null;
  });

  const theme = createMemo<ResolvedTuiTheme>(() => {
    const prefs = appState.preferences();
    const tui = appState.tuiSettings();
    const custom: ThemeDefinition[] = (activeServerConfig()?.environmentThemes ?? [])
      .filter((et) => et.colors !== undefined)
      .map((et) => ({
        id: et.id,
        label: et.name,
        appearance: et.appearance,
        colors: et.colors as ThemeDefinition["colors"],
        variants: et.variants as ThemeDefinition["variants"],
      }));
    return resolveTuiTheme(prefs.themeId, prefs.appearance, custom, {
      transparentBackground: tui.transparentBackground,
      ansiColors: tui.ansiColors,
    });
  });

  const compactChrome = createMemo<boolean>(() => {
    const mode = appState.tuiSettings().compactChrome;
    if (mode === "always") return true;
    if (mode === "never") return false;
    return surfaceManager.isNativeSplitMode || dims().width < 92 || dims().height < 22;
  });

  const icons = createMemo<TuiIcons>(() => getIcons(appState.tuiSettings().nerdFontIcons));
  const fileIcon = (filePath: string, isDirectory = false) =>
    getFileIcon(filePath, appState.tuiSettings().nerdFontIcons, isDirectory);

  // Per-renderer SyntaxStyle rebuilt whenever theme changes and destroyed cleanly on unmount
  let currentSyntaxStyle = buildSyntaxStyleForRenderer(renderer, theme());
  const syntaxStyle = createMemo<SyntaxStyle>(() => {
    const t = theme();
    const next = buildSyntaxStyleForRenderer(renderer, t);
    const prev = currentSyntaxStyle;
    currentSyntaxStyle = next;
    if (prev !== next) {
      try {
        prev.destroy();
      } catch {}
    }
    return next;
  });
  onCleanup(() => {
    try {
      currentSyntaxStyle.destroy();
    } catch {}
  });

  const copyToClipboard = (text: string, label = "Copied to clipboard") => {
    let copied = false;
    // Always emit OSC 52 over the active attach TTY stream so SSH & remote multiplexers copy cleanly
    if (props.surface.tty) {
      try {
        props.surface.tty.writeRaw(buildOsc52Clipboard(text));
        copied = true;
      } catch {}
    }
    try {
      const cmd =
        process.platform === "darwin"
          ? ["pbcopy"]
          : process.env.WAYLAND_DISPLAY
            ? ["wl-copy"]
            : ["xclip", "-selection", "clipboard"];
      const proc = Bun.spawnSync(cmd, { stdin: new Response(text) });
      if (proc.exitCode === 0) copied = true;
    } catch {}
    if (!copied) {
      try {
        renderer.copyToClipboardOSC52(text);
        copied = true;
      } catch {}
    }
    appState.pushToast(copied ? label : "Could not copy to clipboard", copied ? "success" : "warning");
  };

  const openFileInEditor = async (filePath: string, line?: number) => {
    const cwd =
      activeThreadShell()?.thread.worktreePath ??
      activeProject()?.project.workspaceRoot ??
      process.cwd();
    const resolvedPath = filePath.startsWith("/") ? filePath : `${cwd}/${filePath}`;
    await surfaceManager.openInTerminalEditor({
      surfaceId: props.surface.id,
      filePath: resolvedPath,
      line,
      cwd,
    });
  };

  const editDraftInExternalEditor = async (
    initialText: string,
    onSync: (nextText: string) => void,
  ) => {
    const cwd =
      activeThreadShell()?.thread.worktreePath ??
      activeProject()?.project.workspaceRoot ??
      process.cwd();
    await surfaceManager.editDraftInEditor({
      surfaceId: props.surface.id,
      initialText,
      cwd,
      onSync,
    });
  };

  // Per-pane OSC 2 titles (derived from this pane's active or pinned thread)
  let lastEmittedTitle = "";
  createEffect(() => {
    const tty = props.surface.tty;
    if (!tty) return;
    if (props.surface.kind !== "single-shell" && props.surface.kind !== "thread") {
      const staticTitle = `${props.surface.title} — t3pane`;
      if (staticTitle !== lastEmittedTitle) {
        lastEmittedTitle = staticTitle;
        tty.writeRaw(buildOscTitle(staticTitle));
      }
      return;
    }

    const pinnedEnvId = props.surface.params?.environmentId;
    const pinnedThreadId = props.surface.params?.threadId;
    const isPinnedThreadPane =
      props.surface.kind === "thread" && Boolean(pinnedEnvId && pinnedThreadId);
    const target = isPinnedThreadPane
      ? (allThreads().find(
          (t) => t.environmentId === pinnedEnvId && t.thread.id === pinnedThreadId,
        ) ?? null)
      : activeThreadShell();
    const presented = target
      ? presentThreadForStatus(target.thread, {
          environmentId: target.environmentId,
          context: threadStatusContext(),
        })
      : null;

    const nextTitle = formatThreadOscTitle(presented, props.surface.title, snoozeWakeClock());
    if (nextTitle !== lastEmittedTitle) {
      lastEmittedTitle = nextTitle;
      tty.writeRaw(buildOscTitle(nextTitle));
    }
  });

  // Single-owner OSC 9/777 desktop notifications across all listed threads.
  // Only the primary thread or single-shell surface owns notifications so secondary,
  // pinned, and subagent split panes never double-fire.
  let oscTrackerState = createOscTrackerState();
  createEffect(() => {
    if (!isNotificationOwner) return;
    const tty = props.surface.tty;
    if (!tty) return;

    const statuses = shellSnapshotStatusesByEnv();
    const liveEnvironmentIds = new Set<string>();
    for (const envId of shellSnapshotsByEnv().keys()) {
      const status = statuses.get(envId);
      if (!hasShellSnapshotStatusAtom || status === "live") {
        liveEnvironmentIds.add(envId);
      }
    }
    if (liveEnvironmentIds.size === 0) return;

    const livePresentedThreads = presentedListedThreads()
      .filter((entry) => liveEnvironmentIds.has(entry.item.environmentId))
      .map((entry) => entry.presented);

    const result = stepOscTrackerBatch({
      state: oscTrackerState,
      threads: livePresentedThreads,
      nowMs: snoozeWakeClock(),
      pruneEnvironmentIds: liveEnvironmentIds,
    });
    oscTrackerState = result.nextState;

    if (result.notifications.length > 0) {
      const useOsc777 = Boolean(tty.env.GHOSTTY_RESOURCES_DIR || tty.env.VTE_VERSION);
      for (const notification of result.notifications) {
        tty.writeRaw(
          buildOscNotification(notification.message, {
            title: "t3pane",
            useOsc777,
          }),
        );
      }
    }
  });

  const openExternalUrl = (url: string) => {
    try {
      const opener = process.platform === "darwin" ? "open" : "xdg-open";
      Bun.spawn([opener, url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
      appState.pushToast(`Opened ${url}`, "info");
    } catch {
      appState.pushToast(`Open URL: ${url}`, "info");
    }
  };

  const resolveConfigForEnv = (envId: EnvironmentId | null | undefined): ServerConfig | null =>
    (envId ? serverConfigsByEnv().get(envId) : null) ?? activeServerConfig();

  const resolvedModelSelection = createMemo<ModelSelection>(() => {
    const active = activeThreadShell();
    const proj = activeProject();
    const targetEnvId =
      active?.environmentId ??
      appState.activeDraft()?.environmentId ??
      proj?.environmentId ??
      primaryEnvId();
    return resolveEffectiveModelSelection({
      config: resolveConfigForEnv(targetEnvId),
      project: active?.project ?? proj?.project ?? null,
      existingSelection: active?.thread.modelSelection ?? null,
      pickedProvider: appState.selectedProvider(),
      pickedModel: appState.selectedModel(),
      pickedEffort: appState.selectedEffort(),
    });
  });

  const startNewDraftForProject = (
    envId: EnvironmentId,
    projectId: ProjectId | null,
    options?: DraftThreadOptions,
  ) => {
    const curDraft = appState.activeDraft();
    const curProj = activeProject();
    const sameProjectContext =
      curDraft === null &&
      curProj !== null &&
      curProj.environmentId === envId &&
      curProj.project.id === projectId;
    const baseBranch =
      options?.baseBranch !== undefined
        ? options.baseBranch
        : sameProjectContext
          ? appState.baseBranch()
          : null;
    if (options?.workspaceMode !== undefined) {
      appState.startNewDraft(envId, projectId, { ...options, baseBranch });
      return;
    }
    const cfg = resolveConfigForEnv(envId);
    const proj =
      projectId !== null
        ? (allProjects().find((p) => p.environmentId === envId && p.project.id === projectId)
            ?.project ?? null)
        : null;
    const mode = resolveEffectiveWorkspaceMode({
      workspaceModeExplicit: sameProjectContext && appState.workspaceModeExplicit(),
      workspaceMode: appState.workspaceMode(),
      config: cfg,
      project: proj,
      localFallback: appState.preferences().defaultWorkspaceMode,
    });
    appState.startNewDraft(envId, projectId, {
      ...options,
      workspaceMode: mode,
      baseBranch,
    });
  };

  const [backgroundWorkStopRequest, setBackgroundWorkStopRequest] =
    createSignal<BackgroundWorkStopRequest | null>(null);

  const [registeredBoundThread, setRegisteredBoundThread] =
    createSignal<Accessor<ScopedThreadRef | null> | null>(null);
  const registerBoundThread = (getRef: Accessor<ScopedThreadRef | null>): (() => void) => {
    setRegisteredBoundThread(() => getRef);
    return () => {
      setRegisteredBoundThread((cur) => (cur === getRef ? null : cur));
    };
  };

  const pinnedSurfaceThreadRef = createMemo<ScopedThreadRef | null>(() =>
    resolvePinnedSurfaceThreadRef({
      boundThread: registeredBoundThread()?.() ?? null,
      surfaceKind: props.surface.kind,
      surfaceParams: props.surface.params,
    }),
  );

  const findScopedThread = (ref: ScopedThreadRef): ScopedThread | null =>
    allThreads().find(
      (t) => t.environmentId === ref.environmentId && t.thread.id === ref.threadId,
    ) ?? null;

  const paneThreadShell = createMemo<ScopedThread | null>(() => {
    const pinned = pinnedSurfaceThreadRef();
    if (pinned) return findScopedThread(pinned);
    return activeThreadShell();
  });

  const presentThread = (scoped: ScopedThread): EnvironmentThreadShell =>
    presentThreadForStatus(scoped.thread, {
      environmentId: scoped.environmentId,
      context: threadStatusContext(),
    });

  const resolveCommandTargetThread = (
    explicitRef?: ScopedThreadRef | null,
  ): {
    readonly thread: ScopedThread | null;
    readonly isPinned: boolean;
    readonly isReadOnly: boolean;
  } => {
    const pinnedRef = explicitRef ?? pinnedSurfaceThreadRef();
    if (pinnedRef) {
      const isReadOnly = !explicitRef && Boolean(props.surface.params?.viaEnvironmentId);
      return {
        thread: isReadOnly ? null : findScopedThread(pinnedRef),
        isPinned: true,
        isReadOnly,
      };
    }
    const isReadOnly = Boolean(appState.activeThread()?.viaEnvironmentId);
    return {
      thread: isReadOnly ? null : activeThreadShell(),
      isPinned: false,
      isReadOnly,
    };
  };

  const sendPrompt = async (options: {
    readonly text: string;
    readonly steer?: boolean;
    readonly queue?: boolean;
    readonly background?: boolean;
    readonly targetThread?: ScopedThreadRef | null;
    readonly runtimeMode?: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
  }): Promise<boolean> => {
    const trimmed = options.text.trim();
    if (!trimmed) return false;

    const envId = primaryEnvId();
    if (!envId) {
      appState.pushToast("No T3 Code environment connected", "error");
      return false;
    }

    // Handle local slash commands first
    if (trimmed === "/quit") {
      await surfaceManager.quitAll();
      return true;
    }
    if (trimmed === "/detach") {
      await surfaceManager.detachAll();
      return true;
    }
    if (trimmed === "/model") {
      await surfaceManager.openOverlay({ kind: "model-picker" });
      return true;
    }
    if (trimmed === "/theme") {
      await surfaceManager.openOverlay({ kind: "theme-picker" });
      return true;
    }
    if (trimmed === "/diff") {
      await surfaceManager.openSurface("diff");
      return true;
    }
    if (trimmed === "/files") {
      await surfaceManager.openSurface("files");
      return true;
    }
    if (trimmed === "/pr" || trimmed === "/prs") {
      await surfaceManager.openSurface("pull-requests");
      return true;
    }
    if (trimmed === "/issues") {
      await surfaceManager.openSurface("issues");
      return true;
    }
    if (trimmed === "/usage") {
      await surfaceManager.openSurface("usage");
      return true;
    }
    if (trimmed === "/workflows") {
      await surfaceManager.openSurface("workflows");
      return true;
    }
    if (trimmed === "/settings") {
      await surfaceManager.openSurface("settings");
      return true;
    }
    if (trimmed === "/connections") {
      await surfaceManager.openSurface("connections");
      return true;
    }
    if (trimmed === "/scheduled" || trimmed === "/schedule") {
      await surfaceManager.openSurface("scheduled-tasks");
      return true;
    }
    if (trimmed === "/preview") {
      await surfaceManager.openSurface("preview");
      return true;
    }
    if (trimmed === "/clear") {
      const proj = activeProject();
      startNewDraftForProject(envId, proj?.project.id ?? null);
      return true;
    }

    const explicitTarget = options.targetThread;
    const pinnedRef = explicitTarget ?? pinnedSurfaceThreadRef();
    const isPinnedTarget = pinnedRef !== null;
    if (
      (isPinnedTarget && !explicitTarget && Boolean(props.surface.params?.viaEnvironmentId)) ||
      (!isPinnedTarget && Boolean(appState.activeThread()?.viaEnvironmentId))
    ) {
      appState.pushToast("Linked thread is read-only", "info");
      return false;
    }
    const active = isPinnedTarget ? findScopedThread(pinnedRef) : activeThreadShell();
    if (isPinnedTarget && !active) {
      appState.pushToast("Pinned thread is unavailable", "error");
      return false;
    }
    const draft = isPinnedTarget ? null : appState.activeDraft();
    const messageId = MessageId.make(crypto.randomUUID());
    const quotePrefix = appState.replyQuote() ? `> ${appState.replyQuote()}\n\n` : "";
    const attachSuffix =
      appState.composerAttachments().length > 0
        ? `\n\n${appState.composerAttachments().map((p) => `@${p}`).join(" ")}`
        : "";
    const fullText = `${quotePrefix}${trimmed}${attachSuffix}`;

    if (active) {
      const globalActive = activeThreadShell();
      const pinnedDifferent =
        isPinnedTarget &&
        (globalActive === null ||
          globalActive.environmentId !== active.environmentId ||
          globalActive.thread.id !== active.thread.id);
      const modelSelection = resolveEffectiveModelSelection({
        config: resolveConfigForEnv(active.environmentId),
        project: active.project,
        existingSelection: active.thread.modelSelection,
        pickedProvider: pinnedDifferent ? null : appState.selectedProvider(),
        pickedModel: pinnedDifferent ? null : appState.selectedModel(),
        pickedEffort: pinnedDifferent ? null : appState.selectedEffort(),
      });
      const presented = presentThread(active);
      const detailProjection = runtime.atoms.threadDetails?.threadAtom
        ? (runtime.registry.get(
            runtime.atoms.threadDetails.threadAtom({
              environmentId: active.environmentId,
              threadId: active.thread.id,
            }),
          )?.projection ?? null)
        : null;
      const running = isThreadExecutionRunning(presented, detailProjection);
      const canSteer = canThreadSteerActiveRun(detailProjection, presented);
      const dispatchMode = resolveThreadComposerDispatchMode({
        running,
        canSteer,
        followUpBehavior: appState.preferences().followUpBehavior,
        steer: options.steer,
        queue: options.queue,
      });
      const runtimeMode =
        options.runtimeMode ??
        (pinnedDifferent ? active.thread.runtimeMode : appState.runtimeMode());
      const interactionMode =
        options.interactionMode ??
        (pinnedDifferent ? active.thread.interactionMode : appState.interactionMode());
      const res = await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.startTurn, {
        environmentId: active.environmentId,
        input: {
          threadId: active.thread.id,
          commandId: CommandId.make(crypto.randomUUID()),
          message: {
            messageId,
            role: "user",
            text: fullText,
            attachments: [],
          },
          modelSelection,
          runtimeMode,
          interactionMode,
          dispatchMode,
        },
      });
      if (res._tag === "Failure") {
        if (!isAtomCommandInterrupted(res)) {
          appState.pushToast(`Send failed: ${atomCommandFailureMessage(res)}`, "error");
        }
        return false;
      }
      appState.pushPromptHistory(trimmed);
      appState.setReplyQuote(null);
      appState.setComposerAttachments([]);
      return true;
    }

    // Create brand-new thread + send initial turn atomically via `bootstrap`
    const targetProject =
      (draft?.projectId
        ? (allProjects().find(
            (p) => p.environmentId === draft.environmentId && p.project.id === draft.projectId,
          ) ?? allProjects().find((p) => p.project.id === draft.projectId))
        : null) ?? activeProject();
    if (!targetProject) {
      appState.pushToast("Add or select a project before starting a thread", "warning");
      return false;
    }

    const targetConfig = resolveConfigForEnv(targetProject.environmentId);
    const modelSelection = resolveEffectiveModelSelection({
      config: targetConfig,
      project: targetProject.project,
      existingSelection: null,
      pickedProvider: appState.selectedProvider(),
      pickedModel: appState.selectedModel(),
      pickedEffort: appState.selectedEffort(),
    });
    const newThreadId = ThreadId.make(crypto.randomUUID());
    const titleSeed = trimmed.slice(0, 64).replace(/\s+/g, " ");
    const effectiveWorkspaceMode = resolveEffectiveWorkspaceMode({
      draftMode: draft?.workspaceMode ?? null,
      workspaceModeExplicit: appState.workspaceModeExplicit(),
      workspaceMode: appState.workspaceMode(),
      config: targetConfig,
      project: targetProject.project,
      localFallback: appState.preferences().defaultWorkspaceMode,
    });
    const explicitWorktreePath =
      effectiveWorkspaceMode === "worktree" ? (draft?.worktreePath ?? null) : null;
    const pickedBaseBranch = draft ? draft.baseBranch : appState.baseBranch();
    let resolvedBaseBranch: string | null = pickedBaseBranch;
    if (effectiveWorkspaceMode === "worktree" && !explicitWorktreePath) {
      if (!pickedBaseBranch && runtime.atoms.vcs?.readRefs) {
        const refsRes = await runAtomCommand(
          runtime.registry,
          runtime.atoms.vcs.readRefs,
          {
            environmentId: targetProject.environmentId,
            input: { cwd: targetProject.project.workspaceRoot },
          },
          { signal: AbortSignal.timeout(4000), reportFailure: false },
        );
        const refs = refsRes._tag === "Success" ? refsRes.value.refs : null;
        resolvedBaseBranch = resolveWorktreeBaseBranch(pickedBaseBranch, refs);
      } else {
        resolvedBaseBranch = resolveWorktreeBaseBranch(pickedBaseBranch);
      }
    }
    const startFromOrigin = resolveWorktreeStartFromOrigin(targetConfig, targetProject.project);
    const bootstrap = buildNewThreadStartTurnBootstrap({
      projectId: targetProject.project.id,
      projectCwd: targetProject.project.workspaceRoot,
      title: titleSeed,
      modelSelection,
      runtimeMode: appState.runtimeMode(),
      interactionMode: appState.interactionMode(),
      workspaceMode: effectiveWorkspaceMode,
      baseBranch: resolvedBaseBranch,
      explicitWorktreePath,
      startFromOrigin,
    });

    const res = await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.startTurn, {
      environmentId: targetProject.environmentId,
      input: {
        threadId: newThreadId,
        commandId: CommandId.make(crypto.randomUUID()),
        message: {
          messageId,
          role: "user",
          text: fullText,
          attachments: [],
        },
        modelSelection,
        titleSeed,
        runtimeMode: appState.runtimeMode(),
        interactionMode: appState.interactionMode(),
        bootstrap,
      },
    });
    if (res._tag === "Failure") {
      appState.pushToast(`Could not start thread: ${String(res.cause)}`, "error");
      return false;
    }
    appState.pushPromptHistory(trimmed);
    appState.setReplyQuote(null);
    appState.setComposerAttachments([]);
    if (options.background) {
      appState.pushToast("Started background thread", "success");
    } else {
      appState.selectThread(targetProject.environmentId, newThreadId);
    }
    return true;
  };

  // Per-renderer pending Chord Prefix state & focused-surface Context Key aggregation
  const [pendingChords, setPendingChords] = createSignal<ReadonlyArray<string>>([]);
  const clearPendingChords = () => {
    if (pendingChords().length > 0) setPendingChords([]);
  };

  const surfaceContextProviders = new Map<
    string,
    Accessor<Partial<TuiKeyContextInput> & { readonly active?: boolean }>
  >();

  const registerSurfaceKeyContext = (
    id: string,
    getContextKeys: Accessor<Partial<TuiKeyContextInput> & { readonly active?: boolean }>,
  ): (() => void) => {
    surfaceContextProviders.set(id, getContextKeys);
    return () => {
      if (surfaceContextProviders.get(id) === getContextKeys) {
        surfaceContextProviders.delete(id);
      }
    };
  };

  const evaluateWhenContext = (): TuiKeyContext => {
    const overlayKind = appState.overlay().kind;
    const isStandaloneDetails = props.surface.kind === "details";
    const overlayOpen = overlayKind !== "none" || isStandaloneDetails;
    const paneThread = paneThreadShell();
    const presentedPaneThread = paneThread ? presentThread(paneThread) : null;
    const turnRunning = isThreadExecutionRunning(presentedPaneThread);
    const rightPanelOpen = surfaceManager.hasOpenRightPanel();
    const terminalOpen = surfaceManager.hasOpenSurfaceKind("terminal");
    const previewOpen = surfaceManager.hasOpenSurfaceKind("preview");

    const merged: Record<string, unknown> = {
      isMac: process.platform === "darwin",
      singlePane: !surfaceManager.isNativeSplitMode,
      mux: mux.name,
      overlayOpen,
      detailsFocus: isStandaloneDetails && overlayKind === "none",
      modelPickerOpen: overlayKind === "model-picker",
      rightPanelOpen,
      terminalOpen,
      previewOpen,
      turnRunning,
      draftThreadRoute: appState.activeDraft() !== null && paneThread === null,
      usagePageOpen:
        props.surface.kind === "usage" ||
        (!surfaceManager.isNativeSplitMode &&
          appState.focusedRegion() === "main" &&
          appState.singleMainView() === "usage"),
      threadFocus:
        props.surface.kind === "thread" ||
        (!surfaceManager.isNativeSplitMode &&
          appState.focusedRegion() === "main" &&
          appState.singleMainView() === "thread"),
      sidebarFocus:
        props.surface.kind === "sidebar" ||
        (!surfaceManager.isNativeSplitMode && appState.focusedRegion() === "sidebar"),
      diffFocus:
        props.surface.kind === "diff" ||
        (!surfaceManager.isNativeSplitMode &&
          appState.focusedRegion() === "right" &&
          appState.singleRightSurface() === "diff"),
      filesFocus:
        props.surface.kind === "files" ||
        (!surfaceManager.isNativeSplitMode &&
          appState.focusedRegion() === "right" &&
          appState.singleRightSurface() === "files"),
      previewFocus:
        props.surface.kind === "preview" ||
        (!surfaceManager.isNativeSplitMode &&
          appState.focusedRegion() === "right" &&
          appState.singleRightSurface() === "preview"),
      settingsFocus:
        props.surface.kind === "settings" ||
        (!surfaceManager.isNativeSplitMode &&
          appState.focusedRegion() === "main" &&
          appState.singleMainView() === "settings"),
      normalMode: appState.threadMode() === "normal",
      insertMode: appState.threadMode() === "insert",
    };

    for (const getContextKeys of surfaceContextProviders.values()) {
      const contextKeys = getContextKeys();
      if (contextKeys.active === false) continue;
      for (const [k, v] of Object.entries(contextKeys)) {
        if (k === "active" || v === undefined) continue;
        if (
          k === "editableFocus" ||
          k === "recordingKeybinding" ||
          k === "terminalFocus" ||
          k === "overlayOpen" ||
          k === "detailsFocus"
        ) {
          merged[k] = Boolean(merged[k]) || Boolean(v);
        } else {
          merged[k] = v;
        }
      }
    }

    return createTuiKeyContext(merged as TuiKeyContextInput, appState.tuiSettings().leaderKey);
  };

  createEffect(
    on(
      () => [
        appState.overlay().kind,
        appState.detailsPanel().kind,
        appState.focusedRegion(),
        appState.singleMainView(),
        appState.singleRightSurface(),
        appState.threadMode(),
      ],
      () => setPendingChords([]),
      { defer: true },
    ),
  );

  // Clear stale file selection when active workspace cwd changes, even while FilesSurface is unmounted
  const activeWorkspaceCwd = createMemo(
    () =>
      activeThreadShell()?.thread.worktreePath ??
      activeProject()?.project.workspaceRoot ??
      null,
  );
  createEffect(
    on(
      activeWorkspaceCwd,
      (nextCwd, prevCwd) => {
        if (
          isSelectedFileStaleForCwd(
            appState.selectedFilePath(),
            appState.selectedFileCwd(),
            nextCwd,
            prevCwd,
          )
        ) {
          appState.setSelectedFilePath(null);
        }
      },
      { defer: true },
    ),
  );

  const switchEnvironment = (nextEnv: EnvironmentId) => {
    appState.setActiveEnvironmentId(nextEnv);
    const curDraft = appState.activeDraft();
    const curThread = appState.activeThread();
    const firstProjInEnv = allProjects().find((p) => p.environmentId === nextEnv)?.project.id ?? null;
    if (curDraft && curDraft.environmentId !== nextEnv) {
      startNewDraftForProject(nextEnv, firstProjInEnv);
    } else if (curThread && curThread.environmentId !== nextEnv) {
      startNewDraftForProject(nextEnv, firstProjInEnv);
    }
    appState.pushToast(`Environment: ${environmentLabels().get(nextEnv) ?? nextEnv}`, "info");
  };

  const currentFocusedSurfaceKind = (): SurfaceKind => {
    if (surfaceManager.isNativeSplitMode) return props.surface.kind;
    const region = appState.focusedRegion();
    if (region === "sidebar") return "sidebar";
    if (region === "right") return appState.singleRightSurface() ?? "thread";
    return appState.singleMainView();
  };

  const activeFocusedReferenceHint = () =>
    appState.getSurfaceReferenceHint(currentFocusedSurfaceKind());

  const resolveActiveThreadCurrentPr = (scoped: ScopedThread) =>
    resolveThreadPullRequestSummary(
      presentThreadForStatus(scoped.thread, {
        environmentId: scoped.environmentId,
        context: threadStatusContext(),
      }),
    ).current;

  const stepEffort = (delta: 1 | -1) => {
    const active = activeThreadShell();
    const targetEnvId =
      active?.environmentId ??
      appState.activeDraft()?.environmentId ??
      activeProject()?.environmentId ??
      primaryEnvId();
    const cfg = resolveConfigForEnv(targetEnvId);
    const effective = resolvedModelSelection();
    const effortDescriptor = resolveReasoningOptionDescriptor(cfg, effective);
    const levels: ReadonlyArray<string> = effortDescriptor
      ? effortDescriptor.options.map((o) => o.id)
      : ["low", "medium", "high", "xhigh"];
    const cur = extractSelectionEffortLabel(effective, appState.selectedEffort(), cfg) || "medium";
    const curIdx = levels.indexOf(cur);
    const nextIdx =
      curIdx < 0
        ? delta > 0
          ? levels.length - 1
          : 0
        : Math.max(0, Math.min(levels.length - 1, curIdx + delta));
    const next = levels[nextIdx]!;
    appState.setSelectedEffort(next);
    if (active) {
      void runAtomCommand(runtime.registry, runtime.atoms.threadCommands.setModelSelection, {
        environmentId: active.environmentId,
        input: {
          threadId: active.thread.id,
          modelSelection: applyReasoningEffortOption(effective, next, cfg),
        },
      });
    }
    appState.pushToast(`Effort: ${next}`, "info");
  };

  const dispatchCommand = async (
    command: TuiCommandId,
    options?: { readonly targetThread?: ScopedThreadRef | null },
  ): Promise<void> => {
    const meta = getCommandMetadata(command);
    if (meta.desktopOnlyReason) {
      appState.pushToast(meta.desktopOnlyReason, "info");
      return;
    }

    const scriptId = extractScriptCommandId(command);
    if (scriptId) {
      const proj = activeProject();
      const script = proj?.project.scripts.find((s) => s.id === scriptId);
      if (!proj || !script) {
        appState.pushToast(`Project script "${scriptId}" is not configured in the active project`, "warning");
        return;
      }
      const cwd =
        activeThreadShell()?.thread.worktreePath ?? proj.project.workspaceRoot ?? process.cwd();
      const isLocal = runtime.discovered?.source === "local-runtime";
      const openedNative = await surfaceManager.openNativeShellSplit({
        cwd,
        isLocalEnvironment: isLocal,
        direction: "down",
        ratio: 0.32,
        title: `Script: ${script.name}`,
        command: script.command,
      });
      if (!openedNative) {
        await surfaceManager.openSurface("terminal", { noToggle: true });
        appState.emitTerminalCommand("new", { commandText: `${script.command}\r` });
      }
      appState.pushToast(`Running script "${script.name}"`, "info");
      return;
    }

    if (command.startsWith("thread.jump.")) {
      const idx = Number(command.slice("thread.jump.".length)) - 1;
      const targets = appState.sidebarJumpTargets();
      const target =
        targets !== null
          ? targets[idx]
          : (() => {
              const entry = listedThreads()[idx];
              return entry
                ? { environmentId: entry.environmentId, threadId: entry.thread.id }
                : undefined;
            })();
      if (target) {
        appState.selectThread(target.environmentId, target.threadId);
      } else {
        appState.pushToast(`No thread at position #${idx + 1}`, "info");
      }
      return;
    }

    if (command.startsWith("modelPicker.jump.")) {
      const idx = Number(command.slice("modelPicker.jump.".length)) - 1;
      if (appState.overlay().kind === "model-picker") {
        appState.emitModelPickerCommand("jump", idx);
      }
      return;
    }

    switch (command) {
      case "commandPalette.toggle":
        if (appState.overlay().kind === "command-palette") {
          await surfaceManager.closeOverlay();
        } else {
          await surfaceManager.openOverlay({ kind: "command-palette" });
        }
        return;
      case "filePicker.toggle":
        await surfaceManager.openOverlay({ kind: "file-picker" });
        return;
      case "projectSearch.toggle":
        await surfaceManager.openOverlay({ kind: "content-search" });
        return;
      case "threadSwitcher.toggle":
        await surfaceManager.openOverlay({ kind: "thread-switcher" });
        return;
      case "prPicker.toggle":
        await surfaceManager.openOverlay({ kind: "pr-picker" });
        return;
      case "sidebar.toggle":
        await surfaceManager.openSurface("sidebar");
        return;
      case "workspace.focusNext":
        await surfaceManager.focusNextSurface(1);
        return;
      case "workspace.focusPrevious":
        await surfaceManager.focusNextSurface(-1);
        return;
      case "navigation.back":
        appState.goBack();
        return;
      case "navigation.forward":
        appState.goForward();
        return;
      case "chat.new": {
        const envId = primaryEnvId();
        if (envId) {
          startNewDraftForProject(envId, activeProject()?.project.id ?? null);
        }
        return;
      }
      case "chat.newLocal": {
        const envId = primaryEnvId();
        if (envId) {
          appState.startNewDraft(envId, activeProject()?.project.id ?? null, {
            workspaceMode: "local",
            baseBranch: null,
          });
          appState.pushToast("New local thread draft", "info");
        }
        return;
      }
      case "chat.newWithoutProject": {
        const configs = serverConfigsByEnv();
        const scratchEnvEntry = [...configs.entries()].find(
          ([, cfg]) => Boolean((cfg as { scratchWorkspaceRoot?: string | null }).scratchWorkspaceRoot),
        );
        if (!scratchEnvEntry) {
          appState.pushToast("No connected environment supports scratch workspaces", "warning");
          return;
        }
        const [scratchEnvId] = scratchEnvEntry;
        const res = await runAtomCommand(runtime.registry, runtime.atoms.projects.openScratch, {
          environmentId: scratchEnvId,
          input: {},
        });
        if (res._tag === "Failure") {
          appState.pushToast(`Could not open scratch workspace: ${String(res.cause)}`, "error");
          return;
        }
        const scratchProject = res.value;
        appState.startNewDraft(scratchEnvId, scratchProject.id, {
          workspaceMode: "local",
          baseBranch: null,
        });
        appState.pushToast("New scratch thread", "info");
        return;
      }
      case "chat.citeSelection": {
        const refHint = activeFocusedReferenceHint();
        if (refHint && refHint.surface !== "thread" && refHint.citeText) {
          appState.setReplyQuote(refHint.citeText);
          appState.pushToast("Cited into composer", "success");
          return;
        }
        appState.emitThreadCommand(props.surface.id, "citeSelection");
        return;
      }
      case "editor.openFavorite": {
        const refHint = activeFocusedReferenceHint();
        const target =
          refHint?.filePath ??
          activeThreadShell()?.thread.worktreePath ??
          activeProject()?.project.workspaceRoot;
        if (!target) {
          appState.pushToast("No workspace or file available to open in $EDITOR", "warning");
          return;
        }
        await openFileInEditor(target, refHint?.line);
        return;
      }
      case "diff.toggle":
        await surfaceManager.openSurface("diff");
        return;
      case "files.toggle":
        await surfaceManager.openSurface("files");
        return;
      case "terminal.toggle": {
        const cwd =
          activeThreadShell()?.thread.worktreePath ??
          activeProject()?.project.workspaceRoot ??
          process.cwd();
        const isLocal = runtime.discovered?.source === "local-runtime";
        await surfaceManager.openTerminal({
          cwd,
          isLocalEnvironment: isLocal,
          title: activeProject()?.project.title ?? "Terminal",
        });
        return;
      }
      case "terminal.split":
      case "terminal.splitVertical": {
        const cwd =
          activeThreadShell()?.thread.worktreePath ??
          activeProject()?.project.workspaceRoot ??
          process.cwd();
        const isLocal = runtime.discovered?.source === "local-runtime";
        const openedNative = await surfaceManager.openNativeShellSplit({
          cwd,
          isLocalEnvironment: isLocal,
          direction: command === "terminal.splitVertical" ? "down" : "right",
          ratio: 0.4,
          title: activeProject()?.project.title ?? "Terminal",
        });
        if (!openedNative) {
          await surfaceManager.openSurface("terminal", { noToggle: true });
          appState.emitTerminalCommand("new");
        }
        return;
      }
      case "terminal.new":
        await surfaceManager.openSurface("terminal", { noToggle: true });
        appState.emitTerminalCommand("new");
        return;
      case "terminal.close":
        if (surfaceManager.hasOpenSurfaceKind("terminal")) {
          appState.emitTerminalCommand("close", { targetSurfaceId: props.surface.id });
        }
        return;
      case "terminal.previous":
        if (surfaceManager.hasOpenSurfaceKind("terminal")) {
          appState.emitTerminalCommand("previous", { targetSurfaceId: props.surface.id });
        }
        return;
      case "terminal.next":
        if (surfaceManager.hasOpenSurfaceKind("terminal")) {
          appState.emitTerminalCommand("next", { targetSurfaceId: props.surface.id });
        }
        return;
      case "threadPanel.toggle": {
        const curDetails = appState.detailsPanel();
        const originSurfaceId =
          props.surface.kind === "details" && curDetails.kind === "float"
            ? curDetails.originSurfaceId
            : props.surface.kind === "thread"
              ? props.surface.id
              : undefined;
        const params =
          props.surface.kind === "thread" &&
          props.surface.params?.environmentId &&
          props.surface.params?.threadId
            ? {
                environmentId: props.surface.params.environmentId,
                threadId: props.surface.params.threadId,
              }
            : undefined;
        await surfaceManager.openSurface("details", {
          originSurfaceId,
          params,
          title: "Thread Info",
        });
        return;
      }
      case "rightPanel.toggle":
        if (!surfaceManager.isNativeSplitMode) {
          if (appState.singleRightSurface()) {
            appState.recordClosedView(appState.singleRightSurface()!);
            appState.setSingleRightSurface(null);
            appState.setRightPanelMaximized(false);
          } else {
            appState.setSingleRightSurface("diff");
          }
        } else {
          await surfaceManager.openSurface("diff");
        }
        return;
      case "rightPanel.new":
        await surfaceManager.cycleRightPanel();
        return;
      case "rightPanel.toggleMaximized":
        if (!surfaceManager.isNativeSplitMode) {
          const next = surfaceManager.toggleRightPanelMaximized();
          appState.pushToast(next ? "Right panel maximized" : "Right panel restored", "info");
        } else {
          appState.pushToast("Use your terminal multiplexer's pane zoom in native split mode", "info");
        }
        return;
      case "rightPanel.close":
        appState.setRightPanelMaximized(false);
        await surfaceManager.closeSurface(props.surface.id);
        return;
      case "view.reopenClosed": {
        const last = appState.popClosedView();
        if (last) await surfaceManager.openSurface(last);
        return;
      }
      case "preview.toggle":
        await surfaceManager.openSurface("preview");
        return;
      case "preview.refresh":
        if (surfaceManager.hasOpenSurfaceKind("preview")) {
          appState.emitPreviewCommand("refresh", props.surface.id);
        }
        return;
      case "preview.focusUrl":
        await surfaceManager.openSurface("preview", { noToggle: true });
        appState.emitPreviewCommand("focusUrl");
        return;
      case "preview.find":
        await surfaceManager.openSurface("preview", { noToggle: true });
        appState.emitPreviewCommand("find");
        return;
      case "chat.find":
        appState.setThreadFindQuery((q) => (q === null ? "" : null));
        return;
      case "modelPicker.toggle":
        if (appState.overlay().kind === "model-picker") {
          await surfaceManager.closeOverlay();
        } else {
          await surfaceManager.openOverlay({ kind: "model-picker" });
        }
        return;
      case "modelPicker.previousProvider":
        if (appState.overlay().kind === "model-picker") {
          appState.emitModelPickerCommand("previousProvider");
        }
        return;
      case "modelPicker.nextProvider":
        if (appState.overlay().kind === "model-picker") {
          appState.emitModelPickerCommand("nextProvider");
        }
        return;
      case "composer.effort":
        await surfaceManager.openOverlay({ kind: "effort-picker" });
        return;
      case "composer.increaseEffort":
        stepEffort(1);
        return;
      case "composer.decreaseEffort":
        stepEffort(-1);
        return;
      case "composer.host":
        await surfaceManager.openOverlay({ kind: "environment-picker" });
        return;
      case "composer.cycleHost": {
        const ids = environmentIds();
        if (ids.length <= 1) {
          appState.pushToast("Only one environment connected", "info");
          return;
        }
        const cur = primaryEnvId();
        const nextIdx = cur ? (ids.indexOf(cur) + 1) % ids.length : 0;
        switchEnvironment(ids[nextIdx]!);
        return;
      }
      case "composer.mode": {
        const order: ReadonlyArray<RuntimeMode> = [
          "approval-required",
          "auto-accept-edits",
          "auto",
          "full-access",
        ];
        const { thread: t, isPinned, isReadOnly } = resolveCommandTargetThread(
          options?.targetThread,
        );
        if (isReadOnly) return;
        const globalActive = activeThreadShell();
        const pinnedDifferent =
          isPinned &&
          t !== null &&
          (globalActive === null ||
            globalActive.environmentId !== t.environmentId ||
            globalActive.thread.id !== t.thread.id);
        const cur = pinnedDifferent ? t.thread.runtimeMode : appState.runtimeMode();
        const next = order[(order.indexOf(cur) + 1) % order.length]!;
        if (t) {
          const res = await runAtomCommand(
            runtime.registry,
            runtime.atoms.threadCommands.setRuntimeMode,
            {
              environmentId: t.environmentId,
              input: { threadId: t.thread.id, runtimeMode: next },
            },
          );
          if (res._tag === "Failure") {
            if (!isAtomCommandInterrupted(res)) {
              appState.pushToast(`Mode switch failed: ${atomCommandFailureMessage(res)}`, "error");
            }
            return;
          }
        }
        if (!pinnedDifferent) {
          appState.setRuntimeMode(next);
        }
        appState.pushToast(`Mode: ${next}`, "info");
        return;
      }
      case "composer.workspace": {
        const proj = activeProject();
        const cfg = resolveConfigForEnv(
          appState.activeDraft()?.environmentId ?? proj?.environmentId ?? primaryEnvId(),
        );
        const cur = resolveEffectiveWorkspaceMode({
          draftMode: appState.activeDraft()?.workspaceMode ?? null,
          workspaceModeExplicit: appState.workspaceModeExplicit(),
          workspaceMode: appState.workspaceMode(),
          config: cfg,
          project: proj?.project ?? null,
          localFallback: appState.preferences().defaultWorkspaceMode,
        });
        const next = cur === "local" ? "worktree" : "local";
        appState.setWorkspaceMode(next);
        appState.pushToast(`Workspace mode: ${next}`, "info");
        return;
      }
      case "composer.previousWorktree": {
        const proj = activeProject();
        if (!proj) {
          appState.pushToast("No active project selected", "warning");
          return;
        }
        const curWt = activeThreadShell()?.thread.worktreePath ?? appState.activeDraft()?.worktreePath ?? null;
        const candidates = listedThreads().filter(
          (t) =>
            t.project?.id === proj.project.id &&
            Boolean(t.thread.worktreePath) &&
            t.thread.worktreePath !== curWt,
        );
        const match =
          candidates[0] ??
          listedThreads().find((t) => t.project?.id === proj.project.id && Boolean(t.thread.worktreePath));
        if (!match?.thread.worktreePath) {
          appState.pushToast("No previous worktree found for this project", "info");
          return;
        }
        appState.startNewDraft(proj.environmentId, proj.project.id, {
          workspaceMode: "worktree",
          baseBranch: match.thread.branch ?? null,
          worktreePath: match.thread.worktreePath,
        });
        appState.pushToast(`Reusing worktree: ${match.thread.branch ?? match.thread.worktreePath}`, "success");
        return;
      }
      case "composer.branch":
        await surfaceManager.openOverlay({ kind: "branch-picker" });
        return;
      case "composer.stash": {
        const key = activeThreadShell()?.thread.id ?? appState.activeDraft()?.draftId ?? "global";
        const draft = appState.getDraftText(key);
        if (draft.trim().length > 0) {
          appState.stashPrompt(key, draft);
        } else {
          await surfaceManager.openOverlay({ kind: "stash-picker" });
        }
        return;
      }
      case "composer.sendAlternate":
        appState.emitThreadCommand(props.surface.id, "sendAlternate");
        return;
      case "composer.sendBackground":
        appState.emitThreadCommand(props.surface.id, "sendBackground");
        return;
      case "composer.sendAndNewThread":
        appState.emitThreadCommand(props.surface.id, "sendAndNewThread");
        return;
      case "composer.sendAndNextThread":
        appState.emitThreadCommand(props.surface.id, "sendAndNextThread");
        return;
      case "thread.scrollTop":
        appState.emitThreadCommand(props.surface.id, "scrollTop");
        return;
      case "thread.scrollHalfPageDown":
        appState.emitThreadCommand(props.surface.id, "scrollHalfDown");
        return;
      case "thread.scrollHalfPageUp":
        appState.emitThreadCommand(props.surface.id, "scrollHalfUp");
        return;
      case "thread.previousTurn":
        appState.emitThreadCommand(props.surface.id, "prevTurn");
        return;
      case "thread.nextTurn":
        appState.emitThreadCommand(props.surface.id, "nextTurn");
        return;
      case "thread.goToFile": {
        const isThreadContext =
          props.surface.kind === "thread" ||
          (!surfaceManager.isNativeSplitMode &&
            appState.focusedRegion() === "main" &&
            appState.singleMainView() === "thread" &&
            appState.threadMode() === "normal");
        if (isThreadContext) {
          appState.emitThreadCommand(props.surface.id, "goToFile");
        } else {
          await surfaceManager.openSurface("files");
        }
        return;
      }
      case "thread.recent.next":
        appState.stepRecentThread(1);
        return;
      case "thread.recent.previous":
        appState.stepRecentThread(-1);
        return;
      case "thread.steerQueuedMessage": {
        const { thread: t, isReadOnly } = resolveCommandTargetThread(options?.targetThread);
        if (!t || isReadOnly) return;
        const wf = runtime.atoms.threadDetails?.queueWorkflowAtom
          ? runtime.registry.get(
              runtime.atoms.threadDetails.queueWorkflowAtom({
                environmentId: t.environmentId,
                threadId: t.thread.id,
              }),
            )
          : null;
        await executePromoteOrResumeQueuedRun({
          workflow: wf,
          queued: wf?.queuedRuns[0],
          promote: (queuedRunId, targetRunId) =>
            runAtomCommand(runtime.registry, runtime.atoms.threadCommands.promoteQueuedRun, {
              environmentId: t.environmentId,
              input: {
                threadId: t.thread.id,
                queuedRunId,
                targetRunId,
              },
            }),
          resume: (runId) =>
            runAtomCommand(runtime.registry, runtime.atoms.threadCommands.resumeThreadQueue, {
              environmentId: t.environmentId,
              input: {
                threadId: t.thread.id,
                runId,
              },
            }),
          pushToast: appState.pushToast,
        });
        return;
      }
      case "thread.editQueuedMessage":
        appState.emitThreadCommand(props.surface.id, "editQueuedMessage");
        return;
      case "thread.copyReference": {
        const refHint = activeFocusedReferenceHint();
        if (refHint?.url) {
          copyToClipboard(refHint.url, "Copied active URL");
          return;
        }
        if (refHint?.filePath) {
          const text = refHint.line ? `${refHint.filePath}:${refHint.line}` : refHint.filePath;
          copyToClipboard(text, "Copied file reference");
          return;
        }
        const t = activeThreadShell();
        if (!t) {
          appState.pushToast("No active reference to copy", "info");
          return;
        }
        const currentPr = resolveActiveThreadCurrentPr(t);
        if (currentPr?.url) {
          copyToClipboard(currentPr.url, "Copied linked PR URL");
          return;
        }
        copyToClipboard(t.thread.id, "Copied thread reference");
        return;
      }
      case "pullRequest.copyNumber": {
        const refHint = activeFocusedReferenceHint();
        if (refHint?.prNumber) {
          copyToClipboard(`#${refHint.prNumber}`, `Copied #${refHint.prNumber}`);
          return;
        }
        const t = activeThreadShell();
        const currentPr = t ? resolveActiveThreadCurrentPr(t) : null;
        if (currentPr?.number) {
          copyToClipboard(`#${currentPr.number}`, `Copied #${currentPr.number}`);
          return;
        }
        appState.pushToast("No active pull request selected", "info");
        return;
      }
      case "thread.toggleRead": {
        const t = activeThreadShell();
        if (!t) return;
        const presented = presentThreadForStatus(t.thread, {
          environmentId: t.environmentId,
          context: threadStatusContext(),
        });
        const action = resolveToggleReadAction(presented);
        if (action.kind === "mark-read") {
          const res = await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.visit, {
            environmentId: t.environmentId,
            input: { threadId: t.thread.id, visitedAt: action.visitedAt },
          });
          if (res._tag === "Failure") {
            appState.pushToast(`Could not mark thread read: ${String(res.cause)}`, "error");
            return;
          }
          appState.pushToast("Marked thread read", "info");
        } else if (action.kind === "mark-unread") {
          const res = await runAtomCommand(
            runtime.registry,
            runtime.atoms.threadCommands.markUnread,
            {
              environmentId: t.environmentId,
              input: { threadId: t.thread.id },
            },
          );
          if (res._tag === "Failure") {
            appState.pushToast(`Could not mark thread unread: ${String(res.cause)}`, "error");
            return;
          }
          appState.pushToast("Marked thread unread", "info");
        } else {
          appState.pushToast(action.reason, "info");
        }
        return;
      }
      case "thread.regenerateTitle": {
        const t = activeThreadShell();
        if (!t) return;
        await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.armTitleRegeneration, {
          environmentId: t.environmentId,
          input: { threadId: t.thread.id },
        });
        appState.pushToast("Title regeneration requested", "info");
        return;
      }
      case "thread.popout": {
        const t = activeThreadShell();
        if (!t) return;
        if (!surfaceManager.isNativeSplitMode) {
          appState.pushToast("Pop-out panes require a native multiplexer (rex, tmux, zellij, herdr)", "info");
          return;
        }
        await surfaceManager.openSurface("thread", {
          params: { environmentId: t.environmentId, threadId: t.thread.id },
          title: t.thread.title || "Thread",
        });
        return;
      }
      case "thread.settle": {
        const t = activeThreadShell();
        if (!t) return;
        const settled = isThreadSettled(t.thread);
        if (settled) {
          await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.unsettle, {
            environmentId: t.environmentId,
            input: { threadId: t.thread.id, reason: "user" },
          });
          appState.pushToast("Thread re-opened", "info");
        } else {
          await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.settle, {
            environmentId: t.environmentId,
            input: { threadId: t.thread.id },
          });
          appState.pushToast("Thread settled", "success");
        }
        return;
      }
      case "thread.pin": {
        const t = activeThreadShell();
        if (!t) return;
        if (t.thread.pinnedAt) {
          await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.unpin, {
            environmentId: t.environmentId,
            input: { threadId: t.thread.id },
          });
          appState.pushToast("Thread unpinned", "info");
        } else {
          await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.pin, {
            environmentId: t.environmentId,
            input: { threadId: t.thread.id },
          });
          appState.pushToast("Thread pinned", "info");
        }
        return;
      }
      case "thread.previous":
      case "thread.next": {
        const delta = command === "thread.next" ? 1 : -1;
        const next = stepListedThread(listedThreads(), appState.activeThread(), delta, allThreads());
        if (next) appState.selectThread(next.environmentId, next.thread.id);
        return;
      }
      case "thread.stop": {
        const { thread: t, isReadOnly } = resolveCommandTargetThread(options?.targetThread);
        if (!t || isReadOnly) return;
        const ref = { environmentId: t.environmentId, threadId: t.thread.id };
        const presented = presentThread(t);
        const detailProjection = runtime.atoms.threadDetails?.threadAtom
          ? (runtime.registry.get(runtime.atoms.threadDetails.threadAtom(ref))?.projection ?? null)
          : null;
        const runStop = runtime.atoms.threadDetails?.runStopAtom
          ? runtime.registry.get(runtime.atoms.threadDetails.runStopAtom(ref))
          : detailProjection
            ? presentRunStop(detailProjection)
            : null;
        const stopRes = await executeStopThreadTurn({
          runStop,
          backgroundStopRequest: backgroundWorkStopRequest(),
          threadKey: threadKey(ref),
          pendingBackgroundTasks: presented.pendingBackgroundTasks,
          hasActiveRun: presented.runtime?.activeRunId != null,
          nowMs: Date.now(),
          interrupt: () =>
            runAtomCommand(runtime.registry, runtime.atoms.threadCommands.interruptTurn, {
              environmentId: t.environmentId,
              input: { threadId: t.thread.id },
            }),
          pushToast: appState.pushToast,
        });
        if (stopRes.ok) {
          setBackgroundWorkStopRequest(stopRes.backgroundStopRequest);
        }
        return;
      }
      case "thread.undo": {
        const { thread: t, isReadOnly } = resolveCommandTargetThread(options?.targetThread);
        if (!t || isReadOnly) return;
        const ref = { environmentId: t.environmentId, threadId: t.thread.id };
        const checkpoints = runtime.atoms.threadDetails?.checkpointSummariesAtom
          ? runtime.registry.get(runtime.atoms.threadDetails.checkpointSummariesAtom(ref))
          : [];
        const detailProjection = runtime.atoms.threadDetails?.threadAtom
          ? (runtime.registry.get(runtime.atoms.threadDetails.threadAtom(ref))?.projection ?? null)
          : null;
        const presented = presentThread(t);
        const eligibility = resolveUndoCheckpointEligibility({
          projection: detailProjection,
          checkpointSummaries: checkpoints,
          isRunning: isThreadExecutionRunning(presented, detailProjection),
        });
        if (!eligibility.eligible) {
          appState.pushToast(eligibility.reason, "warning");
          return;
        }
        await surfaceManager.openOverlay({
          kind: "confirm",
          title: "Revert Checkpoint",
          message: eligibility.confirmMessage,
          confirmLabel: "Revert",
          onConfirm: () => {
            void executeRevertCheckpoint({
              eligibility,
              revert: (params) =>
                runAtomCommand(runtime.registry, runtime.atoms.threadCommands.revertCheckpoint, {
                  environmentId: t.environmentId,
                  input: {
                    threadId: t.thread.id,
                    ...params,
                  },
                }),
              pushToast: appState.pushToast,
            });
          },
        });
        return;
      }
      case "usage.open":
        await surfaceManager.openSurface("usage");
        return;
      case "usage.cost":
        appState.setUsageTab("cost");
        await surfaceManager.openSurface("usage", { noToggle: true });
        return;
      case "usage.tokens":
        appState.setUsageTab("tokens");
        await surfaceManager.openSurface("usage", { noToggle: true });
        return;
      case "usage.limits":
        appState.setUsageTab("limits");
        await surfaceManager.openSurface("usage", { noToggle: true });
        return;
      case "usage.period.day":
        appState.setUsageWindow("24h");
        await surfaceManager.openSurface("usage", { noToggle: true });
        return;
      case "usage.period.week":
        appState.setUsageWindow("7d");
        await surfaceManager.openSurface("usage", { noToggle: true });
        return;
      case "usage.period.month":
        appState.setUsageWindow("30d");
        await surfaceManager.openSurface("usage", { noToggle: true });
        return;
      case "usage.period.quarter":
        appState.setUsageWindow("90d");
        await surfaceManager.openSurface("usage", { noToggle: true });
        return;
      case "pullRequests.open":
        await surfaceManager.openSurface("pull-requests");
        return;
      case "issues.open":
        await surfaceManager.openSurface("issues");
        return;
      case "workflows.open":
        await surfaceManager.openSurface("workflows");
        return;
      case "settings.open":
        await surfaceManager.openSurface("settings");
        return;
      case "connections.open":
        await surfaceManager.openSurface("connections");
        return;
      case "scheduledTasks.open":
        await surfaceManager.openSurface("scheduled-tasks");
        return;
      case "theme.select":
        await surfaceManager.openOverlay({ kind: "theme-picker" });
        return;
      case "themeEditor.toggle":
        appState.setSettingsSection("appearance");
        await surfaceManager.openSurface("settings", { noToggle: true });
        appState.pushToast("Opened Appearance settings (live CSS theme authoring is desktop-only)", "info");
        return;
      case "appearance.cycle": {
        const next = appState.preferences().appearance === "dark" ? "light" : "dark";
        appState.updatePreferences({ appearance: next });
        appState.pushToast(`Appearance: ${next}`, "info");
        return;
      }
      case "nerdFonts.toggle": {
        const next = !appState.tuiSettings().nerdFontIcons;
        appState.updateTuiSettings({ nerdFontIcons: next });
        appState.pushToast(`Nerd Font icons: ${next ? "ON" : "OFF"}`, "success");
        return;
      }
      case "transparentBg.toggle": {
        const next = !appState.tuiSettings().transparentBackground;
        appState.updateTuiSettings({ transparentBackground: next });
        appState.pushToast(`Transparent background: ${next ? "ON" : "OFF"}`, "success");
        return;
      }
      case "compactChrome.cycle": {
        const cur = appState.tuiSettings().compactChrome;
        const order = ["auto", "always", "never"] as const;
        const next = order[(order.indexOf(cur) + 1) % order.length]!;
        appState.updateTuiSettings({ compactChrome: next });
        appState.pushToast(`Compact chrome: ${next}`, "info");
        return;
      }
      case "ansiColors.toggle": {
        const next = !appState.tuiSettings().ansiColors;
        appState.updateTuiSettings({ ansiColors: next });
        appState.pushToast(`ANSI-16 terminal palette: ${next ? "ON" : "OFF"}`, "success");
        return;
      }
      case "zenMode.toggle": {
        const cur = appState.tuiSettings().compactChrome;
        const next = cur === "always" ? "auto" : "always";
        appState.updateTuiSettings({ compactChrome: next });
        if (!surfaceManager.isNativeSplitMode) {
          appState.setSidebarVisible(next !== "always");
        }
        appState.pushToast(next === "always" ? "Zen / Compact chrome ON" : "Zen mode OFF (auto)", "info");
        return;
      }
      case "keymap.open":
        await surfaceManager.openOverlay({ kind: "keymap-cheatsheet" });
        return;
      case "session.detach":
        await surfaceManager.detachAll();
        return;
      case "session.quit":
        await surfaceManager.quitAll();
        return;
    }
  };

  // Global keybinding dispatch via prependListener so it runs deterministically BEFORE child surface useKeyboard hooks
  const handleGlobalKeypress = (key: KeyEvent) => {
    const ctx = evaluateWhenContext();
    if (ctx.recordingKeybinding) {
      clearPendingChords();
      return;
    }

    const step = stepKeySequence(pendingChords(), key, appState.compiledKeybindings(), ctx);
    switch (step.kind) {
      case "command":
        key.preventDefault();
        clearPendingChords();
        void dispatchCommand(step.command);
        return;
      case "prefix":
        key.preventDefault();
        setPendingChords(step.pendingChords);
        return;
      case "cancel":
        key.preventDefault();
        clearPendingChords();
        return;
      case "none":
        return;
    }
  };

  renderer.keyInput.prependListener("keypress", handleGlobalKeypress);
  const handleRendererBlur = () => clearPendingChords();
  renderer.on("blur", handleRendererBlur);
  onCleanup(() => {
    renderer.keyInput.off("keypress", handleGlobalKeypress);
    renderer.off("blur", handleRendererBlur);
  });

  const value: T3UiContextValue = {
    ...props.managerContext,
    surface: props.surface,
    theme,
    compactChrome,
    icons,
    fileIcon,
    syntaxStyle,
    environmentIds,
    environmentLabels,
    primaryEnvId,
    activeServerConfig,
    serverConfigsByEnv,
    connectionStatesByEnv,
    shellSnapshotsByEnv,
    activeShellSnapshot,
    allProjects,
    allThreads,
    threadStatusContext,
    snoozeWakeClock,
    resolveThreadBadge,
    listedThreads,
    snoozeThread,
    unsnoozeThread,
    archiveThread,
    activeThreadShell,
    activeProject,
    resolvedModelSelection,
    startNewDraftForProject,
    dispatchCommand,
    presentThread,
    backgroundWorkStopRequest,
    registerBoundThread,
    copyToClipboard,
    openExternalUrl,
    openFileInEditor,
    switchEnvironment,
    editDraftInExternalEditor,
    sendPrompt,
    pendingChords,
    clearPendingChords,
    evaluateWhenContext,
    registerSurfaceKeyContext,
  };

  return <T3UiContext.Provider value={value}>{props.children}</T3UiContext.Provider>;
};

/**
 * Registers a focused surface's live Context Keys (e.g. `editableFocus`, `terminalFocus`,
 * `recordingKeybinding`) into the renderer's `T3UiProvider` keybinding context.
 */
export function useSurfaceKeyContext(
  id: string,
  getContextKeys: Accessor<Partial<TuiKeyContextInput> & { readonly active?: boolean }>,
): void {
  const ui = useT3Ui();
  const unregister = ui.registerSurfaceKeyContext(id, getContextKeys);
  onCleanup(unregister);
}
