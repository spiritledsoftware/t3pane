import { Show } from "solid-js";
import { ToastStack } from "../components/Primitives.tsx";
import { useGlobalShortcuts, useT3Ui } from "../context.tsx";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { SidebarSurface } from "./SidebarSurface.tsx";
import { ThreadSurface } from "./ThreadSurface.tsx";

export function SinglePaneShell() {
  const ui = useT3Ui();
  const c = () => ui.theme().colors;

  useGlobalShortcuts({
    inEditor: () =>
      ui.appState.focusedRegion() === "main" &&
      ui.appState.singleMainView() === "thread" &&
      ui.appState.overlay().kind === "none",
  });

  return (
    <box
      flexDirection="row"
      width="100%"
      height="100%"
      backgroundColor={c().canvas}
    >
      <Show when={ui.appState.sidebarVisible()}>
        <box
          width={32}
          height="100%"
          onMouseDown={() => ui.appState.setFocusedRegion("sidebar")}
        >
          <SidebarSurface focused={ui.appState.focusedRegion() === "sidebar"} />
        </box>
      </Show>

      <box
        flexGrow={1}
        height="100%"
        flexDirection="row"
        onMouseDown={() => ui.appState.setFocusedRegion("main")}
      >
        <ThreadSurface focused={ui.appState.focusedRegion() === "main"} />
      </box>

      <OverlaySurface />
      <ToastStack />
    </box>
  );
}
