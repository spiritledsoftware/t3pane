import { describe, expect, test } from "bun:test";
import {
  AVAILABLE_CONNECTION_STATE,
} from "@t3tools/client-runtime/connection";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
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
import { UNICODE_ICONS } from "../src/ui/theme/icons.ts";
import {
  makeConnectionState,
  makeThreadShell as makeSharedThreadShell,
} from "./helpers/mockRuntime.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeThreadShell(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  const createdAt = DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const visitedAt = DateTime.makeUnsafe("2026-12-20T11:30:00.000Z");
  const completedAt = DateTime.makeUnsafe("2026-12-20T11:45:00.000Z");
  return makeSharedThreadShell({
    title: "Coordinate subagents",
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: createdAt,
    latestRunStartedAt: createdAt,
    latestRunCompletedAt: completedAt,
    status: "completed",
    itemCount: 2,
    visibleItemCount: 2,
    createdAt,
    updatedAt: completedAt,
    lastVisitedAt: visitedAt,
    ...overrides,
  });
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

    const subagentCountOnlyWaiting = makeThreadShell({
      id: ThreadId.make("thread-subagent-count-only"),
      status: "completed",
      activeRunId: null,
      pendingBackgroundTasks: [],
      runningSubagentCount: 1,
    });

    const connectingContext = buildThreadStatusContext(
      [
        { environmentId: ENV_LOCAL, thread: runningThread },
        { environmentId: ENV_LOCAL, thread: subagentCountOnlyWaiting },
        { environmentId: ENV_LOCAL, thread: idleThread },
      ],
      { connectionStatesByEnv: new Map([[ENV_LOCAL, AVAILABLE_CONNECTION_STATE]]) },
    );

    for (const activeOrWaiting of [runningThread, subagentCountOnlyWaiting]) {
      const badge = resolveThreadStatusBadge(activeOrWaiting, UNICODE_ICONS, {
        environmentId: ENV_LOCAL,
        context: connectingContext,
        nowMs: NOW_MS,
      });
      expect(badge).toEqual({
        kind: "connecting",
        icon: UNICODE_ICONS.connecting,
        label: "Connecting",
        tone: "muted",
        urgent: false,
      });
      expect(isThreadStatusSpinning(badge.kind)).toBe(false);
      expect(
        isThreadActivelySpinning(activeOrWaiting, {
          environmentId: ENV_LOCAL,
          context: connectingContext,
          nowMs: NOW_MS,
        }),
      ).toBe(false);
      expect(shouldShowSidebarStatusLabel(badge)).toBe(true);
      expect(
        isThreadActiveTriage(
          presentThreadForStatus(activeOrWaiting, {
            environmentId: ENV_LOCAL,
            context: connectingContext,
          }),
          NOW_MS,
        ),
      ).toBe(true);
    }

    // Idle/done threads do NOT follow connection phase
    const idlePresented = presentThreadForStatus(idleThread, {
      environmentId: ENV_LOCAL,
      context: connectingContext,
    });
    expect(idlePresented.connectionPhase).toBeUndefined();
    expect(
      resolveThreadStatusBadge(idleThread, UNICODE_ICONS, {
        environmentId: ENV_LOCAL,
        context: connectingContext,
        nowMs: NOW_MS,
      }).kind,
    ).toBe("done");

    const offlineState = makeConnectionState({ phase: "offline", attempt: 0 });
    const waitingOfflineContext = buildThreadStatusContext(
      [{ environmentId: ENV_LOCAL, thread: waitingThread }],
      { connectionStatesByEnv: new Map([[ENV_LOCAL, offlineState]]) },
    );
    expect(
      resolveThreadStatusBadge(waitingThread, UNICODE_ICONS, {
        environmentId: ENV_LOCAL,
        context: waitingOfflineContext,
        nowMs: NOW_MS,
      }),
    ).toEqual({
      kind: "offline",
      icon: UNICODE_ICONS.offline,
      label: "Offline",
      tone: "muted",
      urgent: false,
    });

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
    const connectedState = makeConnectionState({ phase: "connected", attempt: 0 });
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
