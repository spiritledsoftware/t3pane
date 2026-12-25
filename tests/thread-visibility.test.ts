import { describe, expect, test } from "bun:test";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadHandoff,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  filterListedThreads,
  resolveListedAncestorRef,
  stepListedThread,
  type ListedThreadCandidate,
} from "../src/state/threadVisibility.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const ENV_OFFLINE = EnvironmentId.make("env-offline");
const PROJ_LOCAL = ProjectId.make("proj-local");
const PROJ_REMOTE = ProjectId.make("proj-remote");

function departedHandoff(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): OrchestrationV2ThreadHandoff {
  return {
    state: "departed",
    handoffId: "handoff-1",
    environmentId,
    label: "Remote",
    threadId,
  };
}

function makeCandidate(
  id: string,
  opts: {
    environmentId?: EnvironmentId;
    projectId?: ProjectId;
    parentThreadId?: ThreadId | null;
    relationshipToParent?: "fork" | "subagent" | null;
    rootThreadId?: ThreadId;
    sideChat?: boolean;
    workflowStep?: boolean;
    omitLineage?: boolean;
    delegatedFrom?: { environmentId: EnvironmentId; threadId: ThreadId; title?: string } | null;
    handoff?: OrchestrationV2ThreadHandoff | null;
    archivedAt?: DateTime.Utc | null;
    deletedAt?: DateTime.Utc | null;
  } = {},
): ListedThreadCandidate {
  const threadId = ThreadId.make(id);
  return {
    environmentId: opts.environmentId ?? ENV_LOCAL,
    thread: {
      id: threadId,
      projectId: opts.projectId ?? PROJ_LOCAL,
      deletedAt: opts.deletedAt ?? null,
      archivedAt: opts.archivedAt ?? null,
      ...(opts.omitLineage
        ? {}
        : {
            lineage: {
              parentThreadId: opts.parentThreadId ?? null,
              relationshipToParent: opts.relationshipToParent ?? null,
              rootThreadId: opts.rootThreadId ?? threadId,
              ...(opts.sideChat !== undefined ? { sideChat: opts.sideChat } : {}),
              ...(opts.workflowStep !== undefined ? { workflowStep: opts.workflowStep } : {}),
            },
          }),
      ...(opts.delegatedFrom !== undefined
        ? {
            delegatedFrom:
              opts.delegatedFrom === null
                ? null
                : { ...opts.delegatedFrom, title: opts.delegatedFrom.title ?? "Parent" },
          }
        : {}),
      ...(opts.handoff !== undefined ? { handoff: opts.handoff } : {}),
    },
  };
}

