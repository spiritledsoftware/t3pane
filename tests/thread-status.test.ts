import { describe, expect, test } from "bun:test";
import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
import type net from "node:net";
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { SurfaceManager, type SurfaceRecord } from "../src/daemon/surfaceManager.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import {
  buildThreadStatusContext,
  isThreadActivelySpinning,
  isThreadActiveTriage,
  isThreadSettled,
  isThreadStatusSpinning,
  presentThreadForStatus,
  resolveThreadStatusBadge,
  shouldShowSidebarStatusLabel,
} from "../src/state/threadStatus.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import { getIcons, UNICODE_ICONS } from "../src/ui/theme/icons.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const id = overrides.id ?? ThreadId.make("thread-1");
  const createdAt = DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const visitedAt = DateTime.makeUnsafe("2026-12-20T11:30:00.000Z");
  const completedAt = DateTime.makeUnsafe("2026-12-20T11:45:00.000Z");
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: ProjectId.make("proj-1"),
    title: "Coordinate subagents",
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    pullRequests: [],
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: createdAt,
    latestRunStartedAt: createdAt,
    latestRunCompletedAt: completedAt,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status: "completed",
    lastError: null,
    pendingRuntimeRequest: null,
    pendingGuestMessageCount: 0,
    latestVisibleMessage: null,
    latestUserMessageAt: createdAt,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 2,
    visibleItemCount: 2,
    createdAt,
    updatedAt: completedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: visitedAt,
    deletedAt: null,
    ...overrides,
  };
}

function dumpRenderer(renderer: {
  currentRenderBuffer: { getSpanLines(): Array<{ spans: Array<{ text: string }> }> };
}): string {
  return renderer.currentRenderBuffer
    .getSpanLines()
    .map((line) => line.spans.map((s) => s.text).join(""))
    .join("\n");
}

