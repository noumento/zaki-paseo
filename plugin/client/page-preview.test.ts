// BT-4/T-0100: PG-5 (the screen side). Opening a page: the route chooser, the read-only preview with
// PG-3's preview rules, and the check on a page asked for from elsewhere on the screen.
import { describe, expect, it } from "vitest";
import {
  CAN_OPEN_EDITOR_TAB,
  choosePageRoute,
  EDIT_ARCHIVED_LINE,
  EDIT_WITH_OPEN_LINE,
  editLineFor,
  OPEN_PAGE_REFUSED,
  pagePreviewView,
  parseOpenPageRequest,
} from "./page-preview";
import type { PagesCheckOutput } from "../shared/pages-rpc";
import type { ProjectsListOutput } from "../shared/projects-rpc";
import {
  CHECK_FAILED_LINE,
  DEVICE_LINE,
  EDITOR_UNAVAILABLE_LINE,
  editorBlock,
  FILE_PANEL_ID,
  lineEndingOf,
  MIXED_ENDINGS_LINE,
  isAbsolutePath,
  NOT_A_PAGE_LINE,
  type OpenTabDeps,
  openPageInTab,
  pageAbsolutePath,
  pageMarkdown,
  resolvePanelPath,
  TAB_FAILED_LINE,
  TAB_NOT_CONFIRMED_LINE,
  tabMode,
} from "./page-preview";
import { LINK_FAILED_LINE, UNREACHABLE_LINE } from "./failure-lines";
import {
  folderFrom,
  MANY_PAGES_LINK_LINE,
  NO_PAGE_LINK_LINE,
  openPageLink,
  openTreePage,
  openWebLink,
  type PageLinkDeps,
  treeEntries,
} from "./page-preview";

describe("open-page route (PG-5)", () => {
  it("choosePageRoute picks the preview when the host cannot open the editor tab", () => {
    expect(choosePageRoute({ canOpenEditorTab: false })).toBe("preview");
  });

  it("choosePageRoute picks the editor tab when the host can open it and the page's Open button asked", () => {
    expect(choosePageRoute({ canOpenEditorTab: true, inTab: true })).toBe("editor-tab");
  });

  it("choosePageRoute keeps the preview when a caller other than the Open button asks (G3)", () => {
    expect(choosePageRoute({ canOpenEditorTab: true })).toBe("preview");
  });

  it("CAN_OPEN_EDITOR_TAB is true now that the Zaki tab exists (T-0101)", () => {
    expect(CAN_OPEN_EDITOR_TAB).toBe(true);
  });
});

describe("page preview (PG-5 with PG-3's preview rules)", () => {
  it("pagePreviewView escapes images, raw HTML and every non-web link when it renders a page", () => {
    const text = "# Plan\n![x](https://remote.test/i.png) <img src=x> [a](javascript:alert(1)) https://ok.test/p a@b.test\n| a | b |";
    expect(pagePreviewView({ ok: true, text, modified: "2026-12-04T10:00:00.000Z" })).toEqual({
      kind: "markdown",
      markdown: "# Plan\n!\\[x\\](https://remote.test/i.png) \\<img src=x> \\[a\\](javascript\\:alert(1)) https://ok.test/p a\\@b.test\n| a | b |",
    });
  });

  it("pagePreviewView shows the refusal's fixed sentence when the read is refused", () => {
    expect(pagePreviewView({ ok: false, reason: "too-large" })).toEqual({
      kind: "message",
      text: "That page is larger than 1 MiB, so Zaki does not show it here.",
    });
  });

});

// BT-4/T-0106 (PG-5): the sentence under the preview points at the page's Open button, never at Paseo's file list.
const project = (slug: string, status: "active" | "archived") => ({
  title: "Title " + slug,
  slug,
  status,
  created: "2026-12-01T10:00:00.000Z",
  updated: "2026-12-01T10:00:00.000Z",
  workspace: null,
});
const listOf = (...projects: ReturnType<typeof project>[]): ProjectsListOutput => ({ ok: true, projects, unreadable: 0 });
const OLD_FILE_LIST_LINE =
  'To edit this page, open the project "q3-fundraise" in Paseo\'s sidebar, then open pages/Notes/plan.md from the workspace\'s file list.';

