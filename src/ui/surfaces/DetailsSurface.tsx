import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { For, Show, createMemo } from "solid-js";
import { useDynamicAtom } from "../../runtime/solidBridge.ts";
import {
  resolveThreadStatusBadge,
  toneColor,
  truncateText,
  useGlobalShortcuts,
  useT3Ui,
} from "../context.tsx";
import { QuietAction, SurfaceHeader, ToastStack } from "../components/Primitives.tsx";

export function DetailsSurface(props: { readonly focused?: boolean; readonly standalone?: boolean }) {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  if (props.standalone) {
    useGlobalShortcuts({ inEditor: () => false });
  }

  const thread = () => ui.activeThreadShell();
  const project = () => ui.activeProject();
  const envId = () => thread()?.environmentId ?? ui.primaryEnvId();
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
    (ui.activeServerConfig()?.providers ?? []).filter((p) => (p.usageLimits?.windows.length ?? 0) > 0),
  );
  const scripts = createMemo(() => project()?.project.scripts ?? []);

  return (
    <box
      flexDirection="column"
      width={props.standalone ? "100%" : 32}
      height="100%"
      backgroundColor={c().sidebar}
      border={props.standalone ? false : ["left"]}
      borderColor={props.focused ? c().accent : c().sidebarBorder}
    >
      <SurfaceHeader
        title={`${ui.icons().info} Thread Details`}
        active={props.focused || props.standalone}
        right={
          <text fg={c().textMuted} onMouseDown={() => void ui.dispatchCommand("threadPanel.toggle")}>
            {ui.icons().close}
          </text>
        }
      />

      <scrollbox flexGrow={1} width="100%" scrollX={false} horizontalScrollbarOptions={{ visible: false }} verticalScrollbarOptions={{ visible: true }}>
        <box flexDirection="column" padding={1} gap={1}>
          {/* 1. Environment */}
          <box flexDirection="column" border={["bottom"]} borderColor={c().sidebarBorder} paddingBottom={1}>
            <text fg={c().sidebarMutedForeground}>
              <strong>ENVIRONMENT</strong>
            </text>
            <text fg={c().text}>
              {`${ui.icons().server} ${envId() ? ui.environmentLabels().get(envId()!) ?? envId() : "Disconnected"}`}
            </text>
            <Show when={ui.activeServerConfig()?.environment.serverVersion}>
              <text fg={c().textMuted}>
                {`Server v${ui.activeServerConfig()!.environment.serverVersion}`}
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
              <text fg={c().textMuted}>{truncateText(cwd()!, 28)}</text>
            </Show>
            <box flexDirection="row" gap={2} paddingTop={0}>
              <QuietAction
                label="editor"
                color={c().accent}
                onPress={() => {
                  const e = envId();
                  const dir = cwd();
                  if (!e || !dir) return;
                  const editor = ui.activeServerConfig()?.availableEditors[0] ?? "zed";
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
                onPress={() => void ui.dispatchCommand("terminal.toggle")}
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
                      void ui.surfaceManager.openTerminal({
                        cwd: dir,
                        isLocalEnvironment: ui.runtime.discovered?.source === "local-runtime",
                        title: script.name,
                      });
                      ui.appState.pushToast(`Script: ${script.name} (${script.command})`, "info");
                    }}
                  >
                    {`▶ ${truncateText(script.name, 26)}`}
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
              {`${ui.icons().branch} ${thread()?.thread.branch ?? vcsStatus()?.branchChanges?.baseRef ?? "(local)"}`}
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
                      onPress={() => void ui.dispatchCommand("diff.toggle")}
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
            <box flexDirection="column" border={["bottom"]} borderColor={c().sidebarBorder} paddingBottom={1}>
              <text fg={c().sidebarMutedForeground}>
                <strong>SUBAGENTS</strong>
              </text>
              <For each={(subagents()?.subagents ?? []).slice(0, 8)}>
                {(sub) => (
                  <text
                    fg={sub.childThreadId ? c().accent : c().textMuted}
                    onMouseDown={() => {
                      const e = envId();
                      if (!e || !sub.childThreadId) return;
                      void ui.surfaceManager.openSurface("thread", {
                        id: `subagent-${sub.childThreadId}`,
                        params: { environmentId: e, threadId: sub.childThreadId },
                        title: `Subagent (${sub.driver})`,
                      });
                    }}
                  >
                    {`${ui.icons().subagent} ${sub.driver} (${sub.status})`}
                  </text>
                )}
              </For>
            </box>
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
                      onMouseDown={() => void ui.dispatchCommand("usage.open")}
                    >
                      {truncateText(prov.displayName ?? prov.driver, 26)}
                    </text>
                    <For each={(prov.usageLimits?.windows ?? []).slice(0, 2)}>
                      {(win) => {
                        const pct = Math.max(0, Math.min(100, Math.round(win.usedPercent ?? 0)));
                        const filled = Math.round(pct / 10);
                        const bar = `${"█".repeat(filled)}${"░".repeat(10 - filled)}`;
                        return (
                          <text fg={pct >= 90 ? c().error : pct >= 70 ? c().warning : c().textMuted}>
                            {` ${truncateText(win.label ?? "Quota", 8)} ${bar} ${pct}%`}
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
              const badge = createMemo(() => resolveThreadStatusBadge(t().thread, ui.icons()));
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

      <Show when={props.standalone}>
        <ToastStack />
      </Show>
    </box>
  );
}
