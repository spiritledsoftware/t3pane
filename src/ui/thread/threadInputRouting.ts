import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import { canRespondToUserInput } from "../../state/threadRequests.ts";

export interface ThreadInputKey {
  readonly name: string;
  readonly ctrl?: boolean | undefined;
  readonly option?: boolean | undefined;
  readonly meta?: boolean | undefined;
  readonly shift?: boolean | undefined;
  readonly super?: boolean | undefined;
}

export type ThreadModePillTone = "warning" | "indigo" | "success" | "info";

export interface ThreadModePill {
  readonly label: string;
  readonly tone: ThreadModePillTone;
}

export function resolveThreadModePill(state: {
  readonly hasLiveApproval: boolean;
  readonly hasResumableUserInput: boolean;
  readonly composerFocused: boolean;
  readonly pendingMotion: "[" | "]" | "z" | null;
}): ThreadModePill {
  if (state.hasLiveApproval) {
    return { label: " APPROVE ", tone: "warning" };
  }
  if (state.hasResumableUserInput) {
    return { label: " INPUT ", tone: "indigo" };
  }
  if (state.composerFocused) {
    return { label: " INSERT ", tone: "success" };
  }
  return {
    label: state.pendingMotion ? ` NORMAL ${state.pendingMotion} ` : " NORMAL ",
    tone: "info",
  };
}

export type FindInThreadKeyAction =
  | { readonly kind: "close" }
  | { readonly kind: "passthrough_to_input" };

/**
 * Isolates keypresses while the Find-in-Thread bar (`Ctrl+F`) is open so printable
 * and navigation keys target the search `<TextInput>` instead of falling through to
 * `NORMAL`-mode Thread Surface bindings.
 */
export function routeFindInThreadKey(
  findOpen: boolean,
  key: ThreadInputKey,
): FindInThreadKeyAction | null {
  if (!findOpen) return null;
  if (key.name === "escape" && !key.ctrl && !key.option && !key.meta && !key.super) {
    return { kind: "close" };
  }
  return { kind: "passthrough_to_input" };
}

export type AskQuestionKeyAction =
  | {
      readonly kind: "select_option";
      readonly optionIndex: number;
      readonly nextStep: number;
    }
  | { readonly kind: "step"; readonly nextStep: number }
  | { readonly kind: "submit" }
  | { readonly kind: "dismiss" }
  | { readonly kind: "consume" };

/**
 * Pure keyboard router for active resumable `ask_question` prompts on the Thread Surface.
 * Handles 1..9 option selection, multi-question navigation, Enter submission, Esc/d dismissal,
 * and consumes bare keys that would otherwise leak into the composer or fold timeline blocks.
 */
export function routeAskQuestionKey(input: {
  readonly request: ThreadPendingUserInput | null;
  readonly step: number;
  readonly key: ThreadInputKey;
  readonly hasLiveApproval?: boolean | undefined;
}): AskQuestionKeyAction | null {
  const { request, key } = input;
  if (!request || !canRespondToUserInput(request)) return null;

  const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
  const noCtrlMetaSuper = !key.ctrl && !key.meta && !key.super;
  const questions = request.questions;
  const maxStep = Math.max(0, questions.length - 1);
  const clampedStep = Math.max(0, Math.min(input.step, maxStep));
  const currentQuestion = questions[clampedStep];

  // 1..9 quick option selection (bare or Alt/Option+1..9)
  if (noCtrlMetaSuper && !key.shift && /^[1-9]$/.test(key.name)) {
    const optionIndex = Number(key.name) - 1;
    if (currentQuestion && optionIndex < currentQuestion.options.length) {
      const nextStep =
        !currentQuestion.multiSelect && clampedStep + 1 < questions.length
          ? clampedStep + 1
          : clampedStep;
      return { kind: "select_option", optionIndex, nextStep };
    }
    return { kind: "consume" };
  }

  // Multi-question step navigation: Left/h/Shift+Tab (prev), Right/l/Tab (next)
  if (
    noModifiers &&
    (key.name === "left" ||
      (key.name === "h" && !key.shift) ||
      (key.name === "tab" && key.shift === true))
  ) {
    return { kind: "step", nextStep: Math.max(0, clampedStep - 1) };
  }
  if (
    noModifiers &&
    !key.shift &&
    (key.name === "right" || key.name === "l" || key.name === "tab")
  ) {
    return { kind: "step", nextStep: Math.min(maxStep, clampedStep + 1) };
  }

  // Submit with Enter
  if (noModifiers && !key.shift && (key.name === "return" || key.name === "kpenter")) {
    return { kind: "submit" };
  }

  // Dismiss with Esc or d
  if (noModifiers && !key.shift && (key.name === "escape" || key.name === "d")) {
    return { kind: "dismiss" };
  }

  // Allow live approval shortcuts when an approval is also active
  if (
    input.hasLiveApproval &&
    noModifiers &&
    !key.shift &&
    (key.name === "y" || key.name === "a" || key.name === "n" || key.name === "c")
  ) {
    return null;
  }

  // Allow vertical transcript scrolling so users can inspect context above the question
  if (
    noModifiers &&
    ((!key.shift &&
      (key.name === "j" || key.name === "k" || key.name === "up" || key.name === "down")) ||
      (key.shift === true && key.name === "g"))
  ) {
    return null;
  }

  // Swallow other bare keys so they cannot enter INSERT mode or fold/act on timeline blocks
  if (noModifiers) {
    return { kind: "consume" };
  }

  return null;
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