describe("editLineFor (PG-5, T-0106)", () => {
  it("editLineFor points at the Open button when the project is active", () => {
    expect(editLineFor(listOf(project("q3-fundraise", "active")), "q3-fundraise", false)).toBe(
      "To edit this page, press Open beside it in the page list above.",
    );
  });

  it("editLineFor says to unarchive first when the project is archived", () => {
    expect(editLineFor(listOf(project("q3-fundraise", "archived")), "q3-fundraise", false)).toBe(
      "This project is archived, so its pages can only be read here. To edit this page, turn on Show archived, press Unarchive on the project, then press Open beside the page.",
    );
  });

  it("editLineFor reads this project's row when another project is archived", () => {
    expect(editLineFor(listOf(project("other", "archived"), project("q3-fundraise", "active")), "q3-fundraise", false)).toBe(EDIT_WITH_OPEN_LINE);
  });

  it("editLineFor reads this project's row when another project is active", () => {
    expect(editLineFor(listOf(project("other", "active"), project("q3-fundraise", "archived")), "q3-fundraise", false)).toBe(EDIT_ARCHIVED_LINE);
  });

  it("editLineFor gives no sentence when the project is not in the list", () => {
    expect(editLineFor(listOf(project("other", "active")), "q3-fundraise", false)).toBeNull();
  });

  it("editLineFor gives no sentence when the list has not loaded", () => {
    expect(editLineFor(null, "q3-fundraise", false)).toBeNull();
  });

  it("editLineFor gives no sentence when the list was refused", () => {
    expect(editLineFor({ ok: false, reason: "not-found" }, "q3-fundraise", false)).toBeNull();
  });

  it("editLineFor gives no sentence when the last refresh failed and its error shows instead of the list", () => {
    expect(editLineFor(listOf(project("q3-fundraise", "active")), "q3-fundraise", true)).toBeNull();
  });

  it("the file-list check fires on the old wording (control)", () => {
    expect(OLD_FILE_LIST_LINE.includes("file list")).toBe(true);
    expect(OLD_FILE_LIST_LINE.includes("sidebar")).toBe(true);
  });

  it("editLineFor never names Paseo's file list or sidebar", () => {
    const lines = [
      editLineFor(listOf(project("q3-fundraise", "active")), "q3-fundraise", false),
      editLineFor(listOf(project("q3-fundraise", "archived")), "q3-fundraise", false),
    ].map((line) => String(line).toLowerCase());
    expect(lines.filter((line) => line.includes("file list") || line.includes("sidebar"))).toEqual([]);
  });
});

describe("open a page asked for elsewhere on the screen (R3)", () => {
  it.each([
    ["general", "Overview.md"],
    ["q3-fundraise", "Notes/2026/Q1/plan.md"],
  ])("parseOpenPageRequest accepts project %s page %s", (slug, path) => {
    expect(parseOpenPageRequest(slug, path)).toEqual({ ok: true, slug, path });
  });

  it.each([
    ["a parent step", "general", "../x.md"],
    ["an instruction file", "general", "CLAUDE.md"],
    ["four folders", "general", "a/b/c/d/e.md"],
    ["an absolute path", "general", "/x.md"],
    ["a slug in upper case", "Bad", "x.md"],
    ["a slug with a separator", "general/..", "x.md"],
    ["a slug that is not text", 42, "x.md"],
    ["a missing path", "general", undefined],
  ])("parseOpenPageRequest refuses %s with the fixed sentence", (_arm, slug, path) => {
    expect(parseOpenPageRequest(slug, path)).toEqual({ ok: false, line: OPEN_PAGE_REFUSED });
  });

  it("OPEN_PAGE_REFUSED says why", () => {
    expect(OPEN_PAGE_REFUSED).toBe("Zaki cannot open that page: its project or page name is not one Zaki uses.");
  });
});

// BT-4/T-0101: the Zaki tab's pure parts. PG-3: the preview's sanitiser (R2: nothing remote loads, no raw
// HTML, only http and https links) and when the tab may edit. PG-5 and R3/R6: the panel's path, the page's
// absolute path and the open-page route (pages.check first, then open).

// [arm, input, exact sanitised output]
const STRIPPED: [string, string, string][] = [
  ["a markdown image", "![chart](https://remote.test/i.png)", "!\\[chart\\](https://remote.test/i.png)"],
  ["a reference image and its definition", "![chart][img]\n\n[img]: https://remote.test/i.png", "!\\[chart\\]\\[img\\]\n\n\\[img\\]\\: https://remote.test/i.png"],
  ["a raw img tag", '<img src="https://remote.test/i.png">', '\\<img src="https://remote.test/i.png">'],
  ["other raw HTML", "<b>bold</b> <script>x</script>", "\\<b>bold\\</b> \\<script>x\\</script>"],
  ["a javascript: link", "[click](javascript:alert(1))", "\\[click\\](javascript\\:alert(1))"],
  ["a file: link", "[f](file:///etc/passwd)", "\\[f\\](file\\:///etc/passwd)"],
  ["a data: link", "[d](data:text/html,x)", "\\[d\\](data\\:text/html,x)"],
  ["a scheme-less link", "[s](notes/other.md)", "\\[s\\](notes/other.md)"],
  ["an angle autolink", "<https://x.test>", "\\<https://x.test>"],
  ["an upper-case HTTP scheme", "[u](HTTP://x.test)", "\\[u\\](HTTP\\://x.test)"],
  ["an image inside a web link", "[![i](https://remote.test/i.png)](https://ok.test)", "\\[!\\[i\\](https://remote.test/i.png)\\](https://ok.test)"],
  ["an email autolink", "a@b.test", "a\\@b.test"],
  ["a task marker followed by a link target", "- [ ](javascript:x)", "- \\[ \\](javascript\\:x)"],
  ["a web link he escaped", "\\[a](https://ok.test)", "\\\\\\[a\\](https://ok.test)"],
  ["a web link with a title", '[t](https://ok.test "x")', '\\[t\\](https://ok.test "x")'],
];

