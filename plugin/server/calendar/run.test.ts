// BT-6c/T-0295 (CAL-1, CAL-2, CAL-3): calendar pulls end to end against the typed Paseo fake, a temporary Zaki folder and
// a temporary app-data folder. Synthetic connectors, people and events only. The fake session writes its events file when
// it is created. The clock is fixed and the time zone is passed, so nothing depends on the machine.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { calendarRefreshRpc, type CalendarEvent, meetingKey, meetingRefOf, meetingsToPrepare, type StoredCalendar } from "../../shared/calendar";
import { type ConnectorAsk, CONNECTORS_UNREADABLE } from "../../shared/connectors";
import { zakiSettingsSchema, type ZakiSettings } from "../../shared/settings";
import type { PermissionRequest } from "../permission-checks";
import { nodeStoreFs } from "../runs-store";
import { CLAUDE_SETTINGS_PATH } from "../templates/claude-settings";
import { TEMPLATES } from "../templates/registry";
import { createFakeAgents, createFakeServer, type FakeAgents, type FakeAgentScript, fakePermissionRequest, waitResult } from "../testing/fake-paseo";
import { localDate } from "../today/read";
import { appDataFor, prepareWorkFolder, workFolderFor } from "../work-folder";
import { CALENDAR_GUARDRAIL_PATHS, CALENDAR_TIME_LIMIT_MS, type CalendarRunner, type CalendarRunnerDeps, createCalendarDeps, createCalendarRunner, eventsFileName, type FinishedPull, registerCalendarRpcs } from "./run";
import { readStoredCalendar } from "./store";

const NOW = new Date("2026-12-21T22:30:00.000Z"); // 22 December in Kyiv, still the 21st in UTC
const ZONE = "Europe/Kyiv";
const ALPHA = "claude_ai_Alpha";
const BETA = "claude_ai_Beta_Mail";
const LIST = `mcp__${ALPHA}__list_events`;

let root: string;
let zaki: string;
let appData: string;
let clock: Date;
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "zaki-t0295-run-")));
  zaki = path.join(root, "Zaki");
  appData = path.join(root, "AppData");
  clock = new Date(NOW);
  await mkdir(path.join(zaki, "state"), { recursive: true });
  await switchOn(ALPHA);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const state = (name: string) => path.join(zaki, "state", name);
const switchOn = (...servers: string[]) =>
  writeFile(state("connectors.json"), JSON.stringify({ schema: 1, switchedOn: servers, rulings: [{ tool: LIST, answer: "allow", at: NOW.toISOString() }, { tool: `mcp__${ALPHA}__read_rooms`, answer: "never", at: NOW.toISOString() }] }));

const given = (over: Record<string, unknown> = {}) => ({
  id: "ev-1",
  recurring: false,
  title: "Kitchen review",
  allDay: false,
  start: "2026-12-22T11:00:00+02:00",
  end: "2026-12-22T12:00:00+02:00",
  cancelled: false,
  myResponse: "accepted",
  organiser: { name: "Ann Fox", email: "ann@example.com" },
  attendees: [
    { name: "Mia Stone", email: "mia@example.com", response: "accepted", me: true },
    { name: "Ann Fox", email: "ann@example.com", response: "accepted", me: false },
  ],
  location: null,
  joinLink: null,
  description: null,
  ...over,
});

interface Harness {
  runner: CalendarRunner;
  agents: FakeAgents;
  logs: string[];
  finished: FinishedPull[];
}
function harness(over: Partial<CalendarRunnerDeps> = {}): Harness {
  const agents = createFakeAgents();
  const logs: string[] = [];
  const finished: FinishedPull[] = [];
  const settings: ZakiSettings = zakiSettingsSchema.parse({});
  let ids = 0;
  const runner = createCalendarRunner({
    readSettings: async () => ({ ok: true, settings }),
    resolveFolder: () => ({ ok: true, folder: zaki }),
    checkGuardrails: async () => null,
    prepareWorkFolder: (folder, part) => prepareWorkFolder({ zakiFolder: folder, appData, job: "calendar", part, title: "The calendar read", log: () => {} }),
    now: () => clock,
    randomBytes: (count) => Uint8Array.from({ length: count }, (_, i) => (i === count - 1 ? ++ids : 0)),
    env: {},
    store: { fs: nodeStoreFs, now: () => clock },
    timeLimitMs: CALENDAR_TIME_LIMIT_MS,
    log: (line) => void logs.push(line),
    pause: async () => {},
    timeZone: ZONE,
    afterPull: async (pull) => void finished.push(pull),
    ...over,
  });
  return { runner, agents, logs, finished };
}

