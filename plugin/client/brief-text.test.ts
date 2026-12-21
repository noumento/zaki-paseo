// BT-6c/T-0297 (UI-29): a brief's text and links. Outsiders wrote what a brief is made from, so the attacks matter most:
// nothing becomes a link but a checked target, and the host shown is the host opened.
import { describe, expect, it } from "vitest";
import { keptTarget, safeText } from "../server/meetings/links";
import { briefLines, linkTarget, type Piece, shownHost } from "./brief-text";

const pieces = (text: string) => briefLines(text).flatMap((line) => line.pieces);
const links = (text: string) => pieces(text).filter((piece) => piece.kind === "link");
const words = (list: Piece[]) => list.map((piece) => (piece.kind === "link" ? piece.label : piece.text)).join("");
const plain = (text: string) => [{ kind: "text", text, bold: false }];

// [arm, address, host shown, or null when it is not opened]
const HOSTS: [string, string, string | null][] = [
  ["a plain address", "https://docs.example.com/q4", "docs.example.com"],
  ["no path", "https://example.com", "example.com"],
  ["a query straight after the host", "https://example.com?q=1", "example.com"],
  ["a fragment straight after the host", "https://example.com#top", "example.com"],
  ["upper case", "HTTPS://Docs.EXAMPLE.com/A", "docs.example.com"],
  ["a port", "http://example.com:8080/x", "example.com:8080"],
  ["a trailing dot", "https://example.com./x", "example.com."],
  ["an xn-- host", "https://xn--mnchen-3ya.example/x", "xn--mnchen-3ya.example"],
  ["an at sign in the path", "https://example.com/@tom", "example.com"],
  ["a full IP address", "http://192.168.1.20/x", "192.168.1.20"],
  ["a name before the host", "https://bank.example@evil.example/x", null],
  ["a name and password before the host", "https://bank.example:pw@evil.example/x", null],
  ["a backslash ending the host", "https://evil.example\\@bank.example/x", null],
  ["a backslash in the path", "https://example.com/a\\b", null],
  ["letters a browser rewrites", "https://b\u0430nk.example/x", null],
  ["a full-width dot", "https://evil\uff0eexample/x", null],
  ["a percent-encoded host", "https://%65vil.example/x", null],
  ["a number read as an IP address", "http://2130706433/x", null],
  ["a hex IP address", "http://0x7f.1/x", null],
  ["a whole hex IP address", "http://0x7f000001/x", null],
  ["a short IP address", "http://127.1/x", null],
  ["an octal IP address", "http://0177.0.0.1/x", null],
  ["an IP address with a trailing dot", "http://127.0.0.1./x", null],
  ["a port out of range", "https://example.com:70000/x", null],
  ["a port with a leading zero", "https://example.com:080/x", null],
  ["words for a port", "https://example.com:x@evil.example", null],
  ["an IPv6 address", "http://[::1]/x", null],
  ["an empty label", "https://a..example/x", null],
];

describe("shownHost", () => {
  it.each(HOSTS)("shownHost for %s", (_arm, url, host) => {
    expect(shownHost(url)).toBe(host);
  });

  it("every host shown is the host Node's own address parser opens", () => {
    const shown = HOSTS.filter(([, , host]) => host !== null);
    expect([shown.length, shown.map(([, url]) => new URL(url).host)]).toEqual([10, shown.map(([, , host]) => host)]);
  });
});

describe("linkTarget", () => {
  it("linkTarget leads to a brain page, a project page or a web address, each with its words", () => {
    expect([linkTarget("wiki/person/priya-shah.md"), linkTarget("projects/berlin-trip/pages/Notes/plan.md"), linkTarget("https://docs.example.com/q4")]).toEqual([
      { kind: "brain", type: "person", name: "priya-shah.md", where: "your brain" },
      { kind: "page", slug: "berlin-trip", path: "Notes/plan.md", where: "project page" },
      { kind: "web", url: "https://docs.example.com/q4", where: "docs.example.com" },
    ]);
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,x",
    "file:///etc/hosts",
    "mailto:a@example.com",
    "//evil.example/x",
    "wiki/../state/tasks.md",
    "wiki/person/../../CLAUDE.md",
    "wiki/person/claude.md",
    "wiki/person/a/b.md",
    "projects/berlin-trip/pages/../../../x.md",
    "projects/berlin-trip/project.md",
    "/Users/x/Zaki/wiki/person/a.md",
    "https://bank.example@evil.example/x",
    "https:///evil.example",
    "",
  ])("linkTarget leads nowhere for %j", (target) => {
    expect(linkTarget(target)).toEqual({ kind: "none" });
  });
});

