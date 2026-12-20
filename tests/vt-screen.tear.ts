import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { parseColor } from "@opentui/core";
import { VtScreen } from "../src/ui/terminal/vtScreen.ts";

const CURSOR_BG_HEX = "#ff00ff";
const CURSOR_BG_RGBA = parseColor(CURSOR_BG_HEX);

type VtAct =
  | { op: "write-lines"; count: number }
  | { op: "clear-scrollback" }
  | { op: "enter-alt-screen" }
  | { op: "exit-alt-screen" }
  | { op: "scroll"; delta: number }
  | { op: "scroll-bottom" }
  | { op: "resize"; cols: number; rows: number }
  | { op: "reset" };

interface VtSnap {
  readonly cols: number;
  readonly rows: number;
  readonly isScrolledUp: boolean;
  readonly plainLineCount: number;
  readonly renderedLineCount: number;
  readonly cursorVisible: boolean;
  readonly inAltScreen: boolean;
  readonly activeBaseY: number;
  readonly viewportOffsetFromBottom: number;
}

type VtReply =
  | {
      readonly beforeOffset: number;
      readonly afterOffset: number;
      readonly afterBaseY: number;
    }
  | null;

interface VtApp {
  readonly screen: VtScreen;
  inAltScreen: boolean;
}

function getScreenInternals(screen: VtScreen): {
  term: { buffer: { active: { baseY: number } } };
  viewportOffsetFromBottom: number;
} {
  return screen as unknown as {
    term: { buffer: { active: { baseY: number } } };
    viewportOffsetFromBottom: number;
  };
}

const vtHost = host<VtApp, VtAct, VtReply, VtSnap>({
  open() {
    return {
      screen: new VtScreen(30, 5, 50),
      inAltScreen: false,
    };
  },
  async act(app, a) {
    switch (a.op) {
      case "write-lines": {
        const text = Array.from({ length: a.count }, (_, i) => `row-${i}\r\n`).join("");
        await app.screen.writeAsync(text);
        break;
      }
      case "clear-scrollback":
        await app.screen.writeAsync("\x1b[2J\x1b[3J\x1b[H");
        break;
      case "enter-alt-screen":
        app.inAltScreen = true;
        await app.screen.writeAsync("\x1b[?1049h\x1b[Halt-screen");
        break;
      case "exit-alt-screen":
        app.inAltScreen = false;
        await app.screen.writeAsync("\x1b[?1049l");
        break;
      case "scroll":
        app.screen.scrollLines(a.delta);
        break;
      case "scroll-bottom":
        app.screen.scrollToBottom();
        break;
      case "resize": {
        const internals = getScreenInternals(app.screen);
        const beforeOffset = internals.viewportOffsetFromBottom;
        app.screen.resize(a.cols, a.rows);
        return {
          beforeOffset,
          afterOffset: internals.viewportOffsetFromBottom,
          afterBaseY: internals.term.buffer.active.baseY,
        };
      }
      case "reset":
        app.inAltScreen = false;
        app.screen.reset();
        break;
    }
    return null;
  },
  observe(app) {
    // Capture internal offset before getter/render calls so eager clamping in write/resize is verified.
    const screenInternals = getScreenInternals(app.screen);
    const activeBaseY = screenInternals.term.buffer.active.baseY;
    const viewportOffsetFromBottom = screenInternals.viewportOffsetFromBottom;

    const plain = app.screen.getPlainLines();
    const styled = app.screen.renderToStyledText({
      defaultFg: "#cdd6f4",
      defaultBg: "#1e1e2e",
      cursorFg: "#1e1e2e",
      cursorBg: CURSOR_BG_HEX,
      showCursor: true,
    });
    const renderedLineCount = styled.chunks.filter((c) => c.text === "\n").length + 1;
    const cursorVisible = styled.chunks.some(
      (c) =>
        c.bg !== undefined &&
        c.bg.r === CURSOR_BG_RGBA.r &&
        c.bg.g === CURSOR_BG_RGBA.g &&
        c.bg.b === CURSOR_BG_RGBA.b,
    );
    return {
      cols: app.screen.cols,
      rows: app.screen.rows,
      isScrolledUp: app.screen.isScrolledUp,
      plainLineCount: plain.length,
      renderedLineCount,
      cursorVisible,
      inAltScreen: app.inAltScreen,
      activeBaseY,
      viewportOffsetFromBottom,
    };
  },
  close(app) {
    app.screen.dispose();
  },
});

export default test<VtAct, undefined, { vt: typeof vtHost }>({
  id: "vt-screen-viewport",
  maxSteps: 12,
  hosts: { vt: vtHost },
  choices(): Choice<VtAct>[] {
    return [
      choice<VtAct>({ op: "write-lines", count: 6 }, 2),
      choice<VtAct>({ op: "clear-scrollback" }),
      choice<VtAct>({ op: "enter-alt-screen" }),
      choice<VtAct>({ op: "exit-alt-screen" }),
      choice<VtAct>({ op: "scroll", delta: -3 }, 2),
      choice<VtAct>({ op: "scroll", delta: 2 }),
      choice<VtAct>({ op: "scroll-bottom" }),
      choice<VtAct>({ op: "resize", cols: 20, rows: 4 }),
      choice<VtAct>({ op: "resize", cols: 30, rows: 8 }),
      choice<VtAct>({ op: "resize", cols: 40, rows: 12 }),
      choice<VtAct>({ op: "reset" }),
    ];
  },
  act(w, a) {
    w.hosts.vt.send(a);
  },
  reply(_w, sent, rawReply) {
    if (sent.action.op === "resize" && rawReply !== null && typeof rawReply === "object") {
      const r = rawReply as Exclude<VtReply, null>;
      expect(r.afterOffset, "resize-clamps-offset-to-baseY").toEqual(
        Math.min(r.beforeOffset, r.afterBaseY),
      );
    }
  },
  check(w) {
    const s = w.snapshots.vt;
    expect(s.plainLineCount, "plain-lines-match-rows").toEqual(s.rows);
    expect(s.renderedLineCount, "rendered-lines-match-rows").toEqual(s.rows);

    assert(
      s.viewportOffsetFromBottom >= 0 && s.viewportOffsetFromBottom <= s.activeBaseY,
      "viewport-offset-within-scrollback",
      `viewportOffsetFromBottom (${s.viewportOffsetFromBottom}) out of [0, ${s.activeBaseY}]`,
    );
    expect(s.isScrolledUp, "is-scrolled-up-matches-offset").toEqual(
      s.viewportOffsetFromBottom > 0,
    );
    expect(s.cursorVisible, "cursor-visible-iff-not-scrolled-up").toEqual(!s.isScrolledUp);

    if (s.activeBaseY === 0) {
      assert(
        !s.isScrolledUp,
        "not-scrolled-up-without-scrollback",
        `isScrolledUp is true when activeBaseY=0 (inAltScreen=${s.inAltScreen})`,
      );
      assert(
        s.cursorVisible,
        "cursor-visible-without-scrollback",
        `cursor disappeared when activeBaseY=0 (inAltScreen=${s.inAltScreen}, isScrolledUp=${s.isScrolledUp})`,
      );
    }
  },
});
