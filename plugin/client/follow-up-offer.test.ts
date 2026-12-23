// BT-6d/T-0316 (UI-36, US-TSK-11): the follow-up offered after Done. Fixture tasks pass the shared task schema and
// move answers pass tasks.move's own output schema, so nothing here is a shape the server cannot send. Days are
// typed by hand, never worked out with the helper under test.
import { describe, expect, it } from "vitest";
import { type Task, type TaskStatus, taskSchema } from "../shared/tasks";
import { tasksMoveRpc, tasksSetAsideRpc, TASK_ACTION_REFUSALS } from "../shared/tasks-rpc";
import { afterDone, followUpInput, followUpOffer, offerShown } from "./follow-up-offer";
import { FOLLOW_UP_LABELS, followUpLine } from "./task-labels";

const NOTE = "sources/gmail/20261203T100000Z-0a1b2c3d/invoice.md";
const OTHER_NOTE = "sources/notion/20261204T100000Z-0a1b2c3e/meeting-notes.md";
const STARTED = "2026-12-21T09:00:00.000Z";
const TODAY = "2026-12-22";

type Source = Task["sources"][number];
const source = (author: string | null, note = NOTE): Source => ({ note, link: "https://mail.example.com/m/1", quote: "Can you send the invoice?", author });

function task(status: TaskStatus, over: Partial<Task> = {}): Task {
  return taskSchema.parse({
    id: "t-000000000001",
    title: "Send the invoice to Northwind",
    status,
    created: "2026-12-03T10:00:00.000Z",
    updated: "2026-12-03T10:00:00.000Z",
    due: null,
    sources: [source("Northwind Ops")],
    related: [],
    session: null,
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "Northwind asked for the invoice.",
    nextStep: "Send it.",
    ...over,
  });
}

const WORKED_DONE = task("done", { started: STARTED, session: "agent-a" });
const moved = (result: unknown) => tasksMoveRpc.output.parse(result);

describe("followUpOffer (UI-36)", () => {
  it("followUpOffer offers next week and the first source's author when Zaki worked on the task", () => {
    expect(followUpOffer(WORKED_DONE, TODAY)).toEqual({ id: "t-000000000001", on: "2026-12-29", watch: "Northwind Ops" });
  });

  it("followUpOffer counts next week across a month and a year end", () => {
    expect([followUpOffer(WORKED_DONE, "2026-12-28")?.on, followUpOffer(WORKED_DONE, "2027-02-25")?.on]).toEqual(["2027-01-04", "2027-03-04"]);
  });

  it("followUpOffer offers nothing when Zaki did not work on the task (no started)", () => {
    expect(followUpOffer(task("done", { session: null }), TODAY)).toBeNull();
  });

  it.each([
    ["no author", [source(null)]],
    ["the unknown author", [source("unknown")]],
    ["an author that is only spaces", [source("   ")]],
    ["a known author on the second source only", [source(null), source("Contoso Billing", OTHER_NOTE)]],
  ])("followUpOffer offers nothing when the first source has %s", (_name, sources) => {
    expect(followUpOffer(task("done", { started: STARTED, sources }), TODAY)).toBeNull();
  });

  it("followUpOffer trims the author it guesses", () => {
    expect(followUpOffer(task("done", { started: STARTED, sources: [source("  Contoso Billing ")] }), TODAY)?.watch).toBe("Contoso Billing");
  });
});

describe("afterDone (UI-36)", () => {
  it("afterDone offers the follow-up from the task the server returned after Done", () => {
    expect(afterDone(moved({ ok: true, task: WORKED_DONE }), TODAY, "t-000000000001")).toEqual({ id: "t-000000000001", on: "2026-12-29", watch: "Northwind Ops" });
  });

  it("afterDone offers nothing when the returned task was never started", () => {
    expect(afterDone(moved({ ok: true, task: task("done") }), TODAY, "t-000000000001")).toBeNull();
  });

  it("afterDone offers nothing when the server refused the move", () => {
    const refused = moved({ ok: false, reason: "move-not-allowed", message: TASK_ACTION_REFUSALS["move-not-allowed"] });
    expect([afterDone(refused, TODAY, "t-000000000001"), afterDone(moved({ ok: false, reason: "not-found" }), TODAY, "t-000000000001")]).toEqual([null, null]);
  });

  it("afterDone offers nothing when she chose another task, or none, before the server answered Done (rt1 S1)", () => {
    const done = moved({ ok: true, task: WORKED_DONE });
    expect([afterDone(done, TODAY, "t-000000000002"), afterDone(done, TODAY, null)]).toEqual([null, null]);
  });
});

describe("offerShown (UI-36)", () => {
  const OFFER = { id: "t-000000000001", on: "2026-12-29", watch: "Northwind Ops" };

  it("offerShown shows the offer on its own task while it is done", () => {
    expect(offerShown(OFFER, WORKED_DONE)).toBe(true);
  });

  it("offerShown hides the offer on another task, on its task once it is no longer done, and when there is none", () => {
    expect([
      offerShown(OFFER, task("done", { id: "t-000000000002", started: STARTED })),
      offerShown(OFFER, task("todo", { started: STARTED })),
      offerShown(null, WORKED_DONE),
    ]).toEqual([false, false, false]);
  });
});

describe("followUpInput (UI-36, TSK-18)", () => {
  it("followUpInput sends exactly the id, the day and the watch, which tasks.set-aside accepts", () => {
    const input = followUpInput({ id: "t-000000000001", on: "2026-12-29", watch: "Northwind Ops" });
    expect([input, tasksSetAsideRpc.input.safeParse(input).success]).toEqual([{ id: "t-000000000001", on: "2026-12-29", watch: "Northwind Ops" }, true]);
  });
});

describe("the follow-up's words (UI-36)", () => {
  it("followUpLine names next week's day and the author", () => {
    expect(followUpLine({ on: "2026-12-29", watch: "Northwind Ops" }, TODAY)).toBe("Bring this back on Tue 29 Dec if Northwind Ops hasn't replied, or sooner if they reply?");
  });

  it("followUpLine adds the year when next week is in another year", () => {
    expect(followUpLine({ on: "2027-01-04", watch: "Contoso Billing" }, "2026-12-28")).toBe("Bring this back on Mon 4 Jan 2027 if Contoso Billing hasn't replied, or sooner if they reply?");
  });

  it("the offer's buttons say Yes, watch for it and No, it's finished", () => {
    expect(FOLLOW_UP_LABELS).toEqual({ yes: "Yes, watch for it", no: "No, it's finished" });
  });
});
