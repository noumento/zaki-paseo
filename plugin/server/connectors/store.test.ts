// BT-5b/T-0121 (SRC-4, SRC-5, SRC-6, SRC-8, SRC-9): the connectors file and the asks file. Real temporary
// folders with synthetic content only. A file the reader cannot use switches every connector off and
// allows no tool; the seed is written once; every write runs one at a time; recording an ask never
// touches the connectors file; a ruling is written before its ask is removed.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nodeStoreFs, type StoreFs } from "../runs-store";
import { MANIFEST_PATH } from "../templates/registry";
import {
  type ConnectorsStoreDeps,
  loadConnectors,
  MAX_ASKS_FILE_BYTES,
  MAX_CONNECTORS_FILE_BYTES,
  readAsks,
  readConnectors,
  recordAsk,
  SEED_ALLOWED_TOOLS,
  SEED_SERVER,
  SETUP_RECORD_FILE,
  setRuling,
  setSwitch,
} from "./store";

/** Links need privileges on Windows; these arms run on macOS and Linux only. */
const posixIt = it.skipIf(process.platform === "win32");

const NOW = new Date("2026-12-06T13:00:00.000Z");
const AT = NOW.toISOString();
const EARLIER = "2026-12-01T09:00:00.000Z";
const NOTION = "claude_ai_Notion";
const DOCS = "claude_ai_Claude_Docs";
const SEARCH = "mcp__claude_ai_Notion__notion-search";
const FETCH = "mcp__claude_ai_Notion__notion-fetch";
const USERS = "mcp__claude_ai_Notion__notion-get-users";
const TEAMS = "mcp__claude_ai_Notion__notion-get-teams";
const DOCS_READ = "mcp__claude_ai_Claude_Docs__read";
const UPDATE = "mcp__claude_ai_Notion__notion-update-page";

let root: string;
let zaki: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0121-store-"));
  zaki = path.join(root, "Zaki");
  await mkdir(path.join(zaki, "state"), { recursive: true });
  await mkdir(path.join(zaki, "wiki"), { recursive: true });
  // BT-5d/T-0177: Set up's record, so the folder is one set up before the upgrade (the SRC-5 seed's case).
  await writeFile(path.join(zaki, "state", "templates.json"), '{ "schema": 1, "files": {} }\n');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, rel);
const CONNECTORS = () => at("state/connectors.json");
const ASKS = () => at("state/connector-asks.json");
const deps = (fsOver: Partial<StoreFs> = {}): ConnectorsStoreDeps => ({ fs: { ...nodeStoreFs, ...fsOver }, now: () => NOW });
const sha = (file: string) => (fs.existsSync(file) ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : "<missing>");
const json = (file: string) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : "<missing>");
const ruling = (tool: string, answer: "allow" | "never" = "allow", when = EARLIER) => ({ tool, answer, at: when });
const ask = (tool: string, job = "gather", description: string | null = null) => ({ tool, server: tool.split("__")[1], job, at: EARLIER, description });
const writeConnectors = (value: unknown) => writeFile(CONNECTORS(), JSON.stringify(value, null, 2) + "\n");
const writeAsks = (value: unknown) => writeFile(ASKS(), JSON.stringify(value, null, 2) + "\n");
const VALID = { schema: 1, switchedOn: [NOTION, DOCS], rulings: [ruling(SEARCH), ruling(USERS, "never")] };
const OFF = { status: "unreadable", switchedOn: [], rulings: [] };

