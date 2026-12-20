import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/solid";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createEffect, createMemo } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  toneColor,
  truncateText,
  useSurfaceKeyContext,
  useT3Ui,
} from "../context.tsx";
import { QuietAction, ToastStack } from "../components/Primitives.tsx";
import {
  resolveSubagentEffectiveStatus,
  resolveSubagentOpenTarget,
  resolveSubagentPresentation,
} from "../thread/timeline.ts";

export interface DetailsPopoverGeometry {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly right: number;
}

export function computeDetailsPopoverGeometry(input: {
  readonly paneWidth: number;
  readonly paneHeight: number;
  readonly headerVisible: boolean;
}): DetailsPopoverGeometry {
  const width = Math.min(38, Math.max(24, input.paneWidth - 2));
  const top = input.headerVisible ? 1 : 0;
  const maxHeight = Math.max(8, input.paneHeight - top - 4);
  const height = Math.min(28, maxHeight);
  return { width, height, top, right: 1 };
}

export function DetailsSurface(props: {
  readonly focused?: boolean;
  readonly standalone?: boolean;
  readonly boundThread?: ScopedThreadRef | null;
  readonly paneWidth?: number;
  readonly headerVisible?: boolean;
}) {
  const ui = useT3Ui();
  const dims = useTerminalDimensions();
  const c = () => ui.theme().colors;
  let scrollRef: ScrollBoxRenderable | undefined;

  const isPopover = () => !props.standalone;
  const keyboardActive = () =>
    ui.appState.overlay().kind === "none" && Boolean(props.standalone || props.focused);

  // Register overlay + detailsFocus context keys per ADR-0002 so global prependListener rules
  // (Ctrl+D, Ctrl+U, g-prefix, <leader>) yield to DetailsSurface while Alt+I still toggles closed.
  useSurfaceKeyContext("details", () => ({
    active: keyboardActive(),
    overlayOpen: true,
    detailsFocus: true,
    threadFocus: false,
    editableFocus: false,
  }));

  const popoverGeom = createMemo(() =>
    computeDetailsPopoverGeometry({
      paneWidth: props.paneWidth ?? dims().width,
      paneHeight: dims().height,
      headerVisible: props.headerVisible ?? true,
    }),
  );

  const effectiveWidth = () => (isPopover() ? popoverGeom().width : dims().width);
  const effectiveHeight = () => (isPopover() ? popoverGeom().height : dims().height);
  const innerWidth = () => Math.max(18, effectiveWidth() - 4);

  const dismiss = () => {
    void ui.surfaceManager.closeSurface(props.standalone ? ui.surface.id : "details");
  };

  useKeyboard((key) => {
    if (!keyboardActive() || key.defaultPrevented || ui.pendingChords().length > 0) return;

    if (key.name === "escape" || (!key.ctrl && !key.option && key.name === "q")) {
      key.preventDefault();
      dismiss();
      return;
    }
    if (!key.ctrl && !key.option && (key.name === "j" || key.name === "down")) {
      key.preventDefault();
      scrollRef?.scrollBy(2);
      return;
    }
    if (!key.ctrl && !key.option && (key.name === "k" || key.name === "up")) {
      key.preventDefault();
      scrollRef?.scrollBy(-2);
      return;
    }
    if (key.name === "pagedown" || (key.ctrl && key.name === "d")) {
      key.preventDefault();
      scrollRef?.scrollBy(8);
      return;
    }
    if (key.name === "pageup" || (key.ctrl && key.name === "u")) {
      key.preventDefault();
      scrollRef?.scrollBy(-8);
      return;
    }
    if (key.name === "home") {
      key.preventDefault();
      scrollRef?.scrollTo(0);
      return;
    }
    if (key.name === "end") {
      key.preventDefault();
      scrollRef?.scrollTo(1_000_000);
      return;
    }
    if (!key.ctrl && !key.option && key.name === "g") {
      key.preventDefault();
      scrollRef?.scrollTo(key.shift ? 1_000_000 : 0);
    }
  });

  const boundRef = createMemo<ScopedThreadRef | null>(() => {
    if (props.boundThread) return props.boundThread;
    if (ui.surface.params?.environmentId && ui.surface.params?.threadId) {
      return {
        environmentId: EnvironmentId.make(ui.surface.params.environmentId),
        threadId: ThreadId.make(ui.surface.params.threadId),
      };
    }
    return null;
  });

  const thread = createMemo(() => {
    const ref = boundRef();
    if (!ref) return ui.activeThreadShell();
    return (
      ui
        .allThreads()
        .find((t) => t.environmentId === ref.environmentId && t.thread.id === ref.threadId) ??
      null
    );
  });

  const project = createMemo(() => {
    const t = thread();
    if (t?.project) {
      return {
        environmentId: t.environmentId,
        environmentLabel: t.environmentLabel,
        project: t.project,
      };
    }
    return boundRef() ? null : ui.activeProject();
  });

  const envId = () => boundRef()?.environmentId ?? thread()?.environmentId ?? ui.primaryEnvId();
  const serverConfig = createMemo(() => {
    const id = envId();
    return id ? (ui.serverConfigsByEnv().get(id) ?? null) : null;
  });
  const cwd = createMemo(
    () => thread()?.thread.worktreePath ?? project()?.project.workspaceRoot ?? null,
  );

  // Live VCS status for current checkout / worktree
  const vcsStatusRes = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const e = envId();
      const dir = cwd();
      if (!e || !dir) return null;
      return ui.runtime.atoms.vcs.status({
        environmentId: e,
        input: { cwd: dir, omitWorkingTreeFiles: false },
      });
    },
    AsyncResult.initial(),
  );

  const vcsStatus = createMemo(() => {
    const r = vcsStatusRes();
    return r._tag === "Success" ? r.value : null;
  });

  const subagents = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const t = thread();
      if (!t) return null;
      return ui.runtime.atoms.threadDetails.turnSubagentsAtom({
        environmentId: t.environmentId,
        threadId: t.thread.id,
      });
    },
    null,
  );

  const checkpoints = useDynamicAtom(
    ui.runtime.registry,
    () => {
      const t = thread();
      if (!t) return null;
      return ui.runtime.atoms.threadDetails.checkpointSummariesAtom({
        environmentId: t.environmentId,
        threadId: t.thread.id,
      });
    },
    [],
  );

  const providerLimits = createMemo(() =>
    (serverConfig()?.providers ?? []).filter((p) => (p.usageLimits?.windows.length ?? 0) > 0),
  );
  const scripts = createMemo(() => project()?.project.scripts ?? []);

  return (
    <box
      position={isPopover() ? "absolute" : "relative"}
      top={isPopover() ? popoverGeom().top : undefined}
      right={isPopover() ? popoverGeom().right : undefined}
      zIndex={isPopover() ? 75 : undefined}
      flexDirection="column"
      width={isPopover() ? popoverGeom().width : "100%"}
      height={isPopover() ? popoverGeom().height : "100%"}
      backgroundColor={c().surfaceOverlay}
      border={true}
      borderStyle="rounded"
      borderColor={c().accent}
    >
      {/* Compact Title Bar */}
      <box
        flexDirection="row"
        justifyContent="space-between"
        height={1}
        flexShrink={0}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={c().toolbar}
      >
        <text fg={c().accent} wrapMode="none">
          <strong>{`${ui.icons().info} Thread Info`}</strong>
        </text>
        <text fg={c().textMuted} wrapMode="none" onMouseDown={dismiss}>
          {`Esc ${ui.icons().close}`}
        </text>
      </box>

      <scrollbox
        ref={(el) => {
          scrollRef = el;
        }}
        flexGrow={1}
        width="100%"
        scrollX={false}
        horizontalScrollbarOptions={{ visible: false }}
        verticalScrollbarOptions={{ visible: true }}
      >
        <box flexDirection="column" padding={1} gap={1}>
          {/* 1. Environment */}
          <box flexDirection="column" border={["bottom"]} borderColor={c().sidebarBorder} paddingBottom={1}>
            <text fg={c().sidebarMutedForeground}>
              <strong>ENVIRONMENT</strong>
            </text>
            <text fg={c().text}>
              {`${ui.icons().server} ${envId() ? ui.environmentLabels().get(envId()!) ?? envId() : "Disconnected"}`}
            </text>
            <Show when={serverConfig()?.environment.serverVersion}>
              <text fg={c().textMuted}>
                {`Server v${serverConfig()!.environment.serverVersion}`}
              </text>
            </Show>
          </box>

          {/* 2. Workspace / Worktree */}
          <box flexDirection="column" border={["bottom"]} borderColor={c().sidebarBorder} paddingBottom={1}>
            <text fg={c().sidebarMutedForeground}>
              <strong>WORKSPACE</strong>
            </text>
            <text fg={c().text}>
              {thread()?.thread.worktreePath
                ? `${ui.icons().worktree} Dedicated Worktree`
                : `${ui.icons().localCheckout} Local Checkout`}
            </text>
            <Show when={cwd()}>
              <text fg={c().textMuted}>{truncateText(cwd()!, innerWidth())}</text>
            </Show>
            <box flexDirection="row" gap={2} paddingTop={0}>
              <QuietAction
                label="editor"
                color={c().accent}
                onPress={() => {
                  const e = envId();
                  const dir = cwd();
                  if (!e || !dir) return;
                  const editor = serverConfig()?.availableEditors[0] ?? "zed";
                  void runAtomCommand(ui.runtime.registry, ui.runtime.atoms.shellCommands.openInEditor, {
                    environmentId: e,
                    input: { cwd: dir, editor },
                  });
                  ui.appState.pushToast("Opened in editor", "info");
                }}
              />
              <QuietAction
                label="shell"
                color={c().accent}
                onPress={() => {
                  dismiss();
                  void ui.dispatchCommand("terminal.toggle");
                }}
              />
            </box>
          </box>

          {/* 3. Project Scripts */}
          <Show when={scripts().length > 0}>
            <box flexDirection="column" border={["bottom"]} borderColor={c().sidebarBorder} paddingBottom={1}>
              <text fg={c().sidebarMutedForeground}>
                <strong>PROJECT SCRIPTS</strong>
              </text>
              <For each={scripts()}>
                {(script) => (
                  <text
                    fg={c().accent}
                    onMouseDown={() => {
                      const dir = cwd();
                      if (!dir) return;
                      dismiss();
                      void ui.surfaceManager.openTerminal({
                        cwd: dir,
                        isLocalEnvironment: ui.runtime.discovered?.source === "local-runtime",
                        title: script.name,
                      });
                      ui.appState.pushToast(`Script: ${script.name} (${script.command})`, "info");
                    }}
                  >
                    {`▶ ${truncateText(script.name, Math.max(14, innerWidth() - 2))}`}
                  </text>
                )}
              </For>
            </box>
          </Show>

          {/* 4. Branch, PRs & Git Actions */}
          <box flexDirection="column" border={["bottom"]} borderColor={c().sidebarBorder} paddingBottom={1}>
            <text fg={c().sidebarMutedForeground}>
              <strong>GIT &amp; PULL REQUESTS</strong>
            </text>
            <text fg={c().text}>
              {`${ui.icons().branch} ${truncateText(thread()?.thread.branch ?? vcsStatus()?.branchChanges?.baseRef ?? "(local)", Math.max(14, innerWidth() - 2))}`}
            </text>
            <Show when={vcsStatus()}>
              {(st) => (
                <box flexDirection="column">
                  <text fg={c().textMuted}>
                    {`↑${st().aheadCount} ↓${st().behindCount} · ${st().workingTree.files.length} changed`}
                  </text>
                  <box flexDirection="row" gap={1}>
                    <text fg={ui.theme().semantic.success}>{`+${st().workingTree.insertions}`}</text>
                    <text fg={c().error}>{`-${st().workingTree.deletions}`}</text>
                    <QuietAction
                      label="diffs"
                      color={c().accent}
                      onPress={() => {
                        dismiss();
                        void ui.dispatchCommand("diff.toggle");
                      }}
                    />
                  </box>
                </box>
              )}
            </Show>
            <Show when={thread()?.thread.linkedPullRequest || thread()?.thread.branchPullRequest}>
              {(() => {
                const pr = () =>
                  thread()!.thread.linkedPullRequest ?? thread()!.thread.branchPullRequest!;
                return (
                  <text
                    fg={ui.theme().semantic.info}
                    onMouseDown={() => {
                      dismiss();
                      ui.appState.setSelectedPrUrl(pr().url);
                      void ui.dispatchCommand("pullRequests.open");
                    }}
                  >
                    {`${ui.icons().pullRequest} #${pr().number} · ${pr().repository}`}
                  </text>
                );
              })()}
            </Show>
          </box>

          {/* 5. Subagents / Delegated Children */}
          <Show when={(subagents()?.subagents.length ?? 0) > 0}>
            {(() => {
              const catalogState = useDynamicAtom(
                ui.runtime.registry,
                () => ui.runtime.atoms.catalog?.catalogValueAtom ?? null,
                null,
              );
              const peerLinkNamesRes = useDynamicAtom(
                ui.runtime.registry,
                () => {
                  const e = envId();
                  if (!e || !ui.runtime.atoms.peerLinks?.names) return null;
                  return ui.runtime.atoms.peerLinks.names({ environmentId: e, input: {} });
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
                  new Map(
                    ui.allThreads().map((t) => [`${t.environmentId}:${t.thread.id}`, t.thread] as const),
                  ),
              );
              createEffect(() => {
                const e = envId();
                if (!e || !ui.runtime.atoms.peerLinks?.refreshNamesLacking) return;
                const wanted = (subagents()?.subagents ?? [])
                  .map((s) => s.remoteChild?.environmentId)
                  .filter((id): id is EnvironmentId => id !== undefined);
                if (wanted.length > 0) {
                  ui.runtime.atoms.peerLinks.refreshNamesLacking(ui.runtime.registry, e, wanted);
                }
              });
              const ownConnectionForEnv = (targetEnvId: EnvironmentId) => {
                const entry = catalogState()?.entries.get(targetEnvId);
                if (!entry || !entry.enabled || entry.unsupportedReason !== undefined) {
                  return undefined;
                }
                const connRes = ui.runtime.registry.get(
                  ui.runtime.atoms.catalog.stateAtom(targetEnvId),
                );
                const connected =
                  AsyncResult.isSuccess(connRes) && connRes.value.phase === "connected";
                return { connected };
              };
              return (
                <box flexDirection="column" border={["bottom"]} borderColor={c().sidebarBorder} paddingBottom={1}>
                  <text fg={c().sidebarMutedForeground}>
                    <strong>SUBAGENTS</strong>
                  </text>
                  <For each={(subagents()?.subagents ?? []).slice(0, 8)}>
                    {(sub) => {
                      const target = createMemo(() => {
                        const e = envId();
                        if (!e) return null;
                        return resolveSubagentOpenTarget(
                          sub,
                          null,
                          e,
                          ownConnectionForEnv,
                          (id) => linkedEnvIds()?.has(id) ?? false,
                        );
                      });
                      const pres = createMemo(() => {
                        const e = envId();
                        const childShell =
                          sub.childThreadId !== null && e
                            ? (threadShellsByKey().get(`${e}:${sub.childThreadId}`) ?? null)
                            : sub.remoteChild
                              ? (threadShellsByKey().get(
                                  `${sub.remoteChild.environmentId}:${sub.remoteChild.threadId}`,
                                ) ?? null)
                              : null;
                        const effectiveStatus = resolveSubagentEffectiveStatus(sub, sub, childShell);
                        return resolveSubagentPresentation(effectiveStatus, ui.icons());
                      });
                      return (
                        <text
                          fg={target() ? toneColor(ui.theme(), pres().tone) : c().textMuted}
                          onMouseDown={() => {
                            const t = target();
                            if (!t) return;
                            dismiss();
                            void ui.surfaceManager.openSurface("thread", {
                              id: `subagent-${t.threadId}`,
                              params: {
                                environmentId: t.environmentId,
                                threadId: t.threadId,
                                ...(t.linked
                                  ? {
                                      viaEnvironmentId: t.linked.viaEnvironmentId,
                                      linkedLabel: t.linked.label,
                                    }
                                  : {}),
                              },
                              title: `Subagent (${sub.driver})${t.linked ? ` · ${t.linked.label}` : ""}`,
                            });
                          }}
                        >
                          {`${pres().icon} ${sub.driver} (${pres().status})${sub.remoteChild ? ` · ${sub.remoteChild.label}` : ""}`}
                        </text>
                      );
                    }}
                  </For>
                </box>
              );
            })()}
          </Show>

          {/* 6. Usage Limits */}
          <Show when={providerLimits().length > 0}>
            <box flexDirection="column" border={["bottom"]} borderColor={c().sidebarBorder} paddingBottom={1}>
              <text fg={c().sidebarMutedForeground}>
                <strong>USAGE LIMITS</strong>
              </text>
              <For each={providerLimits().slice(0, 6)}>
                {(prov) => (
                  <box flexDirection="column">
                    <text
                      fg={c().text}
                      onMouseDown={() => {
                        dismiss();
                        void ui.dispatchCommand("usage.open");
                      }}
                    >
                      {truncateText(prov.displayName ?? prov.driver, innerWidth())}
                    </text>
                    <For each={(prov.usageLimits?.windows ?? []).slice(0, 2)}>
                      {(win) => {
                        const pct = Math.max(0, Math.min(100, Math.round(win.usedPercent ?? 0)));
                        const filled = Math.round(pct / 10);
                        const bar = `${"█".repeat(filled)}${"░".repeat(10 - filled)}`;
                        const labelW = Math.max(6, Math.min(10, innerWidth() - 16));
                        return (
                          <text fg={pct >= 90 ? c().error : pct >= 70 ? c().warning : c().textMuted}>
                            {` ${truncateText(win.label ?? "Quota", labelW)} ${bar} ${pct}%`}
                          </text>
                        );
                      }}
                    </For>
                  </box>
                )}
              </For>
            </box>
          </Show>

          {/* 7. Status & Checkpoints */}
          <Show when={thread()}>
            {(t) => {
              const badge = createMemo(() => ui.resolveThreadBadge(t()));
              return (
                <box flexDirection="column">
                  <text fg={c().sidebarMutedForeground}>
                    <strong>STATUS &amp; CHECKPOINTS</strong>
                  </text>
                  <text fg={toneColor(ui.theme(), badge().tone)}>
                    {`${badge().icon} ${badge().label}`}
                  </text>
                  <text fg={c().textMuted}>{`${ui.icons().checkpoint} ${checkpoints().length} checkpoint(s)`}</text>
                </box>
              );
            }}
          </Show>
        </box>
      </scrollbox>

      <Show when={effectiveHeight() >= 12}>
        <box
          flexDirection="row"
          justifyContent="space-between"
          height={1}
          flexShrink={0}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={c().chrome}
        >
          <text fg={c().textMuted} wrapMode="none">
            {truncateText("j/k Scroll · Esc / Alt+I Close", innerWidth())}
          </text>
        </box>
      </Show>

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
