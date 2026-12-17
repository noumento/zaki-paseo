// ONB-7 (BT-5/T-0115): the onboarding result is data. The outer shape refuses the whole file; each
// suggestion is checked alone and dropped alone. Every row holds one bad entry beside one good entry, so a
// row proves the bad one was dropped ALONE. Synthetic values only; expected values are typed out here.
import { describe, expect, it } from "vitest";
import { checkOnboardingResult, MAX_SOURCE_TITLE_CHARS, SUGGESTIONS_FILE } from "./onboarding-result";

const RUN_ID = "20261205T100000Z-00000001";
const OTHER_RUN_ID = "20261205T100100Z-00000001";
const DEFAULTS = ["person", "company", "project", "meeting", "topic", "decision"];

const SOURCE = { title: "Quote for the shop fit-out", url: "https://www.notion.so/2f1c03fd217f8000a1b2c3d4e5f60718" };
const CLIENT = {
  id: "client",
  heading: "Clients",
  description: "A business he does paid work for: what they asked for, what was agreed and what is due.",
  reason: "Pages in every period track work for named businesses, with quotes and follow-ups.",
  sources: [SOURCE],
};
const VENDOR = {
  id: "vendor",
  heading: "Vendors",
  description: "A supplier the business buys from.",
  reason: "Several pages track orders placed with suppliers.",
  sources: [{ title: "Orders November", url: "http://www.notion.so/3a" }],
};

const text = (value: unknown) => JSON.stringify(value);
const resultOf = (suggestions: unknown[], runId = RUN_ID) => text({ status: "finished", run_id: runId, suggestions });
const withField = (field: string, value: unknown) => ({ ...CLIENT, [field]: value });
const withSource = (source: unknown) => ({ ...CLIENT, sources: [source] });
const numbered = (n: number) => ({ ...VENDOR, id: `kind-${String.fromCharCode(96 + n)}`, heading: `Kind ${n}` });

