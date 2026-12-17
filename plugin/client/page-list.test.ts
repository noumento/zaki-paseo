// BT-5e/T-0184 (PG-13, PG-2, PG-3): the page list beside the editor, the New page name and its create, and where the
// list sits. Plain functions in Node; what the tab draws is proved by the walk.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isPageName } from "../shared/page-names";
import { createUntitledPage, type CreateInput, LIST_FAILED_LINE, listColumnStyle, listFrom, newPageName, pageListPlacement, pageListRows, sendCreate } from "./page-list";
import { TAB_NOT_CONFIRMED_LINE } from "./page-preview";
import { pageAnswerLine, type TreeEntry } from "./project-labels";
import { UNREACHABLE_LINE } from "./failure-lines";

const TIME = "2026-12-08T00:00:00.000Z";
const page = (path: string): TreeEntry => ({ kind: "page", path, size: 1, modified: TIME });
const folder = (path: string): TreeEntry => ({ kind: "folder", path, modified: TIME });

describe("newPageName picks the first free Untitled name at the top of the pages folder (PG-13)", () => {
  it("an empty tree gives Untitled", () => {
    expect(newPageName([])).toBe("Untitled.md");
  });

  it("Untitled and untitled 2 taken gives Untitled 3, letter case ignored", () => {
    expect(newPageName([page("Untitled.md"), page("untitled 2.md"), page("other.md")])).toBe("Untitled 3.md");
  });

  it("a folder named Untitled does not count as a page", () => {
    expect(newPageName([folder("Untitled"), page("other.md")])).toBe("Untitled.md");
  });

  it("a page named Untitled inside a folder does not take the name at the top", () => {
    expect(newPageName([folder("Notes"), page("Notes/Untitled.md"), page("Notes/Untitled 2.md")])).toBe("Untitled.md");
  });

  it("a top-level folder named Untitled.md does take the name, since the disk holds it", () => {
    expect(newPageName([folder("Untitled.md")])).toBe("Untitled 2.md");
  });

  it("a gap is filled: Untitled and Untitled 3 taken gives Untitled 2", () => {
    expect(newPageName([page("Untitled.md"), page("Untitled 3.md")])).toBe("Untitled 2.md");
  });

  it("the server's fold is used: UNTITLED in capitals takes the name", () => {
    expect(newPageName([page("UNTITLED.md")])).toBe("Untitled 2.md");
  });

  it("a name the caller says is also taken is skipped", () => {
    expect([newPageName([page("Untitled.md")], ["Untitled 2.md"]), newPageName([], ["untitled.md"])]).toEqual(["Untitled 3.md", "Untitled 2.md"]);
  });

  it("every name it gives passes the page-name check the create call runs", () => {
    const taken: TreeEntry[] = [];
    const names: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const name = newPageName(taken);
      names.push(name);
      taken.push(page(name));
    }
    expect([names.length, new Set(names).size, names.filter((name) => !isPageName(name)), names[11]]).toEqual([12, 12, [], "Untitled 12.md"]);
  });
});

