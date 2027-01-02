import path from "node:path";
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
  orchestrationV2SubagentDisplayStatus,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type OrchestrationV2TurnItemStatus,
} from "@t3tools/contracts";
import { questionAnswerEntries } from "@t3tools/shared/questionAnswers";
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
    if (item.type === "user_input_request" && !summarizeUserInputRequestItem(item).resolved) {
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

export function groupTimelineItems(
  items: ReadonlyArray<ProjectedVisibleItem>,
  options?: { readonly prefiltered?: boolean },
): TimelineBlock[] {
  const visible = options?.prefiltered ? items : filterVisibleTimelineItems(items);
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
  if (items.every((entry) => entry.item.status === "idle")) {
    return { icon: icons.idle, tone: "muted" };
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
}

function resolveWorkItemIcon(
  status: OrchestrationV2TurnItem["status"],
  icons: TuiIcons,
  completedIcon: string,
  spinnerFrame?: string,
  activeIcon = icons.running,
): string {
  if (isOrchestrationV2WorkActive(status)) {
    return spinnerFrame ?? activeIcon;
  }
  if (status === "failed") return icons.error;
  if (status === "cancelled" || status === "interrupted") return icons.stop;
  if (status === "idle") return icons.idle;
  return completedIcon;
}

const ASK_QUESTION_TOOL_NAME_RE =
  /(?:^|[\s._:/-])(?:askuserquestion|ask_question|ask_user_question|request_user_input(?:_async)?)$/i;

const QUESTION_TEXT_KEYS = ["question", "prompt", "header", "title"] as const;

export function isAskQuestionToolName(toolName: string | null | undefined): boolean {
  if (!toolName) return false;
  return ASK_QUESTION_TOOL_NAME_RE.test(toolName.trim());
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readFirstNonEmptyString(
  record: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): string | null {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string") {
      const cleaned = val.replace(/\s+/g, " ").trim();
      if (cleaned.length > 0) return cleaned;
    }
  }
  return null;
}

function summarizeAskQuestionToolInput(input: unknown): {
  readonly questionCount: number;
  readonly primaryQuestion: string | null;
} {
  let parsed: unknown = input;
  if (typeof parsed === "string") {
    const trimmed = parsed.trim();
    if (!trimmed) return { questionCount: 0, primaryQuestion: null };
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { questionCount: 0, primaryQuestion: null };
    }
  }
  const obj = asRecord(parsed);
  if (!obj) return { questionCount: 0, primaryQuestion: null };

  if (Array.isArray(obj.questions) && obj.questions.length > 0) {
    let primaryQuestion: string | null = null;
    for (const entry of obj.questions) {
      const qRec = asRecord(entry);
      if (!qRec) continue;
      const text = readFirstNonEmptyString(qRec, QUESTION_TEXT_KEYS);
      if (text) {
        primaryQuestion = text;
        break;
      }
    }
    return { questionCount: obj.questions.length, primaryQuestion };
  }

  const single = readFirstNonEmptyString(obj, QUESTION_TEXT_KEYS);
  if (single) {
    return { questionCount: 1, primaryQuestion: single };
  }
  return { questionCount: 0, primaryQuestion: null };
}

function summarizeAskQuestionWorkItem(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
  icons: TuiIcons,
  spinnerFrame: string | undefined,
  isRunning: boolean,
  isFailed: boolean,
): WorkItemSummary {
  const { questionCount, primaryQuestion } = summarizeAskQuestionToolInput(item.input);
  const verb = isRunning ? "Asking" : "Ask";
  let title: string;
  if (questionCount > 1 && primaryQuestion) {
    title = `${verb} (${questionCount} questions) · ${truncateText(primaryQuestion, 44)}`;
  } else if (questionCount > 1) {
    title = `${verb} (${questionCount} questions)`;
  } else if (primaryQuestion) {
    title = `${verb} · ${truncateText(primaryQuestion, 60)}`;
  } else {
    title = isRunning ? "Waiting for user input" : "Asked user question";
  }

  const detail =
    item.status === "cancelled"
      ? "Dismissed"
      : item.status === "interrupted"
        ? "Interrupted"
        : undefined;

  return {
    icon: resolveWorkItemIcon(
      item.status,
      icons,
      icons.question,
      spinnerFrame,
      icons.question,
    ),
    title,
    detail,
    isRunning,
    isFailed,
  };
}

export const DEFAULT_REASONING_SUMMARY_MAX_CHARS = 84;
export const REASONING_SUMMARY_PREFIX = "Thought · ";