const eventsPath = (connector: string) => path.join(workFolderFor(appData, "calendar", TEMPLATES, connector), eventsFileName(connector));
/** The run id of the last session created, read from its prompt as the session would. */
function lastRunId(agents: FakeAgents): string {
  const created = agents.calls.filter((call) => call.op === "create").at(-1);
  return (created?.op === "create" && /^run_id: (.+)$/m.exec(created.options.prompt ?? "")?.[1]) || "(none)";
}
type Body = Record<string, unknown> | string;
/** A session that writes `body` (its run id added) as the connector's events file when it starts, then ends its turn. */
function writes(h: Harness, body: Body, over: FakeAgentScript = {}, connector = "alpha") {
  const text = () => (typeof body === "string" ? body : JSON.stringify({ run_id: lastRunId(h.agents), ...body }));
  h.agents.script({ onCreate: () => writeFile(eventsPath(connector), text()), wait: waitResult("agent-x", "idle"), ...over, ...(over.wait === undefined ? {} : { wait: over.wait }) });
}
/** waitResult names the session it was made for; the fake numbers sessions from 1. */
const idle = (n: number) => waitResult(`agent-${n}`, "idle");
const asks = (n: number, ...requests: PermissionRequest[]) => waitResult(`agent-${n}`, "permission", { pendingPermissions: requests });

async function pull(h: Harness, startedBy: "schedule" | "refresh" = "schedule", connector = "alpha") {
  const started = await h.runner.startPull(connector, startedBy, h.agents.paseo);
  await h.runner.settled(connector);
  return started;
}
async function stored(connector = "alpha"): Promise<StoredCalendar> {
  const read = await readStoredCalendar(zaki, connector);
  if (read.status !== "valid") throw new Error("stored calendar is " + read.status);
  return read.value;
}
const statusOf = async () => [(await stored()).lastPull?.status, (await stored()).readAt, (await stored()).events.map((event) => event.title)];
const GOOD = { status: "finished", events: [given()] };

/** One good pull an hour ago, so a later pull that fails has something to keep. */
async function withGoodPull(h: Harness): Promise<string> {
  writes(h, GOOD);
  await pull(h);
  const readAt = clock.toISOString();
  clock = new Date(clock.getTime() + 60 * 60 * 1000);
  return readAt;
}

describe("a pull that succeeds (CAL-1, CAL-2)", () => {
  it("a pull stores the checked events, when they were read and how it ended", async () => {
    const h = harness();
    writes(h, { status: "finished", events: [given(), { id: 7 }] });
    const started = await pull(h);
    const value = await stored();
    expect([started, value.readAt, value.lastPull, value.events.map((event) => [event.connector, event.id, event.start])]).toEqual([
      { outcome: "started" },
      "2026-12-21T22:30:00.000Z",
      { runId: "20261221T223000Z-00000001", startedBy: "schedule", startedAt: "2026-12-21T22:30:00.000Z", endedAt: "2026-12-21T22:30:00.000Z", status: "succeeded", dropped: 1 },
      [["alpha", "ev-1", "2026-12-22T09:00:00.000Z"]],
    ]);
  });

  it("a pull asks for the 22 days around her local today, not the UTC date", async () => {
    const h = harness();
    writes(h, GOOD);
    await pull(h);
    const created = h.agents.calls.find((call) => call.op === "create");
    const prompt = (created?.op === "create" && created.options.prompt) || "";
    expect(prompt.split("\n").slice(3)).toEqual(["events_file: " + eventsPath("alpha"), "first_day: 2026-12-15", "last_day: 2027-01-05", "time_zone: Europe/Kyiv", "description_days: 2026-12-22, 2026-12-23"]);
  });

  it("a pull replaces the events stored before", async () => {
    const h = harness();
    await withGoodPull(h);
    writes(h, { status: "finished", events: [given({ id: "ev-2", title: "Budget" })] });
    await pull(h);
    expect(await statusOf()).toEqual(["succeeded", "2026-12-21T23:30:00.000Z", ["Budget"]]);
  });

  it("a series the second pull forgot to mark as repeating keeps the same meeting key (T-0294 review ruling)", async () => {
    const h = harness();
    const keys: string[][] = [];
    for (const recurring of [true, undefined]) {
      writes(h, { status: "finished", events: [given({ recurring })] });
      await pull(h);
      keys.push((await stored()).events.map((event) => meetingKey(meetingRefOf(event))));
    }
    expect(keys).toEqual([['["alpha","ev-1","2026-12-22"]'], ['["alpha","ev-1","2026-12-22"]']]);
  });

  it("a meeting first read with no description is prepared the day it enters the two days, whatever its description then (ruling C1)", async () => {
    const h = harness();
    const later = { start: "2026-12-24T11:00:00+02:00", end: "2026-12-24T12:00:00+02:00" };
    const picked: (string | null)[][] = [];
    for (const description of [null, "Bring the plan."]) {
      writes(h, { status: "finished", events: [given({ ...later, description })] });
      await pull(h);
      const dateOf = (at: Date) => localDate(at, ZONE);
      picked.push(meetingsToPrepare((await stored()).events, { today: dateOf(clock), dateOf }).map((event) => event.description));
      clock = new Date(clock.getTime() + 24 * 60 * 60 * 1000);
    }
    expect(picked).toEqual([[], ["Bring the plan."]]);
  });

  it("a pull removes its events file and any left by an earlier run, and adds only the stored calendar to the Zaki folder", async () => {
    const h = harness();
    await prepareWorkFolder({ zakiFolder: zaki, appData, job: "calendar", part: "alpha", title: "x", log: () => {} });
    await writeFile(eventsPath("alpha"), "left over");
    let atStart = true;
    writes(h, GOOD, {});
    const inner = h.agents.paseo.agents.create;
    h.agents.paseo.agents.create = async (options) => ((atStart = existsSync(eventsPath("alpha"))), inner(options));
    await pull(h);
    expect([atStart, existsSync(eventsPath("alpha")), readdirSync(zaki), readdirSync(path.join(zaki, "state")).sort()]).toEqual([false, false, ["state"], ["calendar-alpha.json", "connectors.json"]]);
  });

  it("a pull logs how long it took, what it read and its usage, and no event text", async () => {
    const h = harness();
    writes(h, GOOD, { wait: waitResult("agent-1", "idle", { lastUsage: { totalCostUsd: 0.12 } }) });
    await pull(h);
    expect(h.logs).toEqual(['zaki-paseo: calendar: alpha pull 20261221T223000Z-00000001 succeeded after 0 s, started by schedule, 1 events, 0 dropped, usage {"totalCostUsd":0.12}']);
  });
});

