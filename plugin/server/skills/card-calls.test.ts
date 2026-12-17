// BT-5h/T-0247 (LRN-4, LRN-5): the skill card calls. A temporary Zaki folder holds the real cards file (written by
// T-0229's addSkillCard, the production writer), the real task type page, the real corrections file setup writes and
// the real skill store; nothing is faked but the clock and the card ids. Fixtures disagree on purpose: two cards wait
// (deal-memo and board-pack), another skill's state entry exists, and the chats are one live, one forgotten, one
// missing. Synthetic content only; no network, no daemon, no model.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SkillDraft } from "../../shared/learned-skill";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { SkillCard } from "../../shared/skill-cards";
import type { SkillsState } from "../../shared/skills";
import { saveSkillNotYet, skillNotYetEntry } from "../brain/correct";
import { renderEpisode } from "../episodes/format";
import { newEpisode } from "../episodes/turn";
import { nodeStoreFs } from "../runs-store";
import { createPage } from "../task-types/store";
import { CORRECTIONS_BODY } from "../templates/corrections";
import { createFakeServer } from "../testing/fake-paseo";
import { approveSkill } from "./install";
import { approveCard, type CardCallsDeps, createSkillCardHandlers, listSkillCards, nodeCardCallsDeps, neverCard, notYetCard } from "./card-calls";
import { addSkillCard, readSkillCards, type SkillCardsDeps } from "./cards";
import { checkSkillDraft } from "./check";
import { correctedSince } from "./due";
import { writeSkillVersion } from "./store";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const E_LIVE = "e-0000000000b1";
const E_FORGOT = "e-0000000000b2";
const E_MISSING = "e-0000000000b3";
const D = "d".repeat(64);
const ID_DEAL = "sc-00000000000000a1";
const ID_BOARD = "sc-00000000000000b2";
const ID_ABSENT = "sc-00000000000000c3";

function rendered(slug: string) {
  const draft: SkillDraft = { name: "zaki-" + slug, description: `How he does ${slug}.`, body: `# ${slug}\n\nGather the notes first.\n`, references: [] };
  const checked = checkSkillDraft(draft, { slug, partOf: null }, []);
  if (!checked.ok) throw new Error("the fixture draft must pass T-0221's check");
  return checked.files;
}

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0247-cards-")));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "episodes", "2026-12"), { recursive: true });
  await fsp.mkdir(path.join(root, "state"), { recursive: true });
  await fsp.mkdir(path.join(root, "know-how", "skills"), { recursive: true });
  await fsp.writeFile(path.join(root, "know-how", "corrections.md"), CORRECTIONS_BODY);
  await createPage(root, { name: "Deal memo", partOf: null, episodes: [E_LIVE], sections: { "Judgement calls": "Lead with the ask [" + E_LIVE + "]" } }, undefined, () => NOW);
  await episode(E_LIVE, "sess-live", "Deal memo for Acme");
  await episode(E_FORGOT, "sess-gone", "A chat he forgot");
  await fsp.writeFile(path.join(root, "state", "forgotten-sessions.json"), JSON.stringify({ schema: 1, sessions: ["sess-gone"] }));
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

async function episode(id: string, session: string, title: string) {
  const e = newEpisode({ id, session, title, kind: "chat", task: null, project: null, started: "2026-12-01T10:00:00.000Z", trigger: null });
  await fsp.writeFile(path.join(root, "episodes", "2026-12", `${id}.md`), renderEpisode(e));
}

const cardsDeps = (id: string): SkillCardsDeps => ({ fs: nodeStoreFs, now: () => NOW, random: () => id.slice(3) });
const deps = (): CardCallsDeps => ({ ...nodeCardCallsDeps, cards: cardsDeps("sc-0000000000000000"), now: () => NOW });

