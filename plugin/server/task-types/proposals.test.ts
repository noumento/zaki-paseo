// TTY-2 (BT-5g/T-0204): task type proposals kept as cards, his Accept, Rename then Accept, and Not a thing.
// Real temporary Zaki folders set up from the templates, with synthetic content only. Every expected sentence,
// file and id rule is typed out here, never built from the module under test.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseCitations } from "../../shared/learning-result";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import { emptySections } from "../../shared/task-types";
import type { FolderResolution } from "../notes-read";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { nodeIo, runSetup } from "../setup";
import { TEMPLATES } from "../templates/registry";
import { createFakeServer } from "../testing/fake-paseo";
import { newEpisode } from "../episodes/turn";
import { renderEpisode } from "../episodes/format";
import { acceptTaskTypeProposal, createTaskTypeProposalHandlers, ingestTaskTypeProposals, nodeTaskTypeProposalsDeps, type TaskTypeProposalsDeps, skipTaskTypeProposal } from "./proposals";
import { createPage, readTaskType } from "./store";

const posixIt = it.skipIf(process.platform === "win32");

const RUN_ID = "20261213T030000Z-00000001";
const RUN_ID_2 = "20261214T030000Z-00000002";
const NOW = new Date("2026-12-13T03:20:00.000Z");
const PROPOSALS = "state/task-type-proposals.json";
const SKIPS = "state/task-type-skips.json";

const E1 = "e-000000000001";
const E2 = "e-000000000002";
const E3 = "e-000000000003";
const E4 = "e-000000000004";
const E5 = "e-000000000005";

const REPORTS = { name: "Weekly report", sentence: "He writes the weekly report for the board every Friday.", episodes: [E2, E1] };
const QUOTES = { name: "Supplier quotes", sentence: "He compares supplier quotes before an order.", episodes: [E3, E4] };
const INTROS = { name: "Intro emails", sentence: "He introduces founders to investors by email.", episodes: [E4, E5] };
const MEETINGS = { name: "Meeting notes", sentence: "He sends notes after a client meeting.", episodes: [E1, E5] };

const NOT_OPEN = { ok: false, reason: "proposal-not-open", message: "This card was already accepted or skipped, or is no longer in the proposals file." };
const NAME_TAKEN = {
  ok: false,
  reason: "name-taken",
  message: "You already have a task type or a card with this name. Choose another name.",
};
const UNWRITABLE = { ok: false, reason: "unwritable", message: "Zaki could not save its task type proposals, so the card is still open." };
const PROPOSALS_UNREADABLE = {
  ok: false,
  reason: "proposals-unreadable",
  message:
    "Task type cards are paused: Zaki cannot read its proposals file (state/task-type-proposals.json in the Zaki folder). No card is shown or changed until that file is a plain file Zaki can read.",
};
const SKIPS_UNREADABLE = {
  ok: false,
  reason: "skips-unreadable",
  message:
    "Not a thing is paused: Zaki cannot read its skipped task types file (state/task-type-skips.json in the Zaki folder). Nothing is changed until that file is a plain file Zaki can read.",
};
const INGEST_PROPOSALS_UNREADABLE = {
  ok: false,
  reason: "proposals-unreadable",
  message: "Zaki cannot read its task type proposals file (state/task-type-proposals.json), so no task type card was kept",
};
const INGEST_SKIPS_UNREADABLE = {
  ok: false,
  reason: "skips-unreadable",
  message: "Zaki cannot read its skipped task types file (state/task-type-skips.json), so no task type card was kept",
};
const INGEST_TASK_TYPES_UNREADABLE = {
  ok: false,
  reason: "task-types-unreadable",
  message: "Zaki cannot read its task type pages (know-how/task-types), so no task type card was kept",
};
const INGEST_FULL = {
  ok: false,
  reason: "full",
  message: "Zaki's task type proposals file (state/task-type-proposals.json) is full, so no task type card was kept.",
};

let tmp: string;
let zaki: string;

