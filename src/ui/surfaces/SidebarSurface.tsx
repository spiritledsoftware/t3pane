import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { threadGroupCollapsed } from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadListSection } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, OrchestrationProjectShell, ScopedThreadRef } from "@t3tools/contracts";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import {
  formatDuration,
  formatRelativeTime,
  toneColor,
  truncateText,
  useSurfaceKeyContext,
  useT3Ui,
  type ScopedThread,
} from "../context.tsx";
import { ToastStack, useElapsedClock, useSpinnerFrame } from "../components/Primitives.tsx";
import {
  computeNextSnoozeWakeDelayMs,
  partitionSidebarThreads,
  resolveArchiveActionState,
  resolveNextSnoozeWakeAt,
  resolveSidebarRowTimeDescriptor,
  resolveSnoozeActionState,
  resolveThreadPullRequestSummary,
  sidebarGroupCollapseKey,
  sortBoringFolderThreads,
  type PresentedSidebarThread,
} from "../../state/sidebarThreads.ts";
import {
  formatThreadStatusBadge,
  isThreadActiveTriage,
  isThreadSettled,
  isThreadStatusSpinning,
  presentThreadForStatus,
  resolveThreadStatusKind,
  shouldShowSidebarStatusLabel,
} from "../../state/threadStatus.ts";
import { filterListedThreads, resolveListedAncestorRef } from "../../state/threadVisibility.ts";

type SidebarRow =
  | { readonly kind: "header"; readonly id: string; readonly label: string; readonly count: number; readonly expanded: boolean; readonly toggle: () => void }
  | { readonly kind: "group"; readonly id: string; readonly name: string; readonly count: number; readonly expanded: boolean; readonly toggle: () => void }
  | { readonly kind: "project-folder"; readonly id: string; readonly project: OrchestrationProjectShell; readonly envId: EnvironmentId; readonly count: number; readonly expanded: boolean; readonly toggle: () => void }
  | { readonly kind: "draft"; readonly id: string; readonly title: string; readonly subtitle: string }
  | { readonly kind: "thread"; readonly id: string; readonly item: ScopedThread; readonly presented: EnvironmentThreadShell; readonly indent: number; readonly jumpIndex?: number }
  | { readonly kind: "load-more-settled"; readonly id: string; readonly remaining: number };

