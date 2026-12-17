// BT-5i/T-0264 (TRU-6, LRN-9 (2), EPI-3): his review of a prepared draft. measureDraft reads the task's drafts in a
// real temporary Zaki folder and measures each against the note he sent; keptPercent is the line's figure. Synthetic
// text only; no network, no daemon, no model. The hand-scored pairs count their words in the comments.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Episode } from "../../shared/episodes";
import type { Task } from "../../shared/tasks";
import { editMeasure } from "../learning/edit-measure";
import { LEARNING_SKILL_BODY } from "../templates/learning-skill";
import { writeTask } from "../tasks/store";
import { renderEpisode } from "./format";
import { keptPercent, measureDraft } from "./verdict";

const posixIt = it.skipIf(process.platform === "win32");
const TASK_ID = "t-0123456789ab";
const AT = "2026-12-16T09:00:00.000Z";

let tmp: string;
let zaki: string;
beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0264-draft-")));
  zaki = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(zaki, "tasks"), { recursive: true });
});
afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

function task(over: Partial<Task> = {}): Task {
  return {
    id: TASK_ID,
    title: "Quote the Lee kitchen",
    status: "in_progress",
    created: "2026-12-10T09:00:00.000Z",
    updated: "2026-12-14T10:00:00.000Z",
    due: null,
    sources: [{ note: "sources/gmail/20261210T090000Z-0000000a/item-0001.md", link: "https://mail.example.test/t/1", quote: "Can you quote the kitchen?", author: "Sam Lee" }],
    related: [],
    session: "agent-1",
    rejectReason: null,
    rejectNote: null,
    project: null,
    proposed_project: null,
    brief: "Sam wants a quote for the kitchen.",
    nextStep: "Send the quote.",
    ...over,
  };
}
/** The task with these drafts, each file written into drafts/{task id}/ (a null text writes no file). */
async function prepared(drafts: Record<string, string | Buffer | null>, over: Partial<Task> = {}): Promise<void> {
  const written = await writeTask(zaki, task({ drafts: Object.keys(drafts), ...over }));
  if (!written.ok) throw new Error("fixture task not written");
  await fsp.mkdir(path.join(zaki, "drafts", TASK_ID), { recursive: true });
  for (const [name, text] of Object.entries(drafts)) if (text !== null) await fsp.writeFile(path.join(zaki, "drafts", TASK_ID, name), text);
}
const measure = (sent: string, taskId = TASK_ID) => measureDraft(zaki, taskId, sent, AT);

/** 20 words. */
const PLAN = "Sam, thanks for the plans. I can start the kitchen on the first of March and finish by the end.";
/**
 * The first 10 of PLAN's words, then 8 words none of PLAN's last 10 are among: 18 words. As the draft measured
 * against PLAN, 10 of its 18 words survive (55%); PLAN measured against it keeps 10 of 20 (50%).
 */
const HALF = "Sam, thanks for the plans. I can start the kitchen, but only after my holiday, so please wait.";
const WHAT_I_DID = "# What I did\n\nRead the brief and the plans, and drafted the reply.\n";

describe("keptPercent: a whole percent rounded down, 100 only for a share of exactly 1", () => {
  it.each([
    [1, 100],
    [0, 0],
    [0.5, 50],
    // 0.29 * 100 is 28.999999999999996 in floating point: the figure is still 29.
    [0.29, 29],
    [29 / 100, 29],
    [11 / 12, 91],
    [0.999, 99],
    [1 - 1 / 50000, 99],
  ])("keptPercent(%s) is %s", (share, kept) => {
    expect(keptPercent(share)).toBe(kept);
  });
});

describe("LRN-9 (2): hand-scored pairs of a markdown draft and the plain text he sent", () => {
  it.each([
    // 9 words (quote, kitchen, 12, 000, including, fitting, delivery, in, march); the markdown marks are not words.
    ["a markdown draft sent as plain text, every word kept", "## Quote\n\n**Kitchen:** 12,000 including fitting.\n\n- Delivery in March", "Quote\nKitchen: 12,000 including fitting.\nDelivery in March", 1],
    // 20 words: the first 10 survive in one run; none of the last 10 is in a run of 5 he sent.
    ["the second half of the draft rewritten", PLAN, HALF, 0.5],
    // 12 words: word 7 changed ("let" to "tell"), so every run of 5 holding it fails; words 1-6 and 8-12 survive.
    ["one word in the middle changed", "Please find the quote attached and let me know if it works.", "Please find the quote attached and tell me know if it works.", 11 / 12],
    // 3 words, fewer than 5: the whole draft must survive, and does, his name after it.
    ["a short draft sent whole", "Yes, Friday works.", "Yes, Friday works.\nSam", 1],
    // 3 words: one changed, so the whole draft does not survive.
    ["a short draft with one word changed", "Yes, Friday works.", "Yes, Thursday works.", 0],
    // His own text is one line; the draft below it is quoted ("> "), and quoted text never counts.
    ["the draft only quoted under his own line", PLAN, `Not now.\n\n> ${PLAN}`, 0],
  ])("%s", async (_, draft, sent, share) => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "reply.md": draft });
    expect([editMeasure(draft, sent), await measure(sent)]).toEqual([share, { at: AT, draft: "reply.md", kept: keptPercent(share) }]);
  });
});