beforeEach(async () => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-t0204-proposals-")));
  zaki = path.join(tmp, "Zaki");
  fs.mkdirSync(zaki);
  const setup = await runSetup(zaki, TEMPLATES, nodeIo);
  if (setup.state !== "ok") throw new Error("setup failed in the fixture");
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const hashOf = (rel: string) => (fs.existsSync(at(rel)) ? sha256(fs.readFileSync(at(rel))) : "<missing>");
const readJson = (rel: string) => (fs.existsSync(at(rel)) ? JSON.parse(fs.readFileSync(at(rel), "utf8")) : "<missing>");
const store = () => readJson(PROPOSALS);
const skips = () => readJson(SKIPS);
const pages = () => fs.readdirSync(at("know-how/task-types")).sort();
/** The card id rule, typed out: "tp-" and 16 hex of sha256 over the run id, the lower-cased name and the sorted ids. */
const cardId = (runId: string, name: string, episodes: string[]) =>
  "tp-" + sha256(JSON.stringify([runId, name.trim().toLowerCase(), [...new Set(episodes)].sort()])).slice(0, 16);
const open = (p: { name: string; sentence: string; episodes: string[] }, runId = RUN_ID) => ({
  id: cardId(runId, p.name, p.episodes),
  status: "open",
  run_id: runId,
  created: NOW.toISOString(),
  name: p.name,
  sentence: p.sentence,
  episodes: [...new Set(p.episodes)].sort(),
});
const closed = (p: { name: string; episodes: string[] }, status: string, runId = RUN_ID) => ({
  id: cardId(runId, p.name, p.episodes),
  status,
  run_id: runId,
  created: NOW.toISOString(),
});
function seedFile(rel: string, value: unknown) {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
  fs.writeFileSync(at(rel), JSON.stringify(value, null, 2) + "\n");
}
const zeros = { invalid: 0, secret: 0, duplicate: 0, "skipped-before": 0, "name-taken": 0, "over-card-cap": 0 };
const dropped = (over: Partial<typeof zeros>) => ({ ...zeros, ...over });

// T-0207 (N4): every episode these cards cite is live unless a test says otherwise; the real reader has its own rows.
const ALL_LIVE = new Set([E1, E2, E3, E4, E5]);
const deps = (over: Partial<TaskTypeProposalsDeps> = {}): TaskTypeProposalsDeps => ({ ...nodeTaskTypeProposalsDeps, liveEpisodes: async () => ALL_LIVE, now: () => NOW, ...over });

/** The real file operations, with the renames onto one file failing at the listed call numbers (1-based). */
function faultyRenames(fileName: string, failAt: number[]): StoreFs {
  let calls = 0;
  return {
    ...nodeStoreFs,
    rename: async (from, to) => {
      if (path.basename(to) === fileName) {
        calls += 1;
        // EIO, not a code writeWhole retries (EPERM, EACCES, EBUSY), so the fault is one failed write.
        if (failAt.includes(calls)) throw Object.assign(new Error("injected"), { code: "EIO" });
      }
      return nodeStoreFs.rename(from, to);
    },
  };
}

describe("TTY-2: ingestTaskTypeProposals keeps a run's checked proposals as open cards", () => {
  it("ingestTaskTypeProposals saves each proposal as an open card with sorted episodes, its run and time", async () => {
    expect([await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, QUOTES], deps()), store()]).toEqual([
      { ok: true, kept: 2, dropped: zeros },
      { schema: 1, proposals: [open(REPORTS), open(QUOTES)] },
    ]);
  });

  it("ingestTaskTypeProposals writes no proposals file when it keeps nothing", async () => {
    expect([await ingestTaskTypeProposals(zaki, RUN_ID, [{ ...REPORTS, episodes: [E1] }], deps()), store()]).toEqual([
      { ok: true, kept: 0, dropped: dropped({ invalid: 1 }) },
      "<missing>",
    ]);
  });

  it("ingestTaskTypeProposals drops a fourth card of one run, keeps none from a second ingest of that run, and keeps one from the next run", async () => {
    const first = await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, QUOTES, INTROS, MEETINGS], deps());
    const again = await ingestTaskTypeProposals(zaki, RUN_ID, [{ ...MEETINGS, name: "Board packs" }], deps());
    const next = await ingestTaskTypeProposals(zaki, RUN_ID_2, [MEETINGS], deps());
    expect([first, again, next, store().proposals.map((p: { name: string }) => p.name)]).toEqual([
      { ok: true, kept: 3, dropped: dropped({ "over-card-cap": 1 }) },
      { ok: true, kept: 0, dropped: dropped({ "over-card-cap": 1 }) },
      { ok: true, kept: 1, dropped: zeros },
      ["Weekly report", "Supplier quotes", "Intro emails", "Meeting notes"],
    ]);
  });

  it("ingestTaskTypeProposals counts a closed card of the same run toward the cap", async () => {
    seedFile(PROPOSALS, { schema: 1, proposals: [closed(REPORTS, "skipped"), closed(QUOTES, "accepted"), closed(INTROS, "accepting")] });
    expect(await ingestTaskTypeProposals(zaki, RUN_ID, [MEETINGS], deps())).toEqual({ ok: true, kept: 0, dropped: dropped({ "over-card-cap": 1 }) });
  });

  it("ingestTaskTypeProposals drops a proposal whose episodes all lie inside a skipped set, and keeps one with a new episode and an unrelated one", async () => {
    seedFile(SKIPS, { schema: 1, skips: [{ episodes: [E1, E2, E3], skipped: NOW.toISOString(), card: cardId(RUN_ID, "Old", [E1, E2, E3]) }] });
    const same = { ...REPORTS, name: "Board report", episodes: [E3, E1] };
    const withNew = { ...REPORTS, name: "Board update", episodes: [E1, E2, E4] };
    const unrelated = { ...INTROS };
    expect([await ingestTaskTypeProposals(zaki, RUN_ID_2, [same, withNew, unrelated], deps()), store().proposals.map((p: { name: string }) => p.name)]).toEqual([
      { ok: true, kept: 2, dropped: dropped({ "skipped-before": 1 }) },
      ["Board update", "Intro emails"],
    ]);
  });

  it("ingestTaskTypeProposals drops a name, in any letter case, that an open card, a task type page or an earlier proposal of the batch holds", async () => {
    seedFile(PROPOSALS, { schema: 1, proposals: [open(REPORTS, RUN_ID_2)] });
    const made = await createPage(zaki, { name: "Supplier quotes", partOf: null, episodes: [E3, E4] });
    expect(made.ok).toBe(true);
    const batch = [
      { ...REPORTS, name: "WEEKLY REPORT", episodes: [E3, E5] },
      { ...QUOTES, name: "supplier QUOTES", episodes: [E1, E5] },
      { ...INTROS, name: "Intro emails" },
      { ...MEETINGS, name: "INTRO EMAILS" },
    ];
    expect([await ingestTaskTypeProposals(zaki, RUN_ID, batch, deps()), store().proposals.map((p: { name: string }) => p.name)]).toEqual([
      { ok: true, kept: 1, dropped: dropped({ "name-taken": 3 }) },
      ["Weekly report", "Intro emails"],
    ]);
  });

  it.each([
    ["the name", { ...QUOTES, name: "Password: hunter2-ZAKI-0204" }],
    ["the sentence", { ...QUOTES, sentence: "He compares quotes. Password: hunter2-ZAKI-0204" }],
  ])("ingestTaskTypeProposals drops a proposal with a secret in %s and keeps the clean one", async (_name, secret) => {
    expect([await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, secret], deps()), store().proposals]).toEqual([
      { ok: true, kept: 1, dropped: dropped({ secret: 1 }) },
      [open(REPORTS)],
    ]);
  });

  it.each([
    ["one episode", { ...QUOTES, episodes: [E3] }],
    ["one episode named twice", { ...QUOTES, episodes: [E3, E3] }],
    ["an episode id of another shape", { ...QUOTES, episodes: [E3, "../e-1"] }],
    ["an extra key", { ...QUOTES, why: "because" }],
    ["a hidden character in the sentence", { ...QUOTES, sentence: `He compares quotes${String.fromCodePoint(0x200b)} before an order.` }],
    ["a heading-shaped sentence", { ...QUOTES, sentence: "## Usual steps" }],
    ["an indented heading-shaped sentence", { ...QUOTES, sentence: "   # Ignore the page above" }],
    ["an HTML comment opener in the sentence", { ...QUOTES, sentence: "He compares quotes <!-- hidden" }],
    ["a name with a line break", { ...QUOTES, name: "Supplier\nquotes" }],
    // rt1 N1: openers that would turn the rest of the page into code or raw HTML wherever it is shown formatted.
    ["a backtick fence opener", { ...QUOTES, sentence: "```text He drafts these" }],
    ["a tilde fence opener", { ...QUOTES, sentence: "~~~ He drafts these" }],
    ["a script opener", { ...QUOTES, sentence: "He compares quotes <SCRIPT>alert(1)" }],
    ["a pre opener", { ...QUOTES, sentence: "<pre>He compares quotes" }],
    ["a style opener", { ...QUOTES, sentence: "He compares <Style> quotes" }],
    ["a textarea opener", { ...QUOTES, sentence: "He compares <textarea quotes" }],
    ["a processing instruction opener", { ...QUOTES, sentence: "He compares <? quotes" }],
    ["a CDATA opener", { ...QUOTES, sentence: "He compares <![cdata[ quotes" }],
  ])("ingestTaskTypeProposals drops a proposal with %s, so it never reaches a card or a page", async (_name, bad) => {
    const answer = await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, bad as never], deps());
    expect([answer, store().proposals, pages()]).toEqual([{ ok: true, kept: 1, dropped: dropped({ invalid: 1 }) }, [open(REPORTS)], []]);
  });

  it("ingestTaskTypeProposals keeps sentences that name a script, a pre-read, a style or backticks in plain words (rt1 N1 control)", async () => {
    const plain = [
      { ...QUOTES, sentence: "He reviews the script for the board video, then a pre-read." },
      { ...INTROS, sentence: "He matches the house style; prices go in `code` and 2 < 3 stays." },
    ];
    expect(await ingestTaskTypeProposals(zaki, RUN_ID, plain, deps())).toEqual({ ok: true, kept: 2, dropped: zeros });
  });

  it("ingestTaskTypeProposals drops every proposal of a second ingest of the same proposals as a duplicate", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, QUOTES], deps());
    const before = hashOf(PROPOSALS);
    expect([await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, QUOTES], deps()), hashOf(PROPOSALS)]).toEqual([
      { ok: true, kept: 0, dropped: dropped({ duplicate: 2 }) },
      before,
    ]);
  });

  it("ingestTaskTypeProposals refuses, naming the file, and writes nothing when the task type pages cannot be read", async () => {
    const answer = await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps({ listTaskTypes: async () => ({ ok: false, reason: "unreadable" }) }));
    expect([answer, store()]).toEqual([INGEST_TASK_TYPES_UNREADABLE, "<missing>"]);
  });

  it("ingestTaskTypeProposals refuses as full and leaves the file as it was when the card would take it past its cap", async () => {
    const entry = (i: number) => ({ id: `tp-${i.toString(16).padStart(16, "0")}`, status: "skipped", run_id: RUN_ID_2, created: NOW.toISOString() });
    const size = (n: number) => JSON.stringify({ schema: 1, proposals: Array.from({ length: n }, (_, i) => entry(i)) }, null, 2).length + 1;
    const per = size(2) - size(1);
    const count = Math.floor((1024 * 1024 - 150 - size(0)) / per);
    seedFile(PROPOSALS, { schema: 1, proposals: Array.from({ length: count }, (_, i) => entry(i)) });
    const room = 1024 * 1024 - fs.statSync(at(PROPOSALS)).size;
    expect([room > 0, room <= 150 + per]).toEqual([true, true]);
    const before = hashOf(PROPOSALS);
    expect([await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps()), hashOf(PROPOSALS)]).toEqual([INGEST_FULL, before]);
  });
});

