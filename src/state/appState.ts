import fs from "node:fs";
import { batch, createMemo, createSignal } from "solid-js";
import type { BackgroundWorkStopRequest } from "@t3tools/client-runtime/state/thread-execution";
import type {
  EnvironmentId,
  ProjectId,
  RuntimeMode,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import type { ThemeAppearance } from "@t3tools/shared/themePalettes";
import { getUserPreferencesPath, writeFileAtomicSecure } from "../runtime/paths.ts";
import {
  loadTuiKeybindingsFile,
  resetAllKeybindingOverrides,
  resetCommandKeybindingOverrides,
  unbindKeybindingRule,
  upsertUserKeybindingRule,
  watchTuiKeybindings,
  type KeybindingSlot,
} from "../runtime/tuiKeybindings.ts";
import {
  DEFAULT_TUI_SETTINGS,
  loadTuiSettings,
  mergeTuiSettings,
  saveTuiSettings,
  watchTuiSettings,
  type TuiSettings,
} from "../runtime/tuiSettings.ts";
import type { DraftThreadOptions, WorkspaceMode } from "./newThreadDefaults.ts";
import type { TuiKeybindingCommand } from "./keybindingCommands.ts";
import {
  compileKeybindingTable,
  type CompiledKeybindingRule,
  type KeybindingDiagnostic,
  type RawUserKeybindingRule,
} from "./keybindings.ts";
import { cycleEnvironmentFilterScope } from "./projectScope.ts";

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

export type DetailsPanelState =
  | { readonly kind: "closed" }
  | { readonly kind: "popover"; readonly surfaceId: string }
  | {
      readonly kind: "float";
      readonly surfaceId: string;
      readonly originSurfaceId: string;
    };

export type UsageTab = "cost" | "tokens" | "limits";
export type UsageWindow = "24h" | "7d" | "30d" | "90d";

export type ThreadCommandKind =
  | "scrollTop"
  | "scrollHalfDown"
  | "scrollHalfUp"
  | "prevTurn"
  | "nextTurn"
  | "goToFile"
  | "citeSelection"
  | "sendAlternate"
  | "sendBackground"
  | "sendAndNewThread"
  | "sendAndNextThread"
  | "editQueuedMessage";

export type TerminalCommandKind = "new" | "close" | "previous" | "next";
export type ModelPickerCommandKind = "previousProvider" | "nextProvider" | "jump";
export type PreviewCommandKind = "refresh" | "focusUrl" | "find";

export interface ActiveReferenceHint {
  readonly surface: SurfaceKind;
  readonly url?: string;
  readonly filePath?: string;
  readonly line?: number;
  readonly prNumber?: number;
  readonly citeText?: string;
}

export function composerScopeKeyForTarget(
  target: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null | undefined,
  draftId?: string | null,
): string {
  if (target) return `thread:${target.environmentId}:${target.threadId}`;
  if (draftId) return `draft:${draftId}`;
  return "global";
}

export type OverlayMode =
  | { readonly kind: "none" }
  | { readonly kind: "command-palette"; readonly initialQuery?: string }
  | { readonly kind: "project-picker" }
  | { readonly kind: "thread-switcher" }
  | { readonly kind: "file-picker" }
  | { readonly kind: "content-search" }
  | { readonly kind: "pr-picker" }
  | { readonly kind: "model-picker" }
  | { readonly kind: "effort-picker" }
  | { readonly kind: "branch-picker" }
  | { readonly kind: "environment-picker" }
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
  readonly draft?: LocalDraftThread;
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
  readonly viaEnvironmentId?: EnvironmentId;
  readonly linkedLabel?: string;
}

export interface LocalDraftThread {
  readonly draftId: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly workspaceMode: "local" | "worktree";
  readonly baseBranch: string | null;
  readonly prompt: string;
  readonly worktreePath?: string | null;
}

export interface CreateAppStateOptions {
  readonly launchCwd?: string | null;
  /**
   * Initial in-memory `TuiSettings` overrides merged onto `DEFAULT_TUI_SETTINGS`.
   * Applied only when `persistTuiSettings` is `false`.
   */
  readonly initialTuiSettings?: Partial<TuiSettings>;
  /**
   * Controls whether TUI settings & keybindings are watched on disk and `tui-settings.json`
   * is loaded from and saved to disk. Defaults to `true`. Set to `false` for in-memory
   * isolation (skips disk load/writes for `tui-settings.json`, `watchTuiSettings`, and
   * `watchTuiKeybindings`).
   */
  readonly persistTuiSettings?: boolean;
}