describe("readConnectors and loadConnectors (SRC-4)", () => {
  it("loadConnectors answers the switches and rulings of a valid file", async () => {
    await writeConnectors(VALID);
    expect(await loadConnectors(zaki, ["notion"], deps())).toEqual({ status: "valid", switchedOn: [NOTION, DOCS], rulings: VALID.rulings });
  });

  it("loadConnectors reads the file afresh on every call", async () => {
    await writeConnectors(VALID);
    const first = await loadConnectors(zaki, [], deps());
    await writeConnectors({ ...VALID, switchedOn: [DOCS] });
    const second = await loadConnectors(zaki, [], deps());
    expect([first.switchedOn, second.switchedOn]).toEqual([[NOTION, DOCS], [DOCS]]);
  });

  it.each([
    ["text that is not JSON", "{ not json"],
    ["an empty file", ""],
    ["a server outside the shape", JSON.stringify({ ...VALID, switchedOn: ["paseo"] })],
    ["a tool outside the full form", JSON.stringify({ ...VALID, rulings: [ruling("mcp__paseo__x")] })],
    ["two servers giving one source id", JSON.stringify({ ...VALID, switchedOn: [NOTION, "claude_ai_notion"] })],
    ["an allow ruling for a changing tool", JSON.stringify({ ...VALID, rulings: [ruling(UPDATE)] })],
    ["another schema version", JSON.stringify({ ...VALID, schema: 2 })],
  ])("loadConnectors switches everything off and leaves the file as it is when it holds %s", async (_why, text) => {
    await writeFile(CONNECTORS(), text);
    const before = sha(CONNECTORS());
    expect([await loadConnectors(zaki, ["notion"], deps()), sha(CONNECTORS())]).toEqual([OFF, before]);
  });

  it("loadConnectors switches everything off for a file over 64 KiB, even valid JSON", async () => {
    const text = JSON.stringify(VALID) + " ".repeat(MAX_CONNECTORS_FILE_BYTES);
    await writeFile(CONNECTORS(), text);
    expect([MAX_CONNECTORS_FILE_BYTES, JSON.parse(text).schema, await loadConnectors(zaki, [], deps())]).toEqual([64 * 1024, 1, OFF]);
  });

  it("loadConnectors reads a valid file of exactly 64 KiB", async () => {
    const text = JSON.stringify(VALID);
    await writeFile(CONNECTORS(), text + " ".repeat(MAX_CONNECTORS_FILE_BYTES - text.length));
    expect((await loadConnectors(zaki, [], deps())).status).toBe("valid");
  });

  posixIt("loadConnectors switches everything off when the file is a link to a valid file", async () => {
    const elsewhere = path.join(root, "elsewhere.json");
    await writeFile(elsewhere, JSON.stringify(VALID));
    await symlink(elsewhere, CONNECTORS());
    expect(await loadConnectors(zaki, ["notion"], deps())).toEqual(OFF);
  });

  it("loadConnectors switches everything off when the file has a second name", async () => {
    await writeConnectors(VALID);
    await link(CONNECTORS(), path.join(root, "second-name.json"));
    expect(await loadConnectors(zaki, ["notion"], deps())).toEqual(OFF);
  });

  posixIt("loadConnectors switches everything off when state/ is a link to a folder outside the Zaki folder", async () => {
    const outside = path.join(root, "outside-state");
    await mkdir(outside);
    await writeFile(path.join(outside, "connectors.json"), JSON.stringify(VALID));
    await rm(at("state"), { recursive: true });
    await symlink(outside, at("state"));
    expect(await loadConnectors(zaki, ["notion"], deps())).toEqual(OFF);
  });

  posixIt("loadConnectors switches everything off when state/ is a link to a folder inside the Zaki folder", async () => {
    await mkdir(at("wiki/state"));
    await writeFile(at("wiki/state/connectors.json"), JSON.stringify(VALID));
    await rm(at("state"), { recursive: true });
    await symlink(at("wiki/state"), at("state"));
    expect(await loadConnectors(zaki, ["notion"], deps())).toEqual(OFF);
  });

  it("loadConnectors switches everything off when the Zaki folder is not a full path", async () => {
    expect(await loadConnectors("Zaki", ["notion"], deps())).toEqual(OFF);
  });

  it("readConnectors answers unreadable when state/ is a plain file, not a folder", async () => {
    await rm(at("state"), { recursive: true });
    await writeFile(at("state"), "not a folder");
    expect(await readConnectors(zaki)).toEqual(OFF);
  });

  /** Windows reports ENOENT, where POSIX reports ENOTDIR, for a name under a plain file (CI run 47681257729). */
  const windowsLstat = deps({
    lstat: async (target) => {
      if (path.basename(target) === "connectors.json") throw Object.assign(new Error("no such file"), { code: "ENOENT" });
      return nodeStoreFs.lstat(target);
    },
  });

  it("readConnectors answers unreadable when state/ is a plain file and the open answers ENOENT, as on Windows", async () => {
    await rm(at("state"), { recursive: true });
    await writeFile(at("state"), "not a folder");
    expect(await readConnectors(zaki, windowsLstat.fs)).toEqual(OFF);
  });

  it("loadConnectors switches everything off and leaves state/ as it is when state/ is a plain file and the open answers ENOENT", async () => {
    await rm(at("state"), { recursive: true });
    await writeFile(at("state"), "not a folder");
    expect([await loadConnectors(zaki, ["notion"], windowsLstat), await readFile(at("state"), "utf8")]).toEqual([OFF, "not a folder"]);
  });

  it("readConnectors still answers no-file when state/ is a folder and the open answers ENOENT (control)", async () => {
    expect(await readConnectors(zaki, windowsLstat.fs)).toEqual({ status: "no-file", switchedOn: [], rulings: [] });
  });

  it("readConnectors answers no-file and writes nothing when there is no connectors file", async () => {
    expect([await readConnectors(zaki), sha(CONNECTORS())]).toEqual([{ status: "no-file", switchedOn: [], rulings: [] }, "<missing>"]);
  });
});

