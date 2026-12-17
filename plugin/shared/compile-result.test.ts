// BT-2/T-0076: the compile result file's names and schema (CMP-2, AGT-4). Each expected value is
// typed out here, never built from the module.
import { describe, expect, it } from "vitest";
import {
  COMPILE_RESULT_FILE,
  COMPILE_RESULTS_FOLDER,
  compileResultSchema,
  existingTaskDraftSchema,
  MAX_PROJECT_PROPOSALS,
  MAX_TASK_DRAFTS,
  newTaskDraftSchema,
  PROPOSAL_REASON_MAX,
  projectProposalDraftSchema,
  proposalListSchema,
  taskDraftListSchema,
  taskDraftSchema,
} from "./compile-result";

const RUN_ID = "20261202T100000Z-00000001";

describe("the compile result file (CMP-2, AGT-4)", () => {
  it("the result file is result.json in the compile-runs folder", () => {
    expect([COMPILE_RESULTS_FOLDER, COMPILE_RESULT_FILE]).toEqual(["compile-runs", "result.json"]);
  });

  it("compileResultSchema accepts a finished status with a run id", () => {
    expect(compileResultSchema.safeParse({ status: "finished", run_id: RUN_ID })).toEqual({
      success: true,
      data: { status: "finished", run_id: RUN_ID },
    });
  });

  it.each([
    ["an extra key", { status: "finished", run_id: RUN_ID, message: "done" }],
    ["another status", { status: "error", run_id: RUN_ID }],
    ["a status in another case", { status: "Finished", run_id: RUN_ID }],
    ["no run id", { status: "finished" }],
    ["no status", { run_id: RUN_ID }],
    ["a run id that is not a run id", { status: "finished", run_id: "../x" }],
    ["a run id that is a number", { status: "finished", run_id: 20261202 }],
    ["a status of true", { status: true, run_id: RUN_ID }],
    ["an array", [{ status: "finished", run_id: RUN_ID }]],
    ["a string", "finished"],
    ["null", null],
  ])("compileResultSchema refuses %s", (_name, value) => {
    expect(compileResultSchema.safeParse(value).success).toBe(false);
  });
});

// BT-3/T-0088 (TSK-1, TSK-2): the tasks list. Its shape is the contract the compile skill (T-0094)
// writes against. The list is parsed as a list of at most 30 entries; each draft is parsed alone.
const NOTE = "sources/gmail/20261201T080000Z-0000000a/msg-1.md";
const SOURCE = { note: NOTE, link: "https://mail.example.test/m/1", quote: "Could you send the invoice?" };
const NEW_DRAFT = {
  title: "Send Sam the invoice",
  sources: [SOURCE],
  due: { date: "2026-12-09", wording: "by next Wednesday" },
  related: [{ type: "person", page: "sam-example.md" }],
  brief: "Sam asked for the signed invoice.",
  next_step: "Reply with the PDF.",
};
const MINIMAL_DRAFT = { title: "Send Sam the invoice", sources: [SOURCE], brief: "", next_step: "Reply." };
const EXISTING_DRAFT = { task_id: "t-0123456789ab", sources: [SOURCE] };

