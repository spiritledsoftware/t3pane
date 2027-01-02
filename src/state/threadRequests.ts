import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  normalizeSelectedOptionValues,
  resolvePendingUserInputAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputAnswer,
  type PendingUserInputDraftAnswer,
  type PendingUserInputQuestion,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  secretRequestAnswerInput,
  secretRequestFailureMessage,
  type SecretRequestItem,
  type SecretRequestReply,
} from "@t3tools/client-runtime/secret-request";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  declinePendingApprovals,
  seedUserInputDraftAnswers,
  sendApprovalFeedback,
  userInputDraftKey,
  type ApprovalResponder,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type {
  ProviderApprovalDecision,
  ScopedThreadRef,
  SecretRequestAnswerInput,
} from "@t3tools/contracts";

export const APPROVAL_NOT_LIVE_MESSAGE =
  "This approval request is no longer live and cannot be answered.";
export const USER_INPUT_NOT_RESUMABLE_MESSAGE = "This question can no longer be answered.";
export const USER_INPUT_NOT_DISMISSIBLE_MESSAGE = "This question cannot be dismissed.";

export type ToastLevel = "info" | "success" | "warning" | "error";
export type PushToastFn = (message: string, level: ToastLevel) => void;

export const LOCAL_SLASH_COMMANDS: ReadonlySet<string> = new Set([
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
]);

/** Sorts pending approvals oldest-first, matching T3 Code's `derivePendingApprovals`. */
export function sortPendingApprovals(
  approvals: ReadonlyArray<ThreadPendingApproval>,
): ThreadPendingApproval[] {
  return [...approvals].toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
}

