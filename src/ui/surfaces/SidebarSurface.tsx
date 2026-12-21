import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { QuietAction, TextInput, ToastStack, useElapsedClock, useSpinnerFrame } from "../components/Primitives.tsx";
import { usePaneWidth } from "../paneWidth.tsx";
import {
  buildGroupedSectionItems,
  findFirstSelectableRowIndex,
  findLastSelectableRowIndex,
  formatSidebarUtilityBarItem,
  isSelectableSidebarRow,
  pageSettledThreads,
  partitionPresentedSidebarThreads,
  presentSidebarThreads,
  resolveSidebarRowTimeDescriptor,
  resolveSidebarUtilityBarMode,
  resolveSnoozeActionState,
  resolveThreadPullRequestSummary,
  stepSelectableRowIndex,
  toggleSidebarGroupCollapsed,
  type PresentedSidebarThread,
  type SidebarUtilityBarItem,
} from "../../state/sidebarThreads.ts";
import {
  formatThreadStatusBadge,
  isThreadActiveTriage,
  isThreadSettled,
  isThreadStatusSpinning,
  resolveThreadStatusKind,
  shouldShowSidebarStatusLabel,
} from "../../state/threadStatus.ts";
import { filterListedThreads, resolveListedAncestorRef } from "../../state/threadVisibility.ts";

