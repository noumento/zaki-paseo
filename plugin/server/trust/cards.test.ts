// BT-5i/T-0257 (TRU-1, TRU-6, DRM-3, LRN-9 (2)): the trust-raise cards. A temporary Zaki folder holds real task type
// pages (written by the task type store), real episode files (closed, tagged, each with its own stored edit measure)
// and the real cards file; the learning run's apply runs through nodeApplyDeps, the production wiring. Only the clock,
// the card ids and, where a test says so, the setter (a recording fake read by identity) are replaced. Synthetic content
// only; no network, no daemon, no model.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Episode } from "../../shared/episodes";
import type { TrustProposal } from "../../shared/learning-result";
import { TRUST_CARDS_FILE } from "../../shared/trust-cards";
import { createEpisodeRecorder } from "../episodes/capture";
import { renderEpisode } from "../episodes/format";
import { newEpisode } from "../episodes/turn";
import { applyLearning, nodeApplyDeps } from "../learning/apply";
import { registerZakiSettings } from "../settings";
import { createPage, readTaskType, setStatus, setTrust } from "../task-types/store";
import { createFakeServer } from "../testing/fake-paseo";
import { acceptTrustCard, addTrustCards, dismissTrustCard, listTrustCards, nodeTrustCardsDeps, readTrustCards, type TrustCardsDeps } from "./cards";

const NOW = new Date("2026-12-20T03:00:00.000Z");
const RUN_ID = "20261220T030000Z-0000000b";
const B1 = "e-0000000000b1";
const B2 = "e-0000000000b2";
const B3 = "e-0000000000b3";
const B4 = "e-0000000000b4";
const D1 = "e-0000000000d1";
const D2 = "e-0000000000d2";
const W1 = "e-0000000000c1";
const W2 = "e-0000000000c2";
const W3 = "e-0000000000c3";
const ID_1 = "tc-00000000000000a1";
const DAY = 24 * 60 * 60 * 1000;
const after = (days: number) => new Date(NOW.getTime() + days * DAY);

let tmp: string;
let root: string;

async function episode(id: string, session: string, taskType: string, editMeasure: number | null, title: string, over: Partial<Episode> = {}) {
  const fresh = newEpisode({ id, session, title, kind: "chat", task: null, project: null, started: "2026-12-10T10:00:00.000Z", trigger: null });
  const closed: Episode = { ...fresh, status: "closed", task_type: taskType, edit_measure: editMeasure, ...over };
  await fsp.writeFile(path.join(root, "episodes", "2026-12", `${id}.md`), renderEpisode(closed));
}

const clock = () => new Date("2026-12-01T00:00:00.000Z");
beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0257-trust-")));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "episodes", "2026-12"), { recursive: true });
  await fsp.mkdir(path.join(root, "state"), { recursive: true });
  for (const name of ["Board pack", "Deal memo", "Weekly report", "Old thing"]) await createPage(root, { name, partOf: null, episodes: [], sections: {} }, undefined, clock);
  await setStatus(root, "old-thing", "off", undefined, clock);
  // Three board-pack episodes with three different stored measures (one none); two deal-memo; three weekly-report.
  await episode(B1, "sess-b1", "board-pack", 0.25, "Board pack for March");
  await episode(B2, "sess-b2", "board-pack", 0.9, "Board pack for April");
  await episode(B3, "sess-b3", "board-pack", null, "Board pack for May");
  await episode(B4, "sess-b4", "board-pack", 0.5, "Board pack for June");
  await episode(D1, "sess-d1", "deal-memo", 1, "Deal memo one");
  await episode(D2, "sess-d2", "deal-memo", 1, "Deal memo two");
  for (const id of [W1, W2, W3]) await episode(id, `sess-${id.slice(-2)}`, "weekly-report", 1, "Weekly report");
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