describe("filterListedThreads", () => {
  test("keeps root threads, regular forks, and sparse fixtures while excluding subagents, side chats, and workflow steps", () => {
    const rootId = ThreadId.make("root");
    const threads = [
      makeCandidate("root"),
      makeCandidate("fork", {
        parentThreadId: rootId,
        relationshipToParent: "fork",
        rootThreadId: rootId,
      }),
      makeCandidate("subagent", {
        parentThreadId: rootId,
        relationshipToParent: "subagent",
        rootThreadId: rootId,
      }),
      makeCandidate("side-chat", {
        parentThreadId: rootId,
        relationshipToParent: "fork",
        rootThreadId: rootId,
        sideChat: true,
      }),
      makeCandidate("workflow-step", {
        parentThreadId: rootId,
        relationshipToParent: null,
        rootThreadId: rootId,
        workflowStep: true,
      }),
      makeCandidate("sparse-legacy", { omitLineage: true }),
    ];

    expect(filterListedThreads(threads).map((t) => t.thread.id)).toEqual([
      ThreadId.make("root"),
      ThreadId.make("fork"),
      ThreadId.make("sparse-legacy"),
    ]);
  });

  test("excludes remote delegated children whose parent is live, but keeps orphans whose parent is missing or archived", () => {
    const liveParentId = ThreadId.make("live-parent");
    const subagentParentId = ThreadId.make("subagent-parent");
    const archivedParentId = ThreadId.make("archived-parent");
    const now = DateTime.nowUnsafe();

    const threads = [
      makeCandidate("live-parent", { environmentId: ENV_LOCAL }),
      makeCandidate("subagent-parent", {
        environmentId: ENV_LOCAL,
        parentThreadId: liveParentId,
        relationshipToParent: "subagent",
        rootThreadId: liveParentId,
      }),
      makeCandidate("archived-parent", { environmentId: ENV_LOCAL, archivedAt: now }),
      makeCandidate("delegated-under-live", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_LOCAL, threadId: liveParentId },
      }),
      makeCandidate("delegated-under-subagent", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_LOCAL, threadId: subagentParentId },
      }),
      makeCandidate("delegated-parent-archived", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_LOCAL, threadId: archivedParentId },
      }),
      makeCandidate("delegated-parent-offline", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_OFFLINE, threadId: ThreadId.make("missing-parent") },
      }),
    ];

    expect(filterListedThreads(threads).map((t) => t.thread.id)).toEqual([
      liveParentId,
      ThreadId.make("delegated-parent-archived"),
      ThreadId.make("delegated-parent-offline"),
    ]);
  });

  test("excludes departed handoff copies only when their continuation is also listed in the active scope", () => {
    const destId = ThreadId.make("dest");
    const missingDestId = ThreadId.make("missing-dest");

    const threads = [
      makeCandidate("departed-with-dest", {
        environmentId: ENV_LOCAL,
        projectId: PROJ_LOCAL,
        handoff: departedHandoff(ENV_REMOTE, destId),
      }),
      makeCandidate("dest", { environmentId: ENV_REMOTE, projectId: PROJ_REMOTE }),
      makeCandidate("departed-without-dest", {
        environmentId: ENV_LOCAL,
        projectId: PROJ_LOCAL,
        handoff: departedHandoff(ENV_OFFLINE, missingDestId),
      }),
    ];

    // Unscoped: continuation is listed, so source departed copy is hidden
    expect(filterListedThreads(threads).map((t) => t.thread.id)).toEqual([
      destId,
      ThreadId.make("departed-without-dest"),
    ]);

    // Scoped to source environment: continuation is out of scope, so source copy stays visible
    expect(
      filterListedThreads(threads, { environmentId: ENV_LOCAL }).map((t) => t.thread.id),
    ).toEqual([ThreadId.make("departed-with-dest"), ThreadId.make("departed-without-dest")]);

    // Scoped to source project: continuation is in another project, so source copy stays visible
    expect(
      filterListedThreads(threads, { projectId: PROJ_LOCAL }).map((t) => t.thread.id),
    ).toEqual([ThreadId.make("departed-with-dest"), ThreadId.make("departed-without-dest")]);
  });
});

describe("resolveListedAncestorRef", () => {
  test("walks nested subagents, cross-environment delegated chains, and departed handoffs in scope", () => {
    const rootId = ThreadId.make("root");
    const subId = ThreadId.make("sub");
    const remoteChildId = ThreadId.make("remote-child");
    const destId = ThreadId.make("dest");
    const departedId = ThreadId.make("departed");

    const threads = [
      makeCandidate("root", { environmentId: ENV_LOCAL }),
      makeCandidate("sub", {
        environmentId: ENV_LOCAL,
        parentThreadId: rootId,
        relationshipToParent: "subagent",
        rootThreadId: rootId,
      }),
      makeCandidate("remote-child", {
        environmentId: ENV_REMOTE,
        delegatedFrom: { environmentId: ENV_LOCAL, threadId: subId },
      }),
      makeCandidate("departed", {
        environmentId: ENV_LOCAL,
        projectId: PROJ_LOCAL,
        handoff: departedHandoff(ENV_REMOTE, destId),
      }),
      makeCandidate("dest", { environmentId: ENV_REMOTE, projectId: PROJ_REMOTE }),
    ];

    expect(resolveListedAncestorRef({ environmentId: ENV_LOCAL, threadId: rootId }, threads)).toEqual({
      environmentId: ENV_LOCAL,
      threadId: rootId,
    });
    expect(resolveListedAncestorRef({ environmentId: ENV_LOCAL, threadId: subId }, threads)).toEqual({
      environmentId: ENV_LOCAL,
      threadId: rootId,
    });
    expect(
      resolveListedAncestorRef({ environmentId: ENV_REMOTE, threadId: remoteChildId }, threads),
    ).toEqual({
      environmentId: ENV_LOCAL,
      threadId: rootId,
    });
    expect(
      resolveListedAncestorRef({ environmentId: ENV_LOCAL, threadId: departedId }, threads),
    ).toEqual({
      environmentId: ENV_REMOTE,
      threadId: destId,
    });
    // When scoped to ENV_LOCAL, the continuation on ENV_REMOTE is out of scope so departed stays self
    expect(
      resolveListedAncestorRef(
        { environmentId: ENV_LOCAL, threadId: departedId },
        threads,
        { environmentId: ENV_LOCAL },
      ),
    ).toEqual({
      environmentId: ENV_LOCAL,
      threadId: departedId,
    });
  });

  test("returns self cleanly when parent is missing or cyclic", () => {
    const a = ThreadId.make("cycle-a");
    const b = ThreadId.make("cycle-b");
    const threads = [
      makeCandidate("cycle-a", {
        parentThreadId: b,
        relationshipToParent: "subagent",
        rootThreadId: a,
      }),
      makeCandidate("cycle-b", {
        parentThreadId: a,
        relationshipToParent: "subagent",
        rootThreadId: a,
      }),
    ];

    expect(resolveListedAncestorRef({ environmentId: ENV_LOCAL, threadId: a }, threads)).toEqual({
      environmentId: ENV_LOCAL,
      threadId: a,
    });
  });
});

