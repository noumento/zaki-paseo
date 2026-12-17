// BT-5h/T-0229 (LRN-3, LRN-4): a kept skill draft's dry run and card. A temporary Zaki folder holds the real cards
// file and the real task type page; the dry run, the episode listing, me.md and the note reader are fakes that record
// their calls. Synthetic content only; no network, no daemon, no model. Expected values are typed out or come from an
// independent call of the function that owns them (T-0221's check, T-0222's digest).
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SkillDraft } from "../../shared/learned-skill";
import { zakiSettingsSchema } from "../../shared/settings";
import type { SkillsState } from "../../shared/skills";
import { nodeStoreFs } from "../runs-store";
import { createPage, readTaskType } from "../task-types/store";
import { actOnCard, addSkillCard, cardFromDraft, nodeDraftCardDeps, readSkillCards, recordDraftTried, type CardEpisode, type DraftCardDeps, type SkillCardsDeps } from "./cards";
import { renderEpisode } from "../episodes/format";
import { newEpisode } from "../episodes/turn";
import { checkSkillDraft } from "./check";
import type { DryRunInput, DryRunOutcome } from "./dry-run/run";
import { skillSectionsDigest } from "./store";

const NOW = new Date("2026-12-20T03:00:00.000Z");
const SETTINGS = zakiSettingsSchema.parse({});
const SLUG = "deal-memo";
const CHILD = "lp-update";
const E_OLD = "e-0000000000a1";
const E_NEW = "e-0000000000a2";
const E_CHILD = "e-0000000000a3";
const E_OPEN = "e-0000000000a4";
const E_BARE = "e-0000000000a5";
const E_OTHER = "e-0000000000a6";
const NOTE = "sources/gmail/20261216T090000Z-0000000a/item-0001.md";
const OTHER_NOTE = "sources/gmail/20261216T090000Z-0000000a/item-0002.md";
const DRAFT: SkillDraft = { name: "zaki-deal-memo", description: "Write a deal memo the way he does.", body: "# Deal memo\n\nGather the notes first.\n", references: [] };
const RENDERED = (() => {
  const checked = checkSkillDraft(DRAFT, { slug: SLUG, partOf: null }, []);
  if (!checked.ok) throw new Error("the fixture draft must pass T-0221's check");
  return checked.files;
})();

let base: string;
let zaki: string;
let logs: string[];
beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), "zaki-t0229-cards-"));
  zaki = path.join(base, "Zaki");
  await mkdir(path.join(zaki, "state"), { recursive: true });
  await createPage(zaki, { name: "Deal memo", partOf: null, episodes: [E_OLD], sections: { "Judgement calls": "Lead with the ask [" + E_OLD + "]", "His usual corrections": "Shorter [" + E_OLD + "]" } }, undefined, () => NOW);
  logs = [];
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const outcomeWith = (notes: string[]) => `What happened: He sent it.\n\nDifference from the chat: Shorter.\n\nNotes: ${notes.join(", ")}`;
const episode = (id: string, started: string, over: Partial<CardEpisode> = {}): CardEpisode => ({ id, status: "closed", started, brain_pages: [], outcome: outcomeWith([NOTE]), earlier_practice: null, ...over });
const EPISODES: CardEpisode[] = [
  episode(E_OLD, "2026-12-10T10:00:00.000Z"),
  episode(E_CHILD, "2026-12-15T10:00:00.000Z"),
  episode(E_NEW, "2026-12-14T10:00:00.000Z"),
  episode(E_OPEN, "2026-12-18T10:00:00.000Z", { status: "open" }),
  episode(E_BARE, "2026-12-17T10:00:00.000Z", { outcome: null }),
  episode(E_OTHER, "2026-12-19T10:00:00.000Z"),
];
const DUE = { slug: SLUG, episodes: [E_OPEN, E_BARE, E_CHILD, E_NEW, E_OLD] };
const KEPT = { task_type: SLUG, episodes: [E_NEW, E_OLD], files: RENDERED };

const cardsDeps = (over: Partial<SkillCardsDeps> = {}): SkillCardsDeps => ({ fs: nodeStoreFs, now: () => NOW, random: () => "0123456789abcdef", ...over });

