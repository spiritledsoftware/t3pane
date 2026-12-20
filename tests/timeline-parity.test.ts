import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";
import {
  canForkAssistantTimelineEntry,
  extractBlockYankText,
  filterVisibleTimelineItems,
  groupTimelineItems,
  isWorkGroupActive,
  resolveSubagentEffectiveStatus,
  resolveSubagentOpenTarget,
  resolveSubagentPresentation,
  summarizeNotificationItem,
  summarizeUserInputRequestItem,
  summarizeWorkGroupStatus,
  summarizeWorkItem,
  type ForkGuardProjection,
  type ProjectedVisibleItem,
} from "../src/ui/thread/timeline.ts";

const mkEntry = (
  item: Record<string, unknown>,
  sourceThreadId: ThreadId = ThreadId.make("thread-1"),
): ProjectedVisibleItem => ({ item, sourceThreadId }) as unknown as ProjectedVisibleItem;

describe("transcript filtering parity (session-logic.ts)", () => {
  test("filters workspace preparation without deferredWork, withdrawn replies, pending queued turns, folded async answers, and unresolved user_input_request", () => {
    const run1 = RunId.make("run-1");
    const run2 = RunId.make("run-2");
    const items: ProjectedVisibleItem[] = [
      // Filtered: workspace preparation without deferredWork
      mkEntry({
        id: "prep-1",
        runId: run1,
        type: "command_execution",
        input: "Preparing workspace",
        status: "running",
      }),
      // Kept: workspace preparation WITH deferredWork
      mkEntry({
        id: "prep-deferred",
        runId: run1,
        type: "command_execution",
        input: "Preparing workspace",
        deferredWork: { kind: "background" },
        status: "running",
      }),
      // Filtered: withdrawn assistant reply (cancelled + empty text + no attachments)
      mkEntry({
        id: "withdrawn-1",
        runId: run1,
        type: "assistant_message",
        messageId: MessageId.make("m-withdrawn"),
        text: "",
        status: "cancelled",
      }),
      // Kept: cancelled assistant reply with partial text
      mkEntry({
        id: "partial-1",
        runId: run1,
        type: "assistant_message",
        messageId: MessageId.make("m-partial"),
        text: "Partial answer",
        status: "cancelled",
      }),
      // Filtered: pending queued_turn user message
      mkEntry({
        id: "queued-1",
        runId: run2,
        type: "user_message",
        messageId: MessageId.make("m-queued"),
        inputIntent: "queued_turn",
        text: "Next prompt",
        status: "pending",
      }),
      // Filtered: unresolved active user_input_request (shown in bottom interrupt dock, never phantom block)
      mkEntry({
        id: "uir-pending",
        runId: run1,
        type: "user_input_request",
        requestId: "req-pending",
        status: "waiting",
        questions: [{ id: "q1", header: "Mode", question: "Pick mode?", options: [] }],
      }),
      // Kept: answered user_input_request
      mkEntry({
        id: "uir-1",
        runId: run1,
        type: "user_input_request",
        requestId: "req-42",
        status: "completed",
        questions: [{ id: "q1", header: "Mode", question: "Pick mode?", options: [] }],
        questionAnswer: {
          requestId: "req-42",
          answers: { q1: "Fast" },
          attachmentsByQuestionId: {},
        },
      }),
      // Filtered: folded async-answer user_message on the SAME runId
      mkEntry({
        id: "ans-folded",
        runId: run1,
        type: "user_message",
        messageId: MessageId.make("async-answer:req-42"),
        inputIntent: "prompt",
        text: "Fast",
        status: "completed",
      }),
      // Kept: async-answer user_message that started a LATER run (different runId)
      mkEntry({
        id: "ans-later-run",
        runId: run2,
        type: "user_message",
        messageId: MessageId.make("async-answer:req-42"),
        inputIntent: "prompt",
        text: "Fast (later run)",
        status: "completed",
      }),
      // Kept: notification item
      mkEntry({
        id: "notif-1",
        runId: run1,
        type: "notification",
        source: { kind: "command" },
        outcome: "completed",
        summary: "Background build finished",
        status: "completed",
      }),
    ];

    const filtered = filterVisibleTimelineItems(items);
    expect(filtered.map((e) => String(e.item.id))).toEqual([
      "prep-deferred",
      "partial-1",
      "uir-1",
      "ans-later-run",
      "notif-1",
    ]);

    // groupTimelineItems also applies filtering so raw visibleTurnItems stay clean
    const blocks = groupTimelineItems(items);
    expect(blocks.map((b) => b.key)).toEqual([
      "wg:prep-deferred",
      "partial-1",
      "uir-1",
      "ans-later-run",
      "notif-1",
    ]);
  });
});

