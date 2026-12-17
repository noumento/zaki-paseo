// BT-5h/T-0226: shared/style.ts and shared/learning-result.ts import each other. Each module reads the other's values
// only inside functions, so either may load first. This pins that, in a fresh module graph each way round, by loading
// one module first and then parsing a style text through the result's schema. A module that read the other's value
// while loading would throw here (a temporal dead zone error), and the fix is a third module that imports neither.
import { describe, expect, it, vi } from "vitest";

const ENTRY = { section: "People", person: "dana-client", text: "He writes to Dana in French. [e-00000000000a]" };
const BAD = { section: "Sign-offs", person: null, text: "He writes to Dana in French. [e-00000000000a]" };

describe("style.ts and learning-result.ts load in either order", () => {
  it("loading style.ts first, then the result schema parses a style text and refuses an unknown section", async () => {
    vi.resetModules();
    const style = await import("./style");
    const result = await import("./learning-result");
    expect([style.STYLE_LEARNED_SECTIONS.length, result.styleTextSchema.safeParse(ENTRY).success, result.styleTextSchema.safeParse(BAD).success]).toEqual([3, true, false]);
  });

  it("loading learning-result.ts first, then the result schema parses a style text and refuses an unknown section", async () => {
    vi.resetModules();
    const result = await import("./learning-result");
    const style = await import("./style");
    expect([result.styleTextSchema.safeParse(ENTRY).success, result.styleTextSchema.safeParse(BAD).success, style.isStyleSectionText(ENTRY.text)]).toEqual([true, false, true]);
  });
});
