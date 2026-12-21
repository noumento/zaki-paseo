// BT-6c/T-0303 (UI-30): what calendar.start-task takes: which meeting, and her one line.
import { describe, expect, it } from "vitest";
import { calendarStartTaskRpc, taskLineOf } from "./meeting-tasks-rpc";

const meeting = { connector: "outlook", event: "one", occurrence: null };
const line = (text: unknown) => calendarStartTaskRpc.input.safeParse({ meeting, line: text }).data?.line ?? null;

describe("calendar.start-task's input", () => {
  it("takes one line of 1 to 120 characters, without the spaces around it", () => {
    expect([line("Find their latest press"), line("  Find it "), line("#1 priority"), line("a".repeat(120)), line(" " + "a".repeat(120) + " ")]).toEqual(["Find their latest press", "Find it", "#1 priority", "a".repeat(120), "a".repeat(120)]);
  });

  it.each([
    ["nothing", ""],
    ["spaces", "   "],
    ["only # and spaces", "# ##"],
    ["only a zero-width space", "\u200b"],
    ["121 characters", "a".repeat(121)],
    ["a line break inside", "Find it\nand send it"],
    ["a Unicode line separator inside", "Find it\u2028and send it"],
    ["a control character", "Find\u0007 it"],
    ["a direction override", "Find\u202e it"],
    ["no text", 7],
  ])("refuses %s", (_what, text) => {
    expect([line(text), line("Find it")]).toEqual([null, "Find it"]);
  });

  it("refuses a title or date for the meeting, and any other key", () => {
    const sent = [{ meeting }, { meeting: { ...meeting, title: "Forged", date: "2026-12-22" } }, { meeting, id: "t-0123456789ab" }];
    expect(sent.map((input) => calendarStartTaskRpc.input.safeParse({ line: "Find it", ...input }).success)).toEqual([true, false, false]);
  });

  it("taskLineOf makes what she pasted one line", () => {
    expect([taskLineOf("  Find\r\n their\tpress\u202e "), taskLineOf(" \n "), taskLineOf("Find \u202e it")]).toEqual(["Find their press", "", "Find it"]);
  });
});
