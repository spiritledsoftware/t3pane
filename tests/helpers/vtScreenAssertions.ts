import { parseColor, type StyledText } from "@opentui/core";
import type { VtScreen } from "../../src/ui/terminal/vtScreen.ts";

export const CURSOR_BG_HEX = "#ff00ff";
const CURSOR_BG_RGBA = parseColor(CURSOR_BG_HEX);

export function renderVtWithCursor(vt: VtScreen): StyledText {
  return vt.renderToStyledText({
    defaultFg: "#cdd6f4",
    defaultBg: "#1e1e2e",
    cursorFg: "#1e1e2e",
    cursorBg: CURSOR_BG_HEX,
    showCursor: true,
  });
}

export function styledTextShowsCursor(styled: StyledText): boolean {
  return styled.chunks.some(
    (c) =>
      c.bg !== undefined &&
      c.bg.r === CURSOR_BG_RGBA.r &&
      c.bg.g === CURSOR_BG_RGBA.g &&
      c.bg.b === CURSOR_BG_RGBA.b,
  );
}

export function rendersCursor(vt: VtScreen): boolean {
  return styledTextShowsCursor(renderVtWithCursor(vt));
}
