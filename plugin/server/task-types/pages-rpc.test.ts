// TTY-4 (BT-5g/T-0210): the Brain tab's How you work reads his task type pages and turns one off or back on through
// three calls. Each parses its input at the handler, so a slug that is not T-0203's shape never reaches a path. Off
// and on change only the status and updated lines of the page; its body stays byte for byte. Synthetic folders only.
import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import { emptySections } from "../../shared/task-types";
import { createFakeServer } from "../testing/fake-paseo";
import { createTaskTypePageHandlers } from "./pages-rpc";
import { createPage, nodeTaskTypeStoreDeps } from "./store";

const T1 = new Date("2026-12-13T10:00:00.000Z");
const T2 = new Date("2026-12-14T11:00:00.000Z");
const T3 = new Date("2026-12-15T12:00:00.000Z");
const E1 = "e-0123456789ab";
const STEPS = `- Pull the numbers from the shared sheet (${E1})\n- Write the summary for the board (${E1})`;

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0210-pages-"));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "know-how"), { recursive: true });
  const made = [
    await createPage(root, { name: "Weekly report", partOf: null, episodes: [E1], sections: { ...emptySections(), "Usual steps": STEPS } }, nodeTaskTypeStoreDeps, () => T1),
    await createPage(root, { name: "Supplier quotes", partOf: null, episodes: [E1] }, nodeTaskTypeStoreDeps, () => T1),
    await createPage(root, { name: "Board pack", partOf: "weekly-report", episodes: [E1] }, nodeTaskTypeStoreDeps, () => T1),
  ];
  if (made.some((m) => !m.ok)) throw new Error("seed refused");
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

function settingsHandle() {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, {});
  return handle;
}

let clock = T2;
const calls = () => createTaskTypePageHandlers({ settings: settingsHandle(), resolveFolder: () => ({ ok: true, folder: root }) }, { store: nodeTaskTypeStoreDeps, now: () => clock });
const pageFile = (slug: string) => path.join(root, "know-how", "task-types", slug + ".md");
const read = (slug: string) => fsp.readFile(pageFile(slug), "utf8");

/** The page's frontmatter lines, and everything after its closing fence. */
function split(text: string): { front: string[]; body: string } {
  const end = text.indexOf("\n---\n", 3);
  return { front: text.slice(4, end).split("\n"), body: text.slice(end) };
}

async function snapshot(folder: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await fsp.readdir(folder, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    out[path.relative(folder, full)] = entry.isFile() ? createHash("sha256").update(await fsp.readFile(full)).digest("hex") : "dir";
  }
  return out;
}

describe("task-types.set-status turns a page off and on (TTY-4)", () => {
  it("off changes only the status and updated lines, and the body stays byte for byte", async () => {
    const before = split(await read("weekly-report"));
    clock = T2;
    const answer = await calls().setStatus({ slug: "weekly-report", status: "off" });
    const after = split(await read("weekly-report"));
    const changed = before.front.flatMap((line, i) => (line === after.front[i] ? [] : [[line, after.front[i]]]));
    expect([answer, after.body === before.body, after.front.length, changed]).toEqual([
      { ok: true, slug: "weekly-report", status: "off" },
      true,
      before.front.length,
      [
        ['status: "active"', 'status: "off"'],
        [`updated: "${T1.toISOString()}"`, `updated: "${T2.toISOString()}"`],
      ],
    ]);
  });

  it("off then on gives back the page's text except its updated line", async () => {
    const original = await read("weekly-report");
    clock = T2;
    await calls().setStatus({ slug: "weekly-report", status: "off" });
    clock = T3;
    const answer = await calls().setStatus({ slug: "weekly-report", status: "active" });
    expect([answer, await read("weekly-report")]).toEqual([
      { ok: true, slug: "weekly-report", status: "active" },
      original.replace(`updated: "${T1.toISOString()}"`, `updated: "${T3.toISOString()}"`),
    ]);
  });

  it("off changes no other page and no other file", async () => {
    const before = await snapshot(root);
    await calls().setStatus({ slug: "supplier-quotes", status: "off" });
    const after = await snapshot(root);
    const changed = Object.keys(after).filter((rel) => after[rel] !== before[rel]);
    expect([changed, Object.keys(after).sort()]).toEqual([[path.join("know-how", "task-types", "supplier-quotes.md")], Object.keys(before).sort()]);
  });

  it("a page that does not exist is refused as not-found, and nothing is written", async () => {
    const before = await snapshot(root);
    expect([await calls().setStatus({ slug: "invoices", status: "off" }), await snapshot(root)]).toEqual([{ ok: false, reason: "type-refused", refusal: "not-found" }, before]);
  });

  it.each([
    ["a slug that climbs out", { slug: "../weekly-report", status: "off" }],
    ["a slug with a separator", { slug: "task-types/weekly-report", status: "off" }],
    ["a slug with a backslash", { slug: "a\\weekly-report", status: "off" }],
    ["a slug of two dots", { slug: "..", status: "off" }],
    ["a reserved slug", { slug: "claude", status: "off" }],
    ["a slug in capitals", { slug: "Weekly-Report", status: "off" }],
    ["a slug with its extension", { slug: "weekly-report.md", status: "off" }],
    ["a slug over 60 characters", { slug: "a".repeat(61), status: "off" }],
    ["a status that is not active or off", { slug: "weekly-report", status: "deleted" }],
    ["a missing status", { slug: "weekly-report" }],
    ["a path field", { slug: "weekly-report", status: "off", path: "know-how/task-types/weekly-report.md" }],
    ["a trust field", { slug: "weekly-report", status: "off", trust: "finished-work" }],
  ])("set-status throws a ZodError on %s and writes nothing", async (_label, input) => {
    const before = await snapshot(root);
    await expect(calls().setStatus(input)).rejects.toMatchObject({ name: "ZodError" });
    expect(await snapshot(root)).toEqual(before);
  });
});