describe("a pull that fails keeps the last good events (CAL-2)", () => {
  it.each([
    ["is not JSON", "Kitchen review"],
    ["is still marked writing", { status: "writing", events: [given()] }],
    ["names another run", { status: "finished", run_id: "20261201T000000Z-00000009", events: [given()] }],
    ["holds no usable event", { status: "finished", events: [{ id: 1 }] }],
    ["says no calendar, though this one was read before (ruling C2)", { status: "no_calendar" }],
  ] as [string, Body][])("a pull whose file %s fails, and only its last pull changes", async (_label, body) => {
    const h = harness();
    const readAt = await withGoodPull(h);
    writes(h, body);
    await pull(h);
    expect([await statusOf(), h.finished.length]).toEqual([["failed", readAt, ["Kitchen review"]], 1]);
  });

  it("a pull whose session wrote no file, or a file with a second name, fails", async () => {
    const h = harness();
    const readAt = await withGoodPull(h);
    h.agents.script({ wait: idle(2) });
    await pull(h);
    const none = await statusOf();
    await writeFile(path.join(root, "planted.json"), "{}");
    h.agents.script({ onCreate: () => link(path.join(root, "planted.json"), eventsPath("alpha")), wait: idle(3) });
    await pull(h);
    expect([none, await statusOf(), existsSync(path.join(root, "planted.json"))]).toEqual([["failed", readAt, ["Kitchen review"]], ["failed", readAt, ["Kitchen review"]], true]);
  });

  it("a pull whose finished file is over 1 MiB fails", async () => {
    const h = harness();
    const readAt = await withGoodPull(h);
    h.agents.script({ onCreate: () => writeFile(eventsPath("alpha"), JSON.stringify({ run_id: lastRunId(h.agents), ...GOOD }) + " ".repeat(1024 * 1024)), wait: idle(2) });
    await pull(h);
    expect([await statusOf(), h.finished.length]).toEqual([["failed", readAt, ["Kitchen review"]], 1]);
  });

  // The three looks at the file, each faulted alone. Windows cannot refuse a link as it opens it, so there the first is what does.
  it.each([
    ["is a link when it is looked up", { lstat: async () => ({ isFile: () => false, nlink: 1 }) }],
    ["has a second name when it is opened", { readFileNoFollow: async (file: string, max: number) => ({ ...(await nodeStoreFs.readFileNoFollow(file, max)), nlink: 2 }) }],
    ["is in a folder that was swapped for another", { realpath: async () => path.join(root, "elsewhere") }],
  ])("a pull whose events file %s fails", async (_label, fault) => {
    let on = false;
    const isOurs = (file: string) => on && file.startsWith(workFolderFor(appData, "calendar", TEMPLATES, "alpha"));
    const wrap = <A extends [string, ...never[]], R>(real: (...args: A) => R, faulty: ((...args: A) => R) | undefined) => (...args: A) => (faulty !== undefined && isOurs(args[0]) ? faulty(...args) : real(...args));
    const faults = fault as Partial<typeof nodeStoreFs>;
    const fs = { ...nodeStoreFs, lstat: wrap(nodeStoreFs.lstat, faults.lstat), readFileNoFollow: wrap(nodeStoreFs.readFileNoFollow, faults.readFileNoFollow), realpath: wrap(nodeStoreFs.realpath, faults.realpath) };
    const h = harness({ store: { fs, now: () => clock } });
    const readAt = await withGoodPull(h);
    h.agents.script({ onCreate: async () => (await writeFile(eventsPath("alpha"), JSON.stringify({ run_id: lastRunId(h.agents), ...GOOD })), void (on = true)), wait: idle(2) });
    await pull(h);
    expect([await statusOf(), h.finished.length]).toEqual([["failed", readAt, ["Kitchen review"]], 1]);
  });

  it("a pull whose session cannot be created is refused, stored as failed and not running", async () => {
    const h = harness();
    const readAt = await withGoodPull(h);
    h.agents.script({ createThrows: new Error("SENTINEL") });
    const started = await pull(h);
    expect([started, await statusOf(), h.runner.isReading("alpha"), h.runner.lastStarted("alpha")]).toEqual([{ outcome: "refused", message: "The calendar read did not start: Paseo could not start it. Try again." }, ["failed", readAt, ["Kitchen review"]], false, clock.getTime()]);
  });

  it("a session's own error text stays out of the pull's log line", async () => {
    const h = harness();
    h.agents.script({ wait: waitResult("agent-1", "error", { error: "SENTINEL from an invite" }) });
    await pull(h);
    expect(h.logs).toEqual(["zaki-paseo: calendar: alpha pull 20261221T223000Z-00000001 failed after 0 s, started by schedule, 0 events, 0 dropped, usage null: the session ended with an error"]);
  });

  it("a pull past its time limit fails", async () => {
    const h = harness();
    const readAt = await withGoodPull(h);
    writes(h, GOOD, { wait: waitResult("agent-2", "timeout") });
    await pull(h);
    const waits = h.agents.calls.filter((call) => call.op === "waitForFinish").map((call) => call.op === "waitForFinish" && call.timeoutMs);
    expect([await statusOf(), waits.at(-1)]).toEqual([["failed", readAt, ["Kitchen review"]], 15 * 60 * 1000]);
  });

  it("a pull whose good events cannot be saved is stored as failed, with the events from before", async () => {
    let refuse = false;
    const fs = { ...nodeStoreFs, writeFile: async (file: string, data: string) => (refuse && data.includes("Budget") ? Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" })) : nodeStoreFs.writeFile(file, data)) };
    const h = harness({ store: { fs, now: () => clock } });
    const readAt = await withGoodPull(h);
    refuse = true;
    writes(h, { status: "finished", events: [given({ title: "Budget" })] });
    await pull(h);
    expect([await statusOf(), h.finished.length, h.runner.isReading("alpha")]).toEqual([["failed", readAt, ["Kitchen review"]], 1, false]);
  });

  it("a stored calendar it cannot read is left alone by a failed pull and replaced by a good one", async () => {
    await writeFile(state("calendar-alpha.json"), "{broken");
    const h = harness();
    writes(h, "not json");
    await pull(h);
    const after = readFileSync(state("calendar-alpha.json"), "utf8");
    writes(h, GOOD);
    await pull(h);
    expect([after, (await stored()).events.length]).toEqual(["{broken", 1]);
  });
});

describe("no calendar, not ruled on, or refused (CAL-3, SRC-8, ruling C2)", () => {
  const never = fakePermissionRequest(`mcp__${ALPHA}__read_rooms`);

  it("a connector never read that has no calendar is marked no calendar, also after a tool she ruled never was refused", async () => {
    const h = harness();
    writes(h, { status: "no_calendar" });
    await pull(h);
    const plain = await statusOf();
    await rm(state("calendar-alpha.json"));
    writes(h, { status: "no_calendar" }, { wait: [asks(2, never), idle(2)] });
    await pull(h);
    expect([plain, await statusOf(), h.finished]).toEqual([["no_calendar", null, []], ["no_calendar", null, []], []]);
  });

  it("a tool with no ruling is recorded as an ask of the calendar and fails the pull, never no calendar", async () => {
    const h = harness();
    writes(h, { status: "no_calendar" }, { wait: [asks(1, fakePermissionRequest(`mcp__${ALPHA}__find_events`))] });
    await pull(h);
    const { asks: kept } = JSON.parse(await readFile(state("connector-asks.json"), "utf8")) as { asks: ConnectorAsk[] };
    const answers = h.agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [call.response.behavior] : []));
    expect([(await stored()).lastPull?.status, kept.map((ask) => [ask.tool, ask.server, ask.job]), answers]).toEqual(["failed", [[`mcp__${ALPHA}__find_events`, ALPHA, "calendar"]], ["deny"]]);
  });

  // rt1 S2: the runner, not only the judge, limits a pull to its own connector.
  it("a pull is refused a tool she allowed on another switched-on connector, and approved for its own", async () => {
    const other = `mcp__${BETA}__list_events`;
    const at = NOW.toISOString();
    await writeFile(state("connectors.json"), JSON.stringify({ schema: 1, switchedOn: [ALPHA, BETA], rulings: [{ tool: LIST, answer: "allow", at }, { tool: other, answer: "allow", at }] }));
    const h = harness();
    writes(h, GOOD, { wait: [asks(1, fakePermissionRequest(other), fakePermissionRequest(LIST)), idle(1)] });
    await pull(h);
    const answers = h.agents.calls.flatMap((call) => (call.op === "respondToPermission" ? [[call.requestId, call.response.behavior]] : []));
    expect(answers).toEqual([["permission-" + other, "deny"], ["permission-" + LIST, "allow"]]);
  });
});