describe("the result file's tasks list (TSK-1, TSK-2, T-0088)", () => {
  it("compileResultSchema accepts a tasks value beside the status and run id, whatever its shape", () => {
    expect(compileResultSchema.safeParse({ status: "finished", run_id: RUN_ID, tasks: "not a list" })).toEqual({
      success: true,
      data: { status: "finished", run_id: RUN_ID, tasks: "not a list" },
    });
  });

  it("taskDraftListSchema accepts 30 entries and refuses 31 (TRD Part E: at most 30 drafts)", () => {
    const many = (n: number) => Array.from({ length: n }, () => ({}));
    expect([MAX_TASK_DRAFTS, taskDraftListSchema.safeParse(many(30)).success, taskDraftListSchema.safeParse(many(31)).success]).toEqual([30, true, false]);
  });

  it("taskDraftListSchema refuses a value that is not a list", () => {
    expect([taskDraftListSchema.safeParse({}).success, taskDraftListSchema.safeParse("x").success]).toEqual([false, false]);
  });

  it.each([
    ["a full new draft", NEW_DRAFT],
    ["a new draft without due or related", MINIMAL_DRAFT],
    ["a new draft with due null", { ...MINIMAL_DRAFT, due: null }],
    ["a draft naming an existing task", EXISTING_DRAFT],
    ["a draft with 10 sources", { ...MINIMAL_DRAFT, sources: Array.from({ length: 10 }, () => SOURCE) }],
    ["a draft with 5 related pages", { ...MINIMAL_DRAFT, related: Array.from({ length: 5 }, () => ({ type: "person", page: "sam.md" })) }],
    ["a title of exactly 120 characters", { ...MINIMAL_DRAFT, title: "t".repeat(120) }],
    ["a quote of exactly 300 characters", { ...MINIMAL_DRAFT, sources: [{ ...SOURCE, quote: "q".repeat(300) }] }],
    ["a brief of exactly 600 characters", { ...MINIMAL_DRAFT, brief: "b".repeat(600) }],
    ["a next step of exactly 1000 characters", { ...MINIMAL_DRAFT, next_step: "n".repeat(1000) }],
    ["a brief line starting with #, which ingest escapes", { ...MINIMAL_DRAFT, brief: "# Heading" }],
  ])("taskDraftSchema accepts %s", (_name, draft) => {
    expect(taskDraftSchema.safeParse(draft).success).toBe(true);
  });

  it.each([
    ["a source carrying an author", { ...MINIMAL_DRAFT, sources: [{ ...SOURCE, author: "Sam" }] }],
    ["an extra key", { ...MINIMAL_DRAFT, status: "done" }],
    ["an existing-task draft with a title", { ...EXISTING_DRAFT, title: "x" }],
    ["an existing-task draft with a task id of the wrong shape", { ...EXISTING_DRAFT, task_id: "t-0123" }],
    ["no source", { ...MINIMAL_DRAFT, sources: [] }],
    ["11 sources", { ...MINIMAL_DRAFT, sources: Array.from({ length: 11 }, () => SOURCE) }],
    ["6 related pages", { ...MINIMAL_DRAFT, related: Array.from({ length: 6 }, () => ({ type: "person", page: "sam.md" })) }],
    ["a title of 121 characters", { ...MINIMAL_DRAFT, title: "t".repeat(121) }],
    ["a title with a line break", { ...MINIMAL_DRAFT, title: "a\nb" }],
    ["a quote of 301 characters", { ...MINIMAL_DRAFT, sources: [{ ...SOURCE, quote: "q".repeat(301) }] }],
    ["a brief of 601 characters", { ...MINIMAL_DRAFT, brief: "b".repeat(601) }],
    ["a next step of 1001 characters", { ...MINIMAL_DRAFT, next_step: "n".repeat(1001) }],
    ["an empty next step", { ...MINIMAL_DRAFT, next_step: "" }],
    ["a javascript: link", { ...MINIMAL_DRAFT, sources: [{ ...SOURCE, link: "javascript:alert(1)" }] }],
    ["a note path with a .. part", { ...MINIMAL_DRAFT, sources: [{ ...SOURCE, note: "sources/gmail/../x/msg-1.md" }] }],
    ["a note path outside sources/", { ...MINIMAL_DRAFT, sources: [{ ...SOURCE, note: "wiki/person/sam.md" }] }],
    ["a related page that is not a page name", { ...MINIMAL_DRAFT, related: [{ type: "person", page: "CLAUDE.md" }] }],
    ["a due date that is not a date", { ...MINIMAL_DRAFT, due: { date: "next week", wording: "next week" } }],
    ["a due date without its wording", { ...MINIMAL_DRAFT, due: { date: "2026-12-09" } }],
  ])("taskDraftSchema refuses %s", (_name, draft) => {
    expect(taskDraftSchema.safeParse(draft).success).toBe(false);
  });
});