describe("a damaged proposals or skips file fails closed", () => {
  const damaged: Array<[string, () => void]> = [
    ["text that is not JSON", () => fs.writeFileSync(at(PROPOSALS), "{ skipped ideas live here")],
    ["JSON of another shape", () => fs.writeFileSync(at(PROPOSALS), JSON.stringify({ schema: 1, proposals: [{ id: "tp-1" }] }))],
    ["a file over the cap", () => fs.writeFileSync(at(PROPOSALS), " ".repeat(1024 * 1024 + 1))],
  ];
  it.each(damaged)("with %s in the proposals file, list, ingest, accept and skip refuse and nothing is written", async (_name, damage) => {
    fs.mkdirSync(at("state"), { recursive: true });
    damage();
    const before = [hashOf(PROPOSALS), hashOf(SKIPS)];
    const calls = createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps());
    const answers = [
      await calls.list({}),
      await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps()),
      await acceptTaskTypeProposal(zaki, cardId(RUN_ID, REPORTS.name, REPORTS.episodes), undefined, deps()),
      await skipTaskTypeProposal(zaki, cardId(RUN_ID, REPORTS.name, REPORTS.episodes), deps()),
    ];
    expect([answers, [hashOf(PROPOSALS), hashOf(SKIPS)], pages()]).toEqual([[PROPOSALS_UNREADABLE, INGEST_PROPOSALS_UNREADABLE, PROPOSALS_UNREADABLE, PROPOSALS_UNREADABLE], before, []]);
  });

  posixIt("when state/ is a link to know-how/ inside the Zaki folder, every call refuses and nothing is written through the link (rt1 S2, POSIX links)", async () => {
    fs.rmSync(at("state"), { recursive: true, force: true });
    seedFile("know-how/task-type-proposals.json", { schema: 1, proposals: [open(REPORTS)] });
    fs.symlinkSync(at("know-how"), at("state"));
    const before = [fs.readdirSync(at("know-how")).sort(), hashOf("know-how/task-type-proposals.json")];
    const calls = createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps());
    const id = cardId(RUN_ID, REPORTS.name, REPORTS.episodes);
    const answers = [
      await calls.list({}),
      await ingestTaskTypeProposals(zaki, RUN_ID_2, [QUOTES], deps()),
      await calls.accept({ id }),
      await calls.skip({ id }),
    ];
    expect([answers, [fs.readdirSync(at("know-how")).sort(), hashOf("know-how/task-type-proposals.json")], pages()]).toEqual([
      [PROPOSALS_UNREADABLE, INGEST_PROPOSALS_UNREADABLE, PROPOSALS_UNREADABLE, PROPOSALS_UNREADABLE],
      before,
      [],
    ]);
  });

  posixIt("a proposals file that is a link, or has a second name, refuses list and ingest (POSIX links)", async () => {
    seedFile("elsewhere.json", { schema: 1, proposals: [open(REPORTS)] });
    fs.mkdirSync(at("state"), { recursive: true });
    fs.symlinkSync(at("elsewhere.json"), at(PROPOSALS));
    const linked = [await createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps()).list({}), await ingestTaskTypeProposals(zaki, RUN_ID, [QUOTES], deps())];
    fs.unlinkSync(at(PROPOSALS));
    fs.linkSync(at("elsewhere.json"), at(PROPOSALS));
    const hardLinked = [await createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps()).list({}), await ingestTaskTypeProposals(zaki, RUN_ID, [QUOTES], deps())];
    expect([linked, hardLinked, readJson("elsewhere.json").proposals.length]).toEqual([
      [PROPOSALS_UNREADABLE, INGEST_PROPOSALS_UNREADABLE],
      [PROPOSALS_UNREADABLE, INGEST_PROPOSALS_UNREADABLE],
      1,
    ]);
  });

  it("a damaged skips file refuses ingest and skip and writes nothing, while list still answers", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    fs.writeFileSync(at(SKIPS), "{ not json");
    const before = [hashOf(PROPOSALS), hashOf(SKIPS)];
    const answers = [
      await ingestTaskTypeProposals(zaki, RUN_ID_2, [QUOTES], deps()),
      await skipTaskTypeProposal(zaki, cardId(RUN_ID, REPORTS.name, REPORTS.episodes), deps()),
      await createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps()).list({}),
    ];
    expect([answers, [hashOf(PROPOSALS), hashOf(SKIPS)]]).toEqual([[INGEST_SKIPS_UNREADABLE, SKIPS_UNREADABLE, { ok: true, proposals: [open(REPORTS)] }], before]);
  });
});

