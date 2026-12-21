// BT-2/T-0077: the agent.create.before hook that lets a new Claude session read the brain with its own
// Read tool without being asked (IDX-5, US-BRN-5; the Human's Route R ruling of 2026-12-03). The rule
// strings below are typed by hand, never built with the code under test. Hook arms run in their own
// temporary folder through the fake's copy of Paseo's create-hook loop, so every result also passes
// Paseo's checks; they build real folders and links, so they run on POSIX only and say so.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveZakiFolder } from "../folder";
import { registerZakiSettings } from "../settings";
import { createFakeServer, fakeCreateRequest, fakeHookContext, runCreateHooks, type FakeCreateRequest, type FakeServer } from "../testing/fake-paseo";
import { type BrainCreateHookDeps, createBrainCreateHook, readRulesFor, styleReadRulesFor } from "./create-hook";
import { replaceStyleSections } from "../style/store";
import { zakiSettingsSchema } from "../../shared/settings";
import { buildFindRequest } from "../connectors/find";
import { buildGatherRequest } from "../gather/request";
import { buildOnboardingRequest } from "../onboarding/request";
import { buildResearchRequest } from "../people/request";

const POSIX = process.platform !== "win32";

describe("readRulesFor builds the two Read rules from the real Zaki folder (US-BRN-5)", () => {
  it("readRulesFor gives the wiki and index rules in the absolute // form for a POSIX folder", () => {
    expect(readRulesFor("/Users/ada/Zaki", "posix")).toEqual(["Read(//Users/ada/Zaki/wiki/**)", "Read(//Users/ada/Zaki/index.md)"]);
  });

  it("readRulesFor keeps a folder with an accented letter and a space", () => {
    expect(readRulesFor("/Users/José Ana/Zaki", "posix")).toEqual(["Read(//Users/José Ana/Zaki/wiki/**)", "Read(//Users/José Ana/Zaki/index.md)"]);
  });

  it("readRulesFor gives a Windows folder as //<lower-case drive>/ with forward slashes", () => {
    expect(readRulesFor("C:\\Users\\José Ana\\Zaki", "win32")).toEqual(["Read(//c/Users/José Ana/Zaki/wiki/**)", "Read(//c/Users/José Ana/Zaki/index.md)"]);
  });

  it("readRulesFor gives a folder at the top of another Windows drive", () => {
    expect(readRulesFor("D:\\Zaki", "win32")).toEqual(["Read(//d/Zaki/wiki/**)", "Read(//d/Zaki/index.md)"]);
  });

  it.each([
    ["an apostrophe", "/Users/o'brien/Zaki", "Read(//Users/o'brien/Zaki/index.md)"],
    ["a plus, an at sign, an ampersand and an equals sign", "/Users/a+b@c&d=e/Zaki", "Read(//Users/a+b@c&d=e/Zaki/index.md)"],
    ["a dot, a dash, an underscore and a tilde", "/Users/a.b-c_d~e/Zaki", "Read(//Users/a.b-c_d~e/Zaki/index.md)"],
    ["a digit and a letter outside Latin", "/Users/Αλέξης2/Zaki", "Read(//Users/Αλέξης2/Zaki/index.md)"],
  ])("readRulesFor keeps a folder holding %s", (_name, folder, indexRule) => {
    expect(readRulesFor(folder, "posix")?.[1]).toBe(indexRule);
  });

  it.each([
    ["a star", "/Users/a*/Zaki"],
    ["a question mark", "/Users/a?/Zaki"],
    ["an opening square bracket", "/Users/a[b/Zaki"],
    ["a closing square bracket", "/Users/a]b/Zaki"],
    ["an opening brace", "/Users/a{b/Zaki"],
    ["a closing brace", "/Users/a}b/Zaki"],
    ["an opening parenthesis", "/Users/a(b/Zaki"],
    ["a closing parenthesis", "/Users/a)b/Zaki"],
    ["an exclamation mark", "/Users/!a/Zaki"],
    ["a hash", "/Users/#a/Zaki"],
    ["a comma", "/Users/a,b/Zaki"],
    ["a backslash", "/Users/a\\b/Zaki"],
    ["shell command syntax", "/Users/$(touch pwned)/Zaki"],
    ["a backtick", "/Users/a`b/Zaki"],
    ["a semicolon", "/Users/a;b/Zaki"],
    ["a pipe", "/Users/a|b/Zaki"],
    ["a double quote", '/Users/a"b/Zaki'],
    ["a less-than sign", "/Users/a<b/Zaki"],
    ["a percent sign", "/Users/a%b/Zaki"],
    ["a caret", "/Users/a^b/Zaki"],
    ["a line break", "/Users/a\nb/Zaki"],
    ["a tab", "/Users/a\tb/Zaki"],
    ["a space at the end of a folder name", "/Users/ada /Zaki"],
    ["a space at the start of a folder name", "/Users/ ada/Zaki"],
  ])("readRulesFor gives no rule for a folder holding %s", (_name, folder) => {
    expect(readRulesFor(folder, "posix")).toBeNull();
  });

  it.each([
    ["a relative POSIX path", "Users/ada/Zaki", "posix"],
    ["the POSIX root", "/", "posix"],
    ["a Windows network share", "\\\\server\\share\\Zaki", "win32"],
    ["a Windows long-path prefix", "\\\\?\\C:\\Users\\Zaki", "win32"],
    ["a Windows drive root", "C:\\", "win32"],
    ["a Windows path with no drive", "\\Users\\Zaki", "win32"],
    ["a Windows folder holding a star", "C:\\Users\\a*\\Zaki", "win32"],
  ] as const)("readRulesFor gives no rule for %s", (_name, folder, platform) => {
    expect(readRulesFor(folder, platform)).toBeNull();
  });
});

