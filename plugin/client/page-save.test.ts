// BT-4/T-0101: PG-4, an edit is never silently lost. The save state machine runs against a fake file
// whose disk text the test changes behind its back; time is vitest's fake clock. R1 (the Human,
// 2026-12-05): the editor re-reads the file before every save and never writes when the file changed
// since it was loaded or last saved; a forced write is never called. R7: CRLF pages.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPageName } from "../shared/page-names";
import type { PagesChangeOutput } from "../shared/pages-rpc";
import {
  CONFLICT_LINE,
  copyName,
  type CopyResult,
  createPageCopy,
  createPageSaver,
  DELETED_LINE,
  fileSaverDeps,
  localDate,
  NO_FREE_NAME_LINE,
  SAVE_DELAY_MS,
  SAVE_FAILED_LINE,
  saveErrorKind,
  type SaverDeps,
} from "./page-save";
import { UNREACHABLE_LINE } from "./failure-lines";
import type { EditorState, Transaction } from "@codemirror/state";
import { PAGE_KEYS, pageExtensions, pageState, pageText } from "./page-editor-core";

const named = (name: string) => Object.assign(new Error("host message"), { name });

function setup(initial: string | null = "hello") {
  const disk = {
    text: initial,
    writes: [] as unknown[][],
    readError: null as Error | null,
    writeError: null as Error | null,
    writeGate: null as Promise<void> | null,
  };
  const modified: boolean[] = [];
  const copies: string[] = [];
  const copy = { answer: { ok: true, path: "plan (my edit 2026-12-05).md" } as CopyResult, gate: null as Promise<void> | null };
  const deps: SaverDeps = {
    readText: async () => {
      if (disk.readError) throw disk.readError;
      if (disk.text === null) throw named("PluginFileDeletedError");
      return disk.text;
    },
    writeText: (async (...args: unknown[]) => {
      disk.writes.push(args);
      if (disk.writeGate) await disk.writeGate;
      if (disk.writeError) throw disk.writeError;
      disk.text = args[0] as string;
    }) as SaverDeps["writeText"],
    setModified: (value) => modified.push(value),
    createCopy: async (text) => {
      copies.push(text);
      if (copy.gate) await copy.gate;
      return copy.answer;
    },
    onChange: () => {},
  };
  const saver = createPageSaver(deps);
  return { disk, modified, copies, copy, saver };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function loaded(initial: string | null = "hello") {
  const t = setup(initial);
  t.saver.load();
  await flush();
  return t;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("page save timing (PG-4)", () => {
  it("SAVE_DELAY_MS is one second", () => {
    expect(SAVE_DELAY_MS).toBe(1000);
  });

  it("createPageSaver keeps exactly the text it loaded when the page opens", async () => {
    const { saver } = await loaded("a\r\nb");
    expect(saver.state()).toEqual({ status: "idle", text: "a\r\nb", line: null, busy: false });
  });

  it("createPageSaver saves once, one second after typing stops, when he types then waits", async () => {
    const { saver, disk } = await loaded();
    saver.edit("hello world");
    await wait(999);
    expect(disk.writes).toEqual([]);
    await wait(1);
    expect(disk.writes).toEqual([["hello world"]]);
    await wait(5000);
    expect(disk.writes).toEqual([["hello world"]]);
    expect(saver.state().status).toBe("idle");
  });

  it("createPageSaver restarts the wait when he types again before it ends", async () => {
    const { saver, disk } = await loaded();
    saver.edit("a");
    await wait(600);
    saver.edit("ab");
    await wait(600);
    expect(disk.writes).toEqual([]);
    await wait(400);
    expect(disk.writes).toEqual([["ab"]]);
  });

  it("createPageSaver saves again after a save when he typed during it", async () => {
    const { saver, disk } = await loaded();
    let open!: () => void;
    disk.writeGate = new Promise<void>((resolve) => (open = resolve));
    saver.edit("a");
    await wait(1000);
    expect(disk.writes).toEqual([["a"]]);
    saver.edit("ab");
    disk.writeGate = null;
    open();
    await flush();
    expect(saver.state().status).toBe("dirty");
    await wait(1000);
    expect(disk.writes).toEqual([["a"], ["ab"]]);
    expect(saver.state().status).toBe("idle");
  });

  it("createPageSaver saves at once when he leaves the tab with unsaved text", async () => {
    const { saver, disk } = await loaded();
    saver.edit("left");
    saver.blur();
    await flush();
    expect(disk.writes).toEqual([["left"]]);
  });

  it("createPageSaver writes nothing when he leaves the tab without an edit", async () => {
    const { saver, disk } = await loaded();
    saver.blur();
    await wait(5000);
    expect(disk.writes).toEqual([]);
  });

  it("createPageSaver writes nothing when he types back the text it loaded before the wait ends", async () => {
    const { saver, disk, modified } = await loaded();
    saver.edit("hellox");
    saver.edit("hello");
    await wait(5000);
    expect(disk.writes).toEqual([]);
    expect(modified.at(-1)).toBe(false);
  });

  it("createPageSaver marks the tab modified while unsaved and clears it when the save lands", async () => {
    const { saver, modified } = await loaded();
    saver.edit("x");
    expect(modified.at(-1)).toBe(true);
    await wait(1000);
    expect(modified).toEqual([false, true, false]);
  });
});

describe("the editor checks itself before every save (R1)", () => {
  it("createPageSaver never writes and goes to conflict when the file changed between load and save", async () => {
    const { saver, disk } = await loaded();
    disk.text = "outside";
    saver.edit("mine");
    await wait(1000);
    expect(disk.writes).toEqual([]);
    expect(disk.text).toBe("outside");
    expect(saver.state()).toEqual({ status: "conflict", text: "mine", line: CONFLICT_LINE, busy: false });
  });

  it("createPageSaver stops autosave in conflict: typing, waiting and leaving write nothing", async () => {
    const { saver, disk } = await loaded();
    disk.text = "outside";
    saver.edit("mine");
    await wait(1000);
    saver.edit("mine more");
    await wait(5000);
    saver.blur();
    await wait(5000);
    expect(disk.writes).toEqual([]);
    expect(saver.state().status).toBe("conflict");
  });

  it("createPageSaver compares a later save with the text it last saved, so its own save is no conflict", async () => {
    const { saver, disk } = await loaded();
    saver.edit("a");
    await wait(1000);
    saver.edit("ab");
    await wait(1000);
    expect(disk.writes).toEqual([["a"], ["ab"]]);
    expect(saver.state().status).toBe("idle");
  });

  it("createPageSaver never writes when the file changed after its own last save", async () => {
    const { saver, disk } = await loaded();
    saver.edit("a");
    await wait(1000);
    disk.text = "outside";
    saver.edit("ab");
    await wait(1000);
    expect(disk.writes).toEqual([["a"]]);
    expect(saver.state().status).toBe("conflict");
  });

  it("createPageSaver goes to conflict when Paseo refuses the write as a conflict", async () => {
    const { saver, disk } = await loaded();
    disk.writeError = named("PluginFileConflictError");
    saver.edit("mine");
    await wait(1000);
    expect(saver.state()).toEqual({ status: "conflict", text: "mine", line: CONFLICT_LINE, busy: false });
  });

  it("createPageSaver keeps the text unsaved and does not retry by itself when a write fails for another reason", async () => {
    const { saver, disk } = await loaded();
    disk.writeError = named("Error");
    saver.edit("mine");
    await wait(1000);
    expect(saver.state()).toEqual({ status: "dirty", text: "mine", line: SAVE_FAILED_LINE, busy: false });
    await wait(5000);
    expect(disk.writes).toEqual([["mine"]]);
    disk.writeError = null;
    saver.edit("mine2");
    await wait(1000);
    expect(disk.writes).toEqual([["mine"], ["mine2"]]);
    expect(saver.state().status).toBe("idle");
  });

  it("createPageSaver uses the other version when he chooses it in conflict, writing nothing", async () => {
    const { saver, disk, modified } = await loaded();
    disk.text = "outside";
    saver.edit("mine");
    await wait(1000);
    saver.useOther();
    await flush();
    expect(saver.state()).toEqual({ status: "idle", text: "outside", line: null, busy: false });
    expect(disk.writes).toEqual([]);
    expect(modified.at(-1)).toBe(false);
  });

  it("createPageSaver keeps both by creating a copy of his text and never writing over the page", async () => {
    const { saver, disk, copies } = await loaded();
    disk.text = "outside";
    saver.edit("mine");
    await wait(1000);
    saver.keepBoth();
    await flush();
    expect(copies).toEqual(["mine"]);
    expect(disk.writes).toEqual([]);
    expect(disk.text).toBe("outside");
    expect(saver.state()).toEqual({
      status: "idle",
      text: "outside",
      line: "Your text was saved as a new page: plan (my edit 2026-12-05).md.",
      busy: false,
    });
  });

  it("createPageSaver stays in conflict with the refusal's sentence when the copy is refused", async () => {
    const { saver, disk, copy } = await loaded();
    copy.answer = { ok: false, line: "Refused for a reason." };
    disk.text = "outside";
    saver.edit("mine");
    await wait(1000);
    saver.keepBoth();
    await flush();
    expect(saver.state()).toEqual({ status: "conflict", text: "mine", line: "Refused for a reason.", busy: false });
    expect(disk.writes).toEqual([]);
  });

  it("createPageSaver shows the fixed unreachable sentence, never the error's own text, when the copy call fails (T-0176)", async () => {
    const { saver, disk, copy } = await loaded();
    copy.gate = { then: (_ok: unknown, fail: (error: Error) => void) => fail(new Error("C:\\Users\\Jo\\Zaki\\projects")) } as unknown as Promise<void>;
    disk.text = "outside";
    saver.edit("mine");
    await wait(1000);
    saver.keepBoth();
    await flush();
    expect(saver.state()).toEqual({ status: "conflict", text: "mine", line: UNREACHABLE_LINE, busy: false });
  });
});

describe("a deleted page (PG-4)", () => {
  it("createPageSaver goes to deleted when the page is gone at the pre-save read, writing nothing", async () => {
    const { saver, disk } = await loaded();
    disk.text = null;
    saver.edit("mine");
    await wait(1000);
    expect(disk.writes).toEqual([]);
    expect(saver.state()).toEqual({ status: "deleted", text: "mine", line: DELETED_LINE, busy: false });
  });

  it("createPageSaver goes to deleted when Paseo refuses the write because the file is gone", async () => {
    const { saver, disk } = await loaded();
    disk.writeError = named("PluginFileDeletedError");
    saver.edit("mine");
    await wait(1000);
    expect(saver.state().status).toBe("deleted");
  });

  it("createPageSaver goes to deleted on the watch's deleted event and then writes nothing", async () => {
    const { saver, disk } = await loaded();
    saver.fileDeleted();
    saver.edit("mine");
    await wait(5000);
    saver.blur();
    await flush();
    expect(disk.writes).toEqual([]);
    expect(saver.state().status).toBe("deleted");
  });

  it("createPageSaver saves his text as a new page when he asks after a deletion", async () => {
    const { saver, disk, copies, modified } = await loaded();
    saver.edit("mine");
    saver.fileDeleted();
    saver.saveAsNew();
    await flush();
    expect(copies).toEqual(["mine"]);
    expect(disk.writes).toEqual([]);
    expect(saver.state().line).toBe("Your text was saved as a new page: plan (my edit 2026-12-05).md.");
    expect(modified.at(-1)).toBe(false);
  });

  it("createPageSaver drops a save's late answer after the page was deleted", async () => {
    const { saver, disk } = await loaded();
    let open!: () => void;
    disk.writeGate = new Promise<void>((resolve) => (open = resolve));
    saver.edit("a");
    await wait(1000);
    saver.fileDeleted();
    open();
    await flush();
    expect(saver.state().status).toBe("deleted");
  });

  it("createPageSaver shows the deleted state when the page is already gone at load", async () => {
    const { saver } = await loaded(null);
    expect(saver.state().status).toBe("deleted");
  });

  it("createPageSaver is unreadable and ignores edits when the load fails for another reason", async () => {
    const t = setup();
    t.disk.readError = named("Error");
    t.saver.load();
    await flush();
    t.saver.edit("x");
    await wait(5000);
    expect(t.saver.state().status).toBe("unreadable");
    expect(t.disk.writes).toEqual([]);
  });
});

describe("changes made elsewhere (PG-4)", () => {
  it("createPageSaver reloads quietly on a change event when he has no unsaved edit", async () => {
    const { saver, disk } = await loaded();
    disk.text = "new";
    saver.fileChanged();
    await flush();
    expect(saver.state()).toEqual({ status: "idle", text: "new", line: null, busy: false });
    saver.edit("new plus");
    await wait(1000);
    expect(disk.writes).toEqual([["new plus"]]);
  });

  it("createPageSaver does not reload on a change event while he has unsaved edits", async () => {
    const { saver, disk } = await loaded();
    saver.edit("mine");
    disk.text = "outside";
    saver.fileChanged();
    await flush();
    expect(saver.state().text).toBe("mine");
    await wait(1000);
    expect(disk.writes).toEqual([]);
    expect(saver.state().status).toBe("conflict");
  });

  it("createPageSaver runs one last checked save when the tab goes away with unsaved text", async () => {
    const { saver, disk, copies } = await loaded();
    saver.edit("last");
    saver.dispose();
    await flush();
    expect([disk.writes, copies]).toEqual([[["last"]], []]);
  });

  it("createPageSaver's last save on dispose never writes over a file changed elsewhere", async () => {
    const { saver, disk } = await loaded();
    saver.edit("last");
    disk.text = "outside";
    saver.dispose();
    await flush();
    expect(disk.writes).toEqual([]);
  });
});

describe("unsaved text when the tab goes away (PG-4, G1)", () => {
  it("dispose saves his text as one copy when the last save finds the file changed elsewhere", async () => {
    const { saver, disk, copies } = await loaded();
    saver.edit("last");
    disk.text = "outside";
    saver.dispose();
    await flush();
    expect([copies, disk.writes, disk.text]).toEqual([["last"], [], "outside"]);
  });

  it("dispose saves his text as one copy when the editor is in conflict", async () => {
    const { saver, disk, copies } = await loaded();
    disk.text = "outside";
    saver.edit("mine");
    await wait(1000);
    saver.dispose();
    await flush();
    expect([copies, disk.writes, disk.text]).toEqual([["mine"], [], "outside"]);
  });

  it("dispose saves his text as one copy when the page was deleted", async () => {
    const { saver, disk, copies } = await loaded();
    saver.edit("mine");
    saver.fileDeleted();
    saver.dispose();
    await flush();
    expect([copies, disk.writes]).toEqual([["mine"], []]);
  });

  it("dispose saves his text as one copy when the save had failed and fails again, leaving the page as it was", async () => {
    const { saver, disk, copies } = await loaded();
    disk.writeError = named("Error");
    saver.edit("mine");
    await wait(1000);
    saver.dispose();
    await flush();
    expect([copies, disk.text]).toEqual([["mine"], "hello"]);
  });

  it("dispose makes no copy when nothing is unsaved", async () => {
    const { saver, disk, copies } = await loaded();
    saver.edit("a");
    await wait(1000);
    saver.dispose();
    await flush();
    expect([copies, disk.writes]).toEqual([[], [["a"]]]);
  });

  it("dispose makes no second copy after he already saved the deleted page's text as a new page", async () => {
    const { saver, copies } = await loaded();
    saver.edit("mine");
    saver.fileDeleted();
    saver.saveAsNew();
    await flush();
    saver.dispose();
    await flush();
    expect(copies).toEqual(["mine"]);
  });

  it("dispose during a save saves the newer text once that save lands", async () => {
    const { saver, disk, copies } = await loaded();
    let open!: () => void;
    disk.writeGate = new Promise<void>((resolve) => (open = resolve));
    saver.edit("a");
    await wait(1000);
    saver.edit("ab");
    saver.dispose();
    disk.writeGate = null;
    open();
    await flush();
    expect([disk.writes, copies]).toEqual([[["a"], ["ab"]], []]);
  });

  it("dispose makes no second copy while a Keep both copy is still being made", async () => {
    const { saver, disk, copies, copy } = await loaded();
    let land!: () => void;
    copy.gate = new Promise<void>((resolve) => (land = resolve));
    disk.text = "outside";
    saver.edit("mine");
    await wait(1000);
    saver.keepBoth();
    saver.dispose();
    land();
    await flush();
    expect([copies, disk.writes]).toEqual([["mine"], []]);
  });

  it("dispose never touches the tab's unsaved mark afterwards", async () => {
    const { saver, modified } = await loaded();
    saver.edit("mine");
    const before = modified.length;
    saver.dispose();
    await wait(5000);
    expect(modified.length).toBe(before);
  });

  it("dispose loses the text without throwing when the copy also fails (no retry)", async () => {
    const t = await loaded();
    t.copy.answer = { ok: false, line: "Refused." };
    t.disk.text = "outside";
    t.saver.edit("mine");
    t.saver.dispose();
    await wait(5000);
    expect([t.copies, t.disk.writes]).toEqual([["mine"], []]);
  });
});

describe("CRLF pages (R7)", () => {
  it("createPageSaver writes nothing and shows no conflict for a CRLF page he only opened and left", async () => {
    const { saver, disk } = await loaded("a\r\nb\r\n");
    saver.blur();
    await wait(5000);
    expect(disk.writes).toEqual([]);
    expect(saver.state().status).toBe("idle");
  });

  // BT-5e/T-0181 (PG-9, PG-4): replaces the T-0101 test that pinned the text box turning a CRLF page into LF.
  it("createPageSaver writes a CRLF page with only his typed characters added when the editor's text is fed to it", async () => {
    const { saver, disk } = await loaded("a\r\nb\r\n");
    const opened = pageState(saver.state().text, pageExtensions());
    if (opened === null) throw new Error("fixture is mixed");
    const enter = PAGE_KEYS.find((binding) => binding.key === "Enter")?.run as unknown as (target: { state: EditorState; dispatch: (tr: Transaction) => void }) => boolean;
    expect(typeof enter, "PAGE_KEYS has an Enter binding").toBe("function");
    let state = opened.update({ changes: { from: opened.doc.length, insert: "c" }, selection: { anchor: opened.doc.length + 1 } }).state;
    saver.edit(pageText(state));
    await wait(1000);
    enter({ state, dispatch: (tr) => void (state = tr.state) });
    saver.edit(pageText(state));
    await wait(1000);
    expect(disk.writes).toEqual([["a\r\nb\r\nc"], ["a\r\nb\r\nc\r\n"]]);
    expect([disk.text, saver.state().status]).toEqual(["a\r\nb\r\nc\r\n", "idle"]);
  });
});

describe("helpers (PG-4)", () => {
  it.each([
    ["PluginFileConflictError", "conflict"],
    ["PluginFileDeletedError", "deleted"],
    ["Error", "other"],
    ["TypeError", "other"],
  ] as const)("saveErrorKind classifies an error named %s as %s", (name, kind) => {
    expect(saveErrorKind(named(name))).toBe(kind);
  });

  it("saveErrorKind classifies a thrown value that is not an error as other", () => {
    expect(saveErrorKind("PluginFileDeletedError")).toBe("other");
  });

  it("copyName adds '(my edit' and the date before .md", () => {
    expect(copyName("plan.md", "2026-12-05", 1)).toBe("plan (my edit 2026-12-05).md");
  });

  it("copyName numbers a repeat", () => {
    expect(copyName("plan.md", "2026-12-05", 2)).toBe("plan (my edit 2026-12-05 2).md");
  });

  it("copyName shortens a long name so the copy's name still passes the page-name rule", () => {
    const long = "a".repeat(77) + ".md";
    const name = copyName(long, "2026-12-05", 1) as string;
    expect([name.length, name.endsWith(" (my edit 2026-12-05).md"), isPageName(name)]).toEqual([80, true, true]);
  });

  it("localDate is the local calendar date", () => {
    expect(localDate(new Date(2026, 11, 5, 23, 30))).toBe("2026-12-05");
  });

  const created = (path: string): PagesChangeOutput => ({ ok: true, path });

  it("createPageCopy creates the copy beside the page with his text", async () => {
    const calls: unknown[] = [];
    const result = await createPageCopy(
      async (input) => {
        calls.push(input);
        return created("Notes/plan (my edit 2026-12-05).md");
      },
      { slug: "q3-fundraise", path: "Notes/plan.md" },
      "mine",
      "2026-12-05",
    );
    expect(calls).toEqual([{ slug: "q3-fundraise", folder: "Notes", name: "plan (my edit 2026-12-05).md", text: "mine" }]);
    expect(result).toEqual({ ok: true, path: "Notes/plan (my edit 2026-12-05).md" });
  });

  it("createPageCopy uses the pages folder itself for a page at the top", async () => {
    const calls: { folder: string }[] = [];
    await createPageCopy(
      async (input) => {
        calls.push(input);
        return created("x");
      },
      { slug: "general", path: "plan.md" },
      "mine",
      "2026-12-05",
    );
    expect(calls.map((c) => c.folder)).toEqual([""]);
  });

  it("createPageCopy tries the next number when the name exists", async () => {
    const names: string[] = [];
    const result = await createPageCopy(
      async (input) => {
        names.push(input.name);
        return names.length === 1 ? { ok: false, reason: "exists" } : created("plan (my edit 2026-12-05 2).md");
      },
      { slug: "general", path: "plan.md" },
      "mine",
      "2026-12-05",
    );
    expect(names).toEqual(["plan (my edit 2026-12-05).md", "plan (my edit 2026-12-05 2).md"]);
    expect(result).toEqual({ ok: true, path: "plan (my edit 2026-12-05 2).md" });
  });

  it("createPageCopy gives up after nine taken names", async () => {
    let calls = 0;
    const result = await createPageCopy(
      async () => {
        calls += 1;
        return { ok: false, reason: "exists" };
      },
      { slug: "general", path: "plan.md" },
      "mine",
      "2026-12-05",
    );
    expect([calls, result]).toEqual([9, { ok: false, line: NO_FREE_NAME_LINE }]);
  });

  it("createPageCopy shows the refusal's sentence for any other refusal", async () => {
    const result = await createPageCopy(async () => ({ ok: false, reason: "project-archived" }), { slug: "general", path: "plan.md" }, "mine", "2026-12-05");
    expect(result).toEqual({ ok: false, line: "This project is archived, so its pages cannot be changed. Unarchive it first." });
  });

  it("createPageCopy says the plugin could not be reached when the call fails", async () => {
    const result = await createPageCopy(
      async () => {
        throw new Error("EACCES /Users/jo/Zaki/projects/general/pages/plan.md");
      },
      { slug: "general", path: "plan.md" },
      "mine",
      "2026-12-05",
    );
    expect(result).toEqual({ ok: false, line: UNREACHABLE_LINE });
  });

  it("fileSaverDeps passes only the text to the file's write, never an option", async () => {
    const writes: unknown[][] = [];
    const deps = fileSaverDeps({
      readText: async () => "disk",
      writeText: async (...args: unknown[]) => {
        writes.push(args);
      },
    });
    await deps.writeText("mine");
    expect([writes, await deps.readText()]).toEqual([[["mine"]], "disk"]);
  });
});
