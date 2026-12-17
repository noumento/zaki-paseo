// BT-2/T-0058 (SCH-6): every handler and hook registered through the capturing slice hands the
// context's Paseo object to the scheduler before it runs, and still gets its own input, context
// and result through unchanged.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { createFakeServer, fakeCreateRequest, fakeHookContext } from "../testing/fake-paseo";
import { capturePaseo } from "./capture";

const probeRpc = defineRpc({ name: "probe.echo", input: z.strictObject({ n: z.number() }), output: z.strictObject({ n: z.number() }) });
const SENTINEL = { agents: { create: async () => ({}) } };

describe("capturePaseo (SCH-6)", () => {
  it("an RPC handler call hands its context's paseo to hold before the handler runs, and passes input, context and result through", async () => {
    const server = createFakeServer();
    const order: string[] = [];
    const held: unknown[] = [];
    const seen: unknown[] = [];
    capturePaseo(server, (paseo) => (order.push("hold"), held.push(paseo))).handle(probeRpc, (input, context) => {
      order.push("handler");
      seen.push(input, context);
      return { n: input.n + 1 };
    });
    const context = { paseo: SENTINEL };
    const handler = server.handlers.get("probe.echo")!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    const result = await handler({ n: 1 }, context);
    expect([result, order, held[0] === SENTINEL, seen[0], seen[1] === context]).toEqual([{ n: 2 }, ["hold", "handler"], true, { n: 1 }, true]);
  });

  it("a hook call hands its context's paseo to hold and passes payload, context and result through", async () => {
    const server = createFakeServer();
    const held: unknown[] = [];
    const request = fakeCreateRequest();
    const context = fakeHookContext();
    const remove = capturePaseo(server, (paseo) => held.push(paseo)).addHook("agent.create.before", async (payload, hookContext) => {
      expect([payload.request === request, hookContext === context]).toEqual([true, true]);
      return { ...payload.request, metadata: { probe: true } };
    });
    const hook = server.hooks[0].handler as unknown as (payload: unknown, context: unknown) => Promise<{ metadata: unknown }>;
    const result = await hook({ request }, context);
    remove();
    expect([held.length, held[0] === context.paseo, result.metadata, server.hooks.length]).toEqual([1, true, { probe: true }, 0]);
  });

  // A hook that throws fails the session Paseo is opening (T-0048, measured), so a failing hold must not reach it.
  it("a hold that throws neither stops the hook nor the handler, nor changes their results", async () => {
    const server = createFakeServer();
    const slice = capturePaseo(server, () => {
      throw new Error("synthetic hold failure");
    });
    slice.handle(probeRpc, (input) => ({ n: input.n + 1 }));
    slice.addHook("agent.create.before", async (payload) => payload.request);
    const handler = server.handlers.get("probe.echo")!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    const hook = server.hooks[0].handler as unknown as (payload: unknown, context: unknown) => Promise<unknown>;
    const request = fakeCreateRequest();
    expect([await handler({ n: 1 }, { paseo: SENTINEL }), (await hook({ request }, fakeHookContext())) === request]).toEqual([{ n: 2 }, true]);
  });

  it("a handler called with no paseo in its context hands nothing that is not there", async () => {
    const server = createFakeServer();
    const held: unknown[] = [];
    capturePaseo(server, (paseo) => held.push(paseo)).handle(probeRpc, (input) => input);
    const handler = server.handlers.get("probe.echo")!.handler as unknown as (input: unknown, context: unknown) => Promise<unknown>;
    await handler({ n: 1 }, {});
    expect(held).toEqual([undefined]);
  });
});
