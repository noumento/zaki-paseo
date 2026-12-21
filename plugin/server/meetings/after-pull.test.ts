// BT-6c/T-0301 (MTG-1, MTG-5): what follows a finished calendar pull, against stand-ins for the two runners that finish
// when the test says so, and once against the real prep runner and brief store. Synthetic meetings only; the clock and
// the time zone are the test's.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type BriefRecord, eventFingerprint, meetingKey, meetingRefOf } from "../../shared/calendar";
import { ZAKI_SETTINGS_ID, zakiSettings, zakiSettingsSchema } from "../../shared/settings";
import type { FinishedPull } from "../calendar/run";
import type { PeopleResearchInput, PeopleResearchOutcome } from "../people/run";
import { nodeStoreFs } from "../runs-store";
import { createFakeAgents, createFakeServer, waitResult } from "../testing/fake-paseo";
import { type AfterPullDeps, createAfterPullDeps, createMeetingPreparer, type Current } from "./after-pull";
import { MEETING, type TimedEvent } from "./meeting.fixture";
import { createPrepRunner, type PrepOutcome } from "./run";
import { readStoredBrief, writeBrief } from "./store";

const ZAKI = path.join(os.tmpdir(), "zaki-t0301-not-used");
const SETTINGS = zakiSettingsSchema.parse({});
const PASEO = createFakeAgents().paseo;
const USAGE = { inputTokens: 1200, cachedInputTokens: 0, outputTokens: 300, totalCostUsd: 0.12, contextWindowMaxTokens: 200_000, contextWindowUsedTokens: 1500 };
const NOBODY: PeopleResearchOutcome = { outcome: "skipped", reason: "nobody-to-look-up" };

/** A meeting on 21 December 2026 at `hour` UTC, one hour long; from hour 24 on it is the next day. */
function meeting(id: string, hour: number, over: Partial<TimedEvent> = {}): TimedEvent {
  const start = Date.UTC(2026, 11, 21, hour);
  return { ...MEETING, connector: "alpha", id, start: new Date(start).toISOString(), end: new Date(start + 3_600_000).toISOString(), ...over };
}
const ids = (prefix: string, count: number, from: number, over?: Partial<TimedEvent>) => Array.from({ length: count }, (_, i) => meeting(`${prefix}${i + 1}`, from + i, over));

let clock: Date;
let logs: string[];
let started: string[];
let running: Map<string, (end?: "succeeded" | "failed" | "refused") => void>;
let most: number;
let briefs: Map<string, BriefRecord>;
let researched: PeopleResearchInput[];
let research: (input: PeopleResearchInput) => Promise<PeopleResearchOutcome>;
let current: () => Promise<Current | null>;
let settingsSeen: unknown[];
let waiting: boolean;

beforeEach(() => {
  clock = new Date("2026-12-21T08:00:00.000Z");
  logs = [];
  started = [];
  running = new Map();
  most = 0;
  briefs = new Map();
  researched = [];
  research = async () => NOBODY;
  current = async () => ({ zakiFolder: ZAKI, settings: SETTINGS, connectors: ["alpha", "beta"] });
  settingsSeen = [];
  waiting = false;
});

/** A prep runner that ends a prep only when told, and stores what the real one would. */
const preps: AfterPullDeps["preps"] = {
  prepare: ({ event, settings }) => {
    const meetingRef = meetingRefOf(event);
    const preparedAt = clock.toISOString();
    if (running.has(event.id)) throw new Error("two preps of one meeting at once");
    started.push(event.id);
    settingsSeen.push(settings);
    return new Promise<PrepOutcome>((resolve) => {
      running.set(event.id, (end = "succeeded") => {
        running.delete(event.id);
        const before = briefs.get(meetingKey(meetingRef));
        if (end === "refused") return resolve({ started: false, reason: "refused", cause: "guardrails", message: "secret message" });
        if (end === "succeeded") briefs.set(meetingKey(meetingRef), { schema: 1, meeting: meetingRef, preparedAt, fingerprint: eventFingerprint(event), failedAt: null });
        else briefs.set(meetingKey(meetingRef), { schema: 1, meeting: meetingRef, preparedAt: before?.preparedAt ?? null, fingerprint: before?.fingerprint ?? null, failedAt: preparedAt });
        resolve({ started: true, runId: "20261221T080000Z-00000001", status: end, reason: "secret reason", waitingForAnswer: waiting, usage: null, durationMs: 1 });
      });
      most = Math.max(most, running.size);
    });
  },
};
const create = (over: Partial<AfterPullDeps> = {}) =>
  createMeetingPreparer({
    now: () => clock,
    timeZone: "UTC",
    log: (line) => void logs.push(line),
    readCurrent: () => current(),
    research: { run: (input) => (researched.push(input), research(input)) },
    preps,
    readBrief: async (_folder, ref) => ({ record: briefs.get(meetingKey(ref)) ?? null }),
    ...over,
  });

