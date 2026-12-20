import {
  StyledText,
  createTextAttributes,
  parseColor,
  type ColorInput,
  type KeyEvent,
  type RGBA,
  type TextChunk,
} from "@opentui/core";
import { Terminal } from "@xterm/headless";

const ANSI_16_DARK: ReadonlyArray<string> = [
  "#1e1e2e", // 0 black
  "#f38ba8", // 1 red
  "#a6e3a1", // 2 green
  "#f9e2af", // 3 yellow
  "#89b4fa", // 4 blue
  "#cba6f7", // 5 magenta
  "#94e2d5", // 6 cyan
  "#cdd6f4", // 7 white
  "#585b70", // 8 bright black
  "#f38ba8", // 9 bright red
  "#a6e3a1", // 10 bright green
  "#f9e2af", // 11 bright yellow
  "#89b4fa", // 12 bright blue
  "#f5c2e7", // 13 bright magenta
  "#94e2d5", // 14 bright cyan
  "#ffffff", // 15 bright white
];

const ANSI_16_LIGHT: ReadonlyArray<string> = [
  "#4c4f69",
  "#d20f39",
  "#40a02b",
  "#df8e1d",
  "#1e66f5",
  "#8839ef",
  "#179299",
  "#dce0e8",
  "#6c6f85",
  "#e64553",
  "#40a02b",
  "#fe640b",
  "#1e66f5",
  "#ea76cb",
  "#04a5e5",
  "#eff1f5",
];

const colorCache = new Map<string, RGBA>();

function getRgba(color: ColorInput): RGBA {
  if (typeof color !== "string") return color;
  let cached = colorCache.get(color);
  if (!cached) {
    cached = parseColor(color);
    colorCache.set(color, cached);
  }
  return cached;
}

export function xtermPaletteToHex(index: number, light = false): string {
  if (index < 16) {
    const table = light ? ANSI_16_LIGHT : ANSI_16_DARK;
    return table[index] ?? "#cdd6f4";
  }
  if (index >= 16 && index <= 231) {
    const n = index - 16;
    const r = Math.floor(n / 36);
    const g = Math.floor((n % 36) / 6);
    const b = n % 6;
    const toByte = (v: number) => (v === 0 ? 0 : 55 + v * 40);
    return `#${toByte(r).toString(16).padStart(2, "0")}${toByte(g).toString(16).padStart(2, "0")}${toByte(b).toString(16).padStart(2, "0")}`;
  }
  if (index >= 232 && index <= 255) {
    const level = 8 + (index - 232) * 10;
    const h = level.toString(16).padStart(2, "0");
    return `#${h}${h}${h}`;
  }
  return "#cdd6f4";
}

