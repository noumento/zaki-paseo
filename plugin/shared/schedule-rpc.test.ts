// BT-2/T-0058: the schedule.state contract (SCH-10, contract C3).
import { describe, expect, it } from "vitest";
import { scheduleStateRpc } from "./schedule-rpc";

const ENTRY = { source: "notion", enabled: true, cursor: null, lastRunAt: "2026-12-02T10:00:00.000Z", nextRunAt: "2026-12-02T13:00:00.000Z", catchingUp: false };

describe("schedule.state contract", () => {
  it("the contract is named schedule.state and takes an empty input only", () => {
    expect([scheduleStateRpc.name, scheduleStateRpc.input.safeParse({}).success, scheduleStateRpc.input.safeParse({ source: "notion" }).success]).toEqual(["schedule.state", true, false]);
  });

  it("the output accepts the entry of a connector that is not in the registry (BT-5b/T-0122, SCH-11)", () => {
    expect(scheduleStateRpc.output.safeParse({ ok: true, sources: [{ ...ENTRY, source: "claude-docs" }] }).success).toBe(true);
  });

  it("the output accepts a source entry of the agreed shape and a refusal", () => {
    expect([scheduleStateRpc.output.safeParse({ ok: true, sources: [ENTRY] }).success, scheduleStateRpc.output.safeParse({ ok: false, message: "x" }).success]).toEqual([true, true]);
  });

  // BT-5c/T-0160 (SCH-4): a source the scheduler skips says why; one it will read carries no held field.
  it("the output accepts a source held because it cannot list what changed or because it waits for his answer", () => {
    expect([
      scheduleStateRpc.output.safeParse({ ok: true, sources: [{ ...ENTRY, held: "cannot-list" }] }).success,
      scheduleStateRpc.output.safeParse({ ok: true, sources: [{ ...ENTRY, held: "waiting" }] }).success,
    ]).toEqual([true, true]);
  });

  it.each([
    ["a held reason the scheduler never gives", { ...ENTRY, held: "failed" }],
    ["a held field of null", { ...ENTRY, held: null }],
  ])("the output refuses an entry with %s", (_name, entry) => {
    expect(scheduleStateRpc.output.safeParse({ ok: true, sources: [entry] }).success).toBe(false);
  });

  it.each([
    ["a source outside the source-id shape", { ...ENTRY, source: "../state" }],
    ["a source id in capitals", { ...ENTRY, source: "Notion" }],
    ["a time that is not ISO", { ...ENTRY, cursor: "yesterday" }],
    ["an unknown field", { ...ENTRY, extra: 1 }],
    ["a missing field", { source: "notion", enabled: true, cursor: null, lastRunAt: null, nextRunAt: null }],
  ])("the output refuses an entry with %s", (_name, entry) => {
    expect(scheduleStateRpc.output.safeParse({ ok: true, sources: [entry] }).success).toBe(false);
  });
});
