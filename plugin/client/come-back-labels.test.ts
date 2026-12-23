// BT-6d/T-0313 (UI-32, UI-33): the one wording of why a task is back, pinned by equality (the orchestrator's ruling R4).
import { describe, expect, it } from "vitest";
import { backLine } from "./come-back-labels";

describe("backLine (UI-33, TSK-19)", () => {
  it.each<[string, Parameters<typeof backLine>[0], string]>([
    ["a reply with a watch names who replied", { reason: "reply", watch: "Northwind" }, "Back: Northwind replied."],
    ["a reply without a watch says a reply came in", { reason: "reply", watch: null }, "Back: a reply came in."],
    ["no reply yet names who has not replied", { reason: "no_reply", watch: "Sam at Contoso" }, "Back: no reply from Sam at Contoso yet."],
    ["a reminder says she asked to see it again", { reason: "reminder", watch: null }, "Back: you asked to see this again."],
  ])("backLine: %s", (_name, back, expected) => {
    expect(backLine(back)).toBe(expected);
  });

  it("backLine keeps a watch that looks like markup or a link as the same plain characters", () => {
    const watch = "[Northwind](javascript:alert(1)) <b>x</b>";
    expect(backLine({ reason: "no_reply", watch })).toBe("Back: no reply from " + watch + " yet.");
  });
});