type Call = CreateInput;
/** A recording create call whose answers are given in order; past them it throws, so a third call fails the test. */
function creating(...answers: unknown[]) {
  const calls: Call[] = [];
  const create = async (input: CreateInput) => {
    calls.push(input);
    if (calls.length > answers.length) throw new Error("a create call this test did not expect");
    const answer = answers[calls.length - 1];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { calls, create };
}
function newPageDeps(...answers: unknown[]) {
  const { calls, create } = creating(...answers);
  const opened: string[] = [];
  return {
    calls,
    opened,
    deps: {
      create,
      open: async (path: string) => {
        opened.push(path);
        return { ok: true as const };
      },
    },
  };
}
const made = (path: string) => ({ ok: true, path });
const TAKEN = { ok: false, reason: "exists" };

describe("New page creates one empty page at the top of the project's pages folder and opens it (PG-13, PG-2)", () => {
  it("sends exactly the slug, the top folder, the chosen name and empty text, then opens the answered page", async () => {
    const { calls, opened, deps } = newPageDeps(made("Untitled 2.md"));
    const result = await createUntitledPage(deps, "q3", [page("Untitled.md")]);
    expect([result, calls, opened]).toEqual([{ ok: true, path: "Untitled 2.md" }, [{ slug: "q3", folder: "", name: "Untitled 2.md", text: "" }], ["Untitled 2.md"]]);
  });

  it("a create refused as taken tries the next free name once, and opens that", async () => {
    const { calls, opened, deps } = newPageDeps(TAKEN, made("Untitled 2.md"));
    const result = await createUntitledPage(deps, "q3", []);
    expect([result, calls.map((call) => call.name), opened]).toEqual([{ ok: true, path: "Untitled 2.md" }, ["Untitled.md", "Untitled 2.md"], ["Untitled 2.md"]]);
  });

  it("the retry counts the refused name as taken on top of the tree", async () => {
    const { calls, deps } = newPageDeps(TAKEN, made("Untitled 4.md"));
    await createUntitledPage(deps, "q3", [page("Untitled.md"), page("Untitled 2.md")]);
    expect(calls.map((call) => call.name)).toEqual(["Untitled 3.md", "Untitled 4.md"]);
  });

  it("a second refusal as taken shows the refusal sentence, asks no third time and opens nothing", async () => {
    const { calls, opened, deps } = newPageDeps(TAKEN, TAKEN);
    const result = await createUntitledPage(deps, "q3", []);
    expect([result, calls.length, opened]).toEqual([{ ok: false, line: pageAnswerLine({ ok: false, reason: "exists" }) }, 2, []]);
  });

  it.each([
    ["the project is archived", { ok: false, reason: "project-archived" }],
    ["the folder cannot be read", { ok: false, reason: "unreadable", code: "EACCES" }],
  ])("a refusal other than taken (%s) shows its sentence with no retry", async (_name, answer) => {
    const { calls, opened, deps } = newPageDeps(answer);
    const result = await createUntitledPage(deps, "q3", []);
    expect([result, calls.length, opened]).toEqual([{ ok: false, line: pageAnswerLine(answer as never) }, 1, []]);
  });

  it("a create that throws shows the unreachable sentence and opens nothing", async () => {
    const { calls, opened, deps } = newPageDeps(new Error("socket closed"));
    const result = await createUntitledPage(deps, "q3", []);
    expect([result, calls.length, opened]).toEqual([{ ok: false, line: UNREACHABLE_LINE }, 1, []]);
  });

  it.each([
    ["another name", made("Other.md")],
    ["the name inside a folder", made("Notes/Untitled.md")],
    ["the name in other letter case", made("untitled.md")],
  ])("an answer naming %s opens nothing and says the page was not confirmed", async (_name, answer) => {
    const { opened, deps } = newPageDeps(answer);
    const result = await createUntitledPage(deps, "q3", []);
    expect([result, opened]).toEqual([{ ok: false, line: TAB_NOT_CONFIRMED_LINE }, []]);
  });

  it.each([
    ["a path outside the pages folder", { ok: true, path: "../x.md" }],
    ["the sent name with a field the call does not answer", { ok: true, path: "Untitled.md", extra: "x" }],
  ])("an answer that does not parse (%s) opens nothing", async (_name, answer) => {
    const { opened, deps } = newPageDeps(answer);
    const result = await createUntitledPage(deps, "q3", []);
    expect([result, opened]).toEqual([{ ok: false, line: TAB_NOT_CONFIRMED_LINE }, []]);
  });

  it("the open's own sentence is shown when the made page cannot be opened", async () => {
    const { calls, create } = creating(made("Untitled.md"));
    const result = await createUntitledPage({ create, open: async () => ({ ok: false, line: "not opened" }) }, "q3", []);
    expect([result, calls.length]).toEqual([{ ok: false, line: "not opened" }, 1]);
  });
});

describe("sendCreate checks the name with isPageName before anything is sent (PG-2)", () => {
  it.each([["CLAUDE.md"], ["a/b.md"], ["Untitled"], ["../Untitled.md"], [""]])("%s is refused with no call", async (name) => {
    const { calls, create } = creating(made(name));
    const result = await sendCreate(create, "q3", name);
    expect([result, calls]).toEqual([{ kind: "refused", line: pageAnswerLine({ ok: false, reason: "invalid-name" }) }, []]);
  });

  it("a page name is sent at the top of the folder with empty text (control)", async () => {
    const { calls, create } = creating(made("Untitled.md"));
    const result = await sendCreate(create, "q3", "Untitled.md");
    expect([result, calls]).toEqual([{ kind: "made", path: "Untitled.md" }, [{ slug: "q3", folder: "", name: "Untitled.md", text: "" }]]);
  });
});

describe("pageListRows: the project's pages with folders as in the Projects tab, the open page marked (PG-13)", () => {
  it("a page in a folder shows under it, one level in, and the open page is marked by its exact path", () => {
    const rows = pageListRows([page("Overview.md"), folder("Diligence notes"), page("Diligence notes/Financials.md"), page("notes.md"), page("Notes.md")], "notes.md");
    expect(rows).toEqual([
      { kind: "folder", path: "Diligence notes", name: "Diligence notes", depth: 0 },
      { kind: "page", path: "Diligence notes/Financials.md", name: "Financials", depth: 1, open: false },
      { kind: "page", path: "Notes.md", name: "Notes", depth: 0, open: false },
      { kind: "page", path: "notes.md", name: "notes", depth: 0, open: true },
      { kind: "page", path: "Overview.md", name: "Overview", depth: 0, open: false },
    ]);
  });

  it("the open page inside a folder is marked and its namesake in another folder is not", () => {
    const rows = pageListRows([folder("Team A"), page("Team A/Plan.md"), folder("Team B"), page("Team B/Plan.md")], "Team A/Plan.md");
    expect(rows.filter((row) => row.kind === "page").map((row) => [row.path, row.kind === "page" && row.open])).toEqual([
      ["Team A/Plan.md", true],
      ["Team B/Plan.md", false],
    ]);
  });

  it("a folder the tree does not name still shows above its page", () => {
    expect(pageListRows([page("A/B/c.md")], "x.md").map((row) => [row.kind, row.name, row.depth])).toEqual([
      ["folder", "A", 0],
      ["folder", "B", 1],
      ["page", "c", 2],
    ]);
  });

  it("no row is marked when the open page is not in the list", () => {
    expect(pageListRows([page("a.md"), page("b.md")], "c.md").map((row) => [row.path, row.kind === "page" && row.open])).toEqual([
      ["a.md", false],
      ["b.md", false],
    ]);
  });
});

describe("pageListPlacement: behind a Pages button on a narrow window (PG-13, PG-3)", () => {
  it("720 px is beside, 719 px is behind the button", () => {
    expect([pageListPlacement(720, true), pageListPlacement(719, false)]).toEqual(["beside", "behind-button"]);
  });

  it("before a width is measured, Paseo's compact layout decides", () => {
    expect([pageListPlacement(null, true), pageListPlacement(null, false)]).toEqual(["behind-button", "beside"]);
  });
});

// T-0184 walk (2026-12-09): in the react-native-web of Paseo's desktop bundle a ScrollView's base style has flexGrow 1 and
// flexShrink 1, and a style passed to it overrides only the keys it names, so a width alone let the list grow to half
// the tab beside the editor. Each placement's whole style is pinned, so an added flex key fails too (walk-fix rt1 S2).
describe("listColumnStyle: the list column's own size (PG-13 walk fix)", () => {
  it("beside the editor the list is a fixed 210 px column that neither grows nor shrinks", () => {
    expect(listColumnStyle("beside", "BORDER")).toStrictEqual({ flexGrow: 0, flexShrink: 0, flexBasis: 210, width: 210, borderRightWidth: 1, borderColor: "BORDER", paddingRight: 8 });
  });

  it("above the editor on a narrow window the list takes only its own height, at most 260 px, and does not grow", () => {
    expect(listColumnStyle("behind-button", "BORDER")).toStrictEqual({ maxHeight: 260, flexGrow: 0, borderBottomWidth: 1, borderColor: "BORDER", paddingBottom: 8 });
  });
});

describe("listFrom reads only the project's own tree answer, parsed by treeEntries (PG-13)", () => {
  it("a listed tree gives its entries and its skipped count", () => {
    const answer = { ok: true, entries: [page("a.md"), folder("B")], skipped: 2 };
    expect(listFrom(answer)).toEqual({ kind: "rows", entries: answer.entries, skipped: 2 });
  });

  it.each([
    ["a refusal", { ok: false, reason: "project-archived" }],
    ["an entry outside the pages folder", { ok: true, entries: [page("../x.md")], skipped: 0 }],
    ["an instruction file", { ok: true, entries: [page("CLAUDE.md")], skipped: 0 }],
    ["no answer", undefined],
  ])("%s gives one fixed sentence and no rows", (_name, answer) => {
    expect(listFrom(answer)).toEqual({ kind: "line", line: LIST_FAILED_LINE });
  });
});

// SOURCE PINS: the page tab is a React Native screen no unit test renders (T-0184).
describe("the page tab's list, New page and Show markdown wiring (source pins, PG-13)", () => {
  const tab = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "page-tab.tsx"), "utf8");
  const lines = tab.split("\n").map((line) => line.trim());
  const once = (line: string) => lines.filter((candidate) => candidate === line).length;
  const count = (pattern: RegExp) => (tab.match(pattern) ?? []).length;

  it("the list reads this tab's project only, and New page and a row open only through openTreePage", () => {
    expect([
      once("listPages({ slug: page.slug }).then("),
      once("(answer) => live.current && setList(listFrom(answer)),"),
      count(/createUntitledPage\(/g),
      once("{ create: (input) => createPage(input), open: (path) => openTreePage(routeDeps(), page.slug, path) },"),
      once("openTreePage(routeDeps(), page.slug, path).then("),
      count(/openTreePage\(/g),
      count(/createPage\(/g),
      count(/\.open\(/g),
      // T-0185 added Linked from's press, the third openTreePage call and the second line of this shape (pinned whole in linked-from.test.ts).
      once("function openLinkedFrom(path: string) {"),
      // So the list row's own call is pinned whole too (T-0185 red-team round 1, N2): the three lines after its guard.
      lines.slice(lines.indexOf("function openFromList(path: string) {"), lines.indexOf("function openFromList(path: string) {") + 6).join("\n"),
    ]).toEqual([
      1, 1, 1, 1, 2, 3, 1, 0, 1,
      ["function openFromList(path: string) {", "setListOpen(false);", "if (path === page.path) return;", "setListLine(null);", "openTreePage(routeDeps(), page.slug, path).then(", "(result) => live.current && setListLine(result.ok ? null : result.line),"].join("\n"),
    ]);
  });

  it("the editor is given the Show markdown switch, and the list's names are drawn as text", () => {
    // walk-fix rt1 S1: the whole attribute on the list's own ScrollView, and no other call, so neither an override after
    // it nor a copy left in a comment passes.
    expect([
      once('<ScrollView style={listColumnStyle(placement, props.theme.colors.border)} contentContainerStyle={styles.list} accessibilityLabel="Pages in this project">'),
      count(/listColumnStyle\(/g),
    ]).toEqual([1, 1]);
    expect([once("showMarkdown={showMarkdown}"), once("<Text style={row.open ? styles.textStrong : styles.text} numberOfLines={1}>"), count(/<Markdown/g)]).toEqual([1, 1, 2]);
  });
});
