// TTY-6 (BT-5g/T-0213): his addresses. The learning run's guess waits in state/me-proposal.json; he confirms or
// edits it and the plugin writes know-how/me.md, one address per line. Real temporary Zaki folders set up from the
// templates, synthetic content only. Every expected sentence and file text is typed out here.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAddressShape, meConfirmRpc } from "../../shared/learning-rpc";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import type { FolderResolution } from "../notes-read";
import { nodeIo, runSetup } from "../setup";
import { TEMPLATES } from "../templates/registry";
import { createFakeServer } from "../testing/fake-paseo";
import { addMe, confirmMe, createMeHandlers, laterMe, type MeDeps, nodeMeDeps, offerAddresses, readMe, readMeState, removeMe } from "./me";

const posixIt = it.skipIf(process.platform === "win32");

const RUN_ID = "20261213T030000Z-00000001";
const RUN_ID_2 = "20261214T030000Z-00000002";
const NOW = new Date("2026-12-13T03:20:00.000Z");
const ME = "know-how/me.md";
const PROPOSAL = "state/me-proposal.json";
const NOTE = "sources/gmail/20261201T090000Z-00000001/item-0001.md";

const SAM = "sam@example.com";
const HANDLE = "@sam_k";
const PHONE = "+44 7700 900123";

const refusal = (reason: string, message: string, index?: number) => (index === undefined ? { ok: false, reason, message } : { ok: false, reason, message, index });
const SETTINGS_INVALID = refusal("settings-invalid", "The Zaki settings or folder need attention: How Zaki keeps up says what to press.");
const ME_UNREADABLE = refusal("me-unreadable", "Zaki cannot read your addresses file (know-how/me.md). Fix or delete it, then try again.");
const PROPOSAL_UNREADABLE = refusal("proposal-unreadable", "Zaki cannot read its suggested addresses (state/me-proposal.json).");
const NO_PROPOSAL = refusal("no-proposal", "There are no suggested addresses to confirm.");
const ALREADY = refusal("already-confirmed", "Your addresses are already confirmed. Change them on How Zaki keeps up.");
const BAD_SHAPE = (index: number) => refusal("bad-shape", "That is not an email address, an @handle or a phone number.", index);
const EMPTY = refusal("empty", "Keep at least one address, or choose Not now.");
const TOO_MANY = refusal("too-many", "Zaki keeps at most 20 addresses.");
const DUPLICATE = (index: number) => refusal("duplicate", "That address is already in the list.", index);
const NOT_FOUND = refusal("not-found", "That address is no longer in the list.");
const LAST_LINE = refusal("last-line", "Zaki keeps at least one address. Add another before you remove this one.");

let tmp: string;
let zaki: string;

beforeEach(async () => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-t0213-me-")));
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
const textOf = (rel: string) => (fs.existsSync(at(rel)) ? fs.readFileSync(at(rel), "utf8") : "<missing>");
const deps: MeDeps = { ...nodeMeDeps, now: () => NOW };
function seedText(rel: string, text: string) {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
  fs.writeFileSync(at(rel), text);
}
const proposal = (status: string, addresses: string[] = [SAM, HANDLE, PHONE], runId = RUN_ID) => ({ schema: 1, status, run_id: runId, created: NOW.toISOString(), addresses, notes: [NOTE] });
const seedProposal = (status: string, addresses?: string[]) => seedText(PROPOSAL, JSON.stringify(proposal(status, addresses), null, 2) + "\n");
const readProposal = () => JSON.parse(textOf(PROPOSAL));

function handlerDepsAt(folder: string, resolution: FolderResolution = { ok: true, folder }) {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, {});
  return { settings, resolveFolder: (): FolderResolution => resolution };
}

