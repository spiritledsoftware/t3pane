import { describe, expect, test } from "bun:test";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type {
  QueuedThreadRun,
  ThreadQueueWorkflowState,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";

import {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  canThreadSteerActiveRun,
  deriveQueuedFollowUpBarState,
  deriveStopIndicator,
  executeCancelQueuedRun,
  executeEditQueuedRun,
  executePromoteOrResumeQueuedRun,
  executeResumeHeldQueue,
  executeRevertCheckpoint,
  executeStopThreadTurn,
  executeToggleInteractionMode,
  isPinnedThreadPane,
  isThreadExecutionLiveRunning,
  isThreadExecutionRunning,
  isThreadShellExecutionRunning,
  presentRunStop,
  resolveNextInteractionMode,
  resolvePinnedSurfaceThreadRef,
  resolveQueuedRunPromotionAction,
  resolveThreadComposerDispatchMode,
  resolveTimelineCheckpointEligibility,
  resolveUndoCheckpointEligibility,
  shouldSyncGlobalThreadModes,
  type ToastLevel,
} from "../src/state/threadExecution.ts";
import { buildThreadStatusContext, presentThreadForStatus } from "../src/state/threadStatus.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");
const PROJ_1 = ProjectId.make("proj-1");
const PROVIDER_ID = ProviderInstanceId.make("antigravity");
const SESSION_ID = ProviderSessionId.make("session-1");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pthread-1");
const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const NOW_DT = DateTime.makeUnsafe(NOW_ISO);