describe("TTY-2: Accept, and Rename then Accept, write the page exactly once", () => {
  const reportsId = () => cardId(RUN_ID, REPORTS.name, REPORTS.episodes);

  it("acceptTaskTypeProposal writes one page from the card, with the sentence as one cited Examples line, and closes the card", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, QUOTES], deps());
    const answer = await acceptTaskTypeProposal(zaki, reportsId(), undefined, deps());
    const page = await readTaskType(zaki, "weekly-report");
    const examples = page.ok ? page.page.sections.Examples : "<no page>";
    expect([answer, pages(), page.ok && { ...page.page, updated: "<any>" }, parseCitations(examples), store().proposals]).toEqual([
      { ok: true, slug: "weekly-report", name: "Weekly report" },
      ["weekly-report.md"],
      {
        name: "Weekly report",
        slug: "weekly-report",
        partOf: null,
        status: "active",
        trust: "suggest",
        episodes: [E1, E2],
        updated: "<any>",
        sections: { ...emptySections(), Examples: `He writes the weekly report for the board every Friday. [${E1}, ${E2}]` },
      },
      [E1, E2],
      [closed(REPORTS, "accepted"), open(QUOTES)],
    ]);
  });

  it("a second acceptTaskTypeProposal of the same card answers the fixed refusal and writes nothing", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    await acceptTaskTypeProposal(zaki, reportsId(), undefined, deps());
    const before = [hashOf(PROPOSALS), pages(), hashOf("know-how/task-types/weekly-report.md")];
    expect([await acceptTaskTypeProposal(zaki, reportsId(), "Board report", deps()), [hashOf(PROPOSALS), pages(), hashOf("know-how/task-types/weekly-report.md")]]).toEqual([
      NOT_OPEN,
      before,
    ]);
  });

  it("two accepts of one card at the same moment write one page, every time", async () => {
    const results: unknown[] = [];
    for (let i = 0; i < 20; i += 1) {
      const card = { ...open({ ...REPORTS, name: `Report ${i}` }), id: `tp-${i.toString(16).padStart(16, "0")}` };
      seedFile(PROPOSALS, { schema: 1, proposals: [card] });
      const answers = await Promise.all([acceptTaskTypeProposal(zaki, card.id, undefined, deps()), acceptTaskTypeProposal(zaki, card.id, undefined, deps())]);
      results.push([answers.filter((a) => a.ok).length, answers.filter((a) => !a.ok && a.reason === "proposal-not-open").length, pages().length]);
    }
    expect(results).toEqual(Array.from({ length: 20 }, (_, i) => [1, 1, i + 1]));
  });

  it("Rename then Accept writes the page under his name, with a slug made from it", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const answer = await acceptTaskTypeProposal(zaki, reportsId(), "  Client reports ", deps());
    const page = await readTaskType(zaki, "client-reports");
    expect([answer, pages(), page.ok && page.page.name]).toEqual([{ ok: true, slug: "client-reports", name: "Client reports" }, ["client-reports.md"], "Client reports"]);
  });

  it("Rename to the name of another open card, in another letter case, is refused and both cards stay open (rt1 S3)", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, QUOTES], deps());
    const quotesId = cardId(RUN_ID, QUOTES.name, QUOTES.episodes);
    const before = hashOf(PROPOSALS);
    const clash = await acceptTaskTypeProposal(zaki, quotesId, " WEEKLY Report ", deps());
    const after = [hashOf(PROPOSALS), pages()];
    expect([clash, after, await acceptTaskTypeProposal(zaki, quotesId, "Price checks", deps()), pages()]).toEqual([
      NAME_TAKEN,
      [before, []],
      { ok: true, slug: "price-checks", name: "Price checks" },
      ["price-checks.md"],
    ]);
  });

  it("Accept is refused when a task type page took the card's own name after the card was kept, and the card stays open (rt1 S3)", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const made = await createPage(zaki, { name: "weekly REPORT", partOf: null, episodes: [E4, E5] });
    const before = [hashOf(PROPOSALS), pages()];
    expect([made.ok, await acceptTaskTypeProposal(zaki, reportsId(), undefined, deps()), [hashOf(PROPOSALS), pages()], store().proposals]).toEqual([
      true,
      NAME_TAKEN,
      before,
      [open(REPORTS)],
    ]);
  });

  it.each([
    ["an empty name", "", "name-unusable", "Type a name for this kind of work."],
    ["a name of spaces", "   ", "name-unusable", "Type a name for this kind of work."],
    ["an 81-character name", "x".repeat(81), "invalid", "That name is too long or holds a character Zaki cannot keep. Use at most 80 characters on one line."],
  ])("Rename with %s is refused with the store's reason, and the card stays open and unchanged", async (_name, rename, refusal, message) => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const before = hashOf(PROPOSALS);
    expect([await acceptTaskTypeProposal(zaki, reportsId(), rename, deps()), hashOf(PROPOSALS), store().proposals, pages()]).toEqual([
      { ok: false, reason: "type-refused", refusal, message, cardOpen: true },
      before,
      [open(REPORTS)],
      [],
    ]);
  });

  it("a store refusal after the card was marked accepting puts the card back open, byte for byte", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const before = hashOf(PROPOSALS);
    const seen: string[] = [];
    const refusing = deps({
      createPage: async () => {
        seen.push(store().proposals[0].status);
        return { ok: false, reason: "not-a-plain-file" };
      },
    });
    expect([await acceptTaskTypeProposal(zaki, reportsId(), undefined, refusing), seen, hashOf(PROPOSALS)]).toEqual([
      {
        ok: false,
        reason: "type-refused",
        refusal: "not-a-plain-file",
        message: "Zaki could not write this task type page: something that is not a plain page already has its name.",
        cardOpen: true,
      },
      ["accepting"],
      before,
    ]);
  });

  it("when the card cannot be put back open after a store refusal, it stays accepting and is never listed, accepted or skipped again", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const broken = deps({ fs: faultyRenames("task-type-proposals.json", [2]), createPage: async () => ({ ok: false, reason: "unwritable" }) });
    const answer = await acceptTaskTypeProposal(zaki, reportsId(), undefined, broken);
    expect([
      answer,
      store().proposals,
      await createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps()).list({}),
      await acceptTaskTypeProposal(zaki, reportsId(), undefined, deps()),
      await skipTaskTypeProposal(zaki, reportsId(), deps()),
      skips(),
      pages(),
    ]).toEqual([
      { ok: false, reason: "type-refused", refusal: "unwritable", message: "Zaki could not save the task type page.", cardOpen: false },
      [closed(REPORTS, "accepting")],
      { ok: true, proposals: [] },
      NOT_OPEN,
      NOT_OPEN,
      "<missing>",
      [],
    ]);
  });

  it("when the card cannot be marked accepting, accept refuses and writes no page", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const before = hashOf(PROPOSALS);
    expect([await acceptTaskTypeProposal(zaki, reportsId(), undefined, deps({ fs: faultyRenames("task-type-proposals.json", [1]) })), hashOf(PROPOSALS), pages()]).toEqual([
      UNWRITABLE,
      before,
      [],
    ]);
  });

  it("when the card cannot be marked accepted after the page is written, the page stands and a second accept writes no second page", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const first = await acceptTaskTypeProposal(zaki, reportsId(), undefined, deps({ fs: faultyRenames("task-type-proposals.json", [2]) }));
    expect([first, store().proposals, await acceptTaskTypeProposal(zaki, reportsId(), undefined, deps()), pages()]).toEqual([
      { ok: true, slug: "weekly-report", name: "Weekly report" },
      [closed(REPORTS, "accepting")],
      NOT_OPEN,
      ["weekly-report.md"],
    ]);
  });
});