const KEPT: [string, string][] = [
  ["an https link", "[site](https://ok.test/a?b=1&c=2#d)"],
  ["an http link", "[old](http://ok.test)"],
  ["a bare web address", "see https://ok.test/p"],
  ["a task list", "- [ ] todo\n- [x] done\n* [X] also\n1. [ ] first"],
  ["a table", "| a | b |\n|---|---|\n| 1 | 2 |"],
  ["headings and plain text", "# Title\n\nplain **bold** _text_\r\n"],
];

/** Whether the character at i is escaped by an odd run of backslashes before it. */
function escaped(s: string, i: number): boolean {
  let n = 0;
  for (let j = i - 1; j >= 0 && s[j] === "\\"; j -= 1) n += 1;
  return n % 2 === 1;
}

/** Every unescaped "<", every unescaped "![", and every unescaped "](" not followed by http:// or https://. */
function offenders(s: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === "<" && !escaped(s, i)) found.push("<@" + i);
    if (s[i] === "!" && s[i + 1] === "[" && !escaped(s, i + 1)) found.push("![@" + i);
    if (s[i] === "]" && s[i + 1] === "(" && !escaped(s, i) && !/^\((https?):\/\//.test(s.slice(i + 1))) found.push("](@" + i);
  }
  return found;
}

describe("pageMarkdown, the preview's sanitiser (PG-3, R2)", () => {
  it.each(STRIPPED)("pageMarkdown makes %s plain text", (_arm, input, output) => {
    expect(pageMarkdown(input)).toBe(output);
  });

  it.each(KEPT)("pageMarkdown keeps %s as written", (_arm, input) => {
    expect(pageMarkdown(input)).toBe(input);
  });

  it("pageMarkdown escapes HTML and @ inside a kept link's label", () => {
    expect(pageMarkdown("[a <b> @c](https://ok.test)")).toBe("[a \\<b> \\@c](https://ok.test)");
  });

  it("pageMarkdown leaves no image, raw HTML or non-web link target in any stripped arm", () => {
    expect(STRIPPED.flatMap(([arm, input]) => offenders(pageMarkdown(input)).map((o) => arm + " " + o))).toEqual([]);
  });

  it("the offender check finds each class in unsanitised text (control)", () => {
    expect(offenders('<img src=x> ![i](https://r.test/i.png) [j](javascript:x)').length).toBe(3);
  });
});

const PAGE = { slug: "general", path: "plan.md" };
const FILE = "/Users/u/Zaki/projects/general/pages/plan.md";
const isPageAnswer: PagesCheckOutput = { ok: true, page: PAGE };
const isPage = { path: FILE, answer: isPageAnswer };

describe("tabMode: editable only for a page on the web platform (PG-3)", () => {
  it("tabMode edits a page of an active project on web", () => {
    expect(tabMode(isPage, FILE, "web")).toEqual({ mode: "edit", page: PAGE });
  });

  it.each(["ios", "android", "windows", "macos"])("tabMode shows a page read-only on %s", (platform) => {
    expect(tabMode(isPage, FILE, platform)).toEqual({ mode: "preview", line: DEVICE_LINE });
  });

  it("tabMode shows a file that is not a page read-only on web", () => {
    expect(tabMode({ path: FILE, answer: { ok: true, page: null } }, FILE, "web")).toEqual({ mode: "preview", line: NOT_A_PAGE_LINE });
  });

  it("tabMode shows a file read-only when the check is refused", () => {
    expect(tabMode({ path: FILE, answer: { ok: false, reason: "settings-invalid" } }, FILE, "web")).toEqual({ mode: "preview", line: CHECK_FAILED_LINE });
  });

  it("tabMode shows a file read-only when the plugin could not be reached", () => {
    expect(tabMode({ path: FILE, answer: "unreachable" }, FILE, "web")).toEqual({ mode: "preview", line: CHECK_FAILED_LINE });
  });

  it("tabMode waits while the check is out", () => {
    expect(tabMode(null, FILE, "web")).toEqual({ mode: "checking" });
  });

  it("tabMode waits when the answer it holds is about another file (S1: Paseo reuses the tab)", () => {
    expect(tabMode(isPage, "/Users/u/Zaki/projects/general/pages/other.md", "web")).toEqual({ mode: "checking" });
  });

  it("tabMode shows the file read-only when it has no absolute path to check (S4)", () => {
    expect(tabMode(isPage, null, "web")).toEqual({ mode: "preview", line: NOT_A_PAGE_LINE });
  });

  it("the read-only lines say why", () => {
    expect([NOT_A_PAGE_LINE, DEVICE_LINE, CHECK_FAILED_LINE]).toEqual([
      "Read-only: this file is not a page of an active Zaki project.",
      "Read-only on this device: Zaki edits pages in the desktop app or a browser.",
      "Read-only: Zaki could not check this file.",
    ]);
  });
});