/** A pull that started `ago` minutes before now and has just finished. */
function pull(events: TimedEvent[], over: { by?: "schedule" | "refresh"; connector?: string; ago?: number; zakiFolder?: string } = {}): FinishedPull {
  return {
    zakiFolder: over.zakiFolder ?? ZAKI,
    settings: SETTINGS,
    connector: over.connector ?? "alpha",
    pull: { runId: "20261221T075900Z-0000000a", startedBy: over.by ?? "schedule", startedAt: new Date(clock.getTime() - (over.ago ?? 1) * 60_000).toISOString(), endedAt: clock.toISOString(), status: "succeeded", dropped: 0 },
    events,
  };
}
const quiet = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const later = (minutes: number) => { clock = new Date(clock.getTime() + minutes * 60_000); };
/** Ends every prep, those it leads to included, and answers with what started since. */
async function drain(end: (id: string) => "succeeded" | "failed" | "refused" = () => "succeeded"): Promise<string[]> {
  const from = started.length;
  await quiet();
  while (running.size > 0) {
    const [id, finish] = [...running][0];
    finish(end(id));
    await quiet();
  }
  return started.slice(from);
}
/** One pull and everything it leads to. */
async function whole(preparer: ReturnType<typeof create>, finished: FinishedPull, end?: Parameters<typeof drain>[0]): Promise<string[]> {
  const done = preparer.afterPull(finished, PASEO);
  const ran = await drain(end);
  await done;
  return ran;
}

