// The result file a prep session writes (BT-6c/T-0300: MTG-3), prep-runs/{run id}/result.json in the Zaki folder: read as
// a plain file, checked, and turned into a brief and its task drafts (which MTG-4's ticket makes into suggestions).
// Everything in it may repeat what an outsider wrote, so its text is cleaned and only checked links stay links. A bad
// link or draft costs only itself; a part that is missing, or a brief over the size limit, fails the prep.
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type Brief, BRIEF_MAX_LINKS, briefSchema, cleanText } from "../../shared/calendar";
import { runIdSchema } from "../../shared/gather";
import { taskSchema } from "../../shared/tasks";
import { errorCode } from "../gather/notes";
import { keptTarget, linkTargetsIn, safeText, targetExists } from "./links";

export const PREP_RUNS_FOLDER = "prep-runs";
export const PREP_RESULT_FILE = "result.json";
export const MAX_PREP_RESULT_BYTES = 64 * 1024;
/** Part R: the most tasks one prep may suggest. With more, none is taken. */
export const MAX_TASK_DRAFTS = 3;
const MAX_LABEL_CHARS = 200;

/** One suggested task, plain text, within a task file's own limits. */
export const taskDraftSchema = z.strictObject({ title: taskSchema.shape.title, brief: taskSchema.shape.brief, nextStep: taskSchema.shape.nextStep });
export type TaskDraft = z.output<typeof taskDraftSchema>;

export type PrepResult = { ok: true; brief: Brief; tasks: TaskDraft[]; dropped: { links: number; tasks: number } } | { ok: false; reason: string };

/** The file as the session writes it. A key not listed is ignored. */
const resultSchema = z.object({
  status: z.literal("finished"),
  run_id: z.string(),
  expected: z.string(),
  about: z.string(),
  whos_coming: z.string(),
  // Left out, or not a list: none, and the brief stands.
  links: z.array(z.unknown()).catch([]),
  tasks: z.array(z.unknown()).catch([]),
});
const givenLink = z.object({ label: z.string(), target: z.string() });
const givenDraft = z.object({ title: z.string(), brief: z.string(), next_step: z.string() });

export function prepRunFolder(zakiFolder: string, runId: string): string {
  return path.join(zakiFolder, PREP_RUNS_FOLDER, runId);
}

export function prepResultPath(zakiFolder: string, runId: string): string {
  return path.join(prepRunFolder(zakiFolder, runId), PREP_RESULT_FILE);
}

/**
 * Makes prep-runs/{run id} one level at a time, as compile's makeResultFolder does: a level that is a link is refused
 * before the next is made, and the run's folder must be new. Returns why not, or null.
 */
export async function makePrepRunFolder(zakiFolder: string, runId: string): Promise<string | null> {
  if (!runIdSchema.safeParse(runId).success) return "the prep's run id is not valid";
  const levels = [PREP_RUNS_FOLDER, runId];
  try {
    const realRoot = await realpath(zakiFolder);
    for (let index = 1; index <= levels.length; index++) {
      const current = path.join(zakiFolder, ...levels.slice(0, index));
      try {
        await mkdir(current);
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
        if (index === levels.length) return "the prep's folder already exists";
      }
      if (path.relative(path.join(realRoot, ...levels.slice(0, index)), await realpath(current)) !== "") {
        return "the prep's folder is not a plain folder inside the Zaki folder";
      }
    }
  } catch (error) {
    return `the prep's folder could not be made (${errorCode(error)})`;
  }
  return null;
}

const oneLine = (text: string) => cleanText(text).replace(/\s+/g, " ").trim();

function draftOf(value: unknown): TaskDraft | null {
  const given = givenDraft.safeParse(value);
  if (!given.success) return null;
  // A task file refuses a line that starts with "#".
  const section = (text: string) => cleanText(cleanText(text).replace(/^[ \t]*#+[ \t]*/gm, ""));
  return taskDraftSchema.safeParse({ title: oneLine(given.data.title), brief: section(given.data.brief), nextStep: section(given.data.next_step) }).data ?? null;
}

/** Reads and checks a finished session's result. Never rejects; a reason never repeats the file's text. */
export async function readPrepResult(zakiFolder: string, runId: string): Promise<PrepResult> {
  const refuse = (reason: string): PrepResult => ({ ok: false, reason });
  let text: string;
  try {
    const file = prepResultPath(zakiFolder, runId);
    // lstat never follows a link; a file with a second name is refused like a link.
    const stats = await lstat(file);
    if (!stats.isFile() || stats.nlink !== 1) return refuse("the result file is not a plain file");
    if (stats.size > MAX_PREP_RESULT_BYTES) return refuse("the result file is too large to read");
    text = await readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return refuse("the session wrote no result file, so the prep did not finish");
    return refuse(`the result file could not be read (${errorCode(error)})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("the result file is not valid JSON");
  }
  const parsed = resultSchema.safeParse(value);
  if (!parsed.success) return refuse("the result file does not match the expected format");
  const given = parsed.data;
  if (given.run_id !== runId) return refuse("the result file names another prep");

  const texts = [given.expected, given.about, given.whos_coming].map(cleanText);
  if (texts.includes("")) return refuse("the brief has an empty part");
  const listed = given.links.map((entry) => {
    const one = givenLink.safeParse(entry).data;
    const label = one === undefined ? "" : oneLine(oneLine(one.label).slice(0, MAX_LABEL_CHARS));
    return { label, target: one === undefined ? null : keptTarget(one.target.trim()) };
  });
  const usable = new Set<string>();
  for (const target of new Set([...texts.flatMap(linkTargetsIn), ...listed.flatMap((entry) => entry.target ?? [])])) {
    if (await targetExists(zakiFolder, target)) usable.add(target);
  }
  const links = listed.flatMap(({ label, target }) => (label !== "" && target !== null && usable.has(target) ? [{ label, target }] : [])).slice(0, BRIEF_MAX_LINKS);
  const [expected, about, whosComing] = texts.map((part) => safeText(part, usable));
  // Every other rule of the schema already holds here, so what is left to refuse is the size (MTG-3).
  const brief = briefSchema.safeParse({ expected, about, whosComing, links });
  if (!brief.success) return refuse("the brief is longer than 12,000 characters");

  const tasks = given.tasks.length > MAX_TASK_DRAFTS ? [] : given.tasks.flatMap((entry) => draftOf(entry) ?? []);
  return { ok: true, brief: brief.data, tasks, dropped: { links: given.links.length - links.length, tasks: given.tasks.length - tasks.length } };
}