describe("starting a pull (CAL-3, SCH-2)", () => {
  it("a pull is refused, with no session and nothing stored, when a check before it refuses", async () => {
    const messages = [];
    for (const over of [
      { readSettings: async () => ({ ok: false as const, message: "SETTINGS" }) },
      { resolveFolder: () => ({ ok: false as const, message: "FOLDER" }) },
      { checkGuardrails: async () => "GUARDRAIL" },
      { prepareWorkFolder: async () => ({ ok: false as const, message: "WORK" }) },
      { env: { ANTHROPIC_API_KEY: "SENTINEL-KEY" } },
    ]) {
      const h = harness(over);
      const started = await pull(h, "refresh");
      messages.push([started.outcome === "refused" && started.message.replace(/ANTHROPIC.*/, "KEY"), h.agents.calls.length, h.runner.lastStarted("alpha")]);
    }
    const h = harness();
    const off = await pull(h, "schedule", "beta-mail");
    expect([messages, off, existsSync(state("calendar-alpha.json"))]).toEqual([
      [["SETTINGS", 0, null], ["FOLDER", 0, null], ["GUARDRAIL", 0, null], ["WORK", 0, null], ["Zaki can't start this job because KEY", 0, null]],
      { outcome: "refused", message: "This tool is switched off. Switch it on in How Zaki keeps up, then try again." },
      false,
    ]);
  });

  it("two starts at once for one connector make one session, and another connector's pull runs beside it", async () => {
    await switchOn(ALPHA, BETA);
    const h = harness();
    writes(h, GOOD, { wait: "pending" });
    const both = await Promise.all([h.runner.startPull("alpha", "schedule", h.agents.paseo), h.runner.startPull("alpha", "schedule", h.agents.paseo)]);
    writes(h, GOOD, { wait: "pending" }, "beta-mail");
    const other = await h.runner.startPull("beta-mail", "schedule", h.agents.paseo);
    const reading = [h.runner.isReading("alpha"), h.runner.isReading("beta-mail"), h.agents.count("create")];
    h.agents.finish("agent-1", idle(1));
    h.agents.finish("agent-2", idle(2));
    await Promise.all([h.runner.settled("alpha"), h.runner.settled("beta-mail")]);
    expect([both, other, reading, h.runner.isReading("alpha"), (await stored()).lastPull?.startedBy, (await stored("beta-mail")).events.map((event) => event.connector)]).toEqual([
      [{ outcome: "started" }, { outcome: "joined" }],
      { outcome: "started" },
      [true, true, 2],
      false,
      "schedule",
      ["beta-mail"],
    ]);
  });
});