export function computeWorkItemTitleBudgets(paneWidth: number): {
  readonly titleMaxChars: number;
  readonly reasoningSummaryMaxChars: number;
} {
  const titleMaxChars = Math.max(20, paneWidth - 18);
  const reasoningSummaryMaxChars = Math.min(
    DEFAULT_REASONING_SUMMARY_MAX_CHARS,
    Math.max(1, titleMaxChars - REASONING_SUMMARY_PREFIX.length),
  );
  return { titleMaxChars, reasoningSummaryMaxChars };
}

export interface ReasoningTracePresentation {
  /** Single-line opening summary (without the `Thought · ` prefix), or null when empty. */
  readonly summarySnippet: string | null;
  /** Remaining body text after the opening summary, or null if fully covered by summary. */
  readonly body: string | null;
}

const NON_SENTENCE_END_NUMBERED = /(?:^|\s)\d+\.$/;
const NON_SENTENCE_END_ABBREV =
  /(?:^|\s)(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|sr|jr|st|no|fig|approx|dept|est|min|max)\.$/i;

function findOpeningSentenceEnd(line: string): number {
  const boundaryRe = /[.!?](?=\s|$)/g;
  let match: RegExpExecArray | null;
  while ((match = boundaryRe.exec(line)) !== null) {
    const end = match.index + 1;
    const candidate = line.slice(0, end);
    if (NON_SENTENCE_END_NUMBERED.test(candidate)) continue;
    if (NON_SENTENCE_END_ABBREV.test(candidate)) continue;
    if (((candidate.match(/\*\*/g)?.length ?? 0) % 2) === 1) continue;
    return end;
  }
  return -1;
}

/**
 * Splits a reasoning trace into its summary header snippet and non-duplicating body.
 * - Single-line/single-sentence traces that fit in `maxSummaryChars` yield `body: null`.
 * - Multi-line or multi-sentence traces place the opening line/sentence in `summarySnippet`
 *   and only the subsequent text in `body`.
 * - Overlong opening sentences split cleanly at a word boundary with matching ellipses so
 *   neither words nor sentences are repeated between the `Thought · ...` header and body.
 */
export function splitReasoningSummaryAndBody(
  rawText: string,
  maxSummaryChars = DEFAULT_REASONING_SUMMARY_MAX_CHARS,
): ReasoningTracePresentation {
  const normalized = rawText.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return { summarySnippet: null, body: null };
  }

  const limit = Math.max(4, maxSummaryChars);
  const firstNewline = normalized.indexOf("\n");
  const firstLine = (firstNewline === -1 ? normalized : normalized.slice(0, firstNewline)).trim();
  const afterFirstLine = firstNewline === -1 ? "" : normalized.slice(firstNewline + 1).trim();

  // Prefer ending at the first true sentence boundary on the opening line when it fits
  const sentenceEnd = findOpeningSentenceEnd(firstLine);
  if (sentenceEnd > 0) {
    const firstSentence = firstLine.slice(0, sentenceEnd).trim();
    const restOfFirstLine = firstLine.slice(sentenceEnd).trim();
    if (firstSentence.length <= limit) {
      const bodyParts = [restOfFirstLine, afterFirstLine].filter((p) => p.length > 0);
      return {
        summarySnippet: firstSentence,
        body: bodyParts.length > 0 ? bodyParts.join("\n") : null,
      };
    }
  }

  if (firstLine.length <= limit) {
    return {
      summarySnippet: firstLine,
      body: afterFirstLine.length > 0 ? afterFirstLine : null,
    };
  }

  // Opening line exceeds summary budget: break at a word boundary so the body continues cleanly
  const maxPrefix = limit - 1;
  const lastSpace = firstLine.lastIndexOf(" ", maxPrefix);
  const cutIndex = lastSpace >= Math.floor(maxPrefix / 2) ? lastSpace : maxPrefix;
  const head = firstLine.slice(0, cutIndex).trimEnd();
  const tailOfFirstLine = firstLine.slice(cutIndex).trimStart();
  const bodyParts = [
    tailOfFirstLine.length > 0 ? `…${tailOfFirstLine}` : "",
    afterFirstLine,
  ].filter((p) => p.length > 0);

  return {
    summarySnippet: `${head}…`,
    body: bodyParts.length > 0 ? bodyParts.join("\n") : null,
  };
}