export function rgbIntToHex(rgb: number): string {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

export interface VtRenderPalette {
  readonly defaultFg: ColorInput;
  readonly defaultBg: ColorInput;
  readonly cursorFg: ColorInput;
  readonly cursorBg: ColorInput;
  readonly light?: boolean;
  readonly showCursor?: boolean;
}

/**
 * Headless VT100/xterm-256color/truecolor terminal emulator backed by `@xterm/headless`,
 * converting the live screen + scrollback buffer directly into an OpenTUI `StyledText`.
 */
export class VtScreen {
  private readonly term: Terminal;
  private viewportOffsetFromBottom = 0;
  private disposed = false;

  constructor(cols = 80, rows = 24, scrollback = 1000) {
    this.term = new Terminal({
      cols: Math.max(20, cols),
      rows: Math.max(4, rows),
      scrollback,
      allowProposedApi: true,
      convertEol: false,
    });
  }

  get cols(): number {
    return this.term.cols;
  }

  get rows(): number {
    return this.term.rows;
  }

  get applicationCursorKeys(): boolean {
    return this.term.modes.applicationCursorKeysMode;
  }

  private clampViewportOffset(): number {
    const maxOffset = Math.max(0, this.term.buffer.active.baseY);
    if (this.viewportOffsetFromBottom > maxOffset) {
      this.viewportOffsetFromBottom = maxOffset;
    } else if (this.viewportOffsetFromBottom < 0) {
      this.viewportOffsetFromBottom = 0;
    }
    return this.viewportOffsetFromBottom;
  }

  get isScrolledUp(): boolean {
    return this.clampViewportOffset() > 0;
  }

  write(data: string, onDone?: () => void): void {
    if (!data || this.disposed) {
      onDone?.();
      return;
    }
    this.term.write(data, () => {
      if (!this.disposed) {
        this.clampViewportOffset();
      }
      onDone?.();
    });
  }

  writeAsync(data: string): Promise<void> {
    return new Promise((resolve) => {
      this.write(data, resolve);
    });
  }

  resize(cols: number, rows: number): void {
    const safeCols = Math.max(20, Math.floor(cols));
    const safeRows = Math.max(4, Math.floor(rows));
    if (safeCols === this.term.cols && safeRows === this.term.rows) return;
    this.term.resize(safeCols, safeRows);
    this.clampViewportOffset();
  }

  reset(): void {
    this.term.reset();
    this.viewportOffsetFromBottom = 0;
  }

  scrollLines(delta: number): void {
    const next = this.clampViewportOffset() - delta;
    this.viewportOffsetFromBottom = next;
    this.clampViewportOffset();
  }

  scrollToBottom(): void {
    this.viewportOffsetFromBottom = 0;
  }

  getPlainLines(): string[] {
    const buf = this.term.buffer.active;
    const offset = this.clampViewportOffset();
    const startRow = Math.max(0, buf.baseY - offset);
    const out: string[] = [];
    for (let r = 0; r < this.term.rows; r++) {
      const line = buf.getLine(startRow + r);
      out.push(line ? line.translateToString(true) : "");
    }
    return out;
  }

  renderToStyledText(palette: VtRenderPalette): StyledText {
    const buf = this.term.buffer.active;
    const offset = this.clampViewportOffset();
    const startRow = Math.max(0, buf.baseY - offset);
    const showCursor = palette.showCursor !== false && offset === 0;
    const cursorAbsRow = buf.baseY + buf.cursorY;
    const cursorCol = buf.cursorX;

    const defaultFgRgba = getRgba(palette.defaultFg);
    const defaultBgRgba = getRgba(palette.defaultBg);
    const cursorFgRgba = getRgba(palette.cursorFg);
    const cursorBgRgba = getRgba(palette.cursorBg);

    const chunks: TextChunk[] = [];
    const reusableCell = buf.getNullCell();

    for (let r = 0; r < this.term.rows; r++) {
      const absRow = startRow + r;
      const line = buf.getLine(absRow);

      let runText = "";
      let runKey = "";
      let runFg: RGBA | undefined;
      let runBg: RGBA | undefined;
      let runAttrs = 0;

      const flushRun = () => {
        if (runText.length === 0) return;
        chunks.push({
          __isChunk: true,
          text: runText,
          fg: runFg,
          bg: runBg,
          attributes: runAttrs,
        });
        runText = "";
      };

      if (line) {
        // Find last non-blank / styled column so trailing empty default spaces don't bloat chunks
        let maxCol = this.term.cols;
        if (!(showCursor && absRow === cursorAbsRow)) {
          while (maxCol > 0) {
            const cell = line.getCell(maxCol - 1, reusableCell);
            if (
              cell &&
              (cell.getChars() !== "" && cell.getChars() !== " " ||
                !cell.isBgDefault() ||
                cell.isInverse() !== 0 ||
                cell.isUnderline() !== 0)
            ) {
              break;
            }
            maxCol--;
          }
        }

        for (let col = 0; col < maxCol; col++) {
          const cell = line.getCell(col, reusableCell);
          if (!cell) continue;
          const width = cell.getWidth();
          if (width === 0) continue; // second half of a wide glyph

          const ch = cell.getChars() || " ";
          const isCursorCell = showCursor && absRow === cursorAbsRow && col === cursorCol;

          let fgHex: string | null = null;
          let bgHex: string | null = null;

          if (cell.isFgRGB()) fgHex = rgbIntToHex(cell.getFgColor());
          else if (cell.isFgPalette()) fgHex = xtermPaletteToHex(cell.getFgColor(), palette.light);

          if (cell.isBgRGB()) bgHex = rgbIntToHex(cell.getBgColor());
          else if (cell.isBgPalette()) bgHex = xtermPaletteToHex(cell.getBgColor(), palette.light);

          let fgRgba = fgHex ? getRgba(fgHex) : defaultFgRgba;
          let bgRgba = bgHex ? getRgba(bgHex) : undefined;

          if (cell.isInverse()) {
            const origFg = fgRgba;
            fgRgba = bgHex ? getRgba(bgHex) : defaultBgRgba;
            bgRgba = origFg;
          }

          if (isCursorCell) {
            fgRgba = cursorFgRgba;
            bgRgba = cursorBgRgba;
          }

          const attrs = createTextAttributes({
            bold: cell.isBold() !== 0,
            italic: cell.isItalic() !== 0,
            underline: cell.isUnderline() !== 0,
            dim: cell.isDim() !== 0,
            strikethrough: cell.isStrikethrough() !== 0,
          });

          const key = `${isCursorCell ? "C" : ""}|${fgHex ?? "D"}|${bgHex ?? "D"}|${cell.isInverse()}|${attrs}`;
          if (key === runKey) {
            runText += ch;
          } else {
            flushRun();
            runKey = key;
            runFg = fgRgba;
            runBg = bgRgba;
            runAttrs = attrs;
            runText = ch;
          }
        }
      }

      flushRun();
      if (r < this.term.rows - 1) {
        chunks.push({ __isChunk: true, text: "\n" });
      }
    }

    return new StyledText(chunks);
  }

  dispose(): void {
    this.disposed = true;
    this.term.dispose();
  }
}

/**
 * Encodes an OpenTUI `KeyEvent` into standard VT100/xterm bytes for direct PTY input.
 */
export function keyEventToPtySequence(
  key: KeyEvent,
  applicationCursorKeys = false,
): string | null {
  const name = key.name.toLowerCase();

  // Control chords: Ctrl+A..Ctrl+Z -> 0x01..0x1A
  if (key.ctrl && !key.option && !key.meta && name.length === 1 && name >= "a" && name <= "z") {
    return String.fromCharCode(name.charCodeAt(0) - 96);
  }
  if (key.ctrl && name === "space") return "\x00";
  if (key.ctrl && name === "[") return "\x1b";
  if (key.ctrl && name === "\\") return "\x1c";

  const cursorPrefix = applicationCursorKeys ? "\x1bO" : "\x1b[";

  switch (name) {
    case "return":
    case "enter":
      return "\r";
    case "backspace":
      return "\x7f";
    case "tab":
      return key.shift ? "\x1b[Z" : "\t";
    case "escape":
      return "\x1b";
    case "space":
      return " ";
    case "up":
      return `${cursorPrefix}A`;
    case "down":
      return `${cursorPrefix}B`;
    case "right":
      return `${cursorPrefix}C`;
    case "left":
      return `${cursorPrefix}D`;
    case "home":
      return `${cursorPrefix}H`;
    case "end":
      return `${cursorPrefix}F`;
    case "insert":
      return "\x1b[2~";
    case "delete":
      return "\x1b[3~";
    case "pageup":
      return "\x1b[5~";
    case "pagedown":
      return "\x1b[6~";
    default:
      break;
  }

  // Printable character (preserve exact sequence / shift case; Alt+char prefixes ESC)
  if (key.sequence && key.sequence.length > 0 && !key.ctrl) {
    if (key.option || key.meta) {
      return `\x1b${key.sequence}`;
    }
    return key.sequence;
  }
  if (name.length === 1 && !key.ctrl) {
    const ch = key.shift ? name.toUpperCase() : name;
    return key.option || key.meta ? `\x1b${ch}` : ch;
  }

  return null;
}