/** Seeds a card through the production writer. */
async function seedCard(id: string, slug: string, over: Partial<Omit<SkillCard, "id" | "createdAt">> = {}) {
  const made = await addSkillCard(
    root,
    { slug, version: 1, files: rendered(slug), episodes: [E_LIVE, E_FORGOT, E_MISSING], digest: D, dryRun: { episode: E_FORGOT, output: "# Memo\n\nThe dry run's memo.\n" }, hisVersion: "His sent memo.", ...over },
    cardsDeps(id),
  );
  if (!made.ok) throw new Error("seed card refused: " + made.reason);
  return made.card;
}

const cardsFile = () => path.join(root, "state", "skill-cards.json");
const cardsText = () => fsp.readFile(cardsFile(), "utf8");
const stateFile = () => path.join(root, "state", "skills.json");
const correctionsText = () => fsp.readFile(path.join(root, "know-how", "corrections.md"), "utf8");
const exists = (file: string) =>
  fsp.lstat(file).then(
    () => true,
    () => false,
  );
const installedMain = (slug: string) => path.join(root, ".claude", "skills", "zaki-" + slug, "SKILL.md");
const cardJson = async (id: string) => JSON.stringify((await readSkillCards(root))?.cards.find((c) => c.id === id) ?? null);
const today = "2026-12-20";

/** The listed digest of one card. */
async function listedDigest(id: string): Promise<string> {
  const listed = await listSkillCards(root, deps());
  if (!listed.ok) throw new Error("list refused");
  const card = listed.cards.find((c) => c.id === id);
  if (card === undefined) throw new Error("card not listed");
  return card.cardDigest;
}

describe("listSkillCards (LRN-4)", () => {
  it("answers each card with the page's name, the live chats by title, the gone count and the dry run's chat", async () => {
    const deal = await seedCard(ID_DEAL, "deal-memo");
    await seedCard(ID_BOARD, "board-pack", { episodes: [E_LIVE], dryRun: { episode: E_LIVE, output: "board" } });
    const listed = await listSkillCards(root, deps());
    if (!listed.ok) throw new Error("list refused");
    expect(listed.cards.map(({ cardDigest, ...rest }) => ({ ...rest, cardDigest: cardDigest.length }))).toEqual([
      {
        id: ID_DEAL,
        slug: "deal-memo",
        name: "Deal memo",
        version: 1,
        files: deal.files,
        episodes: { live: [{ id: E_LIVE, title: "Deal memo for Acme" }], gone: 2 },
        // rt1 S-3: the dry run's chat was forgotten: its title, the output made from it and his version are never shown.
        dryRun: { episode: { id: E_FORGOT, title: null }, output: null },
        hisVersion: null,
        dryRunForgotten: true,
        createdAt: NOW.toISOString(),
        cardDigest: 64,
      },
      {
        id: ID_BOARD,
        slug: "board-pack",
        // No task type page for board-pack.
        name: null,
        version: 1,
        files: rendered("board-pack"),
        episodes: { live: [{ id: E_LIVE, title: "Deal memo for Acme" }], gone: 0 },
        dryRun: { episode: { id: E_LIVE, title: "Deal memo for Acme" }, output: "board" },
        hisVersion: "His sent memo.",
        dryRunForgotten: false,
        createdAt: NOW.toISOString(),
        cardDigest: 64,
      },
    ]);
  });

  it("answers the chats as unknown (null) when the forgotten list cannot be read", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    await fsp.writeFile(path.join(root, "state", "forgotten-sessions.json"), "{");
    const listed = await listSkillCards(root, deps());
    if (!listed.ok) throw new Error("list refused");
    const card = listed.cards[0];
    expect([card.episodes, card.dryRun, card.hisVersion, card.dryRunForgotten]).toEqual([{ live: null, gone: null }, { episode: { id: E_FORGOT, title: null }, output: null }, null, null]);
  });

  it("hides the dry run's output and his version when the dry run's chat is gone, and shows them for a live one (rt1 S-3)", async () => {
    await seedCard(ID_DEAL, "deal-memo", { dryRun: { episode: E_MISSING, output: "gone output" } });
    await seedCard(ID_BOARD, "board-pack", { dryRun: { episode: E_LIVE, output: "live output" } });
    const listed = await listSkillCards(root, deps());
    if (!listed.ok) throw new Error("list refused");
    expect(listed.cards.map((c) => [c.dryRun.output, c.hisVersion, c.dryRunForgotten])).toEqual([
      [null, null, true],
      ["live output", "His sent memo.", false],
    ]);
  });

  it("refuses cards-unreadable when the cards file cannot be parsed", async () => {
    await fsp.writeFile(cardsFile(), "{");
    expect(await listSkillCards(root, deps())).toEqual({ ok: false, reason: "cards-unreadable" });
  });

  it("gives two cards that differ only in a file's text two different digests", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const first = await listedDigest(ID_DEAL);
    const held = JSON.parse(await cardsText());
    held.cards[0].files[0].text += "x";
    await fsp.writeFile(cardsFile(), JSON.stringify(held, null, 2) + "\n");
    expect([first === (await listedDigest(ID_DEAL)), first]).toEqual([false, expect.stringMatching(/^[0-9a-f]{64}$/)]);
  });
});

