// BT-2/T-0059: the agent.open.before hook that gives every interactive Paseo session the brain
// (IDX-4, IDX-5, IDX-7 and its T-0059 note). Each arm runs in its own temporary folder, driven
// through the fake's copy of Paseo's hook loop, so every result also passes Paseo's strict check.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { resolveZakiFolder } from "../folder";
import { registerZakiSettings } from "../settings";
import { createFakeServer, fakeHookContext, fakeOpenRequest, runOpenHooks, type FakeServer } from "../testing/fake-paseo";
import { createBrainHook, INDEX_READ_CAP_BYTES, type BrainHookDeps } from "./hook";
import { brainText, MORE_POINTER_LINE, UNAVAILABLE_LINE } from "./text";
import { readStyle as storeReadStyle, replaceStyleSections, writePeopleFile } from "../style/store";

const INDEX = "- [Ada Lovelace](wiki/person/ada-lovelace.md) synthetic person, met 2026-11-30\n";
const POSIX = process.platform !== "win32";

let tmp: string;
let zaki: string;
let server: FakeServer;
let logs: string[];

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-brain-")));
  zaki = path.join(tmp, "Zaki");
  fs.mkdirSync(path.join(zaki, "state"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "home"));
  fs.mkdirSync(path.join(tmp, "plugin"));
  fs.writeFileSync(path.join(zaki, "state", "templates.json"), "{}\n");
  fs.writeFileSync(path.join(zaki, "index.md"), INDEX);
  server = createFakeServer();
  logs = [];
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function deps(overrides: Partial<BrainHookDeps> = {}): BrainHookDeps {
  const settings = server.registeredSettings.length === 0 ? registerZakiSettings(server) : undefined;
  return {
    settings: settings ?? (overrides.settings as BrainHookDeps["settings"]),
    home: path.join(tmp, "home"),
    resolveFolder: (setting) => resolveZakiFolder(setting, { home: path.join(tmp, "home"), pluginRoot: path.join(tmp, "plugin") }),
    log: (line) => void logs.push(line),
    ...overrides,
  };
}

/** Registers the hook with the given dependencies, the folder setting pointing at `folder`. */
function install(overrides: Partial<BrainHookDeps> = {}, folder: string = zaki) {
  const d = deps(overrides);
  server.setSettingsValues("zaki", { folder });
  const hook = createBrainHook(d);
  server.addHook("agent.open.before", hook);
  return hook;
}

async function open(overrides: Partial<PluginSessionOpenRequest> = {}): Promise<PluginSessionOpenRequest> {
  return runOpenHooks(server, fakeOpenRequest(overrides));
}

function expected(index: string = INDEX): string {
  const text = brainText({ folder: zaki, index });
  if (!text.ok) throw new Error(text.reason);
  return text.text;
}

describe("the brain hook gives every interactive open the brain (IDX-5)", () => {
  it("a session opened in the Zaki folder gets the brain text holding the index", async () => {
    install();
    const result = await open({ cwd: zaki });
    expect([result.appendSystemPrompt, result.appendSystemPrompt?.[0].includes(INDEX.trim())]).toEqual([[expected()], true]);
  });

  it("a session opened in any other folder gets the same brain text", async () => {
    install();
    expect((await open({ cwd: path.join(tmp, "elsewhere") })).appendSystemPrompt).toEqual([expected()]);
  });

  it("a resumed session gets the index as it is now, not as it was when the session was created", async () => {
    install();
    await open({ reason: "create" });
    fs.writeFileSync(path.join(zaki, "index.md"), "- [Grace Hopper](wiki/person/grace-hopper.md) updated synthetic line\n");
    const text = (await open({ reason: "resume" })).appendSystemPrompt?.join("\n") ?? "";
    expect([text.includes("Grace Hopper"), text.includes("Ada Lovelace")]).toEqual([true, false]);
  });

  it.each([["refresh" as const], ["import" as const]])("an interactive open for the reason %s gets the brain text", async (reason) => {
    install();
    expect((await open({ reason })).appendSystemPrompt).toEqual([expected()]);
  });

  it("text an earlier plugin appended stays in front of the brain text", async () => {
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, appendSystemPrompt: ["earlier plugin"] }));
    install();
    expect((await open()).appendSystemPrompt).toEqual(["earlier plugin", expected()]);
  });
});