describe("the one-time seed (SRC-5)", () => {
  it("SEED_SERVER and SEED_ALLOWED_TOOLS are Notion and exactly its two gather tools", () => {
    expect([SEED_SERVER, SEED_ALLOWED_TOOLS]).toEqual([NOTION, [SEARCH, FETCH]]);
  });

  it("loadConnectors writes Notion switched on and its two tools allowed when the settings' sources hold notion", async () => {
    const view = await loadConnectors(zaki, ["notion"], deps());
    const seeded = { schema: 1, switchedOn: [NOTION], rulings: [ruling(SEARCH, "allow", AT), ruling(FETCH, "allow", AT)] };
    expect([view, json(CONNECTORS())]).toEqual([{ status: "valid", switchedOn: seeded.switchedOn, rulings: seeded.rulings }, seeded]);
  });

  it("loadConnectors writes no connector switched on and the two tools allowed when the settings' sources do not hold notion", async () => {
    const view = await loadConnectors(zaki, [], deps());
    expect([view.switchedOn, json(CONNECTORS())]).toEqual([[], { schema: 1, switchedOn: [], rulings: [ruling(SEARCH, "allow", AT), ruling(FETCH, "allow", AT)] }]);
  });

  it("loadConnectors writes nothing on a second read, even when the settings' sources changed", async () => {
    await loadConnectors(zaki, ["notion"], deps());
    const before = [sha(CONNECTORS()), (await stat(CONNECTORS())).mtimeMs];
    const later = { ...deps(), now: () => new Date("2026-12-07T00:00:00.000Z") };
    await loadConnectors(zaki, [], later);
    expect([sha(CONNECTORS()), (await stat(CONNECTORS())).mtimeMs]).toEqual(before);
  });

  it("loadConnectors never seeds over an existing file that has no Notion", async () => {
    await writeConnectors({ schema: 1, switchedOn: [], rulings: [] });
    const before = sha(CONNECTORS());
    expect([await loadConnectors(zaki, ["notion"], deps()), sha(CONNECTORS())]).toEqual([{ status: "valid", switchedOn: [], rulings: [] }, before]);
  });

  it("loadConnectors switches everything off and leaves no file when the seed cannot be written", async () => {
    const failing = deps({
      writeFile: async () => {
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      },
    });
    expect([await loadConnectors(zaki, ["notion"], failing), sha(CONNECTORS())]).toEqual([OFF, "<missing>"]);
  });

  it("loadConnectors switches everything off and makes no folder when the Zaki folder does not exist", async () => {
    const missing = path.join(root, "NoZaki");
    expect([await loadConnectors(missing, ["notion"], deps()), fs.existsSync(missing)]).toEqual([OFF, false]);
  });

  it("a rule call racing the seed keeps both the seeded rulings and the new one", async () => {
    await writeAsks({ schema: 1, asks: [ask(USERS)] });
    const [, ruled] = await Promise.all([loadConnectors(zaki, ["notion"], deps()), setRuling(zaki, ["notion"], USERS, "allow", deps())]);
    expect([ruled.ok, json(CONNECTORS()).rulings.map((r: { tool: string }) => r.tool).sort()]).toEqual([true, [FETCH, SEARCH, USERS].sort()]);
  });
});

