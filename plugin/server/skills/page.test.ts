// LRN-6, LRN-4 (BT-5h/T-0232): the task type page reads its skill (versions, approval times, the chats each version came
// from that are still there and not forgotten, and whether the installed version rests on nothing) and turns Never back
// off. Fixtures disagree on purpose: another skill cites a live chat, one chat is of a forgotten session, one is
// missing, so a reader that counts the wrong population answers differently. Synthetic folders only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SkillsState } from "../../shared/skills";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import { renderEpisode } from "../episodes/format";
import { newEpisode } from "../episodes/turn";
import { createFakeServer } from "../testing/fake-paseo";
import { allowDrafts, createSkillPageHandlers, readSkillPage } from "./page";

const E_LIVE = "e-00000000000a";
const E_FORGOT = "e-00000000000b";
const E_MISSING = "e-00000000000c";
const E_OTHER = "e-00000000000d";
const E_HISTORY = "e-00000000000e";
const D = "d".repeat(64);
const AT1 = "2026-12-01T09:00:00.000Z";
const AT2 = "2026-12-10T09:00:00.000Z";

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0232-page-"));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "episodes", "2026-12"), { recursive: true });
  await fsp.mkdir(path.join(root, "state"), { recursive: true });
  await episode(E_LIVE, "sess-live", "Board pack for March");
  await episode(E_FORGOT, "sess-gone", "A chat he forgot");
  await episode(E_OTHER, "sess-other", "Intro call with a founder");
  await episode(E_HISTORY, null, null);
  await fsp.writeFile(path.join(root, "state", "forgotten-sessions.json"), JSON.stringify({ schema: 1, sessions: ["sess-gone"] }));
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

async function episode(id: string, session: string | null, title: string | null) {
  const e = newEpisode({ id, session, title, kind: session === null ? "history" : "chat", task: null, project: null, started: "2026-12-01T10:00:00.000Z", trigger: null });
  await fsp.writeFile(path.join(root, "episodes", "2026-12", `${id}.md`), renderEpisode(e));
}

const stateFile = () => path.join(root, "state", "skills.json");
const stateText = (state: SkillsState) => JSON.stringify(state, null, 2) + "\n";
const version = (number: number, approvedAt: string, episodes: string[]) => ({ number, approvedAt, episodes, digest: D });

function state(installed: number | null, never = false): SkillsState {
  return {
    schema: 1,
    skills: {
      "board-pack": { installed, versions: [version(1, AT1, [E_FORGOT, E_MISSING]), version(2, AT2, [E_LIVE, E_HISTORY, E_FORGOT])], never, lastUsed: null },
      // Another skill cites the live chat E_OTHER and E_LIVE: neither may count toward board-pack's version 1.
      "intro-calls": { installed: 1, versions: [version(1, AT1, [E_OTHER, E_LIVE])], never: true, lastUsed: AT2 },
    },
  };
}
const seed = (s: SkillsState) => fsp.writeFile(stateFile(), stateText(s));