describe("the brain hook adds nothing where IDX-5 says so", () => {
  // Called directly: Paseo itself drops appended text from a history open, so only the hook's own
  // answer shows whether it skipped. The settings handle counts reads, so a skip is also shown to
  // happen before anything is read.
  function counted(): { hook: ReturnType<typeof createBrainHook>; reads: () => number } {
    let reads = 0;
    const settings = registerZakiSettings(server);
    server.setSettingsValues("zaki", { folder: zaki });
    const hook = createBrainHook({
      ...deps({ settings }),
      settings: { read: () => ((reads += 1), settings.read()) },
    });
    return { hook, reads: () => reads };
  }

  it.each<[string, Partial<PluginSessionOpenRequest>]>([
    ["a history open", { purpose: "history" }],
    ["a background session", { background: true }],
    ["a gather session as the plugin creates it", { background: true, metadata: { "zaki-paseo": { plugin: "zaki-paseo", job: "gather", source: "notion", runId: "r1" } } }],
    ["a foreground session carrying the plugin's own metadata (compile)", { metadata: { "zaki-paseo": { plugin: "zaki-paseo", job: "compile" } } }],
  ])("the hook returns nothing and reads nothing for %s", async (_label, overrides) => {
    const { hook, reads } = counted();
    expect([await hook({ request: fakeOpenRequest(overrides) }, fakeHookContext()), reads()]).toEqual([undefined, 0]);
  });

  it("the control: an ordinary interactive open reads the settings once", async () => {
    const { hook, reads } = counted();
    const result = await hook({ request: fakeOpenRequest() }, fakeHookContext());
    expect([result === undefined, reads()]).toEqual([false, 1]);
  });

  it("the hook adds nothing while setup has not written its manifest", async () => {
    fs.rmSync(path.join(zaki, "state", "templates.json"));
    install();
    expect([(await open()).appendSystemPrompt, logs]).toEqual([undefined, []]);
  });

  it("the hook adds nothing while the Zaki folder does not exist", async () => {
    install({}, path.join(tmp, "not-yet"));
    expect([(await open()).appendSystemPrompt, logs]).toEqual([undefined, []]);
  });
});

