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
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  declinePendingApprovals,
  seedUserInputDraftAnswers,
  type ApprovalResponder,
  type ThreadPendingApproval,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts";

const LOCAL_SLASH_COMMANDS = new Set([
  "/quit",
  "/detach",
  "/model",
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

export type DeclineApprovalsResult =
  | { readonly ok: true; readonly declinedCount: number }
  | { readonly ok: false; readonly interrupted: boolean; readonly errorMessage: string };

/**
 * Declines every live pending approval before dispatching a redirect prompt, matching
 * T3 Code's `useComposerSend`. Skips local slash commands and non-live approvals.
 */
export async function declineApprovalsBeforePrompt(
  approvals: ReadonlyArray<ThreadPendingApproval>,
  promptText: string,
  respond: ApprovalResponder,
): Promise<DeclineApprovalsResult> {
  if (isLocalSlashCommand(promptText)) {
    return { ok: true, declinedCount: 0 };
  }
  const liveApprovals = approvals.filter(isApprovalLive);
  if (liveApprovals.length === 0) {
    return { ok: true, declinedCount: 0 };
  }

  let declinedCount = 0;
  let failureMessage = "Failed to decline pending approval.";
  let interrupted = false;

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
    return { ok: false, interrupted, errorMessage: failureMessage };
  }
  return { ok: true, declinedCount };
}

export function getUserInputOptionValue(option: {
  readonly label: string;
  readonly value?: string | undefined;
}): string {
  return option.value ?? option.label;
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
  return `${threadRef.environmentId}:${threadRef.threadId}:${requestId ?? ""}`;
}

export function getSelectedUserInputOptionValues(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
): ReadonlyArray<string> {
  return normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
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
      message: "This question can no longer be answered.",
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
    const selectedCount = getSelectedUserInputOptionValues(incomplete, drafts[incomplete.id]).length;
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