interface Harness {
  deps: DraftCardDeps;
  runs: DryRunInput[];
}
function harness(over: Partial<DraftCardDeps> = {}, answer: DryRunOutcome = { ok: true, record: {} as never, output: "# The memo\n\nAsk for 2m.\n" }): Harness {
  const runs: DryRunInput[] = [];
  const deps: DraftCardDeps = {
    cards: cardsDeps(),
    dryRuns: { run: async (input) => (runs.push(input), answer) },
    listEpisodes: async () => EPISODES,
    readTaskType: (root, slug) => readTaskType(root, slug),
    readSkills: async () => ({ schema: 1, skills: {} }),
    readMe: async () => ({ state: "present", addresses: ["sam@example.com"] }),
    readNote: async (_root, note) =>
      note === NOTE
        ? { fields: { author: "Sam <sam@example.com>", date: "2026-12-16T09:00:00.000Z" }, body: "Here is the memo: ask for 2m.\n\n> On Monday, someone wrote:\n> quoted text\n" }
        : note === OTHER_NOTE
          ? { fields: { author: "other@example.com", date: "2026-12-16T09:00:00.000Z" }, body: "Not his." }
          : undefined,
    log: (line) => void logs.push(line),
    ...over,
  };
  return { deps, runs };
}
const input = () => ({ zakiFolder: zaki, settings: SETTINGS, draft: KEPT, due: DUE, paseo: { agents: { create: async () => ({}) as never } } });
const cardsFile = () => JSON.parse(readFileSync(path.join(zaki, "state", "skill-cards.json"), "utf8"));

describe("cardFromDraft keeps one card after a dry run that succeeded (LRN-3, LRN-4)", () => {
  it("the card holds T-0221's rendered files, version 1, the draft's episodes, T-0222's digest, the dry run and his own text", async () => {
    const h = harness();
    const outcome = await cardFromDraft(input(), h.deps);
    const page = await readTaskType(zaki, SLUG);
    if (!page.ok) throw new Error("page");
    expect([outcome, cardsFile()]).toEqual([
      "card",
      {
        schema: 1,
        cards: [
          {
            id: "sc-0123456789abcdef",
            slug: SLUG,
            version: 1,
            files: RENDERED,
            episodes: [E_NEW, E_OLD],
            digest: skillSectionsDigest("Lead with the ask [" + E_OLD + "]", "Shorter [" + E_OLD + "]"),
            dryRun: { episode: E_CHILD, output: "# The memo\n\nAsk for 2m.\n" },
            hisVersion: "Here is the memo: ask for 2m.",
            createdAt: NOW.toISOString(),
          },
        ],
        drafted: { [SLUG]: NOW.toISOString() },
      },
    ]);
  });

  it("the dry run runs once, on the most recent closed episode with an outcome among the due entry's (R5), with the rendered files", async () => {
    const h = harness();
    await cardFromDraft(input(), h.deps);
    expect(h.runs.map((run) => [run.zakiFolder, run.episodeId, run.files])).toEqual([[zaki, E_CHILD, RENDERED]]);
  });

  it("the version is the highest approved one plus one, turned off or not", async () => {
    const skills: SkillsState = { schema: 1, skills: { [SLUG]: { installed: null, versions: [{ number: 1, approvedAt: "2026-11-01T00:00:00.000Z", episodes: [], digest: "a".repeat(64) }, { number: 3, approvedAt: "2026-11-02T00:00:00.000Z", episodes: [], digest: "a".repeat(64) }], never: false, lastUsed: null } } };
    await cardFromDraft(input(), harness({ readSkills: async () => skills }).deps);
    expect(cardsFile().cards.map((card: { version: number }) => card.version)).toEqual([4]);
  });

  // rt1 S-2: "constructor" is a valid slug, and Object.prototype has a key of that name.
  it("a task type named constructor with no skill gets version 1", async () => {
    await createPage(zaki, { name: "Constructor", partOf: null, episodes: [], sections: {} }, undefined, () => NOW);
    const outcome = await cardFromDraft({ ...input(), draft: { ...KEPT, task_type: "constructor" }, due: { ...DUE, slug: "constructor" } }, harness().deps);
    expect([outcome, cardsFile().cards.map((card: { slug: string; version: number }) => [card.slug, card.version])]).toEqual(["card", [["constructor", 1]]]);
  });

  // rt1 N-9 and N-6: an earlier-practice episode, or one whose outcome is only blank, is never the dry run's case.
  it("the dry run passes over a more recent earlier-practice episode and one with a blank outcome", async () => {
    const h = harness({
      listEpisodes: async () => [episode(E_NEW, "2026-12-14T10:00:00.000Z"), episode(E_CHILD, "2026-12-15T10:00:00.000Z", { earlier_practice: "2026-12-16" }), episode(E_OLD, "2026-12-16T10:00:00.000Z", { outcome: " \n\t " })],
    });
    await cardFromDraft(input(), h.deps);
    expect(h.runs.map((run) => run.episodeId)).toEqual([E_NEW]);
  });
});