describe("BT-5d/T-0177: a folder Set up has not set up is seeded with nothing switched on (SRC-5 note)", () => {
  const RECORD = () => at("state/templates.json");
  const NOTHING_ON = { schema: 1, switchedOn: [], rulings: [ruling(SEARCH, "allow", AT), ruling(FETCH, "allow", AT)] };

  it("SETUP_RECORD_FILE names, in state/, the record Set up writes", () => {
    expect(`state/${SETUP_RECORD_FILE}`).toBe(MANIFEST_PATH);
  });

  it("loadConnectors writes nothing switched on and Notion's two read tools allowed when the folder has no setup record", async () => {
    await rm(RECORD());
    const view = await loadConnectors(zaki, ["notion"], deps());
    expect([view, json(CONNECTORS())]).toEqual([{ status: "valid", switchedOn: [], rulings: NOTHING_ON.rulings }, NOTHING_ON]);
  });

  it("loadConnectors writes nothing switched on when the folder has no state folder at all", async () => {
    await rm(at("state"), { recursive: true });
    const view = await loadConnectors(zaki, ["notion"], deps());
    expect([view.switchedOn, json(CONNECTORS())]).toEqual([[], NOTHING_ON]);
  });

  it("loadConnectors switches everything off and writes nothing when the setup record is a folder", async () => {
    await rm(RECORD());
    await mkdir(RECORD());
    expect([await loadConnectors(zaki, ["notion"], deps()), sha(CONNECTORS())]).toEqual([OFF, "<missing>"]);
  });

  posixIt("loadConnectors switches everything off and writes nothing when the setup record is a link (POSIX only)", async () => {
    const elsewhere = path.join(root, "templates.json");
    await writeFile(elsewhere, '{ "schema": 1, "files": {} }\n');
    await rm(RECORD());
    await symlink(elsewhere, RECORD());
    expect([await loadConnectors(zaki, ["notion"], deps()), sha(CONNECTORS())]).toEqual([OFF, "<missing>"]);
  });

  it("loadConnectors switches everything off and writes nothing when the setup record cannot be looked at", async () => {
    const denied = deps({
      lstat: async (p) => {
        if (path.basename(String(p)) === "templates.json") throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        return nodeStoreFs.lstat(p);
      },
    });
    expect([await loadConnectors(zaki, ["notion"], denied), sha(CONNECTORS())]).toEqual([OFF, "<missing>"]);
  });
});