describe("which meetings are prepared after a pull (MTG-1)", () => {
  it("the 8 earliest of 10 when none has a brief, and the 2 left out at the next scheduled pull", async () => {
    const preparer = create();
    const ten = ids("m", 10, 9);
    const first = await whole(preparer, pull([...ten].reverse()));
    later(180);
    // 11:00: m1 has ended, m2 to m8 have today's brief.
    expect([first, await whole(preparer, pull(ten))]).toEqual([["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"], ["m9", "m10"]]);
  });
  it("none for a meeting with nobody else, one she declined, or one in three days", async () => {
    const solo = meeting("solo", 9, { attendees: [MEETING.attendees[0]] });
    expect(await whole(create(), pull([solo, meeting("declined", 10, { myResponse: "declined" }), meeting("far", 72), meeting("kept", 11)]))).toEqual(["kept"]);
  });
  it("only tomorrow's when 8 meetings today have ended, on Refresh too", async () => {
    clock = new Date("2026-12-21T18:00:00.000Z");
    expect(await whole(create(), pull([...ids("over", 8, 9), meeting("tomorrow", 33)], { by: "refresh" }))).toEqual(["tomorrow"]);
  });
  it("none at a second scheduled pull when nothing changed, and only the changed one when one did", async () => {
    const preparer = create();
    const two = [meeting("a", 14), meeting("b", 15)];
    await whole(preparer, pull(two));
    later(180);
    const second = await whole(preparer, pull(two));
    later(60);
    expect([second, await whole(preparer, pull([two[0], { ...two[1], location: "Room 9" }]))]).toEqual([[], ["b"]]);
  });
  it("every one again at the first pull of the next day, in her time zone", async () => {
    // Midnight in New York is 05:00 UTC.
    clock = new Date("2026-12-22T04:50:00.000Z");
    const preparer = create({ timeZone: "America/New_York" });
    const two = [meeting("a", 38), meeting("b", 39)];
    await whole(preparer, pull(two));
    later(5);
    const sameDay = await whole(preparer, pull(two));
    later(10);
    expect([sameDay, await whole(preparer, pull(two))]).toEqual([[], ["a", "b"]]);
  });
  it("a failed prep again at the next scheduled pull, never in the same round, its neighbour left alone", async () => {
    const preparer = create();
    const two = [meeting("a", 14), meeting("b", 15)];
    const first = await whole(preparer, pull(two), (id) => (id === "a" ? "failed" : "succeeded"));
    later(180);
    expect([first, await whole(preparer, pull(two))]).toEqual([["a", "b"], ["a"]]);
  });
  it("every one on Refresh, unchanged ones included, once each", async () => {
    const preparer = create();
    const two = [meeting("a", 14), meeting("b", 15)];
    await whole(preparer, pull(two));
    later(5);
    expect(await whole(preparer, pull(two, { by: "refresh" }))).toEqual(["a", "b"]);
  });
  it("on Refresh, those with no brief from today, changed or failed before those only refreshed, each group earliest first", async () => {
    const preparer = create();
    const all = ids("m", 5, 12);
    const four = [all[0], all[1], all[2], all[4]];
    await whole(preparer, pull(four));
    later(5);
    await whole(preparer, pull(four, { by: "refresh" }), (id) => (id === "m5" ? "failed" : "succeeded"));
    later(5);
    expect(await whole(preparer, pull([all[0], all[1], { ...all[2], title: "Moved" }, all[3], all[4]], { by: "refresh" }))).toEqual(["m3", "m4", "m5", "m1", "m2"]);
  });
  it("a meeting that ends while it waits is left out", async () => {
    const done = create().afterPull(pull([meeting("a", 14), meeting("b", 15), meeting("c", 8)].map((one) => (one.id === "c" ? { ...one, start: "2026-12-21T16:00:00.000Z", end: "2026-12-21T16:10:00.000Z" } : one))), PASEO);
    await quiet();
    clock = new Date("2026-12-21T16:10:00.000Z");
    const rest = await drain();
    await done;
    expect([rest, started]).toEqual([[], ["a", "b"]]);
  });
  it("an unanswered question of a prep neither stops nor delays the others, now or at the next pull (ruling)", async () => {
    waiting = true;
    const preparer = create();
    const three = ids("m", 3, 14);
    const first = await whole(preparer, pull(three));
    later(60);
    expect([first, await whole(preparer, pull([...three, meeting("new", 20)]))]).toEqual([["m1", "m2", "m3"], ["new"]]);
  });
});

