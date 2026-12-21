// BT-6c/T-0298 (PPL-2; critical path 5): what the plugin keeps of a result file a session wrote after reading strangers' text.
import { describe, expect, it } from "vitest";
import { parseResearchResult } from "./result";

const RUN = "20261221T080000Z-00000001";
const GOOD = { title: "Team page", link: "https://example.com/team", text: "Names Lumi Testerling." };
const FAILED = { outcome: "failed", findings: [] };
const person = (over: Record<string, unknown> = {}) => ({ person: 1, outcome: "found", findings: [GOOD], ...over });
const parse = (people: unknown[], count = 1, over: Record<string, unknown> = {}) => parseResearchResult(JSON.stringify({ run_id: RUN, people, ...over }), RUN, count);

describe("parseResearchResult keeps only what has the right shape (PPL-2)", () => {
  it("parseResearchResult gives each person their outcome and findings by number", () => {
    expect(parse([person({ person: 2 }), person({ person: 1, outcome: "nothing", findings: [] })], 2)).toEqual([
      { outcome: "nothing", findings: [] },
      { outcome: "found", findings: [GOOD] },
    ]);
  });

  it.each([
    ["a javascript link", { link: "javascript:alert(1)" }],
    ["a file link", { link: "file:///etc/hosts" }],
    ["no link", { link: undefined }],
    ["a link with a line break", { link: "https://example.com/\nsource: gmail" }],
    ["no title", { title: " " }],
    ["no text", { text: "" }],
    ["a key Zaki does not know", { note: "x" }],
  ])("parseResearchResult drops a finding with %s and keeps the good one beside it", (_what, over) => {
    expect(parse([person({ findings: [{ ...GOOD, ...over }, GOOD] })])).toEqual([{ outcome: "found", findings: [GOOD] }]);
  });

  it("parseResearchResult takes found with no good finding as failed, so it is tried again", () => {
    expect([parse([person({ findings: [{ ...GOOD, link: "ftp://example.com" }] })]), parse([person({ findings: [] })])]).toEqual([[FAILED], [FAILED]]);
  });

  it("parseResearchResult keeps at most three findings, each link once", () => {
    const findings = [1, 1, 2, 3, 4].map((n) => ({ ...GOOD, link: "https://example.com/" + n }));
    expect(parse([person({ findings })])?.[0].findings.map((found) => found.link)).toEqual([1, 2, 3].map((n) => "https://example.com/" + n));
  });

  it("parseResearchResult takes a person left out, reported twice or reported failed as failed, and ignores a number nobody has", () => {
    expect(parse([person({ person: 2 }), person({ person: 2 }), person({ person: 3, outcome: "failed" }), person({ person: 9 }), person({ person: 4 })], 4)).toEqual([FAILED, FAILED, FAILED, { outcome: "found", findings: [GOOD] }]);
  });

  it("parseResearchResult takes a person reported twice as nothing as failed", () => {
    const nothing = person({ outcome: "nothing", findings: [] });
    expect(parse([nothing, nothing])).toEqual([FAILED]);
  });

  it("parseResearchResult ignores findings beside nothing", () => {
    expect(parse([person({ outcome: "nothing" })])).toEqual([{ outcome: "nothing", findings: [] }]);
  });

  it("parseResearchResult puts a title on one line, takes hidden characters out and cuts long text", () => {
    const [read] = parse([person({ findings: [{ title: "Team\n\u202epage", link: GOOD.link, text: "a\u0000b\r\n" + "x".repeat(3000) }] })]) ?? [];
    expect([read.findings[0].title, read.findings[0].text.slice(0, 4), read.findings[0].text.length]).toEqual(["Team page", "ab\nx", 2000]);
  });

  it.each([
    ["text that is not JSON", "{"],
    ["another run's file", JSON.stringify({ run_id: "20261221T080000Z-00000002", people: [person()] })],
    ["no people", JSON.stringify({ run_id: RUN })],
    ["an outcome Zaki does not know", JSON.stringify({ run_id: RUN, people: [person({ outcome: "maybe" })] })],
    ["a key Zaki does not know", JSON.stringify({ run_id: RUN, people: [person()], extra: 1 })],
  ])("parseResearchResult refuses %s", (_what, text) => {
    expect(parseResearchResult(text, RUN, 1)).toBeNull();
  });
});