describe("the panel's path (R3)", () => {
  it.each([
    ["/Users/u/Zaki/a.md", true],
    ["C:\\Zaki\\a.md", true],
    ["c:/Zaki/a.md", true],
    ["\\\\server\\share\\a.md", true],
    ["pages/a.md", false],
    ["C:a.md", false],
    ["", false],
  ])("isAbsolutePath(%j) is %s", (p, expected) => {
    expect(isAbsolutePath(p)).toBe(expected);
  });

  it.each([
    ["a POSIX handle path", "/Users/u/Zaki/projects/general/pages/plan.md"],
    ["a Windows handle path", "C:\\Zaki\\projects\\general\\pages\\plan.md"],
  ])("resolvePanelPath checks the file handle's own path for %s", (_arm, file) => {
    expect(resolvePanelPath(file)).toBe(file);
  });

  it("resolvePanelPath gives null for a relative handle path, so the tab is read-only (S4)", () => {
    expect(resolvePanelPath("pages/plan.md")).toBeNull();
  });
});

describe("pageAbsolutePath (R6)", () => {
  it.each([
    ["a POSIX folder", "/Users/u/Zaki", "/Users/u/Zaki/projects/q3/pages/Notes/plan.md"],
    ["a POSIX folder with a trailing slash", "/Users/u/Zaki/", "/Users/u/Zaki/projects/q3/pages/Notes/plan.md"],
    ["a Windows folder", "C:\\Users\\u\\Zaki", "C:\\Users\\u\\Zaki\\projects\\q3\\pages\\Notes\\plan.md"],
  ])("pageAbsolutePath joins %s", (_arm, folder, expected) => {
    expect(pageAbsolutePath(folder, "q3", "Notes/plan.md")).toBe(expected);
  });

  it.each([
    ["a parent step", "/Z", "q3", "../plan.md"],
    ["a parent step inside", "/Z", "q3", "Notes/../plan.md"],
    ["an empty segment", "/Z", "q3", "Notes//plan.md"],
    ["an absolute page path", "/Z", "q3", "/plan.md"],
    ["a Windows absolute page path", "/Z", "q3", "C:\\plan.md"],
    ["an empty page path", "/Z", "q3", ""],
    ["a slug in upper case", "/Z", "Q3", "plan.md"],
    ["a slug with a separator", "/Z", "q3/..", "plan.md"],
    ["a relative folder", "Zaki", "q3", "plan.md"],
    ["an empty folder", "", "q3", "plan.md"],
  ])("pageAbsolutePath refuses %s", (_arm, folder, slug, path) => {
    expect(pageAbsolutePath(folder, slug, path)).toBeNull();
  });
});

const ABS = "/Users/u/Zaki/projects/q3/pages/Notes/plan.md";

function recordingDeps(overrides: Partial<{ check: () => Promise<unknown>; project: () => Promise<unknown>; open: () => unknown; layout: () => void }> = {}) {
  const log: unknown[][] = [];
  const deps: OpenTabDeps = {
    folder: "/Users/u/Zaki",
    checkPage: async (input) => {
      log.push(["check", input]);
      return overrides.check ? overrides.check() : { ok: true, page: { slug: "q3", path: "Notes/plan.md" } };
    },
    openProject: async (input) => {
      log.push(["project", input]);
      return overrides.project ? overrides.project() : { ok: true, workspaceId: "wks_1" };
    },
    workspaceLayout: (workspaceId) => {
      if (overrides.layout) overrides.layout();
      return {
        open: (target) => {
          log.push(["open", workspaceId, target]);
          return overrides.open ? overrides.open() : { tabId: "t", paneId: "main" };
        },
      };
    },
    openWorkspace: (workspaceId) => {
      log.push(["workspace", workspaceId]);
    },
  };
  return { deps, log };
}

