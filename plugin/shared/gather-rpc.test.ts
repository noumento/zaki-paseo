// BT-1/T-0006: the Gather now and latest-run contracts (GTH-2). BT-5b/T-0122: the source is any id in the
// run-folder shape; whether a switched-on connector gives it is the runner's check against the store.
import { describe, expect, it } from "vitest";
import { sourceIdFor } from "./connectors";
import { latestRunRpc, startGatherRpc } from "./gather-rpc";

describe("gather RPC contracts", () => {
  it("startGatherRpc accepts the source id of a connector that is not in the registry (SCH-11)", () => {
    const sources = ["claude_ai_Notion", "claude_ai_Claude_Docs"].map((server) => sourceIdFor(server));
    expect(sources.map((source) => startGatherRpc.input.safeParse({ source }).success)).toEqual([true, true]);
  });

  for (const source of ["Notion", "notion docs", "-notion", "", "a".repeat(41), 7]) {
    it(`startGatherRpc refuses ${JSON.stringify(source)}, which is outside the source-id shape`, () => {
      expect(startGatherRpc.input.safeParse({ source }).success).toBe(false);
    });
  }

  it("startGatherRpc refuses a source written as a path", () => {
    expect(startGatherRpc.input.safeParse({ source: "../state" }).success).toBe(false);
  });

  it("startGatherRpc refuses an input with an unknown field", () => {
    expect(startGatherRpc.input.safeParse({ source: "notion", folder: "/tmp" }).success).toBe(false);
  });

  it("latestRunRpc refuses a source outside the source-id shape and accepts one inside it", () => {
    expect([latestRunRpc.input.safeParse({ source: "../state" }).success, latestRunRpc.input.safeParse({ source: "claude-docs" }).success]).toEqual([false, true]);
  });

  it("the contracts are named gather.start and gather.latest-run", () => {
    expect([startGatherRpc.name, latestRunRpc.name]).toEqual(["gather.start", "gather.latest-run"]);
  });

  it("startGatherRpc output refuses a run id that does not match the run id pattern", () => {
    const output = { ok: true, runId: "../x", alreadyRunning: false };
    expect(startGatherRpc.output.safeParse(output).success).toBe(false);
  });
});