export function summarizeWorkItem(
  item: OrchestrationV2TurnItem,
  icons: TuiIcons,
  spinnerFrame?: string,
  options?: { readonly reasoningSummaryMaxChars?: number },
): WorkItemSummary {
  const isRunning = isOrchestrationV2WorkActive(item.status);
  const isFailed = item.status === "failed";
  const stateIcon = resolveWorkItemIcon(item.status, icons, icons.done, spinnerFrame);

  switch (item.type) {
    case "reasoning": {
      const { summarySnippet } = splitReasoningSummaryAndBody(
        item.text ?? "",
        options?.reasoningSummaryMaxChars ?? DEFAULT_REASONING_SUMMARY_MAX_CHARS,
      );
      return {
        icon: resolveWorkItemIcon(
          item.status,
          icons,
          icons.toolReasoning,
          spinnerFrame,
          icons.toolReasoning,
        ),
        title: summarySnippet ? `${REASONING_SUMMARY_PREFIX}${summarySnippet}` : "Thinking",
        isRunning,
        isFailed,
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
      };
    }
    case "file_change": {
      const adds = item.additions ?? 0;
      const dels = item.deletions ?? 0;
      const delta = adds || dels ? ` (+${adds} -${dels})` : "";
      const firstPath = item.changes?.[0]?.path ?? item.fileName;
      return {
        icon: resolveWorkItemIcon(
          item.status,
          icons,
          icons.toolFileEdit,
          spinnerFrame,
          icons.toolFileEdit,
        ),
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
      };
    }
    case "file_search":
      return {
        icon: stateIcon,
        title: `Search ${truncateText(item.pattern ?? "", 68)}`,
        isRunning,
        isFailed,
      };
    case "web_search":
      return {
        icon: stateIcon,
        title: `Web ${truncateText((item.patterns ?? []).join(", "), 68)}`,
        isRunning,
        isFailed,
      };
    case "dynamic_tool": {
      if (isAskQuestionToolName(item.toolName)) {
        return summarizeAskQuestionWorkItem(item, icons, spinnerFrame, isRunning, isFailed);
      }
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
      };
    }
    case "todo_list": {
      const total = item.steps?.length ?? 0;
      const done = (item.steps ?? []).filter((s) => s.status === "completed").length;
      return {
        icon: resolveWorkItemIcon(
          item.status,
          icons,
          icons.toolTodo,
          spinnerFrame,
          icons.toolTodo,
        ),
        title: `Checklist ${done}/${total}`,
        isRunning,
        isFailed,
      };
    }
    default:
      return { icon: stateIcon, title: item.type, isRunning, isFailed };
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

export function summarizeUserInputRequestItem(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>,
): UserInputRequestSummary {
  const hasAnswer = item.questionAnswer !== undefined;
  const resolved = hasAnswer || !isOrchestrationV2WorkActive(item.status);
  const questions = item.questions ?? [];
  const entries: UserInputQuestionAnswerEntry[] = [];

  if (item.questionAnswer) {
    const questionById = new Map(questions.map((q) => [q.id, q] as const));
    const parsedEntries = questionAnswerEntries(item.questionAnswer, questions);
    const seenIds = new Set<string>();
    for (const parsed of parsedEntries) {
      seenIds.add(parsed.id);
      const q = questionById.get(parsed.id);
      const attachmentText =
        parsed.attachments.length > 0
          ? parsed.attachments.map((att) => att.name).join(", ")
          : "";
      const answerParts: string[] = [];
      if (parsed.noneSelected) {
        answerParts.push("None selected");
      } else if (parsed.text) {
        answerParts.push(parsed.text);
      }
      if (attachmentText) {
        answerParts.push(`[${attachmentText}]`);
      }
      entries.push({
        ...(q?.header ? { header: q.header } : {}),
        question: parsed.question ?? parsed.id,
        answer: answerParts.length > 0 ? answerParts.join(" ") : null,
      });
    }
    for (const q of questions) {
      if (seenIds.has(q.id)) continue;
      entries.push({
        ...(q.header ? { header: q.header } : {}),
        question: q.question,
        answer: null,
      });
    }
  } else {
    for (const q of questions) {
      entries.push({
        ...(q.header ? { header: q.header } : {}),
        question: q.question,
        answer: null,
      });
    }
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
    return normalizeSubagentStatus(orchestrationV2SubagentDisplayStatus(reconciled));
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

export interface LinkedSubagentContext {
  readonly viaEnvironmentId: EnvironmentId;
  readonly label: string;
}

export function resolveSubagentOpenTarget(
  subagent: Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">,
  projectedSubagent:
    | Pick<OrchestrationV2Subagent, "childThreadId" | "remoteChild">
    | null
    | undefined,
  environmentId: EnvironmentId,
  ownConnection: (environmentId: EnvironmentId) => { readonly connected: boolean } | undefined,
  isLinked: (environmentId: EnvironmentId) => boolean,
  linkedContext?: LinkedSubagentContext | null,
): SubagentThreadTarget | null {
  const childThreadId = projectedSubagent?.childThreadId ?? subagent.childThreadId;
  const remoteChild = projectedSubagent?.remoteChild ?? subagent.remoteChild;

  if (linkedContext) {
    if (childThreadId !== null) {
      // A local child inside a linked read-only thread lives on `environmentId`,
      // accessed either directly (if connected) or through `linkedContext.viaEnvironmentId`.
      return subagentThreadTarget(
        {
          childThreadId: null,
          remoteChild: {
            environmentId,
            threadId: childThreadId,
            label: linkedContext.label,
          },
        },
        linkedContext.viaEnvironmentId,
        ownConnection,
        (envId) => envId === environmentId || isLinked(envId),
      );
    }
    return subagentThreadTarget(
      { childThreadId: null, remoteChild },
      linkedContext.viaEnvironmentId,
      ownConnection,
      isLinked,
    );
  }

  return subagentThreadTarget(
    { childThreadId, remoteChild },
    environmentId,
    ownConnection,
    isLinked,
  );
}

export type ForkGuardProjection = Pick<
  OrchestrationV2ThreadProjection,
  "runs" | "providerThreads" | "providerSessions"
> & {
  readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "id">;
};

export function canForkAssistantTimelineEntry(
  entry: ProjectedVisibleItem,
  projection: ForkGuardProjection | null | undefined,
  sourceProjection?: ForkGuardProjection | null | undefined,
): boolean {
  const item = entry.item;
  if (item.type !== "assistant_message" || item.runId === null) {
    return false;
  }

  const targetProjection =
    projection && projection.thread.id === entry.sourceThreadId
      ? projection
      : sourceProjection && sourceProjection.thread.id === entry.sourceThreadId
        ? sourceProjection
        : null;

  let capabilities = undefined;
  if (targetProjection) {
    const run = targetProjection.runs.find((candidate) => candidate.id === item.runId);
    if (run !== undefined && !canForkFromRun(run)) {
      return false;
    }
    const providerThreadId = item.providerThreadId ?? run?.providerThreadId ?? null;
    const providerThread =
      providerThreadId === null
        ? null
        : (targetProjection.providerThreads.find((pt) => pt.id === providerThreadId) ?? null);
    const session =
      providerThread?.providerSessionId == null
        ? null
        : (targetProjection.providerSessions.find(
            (s) => s.id === providerThread.providerSessionId,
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
 * Relativizes an absolute `filePath` against `root` only when `filePath` is strictly
 * inside `root` (respecting path-separator boundaries so `/repo-other/file` never matches `/repo`).
 */
export function relativizePathWithinRoot(filePath: string, root: string | null): string {
  if (!root || !path.isAbsolute(filePath)) return filePath;
  const resolvedRoot = path.resolve(root);
  const resolvedFile = path.resolve(filePath);
  const rel = path.relative(resolvedRoot, resolvedFile);
  if (
    rel.length === 0 ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    return filePath;
  }
  return rel;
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

/**
 * Returns true when a transcript scrollbox has overflow above the bottom edge.
 * Uses a 0.5-cell epsilon for floating-point scrollbar math while still detecting
 * a 1-row upward scroll (which detaches OpenTUI's native sticky-bottom follow).
 */
export function isTranscriptScrolledAboveBottom(
  scrollTop: number,
  scrollHeight: number,
  viewportHeight: number,
): boolean {
  const maxTop = Math.max(0, scrollHeight - viewportHeight);
  return maxTop > 0 && scrollTop < maxTop - 0.5;
}

/**
 * Clamp or advance the NORMAL-mode block cursor when the timeline length changes.
 * When the cursor was already at the tail (or the transcript just populated) and
 * the viewport is not scrolled above the bottom, follow newly appended blocks.
 */
export function resolveBlockCursorOnTimelineChange(params: {
  readonly currentCursor: number;
  readonly prevLength: number;
  readonly nextLength: number;
  readonly scrolledAboveBottom: boolean;
}): number {
  const { currentCursor, prevLength, nextLength, scrolledAboveBottom } = params;
  if (nextLength <= 0) return 0;
  if (currentCursor >= nextLength) return nextLength - 1;
  if (
    nextLength > prevLength &&
    !scrolledAboveBottom &&
    (prevLength <= 0 || currentCursor >= prevLength - 1)
  ) {
    return nextLength - 1;
  }
  return Math.max(0, currentCursor);
}
