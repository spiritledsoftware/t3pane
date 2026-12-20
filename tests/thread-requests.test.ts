import { describe, expect, test } from "bun:test";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type net from "node:net";
import { SurfaceManager, type SurfaceRecord } from "../src/daemon/surfaceManager.ts";
import { createSocketRenderer } from "../src/daemon/virtualTty.ts";
import { NoneMuxProvider } from "../src/mux/providers/none.ts";
import type { T3ClientRuntime } from "../src/runtime/clientRuntime.ts";
import { createAppState } from "../src/state/appState.ts";
import {
  APPROVAL_NOT_LIVE_MESSAGE,
  USER_INPUT_NOT_DISMISSIBLE_MESSAGE,
  USER_INPUT_NOT_RESUMABLE_MESSAGE,
  canDismissUserInput,
  canRespondToUserInput,
  createInitialUserInputDrafts,
  executeApprovalResponse,
  executeUserInputDismissal,
  executeUserInputSubmission,
  getUserInputOptionValue,
  hasLivePendingApproval,
  isApprovalLive,
  isLocalSlashCommand,
  isUserInputOptionSelected,
  resolvePendingApprovalsBeforePrompt,
  sortPendingApprovals,
  sortPendingUserInputs,
  toggleUserInputOption,
  userInputRequestScopeKey,
  validateUserInputSubmission,
  type ToastLevel,
} from "../src/state/threadRequests.ts";
import { mountSurface } from "../src/ui/mountSurface.tsx";
import { getIcons } from "../src/ui/theme/icons.ts";

function makeApproval(
  overrides: Omit<Partial<ThreadPendingApproval>, "requestId"> & {
    requestId: string;
    createdAt: string;
  },
): ThreadPendingApproval {
  return {
    requestKind: "command",
    responseCapability: "live",
    ...overrides,
    requestId: RuntimeRequestId.make(overrides.requestId),
  };
}

function makeUserInput(
  overrides: Omit<Partial<ThreadPendingUserInput>, "requestId"> & {
    requestId: string;
    createdAt: string;
  },
): ThreadPendingUserInput {
  return {
    questions: [
      {
        id: "q1",
        header: "Framework",
        question: "Which framework should we use?",
        options: [
          { label: "SolidJS", description: "Fine-grained reactivity", value: "solid" },
          { label: "React", description: "Virtual DOM", value: "react" },
        ],
        multiSelect: false,
      },
    ],
    responseCapability: "live",
    dismissible: true,
    ...overrides,
    requestId: RuntimeRequestId.make(overrides.requestId),
  };
}

describe("sortPendingApprovals & sortPendingUserInputs", () => {
  test("sorts pending approvals by createdAt ascending without mutating input", () => {
    const newer = makeApproval({ requestId: "req-2", createdAt: "2026-12-20T12:05:00.000Z" });
    const older = makeApproval({ requestId: "req-1", createdAt: "2026-12-20T12:01:00.000Z" });
    const middle = makeApproval({ requestId: "req-3", createdAt: "2026-12-20T12:03:00.000Z" });
    const input = [newer, older, middle];

    const sorted = sortPendingApprovals(input);
    expect(sorted.map((a) => a.requestId)).toEqual([
      RuntimeRequestId.make("req-1"),
      RuntimeRequestId.make("req-3"),
      RuntimeRequestId.make("req-2"),
    ]);
    expect(input[0]).toBe(newer);
  });

  test("sorts pending user inputs by createdAt ascending without mutating input", () => {
    const newer = makeUserInput({ requestId: "ui-2", createdAt: "2026-12-20T12:10:00.000Z" });
    const older = makeUserInput({ requestId: "ui-1", createdAt: "2026-12-20T12:02:00.000Z" });
    const input = [newer, older];

    const sorted = sortPendingUserInputs(input);
    expect(sorted.map((u) => u.requestId)).toEqual([
      RuntimeRequestId.make("ui-1"),
      RuntimeRequestId.make("ui-2"),
    ]);
    expect(input[0]).toBe(newer);
  });
});

