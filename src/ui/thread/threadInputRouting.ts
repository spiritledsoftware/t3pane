import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type { ProviderApprovalDecision } from "@t3tools/contracts";
import { canRespondToUserInput, isApprovalLive } from "../../state/threadRequests.ts";

export interface ThreadInputKey {
  readonly name: string;
  readonly ctrl?: boolean | undefined;
  readonly option?: boolean | undefined;
  readonly meta?: boolean | undefined;
  readonly shift?: boolean | undefined;
  readonly super?: boolean | undefined;
}

export type ThreadModePillTone = "warning" | "indigo" | "success" | "info" | "unfocused";

export interface ThreadModePill {
  readonly label: string;
  readonly tone: ThreadModePillTone;
}

export function resolveComposerFocusOnRouteChange(input: {
  readonly currentFocused: boolean;
  readonly isDraftRoute: boolean;
  readonly isLinkedReadOnly: boolean;
}): boolean {
  if (input.isLinkedReadOnly) return false;
  if (input.isDraftRoute) return true;
  return input.currentFocused;
}

export function resolveThreadModePill(state: {
  readonly focused?: boolean;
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
  if (state.focused === false) {
    return { label: " NORMAL ", tone: "unfocused" };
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
 * and navigation Chords target the search `<TextInput>` instead of falling through to
 * `NORMAL`-mode Thread Surface Keybinding Rules.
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

export function routePendingApprovalKey(input: {
  readonly approval: Pick<ThreadPendingApproval, "responseCapability"> | null;
  readonly composerActive: boolean;
  readonly composerEmpty: boolean;
  readonly key: ThreadInputKey;
}): ProviderApprovalDecision | null {
  const { approval, composerActive, composerEmpty, key } = input;
  if (!approval || !isApprovalLive(approval)) return null;
  if (composerActive && !composerEmpty) return null;
  if (key.ctrl || key.option || key.meta || key.super) return null;
  switch (key.name) {
    case "y":
      return "accept";
    case "a":
      return "acceptForSession";
    case "n":
      return "decline";
    case "c":
      return "cancel";
    default:
      return null;
  }
}

export type AskQuestionKeyAction =
  | {
      readonly kind: "select_option";
      readonly questionIndex: number;
      readonly optionIndex: number;
      readonly nextStep: number;
    }
  | { readonly kind: "step"; readonly nextStep: number }
  | { readonly kind: "scroll"; readonly direction: "down" | "up" | "bottom" }
  | { readonly kind: "submit" }
  | { readonly kind: "dismiss" }
  | { readonly kind: "consume" };

/**
 * Pure keyboard router for active resumable `ask_question` prompts on the Thread Surface.
 * Handles 1..9 option selection, multi-question navigation, transcript scrolling, Enter
 * submission, Esc/d dismissal, and consumes bare Chords that would otherwise leak into
 * the composer or fold timeline blocks.
 */
export function routeAskQuestionKey(input: {
  readonly request: ThreadPendingUserInput | null;
  readonly step: number;
  readonly key: ThreadInputKey;
}): AskQuestionKeyAction | null {
  const { request, key } = input;
  if (!request || !canRespondToUserInput(request)) return null;

  const noModifiers = !key.ctrl && !key.option && !key.meta && !key.super;
  const questions = request.questions;
  const maxStep = Math.max(0, questions.length - 1);
  const clampedStep = Math.max(0, Math.min(input.step, maxStep));
  const currentQuestion = questions[clampedStep];

  // 1..9 quick option selection (bare digits only; Alt+1..9 is globally bound to thread.jump)
  if (noModifiers && !key.shift && /^[1-9]$/.test(key.name)) {
    const optionIndex = Number(key.name) - 1;
    if (currentQuestion && optionIndex < currentQuestion.options.length) {
      const nextStep =
        !currentQuestion.multiSelect && clampedStep + 1 < questions.length
          ? clampedStep + 1
          : clampedStep;
      return { kind: "select_option", questionIndex: clampedStep, optionIndex, nextStep };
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

  // Explicit vertical transcript scrolling so users can inspect context above the question
  // without leaking Up/Down into composer prompt history or trigger menus.
  if (noModifiers && !key.shift && (key.name === "j" || key.name === "down")) {
    return { kind: "scroll", direction: "down" };
  }
  if (noModifiers && !key.shift && (key.name === "k" || key.name === "up")) {
    return { kind: "scroll", direction: "up" };
  }
  if (noModifiers && key.shift === true && key.name === "g") {
    return { kind: "scroll", direction: "bottom" };
  }

  // Swallow other bare Chords so they cannot enter INSERT mode or fold/act on timeline blocks
  if (noModifiers) {
    return { kind: "consume" };
  }

  return null;
}