describe("task-types.list shows active and off pages, each marked (TTY-4)", () => {
  it("lists every page in slug order with its name, parent and status, after one is turned off", async () => {
    await calls().setStatus({ slug: "supplier-quotes", status: "off" });
    expect(await calls().list({})).toEqual({
      ok: true,
      taskTypes: [
        { slug: "board-pack", name: "Board pack", partOf: "weekly-report", status: "active", trust: "suggest" },
        { slug: "supplier-quotes", name: "Supplier quotes", partOf: null, status: "off", trust: "suggest" },
        { slug: "weekly-report", name: "Weekly report", partOf: null, status: "active", trust: "suggest" },
      ],
      unparsed: 0,
    });
  });

  it("counts a file that is not a task type page and never names it", async () => {
    await fsp.writeFile(path.join(root, "know-how", "task-types", "notes.md"), "# Notes\n");
    const answer = await calls().list({});
    expect([answer.ok && answer.unparsed, answer.ok && answer.taskTypes.length, JSON.stringify(answer).includes("notes")]).toEqual([1, 3, false]);
  });

  it("answers an empty list when know-how/task-types does not exist yet", async () => {
    await fsp.rm(path.join(root, "know-how", "task-types"), { recursive: true });
    expect(await calls().list({})).toEqual({ ok: true, taskTypes: [], unparsed: 0 });
  });

  it("list throws a ZodError on an input with a field", async () => {
    await expect(calls().list({ folder: "/" })).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("task-types.read opens one page (TTY-4)", () => {
  it("answers the page's name, parent, status and its ten sections as written", async () => {
    const answer = await calls().read({ slug: "weekly-report" });
    expect(answer).toEqual({
      ok: true,
      page: { slug: "weekly-report", name: "Weekly report", partOf: null, status: "active", trust: "suggest", sections: { ...emptySections(), "Usual steps": STEPS } },
    });
  });

  it("answers off for a page he turned off", async () => {
    await calls().setStatus({ slug: "weekly-report", status: "off" });
    const answer = await calls().read({ slug: "weekly-report" });
    expect(answer.ok && answer.page.status).toBe("off");
  });

  it("refuses a file at the slug that is not a task type page", async () => {
    await fsp.writeFile(path.join(root, "know-how", "task-types", "notes.md"), "# Notes\n");
    expect(await calls().read({ slug: "notes" })).toEqual({ ok: false, reason: "type-refused", refusal: "not-a-task-type" });
  });

  it.each([["../weekly-report"], ["a/b"], ["a\\b"], [".."], ["con"], [""]])("read throws a ZodError on the slug %o", async (slug) => {
    await expect(calls().read({ slug })).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("the calls refuse when the Zaki folder cannot be resolved", () => {
  it("each call answers settings-invalid and writes nothing", async () => {
    const before = await snapshot(root);
    const refusing = createTaskTypePageHandlers({ settings: settingsHandle(), resolveFolder: () => ({ ok: false, message: "no" }) });
    expect([
      await refusing.list({}),
      await refusing.read({ slug: "weekly-report" }),
      await refusing.setStatus({ slug: "weekly-report", status: "off" }),
      await snapshot(root),
    ]).toEqual([{ ok: false, reason: "settings-invalid" }, { ok: false, reason: "settings-invalid" }, { ok: false, reason: "settings-invalid" }, before]);
  });
});

// LRN-10 (BT-5h/T-0246): Make this a kind of work of its own. Board pack is part of Weekly report in the seed.
describe("task-types.make-top-level makes a child task type a top-level one (LRN-10)", () => {
  it("answers the page as its list row with no parent, changing only the part_of and updated lines", async () => {
    const before = split(await read("board-pack"));
    clock = T2;
    const answer = await calls().makeTopLevel({ slug: "board-pack" });
    const after = split(await read("board-pack"));
    const changed = before.front.flatMap((line, i) => (line === after.front[i] ? [] : [[line, after.front[i]]]));
    expect([answer, after.body === before.body, after.front.length, changed]).toEqual([
      { ok: true, taskType: { slug: "board-pack", name: "Board pack", partOf: null, status: "active", trust: "suggest" } },
      true,
      before.front.length,
      [
        ['part_of: "weekly-report"', "part_of: null"],
        [`updated: "${T1.toISOString()}"`, `updated: "${T2.toISOString()}"`],
      ],
    ]);
  });

  it("answers the status the page has on disk, so a turned-off child stays off (rt1 S1)", async () => {
    await calls().setStatus({ slug: "board-pack", status: "off" });
    expect(await calls().makeTopLevel({ slug: "board-pack" })).toEqual({ ok: true, taskType: { slug: "board-pack", name: "Board pack", partOf: null, status: "off", trust: "suggest" } });
  });

  it("changes no other page and no other file", async () => {
    const before = await snapshot(root);
    await calls().makeTopLevel({ slug: "board-pack" });
    const after = await snapshot(root);
    const changed = Object.keys(after).filter((rel) => after[rel] !== before[rel]);
    expect([changed, Object.keys(after).sort()]).toEqual([[path.join("know-how", "task-types", "board-pack.md")], Object.keys(before).sort()]);
  });

  it("refuses a page that is already top-level as not-a-child, and nothing is written", async () => {
    const before = await snapshot(root);
    expect([await calls().makeTopLevel({ slug: "weekly-report" }), await snapshot(root)]).toEqual([{ ok: false, reason: "type-refused", refusal: "not-a-child" }, before]);
  });

  it.each([
    ["a slug that climbs out", { slug: "../board-pack" }],
    ["a slug with a separator", { slug: "task-types/board-pack" }],
    ["a slug with a backslash", { slug: "a\\board-pack" }],
    ["a slug of two dots", { slug: ".." }],
    ["a reserved slug", { slug: "claude" }],
    ["a slug with its extension", { slug: "board-pack.md" }],
    ["a missing slug", {}],
    ["a path field", { slug: "board-pack", path: "know-how/task-types/board-pack.md" }],
    ["a parent field", { slug: "board-pack", partOf: "supplier-quotes" }],
  ])("make-top-level throws a ZodError on %s and writes nothing", async (_label, input) => {
    const before = await snapshot(root);
    await expect(calls().makeTopLevel(input)).rejects.toMatchObject({ name: "ZodError" });
    expect(await snapshot(root)).toEqual(before);
  });

  it("answers settings-invalid when the Zaki folder cannot be resolved, and writes nothing", async () => {
    const before = await snapshot(root);
    const refusing = createTaskTypePageHandlers({ settings: settingsHandle(), resolveFolder: () => ({ ok: false, message: "no" }) });
    expect([await refusing.makeTopLevel({ slug: "board-pack" }), await snapshot(root)]).toEqual([{ ok: false, reason: "settings-invalid" }, before]);
  });
});

// TRU-1 (BT-5i/T-0253): task-types.set-trust is his one call that sets a kind of work's trust level. It writes only
// the trust line and trust_set (when he set it); the list, read and make-top-level rows carry the level.
describe("task-types.set-trust sets a trust level (TRU-1)", () => {
  it("changes only the trust line and adds trust_set, and answers the page as its list row", async () => {
    const before = split(await read("weekly-report"));
    clock = T2;
    const answer = await calls().setTrust({ slug: "weekly-report", trust: "finished-work" });
    const after = split(await read("weekly-report"));
    expect([answer, after.body === before.body, after.front]).toEqual([
      { ok: true, taskType: { slug: "weekly-report", name: "Weekly report", partOf: null, status: "active", trust: "finished-work" } },
      true,
      before.front.flatMap((line) => (line === 'trust: "suggest"' ? ['trust: "finished-work"', `trust_set: "${T2.toISOString()}"`] : [line])),
    ]);
  });

  it("changes no other page and no other file", async () => {
    const before = await snapshot(root);
    await calls().setTrust({ slug: "supplier-quotes", trust: "check-ins" });
    const after = await snapshot(root);
    const changed = Object.keys(after).filter((rel) => after[rel] !== before[rel]);
    expect([changed, Object.keys(after).sort()]).toEqual([[path.join("know-how", "task-types", "supplier-quotes.md")], Object.keys(before).sort()]);
  });

  it("the level it already has writes nothing and answers ok", async () => {
    clock = T2;
    await calls().setTrust({ slug: "weekly-report", trust: "check-ins" });
    const before = await snapshot(root);
    clock = T3;
    expect([await calls().setTrust({ slug: "weekly-report", trust: "check-ins" }), await snapshot(root)]).toEqual([
      { ok: true, taskType: { slug: "weekly-report", name: "Weekly report", partOf: null, status: "active", trust: "check-ins" } },
      before,
    ]);
  });

  it("list, read and make-top-level answer each page's own level", async () => {
    await calls().setTrust({ slug: "board-pack", trust: "check-ins" });
    await calls().setTrust({ slug: "weekly-report", trust: "finished-work" });
    const listed = await calls().list({});
    const opened = await calls().read({ slug: "weekly-report" });
    const made = await calls().makeTopLevel({ slug: "board-pack" });
    expect([listed.ok && listed.taskTypes.map((row) => [row.slug, row.trust]), opened.ok && opened.page.trust, made.ok && made.taskType.trust]).toEqual([
      [
        ["board-pack", "check-ins"],
        ["supplier-quotes", "suggest"],
        ["weekly-report", "finished-work"],
      ],
      "finished-work",
      "check-ins",
    ]);
  });

  it("a page that does not exist is refused as not-found, and nothing is written", async () => {
    const before = await snapshot(root);
    expect([await calls().setTrust({ slug: "invoices", trust: "check-ins" }), await snapshot(root)]).toEqual([{ ok: false, reason: "type-refused", refusal: "not-found" }, before]);
  });

  it.each([
    ["a slug that climbs out", { slug: "../x", trust: "check-ins" }],
    ["a slug with a separator", { slug: "task-types/weekly-report", trust: "check-ins" }],
    ["a slug in capitals", { slug: "Weekly-Report", trust: "check-ins" }],
    ["an empty slug", { slug: "", trust: "check-ins" }],
    ["a reserved slug", { slug: "claude", trust: "check-ins" }],
    ["a level outside the three", { slug: "weekly-report", trust: "autonomous" }],
    ["an empty level", { slug: "weekly-report", trust: "" }],
    ["a missing level", { slug: "weekly-report" }],
    ["an extra key", { slug: "weekly-report", trust: "check-ins", updated: "2026-12-01T00:00:00.000Z" }],
    ["a trust_set field", { slug: "weekly-report", trust: "check-ins", trustSet: "2026-12-01T00:00:00.000Z" }],
  ])("set-trust throws a ZodError on %s and writes nothing", async (_label, input) => {
    const before = await snapshot(root);
    await expect(calls().setTrust(input)).rejects.toMatchObject({ name: "ZodError" });
    expect(await snapshot(root)).toEqual(before);
  });

  it("answers settings-invalid when the Zaki folder cannot be resolved, and writes nothing", async () => {
    const before = await snapshot(root);
    const refusing = createTaskTypePageHandlers({ settings: settingsHandle(), resolveFolder: () => ({ ok: false, message: "no" }) });
    expect([await refusing.setTrust({ slug: "weekly-report", trust: "check-ins" }), await snapshot(root)]).toEqual([{ ok: false, reason: "settings-invalid" }, before]);
  });
});