describe("pending user_input option values, seeding, and validation", () => {
  test("uses option.value when defined and falls back to option.label when omitted", () => {
    expect(getUserInputOptionValue({ label: "SolidJS", value: "solid" })).toBe("solid");
    expect(getUserInputOptionValue({ label: "Plain label" })).toBe("Plain label");
    expect(getUserInputOptionValue({ label: "Empty value", value: "" })).toBe("");
  });

  test("toggles, highlights, and submits option.value instead of option.label", () => {
    const req = makeUserInput({
      requestId: "ui-opt",
      createdAt: "2026-12-20T12:00:00.000Z",
    });
    const question = req.questions[0]!;
    const solidOpt = question.options[0]!;
    const reactOpt = question.options[1]!;

    let drafts = createInitialUserInputDrafts(req);
    expect(isUserInputOptionSelected(question, drafts[question.id], solidOpt)).toBe(false);

    drafts = toggleUserInputOption(question, drafts, solidOpt);
    expect(isUserInputOptionSelected(question, drafts[question.id], solidOpt)).toBe(true);
    expect(isUserInputOptionSelected(question, drafts[question.id], reactOpt)).toBe(false);

    const validation = validateUserInputSubmission(req, drafts);
    expect(validation).toEqual({
      ok: true,
      answers: { q1: "solid" },
    });
  });

  test("supports multiSelect with option.value and enforces minSelections", () => {
    const req = makeUserInput({
      requestId: "ui-multi",
      createdAt: "2026-12-20T12:00:00.000Z",
      questions: [
        {
          id: "targets",
          header: "Targets",
          question: "Pick at least two targets",
          multiSelect: true,
          required: true,
          minSelections: 2,
          options: [
            { label: "macOS", description: "Apple Silicon", value: "darwin-arm64" },
            { label: "Linux", description: "x86_64", value: "linux-x64" },
            { label: "Windows", description: "x86_64" },
          ],
        },
      ],
    });
    const q = req.questions[0]!;
    let drafts = createInitialUserInputDrafts(req);

    // 0 selected -> incomplete
    const emptyRes = validateUserInputSubmission(req, drafts);
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok && emptyRes.reason === "incomplete") {
      expect(emptyRes.firstIncompleteIndex).toBe(0);
      expect(emptyRes.message).toContain("2");
    } else {
      throw new Error("Expected incomplete validation result");
    }

    // 1 selected -> still incomplete
    drafts = toggleUserInputOption(q, drafts, q.options[0]!);
    const oneRes = validateUserInputSubmission(req, drafts);
    expect(oneRes.ok).toBe(false);
    if (!oneRes.ok) {
      expect(oneRes.reason).toBe("incomplete");
      expect(oneRes.message).toContain("1/2");
    }

    // 2 selected (one with value, one with label fallback) -> valid
    drafts = toggleUserInputOption(q, drafts, q.options[2]!);
    const twoRes = validateUserInputSubmission(req, drafts);
    expect(twoRes).toEqual({
      ok: true,
      answers: { targets: ["darwin-arm64", "Windows"] },
    });

    // Toggling an already-selected option removes it
    drafts = toggleUserInputOption(q, drafts, q.options[0]!);
    expect(isUserInputOptionSelected(q, drafts[q.id], q.options[0]!)).toBe(false);
    expect(isUserInputOptionSelected(q, drafts[q.id], q.options[2]!)).toBe(true);
  });

  test("seeds initialAnswer when present and allows overriding with an option", () => {
    const req = makeUserInput({
      requestId: "ui-seed",
      createdAt: "2026-12-20T12:00:00.000Z",
      questions: [
        {
          id: "branch",
          header: "Branch",
          question: "Target branch?",
          initialAnswer: "main",
          allowCustomAnswer: true,
          multiSelect: false,
          options: [{ label: "Develop", description: "Integration branch", value: "develop" }],
        },
      ],
    });
    const q = req.questions[0]!;
    let drafts = createInitialUserInputDrafts(req);
    expect(drafts.branch?.customAnswer).toBe("main");

    // Submitting immediately submits the seeded initialAnswer
    expect(validateUserInputSubmission(req, drafts)).toEqual({
      ok: true,
      answers: { branch: "main" },
    });

    // Selecting an option replaces the seeded customAnswer
    drafts = toggleUserInputOption(q, drafts, q.options[0]!);
    expect(isUserInputOptionSelected(q, drafts.branch, q.options[0]!)).toBe(true);
    expect(validateUserInputSubmission(req, drafts)).toEqual({
      ok: true,
      answers: { branch: "develop" },
    });
  });

  test("blocks submission when responseCapability is not_resumable", () => {
    const req = makeUserInput({
      requestId: "ui-stale",
      createdAt: "2026-12-20T12:00:00.000Z",
      responseCapability: "not_resumable",
    });
    expect(canRespondToUserInput(req)).toBe(false);

    const drafts = toggleUserInputOption(
      req.questions[0]!,
      createInitialUserInputDrafts(req),
      req.questions[0]!.options[0]!,
    );
    const res = validateUserInputSubmission(req, drafts);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("not_resumable");
      expect(res.message).toBe(USER_INPUT_NOT_RESUMABLE_MESSAGE);
    }
  });

  test("respects dismissible flag", () => {
    const dismissibleReq = makeUserInput({
      requestId: "ui-d1",
      createdAt: "2026-12-20T12:00:00.000Z",
      dismissible: true,
    });
    const nonDismissibleReq = makeUserInput({
      requestId: "ui-d2",
      createdAt: "2026-12-20T12:00:00.000Z",
      dismissible: false,
    });
    expect(canDismissUserInput(dismissibleReq)).toBe(true);
    expect(canDismissUserInput(nonDismissibleReq)).toBe(false);
    expect(canDismissUserInput(null)).toBe(false);
  });

  test("computes distinct scope keys via userInputDraftKey when threadRef or requestId changes", () => {
    const env = EnvironmentId.make("env-1");
    const t1 = { environmentId: env, threadId: ThreadId.make("t-1") };
    const t2 = { environmentId: env, threadId: ThreadId.make("t-2") };

    const k1 = userInputRequestScopeKey(t1, "req-1");
    const k2 = userInputRequestScopeKey(t1, "req-2");
    const k3 = userInputRequestScopeKey(t2, "req-1");
    const k4 = userInputRequestScopeKey(null, "req-1");

    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k4).toBe("");
  });
});