describe("readSkillPage (LRN-6)", () => {
  it("answers each version's approval time, its live chats by title and how many are gone, and the installed version", async () => {
    await seed(state(2));
    expect(await readSkillPage(root, "board-pack")).toEqual({
      ok: true,
      slug: "board-pack",
      skill: {
        installed: 2,
        never: false,
        versions: [
          { number: 1, approvedAt: AT1, episodes: [], gone: 2 },
          {
            number: 2,
            approvedAt: AT2,
            episodes: [
              { id: E_LIVE, title: "Board pack for March" },
              { id: E_HISTORY, title: null },
            ],
            gone: 1,
          },
        ],
        restingOnNothing: false,
      },
    });
  });

  it("marks the installed version as resting on nothing when every chat it came from is forgotten or missing, though another skill and a later version cite live chats", async () => {
    await seed(state(1));
    const read = await readSkillPage(root, "board-pack");
    expect(read.ok && read.skill?.restingOnNothing).toBe(true);
  });

  it("does not mark a skill that is turned off as resting on nothing", async () => {
    await seed(state(null));
    const read = await readSkillPage(root, "board-pack");
    expect(read.ok && [read.skill?.installed, read.skill?.restingOnNothing]).toEqual([null, false]);
  });

  it("answers Never as stored, per skill", async () => {
    await seed(state(1));
    const both = [await readSkillPage(root, "board-pack"), await readSkillPage(root, "intro-calls")];
    expect(both.map((r) => r.ok && r.skill?.never)).toEqual([false, true]);
  });

  it("answers no skill for a slug the state file does not hold, and for a folder with no state file", async () => {
    await seed(state(1));
    const held = await readSkillPage(root, "weekly-report");
    // rt1 S1: "constructor" passes the slug rule and is a key every object inherits; only an own key is a skill.
    const inherited = await readSkillPage(root, "constructor");
    await fsp.rm(stateFile());
    expect([held, inherited, await readSkillPage(root, "board-pack")]).toEqual([
      { ok: true, slug: "weekly-report", skill: null },
      { ok: true, slug: "constructor", skill: null },
      { ok: true, slug: "board-pack", skill: null },
    ]);
  });

  it("answers null chats and null resting when the forgotten chats cannot be read, and still lists the versions", async () => {
    await seed(state(1));
    await fsp.writeFile(path.join(root, "state", "forgotten-sessions.json"), "{");
    const read = await readSkillPage(root, "board-pack");
    expect(read.ok && read.skill).toEqual({
      installed: 1,
      never: false,
      versions: [
        { number: 1, approvedAt: AT1, episodes: null, gone: null },
        { number: 2, approvedAt: AT2, episodes: null, gone: null },
      ],
      restingOnNothing: null,
    });
  });

  it("refuses when state/skills.json cannot be read", async () => {
    await fsp.writeFile(stateFile(), "{ not json");
    expect(await readSkillPage(root, "board-pack")).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("allowDrafts turns Never back off (LRN-4)", () => {
  // rt1 N6: byte-equal for a state file the store wrote; the store writes the whole file in its own format.
  it("sets Never to false for that skill and leaves every other byte of a state file the store wrote as it was", async () => {
    await seed(state(1, true));
    const answer = await allowDrafts(root, "board-pack");
    const expected = state(1, true);
    expected.skills["board-pack"] = { ...expected.skills["board-pack"], never: false };
    expect([answer, await fsp.readFile(stateFile(), "utf8")]).toEqual([{ ok: true, slug: "board-pack" }, stateText(expected)]);
  });

  it("writes nothing for a skill the state file does not hold, or whose Never is already off", async () => {
    await seed(state(1, false));
    const before = await fsp.stat(stateFile());
    const answers = [await allowDrafts(root, "weekly-report"), await allowDrafts(root, "board-pack"), await allowDrafts(root, "constructor")];
    expect([answers, await fsp.readFile(stateFile(), "utf8"), (await fsp.stat(stateFile())).mtimeMs]).toEqual([
      [
        { ok: true, slug: "weekly-report" },
        { ok: true, slug: "board-pack" },
        { ok: true, slug: "constructor" },
      ],
      stateText(state(1, false)),
      before.mtimeMs,
    ]);
  });

  it("makes no state file when there is none", async () => {
    const answer = await allowDrafts(root, "board-pack");
    expect([answer, await fsp.readdir(path.join(root, "state"))]).toEqual([{ ok: true, slug: "board-pack" }, ["forgotten-sessions.json"]]);
  });

  it("refuses and leaves the file as it was when state/skills.json cannot be read", async () => {
    await fsp.writeFile(stateFile(), "{ not json");
    expect([await allowDrafts(root, "board-pack"), await fsp.readFile(stateFile(), "utf8")]).toEqual([{ ok: false, reason: "unreadable" }, "{ not json"]);
  });
});

describe("the skill page handlers", () => {
  function handlers(folder: { ok: true; folder: string } | { ok: false }) {
    const server = createFakeServer();
    const settings = server.registerSettings(zakiSettings);
    server.setSettingsValues(ZAKI_SETTINGS_ID, {});
    return createSkillPageHandlers({ settings, resolveFolder: () => (folder.ok ? folder : { ok: false, message: "no" }) } as never);
  }

  it("read and allowDrafts answer through their handlers, a store refusal as skill-refused", async () => {
    await seed(state(2, true));
    const h = handlers({ ok: true, folder: root });
    const read = await h.read({ slug: "board-pack" });
    const allowed = await h.allowDrafts({ slug: "board-pack" });
    await fsp.writeFile(stateFile(), "{");
    expect([read.ok && read.skill?.never, allowed, await h.read({ slug: "board-pack" }), await h.allowDrafts({ slug: "board-pack" })]).toEqual([
      true,
      { ok: true, slug: "board-pack" },
      { ok: false, reason: "skill-refused", refusal: "unreadable" },
      { ok: false, reason: "skill-refused", refusal: "unreadable" },
    ]);
  });

  it("answers settings-invalid when the Zaki folder cannot be resolved", async () => {
    const h = handlers({ ok: false });
    expect([await h.read({ slug: "board-pack" }), await h.allowDrafts({ slug: "board-pack" })]).toEqual([
      { ok: false, reason: "settings-invalid" },
      { ok: false, reason: "settings-invalid" },
    ]);
  });

  it.each([{ slug: "../board-pack" }, { slug: "Board-Pack" }, { slug: "board-pack", extra: 1 }, {}])("each handler throws a ZodError on %j before reading anything", async (input) => {
    const h = handlers({ ok: true, folder: path.join(tmp, "nowhere") });
    await expect(h.read(input)).rejects.toMatchObject({ name: "ZodError" });
    await expect(h.allowDrafts(input)).rejects.toMatchObject({ name: "ZodError" });
  });
});