// BT-4/T-0103 (PRJ-6): the proposals list and a draft's project. Expected values typed out here.
describe("the result file's projects list and a draft's project (PRJ-6)", () => {
  const PAGE_NOTE = "sources/pages/20261204T090000Z-0a1b2c3d/general-overview.md";
  const PROPOSAL = {
    title: "Flat move",
    reason: "Three notes this week are about moving into the new flat.",
    sources: [{ note: NOTE, link: "https://mail.example.test/m/1" }, { note: PAGE_NOTE, link: "projects/general/pages/Overview.md" }],
  };

  it("the caps are 3 proposals and a 300-character reason (TRD Part F)", () => {
    expect([MAX_PROJECT_PROPOSALS, PROPOSAL_REASON_MAX]).toEqual([3, 300]);
  });

  it("compileResultSchema carries a projects value beside the tasks, whatever its shape", () => {
    expect(compileResultSchema.safeParse({ status: "finished", run_id: RUN_ID, projects: "not a list" })).toEqual({
      success: true,
      data: { status: "finished", run_id: RUN_ID, projects: "not a list" },
    });
  });

  it("proposalListSchema takes a list of any length and refuses anything else", () => {
    const many = Array.from({ length: 5 }, () => ({}));
    expect([proposalListSchema.safeParse(many).success, proposalListSchema.safeParse({}).success, proposalListSchema.safeParse("x").success]).toEqual([true, false, false]);
  });

  it.each([
    ["a full proposal", PROPOSAL],
    ["a title of exactly 60 characters", { ...PROPOSAL, title: "t".repeat(60) }],
    ["a reason of exactly 300 characters", { ...PROPOSAL, reason: "r".repeat(300) }],
    ["10 sources", { ...PROPOSAL, sources: Array.from({ length: 10 }, () => PROPOSAL.sources[0]) }],
    ["a title and reason in Arabic script", { ...PROPOSAL, title: "انتقال الشقة", reason: "ملاحظات عن الشقة الجديدة." }],
  ])("projectProposalDraftSchema accepts %s", (_, proposal) => {
    expect(projectProposalDraftSchema.safeParse(proposal).success).toBe(true);
  });

  it.each([
    ["a title of 61 characters", { ...PROPOSAL, title: "t".repeat(61) }],
    ["an empty title", { ...PROPOSAL, title: "" }],
    ["a title with a line break", { ...PROPOSAL, title: "Flat\nmove" }],
    ["a title with surrounding space", { ...PROPOSAL, title: " Flat move" }],
    ["a title with a right-to-left override", { ...PROPOSAL, title: "Flat \u202emove" }],
    ["a title with a right-to-left mark", { ...PROPOSAL, title: "Flat\u200fmove" }],
    ["a title with an Arabic letter mark", { ...PROPOSAL, title: "Flat\u061cmove" }],
    ["a title with a first-strong isolate", { ...PROPOSAL, title: "Flat\u2068move" }],
    ["a title with a C1 control character", { ...PROPOSAL, title: "Flat\u009bmove" }],
    ["a reason of 301 characters", { ...PROPOSAL, reason: "r".repeat(301) }],
    ["an empty reason", { ...PROPOSAL, reason: "" }],
    ["a reason with a line break", { ...PROPOSAL, reason: "One.\nTwo." }],
    ["a reason with a next-line character", { ...PROPOSAL, reason: "One.\u0085Two." }],
    ["a reason with a line separator", { ...PROPOSAL, reason: "One.\u2028Two." }],
    ["a reason with a tab", { ...PROPOSAL, reason: "One.\tTwo." }],
    ["a reason with surrounding space", { ...PROPOSAL, reason: "One. " }],
    ["a reason with a left-to-right embedding", { ...PROPOSAL, reason: "One \u202aTwo." }],
    ["a reason with a pop directional isolate", { ...PROPOSAL, reason: "One \u2069Two." }],
    ["no sources", { ...PROPOSAL, sources: [] }],
    ["11 sources", { ...PROPOSAL, sources: Array.from({ length: 11 }, () => PROPOSAL.sources[0]) }],
    ["a source with a quote", { ...PROPOSAL, sources: [{ ...PROPOSAL.sources[0], quote: "q" }] }],
    ["a page link on a connector note", { ...PROPOSAL, sources: [{ note: NOTE, link: "projects/general/pages/Overview.md" }] }],
    ["an http link on a page note", { ...PROPOSAL, sources: [{ note: PAGE_NOTE, link: "https://example.test/p" }] }],
    ["a note path outside sources/", { ...PROPOSAL, sources: [{ note: "state/project-proposals.json", link: "https://example.test/p" }] }],
    ["an extra key", { ...PROPOSAL, status: "accepted" }],
    ["an id chosen by the session", { ...PROPOSAL, id: "p-0123456789ab" }],
  ])("projectProposalDraftSchema refuses %s", (_, proposal) => {
    expect(projectProposalDraftSchema.safeParse(proposal).success).toBe(false);
  });

  it("a new draft keeps any project value for the ingest to resolve, so a bad one never drops the draft", () => {
    const parsed = [newTaskDraftSchema.safeParse({ ...MINIMAL_DRAFT, project: "general" }), newTaskDraftSchema.safeParse({ ...MINIMAL_DRAFT, project: 42 })];
    expect(parsed.map((p) => [p.success, p.data?.project])).toEqual([
      [true, "general"],
      [true, 42],
    ]);
  });

  it("a draft naming an existing task may not carry a project: a merge adds sources only (TSK-4)", () => {
    expect(existingTaskDraftSchema.safeParse({ ...EXISTING_DRAFT, project: "general" }).success).toBe(false);
  });
});

// BT-5g/T-0211 (TTY-3): a new draft's task type is resolved at ingest, so no value of it ever drops the draft.
describe("a draft's task type (TTY-3)", () => {
  it.each([
    ["a slug", "lease-paperwork"],
    ["a slug holding ..", "../x"],
    ["a number", 7],
    ["null", null],
  ])("newTaskDraftSchema keeps a task_type that is %s for the ingest to check", (_, value) => {
    const parsed = newTaskDraftSchema.safeParse({ ...MINIMAL_DRAFT, task_type: value });
    expect([parsed.success, parsed.data?.task_type]).toEqual([true, value]);
  });

  it("a draft naming an existing task may not carry a task_type: compile never tags an existing task again", () => {
    expect([existingTaskDraftSchema.safeParse({ ...EXISTING_DRAFT, task_type: "lease-paperwork" }).success, existingTaskDraftSchema.safeParse(EXISTING_DRAFT).success]).toEqual([false, true]);
  });
});