describe("pending approvals live gating, feedback, and decline-before-prompt", () => {
  test("gates live checks strictly on responseCapability === 'live'", () => {
    const live = makeApproval({
      requestId: "a-live",
      createdAt: "2026-12-20T12:00:00.000Z",
      responseCapability: "live",
    });
    const stale = makeApproval({
      requestId: "a-stale",
      createdAt: "2026-12-20T12:01:00.000Z",
      responseCapability: "not_resumable",
    });

    expect(isApprovalLive(live)).toBe(true);
    expect(isApprovalLive(stale)).toBe(false);
    expect(isApprovalLive(null)).toBe(false);
    expect(hasLivePendingApproval([stale])).toBe(false);
    expect(hasLivePendingApproval([stale, live])).toBe(true);
  });

  test("recognizes local slash commands so they do not decline approvals", () => {
    expect(isLocalSlashCommand("/diff")).toBe(true);
    expect(isLocalSlashCommand("  /model  ")).toBe(true);
    expect(isLocalSlashCommand("/quit")).toBe(true);
    expect(isLocalSlashCommand("Please do something else instead")).toBe(false);
    expect(isLocalSlashCommand("/unknown-prompt")).toBe(false);
  });

  test("declines only live pending approvals and signals shouldSteer before sending a redirect prompt", async () => {
    const live1 = makeApproval({
      requestId: "a-1",
      createdAt: "2026-12-20T12:00:00.000Z",
      responseCapability: "live",
    });
    const stale = makeApproval({
      requestId: "a-2",
      createdAt: "2026-12-20T12:01:00.000Z",
      responseCapability: "not_resumable",
    });
    const live2 = makeApproval({
      requestId: "a-3",
      createdAt: "2026-12-20T12:02:00.000Z",
      responseCapability: "live",
    });

    const calls: Array<{ requestId: RuntimeRequestId; decision: string; feedback?: string }> = [];
    const result = await resolvePendingApprovalsBeforePrompt(
      [live1, stale, live2],
      "Actually, skip the build and run tests",
      async (requestId, decision, feedback) => {
        calls.push({ requestId, decision, ...(feedback === undefined ? {} : { feedback }) });
        return AsyncResult.success(undefined);
      },
    );

    expect(result).toEqual({ outcome: "proceed", declinedCount: 2, shouldSteer: true });
    expect(calls).toEqual([
      { requestId: RuntimeRequestId.make("a-1"), decision: "decline" },
      { requestId: RuntimeRequestId.make("a-3"), decision: "decline" },
    ]);
  });

  test("delivers redirect text inline via sendApprovalFeedback when active live approval supportsFeedback", async () => {
    const feedbackApproval = makeApproval({
      requestId: "a-fb",
      createdAt: "2026-12-20T12:00:00.000Z",
      responseCapability: "live",
      supportsFeedback: true,
    });
    const secondApproval = makeApproval({
      requestId: "a-2",
      createdAt: "2026-12-20T12:01:00.000Z",
      responseCapability: "live",
    });

    const calls: Array<{ requestId: RuntimeRequestId; decision: string; feedback?: string }> = [];
    const result = await resolvePendingApprovalsBeforePrompt(
      [feedbackApproval, secondApproval],
      "  Use bun test instead of npm test  ",
      async (requestId, decision, feedback) => {
        calls.push({ requestId, decision, feedback });
        return AsyncResult.success(undefined);
      },
    );

    expect(result).toEqual({ outcome: "feedback_sent" });
    expect(calls).toEqual([
      {
        requestId: RuntimeRequestId.make("a-fb"),
        decision: "decline",
        feedback: "Use bun test instead of npm test",
      },
    ]);
  });

  test("skips declining approvals for local slash commands", async () => {
    const live = makeApproval({
      requestId: "a-1",
      createdAt: "2026-12-20T12:00:00.000Z",
      responseCapability: "live",
    });
    let called = false;
    const result = await resolvePendingApprovalsBeforePrompt([live], "/diff", async () => {
      called = true;
      return AsyncResult.success(undefined);
    });

    expect(result).toEqual({ outcome: "proceed", declinedCount: 0, shouldSteer: false });
    expect(called).toBe(false);
  });

  test("aborts and returns failure details if declining a live approval fails", async () => {
    const live1 = makeApproval({
      requestId: "a-1",
      createdAt: "2026-12-20T12:00:00.000Z",
      responseCapability: "live",
    });
    const live2 = makeApproval({
      requestId: "a-2",
      createdAt: "2026-12-20T12:01:00.000Z",
      responseCapability: "live",
    });

    const calls: RuntimeRequestId[] = [];
    const result = await resolvePendingApprovalsBeforePrompt(
      [live1, live2],
      "Redirect message",
      async (requestId) => {
        calls.push(requestId);
        return AsyncResult.failure(Cause.fail(new Error("RPC connection lost")));
      },
    );

    expect(result.outcome).toBe("failed");
    if (result.outcome === "failed") {
      expect(result.interrupted).toBe(false);
      expect(result.errorMessage).toContain("RPC connection lost");
    }
    expect(calls).toEqual([RuntimeRequestId.make("a-1")]);
  });
});

