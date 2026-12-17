// How you work in the Brain tab (BT-5g/T-0210: TTY-4, UI-2, UI-18, UI-19): every word and sentence the row, the
// list of his task types and an opened task type page show. Pure: how-you-work-view.tsx only draws. A page's lines
// are shown as written in its sections, the episode ids each cites included, as plain text (never Markdown); the
// server's answer decides every sentence, and none names a file ending in .md.
import { STYLE_CAPS, STYLE_LEARNED_SECTIONS, styleLines } from "../shared/style";
import type { StylePersonReadOutput, StyleReadOutput, StyleStoreRefusal } from "../shared/style-rpc";
import type { SkillChangeOutput, SkillInstallRefusalReason, SkillsAllowDraftsOutput, SkillsReadOutput } from "../shared/skills-rpc";
import { TASK_TYPE_SECTIONS, TASK_TYPE_TRUST_LEVELS } from "../shared/task-types";
import type {
  TaskTypeStoreRefusal,
  TaskTypesListOutput,
  TaskTypesMakeTopLevelOutput,
  TaskTypesReadOutput,
  TaskTypesSetStatusOutput,
  TaskTypesSetTrustOutput,
} from "../shared/task-types-rpc";
import { brainRefusalLine } from "./brain-labels";

export const HOW_YOU_WORK_LABELS = {
  row: "How you work",
  kind: "How you work",
  on: "On",
  off: "Off",
  turnOff: "Turn off",
  turnOn: "Turn on",
  saving: "Saving...",
  status: "Status",
  partOf: "Part of",
  // TTY-4: off stops its tagging (server/tasks/ingest.ts keeps only active pages) and its use in Start
  // (server/tasks/start.ts hands a chat no page that is not active).
  offLine: "Off: Zaki does not tag new tasks with this kind of work, or show this page to a task's chat when it starts.",
  choose: "Choose a kind of work, or how you write, to read what Zaki has learned.",
  empty: "Zaki has not learned a kind of work you do yet.",
} as const;

const SETTINGS_LINE = brainRefusalLine({ ok: false, reason: "settings-invalid" });

const REFUSAL_LINES: Record<TaskTypeStoreRefusal, string> = {
  "bad-shape": "Zaki does not open a kind of work with this name.",
  "name-unusable": "Zaki could not change this kind of work, so nothing changed.",
  "bad-parent": "Zaki could not change this kind of work because the kind of work it is part of is missing, so nothing changed.",
  invalid: "Zaki could not keep this change to the kind of work, so nothing changed.",
  "outside-zaki-folder": "Zaki could not read your kinds of work: know-how/task-types in the Zaki folder is not a plain folder.",
  "not-found": "Zaki could not find this kind of work. Press Refresh to see the list again.",
  "not-a-plain-file": "This kind of work is not a plain page, so Zaki did not open it.",
  "too-large": "This kind of work's page is too large for Zaki to open.",
  "not-a-task-type": "This page is not one Zaki wrote for a kind of work, so Zaki did not open it.",
  "not-a-child": "This kind of work is already a kind of work of its own, so nothing changed.",
  unreadable: "Zaki could not read your kinds of work in know-how/task-types in the Zaki folder.",
  unwritable: "Zaki could not save this kind of work's page, so nothing changed.",
};

/** The store's refusal as one plain sentence. */
export function typeRefusalLine(refusal: TaskTypeStoreRefusal): string {
  return REFUSAL_LINES[refusal];
}

type Refused = Extract<TaskTypesListOutput, { ok: false }>;
const refusedLine = (answer: Refused): string => (answer.reason === "settings-invalid" ? SETTINGS_LINE : typeRefusalLine(answer.refusal));

export interface TaskTypeRow {
  slug: string;
  title: string;
  /** "On" or "Off". */
  mark: string;
}