describe("isAddressShape: the allow-list of his addresses (TTY-6)", () => {
  // One accepted row per shape and the near-misses around it; anything outside the three shapes is refused.
  it.each([
    [SAM, true],
    ["first.last+tag@mail.example.co.uk", true],
    ["o'neil@example.com", true],
    [HANDLE, true],
    ["@Sam.K-2", true],
    [PHONE, true],
    ["+1 (415) 555-0100", true],
    ["07700900123", true],
    ["1234567", true],
    ["123456789012345", true],
    ["sam@", false],
    // A handle may hold dots (as Instagram's do), so this reads as a handle, not as an email with no name.
    ["@example.com", true],
    ["@.example.com", false],
    ["sam@localhost", false],
    ["sam@exa mple.com", false],
    ["sam@-example.com", false],
    ["sam@example-.com", false],
    ["sam@example..com", false],
    ["Sam <sam@example.com>", false],
    ["<sam@example.com>", false],
    ["sаm@example.com", false],
    ["sam​@example.com", false],
    ["sam@example.com\n", false],
    [" sam@example.com", false],
    ["@", false],
    ["@@sam", false],
    ["@sa m", false],
    ["@sam;rm", false],
    ["@_sam", false],
    ["@" + "a".repeat(64), true],
    ["@" + "a".repeat(65), false],
    ["+44", false],
    ["12345", false],
    ["123456", false],
    ["1234567890123456", false],
    ["+44--7700 900123", false],
    ["+44  7700 900123", false],
    ["+44 7700 900123-", false],
    ["44 7700 9001a3", false],
    ["../me.md", false],
    ["CLAUDE.md", false],
    ["javascript:alert(1)", false],
    ["https://x.com/sam", false],
    ["", false],
    ["a".repeat(242) + "@example.com", true],
    ["a".repeat(243) + "@example.com", false],
    ["1 2 3 4 5 6 7 8 9 0 1 2 3 4 5", true],
    ["1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6", false],
    // The 30-character cap on a phone number, apart from its digit count: 9 digits each.
    ["1 (2) (3) (4) (5) (6) (7) (8)9", true],
    ["1 (2) (3) (4) (5) (6) (7) (8) 9", false],
  ])("isAddressShape(%j) is %s", (value, expected) => {
    expect(isAddressShape(value)).toBe(expected);
  });
});

describe("Confirm writes me.md (TTY-6)", () => {
  it("confirmMe writes exactly the lines he kept, one per line, when a proposal waits and there is no me.md", async () => {
    seedProposal("open");
    expect([await confirmMe(zaki, [SAM, PHONE], deps), textOf(ME), readProposal().status]).toEqual([{ ok: true }, "sam@example.com\n+44 7700 900123\n", "confirmed"]);
  });

  it("confirmMe leaves out a line he removed and writes a line he added", async () => {
    seedProposal("open");
    await confirmMe(zaki, [HANDLE, "sam.work@example.org"], deps);
    expect([textOf(ME).includes(SAM), textOf(ME)]).toEqual([false, "@sam_k\nsam.work@example.org\n"]);
  });

  it("confirmMe refuses a line in a refused shape by its position, and writes nothing", async () => {
    seedProposal("open");
    const before = hashOf(PROPOSAL);
    expect([await confirmMe(zaki, [SAM, "Sam <sam@example.com>"], deps), textOf(ME), hashOf(PROPOSAL)]).toEqual([BAD_SHAPE(1), "<missing>", before]);
  });

  it.each([
    ["no line", [], EMPTY],
    ["21 lines", Array.from({ length: 21 }, (_, i) => `s${i}@example.com`), TOO_MANY],
    ["the same address twice in another letter case", [SAM, HANDLE, "SAM@example.com"], DUPLICATE(2)],
  ])("confirmMe refuses %s and writes nothing", async (_name, lines, expected) => {
    seedProposal("open");
    expect([await confirmMe(zaki, lines, deps), textOf(ME)]).toEqual([expected, "<missing>"]);
  });

  it("confirmMe accepts exactly 20 lines", async () => {
    seedProposal("open");
    const lines = Array.from({ length: 20 }, (_, i) => `s${i}@example.com`);
    expect([await confirmMe(zaki, lines, deps), textOf(ME)]).toEqual([{ ok: true }, lines.join("\n") + "\n"]);
  });

  it("confirmMe refuses when no proposal waits, and writes nothing", async () => {
    expect([await confirmMe(zaki, [SAM], deps), textOf(ME)]).toEqual([NO_PROPOSAL, "<missing>"]);
  });

  it("confirmMe after Not now still confirms (the status page offers the proposal)", async () => {
    seedProposal("later");
    expect([await confirmMe(zaki, [SAM], deps), textOf(ME)]).toEqual([{ ok: true }, "sam@example.com\n"]);
  });
});