type SidebarRow =
  | { readonly kind: "header"; readonly id: string; readonly label: string; readonly count: number; readonly expanded: boolean; readonly toggle: () => void }
  | { readonly kind: "group"; readonly id: string; readonly name: string; readonly count: number; readonly expanded: boolean; readonly toggle: () => void }
  | { readonly kind: "separator"; readonly id: string; readonly label: string }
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
  const [pendingArchiveCursor, setPendingArchiveCursor] = createSignal<{
    readonly archived: ScopedThreadRef;
    readonly target: ScopedThreadRef;
  } | null>(null);

  const paneWidth = usePaneWidth();
  const width = () => Math.max(16, paneWidth());
  const narrow = () => width() < 28;
  const shortPane = () => ui.compactChrome() && dims().height < 16;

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
    setCursorIndex(findFirstSelectableRowIndex(rows()));
  });

  const effectiveScope = createMemo(() => {
    const projectRef = ui.appState.selectedProjectRef();
    const envFilter = ui.appState.selectedEnvFilter();
    return {
      environmentId: projectRef?.environmentId ?? envFilter ?? null,
      projectId: projectRef?.projectId ?? null,
    };
  });

  const activeListedRef = createMemo(
    () => {
      const sel = ui.appState.activeThread();
      return sel ? resolveListedAncestorRef(sel, ui.allThreads(), effectiveScope()) : null;
    },
    null,
    {
      equals: (a, b) => a?.environmentId === b?.environmentId && a?.threadId === b?.threadId,
    },
  );

  const isAwaitingLaunchScope = () =>
    ui.appState.pendingLaunchCwd() !== null && ui.selectedProject() === null;

  const scopedListedThreads = createMemo<ReadonlyArray<ScopedThread>>(() => {
    if (isAwaitingLaunchScope()) return [];
    return filterListedThreads(ui.allThreads(), effectiveScope());
  });

  // Present scoped listed threads once so filters, shelves, timers, and rows reuse the same shells.
  const presentedScopedThreads = createMemo<ReadonlyArray<PresentedSidebarThread<ScopedThread>>>(
    () => presentSidebarThreads(scopedListedThreads(), ui.threadStatusContext()),
  );

  const filteredThreads = createMemo<ReadonlyArray<PresentedSidebarThread<ScopedThread>>>(() => {
    const query = ui.appState.sidebarSearch().trim().toLowerCase();
    const triage = triageFilter();
    const nowMs = ui.snoozeWakeClock();
    const nowIso = new Date(nowMs).toISOString();

    return presentedScopedThreads().filter(({ item, presented }) => {
      if (triage === "inbox") {
        if (isThreadSettled(item.thread) || effectiveSnoozed(presented, { now: nowIso })) {
          return false;
        }
      } else if (triage === "active") {
        if (!isThreadActiveTriage(presented, nowMs)) return false;
      }
      if (query) {
        const title = item.thread.title.toLowerCase();
        const proj = item.project?.title.toLowerCase() ?? "";
        const branch = item.thread.branch?.toLowerCase() ?? "";
        const preview = item.thread.latestVisibleMessage?.text.toLowerCase() ?? "";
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

  const rows = createMemo<ReadonlyArray<SidebarRow>>(() => {
    const prefs = ui.appState.preferences();
    const list = filteredThreads();
    const out: SidebarRow[] = [];
    let jumpCounter = 0;
    const nextJumpIndex = () => (jumpCounter < 9 ? ++jumpCounter : undefined);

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

    const nowMs = ui.snoozeWakeClock();
    const partition = partitionPresentedSidebarThreads(list, {
      nowMs,
      boringSidebar: prefs.boringSidebar,
    });
    const collapsedGroups = ui.appState.collapsedGroups();

    const appendGroupedSection = (
      section: ThreadListSection,
      entries: ReadonlyArray<PresentedSidebarThread<ScopedThread>>,
      options?: { readonly precededByGroup?: boolean },
    ) => {
      for (const desc of buildGroupedSectionItems(section, entries, collapsedGroups, options)) {
        if (desc.kind === "group") {
          out.push({
            kind: "group",
            id: desc.id,
            name: desc.name,
            count: desc.count,
            expanded: desc.expanded,
            toggle: () => {
              ui.appState.setCollapsedGroups((prev) =>
                toggleSidebarGroupCollapsed(prev, section, desc.groupId),
              );
            },
          });
        } else if (desc.kind === "separator") {
          out.push({
            kind: "separator",
            id: desc.id,
            label: desc.label,
          });
        } else {
          out.push({
            kind: "thread",
            id: `t:${desc.entry.item.environmentId}:${desc.entry.item.thread.id}`,
            item: desc.entry.item,
            presented: desc.entry.presented,
            indent: desc.indent,
            jumpIndex: nextJumpIndex(),
          });
        }
      }
    };

    // Pinned shelf (shared across both shelves mode and boring mode, keeping placePinnedGroups intact)
    if (partition.pinned.length > 0) {
      out.push({
        kind: "header",
        id: "hdr:pinned",
        label: "Pinned",
        count: partition.pinned.length,
        expanded: true,
        toggle: () => {},
      });
      appendGroupedSection("pinned", partition.pinned);
    }

    if (prefs.boringSidebar) {
      // Boring mode: group only partition.active (sorted by send) into collapsible Project Folders
      const byProj = new Map<
        string,
        {
          key: string;
          project: OrchestrationProjectShell;
          envId: EnvironmentId;
          envLabel: string;
          items: PresentedSidebarThread<ScopedThread>[];
        }
      >();
      const envFilter = ui.appState.selectedEnvFilter();
      const projectRef = ui.appState.selectedProjectRef();
      for (const proj of ui.allProjects()) {
        if (projectRef) {
          if (
            proj.environmentId !== projectRef.environmentId ||
            proj.project.id !== projectRef.projectId
          ) {
            continue;
          }
        } else if (envFilter && proj.environmentId !== envFilter) {
          continue;
        }
        const key = `${proj.environmentId}:${proj.project.id}`;
        byProj.set(key, {
          key,
          project: proj.project,
          envId: proj.environmentId,
          envLabel: proj.environmentLabel,
          items: [],
        });
      }
      for (const entry of partition.active) {
        const key = `${entry.item.environmentId}:${entry.item.thread.projectId}`;
        const bucket = byProj.get(key);
        if (bucket) bucket.items.push(entry);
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
          for (const { item, presented } of bucket.items.slice(0, 20)) {
            out.push({
              kind: "thread",
              id: `t:${item.environmentId}:${item.thread.id}`,
              item,
              presented,
              indent: 1,
              jumpIndex: nextJumpIndex(),
            });
          }
        }
      }
    } else {
      const pinnedEndsWithGroup = Boolean(partition.pinned.at(-1)?.item.thread.group);
      appendGroupedSection("active", partition.active, {
        precededByGroup: pinnedEndsWithGroup,
      });

      // Working shelf (shelves mode only)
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
              jumpIndex: nextJumpIndex(),
            });
          }
        }
      }
    }

    // Snoozed shelf (shared across both shelves mode and boring mode)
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
        appendGroupedSection("snoozed", partition.snoozed);
      }
    }

    // Settled shelf (shared across both shelves mode and boring mode)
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
        appendGroupedSection("settled", pageSettledThreads(partition.settled, limit));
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

  // Sync rendered jump targets (1..9) into shared appState so Alt+1..9 from any native split pane matches sidebar hints.
  createEffect(() => {
    const targets: ScopedThreadRef[] = [];
    for (const row of rows()) {
      if (row.kind === "thread" && row.jumpIndex !== undefined) {
        targets.push({ environmentId: row.item.environmentId, threadId: row.item.thread.id });
      }
    }
    ui.appState.setSidebarJumpTargets(ui.surface.id, targets);
  });
  onCleanup(() => ui.appState.clearSidebarJumpTargets(ui.surface.id));

  // Primitive boolean memos derived strictly from rendered rows() so timers run zero-cost when idle,
  // never restart on unrelated snapshot updates, and stay off for collapsed/hidden/narrow rows.
  const hasSpinningRow = createMemo(() => {
    const nowMs = ui.snoozeWakeClock();
    return rows().some(
      (row) =>
        row.kind === "thread" &&
        isThreadStatusSpinning(resolveThreadStatusKind(row.presented, nowMs)),
    );
  });
  const hasLiveDurationRow = createMemo(() => {
    if (narrow()) return false;
    const nowMs = ui.snoozeWakeClock();
    return rows().some((row) => {
      if (row.kind !== "thread") return false;
      const kind = resolveThreadStatusKind(row.presented, nowMs);
      return resolveSidebarRowTimeDescriptor(row.presented, kind).kind === "duration";
    });
  });
  const spinner = useSpinnerFrame(hasSpinningRow);
  const nowClock = useElapsedClock(hasLiveDurationRow);

  createEffect(() => {
    const list = rows();
    const len = list.length;
    const pending = pendingArchiveCursor();
    if (pending) {
      const archivedStillPresent = list.some(
        (r) =>
          r.kind === "thread" &&
          r.item.environmentId === pending.archived.environmentId &&
          r.item.thread.id === pending.archived.threadId,
      );
      const targetIdx = list.findIndex(
        (r) =>
          r.kind === "thread" &&
          r.item.environmentId === pending.target.environmentId &&
          r.item.thread.id === pending.target.threadId,
      );
      if (targetIdx >= 0) {
        setCursorIndex(targetIdx);
      }
      if (!archivedStillPresent || targetIdx < 0) {
        setPendingArchiveCursor(null);
      }
      return;
    }
    if (len === 0) return;
    const cur = cursorIndex();
    if (cur >= len) {
      setCursorIndex(findLastSelectableRowIndex(list));
    } else if (!isSelectableSidebarRow(list[cur])) {
      setCursorIndex(stepSelectableRowIndex(list, cur, 1));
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

    const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
    const currentRows = rows();
    const total = currentRows.length;
    if (noModifiers && (key.name === "down" || key.name === "j")) {
      key.preventDefault();
      setPendingArchiveCursor(null);
      if (total > 0) setCursorIndex((i) => stepSelectableRowIndex(currentRows, i, 1));
      return;
    }
    if (noModifiers && (key.name === "up" || key.name === "k")) {
      key.preventDefault();
      setPendingArchiveCursor(null);
      if (total > 0) setCursorIndex((i) => stepSelectableRowIndex(currentRows, i, -1));
      return;
    }
    if (noModifiers && key.name === "g" && key.shift) {
      key.preventDefault();
      setPendingArchiveCursor(null);
      if (total > 0) setCursorIndex(findLastSelectableRowIndex(currentRows));
      return;
    }
    if (noModifiers && key.name === "return") {
      key.preventDefault();
      activateRow(selectedRow());
      return;
    }
    // 1–9 quick-jump directly to pinned/recent numbered threads
    if (noModifiers && /^[1-9]$/.test(key.name)) {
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
    if (noModifiers && key.name === "/") {
      key.preventDefault();
      setSearchFocused(true);
      return;
    }
    if (noModifiers && key.name === "b") {
      key.preventDefault();
      const next = !ui.appState.preferences().boringSidebar;
      ui.appState.updatePreferences({ boringSidebar: next });
      ui.appState.pushToast(next ? "Sidebar: Project folders" : "Sidebar: Inbox shelves", "info");
      return;
    }
    if (noModifiers && key.name === "f" && !key.shift) {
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
    if (noModifiers && (key.name === "f" || key.name === "p") && key.shift) {
      // Shift+F / Shift+P opens the Telescope Project Switcher
      key.preventDefault();
      void ui.surfaceManager.openOverlay({ kind: "project-picker" });
      return;
    }
    if (noModifiers && key.name === "escape" && ui.appState.sidebarSearch().length > 0) {
      key.preventDefault();
      ui.appState.setSidebarSearch("");
      return;
    }
    if (noModifiers && key.name === "backspace" && ui.appState.selectedProjectRef() !== null) {
      key.preventDefault();
      ui.switchProject(null);
      return;
    }
    if (noModifiers && key.name === "e") {
      // Cycle environment scope filter while preserving/restoring selected project scope
      key.preventDefault();
      const envs = ui.environmentIds();
      if (envs.length <= 1) return;
      const next = ui.appState.cycleEnvironmentFilter(envs);
      ui.appState.pushToast(
        next ? `Environment: ${ui.environmentLabels().get(next) ?? next}` : "Environment: All",
        "info",
      );
      return;
    }
    if (noModifiers && key.name === "tab" && !props.standalone) {
      key.preventDefault();
      ui.appState.setFocusedRegion("main");
      return;
    }
    if (noModifiers && key.name === "n") {
      key.preventDefault();
      const curRow = selectedRow();
      if (curRow?.kind === "project-folder") {
        ui.startNewDraftForProject(curRow.envId, curRow.project.id);
        return;
      }
      void ui.dispatchCommand("chat.new");
      return;
    }

    const row = selectedRow();
    if (row?.kind !== "thread") return;
    const { environmentId, thread } = row.item;

    if (noModifiers && key.name === "o") {
      key.preventDefault();
      ui.appState.selectThread(environmentId, thread.id);
      void ui.surfaceManager.openSurface("thread", {
        params: { environmentId, threadId: thread.id },
        title: truncateText(thread.title, 28),
      });
      return;
    }
    // `x` settle-and-advance (single-key inbox triage!)
    if (noModifiers && key.name === "x") {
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
    if (noModifiers && key.name === "p" && !key.shift) {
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
    if (noModifiers && (key.name === "s" || key.name === "z")) {
      key.preventDefault();
      if (resolveSnoozeActionState(row.presented, Date.now()).snoozed) {
        ui.unsnoozeThread(row.presented);
      } else {
        ui.snoozeThread(row.presented, 3600_000, "Snoozed 1h");
      }
      return;
    }
    if (noModifiers && key.name === "r") {
      key.preventDefault();
      void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.threadCommands.regenerateTitle, {
        environmentId,
        input: { threadId: thread.id },
      });
      ui.appState.pushToast("Regenerating title…", "info");
      return;
    }
    if (noModifiers && key.name === "f2") {
      key.preventDefault();
      setRenameDraft(thread.title);
      setRenamingThread({ environmentId, threadId: thread.id });
      return;
    }
    if (noModifiers && key.name === "m") {
      key.preventDefault();
      void ui.surfaceManager.openOverlay({
        kind: "thread-context-menu",
        environmentId,
        threadId: thread.id,
      });
      return;
    }
    if (noModifiers && key.name === "a") {
      key.preventDefault();
      const renderedThreads = currentRows
        .filter((r): r is Extract<SidebarRow, { kind: "thread" }> => r.kind === "thread")
        .map((r) => ({ environmentId: r.item.environmentId, threadId: r.item.thread.id }));
      const archivedRef = { environmentId, threadId: thread.id };
      ui.archiveThread(row.presented, {
        candidates: renderedThreads,
        onAdvance: (nextTarget) => {
          if (nextTarget) {
            setPendingArchiveCursor({ archived: archivedRef, target: nextTarget });
          }
        },
      });
      return;
    }
    if (noModifiers && key.name === "d") {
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

  const activeFilterProject = createMemo(() => {
    const selected = ui.selectedProject();
    if (selected) return selected.project.title;
    if (isAwaitingLaunchScope()) {
      return "…";
    }
    return "All projects";
  });
  const activeFilterEnvLabel = createMemo(() => {
    const eid = ui.appState.selectedEnvFilter();
    return eid ? ui.environmentLabels().get(eid) ?? eid : `All (${ui.environmentIds().length})`;
  });
  const showMultiEnvBadges = () => ui.environmentIds().length > 1 && !ui.appState.selectedEnvFilter();
  const projectFilterLabelBudget = () => {
    const borderAndPad = props.standalone ? 2 : 3;
    const rightWidth =
      triageFilter().length +
      (narrow() ? 0 : 1 + (ui.appState.preferences().boringSidebar ? 4 : 7));
    const clearWidth = ui.appState.selectedProjectId() !== null ? 2 : 0;
    return Math.max(6, width() - borderAndPad - rightWidth - clearWidth - 1);
  };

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
          <TextInput
            focused={true}
            value={ui.appState.sidebarSearch()}
            placeholder="Search…"
            onInput={(v) => ui.appState.setSidebarSearch(v)}
            width="100%"
            textColor={c().sidebarForeground}
          />
        </Show>
      </box>

      {/* Project Scope & Triage Filter Strip (no `[Bracket]` pills) */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        alignItems="center"
        gap={1}
        height={1}
        paddingLeft={1}
        paddingRight={1}
      >
        <box flexDirection="row" gap={1} flexShrink={1} overflow="hidden">
          <text
            fg={ui.appState.selectedProjectId() ? c().accent : c().sidebarMutedForeground}
            flexShrink={1}
            wrapMode="none"
            onMouseDown={() => void ui.surfaceManager.openOverlay({ kind: "project-picker" })}
          >
            {truncateText(
              `${ui.icons().projects} ${activeFilterProject()}`,
              projectFilterLabelBudget(),
            )}
          </text>
          <Show when={ui.appState.selectedProjectId() !== null}>
            <text
              fg={c().sidebarMutedForeground}
              flexShrink={0}
              wrapMode="none"
              onMouseDown={() => ui.switchProject(null)}
            >
              {ui.icons().close}
            </text>
          </Show>
        </box>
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
              if (envs.length <= 1) return;
              ui.appState.cycleEnvironmentFilter(envs);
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
                {!ui.activeShellSnapshot()
                  ? "Connecting to T3 Code…"
                  : isAwaitingLaunchScope()
                    ? "Scoping workspace…"
                    : ui.appState.selectedProjectId() !== null
                      ? scopedListedThreads().length === 0
                        ? `No threads in ${truncateText(activeFilterProject(), Math.max(8, width() - 16))}.`
                        : `No matching threads in ${truncateText(activeFilterProject(), Math.max(8, width() - 24))}.`
                      : "No matching threads."}
              </text>
              <Show when={ui.activeShellSnapshot()}>
                <box flexDirection="column" gap={0}>
                  <Show when={ui.appState.sidebarSearch().trim().length > 0}>
                    <QuietAction
                      keyHint="Esc"
                      label="Clear search"
                      onPress={() => ui.appState.setSidebarSearch("")}
                    />
                  </Show>
                  <Show when={triageFilter() !== "all"}>
                    <QuietAction
                      keyHint="f"
                      label="Show all triage"
                      onPress={() => setTriageFilter("all")}
                    />
                  </Show>
                  <Show when={ui.appState.selectedProjectId() !== null}>
                    <QuietAction
                      keyHint="n"
                      label="New thread"
                      color={c().accent}
                      onPress={() => void ui.dispatchCommand("chat.new")}
                    />
                    <QuietAction
                      keyHint="Bksp"
                      label={narrow() ? "All proj" : "All projects"}
                      onPress={() => ui.switchProject(null)}
                    />
                  </Show>
                </box>
              </Show>
              <Show when={!ui.activeShellSnapshot() && ui.runtime.discovered}>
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

              if (row.kind === "separator") {
                const sepLabel = row.label ? ` ${row.label} ` : "";
                const dashes = () => {
                  const innerW = Math.max(4, width() - (props.standalone ? 2 : 3));
                  const dashTotal = Math.max(2, innerW - sepLabel.length);
                  const leftLen = Math.max(1, Math.min(2, Math.floor(dashTotal / 2)));
                  const rightLen = Math.max(1, dashTotal - leftLen);
                  return {
                    left: "─".repeat(leftLen),
                    right: "─".repeat(rightLen),
                  };
                };
                return (
                  <box
                    flexDirection="row"
                    width="100%"
                    height={1}
                    paddingLeft={1}
                    paddingRight={1}
                    overflow="hidden"
                  >
                    <text fg={c().sidebarBorder} wrapMode="none">
                      {dashes().left}
                    </text>
                    <Show when={row.label}>
                      <text fg={c().sidebarMutedForeground} wrapMode="none">
                        {sepLabel}
                      </text>
                    </Show>
                    <text fg={c().sidebarBorder} wrapMode="none">
                      {dashes().right}
                    </text>
                  </box>
                );
              }

              if (row.kind === "header" || row.kind === "group" || row.kind === "project-folder") {
                const prefix = () => {
                  const ic = ui.icons();
                  return row.kind === "header"
                    ? row.expanded
                      ? ic.chevronDown
                      : ic.chevronRight
                    : row.kind === "group"
                      ? `${row.expanded ? ic.chevronDown : ic.chevronRight} ${ic.group}`
                      : row.expanded
                        ? ic.folderOpen
                        : ic.folder;
                };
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
                        {`${prefix()} ${truncateText(label, width() - 9)}`}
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
                  resolveThreadStatusKind(row.presented, ui.snoozeWakeClock()),
                  ui.icons(),
                ),
              );
              const isThreadSpinning = () => isThreadStatusSpinning(badge().kind);
              const showStatusLabel = () => shouldShowSidebarStatusLabel(badge());
              const prSummary = createMemo(() => resolveThreadPullRequestSummary(row.presented));
              const timeDescriptor = createMemo(() =>
                resolveSidebarRowTimeDescriptor(row.presented, badge().kind),
              );
              const relTime = () => {
                const desc = timeDescriptor();
                if (desc.kind === "duration") {
                  return formatDuration(Math.max(0, nowClock() - desc.startedAtMs));
                }
                return formatRelativeTime(desc.timestampIso, ui.snoozeWakeClock());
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
                        <TextInput
                          focused={true}
                          value={renameDraft()}
                          onInput={(v) => setRenameDraft(v)}
                          onSubmit={() => {
                            void commitRename();
                          }}
                          width={Math.max(10, width() - 10)}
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
                              : ui.appState.selectedProjectId() !== null && item.thread.branch
                                ? `${ui.icons().branch} ${item.thread.branch}`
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
                          <Show when={prSummary().current}>
                            {(pr) => (
                              <text fg={ui.theme().semantic.info}>
                                {`${ui.icons().pullRequest}#${pr().number}${prSummary().count > 1 ? `+${prSummary().count - 1}` : ""}`}
                              </text>
                            )}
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
        {(() => {
          const utilityItems = (): ReadonlyArray<SidebarUtilityBarItem> => {
            const ic = ui.icons();
            return [
              { icon: ic.settings, label: "Set" },
              { icon: ic.pullRequest, label: "PRs" },
              { icon: ic.issue, label: "Iss" },
              { icon: ic.usage, label: "Use" },
              { icon: ic.workflow, label: "Wf" },
            ];
          };
          const barMode = () =>
            resolveSidebarUtilityBarMode(width(), Boolean(props.standalone), utilityItems());
          const labelFor = (index: number) =>
            formatSidebarUtilityBarItem(utilityItems()[index]!, barMode());
          return (
            <box
              flexDirection="row"
              justifyContent="space-between"
              alignItems="center"
              width="100%"
              height={ui.compactChrome() ? 1 : 2}
              flexShrink={0}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={ui.compactChrome() ? c().canvas : c().chrome}
              border={ui.compactChrome() ? [] : ["top"]}
              borderColor={c().sidebarBorder}
            >
              <text
                fg={c().sidebarMutedForeground}
                wrapMode="none"
                onMouseDown={() => void ui.dispatchCommand("settings.open")}
              >
                {labelFor(0)}
              </text>
              <text
                fg={c().sidebarMutedForeground}
                wrapMode="none"
                onMouseDown={() => void ui.dispatchCommand("pullRequests.open")}
              >
                {labelFor(1)}
              </text>
              <text
                fg={c().sidebarMutedForeground}
                wrapMode="none"
                onMouseDown={() => void ui.dispatchCommand("issues.open")}
              >
                {labelFor(2)}
              </text>
              <text
                fg={c().sidebarMutedForeground}
                wrapMode="none"
                onMouseDown={() => void ui.dispatchCommand("usage.open")}
              >
                {labelFor(3)}
              </text>
              <text
                fg={c().sidebarMutedForeground}
                wrapMode="none"
                onMouseDown={() => void ui.dispatchCommand("workflows.open")}
              >
                {labelFor(4)}
              </text>
            </box>
          );
        })()}
      </Show>

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
