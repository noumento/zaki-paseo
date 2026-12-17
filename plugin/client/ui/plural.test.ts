// BT-5c/T-0129 (UI-18): every count sentence has the right plural.
import { describe, expect, it } from "vitest";
import { plural } from "./plural";

describe("plural (UI-18)", () => {
  it("plural gives the right form for 0, 1, 2 and 11 when a count is given, and the irregular form when one is named", () => {
    expect([
      plural(0, "task"),
      plural(1, "task"),
      plural(2, "task"),
      // Near-miss: 11 ends in 1 but is plural.
      plural(11, "task"),
      plural(1, "person", "people"),
      plural(2, "person", "people"),
    ]).toEqual(["0 tasks", "1 task", "2 tasks", "11 tasks", "1 person", "2 people"]);
  });
});
