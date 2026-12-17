// The gate between the learning run's result file and his know-how files (BT-5g/T-0201: DRM-3, DRM-5, TTY-2,
// TTY-3, TTY-5). Pure: it reads no file, writes nothing and takes what exists as inputs, so the caller (T-0207)
// reads the episodes, the forgotten chats, the cited notes' authors, his addresses (know-how/me.md), the active
// task types and the task type sections, and applies only what this returns.
//
// A citation counts when it names an episode that exists and whose chat is not forgotten, or a raw note under
// sources/ whose author is one of his addresses. Every entry is kept or dropped alone and counted by one reason.
import {
  type AddressProposal,
  addressProposalSchema,
  type EpisodeUpdate,
  episodeUpdateSchema,
  HEADING_LINE,
  type EarlierPracticeMark,
  earlierPracticeSchema,
  type HistoryEpisode,
  historyEpisodeSchema,
  type LearningResult,
  type PageText,
  pageTextSchema,
  CITATION_PATTERN,
  parseCitations,
  skillDraftEntrySchema,
  type StyleText,
  styleTextSchema,
  type TaskTypeProposal,
  taskTypeProposalSchema,
  type TrustProposal,
  trustProposalSchema,
} from "../../shared/learning-result";
import { isEpisodeId } from "../../shared/episode-id";
import { type QuestionEntry, questionEntrySchema, questionUpdateSchema } from "../../shared/questions";
import { type LearnedSkillFile, SKILL_DRAFT_REFUSALS, type SkillDraftRefusal } from "../../shared/learned-skill";
import { isStyleSectionText, parseCorrectionCitation } from "../../shared/style";
import { checkSkillDraft } from "../skills/check";
import type { StyleCorrection } from "../brain/correct";

/** The plan ruling of 2026-12-13: TTY-2's card cap, the most new task type proposals kept from one run. */
export const MAX_PROPOSAL_CARDS = 3;
/** TTY-2: a proposal needs at least this many distinct live episodes. */
export const MIN_PROPOSAL_EPISODES = 2;
/** BT-5i/T-0257 (TRU-1): a trust-raise proposal needs at least this many closed live episodes of its task type. */
export const MIN_TRUST_EPISODES = 3;

export const LEARNING_DROP_REASONS = [
  /** An entry failed its schema, a page text had a heading that is not a section, or an entry repeated an earlier one's key. */
  "malformed",
  /** A page line or a proposed address with nothing behind it. */
  "no-citation",
  /** An episode that does not exist (never did, or deleted). */
  "unknown-episode",
  /** An episode of a forgotten chat, and nothing valid beside it. */
  "forgotten-only",
  /** A note that is not his: another author, no author, no such note, or no addresses of his at all. */
  "not-his-note",
  /** A task type that does not exist or is switched off. */
  "unknown-task-type",
  /** A valid proposal past the card cap. */
  "over-card-cap",
  /** An episode named by more than one update: every one of them. */
  "second-tag",
  /** A proposal with fewer than two distinct live episodes. */
  "too-few-episodes",
  /** An outcome, history episode or address proposal citing a note that does not exist. */
  "unknown-note",
  /** BT-5h/T-0226 (LRN-1): a skill draft for a task type not named due, or resting on an episode its due entry does not list. */
  "not-due",
  /** BT-5h/T-0226 (LRN-2, LRN-10): a skill draft T-0221's check refused; its fixed reason is counted in skillRefusals. */
  "skill-refused",
  /** BT-5h/T-0226 (LRN-9 (3)): an earlier-practice mark on an episode whose stored task type is another one, or none. */
  "wrong-task-type",
] as const;
export type LearningDropReason = (typeof LEARNING_DROP_REASONS)[number];