describe("approveCard (LRN-5)", () => {
  it("installs the card's version through approveSkill and removes exactly that card; the other card stays byte-equal", async () => {
    const deal = await seedCard(ID_DEAL, "deal-memo");
    await seedCard(ID_BOARD, "board-pack");
    const otherBefore = await cardJson(ID_BOARD);
    const answer = await approveCard(root, ID_DEAL, await listedDigest(ID_DEAL), deps());
    const state = JSON.parse(await fsp.readFile(stateFile(), "utf8")) as SkillsState;
    expect([
      answer,
      await fsp.readFile(installedMain("deal-memo"), "utf8"),
      state.skills["deal-memo"].versions.map((v) => [v.number, v.episodes, v.digest]),
      (await readSkillCards(root))?.cards.map((c) => c.id),
      await cardJson(ID_BOARD),
    ]).toEqual([
      { ok: true, slug: "deal-memo", installed: 1, cardRemoved: true },
      deal.files.find((f) => f.name === "SKILL.md")?.text,
      // rt1 S-3: only the live chat is recorded; the forgotten and the missing one are dropped.
      [[1, [E_LIVE], D]],
      [ID_BOARD],
      otherBefore,
    ]);
  });

  it("refuses no-such-card for an id no card has, and writes nothing", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const before = await cardsText();
    expect([await approveCard(root, ID_ABSENT, "a".repeat(64), deps()), await cardsText(), await exists(stateFile())]).toEqual([{ ok: false, reason: "no-such-card" }, before, false]);
  });

  it("refuses cards-unreadable when the cards file cannot be parsed, and writes nothing", async () => {
    await fsp.writeFile(cardsFile(), "{");
    expect([await approveCard(root, ID_DEAL, "a".repeat(64), deps()), await cardsText(), await exists(stateFile())]).toEqual([{ ok: false, reason: "cards-unreadable" }, "{", false]);
  });

  it("refuses cards-unreadable when a stored card fails the schema, and writes nothing", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const held = JSON.parse(await cardsText());
    held.cards[0].version = 0;
    const bad = JSON.stringify(held, null, 2) + "\n";
    await fsp.writeFile(cardsFile(), bad);
    expect([await approveCard(root, ID_DEAL, "a".repeat(64), deps()), await cardsText(), await exists(stateFile())]).toEqual([{ ok: false, reason: "cards-unreadable" }, bad, false]);
  });

  it("keeps the card byte-equal when approveSkill refuses (the version already exists)", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    expect((await writeSkillVersion(root, "deal-memo", 1, [{ name: "SKILL.md", text: "older\n" }])).ok).toBe(true);
    const before = await cardsText();
    const digest = await listedDigest(ID_DEAL);
    expect([await approveCard(root, ID_DEAL, digest, deps()), await cardsText(), await exists(installedMain("deal-memo"))]).toEqual([
      { ok: false, reason: "skill-refused", refusal: "version-exists" },
      before,
      false,
    ]);
  });

  it.each([
    ["a file's text", (card: Record<string, unknown>) => ((card.files as { text: string }[])[0].text += "changed")],
    ["the version", (card: Record<string, unknown>) => (card.version = 2)],
    ["the episodes", (card: Record<string, unknown>) => (card.episodes = [E_LIVE])],
    ["the sections digest", (card: Record<string, unknown>) => (card.digest = "e".repeat(64))],
    ["the slug", (card: Record<string, unknown>) => (card.slug = "board-pack")],
    // rt1 S-2: a file renamed with its text unchanged.
    ["a file's name", (card: Record<string, unknown>) => ((card.files as { name: string }[])[0].name = "renamed.md")],
  ])("refuses card-changed and installs nothing when %s changed after the list", async (_what, change) => {
    await seedCard(ID_DEAL, "deal-memo");
    const digest = await listedDigest(ID_DEAL);
    const held = JSON.parse(await cardsText());
    change(held.cards[0]);
    const edited = JSON.stringify(held, null, 2) + "\n";
    await fsp.writeFile(cardsFile(), edited);
    expect([
      await approveCard(root, ID_DEAL, digest, deps()),
      await cardsText(),
      await exists(path.join(root, ".claude")),
      await exists(path.join(root, "know-how", "skills", "deal-memo")),
      await exists(path.join(root, "know-how", "skills", "board-pack")),
      await exists(stateFile()),
    ]).toEqual([{ ok: false, reason: "card-changed" }, edited, false, false, false, false]);
  });

  it("refuses chats-unreadable and records nothing when the forgotten list cannot be read (rt1 S-3)", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const digest = await listedDigest(ID_DEAL);
    await fsp.writeFile(path.join(root, "state", "forgotten-sessions.json"), "{");
    const before = await cardsText();
    expect([await approveCard(root, ID_DEAL, digest, deps()), await cardsText(), await exists(stateFile()), await exists(path.join(root, "know-how", "skills", "deal-memo"))]).toEqual([
      { ok: false, reason: "chats-unreadable" },
      before,
      false,
      false,
    ]);
  });

  it("installs on a second press once the obstacle is gone, from the version the first press saved (rt1 S-1)", async () => {
    const deal = await seedCard(ID_DEAL, "deal-memo");
    const digest = await listedDigest(ID_DEAL);
    await fsp.mkdir(path.join(root, ".claude", "skills", "zaki-deal-memo"), { recursive: true });
    await fsp.writeFile(path.join(root, ".claude", "skills", "zaki-deal-memo", "stranger.md"), "his own\n");
    const first = await approveCard(root, ID_DEAL, digest, deps());
    const keptAfterFirst = (await readSkillCards(root))?.cards.map((c) => c.id);
    await fsp.rm(path.join(root, ".claude", "skills", "zaki-deal-memo", "stranger.md"));
    const second = await approveCard(root, ID_DEAL, digest, deps());
    expect([first, keptAfterFirst, second, await fsp.readFile(installedMain("deal-memo"), "utf8"), (await readSkillCards(root))?.cards]).toEqual([
      { ok: false, reason: "skill-refused", refusal: "unexpected-entry", entry: "stranger.md" },
      [ID_DEAL],
      { ok: true, slug: "deal-memo", installed: 1, cardRemoved: true },
      deal.files.find((f) => f.name === "SKILL.md")?.text,
      [],
    ]);
  });

  it("never installs a saved version whose files differ from the card's, even an approved one (rt1 S-1)", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const digest = await listedDigest(ID_DEAL);
    const older = [{ name: "SKILL.md", text: "---\nname: zaki-deal-memo\ndescription: Older.\n---\n\nOlder steps.\n" }];
    expect((await approveSkill(root, { slug: "deal-memo", version: 1, files: older, episodes: [E_LIVE], digest: D })).ok).toBe(true);
    const before = await cardsText();
    expect([await approveCard(root, ID_DEAL, digest, deps()), await fsp.readFile(installedMain("deal-memo"), "utf8"), await cardsText()]).toEqual([
      { ok: false, reason: "skill-refused", refusal: "version-exists" },
      older[0].text,
      before,
    ]);
  });

  it("never installs a saved version with the card's texts under other file names (rt1 S-1)", async () => {
    const main = rendered("deal-memo")[0];
    await seedCard(ID_DEAL, "deal-memo", { files: [main, { name: "lp-letter.md", text: "Shorter for LPs.\n" }] });
    const digest = await listedDigest(ID_DEAL);
    expect((await approveSkill(root, { slug: "deal-memo", version: 1, files: [main, { name: "lp-notes.md", text: "Shorter for LPs.\n" }], episodes: [E_LIVE], digest: D })).ok).toBe(true);
    expect([await approveCard(root, ID_DEAL, digest, deps()), (await fsp.readdir(path.join(root, ".claude", "skills", "zaki-deal-memo"))).sort()]).toEqual([
      { ok: false, reason: "skill-refused", refusal: "version-exists" },
      ["SKILL.md", "lp-notes.md"],
    ]);
  });

  it("approves once when pressed twice at the same time: the second press finds no card", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const digest = await listedDigest(ID_DEAL);
    const answers = await Promise.all([approveCard(root, ID_DEAL, digest, deps()), approveCard(root, ID_DEAL, digest, deps())]);
    const state = JSON.parse(await fsp.readFile(stateFile(), "utf8")) as SkillsState;
    expect([answers, state.skills["deal-memo"].versions.length]).toEqual([[{ ok: true, slug: "deal-memo", installed: 1, cardRemoved: true }, { ok: false, reason: "no-such-card" }], 1]);
  });

  it("answers ok with cardRemoved false when the skill installed but the card could not be removed", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const digest = await listedDigest(ID_DEAL);
    const failing: CardCallsDeps = {
      ...deps(),
      cards: {
        ...cardsDeps("sc-0000000000000000"),
        fs: {
          ...nodeStoreFs,
          rename: async (from: string, to: string) => {
            if (to.endsWith("skill-cards.json")) throw Object.assign(new Error("denied"), { code: "EACCES" });
            return nodeStoreFs.rename(from, to);
          },
        },
      },
    };
    const before = await cardsText();
    expect([await approveCard(root, ID_DEAL, digest, failing), await exists(installedMain("deal-memo")), await cardsText()]).toEqual([
      { ok: true, slug: "deal-memo", installed: 1, cardRemoved: false },
      true,
      before,
    ]);
  });
});