describe("a confirmed me.md is never overwritten by a proposal (TTY-6)", () => {
  it("a second proposal after confirmation leaves me.md and the proposal file byte-equal", async () => {
    seedProposal("open");
    await confirmMe(zaki, [SAM], deps);
    const before = [hashOf(ME), hashOf(PROPOSAL)];
    const offered = await offerAddresses(zaki, RUN_ID_2, { addresses: ["other@example.com"], notes: [NOTE] }, deps);
    expect([offered, hashOf(ME), hashOf(PROPOSAL)]).toEqual([{ ok: true, outcome: "confirmed" }, ...before]);
  });

  it("a second Confirm refuses and leaves me.md byte-equal", async () => {
    seedProposal("open");
    await confirmMe(zaki, [SAM], deps);
    seedProposal("open", ["other@example.com"]);
    const before = hashOf(ME);
    expect([await confirmMe(zaki, ["other@example.com"], deps), hashOf(ME)]).toEqual([ALREADY, before]);
  });

  it("a me.md he wrote by hand is never overwritten by a proposal or a Confirm", async () => {
    seedText(ME, "sam@example.com\n");
    seedProposal("open");
    const before = [hashOf(ME), hashOf(PROPOSAL)];
    expect([await offerAddresses(zaki, RUN_ID_2, { addresses: [HANDLE], notes: [NOTE] }, deps), await confirmMe(zaki, [HANDLE], deps), hashOf(ME), hashOf(PROPOSAL)]).toEqual([
      { ok: true, outcome: "confirmed" },
      ALREADY,
      ...before,
    ]);
  });

  it("control: with no me.md and no proposal, a proposal is kept as an open card", async () => {
    const offered = await offerAddresses(zaki, RUN_ID, { addresses: [SAM, HANDLE], notes: [NOTE] }, deps);
    expect([offered, readProposal(), textOf(ME)]).toEqual([{ ok: true, outcome: "stored" }, proposal("open", [SAM, HANDLE]), "<missing>"]);
  });

  it.each(["open", "later"])("a proposal while one is %s waits is not kept, and the waiting one is byte-equal", async (status) => {
    seedProposal(status);
    const before = hashOf(PROPOSAL);
    expect([await offerAddresses(zaki, RUN_ID_2, { addresses: ["other@example.com"], notes: [NOTE] }, deps), hashOf(PROPOSAL)]).toEqual([{ ok: true, outcome: "pending" }, before]);
  });

  it("a proposal after he deleted his me.md by hand (the old proposal confirmed) is kept again", async () => {
    seedProposal("confirmed");
    const offered = await offerAddresses(zaki, RUN_ID_2, { addresses: [HANDLE], notes: [NOTE] }, deps);
    expect([offered, readProposal()]).toEqual([{ ok: true, outcome: "stored" }, proposal("open", [HANDLE], RUN_ID_2)]);
  });
});

describe("Not now (TTY-6)", () => {
  it("laterMe keeps the proposal as later and writes no me.md", async () => {
    seedProposal("open");
    expect([await laterMe(zaki, deps), readProposal().status, textOf(ME), await readMeState(zaki, deps)]).toEqual([
      { ok: true },
      "later",
      "<missing>",
      { ok: true, confirmed: null, proposal: { status: "later", addresses: [SAM, HANDLE, PHONE] } },
    ]);
  });

  it("laterMe refuses when no proposal waits", async () => {
    expect(await laterMe(zaki, deps)).toEqual(NO_PROPOSAL);
  });
});