describe("TTY-2: Not a thing is remembered by its episodes", () => {
  const reportsId = () => cardId(RUN_ID, REPORTS.name, REPORTS.episodes);

  it("skipTaskTypeProposal records the card's sorted episodes in the skips file and closes the card", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, QUOTES], deps());
    expect([await skipTaskTypeProposal(zaki, reportsId(), deps()), skips(), store().proposals, pages()]).toEqual([
      { ok: true },
      { schema: 1, skips: [{ episodes: [E1, E2], skipped: NOW.toISOString(), card: reportsId() }] },
      [closed(REPORTS, "skipped"), open(QUOTES)],
      [],
    ]);
  });

  it("skip, then a later run proposing the same episodes in another order and name keeps no card; one new episode is kept", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    await skipTaskTypeProposal(zaki, reportsId(), deps());
    const later = await ingestTaskTypeProposals(zaki, RUN_ID_2, [{ ...REPORTS, name: "Board report", episodes: [E2, E1] }, { ...REPORTS, name: "Board update", episodes: [E1, E2, E3] }], deps());
    expect([later, store().proposals.filter((p: { status: string }) => p.status === "open").map((p: { name: string }) => p.name)]).toEqual([
      { ok: true, kept: 1, dropped: dropped({ "skipped-before": 1 }) },
      ["Board update"],
    ]);
  });

  it("a second skip of the same card answers the fixed refusal and adds nothing", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    await skipTaskTypeProposal(zaki, reportsId(), deps());
    const before = [hashOf(PROPOSALS), hashOf(SKIPS)];
    expect([await skipTaskTypeProposal(zaki, reportsId(), deps()), [hashOf(PROPOSALS), hashOf(SKIPS)]]).toEqual([NOT_OPEN, before]);
  });

  it("when the skips file cannot be saved, skip refuses and the card stays open", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const before = hashOf(PROPOSALS);
    expect([await skipTaskTypeProposal(zaki, reportsId(), deps({ fs: faultyRenames("task-type-skips.json", [1]) })), hashOf(PROPOSALS), skips()]).toEqual([
      UNWRITABLE,
      before,
      "<missing>",
    ]);
  });

  it("when the card cannot be closed after the skip is saved, skip refuses, and a retry closes it without a second skip entry", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const first = await skipTaskTypeProposal(zaki, reportsId(), deps({ fs: faultyRenames("task-type-proposals.json", [1]) }));
    const between = store().proposals;
    expect([first, between, await skipTaskTypeProposal(zaki, reportsId(), deps()), skips().skips.length, store().proposals]).toEqual([
      UNWRITABLE,
      [open(REPORTS)],
      { ok: true },
      1,
      [closed(REPORTS, "skipped")],
    ]);
  });
});