describe("briefLines", () => {
  it("briefLines reads bullets, numbers, indents and plain lines, and leaves empty lines out", () => {
    expect(briefLines("Intro\r\n\r\n- one\n  * two\n12) three\n\t\t\t\t\t+ deep").map((line) => [line.marker, line.depth, words(line.pieces)])).toEqual([
      [null, 0, "Intro"],
      ["•", 0, "one"],
      ["•", 1, "two"],
      ["12.", 0, "three"],
      ["•", 3, "deep"],
    ]);
  });

  it("briefLines keeps a line that only looks like a bullet as written", () => {
    expect(briefLines("-5 degrees\n2026.5 total").map((line) => [line.marker, words(line.pieces)])).toEqual([[null, "-5 degrees"], [null, "2026.5 total"]]);
  });

  it("briefLines reads bold, and shows a mark with no partner as written", () => {
    expect([pieces("a **b c** d"), pieces("5 ** 3")]).toEqual([[{ kind: "text", text: "a ", bold: false }, { kind: "text", text: "b c", bold: true }, { kind: "text", text: " d", bold: false }], plain("5 ** 3")]);
  });

  it("briefLines takes off the backslashes the store added", () => {
    expect(pieces("Room \\[4\\] \\<b\\> a\\@example.com ftp\\://x \\`code\\` \\\\ \\!")).toEqual(plain("Room [4] <b> a@example.com ftp://x `code` \\ !"));
  });

  it("briefLines reads a stored link and an unwrapped one, with its label unescaped", () => {
    expect(links("[Q4 \\[draft\\]](<https://docs.example.com/q(4)>) and [Priya](wiki/person/priya-shah.md)")).toEqual([
      { kind: "link", label: "Q4 [draft]", target: { kind: "web", url: "https://docs.example.com/q(4)", where: "docs.example.com" } },
      { kind: "link", label: "Priya", target: { kind: "brain", type: "person", name: "priya-shah.md", where: "your brain" } },
    ]);
  });

  it("briefLines keeps a label's marks that make nothing bold", () => {
    expect(links("[2**10 rows](<https://docs.example.com/a>) [****](<https://docs.example.com/b>)").map((piece) => piece.kind === "link" && piece.label)).toEqual(["2**10 rows", "****"]);
  });

  it("briefLines never pairs a bold mark with one inside a link", () => {
    expect(pieces("5 ** 3 [**Q4** plan](<https://docs.example.com/a**b>) today").map((piece) => (piece.kind === "link" ? piece.label : [piece.text, piece.bold]))).toEqual([["5 ** 3 ", false], "Q4 plan", [" today", false]]);
  });

  it("briefLines leaves bold marks out of a link's label", () => {
    expect(links("[**Q4** draft](<https://docs.example.com/q4>)").map((piece) => piece.kind === "link" && piece.label)).toEqual(["Q4 draft"]);
  });

  it.each([
    ["an image", "![t](https://track.example/p.png)", "!t (https://track.example/p.png)"],
    ["an image with a wrapped address", "![t](<https://track.example/p.png>)", "!t (https://track.example/p.png)"],
    ["an HTML image", '<img src="https://track.example/p.png">', '<img src="https://track.example/p.png">'],
    ["an HTML link", '<a href="https://evil.example">x</a>', '<a href="https://evil.example">x</a>'],
    ["an address in angle brackets", "<https://evil.example>", "<https://evil.example>"],
    ["a bare address", "see https://evil.example/x", "see https://evil.example/x"],
    ["a reference link", "[x][r]", "[x][r]"],
    ["a script link", "[x](javascript:alert(1))", "[x](javascript:alert(1))"],
    ["a wrapped script link", "[x](<javascript:alert(1)>)", "x (javascript:alert(1))"],
    ["a link whose host cannot be shown", "[Bank](<https://bank.example@evil.example/x>)", "Bank (https://bank.example@evil.example/x)"],
    ["a file path", "[x](</etc/hosts>)", "x (/etc/hosts)"],
    ["an escaped link", "\\[x\\](https://evil.example)", "[x](https://evil.example)"],
    ["a heading and a rule", "# Title", "# Title"],
  ])("briefLines makes no link of %s and shows it as text", (_arm, text, shown) => {
    expect(pieces(text)).toEqual(plain(shown));
  });

  it("briefLines keeps the mark before a link the store kept from an image", () => {
    expect(pieces("\\![t](<https://docs.example.com/p.png>)").map((piece) => piece.kind)).toEqual(["text", "link"]);
  });

  it("briefLines ends, and makes no link, on long text made to slow a parser", () => {
    const bits = ["[", "[a", "[a]", "![", "[a](<", "\\"];
    expect(bits.map((bit) => links(bit.repeat(Math.floor(12_000 / bit.length))).length)).toEqual(bits.map(() => 0));
  });
});