const deps = (over: Partial<TrustCardsDeps> = {}): TrustCardsDeps => ({ ...nodeTrustCardsDeps, now: () => NOW, random: () => ID_1.slice(3), ...over });
const raise = (slug: string, level: TrustProposal["level"], episodes: string[]): TrustProposal => ({ task_type: slug, level, episodes });
const pageBytes = (slug: string) => fsp.readFile(path.join(root, "know-how", "task-types", `${slug}.md`), "utf8");
const forget = (...sessions: string[]) => fsp.writeFile(path.join(root, "state", "forgotten-sessions.json"), JSON.stringify({ schema: 1, sessions }));
async function seed(over: Partial<TrustCardsDeps> = {}) {
  const added = await addTrustCards(root, [raise("board-pack", "check-ins", [B1, B2, B3, B4])], deps(over));
  if (!added.ok || added.kept !== 1) throw new Error("the seed card was not kept");
}
/** A setter that records every call and answers `answer`. */
function recordingSetter(answer: (args: unknown[]) => Promise<unknown>) {
  const calls: unknown[][] = [];
  const fake = (async (...args: unknown[]) => {
    calls.push(args);
    return answer(args);
  }) as unknown as typeof setTrust;
  return { fake, calls };
}

const recorder = () => createEpisodeRecorder({ settings: registerZakiSettings(createFakeServer()), resolveFolder: () => ({ ok: true, folder: root }), log: () => {} });
const applyInput = (trust_proposals: TrustProposal[]) => ({
  zakiFolder: root,
  runId: RUN_ID,
  episodes: [],
  headStartNotes: [],
  result: { status: "finished" as const, run_id: RUN_ID, episode_updates: [], task_type_proposals: [], page_texts: [], addresses: null, history_episodes: [], trust_proposals },
});