describe("RPC failure feedback, post-await scope guard, and in-flight duplicate guard", () => {
  test("approval response toasts error on RPC failure and warns without RPC when non-live", async () => {
    const toasts: Array<{ message: string; level: ToastLevel }> = [];
    const pushToast = (message: string, level: ToastLevel) => toasts.push({ message, level });
    const inFlight = new Set<string>();

    const live = makeApproval({
      requestId: "a-fail",
      createdAt: "2026-12-20T12:00:00.000Z",
      responseCapability: "live",
    });
    const failedOk = await executeApprovalResponse({
      approval: live,
      decision: "accept",
      inFlightIds: inFlight,
      execute: async () => AsyncResult.failure(Cause.fail(new Error("Approval rejected by server"))),
      pushToast,
    });
    expect(failedOk).toBe(false);
    expect(toasts).toEqual([
      { message: "Approval failed: Approval rejected by server", level: "error" },
    ]);

    toasts.length = 0;
    let staleCalled = false;
    const stale = makeApproval({
      requestId: "a-stale",
      createdAt: "2026-12-20T12:01:00.000Z",
      responseCapability: "not_resumable",
    });
    const staleOk = await executeApprovalResponse({
      approval: stale,
      decision: "accept",
      inFlightIds: inFlight,
      execute: async () => {
        staleCalled = true;
        return AsyncResult.success(undefined);
      },
      pushToast,
    });
    expect(staleOk).toBe(false);
    expect(staleCalled).toBe(false);
    expect(toasts).toEqual([{ message: APPROVAL_NOT_LIVE_MESSAGE, level: "warning" }]);
  });

  test("user-input submit and dismiss toast errors on RPC failure and preserve drafts", async () => {
    const toasts: Array<{ message: string; level: ToastLevel }> = [];
    const pushToast = (message: string, level: ToastLevel) => toasts.push({ message, level });
    const inFlight = new Set<string>();
    const req = makeUserInput({
      requestId: "ui-fail",
      createdAt: "2026-12-20T12:00:00.000Z",
      dismissible: true,
    });
    const drafts = toggleUserInputOption(req.questions[0]!, {}, req.questions[0]!.options[0]!);
    let resetCalls = 0;

    const submitOk = await executeUserInputSubmission({
      request: req,
      drafts,
      scopeKeyAtCall: "scope-1",
      getCurrentScopeKey: () => "scope-1",
      inFlightIds: inFlight,
      execute: async () => AsyncResult.failure(Cause.fail(new Error("Submit RPC failed"))),
      onIncomplete: () => {},
      onReset: () => {
        resetCalls += 1;
      },
      pushToast,
    });
    expect(submitOk).toBe(false);
    expect(resetCalls).toBe(0);
    expect(toasts).toEqual([
      { message: "Failed to submit response: Submit RPC failed", level: "error" },
    ]);

    toasts.length = 0;
    const dismissOk = await executeUserInputDismissal({
      request: req,
      scopeKeyAtCall: "scope-1",
      getCurrentScopeKey: () => "scope-1",
      inFlightIds: inFlight,
      execute: async () => AsyncResult.failure(Cause.fail(new Error("Dismiss RPC failed"))),
      onReset: () => {
        resetCalls += 1;
      },
      pushToast,
    });
    expect(dismissOk).toBe(false);
    expect(resetCalls).toBe(0);
    expect(toasts).toEqual([
      { message: "Failed to dismiss question: Dismiss RPC failed", level: "error" },
    ]);

    toasts.length = 0;
    const nonDismissible = makeUserInput({
      requestId: "ui-nodismiss",
      createdAt: "2026-12-20T12:01:00.000Z",
      dismissible: false,
    });
    const blockedDismiss = await executeUserInputDismissal({
      request: nonDismissible,
      scopeKeyAtCall: "scope-2",
      getCurrentScopeKey: () => "scope-2",
      inFlightIds: inFlight,
      execute: async () => AsyncResult.success(undefined),
      onReset: () => {
        resetCalls += 1;
      },
      pushToast,
    });
    expect(blockedDismiss).toBe(false);
    expect(toasts).toEqual([{ message: USER_INPUT_NOT_DISMISSIBLE_MESSAGE, level: "warning" }]);
  });

  test("does not clobber next request's seeded draft if active scope changes during RPC await", async () => {
    const toasts: Array<{ message: string; level: ToastLevel }> = [];
    const pushToast = (message: string, level: ToastLevel) => toasts.push({ message, level });
    const inFlight = new Set<string>();
    const req1 = makeUserInput({
      requestId: "ui-1",
      createdAt: "2026-12-20T12:00:00.000Z",
    });
    const drafts = toggleUserInputOption(req1.questions[0]!, {}, req1.questions[0]!.options[0]!);

    let currentScopeKey = "env:thread:ui-1";
    let resetCalls = 0;

    const ok = await executeUserInputSubmission({
      request: req1,
      drafts,
      scopeKeyAtCall: currentScopeKey,
      getCurrentScopeKey: () => currentScopeKey,
      inFlightIds: inFlight,
      execute: async () => {
        // Simulate advancing to a second queued request while the first RPC is in flight
        currentScopeKey = "env:thread:ui-2";
        return AsyncResult.success(undefined);
      },
      onIncomplete: () => {},
      onReset: () => {
        resetCalls += 1;
      },
      pushToast,
    });

    expect(ok).toBe(true);
    expect(resetCalls).toBe(0);
    expect(toasts).toEqual([{ message: "Response submitted", level: "success" }]);

    // Same scope guard applies to dismiss
    let dismissResetCalls = 0;
    currentScopeKey = "env:thread:ui-2";
    const dismissOk = await executeUserInputDismissal({
      request: req1,
      scopeKeyAtCall: "env:thread:ui-2",
      getCurrentScopeKey: () => currentScopeKey,
      inFlightIds: inFlight,
      execute: async () => {
        currentScopeKey = "env:thread:ui-3";
        return AsyncResult.success(undefined);
      },
      onReset: () => {
        dismissResetCalls += 1;
      },
      pushToast,
    });
    expect(dismissOk).toBe(true);
    expect(dismissResetCalls).toBe(0);
  });

  test("blocks duplicate concurrent RPCs for the same requestId", async () => {
    const inFlight = new Set<string>();
    const toasts: Array<{ message: string; level: ToastLevel }> = [];
    const pushToast = (message: string, level: ToastLevel) => toasts.push({ message, level });

    const approval = makeApproval({
      requestId: "a-dup",
      createdAt: "2026-12-20T12:00:00.000Z",
    });
    let rpcCalls = 0;
    let releaseRpc!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRpc = resolve;
    });

    const first = executeApprovalResponse({
      approval,
      decision: "accept",
      inFlightIds: inFlight,
      execute: async () => {
        rpcCalls += 1;
        await gate;
        return AsyncResult.success(undefined);
      },
      pushToast,
    });
    const second = executeApprovalResponse({
      approval,
      decision: "accept",
      inFlightIds: inFlight,
      execute: async () => {
        rpcCalls += 1;
        return AsyncResult.success(undefined);
      },
      pushToast,
    });

    expect(await second).toBe(false);
    releaseRpc();
    expect(await first).toBe(true);
    expect(rpcCalls).toBe(1);
    expect(toasts).toEqual([{ message: "Approval: accept", level: "success" }]);
  });
});

