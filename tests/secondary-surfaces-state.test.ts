import { describe, expect, test } from "bun:test";
import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  ConnectionTransientError,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ThreadId,
  type PeerLinkSummary,
  type ServerProvider,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowRunsSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  MAX_VISIBLE_ARCHIVED_THREADS,
  clampSelectionIndex,
  deriveEnvironmentConnectionStatus,
  derivePeerLinkPresentation,
  deriveProviderStatusPresentation,
  deriveWorkflowDefinitionsEmptyState,
  deriveWorkflowNodePresentation,
  deriveWorkflowRunFeed,
  formatPullRequestMergeMethod,
  nextPullRequestMergeMethod,
  resolveServerSettings,
  resolveWorkflowLinkedThread,
  sliceVisibleArchivedThreads,
} from "../src/state/secondarySurfaces.ts";

function makeRun(overrides: Partial<WorkflowRun> & { readonly runId: string }): WorkflowRun {
  return {
    workflow: "deploy",
    version: 1,
    title: overrides.runId,
    status: "running",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    ...overrides,
  };
}

function makeQuestion(
  overrides: Partial<WorkflowQuestion> & { readonly runId: string; readonly name: string },
): WorkflowQuestion {
  return {
    request: { title: "Approve?" },
    askedAt: "2026-01-01T00:01:00.000Z",
    thread: null,
    ...overrides,
  };
}

function makeConnectionState(
  overrides: Partial<SupervisorConnectionState>,
): SupervisorConnectionState {
  return {
    desired: true,
    network: "online",
    phase: "connected",
    stage: null,
    attempt: 1,
    generation: 1,
    lastFailure: null,
    retryAt: null,
    refusedRouteIds: [],
    ...overrides,
  };
}

function makePeerLink(overrides: Partial<PeerLinkSummary> = {}): PeerLinkSummary {
  return {
    environmentId: EnvironmentId.make("peer-1"),
    label: "Build Box",
    urls: ["https://build.local:3773"],
    access: "full-access",
    status: "reachable",
    expiresAt: DateTime.makeUnsafe("2026-02-01T00:00:00.000Z"),
    lastError: null,
    ...overrides,
  } as PeerLinkSummary;
}

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: "codex",
    driver: "codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    ...overrides,
  } as ServerProvider;
}

