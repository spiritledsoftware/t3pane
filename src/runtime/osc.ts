/**
 * Pure native terminal OSC protocol builders:
 * - OSC 52: Remote/multiplexer-safe clipboard copy
 * - OSC 8: Clickable hyperlinks (Cmd+click in Rex/Ghostty/WezTerm/iTerm2/Kitty)
 * - OSC 0/2: Dynamic terminal & multiplexer pane titles
 * - OSC 9 / OSC 777: Non-intrusive desktop/terminal notifications
 * - OSC 7501: Program Status Protocol (structured state for Rex, herdr, and compatible terminals)
 */

import { createHash } from "node:crypto";

const MAX_OSC52_BYTES = 100 * 1024; // 100 KiB safety cap per terminal specs

export const PROGRAM_STATUS_APP = "t3pane";
export const PROGRAM_STATUS_MAX_SEQUENCE_BYTES = 4096;
export const PROGRAM_STATUS_MAX_TITLE_BYTES = 192;
export const PROGRAM_STATUS_MAX_MSG_BYTES = 2048;
export const PROGRAM_STATUS_MAX_ID_BYTES = 128;
export const PROGRAM_STATUS_MAX_ID_SEGMENT_BYTES = 32;
export const PROGRAM_STATUS_MAX_ID_DEPTH = 8;

const PROGRAM_STATUS_SEGMENT_RE = new RegExp(
  `^[A-Za-z0-9_.+-]{1,${PROGRAM_STATUS_MAX_ID_SEGMENT_BYTES}}$`,
);
const PROGRAM_STATUS_HASH_LEN = 12;
const PROGRAM_STATUS_HASH_PREFIX = "h_";
const PROGRAM_STATUS_MAX_HASH_CLEAN_LEN =
  PROGRAM_STATUS_MAX_ID_SEGMENT_BYTES -
  PROGRAM_STATUS_HASH_PREFIX.length -
  1 -
  PROGRAM_STATUS_HASH_LEN;

export type ProgramStatusState = "idle" | "working" | "done" | "blocked" | "error" | "clear";
export type ProgramStatusBlockedKind = "permission" | "question" | "auth";

export interface OscProgramStatusReport {
  readonly state: ProgramStatusState;
  readonly id?: string | null;
  readonly kind?: ProgramStatusBlockedKind | null;
  readonly progress?: number | null;
  readonly app?: string | null;
  readonly title?: string | null;
  readonly msg?: string | null;
}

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
 * Sanitize free-text values (`msg`, `title`) for OSC 7501:
 * - Converts tabs/CR/LF to single spaces and removes all C0 (U+0000-U+001F),
 *   DEL (U+007F), and C1 (U+0080-U+009F) control characters as required by spec.
 * - Truncates cleanly on UTF-8 code-point boundaries to at most `maxUtf8Bytes`.
 */
export function sanitizeOsc7501Text(input: string, maxUtf8Bytes: number): string {
  if (!input || maxUtf8Bytes <= 0) return "";
  let cleaned = "";
  let pendingSpace = false;
  for (const ch of input) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d) {
      if (cleaned.length > 0) pendingSpace = true;
      continue;
    }
    if (cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) {
      continue;
    }
    if (ch === " ") {
      if (cleaned.length > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      cleaned += " ";
      pendingSpace = false;
    }
    cleaned += ch;
  }

  if (Buffer.byteLength(cleaned, "utf8") <= maxUtf8Bytes) {
    return cleaned;
  }

  let out = "";
  let bytes = 0;
  for (const ch of cleaned) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxUtf8Bytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out.trimEnd();
}

/**
 * Validate an OSC 7501 record `id`:
 * `id := segment ("/" segment)*`, `segment := [A-Za-z0-9_.+-]{1,32}`,
 * max 128 bytes total, max 8 levels deep.
 */