describe("the brain hook adds one unavailable line and logs why, and never throws (IDX-7)", () => {
  async function unavailable(): Promise<[string[] | undefined, number]> {
    const result = await open();
    return [result.appendSystemPrompt, logs.length];
  }

  it("a missing index.md gives the unavailable line", async () => {
    fs.rmSync(path.join(zaki, "index.md"));
    install();
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/index\.md is missing/)]);
  });

  it.skipIf(!POSIX)("an index.md that is a link to a file outside the folder gives the unavailable line (POSIX-only)", async () => {
    fs.writeFileSync(path.join(tmp, "outside.md"), "- OUTSIDE-SENTINEL\n");
    fs.rmSync(path.join(zaki, "index.md"));
    fs.symlinkSync(path.join(tmp, "outside.md"), path.join(zaki, "index.md"));
    install();
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/index\.md is a link/)]);
  });

  it.skipIf(!POSIX)("an index.md that is a link to a file inside the folder gives the unavailable line (POSIX-only)", async () => {
    fs.renameSync(path.join(zaki, "index.md"), path.join(zaki, "real-index.md"));
    fs.symlinkSync(path.join(zaki, "real-index.md"), path.join(zaki, "index.md"));
    install();
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/index\.md is a link/)]);
  });

  it("an index.md with a second hard link gives the unavailable line", async () => {
    fs.linkSync(path.join(zaki, "index.md"), path.join(tmp, "second-name.md"));
    install();
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/index\.md has another hard link/)]);
  });

  it("an index.md that is a folder gives the unavailable line", async () => {
    fs.rmSync(path.join(zaki, "index.md"));
    fs.mkdirSync(path.join(zaki, "index.md"));
    install();
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/index\.md is not a plain file/)]);
  });

  it("an index.md whose real path is not directly in the folder gives the unavailable line", async () => {
    install({ fs: { realpath: async (p) => (p.endsWith("index.md") ? path.join(tmp, "elsewhere", "index.md") : fs.realpathSync.native(p)) } });
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/index\.md leads outside the Zaki folder/)]);
  });

  it("an index.md replaced between its check and its opening gives the unavailable line", async () => {
    fs.writeFileSync(path.join(tmp, "other.md"), "- OTHER-SENTINEL\n");
    install({ fs: { open: (_p, flags) => fsp.open(path.join(tmp, "other.md"), flags) } });
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/index\.md changed while it was read/)]);
  });

  it("a read error gives the unavailable line naming the error code", async () => {
    const eio = Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    install({ fs: { open: async () => Promise.reject(eio) } });
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/index\.md could not be read \(EIO\)/)]);
  });

  it("settings Paseo reports invalid give the unavailable line", async () => {
    install();
    server.setSettingsInvalid("zaki", "folder: bad");
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/The Zaki settings are invalid/)]);
  });

  it("a folder setting the folder check refuses gives the unavailable line", async () => {
    install({}, path.join(tmp, "home"));
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/home folder/)]);
  });

  it("a setup manifest that is a folder gives the unavailable line", async () => {
    fs.rmSync(path.join(zaki, "state", "templates.json"));
    fs.mkdirSync(path.join(zaki, "state", "templates.json"));
    install();
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/setup manifest is not a plain file/)]);
  });

  it("a settings read that never settles gives the unavailable line once the budget has passed", async () => {
    const started = Date.now();
    install({ budgetMs: 50, settings: { read: () => new Promise(() => {}) } });
    const result = await unavailable();
    expect([result, logs[0], Date.now() - started < 900]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/took longer than 50 ms/), true]);
  });

  it("a dependency that throws at once gives the unavailable line", async () => {
    install({
      resolveFolder: () => {
        throw new Error("resolver exploded");
      },
    });
    expect([await unavailable(), logs[0]]).toEqual([[[UNAVAILABLE_LINE], 1], expect.stringMatching(/resolver exploded/)]);
  });

  it("a log that throws still leaves the unavailable line and no throw", async () => {
    fs.rmSync(path.join(zaki, "index.md"));
    install({
      log: () => {
        throw new Error("log exploded");
      },
    });
    expect((await open()).appendSystemPrompt).toEqual([UNAVAILABLE_LINE]);
  });

  it.skipIf(!POSIX)("a folder path holding a line break gives the unavailable line and the log holds no index text (POSIX-only)", async () => {
    const odd = path.join(tmp, "Za\nki");
    fs.mkdirSync(path.join(odd, "state"), { recursive: true });
    fs.writeFileSync(path.join(odd, "state", "templates.json"), "{}\n");
    fs.writeFileSync(path.join(odd, "index.md"), "- INDEX-TEXT-SENTINEL\n");
    install({}, odd);
    const result = await unavailable();
    expect([result, logs.join("\n").includes("INDEX-TEXT-SENTINEL"), logs[0]]).toEqual([
      [[UNAVAILABLE_LINE], 1],
      false,
      expect.stringMatching(/line break or control character/),
    ]);
  });
});

describe("the brain hook reads at most 64 KiB of the index (IDX-7, IDX-4)", () => {
  // After cleaning, only "- a" is left, well under the cap, so only the reader's own cut flag can add the pointer line.
  it("an index longer than 64 KiB whose kept text fits the cap still ends with the pointer line", async () => {
    fs.writeFileSync(path.join(zaki, "index.md"), "- a\n" + "\u0000".repeat(70 * 1024));
    install();
    const text = (await open()).appendSystemPrompt?.[0] ?? "";
    expect([text.includes("\n```\n- a\n```\n"), text.endsWith(MORE_POINTER_LINE)]).toEqual([true, true]);
  });

  it("a 1 MiB index is read through at most 65,536 bytes and cut with the pointer line", async () => {
    const line = "- [Page](wiki/topic/page.md) synthetic line of padding text\n";
    fs.writeFileSync(path.join(zaki, "index.md"), line.repeat(Math.ceil((1024 * 1024) / line.length)));
    let requested = 0;
    install({
      fs: {
        open: async (p, flags) => {
          const handle = await fsp.open(p, flags);
          const read = handle.read.bind(handle) as (...args: unknown[]) => Promise<{ bytesRead: number }>;
          (handle as unknown as { read: unknown }).read = (buffer: Buffer, offset: number, length: number, position: number) => {
            requested += length;
            return read(buffer, offset, length, position);
          };
          return handle;
        },
      },
    });
    const text = (await open()).appendSystemPrompt?.[0] ?? "";
    expect([requested > 0, requested <= INDEX_READ_CAP_BYTES, text.endsWith(MORE_POINTER_LINE)]).toEqual([true, true, true]);
  });
});

