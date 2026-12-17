// BT-5g/T-0208 (DRM-1): the night's clock, "something new" and "he is working", as plain functions. Every time zone
// is named explicitly (IANA, through Intl), so no test depends on the machine's zone and every test runs on Windows,
// macOS and Linux alike; none is POSIX-only. Synthetic values only.
import { describe, expect, it } from "vitest";
import { isVisibleWorking, localDay, nextLearningAt, readWorkingSessions, recentTurn, somethingNew, type NewnessEpisode } from "./nightly";

const KYIV = "Europe/Kyiv";
const NEW_YORK = "America/New_York";
const UTC = "UTC";

describe("localDay", () => {
  it("localDay gives the local date and minutes after midnight in the named zone when the zone is ahead of UTC", () => {
    expect(localDay(new Date("2026-12-13T01:30:00.000Z"), KYIV)).toEqual({ date: "2026-12-13", minutes: 3 * 60 + 30 });
  });
  it("localDay gives the previous local date when the zone is behind UTC", () => {
    expect(localDay(new Date("2026-12-13T03:00:00.000Z"), NEW_YORK)).toEqual({ date: "2026-12-12", minutes: 22 * 60 });
  });
});

describe("nextLearningAt", () => {
  it("nextLearningAt is tonight's 03:00 when it is before 03:00 and tonight is not done", () => {
    expect(nextLearningAt(new Date("2026-12-13T01:00:00.000Z"), null, UTC).toISOString()).toBe("2026-12-13T03:00:00.000Z");
  });
  it("nextLearningAt is tonight's 03:00 (already past) while tonight's window is open and not done", () => {
    expect(nextLearningAt(new Date("2026-12-13T04:00:00.000Z"), "2026-12-12", UTC).toISOString()).toBe("2026-12-13T03:00:00.000Z");
  });
  it("nextLearningAt is tomorrow's 03:00 when tonight is done", () => {
    expect(nextLearningAt(new Date("2026-12-13T03:10:00.000Z"), "2026-12-13", UTC).toISOString()).toBe("2026-12-14T03:00:00.000Z");
  });
  it("nextLearningAt is tomorrow's 03:00 once tonight's window closed at 05:00, done or not", () => {
    expect(nextLearningAt(new Date("2026-12-13T05:00:00.000Z"), null, UTC).toISOString()).toBe("2026-12-14T03:00:00.000Z");
  });
  it("nextLearningAt is 04:00 local on the spring-forward day when 03:00 does not exist (Europe/Kyiv, 2026-03-29)", () => {
    expect(nextLearningAt(new Date("2026-03-28T22:00:00.000Z"), "2026-03-28", KYIV).toISOString()).toBe("2026-03-29T01:00:00.000Z");
  });
  it("nextLearningAt is the first 03:00 on the fall-back day when 03:00 happens twice (Europe/Kyiv, 2026-10-25)", () => {
    expect(nextLearningAt(new Date("2026-10-24T22:00:00.000Z"), "2026-10-24", KYIV).toISOString()).toBe("2026-10-25T00:00:00.000Z");
  });
  it("nextLearningAt keeps 03:00 local on the US spring-forward day (America/New_York, 2026-03-08)", () => {
    expect(nextLearningAt(new Date("2026-03-08T05:00:00.000Z"), "2026-03-07", NEW_YORK).toISOString()).toBe("2026-03-08T07:00:00.000Z");
  });
});

const SINCE = "2026-12-10T03:00:00.000Z";
const NOW = new Date("2026-12-13T03:00:00.000Z");
const ep = (over: Partial<NewnessEpisode> = {}): NewnessEpisode => ({ status: "open", last_turn: "2026-12-09T10:00:00.000Z", close_by: "2026-12-23", verdict: [], ...over });

describe("somethingNew (DRM-1, Part L planning note)", () => {
  it.each([
    ["an episode's last turn is newer than the last success", [ep({ last_turn: "2026-12-10T03:00:01.000Z" })], SINCE, null, true],
    ["an episode's last turn equals the last success (near miss)", [ep({ last_turn: SINCE })], SINCE, null, false],
    ["a closed episode's His verdict is newer than the last success", [ep({ status: "closed", verdict: [{ at: "2026-12-11T09:00:00.000Z" }] })], SINCE, null, true],
    ["His verdict equals the last success (near miss)", [ep({ verdict: [{ at: SINCE }] })], SINCE, null, false],
    ["an open episode is past its close-by date", [ep({ close_by: "2026-12-12" })], SINCE, null, true],
    ["an open episode is due today, not past (near miss)", [ep({ close_by: "2026-12-13" })], SINCE, null, false],
    ["a closed episode is past its close-by date (not newly due)", [ep({ status: "closed", close_by: "2026-12-12" })], SINCE, null, false],
    ["the corrections file changed after the last success", [ep()], SINCE, "2026-12-11T00:00:00.000Z", true],
    ["the corrections file changed exactly at the last success (near miss)", [ep()], SINCE, SINCE, false],
    ["there is no last success and an episode exists", [ep()], null, null, true],
    ["there is no last success and no episode or corrections file", [], null, null, false],
    ["nothing changed since the last success", [ep(), ep({ status: "closed" })], SINCE, "2026-12-01T00:00:00.000Z", false],
  ] as [string, NewnessEpisode[], string | null, string | null, boolean][])("somethingNew when %s", (_label, episodes, since, corrections, expected) => {
    expect(somethingNew(episodes, since, corrections, NOW)).toBe(expected);
  });
});