describe("the limit of 8 and two at once (MTG-1)", () => {
  it("two at once, the next one as soon as one ends", async () => {
    const done = create().afterPull(pull(ids("m", 4, 9)), PASEO);
    await quiet();
    const atFirst = [...started];
    running.get("m2")?.();
    await quiet();
    const then = [...started];
    await drain();
    await done;
    expect([atFirst, then, started.length, most]).toEqual([["m1", "m2"], ["m1", "m2", "m3"], 4, 2]);
  });
  it("8 together for two connectors whose pulls overlapped, also when the second ends after the first's preps", async () => {
    const preparer = create();
    const first = await whole(preparer, pull(ids("a", 6, 9), { ago: 2 }));
    later(10);
    expect([first.length, await whole(preparer, pull(ids("b", 6, 10, { connector: "beta" }), { connector: "beta", ago: 11 }))]).toEqual([6, ["b1", "b2"]]);
  });
  it("chosen from both connectors by start when they finish together", async () => {
    const preparer = create();
    const done = [preparer.afterPull(pull(ids("a", 6, 9)), PASEO), preparer.afterPull(pull(ids("b", 6, 9, { connector: "beta" }), { connector: "beta" }), PASEO)];
    await drain();
    await Promise.all(done);
    expect(started).toEqual(["a1", "b1", "a2", "b2", "a3", "b3", "a4", "b4"]);
  });
  it("a new 8 for a pull that started later", async () => {
    const preparer = create();
    const eight = ids("a", 8, 12);
    await whole(preparer, pull(eight));
    later(10);
    expect((await whole(preparer, pull(eight, { by: "refresh", ago: 5 }))).length).toBe(8);
  });
  it("a prep refused before it started gives its place to another and is not tried again in the round", async () => {
    expect(await whole(create(), pull(ids("m", 10, 9)), (id) => (id === "m1" ? "refused" : "succeeded"))).toEqual(["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9"]);
  });
  it("a prep that breaks its word and rejects holds nothing up", async () => {
    const preparer = create({ preps: { prepare: (input, paseo) => (input.event.id === "m1" ? Promise.reject(new Error("secret error")) : preps.prepare(input, paseo)) } });
    expect([await whole(preparer, pull(ids("m", 3, 12))), logs.at(-1)?.includes("1 refused (error 1)")]).toEqual([["m2", "m3"], true]);
  });
  it("a prep refused after a later pull opened a new 8 adds no ninth to it", async () => {
    const preparer = create();
    const both = [preparer.afterPull(pull([meeting("old", 20)]), PASEO)];
    await quiet();
    later(10);
    both.push(preparer.afterPull(pull(ids("b", 10, 9, { connector: "beta" }), { connector: "beta" }), PASEO));
    await quiet();
    running.get("old")?.("refused");
    await drain();
    await Promise.all(both);
    expect(started).toEqual(["old", "b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8"]);
  });
  it("a new 8 after the clock was set back", async () => {
    const preparer = create();
    clock = new Date("2027-12-21T08:00:00.000Z");
    await whole(preparer, pull(ids("ahead", 8, 24 * 365 + 9)));
    clock = new Date("2026-12-21T08:00:00.000Z");
    expect(await whole(preparer, pull([meeting("a", 14)], { by: "refresh" }))).toEqual(["a"]);
  });
  it("a finished connector's left-out meetings wait for its own next pull, not another connector's", async () => {
    const preparer = create();
    await whole(preparer, pull(ids("a", 10, 9)));
    later(20);
    expect(await whole(preparer, pull([meeting("b1", 20, { connector: "beta" })], { connector: "beta" }))).toEqual(["b1"]);
  });
});

