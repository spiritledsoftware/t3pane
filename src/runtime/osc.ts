/**
 * Pure native terminal OSC protocol builders:
 * - OSC 52: Remote/multiplexer-safe clipboard copy
 * - OSC 8: Clickable hyperlinks (Cmd+click in Rex/Ghostty/WezTerm/iTerm2/Kitty)
 * - OSC 0/2: Dynamic terminal & multiplexer pane titles
 * - OSC 9 / OSC 777: Non-intrusive desktop/terminal notifications
 */

const MAX_OSC52_BYTES = 100 * 1024; // 100 KiB safety cap per terminal specs

function stripControlChars(input: string): string {
  // Remove C0 controls (0x00-0x1F) and DEL (0x7F) to prevent escape injection
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i]!;
    } else if (code === 0x09 || code === 0x0a) {
      out += " ";
    }
  }
  return out.trim();
}

/**
 * Build an OSC 52 clipboard write sequence (`\x1b]52;c;<base64>\x07`).
 */
export function buildOsc52Clipboard(text: string): string {
  const buf = Buffer.from(text, "utf8");
  const clipped = buf.length > MAX_OSC52_BYTES ? buf.subarray(0, MAX_OSC52_BYTES) : buf;
  return `\x1b]52;c;${clipped.toString("base64")}\x07`;
}

/**
 * Build an OSC 8 hyperlink sequence (`\x1b]8;;<url>\x1b\\<label>\x1b]8;;\x1b\\`).
 */
export function buildOsc8Hyperlink(url: string, label: string): string {
  const safeUrl = stripControlChars(url);
  if (!safeUrl) return label;
  return `\x1b]8;;${safeUrl}\x1b\\${label}\x1b]8;;\x1b\\`;
}

/**
 * Build an OSC 2 (and OSC 0) window/pane title sequence.
 */
export function buildOscTitle(title: string): string {
  const safe = stripControlChars(title).slice(0, 120);
  return `\x1b]2;${safe}\x07`;
}

/**
 * Build an OSC 9 (iTerm2/Ghostty/WezTerm/Rex) or OSC 777 (rxvt/Ghostty/VTE) notification sequence.
 */
export function buildOscNotification(
  message: string,
  options?: { readonly title?: string; readonly useOsc777?: boolean },
): string {
  const safeMsg = stripControlChars(message).slice(0, 200);
  const safeTitle = stripControlChars(options?.title ?? "t3pane").slice(0, 64);
  if (options?.useOsc777) {
    return `\x1b]777;notify;${safeTitle};${safeMsg}\x07`;
  }
  const combined = safeTitle ? `${safeTitle}: ${safeMsg}` : safeMsg;
  return `\x1b]9;${combined}\x07`;
}

/**
 * Format dynamic pane title matching thread status (`⠋ Fix auth — t3pane`, `? Approval needed — t3pane`, `✓ Done — t3pane`).
 */
export function formatSurfacePaneTitle(options: {
  readonly running: boolean;
  readonly approvalNeeded: boolean;
  readonly userInputNeeded?: boolean;
  readonly doneUnread?: boolean;
  readonly spinner?: string;
  readonly threadTitle?: string | null;
  readonly fallbackTitle?: string;
}): string {
  const baseTitle = stripControlChars(options.threadTitle || options.fallbackTitle || "t3pane").slice(0, 48);
  if (options.approvalNeeded) {
    return `? Approval needed — ${baseTitle} · t3pane`;
  }
  if (options.userInputNeeded) {
    return `? Input needed — ${baseTitle} · t3pane`;
  }
  if (options.running) {
    return `${options.spinner ?? "⠋"} ${baseTitle} — t3pane`;
  }
  if (options.doneUnread) {
    return `✓ ${baseTitle} — t3pane`;
  }
  return `${baseTitle} — t3pane`;
}