const mark = (status: "active" | "off") => (status === "active" ? HOW_YOU_WORK_LABELS.on : HOW_YOU_WORK_LABELS.off);

/** The task types to press, in the server's order, each marked; and plain lines for what else he should know. */
export function taskTypeRows(answer: TaskTypesListOutput | null): { rows: TaskTypeRow[]; lines: string[] } {
  if (answer === null) return { rows: [], lines: [] };
  if (!answer.ok) return { rows: [], lines: [refusedLine(answer)] };
  const rows = answer.taskTypes.map((type) => ({ slug: type.slug, title: type.name, mark: mark(type.status) }));
  const lines: string[] = [];
  if (answer.unparsed === 1) lines.push("1 file in know-how/task-types is not a task type page Zaki can read.");
  else if (answer.unparsed > 1) lines.push(`${answer.unparsed} files in know-how/task-types are not task type pages Zaki can read.`);
  if (rows.length === 0 && lines.length === 0) lines.push(HOW_YOU_WORK_LABELS.empty);
  return { rows, lines };
}

/** How many task types the row counts; null until the list answers, or when it was refused. */
export function taskTypeCount(answer: TaskTypesListOutput | null): number | null {
  return answer !== null && answer.ok ? answer.taskTypes.length : null;
}

export type TaskTypePageModel =
  | { kind: "message"; text: string }
  | {
      kind: "page";
      slug: string;
      name: string;
      status: "active" | "off";
      /** TRU-1: the page's trust level as the server read it. */
      trust: TrustLevel;
      properties: { label: string; value: string }[];
      offLine: string | null;
      /** Only the sections that hold a line; each line as written, blank lines left out. */
      sections: { heading: string; lines: string[] }[];
    };

/** An opened task type page. `names` maps the slugs the list knows to their names, for Part of. */
export function taskTypePageModel(answer: TaskTypesReadOutput, names: ReadonlyMap<string, string>): TaskTypePageModel {
  if (!answer.ok) return { kind: "message", text: refusedLine(answer) };
  const { page } = answer;
  const properties: { label: string; value: string }[] = [{ label: HOW_YOU_WORK_LABELS.status, value: mark(page.status) }];
  const parent = page.partOf === null ? undefined : names.get(page.partOf);
  if (parent !== undefined) properties.push({ label: HOW_YOU_WORK_LABELS.partOf, value: parent });
  const sections = TASK_TYPE_SECTIONS.map((heading) => ({ heading: heading as string, lines: page.sections[heading].split("\n").filter((line) => line.trim() !== "") })).filter(
    (section) => section.lines.length > 0,
  );
  return { kind: "page", slug: page.slug, name: page.name, status: page.status, trust: page.trust, properties, offLine: page.status === "off" ? HOW_YOU_WORK_LABELS.offLine : null, sections };
}

/** The switch's word, and the status it asks for. */
export function statusAction(status: "active" | "off"): { label: string; next: "active" | "off" } {
  return status === "active" ? { label: HOW_YOU_WORK_LABELS.turnOff, next: "off" } : { label: HOW_YOU_WORK_LABELS.turnOn, next: "active" };
}

// ---- TRU-1, US-LRN-7 (BT-5i/T-0254): how much Zaki does for a kind of work, which only he sets. ----
// The page shows the three levels in TASK_TYPE_TRUST_LEVELS order, each with one sentence saying what changes, the
// current one selected, and one fixed sentence: at no level does anything leave the Zaki folder without him. A press
// sends task-types.set-trust with that level; the shown level changes only when the server's answer says it saved.

export type TrustLevel = (typeof TASK_TYPE_TRUST_LEVELS)[number];

export const TRUST_LABELS = {
  section: "How much Zaki does",
  // US-LRN-7 (PRD): his final say never goes away (TRU-5).
  always: "At every level, nothing is sent, booked, changed or deleted outside the Zaki folder unless you ask for it in the chat.",
} as const;