describe("a pull that ends while preps run (MTG-1)", () => {
  it("a Refresh prepares a running meeting once more after it, never twice at once, and the waiting ones once", async () => {
    const preparer = create();
    const three = ids("m", 3, 12);
    const first = preparer.afterPull(pull(three), PASEO);
    await quiet();
    later(2);
    const second = preparer.afterPull(pull(three, { by: "refresh" }), PASEO);
    await quiet();
    const during = [...started];
    await drain();
    await Promise.all([first, second]);
    expect([during, started]).toEqual([["m1", "m2"], ["m1", "m2", "m3", "m1", "m2"]]);
  });
  it("a scheduled pull does not prepare a running meeting again when nothing changed", async () => {
    const preparer = create();
    const both = [preparer.afterPull(pull([meeting("a", 14)]), PASEO)];
    await quiet();
    later(2);
    both.push(preparer.afterPull(pull([meeting("a", 14), meeting("b", 15)]), PASEO));
    await drain();
    await Promise.all(both);
    expect(started).toEqual(["a", "b"]);
  });
  it("what waits is prepared from the newer pull's event", async () => {
    const seen: string[] = [];
    const preparer = create({ preps: { prepare: (input, paseo) => (seen.push(input.event.title), preps.prepare(input, paseo)) } });
    const three = ids("m", 3, 12);
    const both = [preparer.afterPull(pull(three), PASEO)];
    await quiet();
    later(2);
    both.push(preparer.afterPull(pull([three[0], three[1], { ...three[2], title: "Newer" }]), PASEO));
    await drain();
    await Promise.all(both);
    expect(seen).toEqual(["Budget review", "Budget review", "Newer"]);
  });
  it("a new pull that ends while the briefs are being read is the one the next prep starts from", async () => {
    const seen: string[] = [];
    let arrive: (() => void) | null = null;
    const both: Promise<void>[] = [];
    const preparer = create({
      preps: { prepare: (input, paseo) => (seen.push(input.event.title), preps.prepare(input, paseo)) },
      readBrief: async () => {
        arrive?.();
        return { record: null };
      },
    });
    arrive = () => {
      arrive = null;
      both.push(preparer.afterPull(pull([meeting("a", 14, { title: "Newer" })]), PASEO));
    };
    both.push(preparer.afterPull(pull([meeting("a", 14)]), PASEO));
    await drain();
    await Promise.all(both);
    expect(seen).toEqual(["Newer"]);
  });
  it("what a Refresh left out over the limit is still prepared at the next scheduled pull", async () => {
    const preparer = create();
    const ten = ids("m", 10, 12);
    await whole(preparer, pull(ten.slice(0, 5)));
    later(5);
    await whole(preparer, pull(ten.slice(5)));
    later(5);
    const refreshed = await whole(preparer, pull(ten, { by: "refresh" }));
    later(60);
    expect([refreshed.length, await whole(preparer, pull(ten)), await whole(preparer, pull(ten))]).toEqual([8, ["m9", "m10"], []]);
  });
  it("a Refresh prepares a running meeting once more also when its prep ends while a brief is being read", async () => {
    let onRead = async () => {};
    const preparer = create({ readBrief: async (_folder, ref) => {
      if (ref.connector === "beta") await onRead();
      return { record: briefs.get(meetingKey(ref)) ?? null };
    } });
    const a = [meeting("a", 14)];
    const b = pull([meeting("b", 15, { connector: "beta" })], { connector: "beta" });
    await whole(preparer, b);
    later(5);
    const all = [preparer.afterPull(pull(a), PASEO), preparer.afterPull(b, PASEO)];
    await quiet();
    onRead = async () => {
      onRead = async () => {};
      running.get("a")?.();
      await quiet();
    };
    all.push(preparer.afterPull(pull(a, { by: "refresh" }), PASEO));
    let over = false;
    const done = Promise.all(all).then(() => { over = true; });
    // The held read outlasts one drain.
    while (!over) await drain();
    await done;
    expect(started).toEqual(["b", "a", "a"]);
  });
  it("what a Refresh left out is owed no longer once its meeting has left the calendar", async () => {
    const preparer = create();
    const ten = ids("m", 10, 12);
    await whole(preparer, pull(ten.slice(0, 5)));
    later(5);
    await whole(preparer, pull(ten.slice(5)));
    later(5);
    await whole(preparer, pull(ten, { by: "refresh" }));
    later(5);
    const without = await whole(preparer, pull(ten.slice(0, 9)));
    expect([without, await whole(preparer, pull(ten))]).toEqual([["m9"], []]);
  });
  it.each([
    ["is still owed when a newer pull ended meanwhile", ZAKI, ["a", "a", "a"]],
    ["is not owed in another folder", ZAKI + "-2", ["a", "a"]],
  ])("a refresh prep refused before it started %s", async (_name, zakiFolder, expected) => {
    const preparer = create();
    const one = [meeting("a", 14)];
    await whole(preparer, pull(one));
    later(5);
    const both = [preparer.afterPull(pull(one, { by: "refresh" }), PASEO)];
    await quiet();
    later(5);
    current = async () => ({ zakiFolder, settings: SETTINGS, connectors: ["alpha"] });
    both.push(preparer.afterPull(pull(one, { zakiFolder }), PASEO));
    await quiet();
    running.get("a")?.("refused");
    await drain();
    await Promise.all(both);
    expect(started).toEqual(expected);
  });
  it("a Refresh of another folder is owed nothing here", async () => {
    const preparer = create();
    const one = [meeting("a", 14)];
    await whole(preparer, pull(one));
    later(5);
    await whole(preparer, pull(one, { by: "refresh", zakiFolder: ZAKI + "-2" }));
    later(5);
    expect(await whole(preparer, pull(one))).toEqual([]);
  });
  it("a refresh prep refused before it started is still owed at the next scheduled pull", async () => {
    const preparer = create();
    const one = [meeting("a", 14)];
    await whole(preparer, pull(one));
    later(5);
    await whole(preparer, pull(one, { by: "refresh" }), () => "refused");
    later(5);
    expect([await whole(preparer, pull(one)), await whole(preparer, pull(one))]).toEqual([["a"], []]);
  });
});

