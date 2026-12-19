import { useKeyboard } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { ProjectId } from "@t3tools/contracts";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  formatRelativeTime,
  truncateText,
  useT3Ui,
} from "../context.tsx";
import { listAvailableThemes } from "../theme/palette.ts";

interface PickerEntry {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly detail?: string;
  readonly shortcut?: string;
  readonly onSelect: () => void | Promise<void>;
}

const EFFORT_LEVELS = [
  { id: "low", label: "Low", detail: "Fastest responses, minimal reasoning tokens" },
  { id: "medium", label: "Medium", detail: "Balanced speed & reasoning depth" },
  { id: "high", label: "High", detail: "Deep reasoning for complex engineering tasks" },
  { id: "xhigh", label: "Extra High (xhigh)", detail: "Maximum reasoning depth for hard problems" },
] as const;

export function OverlaySurface(props: { readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const mode = () => ui.appState.overlay();

  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [addProjectPath, setAddProjectPath] = createSignal(process.cwd());
  const [addProjectTitle, setAddProjectTitle] = createSignal("");

  // Reset search & selection whenever overlay mode changes
  createEffect(() => {
    const m = mode();
    setSelectedIdx(0);
    setQuery(m.kind === "command-palette" ? (m.initialQuery ?? "") : "");
  });

  const activeCwd = createMemo(
    () =>
      ui.activeThreadShell()?.thread.worktreePath ??
      ui.activeProject()?.project.workspaceRoot ??
      null,
  );

  // Live VCS refs query when Branch Picker is open
  const vcsRefsResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (mode().kind !== "branch-picker") return null;
      const envId = ui.primaryEnvId();
      const cwd = activeCwd();
      if (!envId || !cwd) return null;
      return ui.runtime.atoms.vcs.listRefs({ environmentId: envId, input: { cwd } });
    },
    AsyncResult.initial(),
  );

  // Live project content search when Content Search overlay is open
  const contentSearchResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (mode().kind !== "content-search") return null;
      const envId = ui.primaryEnvId();
      const cwd = activeCwd();
      const q = query().trim();
      if (!envId || !cwd || q.length < 2) return null;
      return ui.runtime.atoms.projectContentSearch({
        environmentId: envId,
        input: {
          cwd,
          query: q,
          limit: 40,
          caseSensitive: false,
          wholeWord: false,
          useRegex: false,
        },
      });
    },
    AsyncResult.initial(),
  );

  // Live workspace file search when File Picker is open
  const fileSearchResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      if (mode().kind !== "file-picker") return null;
      const envId = ui.primaryEnvId();
      const cwd = activeCwd();
      if (!envId || !cwd) return null;
      return ui.runtime.atoms.projects.searchEntries({
        environmentId: envId,
        input: { cwd, query: query().trim(), limit: 50 },
      });
    },
    AsyncResult.initial(),
  );

  // Live handoff options when Handoff modal is open
  const handoffOptionsResult = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const m = mode();
      if (m.kind !== "handoff") return null;
      return ui.runtime.atoms.handoff.options({
        environmentId: m.environmentId,
        input: { threadId: m.threadId },
      });
    },
    AsyncResult.initial(),
  );

  const close = () => {
    void ui.surfaceManager.closeOverlay();
  };

  const entries = createMemo<ReadonlyArray<PickerEntry>>(() => {
    const m = mode();
    const q = query().trim().toLowerCase();

    if (m.kind === "command-palette") {
      const actionsOnly = q.startsWith(">");
      const term = actionsOnly ? q.slice(1).trim() : q;

      const actions: PickerEntry[] = [
        { id: "act:new", group: "Actions", label: "New thread", shortcut: "Ctrl+N", onSelect: () => ui.dispatchCommand("chat.new") },
        { id: "act:diff", group: "Actions", label: "Toggle Diffs pane", shortcut: "Alt+D", onSelect: () => ui.dispatchCommand("diff.toggle") },
        { id: "act:files", group: "Actions", label: "Toggle Files explorer", shortcut: "Alt+F", onSelect: () => ui.dispatchCommand("files.toggle") },
        { id: "act:file-picker", group: "Actions", label: "Go to file…", shortcut: "Ctrl+P", onSelect: () => ui.surfaceManager.openOverlay({ kind: "file-picker" }) },
        { id: "act:content-search", group: "Actions", label: "Search project contents…", shortcut: "Alt+Shift+F", onSelect: () => ui.surfaceManager.openOverlay({ kind: "content-search" }) },
        { id: "act:term", group: "Actions", label: "Open Terminal", shortcut: "Ctrl+J", onSelect: () => ui.dispatchCommand("terminal.toggle") },
        { id: "act:details", group: "Actions", label: "Toggle Thread Details rail", shortcut: "Alt+I", onSelect: () => ui.dispatchCommand("threadPanel.toggle") },
        { id: "act:prs", group: "Views", label: "Pull Requests", shortcut: "Alt+Shift+P", onSelect: () => ui.dispatchCommand("pullRequests.open") },
        { id: "act:issues", group: "Views", label: "Issues (Linear / Jira / GitHub)", shortcut: "Alt+Shift+I", onSelect: () => ui.dispatchCommand("issues.open") },
        { id: "act:workflows", group: "Views", label: "Workflows", shortcut: "Alt+Shift+W", onSelect: () => ui.dispatchCommand("workflows.open") },
        { id: "act:usage", group: "Views", label: "Usage & Quotas", shortcut: "Ctrl+U", onSelect: () => ui.dispatchCommand("usage.open") },
        { id: "act:preview", group: "Views", label: "Preview & Media", shortcut: "Alt+V", onSelect: () => ui.dispatchCommand("preview.toggle") },
        { id: "act:connections", group: "Views", label: "Connections & Peer Links", shortcut: "Alt+Shift+C", onSelect: () => ui.dispatchCommand("connections.open") },
        { id: "act:scheduled", group: "Views", label: "Scheduled Tasks", onSelect: () => ui.dispatchCommand("scheduledTasks.open") },
        { id: "act:settings", group: "Views", label: "Open Settings", shortcut: "Alt+,", onSelect: () => ui.dispatchCommand("settings.open") },
        { id: "act:model", group: "Composer", label: "Switch Model / Provider…", shortcut: "Alt+M", onSelect: () => ui.surfaceManager.openOverlay({ kind: "model-picker" }) },
        { id: "act:effort", group: "Composer", label: "Change Effort / Thinking…", shortcut: "Alt+E", onSelect: () => ui.surfaceManager.openOverlay({ kind: "effort-picker" }) },
        { id: "act:mode", group: "Composer", label: "Cycle Permission Mode", shortcut: "Alt+A", onSelect: () => ui.dispatchCommand("composer.mode") },
        { id: "act:worktree", group: "Composer", label: "Toggle Local / Worktree mode", shortcut: "Alt+X", onSelect: () => ui.dispatchCommand("composer.workspace") },
        { id: "act:branch", group: "Composer", label: "Pick Branch / Base Ref…", shortcut: "Alt+G", onSelect: () => ui.surfaceManager.openOverlay({ kind: "branch-picker" }) },
        { id: "act:stash", group: "Composer", label: "Browse Prompt Stashes…", shortcut: "Ctrl+S", onSelect: () => ui.surfaceManager.openOverlay({ kind: "stash-picker" }) },
        { id: "act:theme", group: "Appearance", label: "Change Theme…", onSelect: () => ui.surfaceManager.openOverlay({ kind: "theme-picker" }) },
        { id: "act:appearance", group: "Appearance", label: "Toggle Light / Dark appearance", shortcut: "Alt+Shift+A", onSelect: () => ui.dispatchCommand("appearance.cycle") },
        { id: "act:nerd-fonts", group: "Appearance", label: `Toggle Nerd Font Icons (${ui.appState.tuiSettings().nerdFontIcons ? "ON" : "OFF"})`, onSelect: () => ui.dispatchCommand("nerdFonts.toggle") },
        { id: "act:add-proj", group: "Projects", label: "Add Project…", onSelect: () => ui.surfaceManager.openOverlay({ kind: "add-project" }) },
        { id: "act:focus", group: "Session", label: "Focus Next Pane", shortcut: "F6", onSelect: () => ui.dispatchCommand("workspace.focusNext") },
        { id: "act:reopen", group: "Session", label: "Reopen Closed View", shortcut: "Alt+Shift+T", onSelect: () => ui.dispatchCommand("view.reopenClosed") },
        { id: "act:detach", group: "Session", label: "Detach Session (keep daemon warm)", shortcut: "Ctrl+Shift+Q", onSelect: () => ui.dispatchCommand("session.detach") },
        { id: "act:quit", group: "Session", label: "Quit t3tui Session (close all panes)", shortcut: "Ctrl+Q", onSelect: () => ui.dispatchCommand("session.quit") },
      ];

      const threads: PickerEntry[] = actionsOnly
        ? []
        : ui
            .allThreads()
            .slice(0, term ? 60 : 12)
            .map((t) => ({
              id: `th:${t.thread.id}`,
              group: "Threads",
              label: t.thread.title,
              detail: `${t.project?.title ?? ""} · ${formatRelativeTime(t.thread.updatedAt)}`,
              onSelect: () => {
                ui.appState.selectThread(t.environmentId, t.thread.id);
              },
            }));

      const projects: PickerEntry[] = actionsOnly
        ? []
        : ui.allProjects().map((p) => ({
            id: `pr:${p.project.id}`,
            group: "Projects",
            label: `Filter: ${p.project.title}`,
            detail: p.project.workspaceRoot,
            onSelect: () => {
              ui.appState.setSelectedProjectId(p.project.id);
            },
          }));

      const combined = [...actions, ...threads, ...projects];
      if (!term) return combined.slice(0, 30);
      return combined
        .filter(
          (e) =>
            e.label.toLowerCase().includes(term) ||
            (e.detail?.toLowerCase().includes(term) ?? false) ||
            e.group.toLowerCase().includes(term),
        )
        .slice(0, 40);
    }

    if (m.kind === "model-picker") {
      const currentInstance =
        ui.appState.selectedProvider() ?? ui.activeThreadShell()?.thread.modelSelection?.instanceId;
      const currentModel =
        ui.appState.selectedModel() ?? ui.activeThreadShell()?.thread.modelSelection?.model;
      const providers = [...(ui.activeServerConfig()?.providers ?? [])].sort((a, b) => {
        const aCurrent = a.instanceId === currentInstance ? 4 : 0;
        const bCurrent = b.instanceId === currentInstance ? 4 : 0;
        const aScore = aCurrent + (a.enabled ? 2 : 0) + (a.status === "ready" ? 1 : 0);
        const bScore = bCurrent + (b.enabled ? 2 : 0) + (b.status === "ready" ? 1 : 0);
        return bScore - aScore;
      });
      const list: PickerEntry[] = [];
      for (const provider of providers) {
        // Hide disabled providers unless user explicitly searches for them
        if (!provider.enabled && !q) continue;
        const providerLabel = provider.displayName ?? provider.driver;
        for (const model of provider.models) {
          if (
            q &&
            !model.name.toLowerCase().includes(q) &&
            !model.slug.toLowerCase().includes(q) &&
            !providerLabel.toLowerCase().includes(q)
          ) {
            continue;
          }
          const isCurrent =
            provider.instanceId === currentInstance && model.slug === currentModel;
          list.push({
            id: `${provider.instanceId}:${model.slug}`,
            group: `${providerLabel}${provider.enabled ? "" : " (disabled)"}`,
            label: `${isCurrent ? `${ui.icons().done} ` : ""}${model.name || model.slug}`,
            detail: model.slug,
            onSelect: () => {
              ui.appState.setSelectedProvider(provider.instanceId);
              ui.appState.setSelectedModel(model.slug);
              const t = ui.activeThreadShell();
              if (t) {
                void runAtomCommand(
                  ui.runtime.registry,
                  ui.runtime.atoms.threadCommands.setModelSelection,
                  {
                    environmentId: t.environmentId,
                    input: {
                      threadId: t.thread.id,
                      modelSelection: {
                        instanceId: provider.instanceId,
                        model: model.slug,
                      },
                    },
                  },
                );
              }
              ui.appState.pushToast(`Model: ${model.name || model.slug}`, "success");
            },
          });
        }
      }
      return list.slice(0, 60);
    }

    if (m.kind === "effort-picker") {
      return EFFORT_LEVELS.filter(
        (e) => !q || e.label.toLowerCase().includes(q) || e.detail.toLowerCase().includes(q),
      ).map((e) => ({
        id: e.id,
        group: "Reasoning Effort",
        label: e.label,
        detail: e.detail,
        onSelect: () => {
          ui.appState.setSelectedEffort(e.id);
          ui.appState.pushToast(`Effort: ${e.label}`, "success");
        },
      }));
    }

    if (m.kind === "theme-picker") {
      const custom: ThemeDefinition[] = (ui.activeServerConfig()?.environmentThemes ?? [])
        .filter((et) => et.colors !== undefined)
        .map((et) => ({
          id: et.id,
          label: et.name,
          appearance: et.appearance,
          colors: et.colors as ThemeDefinition["colors"],
          variants: et.variants as ThemeDefinition["variants"],
        }));
      return listAvailableThemes(custom)
        .filter((t) => !q || t.label.toLowerCase().includes(q) || t.id.toLowerCase().includes(q))
        .map((t) => ({
          id: t.id,
          group: "Themes",
          label: `${ui.icons().palette} ${t.label}${ui.appState.preferences().themeId === t.id ? ` ${ui.icons().done}` : ""}`,
          detail: t.id,
          onSelect: () => {
            ui.appState.updatePreferences({ themeId: t.id });
            ui.appState.pushToast(`Theme: ${t.label}`, "success");
          },
        }));
    }

    if (m.kind === "stash-picker") {
      return ui.appState
        .stashes()
        .filter((s) => !q || s.text.toLowerCase().includes(q))
        .map((s) => ({
          id: s.id,
          group: "Stashed Prompts",
          label: truncateText(s.text.replace(/\s+/g, " "), 58),
          detail: formatRelativeTime(s.createdAt),
          onSelect: () => {
            const key = ui.activeThreadShell()?.thread.id ?? ui.appState.activeDraft()?.draftId ?? "global";
            ui.appState.setDraftText(key, s.text);
            ui.appState.setStashes((prev) => prev.filter((x) => x.id !== s.id));
            ui.appState.pushToast("Restored stashed prompt", "success");
          },
        }));
    }

    if (m.kind === "branch-picker") {
      const res = vcsRefsResult();
      const refs = res._tag === "Success" ? res.value.refs : [];
      return refs
        .filter((r) => !q || r.name.toLowerCase().includes(q))
        .slice(0, 50)
        .map((r) => ({
          id: `${r.isRemote ? "remote" : "local"}:${r.name}`,
          group: r.isRemote ? "Remote Branches" : "Local Branches",
          label: `${r.current ? `${ui.icons().pinned} ` : `${ui.icons().branch} `}${r.name}`,
          detail: r.isRemote ? (r.remoteName ?? "remote") : r.isDefault ? "default" : "local",
          onSelect: () => {
            ui.appState.setBaseBranch(r.name);
            ui.appState.pushToast(`Branch: ${r.name}`, "success");
          },
        }));
    }

    if (m.kind === "file-picker") {
      const res = fileSearchResult();
      const items = res._tag === "Success" ? res.value.entries : [];
      return items.map((entry) => ({
        id: entry.path,
        group: entry.kind === "directory" ? "Directories" : "Files",
        label: `${ui.fileIcon(entry.path, entry.kind === "directory")} ${entry.path}`.trim(),
        onSelect: async () => {
          ui.appState.setSelectedFilePath(entry.path);
          await ui.surfaceManager.openSurface("files");
        },
      }));
    }

    if (m.kind === "content-search") {
      const res = contentSearchResult();
      const matches = res._tag === "Success" ? res.value.matches : [];
      return matches.map((match, idx) => ({
        id: `${match.path}:${match.lineNumber}:${idx}`,
        group: `${ui.fileIcon(match.path)} ${match.path}`.trim(),
        label: `L${match.lineNumber}: ${truncateText(match.lineContent.trim(), 70)}`,
        onSelect: async () => {
          ui.appState.setSelectedFilePath(match.path);
          await ui.surfaceManager.openSurface("files");
        },
      }));
    }

    if (m.kind === "thread-context-menu") {
      const target = ui
        .allThreads()
        .find((t) => t.environmentId === m.environmentId && t.thread.id === m.threadId);
      if (!target) return [];
      const { environmentId, thread } = target;
      const settled = Boolean(thread.settledAt || thread.settledOverride === "settled");
      const pinned = Boolean(thread.pinnedAt);
      return [
        {
          id: "ctx:split",
          group: "Open",
          label: "Open in Native Split Pane",
          onSelect: () =>
            void ui.surfaceManager.openSurface("thread", {
              params: { environmentId, threadId: thread.id },
              title: truncateText(thread.title, 28),
            }),
        },
        {
          id: "ctx:pin",
          group: "Status",
          label: pinned ? "Unpin thread" : "Pin thread",
          onSelect: () =>
            void runAtomCommand(
              ui.runtime.registry,
              pinned ? ui.runtime.atoms.threadCommands.unpin : ui.runtime.atoms.threadCommands.pin,
              { environmentId, input: { threadId: thread.id } },
            ),
        },
        {
          id: "ctx:settle",
          group: "Status",
          label: settled ? "Un-settle thread" : "Settle thread",
          onSelect: () =>
            void runAtomCommand(
              ui.runtime.registry,
              settled ? ui.runtime.atoms.threadCommands.unsettle : ui.runtime.atoms.threadCommands.settle,
              {
                environmentId,
                input: settled ? { threadId: thread.id, reason: "user" as const } : { threadId: thread.id },
              } as never,
            ),
        },
        {
          id: "ctx:snooze-1h",
          group: "Snooze",
          label: "Snooze for 1 hour",
          onSelect: () =>
            void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.snooze, {
              environmentId,
              input: { threadId: thread.id, snoozedUntil: new Date(Date.now() + 3600_000).toISOString() },
            }),
        },
        {
          id: "ctx:snooze-tmrw",
          group: "Snooze",
          label: "Snooze until tomorrow",
          onSelect: () =>
            void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.snooze, {
              environmentId,
              input: { threadId: thread.id, snoozedUntil: new Date(Date.now() + 86400_000).toISOString() },
            }),
        },
        {
          id: "ctx:regen",
          group: "Organize",
          label: "Regenerate title",
          onSelect: () =>
            void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.regenerateTitle, {
              environmentId,
              input: { threadId: thread.id },
            }),
        },
        {
          id: "ctx:handoff",
          group: "Transfer",
          label: "Hand off to another machine…",
          onSelect: () =>
            void ui.surfaceManager.openOverlay({
              kind: "handoff",
              environmentId,
              threadId: thread.id,
            }),
        },
        {
          id: "ctx:copy-id",
          group: "Copy",
          label: "Copy Thread ID",
          detail: thread.id,
          onSelect: () => ui.copyToClipboard(thread.id, "Copied thread ID"),
        },
        ...(thread.branch
          ? [
              {
                id: "ctx:copy-branch",
                group: "Copy",
                label: "Copy Branch Name",
                detail: thread.branch,
                onSelect: () => ui.copyToClipboard(thread.branch!, "Copied branch"),
              },
            ]
          : []),
        {
          id: "ctx:archive",
          group: "Remove",
          label: "Archive thread",
          onSelect: () =>
            void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.archive, {
              environmentId,
              input: { threadId: thread.id },
            }),
        },
        {
          id: "ctx:delete",
          group: "Remove",
          label: "Delete thread…",
          onSelect: () =>
            void ui.surfaceManager.openOverlay({
              kind: "confirm",
              title: "Delete Thread",
              message: `Delete "${truncateText(thread.title, 44)}"?`,
              confirmLabel: "Delete",
              onConfirm: () => {
                void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.delete, {
                  environmentId,
                  input: { threadId: thread.id },
                });
              },
            }),
        },
      ];
    }

    if (m.kind === "handoff") {
      const res = handoffOptionsResult();
      const targets = res._tag === "Success" ? res.value.options : [];
      return targets.map((t) => ({
        id: t.environmentId,
        group: "Linked Environments",
        label: t.label,
        detail: t.reason ?? (t.projectId ? "Matching project ready" : "Select project on target"),
        onSelect: async () => {
          await runAtomCommand(ui.runtime.registry, ui.runtime.atoms.handoff.start, {
            environmentId: m.environmentId,
            input: {
              threadId: m.threadId,
              targetEnvironmentId: t.environmentId,
              ...(t.projectId ? { targetProjectId: t.projectId } : {}),
            } as never,
          });
          ui.appState.pushToast(`Handoff started to ${t.label}`, "success");
        },
      }));
    }

    return [];
  });

  createEffect(() => {
    const len = entries().length;
    if (len > 0 && selectedIdx() >= len) {
      setSelectedIdx(len - 1);
    }
  });

  useKeyboard((key) => {
    const m = mode();
    if (m.kind === "none") return;

    if (key.name === "escape") {
      key.preventDefault();
      close();
      return;
    }

    if (m.kind === "confirm") {
      if (key.name === "return" || key.name === "y") {
        key.preventDefault();
        close();
        m.onConfirm();
      } else if (key.name === "n") {
        key.preventDefault();
        close();
      }
      return;
    }

    if (m.kind === "add-project") {
      if (key.name === "return") {
        key.preventDefault();
        const envId = ui.primaryEnvId();
        const root = addProjectPath().trim();
        if (envId && root) {
          const title = addProjectTitle().trim() || root.split("/").filter(Boolean).pop() || "Project";
          void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.projects.create, {
            environmentId: envId,
            input: {
              projectId: ProjectId.make(crypto.randomUUID()),
              title,
              workspaceRoot: root,
            },
          });
          ui.appState.pushToast(`Added project ${title}`, "success");
        }
        close();
      }
      return;
    }

    const list = entries();
    if (key.name === "down" || (key.ctrl && key.name === "n")) {
      key.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => (i + 1) % list.length);
      return;
    }
    if (key.name === "up" || (key.ctrl && key.name === "p")) {
      key.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => (i - 1 + list.length) % list.length);
      return;
    }
    if (key.name === "return") {
      key.preventDefault();
      const chosen = list[selectedIdx()];
      if (chosen) {
        const res = chosen.onSelect();
        // Keep open if action switched into another overlay mode, else close
        if (mode().kind === m.kind) {
          Promise.resolve(res).finally(() => {
            if (mode().kind === m.kind) close();
          });
        }
      }
    }
  });

  const titleForMode = () => {
    switch (mode().kind) {
      case "command-palette":
        return "Command Palette (type `>` for actions only)";
      case "file-picker":
        return "Go to File";
      case "content-search":
        return "Search Project Contents";
      case "model-picker":
        return "Select Model & Provider";
      case "effort-picker":
        return "Select Reasoning Effort";
      case "branch-picker":
        return "Select Branch / Base Ref";
      case "stash-picker":
        return "Prompt Stash";
      case "theme-picker":
        return "Select Theme";
      case "thread-context-menu":
        return "Thread Actions";
      case "handoff":
        return "Hand Off Thread";
      case "add-project":
        return "Add Project";
      case "confirm": {
        const m = mode();
        return m.kind === "confirm" ? m.title : "Confirm";
      }
      default:
        return "";
    }
  };

  return (
    <Show when={mode().kind !== "none"}>
      <box
        position={props.standalone ? "relative" : "absolute"}
        left={props.standalone ? 0 : "12%"}
        top={props.standalone ? 0 : "10%"}
        width={props.standalone ? "100%" : "76%"}
        height={props.standalone ? "100%" : "76%"}
        zIndex={80}
        flexDirection="column"
        border={true}
        borderStyle="rounded"
        borderColor={c().accent}
        backgroundColor={c().surfaceOverlay}
      >
        {/* Overlay Title Bar */}
        <box
          flexDirection="row"
          justifyContent="space-between"
          height={1}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={c().toolbar}
        >
          <text fg={c().accent}>
            <strong>{titleForMode()}</strong>
          </text>
          <text fg={c().textMuted} onMouseDown={close}>
            [Esc]
          </text>
        </box>

        {/* Confirm Modal */}
        <Show when={mode().kind === "confirm"}>
          {(() => {
            const m = () => mode() as Extract<ReturnType<typeof mode>, { kind: "confirm" }>;
            return (
              <box flexDirection="column" padding={2} gap={2}>
                <text fg={c().text}>{m().message}</text>
                <box flexDirection="row" gap={3}>
                  <text
                    fg={c().error}
                    onMouseDown={() => {
                      const fn = m().onConfirm;
                      close();
                      fn();
                    }}
                  >
                    <strong>{`[Enter/y] ${m().confirmLabel ?? "Confirm"}`}</strong>
                  </text>
                  <text fg={c().textMuted} onMouseDown={close}>
                    [Esc/n] Cancel
                  </text>
                </box>
              </box>
            );
          })()}
        </Show>

        {/* Add Project Modal */}
        <Show when={mode().kind === "add-project"}>
          <box flexDirection="column" padding={2} gap={1}>
            <text fg={c().textMuted}>Workspace directory path:</text>
            <input
              focused={true}
              value={addProjectPath()}
              onInput={(v) => setAddProjectPath(v)}
              width="100%"
              textColor={c().text}
              backgroundColor={c().surface}
            />
            <text fg={c().textMuted}>Optional display title:</text>
            <input
              value={addProjectTitle()}
              onInput={(v) => setAddProjectTitle(v)}
              placeholder="(defaults to folder name)"
              width="100%"
              textColor={c().text}
              backgroundColor={c().surface}
            />
            <text fg={c().accent}>Press Enter to add project · Esc to cancel</text>
          </box>
        </Show>

        {/* Standard Searchable Fuzzy Picker Body */}
        <Show when={mode().kind !== "confirm" && mode().kind !== "add-project"}>
          <box
            flexDirection="row"
            alignItems="center"
            height={2}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={c().surface}
            border={["bottom"]}
            borderColor={c().border}
          >
            <text fg={c().accent} flexShrink={0}>
              {`${ui.icons().search} `}
            </text>
            <input
              focused={true}
              value={query()}
              placeholder="Type to filter…"
              onInput={(v) => {
                setQuery(v);
                setSelectedIdx(0);
              }}
              width="100%"
              textColor={c().text}
              backgroundColor={c().surface}
            />
          </box>

          <scrollbox
            flexGrow={1}
            width="100%"
            scrollX={false}
            horizontalScrollbarOptions={{ visible: false }}
            verticalScrollbarOptions={{ visible: true }}
          >
            <Show
              when={entries().length > 0}
              fallback={
                <box padding={2}>
                  <text fg={c().textMuted}>
                    {mode().kind === "content-search" && query().trim().length < 2
                      ? "Type at least 2 characters to search across project files…"
                      : "No matching items."}
                  </text>
                </box>
              }
            >
              <For each={entries()}>
                {(entry, idx) => {
                  const active = () => selectedIdx() === idx();
                  return (
                    <box
                      flexDirection="row"
                      justifyContent="space-between"
                      width="100%"
                      height={1}
                      paddingLeft={1}
                      paddingRight={1}
                      backgroundColor={active() ? c().sidebarRowActive : undefined}
                      onMouseDown={() => {
                        setSelectedIdx(idx());
                        const prevKind = mode().kind;
                        const res = entry.onSelect();
                        Promise.resolve(res).finally(() => {
                          if (mode().kind === prevKind) close();
                        });
                      }}
                    >
                      <box flexDirection="row" gap={1} flexShrink={1}>
                        <text fg={active() ? c().accent : c().textMuted}>
                          {active() ? ui.icons().cursor : " "}
                        </text>
                        <text fg={c().textMuted}>{`[${entry.group}]`}</text>
                        <text fg={c().text}>
                          {active() ? <strong>{entry.label}</strong> : entry.label}
                        </text>
                      </box>
                      <box flexDirection="row" gap={2}>
                        <Show when={entry.detail}>
                          <text fg={c().textMuted}>{truncateText(entry.detail!, 30)}</text>
                        </Show>
                        <Show when={entry.shortcut}>
                          <text fg={c().accent}>{entry.shortcut}</text>
                        </Show>
                      </box>
                    </box>
                  );
                }}
              </For>
            </Show>
          </scrollbox>

          <box
            flexDirection="row"
            justifyContent="space-between"
            height={1}
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            backgroundColor={c().chrome}
          >
            <text fg={c().textMuted}>↑↓ Navigate · Enter Select · &gt; Actions · Esc Close</text>
            <text fg={c().textMuted}>{`${entries().length} item(s)`}</text>
          </box>
        </Show>
      </box>
    </Show>
  );
}