/** Sorts pending user-input requests oldest-first, matching T3 Code's `derivePendingUserInputs`. */
export function sortPendingUserInputs(
  inputs: ReadonlyArray<ThreadPendingUserInput>,
): ThreadPendingUserInput[] {
  return [...inputs].toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export function isApprovalLive(
  approval: Pick<ThreadPendingApproval, "responseCapability"> | null | undefined,
): boolean {
  return approval?.responseCapability === "live";
}

export function hasLivePendingApproval(
  approvals: ReadonlyArray<Pick<ThreadPendingApproval, "responseCapability">>,
): boolean {
  return approvals.some(isApprovalLive);
}

export function isLocalSlashCommand(text: string): boolean {
  return LOCAL_SLASH_COMMANDS.has(text.trim());
}

export type PendingApprovalRedirectResult =
  | { readonly outcome: "proceed"; readonly declinedCount: number; readonly shouldSteer: boolean }
  | { readonly outcome: "feedback_sent" }
  | { readonly outcome: "failed"; readonly interrupted: boolean; readonly errorMessage: string };

/**
 * Resolves live pending approvals before dispatching a redirect prompt, matching T3 Code's
 * `useComposerSend`:
 * - Local slash commands skip approval handling.
 * - If the active live approval supports inline feedback, sends the prompt via
 *   `sendApprovalFeedback` instead of starting a separate turn.
 * - Otherwise declines all live pending approvals and signals the caller to steer the
 *   redirect prompt.
 */
export async function resolvePendingApprovalsBeforePrompt(
  approvals: ReadonlyArray<ThreadPendingApproval>,
  promptText: string,
  respond: ApprovalResponder,
): Promise<PendingApprovalRedirectResult> {
  if (isLocalSlashCommand(promptText)) {
    return { outcome: "proceed", declinedCount: 0, shouldSteer: false };
  }

  let failureMessage = "Failed to decline pending approval.";
  let interrupted = false;

  const activeApproval = approvals[0];
  if (activeApproval && isApprovalLive(activeApproval) && activeApproval.supportsFeedback) {
    const sent = await sendApprovalFeedback(
      activeApproval,
      promptText,
      async (requestId, decision, feedback) => {
        const res = await respond(requestId, decision, feedback);
        if (res?._tag === "Failure") {
          interrupted = isAtomCommandInterrupted(res);
          failureMessage = atomCommandFailureMessage(res);
        }
        return res;
      },
    );
    if (!sent) {
      return { outcome: "failed", interrupted, errorMessage: failureMessage };
    }
    return { outcome: "feedback_sent" };
  }

  const liveApprovals = approvals.filter(isApprovalLive);
  if (liveApprovals.length === 0) {
    return { outcome: "proceed", declinedCount: 0, shouldSteer: false };
  }

  let declinedCount = 0;
  const ok = await declinePendingApprovals(liveApprovals, async (requestId, decision, feedback) => {
    const res = await respond(requestId, decision, feedback);
    if (res?._tag === "Success") {
      declinedCount += 1;
    } else if (res?._tag === "Failure") {
      interrupted = isAtomCommandInterrupted(res);
      failureMessage = atomCommandFailureMessage(res);
    }
    return res;
  });

  if (!ok) {
    return { outcome: "failed", interrupted, errorMessage: failureMessage };
  }
  return { outcome: "proceed", declinedCount, shouldSteer: declinedCount > 0 };
}

/**
 * Runs a request-scoped RPC command with duplicate in-flight protection and consistent
 * failure toast reporting (suppressing toasts on interrupted commands).
 */
export async function runGuardedRequestCommand(input: {
  readonly inFlightIds: Set<string>;
  readonly requestId: string;
  readonly execute: () => Promise<AtomCommandResult<unknown, unknown>>;
  readonly failurePrefix: string;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  if (input.inFlightIds.has(input.requestId)) {
    return false;
  }
  input.inFlightIds.add(input.requestId);
  try {
    const res = await input.execute();
    if (res._tag === "Failure") {
      if (!isAtomCommandInterrupted(res)) {
        input.pushToast(`${input.failurePrefix}: ${atomCommandFailureMessage(res)}`, "error");
      }
      return false;
    }
    return true;
  } finally {
    input.inFlightIds.delete(input.requestId);
  }
}

export async function executeApprovalResponse(input: {
  readonly approval: ThreadPendingApproval;
  readonly decision: ProviderApprovalDecision;
  readonly inFlightIds: Set<string>;
  readonly execute: () => Promise<AtomCommandResult<unknown, unknown>>;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  if (!isApprovalLive(input.approval)) {
    input.pushToast(APPROVAL_NOT_LIVE_MESSAGE, "warning");
    return false;
  }
  const ok = await runGuardedRequestCommand({
    inFlightIds: input.inFlightIds,
    requestId: input.approval.requestId,
    execute: input.execute,
    failurePrefix: "Approval failed",
    pushToast: input.pushToast,
  });
  if (!ok) return false;
  input.pushToast(
    `Approval: ${input.decision}`,
    input.decision === "decline" || input.decision === "cancel" ? "warning" : "success",
  );
  return true;
}

export async function executeUserInputSubmission(input: {
  readonly request: ThreadPendingUserInput;
  readonly drafts: Record<string, PendingUserInputDraftAnswer>;
  readonly scopeKeyAtCall: string;
  readonly getCurrentScopeKey: () => string;
  readonly inFlightIds: Set<string>;
  readonly execute: (
    answers: Record<string, PendingUserInputAnswer>,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly onIncomplete: (firstIncompleteIndex: number) => void;
  readonly onReset: () => void;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  const validation = validateUserInputSubmission(input.request, input.drafts);
  if (!validation.ok) {
    if (validation.reason === "incomplete") {
      input.onIncomplete(validation.firstIncompleteIndex);
    }
    input.pushToast(validation.message, "warning");
    return false;
  }
  const ok = await runGuardedRequestCommand({
    inFlightIds: input.inFlightIds,
    requestId: input.request.requestId,
    execute: () => input.execute(validation.answers),
    failurePrefix: "Failed to submit response",
    pushToast: input.pushToast,
  });
  if (!ok) return false;
  if (input.getCurrentScopeKey() === input.scopeKeyAtCall) {
    input.onReset();
  }
  input.pushToast("Response submitted", "success");
  return true;
}

export async function executeUserInputDismissal(input: {
  readonly request: ThreadPendingUserInput;
  readonly scopeKeyAtCall: string;
  readonly getCurrentScopeKey: () => string;
  readonly inFlightIds: Set<string>;
  readonly execute: () => Promise<AtomCommandResult<unknown, unknown>>;
  readonly onReset: () => void;
  readonly pushToast: PushToastFn;
}): Promise<boolean> {
  if (!canDismissUserInput(input.request)) {
    input.pushToast(USER_INPUT_NOT_DISMISSIBLE_MESSAGE, "warning");
    return false;
  }
  const ok = await runGuardedRequestCommand({
    inFlightIds: input.inFlightIds,
    requestId: input.request.requestId,
    execute: input.execute,
    failurePrefix: "Failed to dismiss question",
    pushToast: input.pushToast,
  });
  if (!ok) return false;
  if (input.getCurrentScopeKey() === input.scopeKeyAtCall) {
    input.onReset();
  }
  input.pushToast("Question dismissed", "info");
  return true;
}

export function getUserInputOptionValue(option: {
  readonly label: string;
  readonly value?: string | undefined;
}): string {
  return option.value ?? option.label;
}

/**
 * Returns a trimmed option description only when it adds information beyond the option label.
 */
export function formatUserInputOptionDescription(option: {
  readonly label: string;
  readonly description?: string | null | undefined;
}): string | null {
  const desc = option.description?.trim() ?? "";
  if (desc.length === 0) return null;
  if (desc.toLowerCase() === option.label.trim().toLowerCase()) return null;
  return desc;
}

export function createInitialUserInputDrafts(
  request: ThreadPendingUserInput | null | undefined,
): Record<string, PendingUserInputDraftAnswer> {
  if (!request) return {};
  return seedUserInputDraftAnswers(request.questions, {});
}

export function userInputRequestScopeKey(
  threadRef: ScopedThreadRef | null,
  requestId: string | null | undefined,
): string {
  if (!threadRef) return "";
  return userInputDraftKey(threadRef.environmentId, threadRef.threadId, requestId ?? undefined);
}

export function isUserInputOptionSelected(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  option: { readonly label: string; readonly value?: string | undefined },
): boolean {
  return isPendingUserInputOptionSelected(question, draft, getUserInputOptionValue(option));
}

export function toggleUserInputOption(
  question: PendingUserInputQuestion,
  drafts: Record<string, PendingUserInputDraftAnswer>,
  option: { readonly label: string; readonly value?: string | undefined },
): Record<string, PendingUserInputDraftAnswer> {
  return {
    ...drafts,
    [question.id]: togglePendingUserInputOptionSelection(
      question,
      drafts[question.id],
      getUserInputOptionValue(option),
    ),
  };
}

export function canDismissUserInput(
  request: Pick<ThreadPendingUserInput, "dismissible"> | null | undefined,
): boolean {
  return request?.dismissible === true;
}

export function canRespondToUserInput(
  request: Pick<ThreadPendingUserInput, "responseCapability"> | null | undefined,
): boolean {
  return request != null && request.responseCapability !== "not_resumable";
}

export type UserInputSubmissionValidation =
  | { readonly ok: true; readonly answers: Record<string, PendingUserInputAnswer> }
  | { readonly ok: false; readonly reason: "not_resumable"; readonly message: string }
  | {
      readonly ok: false;
      readonly reason: "incomplete";
      readonly firstIncompleteIndex: number;
      readonly message: string;
    };

export function validateUserInputSubmission(
  request: ThreadPendingUserInput,
  drafts: Record<string, PendingUserInputDraftAnswer>,
): UserInputSubmissionValidation {
  if (!canRespondToUserInput(request)) {
    return {
      ok: false,
      reason: "not_resumable",
      message: USER_INPUT_NOT_RESUMABLE_MESSAGE,
    };
  }

  const answers = buildPendingUserInputAnswers(request.questions, drafts);
  if (answers !== null) {
    return { ok: true, answers };
  }

  const firstIncompleteIndex = request.questions.findIndex(
    (q) => q.required !== false && resolvePendingUserInputAnswer(q, drafts[q.id]) === null,
  );
  const incomplete =
    firstIncompleteIndex >= 0 ? request.questions[firstIncompleteIndex] : request.questions[0];

  if (incomplete?.multiSelect) {
    const min = incomplete.minSelections ?? 1;
    const selectedCount = normalizeSelectedOptionValues(
      incomplete,
      drafts[incomplete.id]?.selectedOptionValues,
    ).length;
    const message =
      selectedCount > 0 && min > 1
        ? `Select at least ${min} options for "${incomplete.header}" (${selectedCount}/${min} selected).`
        : `Select at least ${min} option${min === 1 ? "" : "s"} for "${incomplete.header}".`;
    return {
      ok: false,
      reason: "incomplete",
      firstIncompleteIndex: Math.max(0, firstIncompleteIndex),
      message,
    };
  }

  return {
    ok: false,
    reason: "incomplete",
    firstIncompleteIndex: Math.max(0, firstIncompleteIndex),
    message: incomplete
      ? `Answer required question "${incomplete.header}" before submitting.`
      : "Complete all required questions before submitting.",
  };
}

export async function executeSecretRequestAnswer(input: {
  readonly item: Pick<SecretRequestItem, "id" | "threadId" | "label" | "placeholder" | "fields">;
  readonly reply: SecretRequestReply;
  readonly inFlightIds: Set<string>;
  readonly execute: (
    payload: SecretRequestAnswerInput,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly onSuccess: () => void;
  readonly pushToast: PushToastFn;
}): Promise<{ readonly ok: true } | { readonly ok: false; readonly errorMessage: string | null }> {
  if (input.inFlightIds.has(input.item.id)) {
    return { ok: false, errorMessage: null };
  }
  const payload = secretRequestAnswerInput(input.item, input.reply);
  if (payload === null) {
    const message = "Enter the required secret value before saving.";
    input.pushToast(message, "warning");
    return { ok: false, errorMessage: message };
  }
  input.inFlightIds.add(input.item.id);
  try {
    const res = await input.execute(payload);
    if (res._tag === "Failure") {
      if (isAtomCommandInterrupted(res)) {
        return { ok: false, errorMessage: null };
      }
      const message = secretRequestFailureMessage(squashAtomCommandFailure(res));
      input.pushToast(message, "error");
      return { ok: false, errorMessage: message };
    }
    input.onSuccess();
    input.pushToast(
      input.reply.type === "decline" ? "Secret request declined" : "Secret saved securely",
      input.reply.type === "decline" ? "warning" : "success",
    );
    return { ok: true };
  } finally {
    input.inFlightIds.delete(input.item.id);
  }
}