describe("notification & resolved user_input_request presentation", () => {
  test("summarizes notification outcomes with distinct icons and tones", () => {
    const mkNotif = (outcome: "completed" | "failed" | "cancelled" | "updated" | "unknown") =>
      ({
        id: `n-${outcome}`,
        type: "notification",
        source: { kind: "subagent" },
        outcome,
        summary: `Task ${outcome}`,
        detail: "Extra details",
        status: "completed",
      }) as unknown as Extract<OrchestrationV2TurnItem, { readonly type: "notification" }>;

    expect(summarizeNotificationItem(mkNotif("completed"), UNICODE_ICONS)).toMatchObject({
      icon: UNICODE_ICONS.done,
      tone: "success",
      summary: "Task completed",
      detail: "Extra details",
    });
    expect(summarizeNotificationItem(mkNotif("failed"), UNICODE_ICONS)).toMatchObject({
      icon: UNICODE_ICONS.error,
      tone: "error",
    });
    expect(summarizeNotificationItem(mkNotif("cancelled"), UNICODE_ICONS)).toMatchObject({
      icon: UNICODE_ICONS.stop,
      tone: "muted",
    });
    expect(summarizeNotificationItem(mkNotif("updated"), UNICODE_ICONS)).toMatchObject({
      icon: UNICODE_ICONS.info,
      tone: "info",
    });

    const yanked = extractBlockYankText({
      kind: "item",
      key: "n-completed",
      entry: mkEntry(mkNotif("completed") as unknown as Record<string, unknown>),
    });
    expect(yanked?.text).toContain("Task completed");
    expect(yanked?.text).toContain("Extra details");
  });

  test("maps option value!==label (including empty string) and renders None selected for optional empty multiSelect", () => {
    const answered = {
      id: "uir-1",
      type: "user_input_request",
      requestId: "req-1",
      status: "completed",
      questions: [
        {
          id: "q1",
          header: "Tier",
          question: "Choose tier?",
          options: [
            { label: "Standard Tier", value: "1", description: "" },
            { label: "No Tier", value: "", description: "" },
          ],
        },
        {
          id: "q2",
          header: "EmptyVal",
          question: "Pick empty value?",
          options: [{ label: "Default None", value: "", description: "" }],
        },
        {
          id: "q3",
          header: "Extras",
          question: "Select optional extras",
          options: [{ label: "Metrics", value: "metrics", description: "" }],
          multiSelect: true,
          required: false,
        },
      ],
      questionAnswer: {
        requestId: "req-1",
        answers: { q1: "1", q2: "", q3: [] },
        attachmentsByQuestionId: {},
      },
    } as unknown as Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>;

    const res = summarizeUserInputRequestItem(answered);
    expect(res.resolved).toBe(true);
    expect(res.statusLabel).toBe("Answered");
    expect(res.entries).toEqual([
      { header: "Tier", question: "Choose tier?", answer: "Standard Tier" },
      { header: "EmptyVal", question: "Pick empty value?", answer: "Default None" },
      { header: "Extras", question: "Select optional extras", answer: "None selected" },
    ]);

    const pending = {
      id: "uir-2",
      type: "user_input_request",
      requestId: "req-2",
      status: "waiting",
      questions: [{ id: "q1", header: "DB", question: "Which database?", options: [] }],
    } as unknown as Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>;

    expect(summarizeUserInputRequestItem(pending).resolved).toBe(false);

    const dismissed = {
      ...pending,
      id: "uir-3",
      status: "cancelled",
    } as unknown as Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>;

    const dismissedSummary = summarizeUserInputRequestItem(dismissed);
    expect(dismissedSummary.resolved).toBe(true);
    expect(dismissedSummary.statusLabel).toBe("Dismissed");
  });
});

