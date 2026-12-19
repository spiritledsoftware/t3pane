import fs from "node:fs";
import { createSignal } from "solid-js";
import type {
  EnvironmentId,
  ProjectId,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import type { ThemeAppearance } from "@t3tools/shared/themePalettes";
import { getUserPreferencesPath, writeFileAtomicSecure } from "../runtime/paths.ts";
import {
  loadTuiSettings,
  saveTuiSettings,
  watchTuiSettings,
  type TuiSettings,
} from "../runtime/tuiSettings.ts";
import { buildKeybindingTable, type KeyBindingRule } from "./keybindings.ts";

export type SurfaceKind =
  | "single-shell"
  | "sidebar"
  | "thread"
  | "details"
  | "diff"
  | "files"
  | "pull-requests"
  | "issues"
  | "terminal"
  | "preview"
  | "workflows"
  | "usage"
  | "settings"
  | "connections"
  | "scheduled-tasks"
  | "overlay";

export type OverlayMode =
  | { readonly kind: "none" }
  | { readonly kind: "command-palette"; readonly initialQuery?: string }
  | { readonly kind: "thread-switcher" }
  | { readonly kind: "file-picker" }
  | { readonly kind: "content-search" }
  | { readonly kind: "pr-picker" }
  | { readonly kind: "model-picker" }
  | { readonly kind: "effort-picker" }
  | { readonly kind: "branch-picker" }
  | { readonly kind: "stash-picker" }
  | { readonly kind: "theme-picker" }
  | { readonly kind: "keymap-cheatsheet" }
  | { readonly kind: "add-project" }
  | { readonly kind: "handoff"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "thread-context-menu"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "confirm"; readonly title: string; readonly message: string; readonly confirmLabel?: string; readonly onConfirm: () => void };

export interface NavigationEntry {
  readonly kind: "thread" | "draft" | "view";
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
  readonly draftId?: string;
  readonly view?: SurfaceKind;
}

export interface StashedPrompt {
  readonly id: string;
  readonly text: string;
  readonly createdAt: number;
  readonly threadKey: string;
}

export interface ToastNotice {
  readonly id: string;
  readonly level: "info" | "success" | "warning" | "error";
  readonly message: string;
  readonly createdAt: number;
}

export interface PersistedPreferences {
  readonly themeId: string;
  readonly appearance: ThemeAppearance;
  readonly boringSidebar: boolean;
  readonly workingExpanded: boolean;
  readonly snoozedExpanded: boolean;
  readonly settledExpanded: boolean;
  readonly diffLayout: "unified" | "split";
  readonly diffIgnoreWhitespace: boolean;
  readonly showToolCalls: boolean;
  readonly showThinking: boolean;
  readonly sendOnEnter: boolean;
  readonly followUpBehavior: "queue" | "steer";
  readonly defaultRuntimeMode: RuntimeMode;
  readonly defaultWorkspaceMode: "local" | "worktree";
  readonly detailsRailOpen: boolean;
}

const DEFAULT_PREFERENCES: PersistedPreferences = {
  themeId: "t3-code",
  appearance: "dark",
  boringSidebar: false,
  workingExpanded: true,
  snoozedExpanded: false,
  settledExpanded: true,
  diffLayout: "unified",
  diffIgnoreWhitespace: false,
  showToolCalls: true,
  showThinking: true,
  sendOnEnter: true,
  followUpBehavior: "queue",
  defaultRuntimeMode: "full-access",
  defaultWorkspaceMode: "local",
  detailsRailOpen: true,
};

function loadPreferences(): PersistedPreferences {
  const filePath = getUserPreferencesPath();
  if (!fs.existsSync(filePath)) return DEFAULT_PREFERENCES;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PersistedPreferences>;
    return { ...DEFAULT_PREFERENCES, ...raw };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function savePreferences(prefs: PersistedPreferences): void {
  try {
    writeFileAtomicSecure(getUserPreferencesPath(), `${JSON.stringify(prefs, null, 2)}\n`, 0o600);
  } catch {}
}

export interface ActiveThreadSelection {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface LocalDraftThread {
  readonly draftId: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly workspaceMode: "local" | "worktree";
  readonly baseBranch: string | null;
  readonly prompt: string;
}

export function createAppState() {
  const [preferences, setPreferencesSignal] = createSignal<PersistedPreferences>(loadPreferences());
  const [tuiSettings, setTuiSettingsSignal] = createSignal<TuiSettings>(loadTuiSettings());
  const [keybindings, setKeybindings] = createSignal<ReadonlyArray<KeyBindingRule>>(
    buildKeybindingTable(),
  );

  // Live-reload `~/.t3/userdata/tui-settings.json` when edited externally
  watchTuiSettings((next) => {
    setTuiSettingsSignal(next);
  });

  const updateTuiSettings = (patch: Partial<TuiSettings>) => {
    const next = saveTuiSettings(patch);
    setTuiSettingsSignal(next);
  };

  const updatePreferences = (patch: Partial<PersistedPreferences>) => {
    setPreferencesSignal((prev) => {
      const next = { ...prev, ...patch };
      savePreferences(next);
      return next;
    });
  };

  // Active workspace selection
  const [activeEnvironmentId, setActiveEnvironmentId] = createSignal<EnvironmentId | null>(null);
  const [activeThread, setActiveThread] = createSignal<ActiveThreadSelection | null>(null);
  const [activeDraft, setActiveDraft] = createSignal<LocalDraftThread | null>(null);

  // Single-pane layout & focus state
  const [sidebarVisible, setSidebarVisible] = createSignal(true);
  const [singleRightSurface, setSingleRightSurface] = createSignal<SurfaceKind | null>(null);
  const [singleMainView, setSingleMainView] = createSignal<SurfaceKind>("thread");
  const [focusedRegion, setFocusedRegion] = createSignal<"sidebar" | "main" | "right" | "details">("main");
  const [focusedSurfaceId, setFocusedSurfaceId] = createSignal<string>("main-thread");

  // Sidebar filtering & search
  const [sidebarSearch, setSidebarSearch] = createSignal("");
  const [selectedProjectId, setSelectedProjectId] = createSignal<ProjectId | null>(null);
  const [selectedEnvFilter, setSelectedEnvFilter] = createSignal<EnvironmentId | null>(null);
  const [collapsedGroups, setCollapsedGroups] = createSignal<ReadonlySet<string>>(new Set());
  const [collapsedProjects, setCollapsedProjects] = createSignal<ReadonlySet<string>>(new Set());
  const [settledVisibleCount, setSettledVisibleCount] = createSignal(25);
  const [pinnedThreadIds, setPinnedThreadIds] = createSignal<ReadonlySet<string>>(new Set());

  // Navigation history & recently closed views
  const [history, setHistory] = createSignal<ReadonlyArray<NavigationEntry>>([]);
  const [historyIndex, setHistoryIndex] = createSignal(-1);
  const [closedViews, setClosedViews] = createSignal<ReadonlyArray<SurfaceKind>>([]);

  // Composer state (per-thread draft text, model/effort/mode/worktree overrides, stashes, history)
  const [draftTexts, setDraftTexts] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [stashes, setStashes] = createSignal<ReadonlyArray<StashedPrompt>>([]);
  const [promptHistory, setPromptHistory] = createSignal<ReadonlyArray<string>>([]);
  const [selectedProvider, setSelectedProvider] = createSignal<string | null>(null);
  const [selectedModel, setSelectedModel] = createSignal<string | null>(null);
  const [selectedEffort, setSelectedEffort] = createSignal<string | null>(null);
  const [runtimeMode, setRuntimeMode] = createSignal<RuntimeMode>(preferences().defaultRuntimeMode);
  const [interactionMode, setInteractionMode] = createSignal<"default" | "plan">("default");
  const [workspaceMode, setWorkspaceMode] = createSignal<"local" | "worktree">(
    preferences().defaultWorkspaceMode,
  );
  const [baseBranch, setBaseBranch] = createSignal<string | null>(null);
  const [composerAttachments, setComposerAttachments] = createSignal<ReadonlyArray<string>>([]);
  const [replyQuote, setReplyQuote] = createSignal<string | null>(null);
  const [threadFindQuery, setThreadFindQuery] = createSignal<string | null>(null);

  // Settings / secondary surface shared selection
  const [settingsSection, setSettingsSection] = createSignal<string>("general");
  const [selectedPrUrl, setSelectedPrUrl] = createSignal<string | null>(null);
  const [selectedIssueId, setSelectedIssueId] = createSignal<string | null>(null);
  const [selectedFilePath, setSelectedFilePath] = createSignal<string | null>(null);
  const [diffScope, setDiffScope] = createSignal<"branch" | "unstaged" | "latest">("branch");

  // Overlays, leader-key state, & toasts
  const [overlay, setOverlay] = createSignal<OverlayMode>({ kind: "none" });
  const [leaderPrefix, setLeaderPrefix] = createSignal<"space" | "g" | null>(null);
  const [threadMode, setThreadMode] = createSignal<"normal" | "insert">("insert");
  const [scrollTopTick, setScrollTopTick] = createSignal(0);
  const [goFileTick, setGoFileTick] = createSignal(0);
  const [toasts, setToasts] = createSignal<ReadonlyArray<ToastNotice>>([]);

  const pushToast = (message: string, level: ToastNotice["level"] = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const notice: ToastNotice = { id, level, message, createdAt: Date.now() };
    setToasts((prev) => [...prev.slice(-3), notice]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  const pushHistory = (entry: NavigationEntry) => {
    setHistory((prev) => {
      const sliced = prev.slice(0, historyIndex() + 1);
      const last = sliced[sliced.length - 1];
      if (
        last &&
        last.kind === entry.kind &&
        last.threadId === entry.threadId &&
        last.environmentId === entry.environmentId &&
        last.view === entry.view
      ) {
        return sliced;
      }
      const next = [...sliced.slice(-49), entry];
      setHistoryIndex(next.length - 1);
      return next;
    });
  };

  const selectThread = (environmentId: EnvironmentId, threadId: ThreadId, recordHistory = true) => {
    setActiveEnvironmentId(environmentId);
    setActiveDraft(null);
    setActiveThread({ environmentId, threadId });
    setSingleMainView("thread");
    if (recordHistory) {
      pushHistory({ kind: "thread", environmentId, threadId });
    }
  };

  const startNewDraft = (environmentId: EnvironmentId, projectId: ProjectId | null) => {
    const draftId = `draft-${Date.now()}`;
    setActiveEnvironmentId(environmentId);
    setActiveThread(null);
    setActiveDraft({
      draftId,
      environmentId,
      projectId,
      workspaceMode: workspaceMode(),
      baseBranch: baseBranch(),
      prompt: "",
    });
    setSingleMainView("thread");
    pushHistory({ kind: "draft", environmentId, draftId });
  };

  const goBack = () => {
    const idx = historyIndex();
    const list = history();
    if (idx <= 0) return;
    const target = list[idx - 1];
    if (!target) return;
    setHistoryIndex(idx - 1);
    if (target.kind === "thread" && target.environmentId && target.threadId) {
      selectThread(target.environmentId, target.threadId, false);
    } else if (target.kind === "view" && target.view) {
      setSingleMainView(target.view);
    }
  };

  const goForward = () => {
    const idx = historyIndex();
    const list = history();
    if (idx >= list.length - 1) return;
    const target = list[idx + 1];
    if (!target) return;
    setHistoryIndex(idx + 1);
    if (target.kind === "thread" && target.environmentId && target.threadId) {
      selectThread(target.environmentId, target.threadId, false);
    } else if (target.kind === "view" && target.view) {
      setSingleMainView(target.view);
    }
  };

  const getDraftText = (key: string) => draftTexts().get(key) ?? "";
  const setDraftText = (key: string, value: string) => {
    setDraftTexts((prev) => {
      const next = new Map(prev);
      if (value.length === 0) next.delete(key);
      else next.set(key, value);
      return next;
    });
  };

  const pushPromptHistory = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setPromptHistory((prev) => {
      const deduped = prev[prev.length - 1] === trimmed ? prev : [...prev, trimmed];
      return deduped.slice(-80);
    });
  };

  const stashPrompt = (threadKey: string, text: string) => {
    if (!text.trim()) return;
    const item: StashedPrompt = {
      id: `stash-${Date.now()}`,
      text,
      createdAt: Date.now(),
      threadKey,
    };
    setStashes((prev) => [item, ...prev].slice(0, 30));
    setDraftText(threadKey, "");
    pushToast("Prompt stashed (Ctrl+S to browse stashes)", "info");
  };

  const recordClosedView = (kind: SurfaceKind) => {
    setClosedViews((prev) => [kind, ...prev.filter((k) => k !== kind)].slice(0, 15));
  };

  const popClosedView = (): SurfaceKind | null => {
    const list = closedViews();
    const first = list[0];
    if (!first) return null;
    setClosedViews(list.slice(1));
    return first;
  };

  return {
    preferences,
    updatePreferences,
    tuiSettings,
    updateTuiSettings,
    keybindings,
    setKeybindings,
    activeEnvironmentId,
    setActiveEnvironmentId,
    activeThread,
    setActiveThread,
    activeDraft,
    setActiveDraft,
    sidebarVisible,
    setSidebarVisible,
    singleRightSurface,
    setSingleRightSurface,
    singleMainView,
    setSingleMainView,
    focusedRegion,
    setFocusedRegion,
    focusedSurfaceId,
    setFocusedSurfaceId,
    sidebarSearch,
    setSidebarSearch,
    selectedProjectId,
    setSelectedProjectId,
    selectedEnvFilter,
    setSelectedEnvFilter,
    collapsedGroups,
    setCollapsedGroups,
    collapsedProjects,
    setCollapsedProjects,
    settledVisibleCount,
    setSettledVisibleCount,
    pinnedThreadIds,
    setPinnedThreadIds,
    history,
    historyIndex,
    goBack,
    goForward,
    selectThread,
    startNewDraft,
    recordClosedView,
    popClosedView,
    getDraftText,
    setDraftText,
    stashes,
    setStashes,
    stashPrompt,
    promptHistory,
    pushPromptHistory,
    selectedProvider,
    setSelectedProvider,
    selectedModel,
    setSelectedModel,
    selectedEffort,
    setSelectedEffort,
    runtimeMode,
    setRuntimeMode,
    interactionMode,
    setInteractionMode,
    workspaceMode,
    setWorkspaceMode,
    baseBranch,
    setBaseBranch,
    composerAttachments,
    setComposerAttachments,
    replyQuote,
    setReplyQuote,
    threadFindQuery,
    setThreadFindQuery,
    settingsSection,
    setSettingsSection,
    selectedPrUrl,
    setSelectedPrUrl,
    selectedIssueId,
    setSelectedIssueId,
    selectedFilePath,
    setSelectedFilePath,
    diffScope,
    setDiffScope,
    overlay,
    setOverlay,
    leaderPrefix,
    setLeaderPrefix,
    threadMode,
    setThreadMode,
    scrollTopTick,
    setScrollTopTick,
    goFileTick,
    setGoFileTick,
    toasts,
    pushToast,
  };
}

export type AppState = ReturnType<typeof createAppState>;