describe("Workflows state adapter", () => {
  test("hides top-level skipped runs by default while keeping child skipped runs", () => {
    const parent = makeRun({ runId: "parent", status: "running", updatedAt: "2026-01-01T00:05:00.000Z" });
    const childSkipped = makeRun({
      runId: "child-skipped",
      parentRunId: "parent",
      status: "skipped",
      endedAt: "2026-01-01T00:04:00.000Z",
    });
    const topSkipped = makeRun({
      runId: "top-skipped",
      status: "skipped",
      endedAt: "2026-01-01T00:03:00.000Z",
    });

    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [parent, childSkipped, topSkipped],
      questions: [],
    };

    const allNodes = deriveWorkflowRunFeed(snapshot, "all");
    expect(allNodes.map((n) => n.run.runId)).toEqual(["parent"]);
    expect(allNodes[0]!.children.map((c) => c.run.runId)).toEqual(["child-skipped"]);
  });

  test("Needs You includes only runs where needsPerson holds and excludes routine waiting runs", () => {
    const waitingSleep = makeRun({
      runId: "wait-sleep",
      status: "waiting",
      detail: "sleep 1h",
      updatedAt: "2026-01-01T00:06:00.000Z",
    });
    const waitingAgent = makeRun({
      runId: "wait-agent",
      status: "waiting",
      detail: "agent review",
      updatedAt: "2026-01-01T00:05:00.000Z",
    });
    const pausedRun = makeRun({
      runId: "paused-run",
      status: "paused",
      updatedAt: "2026-01-01T00:04:00.000Z",
    });
    const askedRun = makeRun({
      runId: "asked-run",
      status: "waiting",
      updatedAt: "2026-01-01T00:03:00.000Z",
    });
    const parentWithPausedChild = makeRun({
      runId: "parent-needs-you",
      status: "waiting",
      updatedAt: "2026-01-01T00:02:00.000Z",
    });
    const pausedChild = makeRun({
      runId: "child-paused",
      parentRunId: "parent-needs-you",
      status: "paused",
      updatedAt: "2026-01-01T00:02:30.000Z",
    });

    const snapshot: WorkflowRunsSnapshot = {
      workflows: [],
      runs: [waitingSleep, waitingAgent, pausedRun, askedRun, parentWithPausedChild, pausedChild],
      questions: [makeQuestion({ runId: "asked-run", name: "approve" })],
    };

    const queueNodes = deriveWorkflowRunFeed(snapshot, "needs-you");
    expect(queueNodes.map((n) => n.run.runId)).toEqual([
      "paused-run",
      "asked-run",
      "parent-needs-you",
    ]);
  });

  test("maps workflowRunState tones, words, and icons accurately", () => {
    const withQuestion = deriveWorkflowNodePresentation({
      run: makeRun({ runId: "q", status: "waiting" }),
      children: [],
      questions: [makeQuestion({ runId: "q", name: "confirm" })],
    });
    expect(withQuestion).toEqual({ word: "Needs you", tone: "indigo", icon: "question" });

    const paused = deriveWorkflowNodePresentation({
      run: makeRun({ runId: "p", status: "paused" }),
      children: [],
      questions: [],
    });
    expect(paused).toEqual({ word: "Paused", tone: "error", icon: "error" });

    const waitingAgent = deriveWorkflowNodePresentation({
      run: makeRun({ runId: "wa", status: "waiting", detail: "agent code-review" }),
      children: [],
      questions: [],
    });
    expect(waitingAgent).toEqual({ word: "Working", tone: "info", icon: "running" });

    const waitingSleep = deriveWorkflowNodePresentation({
      run: makeRun({ runId: "ws", status: "waiting", detail: "sleep 10m" }),
      children: [],
      questions: [],
    });
    expect(waitingSleep).toEqual({ word: "Sleeping", tone: "muted", icon: "idle" });

    const waitingQueue = deriveWorkflowNodePresentation({
      run: makeRun({ runId: "wq", status: "waiting", detail: "queue build-pool" }),
      children: [],
      questions: [],
    });
    expect(waitingQueue).toEqual({ word: "Queued", tone: "muted", icon: "idle" });

    const completed = deriveWorkflowNodePresentation({
      run: makeRun({ runId: "c", status: "completed", endedAt: "2026-01-01T00:10:00.000Z" }),
      children: [],
      questions: [],
    });
    expect(completed).toEqual({ word: "Done", tone: "success", icon: "done" });

    for (const status of ["stopped", "cancelled", "skipped"] as const) {
      const pres = deriveWorkflowNodePresentation({
        run: makeRun({ runId: status, status, endedAt: "2026-01-01T00:10:00.000Z" }),
        children: [],
        questions: [],
      });
      expect(pres.tone).toBe("muted");
      expect(pres.icon).toBe("idle");
    }
  });

  test("derives empty-state descriptor for Registered Workflow Definitions", () => {
    expect(
      deriveWorkflowDefinitionsEmptyState({
        loaded: true,
        workflowCount: 2,
        workflowsEnabled: true,
      }),
    ).toBeNull();

    const loading = deriveWorkflowDefinitionsEmptyState({
      loaded: false,
      workflowCount: 0,
      workflowsEnabled: true,
    });
    expect(loading).toEqual({
      message: "Loading workflow definitions…",
      hint: null,
      tone: "muted",
      icon: null,
    });

    const disabled = deriveWorkflowDefinitionsEmptyState({
      loaded: true,
      workflowCount: 0,
      workflowsEnabled: false,
    });
    expect(disabled?.tone).toBe("warning");
    expect(disabled?.icon).toBe("warning");
    expect(disabled?.message).toContain("No workflow definitions");
    expect(disabled?.hint).toContain("Settings");
    expect(disabled?.hint).toContain("g s");

    const enabledEmpty = deriveWorkflowDefinitionsEmptyState({
      loaded: true,
      workflowCount: 0,
      workflowsEnabled: true,
    });
    expect(enabledEmpty?.tone).toBe("muted");
    expect(enabledEmpty?.icon).toBeNull();
    expect(enabledEmpty?.message).toContain("No workflow definitions");
    expect(enabledEmpty?.hint).toBeTruthy();
  });

  test("resolves linked workflow question thread environmentId with fallback", () => {
    const primaryEnv = EnvironmentId.make("env-primary");
    const remoteEnv = EnvironmentId.make("env-remote");

    const remoteTarget = resolveWorkflowLinkedThread(
      {
        run: makeRun({ runId: "r1" }),
        children: [],
        questions: [
          makeQuestion({
            runId: "r1",
            name: "q1",
            thread: { threadId: "th-remote", environmentId: remoteEnv },
          }),
        ],
      },
      primaryEnv,
    );
    expect(remoteTarget).toEqual({
      environmentId: remoteEnv,
      threadId: ThreadId.make("th-remote"),
    });

    const localTarget = resolveWorkflowLinkedThread(
      {
        run: makeRun({ runId: "r2" }),
        children: [],
        questions: [
          makeQuestion({
            runId: "r2",
            name: "q2",
            thread: { threadId: "th-local", environmentId: null },
          }),
        ],
      },
      primaryEnv,
    );
    expect(localTarget).toEqual({
      environmentId: primaryEnv,
      threadId: ThreadId.make("th-local"),
    });

    const childQuestionTarget = resolveWorkflowLinkedThread(
      {
        run: makeRun({ runId: "parent" }),
        children: [
          {
            run: makeRun({ runId: "child", parentRunId: "parent" }),
            children: [],
            questions: [
              makeQuestion({
                runId: "child",
                name: "q3",
                thread: { threadId: "th-child", environmentId: remoteEnv },
              }),
            ],
          },
        ],
        questions: [],
      },
      primaryEnv,
    );
    expect(childQuestionTarget).toEqual({
      environmentId: remoteEnv,
      threadId: ThreadId.make("th-child"),
    });

    const subjectTarget = resolveWorkflowLinkedThread(
      {
        run: makeRun({
          runId: "r3",
          subject: { kind: "thread", key: "th-subject", address: {}, title: "Subject", url: null },
        }),
        children: [],
        questions: [],
      },
      primaryEnv,
    );
    expect(subjectTarget).toEqual({
      environmentId: primaryEnv,
      threadId: ThreadId.make("th-subject"),
    });
  });
});