export type LearningCheckInputs = {
  /** Every episode present, by id, with its chat's session id; null for a history episode, which has no chat. */
  episodes: ReadonlyMap<string, string | null>;
  /** The session ids of the chats he has forgotten (state/forgotten-sessions.json). */
  forgottenSessions: ReadonlySet<string>;
  /** Every cited note that exists, by path, with its frontmatter author (null when it has none). */
  noteAuthors: ReadonlyMap<string, string | null>;
  /** His addresses and handles from know-how/me.md; empty when there is no me.md, so no note counts. */
  hisAddresses: ReadonlySet<string>;
  /** The slugs of the task types that exist and are switched on. */
  activeTaskTypes: ReadonlySet<string>;
  /** TTY-1's section names; a page heading is allowed only as "## " and one of them. Empty allows none. */
  taskTypeSections: readonly string[];
  /**
   * BT-5h/T-0226 (LRN-1): the task types the request named as due a draft, each with the episode ids a draft may rest
   * on: the same values the prompt printed. Empty until T-0229 works out which are due, so no draft is kept.
   */
  skillDraftsDue: readonly SkillDraftDue[];
  /** The active task types by slug, each with its parent's slug or null (LRN-10). A draft's type must be here. */
  taskTypeParents: ReadonlyMap<string, string | null>;
  /** Each episode's STORED task type tag (EPI-3), or null; an episode missing here has no tag. */
  episodeTaskTypes: ReadonlyMap<string, string | null>;
  /**
   * BT-5h/T-0249 (STY-1, STY-4): the style correction entries of know-how/corrections.md as read at apply time, in
   * file order; null when the file could not be read.
   */
  styleCorrections: readonly StyleCorrection[] | null;
  /**
   * BT-5i/T-0257 (TRU-1): each episode's STORED status and whether it is marked earlier practice (LRN-9 (3)), before this
   * run writes anything. Missing (or an episode missing here) counts as open, so no trust proposal is kept.
   */
  episodeStatuses?: ReadonlyMap<string, TrustEpisodeStatus>;
};

/**
 * BT-5i/T-0257 (TRU-1, LRN-9 (2)): an episode as stored before the run: its status, whether it is marked earlier practice,
 * its stored edit measure (null when none) and when it started (the field the episode store orders by, newest first).
 */
export type TrustEpisodeStatus = { status: "open" | "closed"; earlierPractice: boolean; editMeasure: number | null; started: string };

/** One task type due a draft, and the episodes a draft for it may rest on (LRN-1). */
export type SkillDraftDue = { slug: string; episodes: readonly string[] };

/** A kept skill draft: its task type, the distinct episodes it rests on, and the exact files T-0221 rendered. */
export type KeptSkillDraft = { task_type: string; episodes: string[]; files: LearnedSkillFile[] };

export type LearningCheck = {
  kept: {
    /** An update whose tag was dropped carries task_type null; one whose outcome was dropped carries outcome null. */
    episodeUpdates: EpisodeUpdate[];
    /** Each with only its distinct live episodes. */
    proposals: TaskTypeProposal[];
    /** Each with its uncited lines removed. */
    pages: PageText[];
    /** Only the addresses that authored a cited note; null when none is left or none was proposed. */
    addresses: AddressProposal | null;
    /** A history episode whose tag was dropped carries task_type null. */
    history: HistoryEpisode[];
    /** BT-5h/T-0226: at most one per task type. */
    skillDrafts: KeptSkillDraft[];
    /** BT-5h/T-0226: at most one per section or person, each with only its cited lines; T-0228 hands each to the store. */
    styleTexts: StyleText[];
    /** BT-5h/T-0226: at most one per episode. */
    earlierPractice: EarlierPracticeMark[];
    /** BT-5i/T-0256 (INT-1): each on a live episode, its task type active or none, one per episode and reason. */
    questions: QuestionEntry[];
    /** BT-5i/T-0256 (INT-1): distinct question ids; the store removes only those it holds. */
    questionUpdates: string[];
    /**
     * BT-5i/T-0257 (TRU-1): at most one per task type, the type active, each with only its distinct live, closed episodes
     * of that type not marked earlier practice, at least MIN_TRUST_EPISODES. The one-step rule is the cards store's.
     */
    trustProposals: TrustProposal[];
  };
  /** One count per dropped entry or removed page line; a page refused for TTY-5 counts once, not per line (rt1 N3). */
  dropped: Record<LearningDropReason, number>;
  /**
   * The slugs whose page text is refused whole, so the old page stays: TTY-5 (a line citing only forgotten or
   * deleted episodes, counted once by its reason), or no cited line left (its removed lines counted, rt1 B1).
   */
  refusedPages: string[];
  /** BT-5h/T-0226: each skill-refused draft counted once more under T-0221's fixed reason (never text from the draft). */
  skillRefusals: Record<SkillDraftRefusal, number>;
};

