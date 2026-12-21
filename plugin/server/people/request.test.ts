// BT-6c/T-0298 (PPL-2; critical paths 3, 4 and 5): what the people-research session is given. Its whole request is
// searched for every private value, with a control that the same search finds the two values it may carry.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { zakiSettingsSchema } from "../../shared/settings";
import { RESEARCH_SYSTEM_PROMPT } from "../templates/research-skill";
import { buildResearchRequest, type ResearchRequestInput } from "./request";

const RUN = "20261221T080000Z-00000001";
const ROOT = path.parse(process.cwd()).root;
const ZAKI = path.join(ROOT, "synthetic", "Zaki");
const CWD = path.join(ROOT, "synthetic", "AppData", "zaki-paseo", "research-runs", RUN);
const SETTINGS = zakiSettingsSchema.parse({ models: { prep: "claude/claude-opus-5-5" } });
const PEOPLE = [
  { name: "Lumi Testerling", domain: "example.com" },
  { name: "Ada Sample", domain: "example.org" },
];
const build = (over: Partial<ResearchRequestInput> = {}) => buildResearchRequest({ settings: SETTINGS, runId: RUN, people: PEOPLE, zakiFolder: ZAKI, cwd: CWD, env: {}, ...over });

describe("buildResearchRequest (PPL-2)", () => {
  it("buildResearchRequest is a background session in its own folder, with the names, the domains and nothing else", () => {
    expect(build()).toEqual({
      ok: true,
      request: {
        cwd: CWD,
        title: "Zaki people research",
        background: true,
        prompt: [
          "Look up these people on the public web, with these values.",
          "run_id: " + RUN,
          "result_file: " + path.join(CWD, "result.json"),
          "people:",
          '{"person":1,"name":"Lumi Testerling","email_domain":"example.com"}',
          '{"person":2,"name":"Ada Sample","email_domain":"example.org"}',
        ].join("\n"),
        config: { provider: "claude/claude-opus-5-5", modeId: "default", systemPrompt: RESEARCH_SYSTEM_PROMPT },
        metadata: { "zaki-paseo": { plugin: "zaki-paseo", job: "people-research", runId: RUN } },
      },
    });
  });

  it("buildResearchRequest never carries an address or any other field a caller's object holds", () => {
    const person = { ...PEOPLE[0], email: "uniquelocalpart77@example.com", title: "Secret merger", description: "Private words", company: "Hidden Co" };
    const text = JSON.stringify(build({ people: [person] }));
    expect(["Lumi Testerling", "example.com", "uniquelocalpart77", "Secret merger", "Private words", "Hidden Co", ZAKI].map((value) => text.includes(value))).toEqual([true, true, false, false, false, false, false]);
  });

  it.each([
    ["an address as the name", [{ name: "lumi.t@example.com", domain: "example.com" }]],
    ["an address as the domain", [{ name: "Lumi Testerling", domain: "lumi.t@example.com" }]],
    ["a name in the invite's form", [{ name: "Testerling, Lumi", domain: "example.com" }]],
    ["a line break in the name", [{ name: "Lumi\nTesterling", domain: "example.com" }]],
    ["a free mail domain", [{ name: "Lumi Testerling", domain: "gmail.com" }]],
    ["nobody", []],
    ["six people", Array.from({ length: 6 }, () => PEOPLE[0])],
  ])("buildResearchRequest refuses %s", (_why, people) => {
    expect(build({ people })).toEqual({ ok: false, message: "The people Zaki was given to look up are not valid." });
  });

  it("buildResearchRequest refuses while an API key is set, and never names its value", () => {
    const result = build({ env: { ANTHROPIC_API_KEY: "synthetic-value" } });
    expect([result.ok, JSON.stringify(result).includes("ANTHROPIC_API_KEY"), JSON.stringify(result).includes("synthetic-value")]).toEqual([false, true, false]);
  });

  it.each([
    ["a run id of the wrong shape", { runId: "x" }, "The run id is not valid."],
    ["a relative work folder", { cwd: "runs" }, "Zaki's work folder must be an absolute path."],
    ["a work folder inside the Zaki folder", { cwd: path.join(ZAKI, "runs") }, "Zaki's work folder must be outside the Zaki folder."],
    ["a Zaki folder inside the work folder", { zakiFolder: path.join(CWD, "Zaki") }, "Zaki's work folder must be outside the Zaki folder."],
    ["a work folder with a line break", { cwd: CWD + "\nx" }, "Zaki's work folder's path holds a character Zaki cannot put in a prompt."],
  ])("buildResearchRequest refuses %s", (_why, over, message) => {
    expect(build(over)).toEqual({ ok: false, message });
  });
});