describe("readAsks and recordAsk (SRC-8)", () => {
  it("recordAsk records an ask from the calendar pull and one from a meeting prep, and refuses a job it does not know (BT-6c/T-0294)", async () => {
    const unknownJob = "compile" as "calendar";
    const answers = [await recordAsk(zaki, { tool: SEARCH, job: "calendar" }, deps()), await recordAsk(zaki, { tool: FETCH, job: "prep" }, deps()), await recordAsk(zaki, { tool: USERS, job: unknownJob }, deps())];
    expect([answers, json(ASKS()).asks.map((one: { tool: string; job: string }) => [one.tool, one.job])]).toEqual([
      [{ ok: true, recorded: true }, { ok: true, recorded: true }, { ok: false, reason: "unwritable" }],
      [
        [SEARCH, "calendar"],
        [FETCH, "prep"],
      ],
    ]);
  });

  it("readAsks answers no asks when there is no asks file", async () => {
    expect(await readAsks(zaki)).toEqual({ status: "valid", asks: [] });
  });

  it("recordAsk records the tool, its connector, the job, the time and a cleaned description", async () => {
    const result = await recordAsk(zaki, { tool: TEAMS, job: "onboarding", description: "Lists\u0007 teams\n" + "x".repeat(400) }, deps());
    expect([result, json(ASKS())]).toEqual([
      { ok: true, recorded: true },
      { schema: 1, asks: [{ tool: TEAMS, server: NOTION, job: "onboarding", at: AT, description: ("Lists teams" + "x".repeat(400)).slice(0, 300) }] },
    ]);
  });

  it("recordAsk leaves the connectors file's bytes unchanged", async () => {
    await writeConnectors(VALID);
    const before = sha(CONNECTORS());
    await recordAsk(zaki, { tool: TEAMS, job: "gather" }, deps());
    await recordAsk(zaki, { tool: DOCS_READ, job: "gather" }, deps());
    expect([sha(CONNECTORS()), json(ASKS()).asks.map((a: { tool: string }) => a.tool)]).toEqual([before, [TEAMS, DOCS_READ]]);
  });

  it("recordAsk adds nothing for a tool the same job already asked, as the first job or a later one", async () => {
    await writeAsks({ schema: 1, asks: [{ ...ask(TEAMS), alsoJobs: ["calendar", "prep"] }] });
    const before = sha(ASKS());
    const again = [];
    for (const job of ["gather", "calendar", "prep"] as const) again.push(await recordAsk(zaki, { tool: TEAMS, job, description: "again" }, deps()));
    expect([again, sha(ASKS())]).toEqual([again.map(() => ({ ok: true, recorded: false })), before]);
  });

  it("recordAsk adds each later job to the one question and keeps its first job, time, description and place (T-0307)", async () => {
    await writeAsks({ schema: 1, asks: [ask(TEAMS, "prep", "Lists teams"), ask(DOCS_READ)] });
    const added = [];
    for (const job of ["gather", "calendar"] as const) added.push(await recordAsk(zaki, { tool: TEAMS, job, description: "other words" }, deps()));
    expect([added, json(ASKS())]).toEqual([
      [{ ok: true, recorded: true }, { ok: true, recorded: true }],
      { schema: 1, asks: [{ ...ask(TEAMS, "prep", "Lists teams"), alsoJobs: ["gather", "calendar"] }, ask(DOCS_READ)] },
    ]);
  });

  it("two jobs that ask for one tool at the same moment are both kept (T-0307)", async () => {
    await Promise.all([recordAsk(zaki, { tool: TEAMS, job: "calendar" }, deps()), recordAsk(zaki, { tool: TEAMS, job: "gather" }, deps())]);
    expect(json(ASKS()).asks).toEqual([{ ...ask(TEAMS, "calendar"), at: AT, alsoJobs: ["gather"] }]);
  });

  it("a later job that cannot be saved leaves the file as it was, and is added when the job asks again (T-0307)", async () => {
    await writeAsks({ schema: 1, asks: [ask(TEAMS, "calendar")] });
    const before = sha(ASKS());
    const faulting = deps({
      rename: async () => {
        throw Object.assign(new Error("fault"), { code: "EIO" });
      },
    });
    const failed = [await recordAsk(zaki, { tool: TEAMS, job: "gather" }, faulting), sha(ASKS())];
    const retried = await recordAsk(zaki, { tool: TEAMS, job: "gather" }, deps());
    expect([failed, retried, json(ASKS()).asks[0].alsoJobs]).toEqual([[{ ok: false, reason: "unwritable" }, before], { ok: true, recorded: true }, ["gather"]]);
  });

  it("a later job that would take the asks file past 64 KiB is refused as full and the file stays (T-0307)", async () => {
    const asks = Array.from({ length: 200 }, (_, i) => ask(`mcp__claude_ai_Notion__read-${String(i).padStart(3, "0")}`, "calendar", "d".repeat(300)));
    const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value, null, 2) + "\n", "utf8");
    // Trimmed, then topped up, until the file is exactly at the cap.
    while (size({ schema: 1, asks }) > MAX_ASKS_FILE_BYTES) asks.pop();
    for (let i = 0; size({ schema: 1, asks }) < MAX_ASKS_FILE_BYTES; i++) {
      const room = MAX_ASKS_FILE_BYTES - size({ schema: 1, asks });
      asks[i] = { ...asks[i], tool: asks[i].tool + "x".repeat(Math.min(room, 40)) };
    }
    await writeAsks({ schema: 1, asks });
    const before = [size({ schema: 1, asks }), (await readAsks(zaki)).status, sha(ASKS())];
    expect([before, await recordAsk(zaki, { tool: asks[0].tool, job: "gather" }, deps()), sha(ASKS())]).toEqual([
      [MAX_ASKS_FILE_BYTES, "valid", before[2]],
      { ok: false, reason: "full" },
      before[2],
    ]);
  });

  it.each([
    ["a changing tool", UPDATE, "changing-tool"],
    ["a name outside the full form", "mcp__paseo__create_agent", "bad-name"],
    ["an ambiguous name", "mcp__claude_ai_A__b__c", "bad-name"],
  ])("recordAsk refuses %s and writes nothing", async (_why, tool, reason) => {
    expect([await recordAsk(zaki, { tool, job: "gather" }, deps()), sha(ASKS())]).toEqual([{ ok: false, reason }, "<missing>"]);
  });

  it("recordAsk refuses and never rewrites an asks file it cannot read", async () => {
    await writeFile(ASKS(), "{ asks live here");
    expect([await recordAsk(zaki, { tool: TEAMS, job: "gather" }, deps()), await readFile(ASKS(), "utf8")]).toEqual([
      { ok: false, reason: "asks-unreadable" },
      "{ asks live here",
    ]);
  });

  it("recordAsk refuses a write that would take the asks file past 64 KiB", async () => {
    const many = Array.from({ length: 200 }, (_, i) => ask(`mcp__claude_ai_Notion__read-${String(i).padStart(3, "0")}`, "gather", "d".repeat(300)));
    await writeAsks({ schema: 1, asks: many.slice(0, 120) });
    let result = await recordAsk(zaki, { tool: TEAMS, job: "gather", description: "d".repeat(300) }, deps());
    for (let i = 120; result.ok && i < many.length; i++) result = await recordAsk(zaki, { tool: many[i].tool, job: "gather", description: "d".repeat(300) }, deps());
    const size = (await stat(ASKS())).size;
    expect([MAX_ASKS_FILE_BYTES, result, size <= MAX_ASKS_FILE_BYTES, (await readAsks(zaki)).status]).toEqual([64 * 1024, { ok: false, reason: "full" }, true, "valid"]);
  });

  it.each([
    ["text that is not JSON", "{"],
    ["an ask for a changing tool", JSON.stringify({ schema: 1, asks: [ask(UPDATE)] })],
    ["a tool asked twice", JSON.stringify({ schema: 1, asks: [ask(TEAMS), ask(TEAMS, "onboarding")] })],
  ])("readAsks answers unreadable and no asks for %s", async (_why, text) => {
    await writeFile(ASKS(), text);
    expect(await readAsks(zaki)).toEqual({ status: "unreadable", asks: [] });
  });

  it("readAsks answers unreadable when the asks file has a second name", async () => {
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    await link(ASKS(), path.join(root, "asks-second.json"));
    expect(await readAsks(zaki)).toEqual({ status: "unreadable", asks: [] });
  });
});