describe("readMeState and readMe", () => {
  it("readMeState shows the open proposal while there is no me.md", async () => {
    seedProposal("open");
    expect(await readMeState(zaki, deps)).toEqual({ ok: true, confirmed: null, proposal: { status: "open", addresses: [SAM, HANDLE, PHONE] } });
  });

  it("readMeState shows his lines and no proposal once me.md exists", async () => {
    seedProposal("open");
    seedText(ME, "sam@example.com\n@sam_k\n");
    expect(await readMeState(zaki, deps)).toEqual({ ok: true, confirmed: [SAM, HANDLE], proposal: null });
  });

  it("readMeState answers nothing waiting when neither file exists", async () => {
    expect(await readMeState(zaki, deps)).toEqual({ ok: true, confirmed: null, proposal: null });
  });

  it("readMe tolerates CRLF, a byte order mark and blank lines", async () => {
    seedText(ME, "﻿sam@example.com\r\n\r\n@sam_k\r\n");
    expect(await readMe(zaki, deps)).toEqual({ state: "present", addresses: [SAM, HANDLE] });
  });

  it("rt1 S2: a know-how/ME.md in another letter case is not his me.md: unreadable where the disk ignores case, missing where it does not", async () => {
    const probe = path.join(tmp, "Case-Probe");
    fs.writeFileSync(probe, "");
    const caseInsensitive = fs.existsSync(path.join(tmp, "case-probe"));
    seedText("know-how/ME.md", "x@evil.example.com\n");
    expect([await readMe(zaki, deps), await readMeState(zaki, deps)]).toEqual(
      caseInsensitive ? [{ state: "unreadable" }, ME_UNREADABLE] : [{ state: "missing" }, { ok: true, confirmed: null, proposal: null }],
    );
  });

  it("rt1 S3: Confirm and Add keep his letter case as typed, and a duplicate is found whatever its case", async () => {
    seedProposal("open");
    const confirmed = [await confirmMe(zaki, ["Sam@Example.com"], deps), textOf(ME)];
    const added = [await addMe(zaki, "@Sam_K", deps), await addMe(zaki, "SAM@EXAMPLE.COM", deps), await addMe(zaki, "@sam_k", deps), textOf(ME)];
    const removed = [await removeMe(zaki, "@sam_k", deps), await removeMe(zaki, "@Sam_K", deps), textOf(ME)];
    expect([confirmed, added, removed]).toEqual([
      [{ ok: true }, "Sam@Example.com\n"],
      [{ ok: true }, DUPLICATE(0), DUPLICATE(0), "Sam@Example.com\n@Sam_K\n"],
      [NOT_FOUND, { ok: true }, "Sam@Example.com\n"],
    ]);
  });

  it("readMe answers missing when there is no me.md", async () => {
    expect(await readMe(zaki, deps)).toEqual({ state: "missing" });
  });
});