export const TRUST_LEVEL_WORDS: Record<TrustLevel, { label: string; line: string }> = {
  // TRU-2.
  suggest: { label: "Suggest", line: "Zaki writes a brief and a next step on each task, and you do the work in the chat." },
  // TRU-3: Start's first message (server/tasks/start.ts).
  "check-ins": { label: "Check in with me", line: "When you start a task, Zaki works through your usual steps one at a time and stops for your OK after each." },
  // TRU-4: the prepare run.
  "finished-work": { label: "Finished work for me to review", line: "When you keep a task, Zaki drafts the work in the background, so it is ready for you to review when you start." },
};

/** One option per level, in TASK_TYPE_TRUST_LEVELS order, the current level selected. */
export function trustOptions(current: TrustLevel): { level: TrustLevel; label: string; line: string; selected: boolean }[] {
  return TASK_TYPE_TRUST_LEVELS.map((level) => ({ level, label: TRUST_LEVEL_WORDS[level].label, line: TRUST_LEVEL_WORDS[level].line, selected: level === current }));
}

/** The level a press asks the server for; null when it is the level already shown, so nothing is sent. */
export function trustToSend(shown: TrustLevel, pressed: TrustLevel): TrustLevel | null {
  return pressed === shown ? null : pressed;
}

/** The level to show after a set-trust answer for `slug`: the saved row's level, else the level shown before the press. */
export function trustAfterAnswer(before: TrustLevel, answer: TaskTypesSetTrustOutput, slug: string): TrustLevel {
  return answer.ok && answer.taskType.slug === slug ? answer.taskType.trust : before;
}

/** Null when the level saved; else why nothing changed. */
export function setTrustLine(answer: TaskTypesSetTrustOutput): string | null {
  return answer.ok ? null : refusedLine(answer);
}

/** LRN-10 (T-0246): null when Make this a kind of work of its own saved; else why nothing changed. */
export function makeTopLevelLine(answer: TaskTypesMakeTopLevelOutput): string | null {
  return answer.ok ? null : refusedLine(answer);
}

/** Null when the change saved; else why nothing changed. */
export function setStatusLine(answer: TaskTypesSetStatusOutput): string | null {
  return answer.ok ? null : refusedLine(answer);
}

// ---- STY-4, UI-10, UI-18 (BT-5h/T-0245): his style in How you work. ----
// The list offers "How you write" (his style file) and one row per person he writes to (a people file, titled by its
// slug). An opened file shows its lines exactly as style.read or style.person.read answered them, split by styleLines,
// the same splitter style.line.correct names a line by, so the line That's wrong sends is the stored line byte for
// byte. The People index is not shown as lines: the plugin builds it and it is never a correction target. Every
// refusal is one plain sentence with no folder path, never the store's reason code.

export const STYLE_LABELS = {
  section: "How you write",
  row: "How you write",
  kind: "How you write",
  personKind: "How you write to",
  person: "Person",
  empty: "Zaki has not learned how you write yet.",
} as const;

const STYLE_REFUSAL_LINES: Record<StyleStoreRefusal, string> = {
  "bad-shape": "Zaki does not open a page about how you write with this name.",
  invalid: "Zaki could not keep this change to how you write, so nothing changed.",
  "outside-zaki-folder": "Zaki could not read how you write: the folder where Zaki keeps it is not a plain folder.",
  "not-found": "Zaki could not find this page about how you write. Press Refresh to see the list again.",
  "not-a-plain-file": "This page about how you write is not a plain file, so Zaki did not open it.",
  "too-large": "This page about how you write is too large for Zaki to open.",
  "not-a-style-file": "This page is not one Zaki wrote about how you write, so Zaki did not open it.",
  "no-person-page": "Zaki could not find the brain page of the person this is about, so nothing changed.",
  "too-many-people": `Zaki keeps how you write for at most ${STYLE_CAPS.people} people, so nothing changed.`,
  // Every store write rebuilds the People index from the files present (server/style/store.ts writeStyleIn).
  "index-out-of-date":
    "Zaki could not show how you write because a file about someone you write to was added or removed outside Zaki. Zaki puts this right the next time it saves what it learned about how you write.",
  unreadable: "Zaki could not read how you write.",
  unwritable: "Zaki could not save how you write, so nothing changed.",
};