describe("TRU-1, DRM-3: the learning run's proposals become cards only when they pass every check", () => {
  it("through the production wiring, a two-step raise, an off type and two episodes are refused; the valid one becomes the one card", async () => {
    const recorder = createEpisodeRecorder({ settings: registerZakiSettings(createFakeServer()), resolveFolder: () => ({ ok: true, folder: root }), log: () => {} });
    const logs: string[] = [];
    const applied = await applyLearning(
      {
        zakiFolder: root,
        runId: RUN_ID,
        episodes: [],
        headStartNotes: [],
        result: {
          status: "finished",
          run_id: RUN_ID,
          episode_updates: [],
          task_type_proposals: [],
          page_texts: [],
          addresses: null,
          history_episodes: [],
          trust_proposals: [
            raise("weekly-report", "finished-work", [W1, W2, W3]),
            raise("old-thing", "check-ins", [W1, W2, W3]),
            raise("deal-memo", "check-ins", [D1, D2]),
            raise("board-pack", "check-ins", [B1, B2, B3, B4]),
          ],
        },
      },
      nodeApplyDeps(recorder, (line) => void logs.push(line), () => NOW),
    );
    const file = await readTrustCards(root);
    expect([
      applied.applied?.trustCardsKept,
      applied.applied?.dropped["trust-not-one-step"],
      applied.applied?.dropped["unknown-task-type"],
      applied.applied?.dropped["too-few-episodes"],
      file?.cards.map((card) => [card.slug, card.from, card.to, card.episodes]),
    ]).toEqual([1, 1, 1, 1, [["board-pack", "suggest", "check-ins", [B1, B2, B4]]]]);
  });

  it("through apply, a cards file that cannot be read counts the proposal and logs one fixed line, and the run does not fail", async () => {
    await fsp.writeFile(path.join(root, "state", TRUST_CARDS_FILE), "not json");
    const logs: string[] = [];
    const applied = await applyLearning(applyInput([raise("board-pack", "check-ins", [B1, B2, B4])]), nodeApplyDeps(recorder(), (line) => void logs.push(line), () => NOW));
    expect([applied.ok, applied.applied?.dropped["trust-cards-unreadable"], applied.applied?.trustCardsKept, logs.filter((line) => line.includes("trust card"))]).toEqual([
      true,
      1,
      0,
      [`zaki-paseo: learning run ${RUN_ID} kept no trust card: the trust cards file cannot be read`],
    ]);
  });

  it("through apply, episodes that cannot be read for the measures keep no card (rt1 S2, fails closed)", async () => {
    const deps = { ...nodeApplyDeps(recorder(), () => {}, () => NOW), readTrustEpisodes: async () => null };
    const applied = await applyLearning(applyInput([raise("board-pack", "check-ins", [B1, B2, B4])]), deps);
    expect([applied.applied?.trustCardsKept, applied.applied?.dropped["too-few-episodes"], await readTrustCards(root)]).toEqual([0, 1, { schema: 1, cards: [], dismissed: [] }]);
  });

  it("through apply, a cards write that throws fails the run (the cursor stays)", async () => {
    const deps = { ...nodeApplyDeps(recorder(), () => {}, () => NOW), addTrustCards: async () => Promise.reject(Object.assign(new Error("disk"), { code: "EIO" })) };
    const applied = await applyLearning(applyInput([raise("board-pack", "check-ins", [B1, B2, B4])]), deps);
    expect([applied.ok, applied.ok ? null : applied.reason]).toEqual([false, "some of what the learning run found could not be written (EIO)"]);
  });

  it("a cards file that cannot be read is never rewritten and keeps no card", async () => {
    await fsp.writeFile(path.join(root, "state", TRUST_CARDS_FILE), "not json");
    const added = await addTrustCards(root, [raise("board-pack", "check-ins", [B1, B2, B3])], deps());
    expect([added, await fsp.readFile(path.join(root, "state", TRUST_CARDS_FILE), "utf8")]).toEqual([{ ok: false }, "not json"]);
  });

  it("judges the page again when it keeps a card: a kind of work turned off or gone since the check keeps none", async () => {
    const added = await addTrustCards(root, [raise("old-thing", "check-ins", [W1, W2, W3]), raise("no-such-type", "check-ins", [W1, W2, W3])], deps());
    expect([added, (await readTrustCards(root))?.cards]).toEqual([{ ok: true, kept: 0, dropped: { "unknown-task-type": 2, "trust-not-one-step": 0, "trust-dismissed": 0, "trust-card-waiting": 0 } }, []]);
  });

  it("reads a cards file holding a card more than one step up as unreadable (a card is always one step)", async () => {
    const card = { id: ID_1, slug: "board-pack", episodes: [B1, B2, B3], createdAt: NOW.toISOString() };
    const write = (from: string, to: string) => fsp.writeFile(path.join(root, "state", TRUST_CARDS_FILE), JSON.stringify({ schema: 1, cards: [{ ...card, from, to }], dismissed: [] }));
    await write("suggest", "check-ins");
    const one = await readTrustCards(root);
    await write("suggest", "finished-work");
    expect([one?.cards.length, await readTrustCards(root)]).toEqual([1, null]);
  });

  it("a second proposal while the card waits at the page's level is refused; once he moved the level, a new one replaces it", async () => {
    await seed();
    const again = await addTrustCards(root, [raise("board-pack", "check-ins", [B1, B2, B3])], deps({ random: () => "00000000000000a2" }));
    await setTrust(root, "board-pack", "check-ins");
    const replaced = await addTrustCards(root, [raise("board-pack", "finished-work", [B1, B2, B3])], deps({ random: () => "00000000000000a3" }));
    expect([again.ok && again.dropped["trust-card-waiting"], replaced.ok && replaced.kept, (await readTrustCards(root))?.cards.map((card) => [card.id, card.from, card.to])]).toEqual([
      1,
      1,
      [["tc-00000000000000a3", "check-ins", "finished-work"]],
    ]);
  });
});

