// BT-5e/T-0185 (PG-13): what the foot of the page shows for pages.linked-from, and the one-scan-at-a-time asker.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { UNREACHABLE_LINE } from "./failure-lines";
import { createLinkedFromAsker, LINKED_FROM_CUT_LINE, linkedFromFailure, linkedFromView, type LinkedFromView } from "./linked-from";
import { LIST_FAILED_LINE } from "./page-list";
import { pageAnswerLine } from "./project-labels";

describe("linkedFromView turns the server's answer into the foot of the page (PG-13)", () => {
  it("linkedFromView shows nothing when no page links to this one", () => {
    expect(linkedFromView({ ok: true, paths: [], cut: false })).toEqual({ kind: "none" });
  });

  it("linkedFromView gives one row per answered path, named by the path without .md, in the server's order", () => {
    expect(linkedFromView({ ok: true, paths: ["Zeta.md", "Team A/Plan.md"], cut: false })).toEqual({
      kind: "rows",
      rows: [
        { path: "Zeta.md", name: "Zeta" },
        { path: "Team A/Plan.md", name: "Team A/Plan" },
      ],
      cutLine: null,
    });
  });

  it("linkedFromView adds the one sentence when the answer was cut", () => {
    expect(linkedFromView({ ok: true, paths: ["A.md"], cut: true })).toEqual({ kind: "rows", rows: [{ path: "A.md", name: "A" }], cutLine: LINKED_FROM_CUT_LINE });
  });

  it("linkedFromView shows the sentence alone when a cut answer lists no page", () => {
    expect(linkedFromView({ ok: true, paths: [], cut: true })).toEqual({ kind: "rows", rows: [], cutLine: LINKED_FROM_CUT_LINE });
  });

  it("LINKED_FROM_CUT_LINE is the ruled sentence", () => {
    expect(LINKED_FROM_CUT_LINE).toBe("Some pages were not read, so this list may be incomplete.");
  });

  it("linkedFromView shows the page call's own line for a refusal", () => {
    expect([linkedFromView({ ok: false, reason: "project-not-found" }), linkedFromView({ ok: false, reason: "unreadable", code: "EIO" })]).toEqual([
      { kind: "line", line: pageAnswerLine({ ok: false, reason: "project-not-found" }) },
      { kind: "line", line: pageAnswerLine({ ok: false, reason: "unreadable", code: "EIO" }) },
    ]);
  });

  it.each([
    ["a path that is not a page path", { ok: true, paths: ["../secret.md"], cut: false }],
    ["a missing cut flag", { ok: true, paths: ["A.md"] }],
    ["an extra key", { ok: true, paths: ["A.md"], cut: false, html: "<b>" }],
    ["no answer", undefined],
  ])("linkedFromView shows the failure line, never rows, for %s", (_label, answer) => {
    expect(linkedFromView(answer)).toEqual({ kind: "line", line: LIST_FAILED_LINE });
  });

  it("linkedFromFailure shows the unreachable line, never the error's own text", () => {
    expect(linkedFromFailure(new Error("/Users/someone/secret"))).toEqual({ kind: "line", line: UNREACHABLE_LINE });
  });
});

