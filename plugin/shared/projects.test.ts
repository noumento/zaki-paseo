// PRJ-1, PRJ-2 (BT-4/T-0097): the slug shape, the slug maker and the project file.
import { describe, expect, it } from "vitest";
import {
  cleanProjectTitle,
  makeSlug,
  overviewPageText,
  parseProjectFile,
  type ProjectFile,
  ProjectSlugSchema,
  ProposalIdSchema,
  serializeProjectFile,
} from "./projects";

const GENERAL: ProjectFile = {
  title: "General",
  slug: "general",
  status: "active",
  created: "2026-12-04T10:00:00.000Z",
  updated: "2026-12-04T10:00:00.000Z",
  workspace: null,
};

describe("ProjectSlugSchema (PRJ-1)", () => {
  it.each([["a"], ["general"], ["q3-launch"], ["a1-b2-c3"], ["x".repeat(40)]])("ProjectSlugSchema accepts %s", (slug) => {
    expect(ProjectSlugSchema.safeParse(slug).success).toBe(true);
  });

  it.each([
    [""],
    [".."],
    ["a/b"],
    ["a\\b"],
    ["General"],
    ["abc-"],
    ["-abc"],
    ["a--b"],
    ["a b"],
    ["x".repeat(41)],
    ["café"],
  ])("ProjectSlugSchema refuses %j", (slug) => {
    expect(ProjectSlugSchema.safeParse(slug).success).toBe(false);
  });
});

describe("ProposalIdSchema (PRJ-4)", () => {
  it("ProposalIdSchema accepts p- then 12 hex characters and refuses other shapes", () => {
    expect(["p-0123456789ab", "p-0123456789AB", "t-0123456789ab", "p-0123456789a", "../p-0123456789ab"].map((v) => ProposalIdSchema.safeParse(v).success)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("makeSlug (PRJ-1)", () => {
  it.each([
    ["Q3 Launch", "q3-launch"],
    ["  Hello,   World!  ", "hello-world"],
    ["ACME / Sales -- 2027", "acme-sales-2027"],
    ["مشروع جديد", "project"],
    ["🚀 Rocket 🚀 plan", "rocket-plan"],
    ["🚀🚀", "project"],
    ["!!! ... ???", "project"],
    ["Café Ünïcode", "caf-n-code"],
  ])("makeSlug turns %j into %j when nothing is taken", (title, slug) => {
    expect(makeSlug(title, [])).toBe(slug);
  });

  it("makeSlug cuts a 60-character title at 40 characters with no trailing hyphen", () => {
    const title = "abcdefghij abcdefghij abcdefghij abcdef ghijk abcdefghij abc"; // the 40th character is a space
    expect(title.length).toBe(60);
    expect(makeSlug(title, [])).toBe("abcdefghij-abcdefghij-abcdefghij-abcdef");
  });

  it("makeSlug adds -2 when the slug is taken by a folder in another letter case", () => {
    expect(makeSlug("General", ["GENERAL"])).toBe("general-2");
  });

  it("makeSlug adds -3 when the slug and its -2 are both taken", () => {
    expect(makeSlug("Plan", ["plan", "Plan-2"])).toBe("plan-3");
  });

  it("makeSlug gives a title with nothing usable the slug project, with a suffix when project is taken", () => {
    expect([makeSlug("مشروع", ["project"]), makeSlug("مشروع", [])]).toEqual(["project-2", "project"]);
  });

  it("makeSlug keeps a suffixed slug within 40 characters by cutting the title part", () => {
    const long = "x".repeat(40);
    const slug = makeSlug(long, [long]);
    expect([slug, slug.length]).toEqual(["x".repeat(38) + "-2", 40]);
  });

  it("makeSlug never leaves a hyphen before the suffix when the cut lands on one", () => {
    const base = "a".repeat(36) + "-bbb"; // 40 characters; cut to 38 ends in "-b"
    expect(makeSlug(base, [base])).toBe("a".repeat(36) + "-b-2");
    const edge = "a".repeat(37) + "-bb"; // cut to 38 ends in a hyphen, which is trimmed
    expect(makeSlug(edge, [edge])).toBe("a".repeat(37) + "-2");
  });

  it("makeSlug always returns a slug the schema accepts", () => {
    const titles = ["", "-", "A", "مشروع", "x".repeat(200), "a-".repeat(30), "Z".repeat(40)];
    expect(titles.map((t) => ProjectSlugSchema.safeParse(makeSlug(t, [makeSlug(t, [])])).success)).toEqual(titles.map(() => true));
  });
});

describe("cleanProjectTitle (PRJ-1)", () => {
  it.each([
    ["  Q3   launch ", "Q3 launch"],
    ["Line one\nline two", "Line one line two"],
    ["مشروع جديد", "مشروع جديد"],
  ])("cleanProjectTitle turns %j into %j", (text, title) => {
    expect(cleanProjectTitle(text)).toBe(title);
  });

  it.each([[""], ["   "], ["x".repeat(61)], ["bell\u0007"]])("cleanProjectTitle refuses %j", (text) => {
    expect(cleanProjectTitle(text)).toBeNull();
  });

  it("cleanProjectTitle accepts a title of exactly 60 characters", () => {
    expect(cleanProjectTitle("y".repeat(60))).toBe("y".repeat(60));
  });
});

describe("the project file (PRJ-1, PRJ-2)", () => {
  it("serializeProjectFile writes the six fields as JSON that parseProjectFile reads back", () => {
    const text = serializeProjectFile(GENERAL);
    expect([Object.keys(JSON.parse(text)), parseProjectFile(text)]).toEqual([
      ["title", "slug", "status", "created", "updated", "workspace"],
      { ok: true, project: GENERAL },
    ]);
  });

  it("parseProjectFile reads a file with CRLF line endings", () => {
    expect(parseProjectFile(serializeProjectFile(GENERAL).replace(/\n/g, "\r\n"))).toEqual({ ok: true, project: GENERAL });
  });

  it.each([
    ["not JSON", "{"],
    ["an extra key", JSON.stringify({ ...GENERAL, extra: 1 })],
    ["a missing key", JSON.stringify({ ...GENERAL, workspace: undefined })],
    ["a bad status", JSON.stringify({ ...GENERAL, status: "deleted" })],
    ["a bad slug", JSON.stringify({ ...GENERAL, slug: "../x" })],
    ["a two-line title", JSON.stringify({ ...GENERAL, title: "a\nb" })],
    ["an array", "[]"],
  ])("parseProjectFile refuses %s", (_, text) => {
    expect(parseProjectFile(text)).toEqual({ ok: false });
  });

  it("serializeProjectFile throws on an invalid project", () => {
    expect(() => serializeProjectFile({ ...GENERAL, slug: "Bad" })).toThrow();
  });

  it("overviewPageText opens the page with the project title as its heading", () => {
    expect(overviewPageText("Q3 launch")).toBe("# Q3 launch\n");
  });
});
