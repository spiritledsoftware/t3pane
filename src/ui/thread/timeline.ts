import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import {
  normalizeSubagentStatus,
  reconcileProjectedSubagentWithShell,
  subagentThreadTarget,
  type SubagentShellTimingSource,
  type SubagentThreadTarget,
} from "@t3tools/client-runtime/state/thread-subagents";
import {
  canForkFromRun,
  canForkProjectedAssistantItem,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  turnItemIsWithdrawnReply,
  turnItemIsWorkspacePreparation,
} from "@t3tools/client-runtime/state/turn-item-presentation";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type OrchestrationV2TurnItemStatus,
} from "@t3tools/contracts";
import type { TuiIcons } from "../theme/icons.ts";
import { truncateText } from "../context.tsx";

export type ProjectedVisibleItem = OrchestrationV2ThreadProjection["visibleTurnItems"][number];

/**
 * Filter out internal projection items before grouping or rendering, matching
 * T3 Code's `deriveTimelineEntriesFromVisibleTurnItems` in `session-logic.ts`
 * (while preserving `checkpoint` items which `t3pane` renders inline).
 */
export function filterVisibleTimelineItems(
  items: ReadonlyArray<ProjectedVisibleItem>,
): ProjectedVisibleItem[] {
  // An answer that started a later run stays a normal message at that run's position.
  const foldedAnswerRunIdByMessageId = new Map<string, OrchestrationV2TurnItem["runId"]>(
    items.flatMap(({ item }) =>
      item.type === "user_input_request" && item.questionAnswer
        ? [[`async-answer:${item.questionAnswer.requestId}`, item.runId] as const]
        : [],
    ),
  );

  const out: ProjectedVisibleItem[] = [];
  for (const entry of items) {
    const { item } = entry;
    if (turnItemIsWorkspacePreparation(item) && !item.deferredWork) continue;
    if (turnItemIsWithdrawnReply(item)) continue;
    if (
      item.type === "user_message" &&
      item.inputIntent === "queued_turn" &&
      item.status === "pending"
    ) {
      continue;
    }
    if (
      item.type === "user_message" &&
      typeof item.messageId === "string" &&
      foldedAnswerRunIdByMessageId.has(item.messageId) &&
      foldedAnswerRunIdByMessageId.get(item.messageId) === item.runId
    ) {
      continue;
    }
    out.push(entry);
  }
  return out;
}

export type TimelineBlock =
  | { readonly kind: "item"; readonly key: string; readonly entry: ProjectedVisibleItem }
  | {
      readonly kind: "work-group";
      readonly key: string;
      readonly items: ReadonlyArray<ProjectedVisibleItem>;
    };

export const WORK_ITEM_TYPES = new Set<OrchestrationV2TurnItem["type"]>([
  "reasoning",
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "todo_list",
]);

export function groupTimelineItems(items: ReadonlyArray<ProjectedVisibleItem>): TimelineBlock[] {
  const visible = filterVisibleTimelineItems(items);
  const blocks: TimelineBlock[] = [];
  let workBuf: ProjectedVisibleItem[] = [];

  const flushWork = () => {
    if (workBuf.length === 0) return;
    blocks.push({
      kind: "work-group",
      key: `wg:${workBuf[0]!.item.id}`,
      items: workBuf,
    });
    workBuf = [];
  };

  for (const entry of visible) {
    if (WORK_ITEM_TYPES.has(entry.item.type)) {
      workBuf.push(entry);
    } else {
      flushWork();
      blocks.push({ kind: "item", key: entry.item.id, entry });
    }
  }
  flushWork();
  return blocks;
}

export function isWorkGroupActive(items: ReadonlyArray<ProjectedVisibleItem>): boolean {
  return items.some((entry) => isOrchestrationV2WorkActive(entry.item.status));
}

export function summarizeWorkGroupStatus(
  items: ReadonlyArray<ProjectedVisibleItem>,
  icons: TuiIcons,
): { readonly icon: string; readonly tone: "info" | "error" | "muted" } {
  if (isWorkGroupActive(items)) {
    return { icon: icons.running, tone: "info" };
  }
  if (items.some((entry) => entry.item.status === "failed")) {
    return { icon: icons.error, tone: "error" };
  }
  if (
    items.some((entry) => entry.item.status === "cancelled" || entry.item.status === "interrupted")
  ) {
    return { icon: icons.stop, tone: "muted" };
  }
  return { icon: icons.done, tone: "muted" };
}