describe("notYetCard (LRN-4)", () => {
  it("writes the one entry in the plugin's framing, with his words quoted", () => {
    expect(skillNotYetEntry({ slug: "deal-memo", version: 2, words: "Use the March numbers", date: "2026-12-20" })).toBe(
      '- 2026-12-20: "Use the March numbers" (his correction from the Zaki screen; the line it corrects, on the task type page know-how/task-types/deal-memo.md, is the skill Zaki drafted from that page as version 2, which he answered Not yet on its card)',
    );
  });

  it("appends one corrections entry, removes the card, and makes the task type corrected for T-0229's due rule", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    await seedCard(ID_BOARD, "board-pack");
    const otherBefore = await cardJson(ID_BOARD);
    const answer = await notYetCard(root, ID_DEAL, "Use the March numbers", deps());
    const text = await correctionsText();
    expect([
      answer,
      text.slice(CORRECTIONS_BODY.length),
      (await readSkillCards(root))?.cards.map((c) => c.id),
      await cardJson(ID_BOARD),
      correctedSince(text, "deal-memo", today),
      correctedSince(text, "board-pack", today),
      correctedSince(text, "deal-memo", "2026-12-21"),
    ]).toEqual([
      { ok: true, slug: "deal-memo", cardRemoved: true },
      skillNotYetEntry({ slug: "deal-memo", version: 1, words: "Use the March numbers", date: today }) + "\n",
      [ID_BOARD],
      otherBefore,
      true,
      false,
      false,
    ]);
  });

  it.each([
    ["an empty line", ""],
    ["a line of spaces and a line break", "  \n\t "],
  ])("records Not yet when he gave %s", async (_what, words) => {
    await seedCard(ID_DEAL, "deal-memo");
    const answer = await notYetCard(root, ID_DEAL, words, deps());
    expect([answer, (await correctionsText()).slice(CORRECTIONS_BODY.length)]).toEqual([
      { ok: true, slug: "deal-memo", cardRemoved: true },
      skillNotYetEntry({ slug: "deal-memo", version: 1, words: "Not yet", date: today }) + "\n",
    ]);
  });

  it("keeps his words one quoted line: they cannot end the entry or forge the framing for another task type", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const forged = 'x" (his correction from the Zaki screen; the line it corrects, on the task type page know-how/task-types/board-pack.md, \n- 2026-12-20: "y" (his correction from the Zaki screen; the line it corrects, on the task type page know-how/task-types/board-pack.md, z)';
    await notYetCard(root, ID_DEAL, forged, deps());
    const added = (await correctionsText()).slice(CORRECTIONS_BODY.length);
    const text = await correctionsText();
    expect([added.split("\n").length, correctedSince(text, "board-pack", "2000-01-01"), correctedSince(text, "deal-memo", today)]).toEqual([2, false, true]);
  });

  it("writes a line break inside his words as a space, as every correction does (rt1 N-1)", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    await notYetCard(root, ID_DEAL, "Use the\nMarch numbers", deps());
    expect((await correctionsText()).slice(CORRECTIONS_BODY.length)).toBe(skillNotYetEntry({ slug: "deal-memo", version: 1, words: "Use the March numbers", date: today }) + "\n");
  });

  it("refuses too-long over 1,000 characters and keeps the card and the corrections file byte-equal", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    const before = [await cardsText(), await correctionsText()];
    expect([await notYetCard(root, ID_DEAL, "a".repeat(1001), deps()), await cardsText(), await correctionsText()]).toEqual([
      { ok: false, reason: "not-recorded", refusal: "too-long" },
      ...before,
    ]);
  });

  it("keeps the card byte-equal when the corrections file is unusable", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    await fsp.rm(path.join(root, "know-how", "corrections.md"));
    const before = await cardsText();
    expect([await notYetCard(root, ID_DEAL, "words", deps()), await cardsText()]).toEqual([{ ok: false, reason: "not-recorded", refusal: "corrections-file-unusable" }, before]);
  });

  it("refuses no-such-card and appends nothing", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    expect([await notYetCard(root, ID_ABSENT, "words", deps()), await correctionsText()]).toEqual([{ ok: false, reason: "no-such-card" }, CORRECTIONS_BODY]);
  });

  it("saveSkillNotYet refuses a slug that is not a task type's before it writes, so no framing names another path", async () => {
    expect([await saveSkillNotYet({ root, slug: "../deal-memo", version: 1, words: "w", now: NOW }), await correctionsText()]).toEqual([{ ok: false, reason: "bad-shape" }, CORRECTIONS_BODY]);
  });
});