/** The style store's refusal as one plain sentence. */
export function styleRefusalLine(refusal: StyleStoreRefusal): string {
  return STYLE_REFUSAL_LINES[refusal];
}

type StyleRefused = Extract<StyleReadOutput, { ok: false }>;
const styleRefusedLine = (answer: StyleRefused): string => (answer.reason === "settings-invalid" ? SETTINGS_LINE : styleRefusalLine(answer.refusal));

export interface StyleRow {
  /** Null for the style file; a people file's slug otherwise. */
  person: string | null;
  title: string;
  meta: string | null;
}

function unparsedLines(unparsed: number): string[] {
  if (unparsed === 1) return ["1 file about someone you write to is not one Zaki can read."];
  if (unparsed > 1) return [`${unparsed} files about people you write to are not ones Zaki can read.`];
  return [];
}

/** How you write and one row per person, in the server's order; and plain lines for what else he should know. */
export function styleRows(answer: StyleReadOutput | null): { rows: StyleRow[]; lines: string[] } {
  if (answer === null) return { rows: [], lines: [] };
  if (!answer.ok) return { rows: [], lines: [styleRefusedLine(answer)] };
  if (answer.style === null) return { rows: [], lines: [STYLE_LABELS.empty, ...unparsedLines(answer.unparsed)] };
  const rows: StyleRow[] = [
    { person: null, title: STYLE_LABELS.row, meta: null },
    ...answer.style.people.map((slug) => ({ person: slug, title: slug, meta: STYLE_LABELS.person })),
  ];
  return { rows, lines: unparsedLines(answer.unparsed) };
}

export type StylePageModel =
  | { kind: "message"; text: string }
  | { kind: "page"; person: string | null; kindLabel: string; heading: string; sections: { heading: string | null; lines: string[] }[] };

const EMPTY_PAGE: StylePageModel = { kind: "message", text: STYLE_LABELS.empty };

/** The opened style file: each learned section that holds a line, each line as stored. */
export function stylePageModel(answer: StyleReadOutput): StylePageModel {
  if (!answer.ok) return { kind: "message", text: styleRefusedLine(answer) };
  if (answer.style === null) return EMPTY_PAGE;
  const { sections } = answer.style;
  const shown = STYLE_LEARNED_SECTIONS.map((heading) => ({ heading: heading as string | null, lines: styleLines(sections[heading]) })).filter((section) => section.lines.length > 0);
  return shown.length === 0 ? EMPTY_PAGE : { kind: "page", person: null, kindLabel: STYLE_LABELS.kind, heading: STYLE_LABELS.row, sections: shown };
}

/** One opened people file, under its slug: its lines as stored. */
export function personPageModel(answer: StylePersonReadOutput): StylePageModel {
  if (!answer.ok) return { kind: "message", text: styleRefusedLine(answer) };
  const lines = styleLines(answer.text);
  return lines.length === 0 ? EMPTY_PAGE : { kind: "page", person: answer.slug, kindLabel: STYLE_LABELS.personKind, heading: answer.slug, sections: [{ heading: null, lines }] };
}

// ---- LRN-6, LRN-4, LRN-9 (2) (BT-5h/T-0232): a task type page's skill. ----
// A top-level page shows its skill from skills.read: the version in use and when he approved it, each version with
// the chats it came from by title (text from a file: drawn as plain Text) and how many are no longer there, Turn off or
// Turn on, Use version n, the resting-on-nothing line, Never with "Let Zaki learn this again", and the edit measure's
// fixed line until episodes record the skill they used (T-0235). A child page's steps live in its parent's skill
// (LRN-10), so it shows one line; if its own skill is still installed (a hand edit made it a child: rt1 S2), it also
// shows the version in use and Turn off this skill, nothing else. Every refusal is one plain sentence with no folder path.

