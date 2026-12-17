// BT-3/T-0089 (TSK-6, TSK-7; orchestrator ruling): one process-wide chain serialises every change to a
// task file, and a caller that fails never blocks the next one.
import { describe, expect, it } from "vitest";
import { withTaskWriteLock } from "./lock";

/** A promise and the function that settles it, so a test decides when a holder finishes. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

describe("withTaskWriteLock", () => {
  it("withTaskWriteLock runs a second caller only after the first has finished when both arrive together", async () => {
    const events: string[] = [];
    const first = gate();
    const a = withTaskWriteLock(async () => {
      events.push("a start");
      await first.opened;
      events.push("a end");
      return "a";
    });
    const b = withTaskWriteLock(async () => {
      events.push("b start");
      return "b";
    });
    // Let every queued microtask run while the first holder is still waiting.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const whileHeld = [...events];
    first.open();
    expect({ whileHeld, results: await Promise.all([a, b]), events }).toEqual({
      whileHeld: ["a start"],
      results: ["a", "b"],
      events: ["a start", "a end", "b start"],
    });
  });

  it("withTaskWriteLock still runs the next caller when the one before it throws", async () => {
    const failed = withTaskWriteLock(async () => {
      throw new Error("sentinel-failure");
    });
    const next = withTaskWriteLock(async () => "ran");
    await expect(failed).rejects.toThrow("sentinel-failure");
    expect(await next).toBe("ran");
  });

  it("withTaskWriteLock still runs the next caller when the one before it throws synchronously", async () => {
    const failed = withTaskWriteLock((() => {
      throw new Error("sentinel-sync");
    }) as () => Promise<never>);
    const next = withTaskWriteLock(async () => "ran");
    await expect(failed).rejects.toThrow("sentinel-sync");
    expect(await next).toBe("ran");
  });
});
