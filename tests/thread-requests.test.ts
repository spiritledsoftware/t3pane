import { describe, expect, test } from "bun:test";
import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  RuntimeRequestId,
  SecretRequestError,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import {
  APPROVAL_NOT_LIVE_MESSAGE,
  LOCAL_SLASH_COMMANDS,
  USER_INPUT_NOT_DISMISSIBLE_MESSAGE,
  USER_INPUT_NOT_RESUMABLE_MESSAGE,
  canRespondToUserInput,
  createInitialUserInputDrafts,
  executeApprovalResponse,
  executeSecretRequestAnswer,
  executeUserInputDismissal,
  executeUserInputSubmission,
  isLocalSlashCommand,
  isUserInputOptionSelected,
  resolvePendingApprovalsBeforePrompt,
  toggleUserInputOption,
  validateUserInputSubmission,
  type ToastLevel,
} from "../src/state/threadRequests.ts";
import { isLocalUiSlashCommand } from "../src/ui/context.tsx";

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

describe("pending user_input option values, seeding, and validation", () => {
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
});

describe("pending approvals live gating, feedback, and decline-before-prompt", () => {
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

  test("skips declining approvals for local slash commands including /project and /projects", async () => {
    const live = makeApproval({
      requestId: "a-1",
      createdAt: "2026-12-20T12:00:00.000Z",
      responseCapability: "live",
    });

    for (const cmd of [
      "/quit",
      "/detach",
      "/model",
      "/project",
      "/projects",
      "/theme",
      "/diff",
      "/files",
      "/pr",
      "/prs",
      "/issues",
      "/usage",
      "/workflows",
      "/settings",
      "/connections",
      "/scheduled",
      "/schedule",
      "/preview",
      "/clear",
    ]) {
      expect(LOCAL_SLASH_COMMANDS.has(cmd)).toBe(true);
      expect(isLocalSlashCommand(cmd)).toBe(true);
      expect(isLocalUiSlashCommand(cmd)).toBe(true);
      expect(isLocalUiSlashCommand(`  ${cmd}  `)).toBe(true);
    }
    expect(isLocalUiSlashCommand("/unknown-slash")).toBe(false);

    let called = false;
    for (const cmd of ["/diff", "/project", "/projects"]) {
      const result = await resolvePendingApprovalsBeforePrompt([live], cmd, async () => {
        called = true;
        return AsyncResult.success(undefined);
      });
      expect(result).toEqual({ outcome: "proceed", declinedCount: 0, shouldSteer: false });
    }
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

describe("executeSecretRequestAnswer", () => {
  const baseItem = {
    id: TurnItemId.make("item-secret-1"),
    threadId: ThreadId.make("thread-secret-1"),
    label: "OPENAI_API_KEY",
    placeholder: "sk-...",
  };

  test("rejects empty required secret without calling execute or clearing draft", async () => {
    const toasts: Array<{ message: string; level: ToastLevel }> = [];
    let executeCalls = 0;
    let cleared = false;

    const res = await executeSecretRequestAnswer({
      item: baseItem,
      reply: { type: "save", values: { "": "   " } },
      inFlightIds: new Set(),
      execute: async () => {
        executeCalls += 1;
        return AsyncResult.success(undefined);
      },
      onSuccess: () => {
        cleared = true;
      },
      pushToast: (message, level) => toasts.push({ message, level }),
    });

    expect(res.ok).toBe(false);
    expect(executeCalls).toBe(0);
    expect(cleared).toBe(false);
    expect(toasts).toEqual([
      { message: "Enter the required secret value before saving.", level: "warning" },
    ]);
  });

  test("preserves draft and surfaces safe error message on failure (never leaks secret)", async () => {
    const toasts: Array<{ message: string; level: ToastLevel }> = [];
    let cleared = false;

    // 1. Known SecretRequestError message surfaces cleanly
    const knownRes = await executeSecretRequestAnswer({
      item: baseItem,
      reply: { type: "save", values: { "": "sk-top-secret-value" } },
      inFlightIds: new Set(),
      execute: async () =>
        AsyncResult.failure(Cause.fail(new SecretRequestError({ reason: "store_failed" }))),
      onSuccess: () => {
        cleared = true;
      },
      pushToast: (message, level) => toasts.push({ message, level }),
    });

    expect(knownRes).toEqual({ ok: false, errorMessage: "Could not store the secret." });
    expect(cleared).toBe(false);
    expect(toasts).toEqual([{ message: "Could not store the secret.", level: "error" }]);

    // 2. Arbitrary transport error containing the raw secret is scrubbed to generic copy
    toasts.length = 0;
    const unknownRes = await executeSecretRequestAnswer({
      item: baseItem,
      reply: { type: "save", values: { "": "sk-top-secret-value" } },
      inFlightIds: new Set(),
      execute: async () =>
        AsyncResult.failure(Cause.fail(new Error("RPC failed with sk-top-secret-value"))),
      onSuccess: () => {
        cleared = true;
      },
      pushToast: (message, level) => toasts.push({ message, level }),
    });

    expect(unknownRes).toEqual({
      ok: false,
      errorMessage: "Could not answer the request. Try again.",
    });
    expect(cleared).toBe(false);
    expect(toasts).toEqual([
      { message: "Could not answer the request. Try again.", level: "error" },
    ]);
    expect(toasts[0]!.message).not.toContain("sk-top-secret-value");
  });

  test("sends single-value save, multi-field save, and decline payloads and clears only on success", async () => {
    const toasts: Array<{ message: string; level: ToastLevel }> = [];
    const payloads: unknown[] = [];
    let clears = 0;

    // Single-value save
    const singleOk = await executeSecretRequestAnswer({
      item: baseItem,
      reply: { type: "save", values: { "": "  sk-live-123  " } },
      inFlightIds: new Set(),
      execute: async (payload) => {
        payloads.push(payload);
        return AsyncResult.success(undefined);
      },
      onSuccess: () => {
        clears += 1;
      },
      pushToast: (message, level) => toasts.push({ message, level }),
    });
    expect(singleOk).toEqual({ ok: true });
    expect(clears).toBe(1);
    expect(payloads[0]).toEqual({
      threadId: baseItem.threadId,
      turnItemId: baseItem.id,
      answer: { type: "save", secret: "sk-live-123" },
    });
    expect(toasts[0]).toEqual({ message: "Secret saved securely", level: "success" });

    // Multi-field save (omits empty optional field)
    const multiItem = {
      ...baseItem,
      fields: [
        { name: "email", label: "Email", secret: false },
        { name: "token", label: "API Token", secret: true },
        { name: "region", label: "Region", secret: false, optional: true },
      ],
    };
    const multiOk = await executeSecretRequestAnswer({
      item: multiItem,
      reply: {
        type: "save",
        values: { email: "dev@example.com", token: "tok-999", region: "  " },
      },
      inFlightIds: new Set(),
      execute: async (payload) => {
        payloads.push(payload);
        return AsyncResult.success(undefined);
      },
      onSuccess: () => {
        clears += 1;
      },
      pushToast: (message, level) => toasts.push({ message, level }),
    });
    expect(multiOk).toEqual({ ok: true });
    expect(payloads[1]).toEqual({
      threadId: baseItem.threadId,
      turnItemId: baseItem.id,
      answer: { type: "save", values: { email: "dev@example.com", token: "tok-999" } },
    });

    // Decline
    const declineOk = await executeSecretRequestAnswer({
      item: baseItem,
      reply: { type: "decline" },
      inFlightIds: new Set(),
      execute: async (payload) => {
        payloads.push(payload);
        return AsyncResult.success(undefined);
      },
      onSuccess: () => {
        clears += 1;
      },
      pushToast: (message, level) => toasts.push({ message, level }),
    });
    expect(declineOk).toEqual({ ok: true });
    expect(payloads[2]).toEqual({
      threadId: baseItem.threadId,
      turnItemId: baseItem.id,
      answer: { type: "decline" },
    });
    expect(toasts.at(-1)).toEqual({ message: "Secret request declined", level: "warning" });
  });

  test("suppresses error toast on interrupt and blocks duplicate concurrent submissions", async () => {
    const toasts: Array<{ message: string; level: ToastLevel }> = [];
    const inFlight = new Set<string>();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;

    const first = executeSecretRequestAnswer({
      item: baseItem,
      reply: { type: "save", values: { "": "secret-1" } },
      inFlightIds: inFlight,
      execute: async () => {
        calls += 1;
        await gate;
        return AsyncResult.failure(Cause.interrupt(0));
      },
      onSuccess: () => {
        throw new Error("should not clear on interrupt");
      },
      pushToast: (message, level) => toasts.push({ message, level }),
    });
    const second = executeSecretRequestAnswer({
      item: baseItem,
      reply: { type: "save", values: { "": "secret-1" } },
      inFlightIds: inFlight,
      execute: async () => {
        calls += 1;
        return AsyncResult.success(undefined);
      },
      onSuccess: () => {},
      pushToast: (message, level) => toasts.push({ message, level }),
    });

    expect(await second).toEqual({ ok: false, errorMessage: null });
    release();
    expect(await first).toEqual({ ok: false, errorMessage: null });
    expect(calls).toBe(1);
    expect(toasts).toEqual([]);
  });
});