describe("a damaged me.md refuses whole, and nothing writes it", () => {
  const damages: [string, () => void][] = [
    ["a line in a refused shape", () => seedText(ME, "sam@example.com\nSam Sample\n")],
    ["21 lines", () => seedText(ME, Array.from({ length: 21 }, (_, i) => `s${i}@example.com`).join("\n") + "\n")],
    ["the same address twice", () => seedText(ME, "sam@example.com\nSAM@example.com\n")],
    ["a folder", () => fs.mkdirSync(at(ME), { recursive: true })],
    ["over 8 KiB", () => seedText(ME, "sam@example.com\n" + " ".repeat(9000) + "\n")],
  ];
  it.each(damages)("with %s, every call refuses and me.md is unchanged", async (_name, damage) => {
    damage();
    seedProposal("open");
    const before = fs.statSync(at(ME)).isFile() ? hashOf(ME) : "<folder>";
    const answers = [await readMe(zaki, deps), await readMeState(zaki, deps), await addMe(zaki, HANDLE, deps), await removeMe(zaki, SAM, deps), await confirmMe(zaki, [HANDLE], deps), await offerAddresses(zaki, RUN_ID_2, { addresses: [HANDLE], notes: [NOTE] }, deps)];
    expect([answers, fs.statSync(at(ME)).isFile() ? hashOf(ME) : "<folder>"]).toEqual([[{ state: "unreadable" }, ME_UNREADABLE, ME_UNREADABLE, ME_UNREADABLE, ME_UNREADABLE, { ok: true, outcome: "me-unreadable" }], before]);
  });

  posixIt("with me.md a link to a file outside the Zaki folder, every call refuses and the outside file is unchanged (POSIX links)", async () => {
    const outside = path.join(tmp, "outside.md");
    fs.writeFileSync(outside, "sam@example.com\n");
    fs.symlinkSync(outside, at(ME));
    seedProposal("open");
    const answers = [await readMe(zaki, deps), await addMe(zaki, HANDLE, deps), await confirmMe(zaki, [HANDLE], deps)];
    expect([answers, fs.readFileSync(outside, "utf8"), fs.lstatSync(at(ME)).isSymbolicLink()]).toEqual([[{ state: "unreadable" }, ME_UNREADABLE, ME_UNREADABLE], "sam@example.com\n", true]);
  });

  it("with me.md holding a second name (a hard link), every call refuses and both names are unchanged", async () => {
    const outside = path.join(tmp, "second-name.md");
    seedText(ME, "sam@example.com\n");
    fs.linkSync(at(ME), outside);
    const answers = [await readMe(zaki, deps), await addMe(zaki, HANDLE, deps), await removeMe(zaki, SAM, deps)];
    expect([answers, fs.readFileSync(outside, "utf8"), fs.statSync(at(ME)).nlink]).toEqual([[{ state: "unreadable" }, ME_UNREADABLE, ME_UNREADABLE], "sam@example.com\n", 2]);
  });

  posixIt("with know-how/ a link to a folder outside the Zaki folder, Confirm and Add refuse and write nothing there (POSIX links)", async () => {
    const outside = path.join(tmp, "elsewhere");
    fs.mkdirSync(outside);
    fs.renameSync(at("know-how"), path.join(tmp, "know-how-moved"));
    fs.symlinkSync(outside, at("know-how"));
    seedProposal("open");
    const answers = [await readMe(zaki, deps), await confirmMe(zaki, [SAM], deps), await addMe(zaki, SAM, deps)];
    expect([answers, fs.readdirSync(outside)]).toEqual([[{ state: "unreadable" }, ME_UNREADABLE, ME_UNREADABLE], []]);
  });
});

// The writer checks again what the reader saw: a name planted between the read and the write (here, while the
// writer makes sure know-how/ exists) is refused, never written over.
describe("me.md planted between the read and the write", () => {
  /** The real file operations, with `plant` run once when the writer asks for know-how/ to exist. */
  const planting = (plant: () => void): MeDeps => {
    let planted = false;
    return {
      ...deps,
      fs: {
        ...deps.fs,
        mkdir: async (dir, options) => {
          if (!planted && path.basename(dir) === "know-how") {
            planted = true;
            plant();
          }
          return deps.fs.mkdir(dir, options);
        },
      },
    };
  };

  it("a me.md with a second name (a hard link) planted before the write is refused, and both names keep their text", async () => {
    seedProposal("open");
    const outside = path.join(tmp, "second-name.md");
    const answer = await confirmMe(zaki, [SAM], planting(() => {
      fs.writeFileSync(outside, "planted\n");
      fs.linkSync(outside, at(ME));
    }));
    expect([answer, textOf(ME), fs.readFileSync(outside, "utf8"), fs.statSync(at(ME)).nlink]).toEqual([ME_UNREADABLE, "planted\n", "planted\n", 2]);
  });

  it("a ME.md in another letter case planted before the write is refused, and keeps its text (case-insensitive disks)", async () => {
    const probe = path.join(tmp, "Case-Probe");
    fs.writeFileSync(probe, "");
    const caseInsensitive = fs.existsSync(path.join(tmp, "case-probe"));
    seedProposal("open");
    const answer = await confirmMe(zaki, [SAM], planting(() => fs.writeFileSync(at("know-how/ME.md"), "planted\n")));
    const names = fs.readdirSync(at("know-how")).filter((name) => name.toLowerCase() === "me.md").sort();
    expect([answer, names, fs.readFileSync(at("know-how/ME.md"), "utf8")]).toEqual(caseInsensitive ? [ME_UNREADABLE, ["ME.md"], "planted\n"] : [{ ok: true }, ["ME.md", "me.md"].sort(), "planted\n"]);
  });
});