let tmp: string;
let zaki: string;
let server: FakeServer;
let logs: string[];

function makeZaki(folder: string): void {
  fs.mkdirSync(path.join(folder, "state"), { recursive: true });
  fs.mkdirSync(path.join(folder, "wiki", "person"), { recursive: true });
  fs.writeFileSync(path.join(folder, "state", "templates.json"), "{}\n");
  fs.writeFileSync(path.join(folder, "index.md"), "- synthetic index line\n");
}

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-create-")));
  zaki = path.join(tmp, "Zaki");
  makeZaki(zaki);
  fs.mkdirSync(path.join(tmp, "home"));
  fs.mkdirSync(path.join(tmp, "plugin"));
  server = createFakeServer();
  logs = [];
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The two rules for `folder`, typed out: the // form of a POSIX path. */
function rulesFor(folder: string): string[] {
  return [`Read(/${folder}/wiki/**)`, `Read(/${folder}/index.md)`];
}

const LOG = "zaki-paseo: no brain read rules for a new session: ";

function deps(overrides: Partial<BrainCreateHookDeps> = {}): BrainCreateHookDeps {
  return {
    settings: registerZakiSettings(server),
    home: path.join(tmp, "home"),
    resolveFolder: (setting) => resolveZakiFolder(setting, { home: path.join(tmp, "home"), pluginRoot: path.join(tmp, "plugin") }),
    log: (line) => void logs.push(line),
    platform: "posix",
    ...overrides,
  };
}

function install(overrides: Partial<BrainCreateHookDeps> = {}, folder: string = zaki) {
  const d = deps(overrides);
  server.setSettingsValues("zaki", { folder });
  server.addHook("agent.create.before", createBrainCreateHook(d));
}

async function create(overrides: Partial<FakeCreateRequest> = {}): Promise<FakeCreateRequest> {
  return runCreateHooks(server, fakeCreateRequest(overrides));
}

/** What Paseo creates with when no hook changes anything. */
async function unchanged(overrides: Partial<FakeCreateRequest> = {}): Promise<FakeCreateRequest> {
  return runCreateHooks(createFakeServer(), fakeCreateRequest(overrides));
}

