import type { ColorInput, ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  ClientServerSettingsPatch,
  McpServerConfig,
  ProjectScript,
  RuntimeMode,
  WorktreeSubmodules,
} from "@t3tools/contracts";

type ServerPatch = (typeof ClientServerSettingsPatch)["Type"];
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { AsyncResult } from "effect/reactivity";
import { For, Match, Show, Switch, createEffect, createMemo, createSignal } from "solid-js";
import {
  getT3PaneConfigDir,
  getT3PaneStateDir,
  getTuiKeybindingsPath,
  getTuiSettingsPath,
  getUserPreferencesPath,
} from "../../runtime/paths.ts";
import { ensureKeybindingsStarterFile } from "../../runtime/tuiKeybindings.ts";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  ALL_STATIC_TUI_COMMANDS,
  getCommandMetadata,
  type TuiKeybindingCommand,
} from "../../state/keybindingCommands.ts";
import {
  DEFAULT_LEADER_KEY,
  MAX_SEQUENCE_LENGTH,
  formatKeyEventChord,
  formatLeaderDisplay,
  getEffectiveKeybindingRows,
  normalizeRecordedSequence,
  parseTuiChord,
  parseTuiKeySequence,
  validateLeaderKeyChord,
} from "../../state/keybindings.ts";
import {
  clampSelectionIndex,
  deriveProviderStatusPresentation,
  formatPullRequestMergeMethod,
  nextPullRequestMergeMethod,
  resolveServerSettings,
  sliceVisibleArchivedThreads,
} from "../../state/secondarySurfaces.ts";
import { formatRelativeTime, toneColor, truncateText, useSurfaceKeyContext, useT3Ui } from "../context.tsx";
import { listAvailableThemes, resolveTuiTheme } from "../theme/palette.ts";
import type { TuiIcons } from "../theme/icons.ts";
import { KeyHintsBar, QuietAction, RailBlock, SurfaceHeader, TextInput, ToastStack } from "../components/Primitives.tsx";
import { formatDisplayPath, truncatePathKeepLeaf } from "../overlays/telescopePreview.ts";
import {
  computeKeybindingRowLayout,
  computeSettingRowLayout,
  computeSettingsLayout,
  computeThemeSwatchLabelWidth,
  formatFixedWidthLabel,
  formatKeySequenceLabel,
  truncateToDisplayWidth,
} from "../paneLayout.ts";
import { usePaneWidth } from "../paneWidth.tsx";

interface SettingsSectionDef {
  readonly id: string;
  readonly label: string;
  readonly group: string;
  readonly icon: keyof TuiIcons;
}

const SECTIONS: ReadonlyArray<SettingsSectionDef> = [
  { id: "general", label: "General", group: "App", icon: "settings" },
  { id: "appearance", label: "Appearance & Themes", group: "App", icon: "palette" },
  { id: "chat", label: "Chat & Composer", group: "App", icon: "comment" },
  { id: "threads", label: "Threads & Sidebar", group: "App", icon: "group" },
  { id: "archived", label: "Archived Threads", group: "App", icon: "stash" },
  { id: "diffs", label: "Diffs & Git", group: "App", icon: "diff" },
  { id: "worktrees", label: "Worktrees", group: "Workspace", icon: "worktree" },
  { id: "projects", label: "Projects & Scripts", group: "Workspace", icon: "projects" },
  { id: "providers", label: "Providers & Models", group: "Workspace", icon: "model" },
  { id: "tools", label: "Tools & MCP", group: "Workspace", icon: "toolMcp" },
  { id: "keybindings", label: "Keybindings", group: "Workspace", icon: "terminal" },
  { id: "connections", label: "Connections & Access", group: "System", icon: "link" },
  { id: "source-control", label: "Source Control", group: "System", icon: "branch" },
  { id: "diagnostics", label: "Diagnostics", group: "System", icon: "workflow" },
  { id: "about", label: "About t3pane", group: "System", icon: "info" },
];

const RUNTIME_MODES: ReadonlyArray<RuntimeMode> = [
  "full-access",
  "auto",
  "auto-accept-edits",
  "approval-required",
];