type EpisodeState = "live" | "forgotten" | "absent";

/** The whole value, trimmed and lower-cased, and the inside of its single <...> part when it has exactly one. */
export function addressForms(value: string): string[] {
  const whole = value.trim().toLowerCase();
  const angled = /^[^<>]*<([^<>]*)>[^<>]*$/.exec(whole);
  const forms = angled === null ? [whole] : [whole, angled[1].trim()];
  return forms.filter((form) => form !== "");
}

/** DRM-3, DRM-5, TTY-2, TTY-3, TTY-5: what of a parsed result may be applied, and a count per drop reason. */
export function checkLearningResult(result: LearningResult, inputs: LearningCheckInputs): LearningCheck {
  const dropped = Object.fromEntries(LEARNING_DROP_REASONS.map((reason) => [reason, 0])) as Record<LearningDropReason, number>;
  const drop = (reason: LearningDropReason) => {
    dropped[reason] += 1;
  };

  const his = new Set([...inputs.hisAddresses].map((address) => address.trim().toLowerCase()).filter((address) => address !== ""));
  const episodeState = (id: string): EpisodeState => {
    if (!inputs.episodes.has(id)) return "absent";
    const session = inputs.episodes.get(id) ?? null;
    return session !== null && inputs.forgottenSessions.has(session) ? "forgotten" : "live";
  };
  const noteExists = (path: string) => inputs.noteAuthors.has(path);
  const isHisNote = (path: string) => {
    const author = inputs.noteAuthors.get(path);
    return author !== undefined && author !== null && addressForms(author).some((form) => his.has(form));
  };
  const keptTag = (slug: string | null) => {
    if (slug === null || inputs.activeTaskTypes.has(slug)) return slug;
    drop("unknown-task-type");
    return null;
  };

  // Episode updates: parsed alone; an episode named twice loses every update; then the episode, tag and outcome.
  const updates: EpisodeUpdate[] = [];
  for (const entry of result.episode_updates) {
    const parsed = episodeUpdateSchema.safeParse(entry);
    if (parsed.success) updates.push(parsed.data);
    else drop("malformed");
  }
  const timesNamed = new Map<string, number>();
  for (const u of updates) timesNamed.set(u.episode, (timesNamed.get(u.episode) ?? 0) + 1);
  const episodeUpdates: EpisodeUpdate[] = [];
  for (const u of updates) {
    if ((timesNamed.get(u.episode) ?? 0) > 1) {
      drop("second-tag");
      continue;
    }
    const state = episodeState(u.episode);
    if (state !== "live") {
      drop(state === "forgotten" ? "forgotten-only" : "unknown-episode");
      continue;
    }
    let outcome = u.outcome;
    if (outcome !== null && !outcome.notes.every(noteExists)) {
      drop("unknown-note");
      outcome = null;
    }
    episodeUpdates.push({ ...u, task_type: keptTag(u.task_type), outcome });
  }

  // Task type proposals: only distinct live episodes count; at least two; then at most the card cap.
  const proposals: TaskTypeProposal[] = [];
  for (const entry of result.task_type_proposals) {
    const parsed = taskTypeProposalSchema.safeParse(entry);
    if (!parsed.success) {
      drop("malformed");
      continue;
    }
    const live = [...new Set(parsed.data.episodes)].filter((id) => episodeState(id) === "live");
    if (live.length < MIN_PROPOSAL_EPISODES) {
      drop("too-few-episodes");
      continue;
    }
    if (proposals.length >= MAX_PROPOSAL_CARDS) {
      drop("over-card-cap");
      continue;
    }
    proposals.push({ ...parsed.data, episodes: live });
  }

  // Page texts: headings only as sections; an active slug once; a line with only dead episodes refuses the page.
  const headings = new Set(inputs.taskTypeSections.map((section) => `## ${section}`));
  const pages: PageText[] = [];
  const refusedPages: string[] = [];
  const slugsSeen = new Set<string>();
  for (const entry of result.page_texts) {
    const parsed = pageTextSchema.safeParse(entry);
    const lines = parsed.success ? parsed.data.text.split("\n") : [];
    if (!parsed.success || lines.some((line) => HEADING_LINE.test(line) && !headings.has(line)) || slugsSeen.has(parsed.data.slug)) {
      drop("malformed");
      continue;
    }
    const { slug } = parsed.data;
    slugsSeen.add(slug);
    if (!inputs.activeTaskTypes.has(slug)) {
      drop("unknown-task-type");
      continue;
    }
    const keptLines: string[] = [];
    const removed: LearningDropReason[] = [];
    let refusal: LearningDropReason | null = null;
    let citedLines = 0;
    for (const line of lines) {
      if (line.trim() === "" || headings.has(line)) {
        keptLines.push(line);
        continue;
      }
      const ids = parseCitations(line);
      if (ids === null) {
        removed.push("no-citation");
        continue;
      }
      const episodeIds = ids.filter(isEpisodeId);
      const states = episodeIds.map(episodeState);
      if (states.includes("live") || ids.some((id) => !isEpisodeId(id) && isHisNote(id))) {
        keptLines.push(line);
        citedLines += 1;
        continue;
      }
      const reason: LearningDropReason = states.includes("forgotten") ? "forgotten-only" : states.includes("absent") ? "unknown-episode" : "not-his-note";
      // TTY-5: a line whose citations are all episodes and none of them live refuses the whole page text.
      if (episodeIds.length === ids.length) {
        refusal = reason;
        break;
      }
      removed.push(reason);
    }
    if (refusal !== null) {
      drop(refusal);
      refusedPages.push(slug);
      continue;
    }
    for (const reason of removed) drop(reason);
    // rt1 B1: a page text with no cited line left would empty his page; refuse it and the old page stays.
    if (citedLines === 0) {
      refusedPages.push(slug);
      continue;
    }
    pages.push({ slug, text: keptLines.join("\n") });
  }

  // His addresses (TTY-6): every cited note exists; each address kept only when it authored one of them.
  let addresses: AddressProposal | null = null;
  if (result.addresses !== null) {
    const parsed = addressProposalSchema.safeParse(result.addresses);
    if (!parsed.success) drop("malformed");
    else if (!parsed.data.notes.every(noteExists)) drop("unknown-note");
    else {
      const authored = new Set(parsed.data.notes.flatMap((note) => addressForms(inputs.noteAuthors.get(note) ?? "")));
      const keptAddresses = parsed.data.addresses.filter((address) => {
        const ok = authored.has(address.trim().toLowerCase());
        if (!ok) drop("no-citation");
        return ok;
      });
      // rt1 N2: only the notes a kept address wrote, so his card shows no evidence that supports nothing.
      const keptForms = new Set(keptAddresses.map((address) => address.trim().toLowerCase()));
      const keptNotes = parsed.data.notes.filter((note) => addressForms(inputs.noteAuthors.get(note) ?? "").some((form) => keptForms.has(form)));
      if (keptAddresses.length > 0) addresses = { addresses: keptAddresses, notes: keptNotes };
    }
  }

  // History episodes (TTY-6): his own sent note, an answered note that exists, one entry per note, the tag checked.
  const history: HistoryEpisode[] = [];
  const notesSeen = new Set<string>();
  for (const entry of result.history_episodes) {
    const parsed = historyEpisodeSchema.safeParse(entry);
    if (!parsed.success || notesSeen.has(parsed.data.note)) {
      drop("malformed");
      continue;
    }
    const h = parsed.data;
    notesSeen.add(h.note);
    if (!noteExists(h.note) || (h.answers !== null && !noteExists(h.answers))) {
      drop("unknown-note");
      continue;
    }
    if (!isHisNote(h.note)) {
      drop("not-his-note");
      continue;
    }
    history.push({ ...h, task_type: keptTag(h.task_type) });
  }

  // Skill drafts (LRN-1, LRN-2, LRN-10): one per task type; the type named due and active; every cited episode on its
  // due entry and live; then T-0221's check, whose files are what is kept. Any fault drops the whole draft.
  const skillRefusals = Object.fromEntries(SKILL_DRAFT_REFUSALS.map((reason) => [reason, 0])) as Record<SkillDraftRefusal, number>;
  const skillDrafts: KeptSkillDraft[] = [];
  const draftSlugsSeen = new Set<string>();
  const children = [...inputs.taskTypeParents].map(([slug, partOf]) => ({ slug, partOf }));
  for (const entry of result.skill_drafts ?? []) {
    const parsed = skillDraftEntrySchema.safeParse(entry);
    if (!parsed.success || draftSlugsSeen.has(parsed.data.task_type)) {
      drop("malformed");
      continue;
    }
    const { task_type: slug, draft } = parsed.data;
    draftSlugsSeen.add(slug);
    const due = inputs.skillDraftsDue.find((entry) => entry.slug === slug);
    const episodes = [...new Set(parsed.data.episodes)];
    if (due === undefined || !episodes.every((id) => due.episodes.includes(id))) {
      drop("not-due");
      continue;
    }
    const parent = inputs.taskTypeParents.get(slug);
    if (parent === undefined || !inputs.activeTaskTypes.has(slug)) {
      drop("unknown-task-type");
      continue;
    }
    const states = episodes.map(episodeState);
    if (!states.every((state) => state === "live")) {
      drop(states.includes("forgotten") ? "forgotten-only" : "unknown-episode");
      continue;
    }
    const checked = checkSkillDraft(draft, { slug, partOf: parent }, children);
    if (!checked.ok) {
      drop("skill-refused");
      skillRefusals[checked.reason] += 1;
      continue;
    }
    skillDrafts.push({ task_type: slug, episodes, files: checked.files });
  }

  // Style texts (STY-1, STY-2): one per section or person; each line kept only when it cites a live episode or a note
  // he wrote (his own words and his edits), as page lines are; a text with no cited line left is dropped whole.
  // BT-5h/T-0249 (STY-1, STY-4): or when it cites his correction: an entry of that date naming this text's file whose
  // FIRST quoted text (his words) is the line, after one optional "- ", and no entry for that file at or after it
  // quoting the line as the line Zaki wrote (the second quoted text, never a source). Unreadable corrections keep the
  // whole text out, so the old section stays. A failed line counts as no-citation (the orchestrator's Q1).
  const withoutDash = (text: string) => (text.startsWith("- ") ? text.slice(2) : text);
  const quotedBody = (line: string) => {
    const correction = parseCorrectionCitation(line);
    const cited = parseCitations(line) === null ? null : CITATION_PATTERN.exec(line);
    return withoutDash(correction?.body ?? cited?.[1] ?? line);
  };
  const correctionHolds = (corrections: readonly StyleCorrection[], cited: { body: string; date: string }, person: string | null) => {
    const words = withoutDash(cited.body);
    const at = corrections.findIndex((c) => c.date === cited.date && c.person === person && c.words === words);
    return at !== -1 && !corrections.slice(at).some((c) => c.person === person && quotedBody(c.line) === words);
  };
  const styleTexts: StyleText[] = [];
  const styleKeys = new Set<string>();
  for (const entry of result.style_texts ?? []) {
    const parsed = styleTextSchema.safeParse(entry);
    const key = parsed.success ? `${parsed.data.section}/${parsed.data.person ?? ""}` : "";
    if (!parsed.success || styleKeys.has(key)) {
      drop("malformed");
      continue;
    }
    styleKeys.add(key);
    const keptLines: string[] = [];
    let citedLines = 0;
    let correctionsUnread = false;
    for (const line of parsed.data.text.split("\n")) {
      if (line === "") {
        keptLines.push(line);
        continue;
      }
      const correction = parseCorrectionCitation(line);
      if (correction !== null) {
        if (inputs.styleCorrections === null) correctionsUnread = true;
        if (inputs.styleCorrections === null || !correctionHolds(inputs.styleCorrections, correction, parsed.data.person)) {
          drop("no-citation");
          continue;
        }
        keptLines.push(line);
        citedLines += 1;
        continue;
      }
      // rt1 S1: a line without a citation is dropped alone and counted, as a page line is (DRM-3).
      const ids = parseCitations(line);
      if (ids === null) {
        drop("no-citation");
        continue;
      }
      const states = ids.filter(isEpisodeId).map(episodeState);
      if (states.includes("live") || ids.some((id) => !isEpisodeId(id) && isHisNote(id))) {
        keptLines.push(line);
        citedLines += 1;
        continue;
      }
      drop(states.includes("forgotten") ? "forgotten-only" : states.includes("absent") ? "unknown-episode" : "not-his-note");
    }
    if (citedLines === 0 || correctionsUnread) continue;
    while (keptLines[0] === "") keptLines.shift();
    while (keptLines[keptLines.length - 1] === "") keptLines.pop();
    const text = keptLines.join("\n");
    // Held to the store's own section rule (T-0224) before it is kept. Every kept line is cited, the schema refused
    // the rest, and the ends are trimmed, so no input is known to fail here: a backstop, as T-0221's closing check is.
    if (!isStyleSectionText(text)) {
      drop("malformed");
      continue;
    }
    styleTexts.push({ section: parsed.data.section as StyleText["section"], person: parsed.data.person, text });
  }

  // Earlier-practice marks (LRN-9 (3)): one per episode, on a live episode whose STORED tag is the named active type.
  // A tag this same run gives the episode does not count (plan ruling Q4): it fails closed, and the mark waits a run.
  const earlierPractice: EarlierPracticeMark[] = [];
  const markedEpisodes = new Set<string>();
  for (const entry of result.earlier_practice ?? []) {
    const parsed = earlierPracticeSchema.safeParse(entry);
    if (!parsed.success || markedEpisodes.has(parsed.data.episode)) {
      drop("malformed");
      continue;
    }
    const m = parsed.data;
    markedEpisodes.add(m.episode);
    const state = episodeState(m.episode);
    if (state !== "live") {
      drop(state === "forgotten" ? "forgotten-only" : "unknown-episode");
      continue;
    }
    if (!inputs.activeTaskTypes.has(m.task_type)) {
      drop("unknown-task-type");
      continue;
    }
    if ((inputs.episodeTaskTypes.get(m.episode) ?? null) !== m.task_type) {
      drop("wrong-task-type");
      continue;
    }
    earlierPractice.push(m);
  }

  // Questions (INT-1, LRN-9 (3)): parsed alone; one per episode and reason; a live episode; a named task type active.
  const questions: QuestionEntry[] = [];
  const questionKeys = new Set<string>();
  for (const entry of result.questions ?? []) {
    const parsed = questionEntrySchema.safeParse(entry);
    const key = parsed.success ? `${parsed.data.episode}/${parsed.data.reason}` : "";
    if (!parsed.success || questionKeys.has(key)) {
      drop("malformed");
      continue;
    }
    questionKeys.add(key);
    const q = parsed.data;
    const state = episodeState(q.episode);
    if (state !== "live") {
      drop(state === "forgotten" ? "forgotten-only" : "unknown-episode");
      continue;
    }
    if (q.task_type !== null && !inputs.activeTaskTypes.has(q.task_type)) {
      drop("unknown-task-type");
      continue;
    }
    questions.push(q);
  }
  // Answered ids (INT-1): ids only, each once; an update can only remove a question the store holds.
  const questionUpdates: string[] = [];
  for (const entry of result.question_updates ?? []) {
    const parsed = questionUpdateSchema.safeParse(entry);
    if (!parsed.success || questionUpdates.includes(parsed.data)) {
      drop("malformed");
      continue;
    }
    questionUpdates.push(parsed.data);
  }

  // Trust-raise proposals (TRU-1): parsed alone; one per task type; the type active. An episode QUALIFIES when it is live,
  // closed, tagged that type and not marked earlier practice, as stored before this run, not marked earlier practice by
  // this run either (rt1 S3), and has a stored edit measure (rt1 S2, LRN-9 (2)). A proposal is kept only when it cites
  // at least 3 qualifying episodes, among them the type's 3 MOST RECENT episodes that qualified AS STORED before this run
  // (a mark this run makes is ignored for the window, rt2 B1), by start, newest first, as the episode store orders them
  // (rt1 S1: "the last episodes of that type"); it keeps only its qualifying episodes.
  const trustProposals: TrustProposal[] = [];
  const trustSlugs = new Set<string>();
  const markedThisRun = new Set(earlierPractice.map((mark) => mark.episode));
  // The "latest 3" window is taken over what was stored before this run alone (rt2 B1): a mark this run makes cannot push
  // the newest episodes out of it; it only stops an episode counting.
  const qualifiedAsStored = (id: string, slug: string) => {
    const stored = inputs.episodeStatuses?.get(id);
    return (
      stored !== undefined &&
      episodeState(id) === "live" &&
      (inputs.episodeTaskTypes.get(id) ?? null) === slug &&
      stored.status === "closed" &&
      !stored.earlierPractice &&
      stored.editMeasure !== null
    );
  };
  const qualifies = (id: string, slug: string) => qualifiedAsStored(id, slug) && !markedThisRun.has(id);
  const startedOf = (id: string) => Date.parse(inputs.episodeStatuses?.get(id)?.started ?? "");
  for (const entry of result.trust_proposals ?? []) {
    const parsed = trustProposalSchema.safeParse(entry);
    if (!parsed.success || trustSlugs.has(parsed.data.task_type)) {
      drop("malformed");
      continue;
    }
    const t = parsed.data;
    trustSlugs.add(t.task_type);
    if (!inputs.activeTaskTypes.has(t.task_type)) {
      drop("unknown-task-type");
      continue;
    }
    const counted = [...new Set(t.episodes)].filter((id) => qualifies(id, t.task_type));
    const latest = [...(inputs.episodeStatuses?.keys() ?? [])]
      .filter((id) => qualifiedAsStored(id, t.task_type))
      .sort((a, b) => startedOf(b) - startedOf(a) || (a < b ? 1 : a > b ? -1 : 0))
      .slice(0, MIN_TRUST_EPISODES);
    if (counted.length < MIN_TRUST_EPISODES || !latest.every((id) => counted.includes(id))) {
      drop("too-few-episodes");
      continue;
    }
    trustProposals.push({ ...t, episodes: counted });
  }

  return { kept: { episodeUpdates, proposals, pages, addresses, history, skillDrafts, styleTexts, earlierPractice, questions, questionUpdates, trustProposals }, dropped, refusedPages, skillRefusals };
}