describe("each connector's pull has a work folder of its own (rt1 S3)", () => {
  it("while two pulls run, neither session's working folder holds the other's events file", async () => {
    await switchOn(ALPHA, BETA);
    const h = harness();
    writes(h, GOOD, { wait: "pending" });
    await h.runner.startPull("alpha", "schedule", h.agents.paseo);
    writes(h, GOOD, { wait: "pending" }, "beta-mail");
    await h.runner.startPull("beta-mail", "schedule", h.agents.paseo);
    const held = h.agents.calls.flatMap((call) => (call.op === "create" ? [readdirSync(call.options.cwd ?? "").sort()] : []));
    h.agents.finish("agent-1", idle(1));
    h.agents.finish("agent-2", idle(2));
    await Promise.all([h.runner.settled("alpha"), h.runner.settled("beta-mail")]);
    expect(held).toEqual([[".claude", "events-alpha.json"], [".claude", "events-beta-mail.json"]]);
  });
});

// rt1 N1 and rt2 S1: an empty list over stored events is believed only right after another one that was refused.
describe("a pull that lists nothing (CAL-3)", () => {
  const nothing = async (h: Harness, n: number, events: unknown[] = []) => {
    writes(h, { status: "finished", events }, { wait: [asks(n, fakePermissionRequest(LIST)), idle(n)] });
    await pull(h);
    return statusOf();
  };
  const OTHER_FAILURES: [string, Body, (n: number) => FakeAgentScript][] = [
    ["timed out", GOOD, (n) => ({ wait: waitResult(`agent-${n}`, "timeout") })],
    ["said no calendar", { status: "no_calendar" }, (n) => ({ wait: idle(n) })],
    ["wrote a file that is not JSON", "Kitchen review", (n) => ({ wait: idle(n) })],
  ];

  it.each(OTHER_FAILURES)("an empty list after a pull that %s is not believed, and the events stay", async (_label, body, script) => {
    const h = harness();
    const readAt = await withGoodPull(h);
    writes(h, body, script(2));
    await pull(h);
    expect([await statusOf(), await nothing(h, 3)]).toEqual([["failed", readAt, ["Kitchen review"]], ["failed", readAt, ["Kitchen review"]]]);
  });

  it.each(OTHER_FAILURES)("a refused empty list no longer counts once a pull %s after it", async (_label, body, script) => {
    const h = harness();
    const readAt = await withGoodPull(h);
    const first = await nothing(h, 2);
    writes(h, body, script(3));
    await pull(h);
    expect([first, await nothing(h, 4)]).toEqual([["failed", readAt, ["Kitchen review"]], ["failed", readAt, ["Kitchen review"]]]);
  });

  it("a refused empty list no longer counts once a pull read events after it", async () => {
    const h = harness();
    await withGoodPull(h);
    await nothing(h, 2);
    const good = await nothing(h, 3, [given()]);
    expect([good, await nothing(h, 4)]).toEqual([["succeeded", clock.toISOString(), ["Kitchen review"]], ["failed", clock.toISOString(), ["Kitchen review"]]]);
  });

  it("one connector's refused empty list does not count for another connector", async () => {
    const betaList = `mcp__${BETA}__list_events`;
    await writeFile(state("connectors.json"), JSON.stringify({ schema: 1, switchedOn: [ALPHA, BETA], rulings: [LIST, betaList].map((tool) => ({ tool, answer: "allow", at: NOW.toISOString() })) }));
    const h = harness();
    await withGoodPull(h);
    writes(h, GOOD, { wait: idle(2) }, "beta-mail");
    await pull(h, "schedule", "beta-mail");
    const alpha = await nothing(h, 3);
    writes(h, { status: "finished", events: [] }, { wait: [asks(4, fakePermissionRequest(betaList)), idle(4)] }, "beta-mail");
    await pull(h, "schedule", "beta-mail");
    const beta = await stored("beta-mail");
    expect([alpha[0], beta.lastPull?.status, beta.events.length]).toEqual(["failed", "failed", 1]);
  });

  it("after a restart a refused empty list is not remembered, so the next empty one is refused once more", async () => {
    const before = harness();
    const readAt = await withGoodPull(before);
    await nothing(before, 2);
    const h = harness();
    expect([await nothing(h, 1), await nothing(h, 2)]).toEqual([["failed", readAt, ["Kitchen review"]], ["succeeded", clock.toISOString(), []]]);
  });

  it("an empty list right after a read with events fails and keeps them; an empty one after that is believed", async () => {
    const h = harness();
    const readAt = await withGoodPull(h);
    expect([await nothing(h, 2), await nothing(h, 3), h.logs.filter((line) => line.includes("the session listed no events, though the last read had some")).length]).toEqual([["failed", readAt, ["Kitchen review"]], ["succeeded", clock.toISOString(), []], 1]);
  });

  it("an empty first read fails when no connector tool was approved, so nobody read the calendar", async () => {
    const h = harness();
    writes(h, { status: "finished", events: [] });
    await pull(h);
    expect(await statusOf()).toEqual(["failed", null, []]);
  });

  it("an empty first read, an empty read after an empty one, and a shorter list all succeed", async () => {
    const h = harness();
    const empty = [await nothing(h, 1), await nothing(h, 2)];
    writes(h, { status: "finished", events: [given(), given({ id: "ev-2", title: "Budget" })] });
    await pull(h);
    expect([empty.map(([status]) => status), await nothing(h, 4, [given()])]).toEqual([["succeeded", "succeeded"], ["succeeded", clock.toISOString(), ["Kitchen review"]]]);
  });
});