export function createAppState(options?: CreateAppStateOptions) {
  const persistTuiSettings = options?.persistTuiSettings ?? true;
  const [preferences, setPreferencesSignal] = createSignal<PersistedPreferences>(loadPreferences());
  const [tuiSettings, setTuiSettingsSignal] = createSignal<TuiSettings>(
    persistTuiSettings
      ? loadTuiSettings()
      : mergeTuiSettings(DEFAULT_TUI_SETTINGS, options?.initialTuiSettings ?? {}),
  );
  const [toasts, setToasts] = createSignal<ReadonlyArray<ToastNotice>>([]);

  const pushToast = (message: string, level: ToastNotice["level"] = "info") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const notice: ToastNotice = { id, level, message, createdAt: Date.now() };
    setToasts((prev) => [...prev.slice(-3), notice]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  // Keybindings: lazy load from `~/.t3/userdata/tui-keybindings.json` (with one-time legacy migration)
  const initialKbLoad = loadTuiKeybindingsFile();
  const [rawUserKeybindings, setRawUserKeybindings] = createSignal<
    ReadonlyArray<RawUserKeybindingRule>
  >(initialKbLoad.ok ? initialKbLoad.rules : []);
  const [keybindingFileError, setKeybindingFileError] = createSignal<string | null>(
    initialKbLoad.ok ? null : (initialKbLoad.error ?? "Invalid tui-keybindings.json"),
  );

  const compiledKeybindingsBundle = createMemo<{
    readonly rules: ReadonlyArray<CompiledKeybindingRule>;
    readonly diagnostics: ReadonlyArray<KeybindingDiagnostic>;
  }>(() => compileKeybindingTable(rawUserKeybindings(), tuiSettings().leaderKey));

  const compiledKeybindings = () => compiledKeybindingsBundle().rules;
  const keybindingDiagnostics = createMemo<ReadonlyArray<KeybindingDiagnostic>>(() => {
    const fileErr = keybindingFileError();
    const ruleDiags = compiledKeybindingsBundle().diagnostics;
    return fileErr ? [{ message: fileErr }, ...ruleDiags] : ruleDiags;
  });

  // Live-reload `~/.t3/userdata/tui-settings.json` and `tui-keybindings.json` when edited externally
  let stopSettingsWatch: (() => void) | null = null;
  let stopKeybindingsWatch: (() => void) | null = null;
  if (persistTuiSettings) {
    stopSettingsWatch = watchTuiSettings((next) => {
      setTuiSettingsSignal(next);
    });

    stopKeybindingsWatch = watchTuiKeybindings((result) => {
      if (!result.ok) {
        const msg = result.error ?? "Invalid tui-keybindings.json";
        setKeybindingFileError(msg);
        pushToast(`Keybindings syntax error (keeping previous rules): ${msg}`, "warning");
        return;
      }
      setKeybindingFileError(null);
      setRawUserKeybindings(result.rules);
      const diags = compiledKeybindingsBundle().diagnostics;
      if (diags.length > 0) {
        pushToast(
          `Reloaded tui-keybindings.json with ${diags.length} invalid rule${diags.length === 1 ? "" : "s"} skipped`,
          "warning",
        );
      }
    });
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopSettingsWatch?.();
    stopSettingsWatch = null;
    stopKeybindingsWatch?.();
    stopKeybindingsWatch = null;
  };

  const updateTuiSettings = (patch: Partial<TuiSettings>) => {
    if (!persistTuiSettings) {
      setTuiSettingsSignal((prev) => mergeTuiSettings(prev, patch));
      return;
    }
    try {
      const next = saveTuiSettings(patch);
      setTuiSettingsSignal(next);
    } catch (err) {
      pushToast(
        `Could not save tui-settings.json: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  const upsertKeybindingOverride = (
    rule: RawUserKeybindingRule,
    replaceSlot?: KeybindingSlot,
  ): { readonly ok: boolean; readonly error?: string } => {
    const res = upsertUserKeybindingRule(rule, { replaceSlot });
    if (!res.ok) {
      pushToast(res.error ?? "Failed to save keybinding", "error");
      return { ok: false, error: res.error };
    }
    setKeybindingFileError(null);
    setRawUserKeybindings(res.rules ?? []);
    return { ok: true };
  };

  const unbindKeybinding = (
    target: KeybindingSlot,
  ): { readonly ok: boolean; readonly error?: string } => {
    const res = unbindKeybindingRule(target);
    if (!res.ok) {
      pushToast(res.error ?? "Failed to unbind keybinding", "error");
      return { ok: false, error: res.error };
    }
    setKeybindingFileError(null);
    setRawUserKeybindings(res.rules ?? []);
    return { ok: true };
  };

  const resetCommandKeybindings = (
    command: TuiKeybindingCommand | null,
    alsoRemoveSlot?: KeybindingSlot,
  ): { readonly ok: boolean; readonly error?: string } => {
    const res = resetCommandKeybindingOverrides(command, { alsoRemoveSlot });
    if (!res.ok) {
      pushToast(res.error ?? "Failed to reset keybinding", "error");
      return { ok: false, error: res.error };
    }
    setKeybindingFileError(null);
    setRawUserKeybindings(res.rules ?? []);
    return { ok: true };
  };

  const resetAllKeybindings = (): void => {
    resetAllKeybindingOverrides();
    setKeybindingFileError(null);
    setRawUserKeybindings([]);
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
  const [singlePaneTerminalWidth, setSinglePaneTerminalWidth] = createSignal<number | null>(null);
  const [singleRightSurface, setSingleRightSurface] = createSignal<SurfaceKind | null>(null);
  const [rightPanelMaximized, setRightPanelMaximized] = createSignal(false);
  const [singleMainView, setSingleMainViewSignal] = createSignal<SurfaceKind>("thread");
  const [focusedRegion, setFocusedRegionSignal] = createSignal<"sidebar" | "main" | "right">("main");
  const [focusedSurfaceId, setFocusedSurfaceIdSignal] = createSignal<string>("main-thread");
  const [detailsPanel, setDetailsPanel] = createSignal<DetailsPanelState>({ kind: "closed" });

  const closeDetailsPopover = () => {
    if (detailsPanel().kind === "popover") {
      setDetailsPanel({ kind: "closed" });
    }
  };

  const setSingleMainView = (next: SurfaceKind) => {
    batch(() => {
      if (next !== "thread") {
        closeDetailsPopover();
      }
      setSingleMainViewSignal(next);
    });
  };

  const setFocusedRegion = (next: "sidebar" | "main" | "right") => {
    batch(() => {
      if (next !== "main") {
        closeDetailsPopover();
      }
      setFocusedRegionSignal(next);
    });
  };

  const setFocusedSurfaceId = (next: string) => {
    batch(() => {
      const cur = detailsPanel();
      if (cur.kind === "popover" && cur.surfaceId !== next) {
        setDetailsPanel({ kind: "closed" });
      }
      setFocusedSurfaceIdSignal(next);
    });
  };

  // Sidebar filtering & search
  const [sidebarSearch, setSidebarSearch] = createSignal("");
  const [selectedProjectRef, setSelectedProjectRefRaw] = createSignal<ScopedProjectRef | null>(null);
  const [savedProjectRefForEnvCycle, setSavedProjectRefForEnvCycle] =
    createSignal<ScopedProjectRef | null>(null);
  const setSelectedProjectRef = (next: ScopedProjectRef | null) => {
    batch(() => {
      setSelectedProjectRefRaw(next);
      setSavedProjectRefForEnvCycle(null);
    });
  };
  const selectedProjectId = () => selectedProjectRef()?.projectId ?? null;
  const setSelectedProjectId = (projectId: ProjectId | null) => {
    if (projectId === null) {
      setSelectedProjectRef(null);
      return;
    }
    const envId =
      selectedEnvFilter() ?? activeEnvironmentId() ?? selectedProjectRef()?.environmentId ?? null;
    if (envId) {
      setSelectedProjectRef({ environmentId: envId, projectId });
    }
  };
  const [selectedEnvFilter, setSelectedEnvFilter] = createSignal<EnvironmentId | null>(null);
  const cycleEnvironmentFilter = (
    environmentIds: ReadonlyArray<EnvironmentId>,
  ): EnvironmentId | null => {
    const next = cycleEnvironmentFilterScope(
      {
        selectedEnvFilter: selectedEnvFilter(),
        selectedProjectRef: selectedProjectRef(),
        savedProjectRef: savedProjectRefForEnvCycle(),
      },
      environmentIds,
    );
    batch(() => {
      setSelectedEnvFilter(next.selectedEnvFilter);
      setSelectedProjectRefRaw(next.selectedProjectRef);
      setSavedProjectRefForEnvCycle(next.savedProjectRef);
    });
    return next.selectedEnvFilter;
  };
  const [pendingLaunchCwd, setPendingLaunchCwd] = createSignal<string | null>(
    options?.launchCwd?.trim() ? options.launchCwd.trim() : null,
  );
  const requestLaunchCwdFilter = (cwd: string | null) => {
    const trimmed = cwd?.trim() ?? "";
    setPendingLaunchCwd(trimmed.length > 0 ? trimmed : null);
  };
  const clearPendingLaunchCwd = () => {
    if (pendingLaunchCwd() !== null) setPendingLaunchCwd(null);
  };
  const [archivingThreadKeys, setArchivingThreadKeys] = createSignal<ReadonlySet<string>>(
    new Set(),
  );
  const markThreadArchiving = (key: string) => {
    setArchivingThreadKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };
  const clearThreadArchiving = (key: string) => {
    setArchivingThreadKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };
  const [collapsedGroups, setCollapsedGroups] = createSignal<ReadonlySet<string>>(new Set());
  const [collapsedProjects, setCollapsedProjects] = createSignal<ReadonlySet<string>>(new Set());
  const [settledVisibleCount, setSettledVisibleCount] = createSignal(25);
  const [pinnedThreadIds, setPinnedThreadIds] = createSignal<ReadonlySet<string>>(new Set());
  const [sidebarJumpState, setSidebarJumpState] = createSignal<{
    readonly ownerId: string;
    readonly targets: ReadonlyArray<ScopedThreadRef>;
  } | null>(null);
  const sidebarJumpTargets = () => sidebarJumpState()?.targets ?? null;
  const setSidebarJumpTargets = (ownerId: string, targets: ReadonlyArray<ScopedThreadRef>) => {
    setSidebarJumpState({ ownerId, targets });
  };
  const clearSidebarJumpTargets = (ownerId: string) => {
    setSidebarJumpState((cur) => (cur?.ownerId === ownerId ? null : cur));
  };

  // Navigation history, MRU thread recents, & recently closed views
  const [history, setHistory] = createSignal<ReadonlyArray<NavigationEntry>>([]);
  const [historyIndex, setHistoryIndex] = createSignal(-1);
  const [recentThreads, setRecentThreads] = createSignal<ReadonlyArray<ActiveThreadSelection>>([]);
  const [recentThreadIndex, setRecentThreadIndex] = createSignal(-1);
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
  const [backgroundWorkStopRequests, setBackgroundWorkStopRequests] = createSignal<
    ReadonlyMap<string, BackgroundWorkStopRequest>
  >(new Map());

  const getBackgroundWorkStopRequest = (key: string): BackgroundWorkStopRequest | null =>
    backgroundWorkStopRequests().get(key) ?? null;

  const setBackgroundWorkStopRequest = (
    key: string,
    request: BackgroundWorkStopRequest | null,
  ) => {
    setBackgroundWorkStopRequests((prev) => {
      const existing = prev.get(key) ?? null;
      if (existing === request) return prev;
      const next = new Map(prev);
      if (request === null) {
        next.delete(key);
      } else {
        next.set(key, request);
      }
      return next;
    });
  };
  const [workspaceMode, setWorkspaceModeRaw] = createSignal<WorkspaceMode>(
    preferences().defaultWorkspaceMode,
  );
  const [workspaceModeExplicit, setWorkspaceModeExplicit] = createSignal(false);
  const [baseBranch, setBaseBranchRaw] = createSignal<string | null>(null);

  const patchActiveDraft = (
    patch: Partial<
      Pick<
        LocalDraftThread,
        "environmentId" | "projectId" | "workspaceMode" | "baseBranch" | "worktreePath"
      >
    >,
  ) => {
    const cur = activeDraft();
    if (!cur) return;
    const updated: LocalDraftThread = { ...cur, ...patch };
    setActiveDraft(updated);
    setHistory((prev) =>
      prev.map((entry) =>
        entry.kind === "draft" && entry.draftId === cur.draftId
          ? { ...entry, environmentId: updated.environmentId, draft: updated }
          : entry,
      ),
    );
  };

  const retargetActiveDraft = (
    environmentId: EnvironmentId,
    projectId: ProjectId | null,
    options?: { readonly workspaceMode?: WorkspaceMode },
  ) => {
    const cur = activeDraft();
    if (!cur) return;
    const envChanged = cur.environmentId !== environmentId;
    const projectChanged = envChanged || cur.projectId !== projectId;
    if (!projectChanged) return;
    batch(() => {
      setActiveEnvironmentId(environmentId);
      setBaseBranchRaw(null);
      if (envChanged) {
        clearComposerModelSelection();
      }
      if (options?.workspaceMode !== undefined) {
        setWorkspaceModeRaw(options.workspaceMode);
        setWorkspaceModeExplicit(false);
      }
      setComposerAttachmentsForKey(composerScopeKeyForTarget(null, cur.draftId), []);
      patchActiveDraft({
        environmentId,
        projectId,
        ...(options?.workspaceMode !== undefined ? { workspaceMode: options.workspaceMode } : {}),
        baseBranch: null,
        worktreePath: null,
      });
    });
  };

  const setWorkspaceMode = (next: WorkspaceMode) => {
    batch(() => {
      setWorkspaceModeRaw(next);
      setWorkspaceModeExplicit(true);
      patchActiveDraft({ workspaceMode: next, worktreePath: null });
    });
  };

  const setBaseBranch = (next: string | null) => {
    batch(() => {
      setBaseBranchRaw(next);
      patchActiveDraft({ baseBranch: next });
    });
  };

  const clearComposerModelSelection = () => {
    setSelectedProvider(null);
    setSelectedModel(null);
    setSelectedEffort(null);
  };
  const activeComposerScopeKey = createMemo(() =>
    composerScopeKeyForTarget(activeThread(), activeDraft()?.draftId ?? null),
  );
  const [composerAttachmentsByKey, setComposerAttachmentsByKey] = createSignal<
    ReadonlyMap<string, ReadonlyArray<string>>
  >(new Map());
  const [replyQuotesByKey, setReplyQuotesByKey] = createSignal<ReadonlyMap<string, string>>(
    new Map(),
  );
  const getComposerAttachments = (key: string): ReadonlyArray<string> =>
    composerAttachmentsByKey().get(key) ?? [];
  const setComposerAttachmentsForKey = (
    key: string,
    next: ReadonlyArray<string> | ((prev: ReadonlyArray<string>) => ReadonlyArray<string>),
  ) => {
    setComposerAttachmentsByKey((prev) => {
      const existing = prev.get(key) ?? [];
      const resolved = typeof next === "function" ? next(existing) : next;
      if (resolved.length === 0 && !prev.has(key)) return prev;
      const updated = new Map(prev);
      if (resolved.length === 0) updated.delete(key);
      else updated.set(key, resolved);
      return updated;
    });
  };
  const getReplyQuote = (key: string): string | null => replyQuotesByKey().get(key) ?? null;
  const setReplyQuoteForKey = (key: string, quote: string | null) => {
    setReplyQuotesByKey((prev) => {
      const normalized = quote !== null && quote.length > 0 ? quote : null;
      const existing = prev.get(key) ?? null;
      if (existing === normalized) return prev;
      const updated = new Map(prev);
      if (normalized === null) updated.delete(key);
      else updated.set(key, normalized);
      return updated;
    });
  };
  const clearComposerContext = (key?: string) => {
    const scopeKey = key ?? activeComposerScopeKey();
    batch(() => {
      setReplyQuoteForKey(scopeKey, null);
      setComposerAttachmentsForKey(scopeKey, []);
    });
  };
  const composerAttachments = (): ReadonlyArray<string> =>
    getComposerAttachments(activeComposerScopeKey());
  const setComposerAttachments = (
    next: ReadonlyArray<string> | ((prev: ReadonlyArray<string>) => ReadonlyArray<string>),
  ) => setComposerAttachmentsForKey(activeComposerScopeKey(), next);
  const replyQuote = (): string | null => getReplyQuote(activeComposerScopeKey());
  const setReplyQuote = (quote: string | null) =>
    setReplyQuoteForKey(activeComposerScopeKey(), quote);
  const [threadFindQuery, setThreadFindQuery] = createSignal<string | null>(null);

  // Settings / secondary surface shared selection
  const [settingsSection, setSettingsSection] = createSignal<string>("general");
  const [usageTab, setUsageTab] = createSignal<UsageTab>("cost");
  const [usageWindow, setUsageWindow] = createSignal<UsageWindow>("7d");
  const [selectedPrUrl, setSelectedPrUrl] = createSignal<string | null>(null);
  const [selectedIssueId, setSelectedIssueId] = createSignal<string | null>(null);
  const [selectedFilePath, setSelectedFilePathRaw] = createSignal<string | null>(null);
  const [selectedFileCwd, setSelectedFileCwd] = createSignal<string | null>(null);
  const setSelectedFilePath = (path: string | null, cwd?: string | null) => {
    batch(() => {
      setSelectedFilePathRaw(path);
      if (path === null) {
        setSelectedFileCwd(null);
      } else if (cwd !== undefined) {
        setSelectedFileCwd(cwd);
      }
    });
  };
  const [diffScope, setDiffScope] = createSignal<"branch" | "unstaged" | "latest">("branch");
  const [referenceHintsBySurface, setReferenceHintsBySurface] = createSignal<
    ReadonlyMap<SurfaceKind, ActiveReferenceHint>
  >(new Map());

  const setSurfaceReferenceHint = (surface: SurfaceKind, hint: ActiveReferenceHint | null) => {
    setReferenceHintsBySurface((prev) => {
      const existing = prev.get(surface);
      if (hint === null && existing === undefined) return prev;
      const next = new Map(prev);
      if (hint === null) next.delete(surface);
      else next.set(surface, hint);
      return next;
    });
  };
  const getSurfaceReferenceHint = (surface: SurfaceKind): ActiveReferenceHint | null =>
    referenceHintsBySurface().get(surface) ?? null;

  const [pinnedThreadBySurfaceId, setPinnedThreadBySurfaceId] = createSignal<
    ReadonlyMap<string, string>
  >(new Map());
  const pinnedThreadKeys = createMemo<ReadonlySet<string>>(
    () => new Set(pinnedThreadBySurfaceId().values()),
  );
  const registerPinnedThreadSurface = (surfaceId: string, key: string): (() => void) => {
    setPinnedThreadBySurfaceId((prev) => {
      if (prev.get(surfaceId) === key) return prev;
      const next = new Map(prev);
      next.set(surfaceId, key);
      return next;
    });
    return () => {
      setPinnedThreadBySurfaceId((prev) => {
        if (prev.get(surfaceId) !== key) return prev;
        const next = new Map(prev);
        next.delete(surfaceId);
        return next;
      });
    };
  };

  // Overlays & surface-targeted command channels (scoped by targetSurfaceId to prevent cross-renderer bleed)
  const [overlay, setOverlay] = createSignal<OverlayMode>({ kind: "none" });
  const [threadMode, setThreadMode] = createSignal<"normal" | "insert">("insert");
  const [threadCommand, setThreadCommand] = createSignal<{
    readonly seq: number;
    readonly targetSurfaceId: string;
    readonly kind: ThreadCommandKind;
  } | null>(null);
  const [terminalCommand, setTerminalCommand] = createSignal<{
    readonly seq: number;
    readonly targetSurfaceId?: string;
    readonly kind: TerminalCommandKind;
    readonly commandText?: string;
  } | null>(null);
  const [modelPickerCommand, setModelPickerCommand] = createSignal<{
    readonly seq: number;
    readonly kind: ModelPickerCommandKind;
    readonly index?: number;
  } | null>(null);
  const [previewCommand, setPreviewCommand] = createSignal<{
    readonly seq: number;
    readonly targetSurfaceId?: string;
    readonly kind: PreviewCommandKind;
  } | null>(null);

  let commandSeq = 0;
  let draftSeq = 0;
  const emitThreadCommand = (targetSurfaceId: string, kind: ThreadCommandKind) => {
    setThreadCommand({ seq: ++commandSeq, targetSurfaceId, kind });
  };
  const consumeThreadCommand = (seq: number) => {
    setThreadCommand((cur) => (cur?.seq === seq ? null : cur));
  };
  const emitTerminalCommand = (
    kind: TerminalCommandKind,
    options?: { readonly targetSurfaceId?: string; readonly commandText?: string },
  ) => {
    setTerminalCommand({
      seq: ++commandSeq,
      targetSurfaceId: options?.targetSurfaceId,
      kind,
      commandText: options?.commandText,
    });
  };
  const consumeTerminalCommand = (seq: number) => {
    setTerminalCommand((cur) => (cur?.seq === seq ? null : cur));
  };
  const emitModelPickerCommand = (kind: ModelPickerCommandKind, index?: number) => {
    setModelPickerCommand({ seq: ++commandSeq, kind, index });
  };
  const consumeModelPickerCommand = (seq: number) => {
    setModelPickerCommand((cur) => (cur?.seq === seq ? null : cur));
  };
  const emitPreviewCommand = (kind: PreviewCommandKind, targetSurfaceId?: string) => {
    setPreviewCommand({ seq: ++commandSeq, targetSurfaceId, kind });
  };
  const consumePreviewCommand = (seq: number) => {
    setPreviewCommand((cur) => (cur?.seq === seq ? null : cur));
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
        last.draftId === entry.draftId &&
        last.view === entry.view
      ) {
        return sliced;
      }
      const next = [...sliced.slice(-49), entry];
      setHistoryIndex(next.length - 1);
      return next;
    });
  };

  const recordRecentThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    setRecentThreads((prev) => {
      const filtered = prev.filter(
        (t) => !(t.environmentId === environmentId && t.threadId === threadId),
      );
      const next = [{ environmentId, threadId }, ...filtered].slice(0, 30);
      setRecentThreadIndex(0);
      return next;
    });
  };

  const selectThread = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    recordHistory = true,
    recordRecent = true,
    linked?: { readonly viaEnvironmentId: EnvironmentId; readonly label?: string },
  ) => {
    const prev = activeThread();
    const switched =
      prev === null ||
      prev.environmentId !== environmentId ||
      prev.threadId !== threadId ||
      prev.viaEnvironmentId !== linked?.viaEnvironmentId;
    batch(() => {
      closeDetailsPopover();
      setActiveEnvironmentId(linked ? linked.viaEnvironmentId : environmentId);
      setActiveDraft(null);
      setActiveThread({
        environmentId,
        threadId,
        ...(linked
          ? {
              viaEnvironmentId: linked.viaEnvironmentId,
              ...(linked.label ? { linkedLabel: linked.label } : {}),
            }
          : {}),
      });
      setSingleMainView("thread");
      if (switched) {
        clearComposerModelSelection();
        setBaseBranchRaw(null);
        setWorkspaceModeExplicit(false);
      }
      if (recordHistory && !linked) {
        pushHistory({ kind: "thread", environmentId, threadId });
      }
      if (recordRecent && !linked) {
        recordRecentThread(environmentId, threadId);
      }
    });
  };

  const stepRecentThread = (delta: 1 | -1) => {
    const list = recentThreads();
    if (list.length <= 1) return;
    const cur = recentThreadIndex();
    const nextIdx = Math.max(0, Math.min(list.length - 1, (cur < 0 ? 0 : cur) + delta));
    if (nextIdx === cur) return;
    const target = list[nextIdx];
    if (!target) return;
    setRecentThreadIndex(nextIdx);
    selectThread(target.environmentId, target.threadId, true, false);
  };

  const activateDraft = (draft: LocalDraftThread) => {
    batch(() => {
      closeDetailsPopover();
      setActiveEnvironmentId(draft.environmentId);
      setActiveThread(null);
      setActiveDraft(draft);
      setWorkspaceModeRaw(draft.workspaceMode);
      setBaseBranchRaw(draft.baseBranch);
      clearComposerModelSelection();
      setThreadFindQuery(null);
      setSingleMainView("thread");
      setFocusedRegion("main");
      setThreadMode("insert");
    });
  };

  const startNewDraft = (
    environmentId: EnvironmentId,
    projectId: ProjectId | null,
    options?: DraftThreadOptions,
  ) => {
    const draftId = `draft-${Date.now()}-${++draftSeq}`;
    const mode = options?.workspaceMode ?? workspaceMode();
    const branch = options?.baseBranch !== undefined ? options.baseBranch : baseBranch();
    const draft: LocalDraftThread = {
      draftId,
      environmentId,
      projectId,
      workspaceMode: mode,
      baseBranch: branch,
      prompt: "",
      worktreePath: options?.worktreePath ?? null,
    };
    batch(() => {
      setWorkspaceModeExplicit(false);
      activateDraft(draft);
      pushHistory({ kind: "draft", environmentId, draftId, draft });
    });
  };

  const restoreNavigationEntry = (target: NavigationEntry) => {
    if (target.kind === "thread" && target.environmentId && target.threadId) {
      selectThread(target.environmentId, target.threadId, false);
    } else if (target.kind === "draft" && target.draft) {
      activateDraft(target.draft);
    } else if (target.kind === "view" && target.view) {
      setSingleMainView(target.view);
    }
  };

  const goBack = () => {
    const idx = historyIndex();
    const list = history();
    if (idx <= 0) return;
    const target = list[idx - 1];
    if (!target) return;
    batch(() => {
      setHistoryIndex(idx - 1);
      restoreNavigationEntry(target);
    });
  };

  const goForward = () => {
    const idx = historyIndex();
    const list = history();
    if (idx >= list.length - 1) return;
    const target = list[idx + 1];
    if (!target) return;
    batch(() => {
      setHistoryIndex(idx + 1);
      restoreNavigationEntry(target);
    });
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
    rawUserKeybindings,
    compiledKeybindings,
    keybindingDiagnostics,
    keybindingFileError,
    upsertKeybindingOverride,
    unbindKeybinding,
    resetCommandKeybindings,
    resetAllKeybindings,
    activeEnvironmentId,
    setActiveEnvironmentId,
    activeThread,
    setActiveThread,
    activeDraft,
    setActiveDraft,
    sidebarVisible,
    setSidebarVisible,
    singlePaneTerminalWidth,
    setSinglePaneTerminalWidth,
    singleRightSurface,
    setSingleRightSurface,
    rightPanelMaximized,
    setRightPanelMaximized,
    singleMainView,
    setSingleMainView,
    focusedRegion,
    setFocusedRegion,
    focusedSurfaceId,
    setFocusedSurfaceId,
    detailsPanel,
    setDetailsPanel,
    closeDetailsPopover,
    sidebarSearch,
    setSidebarSearch,
    selectedProjectRef,
    setSelectedProjectRef,
    selectedProjectId,
    setSelectedProjectId,
    selectedEnvFilter,
    setSelectedEnvFilter,
    cycleEnvironmentFilter,
    pendingLaunchCwd,
    requestLaunchCwdFilter,
    clearPendingLaunchCwd,
    archivingThreadKeys,
    markThreadArchiving,
    clearThreadArchiving,
    collapsedGroups,
    setCollapsedGroups,
    collapsedProjects,
    setCollapsedProjects,
    settledVisibleCount,
    setSettledVisibleCount,
    pinnedThreadIds,
    setPinnedThreadIds,
    sidebarJumpTargets,
    setSidebarJumpTargets,
    clearSidebarJumpTargets,
    history,
    historyIndex,
    goBack,
    goForward,
    recentThreads,
    stepRecentThread,
    selectThread,
    startNewDraft,
    retargetActiveDraft,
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
    backgroundWorkStopRequests,
    getBackgroundWorkStopRequest,
    setBackgroundWorkStopRequest,
    workspaceMode,
    setWorkspaceMode,
    workspaceModeExplicit,
    baseBranch,
    setBaseBranch,
    getComposerAttachments,
    setComposerAttachmentsForKey,
    getReplyQuote,
    setReplyQuoteForKey,
    clearComposerContext,
    composerAttachments,
    setComposerAttachments,
    replyQuote,
    setReplyQuote,
    threadFindQuery,
    setThreadFindQuery,
    settingsSection,
    setSettingsSection,
    usageTab,
    setUsageTab,
    usageWindow,
    setUsageWindow,
    selectedPrUrl,
    setSelectedPrUrl,
    selectedIssueId,
    setSelectedIssueId,
    selectedFilePath,
    selectedFileCwd,
    setSelectedFilePath,
    diffScope,
    setDiffScope,
    setSurfaceReferenceHint,
    getSurfaceReferenceHint,
    pinnedThreadKeys,
    registerPinnedThreadSurface,
    overlay,
    setOverlay,
    threadMode,
    setThreadMode,
    threadCommand,
    emitThreadCommand,
    consumeThreadCommand,
    terminalCommand,
    emitTerminalCommand,
    consumeTerminalCommand,
    modelPickerCommand,
    emitModelPickerCommand,
    consumeModelPickerCommand,
    previewCommand,
    emitPreviewCommand,
    consumePreviewCommand,
    toasts,
    pushToast,
    dispose,
  };
}

export type AppState = ReturnType<typeof createAppState>;