describe("people research comes first and never blocks (MTG-1, PPL-3)", () => {
  it("no prep starts until it has ended, and it is given every meeting to prepare that has not ended", async () => {
    let end: (outcome: PeopleResearchOutcome) => void = () => {};
    research = () => new Promise((resolve) => (end = resolve));
    briefs.set(meetingKey(meetingRefOf(meeting("has-brief", 15))), { schema: 1, meeting: meetingRefOf(meeting("has-brief", 15)), preparedAt: clock.toISOString(), fingerprint: eventFingerprint(meeting("has-brief", 15)), failedAt: null });
    const done = create().afterPull(pull([meeting("over", 6), meeting("due", 14), meeting("has-brief", 15), meeting("far", 80)]), PASEO);
    await quiet();
    const before = [...started];
    end(NOBODY);
    await drain();
    await done;
    expect([researched.map((input) => [input.zakiFolder, input.meetings.map((one) => one.id)]), before, started]).toEqual([[[ZAKI, ["due", "has-brief"]]], [], ["due"]]);
  });
  it.each([
    ["fails", async (): Promise<PeopleResearchOutcome> => ({ outcome: "failed", runId: "20261221T080000Z-0000000b", reason: "secret reason", usage: null })],
    ["is refused", async (): Promise<PeopleResearchOutcome> => ({ outcome: "refused", message: "secret message" })],
    ["throws", async (): Promise<PeopleResearchOutcome> => { throw new Error("secret error"); }],
  ])("the preps run when it %s", async (_name, answer) => {
    research = answer;
    expect(await whole(create(), pull([meeting("a", 14)]))).toEqual(["a"]);
  });
  it("runs once for each pull, a second connector's during the first's preps included, and before anything new starts", async () => {
    const preparer = create();
    const both = [preparer.afterPull(pull(ids("a", 3, 12)), PASEO)];
    await quiet();
    let end: (outcome: PeopleResearchOutcome) => void = () => {};
    research = () => new Promise((resolve) => (end = resolve));
    both.push(preparer.afterPull(pull([meeting("b", 13, { connector: "beta" })], { connector: "beta" }), PASEO));
    await quiet();
    const lookedUp = researched.length;
    running.get("a1")?.();
    await quiet();
    const during = [...started];
    end(NOBODY);
    await drain();
    await Promise.all(both);
    expect([lookedUp, researched.map((input) => input.meetings.map((one) => one.id)), during, started]).toEqual([2, [["a1", "a2", "a3"], ["b"]], ["a1", "a2"], ["a1", "a2", "b", "a3"]]);
  });
  it("is not asked when there is no meeting to prepare", async () => {
    await whole(create(), pull([meeting("far", 80)]));
    expect(researched).toEqual([]);
  });
});

describe("what is read afresh before each start", () => {
  it("the settings of the moment go to the research and to each prep", async () => {
    const off = zakiSettingsSchema.parse({ webLookup: false });
    current = async () => ({ zakiFolder: ZAKI, settings: off, connectors: ["alpha"] });
    await whole(create(), pull([meeting("a", 14)]));
    expect([researched[0]?.settings, settingsSeen[0]]).toEqual([off, off]);
  });
  it.each([
    ["the settings can no longer be read", null],
    ["the Zaki folder is another one", { zakiFolder: ZAKI + "-2", settings: SETTINGS, connectors: ["alpha"] }],
    ["the connector was switched off", { zakiFolder: ZAKI, settings: SETTINGS, connectors: ["beta"] }],
  ])("nothing more starts when %s", async (_name, next) => {
    const done = create().afterPull(pull(ids("m", 4, 12)), PASEO);
    await quiet();
    current = async () => next;
    await drain();
    await done;
    expect(started).toEqual(["m1", "m2"]);
  });
  it("nothing starts, the research included, when reading them throws", async () => {
    current = async () => { throw new Error("secret error"); };
    await whole(create(), pull([meeting("a", 14)]));
    expect([started, researched]).toEqual([[], []]);
  });
  it("nothing starts after stop, during the research or between preps", async () => {
    const preparer = create();
    const done = preparer.afterPull(pull(ids("m", 4, 12)), PASEO);
    await quiet();
    preparer.stop();
    await done;
    await drain();
    await preparer.afterPull(pull([meeting("late", 14)], { by: "refresh" }), PASEO);
    expect(started).toEqual(["m1", "m2"]);
  });
  it("no research starts when stopped while the settings are read, and no prep when stopped while a brief is read", async () => {
    const early = create();
    current = async () => (early.stop(), { zakiFolder: ZAKI, settings: SETTINGS, connectors: ["alpha"] });
    await whole(early, pull([meeting("a", 14)]));
    const lookedUp = researched.length;
    current = async () => ({ zakiFolder: ZAKI, settings: SETTINGS, connectors: ["alpha"] });
    const late = create({ readBrief: async () => (late.stop(), { record: null }) });
    await whole(late, pull([meeting("a", 14)]));
    expect([lookedUp, researched.length, started]).toEqual([0, 1, []]);
  });
  it("nothing starts when stopped while the research runs", async () => {
    const preparer = create();
    research = async () => (preparer.stop(), NOBODY);
    await whole(preparer, pull([meeting("a", 14)]));
    expect(started).toEqual([]);
  });
});

