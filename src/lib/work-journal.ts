import type { SubtaskTimeRecord } from "@/types/subtask";
import { taskTimeSessions } from "@/lib/task-time-sessions";
import type { WorkJournalTask } from "@/lib/daily-work";

const DAY = 86_400_000;

export interface JournalSession {
  /** Id of the "start" record that opened the session. */
  id: string;
  task: WorkJournalTask;
  detailId: string;
  workContent?: string;
  /** Account that pressed start; undefined for legacy records. */
  actorId?: string;
  /** actorId, or the primary task assignee when the record has no actor. */
  employeeId: string;
  startedAt: string;
  endedAt?: string;
  running: boolean;
  /** No newer record exists for this detail, so this session can still be ended. */
  canEnd: boolean;
}

export interface JournalDayEntry extends JournalSession {
  /** Portion of the session inside the selected day, in milliseconds. */
  duration: number;
  intervalStart: number;
  intervalEnd: number;
}

export interface JournalTotals {
  /** Sum of every session's time inside the day (overlaps counted twice). */
  duration: number;
  /** Work time with overlapping sessions of the same employee counted once. */
  actualDuration: number;
}

/** Every start record opens its own session inside its detail. */
export function journalSessions(tasks: WorkJournalTask[], now: number): JournalSession[] {
  const sessions: JournalSession[] = [];
  for (const task of tasks) {
    const recordsByDetail = new Map<string, SubtaskTimeRecord[]>();
    for (const record of task.records) {
      if (!Number.isFinite(Date.parse(record.at))) continue;
      const key = record.detailId ?? "";
      const records = recordsByDetail.get(key) ?? [];
      records.push(record);
      recordsByDetail.set(key, records);
    }
    for (const [detailId, records] of recordsByDetail) {
      const starts = new Map(records.filter((record) => record.type === "start").map((record) => [record.id, record]));
      const lastRecordId = records.at(-1)?.id;
      for (const session of taskTimeSessions(records, now)) {
        const start = starts.get(session.id);
        const actorId = start?.actorId;
        sessions.push({
          id: session.id,
          task,
          detailId,
          workContent: start?.workContent,
          actorId,
          employeeId: actorId ?? task.assigneeIds?.[0] ?? "",
          startedAt: session.startedAt,
          endedAt: session.endedAt,
          running: !session.endedAt,
          canEnd: lastRecordId === session.id,
        });
      }
    }
  }
  return sessions;
}

/** Sessions overlapping the given Vietnam calendar day, clipped to it and sorted newest first. */
export function journalDayEntries(tasks: WorkJournalTask[], date: string, now: number): JournalDayEntry[] {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00+07:00`) : NaN;
  if (!Number.isFinite(from)) return [];
  const until = from + DAY;
  const entries: JournalDayEntry[] = [];
  for (const session of journalSessions(tasks, now)) {
    const started = Date.parse(session.startedAt);
    const ended = session.endedAt ? Date.parse(session.endedAt) : now;
    if (!Number.isFinite(started) || !Number.isFinite(ended)) continue;
    if (started >= until || ended < from) continue;
    const intervalStart = Math.max(started, from);
    const intervalEnd = Math.min(ended, until);
    if (intervalEnd < intervalStart) continue;
    if (intervalEnd === intervalStart && !session.running) continue;
    entries.push({ ...session, duration: intervalEnd - intervalStart, intervalStart, intervalEnd });
  }
  return entries.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

export function journalTotals(entries: JournalDayEntry[]): JournalTotals {
  const intervalsByEmployee = new Map<string, [number, number][]>();
  let duration = 0;
  for (const entry of entries) {
    duration += entry.duration;
    const intervals = intervalsByEmployee.get(entry.employeeId) ?? [];
    intervals.push([entry.intervalStart, entry.intervalEnd]);
    intervalsByEmployee.set(entry.employeeId, intervals);
  }
  let actualDuration = 0;
  for (const intervals of intervalsByEmployee.values()) {
    intervals.sort((a, b) => a[0] - b[0]);
    let end = -Infinity;
    for (const [start, stop] of intervals) {
      actualDuration += Math.max(0, stop - Math.max(start, end));
      end = Math.max(end, stop);
    }
  }
  return { duration, actualDuration };
}

/** True when any detail's latest time record is a start (a running timer exists). */
export function hasRunningSession(tasks: WorkJournalTask[]): boolean {
  for (const task of tasks) {
    const latest = new Map<string, SubtaskTimeRecord["type"]>();
    for (const record of task.records) {
      if (!Number.isFinite(Date.parse(record.at))) continue;
      latest.set(record.detailId ?? "", record.type);
    }
    for (const type of latest.values()) if (type === "start") return true;
  }
  return false;
}