describe("work-item & work-group status parity", () => {
  test("treats waiting as active and distinguishes cancelled/interrupted/idle from completed", () => {
    const waitingCmd = {
      id: "c-wait",
      type: "command_execution",
      input: "npm run build",
      status: "waiting",
    } as unknown as OrchestrationV2TurnItem;
    const cancelledCmd = {
      id: "c-cancel",
      type: "command_execution",
      input: "npm test",
      status: "cancelled",
    } as unknown as OrchestrationV2TurnItem;
    const interruptedCmd = {
      id: "c-int",
      type: "command_execution",
      input: "bun test",
      status: "interrupted",
    } as unknown as OrchestrationV2TurnItem;
    const idleCmd = {
      id: "c-idle",
      type: "command_execution",
      input: "pending step",
      status: "idle",
    } as unknown as OrchestrationV2TurnItem;
    const doneCmd = {
      id: "c-done",
      type: "command_execution",
      input: "echo ok",
      status: "completed",
    } as unknown as OrchestrationV2TurnItem;

    expect(isWorkGroupActive([mkEntry(waitingCmd as unknown as Record<string, unknown>)])).toBe(true);
    expect(isWorkGroupActive([mkEntry(cancelledCmd as unknown as Record<string, unknown>)])).toBe(false);

    const waitSummary = summarizeWorkItem(waitingCmd, UNICODE_ICONS, "⠋");
    expect(waitSummary.isRunning).toBe(true);
    expect(waitSummary.icon).toBe("⠋");

    const cancelSummary = summarizeWorkItem(cancelledCmd, UNICODE_ICONS, "⠋");
    expect(cancelSummary.isRunning).toBe(false);
    expect(cancelSummary.icon).toBe(UNICODE_ICONS.stop);
    expect(cancelSummary.icon).not.toBe(UNICODE_ICONS.done);

    const intSummary = summarizeWorkItem(interruptedCmd, UNICODE_ICONS, "⠋");
    expect(intSummary.icon).toBe(UNICODE_ICONS.stop);

    const idleSummary = summarizeWorkItem(idleCmd, UNICODE_ICONS, "⠋");
    expect(idleSummary.isRunning).toBe(false);
    expect(idleSummary.icon).toBe(UNICODE_ICONS.idle);
    expect(idleSummary.icon).not.toBe(UNICODE_ICONS.done);

    const doneSummary = summarizeWorkItem(doneCmd, UNICODE_ICONS);
    expect(doneSummary.icon).toBe(UNICODE_ICONS.done);

    expect(
      summarizeWorkGroupStatus([mkEntry(cancelledCmd as unknown as Record<string, unknown>)], UNICODE_ICONS),
    ).toEqual({ icon: UNICODE_ICONS.stop, tone: "muted" });
    expect(
      summarizeWorkGroupStatus([mkEntry(idleCmd as unknown as Record<string, unknown>)], UNICODE_ICONS),
    ).toEqual({ icon: UNICODE_ICONS.idle, tone: "muted" });
  });
});

