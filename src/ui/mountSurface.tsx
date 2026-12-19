import type { CliRenderer } from "@opentui/core";
import { render } from "@opentui/solid";
import { Match, Switch } from "solid-js";
import type { SurfaceManagerContext, SurfaceRecord } from "../daemon/surfaceManager.ts";
import { T3UiProvider } from "./context.tsx";
import { ConnectionsSurface } from "./surfaces/ConnectionsSurface.tsx";
import { DetailsSurface } from "./surfaces/DetailsSurface.tsx";
import { DiffSurface } from "./surfaces/DiffSurface.tsx";
import { FilesSurface } from "./surfaces/FilesSurface.tsx";
import { IssuesSurface } from "./surfaces/IssuesSurface.tsx";
import { OverlaySurface } from "./surfaces/OverlaySurface.tsx";
import { PreviewSurface } from "./surfaces/PreviewSurface.tsx";
import { PullRequestsSurface } from "./surfaces/PullRequestsSurface.tsx";
import { ScheduledTasksSurface } from "./surfaces/ScheduledTasksSurface.tsx";
import { SettingsSurface } from "./surfaces/SettingsSurface.tsx";
import { SidebarSurface } from "./surfaces/SidebarSurface.tsx";
import { SinglePaneShell } from "./surfaces/SinglePaneShell.tsx";
import { TerminalSurface } from "./surfaces/TerminalSurface.tsx";
import { ThreadSurface } from "./surfaces/ThreadSurface.tsx";
import { UsageSurface } from "./surfaces/UsageSurface.tsx";
import { WorkflowsSurface } from "./surfaces/WorkflowsSurface.tsx";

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
          <Match when={surface.kind === "details"}>
            <DetailsSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "diff"}>
            <DiffSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "files"}>
            <FilesSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "pull-requests"}>
            <PullRequestsSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "issues"}>
            <IssuesSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "terminal"}>
            <TerminalSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "preview"}>
            <PreviewSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "workflows"}>
            <WorkflowsSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "usage"}>
            <UsageSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "settings"}>
            <SettingsSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "connections"}>
            <ConnectionsSurface standalone={true} />
          </Match>
          <Match when={surface.kind === "scheduled-tasks"}>
            <ScheduledTasksSurface standalone={true} />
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