describe("openPageInTab (PG-5, R3, R6)", () => {
  it("FILE_PANEL_ID is Paseo's own file panel", () => {
    expect(FILE_PANEL_ID).toBe("paseo/file");
  });

  it("openPageInTab checks the page, opens the project, opens the file tab, then the workspace, in that order", async () => {
    const { deps, log } = recordingDeps();
    const result = await openPageInTab(deps, "q3", "Notes/plan.md");
    expect([result, log]).toEqual([
      { ok: true },
      [
        ["check", { path: ABS }],
        ["project", { slug: "q3" }],
        ["open", "wks_1", { panelId: "paseo/file", params: { path: ABS } }],
        ["workspace", "wks_1"],
      ],
    ]);
  });

  it.each([
    ["the file is not a page", async () => ({ ok: true, page: null })],
    ["the check names another page", async () => ({ ok: true, page: { slug: "q3", path: "Notes/other.md" } })],
    ["the check names another project", async () => ({ ok: true, page: { slug: "general", path: "Notes/plan.md" } })],
    ["the check is refused", async () => ({ ok: false, reason: "outside-pages" })],
    ["the answer does not parse", async () => ({ ok: true })],
  ])("openPageInTab opens nothing when %s", async (_arm, check) => {
    const { deps, log } = recordingDeps({ check });
    const result = await openPageInTab(deps, "q3", "Notes/plan.md");
    expect([result, log]).toEqual([{ ok: false, line: TAB_NOT_CONFIRMED_LINE }, [["check", { path: ABS }]]]);
  });

  it("openPageInTab opens nothing and calls no server when the path cannot be built", async () => {
    const { deps, log } = recordingDeps();
    const result = await openPageInTab({ ...deps, folder: "relative" }, "q3", "Notes/plan.md");
    expect([result, log]).toEqual([{ ok: false, line: TAB_NOT_CONFIRMED_LINE }, []]);
  });

  it("openPageInTab opens nothing when the plugin cannot be reached", async () => {
    const { deps, log } = recordingDeps({
      check: async () => {
        throw new Error("ENOENT " + ABS);
      },
    });
    const result = await openPageInTab(deps, "q3", "Notes/plan.md");
    expect([result, log]).toEqual([{ ok: false, line: UNREACHABLE_LINE }, [["check", { path: ABS }]]]);
  });

  it("openPageInTab opens nothing and shows the fixed sentence when opening the project cannot reach the plugin (T-0176)", async () => {
    const { deps, log } = recordingDeps({
      project: async () => {
        throw new Error("ENOENT " + ABS);
      },
    });
    const result = await openPageInTab(deps, "q3", "Notes/plan.md");
    expect([result, log]).toEqual([{ ok: false, line: UNREACHABLE_LINE }, [["check", { path: ABS }], ["project", { slug: "q3" }]]]);
  });

  it("openPageInTab shows the server's sentence and opens nothing when the project cannot be opened", async () => {
    const { deps, log } = recordingDeps({
      project: async () => ({ ok: false, reason: "project-archived", message: "This project is archived. Unarchive it to open it." }),
    });
    const result = await openPageInTab(deps, "q3", "Notes/plan.md");
    expect([result, log.map((row) => row[0])]).toEqual([{ ok: false, line: "This project is archived. Unarchive it to open it." }, ["check", "project"]]);
  });

  it("openPageInTab does not switch to the workspace when Paseo refuses to open the tab", async () => {
    const { deps, log } = recordingDeps({
      open: () => {
        throw new Error("not registered");
      },
    });
    const result = await openPageInTab(deps, "q3", "Notes/plan.md");
    expect([result, log.map((row) => row[0])]).toEqual([{ ok: false, line: TAB_FAILED_LINE }, ["check", "project", "open"]]);
  });

  it("openPageInTab does not switch to the workspace when Paseo does not know the workspace", async () => {
    const { deps, log } = recordingDeps({
      layout: () => {
        throw new Error("unavailable");
      },
    });
    const result = await openPageInTab(deps, "q3", "Notes/plan.md");
    expect([result, log.map((row) => row[0])]).toEqual([{ ok: false, line: TAB_FAILED_LINE }, ["check", "project"]]);
  });

  it("the open-page failure lines say what happened", () => {
    expect([TAB_NOT_CONFIRMED_LINE, TAB_FAILED_LINE]).toEqual([
      "Zaki could not confirm this is a page of an active project, so it is not opened in a tab.",
      "Paseo could not open the page in a tab.",
    ]);
  });
});