describe("checkOnboardingResult", () => {
  it("checkOnboardingResult keeps every valid suggestion in the file's order when nothing fails", () => {
    expect(checkOnboardingResult(resultOf([CLIENT, VENDOR]), RUN_ID, DEFAULTS)).toEqual({ ok: true, kept: [CLIENT, VENDOR], dropped: 0 });
  });

  it("checkOnboardingResult keeps nothing and drops nothing for an empty list", () => {
    expect(checkOnboardingResult(resultOf([]), RUN_ID, DEFAULTS)).toEqual({ ok: true, kept: [], dropped: 0 });
  });

  it.each([
    ["an upper-case id", withField("id", "Client")],
    ["an id ending in a hyphen", withField("id", "client-")],
    ["a one-letter id", withField("id", "c")],
    ["a reserved id", withField("id", "index")],
    ["a Windows device name", withField("id", "con")],
    ["a default id", withField("id", "person")],
    ["a default id in another letter case", withField("id", "Person")],
    ["an id the taken list holds in another letter case", withField("id", "skipped-kind")],
    ["a heading with a line break", withField("heading", "Clients\nand more")],
    ["a heading of 41 characters", withField("heading", "h".repeat(41))],
    ["a blank heading", withField("heading", "   ")],
    ["a description of 201 characters", withField("description", "d".repeat(201))],
    ["a reason of 301 characters", withField("reason", "r".repeat(301))],
    ["a reason with a line break", withField("reason", "first\nsecond")],
    ["a reason with a bidirectional control", withField("reason", "safe ‮ txt.exe")],
    ["a heading with a bidirectional control", withField("heading", "Clients⁦")],
    ["no source", withField("sources", [])],
    ["six sources", withField("sources", [SOURCE, SOURCE, SOURCE, SOURCE, SOURCE, SOURCE])],
    ["a javascript: link", withSource({ ...SOURCE, url: "javascript:alert(1)" })],
    ["a data: link", withSource({ ...SOURCE, url: "data:text/html,hi" })],
    ["a link with a space", withSource({ ...SOURCE, url: "https://www.notion.so/a b" })],
    ["a link of 2001 characters", withSource({ ...SOURCE, url: "https://x.test/" + "a".repeat(2001 - 15) })],
    ["a source title of 201 characters", withSource({ ...SOURCE, title: "t".repeat(201) })],
    ["a source title with a line break", withSource({ ...SOURCE, title: "one\ntwo" })],
    ["a source title with a bidirectional control", withSource({ ...SOURCE, title: "one‏two" })],
    ["an extra key in a suggestion", { ...CLIENT, note: "x" }],
    ["an extra key in a source", withSource({ ...SOURCE, quote: "x" })],
    ["a missing reason", (({ reason: _r, ...rest }) => rest)(CLIENT)],
    ["a suggestion that is not an object", "client"],
  ])("checkOnboardingResult drops %s alone and keeps the other suggestion", (_name, bad) => {
    expect(checkOnboardingResult(resultOf([bad, VENDOR]), RUN_ID, [...DEFAULTS, "SKIPPED-KIND"])).toEqual({ ok: true, kept: [VENDOR], dropped: 1 });
  });

  it.each([
    ["a reason of exactly 300 characters", withField("reason", "r".repeat(300))],
    ["a heading of exactly 40 characters", withField("heading", "h".repeat(40))],
    ["five sources", withField("sources", [SOURCE, SOURCE, SOURCE, SOURCE, SOURCE])],
    ["a source title of exactly 200 characters", withSource({ ...SOURCE, title: "t".repeat(MAX_SOURCE_TITLE_CHARS) })],
    ["an upper-case https link", withSource({ ...SOURCE, url: "HTTPS://www.notion.so/2f1c" })],
  ])("checkOnboardingResult keeps a suggestion with %s", (_name, good) => {
    expect(checkOnboardingResult(resultOf([good]), RUN_ID, DEFAULTS)).toEqual({ ok: true, kept: [good], dropped: 0 });
  });

  it("checkOnboardingResult drops a second suggestion whose id repeats an earlier one in any letter case", () => {
    const again = { ...VENDOR, id: "client" };
    expect(checkOnboardingResult(resultOf([CLIENT, again]), RUN_ID, DEFAULTS)).toEqual({ ok: true, kept: [CLIENT], dropped: 1 });
  });

  it("checkOnboardingResult drops the seventh and later suggestions unchecked when a file lists eight", () => {
    const eight = [1, 2, 3, 4, 5, 6, 7, 8].map(numbered);
    expect(checkOnboardingResult(resultOf(eight), RUN_ID, DEFAULTS)).toEqual({ ok: true, kept: eight.slice(0, 6), dropped: 2 });
  });

  it("checkOnboardingResult does not keep a later suggestion in place of an invalid one among the first six", () => {
    const seven = [withField("id", "Bad"), ...[2, 3, 4, 5, 6, 7].map(numbered)];
    expect(checkOnboardingResult(resultOf(seven), RUN_ID, DEFAULTS)).toEqual({ ok: true, kept: [2, 3, 4, 5, 6].map(numbered), dropped: 2 });
  });

  it.each([
    ["text that is not JSON", "{ not json"],
    ["a list at the top", text([CLIENT])],
    ["a status other than finished", text({ status: "failed", run_id: RUN_ID, suggestions: [CLIENT] })],
    ["another run's id", resultOf([CLIENT], OTHER_RUN_ID)],
    ["a run id of the wrong shape", resultOf([CLIENT], "../x")],
    ["an extra top-level key", text({ status: "finished", run_id: RUN_ID, suggestions: [CLIENT], note: "x" })],
    ["no suggestions key", text({ status: "finished", run_id: RUN_ID })],
    ["suggestions that are not a list", text({ status: "finished", run_id: RUN_ID, suggestions: { 0: CLIENT } })],
  ])("checkOnboardingResult refuses the whole file for %s", (_name, file) => {
    expect(checkOnboardingResult(file, RUN_ID, DEFAULTS)).toEqual({ ok: false });
  });

  it("the suggestions file is named ontology-suggestions.json (TRD Part G defined terms)", () => {
    expect(SUGGESTIONS_FILE).toBe("ontology-suggestions.json");
  });
});
