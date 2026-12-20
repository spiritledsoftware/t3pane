import type { SubagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type {
  EnvironmentId,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { createEffect, createMemo, type Accessor } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import { useT3Ui } from "../context.tsx";
import {
  resolveSubagentOpenTarget,
  type LinkedSubagentContext,
} from "./timeline.ts";

export interface UseSubagentReachabilityOptions {
  readonly threadEnvironmentId: Accessor<EnvironmentId | null>;
  readonly linkedContext?: Accessor<LinkedSubagentContext | null>;
  readonly remoteEnvIds: Accessor<ReadonlyArray<EnvironmentId>>;
}

export function useSubagentReachability(options: UseSubagentReachabilityOptions) {
  const ui = useT3Ui();
  const linkedCtx = options.linkedContext ?? (() => null);

  const linkQueryEnvId = createMemo<EnvironmentId | null>(
    () => linkedCtx()?.viaEnvironmentId ?? options.threadEnvironmentId(),
  );

  const peerLinkNamesRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const envId = linkQueryEnvId();
      if (!envId || !ui.runtime.atoms.peerLinks?.names) return null;
      return ui.runtime.atoms.peerLinks.names({ environmentId: envId, input: {} });
    },
    AsyncResult.initial(),
  );

  const linkedEnvIds = createMemo(() => {
    const res = peerLinkNamesRes();
    return res._tag === "Success"
      ? new Set(res.value.links.map((link) => link.environmentId))
      : null;
  });

  const threadShellsByKey = createMemo(
    () =>
      new Map<string, OrchestrationV2ThreadShell>(
        ui.allThreads().map((t) => [`${t.environmentId}:${t.thread.id}`, t.thread] as const),
      ),
  );

  createEffect(() => {
    const envId = linkQueryEnvId();
    const wanted = options.remoteEnvIds();
    if (!envId || wanted.length === 0 || !ui.runtime.atoms.peerLinks?.refreshNamesLacking) {
      return;
    }
    ui.runtime.atoms.peerLinks.refreshNamesLacking(ui.runtime.registry, envId, wanted);
  });

  const ownConnectionForEnv = (
    envId: EnvironmentId,
  ): { readonly connected: boolean } | undefined => {
    const connState = ui.connectionStatesByEnv().get(envId);
    if (!connState) return undefined;
    return { connected: connState.phase === "connected" };
  };

  const resolveChildShell = (
    subagent: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">,
    projected?: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild"> | null,
  ): OrchestrationV2ThreadShell | null => {
    const envId = options.threadEnvironmentId();
    const childId = projected?.childThreadId ?? subagent.childThreadId;
    if (childId !== null && envId) {
      return threadShellsByKey().get(`${envId}:${childId}`) ?? null;
    }
    const remote = projected?.remoteChild ?? subagent.remoteChild;
    if (remote) {
      return threadShellsByKey().get(`${remote.environmentId}:${remote.threadId}`) ?? null;
    }
    return null;
  };

  const resolveOpenTarget = (
    subagent: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">,
    projected?: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild"> | null,
  ): SubagentThreadTarget | null => {
    const envId = options.threadEnvironmentId();
    if (!envId) return null;
    return resolveSubagentOpenTarget(
      subagent,
      projected,
      envId,
      ownConnectionForEnv,
      (id) => linkedEnvIds()?.has(id) ?? false,
      linkedCtx(),
    );
  };

  const openSubagentTarget = (target: SubagentThreadTarget, driver: string) => {
    void ui.surfaceManager.openSurface("thread", {
      id: `subagent-${target.threadId}`,
      params: {
        environmentId: target.environmentId,
        threadId: target.threadId,
        ...(target.linked
          ? {
              viaEnvironmentId: target.linked.viaEnvironmentId,
              linkedLabel: target.linked.label,
            }
          : {}),
      },
      title: `Subagent (${driver})${target.linked ? ` · ${target.linked.label}` : ""}`,
    });
  };

  return {
    linkedEnvIds,
    threadShellsByKey,
    resolveChildShell,
    resolveOpenTarget,
    openSubagentTarget,
  };
}
