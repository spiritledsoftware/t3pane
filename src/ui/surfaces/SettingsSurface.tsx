import { useKeyboard } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { RuntimeMode } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Match, Show, Switch, createMemo, createSignal } from "solid-js";
import {
  getT3TuiConfigDir,
  getT3TuiStateDir,
  getUserKeybindingsPath,
  getUserPreferencesPath,
} from "../../runtime/paths.ts";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { formatRelativeTime, truncateText, useGlobalShortcuts, useT3Ui } from "../context.tsx";
import { listAvailableThemes } from "../theme/palette.ts";
import { KeyHintsBar, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";

interface SettingsSectionDef {
  readonly id: string;
  readonly label: string;
  readonly group: string;
}

const SECTIONS: ReadonlyArray<SettingsSectionDef> = [
  { id: "general", label: "General", group: "App" },
  { id: "appearance", label: "Appearance & Themes", group: "App" },
  { id: "chat", label: "Chat & Composer", group: "App" },
  { id: "threads", label: "Threads & Sidebar", group: "App" },
  { id: "archived", label: "Archived Threads", group: "App" },
  { id: "diffs", label: "Diffs & Git", group: "App" },
  { id: "worktrees", label: "Worktrees", group: "Workspace" },
  { id: "projects", label: "Projects & Scripts", group: "Workspace" },
  { id: "providers", label: "Providers & Models", group: "Workspace" },
  { id: "tools", label: "Tools & MCP", group: "Workspace" },
  { id: "keybindings", label: "Keybindings", group: "Workspace" },
  { id: "connections", label: "Connections & Access", group: "System" },
  { id: "source-control", label: "Source Control", group: "System" },
  { id: "diagnostics", label: "Diagnostics", group: "System" },
  { id: "about", label: "About t3tui", group: "System" },
];

const RUNTIME_MODES: ReadonlyArray<RuntimeMode> = [
  "full-access",
  "auto",
  "auto-accept-edits",
  "approval-required",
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
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [search, setSearch] = createSignal("");
  const [searchFocused, setSearchFocused] = createSignal(false);
  const [archivedIdx, setArchivedIdx] = createSignal(0);

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: () => searchFocused() });
  }

  const envId = () => ui.primaryEnvId();
  const section = () => ui.appState.settingsSection();
  const prefs = () => ui.appState.preferences();

  const filteredSections = createMemo(() => {
    const q = search().trim().toLowerCase();
    if (!q) return SECTIONS;
    return SECTIONS.filter(
      (s) => s.label.toLowerCase().includes(q) || s.group.toLowerCase().includes(q),
    );
  });

  const themes = createMemo(() => listAvailableThemes());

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

  useKeyboard((key) => {
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (searchFocused()) {
      if (key.name === "escape" || key.name === "return") {
        key.preventDefault();
        setSearchFocused(false);
      }
      return;
    }

    const list = filteredSections();
    const curIdx = Math.max(
      0,
      list.findIndex((s) => s.id === section()),
    );

    if (key.name === "/") {
      key.preventDefault();
      setSearchFocused(true);
    } else if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      if (section() === "archived" && archivedThreads().length > 0 && key.shift) {
        setArchivedIdx((i) => Math.min(archivedThreads().length - 1, i + 1));
      } else if (list.length > 0) {
        ui.appState.setSettingsSection(list[Math.min(list.length - 1, curIdx + 1)]!.id);
      }
    } else if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      if (section() === "archived" && archivedThreads().length > 0 && key.shift) {
        setArchivedIdx((i) => Math.max(0, i - 1));
      } else if (list.length > 0) {
        ui.appState.setSettingsSection(list[Math.max(0, curIdx - 1)]!.id);
      }
    } else if (section() === "archived" && key.name === "u") {
      const target = archivedThreads()[archivedIdx()];
      const e = envId();
      if (target && e) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.unarchive, {
          environmentId: e,
          input: { threadId: target.id },
        });
        ui.appState.pushToast(`Unarchived "${target.title}"`, "success");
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
    }
  });

  const ToggleRow = (p: {
    readonly label: string;
    readonly value: boolean;
    readonly detail?: string;
    readonly onToggle: () => void;
  }) => (
    <box
      flexDirection="row"
      justifyContent="space-between"
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={c().surfaceRaised}
      border={true}
      borderStyle="rounded"
      borderColor={c().border}
      onMouseDown={p.onToggle}
    >
      <box flexDirection="column">
        <text fg={c().text}>{p.label}</text>
        <Show when={p.detail}>
          <text fg={c().textMuted}>{p.detail}</text>
        </Show>
      </box>
      <text fg={p.value ? ui.theme().semantic.success : c().textMuted}>
        <strong>{p.value ? "[ON]" : "[OFF]"}</strong>
      </text>
    </box>
  );

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={c().canvas}>
      <SurfaceHeader
        title="Settings"
        subtitle={SECTIONS.find((s) => s.id === section())?.label ?? section()}
        active={isFocused()}
        right={
          <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("rightPanel.close")}>
            [✕]
          </text>
        }
      />

      <box flexDirection="row" flexGrow={1} width="100%">
        {/* Left Section Navigation */}
        <box
          flexDirection="column"
          width={26}
          height="100%"
          border={["right"]}
          borderColor={c().border}
          backgroundColor={c().sidebar}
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
            <text fg={c().textMuted}>{"/ "}</text>
            <Show
              when={searchFocused()}
              fallback={
                <text fg={search() ? c().text : c().placeholder}>
                  {search() || "Filter settings…"}
                </text>
              }
            >
              <input
                focused={true}
                value={search()}
                onInput={(v) => setSearch(v)}
                width="100%"
                textColor={c().text}
                backgroundColor={c().surfaceRaised}
              />
            </Show>
          </box>

          <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }}>
            <For each={filteredSections()}>
              {(s) => {
                const active = () => section() === s.id;
                return (
                  <box
                    paddingLeft={1}
                    paddingRight={1}
                    height={1}
                    backgroundColor={active() ? c().sidebarRowActive : undefined}
                    onMouseDown={() => ui.appState.setSettingsSection(s.id)}
                  >
                    <text fg={active() ? c().accent : c().sidebarForeground}>
                      {`${active() ? "▸ " : "  "}${s.label}`}
                    </text>
                  </box>
                );
              }}
            </For>
          </scrollbox>
        </box>

        {/* Right Section Content */}
        <scrollbox flexGrow={1} height="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
          <box flexDirection="column" padding={1} gap={1}>
            <Switch>
              {/* GENERAL */}
              <Match when={section() === "general"}>
                <text fg={c().text}>
                  <strong>General Preferences</strong>
                </text>
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={c().surfaceRaised}
                  border={true}
                  borderStyle="rounded"
                  borderColor={c().border}
                  onMouseDown={() => {
                    const idx = RUNTIME_MODES.indexOf(prefs().defaultRuntimeMode);
                    const next = RUNTIME_MODES[(idx + 1) % RUNTIME_MODES.length]!;
                    ui.appState.updatePreferences({ defaultRuntimeMode: next });
                    ui.appState.setRuntimeMode(next);
                  }}
                >
                  <text fg={c().text}>Default Permission Mode (click to cycle)</text>
                  <text fg={c().accent}>
                    <strong>{prefs().defaultRuntimeMode}</strong>
                  </text>
                </box>
                <ToggleRow
                  label="Open Thread Details Rail by default"
                  value={prefs().detailsRailOpen}
                  onToggle={() =>
                    ui.appState.updatePreferences({ detailsRailOpen: !prefs().detailsRailOpen })
                  }
                />
                <text fg={c().textMuted}>{`Config: ${getUserPreferencesPath()}`}</text>
                <text fg={c().textMuted}>{`State:  ${getT3TuiStateDir()}`}</text>
              </Match>

              {/* APPEARANCE & THEMES */}
              <Match when={section() === "appearance"}>
                <text fg={c().text}>
                  <strong>Appearance &amp; Theme Palettes</strong>
                </text>
                <box flexDirection="row" gap={2}>
                  <text
                    fg={prefs().appearance === "dark" ? c().accent : c().textMuted}
                    onMouseDown={() => ui.appState.updatePreferences({ appearance: "dark" })}
                  >
                    <strong>[Dark Mode]</strong>
                  </text>
                  <text
                    fg={prefs().appearance === "light" ? c().accent : c().textMuted}
                    onMouseDown={() => ui.appState.updatePreferences({ appearance: "light" })}
                  >
                    <strong>[Light Mode]</strong>
                  </text>
                </box>
                <For each={themes()}>
                  {(t) => {
                    const active = () => prefs().themeId === t.id;
                    return (
                      <box
                        flexDirection="row"
                        justifyContent="space-between"
                        paddingLeft={1}
                        paddingRight={1}
                        backgroundColor={active() ? c().sidebarRowActive : c().surfaceRaised}
                        border={true}
                        borderStyle="rounded"
                        borderColor={active() ? c().accent : c().border}
                        onMouseDown={() => ui.appState.updatePreferences({ themeId: t.id })}
                      >
                        <text fg={active() ? c().accent : c().text}>
                          {`${active() ? "● " : "○ "}${t.label}`}
                        </text>
                        <text fg={c().textMuted}>{t.id}</text>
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
                <ToggleRow
                  label="Show Thinking / Reasoning Blocks"
                  value={prefs().showThinking}
                  onToggle={() =>
                    ui.appState.updatePreferences({ showThinking: !prefs().showThinking })
                  }
                />
                <ToggleRow
                  label="Show Tool Calls & Work Log"
                  value={prefs().showToolCalls}
                  onToggle={() =>
                    ui.appState.updatePreferences({ showToolCalls: !prefs().showToolCalls })
                  }
                />
                <ToggleRow
                  label="Send Message on Enter"
                  detail="When off, use Ctrl+Enter to submit."
                  value={prefs().sendOnEnter}
                  onToggle={() =>
                    ui.appState.updatePreferences({ sendOnEnter: !prefs().sendOnEnter })
                  }
                />
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={c().surfaceRaised}
                  border={true}
                  borderStyle="rounded"
                  borderColor={c().border}
                  onMouseDown={() =>
                    ui.appState.updatePreferences({
                      followUpBehavior: prefs().followUpBehavior === "queue" ? "steer" : "queue",
                    })
                  }
                >
                  <text fg={c().text}>Follow-up while Running (click to toggle)</text>
                  <text fg={c().accent}>
                    <strong>{prefs().followUpBehavior}</strong>
                  </text>
                </box>
              </Match>

              {/* THREADS & SIDEBAR */}
              <Match when={section() === "threads"}>
                <text fg={c().text}>
                  <strong>Threads &amp; Sidebar</strong>
                </text>
                <ToggleRow
                  label="Boring Sidebar (Project-First Hierarchy)"
                  detail="Groups threads strictly under projects instead of inbox sections."
                  value={prefs().boringSidebar}
                  onToggle={() =>
                    ui.appState.updatePreferences({ boringSidebar: !prefs().boringSidebar })
                  }
                />
                <ToggleRow
                  label="Expand Working Section"
                  value={prefs().workingExpanded}
                  onToggle={() =>
                    ui.appState.updatePreferences({ workingExpanded: !prefs().workingExpanded })
                  }
                />
                <ToggleRow
                  label="Expand Snoozed Section"
                  value={prefs().snoozedExpanded}
                  onToggle={() =>
                    ui.appState.updatePreferences({ snoozedExpanded: !prefs().snoozedExpanded })
                  }
                />
                <ToggleRow
                  label="Expand Settled Section"
                  value={prefs().settledExpanded}
                  onToggle={() =>
                    ui.appState.updatePreferences({ settledExpanded: !prefs().settledExpanded })
                  }
                />
              </Match>

              {/* ARCHIVED THREADS */}
              <Match when={section() === "archived"}>
                <text fg={c().text}>
                  <strong>{`Archived Threads (${archivedThreads().length})`}</strong>
                </text>
                <text fg={c().textMuted}>
                  Click or press `u` to unarchive a thread back to the sidebar.
                </text>
                <Show
                  when={archivedThreads().length > 0}
                  fallback={
                    <text fg={c().textMuted}>
                      {archivedRes()._tag === "Initial"
                        ? "Loading archived threads…"
                        : "No archived threads."}
                    </text>
                  }
                >
                  <For each={archivedThreads().slice(0, 40)}>
                    {(th, idx) => (
                      <box
                        flexDirection="row"
                        justifyContent="space-between"
                        paddingLeft={1}
                        paddingRight={1}
                        backgroundColor={archivedIdx() === idx() ? c().sidebarRowActive : c().surfaceRaised}
                        onMouseDown={() => setArchivedIdx(idx())}
                      >
                        <text fg={c().text}>{truncateText(th.title, 44)}</text>
                        <box flexDirection="row" gap={2}>
                          <text fg={c().textMuted}>
                            {th.archivedAt ? formatRelativeTime(th.archivedAt) : ""}
                          </text>
                          <text
                            fg={c().accent}
                            onMouseDown={() => {
                              const e = envId();
                              if (!e) return;
                              void runAtomCommand(
                                ui.runtime.registry,
                                ui.runtime.atoms.threadCommands.unarchive,
                                { environmentId: e, input: { threadId: th.id } },
                              );
                              ui.appState.pushToast(`Unarchived "${th.title}"`, "success");
                            }}
                          >
                            [u:Unarchive]
                          </text>
                        </box>
                      </box>
                    )}
                  </For>
                </Show>
              </Match>

              {/* DIFFS & GIT */}
              <Match when={section() === "diffs"}>
                <text fg={c().text}>
                  <strong>Diffs &amp; Git</strong>
                </text>
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={c().surfaceRaised}
                  border={true}
                  borderStyle="rounded"
                  borderColor={c().border}
                  onMouseDown={() =>
                    ui.appState.updatePreferences({
                      diffLayout: prefs().diffLayout === "unified" ? "split" : "unified",
                    })
                  }
                >
                  <text fg={c().text}>Diff View Mode</text>
                  <text fg={c().accent}>
                    <strong>{prefs().diffLayout}</strong>
                  </text>
                </box>
                <ToggleRow
                  label="Ignore Whitespace Changes"
                  value={prefs().diffIgnoreWhitespace}
                  onToggle={() =>
                    ui.appState.updatePreferences({
                      diffIgnoreWhitespace: !prefs().diffIgnoreWhitespace,
                    })
                  }
                />
              </Match>

              {/* WORKTREES */}
              <Match when={section() === "worktrees"}>
                <text fg={c().text}>
                  <strong>Worktrees</strong>
                </text>
                <box
                  flexDirection="row"
                  justifyContent="space-between"
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={c().surfaceRaised}
                  border={true}
                  borderStyle="rounded"
                  borderColor={c().border}
                  onMouseDown={() => {
                    const next = prefs().defaultWorkspaceMode === "local" ? "worktree" : "local";
                    ui.appState.updatePreferences({ defaultWorkspaceMode: next });
                    ui.appState.setWorkspaceMode(next);
                  }}
                >
                  <text fg={c().text}>Default Workspace Strategy for New Threads</text>
                  <text fg={c().accent}>
                    <strong>{prefs().defaultWorkspaceMode}</strong>
                  </text>
                </box>
              </Match>

              {/* PROJECTS & SCRIPTS */}
              <Match when={section() === "projects"}>
                <box flexDirection="row" justifyContent="space-between">
                  <text fg={c().text}>
                    <strong>{`Projects (${ui.allProjects().length})`}</strong>
                  </text>
                  <text
                    fg={c().accent}
                    onMouseDown={() => ui.appState.setOverlay({ kind: "add-project" })}
                  >
                    [+ Add Project]
                  </text>
                </box>
                <For each={ui.allProjects()}>
                  {({ project }) => (
                    <box
                      flexDirection="column"
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={c().surfaceRaised}
                      border={true}
                      borderStyle="rounded"
                      borderColor={c().border}
                    >
                      <text fg={c().text}>
                        <strong>{project.title}</strong>
                      </text>
                      <text fg={c().textMuted}>{project.workspaceRoot}</text>
                      <Show when={project.scripts.length > 0}>
                        <text fg={c().accent}>
                          {`Scripts: ${project.scripts.map((s) => s.name).join(", ")}`}
                        </text>
                      </Show>
                    </box>
                  )}
                </For>
              </Match>

              {/* PROVIDERS & MODELS */}
              <Match when={section() === "providers"}>
                <box flexDirection="row" justifyContent="space-between">
                  <text fg={c().text}>
                    <strong>{`Providers (${ui.activeServerConfig()?.providers.length ?? 0})`}</strong>
                  </text>
                  <text
                    fg={c().accent}
                    onMouseDown={() => {
                      const e = envId();
                      if (!e) return;
                      void runAtomCommand(
                        ui.runtime.registry,
                        ui.runtime.atoms.server.refreshProviders,
                        { environmentId: e, input: { fresh: true } },
                      );
                      ui.appState.pushToast("Refreshing providers…", "info");
                    }}
                  >
                    [r:Refresh]
                  </text>
                </box>
                <For each={ui.activeServerConfig()?.providers ?? []}>
                  {(p) => (
                    <box
                      flexDirection="row"
                      justifyContent="space-between"
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={c().surfaceRaised}
                      border={true}
                      borderStyle="rounded"
                      borderColor={c().border}
                    >
                      <box flexDirection="column">
                        <text fg={c().text}>
                          <strong>{`${p.displayName ?? p.instanceId} (${p.driver})`}</strong>
                        </text>
                        <text fg={c().textMuted}>
                          {`${p.models.length} model(s) · auth: ${p.auth.status}`}
                        </text>
                      </box>
                      <text
                        fg={
                          p.status === "ready"
                            ? ui.theme().semantic.success
                            : p.status === "error"
                              ? c().error
                              : c().warning
                        }
                      >
                        {`${p.enabled ? "●" : "○"} ${p.status}`}
                      </text>
                    </box>
                  )}
                </For>
              </Match>

              {/* TOOLS & MCP */}
              <Match when={section() === "tools"}>
                <text fg={c().text}>
                  <strong>Configured MCP Servers</strong>
                </text>
                <Show
                  when={Object.keys(ui.activeServerConfig()?.settings.mcpServers ?? {}).length > 0}
                  fallback={<text fg={c().textMuted}>No MCP servers configured on this T3 server.</text>}
                >
                  <For each={Object.entries(ui.activeServerConfig()?.settings.mcpServers ?? {})}>
                    {([name, cfg]) => (
                      <box
                        flexDirection="row"
                        justifyContent="space-between"
                        paddingLeft={1}
                        paddingRight={1}
                        backgroundColor={c().surfaceRaised}
                        border={true}
                        borderStyle="rounded"
                        borderColor={c().border}
                      >
                        <text fg={c().text}>
                          <strong>{name}</strong>
                        </text>
                        <text fg={cfg.enabled === false ? c().textMuted : ui.theme().semantic.success}>
                          {`${cfg.transport.type}${cfg.enabled === false ? " (disabled)" : ""}`}
                        </text>
                      </box>
                    )}
                  </For>
                </Show>
              </Match>

              {/* KEYBINDINGS */}
              <Match when={section() === "keybindings"}>
                <text fg={c().text}>
                  <strong>Keybindings Reference</strong>
                </text>
                <text fg={c().textMuted}>{`Override file: ${getUserKeybindingsPath()}`}</text>
                <For each={ui.appState.keybindings()}>
                  {(rule) => (
                    <box flexDirection="row" justifyContent="space-between" width="100%">
                      <text fg={c().text}>{rule.description}</text>
                      <text fg={c().accent}>{`[${rule.key}]`}</text>
                    </box>
                  )}
                </For>
              </Match>

              {/* CONNECTIONS */}
              <Match when={section() === "connections"}>
                <text fg={c().text}>
                  <strong>Connections, Peer Links &amp; Access</strong>
                </text>
                <text fg={c().textMuted}>
                  {`Active Environments: ${ui.environmentIds().length} · Primary: ${envId() ?? "none"}`}
                </text>
                <text
                  fg={c().accent}
                  onMouseDown={() => void ui.dispatchCommand("connections.open")}
                >
                  <strong>[Open Connections &amp; Pairing Manager]</strong>
                </text>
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
                  <text fg={c().accent} onMouseDown={() => void ui.dispatchCommand("pullRequests.open")}>
                    [Open Pull Requests]
                  </text>
                  <text fg={c().accent} onMouseDown={() => void ui.dispatchCommand("issues.open")}>
                    [Open Issues]
                  </text>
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
                    <box flexDirection="column" gap={1}>
                      <box
                        flexDirection="column"
                        border={true}
                        borderStyle="rounded"
                        borderColor={c().border}
                        padding={1}
                      >
                        <text fg={c().text}>
                          <strong>All T3 Processes</strong>
                        </text>
                        <text fg={c().textMuted}>
                          {`Processes: ${tel().groups.allT3.processCount} · CPU: ${tel().groups.allT3.currentCpuPercent.toFixed(1)}% · RSS: ${formatBytes(tel().groups.allT3.currentRssBytes)} (peak ${formatBytes(tel().groups.allT3.peakRssBytes)})`}
                        </text>
                        <text fg={c().textMuted}>
                          {`Backend:   ${tel().groups.backend.processCount} proc · CPU: ${tel().groups.backend.currentCpuPercent.toFixed(1)}% · RSS: ${formatBytes(tel().groups.backend.currentRssBytes)}`}
                        </text>
                      </box>
                    </box>
                  )}
                </Show>
                <text fg={c().textMuted}>{`Config Dir: ${getT3TuiConfigDir()}`}</text>
                <text fg={c().textMuted}>{`State Dir:  ${getT3TuiStateDir()}`}</text>
                <text fg={c().textMuted}>
                  {`Mux Provider: ${ui.mux.name} (splits: ${ui.mux.capabilities.nativeSplits}, floats: ${ui.mux.capabilities.nativeFloats})`}
                </text>
              </Match>

              {/* ABOUT */}
              <Match when={section() === "about"}>
                <text fg={c().text}>
                  <strong>t3tui — Full-Parity Terminal UI for T3 Code</strong>
                </text>
                <text fg={c().textMuted}>{`Server URL:     ${ui.runtime.discovered?.httpBaseUrl ?? "disconnected"}`}</text>
                <text fg={c().textMuted}>{`Server Version: ${ui.activeServerConfig()?.environment.serverVersion ?? "unknown"}`}</text>
                <text fg={c().textMuted}>{`Runtime:        Bun ${Bun.version} · Effect-TS · OpenTUI Solid`}</text>
                <text fg={c().textMuted}>{`Multiplexer:    ${ui.mux.name} (${ui.surfaceManager.isNativeSplitMode ? "native split-pane" : "single-pane"})`}</text>
                <text fg={c().textMuted}>{`Active Theme:   ${ui.theme().label} (${ui.theme().appearance})`}</text>
              </Match>
            </Switch>
          </box>
        </scrollbox>
      </box>

      <KeyHintsBar
        hints={[
          { key: "j/k", label: "Section" },
          { key: "/", label: "Filter" },
          { key: "Alt+Shift+A", label: "Light/Dark" },
          { key: "Alt+W", label: "Close" },
        ]}
      />

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