describe.runIf(POSIX)("the create hook grants exactly the two Read rules (IDX-5, POSIX)", () => {
  it("a new claude session gets the two rules as its only provider options (POSIX)", async () => {
    install();
    expect((await create()).config.providerOptions).toEqual({ settings: { permissions: { allow: rulesFor(zaki) } } });
  });

  it("the rules are added after the caller's own allow rules, and ask, deny and other options are kept (POSIX)", async () => {
    install();
    const providerOptions = {
      allowedTools: ["Bash(ls)"],
      sandbox: { enabled: true },
      settings: { sandbox: { enabled: false }, permissions: { allow: ["Bash(git status)"], ask: ["Edit"], deny: ["Read(//secret/**)"] } },
    };
    expect((await create({ config: { provider: "claude", cwd: "/fake/elsewhere", providerOptions } })).config).toEqual({
      provider: "claude",
      cwd: "/fake/elsewhere",
      providerOptions: {
        allowedTools: ["Bash(ls)"],
        sandbox: { enabled: true },
        settings: { sandbox: { enabled: false }, permissions: { allow: ["Bash(git status)", ...rulesFor(zaki)], ask: ["Edit"], deny: ["Read(//secret/**)"] } },
      },
    });
  });

  it("a rule the caller already allows is not added a second time (POSIX)", async () => {
    install();
    const providerOptions = { settings: { permissions: { allow: [rulesFor(zaki)[0]] } } };
    expect((await create({ config: { provider: "claude", cwd: "/x", providerOptions } })).config.providerOptions).toEqual({
      settings: { permissions: { allow: rulesFor(zaki) } },
    });
  });

  it("the env, metadata, workspace and folder of the create are unchanged (POSIX)", async () => {
    install();
    const result = await create({ env: { A: "1" }, metadata: { other: "plugin" }, workspaceId: "wks-9", config: { provider: "claude", cwd: "/fake/w" } });
    expect([result.env, result.metadata, result.workspaceId, result.config.cwd]).toEqual([{ A: "1" }, { other: "plugin" }, "wks-9", "/fake/w"]);
  });

  it("a Zaki folder reached through a link gets rules on its real path (POSIX)", async () => {
    const link = path.join(tmp, "ZakiLink");
    fs.symlinkSync(zaki, link);
    install({}, link);
    expect((await create()).config.providerOptions).toEqual({ settings: { permissions: { allow: rulesFor(zaki) } } });
  });

  it("a folder check that hands back a path through a link still gives rules on the real path (POSIX)", async () => {
    const link = path.join(tmp, "ZakiLink");
    fs.symlinkSync(zaki, link);
    install({ resolveFolder: () => ({ ok: true, folder: link }) }, link);
    expect((await create()).config.providerOptions).toEqual({ settings: { permissions: { allow: rulesFor(zaki) } } });
  });

  it("a Zaki folder whose real path holds an accented letter and a space gets the rules (POSIX)", async () => {
    const named = path.join(tmp, "José Ana", "Zaki");
    makeZaki(named);
    install({}, named);
    expect((await create()).config.providerOptions).toEqual({ settings: { permissions: { allow: rulesFor(named) } } });
  });
});

