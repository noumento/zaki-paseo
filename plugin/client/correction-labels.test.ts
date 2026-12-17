// UI-10, UI-2, UI-18 (BT-5c/T-0136): every word and sentence of "That's wrong", pinned by equality; one plain
// sentence for every answer the server can give, enumerated from the contract; no pipeline word.
import { describe, expect, it } from "vitest";
import { BRAIN_REFUSALS } from "../shared/brain-rpc";
import { type BrainPageCorrectOutput, CORRECTION_REFUSALS, TASK_TYPE_CORRECTION_PAGE_REFUSALS, type TaskTypePageCorrectOutput } from "../shared/corrections-rpc";
import { CORRECTION_LABELS, correctionResultLine, correctionUnreachableLine, styleCorrectionLine, taskTypeCorrectionLine } from "./correction-labels";
import { STYLE_CORRECTION_PAGE_REFUSALS, type StyleLineCorrectOutput } from "../shared/corrections-rpc";

describe("the That's wrong words (UI-10, UI-2)", () => {
  it("CORRECTION_LABELS holds exactly the words the box and the row show", () => {
    expect(CORRECTION_LABELS).toEqual({
      thatsWrong: "That's wrong",
      placeholder: "What is right? Write it as it should read.",
      save: "Save",
      cancel: "Cancel",
      saving: "Saving...",
      corrected: "You corrected this; Zaki applies it at its next update",
    });
  });

  it("correctionResultLine answers each server answer with its own fixed sentence", () => {
    const answers: BrainPageCorrectOutput[] = [
      { ok: true },
      { ok: false, reason: "empty" },
      { ok: false, reason: "too-long" },
      { ok: false, reason: "line-too-long" },
      { ok: false, reason: "line-not-in-page" },
      { ok: false, reason: "corrections-file-unusable" },
      { ok: false, reason: "corrections-file-unclear" },
      { ok: false, reason: "unwritable", code: "EACCES" },
      { ok: false, reason: "unreadable", code: "EIO" },
      { ok: false, reason: "not-found" },
      { ok: false, reason: "settings-invalid" },
    ];
    expect(answers.map(correctionResultLine)).toEqual([
      "You corrected this; Zaki applies it at its next update",
      "Write what is right before you save.",
      "A correction can be at most 1,000 characters, so this one was not saved.",
      "This line is too long for Zaki to quote, so add your correction to know-how/corrections.md in your Zaki folder instead.",
      "This line has changed since the page was opened, so nothing was saved; go back and open the page again.",
      "Zaki found no plain file at know-how/corrections.md in your Zaki folder, so nothing was saved.",
      "Your corrections file must be plain text under 1 MiB that ends under its Corrections heading, so nothing was saved.",
      "Zaki could not save to your corrections file (EACCES), so nothing was saved.",
      "Zaki could not read this from the disk (EIO).",
      "This is not in the brain yet.",
      "The Zaki settings or folder need attention: open How Zaki keeps up.",
    ]);
  });

  it("correctionUnreachableLine says nothing was saved in one fixed sentence, never the error's own text (T-0176)", () => {
    expect([correctionUnreachableLine(new Error("EACCES /Users/jo/Zaki/know-how/corrections.md")), correctionUnreachableLine("C:\\Users\\Jo\\Zaki")]).toEqual([
      "Zaki could not be reached just now, so nothing was saved. Try again.",
      "Zaki could not be reached just now, so nothing was saved. Try again.",
    ]);
  });

  it("every refusal reason in the contract has a sentence, and no two reasons share one", () => {
    const reasons = [...BRAIN_REFUSALS, ...CORRECTION_REFUSALS];
    const lines = reasons.map((reason) => correctionResultLine({ ok: false, reason }));
    expect([reasons.length, lines.filter((line) => line === null || line === "").length, new Set(lines).size]).toEqual([12, 0, 12]);
  });
});

// The same matcher as the Brain tab's (brain-labels.test.ts), with its own controls.
const PIPELINE_WORD = /\b(gather\w*|compil\w*|runs?|running|cursors?|triage\w*|ontolog\w*|sessions?|agents?)\b/i;

describe("the That's wrong words show no pipeline word (UI-2)", () => {
  it("no word or sentence holds a pipeline word, and the matcher catches each word and clears near misses", () => {
    const reasons = [...BRAIN_REFUSALS, ...CORRECTION_REFUSALS];
    const sentences = [
      ...Object.values(CORRECTION_LABELS),
      ...reasons.map((reason) => correctionResultLine({ ok: false, reason }) ?? ""),
      correctionResultLine({ ok: false, reason: "unwritable", code: "EACCES" }) ?? "",
      correctionUnreachableLine(new Error("x")),
    ];
    const offenders = ["compile", "a run", "triage", "session", "agent", "gathered", "ontology", "cursor"];
    const nearMisses = ["Runway", "agenda", "rerun", "compare"];
    expect([
      sentences.length,
      sentences.filter((line) => PIPELINE_WORD.test(line)),
      offenders.filter((line) => !PIPELINE_WORD.test(line)),
      nearMisses.filter((line) => PIPELINE_WORD.test(line)),
    ]).toEqual([20, [], [], []]);
  });
});

