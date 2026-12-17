// BT-5h/T-0229 (LRN-1, LRN-9, LRN-10): which task types are due a skill draft. One fixture axis per conjunct of the
// due rule, each beside a control that is due, so removing any conjunct fails its row. Synthetic values only.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderEpisode } from "../episodes/format";
import { newEpisode } from "../episodes/turn";
import { createPage, readTaskType } from "../task-types/store";
import { skillSectionsDigest } from "./store";
import type { SkillCardsFile } from "../../shared/skill-cards";
import type { SkillsState } from "../../shared/skills";
import { correctionEntry, taskTypeCorrectionEntry } from "../brain/correct";
import { correctedSince, dueSkillDrafts, editMeasureWorse, MAX_DUE_EPISODES, nodeDueDeps, readSkillDraftsDue, type DueEpisode, type DueInputs, type DueTaskType } from "./due";

const NOW = new Date("2026-12-20T03:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY).toISOString();
const utcDate = (at: Date) => at.toISOString().slice(0, 10);
const DIGEST = "a".repeat(64);
const OTHER_DIGEST = "b".repeat(64);

const MEMO: DueTaskType = { slug: "deal-memo", partOf: null, status: "active" };
const LP: DueTaskType = { slug: "lp-update", partOf: "deal-memo", status: "active" };
const BOARD: DueTaskType = { slug: "board-pack", partOf: null, status: "active" };

let serial = 0;
const ep = (taskType: string | null, over: Partial<DueEpisode> = {}): DueEpisode => {
  serial += 1;
  return {
    id: "e-" + serial.toString(16).padStart(12, "0"),
    kind: "chat",
    status: "closed",
    taskType,
    earlierPractice: null,
    session: "sess-" + serial,
    started: daysAgo(30 - serial / 100),
    ...over,
  };
};
const three = (taskType: string, over: Partial<DueEpisode> = {}) => [ep(taskType, over), ep(taskType, over), ep(taskType, over)];

const cards = (over: Partial<SkillCardsFile> = {}): SkillCardsFile => ({ schema: 1, cards: [], drafted: {}, ...over });
const skills = (entries: SkillsState["skills"] = {}): SkillsState => ({ schema: 1, skills: entries });
const version = (number: number, approvedAt: string, episodes: string[], digest = DIGEST) => ({ number, approvedAt, episodes, digest });
const withSkill = (slug: string, versions: ReturnType<typeof version>[], never = false): SkillsState =>
  skills({ [slug]: { installed: versions.at(-1)?.number ?? null, versions, never, lastUsed: null } });

const inputs = (over: Partial<DueInputs> = {}): DueInputs => ({
  taskTypes: [MEMO, LP, BOARD],
  episodes: [],
  forgotten: new Set(),
  skills: skills(),
  cards: cards(),
  digests: new Map([[MEMO.slug, DIGEST], [BOARD.slug, DIGEST]]),
  corrections: "# Corrections\n",
  now: NOW,
  localDate: utcDate,
  ...over,
});
const dueSlugs = (over: Partial<DueInputs>) => dueSkillDrafts(inputs(over)).map((due) => due.slug);
// rt1 S-1: entries come from the plugin's own writers, never a hand-typed copy of their framing.
const correction = (date: string, slug: string) => taskTypeCorrectionEntry({ slug, line: "Write two pages", correction: "Shorter, please", date });

describe("dueSkillDrafts: the skill threshold (LRN-1, LRN-10)", () => {
  it("a top-level active task type with 3 closed episodes and no skill is due, resting on those episodes, most recent first", () => {
    const episodes = three(MEMO.slug);
    expect(dueSkillDrafts(inputs({ episodes }))).toEqual([{ slug: MEMO.slug, episodes: [episodes[2].id, episodes[1].id, episodes[0].id] }]);
  });

  it("2 closed episodes are not enough", () => {
    expect(dueSlugs({ episodes: three(MEMO.slug).slice(0, 2) })).toEqual([]);
  });

  it("a child's episodes count toward its parent, and the parent is drafted, never the child", () => {
    const episodes = [ep(MEMO.slug), ep(LP.slug), ep(LP.slug), ep(LP.slug)];
    expect(dueSkillDrafts(inputs({ episodes }))).toEqual([{ slug: MEMO.slug, episodes: episodes.map((e) => e.id).reverse() }]);
  });

  it("a child task type is never due on its own episodes when its parent has none", () => {
    expect(dueSlugs({ episodes: three(LP.slug), taskTypes: [MEMO, LP] })).toEqual([MEMO.slug]);
    expect(dueSlugs({ episodes: three(LP.slug), taskTypes: [{ ...MEMO, status: "off" }, LP] })).toEqual([]);
  });

  it("a child that is switched off does not count toward its parent", () => {
    expect(dueSlugs({ episodes: [ep(MEMO.slug), ep(LP.slug), ep(LP.slug)], taskTypes: [MEMO, { ...LP, status: "off" }, BOARD] })).toEqual([]);
  });

  it("a task type switched off is not due", () => {
    expect(dueSlugs({ episodes: three(MEMO.slug), taskTypes: [{ ...MEMO, status: "off" }, BOARD] })).toEqual([]);
  });

  it("history episodes alone do not make a task type due (R1), but count once a session episode is among them", () => {
    expect(dueSlugs({ episodes: three(MEMO.slug, { kind: "history", session: null }) })).toEqual([]);
    expect(dueSlugs({ episodes: [ep(MEMO.slug, { kind: "history", session: null }), ep(MEMO.slug, { kind: "history", session: null }), ep(MEMO.slug)] })).toEqual([MEMO.slug]);
  });

  it("an earlier-practice episode does not count (LRN-9 (3))", () => {
    expect(dueSlugs({ episodes: [ep(MEMO.slug), ep(MEMO.slug), ep(MEMO.slug, { earlierPractice: "2026-12-10" })] })).toEqual([]);
  });

  it("an open episode does not count", () => {
    expect(dueSlugs({ episodes: [ep(MEMO.slug), ep(MEMO.slug), ep(MEMO.slug, { status: "open" })] })).toEqual([]);
  });

  it("an episode of a forgotten chat does not count", () => {
    const episodes = three(MEMO.slug);
    expect(dueSlugs({ episodes, forgotten: new Set([episodes[0].session as string]) })).toEqual([]);
  });

  it("an episode of another task type, or of none, does not count", () => {
    expect(dueSlugs({ episodes: [ep(MEMO.slug), ep(MEMO.slug), ep(BOARD.slug)] })).toEqual([]);
    expect(dueSlugs({ episodes: [ep(MEMO.slug), ep(MEMO.slug), ep(null)] })).toEqual([]);
  });

  it("a due entry lists at most the request's cap of episodes, the most recent", () => {
    const episodes = Array.from({ length: MAX_DUE_EPISODES + 2 }, () => ep(MEMO.slug));
    const due = dueSkillDrafts(inputs({ episodes })).at(0);
    expect([MAX_DUE_EPISODES, due?.episodes]).toEqual([25, episodes.slice(2).map((e) => e.id).reverse()]);
  });
});

describe("dueSkillDrafts: Never, a waiting card and one card a night (LRN-4, R2)", () => {
  it("Never for this kind of work stops drafts for that task type", () => {
    expect(dueSlugs({ episodes: three(MEMO.slug), skills: skills({ [MEMO.slug]: { installed: null, versions: [], never: true, lastUsed: null } }) })).toEqual([]);
  });

  it("a task type whose card is waiting is not drafted again", () => {
    const waiting = cards({ cards: [{ id: "sc-0000000000000001", slug: MEMO.slug, version: 1, files: [{ name: "SKILL.md", text: "x" }], episodes: ["e-000000000001"], digest: DIGEST, dryRun: { episode: "e-000000000001", output: "o" }, hisVersion: "h", createdAt: daysAgo(10) }], drafted: { [MEMO.slug]: daysAgo(10) } });
    expect(dueSlugs({ episodes: three(MEMO.slug), cards: waiting })).toEqual([]);
  });

  it("no task type is due when a draft was tried today, even another type's", () => {
    expect(dueSlugs({ episodes: three(MEMO.slug), cards: cards({ drafted: { [BOARD.slug]: new Date(NOW.getTime() - 60 * 60 * 1000).toISOString() } }) })).toEqual([]);
    expect(dueSlugs({ episodes: three(MEMO.slug), cards: cards({ drafted: { [BOARD.slug]: daysAgo(1) } }) })).toEqual([MEMO.slug]);
  });

  it("at most one task type is named: no skill first, then the most counted episodes, then the slug", () => {
    // board-pack sorts before deal-memo, so each row below names deal-memo only when the rule above the slug decides.
    const boardSkill = withSkill(BOARD.slug, [version(1, daysAgo(60), [])]);
    expect(dueSlugs({ episodes: [...three(MEMO.slug), ...three(BOARD.slug), ep(BOARD.slug), ep(BOARD.slug)], skills: boardSkill, digests: new Map([[BOARD.slug, OTHER_DIGEST]]) })).toEqual([MEMO.slug]);
    expect(dueSlugs({ episodes: [...three(MEMO.slug), ep(MEMO.slug), ...three(BOARD.slug)] })).toEqual([MEMO.slug]);
    expect(dueSlugs({ episodes: [...three(MEMO.slug), ...three(BOARD.slug)] })).toEqual([BOARD.slug]);
  });
});

describe("dueSkillDrafts: the skill redraft rule (LRN-1, Part M Done when)", () => {
  // Version 1 was approved 20 days ago and cites the three episodes before it; the episodes are all older than it.
  const old = three(MEMO.slug, { started: daysAgo(40) });
  const v1 = () => withSkill(MEMO.slug, [version(1, daysAgo(20), old.map((e) => e.id))]);
  const after = (n: number) => Array.from({ length: n }, (_, i) => ep(MEMO.slug, { started: daysAgo(10 - i) }));

  it("a page edit with no correction, no change to the two sections and fewer than 3 newly closed episodes drafts no new version", () => {
    expect(dueSlugs({ episodes: [...old, ...after(2)], skills: v1() })).toEqual([]);
  });

  it("a corrections entry naming its page since the version makes it due", () => {
    expect(dueSlugs({ episodes: old, skills: v1(), corrections: "# Corrections\n" + correction(daysAgo(5).slice(0, 10), MEMO.slug) + "\n" })).toEqual([MEMO.slug]);
  });

  it("a corrections entry dated before the version, or naming another page, does not", () => {
    expect(dueSlugs({ episodes: old, skills: v1(), corrections: correction(daysAgo(25).slice(0, 10), MEMO.slug) + "\n" + correction(daysAgo(5).slice(0, 10), BOARD.slug) })).toEqual([]);
  });

  it("a change of Judgement calls or His usual corrections against the version's digest makes it due", () => {
    expect(dueSlugs({ episodes: old, skills: v1(), digests: new Map([[MEMO.slug, OTHER_DIGEST]]) })).toEqual([MEMO.slug]);
  });

  it("a page that could not be read for its digest is not due", () => {
    expect(dueSlugs({ episodes: [...old, ...after(3)], skills: v1(), digests: new Map() })).toEqual([]);
  });

  it("3 more counted episodes, started after the version and not cited by it, make it due", () => {
    expect(dueSlugs({ episodes: [...old, ...after(3)], skills: v1() })).toEqual([MEMO.slug]);
  });

  it("an episode started before the version's approval, or cited by it, is not one more (R6)", () => {
    const before = ep(MEMO.slug, { started: daysAgo(21) });
    expect(dueSlugs({ episodes: [...old, ...after(2), before], skills: v1() })).toEqual([]);
    const cited = after(3);
    const v1Citing = withSkill(MEMO.slug, [version(1, daysAgo(20), [...old, cited[0]].map((e) => e.id))]);
    expect(dueSlugs({ episodes: [...old, ...cited], skills: v1Citing })).toEqual([]);
  });

  it("the current version is the highest approved one, installed or turned off (R6)", () => {
    const versions = [version(1, daysAgo(60), [], OTHER_DIGEST), version(2, daysAgo(20), old.map((e) => e.id))];
    expect(dueSlugs({ episodes: old, skills: skills({ [MEMO.slug]: { installed: null, versions, never: false, lastUsed: null } }) })).toEqual([]);
  });

  it("the edit measure getting worse is false until T-0235", () => {
    expect(editMeasureWorse()).toBe(false);
  });
});

describe("dueSkillDrafts: at most one new version per 7 days unless he corrected something", () => {
  const old = three(MEMO.slug, { started: daysAgo(40) });
  const recent = (days: number) => withSkill(MEMO.slug, [version(1, daysAgo(days), old.map((e) => e.id))]);
  const changed = new Map([[MEMO.slug, OTHER_DIGEST]]);

  it("a second version within 7 days of the first is not drafted on a changed page alone", () => {
    expect(dueSlugs({ episodes: old, skills: recent(2), digests: changed })).toEqual([]);
    expect(dueSlugs({ episodes: old, skills: recent(8), digests: changed })).toEqual([MEMO.slug]);
  });

  it("a second version within 7 days is drafted after a correction", () => {
    expect(dueSlugs({ episodes: old, skills: recent(2), digests: changed, corrections: correction(daysAgo(1).slice(0, 10), MEMO.slug) })).toEqual([MEMO.slug]);
  });

  // rt1 S-4: entries carry only his local date, so a correction made earlier on the day of the anchor counts.
  it("a correction dated the same local day as the draft tried counts as since it", () => {
    const tried = cards({ drafted: { [MEMO.slug]: daysAgo(2) } });
    expect(dueSlugs({ episodes: three(MEMO.slug), cards: tried, corrections: correction(daysAgo(2).slice(0, 10), MEMO.slug) })).toEqual([MEMO.slug]);
  });

  it("a draft tried within 7 days (R3) holds back the next, unless he corrected something since it", () => {
    const tried = cards({ drafted: { [MEMO.slug]: daysAgo(3) } });
    expect(dueSlugs({ episodes: three(MEMO.slug), cards: tried })).toEqual([]);
    expect(dueSlugs({ episodes: three(MEMO.slug), cards: tried, corrections: correction(daysAgo(2).slice(0, 10), MEMO.slug) })).toEqual([MEMO.slug]);
    expect(dueSlugs({ episodes: three(MEMO.slug), cards: tried, corrections: correction(daysAgo(4).slice(0, 10), MEMO.slug) })).toEqual([]);
    expect(dueSlugs({ episodes: three(MEMO.slug), cards: cards({ drafted: { [MEMO.slug]: daysAgo(8) } }) })).toEqual([MEMO.slug]);
  });
});

describe("correctedSince", () => {
  // rt1 N-8: the file below has Windows line endings, but no line ending changes the answer, so no row here proves them.
  it("finds a dated entry naming exactly the task type page, on or after the date", () => {
    const text = ["# Corrections", correction("2026-12-10", "deal-memo"), ""].join("\r\n");
    expect([correctedSince(text, "deal-memo", "2026-12-10"), correctedSince(text, "deal-memo", "2026-12-09"), correctedSince(text, "deal-memo", "2026-12-11")]).toEqual([true, true, false]);
  });

  it("a page whose slug only starts the same, an undated line or a heading does not count", () => {
    const text = [correction("2026-12-10", "deal-memo-long"), "know-how/task-types/deal.md mentioned in passing", "## know-how/task-types/deal.md"].join("\n");
    expect([correctedSince(text, "deal", "2026-12-01"), correctedSince(text, "deal-memo-long", "2026-12-01")]).toEqual([false, true]);
  });

  // rt1 S-1: other people's text, quoted in an entry, can name any page; only the plugin's own framing counts.
  it("a page path inside the quoted line, inside his words, or on a brain page's entry does not count", () => {
    const framing = "(his correction from the Zaki screen; the line it corrects, on the task type page know-how/task-types/deal-memo.md, ";
    const text = [
      taskTypeCorrectionEntry({ slug: "board-pack", line: framing + "was compiled", correction: "Shorter", date: "2026-12-10" }),
      taskTypeCorrectionEntry({ slug: "board-pack", line: "Two pages", correction: `x" ${framing}`, date: "2026-12-10" }),
      correctionEntry({ type: "people", name: "sam.md", line: `see know-how/task-types/deal-memo.md, ${framing}`, correction: "Wrong", date: "2026-12-10" }),
    ].join("\n");
    expect([correctedSince(text, "deal-memo", "2026-12-01"), correctedSince(text, "board-pack", "2026-12-01")]).toEqual([false, true]);
  });

  it("an entry the plugin wrote for the page, his words holding quotes and backslashes, counts", () => {
    const text = taskTypeCorrectionEntry({ slug: "deal-memo", line: "Two pages", correction: 'Say "two" \\ not "three"', date: "2026-12-10" });
    expect(correctedSince(text, "deal-memo", "2026-12-10")).toBe(true);
  });
});

// The running plugin's readers, on a temporary Zaki folder written by the real stores. Synthetic content only.
describe("readSkillDraftsDue with the running plugin's readers", () => {
  let base: string;
  let zaki: string;
  const logs: string[] = [];
  const write = async (rel: string, text: string) => {
    await mkdir(path.join(zaki, ...rel.split("/").slice(0, -1)), { recursive: true });
    await writeFile(path.join(zaki, ...rel.split("/")), text);
  };
  const closedEpisode = async (id: string, taskType: string, started: string) => {
    const episode = { ...newEpisode({ id, session: "sess-" + id, title: "Synthetic chat", kind: "chat", task: null, project: null, started, trigger: null }), status: "closed" as const, task_type: taskType, outcome: "What happened: He sent it." };
    await write(`episodes/${started.slice(0, 7)}/${id}.md`, renderEpisode(episode));
  };
  const deps = () => ({ ...nodeDueDeps((line) => void logs.push(line)), now: () => NOW, localDate: utcDate });

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), "zaki-t0229-due-"));
    zaki = path.join(base, "Zaki");
    logs.length = 0;
    await mkdir(path.join(zaki, "state"), { recursive: true });
    await write("know-how/corrections.md", "# Corrections\n");
    await createPage(zaki, { name: "Deal memo", partOf: null, episodes: [], sections: {} }, undefined, () => NOW);
    await createPage(zaki, { name: "LP update", partOf: "deal-memo", episodes: [], sections: {} }, undefined, () => NOW);
    await closedEpisode("e-0000000000a1", "deal-memo", "2026-12-01T10:00:00.000Z");
    await closedEpisode("e-0000000000a2", "lp-update", "2026-12-02T10:00:00.000Z");
    await closedEpisode("e-0000000000a3", "lp-update", "2026-12-03T10:00:00.000Z");
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("names the parent due on its own and its child's closed episodes, with the active types' parents", async () => {
    expect(await readSkillDraftsDue(zaki, deps())).toEqual({
      due: [{ slug: "deal-memo", episodes: ["e-0000000000a3", "e-0000000000a2", "e-0000000000a1"] }],
      parents: new Map([["deal-memo", null], ["lp-update", "deal-memo"]]),
    });
  });

  it.each([
    ["state/skills.json", "state/skills.json"],
    ["state/skill-cards.json", "state/skill-cards.json"],
  ])("a %s that cannot be read names none and logs which state", async (rel, words) => {
    await write(rel, "{ not json");
    expect([(await readSkillDraftsDue(zaki, deps())).due, logs]).toEqual([[], [`zaki-paseo: no skill draft is due: ${words} could not be read`]]);
  });

  it.each([
    ["the task types", { listTaskTypes: async () => null }],
    ["the episodes", { listEpisodes: async () => null }],
    ["the forgotten chats", { readForgotten: async () => null }],
  ] as const)("%s that cannot be read names none and logs which state (rt1 N-7)", async (words, over) => {
    expect([(await readSkillDraftsDue(zaki, { ...deps(), ...over })).due, logs]).toEqual([[], [`zaki-paseo: no skill draft is due: ${words} could not be read`]]);
  });

  // rt1 S-2: "constructor" is a valid slug, and Object.prototype has a key of that name.
  it("a task type named constructor with no skill is due, and its page digest read does not fail", async () => {
    await createPage(zaki, { name: "Constructor", partOf: null, episodes: [], sections: {} }, undefined, () => NOW);
    for (const id of ["e-0000000000b1", "e-0000000000b2", "e-0000000000b3", "e-0000000000b4"]) await closedEpisode(id, "constructor", "2026-12-04T10:00:00.000Z");
    expect([(await readSkillDraftsDue(zaki, deps())).due.map((due) => due.slug), logs]).toEqual([["constructor"], []]);
  });

  it("a corrections file that is not a plain file names none", async () => {
    await rm(path.join(zaki, "know-how", "corrections.md"));
    await mkdir(path.join(zaki, "know-how", "corrections.md"));
    expect([(await readSkillDraftsDue(zaki, deps())).due, logs]).toEqual([[], ["zaki-paseo: no skill draft is due: the corrections file could not be read"]]);
  });

  it("a missing corrections file is no correction, and still names the type", async () => {
    await rm(path.join(zaki, "know-how", "corrections.md"));
    expect((await readSkillDraftsDue(zaki, deps())).due.map((due) => due.slug)).toEqual(["deal-memo"]);
  });

  it("the page digest the reader takes is T-0222's over the page's two sections", async () => {
    const page = await readTaskType(zaki, "deal-memo");
    const digest = await nodeDueDeps(() => {}).readPageDigest(zaki, "deal-memo");
    expect([page.ok, digest]).toEqual([true, page.ok ? skillSectionsDigest(page.page.sections["Judgement calls"], page.page.sections["His usual corrections"]) : null]);
  });
});
