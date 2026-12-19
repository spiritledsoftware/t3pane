import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
  type RuntimeMode,
  type ServerConfig,
} from "@t3tools/contracts";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import * as DateTime from "effect/DateTime";
import {
  createContext,
  createEffect,
  createMemo,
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
  formatSurfacePaneTitle,
} from "../runtime/osc.ts";
import { useAtom, useDynamicAtom } from "../runtime/solidBridge.ts";
import { matchKeybinding, type TuiCommandId } from "../state/keybindings.ts";
import { resolveLeaderChord } from "../state/leader.ts";
import {
  buildSyntaxStyleForRenderer,
  resolveTuiTheme,
  type ResolvedTuiTheme,
} from "./theme/palette.ts";
import { getFileIcon, getIcons, UNICODE_ICONS, type TuiIcons } from "./theme/icons.ts";
import type { ColorInput, SyntaxStyle } from "@opentui/core";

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

export interface ThreadStatusBadge {
  readonly icon: string;
  readonly label: string;
  readonly tone: "info" | "warning" | "indigo" | "error" | "success" | "guest" | "muted";
  readonly urgent: boolean;
}

export function resolveThreadStatusBadge(
  thread: OrchestrationV2ThreadShell,
  icons: TuiIcons = UNICODE_ICONS,
): ThreadStatusBadge {
  if (thread.pendingRuntimeRequest) {
    if (thread.pendingRuntimeRequest.kind === "user_input") {
      return { icon: icons.question, label: "Input", tone: "indigo", urgent: true };
    }
    return { icon: icons.warning, label: "Approval", tone: "warning", urgent: true };
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return { icon: icons.guest, label: "Request", tone: "guest", urgent: true };
  }
  if (thread.status === "failed" || thread.lastError) {
    if (thread.usageLimitResetAt) {
      return { icon: icons.warning, label: "Limited", tone: "warning", urgent: true };
    }
    return { icon: icons.error, label: "Failed", tone: "error", urgent: true };
  }
  if (thread.activeRunId || thread.status === "running" || thread.status === "starting" || thread.status === "preparing") {
    const label = thread.goal ? "Goal" : thread.status === "preparing" ? "Setting up" : "Working";
    return { icon: thread.goal ? icons.goal : icons.running, label, tone: "info", urgent: false };
  }
  if (thread.status === "waiting" || thread.blockedOnThreadWait) {
    return { icon: icons.queued, label: "Waiting", tone: "muted", urgent: false };
  }
  if (thread.snoozedUntil) {
    const wakeMs = DateTime.toEpochMillis(thread.snoozedUntil);
    if (wakeMs > Date.now()) {
      return { icon: icons.snoozed, label: "Snoozed", tone: "muted", urgent: false };
    }
    return { icon: icons.schedule, label: "Woke", tone: "info", urgent: true };
  }
  if (thread.settledAt || thread.settledOverride === "settled") {
    return { icon: icons.done, label: "Settled", tone: "muted", urgent: false };
  }
  if (thread.hasActionableProposedPlan) {
    return { icon: icons.plan, label: "Needs you", tone: "indigo", urgent: true };
  }
  // Check unread completion
  const lastVisitMs = thread.lastVisitedAt ? DateTime.toEpochMillis(thread.lastVisitedAt) : 0;
  const completedMs = thread.latestRunCompletedAt
    ? DateTime.toEpochMillis(thread.latestRunCompletedAt)
    : 0;
  if (completedMs > lastVisitMs && completedMs > 0) {
    return { icon: icons.done, label: "Done", tone: "success", urgent: false };
  }
  return { icon: icons.idle, label: "Idle", tone: "muted", urgent: false };
}