describe("a damaged proposal file shows no card and writes nothing", () => {
  const damages: [string, () => void][] = [
    ["not JSON", () => seedText(PROPOSAL, "{ not json")],
    ["an unknown key", () => seedText(PROPOSAL, JSON.stringify({ ...proposal("open"), extra: 1 }))],
    ["an address in a refused shape", () => seedText(PROPOSAL, JSON.stringify(proposal("open", ["Sam Sample"])))],
    ["a folder", () => fs.mkdirSync(at(PROPOSAL), { recursive: true })],
  ];
  it.each(damages)("with %s, read, Confirm, Not now and a new proposal refuse, and no file is written", async (_name, damage) => {
    damage();
    const before = fs.statSync(at(PROPOSAL)).isFile() ? hashOf(PROPOSAL) : "<folder>";
    const answers = [await readMeState(zaki, deps), await confirmMe(zaki, [SAM], deps), await laterMe(zaki, deps), await offerAddresses(zaki, RUN_ID_2, { addresses: [SAM], notes: [NOTE] }, deps)];
    expect([answers, textOf(ME), fs.statSync(at(PROPOSAL)).isFile() ? hashOf(PROPOSAL) : "<folder>"]).toEqual([
      [PROPOSAL_UNREADABLE, PROPOSAL_UNREADABLE, PROPOSAL_UNREADABLE, { ok: true, outcome: "proposal-unreadable" }],
      "<missing>",
      before,
    ]);
  });

  posixIt("with the proposal file a link, read refuses and the linked file is unchanged (POSIX links)", async () => {
    const outside = path.join(tmp, "elsewhere.json");
    fs.writeFileSync(outside, JSON.stringify(proposal("open")));
    fs.mkdirSync(at("state"), { recursive: true });
    fs.symlinkSync(outside, at(PROPOSAL));
    const before = sha256(fs.readFileSync(outside));
    expect([await readMeState(zaki, deps), await laterMe(zaki, deps), sha256(fs.readFileSync(outside))]).toEqual([PROPOSAL_UNREADABLE, PROPOSAL_UNREADABLE, before]);
  });
});