describe("calendar.refresh (CAL-3, the ruling at the end of Part R)", () => {
  it("refresh starts a pull for each switched-on connector, stored as started by Refresh, and one refusal does not stop the others", async () => {
    await switchOn(BETA, ALPHA);
    const h = harness();
    writes(h, GOOD);
    const create = h.agents.paseo.agents.create;
    h.agents.paseo.agents.create = async (options) => ((options.prompt ?? "").includes(`server: ${BETA}`) ? Promise.reject(new Error("no")) : create(options));
    const answer = await h.runner.refresh({}, h.agents.paseo);
    await Promise.all([h.runner.settled("alpha"), h.runner.settled("beta-mail")]);
    expect([answer, calendarRefreshRpc.output.safeParse(answer).success, (await stored()).lastPull?.startedBy, h.finished.map((one) => [one.connector, one.pull.startedBy])]).toEqual([
      { ok: true, pulls: [{ connector: "beta-mail", outcome: "refused", message: "The calendar read did not start: Paseo could not start it. Try again." }, { connector: "alpha", outcome: "started" }] },
      true,
      "refresh",
      [["alpha", "refresh"]],
    ]);
  });

  it("a Refresh during a scheduled pull starts no second session and marks the running one", async () => {
    const h = harness();
    writes(h, GOOD, { wait: "pending" });
    await h.runner.startPull("alpha", "schedule", h.agents.paseo);
    const answer = await h.runner.refresh({}, h.agents.paseo);
    h.agents.finish("agent-1", idle(1));
    await h.runner.settled("alpha");
    expect([answer, h.agents.count("create"), (await stored()).lastPull?.startedBy, h.finished.map((one) => one.pull.startedBy)]).toEqual([{ ok: true, pulls: [{ connector: "alpha", outcome: "joined" }] }, 1, "refresh", ["refresh"]]);
  });

  it("a Refresh pressed while the pull is being saved is not lost", async () => {
    let pressed: Promise<unknown> | null = null;
    const subject: { h?: Harness } = {};
    const fs = {
      ...nodeStoreFs,
      rename: async (from: string, to: string) => {
        if (to.endsWith("calendar-alpha.json") && pressed === null && subject.h) pressed = subject.h.runner.startPull("alpha", "refresh", subject.h.agents.paseo);
        await nodeStoreFs.rename(from, to);
      },
    };
    const h = harness({ store: { fs, now: () => clock } });
    subject.h = h;
    writes(h, GOOD);
    await pull(h);
    expect([await pressed, h.agents.count("create"), (await stored()).lastPull?.startedBy, h.finished.map((one) => one.pull.startedBy)]).toEqual([{ outcome: "joined" }, 1, "refresh", ["refresh"]]);
  });

  it("a Refresh pulls a connector marked no calendar again", async () => {
    const h = harness();
    writes(h, { status: "no_calendar" });
    await pull(h);
    writes(h, GOOD);
    await h.runner.refresh({}, h.agents.paseo);
    await h.runner.settled("alpha");
    expect(await statusOf()).toEqual(["succeeded", "2026-12-21T22:30:00.000Z", ["Kitchen review"]]);
  });

  it("refresh refuses as a whole, with the contract's sentences and no session", async () => {
    const answers: unknown[] = [];
    const ask = async (over: Partial<CalendarRunnerDeps>) => {
      const h = harness(over);
      const answer = await h.runner.refresh({}, h.agents.paseo);
      answers.push([!answer.ok && answer.reason, calendarRefreshRpc.output.safeParse(answer).success, h.agents.calls.length]);
    };
    await ask({ readSettings: async () => ({ ok: false, message: "x" }) });
    await ask({ resolveFolder: () => ({ ok: false, message: "x" }) });
    await ask({ env: { ANTHROPIC_API_KEY: "SENTINEL-KEY" } });
    await switchOn();
    await ask({});
    await writeFile(state("connectors.json"), "{");
    await ask({});
    expect([answers, CONNECTORS_UNREADABLE.length > 0]).toEqual([
      [["settings-invalid", true, 0], ["settings-invalid", true, 0], ["credentials-set", true, 0], ["no-connectors", true, 0], ["connectors-unreadable", true, 0]],
      true,
    ]);
  });

  it("refresh refuses an input the contract does not allow", async () => {
    const h = harness();
    await expect(h.runner.refresh({ connector: "alpha" }, h.agents.paseo)).rejects.toThrow();
    expect(h.agents.calls).toEqual([]);
  });

  it("registerCalendarRpcs hands calendar.refresh the handler's own paseo", async () => {
    const h = harness();
    writes(h, GOOD);
    const server = createFakeServer();
    registerCalendarRpcs(server, h.runner);
    const handler = server.handlers.get("calendar.refresh")?.handler as ((input: unknown, context: unknown) => Promise<unknown>) | undefined;
    const answer = await handler?.({}, { paseo: h.agents.paseo });
    await h.runner.settled("alpha");
    expect([answer, h.agents.count("create")]).toEqual([{ ok: true, pulls: [{ connector: "alpha", outcome: "started" }] }, 1]);
  });
});

