import { useTerminalDimensions } from "@opentui/solid";
import { Match, Show, Switch, createEffect } from "solid-js";
import { QuietAction, ToastStack } from "../components/Primitives.tsx";
import { useT3Ui } from "../context.tsx";
import { ConnectionsSurface } from "./ConnectionsSurface.tsx";
import { DetailsSurface } from "./DetailsSurface.tsx";
import { DiffSurface } from "./DiffSurface.tsx";
import { FilesSurface } from "./FilesSurface.tsx";
import { IssuesSurface } from "./IssuesSurface.tsx";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { PreviewSurface } from "./PreviewSurface.tsx";
import { PullRequestsSurface } from "./PullRequestsSurface.tsx";
import { ScheduledTasksSurface } from "./ScheduledTasksSurface.tsx";
import { SettingsSurface } from "./SettingsSurface.tsx";
import { SidebarSurface } from "./SidebarSurface.tsx";
import { TerminalSurface } from "./TerminalSurface.tsx";
import { ThreadSurface } from "./ThreadSurface.tsx";
import { UsageSurface } from "./UsageSurface.tsx";
import { WorkflowsSurface } from "./WorkflowsSurface.tsx";

export function SinglePaneShell() {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;
  const dims = useTerminalDimensions();

  const mainView = () => ui.appState.singleMainView();
  const rightSurface = () => ui.appState.singleRightSurface();
  const rightMaximized = () => rightSurface() !== null && ui.appState.rightPanelMaximized();

  // Never leave focus stranded on an unmounted region when maximized
  createEffect(() => {
    if (rightMaximized() && ui.appState.focusedRegion() !== "right") {
      ui.appState.setRightPanelMaximized(false);
    }
  });
  const showAutoDetailsRail = () =>
    !rightMaximized() &&
    mainView() === "thread" &&
    rightSurface() === null &&
    ui.appState.preferences().detailsRailOpen &&
    dims().width >= 132;

  const sidebarWidth = () => (dims().width < 90 ? 24 : 30);

  return (
    <box flexDirection="row" width="100%" height="100%" backgroundColor={c().canvas}>
      {/* Left Sidebar */}
      <Show when={ui.appState.sidebarVisible() && !rightMaximized()}>
        <box
          width={sidebarWidth()}
          height="100%"
          onMouseDown={() => ui.appState.setFocusedRegion("sidebar")}
        >
          <SidebarSurface focused={ui.appState.focusedRegion() === "sidebar"} />
        </box>
      </Show>

      {/* Center Primary View */}
      <Show when={!rightMaximized()}>
        <box
          flexGrow={1}
          height="100%"
          flexDirection="row"
          onMouseDown={() => ui.appState.setFocusedRegion("main")}
        >
          <Switch fallback={<ThreadSurface focused={ui.appState.focusedRegion() === "main"} />}>
            <Match when={mainView() === "thread"}>
              <ThreadSurface focused={ui.appState.focusedRegion() === "main"} />
            </Match>
            <Match when={mainView() === "pull-requests"}>
              <PullRequestsSurface focused={ui.appState.focusedRegion() === "main"} />
            </Match>
            <Match when={mainView() === "issues"}>
              <IssuesSurface focused={ui.appState.focusedRegion() === "main"} />
            </Match>
            <Match when={mainView() === "workflows"}>
              <WorkflowsSurface focused={ui.appState.focusedRegion() === "main"} />
            </Match>
            <Match when={mainView() === "usage"}>
              <UsageSurface focused={ui.appState.focusedRegion() === "main"} />
            </Match>
            <Match when={mainView() === "settings"}>
              <SettingsSurface focused={ui.appState.focusedRegion() === "main"} />
            </Match>
            <Match when={mainView() === "connections"}>
              <ConnectionsSurface focused={ui.appState.focusedRegion() === "main"} />
            </Match>
            <Match when={mainView() === "scheduled-tasks"}>
              <ScheduledTasksSurface focused={ui.appState.focusedRegion() === "main"} />
            </Match>
          </Switch>
        </box>
      </Show>

      {/* Right Split Panel (Diff / Files / Terminal / Preview / Details) */}
      <Show when={rightSurface() !== null}>
        <box
          width={rightMaximized() ? "100%" : Math.max(42, Math.floor(dims().width * 0.42))}
          flexGrow={rightMaximized() ? 1 : 0}
          height="100%"
          flexDirection="column"
          border={rightMaximized() || rightSurface() === "details" ? [] : ["left"]}
          borderColor={c().border}
          onMouseDown={() => ui.appState.setFocusedRegion("right")}
        >
          <Show when={rightMaximized()}>
            <box
              flexDirection="row"
              justifyContent="space-between"
              width="100%"
              height={1}
              flexShrink={0}
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={c().toolbar}
              border={["bottom"]}
              borderColor={c().accent}
            >
              <text fg={c().accent}>
                <strong>{`Maximized · ${rightSurface()}`}</strong>
              </text>
              <QuietAction
                keyHint="Alt+Shift+E"
                label="Restore"
                color={c().accent}
                onPress={() => void ui.dispatchCommand("rightPanel.toggleMaximized")}
              />
            </box>
          </Show>
          <box flexGrow={1} width="100%" flexDirection="column">
            <Switch>
              <Match when={rightSurface() === "diff"}>
                <DiffSurface focused={ui.appState.focusedRegion() === "right"} />
              </Match>
              <Match when={rightSurface() === "files"}>
                <FilesSurface focused={ui.appState.focusedRegion() === "right"} />
              </Match>
              <Match when={rightSurface() === "terminal"}>
                <TerminalSurface focused={ui.appState.focusedRegion() === "right"} />
              </Match>
              <Match when={rightSurface() === "preview"}>
                <PreviewSurface focused={ui.appState.focusedRegion() === "right"} />
              </Match>
              <Match when={rightSurface() === "details"}>
                <DetailsSurface focused={ui.appState.focusedRegion() === "right"} />
              </Match>
            </Switch>
          </box>
        </box>
      </Show>

      {/* Stock T3 Code Wide-Viewport Auto Details Rail */}
      <Show when={showAutoDetailsRail()}>
        <box
          width={32}
          height="100%"
          onMouseDown={() => ui.appState.setFocusedRegion("details")}
        >
          <DetailsSurface focused={ui.appState.focusedRegion() === "details"} />
        </box>
      </Show>

      <OverlaySurface />
      <ToastStack />
    </box>
  );
}
