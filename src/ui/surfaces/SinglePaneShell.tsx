import { useTerminalDimensions } from "@opentui/solid";
import { Match, Show, Switch, createEffect, createMemo, onCleanup } from "solid-js";
import { QuietAction, ToastStack } from "../components/Primitives.tsx";
import { useT3Ui } from "../context.tsx";
import {
  computeSinglePaneLayout,
  computeToastMaxCardWidth,
  computeWhichKeyAnchor,
} from "../paneLayout.ts";
import { PaneWidthProvider } from "../paneWidth.tsx";
import { ConnectionsSurface } from "./ConnectionsSurface.tsx";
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

  const layout = createMemo(() =>
    computeSinglePaneLayout({
      terminalWidth: dims().width,
      sidebarRequested: ui.appState.sidebarVisible(),
      hasRightPanel: rightSurface() !== null,
      rightMaximized: rightMaximized(),
    }),
  );

  const whichKeyAnchor = createMemo(() =>
    computeWhichKeyAnchor({
      containerWidth: dims().width,
      layout: layout(),
      focusedRegion: ui.appState.focusedRegion(),
    }),
  );

  const maxToastWidth = createMemo(() => {
    const l = layout();
    return computeToastMaxCardWidth(dims().width, l.showRight && l.showMain ? l.rightWidth : null);
  });

  // Share actual terminal width with SurfaceManager so F6 focus cycling skips an auto-hidden Sidebar
  createEffect(() => {
    ui.appState.setSinglePaneTerminalWidth(dims().width);
  });
  onCleanup(() => {
    ui.appState.setSinglePaneTerminalWidth(null);
  });

  // Never leave focus stranded on an unmounted region when maximized or when sidebar auto-hides
  createEffect(() => {
    if (rightMaximized() && ui.appState.focusedRegion() !== "right") {
      ui.appState.setRightPanelMaximized(false);
    }
    if (!layout().showSidebar && ui.appState.focusedRegion() === "sidebar") {
      ui.appState.setFocusedRegion(rightSurface() !== null ? "right" : "main");
    }
  });

  return (
    <box flexDirection="row" width="100%" height="100%" backgroundColor={c().canvas}>
      {/* Left Sidebar */}
      <Show when={layout().showSidebar}>
        <box
          width={layout().sidebarWidth}
          flexShrink={0}
          height="100%"
          onMouseDown={() => ui.appState.setFocusedRegion("sidebar")}
        >
          <PaneWidthProvider width={() => layout().sidebarWidth}>
            <SidebarSurface focused={ui.appState.focusedRegion() === "sidebar"} />
          </PaneWidthProvider>
        </box>
      </Show>

      {/* Center Primary View */}
      <Show when={layout().showMain}>
        <box
          width={layout().mainWidth}
          flexGrow={1}
          height="100%"
          flexDirection="row"
          onMouseDown={() => ui.appState.setFocusedRegion("main")}
        >
          <PaneWidthProvider width={() => layout().mainWidth}>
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
          </PaneWidthProvider>
        </box>
      </Show>

      {/* Right Split Panel (Diff / Files / Terminal / Preview) */}
      <Show when={layout().showRight}>
        <box
          width={rightMaximized() ? "100%" : layout().rightWidth}
          flexGrow={rightMaximized() ? 1 : 0}
          flexShrink={0}
          height="100%"
          flexDirection="column"
          border={rightMaximized() ? [] : ["left"]}
          borderColor={c().border}
          onMouseDown={() => ui.appState.setFocusedRegion("right")}
        >
          <Show when={rightMaximized()}>
            <box
              flexDirection="row"
              justifyContent="space-between"
              width="100%"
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
            <PaneWidthProvider width={() => layout().rightInnerWidth}>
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
              </Switch>
            </PaneWidthProvider>
          </box>
        </box>
      </Show>

      <OverlaySurface />
      <ToastStack whichKeyAnchor={whichKeyAnchor()} maxToastWidth={maxToastWidth()} />
    </box>
  );
}
