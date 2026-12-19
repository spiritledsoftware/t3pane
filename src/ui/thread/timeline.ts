import type { OrchestrationV2ThreadProjection, OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { TuiIcons } from "../theme/icons.ts";
import { truncateText } from "../context.tsx";

export type ProjectedVisibleItem = OrchestrationV2ThreadProjection["visibleTurnItems"][number];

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

  for (const entry of items) {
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

export interface WorkItemSummary {
  readonly icon: string;
  readonly title: string;
  readonly detail?: string;
  readonly filePath?: string;
  readonly isRunning: boolean;
  readonly isFailed: boolean;
}

export function summarizeWorkItem(
  item: OrchestrationV2TurnItem,
  icons: TuiIcons,
  spinnerFrame?: string,
): WorkItemSummary {
  const isRunning = item.status === "running" || item.status === "pending";
  const isFailed = item.status === "failed";
  const stateIcon = isRunning
    ? (spinnerFrame ?? icons.running)
    : isFailed
      ? icons.error
      : icons.done;

  switch (item.type) {
    case "reasoning": {
      const snippet = item.text ? truncateText(item.text.replace(/\s+/g, " ").trim(), 84) : "";
      return {
        icon: isRunning ? (spinnerFrame ?? icons.toolReasoning) : icons.toolReasoning,
        title: snippet ? `Thought · ${snippet}` : "Thinking",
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
        icon: isRunning ? (spinnerFrame ?? icons.toolFileEdit) : icons.toolFileEdit,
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
        icon: icons.toolTodo,
        title: `Checklist ${done}/${total}`,
        isRunning,
        isFailed,
      };
    }
    default:
      return { icon: stateIcon, title: item.type, isRunning, isFailed };
  }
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