describe("the log (MTG-6)", () => {
  it("one line of counts by reason, by refusal and over the limit, and one for the research with its cost", async () => {
    research = async () => ({ outcome: "finished", runId: "20261221T080000Z-0000000b", lookedUp: 2, failed: 1, notes: 3, usage: USAGE });
    const preparer = create();
    const all = ids("m", 11, 12);
    await whole(preparer, pull(all.slice(0, 3)));
    later(5);
    await whole(preparer, pull(all.slice(0, 3), { by: "refresh" }), (id) => (id === "m3" ? "failed" : "succeeded"));
    later(5);
    logs = [];
    await whole(preparer, pull([all[0], { ...all[1], title: "Other" }, ...all.slice(2)], { by: "refresh" }), (id) => (id === "m4" ? "refused" : "succeeded"));
    expect(logs).toEqual([
      "zaki-paseo: meetings: people research 20261221T080000Z-0000000b finished: 2 looked up, 1 failed, 3 notes, 1200 input, 300 output tokens, 0.12 USD",
      "zaki-paseo: meetings: after pull 20261221T075900Z-0000000a: 11 to prepare, 8 started (6 no brief from today, 1 changed, 1 failed, 0 refresh), 1 refused (guardrails 1), 2 over the limit",
    ]);
  });
  it.each([
    ["failed", { outcome: "failed", runId: "20261221T080000Z-0000000b", reason: "secret reason", usage: null }, "zaki-paseo: meetings: people research 20261221T080000Z-0000000b failed: usage not known"],
    ["skipped", NOBODY, "zaki-paseo: meetings: people research skipped: nobody-to-look-up"],
    ["refused", { outcome: "refused", message: "secret message" }, "zaki-paseo: meetings: people research refused"],
  ] as [string, PeopleResearchOutcome, string][])("the research line when it is %s", async (_name, outcome, line) => {
    research = async () => outcome;
    await whole(create(), pull([meeting("a", 14)]));
    expect(logs[0]).toBe(line);
  });
  it("never holds a title, a name, an address or an error's own words", async () => {
    research = async () => { throw new Error("secret error"); };
    await whole(create(), pull(ids("m", 3, 12)), (id) => (id === "m1" ? "refused" : "failed"));
    const text = logs.join("\n");
    expect([logs.length, /secret|budget|ana|dana|example|m1/i.test(text)]).toEqual([2, false]);
  });
});