// ---- BT-5g/T-0210 (TTY-4, UI-10, UI-18): That's wrong on a task type line answers every reason of its own contract. ----
describe("taskTypeCorrectionLine (TTY-4, UI-10)", () => {
  it("answers a save and the shared refusals with the brain page's own sentences", () => {
    const answers: TaskTypePageCorrectOutput[] = [
      { ok: true },
      { ok: false, reason: "empty" },
      { ok: false, reason: "too-long" },
      { ok: false, reason: "line-not-in-page" },
      { ok: false, reason: "unwritable", code: "EACCES" },
      { ok: false, reason: "settings-invalid" },
    ];
    expect(answers.map(taskTypeCorrectionLine)).toEqual([
      "You corrected this; Zaki applies it at its next update",
      "Write what is right before you save.",
      "A correction can be at most 1,000 characters, so this one was not saved.",
      "This line has changed since the page was opened, so nothing was saved; go back and open the page again.",
      "Zaki could not save to your corrections file (EACCES), so nothing was saved.",
      "The Zaki settings or folder need attention: open How Zaki keeps up.",
    ]);
  });

  it("answers a page the store refused with that refusal's sentence and that nothing was saved", () => {
    expect([taskTypeCorrectionLine({ ok: false, reason: "not-found" }), taskTypeCorrectionLine({ ok: false, reason: "unreadable", code: "EIO" })]).toEqual([
      "Zaki could not find this kind of work. Press Refresh to see the list again. Nothing was saved.",
      "Zaki could not read this kind of work's page (EIO), so nothing was saved.",
    ]);
  });

  it("every refusal reason in the contract has a sentence, and no two reasons share one", () => {
    const reasons = [...TASK_TYPE_CORRECTION_PAGE_REFUSALS, ...CORRECTION_REFUSALS];
    const lines = reasons.map((reason) => taskTypeCorrectionLine({ ok: false, reason }));
    expect([reasons.length, lines.filter((line) => line === "").length, new Set(lines).size, lines.filter((line) => PIPELINE_WORD.test(line))]).toEqual([13, 0, 13, []]);
  });
});

// ---- BT-5h/T-0245 (STY-4, UI-10, UI-18): That's wrong on a style line answers every reason of its own contract. ----
describe("styleCorrectionLine (STY-4, UI-10)", () => {
  it("answers a save and the shared refusals with the brain page's own sentences", () => {
    const answers: StyleLineCorrectOutput[] = [
      { ok: true },
      { ok: false, reason: "empty" },
      { ok: false, reason: "too-long" },
      { ok: false, reason: "line-not-in-page" },
      { ok: false, reason: "unwritable", code: "EACCES" },
      { ok: false, reason: "settings-invalid" },
    ];
    expect(answers.map(styleCorrectionLine)).toEqual([
      "You corrected this; Zaki applies it at its next update",
      "Write what is right before you save.",
      "A correction can be at most 1,000 characters, so this one was not saved.",
      "This line has changed since the page was opened, so nothing was saved; go back and open the page again.",
      "Zaki could not save to your corrections file (EACCES), so nothing was saved.",
      "The Zaki settings or folder need attention: open How Zaki keeps up.",
    ]);
  });

  it("answers a file the style store refused with that refusal's sentence and that nothing was saved", () => {
    expect([
      styleCorrectionLine({ ok: false, reason: "not-found" }),
      styleCorrectionLine({ ok: false, reason: "index-out-of-date" }),
      styleCorrectionLine({ ok: false, reason: "unreadable", code: "EIO" }),
    ]).toEqual([
      "Zaki could not find this page about how you write. Press Refresh to see the list again. Nothing was saved.",
      "Zaki could not save your correction because a file about someone you write to was added or removed outside Zaki. Zaki puts this right the next time it saves what it learned about how you write.",
      "Zaki could not read this page about how you write (EIO), so nothing was saved.",
    ]);
  });

  it("every refusal reason in the contract has a sentence, and no two reasons share one", () => {
    const reasons = [...STYLE_CORRECTION_PAGE_REFUSALS, ...CORRECTION_REFUSALS];
    const lines = reasons.map((reason) => styleCorrectionLine({ ok: false, reason }));
    expect([reasons.length, lines.filter((line) => line === "").length, new Set(lines).size, lines.filter((line) => PIPELINE_WORD.test(line))]).toEqual([14, 0, 14, []]);
  });
});