describe("subagent status & remoteChild parity", () => {
  test("spins only for active statuses and gives distinct non-spinning icons to terminal/idle states", () => {
    for (const active of ["pending", "running", "waiting"]) {
      const pres = resolveSubagentPresentation(active, UNICODE_ICONS, "⠙");
      expect(pres.isActive).toBe(true);
      expect(pres.icon).toBe("⠙");
      expect(pres.tone).toBe("info");
    }

    const completed = resolveSubagentPresentation("completed", UNICODE_ICONS, "⠙");
    expect(completed).toMatchObject({ isActive: false, icon: UNICODE_ICONS.done, tone: "success" });

    const failed = resolveSubagentPresentation("failed", UNICODE_ICONS, "⠙");
    expect(failed).toMatchObject({ isActive: false, icon: UNICODE_ICONS.error, tone: "error" });

    const cancelled = resolveSubagentPresentation("cancelled", UNICODE_ICONS, "⠙");
    expect(cancelled).toMatchObject({ isActive: false, icon: UNICODE_ICONS.stop, tone: "muted" });

    const interrupted = resolveSubagentPresentation("interrupted", UNICODE_ICONS, "⠙");
    expect(interrupted).toMatchObject({ isActive: false, icon: UNICODE_ICONS.stop, tone: "warning" });

    const rolledBack = resolveSubagentPresentation("rolled_back", UNICODE_ICONS, "⠙");
    expect(rolledBack).toMatchObject({
      status: "interrupted",
      isActive: false,
      icon: UNICODE_ICONS.stop,
      tone: "warning",
    });

    const idle = resolveSubagentPresentation("idle", UNICODE_ICONS, "⠙");
    expect(idle).toMatchObject({ isActive: false, icon: UNICODE_ICONS.idle, tone: "muted" });
  });

  test("reconciles projected subagent status with live child shell and maps parked idle to waiting", () => {
    const t1 = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
    const t2 = DateTime.makeUnsafe("2026-01-01T00:01:00.000Z");
    const item = {
      id: "sub-item-1",
      type: "subagent",
      subagentId: NodeId.make("node-1"),
      status: "completed",
      childThreadId: ThreadId.make("child-1"),
    } as unknown as Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>;

    const projectedSubagent = {
      id: NodeId.make("node-1"),
      status: "completed",
      startedAt: t1,
      completedAt: t1,
      updatedAt: t1,
    } as unknown as OrchestrationV2Subagent;

    const childShell = {
      status: "running" as const,
      activityRunStatus: "running" as const,
      activityRunStartedAt: t2,
      updatedAt: t2,
    };

    expect(resolveSubagentEffectiveStatus(item, projectedSubagent, childShell)).toBe("running");

    // Parked idle subagent displays as "waiting" (active); unparked idle stays "idle" (non-spinning)
    const parkedIdle = {
      ...projectedSubagent,
      status: "idle",
      parked: true,
    } as unknown as OrchestrationV2Subagent;
    const unparkedIdle = {
      ...projectedSubagent,
      status: "idle",
      parked: false,
    } as unknown as OrchestrationV2Subagent;
    expect(resolveSubagentEffectiveStatus(item, parkedIdle, null)).toBe("waiting");
    expect(resolveSubagentEffectiveStatus(item, unparkedIdle, null)).toBe("idle");
  });

  test("resolves local childThreadId and remoteChild targets via subagentThreadTarget (reconciling projected subagent)", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const localChild = ThreadId.make("child-local");
    const remoteChild = ThreadId.make("child-remote");

    expect(
      resolveSubagentOpenTarget(
        { childThreadId: localChild, remoteChild: undefined },
        null,
        envA,
        () => undefined,
        () => false,
      ),
    ).toEqual({ environmentId: envA, threadId: localChild });

    // Direct open when client has its own connected session to remote env
    expect(
      resolveSubagentOpenTarget(
        { childThreadId: null, remoteChild: undefined },
        {
          childThreadId: null,
          remoteChild: { environmentId: envB, threadId: remoteChild, label: "VPS" },
        },
        envA,
        (id) => (id === envB ? { connected: true } : undefined),
        () => true,
      ),
    ).toEqual({ environmentId: envB, threadId: remoteChild });

    // Linked fallback when client is not directly connected to remote env
    expect(
      resolveSubagentOpenTarget(
        {
          childThreadId: null,
          remoteChild: { environmentId: envB, threadId: remoteChild, label: "VPS" },
        },
        null,
        envA,
        () => undefined,
        (id) => id === envB,
      ),
    ).toEqual({
      environmentId: envB,
      threadId: remoteChild,
      linked: { viaEnvironmentId: envA, label: "VPS" },
    });

    // Nested local childThreadId inside a linked read-only thread (envB viewed via envA):
    // resolves on envB via envA when not directly connected to envB
    expect(
      resolveSubagentOpenTarget(
        { childThreadId: remoteChild, remoteChild: undefined },
        null,
        envB,
        () => undefined,
        () => false,
        { viaEnvironmentId: envA, label: "VPS" },
      ),
    ).toEqual({
      environmentId: envB,
      threadId: remoteChild,
      linked: { viaEnvironmentId: envA, label: "VPS" },
    });

    // Nested local childThreadId inside a linked read-only thread upgrades to direct
    // when this client has its own live connection to envB
    expect(
      resolveSubagentOpenTarget(
        { childThreadId: remoteChild, remoteChild: undefined },
        null,
        envB,
        (id) => (id === envB ? { connected: true } : undefined),
        () => true,
        { viaEnvironmentId: envA, label: "VPS" },
      ),
    ).toEqual({
      environmentId: envB,
      threadId: remoteChild,
    });
  });
});

