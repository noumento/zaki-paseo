// When a meeting is due for a prep (BT-6c/T-0301: MTG-1, as the Human ruled it on 2026-12-21). One pure answer, asked
// again just before each prep starts, because a meeting can end or be prepared while it waits.
import { type BriefRecord, type CalendarEvent, eventFingerprint, type LocalDateOf } from "../../shared/calendar";

export type DueReason = "no-brief-today" | "changed" | "failed" | "refresh";

/**
 * Why a meeting to prepare (meetingsToPrepare) is due, or why it is not. `record` is what the brief store knows; a brief
 * that cannot be read is no record. `owed`: a Refresh asked for it and no prep of it has started since.
 */
export function prepReason(event: CalendarEvent, record: BriefRecord | null, at: { now: Date; dateOf: LocalDateOf; owed: boolean }): DueReason | "ended" | "current" {
  if (Date.parse(event.end) <= at.now.getTime()) return "ended";
  if (record === null || record.preparedAt === null || at.dateOf(new Date(record.preparedAt)) !== at.dateOf(at.now)) return "no-brief-today";
  if (record.fingerprint !== eventFingerprint(event)) return "changed";
  if (record.failedAt !== null) return "failed";
  return at.owed ? "refresh" : "current";
}
