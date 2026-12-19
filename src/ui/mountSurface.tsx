import type { CliRenderer } from "@opentui/core";
import { render } from "@opentui/solid";
import { Match, Switch } from "solid-js";
import type { SurfaceManagerContext, SurfaceRecord } from "../daemon/surfaceManager.ts";
import { T3UiProvider } from "./context.tsx";
import { OverlaySurface } from "./surfaces/OverlaySurface.tsx";
import { SidebarSurface } from "./surfaces/SidebarSurface.tsx";
import { SinglePaneShell } from "./surfaces/SinglePaneShell.tsx";
import { ThreadSurface } from "./surfaces/ThreadSurface.tsx";

/**
 * Mounts any registered surface kind onto an isolated OpenTUI `CliRenderer`.
 */
export async function mountSurface(
  renderer: CliRenderer,
  surface: SurfaceRecord,
  context: SurfaceManagerContext,
): Promise<void> {
  await render(
    () => (
      <T3UiProvider managerContext={context} surface={surface}>
        <Switch fallback={<ThreadSurface standalone={true} />}>
          <Match when={surface.kind === "single-shell"}>
            <SinglePaneShell />
          </Match>
          <Match when={surface.kind === "sidebar"}>
            <SidebarSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "thread"}>
            <ThreadSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "overlay"}>
            <OverlaySurface standalone={true} />
          </Match>
        </Switch>
      </T3UiProvider>
    ),
    renderer,
  );
}