describe("resolveThreadStatusBadge", () => {
  test("shows Waiting instead of Done when a completed thread has a pending subagent task", () => {
    const thread = makeThreadShell({
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      runningSubagentCount: 1,
    });

    const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS });
    expect(badge).toEqual({
      kind: "waiting",
      icon: UNICODE_ICONS.queued,
      label: "Waiting",
      tone: "muted",
      urgent: false,
    });
    expect(isThreadStatusSpinning(badge.kind)).toBe(false);
    expect(isThreadActivelySpinning(thread, { nowMs: NOW_MS })).toBe(false);
    expect(isThreadWorking(presentThreadForStatus(thread))).toBe(true);
    expect(shouldShowSidebarStatusLabel(badge)).toBe(true);
  });

  test("shows Waiting while a subagent finished and awaits delivery (runningSubagentCount: 0)", () => {
    const thread = makeThreadShell({
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "sub-finished", kind: "subagent" }],
      runningSubagentCount: 0,
    });

    expect(resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe("waiting");
    expect(isThreadWorking(presentThreadForStatus(thread))).toBe(true);
  });

  test("shows Waiting when runningSubagentCount > 0 even if pendingBackgroundTasks is empty", () => {
    const thread = makeThreadShell({
      status: "completed",
      pendingBackgroundTasks: [],
      runningSubagentCount: 2,
    });

    expect(resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe("waiting");
    expect(isThreadWorking(presentThreadForStatus(thread))).toBe(true);
  });

  test("shows Waiting for awaited commands, PR watch monitors, and background_task entries", () => {
    for (const task of [
      { taskId: "cmd-wait", kind: "command" as const, awaited: true as const },
      {
        taskId: "pull-request-watch:github/org/repo#1",
        kind: "monitor" as const,
        awaited: true as const,
      },
      { taskId: "bg-1", kind: "background_task" as const },
    ]) {
      const thread = makeThreadShell({
        status: "completed",
        pendingBackgroundTasks: [task],
      });
      expect(resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe("waiting");
      expect(isThreadWorking(presentThreadForStatus(thread))).toBe(true);
    }
  });

  test("still shows Done for unawaited background commands (e.g. dev server) or monitors", () => {
    for (const task of [
      { taskId: "dev-server", kind: "command" as const },
      { taskId: "watch-log", kind: "monitor" as const },
    ]) {
      const thread = makeThreadShell({
        status: "completed",
        pendingBackgroundTasks: [task],
        runningSubagentCount: 0,
      });
      const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS });
      expect(badge).toEqual({
        kind: "done",
        icon: UNICODE_ICONS.done,
        label: "Done",
        tone: "success",
        urgent: false,
      });
      expect(isThreadWorking(presentThreadForStatus(thread))).toBe(false);
    }
  });

  test("shows Working when the parent turn is actively running alongside subagents", () => {
    const thread = makeThreadShell({
      status: "running",
      activeRunId: RunId.make("run-active"),
      activityRunStatus: "running",
      runningSubagentCount: 2,
      pendingBackgroundTasks: [],
    });

    const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS });
    expect(badge.kind).toBe("working");
    expect(badge.label).toBe("Working");
    expect(isThreadStatusSpinning(badge.kind)).toBe(true);
    expect(isThreadWorking(presentThreadForStatus(thread))).toBe(true);
  });

  test("shows Working during checkpoint-settling run status 'waiting' without subagents, and Waiting when subagents hold completion", () => {
    const checkpointSettling = makeThreadShell({
      status: "waiting",
      activeRunId: null,
      activityRunStatus: "waiting",
      pendingBackgroundTasks: [],
    });
    const settlingBadge = resolveThreadStatusBadge(checkpointSettling, UNICODE_ICONS, {
      nowMs: NOW_MS,
    });
    expect(settlingBadge.kind).toBe("working");
    expect(isThreadStatusSpinning(settlingBadge.kind)).toBe(true);

    const settlingWithSubagent = makeThreadShell({
      status: "waiting",
      activeRunId: null,
      activityRunStatus: "waiting",
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      runningSubagentCount: 1,
    });
    const subagentBadge = resolveThreadStatusBadge(settlingWithSubagent, UNICODE_ICONS, {
      nowMs: NOW_MS,
    });
    expect(subagentBadge.kind).toBe("waiting");
    expect(isThreadStatusSpinning(subagentBadge.kind)).toBe(false);
  });

  test("shows Waiting (not spinning Working) when an active run is blocked on a thread wait", () => {
    const thread = makeThreadShell({
      status: "running",
      activeRunId: RunId.make("run-wait"),
      activityRunStatus: "running",
      blockedOnThreadWait: true,
    });

    const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS });
    expect(badge).toEqual({
      kind: "waiting",
      icon: UNICODE_ICONS.queued,
      label: "Waiting",
      tone: "muted",
      urgent: false,
    });
    expect(isThreadStatusSpinning(badge.kind)).toBe(false);
    expect(isThreadWorking(presentThreadForStatus(thread))).toBe(true);
  });

  test("handles unseen failures, visited failures, stale lastError, and pending requests per T3 Code parity", () => {
    // Unseen failure overrides Waiting
    const unseenFailed = makeThreadShell({
      status: "failed",
      lastError: "Provider turn failed.",
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
    });
    expect(resolveThreadStatusBadge(unseenFailed, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe(
      "failed",
    );
    expect(isThreadWorking(presentThreadForStatus(unseenFailed))).toBe(false);

    // Visited failure settles, leaving active subagent as Waiting
    const visitedFailed = makeThreadShell({
      status: "failed",
      lastError: "Provider turn failed.",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
    });
    expect(resolveThreadStatusBadge(visitedFailed, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe(
      "waiting",
    );

    // Stale providerSession.lastError on a completed thread with running subagent still shows Waiting
    const staleErrorCompleted = makeThreadShell({
      status: "completed",
      lastError: "Earlier transient error",
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
    });
    expect(
      resolveThreadStatusBadge(staleErrorCompleted, UNICODE_ICONS, { nowMs: NOW_MS }).kind,
    ).toBe("waiting");

    // Pending approval overrides Waiting
    const approval = makeThreadShell({
      status: "completed",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
    });
    expect(resolveThreadStatusBadge(approval, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe(
      "approval",
    );
    expect(isThreadWorking(presentThreadForStatus(approval))).toBe(false);

    // Background task needing user action shows Needs you
    const userAction = makeThreadShell({
      status: "completed",
      pendingBackgroundTasks: [
        { taskId: "login", kind: "command", awaited: true, needsUserAction: true },
      ],
    });
    const actionBadge = resolveThreadStatusBadge(userAction, UNICODE_ICONS, { nowMs: NOW_MS });
    expect(actionBadge).toEqual({
      kind: "action",
      icon: UNICODE_ICONS.question,
      label: "Needs you",
      tone: "indigo",
      urgent: true,
    });
    expect(isThreadWorking(presentThreadForStatus(userAction))).toBe(false);
  });

  test("rolls up pending approvals and user input from hidden subagent children", () => {
    const parentId = ThreadId.make("parent-1");
    const childId = ThreadId.make("child-sub-1");
    const parent = makeThreadShell({
      id: parentId,
      status: "completed",
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent", childThreadId: childId }],
      runningSubagentCount: 1,
    });
    const childNeedsApproval = makeThreadShell({
      id: childId,
      creationSource: "mcp",
      status: "running",
      activeRunId: RunId.make("run-child"),
      activityRunStatus: "running",
      lineage: {
        parentThreadId: parentId,
        relationshipToParent: "subagent",
        rootThreadId: parentId,
      },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-child"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
    });

    const context = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: parent },
      { environmentId: ENV_LOCAL, thread: childNeedsApproval },
    ]);

    const badge = resolveThreadStatusBadge(parent, UNICODE_ICONS, {
      environmentId: ENV_LOCAL,
      context,
      nowMs: NOW_MS,
    });
    expect(badge.kind).toBe("approval");
    expect(badge.label).toBe("Approval");
    expect(isThreadWorking(presentThreadForStatus(parent, { environmentId: ENV_LOCAL, context }))).toBe(false);

    // A snoozed parent also wakes when its subagent needs approval
    const snoozedParent = makeThreadShell({
      ...parent,
      snoozedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      snoozedUntil: DateTime.makeUnsafe("2026-12-20T13:00:00.000Z"),
    });
    expect(
      effectiveSnoozed(
        presentThreadForStatus(snoozedParent, { environmentId: ENV_LOCAL, context }),
        { now: NOW_ISO },
      ),
    ).toBe(false);
  });

  test("marks parent as Working when a remote delegated child is running on a linked environment", () => {
    const parentId = ThreadId.make("parent-local");
    const remoteChildId = ThreadId.make("child-remote");
    const parent = makeThreadShell({
      id: parentId,
      status: "completed",
      pendingBackgroundTasks: [],
      runningSubagentCount: 0,
    });
    const remoteChild = makeThreadShell({
      id: remoteChildId,
      status: "running",
      activeRunId: RunId.make("run-remote"),
      activityRunStatus: "running",
      delegatedFrom: {
        environmentId: ENV_LOCAL,
        threadId: parentId,
        title: parent.title,
      },
    });

    const context = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: parent },
      { environmentId: ENV_REMOTE, thread: remoteChild },
    ]);

    const badge = resolveThreadStatusBadge(parent, UNICODE_ICONS, {
      environmentId: ENV_LOCAL,
      context,
      nowMs: NOW_MS,
    });
    expect(badge.kind).toBe("working");
    expect(isThreadWorking(presentThreadForStatus(parent, { environmentId: ENV_LOCAL, context }))).toBe(true);
  });

  test("keeps plan-mode settled threads with actionable proposed plans out of Working while keeping them in active triage", () => {
    const planThread = makeThreadShell({
      interactionMode: "plan",
      status: "completed",
      hasActionableProposedPlan: true,
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
    });
    const presentedPlan = presentThreadForStatus(planThread);
    expect(isThreadWorking(presentedPlan)).toBe(false);
    expect(isThreadActiveTriage(presentedPlan, NOW_MS)).toBe(true);

    // Visited failed thread with running subagents also stays in active triage
    const visitedFailedWaiting = makeThreadShell({
      status: "failed",
      lastError: "Provider turn failed.",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-12-20T11:45:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
    });
    const presentedFailed = presentThreadForStatus(visitedFailedWaiting);
    expect(isThreadWorking(presentedFailed)).toBe(false);
    expect(isThreadActiveTriage(presentedFailed, NOW_MS)).toBe(true);
  });

  test("does not mark interrupted, cancelled, quiet, or unvisited runs as Done once subagents clear", () => {
    for (const overrides of [
      { status: "interrupted" as const },
      { status: "cancelled" as const },
      { status: "completed" as const, latestRunQuiet: true },
      { status: "completed" as const, lastVisitedAt: null },
    ]) {
      const thread = makeThreadShell({
        ...overrides,
        pendingBackgroundTasks: [],
        runningSubagentCount: 0,
      });
      expect(resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe("idle");
    }
  });

  test("transitions back to Done once all subagents clear on an unread completed run", () => {
    const thread = makeThreadShell({
      status: "completed",
      pendingBackgroundTasks: [],
      runningSubagentCount: 0,
    });
    const badge = resolveThreadStatusBadge(thread, UNICODE_ICONS, { nowMs: NOW_MS });
    expect(badge).toEqual({
      kind: "done",
      icon: UNICODE_ICONS.done,
      label: "Done",
      tone: "success",
      urgent: false,
    });
  });

  test("treats only settledOverride === 'settled' as settled (ignoring historical settledAt)", () => {
    const historicallySettled = makeThreadShell({
      settledAt: DateTime.makeUnsafe("2026-12-20T11:20:00.000Z"),
      settledOverride: null,
    });
    expect(isThreadSettled(historicallySettled)).toBe(false);
    expect(resolveThreadStatusBadge(historicallySettled, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe(
      "done",
    );

    const explicitlyActive = makeThreadShell({
      settledAt: DateTime.makeUnsafe("2026-12-20T11:20:00.000Z"),
      settledOverride: "active",
    });
    expect(isThreadSettled(explicitlyActive)).toBe(false);

    const explicitlySettled = makeThreadShell({
      settledAt: null,
      settledOverride: "settled",
    });
    expect(isThreadSettled(explicitlySettled)).toBe(true);
    expect(resolveThreadStatusBadge(explicitlySettled, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe(
      "settled",
    );
  });

  test("gates plan status on interactionMode === 'plan' && hasActionableProposedPlan", () => {
    const defaultModeWithPlan = makeThreadShell({
      interactionMode: "default",
      hasActionableProposedPlan: true,
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
    });
    expect(resolveThreadStatusBadge(defaultModeWithPlan, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe(
      "idle",
    );

    const planModeWithPlan = makeThreadShell({
      interactionMode: "plan",
      hasActionableProposedPlan: true,
      lastVisitedAt: DateTime.makeUnsafe("2026-12-20T11:50:00.000Z"),
    });
    expect(resolveThreadStatusBadge(planModeWithPlan, UNICODE_ICONS, { nowMs: NOW_MS }).kind).toBe(
      "plan",
    );
  });

  test("surfaces environment connectionPhase (Connecting, Reconnecting, Offline) on active and waiting threads without spinning", () => {
    const runningThread = makeThreadShell({
      id: ThreadId.make("thread-running"),
      status: "running",
      activeRunId: RunId.make("run-live"),
      activityRunStatus: "running",
    });
    const waitingThread = makeThreadShell({
      id: ThreadId.make("thread-waiting-conn"),
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      runningSubagentCount: 1,
    });
    const idleThread = makeThreadShell({
      id: ThreadId.make("thread-idle-conn"),
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [],
      runningSubagentCount: 0,
    });

    const cases = [
      {
        name: "AVAILABLE_CONNECTION_STATE -> Connecting",
        state: AVAILABLE_CONNECTION_STATE,
        expectedKind: "connecting" as const,
        expectedLabel: "Connecting",
        expectedIcon: UNICODE_ICONS.connecting,
      },
      {
        name: "connecting attempt 1 -> Connecting",
        state: { phase: "connecting", attempt: 1, lastFailure: null } as unknown as SupervisorConnectionState,
        expectedKind: "connecting" as const,
        expectedLabel: "Connecting",
        expectedIcon: UNICODE_ICONS.connecting,
      },
      {
        name: "connecting attempt > 1 -> Reconnecting",
        state: { phase: "connecting", attempt: 2, lastFailure: null } as unknown as SupervisorConnectionState,
        expectedKind: "reconnecting" as const,
        expectedLabel: "Reconnecting",
        expectedIcon: UNICODE_ICONS.reconnecting,
      },
      {
        name: "backoff -> Reconnecting",
        state: { phase: "backoff", attempt: 2, lastFailure: null } as unknown as SupervisorConnectionState,
        expectedKind: "reconnecting" as const,
        expectedLabel: "Reconnecting",
        expectedIcon: UNICODE_ICONS.reconnecting,
      },
      {
        name: "offline -> Offline",
        state: { phase: "offline", attempt: 0, lastFailure: null } as unknown as SupervisorConnectionState,
        expectedKind: "offline" as const,
        expectedLabel: "Offline",
        expectedIcon: UNICODE_ICONS.offline,
      },
      {
        name: "blocked error -> Offline",
        state: {
          phase: "blocked",
          attempt: 1,
          lastFailure: { reason: "authentication", message: "Denied", traceId: null },
        } as unknown as SupervisorConnectionState,
        expectedKind: "offline" as const,
        expectedLabel: "Offline",
        expectedIcon: UNICODE_ICONS.offline,
      },
      {
        name: "blocked unsupported -> Offline",
        state: {
          phase: "blocked",
          attempt: 1,
          lastFailure: { reason: "unsupported", message: "Too old", traceId: null },
        } as unknown as SupervisorConnectionState,
        expectedKind: "offline" as const,
        expectedLabel: "Offline",
        expectedIcon: UNICODE_ICONS.offline,
      },
    ];

    const subagentCountOnlyWaiting = makeThreadShell({
      id: ThreadId.make("thread-subagent-count-only"),
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [],
      runningSubagentCount: 1,
    });

    for (const c of cases) {
      const context = buildThreadStatusContext(
        [
          { environmentId: ENV_LOCAL, thread: runningThread },
          { environmentId: ENV_LOCAL, thread: waitingThread },
          { environmentId: ENV_LOCAL, thread: subagentCountOnlyWaiting },
          { environmentId: ENV_LOCAL, thread: idleThread },
        ],
        { connectionStatesByEnv: new Map([[ENV_LOCAL, c.state]]) },
      );

      for (const activeOrWaiting of [runningThread, waitingThread, subagentCountOnlyWaiting]) {
        const badge = resolveThreadStatusBadge(activeOrWaiting, UNICODE_ICONS, {
          environmentId: ENV_LOCAL,
          context,
          nowMs: NOW_MS,
        });
        expect(badge).toEqual({
          kind: c.expectedKind,
          icon: c.expectedIcon,
          label: c.expectedLabel,
          tone: "muted",
          urgent: false,
        });
        expect(isThreadStatusSpinning(badge.kind)).toBe(false);
        expect(isThreadActivelySpinning(activeOrWaiting, { environmentId: ENV_LOCAL, context, nowMs: NOW_MS })).toBe(false);
        expect(shouldShowSidebarStatusLabel(badge)).toBe(true);
        expect(isThreadActiveTriage(presentThreadForStatus(activeOrWaiting, { environmentId: ENV_LOCAL, context }), NOW_MS)).toBe(true);
      }

      // Idle/done threads do NOT follow connection phase
      const idlePresented = presentThreadForStatus(idleThread, { environmentId: ENV_LOCAL, context });
      expect(idlePresented.connectionPhase).toBeUndefined();
      expect(
        resolveThreadStatusBadge(idleThread, UNICODE_ICONS, {
          environmentId: ENV_LOCAL,
          context,
          nowMs: NOW_MS,
        }).kind,
      ).toBe("done");
    }

    // Pending approvals/input still outrank offline/reconnecting status (upstream precedence)
    const approvalWhileOffline = makeThreadShell({
      status: "running",
      activeRunId: RunId.make("run-live"),
      activityRunStatus: "running",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-offline"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
    });
    const offlineState = { phase: "offline", attempt: 0, lastFailure: null } as unknown as SupervisorConnectionState;
    const connectedState = { phase: "connected", attempt: 0, lastFailure: null } as unknown as SupervisorConnectionState;
    const offlineContext = buildThreadStatusContext(
      [{ environmentId: ENV_LOCAL, thread: approvalWhileOffline }],
      { connectionStatesByEnv: new Map([[ENV_LOCAL, offlineState]]) },
    );
    expect(
      resolveThreadStatusBadge(approvalWhileOffline, UNICODE_ICONS, {
        environmentId: ENV_LOCAL,
        context: offlineContext,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("approval");

    // Root dynamic_tool_call is suppressed on thread badges just like auth_refresh
    const dynamicToolThread = makeThreadShell({
      status: "running",
      activeRunId: RunId.make("run-live"),
      activityRunStatus: "running",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-dtc"),
        kind: "dynamic_tool_call",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
    });
    expect(
      resolveThreadStatusBadge(dynamicToolThread, UNICODE_ICONS, {
        environmentId: ENV_LOCAL,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("working");

    // Remote delegated work is ignored when the remote environment is disconnected
    const parentId = ThreadId.make("parent-local-conn");
    const parent = makeThreadShell({
      id: parentId,
      status: "completed",
      pendingBackgroundTasks: [],
    });
    const remoteChild = makeThreadShell({
      id: ThreadId.make("child-remote-conn"),
      status: "running",
      activeRunId: RunId.make("run-remote"),
      activityRunStatus: "running",
      delegatedFrom: { environmentId: ENV_LOCAL, threadId: parentId, title: parent.title },
    });
    const disconnectedRemoteCtx = buildThreadStatusContext(
      [
        { environmentId: ENV_LOCAL, thread: parent },
        { environmentId: ENV_REMOTE, thread: remoteChild },
      ],
      {
        connectionStatesByEnv: new Map([
          [ENV_LOCAL, connectedState],
          [ENV_REMOTE, offlineState],
        ]),
      },
    );
    expect(
      resolveThreadStatusBadge(parent, UNICODE_ICONS, {
        environmentId: ENV_LOCAL,
        context: disconnectedRemoteCtx,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("done");
  });

  test("handles sparse thread shells omitting createdAt, updatedAt, pullRequests, and lineage without throwing", () => {
    const sparse = {
      id: ThreadId.make("sparse-1"),
      projectId: ProjectId.make("proj-1"),
      title: "Sparse thread",
      status: "idle",
      deletedAt: null,
      archivedAt: null,
    } as unknown as OrchestrationV2ThreadShell;

    const context = buildThreadStatusContext([{ environmentId: ENV_LOCAL, thread: sparse }]);
    const badge = resolveThreadStatusBadge(sparse, UNICODE_ICONS, {
      environmentId: ENV_LOCAL,
      context,
      nowMs: NOW_MS,
    });
    expect(badge.kind).toBe("idle");
  });
});

describe("SidebarSurface rendering for threads waiting on subagents", () => {
  test("renders Waiting label and icon (not Done) in the Working shelf, and rolls up child approval to Active", async () => {
    const registry = AtomRegistry.make();
    const projectId = ProjectId.make("proj-1");
    const waitingId = ThreadId.make("thread-waiting");
    const doneId = ThreadId.make("thread-done");
    const approvalParentId = ThreadId.make("thread-subagent-approval");
    const approvalChildId = ThreadId.make("child-approval");

    const catalogAtom = Atom.make({
      entries: new Map([
        [ENV_LOCAL, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
      ]),
    });

    const waitingThread = makeThreadShell({
      id: waitingId,
      projectId,
      title: "Orchestrate workers",
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [{ taskId: "sub-1", kind: "subagent" }],
      runningSubagentCount: 1,
    });
    const doneThread = makeThreadShell({
      id: doneId,
      projectId,
      title: "Finished task",
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [],
      runningSubagentCount: 0,
    });
    const approvalParent = makeThreadShell({
      id: approvalParentId,
      projectId,
      title: "Deploy with helper",
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [
        { taskId: "sub-deploy", kind: "subagent", childThreadId: approvalChildId },
      ],
      runningSubagentCount: 1,
    });
    const approvalChild = makeThreadShell({
      id: approvalChildId,
      projectId,
      creationSource: "mcp",
      title: "Deploy worker",
      status: "running",
      activeRunId: RunId.make("run-child"),
      activityRunStatus: "running",
      lineage: {
        parentThreadId: approvalParentId,
        relationshipToParent: "subagent",
        rootThreadId: approvalParentId,
      },
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-deploy"),
        kind: "command",
        blocking: true,
        createdAt: DateTime.makeUnsafe(NOW_ISO),
      },
    });

    const snapshotsAtom = Atom.make(
      new Map([
        [
          ENV_LOCAL,
          {
            projects: [{ id: projectId, title: "t3pane", workspaceRoot: "/t3pane", scripts: [] }],
            threads: [waitingThread, doneThread, approvalParent, approvalChild],
          },
        ],
      ]),
    );

    const stubRuntime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: { catalogValueAtom: catalogAtom },
        allShellSnapshotsAtom: snapshotsAtom,
        allServerConfigsAtom: Atom.make(new Map()),
        server: { configValueAtom: () => Atom.make(null) },
        shell: { stateValueAtom: () => Atom.make(null) },
        threadDetails: {
          threadAtom: () => Atom.make(null),
          isolatedTimelineVisibleTurnItemsAtom: () => Atom.make([]),
          pendingRequestsAtom: () => Atom.make(null),
          queueWorkflowAtom: () => Atom.make(null),
          checkpointSummariesAtom: () => Atom.make([]),
        },
      },
      notifyWakeup() {},
      async dispose() {
        await registry.dispose();
      },
    } as unknown as T3ClientRuntime;

    const appState = createAppState();
    const mux = new NoneMuxProvider();
    const surfaceManager = new SurfaceManager({
      runtime: stubRuntime,
      appState,
      mux,
      socketPath: "/tmp/unused.sock",
      cliEntryPath: "/unused",
      mountFn: mountSurface,
      onQuit: async () => {},
    });

    const fakeSocket = {
      destroyed: false,
      writable: true,
      write: () => true,
    } as unknown as net.Socket;
    const tty = await createSocketRenderer(fakeSocket, {
      surfaceId: "sidebar",
      cols: 44,
      rows: 26,
      pid: process.pid,
      env: {},
    });

    const surface: SurfaceRecord = {
      id: "sidebar",
      kind: "sidebar",
      primary: true,
      floating: false,
      params: {},
      paneId: null,
      socket: null,
      tty,
      title: "Sidebar",
    };

    try {
      await mountSurface(tty.renderer, surface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await Bun.sleep(150);
      tty.renderer.requestRender();
      await Bun.sleep(50);

      const rendered = dumpRenderer(tty.renderer);
      const lines = rendered.split("\n");
      const icons = getIcons(appState.tuiSettings().nerdFontIcons);

      // Finished thread keeps its checkmark (Done)
      const doneLine = lines.find((line) => line.includes("Finished task"));
      expect(doneLine).toBeDefined();
      expect(doneLine).toContain(icons.done);

      // Parent whose hidden subagent needs approval shows Approval (outside Working shelf)
      const approvalIdx = lines.findIndex((line) => line.includes("Deploy with helper"));
      expect(approvalIdx).toBeGreaterThan(-1);
      expect(lines[approvalIdx]).toContain(icons.warning);
      expect(lines[approvalIdx + 1]).toContain("Approval");

      // Only the waiting thread is in the Working shelf (count = 1), showing Waiting icon + label
      const workingHeader = lines.find((line) => /\bWorking\s+1\b/.test(line));
      expect(workingHeader).toBeDefined();

      const waitingTitleIdx = lines.findIndex((line) => line.includes("Orchestrate workers"));
      expect(waitingTitleIdx).toBeGreaterThan(-1);
      expect(lines[waitingTitleIdx]).toContain(icons.queued);
      expect(lines[waitingTitleIdx]).not.toContain(icons.done);
      expect(lines[waitingTitleIdx + 1]).toContain("Waiting");
    } finally {
      await tty.destroy();
      await stubRuntime.dispose();
    }
  });

  test("renders Reconnecting and Offline labels (non-spinning) for active/waiting threads when environment disconnects", async () => {
    const registry = AtomRegistry.make();
    const projectId = ProjectId.make("proj-1");
    const runningId = ThreadId.make("thread-live-disconn");
    const waitingId = ThreadId.make("thread-wait-disconn");

    const catalogAtom = Atom.make({
      entries: new Map([
        [ENV_LOCAL, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
        [ENV_REMOTE, { enabled: true, target: { label: "Remote" }, unsupportedReason: undefined }],
      ]),
    });

    const runningThread = makeThreadShell({
      id: runningId,
      projectId,
      title: "Build release",
      status: "running",
      activeRunId: RunId.make("run-rel"),
      activityRunStatus: "running",
    });
    const waitingThread = makeThreadShell({
      id: waitingId,
      projectId,
      title: "Remote workers",
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [{ taskId: "sub-r", kind: "subagent" }],
      runningSubagentCount: 1,
    });

    const snapshotsAtom = Atom.make(
      new Map([
        [
          ENV_LOCAL,
          {
            projects: [{ id: projectId, title: "t3pane", workspaceRoot: "/t3pane", scripts: [] }],
            threads: [runningThread],
          },
        ],
        [
          ENV_REMOTE,
          {
            projects: [{ id: projectId, title: "remote", workspaceRoot: "/remote", scripts: [] }],
            threads: [waitingThread],
          },
        ],
      ]),
    );

    const connectionStatesAtom = Atom.make(
      new Map<EnvironmentId, SupervisorConnectionState>([
        [
          ENV_LOCAL,
          { phase: "backoff", attempt: 2, lastFailure: null } as unknown as SupervisorConnectionState,
        ],
        [
          ENV_REMOTE,
          { phase: "offline", attempt: 0, lastFailure: null } as unknown as SupervisorConnectionState,
        ],
      ]),
    );

    const stubRuntime = {
      discovered: null,
      hasAuth: false,
      registry,
      atoms: {
        catalog: { catalogValueAtom: catalogAtom },
        allShellSnapshotsAtom: snapshotsAtom,
        allServerConfigsAtom: Atom.make(new Map()),
        allConnectionStatesAtom: connectionStatesAtom,
        server: { configValueAtom: () => Atom.make(null) },
        shell: { stateValueAtom: () => Atom.make(null) },
        threadDetails: {
          threadAtom: () => Atom.make(null),
          isolatedTimelineVisibleTurnItemsAtom: () => Atom.make([]),
          pendingRequestsAtom: () => Atom.make(null),
          queueWorkflowAtom: () => Atom.make(null),
          checkpointSummariesAtom: () => Atom.make([]),
        },
      },
      notifyWakeup() {},
      async dispose() {
        await registry.dispose();
      },
    } as unknown as T3ClientRuntime;

    const appState = createAppState();
    const mux = new NoneMuxProvider();
    const surfaceManager = new SurfaceManager({
      runtime: stubRuntime,
      appState,
      mux,
      socketPath: "/tmp/unused.sock",
      cliEntryPath: "/unused",
      mountFn: mountSurface,
      onQuit: async () => {},
    });

    const fakeSocket = {
      destroyed: false,
      writable: true,
      write: () => true,
    } as unknown as net.Socket;
    const tty = await createSocketRenderer(fakeSocket, {
      surfaceId: "sidebar",
      cols: 44,
      rows: 26,
      pid: process.pid,
      env: {},
    });

    const surface: SurfaceRecord = {
      id: "sidebar",
      kind: "sidebar",
      primary: true,
      floating: false,
      params: {},
      paneId: null,
      socket: null,
      tty,
      title: "Sidebar",
    };

    try {
      await mountSurface(tty.renderer, surface, {
        runtime: stubRuntime,
        appState,
        mux,
        surfaceManager,
      });
      await Bun.sleep(150);
      tty.renderer.requestRender();
      await Bun.sleep(50);

      const lines = dumpRenderer(tty.renderer).split("\n");
      const icons = getIcons(appState.tuiSettings().nerdFontIcons);

      const runningIdx = lines.findIndex((line) => line.includes("Build release"));
      expect(runningIdx).toBeGreaterThan(-1);
      expect(lines[runningIdx]).toContain(icons.reconnecting);
      expect(lines[runningIdx + 1]).toContain("Reconnecting");

      const waitingIdx = lines.findIndex((line) => line.includes("Remote workers"));
      expect(waitingIdx).toBeGreaterThan(-1);
      expect(lines[waitingIdx]).toContain(icons.offline);
      expect(lines[waitingIdx + 1]).toContain("Offline");
    } finally {
      await tty.destroy();
      await stubRuntime.dispose();
    }
  });
});