/** An ask whose answers the test releases one by one. */
function controlledAsk() {
  const pending: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  const ask = () => new Promise<unknown>((resolve, reject) => pending.push({ resolve, reject }));
  return { ask, pending };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const ANSWER = (path: string) => ({ ok: true, paths: [path], cut: false });

describe("createLinkedFromAsker runs one scan at a time for a tab (PG-13, orchestrator's ruling)", () => {
  it("createLinkedFromAsker starts one scan on request and shows its answer", async () => {
    const { ask, pending } = controlledAsk();
    const shown: LinkedFromView[] = [];
    createLinkedFromAsker(ask, (v) => shown.push(v)).request();
    pending[0].resolve(ANSWER("A.md"));
    await flush();
    expect([pending.length, shown]).toEqual([1, [linkedFromView(ANSWER("A.md"))]]);
  });

  it("createLinkedFromAsker starts no second scan while one runs, and asks once more after it ends", async () => {
    const { ask, pending } = controlledAsk();
    const shown: LinkedFromView[] = [];
    const asker = createLinkedFromAsker(ask, (v) => shown.push(v));
    asker.request();
    asker.request();
    asker.request();
    const whileRunning = pending.length;
    pending[0].resolve(ANSWER("Old.md"));
    await flush();
    const afterFirst = pending.length;
    pending[1].resolve(ANSWER("New.md"));
    await flush();
    expect([whileRunning, afterFirst, pending.length, shown]).toEqual([1, 2, 2, [linkedFromView(ANSWER("Old.md")), linkedFromView(ANSWER("New.md"))]]);
  });

  it("createLinkedFromAsker asks again for a request after the scan ended", async () => {
    const { ask, pending } = controlledAsk();
    const asker = createLinkedFromAsker(ask, () => {});
    asker.request();
    pending[0].resolve(ANSWER("A.md"));
    await flush();
    asker.request();
    expect(pending.length).toBe(2);
  });

  it("createLinkedFromAsker shows the failure and still asks once more when a scan fails while a save waits", async () => {
    const { ask, pending } = controlledAsk();
    const shown: LinkedFromView[] = [];
    const asker = createLinkedFromAsker(ask, (v) => shown.push(v));
    asker.request();
    asker.request();
    pending[0].reject(new Error("gone"));
    await flush();
    expect([pending.length, shown]).toEqual([2, [{ kind: "line", line: UNREACHABLE_LINE }]]);
  });

  it("createLinkedFromAsker shows the failure and can ask again when the call throws before answering", async () => {
    let calls = 0;
    const shown: LinkedFromView[] = [];
    const asker = createLinkedFromAsker(() => {
      calls++;
      throw new Error("no connection");
    }, (v) => shown.push(v));
    asker.request();
    await flush();
    asker.request();
    await flush();
    expect([calls, shown]).toEqual([2, [{ kind: "line", line: UNREACHABLE_LINE }, { kind: "line", line: UNREACHABLE_LINE }]]);
  });

  it("createLinkedFromAsker shows nothing and asks no more once disposed", async () => {
    const { ask, pending } = controlledAsk();
    const shown: LinkedFromView[] = [];
    const asker = createLinkedFromAsker(ask, (v) => shown.push(v));
    asker.request();
    asker.request();
    asker.dispose();
    pending[0].resolve(ANSWER("A.md"));
    await flush();
    asker.request();
    expect([pending.length, shown]).toEqual([1, []]);
  });
});

describe("the tab wires Linked from as ruled (PG-13; source pins, the walk proves the screen)", () => {
  const tab = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "page-tab.tsx"), "utf8");
  const lines = tab.split("\n").map((line) => line.trim());
  /** How many lines of the tab are exactly this line: a copy in a comment or with anything added does not count. */
  const once = (line: string) => lines.filter((candidate) => candidate === line).length;
  const count = (needle: string) => tab.split(needle).length - 1;

  it("the tab asks pages.linked-from for this tab's slug and page path, through the asker only", () => {
    expect([
      once("const linkedFrom = useRpc(pagesLinkedFromRpc);"),
      once("const asker = createLinkedFromAsker(() => linkedFromRef.current({ slug: page.slug, path: page.path }), setLinked);"),
      count("linkedFromRef.current("),
      count("pagesLinkedFromRpc"),
    ]).toEqual([1, 1, 1, 2]);
  });

  it("the tab asks once on opening and once when a save lands, and nowhere else", () => {
    expect([
      once("asker.request();"),
      once('if (wasSaving.current && state.status === "idle") linkedAsker.current?.request();'),
      once('wasSaving.current = state.status === "saving";'),
      once("}, [state.status]);"),
      count(".request()"),
    ]).toEqual([1, 1, 1, 1, 2]);
  });

  it("a Linked from row opens the path the server answered by PG-5's route, and shows its name as text", () => {
    const opener = ["function openLinkedFrom(path: string) {", "setLinkedLine(null);", "openTreePage(routeDeps(), page.slug, path).then("];
    const at = lines.indexOf(opener[0]);
    expect([
      once('<Pressable key={"linked:" + row.path} accessibilityRole="button" accessibilityLabel={"Open page " + row.name} onPress={() => openLinkedFrom(row.path)} style={styles.quiet}>'),
      count("openLinkedFrom("),
      lines.slice(at, at + 3),
      count("{row.name}"),
    ]).toEqual([1, 2, opener, 3]);
  });
});