describe("TRU-1, TRU-6, LRN-9 (2): the list shows each episode's STORED edit measure", () => {
  it("lists the card with its name, both levels, the level now and each live episode's stored measure", async () => {
    await seed();
    const listed = await listTrustCards(root, deps());
    expect(listed).toEqual({
      ok: true,
      cards: [
        {
          id: ID_1,
          slug: "board-pack",
          name: "Board pack",
          from: "suggest",
          to: "check-ins",
          levelNow: "suggest",
          episodes: {
            live: [
              { id: B1, title: "Board pack for March", editMeasure: 0.25 },
              { id: B2, title: "Board pack for April", editMeasure: 0.9 },
              { id: B3, title: "Board pack for May", editMeasure: null },
              { id: B4, title: "Board pack for June", editMeasure: 0.5 },
            ],
            gone: 0,
          },
          createdAt: NOW.toISOString(),
        },
      ],
    });
  });

  it("hides an episode of a chat he forgot, and one deleted, counting both as gone", async () => {
    await seed();
    await forget("sess-b2");
    await fsp.rm(path.join(root, "episodes", "2026-12", `${B3}.md`));
    const listed = await listTrustCards(root, deps());
    expect(listed.ok && listed.cards.map((card) => card.episodes)).toEqual([{ live: [{ id: B1, title: "Board pack for March", editMeasure: 0.25 }, { id: B4, title: "Board pack for June", editMeasure: 0.5 }], gone: 2 }]);
  });

  it("shows no episode when the forgotten chats cannot be read, and the level now after he changed it", async () => {
    await seed();
    await fsp.writeFile(path.join(root, "state", "forgotten-sessions.json"), "not json");
    await setTrust(root, "board-pack", "finished-work");
    const listed = await listTrustCards(root, deps());
    expect(listed.ok && listed.cards.map((card) => [card.episodes, card.levelNow])).toEqual([[{ live: null, gone: null }, "finished-work"]]);
  });

  it("answers cards-unreadable for a cards file that cannot be read", async () => {
    await fsp.writeFile(path.join(root, "state", TRUST_CARDS_FILE), "{}");
    expect(await listTrustCards(root, deps())).toEqual({ ok: false, reason: "cards-unreadable" });
  });
});