// BT-5e/T-0181 (PG-9): the editor edits only a page whose lines all end one way; otherwise the preview and one sentence.
describe("line endings decide whether the page can be edited (PG-9)", () => {
  it.each([
    ["LF only", "a\nb\n", "\n"],
    ["CR LF only", "a\r\nb\r\n", "\r\n"],
    ["CR LF with no final break", "a\r\nb", "\r\n"],
    ["no break at all", "one line", "\n"],
    ["empty", "", "\n"],
    ["CR LF and LF", "a\r\nb\nc", "mixed"],
    ["LF then CR LF", "a\nb\r\n", "mixed"],
    ["a lone CR", "a\rb", "mixed"],
    ["a lone CR at the end of a CR LF page", "a\r\nb\r", "mixed"],
    ["a CR inside an LF page", "a\nb\rc\n", "mixed"],
    ["CR CR LF", "a\r\r\nb", "mixed"],
  ] as const)("lineEndingOf names %s", (_name, text, ending) => {
    expect(lineEndingOf(text)).toBe(ending);
  });

  it.each([
    ["loading", "a\r\nb\nc", false, { kind: "none" }],
    ["unreadable", "", false, { kind: "none" }],
    ["idle", "a\r\nb\nc", false, { kind: "read-only", line: MIXED_ENDINGS_LINE }],
    ["conflict", "a\rb", false, { kind: "read-only", line: MIXED_ENDINGS_LINE }],
    ["idle", "a\r\nb\nc", true, { kind: "read-only", line: MIXED_ENDINGS_LINE }],
    ["idle", "a\r\nb", true, { kind: "read-only", line: EDITOR_UNAVAILABLE_LINE }],
    ["idle", "a\r\nb", false, { kind: "editor", ending: "\r\n" }],
    ["dirty", "a\nb", false, { kind: "editor", ending: "\n" }],
    ["deleted", "", false, { kind: "editor", ending: "\n" }],
  ] as const)("editorBlock for a %s page holding %j (editor failed: %s)", (status, text, unavailable, block) => {
    expect(editorBlock(status, text, unavailable)).toEqual(block);
  });

  it("the two read-only sentences are the ruled words (orchestrator Q1, Q2)", () => {
    expect([MIXED_ENDINGS_LINE, EDITOR_UNAVAILABLE_LINE]).toEqual([
      "This page can only be read here: different programs have saved it in different ways, and editing it here could change parts you did not touch.",
      "Zaki could not open its editor here, so this page can only be read.",
    ]);
  });

  it("neither sentence uses a file word", () => {
    const FILE_WORDS = /\bCR\b|\bLF\b|line ending|markdown|\bfile|\.md\b|encoding|newline/i;
    const control = ["This file has CR LF line endings.", "Saved as markdown."];
    expect([control.map((line) => FILE_WORDS.test(line)), [MIXED_ENDINGS_LINE, EDITOR_UNAVAILABLE_LINE].filter((line) => FILE_WORDS.test(line))]).toEqual([[true, true], []]);
  });
});

// BT-5e/T-0183 (PG-10, PG-12): what pressing a link in the editor opens.
describe("a web link opens only when its target is an ordinary web address (PG-10)", () => {
  const recorder = () => {
    const opened: string[] = [];
    return { opened, opener: async (url: string) => void opened.push(url) };
  };

  it("openWebLink hands an https address to the opener, which receives exactly that address", async () => {
    const { opened, opener } = recorder();
    expect([await openWebLink("https://a.example/x?y=1", opener), await openWebLink("http://a.example", opener), opened]).toEqual([
      null,
      null,
      ["https://a.example/x?y=1", "http://a.example"],
    ]);
  });

  it.each([
    ["javascript:", "javascript:alert(1)"],
    ["file:", "file:///etc/passwd"],
    ["data:", "data:text/html,<script>x</script>"],
    ["upper-case HTTP://", "HTTP://a.example"],
    ["mixed-case Https://", "Https://a.example"],
    ["a bare www.", "www.a.example"],
    ["a protocol-relative address", "//a.example"],
    ["an address with no host", "https://"],
    ["an address holding a space", "https://a.example/x y"],
    ["an address holding a line break", "https://a.example/\nx"],
    ["javascript: after a web-looking prefix", "https:javascript:alert(1)"],
  ])("openWebLink opens nothing for %s", async (_name, url) => {
    const { opened, opener } = recorder();
    expect([await openWebLink(url, opener), opened]).toEqual([null, []]);
  });

  it("openWebLink says the fixed sentence when the opener fails, never the error's text", async () => {
    const line = await openWebLink("https://a.example", async () => {
      throw new Error("blocked /Users/u/secret");
    });
    expect(line).toBe(LINK_FAILED_LINE);
  });
});

describe("treeEntries and folderFrom read only well-formed answers (PG-12, PG-5)", () => {
  it("treeEntries gives the entries of a parsed tree answer", () => {
    const answer = { ok: true, skipped: 0, entries: [{ kind: "page", path: "plan.md", size: 1, modified: "2026-12-08T00:00:00.000Z" }] };
    expect(treeEntries(answer)).toEqual(answer.entries);
  });

  it.each([
    ["a refusal", { ok: false, reason: "project-archived" }],
    ["an entry whose path is not a page path", { ok: true, skipped: 0, entries: [{ kind: "page", path: "../x.md", size: 1, modified: "2026-12-08T00:00:00.000Z" }] }],
    ["no answer", undefined],
  ])("treeEntries gives none for %s", (_name, answer) => {
    expect(treeEntries(answer)).toBeNull();
  });

  it("folderFrom gives the folder of a setup that is in use, and none otherwise", () => {
    expect([
      folderFrom({ state: "ok", folder: "/Users/u/Zaki", setUp: true, upToDate: true, pendingNew: [] }),
      folderFrom({ state: "refused", message: "no" }),
      folderFrom({ state: "failed", folder: "/Users/u/Zaki", message: "no" }),
      folderFrom({ state: "ok" }),
    ]).toEqual(["/Users/u/Zaki", null, null, null]);
  });
});