describe.runIf(POSIX)("the create hook grants nothing where it cannot be sure (IDX-5, US-BRN-5, POSIX)", () => {
  it("a session the plugin starts itself gets no rule (POSIX)", async () => {
    install();
    const metadata = { "zaki-paseo": { plugin: "zaki-paseo", job: "compile", runId: "r1" } };
    expect(await create({ metadata })).toEqual(await unchanged({ metadata }));
  });

  // SRC-12 (BT-5b/T-0126): the metadata the three moved jobs' REAL request builders put on their sessions. Each
  // gets no rule; the control, the same create without the plugin's key, gets the two rules, so the fixture is one
  // the hook does grant.
  const SETTINGS = zakiSettingsSchema.parse({});
  const RUN = "20261206T130000Z-00000001";
  const WORK = "/synthetic/AppData/zaki-paseo/sessions/job-0123456789ab";
  const built = {
    gather: buildGatherRequest({
      settings: SETTINGS,
      server: "claude_ai_Notion",
      runId: RUN,
      zakiFolder: "/synthetic/Zaki",
      cwd: WORK,
      now: new Date("2026-12-06T13:00:00.000Z"),
      window: { start: new Date("2026-12-06T12:00:00.000Z"), end: new Date("2026-12-06T13:00:00.000Z") },
      env: {},
    }),
    onboarding: buildOnboardingRequest({
      settings: SETTINGS,
      runId: RUN,
      zakiFolder: "/synthetic/Zaki",
      cwd: WORK,
      existingTypes: ["person"],
      connectors: ["claude_ai_Notion"],
      now: new Date("2026-12-06T13:00:00.000Z"),
      env: {},
    }),
    "find-connectors": buildFindRequest({ settings: SETTINGS, runId: RUN, cwd: WORK, resultFile: "/synthetic/Zaki/connector-finds/" + RUN + "/result.json", env: {} }),
    research: buildResearchRequest({ settings: SETTINGS, runId: RUN, people: [{ name: "Lumi Testerling", domain: "example.com" }], zakiFolder: "/synthetic/Zaki", cwd: WORK, env: {} }),
  };
  for (const [job, result] of Object.entries(built)) {
    it(`a ${job} session built by its real request builder gets no rule, while the same create without the plugin's key does (POSIX)`, async () => {
      install();
      const metadata = (result.ok ? result.request.metadata : { failed: "the request was not built" }) as NonNullable<FakeCreateRequest["metadata"]>;
      const { "zaki-paseo": _marker, ...withoutMarker } = metadata;
      expect([await create({ metadata }), (await create({ metadata: withoutMarker })).config.providerOptions]).toEqual([
        await unchanged({ metadata }),
        { settings: { permissions: { allow: rulesFor(zaki) } } },
      ]);
    });
  }

  it("a create carrying a forged plugin marker only loses the grant (POSIX)", async () => {
    install();
    const metadata = { "zaki-paseo": "anything" };
    expect(await create({ metadata })).toEqual(await unchanged({ metadata }));
  });

  it("a session of another provider gets no rule (POSIX)", async () => {
    install();
    const config = { provider: "codex", cwd: "/x" };
    expect(await create({ config })).toEqual(await unchanged({ config }));
  });

  it("a session whose caller passes its own settings file gets no rule (POSIX)", async () => {
    install();
    const config = { provider: "claude", cwd: "/x", providerOptions: { extraArgs: { settings: "/caller/settings.json" } } };
    expect(await create({ config })).toEqual(await unchanged({ config }));
  });

  it.each([
    ["settings that are text", { settings: "text" }],
    ["permissions that are text", { settings: { permissions: "text" } }],
    ["an allow list that is not a list", { settings: { permissions: { allow: "Read" } } }],
    ["an allow list holding something other than text", { settings: { permissions: { allow: [1] } } }],
  ])("a session whose options hold %s gets no rule (POSIX)", async (_name, providerOptions) => {
    const hook = createBrainCreateHook(deps());
    server.setSettingsValues("zaki", { folder: zaki });
    const request = { ...fakeCreateRequest(), config: { provider: "claude", cwd: "/x", providerOptions } } as FakeCreateRequest;
    expect([await hook({ request }, fakeHookContext()), logs]).toEqual([undefined, []]);
  });

  it("a session gets no rule, and nothing is logged, before setup has run (POSIX)", async () => {
    fs.rmSync(path.join(zaki, "state", "templates.json"));
    install();
    expect([await create(), logs]).toEqual([await unchanged(), []]);
  });

  it("a session gets no rule, and nothing is logged, when the Zaki folder does not exist yet (POSIX)", async () => {
    install({}, path.join(tmp, "not-yet"));
    expect([await create(), logs]).toEqual([await unchanged(), []]);
  });

  it("a session gets no rule when setup's manifest is not a plain file (POSIX)", async () => {
    fs.rmSync(path.join(zaki, "state", "templates.json"));
    fs.mkdirSync(path.join(zaki, "state", "templates.json"));
    install();
    expect([await create(), logs]).toEqual([await unchanged(), [LOG + "the setup manifest could not be checked"]]);
  });

  it("a session gets no rule, and the reason is logged, when the folder setting is refused (POSIX)", async () => {
    install({ resolveFolder: () => ({ ok: false, message: "synthetic refusal" }) });
    expect([await create(), logs]).toEqual([await unchanged(), [LOG + "synthetic refusal"]]);
  });

  it("a session gets no rule when the folder setting is not a full path (POSIX)", async () => {
    install({}, "relative/Zaki");
    expect([await create(), logs.length]).toEqual([await unchanged(), 1]);
  });

  it("a log that throws does not stop the session being created (POSIX)", async () => {
    install({ resolveFolder: () => ({ ok: false, message: "synthetic refusal" }), log: () => { throw new Error("log broke"); } });
    expect(await create()).toEqual(await unchanged());
  });

  it("a session gets no rule when the folder's real path cannot be read (POSIX)", async () => {
    install({ fs: { realpath: async () => Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) } });
    expect([await create(), logs.length]).toEqual([await unchanged(), 1]);
  });

  it.each([
    ["wiki/ is a link", () => {
      fs.renameSync(path.join(zaki, "wiki"), path.join(tmp, "elsewhere-wiki"));
      fs.symlinkSync(path.join(tmp, "elsewhere-wiki"), path.join(zaki, "wiki"));
    }],
    ["wiki/ is missing", () => fs.rmSync(path.join(zaki, "wiki"), { recursive: true })],
    ["wiki is a file", () => {
      fs.rmSync(path.join(zaki, "wiki"), { recursive: true });
      fs.writeFileSync(path.join(zaki, "wiki"), "x");
    }],
    ["index.md is a link", () => {
      fs.renameSync(path.join(zaki, "index.md"), path.join(tmp, "index.md"));
      fs.symlinkSync(path.join(tmp, "index.md"), path.join(zaki, "index.md"));
    }],
    ["index.md has a second hard link", () => fs.linkSync(path.join(zaki, "index.md"), path.join(tmp, "index-copy.md"))],
    ["index.md is missing", () => fs.rmSync(path.join(zaki, "index.md"))],
    ["index.md is a folder", () => {
      fs.rmSync(path.join(zaki, "index.md"));
      fs.mkdirSync(path.join(zaki, "index.md"));
    }],
  ])("a session gets no rule when %s (POSIX)", async (_name, arrange) => {
    arrange();
    install();
    expect([await create(), logs.length]).toEqual([await unchanged(), 1]);
  });

  it.each([["a star", "Za*ki"], ["an opening parenthesis", "Za(ki"], ["an opening square bracket", "Za[ki"], ["shell command syntax", "$(touch pwned)"]])(
    "a Zaki folder whose real path holds %s gets no rule (POSIX)",
    async (_name, name) => {
      const odd = path.join(tmp, name);
      makeZaki(odd);
      install({}, odd);
      expect([await create(), logs, fs.existsSync(path.join(tmp, "pwned"))]).toEqual([
        await unchanged(),
        [LOG + "the Zaki folder's path holds a character a Read rule cannot hold exactly"],
        false,
      ]);
    },
  );

  it("a session gets no rule, and the create goes ahead, when the folder does not answer within the budget (POSIX)", async () => {
    install({ budgetMs: 20, fs: { realpath: () => new Promise<string>(() => {}) } });
    expect([await create(), logs.length]).toEqual([await unchanged(), 1]);
  });

  it("a create past its budget never starts setup's folder check (POSIX)", async () => {
    let checked = 0;
    install({
      budgetMs: 20,
      fs: { realpath: (p) => new Promise<string>((resolve) => setTimeout(() => resolve(p), 60)) },
      resolveFolder: (setting) => {
        checked++;
        return { ok: true, folder: setting };
      },
    });
    const result = await create();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect([result, checked]).toEqual([await unchanged(), 0]);
  });

  it("a session gets no rule, and the hook does not throw, when a file check throws (POSIX)", async () => {
    install({ fs: { lstat: (p) => (path.basename(p) === "wiki" ? Promise.reject(new Error("synthetic boom")) : fs.promises.lstat(p, { bigint: true })) } });
    expect([await create(), logs]).toEqual([await unchanged(), [LOG + "synthetic boom"]]);
  });
});

