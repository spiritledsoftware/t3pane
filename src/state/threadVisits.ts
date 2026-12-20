import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { makeThreadOpenLedger } from "@t3tools/client-runtime/state/thread-search";
import { canMarkThreadUnread } from "@t3tools/client-runtime/state/thread-selection";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { createThreadVisitTracker } from "@t3tools/client-runtime/state/thread-visits";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import type { AtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { VisitThreadInput } from "@t3tools/client-runtime/operations";
import { Atom } from "effect/reactivity";
import {
  buildThreadStatusContext,
  presentThreadForStatus,
  type ThreadStatusContext,
  type ThreadStatusContextEntry,
} from "./threadStatus.ts";

export interface VisitedThreadShell {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly updatedAt: string;
  readonly lastVisitedAt?: string | null | undefined;
  readonly opens?: { readonly openedAt: number } | null | undefined;
  readonly latestRun: { readonly completedAt: string | null } | null;
  readonly wokeAt?: string | null | undefined;
  readonly snoozedUntil?: string | null | undefined;
}

export interface TuiThreadVisitRuntimeLike {
  readonly atoms: {
    readonly allShellSnapshotsAtom?: Atom.Atom<
      ReadonlyMap<EnvironmentId, OrchestrationV2ShellSnapshot>
    >;
    readonly catalog?: {
      readonly sessionGenerationAtom?: (environmentId: EnvironmentId) => Atom.Atom<number>;
    };
    readonly threadCommands?: {
      readonly visit?: AtomCommand<
        { readonly environmentId: EnvironmentId; readonly input: VisitThreadInput },
        unknown,
        unknown
      >;
    };
  };
}

const FALLBACK_SESSION_GENERATION_ATOM = Atom.make(0).pipe(
  Atom.withLabel("t3pane:fallback-session-generation"),
);

const MAX_TIMER_DELAY_MS = 2_147_483_647;

export type ToggleReadAction =
  | { readonly kind: "mark-read"; readonly visitedAt: string }
  | { readonly kind: "mark-unread" }
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * Decide whether `thread.toggleRead` should mark a presented thread read,
 * mark it unread, or refuse because the latest run cannot be marked unread.
 * Uses server-side timestamps (`max(completedAt, updatedAt)`) to avoid clock skew.
 */
export function resolveToggleReadAction(presented: EnvironmentThreadShell): ToggleReadAction {
  if (hasUnseenCompletion(presented)) {
    const completedAt = presented.latestRun?.completedAt ?? null;
    const completedAtMs = completedAt ? Date.parse(completedAt) : NaN;
    const updatedAtMs = Date.parse(presented.updatedAt);
    const visitedAt =
      completedAt !== null && !Number.isNaN(completedAtMs) && (Number.isNaN(updatedAtMs) || completedAtMs > updatedAtMs)
        ? completedAt
        : presented.updatedAt;
    return { kind: "mark-read", visitedAt };
  }
  if (canMarkThreadUnread(presented)) {
    return { kind: "mark-unread" };
  }
  return {
    kind: "unavailable",
    reason: "Thread cannot be marked unread",
  };
}

/**
 * Project a raw `OrchestrationV2ThreadShell` into the wake-aware shell shape
 * consumed by `@t3tools/client-runtime`'s `createThreadVisitTracker`.
 */
export function toVisitedThreadShell(
  environmentId: EnvironmentId,
  thread: OrchestrationV2ThreadShell,
  nowMs: number = Date.now(),
  context?: ThreadStatusContext,
): VisitedThreadShell {
  const presented = presentThreadForStatus(thread, { environmentId, context });
  const wokeAt = threadWokeAt(presented, { now: new Date(nowMs).toISOString() });
  return {
    environmentId,
    id: presented.id,
    updatedAt: presented.updatedAt,
    ...(presented.lastVisitedAt === undefined
      ? {}
      : { lastVisitedAt: presented.lastVisitedAt }),
    opens: presented.opens,
    latestRun: presented.latestRun,
    wokeAt,
    snoozedUntil: presented.snoozedUntil,
  };
}

export type TuiThreadVisitTracker = (ref: ScopedThreadRef | null) => Atom.Atom<void>;

/**
 * Create a wake-aware thread visit tracker backed by `@t3tools/client-runtime`'s
 * `createThreadVisitTracker`, reading live thread shells from `allShellSnapshotsAtom`.
 *
 * Returns `null` when the runtime does not expose `allShellSnapshotsAtom` or
 * `threadCommands.visit` (e.g. minimal unit-test stubs).
 */
export function createTuiThreadVisitTracker(
  runtime: TuiThreadVisitRuntimeLike,
  options?: {
    readonly now?: () => number;
  },
): TuiThreadVisitTracker | null {
  const snapshotsAtom = runtime.atoms.allShellSnapshotsAtom;
  const visitCommand = runtime.atoms.threadCommands?.visit;
  if (!snapshotsAtom || !visitCommand) return null;

  const now = options?.now ?? (() => Date.now());
  const threadOpens = makeThreadOpenLedger();
  const sessionGenerationAtom =
    runtime.atoms.catalog?.sessionGenerationAtom ?? (() => FALLBACK_SESSION_GENERATION_ATOM);

  const statusContextAtom = Atom.make((get) => {
    const entries: ThreadStatusContextEntry[] = [];
    for (const [environmentId, snap] of get(snapshotsAtom)) {
      for (const thread of snap.threads) {
        if (thread.deletedAt != null || thread.archivedAt != null) continue;
        entries.push({ environmentId, thread });
      }
    }
    return buildThreadStatusContext(entries);
  }).pipe(Atom.withLabel("t3pane:thread-visit-status-context"));

  const wakeAwareVisitShell = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const snap = get(snapshotsAtom).get(ref.environmentId);
      if (!snap) return null;
      const raw = snap.threads.find(
        (t) => t.id === ref.threadId && t.deletedAt == null && t.archivedAt == null,
      );
      if (!raw) return null;
      const nowMs = now();
      const statusContext = get(statusContextAtom);
      const shell = toVisitedThreadShell(ref.environmentId, raw, nowMs, statusContext);
      const wakeAtMs = shell.snoozedUntil == null ? NaN : Date.parse(shell.snoozedUntil);
      if (shell.wokeAt === null && wakeAtMs > nowMs) {
        const timer = setTimeout(
          () => get.refreshSelf(),
          Math.min(wakeAtMs - nowMs + 50, MAX_TIMER_DELAY_MS),
        );
        get.addFinalizer(() => clearTimeout(timer));
      }
      return shell;
    }).pipe(Atom.withLabel(`t3pane:thread-visit-shell:${key}`));
  });

  return createThreadVisitTracker({
    threadOpens,
    threadShellAtom: (ref) => wakeAwareVisitShell(threadKey(ref)),
    sessionGenerationAtom,
    visit: visitCommand,
  });
}

const runtimeTrackers = new WeakMap<object, TuiThreadVisitTracker | null>();

/**
 * Retrieve (and lazily initialize) the shared thread visit tracker for a runtime.
 */
export function getTuiThreadVisitTracker(
  runtime: TuiThreadVisitRuntimeLike,
): TuiThreadVisitTracker | null {
  if (runtimeTrackers.has(runtime)) {
    return runtimeTrackers.get(runtime) ?? null;
  }
  const tracker = createTuiThreadVisitTracker(runtime);
  runtimeTrackers.set(runtime, tracker);
  return tracker;
}
