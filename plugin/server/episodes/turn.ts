// What one finished turn adds to an episode (BT-5f/T-0189: TRD Part K, EPI-3 and EPI-5; GTH-13).
//
// Agent control: an episode is read later by the learning run (Part L), so what this file copies out
// of a turn is what can reach a future session's prompt. It reads a timeline item by ALLOW-LIST, never
// by copying: his words (each user_message's text, except Zaki's own first message of a task
// session), the turn's last assistant_message's text, and for
// each tool call its name, plus a file path for a read, edit or write, or a skill's name for the Skill
// tool. Every other item and field (reasoning, tool inputs and outputs, errors, todos, sub-agent logs,
// earlier replies) is never read. Every text passes the secret pass whole, before any cut (red-team
// round 1, B1: a cut made first, then shrunk by the pass, moved part of a token into the kept text);
// a text too long to pass is replaced by UNCHECKED_TEXT.
//
// The item shapes are those Paseo 0.19.1 declares (@getpaseo/protocol AgentTimelineItem); items arrive
// as unknown and every field is checked before it is used.
import nodePath from "node:path";
import {
  EPISODE_CAPS,
  EPISODE_OPEN_DAYS,
  episodeSchema,
  episodeTriggerSchema,
  learnedSkillSlug,
  type Episode,
  type EpisodeSource,
  type EpisodeTrigger,
} from "../../shared/episodes";
import { TASK_CAPS, type Task } from "../../shared/tasks";
import { redactText } from "../gather/redact";
import { ZAKI_WROTE_MARKER } from "../tasks/start";

export type PathApi = Pick<typeof nodePath.posix, "isAbsolute" | "join" | "relative" | "sep">;

export interface TurnDelta {
  turnId: string;
  words: string[];
  /** Whether words[0] is the turn's first user_message (appendTurn drops it in a task episode's first recorded turn). */
  firstMessageInWords: boolean;
  steps: string[];
  brainPages: string[];
  filesWritten: string[];
  lastReply: string | null;
  /** LRN-9 (1), BT-5h/T-0235: the slugs of learned skills whose Skill call completed, in call order, each once. */
  learnedSkills: string[];
  /** Skill calls to a learned skill's name that carried no status at all (logged by capture; never counted as used). */
  skillCallsWithoutStatus: number;
}

export interface TurnWhere {
  /** The Zaki folder, absolute. */
  zakiFolder: string;
  /** Path rules of the machine the paths come from; the daemon's own by default. */
  pathApi?: PathApi;
}

/** A tool name the plugin writes; any other is written as UNKNOWN_TOOL. */
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,128}$/;
const UNKNOWN_TOOL = "unknown tool";
/** A connector's tool (an MCP tool): its name only, whatever its detail carries (EPI-3). */
const CONNECTOR_PREFIX = "mcp__";
const SKILL_TOOL = "Skill";
/**
 * A skill's name as Claude Code's Skill tool takes it (a plugin skill is "plugin:skill"); Paseo shows it as the detail's
 * label. 65 characters at most: a learned skill is "zaki-" and a 60-character slug (T-0220 MEASURED that such a name works).
 */
const SKILL_NAME = /^[a-z0-9][a-z0-9_:-]{0,64}$/;
/** Paseo's declared status of a tool call that finished (@getpaseo/protocol 0.19.1); T-0220: a skill not installed fails. */
const COMPLETED = "completed";
const FILE_TOOL_DETAILS = new Set(["read", "edit", "write"]);
const WIKI_FOLDER = "wiki";

type Record_ = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is Record_ => typeof value === "object" && value !== null && !Array.isArray(value);
const stringField = (value: Record_, key: string): string | null => {
  const field = Object.hasOwn(value, key) ? value[key] : undefined;
  return typeof field === "string" ? field : null;
};

const cut = (text: string, max: number): string => {
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join("") : text;
};

/**
 * The longest text the secret pass is run on, in UTF-16 units: the pass's speed bound is set on 1 MiB
 * inputs (GTH-13 notes, BT-2/T-0073 and T-0074). A longer text is never cut and passed, because the
 * pass shrinks what it removes and a cut part of a secret matches no shape; it is replaced whole.
 */
export const MAX_CHECKED_UNITS = 1024 * 1024;
export const UNCHECKED_TEXT = "[text too long to check for secrets]";

/**
 * A text shown as a block: line endings to LF, control characters other than line break and tab
 * dropped, the secret pass over the whole text, then the cap. Null when nothing but spaces is left.
 */
function blockText(raw: string, max: number): string | null {
  if (raw.length > MAX_CHECKED_UNITS) return UNCHECKED_TEXT;
  const lf = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
  const text = cut(redactText(lf).text, max);
  return text.trim() === "" ? null : text;
}

/**
 * Text the learning run settled (a summary or an outcome, DRM-3) as an episode keeps it: blockText's clean-up, secret
 * pass and cap. Null when nothing but spaces is left.
 */