// Red-team round 1, B1: the production folder check (setup's resolveZakiFolder) is synchronous, so
// the budget's timer cannot cut it short. The hook first looks the folder up asynchronously, and a
// read that overran its budget is shared and never repeated, so a hung disk or share holds no open
// past the budget and piles up no lookups.
describe("the brain hook's budget covers a Zaki folder on storage that does not answer (IDX-7, red-team B1)", () => {
  const hang = () => new Promise<never>(() => {});
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  function folderLookups(): { calls: string[]; realpath: (p: string) => Promise<string> } {
    const calls: string[] = [];
    return { calls, realpath: (p) => ((calls.push(p), fsp.realpath(p))) };
  }

  it("a folder lookup that never settles gives the unavailable line within the budget and never runs the synchronous folder check", async () => {
    let resolverCalls = 0;
    install({
      budgetMs: 50,
      fs: { realpath: (p) => (p === zaki ? hang() : fsp.realpath(p)) },
      resolveFolder: (setting) => ((resolverCalls += 1), resolveZakiFolder(setting, { home: path.join(tmp, "home"), pluginRoot: path.join(tmp, "plugin") })),
    });
    const started = Date.now();
    const result = await open();
    const elapsed = Date.now() - started;
    await wait(100);
    expect([result.appendSystemPrompt, elapsed < 900, resolverCalls, logs[0]]).toEqual([[UNAVAILABLE_LINE], true, 0, expect.stringMatching(/took longer than 50 ms/)]);
  });

  it("a folder lookup that settles after the budget never goes on to the synchronous folder check", async () => {
    let resolverCalls = 0;
    install({
      budgetMs: 50,
      fs: { realpath: async (p) => (p === zaki ? (await wait(150), fsp.realpath(p)) : fsp.realpath(p)) },
      resolveFolder: (setting) => ((resolverCalls += 1), resolveZakiFolder(setting, { home: path.join(tmp, "home"), pluginRoot: path.join(tmp, "plugin") })),
    });
    const result = await open();
    await wait(300);
    expect([result.appendSystemPrompt, resolverCalls]).toEqual([[UNAVAILABLE_LINE], 0]);
  });

  it("a folder lookup that fails gives the unavailable line naming the code and skips the synchronous folder check", async () => {
    let resolverCalls = 0;
    const eio = Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    install({
      fs: { realpath: (p) => (p === zaki ? Promise.reject(eio) : fsp.realpath(p)) },
      resolveFolder: (setting) => ((resolverCalls += 1), resolveZakiFolder(setting, { home: path.join(tmp, "home"), pluginRoot: path.join(tmp, "plugin") })),
    });
    expect([(await open()).appendSystemPrompt, resolverCalls, logs[0]]).toEqual([[UNAVAILABLE_LINE], 0, expect.stringMatching(/the Zaki folder could not be reached \(EIO\)/)]);
  });

  it("an open while an earlier read is still past its budget gets the unavailable line at once and starts no new lookup", async () => {
    const lookups: string[] = [];
    install({ budgetMs: 200, fs: { realpath: (p) => ((lookups.push(p), p === zaki ? hang() : fsp.realpath(p))) } });
    await open({ agentId: "first" });
    const started = Date.now();
    const second = await open({ agentId: "second" });
    expect([second.appendSystemPrompt, Date.now() - started < 150, lookups, logs[1]]).toEqual([
      [UNAVAILABLE_LINE],
      true,
      [zaki],
      expect.stringMatching(/an earlier read of the brain has not finished/),
    ]);
  });

  it("an open after a stalled read has settled reads the brain afresh", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    install({
      budgetMs: 50,
      fs: {
        realpath: async (p) => {
          if (p === zaki && first) {
            first = false;
            await gate;
          }
          return fsp.realpath(p);
        },
      },
    });
    const stalled = await open({ agentId: "stalled" });
    release();
    await wait(20);
    const fresh = await open({ agentId: "fresh" });
    expect([stalled.appendSystemPrompt, fresh.appendSystemPrompt]).toEqual([[UNAVAILABLE_LINE], [expected()]]);
  });

  // Red-team round 2, S-D: a read stuck on one folder must not keep the brain unavailable after the
  // user points the setting at another folder.
  it("after a read that never finishes, changing the folder setting reads the new folder at once", async () => {
    const other = path.join(tmp, "Other");
    fs.mkdirSync(path.join(other, "state"), { recursive: true });
    fs.writeFileSync(path.join(other, "state", "templates.json"), "{}\n");
    fs.writeFileSync(path.join(other, "index.md"), "- OTHER-FOLDER-LINE synthetic\n");
    install({ budgetMs: 50, fs: { realpath: (p) => (p === zaki ? hang() : fsp.realpath(p)) } });
    const stalled = await open({ agentId: "stalled" });
    server.setSettingsValues("zaki", { folder: other });
    const moved = await open({ agentId: "moved" });
    expect([stalled.appendSystemPrompt, moved.appendSystemPrompt?.[0]?.includes("OTHER-FOLDER-LINE")]).toEqual([[UNAVAILABLE_LINE], true]);
  });

  // Red-team round 2, S-B: a read that failed with an error is cleared, so the next open reads afresh.
  it("an open after a read that failed with an error reads the brain afresh", async () => {
    let calls = 0;
    install({
      resolveFolder: (setting) => {
        calls += 1;
        if (calls === 1) throw new Error("the first read fails");
        return resolveZakiFolder(setting, { home: path.join(tmp, "home"), pluginRoot: path.join(tmp, "plugin") });
      },
    });
    const failed = await open({ agentId: "failed" });
    const fresh = await open({ agentId: "fresh" });
    expect([failed.appendSystemPrompt, fresh.appendSystemPrompt]).toEqual([[UNAVAILABLE_LINE], [expected()]]);
  });

  // Red-team round 3, S1: an open that gave up while the settings were still being read must not
  // start a read of the brain afterwards, so the synchronous folder check never runs past the budget.
  it("an open whose settings read outlasts the budget never starts a read of the brain afterwards", async () => {
    const handle = registerZakiSettings(server);
    let resolverCalls = 0;
    install({
      budgetMs: 50,
      settings: { read: async () => (await wait(100), handle.read()) },
      resolveFolder: (setting) => ((resolverCalls += 1), resolveZakiFolder(setting, { home: path.join(tmp, "home"), pluginRoot: path.join(tmp, "plugin") })),
    });
    const result = await open();
    await wait(200);
    expect([result.appendSystemPrompt, resolverCalls]).toEqual([[UNAVAILABLE_LINE], 0]);
  });

  // Red-team round 3, B1-R3: a Zaki folder that is a link to storage that does not answer. The first
  // lookup must follow the link, so the hang lands in it and not in the synchronous folder check.
  it("a Zaki folder that is a link to a folder that does not answer never runs the synchronous folder check (POSIX symlink)", async () => {
    const share = path.join(tmp, "share");
    fs.mkdirSync(share);
    fs.renameSync(zaki, path.join(share, "Zaki"));
    fs.symlinkSync(path.join(share, "Zaki"), zaki);
    let resolverCalls = 0;
    install({
      budgetMs: 50,
      fs: { realpath: async (p) => { const real = await fsp.realpath(p); return real.startsWith(share + path.sep) ? hang() : real; } },
      resolveFolder: (setting) => ((resolverCalls += 1), resolveZakiFolder(setting, { home: path.join(tmp, "home"), pluginRoot: path.join(tmp, "plugin") })),
    });
    const started = Date.now();
    const result = await open();
    const elapsed = Date.now() - started;
    await wait(100);
    expect([result.appendSystemPrompt, elapsed < 900, resolverCalls]).toEqual([[UNAVAILABLE_LINE], true, 0]);
  });

  it("two opens at the same moment share one read of the brain and both get the brain text", async () => {
    const lookups = folderLookups();
    install({ fs: { realpath: lookups.realpath } });
    const [a, b] = await Promise.all([open({ agentId: "a" }), open({ agentId: "b" })]);
    // One read looks the folder up twice: the first lookup, then the index read's real folder.
    expect([a.appendSystemPrompt, b.appendSystemPrompt, lookups.calls.filter((p) => p === zaki).length]).toEqual([[expected()], [expected()], 2]);
  });

  it.each([["the blank default", ""], ["spaces only", "   "], ["the full path", "FULL"]])(
    "the folder looked up first is the folder setup's check resolves, for %s",
    async (_label, setting) => {
      const home = path.join(tmp, "home");
      const defaultZaki = path.join(home, "Zaki");
      fs.mkdirSync(path.join(defaultZaki, "state"), { recursive: true });
      fs.writeFileSync(path.join(defaultZaki, "state", "templates.json"), "{}\n");
      fs.writeFileSync(path.join(defaultZaki, "index.md"), INDEX);
      const lookups = folderLookups();
      const value = setting === "FULL" ? defaultZaki : setting;
      // The resolver call is recorded in the same sequence: the index read also looks the folder up
      // by real path, so only the order proves the lookup came first, before setup's check.
      install(
        {
          fs: { realpath: lookups.realpath },
          resolveFolder: (s) => (lookups.calls.push("setup's folder check"), resolveZakiFolder(s, { home, pluginRoot: path.join(tmp, "plugin") })),
        },
        value,
      );
      await open();
      const resolved = resolveZakiFolder(value, { home, pluginRoot: path.join(tmp, "plugin") });
      expect([lookups.calls.slice(0, 2), resolved]).toEqual([[defaultZaki, "setup's folder check"], { ok: true, folder: defaultZaki }]);
    },
  );
});