describe("Connections state adapter", () => {
  test("maps SupervisorConnectionState and enabled flag via presentConnectionState", () => {
    expect(deriveEnvironmentConnectionStatus(makeConnectionState({ phase: "connected" }), true)).toMatchObject({
      label: "connected",
      tone: "success",
      icon: "done",
    });

    // Disabled environment renders muted "Off" unless unsupported
    expect(deriveEnvironmentConnectionStatus(makeConnectionState({ phase: "offline" }), false)).toMatchObject({
      label: "Off",
      tone: "muted",
      icon: "idle",
    });
    expect(deriveEnvironmentConnectionStatus(null, false)).toMatchObject({
      label: "Off",
      tone: "muted",
      icon: "idle",
    });

    const unsupportedState = makeConnectionState({
      phase: "blocked",
      lastFailure: new ConnectionBlockedError({
        reason: "unsupported",
        detail: "Upgrade client",
      }),
    });
    expect(deriveEnvironmentConnectionStatus(unsupportedState, false)).toMatchObject({
      label: "unsupported",
      tone: "muted",
      icon: "idle",
    });
    expect(deriveEnvironmentConnectionStatus(unsupportedState, true)).toMatchObject({
      label: "unsupported",
      tone: "muted",
      icon: "idle",
    });

    // entry.unsupportedReason short-circuits to muted "unsupported" ahead of !enabled
    // even when the supervisor disconnected and reset phase to "available"
    const availableAfterDisconnect = makeConnectionState({ phase: "available" });
    expect(
      deriveEnvironmentConnectionStatus(availableAfterDisconnect, true, "Protocol too old"),
    ).toEqual({
      label: "unsupported",
      tone: "muted",
      icon: "idle",
    });
    expect(
      deriveEnvironmentConnectionStatus(availableAfterDisconnect, false, "Protocol too old"),
    ).toEqual({
      label: "unsupported",
      tone: "muted",
      icon: "idle",
    });

    // AVAILABLE_CONNECTION_STATE sentinel maps to "connecting" when enabled, "Off" when disabled
    expect(deriveEnvironmentConnectionStatus(AVAILABLE_CONNECTION_STATE, true)).toEqual({
      label: "connecting",
      tone: "warning",
      icon: "running",
    });
    expect(deriveEnvironmentConnectionStatus(AVAILABLE_CONNECTION_STATE, false)).toEqual({
      label: "Off",
      tone: "muted",
      icon: "idle",
    });
    expect(
      deriveEnvironmentConnectionStatus(AVAILABLE_CONNECTION_STATE, true, "Incompatible server"),
    ).toEqual({
      label: "unsupported",
      tone: "muted",
      icon: "idle",
    });

    // Backoff maps to reconnecting, and approval-pending maps to awaiting approval
    expect(deriveEnvironmentConnectionStatus(makeConnectionState({ phase: "backoff" }), true)).toEqual({
      label: "reconnecting",
      tone: "warning",
      icon: "running",
    });
    expect(
      deriveEnvironmentConnectionStatus(
        makeConnectionState({
          phase: "backoff",
          lastFailure: new ConnectionTransientError({
            reason: "approval-pending",
            detail: "Approve on host",
          }),
        }),
        true,
      ),
    ).toEqual({
      label: "awaiting approval",
      tone: "indigo",
      icon: "question",
    });

    // Blocked (non-unsupported) maps to error
    expect(
      deriveEnvironmentConnectionStatus(
        makeConnectionState({
          phase: "blocked",
          lastFailure: new ConnectionBlockedError({
            reason: "authentication",
            detail: "Unauthorized",
          }),
        }),
        true,
      ),
    ).toMatchObject({
      label: "error",
      tone: "error",
      icon: "error",
    });
  });

  test("maps peerLinkHealth for reachable, expiring soon, expired, failing, and unreachable links", () => {
    const now = DateTime.makeUnsafe("2026-01-10T00:00:00.000Z");

    const healthy = derivePeerLinkPresentation(
      makePeerLink({
        status: "reachable",
        expiresAt: DateTime.makeUnsafe("2026-02-10T00:00:00.000Z"),
        lastError: null,
      }),
      now,
    );
    expect(healthy).toMatchObject({ label: "reachable", tone: "success", icon: "done", detail: null });

    const expiringSoon = derivePeerLinkPresentation(
      makePeerLink({
        status: "reachable",
        expiresAt: DateTime.makeUnsafe("2026-01-13T00:00:00.000Z"),
        lastError: null,
      }),
      now,
    );
    expect(expiringSoon).toMatchObject({
      label: "expires in 3d",
      tone: "warning",
      icon: "warning",
      detail: null,
    });

    // Reachable status but past expiresAt must render as expired error, not green reachable
    const expiredByClock = derivePeerLinkPresentation(
      makePeerLink({
        status: "reachable",
        expiresAt: DateTime.makeUnsafe("2026-01-10T00:00:00.000Z"),
        lastError: null,
      }),
      now,
    );
    expect(expiredByClock).toMatchObject({ label: "expired", tone: "error", icon: "error" });

    // Reachable status but lastError !== null must render as failing error, not green reachable
    const failing = derivePeerLinkPresentation(
      makePeerLink({
        status: "reachable",
        expiresAt: DateTime.makeUnsafe("2026-02-10T00:00:00.000Z"),
        lastError: "Token revoked by peer",
      }),
      now,
    );
    expect(failing).toMatchObject({
      label: "failing",
      tone: "error",
      icon: "error",
      detail: "Token revoked by peer",
    });

    const unreachable = derivePeerLinkPresentation(
      makePeerLink({
        status: "unreachable",
        expiresAt: DateTime.makeUnsafe("2026-02-10T00:00:00.000Z"),
        lastError: "Connection refused",
      }),
      now,
    );
    expect(unreachable).toMatchObject({
      label: "unreachable",
      tone: "error",
      icon: "error",
      detail: "Connection refused",
    });
  });
});