function dumpRenderer(renderer: {
  currentRenderBuffer: { getSpanLines(): Array<{ spans: Array<{ text: string }> }> };
}): string {
  return renderer.currentRenderBuffer
    .getSpanLines()
    .map((line) => line.spans.map((s) => s.text).join(""))
    .join("\n");
}

async function renderThreadSurfaceWithPendingRequests(
  pending: PendingThreadRequests,
): Promise<string> {
  const registry = AtomRegistry.make();
  const envId = EnvironmentId.make("env-local");
  const projectId = ProjectId.make("proj-1");
  const threadId = ThreadId.make("thread-1");
  const now = DateTime.makeUnsafe("2026-12-20T12:00:00.000Z");

  const threadShell: OrchestrationV2ThreadShell = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Pending requests thread",
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    pullRequests: [],
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    activeRunId: null,
    activityRunStartedAt: null,
    activityRunStatus: null,
    blockedOnThreadWait: false,
    status: "idle",
    lastError: null,
    pendingRuntimeRequest: null,
    pendingGuestMessageCount: 0,
    latestVisibleMessage: null,
    latestUserMessageAt: now,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: now,
    deletedAt: null,
  };

  const catalogAtom = Atom.make({
    entries: new Map([
      [envId, { enabled: true, target: { label: "Local" }, unsupportedReason: undefined }],
    ]),
  });
  const snapshotsAtom = Atom.make(
    new Map([
      [
        envId,
        {
          projects: [{ id: projectId, title: "t3pane", workspaceRoot: "/t3pane", scripts: [] }],
          threads: [threadShell],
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
        pendingRequestsAtom: () => Atom.make<PendingThreadRequests | null>(pending),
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
  appState.selectThread(envId, threadId);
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
    surfaceId: "thread-main",
    cols: 100,
    rows: 32,
    pid: process.pid,
    env: {},
  });

  const surface: SurfaceRecord = {
    id: "thread-main",
    kind: "thread",
    primary: true,
    floating: false,
    params: { environmentId: envId, threadId },
    paneId: null,
    socket: null,
    tty,
    title: "Thread",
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
    return dumpRenderer(tty.renderer);
  } finally {
    await tty.destroy();
    await stubRuntime.dispose();
  }
}

describe("ThreadSurface pending request docks", () => {
  test("renders oldest approval and user input first, hides dismiss when non-dismissible", async () => {
    const rendered = await renderThreadSurfaceWithPendingRequests({
      approvals: [
        makeApproval({
          requestId: "a-new",
          createdAt: "2026-12-20T12:05:00.000Z",
          detail: "echo newer-approval",
          responseCapability: "live",
        }),
        makeApproval({
          requestId: "a-old",
          createdAt: "2026-12-20T12:01:00.000Z",
          detail: "echo oldest-approval",
          responseCapability: "live",
        }),
      ],
      userInputs: [
        makeUserInput({
          requestId: "ui-new",
          createdAt: "2026-12-20T12:06:00.000Z",
          dismissible: true,
          questions: [
            {
              id: "q-new",
              header: "Newer",
              question: "Newer question?",
              options: [{ label: "Yes", description: "Pick yes", value: "yes" }],
              multiSelect: false,
            },
          ],
        }),
        makeUserInput({
          requestId: "ui-old",
          createdAt: "2026-12-20T12:02:00.000Z",
          dismissible: false,
          questions: [
            {
              id: "q-old",
              header: "Oldest",
              question: "Oldest question?",
              options: [{ label: "Alpha", description: "First", value: "alpha" }],
              multiSelect: false,
            },
          ],
        }),
      ],
    });

    expect(rendered).toContain("echo oldest-approval");
    expect(rendered).not.toContain("echo newer-approval");
    expect(rendered).toContain("APPROVE");
    expect(rendered).toContain("Approve");

    expect(rendered).toContain("Oldest question?");
    expect(rendered).not.toContain("Newer question?");
    expect(rendered).not.toContain("dismiss");
    expect(rendered).toContain("submit");
  });

  test("gates non-live approval controls and pairs non-resumable user input warning with icon", async () => {
    const rendered = await renderThreadSurfaceWithPendingRequests({
      approvals: [
        makeApproval({
          requestId: "a-stale",
          createdAt: "2026-12-20T12:01:00.000Z",
          detail: "rm -rf /tmp/old",
          responseCapability: "not_resumable",
        }),
      ],
      userInputs: [
        makeUserInput({
          requestId: "ui-stale",
          createdAt: "2026-12-20T12:02:00.000Z",
          responseCapability: "not_resumable",
          dismissible: true,
        }),
      ],
    });

    const icons = getIcons(createAppState().tuiSettings().nerdFontIcons);
    expect(rendered).toContain("rm -rf /tmp/old");
    expect(rendered).toContain(APPROVAL_NOT_LIVE_MESSAGE);
    expect(rendered).not.toContain("Allow Session");
    expect(rendered).not.toContain(" APPROVE ");

    expect(rendered).toContain(`${icons.warning} ${USER_INPUT_NOT_RESUMABLE_MESSAGE}`);
    expect(rendered).not.toContain("submit");
  });
});