export function SidebarSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  const isFocused = () => props.standalone || props.focused === true;

  const [searchFocused, setSearchFocused] = createSignal(false);
  const [triageFilter, setTriageFilter] = createSignal<"all" | "inbox" | "active">("all");
  const [renamingThread, setRenamingThread] = createSignal<ScopedThreadRef | null>(null);
  const [renameDraft, setRenameDraft] = createSignal("");
  const [cursorIndex, setCursorIndex] = createSignal(0);
  const [snoozeWakeClock, setSnoozeWakeClock] = createSignal(Date.now());

  useSurfaceKeyContext("sidebar", () => ({
    active: isFocused(),
    sidebarFocus: isFocused(),
    editableFocus: isFocused() && (searchFocused() || renamingThread() !== null),
  }));

  // React to global `gg` scroll-top command (surface-scoped)
  let lastScrollSeq = untrack(() => ui.appState.threadCommand()?.seq ?? 0);
  createEffect(() => {
    const cmd = ui.appState.threadCommand();
    if (!cmd || cmd.seq === lastScrollSeq || cmd.kind !== "scrollTop") return;
    lastScrollSeq = cmd.seq;
    if (cmd.targetSurfaceId !== ui.surface.id || !isFocused() || searchFocused() || renamingThread() !== null) {
      return;
    }
    ui.appState.consumeThreadCommand(cmd.seq);
    setCursorIndex(0);
  });

  const activeListedRef = createMemo(
    () => {
      const sel = ui.appState.activeThread();
      return sel
        ? resolveListedAncestorRef(sel, ui.allThreads(), {
            environmentId: ui.appState.selectedEnvFilter(),
            projectId: ui.appState.selectedProjectId(),
          })
        : null;
    },
    null,
    {
      equals: (a, b) => a?.environmentId === b?.environmentId && a?.threadId === b?.threadId,
    },
  );

  const scopedListedThreads = createMemo<ReadonlyArray<ScopedThread>>(() =>
    filterListedThreads(ui.allThreads(), {
      environmentId: ui.appState.selectedEnvFilter(),
      projectId: ui.appState.selectedProjectId(),
    }),
  );

  // One-shot wake timer mirroring T3 Code's useSnoozeWakeClock: zero idle timers when nothing is snoozed.
  const nextSnoozeWakeAt = createMemo(() =>
    resolveNextSnoozeWakeAt(scopedListedThreads(), {
      context: ui.threadStatusContext(),
      nowMs: Math.max(Date.now(), snoozeWakeClock()),
    }),
  );
  createEffect(() => {
    const delay = computeNextSnoozeWakeDelayMs(
      nextSnoozeWakeAt(),
      Math.max(Date.now(), snoozeWakeClock()),
    );
    if (delay === null) return;
    const timer = setTimeout(() => {
      setSnoozeWakeClock(Date.now());
    }, delay);
    onCleanup(() => clearTimeout(timer));
  });

  const filteredThreads = createMemo<ReadonlyArray<ScopedThread>>(() => {
    const query = ui.appState.sidebarSearch().trim().toLowerCase();
    const triage = triageFilter();
    const statusCtx = ui.threadStatusContext();
    const nowMs = Math.max(Date.now(), snoozeWakeClock());
    const nowIso = new Date(nowMs).toISOString();

    return scopedListedThreads().filter((entry) => {
      if (triage === "inbox") {
        const settled = isThreadSettled(entry.thread);
        const snoozed = effectiveSnoozed(
          presentThreadForStatus(entry.thread, {
            environmentId: entry.environmentId,
            context: statusCtx,
          }),
          { now: nowIso },
        );
        if (settled || snoozed) return false;
      } else if (triage === "active") {
        const presented = presentThreadForStatus(entry.thread, {
          environmentId: entry.environmentId,
          context: statusCtx,
        });
        if (!isThreadActiveTriage(presented, nowMs)) return false;
      }
      if (query) {
        const title = entry.thread.title.toLowerCase();
        const proj = entry.project?.title.toLowerCase() ?? "";
        const branch = entry.thread.branch?.toLowerCase() ?? "";
        const preview = entry.thread.latestVisibleMessage?.text.toLowerCase() ?? "";
        return (
          title.includes(query) ||
          proj.includes(query) ||
          branch.includes(query) ||
          preview.includes(query)
        );
      }
      return true;
    });
  });

  const liveTimerState = createMemo(() => {
    const statusCtx = ui.threadStatusContext();
    const nowMs = Math.max(Date.now(), snoozeWakeClock());
    let hasSpinning = false;
    let hasWaiting = false;
    for (const t of filteredThreads()) {
      const kind = resolveThreadStatusKind(
        presentThreadForStatus(t.thread, {
          environmentId: t.environmentId,
          context: statusCtx,
        }),
        nowMs,
      );
      if (isThreadStatusSpinning(kind)) {
        hasSpinning = true;
        break;
      }
      if (kind === "waiting") {
        hasWaiting = true;
      }
    }
    return { hasSpinning, hasLiveDuration: hasSpinning || hasWaiting };
  });
  const spinner = useSpinnerFrame(() => liveTimerState().hasSpinning);
  const nowClock = useElapsedClock(() => liveTimerState().hasLiveDuration);

  const rows = createMemo<ReadonlyArray<SidebarRow>>(() => {
    const prefs = ui.appState.preferences();
    const list = filteredThreads();
    const out: SidebarRow[] = [];
    let jumpCounter = 0;

    const draft = ui.appState.activeDraft();
    if (draft) {
      const proj = ui.allProjects().find((p) => p.project.id === draft.projectId);
      out.push({
        kind: "draft",
        id: `draft:${draft.draftId}`,
        title: "New thread (draft)",
        subtitle: proj?.project.title ?? "No project",
      });
    }

    const nowMs = Math.max(Date.now(), snoozeWakeClock());
    const statusCtx = ui.threadStatusContext();

    if (prefs.boringSidebar) {
      // Boring mode: group all threads directly under collapsible Project Folders (scoped by env)
      const byProj = new Map<
        string,
        { key: string; project: OrchestrationProjectShell; envId: EnvironmentId; envLabel: string; items: ScopedThread[] }
      >();
      const envFilter = ui.appState.selectedEnvFilter();
      for (const proj of ui.allProjects()) {
        if (envFilter && proj.environmentId !== envFilter) continue;
        const key = `${proj.environmentId}:${proj.project.id}`;
        byProj.set(key, {
          key,
          project: proj.project,
          envId: proj.environmentId,
          envLabel: proj.environmentLabel,
          items: [],
        });
      }
      for (const item of list) {
        const key = `${item.environmentId}:${item.thread.projectId}`;
        const bucket = byProj.get(key);
        if (bucket) bucket.items.push(item);
      }

      const collapsed = ui.appState.collapsedProjects();
      for (const bucket of byProj.values()) {
        if (bucket.items.length === 0 && ui.appState.sidebarSearch().trim().length > 0) continue;
        const expanded = !collapsed.has(bucket.key);
        out.push({
          kind: "project-folder",
          id: `proj:${bucket.key}`,
          project: bucket.project,
          envId: bucket.envId,
          count: bucket.items.length,
          expanded,
          toggle: () => {
            ui.appState.setCollapsedProjects((prev) => {
              const next = new Set(prev);
              if (next.has(bucket.key)) next.delete(bucket.key);
              else next.add(bucket.key);
              return next;
            });
          },
        });
        if (expanded) {
          const sortedBucket = sortBoringFolderThreads(bucket.items, statusCtx);
          for (const { item, presented } of sortedBucket.slice(0, 20)) {
            out.push({
              kind: "thread",
              id: `t:${item.environmentId}:${item.thread.id}`,
              item,
              presented,
              indent: 1,
              jumpIndex: jumpCounter < 9 ? ++jumpCounter : undefined,
            });
          }
        }
      }
      return out;
    }

    // Stock T3 Code Inbox shelves: Pinned -> Active (with Thread Groups) -> Working -> Snoozed -> Settled
    const partition = partitionSidebarThreads(list, {
      context: statusCtx,
      nowMs,
      boringSidebar: false,
    });
    const collapsedGroups = ui.appState.collapsedGroups();

    const appendGroupedSection = (
      section: ThreadListSection,
      entries: ReadonlyArray<PresentedSidebarThread<ScopedThread>>,
      assignJumpIndex: boolean,
    ) => {
      let i = 0;
      while (i < entries.length) {
        const entry = entries[i]!;
        const group = entry.item.thread.group;
        if (!group) {
          out.push({
            kind: "thread",
            id: `t:${entry.item.environmentId}:${entry.item.thread.id}`,
            item: entry.item,
            presented: entry.presented,
            indent: 0,
            jumpIndex: assignJumpIndex && jumpCounter < 9 ? ++jumpCounter : undefined,
          });
          i += 1;
          continue;
        }
        let end = i + 1;
        while (end < entries.length && entries[end]!.item.thread.group?.id === group.id) {
          end += 1;
        }
        const members = entries.slice(i, end);
        const expanded = !threadGroupCollapsed(section, group.id, collapsedGroups);
        const collapseKey = sidebarGroupCollapseKey(section, group.id);
        out.push({
          kind: "group",
          id: `grp:${section}:${group.id}`,
          name: group.name,
          count: members.length,
          expanded,
          toggle: () => {
            ui.appState.setCollapsedGroups((prev) => {
              const next = new Set(prev);
              if (next.has(collapseKey)) next.delete(collapseKey);
              else next.add(collapseKey);
              return next;
            });
          },
        });
        if (expanded) {
          for (const member of members) {
            out.push({
              kind: "thread",
              id: `t:${member.item.environmentId}:${member.item.thread.id}`,
              item: member.item,
              presented: member.presented,
              indent: 1,
              jumpIndex: assignJumpIndex && jumpCounter < 9 ? ++jumpCounter : undefined,
            });
          }
        }
        i = end;
      }
    };

    if (partition.pinned.length > 0) {
      out.push({
        kind: "header",
        id: "hdr:pinned",
        label: "Pinned",
        count: partition.pinned.length,
        expanded: true,
        toggle: () => {},
      });
      appendGroupedSection("pinned", partition.pinned, true);
    }

    appendGroupedSection("active", partition.active, true);

    // Working shelf
    if (partition.working.length > 0) {
      out.push({
        kind: "header",
        id: "hdr:working",
        label: "Working",
        count: partition.working.length,
        expanded: prefs.workingExpanded,
        toggle: () => ui.appState.updatePreferences({ workingExpanded: !prefs.workingExpanded }),
      });
      if (prefs.workingExpanded) {
        for (const { item, presented } of partition.working) {
          out.push({
            kind: "thread",
            id: `t:${item.environmentId}:${item.thread.id}`,
            item,
            presented,
            indent: 0,
            jumpIndex: jumpCounter < 9 ? ++jumpCounter : undefined,
          });
        }
      }
    }

    // Snoozed shelf
    if (partition.snoozed.length > 0) {
      out.push({
        kind: "header",
        id: "hdr:snoozed",
        label: "Snoozed",
        count: partition.snoozed.length,
        expanded: prefs.snoozedExpanded,
        toggle: () => ui.appState.updatePreferences({ snoozedExpanded: !prefs.snoozedExpanded }),
      });
      if (prefs.snoozedExpanded) {
        for (const { item, presented } of partition.snoozed) {
          out.push({
            kind: "thread",
            id: `t:${item.environmentId}:${item.thread.id}`,
            item,
            presented,
            indent: 0,
          });
        }
      }
    }

    // Settled shelf
    if (partition.settled.length > 0) {
      out.push({
        kind: "header",
        id: "hdr:settled",
        label: "Settled",
        count: partition.settled.length,
        expanded: prefs.settledExpanded,
        toggle: () => ui.appState.updatePreferences({ settledExpanded: !prefs.settledExpanded }),
      });
      if (prefs.settledExpanded) {
        const limit = ui.appState.settledVisibleCount();
        for (const { item, presented } of partition.settled.slice(0, limit)) {
          out.push({
            kind: "thread",
            id: `t:${item.environmentId}:${item.thread.id}`,
            item,
            presented,
            indent: 0,
          });
        }
        if (partition.settled.length > limit) {
          out.push({
            kind: "load-more-settled",
            id: "more:settled",
            remaining: partition.settled.length - limit,
          });
        }
      }
    }

    return out;
  });

  createEffect(() => {
    const len = rows().length;
    if (len > 0 && cursorIndex() >= len) {
      setCursorIndex(len - 1);
    }
  });

  const selectedRow = () => rows()[cursorIndex()];

  const activateRow = (row: SidebarRow | undefined) => {
    if (!row) return;
    switch (row.kind) {
      case "header":
      case "group":
      case "project-folder":
        row.toggle();
        return;
      case "draft":
        ui.appState.setSingleMainView("thread");
        return;
      case "thread":
        ui.appState.selectThread(row.item.environmentId, row.item.thread.id);
        if (ui.surfaceManager.isNativeSplitMode) {
          void ui.surfaceManager.focusSurface("main-thread");
        } else {
          ui.appState.setFocusedRegion("main");
        }
        return;
      case "load-more-settled":
        ui.appState.setSettledVisibleCount((n) => n + 25);
        return;
    }
  };

  const commitRename = async () => {
    const target = renamingThread();
    const nextTitle = renameDraft().trim();
    setRenamingThread(null);
    if (!target || !nextTitle) return;
    const res = await runAtomCommand(
      ui.runtime.registry,
      ui.runtime.atoms.threadCommands.updateMetadata,
      {
        environmentId: target.environmentId,
        input: { threadId: target.threadId, title: nextTitle },
      },
    );
    if (res._tag === "Failure") {
      ui.appState.pushToast(`Rename failed: ${String(res.cause)}`, "error");
      return;
    }
    ui.appState.pushToast(`Renamed to "${nextTitle}"`, "success");
  };

  useKeyboard((key) => {
    if (key.defaultPrevented || ui.pendingChords().length > 0) return;
    if (!isFocused() || ui.appState.overlay().kind !== "none") return;

    if (renamingThread() !== null) {
      if (key.name === "escape") {
        key.preventDefault();
        setRenamingThread(null);
      } else if (key.name === "return") {
        key.preventDefault();
        void commitRename();
      }
      return;
    }

    if (searchFocused()) {
      if (key.name === "escape") {
        key.preventDefault();
        setSearchFocused(false);
        if (ui.appState.sidebarSearch().length > 0) {
          ui.appState.setSidebarSearch("");
        }
      } else if (key.name === "return") {
        key.preventDefault();
        setSearchFocused(false);
        // Open top matching thread immediately on Enter
        const firstThreadRow = rows().find((r) => r.kind === "thread");
        if (firstThreadRow) {
          activateRow(firstThreadRow);
        }
      } else if (key.name === "down") {
        key.preventDefault();
        setSearchFocused(false);
      }
      return;
    }

    const total = rows().length;
    if (key.name === "down" || key.name === "j") {
      key.preventDefault();
      if (total > 0) setCursorIndex((i) => Math.min(total - 1, i + 1));
      return;
    }
    if (key.name === "up" || key.name === "k") {
      key.preventDefault();
      setCursorIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (key.name === "g" && key.shift) {
      key.preventDefault();
      if (total > 0) setCursorIndex(total - 1);
      return;
    }
    if (key.name === "return") {
      key.preventDefault();
      activateRow(selectedRow());
      return;
    }
    // 1–9 quick-jump directly to pinned/recent numbered threads
    if (!key.ctrl && !key.option && !key.meta && /^[1-9]$/.test(key.name)) {
      const targetNum = Number(key.name);
      const jumpIdx = rows().findIndex(
        (r) => r.kind === "thread" && r.jumpIndex === targetNum,
      );
      if (jumpIdx >= 0) {
        key.preventDefault();
        setCursorIndex(jumpIdx);
        activateRow(rows()[jumpIdx]);
        return;
      }
    }
    if (key.name === "/") {
      key.preventDefault();
      setSearchFocused(true);
      return;
    }
    if (key.name === "b" && !key.ctrl && !key.option) {
      key.preventDefault();
      const next = !ui.appState.preferences().boringSidebar;
      ui.appState.updatePreferences({ boringSidebar: next });
      ui.appState.pushToast(next ? "Sidebar: Project folders" : "Sidebar: Inbox shelves", "info");
      return;
    }
    if (key.name === "f" && !key.ctrl && !key.option && !key.shift) {
      // Cycle inbox / all / active triage filter
      key.preventDefault();
      const order: ReadonlyArray<"all" | "inbox" | "active"> = ["all", "inbox", "active"];
      const next = order[(order.indexOf(triageFilter()) + 1) % order.length]!;
      setTriageFilter(next);
      setCursorIndex(0);
      ui.appState.pushToast(
        `Filter: ${next === "all" ? "All" : next === "inbox" ? "Inbox" : "Active"}`,
        "info",
      );
      return;
    }
    if (key.name === "f" && key.shift && !key.ctrl && !key.option) {
      // Shift+F cycles project scope filter
      key.preventDefault();
      const projects = ui.allProjects();
      const cur = ui.appState.selectedProjectId();
      if (!cur) {
        ui.appState.setSelectedProjectId(projects[0]?.project.id ?? null);
      } else {
        const idx = projects.findIndex((p) => p.project.id === cur);
        ui.appState.setSelectedProjectId(projects[idx + 1]?.project.id ?? null);
      }
      return;
    }
    if (key.name === "e" && !key.ctrl && !key.option) {
      // Cycle environment scope filter when multiple environments are connected
      key.preventDefault();
      const envs = ui.environmentIds();
      if (envs.length <= 1) return;
      const cur = ui.appState.selectedEnvFilter();
      if (!cur) {
        const next = envs[0]!;
        ui.appState.setSelectedEnvFilter(next);
        ui.appState.pushToast(`Environment: ${ui.environmentLabels().get(next) ?? next}`, "info");
      } else {
        const idx = envs.indexOf(cur);
        const next = envs[idx + 1] ?? null;
        ui.appState.setSelectedEnvFilter(next);
        ui.appState.pushToast(
          next ? `Environment: ${ui.environmentLabels().get(next) ?? next}` : "Environment: All",
          "info",
        );
      }
      return;
    }
    if (key.name === "tab" && !props.standalone) {
      key.preventDefault();
      ui.appState.setFocusedRegion("main");
      return;
    }
    if (key.name === "n" && !key.ctrl && !key.option) {
      key.preventDefault();
      void ui.dispatchCommand("chat.new");
      return;
    }

    const row = selectedRow();
    if (row?.kind !== "thread") return;
    const { environmentId, thread } = row.item;

    if (key.name === "o" && !key.ctrl) {
      key.preventDefault();
      ui.appState.selectThread(environmentId, thread.id);
      void ui.surfaceManager.openSurface("thread", {
        params: { environmentId, threadId: thread.id },
        title: truncateText(thread.title, 28),
      });
      return;
    }
    // `x` settle-and-advance (single-key inbox triage!)
    if (key.name === "x" && !key.ctrl && !key.option) {
      key.preventDefault();
      const settled = isThreadSettled(thread);
      void runAtomCommand(
        ui.runtime.registry,
        settled ? ui.runtime.atoms.threadCommands.unsettle : ui.runtime.atoms.threadCommands.settle,
        {
          environmentId,
          input: settled ? { threadId: thread.id, reason: "user" as const } : { threadId: thread.id },
        } as never,
      );
      // Advance selection smoothly to the next thread row
      const nextThreadIdx = rows().findIndex((r, i) => i > cursorIndex() && r.kind === "thread");
      if (nextThreadIdx >= 0) {
        setCursorIndex(nextThreadIdx);
        const nextRow = rows()[nextThreadIdx];
        if (nextRow?.kind === "thread") {
          ui.appState.selectThread(nextRow.item.environmentId, nextRow.item.thread.id, false);
        }
      }
      ui.appState.pushToast(settled ? "Thread reopened" : "Settled & advanced", "success");
      return;
    }
    if (key.name === "p" && !key.ctrl && !key.option) {
      key.preventDefault();
      const pinned = Boolean(thread.pinnedAt);
      void runAtomCommand(
        ui.runtime.registry,
        pinned ? ui.runtime.atoms.threadCommands.unpin : ui.runtime.atoms.threadCommands.pin,
        { environmentId, input: { threadId: thread.id } },
      );
      ui.appState.pushToast(pinned ? "Unpinned" : "Pinned", "info");
      return;
    }
    // `s` (or `z`) snooze / wake 1 hour
    if ((key.name === "s" || key.name === "z") && !key.ctrl && !key.option) {
      key.preventDefault();
      const snoozeState = resolveSnoozeActionState(row.presented, Date.now());
      if (snoozeState.snoozed) {
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.unsnooze, {
          environmentId,
          input: { threadId: thread.id, reason: "user" },
        });
        ui.appState.pushToast("Thread woken", "info");
      } else if (!snoozeState.canSnooze) {
        ui.appState.pushToast(
          snoozeState.blockedReason ?? "Thread cannot be snoozed right now",
          "warning",
        );
      } else {
        const until = new Date(Date.now() + 3600_000).toISOString();
        void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.snooze, {
          environmentId,
          input: { threadId: thread.id, snoozedUntil: until },
        });
        ui.appState.pushToast("Snoozed 1h", "info");
      }
      return;
    }
    if (key.name === "r" && !key.ctrl && !key.option) {
      key.preventDefault();
      void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.regenerateTitle, {
        environmentId,
        input: { threadId: thread.id },
      });
      ui.appState.pushToast("Regenerating title…", "info");
      return;
    }
    if (key.name === "f2") {
      key.preventDefault();
      setRenameDraft(thread.title);
      setRenamingThread({ environmentId, threadId: thread.id });
      return;
    }
    if (key.name === "m" && !key.ctrl && !key.option) {
      key.preventDefault();
      void ui.surfaceManager.openOverlay({
        kind: "thread-context-menu",
        environmentId,
        threadId: thread.id,
      });
      return;
    }
    if (key.name === "a" && !key.ctrl && !key.option) {
      key.preventDefault();
      const archiveState = resolveArchiveActionState(row.presented);
      if (!archiveState.canArchive) {
        ui.appState.pushToast(
          archiveState.blockedReason ?? "Cannot archive while thread is actively running",
          "warning",
        );
        return;
      }
      void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.archive, {
        environmentId,
        input: { threadId: thread.id },
      });
      ui.appState.pushToast("Archived thread", "info");
      return;
    }
    if (key.name === "d" && !key.ctrl && !key.option) {
      key.preventDefault();
      void ui.surfaceManager.openOverlay({
        kind: "confirm",
        title: "Delete Thread",
        message: `Permanently delete "${truncateText(thread.title, 44)}"?`,
        confirmLabel: "Delete",
        onConfirm: () => {
          void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.delete, {
            environmentId,
            input: { threadId: thread.id },
          });
          ui.appState.pushToast("Thread deleted", "warning");
        },
      });
    }
  });

  const width = () => Math.max(20, props.standalone ? dims().width : dims().width < 90 ? 24 : 30);
  const narrow = () => width() < 28;
  const shortPane = () => ui.compactChrome() && dims().height < 16;
  const activeFilterProject = createMemo(() => {
    const pid = ui.appState.selectedProjectId();
    return pid ? ui.allProjects().find((p) => p.project.id === pid)?.project.title ?? "Project" : "All projects";
  });
  const activeFilterEnvLabel = createMemo(() => {
    const eid = ui.appState.selectedEnvFilter();
    return eid ? ui.environmentLabels().get(eid) ?? eid : `All (${ui.environmentIds().length})`;
  });
  const showMultiEnvBadges = () => ui.environmentIds().length > 1 && !ui.appState.selectedEnvFilter();

  return (
    <box
      flexDirection="column"
      width="100%"
      height="100%"
      backgroundColor={c().sidebar}
      border={props.standalone ? [] : ["right"]}
      borderColor={isFocused() ? c().accent : c().sidebarBorder}
    >
      {/* Top Brand & Navigation Chrome */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        height={1}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={c().toolbar}
      >
        <box flexDirection="row" gap={1}>
          <text fg={ui.activeShellSnapshot() ? ui.theme().semantic.success : c().warning}>
            {ui.icons().brand}
          </text>
          <text fg={c().sidebarForeground}>
            <strong>T3 Code</strong>
          </text>
        </box>
        <box flexDirection="row" gap={1}>
          <text fg={c().sidebarMutedForeground} onMouseDown={() => ui.appState.goBack()}>
            {ui.icons().back}
          </text>
          <text fg={c().sidebarMutedForeground} onMouseDown={() => ui.appState.goForward()}>
            {ui.icons().forward}
          </text>
          <text
            fg={c().accent}
            onMouseDown={() => {
              void ui.dispatchCommand("chat.new");
            }}
          >
            <strong>{ui.icons().plus}</strong>
          </text>
        </box>
      </box>

      {/* Search Bar */}
      <box
        flexDirection="row"
        alignItems="center"
        height={1}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={searchFocused() ? c().surfaceRaised : c().sidebarControlSurface}
        onMouseDown={() => setSearchFocused(true)}
      >
        <text fg={c().sidebarMutedForeground}>{`${ui.icons().search} `}</text>
        <Show
          when={searchFocused()}
          fallback={
            <text fg={ui.appState.sidebarSearch() ? c().sidebarForeground : c().placeholder}>
              {truncateText(ui.appState.sidebarSearch() || "Search threads…", width() - 6)}
            </text>
          }
        >
          <input
            focused={true}
            value={ui.appState.sidebarSearch()}
            placeholder="Search…"
            onInput={(v) => ui.appState.setSidebarSearch(v)}
            width="100%"
            textColor={c().sidebarForeground}
            backgroundColor={c().surfaceRaised}
          />
        </Show>
      </box>

      {/* Project Scope & Triage Filter Strip (no `[Bracket]` pills) */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        height={1}
        paddingLeft={1}
        paddingRight={1}
      >
        <text
          fg={ui.appState.selectedProjectId() ? c().accent : c().sidebarMutedForeground}
          wrapMode="none"
          onMouseDown={() => {
            const projects = ui.allProjects();
            const cur = ui.appState.selectedProjectId();
            const idx = cur ? projects.findIndex((p) => p.project.id === cur) : -1;
            ui.appState.setSelectedProjectId(projects[idx + 1]?.project.id ?? null);
          }}
        >
          {truncateText(`${ui.icons().projects} ${activeFilterProject()}`, Math.max(8, width() - 12))}
        </text>
        <box flexDirection="row" gap={1} flexShrink={0}>
          <text
            fg={triageFilter() !== "all" ? c().accent : c().sidebarMutedForeground}
            wrapMode="none"
            onMouseDown={() => {
              const order: ReadonlyArray<"all" | "inbox" | "active"> = ["all", "inbox", "active"];
              setTriageFilter(order[(order.indexOf(triageFilter()) + 1) % order.length]!);
            }}
          >
            {triageFilter()}
          </text>
          <Show when={!narrow()}>
            <text
              fg={ui.appState.preferences().boringSidebar ? c().accent : c().sidebarMutedForeground}
              wrapMode="none"
              onMouseDown={() =>
                ui.appState.updatePreferences({
                  boringSidebar: !ui.appState.preferences().boringSidebar,
                })
              }
            >
              {ui.appState.preferences().boringSidebar ? "dirs" : "shelves"}
            </text>
          </Show>
        </box>
      </box>

      {/* Multi-Environment Filter Strip (shown automatically when >1 environment connected) */}
      <Show when={ui.environmentIds().length > 1}>
        <box
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          height={1}
          paddingLeft={1}
          paddingRight={1}
        >
          <text
            fg={ui.appState.selectedEnvFilter() ? c().accent : c().sidebarMutedForeground}
            wrapMode="none"
            onMouseDown={() => {
              const envs = ui.environmentIds();
              const cur = ui.appState.selectedEnvFilter();
              const idx = cur ? envs.indexOf(cur) : -1;
              ui.appState.setSelectedEnvFilter(envs[idx + 1] ?? null);
            }}
          >
            {truncateText(`${ui.icons().server} ${activeFilterEnvLabel()}`, Math.max(8, width() - 6))}
          </text>
          <text fg={c().textMuted}>e</text>
        </box>
      </Show>

      {/* Thread List Scroll Area */}
      <scrollbox
        flexGrow={1}
        width="100%"
        scrollX={false}
        horizontalScrollbarOptions={{ visible: false }}
        verticalScrollbarOptions={{ visible: true }}
      >
        <Show
          when={rows().length > 0}
          fallback={
            <box flexDirection="column" padding={1} gap={1}>
              <text fg={c().sidebarMutedForeground}>
                {ui.activeShellSnapshot() ? "No matching threads." : "Connecting to T3 Code…"}
              </text>
              <Show when={ui.runtime.discovered}>
                <text fg={c().textMuted}>
                  {truncateText(ui.runtime.discovered!.httpBaseUrl, width() - 3)}
                </text>
              </Show>
            </box>
          }
        >
          <For each={rows()}>
            {(row, idx) => {
              const isCursor = () => isFocused() && cursorIndex() === idx();

              if (row.kind === "header" || row.kind === "group" || row.kind === "project-folder") {
                const ic = ui.icons();
                const prefix =
                  row.kind === "header"
                    ? row.expanded
                      ? ic.chevronDown
                      : ic.chevronRight
                    : row.kind === "group"
                      ? `${row.expanded ? ic.chevronDown : ic.chevronRight} ${ic.group}`
                      : row.expanded
                        ? ic.folderOpen
                        : ic.folder;
                const label =
                  row.kind === "header"
                    ? row.label
                    : row.kind === "group"
                      ? row.name
                      : row.project.title;
                return (
                  <box
                    flexDirection="row"
                    justifyContent="space-between"
                    width="100%"
                    height={1}
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={isCursor() ? c().sidebarRowHover : undefined}
                    onMouseDown={() => {
                      setCursorIndex(idx());
                      row.toggle();
                    }}
                  >
                    <text fg={row.kind === "header" ? c().sidebarMutedForeground : c().sidebarForeground}>
                      <strong>
                        {`${prefix} ${truncateText(label, width() - 9)}`}
                      </strong>
                    </text>
                    <text fg={c().sidebarMutedForeground}>{String(row.count)}</text>
                  </box>
                );
              }

              if (row.kind === "draft") {
                return (
                  <box
                    flexDirection="column"
                    width="100%"
                    paddingLeft={1}
                    paddingRight={1}
                    backgroundColor={c().sidebarRowSelected}
                    onMouseDown={() => activateRow(row)}
                  >
                    <text fg={c().accent}>
                      <strong>{`${ui.icons().draft} ${truncateText(row.title, width() - 4)}`}</strong>
                    </text>
                    <text fg={c().sidebarMutedForeground}>{truncateText(row.subtitle, width() - 4)}</text>
                  </box>
                );
              }

              if (row.kind === "load-more-settled") {
                return (
                  <box
                    width="100%"
                    height={1}
                    paddingLeft={2}
                    backgroundColor={isCursor() ? c().sidebarRowHover : undefined}
                    onMouseDown={() => activateRow(row)}
                  >
                    <text fg={c().accent}>{`Show more settled (${row.remaining} left)…`}</text>
                  </box>
                );
              }

              // Thread Row matching stock T3 Code density & badges with live Braille spinner
              const item = row.item;
              const isActive = () => {
                const sel = activeListedRef();
                return (
                  sel !== null &&
                  sel.environmentId === item.environmentId &&
                  sel.threadId === item.thread.id
                );
              };
              const badge = createMemo(() =>
                formatThreadStatusBadge(
                  resolveThreadStatusKind(row.presented, Math.max(Date.now(), snoozeWakeClock())),
                  ui.icons(),
                ),
              );
              const isThreadSpinning = () => isThreadStatusSpinning(badge().kind);
              const showStatusLabel = () => shouldShowSidebarStatusLabel(badge());
              const prSummary = createMemo(() => resolveThreadPullRequestSummary(row.presented));
              const relTime = () => {
                const desc = resolveSidebarRowTimeDescriptor(row.presented, badge().kind);
                if (desc.kind === "duration") {
                  return formatDuration(Math.max(0, nowClock() - desc.startedAtMs));
                }
                return formatRelativeTime(desc.timestampIso, Math.max(Date.now(), snoozeWakeClock()));
              };
              const isRenaming = () => {
                const target = renamingThread();
                return (
                  target !== null &&
                  target.environmentId === item.environmentId &&
                  target.threadId === item.thread.id
                );
              };
              const bg = () =>
                isActive()
                  ? c().sidebarRowActive
                  : isCursor()
                    ? c().sidebarRowHover
                    : undefined;

              return (
                <box
                  flexDirection="column"
                  width="100%"
                  border={isActive() || isCursor() ? ["left"] : []}
                  borderColor={isActive() ? c().accent : c().border}
                  paddingLeft={(isActive() || isCursor() ? 0 : 1) + row.indent}
                  paddingRight={1}
                  backgroundColor={bg()}
                  onMouseDown={() => {
                    setCursorIndex(idx());
                    activateRow(row);
                  }}
                >
                  {/* Line 1: Animated status icon + Title + relative time (drops timestamp when narrow) */}
                  <box flexDirection="row" justifyContent="space-between" width="100%" height={1}>
                    <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
                      <text fg={toneColor(ui.theme(), badge().tone)} flexShrink={0} wrapMode="none">
                        {isThreadSpinning() ? spinner() : badge().icon}
                      </text>
                      <Show
                        when={isRenaming()}
                        fallback={
                          <text fg={isActive() ? c().text : c().sidebarForeground} wrapMode="none">
                            {isActive() ? (
                              <strong>
                                {truncateText(
                                  `${item.thread.pinnedAt ? `${ui.icons().pinned} ` : ""}${item.thread.title}`,
                                  Math.max(
                                    8,
                                    width() - (narrow() ? 4 : 6 + relTime().length) - row.indent,
                                  ),
                                )}
                              </strong>
                            ) : (
                              truncateText(
                                `${item.thread.pinnedAt ? `${ui.icons().pinned} ` : ""}${item.thread.title}`,
                                Math.max(
                                  8,
                                  width() - (narrow() ? 4 : 6 + relTime().length) - row.indent,
                                ),
                              )
                            )}
                          </text>
                        }
                      >
                        <input
                          focused={true}
                          value={renameDraft()}
                          onInput={(v) => setRenameDraft(v)}
                          onSubmit={() => {
                            void commitRename();
                          }}
                          width={Math.max(10, width() - 10)}
                          textColor={c().text}
                          backgroundColor={c().surfaceRaised}
                        />
                      </Show>
                    </box>
                    <Show when={!narrow()}>
                      <text fg={c().sidebarMutedForeground} flexShrink={0} wrapMode="none">
                        {` ${relTime()}`}
                      </text>
                    </Show>
                  </box>

                  {/* Line 2: Project · Status label · PR badge · Worktree · Jump hint (hidden on ultra-narrow panes) */}
                  <Show when={!narrow() || showStatusLabel()}>
                    <box flexDirection="row" justifyContent="space-between" width="100%" height={1}>
                      <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
                        <text fg={c().sidebarMutedForeground} wrapMode="none">
                          {truncateText(
                            showMultiEnvBadges()
                              ? `${item.project?.title ?? "No project"} · ${item.environmentLabel}`
                              : (item.project?.title ?? "No project"),
                            Math.max(8, width() - (narrow() ? 6 : 15)),
                          )}
                        </text>
                        <Show when={showStatusLabel()}>
                          <text
                            fg={toneColor(ui.theme(), badge().tone)}
                            flexShrink={0}
                            wrapMode="none"
                          >
                            {badge().label}
                          </text>
                        </Show>
                      </box>
                      <Show when={!narrow()}>
                        <box flexDirection="row" gap={1} flexShrink={0}>
                          <Show when={item.thread.worktreePath}>
                            <text fg={c().sidebarMutedForeground}>{ui.icons().worktree}</text>
                          </Show>
                          <Show when={prSummary().count > 0}>
                            <text fg={ui.theme().semantic.info}>
                              {prSummary().current
                                ? `${ui.icons().pullRequest}#${prSummary().current!.number}${prSummary().count > 1 ? `+${prSummary().count - 1}` : ""}`
                                : `${ui.icons().pullRequest}×${prSummary().count}`}
                            </text>
                          </Show>
                          <Show when={row.jumpIndex !== undefined}>
                            <text fg={c().textMuted}>{`${row.jumpIndex}`}</text>
                          </Show>
                        </box>
                      </Show>
                    </box>
                  </Show>
                </box>
              );
            }}
          </For>
        </Show>
      </scrollbox>

      {/* Bottom Utility Navigation Rail (collapses automatically on short compact panes) */}
      <Show when={!shortPane()}>
        <box
          flexDirection="row"
          justifyContent="space-around"
          alignItems="center"
          width="100%"
          height={ui.compactChrome() ? 1 : 2}
          flexShrink={0}
          backgroundColor={ui.compactChrome() ? c().canvas : c().chrome}
          border={ui.compactChrome() ? [] : ["top"]}
          borderColor={c().sidebarBorder}
        >
          <text fg={c().sidebarMutedForeground} onMouseDown={() => void ui.dispatchCommand("settings.open")}>
            {narrow() ? ui.icons().settings : `${ui.icons().settings} Set`}
          </text>
          <text fg={c().sidebarMutedForeground} onMouseDown={() => void ui.dispatchCommand("pullRequests.open")}>
            {narrow() ? ui.icons().pullRequest : `${ui.icons().pullRequest} PRs`}
          </text>
          <text fg={c().sidebarMutedForeground} onMouseDown={() => void ui.dispatchCommand("issues.open")}>
            {narrow() ? ui.icons().issue : `${ui.icons().issue} Iss`}
          </text>
          <text fg={c().sidebarMutedForeground} onMouseDown={() => void ui.dispatchCommand("usage.open")}>
            {narrow() ? ui.icons().usage : `${ui.icons().usage} Use`}
          </text>
          <text fg={c().sidebarMutedForeground} onMouseDown={() => void ui.dispatchCommand("workflows.open")}>
            {narrow() ? ui.icons().workflow : `${ui.icons().workflow} Wf`}
          </text>
        </box>
      </Show>

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