export function learnedText(raw: string, max: number): string | null {
  return blockText(raw, max);
}

/**
 * A text shown as one line: the secret pass over the whole raw text, then every control character
 * becomes a space, trimmed, then the cap. The pass runs first because some shapes need the line breaks
 * (a key block, a table; red-team round 2, S1); the marker holds no control character.
 */
function lineText(raw: string, max: number): string | null {
  if (raw.length > MAX_CHECKED_UNITS) return UNCHECKED_TEXT;
  // Line and paragraph separators too: JSON leaves them unescaped and a frontmatter line cannot hold them (red-team round 1, S1).
  const flat = redactText(raw).text.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, " ");
  const text = cut(flat.trim(), max).trim();
  return text === "" ? null : text;
}

/** The page's path as "wiki/..." when `filePath` is an absolute path inside the Zaki folder's wiki/, else null. */
function brainPage(filePath: string, where: TurnWhere): string | null {
  const api = where.pathApi ?? nodePath;
  if (!api.isAbsolute(filePath)) return null;
  const relative = api.relative(api.join(where.zakiFolder, WIKI_FOLDER), filePath);
  if (relative === "" || relative === ".." || relative.startsWith(`..${api.sep}`) || api.isAbsolute(relative)) return null;
  return [WIKI_FOLDER, ...relative.split(api.sep)].join("/");
}

/** MEASURED by T-0188 (Paseo 0.19.1): the Skill tool's detail is plain_text with the skill's name as its label; its text is never read. */
function skillName(detail: Record_): string | null {
  if (stringField(detail, "type") !== "plain_text") return null;
  const name = stringField(detail, "label");
  return name !== null && SKILL_NAME.test(name) ? name : null;
}

/** What one turn adds, from that turn's timeline items. */
export function turnDelta(turnId: string, items: readonly unknown[], where: TurnWhere): TurnDelta {
  const words: string[] = [];
  const steps: string[] = [];
  const brainPages: string[] = [];
  const filesWritten: string[] = [];
  const seenCalls = new Set<string>();
  // T-0235: each learned skill call in order, and whether every entry of it completed; by call id when it has one.
  const learnedCalls: { slug: string; completed: boolean }[] = [];
  const learnedById = new Map<string, { slug: string; completed: boolean }>();
  let skillCallsWithoutStatus = 0;
  let lastRaw: string | null = null;
  let userMessages = 0;
  let firstMessageInWords = false;

  for (const item of items) {
    if (!isRecord(item)) continue;
    const type = stringField(item, "type");
    const text = stringField(item, "text");
    if (type === "user_message" && text !== null) {
      userMessages++;
      // Zaki's own message, though it shows as his (red-team round 1, B2; the Human's ruling 2026-12-10).
      if (text.includes(ZAKI_WROTE_MARKER)) continue;
      const words_ = blockText(text, EPISODE_CAPS.messageChars);
      if (words_ !== null) {
        if (userMessages === 1) firstMessageInWords = true;
        words.push(words_);
      }
    } else if (type === "assistant_message" && text !== null) {
      lastRaw = text;
    } else if (type === "tool_call") {
      const callId = stringField(item, "callId");
      const status = stringField(item, "status");
      if (callId !== null) {
        if (seenCalls.has(callId)) {
          // A call listed again counts as used only while every entry of it completed (fail closed).
          const learned = learnedById.get(callId);
          if (learned !== undefined && status !== COMPLETED) learned.completed = false;
          continue;
        }
        seenCalls.add(callId);
      }
      const rawName = stringField(item, "name");
      const name = rawName !== null && TOOL_NAME.test(rawName) ? rawName : UNKNOWN_TOOL;
      const detail = isRecord(item.detail) ? item.detail : {};
      const detailType = stringField(detail, "type");
      const filePath = stringField(detail, "filePath");
      if (name.startsWith(CONNECTOR_PREFIX)) {
        steps.push(name);
      } else if (name === SKILL_TOOL) {
        const skill = skillName(detail);
        steps.push(skill === null ? SKILL_TOOL : `${SKILL_TOOL} ${skill}`);
        const slug = skill === null ? null : learnedSkillSlug(skill);
        if (slug !== null) {
          if (status === null) skillCallsWithoutStatus++;
          const learned = { slug, completed: status === COMPLETED };
          learnedCalls.push(learned);
          if (callId !== null) learnedById.set(callId, learned);
        }
      } else if (detailType !== null && FILE_TOOL_DETAILS.has(detailType) && filePath !== null) {
        const shown = lineText(filePath, EPISODE_CAPS.lineChars);
        const step = shown === null ? name : lineText(`${name} ${shown}`, EPISODE_CAPS.lineChars);
        steps.push(step ?? name);
        if (shown === null) continue;
        if (detailType === "read") {
          const page = brainPage(filePath, where);
          const shownPage = page === null ? null : lineText(page, EPISODE_CAPS.lineChars);
          if (shownPage !== null && !brainPages.includes(shownPage)) brainPages.push(shownPage);
        } else if (!filesWritten.includes(shown)) {
          filesWritten.push(shown);
        }
      } else {
        steps.push(name);
      }
    }
  }
  const lastReply = lastRaw === null ? null : blockText(lastRaw, EPISODE_CAPS.replyChars);
  const learnedSkills = [...new Set(learnedCalls.filter((call) => call.completed).map((call) => call.slug))];
  return { turnId, words, firstMessageInWords, steps, brainPages, filesWritten, lastReply, learnedSkills, skillCallsWithoutStatus };
}