describe("the hook after a pull (T-0301)", () => {
  it("the hook is called once, after the pull is stored and released, with the stored pull and events", async () => {
    const seen: unknown[] = [];
    let done = () => {};
    const called = new Promise<void>((resolve) => (done = resolve));
    const h: Harness = harness({
      afterPull: async (finished, paseo) => {
        const now = await stored();
        const events: readonly CalendarEvent[] = finished.events;
        seen.push([finished.zakiFolder === zaki, finished.connector, finished.pull, events.map((event) => event.title), now.lastPull?.runId === finished.pull.runId, h.runner.isReading("alpha"), paseo === h.agents.paseo]);
        done();
      },
    });
    writes(h, GOOD);
    await pull(h);
    await called;
    expect(seen).toEqual([[true, "alpha", { runId: "20261221T223000Z-00000001", startedBy: "schedule", startedAt: "2026-12-21T22:30:00.000Z", endedAt: "2026-12-21T22:30:00.000Z", status: "succeeded", dropped: 0 }, ["Kitchen review"], true, false, true]]);
  });

  it.each([
    ["throws", () => { throw new Error("hook"); }],
    ["rejects", () => Promise.reject(new Error("hook"))],
  ] as [string, () => Promise<void>][])("a hook that %s leaves the pull succeeded and the next pull free to run, and is logged", async (_label, afterPull) => {
    const h = harness({ afterPull });
    writes(h, GOOD);
    await pull(h);
    writes(h, GOOD);
    const next = await pull(h);
    expect([next, (await statusOf())[0], h.logs.filter((line) => line.includes("hook")).length]).toEqual([{ outcome: "started" }, "succeeded", 2]);
  });
});