export interface WorkItemSummary {
  readonly icon: string;
  readonly title: string;
  readonly detail?: string;
  readonly filePath?: string;
  readonly isRunning: boolean;
  readonly isFailed: boolean;
  readonly isCancelled: boolean;
}

export function summarizeWorkItem(
  item: OrchestrationV2TurnItem,
  icons: TuiIcons,
  spinnerFrame?: string,
): WorkItemSummary {
  const isRunning = isOrchestrationV2WorkActive(item.status);
  const isFailed = item.status === "failed";
  const isCancelled = item.status === "cancelled" || item.status === "interrupted";
  const stateIcon = isRunning
    ? (spinnerFrame ?? icons.running)
    : isFailed
      ? icons.error
      : isCancelled
        ? icons.stop
        : icons.done;

  switch (item.type) {
    case "reasoning": {
      const snippet = item.text ? truncateText(item.text.replace(/\s+/g, " ").trim(), 84) : "";
      return {
        icon: isRunning
          ? (spinnerFrame ?? icons.toolReasoning)
          : isFailed
            ? icons.error
            : isCancelled
              ? icons.stop
              : icons.toolReasoning,
        title: snippet ? `Thought · ${snippet}` : "Thinking",
        isRunning,
        isFailed,
        isCancelled,
      };
    }
    case "command_execution": {
      const cmd = (item.input || item.description || "command").replace(/\s+/g, " ").trim();
      const outLines = item.output ? item.output.trim().split("\n").length : 0;
      const suffix = outLines > 0 ? ` (${outLines} line${outLines === 1 ? "" : "s"})` : "";
      return {
        icon: stateIcon,
        title: `${icons.toolCommand} ${truncateText(cmd, 68)}${suffix}`,
        detail: item.output ? truncateText(item.output.trim(), 140) : undefined,
        isRunning,
        isFailed,
        isCancelled,
      };
    }
    case "file_change": {
      const adds = item.additions ?? 0;
      const dels = item.deletions ?? 0;
      const delta = adds || dels ? ` (+${adds} -${dels})` : "";
      const firstPath = item.changes?.[0]?.path ?? item.fileName;
      return {
        icon: isRunning
          ? (spinnerFrame ?? icons.toolFileEdit)
          : isFailed
            ? icons.error
            : isCancelled
              ? icons.stop
              : icons.toolFileEdit,
        title: `Edit ${truncateText(item.fileName || firstPath || "file", 56)}${delta}`,
        detail:
          (item.changes ?? []).length > 1
            ? (item.changes ?? [])
                .slice(0, 4)
                .map((ch) => ch.path)
                .join(", ")
            : undefined,
        filePath: firstPath,
        isRunning,
        isFailed,
        isCancelled,
      };
    }
    case "file_search":
      return {
        icon: stateIcon,
        title: `Search ${truncateText(item.pattern ?? "", 68)}`,
        isRunning,
        isFailed,
        isCancelled,
      };
    case "web_search":
      return {
        icon: stateIcon,
        title: `Web ${truncateText((item.patterns ?? []).join(", "), 68)}`,
        isRunning,
        isFailed,
        isCancelled,
      };
    case "dynamic_tool": {
      const name = item.toolName ?? "tool";
      const rawInput =
        item.input !== undefined
          ? typeof item.input === "string"
            ? item.input
            : JSON.stringify(item.input)
          : "";
      const pathMatch =
        rawInput.match(/"(?:Path|path|file|filePath|TargetFile)"\s*:\s*"([^"]+)"/)?.[1] ??
        undefined;
      const compactArg = pathMatch
        ? truncateText(pathMatch, 54)
        : rawInput
          ? truncateText(rawInput.replace(/\s+/g, " "), 54)
          : "";
      return {
        icon: stateIcon,
        title: compactArg ? `${name} ${compactArg}` : name,
        filePath: pathMatch,
        isRunning,
        isFailed,
        isCancelled,
      };
    }
    case "todo_list": {
      const total = item.steps?.length ?? 0;
      const done = (item.steps ?? []).filter((s) => s.status === "completed").length;
      return {
        icon: isRunning
          ? (spinnerFrame ?? icons.toolTodo)
          : isFailed
            ? icons.error
            : isCancelled
              ? icons.stop
              : icons.toolTodo,
        title: `Checklist ${done}/${total}`,
        isRunning,
        isFailed,
        isCancelled,
      };
    }
    default:
      return { icon: stateIcon, title: item.type, isRunning, isFailed, isCancelled };
  }
}