describe("stepListedThread", () => {
  test("advances relative to a subagent's listed ancestor and wraps cleanly for orphaned threads", () => {
    const t1 = ThreadId.make("t-1");
    const t2 = ThreadId.make("t-2");
    const t3 = ThreadId.make("t-3");
    const sub2 = ThreadId.make("sub-2");
    const orphanSub = ThreadId.make("orphan-sub");

    const all = [
      makeCandidate("t-1", { environmentId: ENV_LOCAL }),
      makeCandidate("t-2", { environmentId: ENV_LOCAL }),
      makeCandidate("t-3", { environmentId: ENV_LOCAL }),
      makeCandidate("sub-2", {
        environmentId: ENV_LOCAL,
        parentThreadId: t2,
        relationshipToParent: "subagent",
        rootThreadId: t2,
      }),
      makeCandidate("orphan-sub", {
        environmentId: ENV_LOCAL,
        parentThreadId: ThreadId.make("missing"),
        relationshipToParent: "subagent",
        rootThreadId: orphanSub,
      }),
    ];
    const listed = filterListedThreads(all);

    // Stepping from sub-2 resolves to t-2 (index 1) -> next is t-3, previous is t-1
    expect(
      stepListedThread(listed, { environmentId: ENV_LOCAL, threadId: sub2 }, 1, all)?.thread.id,
    ).toBe(t3);
    expect(
      stepListedThread(listed, { environmentId: ENV_LOCAL, threadId: sub2 }, -1, all)?.thread.id,
    ).toBe(t1);

    // Stepping from an orphaned unlisted thread picks first on next and last on previous (never skips last)
    expect(
      stepListedThread(listed, { environmentId: ENV_LOCAL, threadId: orphanSub }, 1, all)?.thread.id,
    ).toBe(t1);
    expect(
      stepListedThread(listed, { environmentId: ENV_LOCAL, threadId: orphanSub }, -1, all)?.thread.id,
    ).toBe(t3);
  });

  test("distinguishes identical thread IDs across different environments", () => {
    const sharedId = ThreadId.make("shared");
    const localNext = ThreadId.make("local-next");
    const remoteNext = ThreadId.make("remote-next");

    const listed = [
      makeCandidate("shared", { environmentId: ENV_LOCAL }),
      makeCandidate("local-next", { environmentId: ENV_LOCAL }),
      makeCandidate("shared", { environmentId: ENV_REMOTE }),
      makeCandidate("remote-next", { environmentId: ENV_REMOTE }),
    ];

    const stepped = stepListedThread(
      listed,
      { environmentId: ENV_REMOTE, threadId: sharedId },
      1,
      listed,
    );
    expect(stepped?.environmentId).toBe(ENV_REMOTE);
    expect(stepped?.thread.id).toBe(remoteNext);
    expect(stepped?.thread.id).not.toBe(localNext);
  });
});