// BT-5h/T-0233 (STY-3; the Human's Decision of 2026-12-13, option a): Read rules for the style file and the people
// folder, each granted only where its own check passes. Rules typed by hand, never built with the code under test.
describe("styleReadRulesFor builds the two style Read rules from the real Zaki folder (STY-3)", () => {
  it("styleReadRulesFor gives the style file and people folder rules in the absolute // form for a POSIX folder", () => {
    expect(styleReadRulesFor("/Users/José Ana/Zaki", "posix")).toEqual([
      "Read(//Users/José Ana/Zaki/know-how/style.md)",
      "Read(//Users/José Ana/Zaki/know-how/style/people/**)",
    ]);
  });

  it("styleReadRulesFor gives a Windows folder as //<lower-case drive>/ with forward slashes", () => {
    expect(styleReadRulesFor("C:\\Users\\Ana\\Zaki", "win32")).toEqual(["Read(//c/Users/Ana/Zaki/know-how/style.md)", "Read(//c/Users/Ana/Zaki/know-how/style/people/**)"]);
  });

  it.each([
    ["a star", "/Users/a*/Zaki", "posix"],
    ["an opening square bracket", "/Users/a[b/Zaki", "posix"],
    ["a line break", "/Users/a\nb/Zaki", "posix"],
    ["a Windows network share", "\\\\server\\share\\Zaki", "win32"],
  ] as const)("styleReadRulesFor gives no rule for a folder holding %s", (_name, folder, platform) => {
    expect(styleReadRulesFor(folder, platform)).toBeNull();
  });
});