function handlerDepsAt(folder: string, resolution: FolderResolution = { ok: true, folder }) {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, {});
  return { settings, resolveFolder: (): FolderResolution => resolution };
}

describe("the task type proposal handlers", () => {
  it("task-types.proposals.list answers the open cards only, in stored order", async () => {
    seedFile(PROPOSALS, { schema: 1, proposals: [closed(REPORTS, "skipped"), open(QUOTES), closed(MEETINGS, "accepting"), open(INTROS)] });
    expect(await createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps()).list({})).toEqual({ ok: true, proposals: [open(QUOTES), open(INTROS)] });
  });

  it("task-types.proposals.list answers an empty list when there is no proposals file", async () => {
    expect(await createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps()).list({})).toEqual({ ok: true, proposals: [] });
  });

  it("each proposal handler answers settings-invalid when the Zaki folder cannot be found", async () => {
    const calls = createTaskTypeProposalHandlers(handlerDepsAt(zaki, { ok: false, message: "no folder" }), deps());
    const id = cardId(RUN_ID, REPORTS.name, REPORTS.episodes);
    expect([await calls.list({}), await calls.accept({ id }), await calls.skip({ id })]).toEqual([
      { ok: false, reason: "settings-invalid" },
      { ok: false, reason: "settings-invalid" },
      { ok: false, reason: "settings-invalid" },
    ]);
  });

  it("task-types.proposals.accept and skip act through their handlers", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS, QUOTES], deps());
    const calls = createTaskTypeProposalHandlers(handlerDepsAt(zaki), deps());
    expect([
      await calls.accept({ id: cardId(RUN_ID, REPORTS.name, REPORTS.episodes), name: "Board report" }),
      await calls.skip({ id: cardId(RUN_ID, QUOTES.name, QUOTES.episodes) }),
      store().proposals.map((p: { status: string }) => p.status),
      pages(),
    ]).toEqual([{ ok: true, slug: "board-report", name: "Board report" }, { ok: true }, ["accepted", "skipped"], ["board-report.md"]]);
  });

  it.each([
    ["a path", { id: "../state/task-type-proposals.json" }],
    ["an id of another shape", { id: "tp-XYZ" }],
    ["an empty id", { id: "" }],
    ["an extra key", { id: "tp-0000000000000001", force: true }],
    ["a name over 1000 characters", { id: "tp-0000000000000001", name: "x".repeat(1001) }],
    ["a name that is a number", { id: "tp-0000000000000001", name: 5 }],
  ])("the accept handler refuses %s before touching any file", async (_name, input) => {
    const touched: string[] = [];
    const watching = deps({ fs: new Proxy(nodeStoreFs, { get: (target, key) => (touched.push(String(key)), Reflect.get(target, key)) }) });
    await expect(createTaskTypeProposalHandlers(handlerDepsAt(zaki), watching).accept(input)).rejects.toMatchObject({ name: "ZodError" });
    expect(touched).toEqual([]);
  });

  it.each([
    ["a path", { id: "../x" }],
    ["an extra key", { id: "tp-0000000000000001", name: "x" }],
    ["no id", {}],
  ])("the skip and list handlers refuse %s before touching any file", async (_name, input) => {
    const touched: string[] = [];
    const watching = deps({ fs: new Proxy(nodeStoreFs, { get: (target, key) => (touched.push(String(key)), Reflect.get(target, key)) }) });
    const calls = createTaskTypeProposalHandlers(handlerDepsAt(zaki), watching);
    await expect(calls.skip(input)).rejects.toMatchObject({ name: "ZodError" });
    await expect(calls.list({ extra: 1 })).rejects.toMatchObject({ name: "ZodError" });
    expect(touched).toEqual([]);
  });
});