describe("TRU-6: which draft his sent note is compared with", () => {
  it("a sent note equal to the draft gives 100", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "reply.md": PLAN });
    expect(await measure(PLAN)).toEqual({ at: AT, draft: "reply.md", kept: 100 });
  });

  it("what-i-did.md is never the draft, even when he sent its very words", async () => {
    await prepared({ "what-i-did.md": PLAN, "reply.md": HALF });
    expect(await measure(PLAN)).toEqual({ at: AT, draft: "reply.md", kept: 55 });
  });

  it("with what-i-did.md the only draft, there is no draft verdict", async () => {
    await prepared({ "what-i-did.md": PLAN });
    expect(await measure(PLAN)).toBeNull();
  });

  it.each([
    ["listed first", { "what-i-did.md": WHAT_I_DID, "half.md": HALF, "plan.md": PLAN }],
    ["listed last", { "what-i-did.md": WHAT_I_DID, "plan.md": PLAN, "half.md": HALF }],
  ])("the draft that survives best wins, %s", async (_, drafts) => {
    await prepared(drafts);
    expect(await measure(PLAN)).toEqual({ at: AT, draft: "plan.md", kept: 100 });
  });

  it.each([
    ["b.md first", ["b.md", "a.md"], "b.md"],
    ["a.md first", ["a.md", "b.md"], "a.md"],
  ])("a tie goes to the first name in the task's drafts list (%s)", async (_, order, winner) => {
    await prepared(Object.fromEntries([["what-i-did.md", WHAT_I_DID], ...order.map((name) => [name, PLAN])]));
    expect(await measure(PLAN)).toEqual({ at: AT, draft: winner, kept: 100 });
  });

  it("a task with no drafts gives no draft verdict", async () => {
    const written = await writeTask(zaki, task());
    expect([written.ok, await measure(PLAN)]).toEqual([true, null]);
  });

  it("a task that cannot be read gives no draft verdict", async () => {
    expect(await measure(PLAN)).toBeNull();
  });

  it("a task id of another shape gives no draft verdict and never throws", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "reply.md": PLAN });
    expect([await measure(PLAN, "../tasks"), await measure(PLAN)]).toEqual([null, { at: AT, draft: "reply.md", kept: 100 }]);
  });

  it("a draft whose file is missing is passed over for the next", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": null, "half.md": HALF });
    expect(await measure(PLAN)).toEqual({ at: AT, draft: "half.md", kept: 55 });
  });

  it("a draft with no words is passed over (it has no measure, never 0)", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": "---\n\n***\n", "half.md": HALF });
    expect(await measure(PLAN)).toEqual({ at: AT, draft: "half.md", kept: 55 });
  });

  it("a task whose only draft has no words gives no draft verdict, never a share of 0", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": "---\n\n***\n" });
    expect(await measure(PLAN)).toBeNull();
  });

  it("a draft name of another shape in a task file written by hand is never read", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": PLAN });
    // A file beside drafts/{task id}/ that "../plan.md" would reach.
    await fsp.writeFile(path.join(zaki, "drafts", "plan.md"), PLAN);
    const file = path.join(zaki, "tasks", `${TASK_ID}.md`);
    const text = await fsp.readFile(file, "utf8");
    const bad = text.replace('drafts: ["what-i-did.md","plan.md"]', 'drafts: ["what-i-did.md","../plan.md"]');
    await fsp.writeFile(file, bad);
    expect([bad !== text, await measure(PLAN)]).toEqual([true, null]);
  });

  it("a draft over 256 KiB is passed over, and one of exactly 256 KiB is read", async () => {
    const fill = (bytes: number) => PLAN + "\n" + "x".repeat(bytes - PLAN.length - 1);
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": fill(256 * 1024 + 1), "edge.md": fill(256 * 1024), "half.md": HALF });
    const answer = await measure(PLAN);
    // edge.md holds PLAN's 20 words and one long word: 20 of 21 survive.
    expect(answer).toEqual({ at: AT, draft: "edge.md", kept: 95 });
  });

  it("a draft that is not UTF-8 is passed over", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": Buffer.concat([Buffer.from(PLAN), Buffer.from([0xff, 0xfe])]), "half.md": HALF });
    expect(await measure(PLAN)).toEqual({ at: AT, draft: "half.md", kept: 55 });
  });

  posixIt("a draft that is a link is passed over, on POSIX", async () => {
    await fsp.writeFile(path.join(tmp, "elsewhere.md"), PLAN);
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": null, "half.md": HALF });
    await fsp.symlink(path.join(tmp, "elsewhere.md"), path.join(zaki, "drafts", TASK_ID, "plan.md"));
    expect(await measure(PLAN)).toEqual({ at: AT, draft: "half.md", kept: 55 });
  });

  posixIt("a draft with a second name (a hard link) is passed over, on POSIX", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": PLAN, "half.md": HALF });
    await fsp.link(path.join(zaki, "drafts", TASK_ID, "plan.md"), path.join(tmp, "second-name.md"));
    expect(await measure(PLAN)).toEqual({ at: AT, draft: "half.md", kept: 55 });
  });

  posixIt("a task's drafts folder that is a link gives no draft verdict, on POSIX", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": PLAN });
    await fsp.rename(path.join(zaki, "drafts", TASK_ID), path.join(tmp, "moved"));
    await fsp.symlink(path.join(tmp, "moved"), path.join(zaki, "drafts", TASK_ID));
    expect(await measure(PLAN)).toBeNull();
  });

  posixIt("a drafts folder that is a link gives no draft verdict, on POSIX", async () => {
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": PLAN });
    await fsp.rename(path.join(zaki, "drafts"), path.join(tmp, "moved"));
    await fsp.symlink(path.join(tmp, "moved"), path.join(zaki, "drafts"));
    expect(await measure(PLAN)).toBeNull();
  });

  it("a name in the drafts list is read only in the task's own drafts folder", async () => {
    // The same name in another task's folder is never read.
    await prepared({ "what-i-did.md": WHAT_I_DID, "plan.md": null });
    await fsp.mkdir(path.join(zaki, "drafts", "t-0000000000ff"), { recursive: true });
    await fsp.writeFile(path.join(zaki, "drafts", "t-0000000000ff", "plan.md"), PLAN);
    expect(await measure(PLAN)).toBeNull();
  });
});