export const SKILL_LABELS = {
  section: "Skill",
  turnOff: "Turn off this skill",
  turnOn: "Turn this skill on",
  allowDrafts: "Let Zaki learn this again",
  saving: "Saving...",
  none: "Zaki has not learned a skill for this kind of work yet.",
  off: "This skill is off. Zaki keeps every version.",
  never: "You asked Zaki not to learn a skill for this kind of work.",
  resting: "Every chat this skill came from has been forgotten, so it rests on nothing. It stays in use until you turn it off or a new version replaces it.",
  chatsUnreadable: "Zaki cannot read your chats, so it cannot say which ones this skill came from.",
  untitled: "A chat with no title",
  measure: "How much of the draft you kept",
  notEnough: "Not enough examples yet.",
  makeTopLevel: "Make this a kind of work of its own",
} as const;

export type SkillAction = { kind: "turn-off" } | { kind: "use-version"; version: number } | { kind: "allow-drafts" } | { kind: "make-top-level" };

export type SkillSectionModel =
  | { kind: "child"; line: string; lines: string[]; actions: { label: string; action: SkillAction }[] }
  | { kind: "loading" }
  | { kind: "message"; text: string }
  | {
      kind: "skill";
      lines: string[];
      versions: { number: number; line: string; chats: string[]; note: string | null; use: { label: string; action: SkillAction } | null }[];
      actions: { label: string; action: SkillAction }[];
      measure: { label: string; value: string };
    };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "13 December 2026", read in UTC so every machine shows the same day; null when the time does not parse. */