export function formatRelativeTime(input: DateTime.Utc | string | number | null | undefined): string {
  if (!input) return "";
  const ms =
    typeof input === "number"
      ? input
      : typeof input === "string"
        ? Date.parse(input)
        : DateTime.toEpochMillis(input);
  if (!Number.isFinite(ms)) return "";
  const rawDiffSec = Math.floor((Date.now() - ms) / 1000);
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
  readonly shellSnapshotsByEnv: Accessor<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>;
  readonly activeShellSnapshot: Accessor<OrchestrationV2ShellSnapshot | null>;
  readonly allProjects: Accessor<ReadonlyArray<ScopedProject>>;
  readonly allThreads: Accessor<ReadonlyArray<ScopedThread>>;
  readonly activeThreadShell: Accessor<ScopedThread | null>;
  readonly activeProject: Accessor<ScopedProject | null>;
  readonly dispatchCommand: (command: TuiCommandId) => Promise<void>;
  readonly copyToClipboard: (text: string, label?: string) => void;
  readonly openExternalUrl: (url: string) => void;
  readonly openFileInEditor: (filePath: string, line?: number) => Promise<void>;
  readonly editDraftInExternalEditor: (
    initialText: string,
    onSync: (nextText: string) => void,
  ) => Promise<void>;
  readonly sendPrompt: (options: {
    readonly text: string;
    readonly steer?: boolean;
    readonly queue?: boolean;
  }) => Promise<boolean>;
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
  const { runtime, appState, surfaceManager } = props.managerContext;

  const catalog = useAtom(runtime.registry, runtime.atoms.catalog.catalogValueAtom);

  const environmentIds = createMemo<ReadonlyArray<EnvironmentId>>(() => {
    const ids: EnvironmentId[] = [];
    for (const [id, entry] of catalog().entries) {
      if (entry.enabled) ids.push(id);
    }
    return ids;
  });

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

  const shellSnapshotsByEnv = useDynamicAtom<ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>>(
    runtime.registry,
    () => runtime.atoms.allShellSnapshotsAtom ?? null,
    new Map(),
  );

  const serverConfigsByEnv = useDynamicAtom<ReadonlyMap<EnvironmentId, ServerConfig>>(
    runtime.registry,
    () => runtime.atoms.allServerConfigsAtom ?? null,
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

  // Auto-select first environment and first active thread across all connected environments
  createEffect(() => {
    const id = primaryEnvId();
    if (id && appState.activeEnvironmentId() !== id) {
      appState.setActiveEnvironmentId(id);
    }
    if (!appState.activeThread() && !appState.activeDraft()) {
      const snaps = shellSnapshotsByEnv();
      for (const [envId, snap] of snaps) {
        const candidates = snap.threads.filter((t) => !t.deletedAt && !t.archivedAt);
        const firstActive =
          candidates.find((t) => !t.settledAt && t.settledOverride !== "settled") ?? candidates[0];
        if (firstActive) {
          appState.selectThread(envId, firstActive.id, false);
          break;
        }
      }
    }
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
      return allProjects().find((p) => p.project.id === draft.projectId) ?? null;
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

  // Dynamic OSC 2 pane titles + OSC 9/777 approval & completion notifications
  let lastNotifiedRunning = false;
  let lastNotifiedApproval = false;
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

    const active = activeThreadShell();
    const t = active?.thread;
    const running = Boolean(
      t &&
        (t.activeRunId ||
          t.status === "running" ||
          t.status === "starting" ||
          t.status === "preparing"),
    );
    const approvalNeeded = Boolean(
      t?.pendingRuntimeRequest && t.pendingRuntimeRequest.kind !== "user_input",
    );
    const userInputNeeded = Boolean(t?.pendingRuntimeRequest?.kind === "user_input");
    const lastVisitMs = t?.lastVisitedAt ? DateTime.toEpochMillis(t.lastVisitedAt) : 0;
    const completedMs = t?.latestRunCompletedAt ? DateTime.toEpochMillis(t.latestRunCompletedAt) : 0;
    const doneUnread = completedMs > lastVisitMs && completedMs > 0;

    const nextTitle = formatSurfacePaneTitle({
      running,
      approvalNeeded,
      userInputNeeded,
      doneUnread,
      threadTitle: t?.title ?? null,
      fallbackTitle: props.surface.title,
    });
    if (nextTitle !== lastEmittedTitle) {
      lastEmittedTitle = nextTitle;
      tty.writeRaw(buildOscTitle(nextTitle));
    }

    const useOsc777 = Boolean(tty.env.GHOSTTY_RESOURCES_DIR || tty.env.VTE_VERSION);
    if ((approvalNeeded || userInputNeeded) && !lastNotifiedApproval) {
      tty.writeRaw(
        buildOscNotification(
          `${approvalNeeded ? "Approval" : "Input"} needed: ${t?.title ?? "thread"}`,
          { title: "t3pane", useOsc777 },
        ),
      );
    } else if (lastNotifiedRunning && !running && t) {
      tty.writeRaw(
        buildOscNotification(`Turn completed: ${t.title}`, {
          title: "t3pane",
          useOsc777,
        }),
      );
    }
    lastNotifiedRunning = running;
    lastNotifiedApproval = approvalNeeded || userInputNeeded;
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

  const resolveModelSelectionForSend = (): ModelSelection => {
    const existing = activeThreadShell()?.thread.modelSelection;
    const cfg = activeServerConfig();
    const pickedModel = appState.selectedModel();
    const pickedInstance = appState.selectedProvider();
    const pickedEffort = appState.selectedEffort();
    const effortOption = pickedEffort ? [{ id: "effort", value: pickedEffort }] : undefined;

    if (pickedInstance && pickedModel) {
      return {
        instanceId: ProviderInstanceId.make(pickedInstance),
        model: pickedModel,
        ...(effortOption ? { options: effortOption } : {}),
      };
    }
    if (existing) {
      if (!effortOption) return existing;
      const otherOpts = (existing.options ?? []).filter((o) => o.id !== "effort");
      return {
        ...existing,
        options: [...otherOpts, ...effortOption],
      };
    }
    const firstProvider = cfg?.providers.find((p) => p.enabled && p.models.length > 0) ?? cfg?.providers[0];
    const firstModel = firstProvider?.models[0]?.slug ?? "claude-sonnet-4-5";
    const instanceId = firstProvider?.instanceId ?? ProviderInstanceId.make("claudeAgent");
    return {
      instanceId,
      model: firstModel,
      ...(effortOption ? { options: effortOption } : {}),
    };
  };

  const sendPrompt = async (options: {
    readonly text: string;
    readonly steer?: boolean;
    readonly queue?: boolean;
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
      appState.startNewDraft(envId, proj?.project.id ?? null);
      return true;
    }

    const active = activeThreadShell();
    const draft = appState.activeDraft();
    const modelSelection = resolveModelSelectionForSend();
    const messageId = MessageId.make(crypto.randomUUID());
    const quotePrefix = appState.replyQuote() ? `> ${appState.replyQuote()}\n\n` : "";
    const attachSuffix =
      appState.composerAttachments().length > 0
        ? `\n\n${appState.composerAttachments().map((p) => `@${p}`).join(" ")}`
        : "";
    const fullText = `${quotePrefix}${trimmed}${attachSuffix}`;

    if (active) {
      const running = Boolean(active.thread.activeRunId || active.thread.status === "running");
      const dispatchMode = options.steer
        ? "steer"
        : options.queue
          ? "queue"
          : running
            ? appState.preferences().followUpBehavior
            : "auto";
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
          runtimeMode: appState.runtimeMode(),
          interactionMode: appState.interactionMode(),
          dispatchMode,
        },
      });
      if (res._tag === "Failure") {
        appState.pushToast(`Send failed: ${String(res.cause)}`, "error");
        return false;
      }
      appState.pushPromptHistory(trimmed);
      appState.setReplyQuote(null);
      appState.setComposerAttachments([]);
      return true;
    }

    // Create brand-new thread + send initial turn atomically via `bootstrap`
    const targetProject =
      (draft?.projectId ? allProjects().find((p) => p.project.id === draft.projectId) : null) ??
      activeProject();
    if (!targetProject) {
      appState.pushToast("Add or select a project before starting a thread", "warning");
      return false;
    }

    const newThreadId = ThreadId.make(crypto.randomUUID());
    const titleSeed = trimmed.slice(0, 64).replace(/\s+/g, " ");
    const useWorktree = appState.workspaceMode() === "worktree";
    const baseBranch = appState.baseBranch() ?? undefined;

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
        bootstrap: {
          createThread: {
            projectId: targetProject.project.id,
            title: titleSeed,
            modelSelection,
            runtimeMode: appState.runtimeMode(),
            interactionMode: appState.interactionMode(),
            branch: useWorktree ? (baseBranch ?? null) : null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
          },
          ...(useWorktree
            ? {
                prepareWorktree: {
                  requireWorktree: true,
                  projectCwd: targetProject.project.workspaceRoot,
                  ...(baseBranch ? { baseBranch } : {}),
                },
              }
            : {}),
        },
      },
    });
    if (res._tag === "Failure") {
      appState.pushToast(`Could not start thread: ${String(res.cause)}`, "error");
      return false;
    }
    appState.pushPromptHistory(trimmed);
    appState.setReplyQuote(null);
    appState.setComposerAttachments([]);
    appState.selectThread(targetProject.environmentId, newThreadId);
    return true;
  };

  const dispatchCommand = async (command: TuiCommandId): Promise<void> => {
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
          appState.startNewDraft(envId, activeProject()?.project.id ?? null);
        }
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
      case "threadPanel.toggle":
        await surfaceManager.openSurface("details");
        return;
      case "rightPanel.toggle":
        if (!surfaceManager.isNativeSplitMode) {
          if (appState.singleRightSurface()) {
            appState.recordClosedView(appState.singleRightSurface()!);
            appState.setSingleRightSurface(null);
          } else {
            appState.setSingleRightSurface("diff");
          }
        } else {
          await surfaceManager.openSurface("diff");
        }
        return;
      case "rightPanel.close":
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
      case "chat.find":
        appState.setThreadFindQuery((q) => (q === null ? "" : null));
        return;
      case "modelPicker.toggle":
        await surfaceManager.openOverlay({ kind: "model-picker" });
        return;
      case "composer.effort":
        await surfaceManager.openOverlay({ kind: "effort-picker" });
        return;
      case "composer.mode": {
        const order: ReadonlyArray<RuntimeMode> = [
          "approval-required",
          "auto-accept-edits",
          "auto",
          "full-access",
        ];
        const cur = appState.runtimeMode();
        const next = order[(order.indexOf(cur) + 1) % order.length]!;
        appState.setRuntimeMode(next);
        const t = activeThreadShell();
        if (t) {
          void runAtomCommand(runtime.registry, runtime.atoms.threadCommands.setRuntimeMode, {
            environmentId: t.environmentId,
            input: { threadId: t.thread.id, runtimeMode: next },
          });
        }
        appState.pushToast(`Mode: ${next}`, "info");
        return;
      }
      case "composer.workspace": {
        const next = appState.workspaceMode() === "local" ? "worktree" : "local";
        appState.setWorkspaceMode(next);
        appState.pushToast(`Workspace mode: ${next}`, "info");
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
      case "thread.settle": {
        const t = activeThreadShell();
        if (!t) return;
        const settled = Boolean(t.thread.settledAt || t.thread.settledOverride === "settled");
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
        const list = allThreads();
        if (list.length === 0) return;
        const cur = appState.activeThread();
        const idx = cur ? list.findIndex((t) => t.thread.id === cur.threadId) : 0;
        const delta = command === "thread.next" ? 1 : -1;
        const next = list[(idx + delta + list.length) % list.length];
        if (next) appState.selectThread(next.environmentId, next.thread.id);
        return;
      }
      case "thread.stop": {
        const t = activeThreadShell();
        if (!t) return;
        await runAtomCommand(runtime.registry, runtime.atoms.threadCommands.interruptTurn, {
          environmentId: t.environmentId,
          input: { threadId: t.thread.id },
        });
        appState.pushToast("Interrupt requested", "warning");
        return;
      }
      case "thread.undo": {
        const t = activeThreadShell();
        if (!t) return;
        const checkpoints = runtime.registry.get(
          runtime.atoms.threadDetails.checkpointSummariesAtom({
            environmentId: t.environmentId,
            threadId: t.thread.id,
          }),
        );
        const latest = checkpoints[checkpoints.length - 1];
        if (!latest) {
          appState.pushToast("No checkpoint available to revert", "warning");
          return;
        }
        await surfaceManager.openOverlay({
          kind: "confirm",
          title: "Revert Checkpoint",
          message: `Revert workspace changes back to turn ${latest.checkpointTurnCount}?`,
          confirmLabel: "Revert",
          onConfirm: () => {
            void runAtomCommand(runtime.registry, runtime.atoms.threadCommands.revertCheckpoint, {
              environmentId: t.environmentId,
              input: {
                threadId: t.thread.id,
                turnCount: Math.max(0, latest.checkpointTurnCount - 1),
              },
            });
            appState.pushToast("Checkpoint reverted", "success");
          },
        });
        return;
      }
      case "usage.open":
        await surfaceManager.openSurface("usage");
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
    shellSnapshotsByEnv,
    activeShellSnapshot,
    allProjects,
    allThreads,
    activeThreadShell,
    activeProject,
    dispatchCommand,
    copyToClipboard,
    openExternalUrl,
    openFileInEditor,
    editDraftInExternalEditor,
    sendPrompt,
  };

  return <T3UiContext.Provider value={value}>{props.children}</T3UiContext.Provider>;
};

