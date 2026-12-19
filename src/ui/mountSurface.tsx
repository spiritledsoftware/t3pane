import type { CliRenderer } from "@opentui/core";
import { render } from "@opentui/solid";
import type { SurfaceManagerContext, SurfaceRecord } from "../daemon/surfaceManager.ts";
import { resolveTuiTheme } from "./theme/palette.ts";

/**
 * Mounts the requested surface kind onto an isolated OpenTUI `CliRenderer`.
 * Replaced incrementally in Phase 3 & Phase 4 with full stock-parity surfaces.
 */
export async function mountSurface(
  renderer: CliRenderer,
  surface: SurfaceRecord,
  context: SurfaceManagerContext,
): Promise<void> {
  await render(() => {
    const prefs = context.appState.preferences;
    const theme = () => resolveTuiTheme(prefs().themeId, prefs().appearance);

    return (
      <box
        flexDirection="column"
        width="100%"
        height="100%"
        backgroundColor={theme().colors.canvas}
      >
        <text fg={theme().colors.text}>
          {`t3tui · ${surface.kind} (${surface.id}) · mux=${context.mux.name}`}
        </text>
      </box>
    );
  }, renderer);
}