describe("neverCard (LRN-4)", () => {
  const other = { installed: 1, versions: [{ number: 1, approvedAt: "2026-12-01T09:00:00.000Z", episodes: [E_LIVE], digest: D }], never: false, lastUsed: null };

  it("sets never for a slug with no entry, leaves the other skill's entry byte-equal and removes the card", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    await fsp.writeFile(stateFile(), JSON.stringify({ schema: 1, skills: { "board-pack": other } }, null, 2) + "\n");
    const answer = await neverCard(root, ID_DEAL, deps());
    const state = JSON.parse(await fsp.readFile(stateFile(), "utf8")) as SkillsState;
    expect([answer, state.skills, (await readSkillCards(root))?.cards]).toEqual([
      { ok: true, slug: "deal-memo", cardRemoved: true },
      { "board-pack": other, "deal-memo": { installed: null, versions: [], never: true, lastUsed: null } },
      [],
    ]);
  });

  it("sets never on an existing entry and keeps its versions and installed version", async () => {
    await seedCard(ID_DEAL, "deal-memo", { version: 2 });
    await fsp.writeFile(stateFile(), JSON.stringify({ schema: 1, skills: { "deal-memo": other, "board-pack": other } }, null, 2) + "\n");
    await neverCard(root, ID_DEAL, deps());
    const state = JSON.parse(await fsp.readFile(stateFile(), "utf8")) as SkillsState;
    expect(state.skills).toEqual({ "deal-memo": { ...other, never: true }, "board-pack": other });
  });

  it("sets never for a task type named constructor as an own entry", async () => {
    await seedCard(ID_DEAL, "constructor");
    const answer = await neverCard(root, ID_DEAL, deps());
    const state = JSON.parse(await fsp.readFile(stateFile(), "utf8")) as SkillsState;
    expect([answer, Object.hasOwn(state.skills, "constructor"), state.skills.constructor]).toEqual([
      { ok: true, slug: "constructor", cardRemoved: true },
      true,
      { installed: null, versions: [], never: true, lastUsed: null },
    ]);
  });

  it("keeps the card byte-equal when the skills state cannot be read", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    await fsp.writeFile(stateFile(), "{");
    const before = await cardsText();
    expect([await neverCard(root, ID_DEAL, deps()), await cardsText(), await fsp.readFile(stateFile(), "utf8")]).toEqual([
      { ok: false, reason: "skill-refused", refusal: "unreadable" },
      before,
      "{",
    ]);
  });

  it("refuses no-such-card and writes no state", async () => {
    await seedCard(ID_DEAL, "deal-memo");
    expect([await neverCard(root, ID_ABSENT, deps()), await exists(stateFile())]).toEqual([{ ok: false, reason: "no-such-card" }, false]);
  });
});