export interface NotificationSummary {
  readonly icon: string;
  readonly tone: "info" | "success" | "error" | "muted";
  readonly summary: string;
  readonly detail?: string;
}

export function summarizeNotificationItem(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "notification" }>,
  icons: TuiIcons,
): NotificationSummary {
  const detail = item.detail?.trim() || undefined;
  switch (item.outcome) {
    case "completed":
      return { icon: icons.done, tone: "success", summary: item.summary, detail };
    case "failed":
      return { icon: icons.error, tone: "error", summary: item.summary, detail };
    case "cancelled":
      return { icon: icons.stop, tone: "muted", summary: item.summary, detail };
    default:
      return { icon: icons.info, tone: "info", summary: item.summary, detail };
  }
}

export interface UserInputQuestionAnswerEntry {
  readonly header?: string;
  readonly question: string;
  readonly answer: string | null;
}

export interface UserInputRequestSummary {
  readonly resolved: boolean;
  readonly statusLabel: string;
  readonly entries: ReadonlyArray<UserInputQuestionAnswerEntry>;
}

function formatUserInputAnswerValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    const joined = value.map((v) => String(v)).filter(Boolean).join(", ");
    return joined || null;
  }
  const str = String(value).trim();
  return str || null;
}

export function summarizeUserInputRequestItem(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>,
): UserInputRequestSummary {
  const hasAnswer = item.questionAnswer !== undefined;
  const resolved = hasAnswer || !isOrchestrationV2WorkActive(item.status);
  const answers = item.questionAnswer?.answers ?? {};
  const questionTextById = item.questionAnswer?.questionTextById ?? {};
  const entries: UserInputQuestionAnswerEntry[] = [];
  const seenIds = new Set<string>();

  for (const q of item.questions ?? []) {
    seenIds.add(q.id);
    entries.push({
      ...(q.header ? { header: q.header } : {}),
      question: q.question,
      answer: formatUserInputAnswerValue(answers[q.id]),
    });
  }
  for (const [qId, rawVal] of Object.entries(answers)) {
    if (seenIds.has(qId)) continue;
    entries.push({
      question: questionTextById[qId] ?? qId,
      answer: formatUserInputAnswerValue(rawVal),
    });
  }

  const statusLabel = hasAnswer
    ? "Answered"
    : item.status === "cancelled"
      ? "Dismissed"
      : item.status === "interrupted"
        ? "Interrupted"
        : item.status === "failed"
          ? "Failed"
          : "Questions";

  return { resolved, statusLabel, entries };
}

export function resolveSubagentEffectiveStatus(
  item: Pick<Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>, "status">,
  projectedSubagent: OrchestrationV2Subagent | null | undefined,
  childShell: SubagentShellTimingSource | null | undefined,
): OrchestrationV2TurnItemStatus {
  if (projectedSubagent) {
    const reconciled = reconcileProjectedSubagentWithShell(projectedSubagent, childShell ?? null);
    return normalizeSubagentStatus(reconciled.status);
  }
  return normalizeSubagentStatus(item.status);
}

export interface SubagentPresentation {
  readonly status: OrchestrationV2TurnItemStatus;
  readonly isActive: boolean;
  readonly icon: string;
  readonly tone: "info" | "success" | "error" | "warning" | "muted";
}

export function resolveSubagentPresentation(
  status: string | null | undefined,
  icons: TuiIcons,
  spinnerFrame?: string,
): SubagentPresentation {
  const normalized = normalizeSubagentStatus(status);
  if (isActiveSubagentStatus(normalized)) {
    return {
      status: normalized,
      isActive: true,
      icon: spinnerFrame ?? icons.running,
      tone: "info",
    };
  }
  switch (normalized) {
    case "completed":
      return { status: normalized, isActive: false, icon: icons.done, tone: "success" };
    case "failed":
      return { status: normalized, isActive: false, icon: icons.error, tone: "error" };
    case "interrupted":
      return { status: normalized, isActive: false, icon: icons.stop, tone: "warning" };
    case "cancelled":
      return { status: normalized, isActive: false, icon: icons.stop, tone: "muted" };
    default:
      return { status: normalized, isActive: false, icon: icons.idle, tone: "muted" };
  }
}