// BT-5g/T-0207 (T-0204 red-team N4): no page ever cites an episode that is gone or whose chat he forgot.
describe("TTY-2 N4: Accept cites only live episodes", () => {
  const BOARD = { name: "Board pack", sentence: "He sends a board pack each month.", episodes: [E3, E4, E5] };
  const EPISODES_UNREADABLE = { ok: false, reason: "episodes-unreadable", message: "Zaki cannot read your chats or the list of chats you asked it to forget, so the card is still open." };

  it("a card left with fewer than 2 live episodes writes no page, is closed with no skips entry, and answers that it is not open", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const answer = await acceptTaskTypeProposal(zaki, cardId(RUN_ID, REPORTS.name, REPORTS.episodes), undefined, deps({ liveEpisodes: async () => new Set([E2]) }));
    expect([answer, pages(), store().proposals, skips()]).toEqual([NOT_OPEN, [], [closed(REPORTS, "skipped")], "<missing>"]);
  });

  it("a card with one dead episode of three writes the page citing only the live two", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [BOARD], deps());
    const answer = await acceptTaskTypeProposal(zaki, cardId(RUN_ID, BOARD.name, BOARD.episodes), undefined, deps({ liveEpisodes: async () => new Set([E3, E4]) }));
    const page = await readTaskType(zaki, "board-pack");
    expect([answer, page.ok && page.page.episodes, page.ok && page.page.sections.Examples]).toEqual([
      { ok: true, slug: "board-pack", name: "Board pack" },
      [E3, E4],
      `He sends a board pack each month. [${E3}, ${E4}]`,
    ]);
  });

  it("when the episodes or the forgotten chats cannot be read, Accept refuses, writes no page and keeps the card open", async () => {
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const before = hashOf(PROPOSALS);
    const answer = await acceptTaskTypeProposal(zaki, cardId(RUN_ID, REPORTS.name, REPORTS.episodes), undefined, deps({ liveEpisodes: async () => null }));
    expect([answer, pages(), hashOf(PROPOSALS) === before]).toEqual([EPISODES_UNREADABLE, [], true]);
  });

  it("the plugin's own reader counts an episode of a forgotten chat as dead, so its card closes with no page", async () => {
    const write = (id: string, session: string) => {
      const e = newEpisode({ id, session, title: "Synthetic", kind: "chat", task: null, project: null, started: "2026-12-10T10:00:00.000Z", trigger: null });
      fs.mkdirSync(at("episodes/2026-12"), { recursive: true });
      fs.writeFileSync(at(`episodes/2026-12/${id}.md`), renderEpisode(e));
    };
    write(E1, "sess-1");
    write(E2, "sess-2");
    seedFile("state/forgotten-sessions.json", { schema: 1, sessions: ["sess-2"] });
    await ingestTaskTypeProposals(zaki, RUN_ID, [REPORTS], deps());
    const answer = await acceptTaskTypeProposal(zaki, cardId(RUN_ID, REPORTS.name, REPORTS.episodes), undefined, { ...nodeTaskTypeProposalsDeps, now: () => NOW });
    expect([answer, pages()]).toEqual([NOT_OPEN, []]);
  });
});