// N3 (red-team round 1): every arm that needs no link runs on Windows too, with the rule base typed in its own form.
const PLATFORM = POSIX ? "posix" : "win32";
/** A real folder in Claude Code's absolute // form: "/" before a POSIX path; //<lower-case drive>/ and forward slashes on Windows. */
const ruleBaseOf = (folder: string) => (POSIX ? "/" + folder : "//" + folder[0].toLowerCase() + folder.slice(2).split("\\").join("/"));

describe("the create hook grants the style Read rules only where each check passes (STY-3)", () => {
  const E1 = "e-0123456789ab";
  const brainRules = (folder: string) => [`Read(${ruleBaseOf(folder)}/wiki/**)`, `Read(${ruleBaseOf(folder)}/index.md)`];
  const styleRule = (folder: string) => `Read(${ruleBaseOf(folder)}/know-how/style.md)`;
  const peopleRule = (folder: string) => `Read(${ruleBaseOf(folder)}/know-how/style/people/**)`;
  const allowed = async () => {
    const options = (await create()).config.providerOptions as { settings?: { permissions?: { allow?: string[] } } } | undefined;
    return options?.settings?.permissions?.allow;
  };
  const at = (...parts: string[]) => path.join(zaki, ...parts);
  const installHere = (overrides: Partial<BrainCreateHookDeps> = {}, folder: string = zaki) => install({ platform: PLATFORM, ...overrides }, folder);

  /** The style file as the store writes it; the store also makes know-how/, style/ and people/, as setup does. */
  async function writeStyle(folder: string = zaki): Promise<void> {
    const written = await replaceStyleSections(folder, { "Base voice": `- Short replies. [${E1}]` });
    if (!written.ok) throw new Error("the store refused the fixture");
  }

  /** Moves a file or folder out of the Zaki folder and leaves a link to it in its place. */
  function linkOut(...parts: string[]): void {
    const away = path.join(tmp, "away-" + parts.join("-"));
    fs.renameSync(at(...parts), away);
    fs.symlinkSync(away, at(...parts));
  }

  it("the typed rule base is the one the brain rules already use (the control)", async () => {
    installHere();
    expect(await allowed()).toEqual(brainRules(zaki));
  });

  it("a session gets the two brain rules then the style file and people folder rules when the style file exists", async () => {
    await writeStyle();
    installHere();
    expect(await allowed()).toEqual([...brainRules(zaki), styleRule(zaki), peopleRule(zaki)]);
  });

  it("a session gets only the two brain rules while there is no style file, though the people folder exists", async () => {
    fs.mkdirSync(at("know-how", "style", "people"), { recursive: true });
    installHere();
    expect([await allowed(), logs]).toEqual([brainRules(zaki), []]);
  });

  it.each([
    ["style.md has a second hard link", () => fs.linkSync(at("know-how", "style.md"), path.join(tmp, "style-copy.md"))],
    ["style.md is a folder", () => {
      fs.rmSync(at("know-how", "style.md"));
      fs.mkdirSync(at("know-how", "style.md"));
    }],
  ])("a session gets only the two brain rules when %s", async (_name, arrange) => {
    await writeStyle();
    arrange();
    installHere();
    expect([await allowed(), logs]).toEqual([brainRules(zaki), []]);
  });

  it.each([
    ["the people folder is missing", () => fs.rmSync(at("know-how", "style", "people"), { recursive: true })],
    ["people is a file", () => {
      fs.rmSync(at("know-how", "style", "people"), { recursive: true });
      fs.writeFileSync(at("know-how", "style", "people"), "x");
    }],
  ])("a session gets the brain rules and the style file rule but no people rule when %s", async (_name, arrange) => {
    await writeStyle();
    arrange();
    installHere();
    expect(await allowed()).toEqual([...brainRules(zaki), styleRule(zaki)]);
  });

  it.each([
    ["style.md", 2],
    ["people", 3],
    ["know-how", 2],
  ] as const)("a check of %s that throws drops only the style rules it guards, keeping the brain rules", async (name, count) => {
    await writeStyle();
    installHere({ fs: { lstat: (p) => (path.basename(p) === name ? Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })) : fs.promises.lstat(p, { bigint: true })) } });
    expect((await allowed())?.length).toBe(count);
  });

  it.each<[string, Partial<FakeCreateRequest>]>([
    ["a session the plugin starts itself", { metadata: { "zaki-paseo": { plugin: "zaki-paseo", job: "compile" } } }],
    ["a session of another provider", { config: { ...fakeCreateRequest().config, provider: "codex" } }],
  ])("%s gets no rule with the style file present", async (_name, overrides) => {
    await writeStyle();
    installHere();
    expect(await create(overrides)).toEqual(await unchanged(overrides));
  });

  describe.runIf(POSIX)("links, and characters a Windows folder name cannot hold (POSIX)", () => {
    it.each([
      ["style.md is a link", () => linkOut("know-how", "style.md")],
      ["know-how is a link", () => linkOut("know-how")],
    ])("a session gets only the two brain rules when %s (POSIX)", async (_name, arrange) => {
      await writeStyle();
      arrange();
      installHere();
      expect([await allowed(), logs]).toEqual([brainRules(zaki), []]);
    });

    it.each([
      ["the people folder is a link", () => linkOut("know-how", "style", "people")],
      ["the style folder is a link", () => linkOut("know-how", "style")],
    ])("a session gets the brain rules and the style file rule but no people rule when %s (POSIX)", async (_name, arrange) => {
      await writeStyle();
      arrange();
      installHere();
      expect(await allowed()).toEqual([...brainRules(zaki), styleRule(zaki)]);
    });

    it("a Zaki folder whose real path holds a star gets no rule at all, the style file present (POSIX)", async () => {
      const odd = path.join(tmp, "Za*ki");
      makeZaki(odd);
      await writeStyle(odd);
      installHere({}, odd);
      expect(await create()).toEqual(await unchanged());
    });
  });
});