export function isValidProgramStatusId(id: string): boolean {
  if (!id || Buffer.byteLength(id, "utf8") > PROGRAM_STATUS_MAX_ID_BYTES) {
    return false;
  }
  const segments = id.split("/");
  if (segments.length > PROGRAM_STATUS_MAX_ID_DEPTH) {
    return false;
  }
  return segments.every((segment) => PROGRAM_STATUS_SEGMENT_RE.test(segment));
}

/**
 * Encode an arbitrary string into a deterministic, collision-free OSC 7501 `id` segment
 * (`[A-Za-z0-9_.+-]{1,32}`). Short valid segments pass through verbatim unless they start
 * with `h_`, which is reserved for hashed segments.
 */
export function encodeProgramStatusIdSegment(raw: string): string {
  if (PROGRAM_STATUS_SEGMENT_RE.test(raw) && !raw.startsWith(PROGRAM_STATUS_HASH_PREFIX)) {
    return raw;
  }
  const hash = createHash("sha256")
    .update(raw, "utf8")
    .digest("hex")
    .slice(0, PROGRAM_STATUS_HASH_LEN);
  const clean = raw
    .replace(/[^A-Za-z0-9_.+-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, PROGRAM_STATUS_MAX_HASH_CLEAN_LEN);
  return clean
    ? `${PROGRAM_STATUS_HASH_PREFIX}${clean}_${hash}`
    : `${PROGRAM_STATUS_HASH_PREFIX}${hash}`;
}

/**
 * Encode a scoped `(environmentId, threadId)` pair into a valid hierarchical OSC 7501 `id`
 * (`<env>/<thread>`, <= 65 bytes, depth 2).
 */
export function encodeProgramStatusThreadId(environmentId: string, threadId: string): string {
  return `${encodeProgramStatusIdSegment(environmentId)}/${encodeProgramStatusIdSegment(threadId)}`;
}

/**
 * Build an OSC 7501 Program Status Protocol sequence (`\x1b]7501;<pairs>\x1b\\`).
 *
 * Returns `""` if a non-empty `id` fails grammar/limit validation so a malformed `id`
 * can never silently fall back to overwriting the root record.
 */
export function buildOscProgramStatus(report: OscProgramStatusReport): string {
  const id = report.id ?? null;
  if (id !== null && id !== "" && !isValidProgramStatusId(id)) {
    return "";
  }

  if (report.state === "clear") {
    return id ? `\x1b]7501;state=clear:id=${id}\x1b\\` : "\x1b]7501;state=clear\x1b\\";
  }

  const pairs: string[] = [`state=${report.state}`];

  if (
    report.state === "blocked" &&
    (report.kind === "permission" || report.kind === "question" || report.kind === "auth")
  ) {
    pairs.push(`kind=${report.kind}`);
  }

  if (
    (report.state === "working" || report.state === "blocked") &&
    typeof report.progress === "number" &&
    Number.isFinite(report.progress)
  ) {
    const pct = Math.max(0, Math.min(100, Math.round(report.progress)));
    pairs.push(`progress=${pct}`);
  }

  if (id) {
    pairs.push(`id=${id}`);
  }

  if (report.app && PROGRAM_STATUS_SEGMENT_RE.test(report.app)) {
    pairs.push(`app=${report.app}`);
  }

  if (report.title) {
    const safeTitle = sanitizeOsc7501Text(report.title, PROGRAM_STATUS_MAX_TITLE_BYTES);
    if (safeTitle) {
      pairs.push(`title=${Buffer.from(safeTitle, "utf8").toString("base64")}`);
    }
  }

  if (report.msg) {
    const safeMsg = sanitizeOsc7501Text(report.msg, PROGRAM_STATUS_MAX_MSG_BYTES);
    if (safeMsg) {
      pairs.push(`msg=${Buffer.from(safeMsg, "utf8").toString("base64")}`);
    }
  }

  return `\x1b]7501;${pairs.join(":")}\x1b\\`;
}

/**
 * Build an OSC 7501 clear sequence removing either a specific record (and its descendants)
 * or every record on the terminal when `id` is omitted.
 */
export function buildOscProgramStatusClear(id?: string | null): string {
  return buildOscProgramStatus({ state: "clear", id });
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