// BT-2/T-0075: with the brain text the hook gives the session the three read-only brain tools, so a
// session started in any folder reads a brain page without a permission prompt; nowhere else.
describe("the brain hook gives the brain tools only with the brain text (IDX-5, T-0075)", () => {
  const BRAIN_TOOLS = ["zaki_brain_list_pages", "zaki_brain_read_page", "zaki_brain_read_overflow"];
  const names = (request: PluginSessionOpenRequest) => request.tools.map((tool) => tool.name);

  it("an interactive open given the brain text also gets exactly the three brain tools", async () => {
    install();
    const result = await open({ cwd: path.join(tmp, "elsewhere") });
    expect([result.appendSystemPrompt, names(result)]).toEqual([[expected()], BRAIN_TOOLS]);
  });

  it("the read tool the hook gives reads a page of the Zaki folder the hook read", async () => {
    fs.mkdirSync(path.join(zaki, "wiki", "person"), { recursive: true });
    fs.writeFileSync(path.join(zaki, "wiki", "person", "ada-lovelace.md"), "ADA-PAGE-SENTINEL\n");
    install();
    const read = (await open()).tools.find((tool) => tool.name === "zaki_brain_read_page");
    const { paseo, signal } = fakeHookContext();
    const agent = { id: "a", workspaceId: null, parentAgentId: null, provider: "claude", cwd: tmp, title: null, background: false, metadata: {} };
    const result = await read?.execute({ type: "person", name: "ada-lovelace.md" }, { agent, paseo, signal });
    expect([result?.isError, result?.text?.includes("ADA-PAGE-SENTINEL")]).toEqual([undefined, true]);
  });

  it("tools an earlier hook of the plugin returned stay in front of the brain tools", async () => {
    const other = { name: "other_tool", description: "d", input: z.strictObject({}), execute: () => ({ text: "t" }) };
    server.addHook("agent.open.before", async ({ request }) => ({ ...request, tools: [other] }));
    install();
    expect(names(await open())).toEqual(["other_tool", ...BRAIN_TOOLS]);
  });

  it("the unavailable line comes with no tools", async () => {
    fs.rmSync(path.join(zaki, "index.md"));
    install();
    const result = await open();
    expect([result.appendSystemPrompt, names(result)]).toEqual([[UNAVAILABLE_LINE], []]);
  });

  it("a read past its budget gives the unavailable line with no tools", async () => {
    install({ budgetMs: 50, settings: { read: () => new Promise(() => {}) } });
    const result = await open();
    expect([result.appendSystemPrompt, names(result)]).toEqual([[UNAVAILABLE_LINE], []]);
  });

  it("an open before setup is done gets no tools", async () => {
    fs.rmSync(path.join(zaki, "state", "templates.json"));
    install();
    expect(names(await open())).toEqual([]);
  });

  it.each<[string, Partial<PluginSessionOpenRequest>]>([
    ["a history open", { purpose: "history" }],
    ["a background session", { background: true }],
    ["the plugin's own compile session", { metadata: { "zaki-paseo": { plugin: "zaki-paseo", job: "compile" } } }],
  ])("%s gets no tools", async (_label, overrides) => {
    install();
    expect(names(await open(overrides))).toEqual([]);
  });
});