const AUTO_SETTLE_DAYS: ReadonlyArray<number | null> = [null, 3, 7, 14, 30];
const SUBMODULE_MODES: ReadonlyArray<WorktreeSubmodules | null> = [
  null,
  "recursive",
  "top-level",
  "none",
];

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function SettingsSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
}) {
  const ui = useT3Ui();
  const paneWidth = usePaneWidth();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  let contentScrollRef: ScrollBoxRenderable | undefined;
  const [paneFocus, setPaneFocus] = createSignal<"nav" | "content">("nav");
  const [contentIdx, setContentIdx] = createSignal(0);
  const [search, setSearch] = createSignal("");
  const [searchFocused, setSearchFocused] = createSignal(false);

  // Inline Add MCP Server modal
  const [mcpFormOpen, setMcpFormOpen] = createSignal(false);
  const [mcpField, setMcpField] = createSignal<"name" | "target">("name");
  const [mcpName, setMcpName] = createSignal("");
  const [mcpTarget, setMcpTarget] = createSignal("");

  // Inline Add Project Script modal
  const [scriptFormOpen, setScriptFormOpen] = createSignal(false);
  const [scriptField, setScriptField] = createSignal<"name" | "cmd">("name");
  const [scriptName, setScriptName] = createSignal("");
  const [scriptCmd, setScriptCmd] = createSignal("");

  // Keybinding editor state (Leader Key row at idx 0, active/all toggle, filter, 1-chord & sequence capture)
  type KeybindingListRow =
    | { readonly kind: "leader" }
    | {
        readonly kind: "rule";
        readonly command: TuiKeybindingCommand | null;
        readonly label: string;
        readonly key: string | null;
        readonly when?: string;
        readonly origin: "default" | "custom" | "unbound";
        readonly hasDefaultBinding?: boolean;
      };

  const [kbFilter, setKbFilter] = createSignal("");
  const [kbFilterFocused, setKbFilterFocused] = createSignal(false);
  const [kbShowAllCommands, setKbShowAllCommands] = createSignal(false);
  type KeybindingCaptureState =
    | { readonly mode: "none" }
    | { readonly mode: "leader" }
    | {
        readonly mode: "chord";
        readonly row: Extract<KeybindingListRow, { kind: "rule" }>;
      }
    | {
        readonly mode: "sequence";
        readonly row: Extract<KeybindingListRow, { kind: "rule" }>;
        readonly chords: ReadonlyArray<string>;
      };

  const [captureState, setCaptureState] = createSignal<KeybindingCaptureState>({ mode: "none" });

  const formatCapturePrompt = (cap: KeybindingCaptureState): string => {
    if (cap.mode === "leader") {
      return "Recording Leader Key… Press a key or chord like Ctrl+X (Esc cancels)";
    }
    if (cap.mode === "chord") {
      return `Recording chord for "${cap.row.label}"… Press chord (Esc cancels)`;
    }
    if (cap.mode === "sequence") {
      return `Recording sequence for "${cap.row.label}": ${cap.chords.join(" ") || "…"} (Enter saves · Backspace pops · Esc cancels)`;
    }
    return "";
  };

  const openKeybindingsInEditor = () => {
    const kbPath = ensureKeybindingsStarterFile(getTuiKeybindingsPath());
    void ui.openFileInEditor(kbPath);
  };

  const confirmResetAllKeybindings = () => {
    void ui.surfaceManager.openOverlay({
      kind: "confirm",
      title: "Reset All Keybindings",
      message: `Clear all overrides in ${getTuiKeybindingsPath()} back to defaults?`,
      confirmLabel: "Reset All",
      onConfirm: () => {
        ui.appState.resetAllKeybindings();
        ui.appState.pushToast("Reset all keybindings to defaults", "success");
      },
    });
  };

  const moveContentSelection = (delta: number, count: number) => {
    if (count <= 0) return;
    const next = Math.max(0, Math.min(count - 1, contentIdx() + delta));
    setContentIdx(next);
    contentScrollRef?.scrollTo(Math.max(0, next - 4));
  };

  const keybindingRows = createMemo<ReadonlyArray<KeybindingListRow>>(() => {
    const effective = getEffectiveKeybindingRows(ui.appState.compiledKeybindings());
    const boundCommands = new Set<string>();
    const ruleRows: Array<Extract<KeybindingListRow, { kind: "rule" }>> = [];

    for (const r of effective) {
      if (r.command === null) {
        ruleRows.push({
          kind: "rule",
          command: null,
          label: "Unbound key",
          key: r.key,
          when: r.when,
          origin: "unbound",
          hasDefaultBinding: false,
        });
        continue;
      }
      if (r.origin !== "unbound") boundCommands.add(r.command);
      if (!kbShowAllCommands() && r.origin === "unbound") continue;
      ruleRows.push({
        kind: "rule",
        command: r.command,
        label: getCommandMetadata(r.command).label,
        key: r.key,
        when: r.when,
        origin: r.origin,
        hasDefaultBinding: r.hasDefaultBinding,
      });
    }

    if (kbShowAllCommands()) {
      for (const cmd of ALL_STATIC_TUI_COMMANDS) {
        if (!boundCommands.has(cmd)) {
          ruleRows.push({
            kind: "rule",
            command: cmd,
            label: getCommandMetadata(cmd).label,
            key: null,
            origin: "unbound",
            hasDefaultBinding: false,
          });
        }
      }
    }

    const q = kbFilter().trim().toLowerCase();
    const filtered = q
      ? ruleRows.filter(
          (r) =>
            (r.command?.toLowerCase().includes(q) ?? false) ||
            r.label.toLowerCase().includes(q) ||
            (r.key?.toLowerCase().includes(q) ?? false) ||
            (r.when?.toLowerCase().includes(q) ?? false),
        )
      : ruleRows;

    return [{ kind: "leader" }, ...filtered];
  });

  const inForm = () =>
    searchFocused() ||
    kbFilterFocused() ||
    mcpFormOpen() ||
    scriptFormOpen() ||
    captureState().mode !== "none";

  useSurfaceKeyContext("settings", () => ({
    active: isFocused(),
    settingsFocus: isFocused(),
    editableFocus: isFocused() && inForm(),
    recordingKeybinding: isFocused() && captureState().mode !== "none",
  }));

  const envId = () => ui.primaryEnvId();
  const section = () => ui.appState.settingsSection();
  const prefs = () => ui.appState.preferences();
  const serverSettings = () => ui.activeServerConfig()?.settings ?? null;
  const resolvedServerSettings = createMemo(() =>
    resolveServerSettings(serverSettings()),
  );

  createEffect(() => {
    void section();
    setContentIdx(0);
  });

  const patchServerSettings = async (patch: ServerPatch, toastMsg?: string) => {
    const e = envId();
    if (!e) {
      ui.appState.pushToast("No connected T3 Code server", "warning");
      return;
    }
    const res = await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.server.updateSettings, {
      environmentId: e,
      input: patch,
    });
    if (res._tag === "Success") {
      if (toastMsg) ui.appState.pushToast(toastMsg, "success");
    } else {
      ui.appState.pushToast("Server rejected settings update", "error");
    }
  };

  const filteredSections = createMemo(() => {
    const q = search().trim().toLowerCase();
    if (!q) return SECTIONS;
    return SECTIONS.filter(
      (s) => s.label.toLowerCase().includes(q) || s.group.toLowerCase().includes(q),
    );
  });

  const customEnvThemes = createMemo<ReadonlyArray<ThemeDefinition>>(() =>
    (ui.activeServerConfig()?.environmentThemes ?? [])
      .filter((et) => et.colors !== undefined)
      .map((et) => ({
        id: et.id,
        label: et.name,
        appearance: et.appearance,
        colors: et.colors as ThemeDefinition["colors"],
        variants: et.variants as ThemeDefinition["variants"],
      })),
  );

  const themes = createMemo(() => listAvailableThemes(customEnvThemes()));

  const mcpEntries = createMemo(() =>
    Object.entries(serverSettings()?.mcpServers ?? {}),
  );

  // Archived threads query (only active when Archived section is open)
  const archivedRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (section() !== "archived") return null;
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.orchestration.archivedShellSnapshot({
        environmentId: e,
        input: {},
      });
    },
    AsyncResult.initial(),
  );

  const archivedThreads = createMemo(() => {
    const r = archivedRes();
    return r._tag === "Success" ? r.value.threads : [];
  });

  const visibleArchivedThreads = createMemo(() =>
    sliceVisibleArchivedThreads(archivedThreads()),
  );

  createEffect(() => {
    if (section() === "archived") {
      const clamped = clampSelectionIndex(contentIdx(), visibleArchivedThreads().length);
      if (clamped !== contentIdx()) setContentIdx(clamped);
    }
  });

  // Resource telemetry (only active when Diagnostics section is open)
  const telemetryRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (section() !== "diagnostics") return null;
      const e = envId();
      if (!e) return null;
      return ui.runtime.atoms.server.resourceTelemetry({
        environmentId: e,
        input: {},
      });
    },
    AsyncResult.initial(),
  );

  const telemetry = createMemo(() => {
    const r = telemetryRes();
    return r._tag === "Success" ? r.value : null;
  });

  // Interactive actions list per section so keyboard j/k + Enter works cleanly in EVERY section
  const activeSectionItemCount = (): number => {
    switch (section()) {
      case "general":
        return 5;
      case "appearance":
        return themes().length + 5; // 0 dark/light, 1 nerdFont, 2 transparentBg, 3 compactChrome, 4 ansiColors, 5..N themes
      case "chat":
        return 6;
      case "threads":
        return 9;
      case "archived":
        return visibleArchivedThreads().length;
      case "diffs":
        return 5;
      case "worktrees":
        return 3;
      case "projects":
        return ui.allProjects().length;
      case "providers":
        return ui.activeServerConfig()?.providers.length ?? 0;
      case "tools":
        return mcpEntries().length + 1; // index 0 = mcpGatewayEnabled
      case "keybindings":
        return keybindingRows().length;
      default:
        return 0;
    }
  };

  const submitAddMcp = async () => {
    const name = mcpName().trim().toLowerCase();
    const target = mcpTarget().trim();
    setMcpFormOpen(false);
    setMcpName("");
    setMcpTarget("");
    if (!name || !target) return;

    const isHttp = /^https?:\/\//i.test(target);
    let config: McpServerConfig;
    if (isHttp) {
      config = {
        enabled: true,
        transport: { type: "http", url: target, headers: [] },
      };
    } else {
      const parts = target.split(/\s+/).filter(Boolean);
      config = {
        enabled: true,
        transport: {
          type: "stdio",
          command: parts[0]!,
          args: parts.slice(1),
          env: [],
        },
      };
    }
    await patchServerSettings(
      { mcpServers: { [name]: config } as ServerPatch["mcpServers"] },
      `Saved MCP server "${name}"`,
    );
  };

  const submitAddScript = async () => {
    const proj = ui.allProjects()[contentIdx()];
    const name = scriptName().trim();
    const cmd = scriptCmd().trim();
    setScriptFormOpen(false);
    setScriptName("");
    setScriptCmd("");
    if (!proj || !name || !cmd) return;

    const nextScript: ProjectScript = {
      id: `script-${Date.now().toString(36)}`,
      name,
      command: cmd,
      icon: "play",
      runOnWorktreeCreate: false,
    };
    const res = await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.projects.update, {
      environmentId: proj.environmentId,
      input: {
        projectId: proj.project.id,
        scripts: [...proj.project.scripts, nextScript],
      },
    });
    if (res._tag === "Success") {
      ui.appState.pushToast(`Added script "${name}" to ${proj.project.title}`, "success");
    } else {
      ui.appState.pushToast("Could not add project script", "error");
    }
  };

  const toggleGeneralItem = (idx: number) => {
    const s = serverSettings();
    const resolved = resolvedServerSettings();
    if (idx === 0) {
      const cur = s?.defaultRuntimeMode ?? prefs().defaultRuntimeMode;
      const next = RUNTIME_MODES[(RUNTIME_MODES.indexOf(cur) + 1) % RUNTIME_MODES.length]!;
      ui.appState.updatePreferences({ defaultRuntimeMode: next });
      ui.appState.setRuntimeMode(next);
      void patchServerSettings({ defaultRuntimeMode: next }, `Default permission mode: ${next}`);
    } else if (idx === 1) {
      const next = !resolved.defaultAutoPull;
      void patchServerSettings({ defaultAutoPull: next }, `Auto-pull: ${next ? "ON" : "OFF"}`);
    } else if (idx === 2) {
      const next = !resolved.workflowsEnabled;
      void patchServerSettings({ workflowsEnabled: next }, `Workflows: ${next ? "ON" : "OFF"}`);
    } else if (idx === 3) {
      const next = !resolved.guestSharingEnabled;
      void patchServerSettings({ guestSharingEnabled: next }, `Guest sharing: ${next ? "ON" : "OFF"}`);
    } else if (idx === 4) {
      const next = !resolved.promptSuggestionsEnabled;
      void patchServerSettings(
        { promptSuggestionsEnabled: next },
        `Prompt suggestions: ${next ? "ON" : "OFF"}`,
      );
    }
  };

  const toggleChatItem = (idx: number) => {
    const resolved = resolvedServerSettings();
    if (idx === 0) ui.appState.updatePreferences({ showThinking: !prefs().showThinking });
    else if (idx === 1) ui.appState.updatePreferences({ showToolCalls: !prefs().showToolCalls });
    else if (idx === 2) ui.appState.updatePreferences({ sendOnEnter: !prefs().sendOnEnter });
    else if (idx === 3) {
      ui.appState.updatePreferences({
        followUpBehavior: prefs().followUpBehavior === "queue" ? "steer" : "queue",
      });
    } else if (idx === 4) {
      const next = !resolved.promptSuggestionsEnabled;
      void patchServerSettings({ promptSuggestionsEnabled: next }, `Prompt suggestions: ${next ? "ON" : "OFF"}`);
    } else if (idx === 5) {
      const next = !resolved.backgroundCompactionEnabled;
      void patchServerSettings({ backgroundCompactionEnabled: next }, `Background compaction: ${next ? "ON" : "OFF"}`);
    }
  };

  const toggleThreadsItem = (idx: number) => {
    const s = serverSettings();
    const resolved = resolvedServerSettings();
    if (idx === 0) ui.appState.updatePreferences({ boringSidebar: !prefs().boringSidebar });
    else if (idx === 1) ui.appState.updatePreferences({ workingExpanded: !prefs().workingExpanded });
    else if (idx === 2) ui.appState.updatePreferences({ snoozedExpanded: !prefs().snoozedExpanded });
    else if (idx === 3) ui.appState.updatePreferences({ settledExpanded: !prefs().settledExpanded });
    else if (idx === 4) {
      const next = !resolved.threadGroupsEnabled;
      void patchServerSettings({ threadGroupsEnabled: next }, `Thread groups: ${next ? "ON" : "OFF"}`);
    } else if (idx === 5) {
      const cur = s?.sidebarAutoSettleAfterDays ?? null;
      const i = AUTO_SETTLE_DAYS.indexOf(cur);
      const next = AUTO_SETTLE_DAYS[(i + 1) % AUTO_SETTLE_DAYS.length] ?? null;
      void patchServerSettings(
        { sidebarAutoSettleAfterDays: next },
        `Auto-settle after: ${next === null ? "Off" : `${next}d`}`,
      );
    } else if (idx === 6) {
      const next = !resolved.sidebarAutoSettleKeepPullRequests;
      void patchServerSettings(
        { sidebarAutoSettleKeepPullRequests: next },
        `Keep open-PR threads unsettled: ${next ? "ON" : "OFF"}`,
      );
    } else if (idx === 7) {
      const next = !resolved.sidebarAutoSettleOnMerge;
      void patchServerSettings(
        { sidebarAutoSettleOnMerge: next },
        `Auto-settle on PR merge: ${next ? "ON" : "OFF"}`,
      );
    } else if (idx === 8) {
      const next = !resolved.autoResumeLimitedThreads;
      void patchServerSettings(
        { autoResumeLimitedThreads: next },
        `Auto-resume rate-limited threads: ${next ? "ON" : "OFF"}`,
      );
    }
  };

  const toggleDiffsItem = (idx: number) => {
    const resolved = resolvedServerSettings();
    if (idx === 0) {
      ui.appState.updatePreferences({
        diffLayout: prefs().diffLayout === "unified" ? "split" : "unified",
      });
    } else if (idx === 1) {
      ui.appState.updatePreferences({ diffIgnoreWhitespace: !prefs().diffIgnoreWhitespace });
    } else if (idx === 2) {
      const next = nextPullRequestMergeMethod(resolved.pullRequestMergeMethod);
      void patchServerSettings(
        { pullRequestMergeMethod: next },
        `Default PR merge: ${formatPullRequestMergeMethod(next)}`,
      );
    } else if (idx === 3) {
      const next = !resolved.reviewGuidesEnabled;
      void patchServerSettings({ reviewGuidesEnabled: next }, `AI Review Guides: ${next ? "ON" : "OFF"}`);
    } else if (idx === 4) {
      const next = !resolved.removeAgentCreditsOnMerge;
      void patchServerSettings(
        { removeAgentCreditsOnMerge: next },
        `Remove agent credits on merge: ${next ? "ON" : "OFF"}`,
      );
    }
  };

  const toggleWorktreesItem = (idx: number) => {
    const s = serverSettings();
    const resolved = resolvedServerSettings();
    if (idx === 0) {
      const current = s?.defaultThreadEnvMode ?? prefs().defaultWorkspaceMode;
      const next = current === "local" ? "worktree" : "local";
      ui.appState.updatePreferences({ defaultWorkspaceMode: next });
      void patchServerSettings({ defaultThreadEnvMode: next }, `Default thread env: ${next}`);
    } else if (idx === 1) {
      const next = !resolved.newWorktreesStartFromOrigin;
      void patchServerSettings(
        { newWorktreesStartFromOrigin: next },
        `Start new worktrees from origin: ${next ? "ON" : "OFF"}`,
      );
    } else if (idx === 2) {
      const cur = resolved.worktreeSubmodules;
      const i = SUBMODULE_MODES.indexOf(cur);
      const next = SUBMODULE_MODES[(i + 1) % SUBMODULE_MODES.length] ?? null;
      void patchServerSettings(
        { worktreeSubmodules: next },
        `Worktree submodules: ${next ?? "default"}`,
      );
    }
  };

  const activateContentItem = () => {
    const idx = contentIdx();
    switch (section()) {
      case "general":
        toggleGeneralItem(idx);
        return;
      case "appearance":
        if (idx === 0) {
          const next = prefs().appearance === "dark" ? "light" : "dark";
          ui.appState.updatePreferences({ appearance: next });
          ui.appState.pushToast(`Appearance: ${next}`, "info");
        } else if (idx === 1) {
          void ui.dispatchCommand("nerdFonts.toggle");
        } else if (idx === 2) {
          void ui.dispatchCommand("transparentBg.toggle");
        } else if (idx === 3) {
          void ui.dispatchCommand("compactChrome.cycle");
        } else if (idx === 4) {
          void ui.dispatchCommand("ansiColors.toggle");
        } else {
          const chosen = themes()[idx - 5];
          if (chosen) {
            ui.appState.updatePreferences({ themeId: chosen.id });
            ui.appState.pushToast(`Theme: ${chosen.label}`, "success");
          }
        }
        return;
      case "chat":
        toggleChatItem(idx);
        return;
      case "threads":
        toggleThreadsItem(idx);
        return;
      case "diffs":
        toggleDiffsItem(idx);
        return;
      case "worktrees":
        toggleWorktreesItem(idx);
        return;
      case "tools":
        if (idx === 0) {
          const next = !resolvedServerSettings().mcpGatewayEnabled;
          void patchServerSettings({ mcpGatewayEnabled: next }, `MCP Gateway: ${next ? "ON" : "OFF"}`);
        } else {
          const entry = mcpEntries()[idx - 1];
          if (entry) {
            const [name, cfg] = entry;
            void patchServerSettings(
              {
                mcpServers: {
                  [name]: { ...cfg, enabled: !cfg.enabled },
                } as ServerPatch["mcpServers"],
              },
              `${cfg.enabled ? "Disabled" : "Enabled"} MCP "${name}"`,
            );
          }
        }
        return;
      case "keybindings": {
        const row = keybindingRows()[idx];
        if (!row) return;
        if (row.kind === "leader") {
          setCaptureState({ mode: "leader" });
          ui.appState.pushToast(
            "Press new Leader Key chord (e.g. Space, ,, Ctrl+X — Esc cancels)…",
            "info",
          );
          return;
        }
        if (row.command === null) {
          ui.appState.pushToast("Press u to remove this unbind rule", "info");
          return;
        }
        setCaptureState({ mode: "chord", row });
        ui.appState.pushToast(`Press new chord for "${row.label}" (Esc cancels)…`, "info");
        return;
      }
      default:
        return;
    }
  };

  const commitKeybindingRow = (
    row: Extract<KeybindingListRow, { kind: "rule" }>,
    newKey: string,
  ) => {
    if (!row.command) return;
    const validated = parseTuiKeySequence(newKey, ui.appState.tuiSettings().leaderKey);
    if (!validated.ok) {
      ui.appState.pushToast(`Invalid key sequence "${newKey}": ${validated.error}`, "warning");
      return;
    }
    const res = ui.appState.upsertKeybindingOverride(
      { key: newKey, command: row.command, when: row.when },
      row.key
        ? { key: row.key, when: row.when, isDefault: Boolean(row.hasDefaultBinding) }
        : undefined,
    );
    if (res.ok) {
      ui.appState.pushToast(`Bound "${row.label}" to ${newKey}`, "success");
    }
  };

  useKeyboard((key) => {
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    // Capturing Leader Key, single Chord, or multi-chord Key Sequence (runs while recordingKeybinding=true)
    const cap = captureState();
    if (cap.mode !== "none") {
      key.preventDefault();
      const noMods = !key.ctrl && !key.option && !key.meta && !key.shift && !key.super;
      if (cap.mode === "leader") {
        if (noMods && key.name === "escape") {
          setCaptureState({ mode: "none" });
          return;
        }
        const chord = formatKeyEventChord(key);
        const valid = validateLeaderKeyChord(chord);
        setCaptureState({ mode: "none" });
        if (!valid) {
          ui.appState.pushToast(`"${chord}" cannot be used as Leader Key`, "warning");
          return;
        }
        ui.appState.updateTuiSettings({ leaderKey: valid });
        ui.appState.pushToast(`Leader Key set to ${valid}`, "success");
        return;
      }

      if (cap.mode === "chord") {
        if (noMods && key.name === "escape") {
          setCaptureState({ mode: "none" });
          return;
        }
        const chord = formatKeyEventChord(key);
        setCaptureState({ mode: "none" });
        if (!parseTuiChord(chord)) {
          ui.appState.pushToast(`Unsupported key chord "${chord}"`, "warning");
          return;
        }
        commitKeybindingRow(cap.row, chord);
        return;
      }

      if (cap.mode === "sequence") {
        if (noMods && key.name === "escape") {
          setCaptureState({ mode: "none" });
          return;
        }
        if (noMods && key.name === "backspace") {
          setCaptureState({ ...cap, chords: cap.chords.slice(0, -1) });
          return;
        }
        if (noMods && key.name === "return" && cap.chords.length > 0) {
          const normalized = normalizeRecordedSequence(
            cap.chords,
            ui.appState.tuiSettings().leaderKey,
          );
          setCaptureState({ mode: "none" });
          commitKeybindingRow(cap.row, normalized);
          return;
        }
        if (cap.chords.length < MAX_SEQUENCE_LENGTH) {
          const chord = formatKeyEventChord(key);
          if (!parseTuiChord(chord)) {
            ui.appState.pushToast(`Unsupported key chord "${chord}"`, "warning");
            return;
          }
          setCaptureState({ ...cap, chords: [...cap.chords, chord] });
        }
        return;
      }
    }

    if (key.defaultPrevented || ui.pendingChords().length > 0) return;

    if (kbFilterFocused()) {
      if (key.name === "escape") {
        key.preventDefault();
        if (kbFilter().length > 0) setKbFilter("");
        setKbFilterFocused(false);
        setContentIdx(0);
      } else if (key.name === "return") {
        key.preventDefault();
        setKbFilterFocused(false);
        setContentIdx(0);
      }
      return;
    }

    if (mcpFormOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setMcpFormOpen(false);
      } else if (key.name === "tab") {
        key.preventDefault();
        setMcpField((f) => (f === "name" ? "target" : "name"));
      } else if (key.name === "return" && mcpField() === "target") {
        key.preventDefault();
        void submitAddMcp();
      }
      return;
    }

    if (scriptFormOpen()) {
      if (key.name === "escape") {
        key.preventDefault();
        setScriptFormOpen(false);
      } else if (key.name === "tab") {
        key.preventDefault();
        setScriptField((f) => (f === "name" ? "cmd" : "name"));
      } else if (key.name === "return" && scriptField() === "cmd") {
        key.preventDefault();
        void submitAddScript();
      }
      return;
    }

    if (searchFocused()) {
      if (key.name === "escape" || key.name === "return") {
        key.preventDefault();
        setSearchFocused(false);
      }
      return;
    }

    const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
    if (!noModifiers) return;

    if (key.name === "tab") {
      key.preventDefault();
      setPaneFocus((p) => (p === "nav" ? "content" : "nav"));
      return;
    }

    if (key.name === "/") {
      key.preventDefault();
      if (paneFocus() === "content" && section() === "keybindings") {
        setKbFilterFocused(true);
      } else {
        setSearchFocused(true);
      }
      return;
    }

    // Left Nav focus
    if (paneFocus() === "nav") {
      const list = filteredSections();
      const curIdx = Math.max(
        0,
        list.findIndex((s) => s.id === section()),
      );
      if (key.name === "down" || key.name === "j") {
        key.preventDefault();
        if (list.length > 0) {
          ui.appState.setSettingsSection(list[Math.min(list.length - 1, curIdx + 1)]!.id);
        }
      } else if (key.name === "up" || key.name === "k") {
        key.preventDefault();
        if (list.length > 0) {
          ui.appState.setSettingsSection(list[Math.max(0, curIdx - 1)]!.id);
        }
      } else if (key.name === "return" || key.name === "right" || key.name === "l") {
        key.preventDefault();
        setPaneFocus("content");
      }
      return;
    }

    // Right Content focus
    const count = activeSectionItemCount();
    if (key.name === "escape") {
      key.preventDefault();
      if (section() === "keybindings" && kbFilter().length > 0) {
        setKbFilter("");
        setContentIdx(0);
        contentScrollRef?.scrollTo(0);
      } else {
        setPaneFocus("nav");
      }
      return;
    }
    if (key.name === "left" || key.name === "h") {
      key.preventDefault();
      setPaneFocus("nav");
      return;
    }
    if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      moveContentSelection(1, count);
      return;
    }
    if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      moveContentSelection(-1, count);
      return;
    }
    if (key.name === "pagedown") {
      key.preventDefault();
      moveContentSelection(10, count);
      return;
    }
    if (key.name === "pageup") {
      key.preventDefault();
      moveContentSelection(-10, count);
      return;
    }
    if (key.name === "return" || key.name === "space") {
      key.preventDefault();
      activateContentItem();
      return;
    }

    // Section-specific hotkeys
    if (section() === "archived") {
      const list = visibleArchivedThreads();
      const target = list[clampSelectionIndex(contentIdx(), list.length)];
      const e = envId();
      if (target && e && key.name === "u") {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.unarchive, {
          environmentId: e,
          input: { threadId: target.id },
        });
        ui.appState.pushToast(`Unarchived "${target.title}"`, "success");
      } else if (target && e && key.name === "d") {
        ui.appState.setOverlay({
          kind: "confirm",
          title: "Delete Archived Thread",
          message: `Permanently delete "${target.title}"?`,
          confirmLabel: "Delete",
          onConfirm: () => {
            void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.delete, {
              environmentId: e,
              input: { threadId: target.id },
            });
            ui.appState.pushToast(`Deleted "${target.title}"`, "info");
          },
        });
      }
    } else if (section() === "tools") {
      if (key.name === "a") {
        setMcpField("name");
        setMcpFormOpen(true);
      } else if (key.name === "d" && contentIdx() > 0) {
        const entry = mcpEntries()[contentIdx() - 1];
        if (entry) {
          const [name] = entry;
          ui.appState.setOverlay({
            kind: "confirm",
            title: "Remove MCP Server",
            message: `Remove MCP server "${name}" from this T3 Code environment?`,
            confirmLabel: "Remove",
            onConfirm: () => {
              void patchServerSettings(
                { mcpServers: { [name]: null } as ServerPatch["mcpServers"] },
                `Removed MCP server "${name}"`,
              );
            },
          });
        }
      }
    } else if (section() === "projects") {
      const proj = ui.allProjects()[contentIdx()];
      if (key.name === "n") {
        ui.appState.setOverlay({ kind: "add-project" });
      } else if (proj && key.name === "s") {
        setScriptField("name");
        setScriptFormOpen(true);
      } else if (proj && key.name === "p") {
        const isPinned = Boolean(proj.project.pinnedAt);
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.projects.update, {
          environmentId: proj.environmentId,
          input: { projectId: proj.project.id, pinned: !isPinned },
        });
        ui.appState.pushToast(`${isPinned ? "Unpinned" : "Pinned"} ${proj.project.title}`, "info");
      } else if (proj && key.name === "a") {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.projects.update, {
          environmentId: proj.environmentId,
          input: { projectId: proj.project.id, autoPull: !proj.project.autoPull },
        });
        ui.appState.pushToast(
          `Auto-pull ${!proj.project.autoPull ? "enabled" : "disabled"} for ${proj.project.title}`,
          "info",
        );
      }
    } else if (section() === "providers" && key.name === "r") {
      const e = envId();
      if (e) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.server.refreshProviders, {
          environmentId: e,
          input: { fresh: true },
        });
        ui.appState.pushToast("Refreshing provider status & catalogs…", "info");
      }
    } else if (section() === "keybindings" && paneFocus() === "content" && key.name === "f") {
      key.preventDefault();
      setKbFilterFocused(true);
    } else if (section() === "keybindings" && paneFocus() === "content" && key.name === "a") {
      key.preventDefault();
      setKbShowAllCommands((v) => !v);
      setContentIdx(0);
    } else if (section() === "keybindings" && paneFocus() === "content" && key.name === "s") {
      const row = keybindingRows()[contentIdx()];
      if (row?.kind === "rule" && row.command !== null) {
        key.preventDefault();
        setCaptureState({ mode: "sequence", row, chords: [] });
      }
    } else if (section() === "keybindings" && paneFocus() === "content" && key.name === "x") {
      const row = keybindingRows()[contentIdx()];
      if (row?.kind === "rule" && row.command !== null && row.key) {
        key.preventDefault();
        const res = ui.appState.unbindKeybinding({
          key: row.key,
          when: row.when,
          isDefault: Boolean(row.hasDefaultBinding),
        });
        if (res.ok) ui.appState.pushToast(`Unbound ${row.key} (${row.command})`, "info");
      }
    } else if (section() === "keybindings" && paneFocus() === "content" && key.name === "u") {
      const row = keybindingRows()[contentIdx()];
      if (row?.kind === "leader") {
        key.preventDefault();
        ui.appState.updateTuiSettings({ leaderKey: DEFAULT_LEADER_KEY });
        ui.appState.pushToast(`Reset Leader Key to ${DEFAULT_LEADER_KEY}`, "info");
      } else if (row?.kind === "rule") {
        key.preventDefault();
        const res = ui.appState.resetCommandKeybindings(
          row.command,
          row.key ? { key: row.key, when: row.when } : undefined,
        );
        if (res.ok) {
          ui.appState.pushToast(
            row.command
              ? `Reset overrides for "${row.command}"`
              : `Removed unbind rule for ${row.key ?? ""}`,
            "info",
          );
        }
      }
    } else if (section() === "keybindings" && key.name === "e") {
      key.preventDefault();
      openKeybindingsInEditor();
    } else if (section() === "keybindings" && key.name === "r" && key.shift) {
      key.preventDefault();
      confirmResetAllKeybindings();
    }
  });

  const SettingRow = (p: {
    readonly index: number;
    readonly label: string;
    readonly valueText: string;
    readonly valueColor?: ColorInput;
    readonly detail?: string;
    readonly badge?: string;
    readonly onActivate: () => void;
  }) => {
    const selected = () => paneFocus() === "content" && contentIdx() === p.index;
    const rowLayout = createMemo(() =>
      computeSettingRowLayout({
        rowInnerWidth: settingsLayout().rowInnerWidth,
        label: p.label,
        valueText: p.valueText,
        badge: p.badge,
      }),
    );
    return (
      <box
        flexDirection="row"
        justifyContent="space-between"
        gap={2}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={selected() ? c().sidebarRowActive : c().surfaceRaised}
        border={["left"]}
        borderColor={selected() ? c().accent : c().border}
        onMouseDown={() => {
          setPaneFocus("content");
          setContentIdx(p.index);
          p.onActivate();
        }}
      >
        <box flexDirection="column" flexShrink={1} overflow="hidden">
          <box flexDirection="row" gap={1}>
            <text fg={selected() ? c().accent : c().text} wrapMode="none">
              {`${selected() ? `${ui.icons().cursor} ` : "  "}${truncateToDisplayWidth(p.label, rowLayout().labelMaxChars)}`}
            </text>
            <Show when={p.badge && rowLayout().showBadge}>
              <text fg={c().textMuted} flexShrink={0} wrapMode="none">
                {`(${p.badge})`}
              </text>
            </Show>
          </box>
          <Show when={p.detail}>
            <text fg={c().textMuted}>{`  ${p.detail}`}</text>
          </Show>
        </box>
        <text fg={p.valueColor ?? c().accent} flexShrink={0} wrapMode="none">
          <strong>{p.valueText}</strong>
        </text>
      </box>
    );
  };

  const boolColor = (v: boolean) => (v ? ui.theme().semantic.success : c().textMuted);
  const boolText = (v: boolean) => (v ? `${ui.icons().unread} on` : `${ui.icons().idle} off`);
  const settingsLayout = createMemo(() => computeSettingsLayout(paneWidth()));
  const navWidth = () => settingsLayout().navWidth;
  const themeSwatchLabelWidth = createMemo(() =>
    computeThemeSwatchLabelWidth(
      themes().map((t) => t.label),
      settingsLayout().rowInnerWidth,
      settingsLayout().showThemeId,
    ),
  );

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title={`${ui.icons().settings} Settings`}
        subtitle={`${SECTIONS.find((s) => s.id === section())?.label ?? section()} · ${paneFocus() === "nav" ? "Nav" : "Edit"}`}
        active={isFocused()}
        right={
          <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("rightPanel.close")}>
            {ui.icons().close}
          </text>
        }
      />

      <box flexDirection="row" flexGrow={1} width="100%">
        {/* Left Section Navigation */}
        <box
          flexDirection="column"
          width={navWidth()}
          height="100%"
          border={["right"]}
          borderColor={paneFocus() === "nav" && isFocused() ? c().accent : c().border}
          backgroundColor={c().sidebar}
          onMouseDown={() => setPaneFocus("nav")}
        >
          <box
            flexDirection="row"
            height={2}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={searchFocused() ? c().surfaceRaised : c().surface}
            border={["bottom"]}
            borderColor={c().border}
            onMouseDown={() => setSearchFocused(true)}
          >
            <text fg={c().textMuted}>{`${ui.icons().search} `}</text>
            <Show
              when={searchFocused()}
              fallback={
                <text fg={search() ? c().text : c().placeholder} wrapMode="none">
                  {truncateToDisplayWidth(
                    search() || (settingsLayout().navInnerWidth >= 18 ? "Filter settings…" : "Filter…"),
                    Math.max(6, settingsLayout().navInnerWidth - 2),
                  )}
                </text>
              }
            >
              <TextInput
                focused={true}
                value={search()}
                onInput={(v) => setSearch(v)}
                width="100%"
              />
            </Show>
          </box>

          <scrollbox
            flexGrow={1}
            width="100%"
            scrollX={false}
            horizontalScrollbarOptions={{ visible: false }}
          >
            <For each={filteredSections()}>
              {(s) => {
                const active = () => section() === s.id;
                return (
                  <box
                    paddingLeft={1}
                    paddingRight={1}
                    height={1}
                    backgroundColor={active() ? c().sidebarRowActive : undefined}
                    onMouseDown={() => {
                      ui.appState.setSettingsSection(s.id);
                      setPaneFocus("content");
                    }}
                  >
                    <text fg={active() ? c().accent : c().sidebarForeground} wrapMode="none">
                      {truncateToDisplayWidth(
                        `${active() ? `${ui.icons().cursor} ` : "  "}${ui.icons()[s.icon]} ${s.label}`,
                        settingsLayout().navInnerWidth,
                      )}
                    </text>
                  </box>
                );
              }}
            </For>
          </scrollbox>
        </box>

        {/* Right Section Content */}
        <scrollbox
          ref={(el) => {
            contentScrollRef = el;
          }}
          flexGrow={1}
          height="100%"
          scrollX={false}
          horizontalScrollbarOptions={{ visible: false }}
          verticalScrollbarOptions={{ visible: true }}
          onMouseDown={() => setPaneFocus("content")}
        >
          <box flexDirection="column" padding={1} gap={0}>
            <Switch>
              {/* GENERAL */}
              <Match when={section() === "general"}>
                <text fg={c().text}>
                  <strong>General Preferences</strong> (synced to T3 server where marked)
                </text>
                <SettingRow
                  index={0}
                  label="Default Permission Mode"
                  badge="server"
                  valueText={serverSettings()?.defaultRuntimeMode ?? prefs().defaultRuntimeMode}
                  onActivate={() => toggleGeneralItem(0)}
                />
                <SettingRow
                  index={1}
                  label="Auto-Pull Repositories on Open"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().defaultAutoPull)}
                  valueColor={boolColor(resolvedServerSettings().defaultAutoPull)}
                  onActivate={() => toggleGeneralItem(1)}
                />
                <SettingRow
                  index={2}
                  label="Enable Workflows"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().workflowsEnabled)}
                  valueColor={boolColor(resolvedServerSettings().workflowsEnabled)}
                  onActivate={() => toggleGeneralItem(2)}
                />
                <SettingRow
                  index={3}
                  label="Enable Guest Thread Sharing"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().guestSharingEnabled)}
                  valueColor={boolColor(resolvedServerSettings().guestSharingEnabled)}
                  onActivate={() => toggleGeneralItem(3)}
                />
                <SettingRow
                  index={4}
                  label="Prompt Suggestions"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().promptSuggestionsEnabled)}
                  valueColor={boolColor(resolvedServerSettings().promptSuggestionsEnabled)}
                  onActivate={() => toggleGeneralItem(4)}
                />
                <text fg={c().textMuted}>{`TUI Settings: ${getTuiSettingsPath()}`}</text>
                <text fg={c().textMuted}>{`Preferences:  ${getUserPreferencesPath()}`}</text>
                <text fg={c().textMuted}>{`State:        ${getT3PaneStateDir()}`}</text>
              </Match>

              {/* APPEARANCE & THEMES */}
              <Match when={section() === "appearance"}>
                <text fg={c().text}>
                  <strong>Appearance &amp; Theme Palettes</strong>
                </text>
                <SettingRow
                  index={0}
                  label="Color Appearance (Dark / Light)"
                  valueText={prefs().appearance === "dark" ? "dark" : "light"}
                  onActivate={() =>
                    ui.appState.updatePreferences({
                      appearance: prefs().appearance === "dark" ? "light" : "dark",
                    })
                  }
                />
                <SettingRow
                  index={1}
                  label="Nerd Font Icons"
                  badge="tui-settings.json"
                  detail={getTuiSettingsPath()}
                  valueText={boolText(ui.appState.tuiSettings().nerdFontIcons)}
                  valueColor={boolColor(ui.appState.tuiSettings().nerdFontIcons)}
                  onActivate={() => void ui.dispatchCommand("nerdFonts.toggle")}
                />
                <SettingRow
                  index={2}
                  label="Transparent Terminal Background"
                  badge="tui-settings.json"
                  detail="Leave canvas & sidebar unset so terminal opacity/blur shines through"
                  valueText={boolText(ui.appState.tuiSettings().transparentBackground)}
                  valueColor={boolColor(ui.appState.tuiSettings().transparentBackground)}
                  onActivate={() => void ui.dispatchCommand("transparentBg.toggle")}
                />
                <SettingRow
                  index={3}
                  label="Compact Pane Chrome"
                  badge="tui-settings.json"
                  detail="auto collapses headers/hints in mux splits & narrow panes"
                  valueText={ui.appState.tuiSettings().compactChrome}
                  onActivate={() => void ui.dispatchCommand("compactChrome.cycle")}
                />
                <SettingRow
                  index={4}
                  label="ANSI-16 Terminal Palette"
                  badge="tui-settings.json"
                  detail="Inherit your terminal emulator's native 16-color theme"
                  valueText={boolText(ui.appState.tuiSettings().ansiColors)}
                  valueColor={boolColor(ui.appState.tuiSettings().ansiColors)}
                  onActivate={() => void ui.dispatchCommand("ansiColors.toggle")}
                />
                <Show when={ui.appState.tuiSettings().ansiColors}>
                  <RailBlock railColor={c().warning} bg={c().surfaceRaised}>
                    <text fg={c().warning}>
                      {`${ui.icons().warning} ANSI-16 Terminal Palette is active — truecolor theme palettes below are overridden by your terminal's 16-color scheme. Toggle ANSI-16 off to apply a truecolor theme.`}
                    </text>
                  </RailBlock>
                </Show>
                <For each={themes()}>
                  {(t, idx) => {
                    const active = () => prefs().themeId === t.id;
                    const focusedRow = () => paneFocus() === "content" && contentIdx() === idx() + 5;
                    const preview = () => resolveTuiTheme(t.id, prefs().appearance, customEnvThemes());
                    return (
                      <box
                        flexDirection="row"
                        justifyContent="space-between"
                        gap={1}
                        paddingLeft={1}
                        paddingRight={1}
                        backgroundColor={focusedRow() || active() ? c().sidebarRowActive : undefined}
                        border={["left"]}
                        borderColor={focusedRow() || active() ? c().accent : c().border}
                        onMouseDown={() => {
                          setPaneFocus("content");
                          setContentIdx(idx() + 5);
                          ui.appState.updatePreferences({ themeId: t.id });
                        }}
                      >
                        <box flexDirection="row" gap={1} flexShrink={0}>
                          <text
                            fg={focusedRow() || active() ? c().accent : c().text}
                            wrapMode="none"
                            flexShrink={0}
                          >
                            {`${focusedRow() ? `${ui.icons().cursor} ` : "  "}${active() ? `${ui.icons().unread} ` : `${ui.icons().idle} `}${formatFixedWidthLabel(t.label, themeSwatchLabelWidth())}`}
                          </text>
                          <text fg={preview().colors.accent} wrapMode="none" flexShrink={0}>
                            ██
                          </text>
                          <text fg={preview().colors.sidebar} wrapMode="none" flexShrink={0}>
                            ██
                          </text>
                          <text fg={preview().semantic.success} wrapMode="none" flexShrink={0}>
                            ██
                          </text>
                        </box>
                        <Show when={settingsLayout().showThemeId}>
                          <text fg={c().textMuted} wrapMode="none" flexShrink={1}>
                            {t.id}
                          </text>
                        </Show>
                      </box>
                    );
                  }}
                </For>
              </Match>

              {/* CHAT & COMPOSER */}
              <Match when={section() === "chat"}>
                <text fg={c().text}>
                  <strong>Chat &amp; Composer</strong>
                </text>
                <SettingRow
                  index={0}
                  label="Show Thinking / Reasoning Blocks"
                  badge="local"
                  valueText={boolText(prefs().showThinking)}
                  valueColor={boolColor(prefs().showThinking)}
                  onActivate={() => toggleChatItem(0)}
                />
                <SettingRow
                  index={1}
                  label="Show Tool Calls & Work Log"
                  badge="local"
                  valueText={boolText(prefs().showToolCalls)}
                  valueColor={boolColor(prefs().showToolCalls)}
                  onActivate={() => toggleChatItem(1)}
                />
                <SettingRow
                  index={2}
                  label="Send Message on Enter"
                  badge="local"
                  detail="When off, use Ctrl+Enter to submit."
                  valueText={boolText(prefs().sendOnEnter)}
                  valueColor={boolColor(prefs().sendOnEnter)}
                  onActivate={() => toggleChatItem(2)}
                />
                <SettingRow
                  index={3}
                  label="Follow-up while Running"
                  badge="local"
                  valueText={prefs().followUpBehavior}
                  onActivate={() => toggleChatItem(3)}
                />
                <SettingRow
                  index={4}
                  label="Inline Prompt Suggestions"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().promptSuggestionsEnabled)}
                  valueColor={boolColor(resolvedServerSettings().promptSuggestionsEnabled)}
                  onActivate={() => toggleChatItem(4)}
                />
                <SettingRow
                  index={5}
                  label="Background Thread Compaction"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().backgroundCompactionEnabled)}
                  valueColor={boolColor(resolvedServerSettings().backgroundCompactionEnabled)}
                  onActivate={() => toggleChatItem(5)}
                />
              </Match>

              {/* THREADS & SIDEBAR */}
              <Match when={section() === "threads"}>
                <text fg={c().text}>
                  <strong>Threads &amp; Sidebar</strong>
                </text>
                <SettingRow
                  index={0}
                  label="Boring Sidebar (Project-First Hierarchy)"
                  badge="local"
                  valueText={boolText(prefs().boringSidebar)}
                  valueColor={boolColor(prefs().boringSidebar)}
                  onActivate={() => toggleThreadsItem(0)}
                />
                <SettingRow
                  index={1}
                  label="Expand Working Section"
                  badge="local"
                  valueText={boolText(prefs().workingExpanded)}
                  valueColor={boolColor(prefs().workingExpanded)}
                  onActivate={() => toggleThreadsItem(1)}
                />
                <SettingRow
                  index={2}
                  label="Expand Snoozed Section"
                  badge="local"
                  valueText={boolText(prefs().snoozedExpanded)}
                  valueColor={boolColor(prefs().snoozedExpanded)}
                  onActivate={() => toggleThreadsItem(2)}
                />
                <SettingRow
                  index={3}
                  label="Expand Settled Section"
                  badge="local"
                  valueText={boolText(prefs().settledExpanded)}
                  valueColor={boolColor(prefs().settledExpanded)}
                  onActivate={() => toggleThreadsItem(3)}
                />
                <SettingRow
                  index={4}
                  label="Thread Groups"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().threadGroupsEnabled)}
                  valueColor={boolColor(resolvedServerSettings().threadGroupsEnabled)}
                  onActivate={() => toggleThreadsItem(4)}
                />
                <SettingRow
                  index={5}
                  label="Auto-Settle Idle Threads After"
                  badge="server"
                  valueText={
                    serverSettings()?.sidebarAutoSettleAfterDays
                      ? `${serverSettings()!.sidebarAutoSettleAfterDays}d`
                      : "Off"
                  }
                  onActivate={() => toggleThreadsItem(5)}
                />
                <SettingRow
                  index={6}
                  label="Keep Open-PR Threads Unsettled"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().sidebarAutoSettleKeepPullRequests)}
                  valueColor={boolColor(resolvedServerSettings().sidebarAutoSettleKeepPullRequests)}
                  onActivate={() => toggleThreadsItem(6)}
                />
                <SettingRow
                  index={7}
                  label="Auto-Settle Thread on PR Merge"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().sidebarAutoSettleOnMerge)}
                  valueColor={boolColor(resolvedServerSettings().sidebarAutoSettleOnMerge)}
                  onActivate={() => toggleThreadsItem(7)}
                />
                <SettingRow
                  index={8}
                  label="Auto-Resume Rate-Limited Threads"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().autoResumeLimitedThreads)}
                  valueColor={boolColor(resolvedServerSettings().autoResumeLimitedThreads)}
                  onActivate={() => toggleThreadsItem(8)}
                />
              </Match>

              {/* ARCHIVED THREADS */}
              <Match when={section() === "archived"}>
                <text fg={c().text}>
                  <strong>
                    {archivedThreads().length > visibleArchivedThreads().length
                      ? `Archived Threads (${visibleArchivedThreads().length} of ${archivedThreads().length})`
                      : `Archived Threads (${archivedThreads().length})`}
                  </strong>
                </text>
                <text fg={c().textMuted}>
                  Tab into list · j/k select · u unarchive · d permanently delete
                </text>
                <Show
                  when={visibleArchivedThreads().length > 0}
                  fallback={
                    <text fg={c().textMuted}>
                      {archivedRes()._tag === "Initial"
                        ? "Loading archived threads…"
                        : "No archived threads."}
                    </text>
                  }
                >
                  <For each={visibleArchivedThreads()}>
                    {(th, idx) => (
                      <box
                        flexDirection="row"
                        justifyContent="space-between"
                        paddingLeft={1}
                        paddingRight={1}
                        backgroundColor={
                          paneFocus() === "content" && contentIdx() === idx()
                            ? c().sidebarRowActive
                            : c().surfaceRaised
                        }
                        onMouseDown={() => {
                          setPaneFocus("content");
                          setContentIdx(idx());
                        }}
                      >
                        <text fg={c().text}>{truncateText(th.title, 44)}</text>
                        <box flexDirection="row" gap={2}>
                          <text fg={c().textMuted}>
                            {th.archivedAt ? formatRelativeTime(th.archivedAt) : ""}
                          </text>
                          <QuietAction
                            keyHint="u"
                            label="Unarchive"
                            color={c().accent}
                            onPress={() => {
                              const e = envId();
                              if (!e) return;
                              void runAtomCommand(
                                ui.runtime.registry,
                                ui.runtime.atoms.threadCommands.unarchive,
                                { environmentId: e, input: { threadId: th.id } },
                              );
                              ui.appState.pushToast(`Unarchived "${th.title}"`, "success");
                            }}
                          />
                        </box>
                      </box>
                    )}
                  </For>
                </Show>
              </Match>

              {/* DIFFS & GIT */}
              <Match when={section() === "diffs"}>
                <text fg={c().text}>
                  <strong>Diffs &amp; Source Control</strong>
                </text>
                <SettingRow
                  index={0}
                  label="Diff Layout Mode"
                  badge="local"
                  valueText={prefs().diffLayout}
                  onActivate={() => toggleDiffsItem(0)}
                />
                <SettingRow
                  index={1}
                  label="Ignore Whitespace Changes"
                  badge="local"
                  valueText={boolText(prefs().diffIgnoreWhitespace)}
                  valueColor={boolColor(prefs().diffIgnoreWhitespace)}
                  onActivate={() => toggleDiffsItem(1)}
                />
                <SettingRow
                  index={2}
                  label="Default Pull Request Merge Method"
                  badge="server"
                  valueText={formatPullRequestMergeMethod(
                    resolvedServerSettings().pullRequestMergeMethod,
                  )}
                  onActivate={() => toggleDiffsItem(2)}
                />
                <SettingRow
                  index={3}
                  label="AI Pull Request Review Guides"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().reviewGuidesEnabled)}
                  valueColor={boolColor(resolvedServerSettings().reviewGuidesEnabled)}
                  onActivate={() => toggleDiffsItem(3)}
                />
                <SettingRow
                  index={4}
                  label="Remove Agent Credits on Merge"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().removeAgentCreditsOnMerge)}
                  valueColor={boolColor(resolvedServerSettings().removeAgentCreditsOnMerge)}
                  onActivate={() => toggleDiffsItem(4)}
                />
              </Match>

              {/* WORKTREES */}
              <Match when={section() === "worktrees"}>
                <text fg={c().text}>
                  <strong>Worktrees</strong>
                </text>
                <SettingRow
                  index={0}
                  label="Default Workspace Mode for New Threads"
                  badge="server"
                  valueText={serverSettings()?.defaultThreadEnvMode ?? prefs().defaultWorkspaceMode}
                  onActivate={() => toggleWorktreesItem(0)}
                />
                <SettingRow
                  index={1}
                  label="Start New Worktrees from Origin"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().newWorktreesStartFromOrigin)}
                  valueColor={boolColor(resolvedServerSettings().newWorktreesStartFromOrigin)}
                  onActivate={() => toggleWorktreesItem(1)}
                />
                <SettingRow
                  index={2}
                  label="Git Submodules in Worktrees"
                  badge="server"
                  valueText={resolvedServerSettings().worktreeSubmodules ?? "default"}
                  onActivate={() => toggleWorktreesItem(2)}
                />
              </Match>

              {/* PROJECTS & SCRIPTS */}
              <Match when={section() === "projects"}>
                <box flexDirection="row" justifyContent="space-between" gap={1}>
                  <text fg={c().text} wrapMode="none">
                    <strong>{`Projects & Scripts (${ui.allProjects().length})`}</strong>
                  </text>
                  <box flexDirection="row" gap={2} flexShrink={0}>
                    <QuietAction
                      keyHint="n"
                      label="+ Project"
                      color={c().accent}
                      onPress={() => ui.appState.setOverlay({ kind: "add-project" })}
                    />
                    <QuietAction
                      keyHint="s"
                      label="+ Script"
                      color={c().accent}
                      onPress={() => {
                        setScriptField("name");
                        setScriptFormOpen(true);
                      }}
                    />
                  </box>
                </box>
                <Show when={scriptFormOpen()}>
                  <RailBlock
                    railColor={c().accent}
                    bg={c().surfaceOverlay}
                    paddingTop={1}
                    paddingBottom={1}
                    gap={1}
                  >
                    <text fg={c().accent}>
                      {`Add Script to ${ui.allProjects()[contentIdx()]?.project.title ?? "selected project"} (Tab field · Enter saves · Esc cancels)`}
                    </text>
                    <box flexDirection="row" gap={1}>
                      <text fg={c().textMuted}>Name:</text>
                      <TextInput
                        focused={scriptField() === "name"}
                        value={scriptName()}
                        onInput={(v) => setScriptName(v)}
                        placeholder="dev"
                        width="100%"
                        backgroundColor={c().surface}
                      />
                    </box>
                    <box flexDirection="row" gap={1}>
                      <text fg={c().textMuted}>Cmd: </text>
                      <TextInput
                        focused={scriptField() === "cmd"}
                        value={scriptCmd()}
                        onInput={(v) => setScriptCmd(v)}
                        placeholder="bun run dev"
                        width="100%"
                        backgroundColor={c().surface}
                      />
                    </box>
                  </RailBlock>
                </Show>
                <For each={ui.allProjects()}>
                  {(entry, idx) => {
                    const selected = () => paneFocus() === "content" && contentIdx() === idx();
                    return (
                      <RailBlock
                        railColor={selected() ? c().accent : c().border}
                        bg={selected() ? c().sidebarRowActive : c().surfaceRaised}
                        onMouseDown={() => {
                          setPaneFocus("content");
                          setContentIdx(idx());
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" gap={1} width="100%">
                          <text fg={c().text} wrapMode="none" flexShrink={1}>
                            <strong>
                              {`${entry.project.pinnedAt ? `${ui.icons().pinned} ` : `${ui.icons().folder} `}${entry.project.title}`}
                            </strong>
                          </text>
                        </box>
                        <text fg={c().textMuted}>
                          {`${entry.environmentLabel} · autoPull:${entry.project.autoPull ? "on" : "off"} · p pin · a pull · s +script`}
                        </text>
                        <text fg={c().textMuted}>{entry.project.workspaceRoot}</text>
                        <Show when={entry.project.scripts.length > 0}>
                          <text fg={c().accent}>
                            {`Scripts: ${entry.project.scripts.map((s) => `${s.name} (${s.command})`).join(" · ")}`}
                          </text>
                        </Show>
                      </RailBlock>
                    );
                  }}
                </For>
              </Match>

              {/* PROVIDERS & MODELS */}
              <Match when={section() === "providers"}>
                <box flexDirection="row" justifyContent="space-between" gap={1}>
                  <text fg={c().text} wrapMode="none">
                    <strong>{`Providers (${ui.activeServerConfig()?.providers.length ?? 0})`}</strong>
                  </text>
                  <QuietAction
                    keyHint="r"
                    label="Refresh All"
                    color={c().accent}
                    onPress={() => {
                      const e = envId();
                      if (!e) return;
                      void runAtomCommand(
                        ui.runtime.registry,
                        ui.runtime.atoms.server.refreshProviders,
                        { environmentId: e, input: { fresh: true } },
                      );
                      ui.appState.pushToast("Refreshing providers…", "info");
                    }}
                  />
                </box>
                <For each={ui.activeServerConfig()?.providers ?? []}>
                  {(p, idx) => {
                    const pres = () => deriveProviderStatusPresentation(p);
                    const selected = () => paneFocus() === "content" && contentIdx() === idx();
                    return (
                      <RailBlock
                        railColor={selected() ? c().accent : c().border}
                        bg={selected() ? c().sidebarRowActive : c().surfaceRaised}
                        onMouseDown={() => {
                          setPaneFocus("content");
                          setContentIdx(idx());
                        }}
                      >
                        <box flexDirection="row" justifyContent="space-between" gap={1} width="100%">
                          <box flexDirection="column" flexShrink={1} overflow="hidden">
                            <text fg={c().text} wrapMode="none">
                              <strong>{`${p.displayName ?? p.instanceId} (${p.driver})`}</strong>
                            </text>
                            <text fg={c().textMuted} wrapMode="none">
                              {`${p.models.length} model(s) · auth: ${p.auth.status}`}
                            </text>
                          </box>
                          <text fg={toneColor(ui.theme(), pres().tone)} wrapMode="none" flexShrink={0}>
                            {`${ui.icons()[pres().icon]} ${pres().label}`}
                          </text>
                        </box>
                      </RailBlock>
                    );
                  }}
                </For>
              </Match>

              {/* TOOLS & MCP SERVERS */}
              <Match when={section() === "tools"}>
                <box flexDirection="row" justifyContent="space-between" gap={1}>
                  <text fg={c().text} wrapMode="none">
                    <strong>{`MCP Servers (${mcpEntries().length})`}</strong>
                  </text>
                  <QuietAction
                    keyHint="a"
                    label="+ Add MCP Server"
                    color={c().accent}
                    onPress={() => {
                      setMcpField("name");
                      setMcpFormOpen(true);
                    }}
                  />
                </box>
                <SettingRow
                  index={0}
                  label="T3 MCP Gateway"
                  badge="server"
                  valueText={boolText(resolvedServerSettings().mcpGatewayEnabled)}
                  valueColor={boolColor(resolvedServerSettings().mcpGatewayEnabled)}
                  onActivate={() =>
                    void patchServerSettings(
                      { mcpGatewayEnabled: !resolvedServerSettings().mcpGatewayEnabled },
                      "Updated MCP Gateway",
                    )
                  }
                />
                <Show when={mcpFormOpen()}>
                  <RailBlock
                    railColor={c().accent}
                    bg={c().surfaceOverlay}
                    paddingTop={1}
                    paddingBottom={1}
                    gap={1}
                  >
                    <text fg={c().accent}>
                      Add MCP Server (Tab switches field · Enter saves · Esc cancels)
                    </text>
                    <box flexDirection="row" gap={1}>
                      <text fg={c().textMuted}>Name:   </text>
                      <TextInput
                        focused={mcpField() === "name"}
                        value={mcpName()}
                        onInput={(v) => setMcpName(v)}
                        placeholder="my-mcp-server (lowercase letters/digits/-/_)"
                        width="100%"
                        backgroundColor={c().surface}
                      />
                    </box>
                    <box flexDirection="row" gap={1}>
                      <text fg={c().textMuted}>Cmd/URL:</text>
                      <TextInput
                        focused={mcpField() === "target"}
                        value={mcpTarget()}
                        onInput={(v) => setMcpTarget(v)}
                        placeholder="npx -y @modelcontextprotocol/server-github OR https://..."
                        width="100%"
                        backgroundColor={c().surface}
                      />
                    </box>
                  </RailBlock>
                </Show>
                <Show
                  when={mcpEntries().length > 0}
                  fallback={
                    <text fg={c().textMuted}>
                      No custom MCP servers configured. Press `a` to add one.
                    </text>
                  }
                >
                  <For each={mcpEntries()}>
                    {([name, cfg], idx) => (
                      <SettingRow
                        index={idx() + 1}
                        label={name}
                        detail={
                          cfg.transport.type === "stdio"
                            ? `${cfg.transport.command} ${cfg.transport.args.join(" ")}`.trim()
                            : cfg.transport.url
                        }
                        badge={cfg.transport.type}
                        valueText={`${boolText(cfg.enabled)} · d del`}
                        valueColor={boolColor(cfg.enabled)}
                        onActivate={() =>
                          void patchServerSettings(
                            {
                              mcpServers: {
                                [name]: { ...cfg, enabled: !cfg.enabled },
                              } as ServerPatch["mcpServers"],
                            },
                            `${cfg.enabled ? "Disabled" : "Enabled"} MCP "${name}"`,
                          )
                        }
                      />
                    )}
                  </For>
                </Show>
              </Match>

              {/* KEYBINDINGS */}
              <Match when={section() === "keybindings"}>
                {(() => {
                  const contentCols = () => settingsLayout().contentInnerWidth;
                  const rowCols = () => settingsLayout().rowInnerWidth;
                  const leaderDisplay = () =>
                    formatLeaderDisplay(ui.appState.tuiSettings().leaderKey);
                  const leaderSummary = () => `Leader: ${leaderDisplay()}`;
                  const displayKbPath = () => formatDisplayPath(getTuiKeybindingsPath());
                  const inlineLeader = () =>
                    settingsLayout().showKeybindingsLeaderInline &&
                    displayKbPath().length + leaderSummary().length + 2 <= contentCols();
                  const kbPathText = () =>
                    truncatePathKeepLeaf(
                      displayKbPath(),
                      inlineLeader()
                        ? Math.max(20, contentCols() - leaderSummary().length - 2)
                        : Math.max(16, contentCols()),
                    );
                  return (
                    <>
                      <box
                        flexDirection={settingsLayout().stackKeybindingsHeaderActions ? "column" : "row"}
                        justifyContent="space-between"
                        width="100%"
                        gap={settingsLayout().stackKeybindingsHeaderActions ? 0 : 2}
                      >
                        <box flexDirection="row" gap={1}>
                          <text fg={c().text} wrapMode="none">
                            <strong>Keybindings</strong>
                          </text>
                          <Show when={settingsLayout().showKeybindingsSubtitle}>
                            <text fg={c().textMuted} wrapMode="none">
                              {`· ${kbShowAllCommands() ? "All commands" : "Active rules"}`}
                            </text>
                          </Show>
                        </box>
                        <box flexDirection="row" gap={2} flexShrink={0}>
                          <QuietAction
                            keyHint="e"
                            label="Edit"
                            color={c().accent}
                            onPress={openKeybindingsInEditor}
                          />
                          <QuietAction
                            keyHint="Shift+R"
                            label="Reset"
                            color={c().error}
                            onPress={confirmResetAllKeybindings}
                          />
                        </box>
                      </box>
                      <Show
                        when={inlineLeader()}
                        fallback={
                          <box flexDirection="column" width="100%" gap={0}>
                            <text fg={c().textMuted} wrapMode="none">
                              {kbPathText()}
                            </text>
                            <text fg={c().accent} wrapMode="none">
                              {leaderSummary()}
                            </text>
                          </box>
                        }
                      >
                        <box flexDirection="row" justifyContent="space-between" width="100%" gap={2}>
                          <text fg={c().textMuted} wrapMode="none">
                            {kbPathText()}
                          </text>
                          <text fg={c().accent} wrapMode="none" flexShrink={0}>
                            {leaderSummary()}
                          </text>
                        </box>
                      </Show>
                      <Show when={ui.appState.keybindingDiagnostics().length > 0}>
                        <RailBlock railColor={c().warning} bg={c().surfaceRaised}>
                          <text fg={c().warning}>
                            <strong>{`${ui.icons().warning} Keybinding diagnostics (${ui.appState.keybindingDiagnostics().length})`}</strong>
                          </text>
                          <For each={ui.appState.keybindingDiagnostics().slice(0, 4)}>
                            {(d) => <text fg={c().textMuted}>{`• ${d.message}`}</text>}
                          </For>
                        </RailBlock>
                      </Show>
                      <Show when={kbFilterFocused() || kbFilter().length > 0}>
                        <box
                          flexDirection="row"
                          border={["bottom"]}
                          borderColor={kbFilterFocused() ? c().accent : c().border}
                          backgroundColor={c().surfaceRaised}
                          paddingLeft={1}
                          paddingRight={1}
                          gap={1}
                        >
                          <text fg={c().accent}>Filter:</text>
                          <TextInput
                            flexGrow={1}
                            focused={kbFilterFocused()}
                            value={kbFilter()}
                            placeholder="Filter commands, keys, or when…"
                            onInput={(v: string) => {
                              setKbFilter(v);
                              setContentIdx(0);
                            }}
                          />
                        </box>
                      </Show>
                      <Show when={captureState().mode !== "none"}>
                        <RailBlock railColor={c().accent} bg={c().surfaceOverlay}>
                          <text fg={c().accent}>
                            <strong>{formatCapturePrompt(captureState())}</strong>
                          </text>
                        </RailBlock>
                      </Show>
                      <For each={keybindingRows()}>
                        {(row, idx) => {
                          const selected = () => paneFocus() === "content" && contentIdx() === idx();
                          if (row.kind === "leader") {
                            const leaderTitle = () =>
                              rowCols() >= 52
                                ? "Leader Key (<leader>) · tui-settings.json"
                                : "Leader Key (<leader>)";
                            return (
                              <box
                                flexDirection="row"
                                justifyContent="space-between"
                                gap={2}
                                width="100%"
                                paddingLeft={1}
                                paddingRight={1}
                                border={["left", "bottom"]}
                                borderColor={selected() ? c().accent : c().border}
                                backgroundColor={selected() ? c().sidebarRowActive : c().surfaceRaised}
                                onMouseDown={() => {
                                  setPaneFocus("content");
                                  setContentIdx(idx());
                                  setCaptureState({ mode: "leader" });
                                }}
                              >
                                <text fg={selected() ? c().accent : c().text} wrapMode="none">
                                  <strong>
                                    {`${selected() ? `${ui.icons().cursor} ` : "  "}${truncateToDisplayWidth(
                                      leaderTitle(),
                                      Math.max(10, rowCols() - leaderDisplay().length - 4),
                                    )}`}
                                  </strong>
                                </text>
                                <text fg={c().accent} wrapMode="none" flexShrink={0}>
                                  <strong>{leaderDisplay()}</strong>
                                </text>
                              </box>
                            );
                          }
                          const keyText = formatKeySequenceLabel(row.key);
                          const originBadge = () =>
                            row.origin === "custom"
                              ? `${ui.icons().done} custom`
                              : row.origin === "unbound" && row.key !== null
                                ? `${ui.icons().error} unbound`
                                : null;
                          const badgeColor = () =>
                            row.origin === "custom"
                              ? ui.theme().semantic.success
                              : row.origin === "unbound"
                                ? c().error
                                : c().textMuted;
                          const rowLayout = () =>
                            computeKeybindingRowLayout({
                              rowInnerWidth: rowCols(),
                              keyText,
                              originBadge: originBadge(),
                            });
                          return (
                            <RailBlock
                              railColor={selected() ? c().accent : c().border}
                              bg={selected() ? c().sidebarRowActive : undefined}
                              onMouseDown={() => {
                                setPaneFocus("content");
                                setContentIdx(idx());
                                if (row.command === null) {
                                  ui.appState.pushToast("Press u to remove this unbind rule", "info");
                                } else {
                                  setCaptureState({ mode: "chord", row });
                                }
                              }}
                            >
                              <box flexDirection="row" justifyContent="space-between" gap={2} width="100%">
                                <text fg={selected() ? c().accent : c().text} wrapMode="none">
                                  {`${selected() ? `${ui.icons().cursor} ` : "  "}${truncateToDisplayWidth(row.label, rowLayout().labelMaxChars)}`}
                                </text>
                                <box flexDirection="row" gap={1} flexShrink={0}>
                                  <Show when={rowLayout().showOriginBadge && originBadge()}>
                                    <text fg={badgeColor()} wrapMode="none">
                                      {originBadge()}
                                    </text>
                                  </Show>
                                  <text
                                    fg={row.origin === "unbound" ? c().textMuted : c().accent}
                                    wrapMode="none"
                                  >
                                    {row.origin === "unbound" ? keyText : <strong>{keyText}</strong>}
                                  </text>
                                </box>
                              </box>
                              <Show when={row.when}>
                                <text fg={c().textMuted}>
                                  {`  when: ${row.when}`}
                                </text>
                              </Show>
                            </RailBlock>
                          );
                        }}
                      </For>
                      <Show when={kbFilter().trim().length > 0 && keybindingRows().length === 1}>
                        <text fg={c().textMuted}>
                          {`No keybindings match "${kbFilter().trim()}". Press f then Esc to clear filter.`}
                        </text>
                      </Show>
                    </>
                  );
                })()}
              </Match>

              {/* CONNECTIONS */}
              <Match when={section() === "connections"}>
                <text fg={c().text}>
                  <strong>Connections, Peer Links &amp; Access</strong>
                </text>
                <text fg={c().textMuted}>
                  {`Active Environments: ${ui.environmentIds().length} · Primary: ${envId() ?? "none"}`}
                </text>
                <QuietAction
                  label="Open Connections & Pairing Manager →"
                  color={c().accent}
                  bold={true}
                  onPress={() => void ui.dispatchCommand("connections.open")}
                />
              </Match>

              {/* SOURCE CONTROL */}
              <Match when={section() === "source-control"}>
                <text fg={c().text}>
                  <strong>Source Control &amp; Issue Trackers</strong>
                </text>
                <text fg={c().textMuted}>
                  Manage pull requests and issues directly via the Pull Requests (`Alt+Shift+P`) and Issues (`Alt+Shift+I`) views.
                </text>
                <box flexDirection="row" gap={2}>
                  <QuietAction
                    label="Open Pull Requests →"
                    color={c().accent}
                    bold={true}
                    onPress={() => void ui.dispatchCommand("pullRequests.open")}
                  />
                  <QuietAction
                    label="Open Issues →"
                    color={c().accent}
                    bold={true}
                    onPress={() => void ui.dispatchCommand("issues.open")}
                  />
                </box>
              </Match>

              {/* DIAGNOSTICS */}
              <Match when={section() === "diagnostics"}>
                <text fg={c().text}>
                  <strong>Server Resource Telemetry &amp; Diagnostics</strong>
                </text>
                <Show
                  when={telemetry()}
                  fallback={<text fg={c().textMuted}>Subscribing to server resource telemetry…</text>}
                >
                  {(tel) => (
                    <RailBlock railColor={c().border} bg={c().surfaceRaised}>
                      <text fg={c().text}>
                        <strong>All T3 Processes</strong>
                      </text>
                      <text fg={c().textMuted}>
                        {`Processes: ${tel().groups.allT3.processCount} · CPU: ${tel().groups.allT3.currentCpuPercent.toFixed(1)}% · RSS: ${formatBytes(tel().groups.allT3.currentRssBytes)} (peak ${formatBytes(tel().groups.allT3.peakRssBytes)})`}
                      </text>
                      <text fg={c().textMuted}>
                        {`Backend:   ${tel().groups.backend.processCount} proc · CPU: ${tel().groups.backend.currentCpuPercent.toFixed(1)}% · RSS: ${formatBytes(tel().groups.backend.currentRssBytes)}`}
                      </text>
                    </RailBlock>
                  )}
                </Show>
                <text fg={c().textMuted}>{`Config Dir: ${getT3PaneConfigDir()}`}</text>
                <text fg={c().textMuted}>{`State Dir:  ${getT3PaneStateDir()}`}</text>
                <text fg={c().textMuted}>
                  {`Mux Provider: ${ui.mux.name} (splits: ${ui.mux.capabilities.nativeSplits}, floats: ${ui.mux.capabilities.nativeFloats})`}
                </text>
              </Match>

              {/* ABOUT */}
              <Match when={section() === "about"}>
                <text fg={c().text}>
                  <strong>t3pane — Full-Parity Terminal UI for T3 Code</strong>
                </text>
                <text fg={c().textMuted}>{`Server URL:     ${ui.runtime.discovered?.httpBaseUrl ?? "disconnected"}`}</text>
                <text fg={c().textMuted}>{`Server Version: ${ui.activeServerConfig()?.environment.serverVersion ?? "unknown"}`}</text>
                <text fg={c().textMuted}>{`Runtime:        Bun ${Bun.version} · Effect-TS · OpenTUI Solid`}</text>
                <text fg={c().textMuted}>{`Multiplexer:    ${ui.mux.name} (${ui.surfaceManager.isNativeSplitMode ? "native split-pane" : "single-pane"})`}</text>
                <text fg={c().textMuted}>{`TUI Settings:   ${getTuiSettingsPath()}`}</text>
                <text fg={c().textMuted}>{`Nerd Fonts:     ${ui.appState.tuiSettings().nerdFontIcons ? "enabled" : "disabled"}`}</text>
                <text fg={c().textMuted}>{`Active Theme:   ${ui.theme().label} (${ui.theme().appearance})`}</text>
              </Match>
            </Switch>
          </box>
        </scrollbox>
      </box>

      <KeyHintsBar
        hints={
          paneFocus() === "nav"
            ? [
                { key: "j/k", label: "Section" },
                { key: "Tab/Enter", label: "Edit Section" },
                { key: "/", label: "Filter" },
                { key: "Alt+W", label: "Close" },
              ]
            : section() === "keybindings"
              ? [
                  { key: "Enter", label: "Chord" },
                  { key: "s", label: "Sequence" },
                  { key: "x", label: "Unbind" },
                  { key: "u", label: "Reset" },
                  { key: "f", label: "Filter" },
                  { key: "a", label: kbShowAllCommands() ? "Active" : "All" },
                  { key: "e", label: "Edit JSON" },
                ]
              : [
                  { key: "j/k", label: "Option" },
                  { key: "Enter", label: "Toggle / Edit" },
                  { key: "Tab/Esc", label: "Back to Nav" },
                  { key: "Alt+W", label: "Close" },
                ]
        }
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