describe("assistant fork guard parity (threadWorkflows.ts)", () => {
  const makeCaps = (canFork: boolean, handoff: boolean): OrchestrationV2ProviderCapabilities =>
    ({
      threads: { canForkThread: canFork, canForkFromTurn: canFork },
      identity: { nativeThreadIds: canFork ? "strong" : "weak" },
      context: { supportsFullThreadHandoff: handoff },
    }) as unknown as OrchestrationV2ProviderCapabilities;

  const mkProjection = (
    threadId: ThreadId,
    runStatus: ForkGuardProjection["runs"][number]["status"],
    capabilities?: OrchestrationV2ProviderCapabilities,
    providerSessionId: string | null = "ps-1",
  ): ForkGuardProjection =>
    ({
      thread: { id: threadId },
      runs: [{ id: RunId.make("run-1"), status: runStatus, providerThreadId: "pt-1" }],
      providerThreads: [{ id: "pt-1", providerSessionId }],
      providerSessions: capabilities
        ? [{ id: "ps-1", status: "ready", capabilities }]
        : [],
    }) as unknown as ForkGuardProjection;

  test("blocks fork on streaming/running items, non-forkable runs, and incapable providers", () => {
    const t1 = ThreadId.make("thread-1");
    const runningItem = mkEntry(
      {
        id: "a-run",
        type: "assistant_message",
        runId: RunId.make("run-1"),
        status: "running",
        text: "Streaming...",
      },
      t1,
    );
    const completedItem = mkEntry(
      {
        id: "a-done",
        type: "assistant_message",
        runId: RunId.make("run-1"),
        status: "completed",
        text: "Done.",
      },
      t1,
    );

    expect(canForkAssistantTimelineEntry(runningItem, mkProjection(t1, "completed", makeCaps(true, false)))).toBe(false);
    expect(canForkAssistantTimelineEntry(completedItem, mkProjection(t1, "running", makeCaps(true, false)))).toBe(false);
    expect(canForkAssistantTimelineEntry(completedItem, mkProjection(t1, "completed", makeCaps(false, false)))).toBe(false);
    expect(canForkAssistantTimelineEntry(completedItem, mkProjection(t1, "completed", makeCaps(true, false)))).toBe(true);
    expect(canForkAssistantTimelineEntry(completedItem, mkProjection(t1, "waiting", makeCaps(false, true)))).toBe(true);
    // Portable fallback when session capabilities are absent
    expect(canForkAssistantTimelineEntry(completedItem, mkProjection(t1, "completed", undefined))).toBe(true);
  });

  test("keeps portable fallback for detached providerSessionId even when a later incapable session is attached, and isolates inherited turns", () => {
    const parentId = ThreadId.make("thread-parent");
    const childId = ThreadId.make("thread-child");

    const completedParentItem = mkEntry(
      {
        id: "a-parent",
        type: "assistant_message",
        runId: RunId.make("run-1"),
        status: "completed",
        text: "Parent turn.",
      },
      parentId,
    );

    // Detached providerThread (providerSessionId === null) should NOT fall back to an unrelated incapable session
    const detachedWithIncapableSession = mkProjection(
      parentId,
      "completed",
      makeCaps(false, false),
      null,
    );
    expect(canForkAssistantTimelineEntry(completedParentItem, detachedWithIncapableSession)).toBe(true);

    // Inherited turn in a forked child thread: child projection has an incapable session,
    // but entry.sourceThreadId !== childProjection.thread.id so child's session must not block it
    const childProjection = mkProjection(childId, "completed", makeCaps(false, false));
    expect(canForkAssistantTimelineEntry(completedParentItem, childProjection)).toBe(true);

    // When explicit sourceProjection is provided for the inherited turn, its capabilities apply
    const incapableParentProjection = mkProjection(parentId, "completed", makeCaps(false, false));
    expect(
      canForkAssistantTimelineEntry(completedParentItem, childProjection, incapableParentProjection),
    ).toBe(false);
  });
});