describe("setSwitch (SRC-3's switch, SRC-2's checks)", () => {
  it("setSwitch switches a connector on and keeps the rulings", async () => {
    await writeConnectors({ ...VALID, switchedOn: [NOTION] });
    expect([await setSwitch(zaki, [], DOCS, true, deps()), json(CONNECTORS())]).toEqual([
      { ok: true, switchedOn: [NOTION, DOCS] },
      { ...VALID, switchedOn: [NOTION, DOCS] },
    ]);
  });

  it("setSwitch switches a connector off and keeps its rulings", async () => {
    await writeConnectors(VALID);
    expect([await setSwitch(zaki, [], NOTION, false, deps()), json(CONNECTORS())]).toEqual([{ ok: true, switchedOn: [DOCS] }, { ...VALID, switchedOn: [DOCS] }]);
  });

  it("setSwitch writes nothing when the connector is already as asked", async () => {
    await writeConnectors({ ...VALID, switchedOn: [NOTION] });
    const before = sha(CONNECTORS());
    const results = [await setSwitch(zaki, [], NOTION, true, deps()), await setSwitch(zaki, [], DOCS, false, deps())];
    expect([results, sha(CONNECTORS())]).toEqual([[{ ok: true, switchedOn: [NOTION] }, { ok: true, switchedOn: [NOTION] }], before]);
  });

  it.each([
    ["the page snapshots' folder", "claude_ai_Pages", "bad-source-id"],
    ["a device name", "claude_ai_Aux", "bad-source-id"],
    ["a source id over 40 characters", "claude_ai_" + "a".repeat(41), "bad-source-id"],
    ["a name giving the same source id as a switched-on connector", "claude_ai_notion", "source-id-collision"],
  ])("setSwitch refuses to switch on %s and writes nothing", async (_why, server, reason) => {
    await writeConnectors({ ...VALID, switchedOn: [NOTION] });
    const before = sha(CONNECTORS());
    expect([await setSwitch(zaki, [], server, true, deps()), sha(CONNECTORS())]).toEqual([{ ok: false, reason }, before]);
  });

  it("setSwitch refuses and never rewrites a connectors file it cannot read", async () => {
    await writeFile(CONNECTORS(), "{ switches live here");
    expect([await setSwitch(zaki, [], DOCS, true, deps()), await readFile(CONNECTORS(), "utf8")]).toEqual([
      { ok: false, reason: "connectors-unreadable" },
      "{ switches live here",
    ]);
  });

  it("setSwitch seeds a missing file first, then switches", async () => {
    expect([await setSwitch(zaki, ["notion"], DOCS, true, deps()), json(CONNECTORS()).rulings.length]).toEqual([{ ok: true, switchedOn: [NOTION, DOCS] }, 2]);
  });

  it("setSwitch answers unwritable when the write fails, and the file is unchanged", async () => {
    await writeConnectors({ ...VALID, switchedOn: [NOTION] });
    const before = sha(CONNECTORS());
    const failing = deps({
      rename: async () => {
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      },
    });
    expect([await setSwitch(zaki, [], DOCS, true, failing), sha(CONNECTORS())]).toEqual([{ ok: false, reason: "unwritable" }, before]);
  });
});