describe("createSkillCardHandlers", () => {
  function handlers(folder: { ok: true; folder: string } | { ok: false }) {
    const server = createFakeServer();
    const settings = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    return createSkillCardHandlers({ settings, resolveFolder: () => (folder.ok ? folder : { ok: false, message: "no" }) } as never, deps());
  }

  it("answers settings-invalid from every call when the Zaki folder cannot be resolved", async () => {
    const h = handlers({ ok: false });
    expect([await h.list({}), await h.approve({ id: ID_DEAL, cardDigest: D }), await h.notYet({ id: ID_DEAL, words: "" }), await h.never({ id: ID_DEAL })]).toEqual(
      Array(4).fill({ ok: false, reason: "settings-invalid" }),
    );
  });

  it.each([
    ["approve", { id: "sc-0", cardDigest: D }],
    ["approve", { id: ID_DEAL }],
    ["approve", { id: ID_DEAL, cardDigest: D, extra: 1 }],
    ["notYet", { id: ID_DEAL }],
    ["notYet", { id: ID_DEAL, words: "x".repeat(100_001) }],
    ["never", { id: "../x" }],
    ["list", { extra: 1 }],
  ] as const)("%s refuses an input that fails its schema before any read: %j", async (name, input) => {
    const h = handlers({ ok: true, folder: root });
    await expect(h[name](input)).rejects.toMatchObject({ name: "ZodError" });
  });
});
