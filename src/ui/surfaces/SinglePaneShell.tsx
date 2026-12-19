import { useTerminalDimensions } from "@opentui/solid";
import { Match, Show, Switch } from "solid-js";
import { ToastStack } from "../components/Primitives.tsx";
import { useGlobalShortcuts, useT3Ui } from "../context.tsx";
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

  useGlobalShortcuts({
    inEditor: () =>
      ui.appState.overlay().kind !== "none" ||
      ui.appState.threadFindQuery() !== null ||
      (ui.appState.focusedRegion() === "main" &&
        ui.appState.singleMainView() === "thread" &&
        ui.appState.threadMode() === "insert"),
    allowHalfPageScroll: () =>
      ui.appState.overlay().kind === "none" &&
      ui.appState.focusedRegion() === "main" &&
      ui.appState.singleMainView() === "thread" &&
      ui.appState.threadMode() === "normal",
  });

  const mainView = () => ui.appState.singleMainView();
  const rightSurface = () => ui.appState.singleRightSurface();
  const showAutoDetailsRail = () =>
    mainView() === "thread" &&
    rightSurface() === null &&
    ui.appState.preferences().detailsRailOpen &&
    dims().width >= 132;

  const sidebarWidth = () => (dims().width < 90 ? 24 : 30);

  return (
    <box flexDirection="row" width="100%" height="100%" backgroundColor={c().canvas}>
      {/* Left Sidebar */}
      <Show when={ui.appState.sidebarVisible()}>
        <box
          width={sidebarWidth()}
          height="100%"
          onMouseDown={() => ui.appState.setFocusedRegion("sidebar")}
        >
          <SidebarSurface focused={ui.appState.focusedRegion() === "sidebar"} />
        </box>
      </Show>

      {/* Center Primary View */}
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

      {/* Right Split Panel (Diff / Files / Terminal / Preview / Details) */}
      <Show when={rightSurface() !== null}>
        <box
          width={Math.max(42, Math.floor(dims().width * 0.42))}
          height="100%"
          border={rightSurface() === "details" ? false : ["left"]}
          borderColor={c().border}
          onMouseDown={() => ui.appState.setFocusedRegion("right")}
        >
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