describe("TRU-1: Accept sets the level only through the setter, bound to the card he saw", () => {
  const input = { id: ID_1, slug: "board-pack", from: "suggest" as const, to: "check-ins" as const };

  it("on a matching level calls the setter once, with the card's level, the store deps by identity and the card's level as expected", async () => {
    await seed();
    const setter = recordingSetter(async () => ({ ok: true, page: {} }));
    const d = deps({ setTrust: setter.fake });
    const answer = await acceptTrustCard(root, input, d);
    expect([answer, setter.calls.length, (await readTrustCards(root))?.cards]).toEqual([{ ok: true, slug: "board-pack", trust: "check-ins", cardRemoved: true }, 1, []]);
    expect(setter.calls[0][0]).toBe(root);
    expect(setter.calls[0][1]).toBe("board-pack");
    expect(setter.calls[0][2]).toBe("check-ins");
    expect(setter.calls[0][3]).toBe(d.taskTypes);
    expect(setter.calls[0][4]).toBe(d.now);
    expect(setter.calls[0][5]).toBe("suggest");
  });

  it("with the real setter, the page's level becomes the card's and a second press finds no card", async () => {
    await seed();
    const first = await acceptTrustCard(root, input, deps());
    const second = await acceptTrustCard(root, input, deps());
    const page = await readTaskType(root, "board-pack");
    expect([first.ok, second, page.ok && page.page.trust, page.ok && page.page.trustSet]).toEqual([true, { ok: false, reason: "no-such-card" }, "check-ins", NOW.toISOString()]);
  });

  it("after he changed the level by hand refuses level-moved, never calls the setter, and leaves the page and the card", async () => {
    await seed();
    await setTrust(root, "board-pack", "finished-work", undefined, () => after(-1));
    const before = await pageBytes("board-pack");
    const setter = recordingSetter(async () => ({ ok: true, page: {} }));
    const answer = await acceptTrustCard(root, input, deps({ setTrust: setter.fake }));
    expect([answer, setter.calls, await pageBytes("board-pack"), (await readTrustCards(root))?.cards.length]).toEqual([{ ok: false, reason: "level-moved" }, [], before, 1]);
  });

  it.each([
    ["another kind of work", { slug: "deal-memo" }],
    ["another level shown", { from: "check-ins" }],
    ["another level proposed", { to: "finished-work" }],
  ])("refuses card-changed when the input names %s, and never calls the setter", async (_label, over) => {
    await seed();
    const setter = recordingSetter(async () => ({ ok: true, page: {} }));
    const answer = await acceptTrustCard(root, { ...input, ...over } as typeof input, deps({ setTrust: setter.fake }));
    expect([answer, setter.calls, (await readTrustCards(root))?.cards.length]).toEqual([{ ok: false, reason: "card-changed" }, [], 1]);
  });

  it("refuses type-off when he turned the kind of work off since", async () => {
    await seed();
    await setStatus(root, "board-pack", "off");
    const setter = recordingSetter(async () => ({ ok: true, page: {} }));
    expect([await acceptTrustCard(root, input, deps({ setTrust: setter.fake })), setter.calls]).toEqual([{ ok: false, reason: "type-off" }, []]);
  });

  it("refuses too-few-episodes once a chat it rests on is forgotten, and chats-unreadable when that cannot be told", async () => {
    await seed();
    const setter = recordingSetter(async () => ({ ok: true, page: {} }));
    await forget("sess-b1");
    const few = await acceptTrustCard(root, input, deps({ setTrust: setter.fake }));
    await fsp.writeFile(path.join(root, "state", "forgotten-sessions.json"), "not json");
    const unknown = await acceptTrustCard(root, input, deps({ setTrust: setter.fake }));
    expect([few, unknown, setter.calls]).toEqual([{ ok: false, reason: "too-few-episodes" }, { ok: false, reason: "chats-unreadable" }, []]);
  });

  // rt1 S3: at press time each cited episode is read again from its file: live, closed, of this kind of work, not marked
  // earlier practice and measured. The seed card rests on B1, B2, B4 measured (B3 has none), so changing B1 leaves 2.
  it.each([
    ["marked earlier practice after the card was made", { earlier_practice: "2026-12-19" }],
    ["open again", { status: "open" as const }],
    ["tagged another kind of work", { task_type: "deal-memo" }],
    ["holding no edit measure", { edit_measure: null }],
  ])("refuses too-few-episodes when a cited episode is now %s, never calls the setter, and keeps the card", async (_label, over) => {
    await seed();
    await episode(B1, "sess-b1", "board-pack", 0.25, "Board pack for March", over as Partial<Episode>);
    const setter = recordingSetter(async () => ({ ok: true, page: {} }));
    const answer = await acceptTrustCard(root, input, deps({ setTrust: setter.fake }));
    expect([answer, setter.calls, (await readTrustCards(root))?.cards.length]).toEqual([{ ok: false, reason: "too-few-episodes" }, [], 1]);
  });

  it("keeps the card when the setter refuses: level-moved as level-moved, any other reason as page-refused", async () => {
    await seed();
    const moved = await acceptTrustCard(root, input, deps({ setTrust: recordingSetter(async () => ({ ok: false, reason: "level-moved" })).fake }));
    const refused = await acceptTrustCard(root, input, deps({ setTrust: recordingSetter(async () => ({ ok: false, reason: "unwritable", code: "EACCES" })).fake }));
    expect([moved, refused, (await readTrustCards(root))?.cards.length]).toEqual([{ ok: false, reason: "level-moved" }, { ok: false, reason: "page-refused", refusal: "unwritable" }, 1]);
  });

  it("refuses page-refused when the page is gone, and cards-unreadable for a cards file that cannot be read", async () => {
    await seed();
    await fsp.rm(path.join(root, "know-how", "task-types", "board-pack.md"));
    const gone = await acceptTrustCard(root, input, deps());
    await fsp.writeFile(path.join(root, "state", TRUST_CARDS_FILE), "{}");
    expect([gone, await acceptTrustCard(root, input, deps())]).toEqual([{ ok: false, reason: "page-refused", refusal: "not-found" }, { ok: false, reason: "cards-unreadable" }]);
  });

  it("holds the cards lock while the setter runs: a card added meanwhile waits until Accept has finished (T-0247 lock order)", async () => {
    await seed();
    const order: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const setter = recordingSetter(async () => {
      order.push("setter-start");
      await gate;
      order.push("setter-end");
      return { ok: true, page: {} };
    });
    const accepting = acceptTrustCard(root, input, deps({ setTrust: setter.fake }));
    while (!order.includes("setter-start")) await new Promise((resolve) => setTimeout(resolve, 1));
    const adding = addTrustCards(root, [raise("deal-memo", "check-ins", [D1, D2, B1])], deps()).then(() => void order.push("add-done"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push("released");
    release();
    await Promise.all([accepting, adding]);
    expect(order).toEqual(["setter-start", "released", "setter-end", "add-done"]);
  });
});

describe("TRU-1: Dismiss hides the same proposal for 30 days, and not a different level", () => {
  it("removes the card and records the dismissal of its kind of work and proposed level", async () => {
    await seed();
    const answer = await dismissTrustCard(root, ID_1, deps());
    expect([answer, await readTrustCards(root)]).toEqual([
      { ok: true, slug: "board-pack", cardRemoved: true },
      { schema: 1, cards: [], dismissed: [{ slug: "board-pack", level: "check-ins", at: NOW.toISOString() }] },
    ]);
  });

  it.each([
    [29, "trust-dismissed", 0],
    [31, null, 1],
  ])("a proposal for the same kind of work and level %i days later: dropped as %s, kept %i", async (days, reason, kept) => {
    await seed();
    await dismissTrustCard(root, ID_1, deps());
    const added = await addTrustCards(root, [raise("board-pack", "check-ins", [B1, B2, B3])], deps({ now: () => after(days) }));
    expect([added.ok && added.kept, added.ok && reason !== null ? added.dropped[reason as "trust-dismissed"] : null]).toEqual([kept, reason === null ? null : 1]);
  });

  it("does not hide a proposal for another level of the same kind of work", async () => {
    await seed();
    await dismissTrustCard(root, ID_1, deps());
    await setTrust(root, "board-pack", "check-ins");
    const added = await addTrustCards(root, [raise("board-pack", "finished-work", [B1, B2, B3])], deps({ now: () => after(1) }));
    expect([added.ok && added.kept, added.ok && added.dropped["trust-dismissed"]]).toEqual([1, 0]);
  });

  it("drops a dismissal from the file once its 30 days are over, at the next write", async () => {
    await seed();
    await dismissTrustCard(root, ID_1, deps());
    await addTrustCards(root, [raise("weekly-report", "check-ins", [W1, W2, W3])], deps({ now: () => after(31), random: () => "00000000000000b1" }));
    expect((await readTrustCards(root))?.dismissed).toEqual([]);
  });

  it("answers no-such-card for an id the file does not hold, and writes nothing", async () => {
    await seed();
    const before = await fsp.readFile(path.join(root, "state", TRUST_CARDS_FILE), "utf8");
    expect([await dismissTrustCard(root, "tc-00000000000000ff", deps()), await fsp.readFile(path.join(root, "state", TRUST_CARDS_FILE), "utf8")]).toEqual([{ ok: false, reason: "no-such-card" }, before]);
  });
});