function makeShell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  const id = overrides.id ?? THREAD_A;
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: PROJ_1,
    title: "Test thread",
    providerInstanceId: PROVIDER_ID,
    modelSelection: {
      instanceId: PROVIDER_ID,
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
    activeProviderThreadId: PROVIDER_THREAD_ID,
    latestRunId: RunId.make("run-1"),
    latestRunRequestedAt: NOW_DT,
    latestRunStartedAt: NOW_DT,
    latestRunCompletedAt: null,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status: "completed",
    lastError: null,
    pendingRuntimeRequest: null,
    pendingGuestMessageCount: 0,
    latestVisibleMessage: null,
    latestUserMessageAt: NOW_DT,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: NOW_DT,
    updatedAt: NOW_DT,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeCapabilities(overrides?: {
  supportsActiveSteering?: boolean;
  supportsInterrupt?: boolean;
  supportsSteeringByInterruptRestart?: boolean;
  activeSteeringDuringCompaction?: boolean;
}) {
  return {
    sessions: {
      supportsPersistentSessions: true,
      supportsResume: true,
      supportsProviderSwitchingViaHandoff: true,
    },
    turns: {
      supportsActiveSteering: overrides?.supportsActiveSteering ?? true,
      supportsInterrupt: overrides?.supportsInterrupt ?? true,
      supportsSteeringByInterruptRestart: overrides?.supportsSteeringByInterruptRestart ?? false,
      activeSteeringDuringCompaction: overrides?.activeSteeringDuringCompaction ?? false,
      supportsNativeResume: true,
    },
    threads: {
      canForkThread: true,
      canForkFromTurn: true,
    },
    identity: {
      nativeThreadIds: "strong" as const,
    },
    context: {
      supportsFullThreadHandoff: true,
    },
  };
}

function makeProjection(overrides: Partial<ThreadStructure> = {}): ThreadStructure {
  const run1 = RunId.make("run-1");
  const msg1 = MessageId.make("msg-1");
  return {
    thread: {
      id: THREAD_A,
      projectId: PROJ_1,
      title: "Test thread",
      providerInstanceId: PROVIDER_ID,
      modelSelection: {
        instanceId: PROVIDER_ID,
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
        rootThreadId: THREAD_A,
      },
      forkedFrom: null,
      activeProviderThreadId: PROVIDER_THREAD_ID,
      createdAt: NOW_DT,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      unsettledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      deletedAt: null,
      createdBy: "user",
      creationSource: "web",
      historyOrigin: "native",
    } as ThreadStructure["thread"],
    runs: [
      {
        id: run1,
        ordinal: 1,
        status: "running",
        userMessageId: msg1,
        rootNodeId: NodeId.make("node-1"),
        providerInstanceId: PROVIDER_ID,
        providerThreadId: PROVIDER_THREAD_ID,
        activeAttemptId: null,
        requestedAt: NOW_DT,
        startedAt: NOW_DT,
        completedAt: null,
      } as ThreadStructure["runs"][number],
    ],
    messages: [
      {
        id: msg1,
        role: "user",
        text: "Hello",
        attachments: [],
        runId: run1,
        createdAt: NOW_DT,
      } as unknown as ThreadStructure["messages"][number],
    ],
    providerThreads: [
      {
        id: PROVIDER_THREAD_ID,
        appThreadId: THREAD_A,
        providerInstanceId: PROVIDER_ID,
        providerSessionId: SESSION_ID,
      } as ThreadStructure["providerThreads"][number],
    ],
    providerSessions: [
      {
        id: SESSION_ID,
        providerInstanceId: PROVIDER_ID,
        driver: "antigravity",
        status: "running",
        capabilities: makeCapabilities(),
        lastError: null,
      } as unknown as ThreadStructure["providerSessions"][number],
    ],
    attempts: [],
    providerTurns: [],
    nodes: [],
    turnItems: [],
    visibleTurnItems: [],
    subagents: [],
    runtimeRequests: [],
    checkpoints: [],
    checkpointScopes: [],
    contextHandoffs: [],
    ...overrides,
  } as ThreadStructure;
}

function makeSuccess<A>(value: A): AtomCommandResult<A, never> {
  return AsyncResult.success(value);
}

function makeFailure(message: string): AtomCommandResult<never, Error> {
  return AsyncResult.failure(Cause.fail(new Error(message)));
}

function makeInterrupted(): AtomCommandResult<never, never> {
  return AsyncResult.failure(Cause.interrupt(1));
}

function createToastRecorder() {
  const toasts: Array<{ message: string; level: ToastLevel }> = [];
  const pushToast = (message: string, level: ToastLevel) => {
    toasts.push({ message, level });
  };
  return { toasts, pushToast };
}

// ─── 1. Unified Running Predicate ────────────────────────────────────────────

describe("Unified running predicate", () => {
  test("treats preparing, starting, queued, running, waiting, and runless activityRunStatus as running", () => {
    const activeStatuses = ["preparing", "starting", "queued", "running", "waiting"] as const;
    for (const status of activeStatuses) {
      const shell = makeShell({ status, activeRunId: status === "queued" ? null : RunId.make("run-1") });
      expect(isThreadShellExecutionRunning(shell, { environmentId: ENV_LOCAL })).toBe(true);
    }

    // Runless activityRunStatus (e.g. provider-native subagent)
    const runless = makeShell({
      latestRunId: null,
      activeRunId: null,
      status: "completed",
      activityRunStatus: "running",
    });
    expect(isThreadShellExecutionRunning(runless, { environmentId: ENV_LOCAL })).toBe(true);
  });

  test("parks background-work waits at idle (non-running)", () => {
    const waitingOnBg = makeShell({
      status: "waiting",
      activeRunId: null,
      pendingBackgroundTasks: [
        {
          taskId: "subagent-1",
          kind: "subagent",
          description: "Working",
          holdsCompletion: true,
        } as NonNullable<OrchestrationV2ThreadShell["pendingBackgroundTasks"]>[number],
      ],
    });
    const presented = presentThreadForStatus(waitingOnBg, { environmentId: ENV_LOCAL });
    expect(presented.runtime?.status).toBe("idle");
    expect(isThreadExecutionRunning(presented)).toBe(false);
  });

  test("keeps disconnected (connecting/reconnecting/offline) threads non-live-running", () => {
    const runningShell = makeShell({ status: "running", activeRunId: RunId.make("run-1") });
    for (const phase of ["connecting", "reconnecting", "offline"] as const) {
      const baseContext = buildThreadStatusContext([
        { environmentId: ENV_LOCAL, thread: runningShell },
      ]);
      const context = {
        ...baseContext,
        connectionPhases: new Map([[ENV_LOCAL, phase]]),
      };
      const presented = presentThreadForStatus(runningShell, {
        environmentId: ENV_LOCAL,
        context,
      });
      // Still logically running for dispatch/context, but NOT live-running/spinning
      expect(isThreadExecutionRunning(presented)).toBe(true);
      expect(isThreadExecutionLiveRunning({ presented, nowMs: NOW_MS })).toBe(false);
    }

    const baseConnected = buildThreadStatusContext([
      { environmentId: ENV_LOCAL, thread: runningShell },
    ]);
    const connectedContext = {
      ...baseConnected,
      connectionPhases: new Map([[ENV_LOCAL, "connected" as const]]),
    };
    const connectedPresented = presentThreadForStatus(runningShell, {
      environmentId: ENV_LOCAL,
      context: connectedContext,
    });
    expect(isThreadExecutionLiveRunning({ presented: connectedPresented, nowMs: NOW_MS })).toBe(true);
  });
});

// ─── 2. Follow-Up Steering & Queue Downgrade ─────────────────────────────────

describe("Follow-up steering & queue downgrade", () => {
  test("allows steering when provider supports it and downgrades non-steerable providers to queue", () => {
    const steerableProj = makeProjection();
    expect(canThreadSteerActiveRun(steerableProj)).toBe(true);
    expect(
      resolveThreadComposerDispatchMode({
        running: true,
        canSteer: true,
        followUpBehavior: "steer",
      }),
    ).toBe("steer");

    const nonSteerableProj = makeProjection({
      providerSessions: [
        {
          id: SESSION_ID,
          providerInstanceId: PROVIDER_ID,
          driver: "antigravity",
          status: "running",
          capabilities: makeCapabilities({
            supportsActiveSteering: false,
            supportsSteeringByInterruptRestart: false,
          }),
          lastError: null,
        } as unknown as ThreadStructure["providerSessions"][number],
      ],
    });
    expect(canThreadSteerActiveRun(nonSteerableProj)).toBe(false);
    expect(
      resolveThreadComposerDispatchMode({
        running: true,
        canSteer: false,
        followUpBehavior: "steer",
      }),
    ).toBe("queue");
    expect(
      resolveThreadComposerDispatchMode({
        running: true,
        canSteer: false,
        followUpBehavior: "queue",
        steer: true,
      }),
    ).toBe("queue");
  });

  test("downgrades steering to queue during active /compact or pending Stop", () => {
    const run1 = RunId.make("run-1");
    const msg1 = MessageId.make("msg-1");
    const compactProj = makeProjection({
      messages: [
        {
          id: msg1,
          role: "user",
          text: "/compact",
          attachments: [],
          runId: run1,
          createdAt: NOW_DT,
        } as unknown as ThreadStructure["messages"][number],
      ],
    });
    expect(canThreadSteerActiveRun(compactProj)).toBe(false);

    const pendingStopProj = makeProjection({
      turnItems: [
        {
          id: TurnItemId.make("item-stop"),
          runId: run1,
          type: "run_interrupt_request",
          status: "running",
          message: "Stopping",
          startedAt: NOW_DT,
          updatedAt: NOW_DT,
        } as unknown as ThreadStructure["turnItems"][number],
      ],
    });
    expect(canThreadSteerActiveRun(pendingStopProj)).toBe(false);
    expect(
      resolveThreadComposerDispatchMode({
        running: true,
        canSteer: canThreadSteerActiveRun(pendingStopProj),
        followUpBehavior: "steer",
        steer: true,
      }),
    ).toBe("queue");
  });

  test("returns auto when idle", () => {
    expect(
      resolveThreadComposerDispatchMode({
        running: false,
        canSteer: false,
        followUpBehavior: "queue",
        steer: true,
      }),
    ).toBe("auto");
  });
});

// ─── 3. Queued Follow-Up Bar & Held-Queue Parity ─────────────────────────────

describe("Queued follow-up bar & held-queue parity", () => {
  const runActive = { id: RunId.make("run-active"), status: "running" } as ThreadQueueWorkflowState["activeRun"];
  const makeQueued = (overrides: Partial<QueuedThreadRun> = {}): QueuedThreadRun => ({
    run: { id: RunId.make("run-q1"), status: "queued" } as QueuedThreadRun["run"],
    text: "Guest visible text",
    attachments: [],
    messageId: MessageId.make("msg-q1"),
    stopBlocksPromotion: false,
    startsOwnTurn: false,
    ...overrides,
  });

  test("renders queued.text and respects canPromoteToSteer, stopBlocksPromotion, startsOwnTurn, and isHeld", () => {
    const q1 = makeQueued({ text: "From guest", context: { guest: { text: "From guest" } } as QueuedThreadRun["context"] });
    const qBlockedStop = makeQueued({
      run: { id: RunId.make("run-q2"), status: "queued" } as QueuedThreadRun["run"],
      text: "Blocked by stop",
      stopBlocksPromotion: true,
    });
    const qOwnTurn = makeQueued({
      run: { id: RunId.make("run-q3"), status: "queued" } as QueuedThreadRun["run"],
      text: "Fresh session",
      startsOwnTurn: true,
    });

    const wf: ThreadQueueWorkflowState = {
      activeRun: runActive,
      queuedRuns: [q1, qBlockedStop, qOwnTurn],
      isHeld: false,
      canPromoteToSteer: true,
      promoteSkipsCompaction: false,
      canSendNow: false,
    };

    const bar = deriveQueuedFollowUpBarState(wf);
    expect(bar.items[0]?.text).toBe("From guest");
    expect(bar.items[0]?.editable).toBe(false);
    expect(bar.items[0]?.canPromote).toBe(true);
    expect(bar.items[0]?.promotionAction).toEqual({
      kind: "promote",
      queuedRunId: q1.run.id,
      targetRunId: runActive!.id,
      label: "steer",
    });
    expect(bar.items[1]?.canPromote).toBe(false);
    expect(bar.items[2]?.canPromote).toBe(false);

    // Held queue with canSendNow allows resume ("send")
    const heldWf: ThreadQueueWorkflowState = {
      activeRun: null,
      queuedRuns: [makeQueued({ text: "Held prompt" })],
      isHeld: true,
      canPromoteToSteer: false,
      promoteSkipsCompaction: false,
      canSendNow: true,
    };
    const heldBar = deriveQueuedFollowUpBarState(heldWf);
    expect(heldBar.isHeld).toBe(true);
    expect(heldBar.canSendNow).toBe(true);
    expect(resolveQueuedRunPromotionAction(heldWf, heldWf.queuedRuns[0])).toEqual({
      kind: "resume",
      runId: heldWf.queuedRuns[0]!.run.id,
      label: "send",
    });
  });

  test("executeEditQueuedRun checks RPC result before loading composer or toasting", async () => {
    const queued = makeQueued({ text: "Follow up text" });
    const loaded: string[] = [];
    const { toasts, pushToast } = createToastRecorder();

    const failed = await executeEditQueuedRun({
      queued,
      cancel: async () => makeFailure("server rejected"),
      onLoaded: (t) => loaded.push(t),
      pushToast,
    });
    expect(failed).toBe(false);
    expect(loaded).toEqual([]);
    expect(toasts).toEqual([
      { message: "Could not edit queued follow-up: server rejected", level: "error" },
    ]);

    toasts.length = 0;
    const ok = await executeEditQueuedRun({
      queued,
      cancel: async () => makeSuccess(undefined),
      onLoaded: (t) => loaded.push(t),
      pushToast,
    });
    expect(ok).toBe(true);
    expect(loaded).toEqual(["Follow up text"]);
    expect(toasts).toEqual([{ message: "Loaded queued follow-up into composer", level: "info" }]);
  });

  test("executePromoteOrResumeQueuedRun, executeCancelQueuedRun, and executeResumeHeldQueue check RPC failures", async () => {
    const queued = makeQueued({ text: "Steer me" });
    const wf: ThreadQueueWorkflowState = {
      activeRun: runActive,
      queuedRuns: [queued],
      isHeld: false,
      canPromoteToSteer: true,
      promoteSkipsCompaction: false,
      canSendNow: false,
    };
    const { toasts, pushToast } = createToastRecorder();

    // Interrupted suppresses toast
    const interrupted = await executePromoteOrResumeQueuedRun({
      workflow: wf,
      queued,
      promote: async () => makeInterrupted(),
      resume: async () => makeSuccess(undefined),
      pushToast,
    });
    expect(interrupted).toBe(false);
    expect(toasts).toEqual([]);

    // Failure shows error toast
    const cancelFailed = await executeCancelQueuedRun({
      runId: queued.run.id,
      cancel: async () => makeFailure("already running"),
      pushToast,
    });
    expect(cancelFailed).toBe(false);
    expect(toasts[0]?.level).toBe("error");

    toasts.length = 0;
    const resumeOk = await executeResumeHeldQueue({
      resume: async () => makeSuccess(undefined),
      pushToast,
    });
    expect(resumeOk).toBe(true);
    expect(toasts).toEqual([{ message: "Resumed held queue", level: "info" }]);
  });
});

// ─── 4. Stop / Interrupt Parity ──────────────────────────────────────────────

describe("Stop / interrupt parity", () => {
  test("reflects stopping, unresponsive (Force stop), and background-work-stop states", () => {
    const run1 = RunId.make("run-1");
    const stoppingProj = makeProjection({
      turnItems: [
        {
          id: TurnItemId.make("item-stop"),
          runId: run1,
          type: "run_interrupt_request",
          status: "running",
          message: "Stopping",
          startedAt: NOW_DT,
          updatedAt: NOW_DT,
        } as unknown as ThreadStructure["turnItems"][number],
      ],
    });
    const runStop = presentRunStop(stoppingProj);
    expect(runStop?.state).toBe("stopping");
    expect(
      deriveStopIndicator({
        runStop,
        backgroundStopRequest: null,
        threadKey: "env-local:thread-a",
        pendingBackgroundTasks: [],
        nowMs: NOW_MS,
        isLiveRunning: true,
      }),
    ).toMatchObject({ state: "stopping", label: "Stopping…", tone: "warning", canStop: false });

    const unresponsive = { ...runStop!, state: "unresponsive" as const };
    expect(
      deriveStopIndicator({
        runStop: unresponsive,
        backgroundStopRequest: null,
        threadKey: "env-local:thread-a",
        pendingBackgroundTasks: [],
        nowMs: NOW_MS,
        isLiveRunning: true,
      }),
    ).toMatchObject({ state: "unresponsive", label: "Force stop", tone: "error", canStop: true, force: true });

    // Background work stop pending until retryAt expires
    const bgReq = {
      threadKey: "env-local:thread-a",
      taskIds: ["bg-1"],
      retryAt: NOW_MS + BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
    };
    expect(
      deriveStopIndicator({
        runStop: null,
        backgroundStopRequest: bgReq,
        threadKey: "env-local:thread-a",
        pendingBackgroundTasks: [{ taskId: "bg-1" }],
        nowMs: NOW_MS + 1_000,
        isLiveRunning: false,
      }).state,
    ).toBe("stopping-background");
    expect(
      deriveStopIndicator({
        runStop: null,
        backgroundStopRequest: bgReq,
        threadKey: "env-local:thread-a",
        pendingBackgroundTasks: [{ taskId: "bg-1" }],
        nowMs: NOW_MS + BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
        isLiveRunning: false,
      }).state,
    ).toBe("background");
  });

  test("executeStopThreadTurn checks RPC failures before toasting success", async () => {
    const { toasts, pushToast } = createToastRecorder();
    const failRes = await executeStopThreadTurn({
      runStop: null,
      backgroundStopRequest: null,
      threadKey: "env-local:thread-a",
      pendingBackgroundTasks: [],
      hasActiveRun: true,
      nowMs: NOW_MS,
      interrupt: async () => makeFailure("transport lost"),
      pushToast,
    });
    expect(failRes.ok).toBe(false);
    expect(toasts).toEqual([{ message: "Stop failed: transport lost", level: "error" }]);

    toasts.length = 0;
    const interruptedRes = await executeStopThreadTurn({
      runStop: null,
      backgroundStopRequest: null,
      threadKey: "env-local:thread-a",
      pendingBackgroundTasks: [],
      hasActiveRun: true,
      nowMs: NOW_MS,
      interrupt: async () => makeInterrupted(),
      pushToast,
    });
    expect(interruptedRes.ok).toBe(false);
    expect(toasts).toEqual([]);

    const bgStopRes = await executeStopThreadTurn({
      runStop: null,
      backgroundStopRequest: null,
      threadKey: "env-local:thread-a",
      pendingBackgroundTasks: [{ taskId: "bg-1" }],
      hasActiveRun: false,
      nowMs: NOW_MS,
      interrupt: async () => makeSuccess(undefined),
      pushToast,
    });
    expect(bgStopRes.ok).toBe(true);
    expect(bgStopRes.backgroundStopRequest?.taskIds).toEqual(["bg-1"]);
    expect(toasts).toEqual([{ message: "Interrupt requested", level: "warning" }]);
  });
});

// ─── 5. Pinned Split-Pane Targeting & Mode Helpers ───────────────────────────

describe("Pinned split-pane targeting & interaction mode", () => {
  test("identifies pinned panes and prevents global mode sync when pinned", () => {
    expect(
      resolvePinnedSurfaceThreadRef({
        boundThread: { environmentId: ENV_LOCAL, threadId: THREAD_B },
      }),
    ).toEqual({ environmentId: ENV_LOCAL, threadId: THREAD_B });

    expect(
      resolvePinnedSurfaceThreadRef({
        surfaceKind: "thread",
        surfaceParams: { environmentId: ENV_LOCAL, threadId: THREAD_B },
      }),
    ).toEqual({ environmentId: ENV_LOCAL, threadId: THREAD_B });

    expect(isPinnedThreadPane({ surfaceKind: "thread", surfaceParams: {} })).toBe(false);

    expect(
      shouldSyncGlobalThreadModes({ isPinnedPane: true, isPinnedToDifferentThread: false }),
    ).toBe(false);
    expect(
      shouldSyncGlobalThreadModes({ isPinnedPane: false, isPinnedToDifferentThread: true }),
    ).toBe(false);
    expect(
      shouldSyncGlobalThreadModes({ isPinnedPane: false, isPinnedToDifferentThread: false }),
    ).toBe(true);
  });

  test("toggles interactionMode and checks RPC result before applying", async () => {
    expect(resolveNextInteractionMode("plan")).toBe("default");
    expect(resolveNextInteractionMode("default")).toBe("plan");

    const applied: string[] = [];
    const { toasts, pushToast } = createToastRecorder();

    const fail = await executeToggleInteractionMode({
      current: "plan",
      persistToThread: async () => makeFailure("mode error"),
      onApplied: (next) => applied.push(next),
      pushToast,
    });
    expect(fail).toBe(false);
    expect(applied).toEqual([]);
    expect(toasts).toEqual([
      { message: "Could not switch interaction mode: mode error", level: "error" },
    ]);

    toasts.length = 0;
    const ok = await executeToggleInteractionMode({
      current: "plan",
      persistToThread: async () => makeSuccess(undefined),
      onApplied: (next) => applied.push(next),
      pushToast,
    });
    expect(ok).toBe(true);
    expect(applied).toEqual(["default"]);
    expect(toasts).toEqual([{ message: "Interaction mode: default", level: "info" }]);
  });
});

// ─── 6. Checkpoint Revert Parity ─────────────────────────────────────────────

describe("Checkpoint revert parity", () => {
  const ROOT_SCOPE = CheckpointScopeId.make("scope-root");

  function makeCheckpoint(overrides: {
    id: string;
    appRunOrdinal: number | null;
    ordinalWithinScope: number;
    status?: "ready" | "missing" | "error" | "stale";
    conversationOnly?: boolean;
  }) {
    return {
      id: CheckpointId.make(overrides.id),
      scopeId: ROOT_SCOPE,
      runId: overrides.appRunOrdinal === null ? null : RunId.make(`run-${overrides.appRunOrdinal}`),
      appRunOrdinal: overrides.appRunOrdinal,
      ordinalWithinScope: overrides.ordinalWithinScope,
      ref: CheckpointRef.make(`ref-${overrides.id}`),
      status: overrides.status ?? "ready",
      conversationOnly: overrides.conversationOnly ?? false,
      files: [],
      capturedAt: NOW_DT,
    } as unknown as ThreadStructure["checkpoints"][number];
  }

  test("requires turn-0 start checkpoint for turn 1 and rejects stale checkpoints", () => {
    const noStartProj = makeProjection({
      checkpoints: [makeCheckpoint({ id: "cp-1", appRunOrdinal: 1, ordinalWithinScope: 1 })],
      checkpointScopes: [],
    });
    const missingStart = resolveUndoCheckpointEligibility({
      projection: noStartProj,
      checkpointSummaries: [{ checkpointTurnCount: 1 }],
    });
    expect(missingStart.eligible).toBe(false);

    const staleStartProj = makeProjection({
      checkpoints: [
        makeCheckpoint({ id: "cp-0", appRunOrdinal: null, ordinalWithinScope: 0, status: "stale" }),
        makeCheckpoint({ id: "cp-1", appRunOrdinal: 1, ordinalWithinScope: 1 }),
      ],
      checkpointScopes: [],
    });
    expect(
      resolveUndoCheckpointEligibility({
        projection: staleStartProj,
        checkpointSummaries: [{ checkpointTurnCount: 1 }],
      }).eligible,
    ).toBe(false);

    const validStartProj = makeProjection({
      checkpoints: [
        makeCheckpoint({ id: "cp-0", appRunOrdinal: null, ordinalWithinScope: 0, status: "ready" }),
        makeCheckpoint({ id: "cp-1", appRunOrdinal: 1, ordinalWithinScope: 1 }),
      ],
      checkpointScopes: [],
    });
    const eligible = resolveUndoCheckpointEligibility({
      projection: validStartProj,
      checkpointSummaries: [{ checkpointTurnCount: 1 }],
    });
    expect(eligible.eligible).toBe(true);
    if (eligible.eligible) {
      expect(eligible.turnCount).toBe(0);
      expect(eligible.restoreFiles).toBe(true);
    }
  });

  test("sets restoreFiles: false for conversation-only checkpoints and checks RPC result", async () => {
    const convOnlyProj = makeProjection({
      checkpoints: [
        makeCheckpoint({
          id: "cp-conv",
          appRunOrdinal: 1,
          ordinalWithinScope: 1,
          status: "ready",
          conversationOnly: true,
        }),
      ],
      checkpointScopes: [],
    });
    const eligibility = resolveTimelineCheckpointEligibility({
      projection: convOnlyProj,
      checkpointId: "cp-conv",
      scopeId: ROOT_SCOPE,
    });
    expect(eligibility.eligible).toBe(true);
    if (!eligibility.eligible) return;
    expect(eligibility.restoreFiles).toBe(false);

    const calls: Array<{ restoreFiles?: boolean }> = [];
    const { toasts, pushToast } = createToastRecorder();

    const failed = await executeRevertCheckpoint({
      eligibility,
      revert: async (params) => {
        calls.push(params);
        return makeFailure("git dirty");
      },
      pushToast,
    });
    expect(failed).toBe(false);
    expect(calls[0]?.restoreFiles).toBe(false);
    expect(toasts).toEqual([{ message: "Revert failed: git dirty", level: "error" }]);

    toasts.length = 0;
    const ok = await executeRevertCheckpoint({
      eligibility,
      revert: async () => makeSuccess(undefined),
      pushToast,
    });
    expect(ok).toBe(true);
    expect(toasts).toEqual([{ message: "Conversation reverted to checkpoint", level: "success" }]);
  });
});