describe("with the real prep runner and store (MTG-5)", () => {
  it("a third prep that fails after two finished leaves both briefs and its own older one, and records its failure", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0301-"));
    try {
      const zaki = path.join(root, "Zaki");
      await mkdir(path.join(zaki, "state"), { recursive: true });
      await writeFile(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: [], rulings: [] }));
      const three = ids("m", 3, 12);
      const YESTERDAY = "2026-12-20T09:00:00.000Z";
      await writeBrief(zaki, { event: three[2], preparedAt: YESTERDAY, brief: { about: "Older.", whosComing: "Ana Cole.", expected: "Nothing.", links: [] }, tasks: [] });
      const agents = createFakeAgents();
      let created = 0;
      const finish = async () => {
        const last = agents.calls.flatMap((call) => (call.op === "create" ? [call.options.prompt ?? ""] : [])).at(-1) ?? "";
        const runId = /^run_id: (\S+)$/m.exec(last)?.[1] ?? "";
        created += 1;
        if (created === 3) return;
        await writeFile(path.join(zaki, "prep-runs", runId, "result.json"), JSON.stringify({ status: "finished", run_id: runId, expected: "Bring the numbers.", about: "New.", whos_coming: "Ana Cole.", links: [], tasks: [] }));
      };
      for (let i = 1; i <= 3; i += 1) agents.script({ onCreate: finish, wait: waitResult(`agent-${i}`, "idle", {}) });
      let run = 0;
      const real = createPrepRunner({
        now: () => clock,
        randomBytes: (count) => Uint8Array.from({ length: count }, (_, i) => (i === count - 1 ? (run += 1) : 0)),
        env: {},
        storeFs: nodeStoreFs,
        timeLimitMs: 600_000,
        timeZone: "UTC",
        log: () => {},
        pause: async () => {},
        checkGuardrails: async () => null,
        prepareWorkFolder: async (_folder, part) => ({ ok: true, folder: path.join(root, "work", part) }),
      });
      current = async () => ({ zakiFolder: zaki, settings: SETTINGS, connectors: ["alpha"] });
      await create({ preps: real, readBrief: readStoredBrief }).afterPull(pull(three, { zakiFolder: zaki }), agents.paseo);
      const stored = await Promise.all(three.map((one) => readStoredBrief(zaki, meetingRefOf(one))));
      const NOW = clock.toISOString();
      expect(stored.map(({ record, brief }) => [record?.preparedAt, record?.failedAt, brief?.about])).toEqual([[NOW, null, "New."], [NOW, null, "New."], [YESTERDAY, NOW, "Older."]]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("the dependencies of the running plugin", () => {
  const withFolder = async (test: (zaki: string, wired: (over?: { ok: false; message: string }) => AfterPullDeps) => Promise<void>) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0301-deps-"));
    try {
      const zaki = path.join(root, "Zaki");
      await mkdir(path.join(zaki, "state"), { recursive: true });
      await writeFile(path.join(zaki, "state", "connectors.json"), JSON.stringify({ schema: 1, switchedOn: ["claude_ai_Alpha"], rulings: [] }));
      const server = createFakeServer();
      const settings = server.registerSettings(zakiSettings);
      server.setSettingsValues(ZAKI_SETTINGS_ID, { folder: zaki, sources: [] });
      await test(zaki, (over) => createAfterPullDeps({ settings, resolveFolder: () => over ?? { ok: true, folder: zaki } }, { run: async () => NOBODY }, preps));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };
  it("a meeting with a kept brief from today, and one of a switched-off connector, start no prep", async () => {
    await withFolder(async (zaki, wired) => {
      const kept = meeting("kept", 14);
      await writeBrief(zaki, { event: kept, preparedAt: clock.toISOString(), brief: { about: "Kept.", whosComing: "Ana Cole.", expected: "Nothing.", links: [] }, tasks: [] });
      const preparer = createMeetingPreparer({ ...wired(), now: () => clock, timeZone: "UTC", log: () => {} });
      const both = [preparer.afterPull(pull([kept, meeting("new", 15)], { zakiFolder: zaki }), PASEO), preparer.afterPull(pull([meeting("off", 16, { connector: "beta" })], { connector: "beta", zakiFolder: zaki }), PASEO)];
      // Real files are read here, so the wait is for the prep itself.
      await vi.waitFor(() => expect(running.size).toBeGreaterThan(0), { timeout: 5000 });
      while (running.size > 0) {
        [...running.values()][0]();
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await Promise.all(both);
      expect(started).toEqual(["new"]);
    });
  });
  it("nothing can be read when the folder cannot be reached or the tool switches are damaged", async () => {
    await withFolder(async (zaki, wired) => {
      const readable = (await wired().readCurrent())?.connectors;
      const unreachable = await wired({ ok: false, message: "secret message" }).readCurrent();
      await writeFile(path.join(zaki, "state", "connectors.json"), "{");
      expect([readable, unreachable, await wired().readCurrent()]).toEqual([["alpha"], null, null]);
    });
  });
});