describe("TRU-6 and version 6 of the learning skill: a draft verdict leaves every line the trust rule reads", () => {
  const EPISODE: Episode = {
    id: "e-0123456789ab",
    session: "agent-1",
    title: "Quote the Lee kitchen",
    kind: "task",
    task: TASK_ID,
    project: null,
    started: "2026-12-15T10:00:00.000Z",
    last_turn: "2026-12-15T11:00:00.000Z",
    close_by: "2026-12-29",
    status: "closed",
    task_type: "kitchen-quote",
    skill_used: null,
    edit_measure: 0.5,
    earlier_practice: null,
    turns: ["turn-1"],
    trigger: null,
    words: [],
    steps: [],
    brain_pages: [],
    files_written: [],
    last_reply: null,
    verdict: [],
    draft_verdict: { at: AT, draft: "reply.md", kept: 50 },
    summary: null,
    outcome: null,
  };

  it("each frontmatter line the skill names, with the slug filled in, stands whole between the two --- lines", () => {
    // The trust rule's frontmatter lines, read from the skill as written into his folder.
    const named = [...LEARNING_SKILL_BODY.matchAll(/`(task_type: "\{slug\}"|status: "closed"|earlier_practice: null)`/g)].map((match) => match[1].replace("{slug}", "kitchen-quote"));
    const text = renderEpisode(EPISODE);
    const frontmatter = text.slice(4, text.indexOf("\n---\n")).split("\n");
    expect([
      LEARNING_SKILL_BODY.includes("a number as its `edit_measure`"),
      [...new Set(named)],
      named.every((line) => frontmatter.includes(line)),
      frontmatter.includes("edit_measure: 0.5"),
      frontmatter.some((line) => line.includes("prepared draft")),
      text.includes("\n- 2026-12-16T09:00:00.000Z sent the prepared draft reply.md edited (kept 50%)\n"),
    ]).toEqual([true, ['task_type: "kitchen-quote"', 'status: "closed"', "earlier_practice: null"], true, true, false, true]);
  });
});