describe("Settings state adapter", () => {
  test("ServerSettings fallbacks match DEFAULT_SERVER_SETTINGS", () => {
    const resolved = resolveServerSettings(null);
    expect(resolved.backgroundCompactionEnabled).toBe(false);
    expect(resolved.threadGroupsEnabled).toBe(false);
    expect(resolved.sidebarAutoSettleKeepPullRequests).toBe(false);
    expect(resolved.reviewGuidesEnabled).toBe(false);
    expect(resolved.mcpGatewayEnabled).toBe(false);
    expect(resolved.pullRequestMergeMethod).toBeNull();

    // Verify direct parity with upstream contract defaults
    expect(resolved.backgroundCompactionEnabled).toBe(
      DEFAULT_SERVER_SETTINGS.backgroundCompactionEnabled,
    );
    expect(resolved.threadGroupsEnabled).toBe(DEFAULT_SERVER_SETTINGS.threadGroupsEnabled);
    expect(resolved.sidebarAutoSettleKeepPullRequests).toBe(
      DEFAULT_SERVER_SETTINGS.sidebarAutoSettleKeepPullRequests,
    );
    expect(resolved.reviewGuidesEnabled).toBe(DEFAULT_SERVER_SETTINGS.reviewGuidesEnabled);
    expect(resolved.mcpGatewayEnabled).toBe(DEFAULT_SERVER_SETTINGS.mcpGatewayEnabled);
    expect(resolved.pullRequestMergeMethod).toBe(DEFAULT_SERVER_SETTINGS.pullRequestMergeMethod);

    // Partial/sparse settings preserve provided overrides and fall back to defaults,
    // including when keys are explicitly undefined, while preserving explicit null values.
    const partial = resolveServerSettings({
      reviewGuidesEnabled: true,
      promptSuggestionsEnabled: undefined,
      pullRequestMergeMethod: null,
    });
    expect(partial.reviewGuidesEnabled).toBe(true);
    expect(partial.promptSuggestionsEnabled).toBe(DEFAULT_SERVER_SETTINGS.promptSuggestionsEnabled);
    expect(partial.mcpGatewayEnabled).toBe(false);
    expect(partial.pullRequestMergeMethod).toBeNull();
  });

  test("cycles pullRequestMergeMethod cleanly including null", () => {
    expect(formatPullRequestMergeMethod(null)).toBe("auto");
    expect(formatPullRequestMergeMethod("squash")).toBe("squash");

    expect(nextPullRequestMergeMethod(null)).toBe("squash");
    expect(nextPullRequestMergeMethod("squash")).toBe("merge");
    expect(nextPullRequestMergeMethod("merge")).toBe("rebase");
    expect(nextPullRequestMergeMethod("rebase")).toBe("fast-forward");
    expect(nextPullRequestMergeMethod("fast-forward")).toBeNull();
  });

  test("derives provider status checking !enabled first and Antigravity unchecked sign-in as neutral", () => {
    // Disabled takes precedence over ready / error / warning
    expect(
      deriveProviderStatusPresentation(makeProvider({ enabled: false, status: "ready" })),
    ).toEqual({
      label: "disabled",
      tone: "muted",
      icon: "idle",
    });

    // Antigravity installed + warning + unknown oauth/undefined auth -> neutral "Sign-in not checked"
    expect(
      deriveProviderStatusPresentation(
        makeProvider({
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
          installed: true,
          status: "warning",
          auth: { status: "unknown" },
        }),
      ),
    ).toEqual({
      label: "Sign-in not checked",
      tone: "muted",
      icon: "idle",
    });

    expect(
      deriveProviderStatusPresentation(
        makeProvider({
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
          installed: true,
          status: "warning",
          auth: { status: "unknown", type: "oauth-personal" },
        }),
      ),
    ).toEqual({
      label: "Sign-in not checked",
      tone: "muted",
      icon: "idle",
    });

    // Antigravity with API-key warning stays amber warning
    expect(
      deriveProviderStatusPresentation(
        makeProvider({
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
          installed: true,
          status: "warning",
          auth: { status: "unknown", type: "apiKey" },
        }),
      ),
    ).toEqual({
      label: "warning",
      tone: "warning",
      icon: "warning",
    });

    // Ready & error states
    expect(deriveProviderStatusPresentation(makeProvider({ status: "ready" }))).toEqual({
      label: "ready",
      tone: "success",
      icon: "done",
    });
    expect(deriveProviderStatusPresentation(makeProvider({ status: "error" }))).toEqual({
      label: "error",
      tone: "error",
      icon: "error",
    });
  });

  test("clamps visible archived threads and selection index", () => {
    const items = Array.from({ length: 85 }, (_, i) => ({ id: `t-${i}` }));
    const visible = sliceVisibleArchivedThreads(items);
    expect(visible.length).toBe(MAX_VISIBLE_ARCHIVED_THREADS);
    expect(visible[0]!.id).toBe("t-0");
    expect(visible[visible.length - 1]!.id).toBe(`t-${MAX_VISIBLE_ARCHIVED_THREADS - 1}`);

    expect(clampSelectionIndex(75, visible.length)).toBe(MAX_VISIBLE_ARCHIVED_THREADS - 1);
    expect(clampSelectionIndex(-3, visible.length)).toBe(0);
    expect(clampSelectionIndex(5, 0)).toBe(0);
  });
});
