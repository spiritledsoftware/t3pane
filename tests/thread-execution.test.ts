import { describe, expect, test } from "bun:test";
import { render } from "@opentui/solid";
import { createComponent } from "solid-js";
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
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import type net from "node:net";

import { SurfaceManager, type SurfaceRecord } from "../src/daemon/surfaceManager.ts";
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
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
  isBackgroundStopActive,
  isPinnedThreadPane,
  isThreadExecutionLiveRunning,
  isThreadExecutionRunning,
  presentRunStop,
  resolveEffectiveRunStop,
  resolveNextInteractionMode,
  resolvePinnedSurfaceThreadRef,
  resolveQueuedRunPromotionAction,
  resolveThreadComposerDispatchMode,
  resolveTimelineCheckpointEligibility,
  resolveUndoCheckpointEligibility,
  shouldSyncGlobalThreadModes,
  type BackgroundWorkStopRequest,
  type ToastLevel,
} from "../src/state/threadExecution.ts";
import { buildThreadStatusContext, presentThreadForStatus } from "../src/state/threadStatus.ts";
import { T3UiProvider, useT3Ui, type T3UiContextValue } from "../src/ui/context.tsx";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import { ThreadSurface } from "../src/ui/surfaces/ThreadSurface.tsx";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_PEER = EnvironmentId.make("env-peer");
const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");
const THREAD_SUB = ThreadId.make("thread-subagent");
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