describe("a pull in the running plugin (CAL-1, SRC-12)", () => {
  it("createCalendarDeps checks the settings file and the calendar skill, and starts sessions in the calendar's work folder", async () => {
    const deps = createCalendarDeps({} as never, () => ({ ok: true, root: path.join(root, "plugin") }), root);
    const before = await deps.checkGuardrails(zaki);
    for (const rel of CALENDAR_GUARDRAIL_PATHS) {
      const target = path.join(zaki, ...rel.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, TEMPLATES.files.find((file) => file.path === rel)?.content ?? "(no template)");
    }
    const ready = await deps.checkGuardrails(zaki);
    await writeFile(path.join(zaki, ".claude", "skills", "calendar", "SKILL.md"), "edited");
    const edited = await deps.checkGuardrails(zaki);
    expect([[...CALENDAR_GUARDRAIL_PATHS], before, ready, edited?.startsWith("The calendar read is off: .claude/skills/calendar/SKILL.md"), deps.timeLimitMs, await deps.prepareWorkFolder(zaki, "alpha")]).toEqual([
      [".claude/settings.json", ".claude/skills/calendar/SKILL.md"],
      `Set up the Zaki folder first: ${CLAUDE_SETTINGS_PATH} is missing.`,
      null,
      true,
      900000,
      { ok: true, folder: workFolderFor(appDataFor(process.platform, root), "calendar", TEMPLATES, "alpha") },
    ]);
  });
});