const PLAN = "https://docs.example.com/plan";

describe("briefLines on what the store's own safeText writes", () => {
  /** The text as a brief keeps it when every one of these link targets was found usable. */
  const stored = (text: string, ...targets: string[]) => safeText(text, new Set(targets.map((target) => keptTarget(target) ?? "")));

  it("a kept link opens the address the store kept, and its label and the text around it read as written", () => {
    const written = "**Owner:** Ana, 10:05 [Plan: a@example.com!](<" + PLAN + "/q(4)>) \\ <b> `v2` [r] and [Ana](wiki/person/ana-cole.md)";
    expect(pieces(stored(written, PLAN + "/q(4)", "wiki/person/ana-cole.md"))).toEqual([
        { kind: "text", text: "Owner:", bold: true },
        { kind: "text", text: " Ana, 10:05 ", bold: false },
        { kind: "link", label: "Plan: a@example.com!", target: { kind: "web", url: PLAN + "/q(4)", where: "docs.example.com" } },
        { kind: "text", text: " \\ <b> `v2` [r] and ", bold: false },
        { kind: "link", label: "Ana", target: { kind: "brain", type: "person", name: "ana-cole.md", where: "your brain" } },
    ]);
  });

  it.each([
    ["in a query", PLAN + "?a&num;b", PLAN + "?a%26num;b"],
    ["beside a plain one", PLAN + "?a=1&b=2&#64;c", PLAN + "?a=1&b=2%26#64;c"],
  ])("an & that starts a character reference %s opens as %%26", (_arm, given, url) => {
    expect(pieces(stored("[Plan](" + given + ")", given))).toEqual([{ kind: "link", label: "Plan", target: { kind: "web", url, where: "docs.example.com" } }]);
  });

  it("a character reference that would change the host is no link, and shows as the store kept it", () => {
    const given = "https://bank.example&#64;evil.example/x";
    expect(pieces(stored("[Bank](" + given + ")", given))).toEqual(plain("Bank (https://bank.example%26#64;evil.example/x)"));
  });

  it.each([
    ["a link the store did not keep", "[x](https://evil.example/x)"],
    ["a script link", "[x](javascript:alert(1))"],
    ["an image", "![x](https://track.example/p.png)"],
    ["raw HTML", '<img src="https://track.example/p.png">'],
    ["an escaped bracket", "\\[x](https://evil.example/x)"],
    ["a heading", "# Title"],
    ["a code fence", "~~~ js"],
  ])("%s is shown letter for letter as it was written", (_arm, text) => {
    expect(pieces(stored(text, PLAN))).toEqual(plain(text));
  });

  it("an image of a kept address is a mark and a link, never an image", () => {
    expect(pieces(stored("![x](" + PLAN + ")", PLAN))).toEqual([...plain("!"), { kind: "link", label: "x", target: { kind: "web", url: PLAN, where: "docs.example.com" } }]);
  });
});