function makeCheckpoint(overrides: {
  id: string;
  scopeId?: CheckpointScopeId;
  appRunOrdinal: number | null;
  ordinalWithinScope: number;
  status?: "ready" | "missing" | "error" | "stale";
  conversationOnly?: boolean;
}) {
  return {
    id: CheckpointId.make(overrides.id),
    scopeId: overrides.scopeId ?? CheckpointScopeId.make("scope-root"),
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

// ─── 1. Unified Running Predicate ────────────────────────────────────────────

describe("Unified running predicate", () => {
  test("treats preparing, starting, queued, running, waiting, and runless activityRunStatus as running", () => {
    const activeStatuses = ["preparing", "starting", "queued", "running", "waiting"] as const;
    for (const status of activeStatuses) {
      const shell = makeShell({
        status,
        activeRunId: status === "queued" ? null : RunId.make("run-1"),
      });
      const presented = presentThreadForStatus(shell, { environmentId: ENV_LOCAL });
      expect(isThreadExecutionRunning(presented)).toBe(true);
    }

    // Runless activityRunStatus (e.g. provider-native subagent)
    const runless = makeShell({
      latestRunId: null,
      activeRunId: null,
      status: "completed",
      activityRunStatus: "running",
    });
    expect(isThreadExecutionRunning(presentThreadForStatus(runless, { environmentId: ENV_LOCAL }))).toBe(true);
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
    expect(isThreadExecutionLiveRunning({ presented: connectedPresented, nowMs: NOW_MS })).toBe(
      true,
    );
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
  const runActive = {
    id: RunId.make("run-active"),
    status: "running",
  } as ThreadQueueWorkflowState["activeRun"];
  const makeQueued = (overrides: Partial<QueuedThreadRun> = {}): QueuedThreadRun => ({
    run: { id: RunId.make("run-q1"), status: "queued" } as QueuedThreadRun["run"],
    text: "Guest visible text",
    attachments: [],
    messageId: MessageId.make("msg-q1"),
    stopBlocksPromotion: false,
    startsOwnTurn: false,
    ...overrides,
  });

  test("renders queued.text, respects promotion guards, and preserves isHeld even when queuedRuns is empty", () => {
    const q1 = makeQueued({
      text: "From guest",
      context: { guest: { text: "From guest" } } as QueuedThreadRun["context"],
    });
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

    // Held queue with queuedRuns.length === 0 (e.g. held on delegated completion/notification)
    const emptyHeldWf: ThreadQueueWorkflowState = {
      activeRun: null,
      queuedRuns: [],
      isHeld: true,
      canPromoteToSteer: false,
      promoteSkipsCompaction: false,
      canSendNow: true,
    };
    const emptyHeldBar = deriveQueuedFollowUpBarState(emptyHeldWf);
    expect(emptyHeldBar.isHeld).toBe(true);
    expect(emptyHeldBar.canSendNow).toBe(true);
    expect(emptyHeldBar.totalCount).toBe(0);

    // Held queue with user queued run allows resume ("send")
    const heldWf: ThreadQueueWorkflowState = {
      activeRun: null,
      queuedRuns: [makeQueued({ text: "Held prompt" })],
      isHeld: true,
      canPromoteToSteer: false,
      promoteSkipsCompaction: false,
      canSendNow: true,
    };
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

    const interrupted = await executePromoteOrResumeQueuedRun({
      workflow: wf,
      queued,
      promote: async () => makeInterrupted(),
      resume: async () => makeSuccess(undefined),
      pushToast,
    });
    expect(interrupted).toBe(false);
    expect(toasts).toEqual([]);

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

// ─── 4. Stop / Interrupt & Force Stop Parity ─────────────────────────────────

describe("Stop / interrupt & force stop parity", () => {
  test("gates Force stop on threadForceStop capability, clears finished background runStop, and tracks background stop expiry", () => {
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
        canForceStop: true,
        backgroundStopRequest: null,
        threadKey: "env-local:thread-a",
        pendingBackgroundTasks: [],
        nowMs: NOW_MS,
        isLiveRunning: true,
      }),
    ).toMatchObject({ state: "stopping", label: "Stopping…", tone: "warning", canStop: false });

    const unresponsive = { ...runStop!, state: "unresponsive" as const };
    // Without threadForceStop capability -> stays "Stopping…"
    expect(
      deriveStopIndicator({
        runStop: unresponsive,
        canForceStop: false,
        backgroundStopRequest: null,
        threadKey: "env-local:thread-a",
        pendingBackgroundTasks: [],
        nowMs: NOW_MS,
        isLiveRunning: true,
      }),
    ).toMatchObject({ state: "stopping", label: "Stopping…", canStop: false, force: false });

    // With threadForceStop capability -> offers "Force stop"
    expect(
      deriveStopIndicator({
        runStop: unresponsive,
        canForceStop: true,
        backgroundStopRequest: null,
        threadKey: "env-local:thread-a",
        pendingBackgroundTasks: [],
        nowMs: NOW_MS,
        isLiveRunning: true,
      }),
    ).toMatchObject({
      state: "unresponsive",
      label: "Force stop",
      tone: "error",
      canStop: true,
      force: true,
    });

    // Background-only runStop clears when pendingBackgroundTasks is empty
    const bgRunStop = { ...unresponsive, background: true };
    expect(resolveEffectiveRunStop(bgRunStop, [])).toBeNull();
    expect(resolveEffectiveRunStop(bgRunStop, [{ taskId: "bg-1" }])).toEqual(bgRunStop);

    // Background work stop pending until retryAt expires
    const bgReq: BackgroundWorkStopRequest = {
      threadKey: "env-local:thread-a",
      taskIds: ["bg-1"],
      retryAt: NOW_MS + BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
    };
    expect(isBackgroundStopActive(bgReq, "env-local:thread-a", [{ taskId: "bg-1" }], NOW_MS + 1_000)).toBe(true);
    expect(
      isBackgroundStopActive(
        bgReq,
        "env-local:thread-a",
        [{ taskId: "bg-1" }],
        NOW_MS + BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
      ),
    ).toBe(false);
    expect(isBackgroundStopActive(bgReq, "env-local:thread-a", [], NOW_MS + 1_000)).toBe(false);
  });

  test("executeStopThreadTurn guards idle threads, arms bg stop before await, and dispatches forceStop when unresponsive", async () => {
    const { toasts, pushToast } = createToastRecorder();

    // Idle thread: no RPC, no toast
    let interruptCalled = false;
    const idleRes = await executeStopThreadTurn({
      runStop: null,
      canForceStop: true,
      backgroundStopRequest: null,
      threadKey: "env-local:thread-a",
      pendingBackgroundTasks: [],
      isRunning: false,
      hasActiveRun: false,
      nowMs: NOW_MS,
      interrupt: async () => {
        interruptCalled = true;
        return makeSuccess(undefined);
      },
      pushToast,
    });
    expect(idleRes).toBe(false);
    expect(interruptCalled).toBe(false);
    expect(toasts).toEqual([]);

    // Arms background stop with retryAt: null BEFORE awaiting interrupt, then updates retryAt on success
    const armedStates: Array<BackgroundWorkStopRequest | null> = [];
    const bgStopRes = await executeStopThreadTurn({
      runStop: null,
      canForceStop: false,
      backgroundStopRequest: null,
      threadKey: "env-local:thread-a",
      pendingBackgroundTasks: [{ taskId: "bg-1" }],
      isRunning: false,
      hasActiveRun: false,
      nowMs: NOW_MS,
      onArmBackgroundStop: (req) => armedStates.push(req),
      interrupt: async () => {
        expect(armedStates).toEqual([
          { threadKey: "env-local:thread-a", taskIds: ["bg-1"], retryAt: null },
        ]);
        return makeSuccess(undefined);
      },
      pushToast,
    });
    expect(bgStopRes).toBe(true);
    expect(armedStates).toEqual([
      { threadKey: "env-local:thread-a", taskIds: ["bg-1"], retryAt: null },
      {
        threadKey: "env-local:thread-a",
        taskIds: ["bg-1"],
        retryAt: NOW_MS + BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
      },
    ]);
    expect(toasts).toEqual([{ message: "Interrupt requested", level: "warning" }]);

    // Unresponsive + canForceStop calls forceStop(runId), NOT interrupt
    toasts.length = 0;
    const forceCalls: RunId[] = [];
    const forceRes = await executeStopThreadTurn({
      runStop: {
        state: "unresponsive",
        runId: RunId.make("run-stuck"),
        requestedAt: NOW_ISO,
        background: false,
      },
      canForceStop: true,
      backgroundStopRequest: null,
      threadKey: "env-local:thread-a",
      pendingBackgroundTasks: [],
      isRunning: true,
      hasActiveRun: true,
      nowMs: NOW_MS,
      interrupt: async () => {
        throw new Error("should not call interrupt");
      },
      forceStop: async (runId) => {
        forceCalls.push(runId);
        return makeSuccess({ outcome: "releasing", sharedWithThreadIds: [] });
      },
      pushToast,
    });
    expect(forceRes).toBe(true);
    expect(forceCalls).toEqual([RunId.make("run-stuck")]);
    expect(toasts).toEqual([
      { message: "Turn stopped; the agent is still shutting down", level: "info" },
    ]);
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

  test("requires turn-0 start checkpoint for turn 1, rejects stale checkpoints, and forces restoreFiles: false on local checkout (worktreePath === null)", () => {
    const noStartProj = makeProjection({
      checkpoints: [makeCheckpoint({ id: "cp-1", appRunOrdinal: 1, ordinalWithinScope: 1 })],
      checkpointScopes: [],
    });
    expect(
      resolveUndoCheckpointEligibility({
        projection: noStartProj,
        checkpointSummaries: [{ checkpointTurnCount: 1 }],
        worktreePath: "/tmp/wt",
      }).eligible,
    ).toBe(false);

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
        worktreePath: "/tmp/wt",
      }).eligible,
    ).toBe(false);

    const validStartProj = makeProjection({
      checkpoints: [
        makeCheckpoint({ id: "cp-0", appRunOrdinal: null, ordinalWithinScope: 0, status: "ready" }),
        makeCheckpoint({ id: "cp-1", appRunOrdinal: 1, ordinalWithinScope: 1, status: "ready" }),
      ],
      checkpointScopes: [],
    });

    // Worktree checkout restores files
    const wtEligible = resolveUndoCheckpointEligibility({
      projection: validStartProj,
      checkpointSummaries: [{ checkpointTurnCount: 1 }],
      worktreePath: "/tmp/wt",
    });
    expect(wtEligible.eligible).toBe(true);
    if (wtEligible.eligible) {
      expect(wtEligible.turnCount).toBe(0);
      expect(wtEligible.restoreFiles).toBe(true);
    }

    // Local checkout (worktreePath === null) forces restoreFiles: false
    const localEligible = resolveUndoCheckpointEligibility({
      projection: validStartProj,
      checkpointSummaries: [{ checkpointTurnCount: 1 }],
      worktreePath: null,
    });
    expect(localEligible.eligible).toBe(true);
    if (localEligible.eligible) {
      expect(localEligible.turnCount).toBe(0);
      expect(localEligible.restoreFiles).toBe(false);
    }
  });

  test("timeline checkpoint revert targets K - 1 (Turn 1 requires Turn 0 start checkpoint) and checks RPC result", async () => {
    // Turn 1 without Turn 0 start checkpoint -> rejected
    const missingTurn0Proj = makeProjection({
      checkpoints: [makeCheckpoint({ id: "cp-1", appRunOrdinal: 1, ordinalWithinScope: 1 })],
      checkpointScopes: [],
    });
    expect(
      resolveTimelineCheckpointEligibility({
        projection: missingTurn0Proj,
        checkpointId: "cp-1",
        scopeId: ROOT_SCOPE,
        worktreePath: "/tmp/wt",
      }).eligible,
    ).toBe(false);

    // Turn 1 with conversation-only Turn 0 -> targets cp-0 (turn 0) with restoreFiles: false
    const withConvTurn0Proj = makeProjection({
      checkpoints: [
        makeCheckpoint({
          id: "cp-0",
          appRunOrdinal: null,
          ordinalWithinScope: 0,
          status: "ready",
          conversationOnly: true,
        }),
        makeCheckpoint({
          id: "cp-1",
          appRunOrdinal: 1,
          ordinalWithinScope: 1,
          status: "ready",
        }),
      ],
      checkpointScopes: [],
    });
    const eligibility = resolveTimelineCheckpointEligibility({
      projection: withConvTurn0Proj,
      checkpointId: "cp-1",
      scopeId: ROOT_SCOPE,
      worktreePath: "/tmp/wt",
    });
    expect(eligibility.eligible).toBe(true);
    if (!eligibility.eligible) return;
    expect(eligibility.turnCount).toBe(0);
    expect(eligibility.checkpoint.id).toBe(CheckpointId.make("cp-0"));
    expect(eligibility.restoreFiles).toBe(false);

    const calls: Array<{ turnCount: number; checkpointId: string; restoreFiles?: boolean }> = [];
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
    expect(calls[0]).toMatchObject({ turnCount: 0, checkpointId: "cp-0", restoreFiles: false });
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

// ─── 7. Mounted T3UiProvider / ThreadSurface Integration Tests ───────────────

async function mountTestProvider(options: {
  readonly surfaceParams?: Record<string, string>;
  readonly threads?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly detailProjectionByThread?: ReadonlyMap<string, ThreadStructure>;
  readonly runStopByThread?: ReadonlyMap<
    string,
    ReturnType<typeof presentRunStop>
  >;
  readonly queueWorkflowByThread?: ReadonlyMap<string, ThreadQueueWorkflowState>;
  readonly checkpointSummariesByThread?: ReadonlyMap<
    string,
    ReadonlyArray<{ readonly checkpointTurnCount: number }>
  >;
  readonly threadForceStop?: boolean;
}) {
  const registry = AtomRegistry.make();
  const recordedCommands: Array<{ readonly name: string; readonly payload: unknown }> = [];

  const makeRecordedCmd = <R = undefined>(name: string, resultValue: R = undefined as R) => ({
    label: name,
    run: (_reg: unknown, payload: unknown) => {
      recordedCommands.push({ name, payload });
      return Effect.succeed(resultValue);
    },
  });

  const threads = options.threads ?? [
    makeShell({ id: THREAD_A, runtimeMode: "auto", interactionMode: "default", status: "completed" }),
  ];

  const catalogAtom = Atom.make({
    entries: new Map([
      [ENV_LOCAL, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
    ]),
  });
  const snapshotsAtom = Atom.make(
    new Map([
      [
        ENV_LOCAL,
        {
          projects: [{ id: PROJ_1, title: "t3pane", workspaceRoot: "/t3pane", scripts: [] }],
          threads,
        },
      ],
    ]),
  );
  const serverConfig = {
    environment: {
      environmentId: ENV_LOCAL,
      capabilities: {
        threadForceStop: options.threadForceStop ?? true,
      },
    },
    providers: [],
  };
  const serverConfigsAtom = Atom.make(new Map([[ENV_LOCAL, serverConfig]]));

  const stubRuntime = {
    discovered: null,
    hasAuth: false,
    registry,
    atoms: {
      catalog: { catalogValueAtom: catalogAtom },
      allShellSnapshotsAtom: snapshotsAtom,
      allServerConfigsAtom: serverConfigsAtom,
      server: { configValueAtom: () => Atom.make(serverConfig) },
      shell: { stateValueAtom: () => Atom.make(null) },
      threadDetails: {
        threadAtom: (ref: { environmentId: EnvironmentId; threadId: ThreadId }) =>
          Atom.make(
            options.detailProjectionByThread?.has(ref.threadId)
              ? {
                  environmentId: ref.environmentId,
                  projection: options.detailProjectionByThread.get(ref.threadId)!,
                }
              : null,
          ),
        isolatedTimelineVisibleTurnItemsAtom: () => Atom.make([]),
        pendingRequestsAtom: () => Atom.make(null),
        queueWorkflowAtom: (ref: { threadId: ThreadId }) =>
          Atom.make(options.queueWorkflowByThread?.get(ref.threadId) ?? null),
        runStopAtom: (ref: { threadId: ThreadId }) =>
          Atom.make(options.runStopByThread?.get(ref.threadId) ?? null),
        checkpointSummariesAtom: (ref: { threadId: ThreadId }) =>
          Atom.make(options.checkpointSummariesByThread?.get(ref.threadId) ?? []),
      },
      threadCommands: {
        startTurn: makeRecordedCmd("startTurn"),
        interruptTurn: makeRecordedCmd("interruptTurn"),
        setRuntimeMode: makeRecordedCmd("setRuntimeMode"),
        setInteractionMode: makeRecordedCmd("setInteractionMode"),
        revertCheckpoint: makeRecordedCmd("revertCheckpoint"),
        promoteQueuedRun: makeRecordedCmd("promoteQueuedRun"),
        cancelQueuedRun: makeRecordedCmd("cancelQueuedRun"),
        resumeThreadQueue: makeRecordedCmd("resumeThreadQueue"),
      },
      orchestration: {
        forceStopThread: makeRecordedCmd("forceStopThread", {
          outcome: "stopped",
          sharedWithThreadIds: [],
        }),
      },
    },
    notifyWakeup() {},
    async dispose() {
      await registry.dispose();
    },
  } as unknown as T3ClientRuntime;

  const appState = createAppState();
  appState.selectThread(ENV_LOCAL, THREAD_A);
  appState.setRuntimeMode("auto");
  appState.setInteractionMode("default");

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
    surfaceId: "thread-pinned-1",
    cols: 100,
    rows: 30,
    pid: process.pid,
    env: {},
  });
  const renderer = tty.renderer;

  const surface: SurfaceRecord = {
    id: "thread-pinned-1",
    kind: "thread",
    title: "Pinned Thread",
    params: options.surfaceParams ?? {},
    paneId: null,
    primary: false,
    floating: false,
    socket: null,
    tty,
  };

  let capturedUi: T3UiContextValue | null = null;
  function Probe() {
    capturedUi = useT3Ui();
    return createComponent(ThreadSurface, { standalone: true });
  }

  await render(
    () =>
      createComponent(T3UiProvider, {
        managerContext: { runtime: stubRuntime, appState, surfaceManager, mux },
        surface,
        get children() {
          return createComponent(Probe, {});
        },
      }),
    renderer,
  );
  await new Promise((r) => setTimeout(r, 20));

  return {
    ui: capturedUi!,
    appState,
    recordedCommands,
    cleanup: async () => {
      renderer.destroy();
      await stubRuntime.dispose();
    },
  };
}

describe("Mounted T3UiProvider / ThreadSurface execution & split-pane parity", () => {
  test("idle subagent split pane omitted from allThreads() sends, toggles modes, force-stops, and undoes against its own hydrated projection without mutating global appState", async () => {
    const subProj = makeProjection({
      thread: {
        ...makeProjection().thread,
        id: THREAD_SUB,
        runtimeMode: "approval-required",
        interactionMode: "plan",
        worktreePath: null,
      },
      runs: [
        {
          ...makeProjection().runs[0]!,
          status: "completed",
        },
      ],
      checkpoints: [
        makeCheckpoint({ id: "cp-0", appRunOrdinal: null, ordinalWithinScope: 0, status: "ready" }),
        makeCheckpoint({ id: "cp-1", appRunOrdinal: 1, ordinalWithinScope: 1, status: "ready" }),
      ],
      checkpointScopes: [],
    });

    const ctx = await mountTestProvider({
      surfaceParams: { environmentId: ENV_LOCAL, threadId: THREAD_SUB },
      // Notice THREAD_SUB is intentionally absent from allThreads() (simulating omitIdleSubagents: true)
      threads: [makeShell({ id: THREAD_A, runtimeMode: "auto", interactionMode: "default" })],
      detailProjectionByThread: new Map([[THREAD_SUB, subProj]]),
      runStopByThread: new Map([
        [
          THREAD_SUB,
          {
            state: "unresponsive",
            runId: RunId.make("run-sub-stuck"),
            requestedAt: NOW_ISO,
            background: false,
          },
        ],
      ]),
      checkpointSummariesByThread: new Map([[THREAD_SUB, [{ checkpointTurnCount: 1 }]]]),
      threadForceStop: true,
    });

    try {
      // 1. Global appState modes were NOT overwritten by pinned subagent pane
      expect(ctx.appState.runtimeMode()).toBe("auto");
      expect(ctx.appState.interactionMode()).toBe("default");
      expect(ctx.ui.evaluateWhenContext().values.turnRunning).toBe(false);
      expect(ctx.ui.evaluateWhenContext().values.draftThreadRoute).toBe(false);

      // 2. sendPrompt targets THREAD_SUB using its own modes
      const sent = await ctx.ui.sendPrompt({ text: "Follow up on subagent" });
      expect(sent).toBe(true);
      const startTurn = ctx.recordedCommands.find((c) => c.name === "startTurn");
      expect(startTurn).toBeDefined();
      expect(
        (startTurn!.payload as { input: { threadId: string; runtimeMode: string; interactionMode: string } }).input,
      ).toMatchObject({
        threadId: THREAD_SUB,
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });

      // 3. composer.mode & composer.togglePlanMode target THREAD_SUB without mutating global appState
      await ctx.ui.dispatchCommand("composer.mode");
      await ctx.ui.dispatchCommand("composer.togglePlanMode");
      expect(ctx.appState.runtimeMode()).toBe("auto");
      expect(ctx.appState.interactionMode()).toBe("default");
      const setRuntimeMode = ctx.recordedCommands.find((c) => c.name === "setRuntimeMode");
      const setInteractionMode = ctx.recordedCommands.find((c) => c.name === "setInteractionMode");
      expect(setRuntimeMode).toBeDefined();
      expect(setInteractionMode).toBeDefined();
      expect(
        (setRuntimeMode!.payload as { input: { threadId: string; runtimeMode: string } }).input,
      ).toEqual({ threadId: THREAD_SUB, runtimeMode: "auto-accept-edits" });
      expect(
        (setInteractionMode!.payload as { input: { threadId: string; interactionMode: string } }).input,
      ).toEqual({ threadId: THREAD_SUB, interactionMode: "default" });

      // 4. thread.stop dispatches orchestration.forceStopThread (not interruptTurn) when unresponsive & capable
      await ctx.ui.dispatchCommand("thread.stop");
      expect(ctx.recordedCommands.some((c) => c.name === "interruptTurn")).toBe(false);
      const forceStopCmd = ctx.recordedCommands.find((c) => c.name === "forceStopThread");
      expect(forceStopCmd).toBeDefined();
      expect(
        (forceStopCmd!.payload as { input: { threadId: string; runId: string } }).input,
      ).toEqual({ threadId: THREAD_SUB, runId: RunId.make("run-sub-stuck") });

      // 5. thread.undo opens confirm overlay with restoreFiles: false for local checkout (worktreePath: null)
      await ctx.ui.dispatchCommand("thread.undo");
      const overlay = ctx.appState.overlay();
      expect(overlay.kind).toBe("confirm");
      if (overlay.kind === "confirm") {
        overlay.onConfirm();
        await new Promise((r) => setTimeout(r, 10));
      }
      const revertCmd = ctx.recordedCommands.find((c) => c.name === "revertCheckpoint");
      expect(revertCmd).toBeDefined();
      expect(
        (revertCmd!.payload as { input: { threadId: string; turnCount: number; restoreFiles?: boolean } }).input,
      ).toMatchObject({
        threadId: THREAD_SUB,
        turnCount: 0,
        restoreFiles: false,
      });
    } finally {
      await ctx.cleanup();
    }
  });

  test("linked read-only pinned pane rejects mutations even when targetThread is explicitly passed", async () => {
    const ctx = await mountTestProvider({
      surfaceParams: {
        environmentId: ENV_LOCAL,
        threadId: THREAD_B,
        viaEnvironmentId: ENV_PEER,
      },
      threads: [
        makeShell({ id: THREAD_A }),
        makeShell({ id: THREAD_B, status: "running", activeRunId: RunId.make("run-b") }),
      ],
    });

    try {
      const explicitRef = { environmentId: ENV_LOCAL, threadId: THREAD_B };
      const sent = await ctx.ui.sendPrompt({ text: "Blocked", targetThread: explicitRef });
      expect(sent).toBe(false);
      await ctx.ui.dispatchCommand("thread.stop", { targetThread: explicitRef });
      await ctx.ui.dispatchCommand("thread.undo", { targetThread: explicitRef });
      await ctx.ui.dispatchCommand("composer.mode", { targetThread: explicitRef });
      await ctx.ui.dispatchCommand("composer.togglePlanMode", { targetThread: explicitRef });
      expect(ctx.recordedCommands).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  });

  test("evaluateWhenContext().turnRunning tracks pinned pane running state independently of global active thread", async () => {
    const ctx = await mountTestProvider({
      surfaceParams: { environmentId: ENV_LOCAL, threadId: THREAD_B },
      threads: [
        makeShell({ id: THREAD_A, status: "completed", activeRunId: null }),
        makeShell({ id: THREAD_B, status: "preparing", activeRunId: RunId.make("run-b") }),
      ],
    });

    try {
      expect(ctx.ui.evaluateWhenContext().values.turnRunning).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  });
});