// BT-5h/T-0233 (STY-3): the style line is given only when the style store reads the style file whole. Every other
// answer, a throw and a read that does not finish in time leave it out, and the brain text and tools are still given.
describe("the brain hook adds the style line only when the style file reads whole (STY-3)", () => {
  const E1 = "e-0123456789ab";
  const STYLE_LOG = "zaki-paseo: no style line for a session: ";
  const styleFile = () => path.join(zaki, "know-how", "style.md");
  const peopleFolder = () => path.join(zaki, "know-how", "style", "people");
  const BRAIN_TOOLS = ["zaki_brain_list_pages", "zaki_brain_read_page", "zaki_brain_read_overflow"];
  const names = (request: PluginSessionOpenRequest) => request.tools.map((tool) => tool.name);

  /** The style file and one people file, written by the store's own writers (the production statements). */
  async function writeStyle(): Promise<void> {
    fs.mkdirSync(path.join(zaki, "wiki", "person"), { recursive: true });
    fs.writeFileSync(path.join(zaki, "wiki", "person", "ana.md"), "---\ntype: person\ntitle: ana\n---\n");
    const sections = await replaceStyleSections(zaki, { "Base voice": `- Short replies. [${E1}]` });
    const person = await writePeopleFile(zaki, "ana", `- Writes to her in Portuguese. [${E1}]`);
    if (!sections.ok || !person.ok) throw new Error("the store refused the fixture");
  }

  const styleLineOf = (text: string) => text.split("\n").filter((line) => line.startsWith("When you draft something the user will send"));

  it("an open with a style file the store wrote gets the style line naming both full paths, just above the index line", async () => {
    await writeStyle();
    install();
    const text = (await open()).appendSystemPrompt?.[0] ?? "";
    const lines = text.split("\n");
    const at = lines.findIndex((line) => line.startsWith("When you draft something the user will send"));
    expect([
      styleLineOf(text).length,
      (lines[at] ?? "").includes(`first read the user's style file, ${styleFile()}, and write`),
      (lines[at] ?? "").includes(`also read that person's file in ${peopleFolder()}; never read`),
      (lines[at + 1] ?? "").startsWith("The brain index follows:"),
      lines.filter((_, i) => i !== at).join("\n") === expected(),
    ]).toEqual([1, true, true, true, true]);
  });

  it("an open with a style file still gets exactly the three brain tools", async () => {
    await writeStyle();
    install();
    expect(names(await open())).toEqual(BRAIN_TOOLS);
  });

  it("an open with no style file gets the brain text with no style line", async () => {
    install();
    expect((await open()).appendSystemPrompt).toEqual([expected()]);
  });

  it("the store's style read is handed the Zaki folder the hook read", async () => {
    const roots: string[] = [];
    install({ readStyle: async (root) => (roots.push(root), storeReadStyle(root)) });
    await open();
    expect(roots).toEqual([zaki]);
  });

  it("a people file deleted by hand (the index is out of date) gives no style line and the brain as before", async () => {
    await writeStyle();
    fs.rmSync(path.join(peopleFolder(), "ana.md"));
    install();
    expect([(await storeReadStyle(zaki)).ok, (await open()).appendSystemPrompt]).toEqual([false, [expected()]]);
  });

  it("a style file edited by hand so it no longer reads whole gives no style line", async () => {
    await writeStyle();
    fs.appendFileSync(styleFile(), "a line added by hand\n");
    install();
    expect((await open()).appendSystemPrompt).toEqual([expected()]);
  });

  it.runIf(POSIX)("a style file that is a link gives no style line (POSIX)", async () => {
    await writeStyle();
    const moved = path.join(tmp, "style-elsewhere.md");
    fs.renameSync(styleFile(), moved);
    fs.symlinkSync(moved, styleFile());
    install();
    expect((await open()).appendSystemPrompt).toEqual([expected()]);
  });

  // N2 (red-team round 1): a dropped line is logged by a fixed reason only, never a message, a path or file text.
  it.each<[string, BrainHookDeps["readStyle"], string[]]>([
    ["answers no style file", async () => ({ ok: true, style: null }), []],
    ["answers a refusal", async () => ({ ok: false, reason: "index-out-of-date" }), [STYLE_LOG + "the style file was refused (index-out-of-date)"]],
    ["answers a refusal reason the store never gives", async () => ({ ok: false, reason: "/secret/path" as "invalid" }), [STYLE_LOG + "the style file was refused (unknown)"]],
    ["rejects", async () => Promise.reject(new Error("/secret/path style read failed")), [STYLE_LOG + "the style read failed"]],
    ["throws before it returns", () => {
      throw new Error("/secret/path style read threw");
    }, [STYLE_LOG + "the style read failed"]],
  ])("a style read that %s gives the brain text and tools with no style line, no unavailable line, and logs only its reason", async (_label, readStyle, logged) => {
    await writeStyle();
    install({ readStyle });
    const result = await open();
    expect([result.appendSystemPrompt, names(result), logs]).toEqual([[expected()], BRAIN_TOOLS, logged]);
  });

  it("a style read that never finishes still gives the brain text and tools within the budget, with no style line", async () => {
    await writeStyle();
    install({ budgetMs: 300, readStyle: () => new Promise(() => {}) });
    const result = await open();
    expect([result.appendSystemPrompt, names(result), logs]).toEqual([[expected()], BRAIN_TOOLS, [STYLE_LOG + "the style read took too long"]]);
  });

  // S1 (red-team round 1): the open's budget starts before its settings read, so the style read's time is counted
  // from there too; a slow settings read and a hung style read still give the brain text.
  it("a slow settings read and a style read that never finishes still give the brain text within the budget", async () => {
    await writeStyle();
    const settings = registerZakiSettings(server);
    const slow = { read: () => new Promise<unknown>((resolve) => setTimeout(() => resolve(settings.read()), 400)) } as BrainHookDeps["settings"];
    install({ budgetMs: 600, settings: slow, readStyle: () => new Promise(() => {}) });
    const result = await open();
    expect([result.appendSystemPrompt, names(result)]).toEqual([[expected()], BRAIN_TOOLS]);
  });

  // S2 (red-team round 1): a style read that does not finish is never joined by another for the same folder.
  it("opens while a style read has not finished start no other style read, and each gets the brain text", async () => {
    await writeStyle();
    let started = 0;
    install({ budgetMs: 200, readStyle: () => ((started += 1), new Promise(() => {})) });
    const results = [];
    for (let i = 0; i < 4; i++) results.push((await open()).appendSystemPrompt);
    expect([started, results, logs.slice(1)]).toEqual([1, Array(4).fill([expected()]), Array(3).fill(STYLE_LOG + "an earlier style read has not finished")]);
  });

  it("a style read that threw before it returned does not block the next open's style read", async () => {
    await writeStyle();
    let calls = 0;
    install({
      readStyle: (root) => {
        calls += 1;
        if (calls === 1) throw new Error("style read threw");
        return storeReadStyle(root);
      },
    });
    await open();
    expect(styleLineOf((await open()).appendSystemPrompt?.[0] ?? "").length).toBe(1);
  });

  it("the control: style reads that finish are started again at every open", async () => {
    await writeStyle();
    let started = 0;
    install({ readStyle: (root) => ((started += 1), storeReadStyle(root)) });
    for (let i = 0; i < 3; i++) await open();
    expect(started).toBe(3);
  });

  it.each<[string, Partial<PluginSessionOpenRequest>]>([
    ["a history open", { purpose: "history" }],
    ["a background session", { background: true }],
    ["the plugin's own compile session", { metadata: { "zaki-paseo": { plugin: "zaki-paseo", job: "compile" } } }],
  ])("%s with a style file present gets nothing", async (_label, overrides) => {
    await writeStyle();
    const hook = install();
    expect(await hook({ request: fakeOpenRequest(overrides) }, fakeHookContext())).toBeUndefined();
  });
});