describe("setRuling (SRC-6, SRC-9, SRC-11)", () => {
  it("setRuling writes the ruling with the time he ruled, then removes the ask", async () => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(TEAMS), ask(DOCS_READ)] });
    const result = await setRuling(zaki, [], TEAMS, "allow", deps());
    expect([result, json(CONNECTORS()).rulings, json(ASKS()).asks]).toEqual([
      { ok: true, ruling: ruling(TEAMS, "allow", AT), askRemoved: true },
      [...VALID.rulings, ruling(TEAMS, "allow", AT)],
      [ask(DOCS_READ)],
    ]);
  });

  it("setRuling turns allow into never and never into allow for a tool already ruled, with no ask", async () => {
    await writeConnectors(VALID);
    const first = await setRuling(zaki, [], SEARCH, "never", deps());
    const second = await setRuling(zaki, [], USERS, "allow", deps());
    expect([first.ok, second.ok, json(CONNECTORS()).rulings]).toEqual([true, true, [ruling(SEARCH, "never", AT), ruling(USERS, "allow", AT)]]);
  });

  it.each([
    ["allow", "allow"],
    ["never", "never"],
  ])("setRuling refuses a changing tool with the answer %s, even with an ask and the connector on", async (_name, answer) => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    const before = [sha(CONNECTORS()), sha(ASKS())];
    const camel = "mcp__claude_ai_Notion__notionDeletePages";
    const results = [await setRuling(zaki, [], UPDATE, answer as "allow", deps()), await setRuling(zaki, [], camel, answer as "allow", deps())];
    expect([results, [sha(CONNECTORS()), sha(ASKS())]]).toEqual([
      [
        { ok: false, reason: "changing-tool" },
        { ok: false, reason: "changing-tool" },
      ],
      before,
    ]);
  });

  it("setRuling refuses a tool of a connector that is not switched on, even with an open ask", async () => {
    await writeConnectors({ ...VALID, switchedOn: [NOTION] });
    await writeAsks({ schema: 1, asks: [ask(DOCS_READ)] });
    const before = sha(CONNECTORS());
    expect([await setRuling(zaki, [], DOCS_READ, "allow", deps()), sha(CONNECTORS())]).toEqual([{ ok: false, reason: "not-switched-on" }, before]);
  });

  it("setRuling refuses a tool with no open ask and no ruling, while another tool's ask is open", async () => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(DOCS_READ)] });
    const before = sha(CONNECTORS());
    expect([await setRuling(zaki, [], TEAMS, "allow", deps()), sha(CONNECTORS())]).toEqual([{ ok: false, reason: "not-asked" }, before]);
  });

  it.each([
    ["a name outside the full form", "mcp__paseo__create_agent"],
    ["an ambiguous name", "mcp__claude_ai_A__b__c"],
  ])("setRuling refuses %s", async (_why, tool) => {
    await writeConnectors(VALID);
    expect(await setRuling(zaki, [], tool, "allow", deps())).toEqual({ ok: false, reason: "bad-name" });
  });

  it("setRuling refuses and never rewrites a connectors file it cannot read", async () => {
    await writeFile(CONNECTORS(), "{ rulings live here");
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    expect([await setRuling(zaki, [], TEAMS, "allow", deps()), await readFile(CONNECTORS(), "utf8")]).toEqual([
      { ok: false, reason: "connectors-unreadable" },
      "{ rulings live here",
    ]);
  });

  it("setRuling refuses when the asks file cannot be read, even for a tool already ruled", async () => {
    await writeConnectors(VALID);
    await writeFile(ASKS(), "{ asks");
    const before = sha(CONNECTORS());
    expect([await setRuling(zaki, [], SEARCH, "never", deps()), sha(CONNECTORS())]).toEqual([{ ok: false, reason: "asks-unreadable" }, before]);
  });

  it("two rule calls at once keep both rulings and remove both asks", async () => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(TEAMS), ask(DOCS_READ)] });
    const results = await Promise.all([setRuling(zaki, [], TEAMS, "allow", deps()), setRuling(zaki, [], DOCS_READ, "never", deps())]);
    expect([results.map((r) => r.ok), json(CONNECTORS()).rulings.map((r: { tool: string }) => r.tool), json(ASKS()).asks]).toEqual([
      [true, true],
      [SEARCH, USERS, TEAMS, DOCS_READ],
      [],
    ]);
  });

  it("a fault after the ruling write leaves the ruling written and the ask in place, and the ask is no longer open", async () => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    const faulting = deps({
      rename: async (from, to) => {
        if (path.basename(to) === "connector-asks.json") throw Object.assign(new Error("fault"), { code: "EIO" });
        return nodeStoreFs.rename(from, to);
      },
    });
    const result = await setRuling(zaki, [], TEAMS, "allow", faulting);
    expect([result, json(CONNECTORS()).rulings.at(-1), json(ASKS()).asks]).toEqual([
      { ok: true, ruling: ruling(TEAMS, "allow", AT), askRemoved: false },
      ruling(TEAMS, "allow", AT),
      [ask(TEAMS)],
    ]);
  });

  it("a fault on the ruling write leaves both files unchanged", async () => {
    await writeConnectors(VALID);
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    const before = [sha(CONNECTORS()), sha(ASKS())];
    const faulting = deps({
      rename: async (from, to) => {
        if (path.basename(to) === "connectors.json") throw Object.assign(new Error("fault"), { code: "EIO" });
        return nodeStoreFs.rename(from, to);
      },
    });
    expect([await setRuling(zaki, [], TEAMS, "allow", faulting), [sha(CONNECTORS()), sha(ASKS())]]).toEqual([{ ok: false, reason: "unwritable" }, before]);
  });

  it("setRuling refuses a write that would take the connectors file past 64 KiB", async () => {
    const many: ReturnType<typeof ruling>[] = [];
    const sizeOf = () => JSON.stringify({ schema: 1, switchedOn: [NOTION], rulings: many }, null, 2).length + 1;
    while (sizeOf() < MAX_CONNECTORS_FILE_BYTES - 150) many.push(ruling(`mcp__claude_ai_Notion__read-${String(many.length).padStart(4, "0")}`, "never"));
    await writeConnectors({ schema: 1, switchedOn: [NOTION], rulings: many });
    await writeAsks({ schema: 1, asks: [ask(TEAMS)] });
    const size = (await stat(CONNECTORS())).size;
    const before = sha(CONNECTORS());
    const result = await setRuling(zaki, [], TEAMS, "allow", deps());
    expect([size < MAX_CONNECTORS_FILE_BYTES, result, sha(CONNECTORS())]).toEqual([true, { ok: false, reason: "full" }, before]);
  });
});