/**
 * Global keyboard shortcut & leader-key (`Space` / `g` / `?`) binder for any surface.
 */
export function useGlobalShortcuts(options: {
  readonly inEditor: Accessor<boolean>;
  readonly onGoFile?: () => boolean;
  readonly allowHalfPageScroll?: Accessor<boolean>;
}) {
  const ui = useT3Ui();

  useKeyboard((key) => {
    // Let Thread NORMAL mode handle Vim Ctrl+d / Ctrl+u half-page scroll before global shortcuts
    if (
      options.allowHalfPageScroll?.() &&
      key.ctrl &&
      !key.option &&
      !key.meta &&
      !key.shift &&
      (key.name === "d" || key.name === "u")
    ) {
      return;
    }

    const activeLeader = ui.appState.leaderPrefix();
    if (activeLeader !== null) {
      key.preventDefault();
      if (key.name === "escape") {
        ui.appState.setLeaderPrefix(null);
        return;
      }
      const keyChar = key.sequence === "?" || (key.name === "/" && key.shift) ? "?" : key.name;
      const binding = resolveLeaderChord(activeLeader, keyChar);
      ui.appState.setLeaderPrefix(null);
      if (!binding) return;

      if (binding.special === "scroll-top") {
        ui.appState.setScrollTopTick((n) => n + 1);
        return;
      }
      // `gf` in Thread NORMAL mode: jump to referenced file if focused block has one, else open Files pane
      if (activeLeader === "g" && binding.key === "f") {
        if (options.onGoFile?.()) return;
        const inSingleThreadNormal =
          ui.surface.kind === "single-shell" &&
          ui.appState.focusedRegion() === "main" &&
          ui.appState.singleMainView() === "thread" &&
          ui.appState.threadMode() === "normal";
        if (inSingleThreadNormal) {
          ui.appState.setGoFileTick((n) => n + 1);
          return;
        }
      }
      if (binding.overlay) {
        void ui.surfaceManager.openOverlay({ kind: binding.overlay });
        return;
      }
      if (binding.command) {
        void ui.dispatchCommand(binding.command);
      }
      return;
    }

    // Trigger `Space` or `g` leader bar or `?` keymap overlay when not typing in an editor/input
    if (!options.inEditor() && ui.appState.overlay().kind === "none" && !key.ctrl && !key.option && !key.meta && !key.super) {
      if (key.name === "space") {
        key.preventDefault();
        ui.appState.setLeaderPrefix("space");
        return;
      }
      if (key.name === "g" && !key.shift) {
        key.preventDefault();
        ui.appState.setLeaderPrefix("g");
        return;
      }
      if (key.sequence === "?" || key.name === "?" || (key.name === "/" && key.shift)) {
        key.preventDefault();
        void ui.surfaceManager.openOverlay({ kind: "keymap-cheatsheet" });
        return;
      }
    }

    // Allow Alt+1..9 quick jump to visible threads when no overlay is open
    if (
      (key.option || key.meta) &&
      !key.ctrl &&
      /^[1-9]$/.test(key.name) &&
      ui.appState.overlay().kind === "none"
    ) {
      const idx = Number(key.name) - 1;
      const list = ui.allThreads();
      const target = list[idx];
      if (target) {
        key.preventDefault();
        ui.appState.selectThread(target.environmentId, target.thread.id);
        return;
      }
    }

    const cmd = matchKeybinding(key, ui.appState.keybindings(), {
      inEditor: options.inEditor(),
    });
    if (cmd) {
      key.preventDefault();
      void ui.dispatchCommand(cmd);
    }
  });
}