const TREE_ANSWER = {
  ok: true,
  skipped: 0,
  entries: [
    { kind: "page", path: "other.md", size: 1, modified: "2026-12-08T00:00:00.000Z" },
    { kind: "page", path: "Alpha/Meetings.md", size: 1, modified: "2026-12-08T00:00:00.000Z" },
    { kind: "page", path: "Beta/Meetings.md", size: 1, modified: "2026-12-08T00:00:00.000Z" },
  ],
};
const OTHER_ABS = "/Users/u/Zaki/projects/q3/pages/other.md";

function linkDeps(overrides: Partial<{ tree: () => Promise<unknown>; setup: () => Promise<unknown>; check: () => Promise<unknown>; navigation: boolean }> = {}) {
  const log: unknown[][] = [];
  const deps: PageLinkDeps = {
    tree: async (input) => {
      log.push(["tree", input]);
      return overrides.tree ? overrides.tree() : TREE_ANSWER;
    },
    setupStatus: async () => {
      log.push(["setup"]);
      return overrides.setup ? overrides.setup() : { state: "ok", folder: "/Users/u/Zaki", setUp: true, upToDate: true, pendingNew: [] };
    },
    checkPage: async (input) => {
      log.push(["check", input]);
      return overrides.check ? overrides.check() : { ok: true, page: { slug: "q3", path: "other.md" } };
    },
    openProject: async (input) => {
      log.push(["project", input]);
      return { ok: true, workspaceId: "wks_1" };
    },
    workspaceLayout: (workspaceId) => ({
      open: (...args: unknown[]) => {
        log.push(["open", workspaceId, ...args]);
        return { tabId: "t", paneId: "main" };
      },
    }),
    openWorkspace:
      overrides.navigation === false
        ? null
        : (workspaceId) => {
            log.push(["workspace", workspaceId]);
          },
  };
  return { deps, log };
}

describe("a page link opens its page by PG-5's route and the tree's own path (PG-12, PG-5)", () => {
  it("openPageLink lists the project's pages, then checks and opens the page by the tree's path, never the typed case", async () => {
    const { deps, log } = linkDeps();
    const result = await openPageLink(deps, "q3", "OTHER");
    expect([result, log]).toEqual([
      { ok: true },
      [
        ["tree", { slug: "q3" }],
        ["setup"],
        ["check", { path: OTHER_ABS }],
        ["project", { slug: "q3" }],
        ["open", "wks_1", { panelId: "paseo/file", params: { path: OTHER_ABS } }],
        ["workspace", "wks_1"],
      ],
    ]);
  });

  it("openPageLink opens with the layout's default reveal intent: the open call is given no options", async () => {
    const { deps, log } = linkDeps();
    await openPageLink(deps, "q3", "other");
    const open = log.find((row) => row[0] === "open") ?? [];
    expect(open.length).toBe(3);
  });

  it("openPageLink says one sentence and asks nothing more for a name no page has", async () => {
    const { deps, log } = linkDeps();
    expect([await openPageLink(deps, "q3", "Budget"), log]).toEqual([{ ok: false, line: NO_PAGE_LINK_LINE }, [["tree", { slug: "q3" }]]]);
  });

  it("openPageLink says one sentence and asks nothing more for a name two pages share", async () => {
    const { deps, log } = linkDeps();
    expect([await openPageLink(deps, "q3", "Meetings"), log]).toEqual([{ ok: false, line: MANY_PAGES_LINK_LINE }, [["tree", { slug: "q3" }]]]);
  });

  it.each([
    ["a parent step", "../other"],
    ["another project's page", "../../general/pages/other"],
    ["an absolute path", "/Users/u/Zaki/projects/q3/pages/other"],
  ])("openPageLink opens nothing for %s, even though the tree holds a page of that file name", async (_name, typed) => {
    const { deps, log } = linkDeps();
    expect([await openPageLink(deps, "q3", typed), log.map((row) => row[0])]).toEqual([{ ok: false, line: NO_PAGE_LINK_LINE }, ["tree"]]);
  });

  it("openPageLink opens nothing when the tree is refused, and says the store's sentence", async () => {
    const { deps, log } = linkDeps({ tree: async () => ({ ok: false, reason: "project-archived" }) });
    const result = await openPageLink(deps, "q3", "other");
    expect([result.ok, result.ok ? null : result.line.length > 0, result.ok ? null : result.line === NO_PAGE_LINK_LINE, log.map((row) => row[0])]).toEqual([false, true, false, ["tree"]]);
  });

  it("openPageLink opens nothing when the tree cannot be reached, and says the fixed sentence", async () => {
    const { deps } = linkDeps({
      tree: async () => {
        throw new Error("ECONNREFUSED /Users/u/.paseo");
      },
    });
    expect(await openPageLink(deps, "q3", "other")).toEqual({ ok: false, line: UNREACHABLE_LINE });
  });

  it("openPageLink opens nothing when setup reports no folder in use", async () => {
    const { deps, log } = linkDeps({ setup: async () => ({ state: "refused", message: "no" }) });
    expect([await openPageLink(deps, "q3", "other"), log.map((row) => row[0])]).toEqual([{ ok: false, line: TAB_NOT_CONFIRMED_LINE }, ["tree", "setup"]]);
  });

  it("openPageLink opens nothing when the page check does not confirm the tree's page", async () => {
    const { deps, log } = linkDeps({ check: async () => ({ ok: true, page: null }) });
    expect([await openPageLink(deps, "q3", "other"), log.map((row) => row[0])]).toEqual([{ ok: false, line: TAB_NOT_CONFIRMED_LINE }, ["tree", "setup", "check"]]);
  });

  it("openPageLink opens nothing on a host with no navigation", async () => {
    const { deps, log } = linkDeps({ navigation: false });
    expect([await openPageLink(deps, "q3", "other"), log]).toEqual([{ ok: false, line: TAB_FAILED_LINE }, []]);
  });

  it("the two link sentences say what happened and repeat nothing he typed", () => {
    expect([NO_PAGE_LINK_LINE, MANY_PAGES_LINK_LINE]).toEqual([
      "No page in this project has that name, so nothing was opened.",
      "More than one page in this project has that name, so nothing was opened.",
    ]);
  });
});