function approvalDay(iso: string): string | null {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

const SKILL_REFUSAL_LINES: Record<SkillInstallRefusalReason, string> = {
  "bad-shape": "Zaki does not change a skill with this name.",
  "too-large": "A file of this skill is too large for Zaki.",
  "outside-zaki-folder": "A folder where Zaki keeps skills is not a plain folder, so Zaki could not reach this skill.",
  "not-found": "Zaki could not find this version of the skill.",
  "not-a-plain-file": "A file of this skill is not a plain file, so Zaki did not use it.",
  "not-a-skill-version": "This version of the skill holds something Zaki did not write, so Zaki did not use it.",
  "version-exists": "This version of the skill is already saved.",
  "not-next": "Zaki could not save this version of the skill.",
  invalid: "Zaki could not keep this change to the skill.",
  unreadable: "Zaki could not read the list of skills it learned.",
  unwritable: "Zaki could not save the change to the skill.",
  "not-approved": "You have not approved this version of the skill.",
  "name-collision": "Two files of this version have the same name when capital letters are ignored, so Zaki cannot use it.",
  "unexpected-entry": "Something Zaki did not put there is where this skill is installed.",
};

/** The skill store's or install's refusal as one plain sentence. */
export function skillRefusalLine(refusal: SkillInstallRefusalReason): string {
  return SKILL_REFUSAL_LINES[refusal];
}

/**
 * The Skill section of an opened task type page. A child page offers no skill of its own (LRN-10); only a skill still
 * installed under its slug is shown, with Turn off, so a chat never loads a skill he cannot see (rt1 S2).
 */
export function skillSectionModel(answer: SkillsReadOutput | null, partOf: string | null, parentName: string | null): SkillSectionModel {
  if (partOf !== null) {
    const line = parentName === null ? "Its steps are part of the skill of the kind of work it belongs to." : `Its steps are part of the ${parentName}'s skill.`;
    const installed = answer !== null && answer.ok && answer.skill !== null ? answer.skill.installed : null;
    // LRN-10 (T-0246): a child can be made a kind of work of its own, which can then get its own skill.
    const makeTopLevel = { label: SKILL_LABELS.makeTopLevel, action: { kind: "make-top-level" as const } };
    return installed === null
      ? { kind: "child", line, lines: [], actions: [makeTopLevel] }
      : { kind: "child", line, lines: [`Version ${installed} is in use.`], actions: [{ label: SKILL_LABELS.turnOff, action: { kind: "turn-off" } }, makeTopLevel] };
  }
  if (answer === null) return { kind: "loading" };
  if (!answer.ok) return { kind: "message", text: answer.reason === "settings-invalid" ? SETTINGS_LINE : skillRefusalLine(answer.refusal) };
  const measure = { label: SKILL_LABELS.measure, value: SKILL_LABELS.notEnough };
  const skill = answer.skill;
  if (skill === null) return { kind: "skill", lines: [SKILL_LABELS.none], versions: [], actions: [], measure };
  const lines: string[] = [];
  const installed = skill.versions.find((v) => v.number === skill.installed);
  if (installed !== undefined) {
    const day = approvalDay(installed.approvedAt);
    lines.push(`Version ${installed.number} is in use.` + (day === null ? "" : ` Approved ${day}.`));
  } else lines.push(skill.versions.length === 0 ? SKILL_LABELS.none : SKILL_LABELS.off);
  if (skill.restingOnNothing === true) lines.push(SKILL_LABELS.resting);
  if (skill.versions.some((v) => v.episodes === null)) lines.push(SKILL_LABELS.chatsUnreadable);
  if (skill.never) lines.push(SKILL_LABELS.never);
  const highest = skill.versions.length === 0 ? null : skill.versions[skill.versions.length - 1].number;
  const actions: { label: string; action: SkillAction }[] = [];
  if (installed !== undefined) actions.push({ label: SKILL_LABELS.turnOff, action: { kind: "turn-off" } });
  else if (highest !== null) actions.push({ label: SKILL_LABELS.turnOn, action: { kind: "use-version", version: highest } });
  if (skill.never) actions.push({ label: SKILL_LABELS.allowDrafts, action: { kind: "allow-drafts" } });
  const versions = skill.versions.map((v) => {
    const day = approvalDay(v.approvedAt);
    const inUse = v.number === skill.installed;
    const offered = !inUse && !(installed === undefined && v.number === highest);
    return {
      number: v.number,
      line: `Version ${v.number}` + (day === null ? "" : `, approved ${day}`) + (inUse ? ", in use" : ""),
      chats: v.episodes === null ? [] : v.episodes.map((e) => e.title ?? SKILL_LABELS.untitled),
      note: v.gone === null || v.gone === 0 ? null : v.gone === 1 ? "1 chat it came from is no longer there." : `${v.gone} chats it came from are no longer there.`,
      use: offered ? { label: `Use version ${v.number}`, action: { kind: "use-version" as const, version: v.number } } : null,
    };
  });
  return { kind: "skill", lines, versions, actions, measure };
}

const UNEXPECTED_TAIL = ", which Zaki did not put there. Move or delete it, then try again.";

/** Null when the change saved; else why nothing changed. An unexpected entry is named when the server could show it. */
export function skillChangeLine(answer: SkillChangeOutput | SkillsAllowDraftsOutput): string | null {
  if (answer.ok) return null;
  if (answer.reason === "settings-invalid") return SETTINGS_LINE;
  if (answer.refusal === "unexpected-entry") {
    const entry = "entry" in answer && typeof answer.entry === "string" ? answer.entry : null;
    return entry === null
      ? "Zaki left this skill as it was because its folder holds something Zaki did not put there. Move or delete it, then try again."
      : `Zaki left this skill as it was because its folder holds "${entry}"` + UNEXPECTED_TAIL;
  }
  return skillRefusalLine(answer.refusal) + " Nothing changed.";
}
