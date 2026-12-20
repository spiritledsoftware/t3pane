import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  reportedScheduledRunStatus,
  type ScheduledTask,
  type ScheduledTaskSchedule,
  type ScheduledTaskUpsertSchedule,
} from "@t3tools/contracts";
import type { SurfaceSemanticTone, SurfaceStatusIcon } from "./secondarySurfaces.ts";

export function formatScheduledTaskSchedule(schedule: ScheduledTaskSchedule): string {
  switch (schedule.type) {
    case "interval": {
      const minutes = schedule.everyMs / 60_000;
      if (Number.isInteger(minutes) && minutes >= 1) {
        if (minutes >= 60 && minutes % 60 === 0) return `every ${minutes / 60}h`;
        return `every ${minutes}m`;
      }
      const seconds = Math.max(1, Math.round(schedule.everyMs / 1000));
      return `every ${seconds}s`;
    }
    case "fixed_time": {
      const days = schedule.weekdays?.length ? ` (${schedule.weekdays.length}d/wk)` : " daily";
      return `at ${schedule.timeOfDay}${days}`;
    }
    case "once":
      return `once ${schedule.runAt.slice(0, 16)}`;
    case "webhook":
      return "webhook trigger";
  }
}

export type ParseScheduleInputResult =
  | { readonly ok: true; readonly schedule: ScheduledTaskUpsertSchedule }
  | { readonly ok: false; readonly error: string };

export function parseScheduledTaskScheduleInput(raw: string): ParseScheduleInputResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: "Schedule is required (e.g. 60m, 4h, or 09:00).",
    };
  }

  const timeMatch = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(trimmed);
  if (timeMatch) {
    const timeOfDay = `${timeMatch[1]!.padStart(2, "0")}:${timeMatch[2]!}`;
    return {
      ok: true,
      schedule: { type: "fixed_time", timeOfDay },
    };
  }

  const intervalMatch =
    /^(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)?$/i.exec(
      trimmed,
    );
  if (intervalMatch) {
    const amount = Number(intervalMatch[1]);
    const unit = intervalMatch[2]?.toLowerCase() ?? "m";
    const multiplier = unit.startsWith("s")
      ? 1_000
      : unit.startsWith("h")
        ? 3_600_000
        : 60_000;
    const everyMs = amount * multiplier;

    if (!Number.isSafeInteger(everyMs) || everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS) {
      return {
        ok: false,
        error: "Interval must be at least 1 minute (e.g. 15m, 1h, or 09:00).",
      };
    }

    return {
      ok: true,
      schedule: { type: "interval", everyMs },
    };
  }

  return {
    ok: false,
    error: 'Invalid schedule. Use an interval like "15m" / "4h" or daily time "09:00".',
  };
}

export interface ScheduledTaskStatusPresentation {
  readonly label: string;
  readonly tone: SurfaceSemanticTone;
  readonly icon: SurfaceStatusIcon;
  readonly blockedByPolicy: string | null;
}

export function deriveScheduledTaskStatusPresentation(
  task: Pick<
    ScheduledTask,
    "blockedByPolicy" | "lastRunStatus" | "lastRunQueued" | "lastRunInProgress"
  >,
): ScheduledTaskStatusPresentation {
  if (task.blockedByPolicy !== undefined) {
    return {
      label: "blocked",
      tone: "warning",
      icon: "warning",
      blockedByPolicy: task.blockedByPolicy,
    };
  }

  const status = reportedScheduledRunStatus(task);
  switch (status) {
    case "succeeded":
      return { label: "succeeded", tone: "success", icon: "done", blockedByPolicy: null };
    case "failed":
      return { label: "failed", tone: "error", icon: "error", blockedByPolicy: null };
    case "running":
      return { label: "running", tone: "info", icon: "running", blockedByPolicy: null };
    case "queued":
      return { label: "queued", tone: "info", icon: "running", blockedByPolicy: null };
    case "never":
      return { label: "never", tone: "muted", icon: "idle", blockedByPolicy: null };
  }
}