// BT-5e/T-0184 (PG-13, PG-5): a press on a row of the page list opens that page by PG-5's route and the row's own path.
const TEAM_ABS = "/Users/u/Zaki/projects/q3/pages/Team A/Plan.md";
describe("openTreePage opens a listed page by PG-5's route (PG-13, PG-5)", () => {
  it("reads the Zaki folder from setup, then checks and opens the page by the given path, with no open options", async () => {
    const { deps, log } = linkDeps({ check: async () => ({ ok: true, page: { slug: "q3", path: "Team A/Plan.md" } }) });
    const result = await openTreePage(deps, "q3", "Team A/Plan.md");
    expect([result, log]).toEqual([
      { ok: true },
      [
        ["setup"],
        ["check", { path: TEAM_ABS }],
        ["project", { slug: "q3" }],
        ["open", "wks_1", { panelId: "paseo/file", params: { path: TEAM_ABS } }],
        ["workspace", "wks_1"],
      ],
    ]);
  });

  it("asks for no page list: the path is the row's own", async () => {
    const { deps, log } = linkDeps();
    await openTreePage(deps, "q3", "other.md");
    expect(log.map((row) => row[0])).toEqual(["setup", "check", "project", "open", "workspace"]);
  });

  it("opens nothing when setup reports no folder in use", async () => {
    const { deps, log } = linkDeps({ setup: async () => ({ state: "refused", message: "no" }) });
    expect([await openTreePage(deps, "q3", "other.md"), log.map((row) => row[0])]).toEqual([{ ok: false, line: TAB_NOT_CONFIRMED_LINE }, ["setup"]]);
  });

  it("opens nothing when setup cannot be reached, and says the fixed sentence", async () => {
    const { deps, log } = linkDeps({
      setup: async () => {
        throw new Error("ECONNREFUSED /Users/u/.paseo");
      },
    });
    expect([await openTreePage(deps, "q3", "other.md"), log.map((row) => row[0])]).toEqual([{ ok: false, line: UNREACHABLE_LINE }, ["setup"]]);
  });

  it("opens nothing when the page check does not confirm the page", async () => {
    const { deps, log } = linkDeps({ check: async () => ({ ok: true, page: { slug: "q3", path: "Other.md" } }) });
    expect([await openTreePage(deps, "q3", "other.md"), log.map((row) => row[0])]).toEqual([{ ok: false, line: TAB_NOT_CONFIRMED_LINE }, ["setup", "check"]]);
  });

  it("opens nothing on a host with no navigation", async () => {
    const { deps, log } = linkDeps({ navigation: false });
    expect([await openTreePage(deps, "q3", "other.md"), log]).toEqual([{ ok: false, line: TAB_FAILED_LINE }, []]);
  });
});
