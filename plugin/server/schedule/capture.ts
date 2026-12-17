// How the scheduler gets Paseo's API object (BT-2/T-0058, SCH-6 and its T-0048 note: "the timer
// gets its Paseo API object from the first hook or RPC handler call after the plugin starts").
// The server entry registers every handler and hook through this slice, which hands the call's
// context.paseo to `hold` before the handler or hook runs. A failing `hold` is swallowed: a hook
// that throws fails the session Paseo is opening (T-0048, measured), and an RPC must not fail
// because of the scheduler.
import type { PluginServerContext } from "@getpaseo/plugin/server";

export type CapturingSlice = Pick<PluginServerContext, "handle" | "addHook">;

type AnyHandler = (input: unknown, context: { paseo?: unknown } | undefined) => unknown;

export function capturePaseo(server: CapturingSlice, hold: (paseo: unknown) => void): CapturingSlice {
  const offer = (context: { paseo?: unknown } | undefined) => {
    try {
      hold(context?.paseo);
    } catch {
      // The scheduler keeps waiting for a usable object; the call goes on unchanged.
    }
  };
  const wrap = (handler: AnyHandler): AnyHandler => (input, context) => {
    offer(context);
    return handler(input, context);
  };
  const handle = (contract: never, handler: AnyHandler) => server.handle(contract, wrap(handler) as never);
  const addHook = (name: never, handler: AnyHandler) => server.addHook(name, wrap(handler) as never);
  return { handle: handle as CapturingSlice["handle"], addHook: addHook as CapturingSlice["addHook"] };
}