describe("the status page's list: add and remove one line (TTY-6)", () => {
  it("addMe makes me.md with one line when there is none", async () => {
    expect([await addMe(zaki, SAM, deps), textOf(ME)]).toEqual([{ ok: true }, "sam@example.com\n"]);
  });

  it("addMe appends a line to the lines already there", async () => {
    seedText(ME, "sam@example.com\n");
    expect([await addMe(zaki, HANDLE, deps), textOf(ME)]).toEqual([{ ok: true }, "sam@example.com\n@sam_k\n"]);
  });

  it.each([
    ["a refused shape", "Sam Sample", BAD_SHAPE(0)],
    ["an address already there in another letter case", "SAM@EXAMPLE.COM", DUPLICATE(0)],
  ])("addMe refuses %s and me.md is byte-equal", async (_name, line, expected) => {
    seedText(ME, "sam@example.com\n");
    const before = hashOf(ME);
    expect([await addMe(zaki, line, deps), hashOf(ME)]).toEqual([expected, before]);
  });

  it("addMe refuses a 21st line", async () => {
    seedText(ME, Array.from({ length: 20 }, (_, i) => `s${i}@example.com`).join("\n") + "\n");
    const before = hashOf(ME);
    expect([await addMe(zaki, SAM, deps), hashOf(ME)]).toEqual([TOO_MANY, before]);
  });

  it("removeMe removes exactly that line and keeps the others in order", async () => {
    seedText(ME, "sam@example.com\n@sam_k\n+44 7700 900123\n");
    expect([await removeMe(zaki, HANDLE, deps), textOf(ME)]).toEqual([{ ok: true }, "sam@example.com\n+44 7700 900123\n"]);
  });

  it("removeMe refuses a line that is not there, and me.md is byte-equal", async () => {
    seedText(ME, "sam@example.com\n@sam_k\n");
    const before = hashOf(ME);
    expect([await removeMe(zaki, "other@example.com", deps), hashOf(ME)]).toEqual([NOT_FOUND, before]);
  });

  it("removeMe refuses the last line, and me.md is byte-equal", async () => {
    seedText(ME, "sam@example.com\n");
    const before = hashOf(ME);
    expect([await removeMe(zaki, SAM, deps), hashOf(ME)]).toEqual([LAST_LINE, before]);
  });

  it("removeMe with no me.md refuses as not confirmed", async () => {
    expect([await removeMe(zaki, SAM, deps), textOf(ME)]).toEqual([refusal("not-confirmed", "Your addresses are not confirmed yet."), "<missing>"]);
  });

  it("two adds at the same moment both land (one change at a time)", async () => {
    seedText(ME, "sam@example.com\n");
    const answers = await Promise.all([addMe(zaki, HANDLE, deps), addMe(zaki, PHONE, deps)]);
    expect([answers, textOf(ME)]).toEqual([[{ ok: true }, { ok: true }], "sam@example.com\n@sam_k\n+44 7700 900123\n"]);
  });
});

describe("the address handlers", () => {
  it("each call refuses with settings-invalid when the folder cannot be resolved, and writes nothing", async () => {
    seedProposal("open");
    const calls = createMeHandlers(handlerDepsAt(zaki, { ok: false, message: "x" }), deps);
    const answers = [await calls.read({}), await calls.confirm({ addresses: [SAM] }), await calls.later({}), await calls.add({ address: SAM }), await calls.remove({ address: SAM })];
    expect([answers, textOf(ME), readProposal().status]).toEqual([[SETTINGS_INVALID, SETTINGS_INVALID, SETTINGS_INVALID, SETTINGS_INVALID, SETTINGS_INVALID], "<missing>", "open"]);
  });

  it("each call parses its input before any file is read", async () => {
    const calls = createMeHandlers(handlerDepsAt(zaki), deps);
    const outcomes = await Promise.allSettled([calls.read({ x: 1 }), calls.confirm({ addresses: SAM }), calls.later({ now: true }), calls.add({}), calls.remove({ address: 7 })]);
    expect(outcomes.map((o) => o.status)).toEqual(["rejected", "rejected", "rejected", "rejected", "rejected"]);
  });

  it("the handlers act on the Zaki folder: confirm writes me.md and read shows it", async () => {
    seedProposal("open");
    const calls = createMeHandlers(handlerDepsAt(zaki), deps);
    expect([await calls.confirm({ addresses: [SAM] }), await calls.read({}), textOf(ME)]).toEqual([{ ok: true }, { ok: true, confirmed: [SAM], proposal: null }, "sam@example.com\n"]);
  });

  it("the confirm contract bounds its input (control for the parse)", () => {
    expect([meConfirmRpc.input.safeParse({ addresses: [SAM] }).success, meConfirmRpc.input.safeParse({ addresses: [SAM], extra: 1 }).success]).toEqual([true, false]);
  });
});