describe("recentTurn (the quiet wait's 30 minutes)", () => {
  it.each([
    ["29 minutes old", "2026-12-13T02:31:00.000Z", true],
    ["exactly 30 minutes old", "2026-12-13T02:30:00.000Z", false],
    ["a day old", "2026-12-12T03:00:00.000Z", false],
  ] as [string, string, boolean][])("recentTurn when the newest last turn is %s", (_label, lastTurn, expected) => {
    expect(recentTurn([ep({ last_turn: "2026-12-01T00:00:00.000Z" }), ep({ last_turn: lastTurn })], NOW)).toBe(expected);
  });
});

const visible = (over: Record<string, unknown> = {}) => ({ id: "sess-1", status: "idle", background: false, internal: false, metadata: {}, activeTurn: null, ...over });

describe("isVisibleWorking", () => {
  it.each([
    ["a visible chat is running", visible({ status: "running" }), true],
    ["a visible chat is initializing", visible({ status: "initializing" }), true],
    ["a visible chat has an active turn", visible({ activeTurn: { id: "t" } }), true],
    ["a visible chat with no metadata is running", visible({ status: "running", metadata: undefined }), true],
    ["a visible chat is idle", visible(), false],
    ["a background session is running", visible({ status: "running", background: true }), false],
    ["an internal session is running", visible({ status: "running", internal: true }), false],
    ["one of Zaki's own sessions is running", visible({ status: "running", metadata: { "zaki-paseo": { plugin: "zaki-paseo", job: "gather" } } }), false],
    ["a listed entry is not an object", null, false],
  ] as [string, unknown, boolean][])("isVisibleWorking when %s", (_label, agent, expected) => {
    expect(isVisibleWorking(agent)).toBe(expected);
  });
});

function pagedPaseo(pages: unknown[][], options: { failAt?: number } = {}) {
  const calls: unknown[] = [];
  return {
    calls,
    paseo: {
      agents: {
        list: async (input: unknown) => {
          calls.push(input);
          const index = calls.length - 1;
          if (options.failAt === index) throw new Error("synthetic list failure");
          return { entries: (pages[index] ?? []).map((agent) => ({ agent })), pageInfo: { hasMore: index < pages.length - 1, nextCursor: index < pages.length - 1 ? "c" + (index + 1) : null } };
        },
      },
    },
  };
}

describe("readWorkingSessions", () => {
  it("readWorkingSessions finds a running visible chat on a later page and leaves out archived chats", async () => {
    const fake = pagedPaseo([[visible()], [visible({ status: "running" })]]);
    const read = await readWorkingSessions(fake.paseo, { pageCap: 5 });
    expect([read, (fake.calls[0] as { filter?: { includeArchived?: boolean } }).filter?.includeArchived]).toEqual([{ working: true, cut: false }, false]);
  });
  it("readWorkingSessions answers not working when only Zaki's own and background sessions run", async () => {
    const fake = pagedPaseo([[visible({ status: "running", background: true }), visible({ status: "running", metadata: { "zaki-paseo": {} } })]]);
    expect(await readWorkingSessions(fake.paseo, { pageCap: 5 })).toEqual({ working: false, cut: false });
  });
  it("readWorkingSessions judges the rows it listed and says the list was cut short at the page cap", async () => {
    const fake = pagedPaseo([[visible()], [visible()], [visible({ status: "running" })]]);
    expect(await readWorkingSessions(fake.paseo, { pageCap: 2 })).toEqual({ working: false, cut: true });
  });
  it("readWorkingSessions answers null when the list cannot be read", async () => {
    const fake = pagedPaseo([[visible()], [visible()]], { failAt: 1 });
    expect(await readWorkingSessions(fake.paseo, { pageCap: 5 })).toBeNull();
  });
  it("readWorkingSessions answers null when Paseo's object has no session list", async () => {
    expect(await readWorkingSessions({ agents: {} }, { pageCap: 5 })).toBeNull();
  });
});