export function resolveSubagentOpenTarget(
  subagent: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">,
  environmentId: EnvironmentId,
  ownConnection: (environmentId: EnvironmentId) => { readonly connected: boolean } | undefined,
  isLinked: (environmentId: EnvironmentId) => boolean,
): SubagentThreadTarget | null {
  return subagentThreadTarget(subagent, environmentId, ownConnection, isLinked);
}

export function canForkAssistantTimelineEntry(
  entry: ProjectedVisibleItem,
  projection:
    | Pick<OrchestrationV2ThreadProjection, "runs" | "providerThreads" | "providerSessions">
    | null
    | undefined,
): boolean {
  const item = entry.item;
  if (item.type !== "assistant_message" || item.runId === null) {
    return false;
  }

  let capabilities = undefined;
  if (projection) {
    const run = projection.runs.find((candidate) => candidate.id === item.runId);
    if (run !== undefined && !canForkFromRun(run)) {
      return false;
    }
    const providerThreadId = run?.providerThreadId ?? item.providerThreadId ?? null;
    const providerThread =
      providerThreadId === null
        ? null
        : (projection.providerThreads.find((pt) => pt.id === providerThreadId) ?? null);
    const session =
      providerThread?.providerSessionId != null
        ? (projection.providerSessions.find((s) => s.id === providerThread.providerSessionId) ??
          null)
        : (projection.providerSessions.findLast(
            (s) => s.status !== "stopped" && s.status !== "error",
          ) ?? null);
    capabilities = session?.capabilities;
  }

  return canForkProjectedAssistantItem({
    projectedItem: entry,
    capabilities,
  });
}

/**
 * Compact 1-line digest of a collapsed work-group (e.g. `Read 2 · Edit 1 · $ 1`).
 */
export function summarizeWorkGroupDigest(items: ReadonlyArray<ProjectedVisibleItem>): string {
  let cmds = 0;
  let edits = 0;
  let searches = 0;
  let tools = 0;
  let thoughts = 0;
  for (const { item } of items) {
    switch (item.type) {
      case "command_execution":
        cmds++;
        break;
      case "file_change":
        edits++;
        break;
      case "file_search":
      case "web_search":
        searches++;
        break;
      case "reasoning":
        thoughts++;
        break;
      default:
        tools++;
        break;
    }
  }
  const parts: string[] = [];
  if (edits > 0) parts.push(`${edits} edit${edits === 1 ? "" : "s"}`);
  if (cmds > 0) parts.push(`${cmds} cmd${cmds === 1 ? "" : "s"}`);
  if (searches > 0) parts.push(`${searches} search`);
  if (tools > 0) parts.push(`${tools} tool${tools === 1 ? "" : "s"}`);
  if (thoughts > 0 && parts.length === 0) parts.push(`${thoughts} thought`);
  return parts.join(" · ");
}

/**
 * Compute dynamic composer textarea height (1–8 visual lines) from text & available width.
 */
export function computeComposerLines(text: string, availableWidth: number, maxLines = 8): number {
  const width = Math.max(16, availableWidth);
  if (!text) return 1;
  const rawLines = text.split("\n");
  let visual = 0;
  for (const line of rawLines) {
    visual += Math.max(1, Math.ceil(Math.max(1, line.length) / width));
  }
  return Math.max(1, Math.min(maxLines, visual));
}

/**
 * Extract the primary yankable text from any timeline block (prefers fenced code blocks
 * in assistant messages if present, otherwise full message/plan/command text).
 */