export interface NewEpisodeInput {
  id: string;
  /** Null only for a history episode (TTY-6). */
  session: string | null;
  title: string | null;
  kind: Episode["kind"];
  task: string | null;
  project: string | null;
  /** ISO time of the episode's first turn. */
  started: string;
  /** A task's trigger (triggerFromTask); a chat's is set from his first message by appendTurn. */
  trigger: EpisodeTrigger | null;
}

/** The date EPISODE_OPEN_DAYS after an ISO time, as YYYY-MM-DD (UTC). */
function closeBy(at: string): string {
  return new Date(Date.parse(at) + EPISODE_OPEN_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** A new open episode with no turn yet. Throws when the result is not a valid episode. */
export function newEpisode(input: NewEpisodeInput): Episode {
  return episodeSchema.parse({
    id: input.id,
    session: input.session,
    title: input.title === null ? null : lineText(input.title, EPISODE_CAPS.titleChars),
    kind: input.kind,
    task: input.task,
    project: input.project,
    started: input.started,
    last_turn: input.started,
    close_by: closeBy(input.started),
    status: "open",
    task_type: null,
    skill_used: null,
    edit_measure: null,
    earlier_practice: null,
    turns: [],
    trigger: input.trigger,
    words: [],
    steps: [],
    brain_pages: [],
    files_written: [],
    last_reply: null,
    verdict: [],
    summary: null,
    outcome: null,
  });
}

/** `older` then `newer`, each value once at its newest place, the newest `max` kept. */
function newestUnique(older: readonly string[], newer: readonly string[], max: number): string[] {
  const merged = [...older.filter((value) => !newer.includes(value)), ...newer];
  return merged.slice(-max);
}

/**
 * The episode with one more turn, at ISO time `at`. A turn already recorded leaves it unchanged (EPI-2:
 * at most once by turn id). Throws when the result is not a valid episode.
 */
export function appendTurn(episode: Episode, delta: TurnDelta, at: string): Episode {
  if (episode.turns.includes(delta.turnId)) return episode;
  // A task session's first message is Zaki's (TSK-8), even when it lacks the marker: the first turn
  // recorded drops it, failing closed when catch-up records a later turn first (B2, ruled 2026-12-10).
  const words =
    episode.kind === "task" && episode.turns.length === 0 && delta.firstMessageInWords ? delta.words.slice(1) : delta.words;
  const trigger: EpisodeTrigger | null =
    episode.trigger ?? (episode.kind !== "task" && words.length > 0 ? { kind: "message", text: words[0] } : null);
  return episodeSchema.parse({
    ...episode,
    last_turn: at,
    close_by: closeBy(at),
    turns: [...episode.turns, delta.turnId],
    trigger,
    words: [...episode.words, ...words].slice(-EPISODE_CAPS.messages),
    steps: [...episode.steps, ...delta.steps].slice(-EPISODE_CAPS.steps),
    brain_pages: newestUnique(episode.brain_pages, delta.brainPages, EPISODE_CAPS.brainPages),
    files_written: newestUnique(episode.files_written, delta.filesWritten, EPISODE_CAPS.filesWritten),
    last_reply: delta.lastReply ?? episode.last_reply,
  });
}

/**
 * A task's trigger (EPI-3): its title, its next step as it stood at Start, and each source's note path,
 * link and author. Never a source's quote or the brief (EPI-5). A source whose link holds a secret is
 * left out. Throws when the result is not a valid trigger.
 */
export function triggerFromTask(task: Task): EpisodeTrigger {
  const sources: EpisodeSource[] = [];
  for (const source of task.sources) {
    if (redactText(source.link).count > 0) continue;
    const author = source.author === null ? null : lineText(source.author, TASK_CAPS.author);
    sources.push({ note: source.note, link: source.link, author });
  }
  return episodeTriggerSchema.parse({
    kind: "task",
    title: blockText(task.title, TASK_CAPS.title),
    nextStep: blockText(task.nextStep, TASK_CAPS.nextStep),
    sources,
  });
}

/** A plugin-made episode id: "e-" and 12 lowercase hex digits from six random bytes. */
export function newEpisodeId(randomBytes: (count: number) => Uint8Array): string {
  return "e-" + Buffer.from(randomBytes(6)).toString("hex");
}
