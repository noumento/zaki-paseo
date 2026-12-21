// BT-6b/T-0287 (TSK-13, CMP-11): the suggestion window is today and the 6 days before it, 7 calendar days.
// Every expected date is typed out here.
import { describe, expect, it } from "vitest";
import { SUGGESTION_WINDOW_DAYS, suggestionWindowStart } from "./suggestion-window";

describe("the suggestion window (TSK-13)", () => {
  it("SUGGESTION_WINDOW_DAYS is the 7 days the Human ruled", () => {
    expect(SUGGESTION_WINDOW_DAYS).toBe(7);
  });

  it("suggestionWindowStart is 6 days before today when today is mid-month", () => {
    expect(suggestionWindowStart("2026-12-21")).toBe("2026-12-15");
  });

  it("suggestionWindowStart is neither 7 days before nor 5 days before today, the two off-by-one edges", () => {
    const start = suggestionWindowStart("2026-12-21");
    expect([start === "2026-12-14", start === "2026-12-16"]).toEqual([false, false]);
  });

  it("suggestionWindowStart crosses into the previous year when today is early January", () => {
    expect(suggestionWindowStart("2027-01-03")).toBe("2026-12-28");
  });

  it("suggestionWindowStart crosses into February's last day in a leap year when today is early March", () => {
    expect(suggestionWindowStart("2028-03-05")).toBe("2028-02-28");
  });

  it("suggestionWindowStart returns null when today is not a YYYY-MM-DD date", () => {
    expect(["2026-12-21T00:00:00Z", "2026-13-01", "2026-02-30", "", "x"].map(suggestionWindowStart)).toEqual([null, null, null, null, null]);
  });
});