describe("his version (LRN-4, R4: T-0227's finder)", () => {
  const hisVersionWith = async (over: Partial<DraftCardDeps>, outcome = outcomeWith([OTHER_NOTE, NOTE])) => {
    const h = harness({ listEpisodes: async () => [episode(E_CHILD, "2026-12-15T10:00:00.000Z", { outcome })], ...over });
    await cardFromDraft(input(), h.deps);
    return cardsFile().cards[0].hisVersion as string;
  };

  it("is his own text from the first note of his, passing over another person's note", async () => {
    expect(await hisVersionWith({})).toBe("Here is the memo: ask for 2m.");
  });

  it("is the fixed line when no note of his was sent at or after the episode's start", async () => {
    expect(await hisVersionWith({ listEpisodes: async () => [episode(E_CHILD, "2026-12-17T10:00:00.000Z")] })).toBe("No sent version was found.");
  });

  it("is the fixed line when me.md names nobody", async () => {
    expect(await hisVersionWith({ readMe: async () => ({ state: "missing" }) })).toBe("No sent version was found.");
  });

  it("is cut to 64 KiB", async () => {
    const long = "é".repeat(40000);
    const text = await hisVersionWith({ readNote: async () => ({ fields: { author: "sam@example.com", date: "2026-12-16T09:00:00.000Z" }, body: long }) }, outcomeWith([NOTE]));
    expect([Buffer.byteLength(text, "utf8"), text]).toEqual([65536, "é".repeat(32768)]);
  });
});

describe("a draft that gives no card (R3)", () => {
  it("a failed dry run keeps no card, logs a fixed line and still records the draft as tried", async () => {
    const h = harness({}, { ok: false, record: null, message: "The dry run did not finish; its record says why." });
    expect([await cardFromDraft(input(), h.deps), cardsFile(), logs]).toEqual([
      "dry-run-failed",
      { schema: 1, cards: [], drafted: { [SLUG]: NOW.toISOString() } },
      ["zaki-paseo: the skill draft for deal-memo gave no card (dry-run-failed)"],
    ]);
  });

  it("no closed episode with an outcome among the due entry's runs no dry run", async () => {
    const h = harness({ listEpisodes: async () => [EPISODES[3], EPISODES[4], EPISODES[5]] });
    expect([await cardFromDraft(input(), h.deps), h.runs, cardsFile().drafted]).toEqual(["no-episode", [], { [SLUG]: NOW.toISOString() }]);
  });

  it("a cards file that cannot be read runs no dry run and is not rewritten", async () => {
    await writeFile(path.join(zaki, "state", "skill-cards.json"), "{ not json");
    const h = harness();
    expect([await cardFromDraft(input(), h.deps), h.runs, readFileSync(path.join(zaki, "state", "skill-cards.json"), "utf8")]).toEqual(["not-recorded", [], "{ not json"]);
  });

  it.each([
    ["page-unreadable", { readTaskType: async () => ({ ok: false, message: "not readable" }) as never }],
    ["skills-unreadable", { readSkills: async () => null }],
  ] as const)("a dry run whose %s keeps no card and logs it (rt1 N-4)", async (reason, over) => {
    const h = harness(over);
    expect([await cardFromDraft(input(), h.deps), h.runs.length, cardsFile().cards, logs]).toEqual([reason, 1, [], [`zaki-paseo: the skill draft for deal-memo gave no card (${reason})`]]);
  });

  // rt1 S-3: a card that cannot fit is known before the dry run spends his allowance, and is not a draft tried.
  it("a cards file with no room for the card at its caps runs no dry run and records no draft tried", async () => {
    const big = { slug: "board-pack", version: 1, files: [{ name: "SKILL.md", text: "x".repeat(900 * 1024) }], episodes: [E_OLD], digest: "a".repeat(64), dryRun: { episode: E_OLD, output: "o" }, hisVersion: "h" };
    expect((await addSkillCard(zaki, big, cardsDeps({ now: () => new Date("2026-12-01T00:00:00.000Z") }))).ok).toBe(true);
    const before = readFileSync(path.join(zaki, "state", "skill-cards.json"), "utf8");
    const h = harness();
    expect([await cardFromDraft(input(), h.deps), h.runs, readFileSync(path.join(zaki, "state", "skill-cards.json"), "utf8") === before, logs]).toEqual([
      "no-room",
      [],
      true,
      ["zaki-paseo: the skill draft for deal-memo gave no card (no-room)"],
    ]);
  });

  it("a second card for a task type whose card waits is not kept", async () => {
    await cardFromDraft(input(), harness().deps);
    const second = await cardFromDraft(input(), harness({ cards: cardsDeps({ random: () => "fedcba9876543210" }) }).deps);
    expect([second, cardsFile().cards.map((card: { id: string }) => card.id)]).toEqual(["card-not-kept", ["sc-0123456789abcdef"]]);
  });
});