export function extractBlockYankText(block: TimelineBlock): { label: string; text: string } | null {
  if (block.kind === "work-group") {
    const lines = block.items.map(({ item }) => {
      if (item.type === "command_execution") return `${item.input ?? ""}\n${item.output ?? ""}`.trim();
      if (item.type === "reasoning") return item.text ?? "";
      if (item.type === "file_change") return item.fileName ?? "";
      if (item.type === "dynamic_tool") return `${item.toolName ?? "tool"} ${typeof item.input === "string" ? item.input : JSON.stringify(item.input ?? "")}`;
      return item.type;
    });
    const joined = lines.filter(Boolean).join("\n\n");
    return joined ? { label: "Yanked work log", text: joined } : null;
  }

  const item = block.entry.item;
  if (item.type === "user_message") {
    return item.text ? { label: "Yanked user message", text: item.text } : null;
  }
  if (item.type === "assistant_message") {
    const text = item.text ?? "";
    const codeMatches = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)];
    if (codeMatches.length > 0) {
      const lastCode = codeMatches[codeMatches.length - 1]![1]!.trimEnd();
      if (lastCode) return { label: "Yanked code block", text: lastCode };
    }
    return text ? { label: "Yanked response", text } : null;
  }
  if (item.type === "proposed_plan") {
    return item.markdown ? { label: "Yanked proposed plan", text: item.markdown } : null;
  }
  if (item.type === "error") {
    return { label: "Yanked error", text: item.failure.message };
  }
  if (item.type === "subagent") {
    const body = item.result || item.prompt || "";
    return body ? { label: "Yanked subagent output", text: body } : null;
  }
  if (item.type === "notification") {
    const text = item.detail ? `${item.summary}\n${item.detail}` : item.summary;
    return text ? { label: "Yanked notification", text } : null;
  }
  if (item.type === "user_input_request") {
    const summary = summarizeUserInputRequestItem(item);
    const lines = summary.entries.map((e) =>
      e.answer ? `Q: ${e.question}\nA: ${e.answer}` : `Q: ${e.question}`,
    );
    const joined = lines.join("\n\n");
    return joined ? { label: "Yanked Q&A", text: joined } : null;
  }
  return null;
}

/**
 * Extract a referenced `filePath` (and optional 1-based `line`) from a timeline block for `gf` / `o`.
 */
export function extractBlockFileRef(
  block: TimelineBlock,
): { readonly path: string; readonly line?: number } | null {
  if (block.kind === "work-group") {
    for (let i = block.items.length - 1; i >= 0; i--) {
      const item = block.items[i]!.item;
      if (item.type === "file_change") {
        const p = item.changes?.[0]?.path ?? item.fileName;
        if (p) return { path: p };
      }
      if (item.type === "dynamic_tool" && item.input !== undefined) {
        const raw = typeof item.input === "string" ? item.input : JSON.stringify(item.input);
        const m = raw.match(/"(?:Path|path|file|filePath|TargetFile)"\s*:\s*"([^"]+)"/);
        if (m?.[1]) return { path: m[1] };
      }
    }
    return null;
  }

  const item = block.entry.item;
  const text =
    item.type === "assistant_message" || item.type === "user_message"
      ? (item.text ?? "")
      : item.type === "proposed_plan"
        ? (item.markdown ?? "")
        : "";
  if (!text) return null;

  // Match file:///path#L12 or backticked/plain path/to/file.ext:42
  const fileUrlMatch = text.match(/file:\/\/([^\s)#]+)(?:#L(\d+))?/);
  if (fileUrlMatch?.[1]) {
    return {
      path: fileUrlMatch[1],
      line: fileUrlMatch[2] ? Number(fileUrlMatch[2]) : undefined,
    };
  }
  const pathLineMatch = text.match(
    /(?:`|\s|^)((?:\/|\.{0,2}\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+\.[A-Za-z0-9]+)(?::(\d+))?/,
  );
  if (pathLineMatch?.[1]) {
    return {
      path: pathLineMatch[1],
      line: pathLineMatch[2] ? Number(pathLineMatch[2]) : undefined,
    };
  }
  return null;
}

/**
 * Jump helper for Vim-style `[[` / `]]` (next/prev turn message) and `[t` / `]t` (next/prev work-group).
 */
export function findNextBlockIndex(
  blocks: ReadonlyArray<TimelineBlock>,
  currentIndex: number,
  direction: 1 | -1,
  filter: "turn" | "work-group",
): number {
  if (blocks.length === 0) return 0;
  const matches = (b: TimelineBlock) =>
    filter === "work-group"
      ? b.kind === "work-group"
      : b.kind === "item" &&
        (b.entry.item.type === "user_message" || b.entry.item.type === "assistant_message");

  for (
    let i = currentIndex + direction;
    i >= 0 && i < blocks.length;
    i += direction
  ) {
    if (matches(blocks[i]!)) return i;
  }
  return Math.max(0, Math.min(blocks.length - 1, currentIndex));
}