describe("the cards file", () => {
  it("a missing file reads as empty, a damaged one as null", async () => {
    const empty = await readSkillCards(zaki);
    await writeFile(path.join(zaki, "state", "skill-cards.json"), JSON.stringify({ schema: 1, cards: [{ id: "x" }], drafted: {} }));
    expect([empty, await readSkillCards(zaki)]).toEqual([{ schema: 1, cards: [], drafted: {} }, null]);
  });

  it("recordDraftTried and addSkillCard write whole files that read back", async () => {
    const tried = await recordDraftTried(zaki, "board-pack", cardsDeps());
    const added = await addSkillCard(zaki, { slug: SLUG, version: 1, files: RENDERED, episodes: [E_OLD], digest: "a".repeat(64), dryRun: { episode: E_OLD, output: "o" }, hisVersion: "h" }, cardsDeps());
    const read = await readSkillCards(zaki);
    expect([tried.ok, added.ok, read?.cards.length, read?.drafted]).toEqual([true, true, 1, { "board-pack": NOW.toISOString(), [SLUG]: NOW.toISOString() }]);
  });
});

describe("nodeDraftCardDeps", () => {
  it("lists the episodes the dry-run pick reads from the episode files: id, status, start, brain pages, outcome and earlier practice", async () => {
    const started = "2026-12-15T10:00:00.000Z";
    const written = { ...newEpisode({ id: E_NEW, session: "sess-1", title: "Synthetic chat", kind: "chat", task: null, project: null, started, trigger: null }), status: "closed" as const, outcome: outcomeWith([NOTE]) };
    await mkdir(path.join(zaki, "episodes", "2026-12"), { recursive: true });
    await writeFile(path.join(zaki, "episodes", "2026-12", `${E_NEW}.md`), renderEpisode(written));
    const deps = nodeDraftCardDeps({ run: async () => ({ ok: false, record: null, message: "not used" }) }, () => {});
    const practice = { ...written, id: E_OLD, earlier_practice: "2026-12-16" };
    await writeFile(path.join(zaki, "episodes", "2026-12", `${E_OLD}.md`), renderEpisode(practice));
    const listed = (await deps.listEpisodes(zaki)) ?? [];
    expect([...listed].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: E_OLD, status: "closed", started, brain_pages: [], outcome: outcomeWith([NOTE]), earlier_practice: "2026-12-16" },
      { id: E_NEW, status: "closed", started, brain_pages: [], outcome: outcomeWith([NOTE]), earlier_practice: null },
    ]);
  });
});

// BT-5h/T-0247 acceptance (T-0229 N-5): Approve, Not yet and Never change the cards file beside the learning run, so
// every change goes through one lock. K changes race; each reads the file and writes it whole, so without the lock all
// but one would be lost.
describe("the cards file lock (T-0247)", () => {
  it("keeps every change when draft tries, a new card and a card's removal race", async () => {
    const card = (slug: string) => ({ slug, version: 1, files: RENDERED, episodes: [E_OLD], digest: "a".repeat(64), dryRun: { episode: E_OLD, output: "o" }, hisVersion: "h" });
    const seeded = await addSkillCard(zaki, card(SLUG), cardsDeps({ random: () => "00000000000000a1" }));
    if (!seeded.ok) throw new Error("seed refused");
    const slugs = Array.from({ length: 8 }, (_, i) => `type-${i}`);
    const addDeps = cardsDeps({ random: () => "00000000000000b2" });
    const plain = cardsDeps();
    await Promise.all([
      ...slugs.map((slug) => recordDraftTried(zaki, slug, plain)),
      addSkillCard(zaki, card(CHILD), addDeps),
      actOnCard(zaki, seeded.card.id, async () => ({ ok: true }), plain),
    ]);
    const file = await readSkillCards(zaki);
    expect([file?.cards.map((c) => c.id), Object.keys(file?.drafted ?? {}).sort()]).toEqual([["sc-00000000000000b2"], [CHILD, SLUG, ...slugs].sort()]);
  });
});
