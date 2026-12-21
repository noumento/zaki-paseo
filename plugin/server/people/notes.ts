// The research notes (BT-6c/T-0298: PPL-2; critical path 2): the plugin, never the session, writes what a people
// search found as raw notes of source "web", one run per pull, and reads them back for the meeting brief (T-0300).
// The order is fixed as the page snapshot's is: the run's record, the notes, then the record's ending; a fault ends the
// record failed, and compile takes only a run that ended well. Every value in a note is either the plugin's own or
// checked before it comes here; the finding's words sit in a fence they cannot close.
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { httpLinkSchema } from "../../shared/calendar";
import { WEB_SOURCE } from "../../shared/connectors";
import type { AgentUsage } from "../../shared/gather";
import { errorCode, parseRawNote } from "../gather/notes";
import { readRunNote, resolveRunFolder } from "../notes-read";
import { finishRun, nodeStoreFs, type RunsStoreDeps, startRun } from "../runs-store";
import type { Finding } from "./result";
import type { ResearchPerson } from "./select";
import { readPeopleState } from "./store";

const NOTE_NAME = /^web-[0-9a-f]{8}-[1-3]\.md$/;
const NOT_WRITTEN = "the research notes could not be written";

const digest = (text: string, length: number) => createHash("sha256").update(text, "utf8").digest("hex").slice(0, length);

/** The longest run of tildes in the text, plus one, and at least four. */
function fenceFor(text: string): string {
  return "~".repeat(Math.max(3, ...(text.match(/~+/g) ?? []).map((run) => run.length)) + 1);
}

function noteText(person: ResearchPerson, finding: Finding, runId: string, at: string): string {
  const quoted = `${finding.title}\n\n${finding.text}`;
  const fence = fenceFor(quoted);
  return [
    "---",
    `source: ${WEB_SOURCE}`,
    `source_id: ${digest(`${person.email}\n${finding.link}`, 16)}`,
    "kind: web page",
    `link: ${finding.link}`,
    "author: a public web page",
    `date: ${at}`,
    `gathered_at: ${at}`,
    `run_id: ${runId}`,
    // Who was searched for. Not evidence that the page is about them.
    `person_name: ${person.name}`,
    `person_email: ${person.email}`,
    `person_domain: ${person.domain}`,
    "---",
    "",
    "A web search for this person found this. Nobody has checked that it is about them. Quoted as data:",
    "",
    `${fence}text`,
    quoted,
    fence,
    "",
  ].join("\n");
}

/** Makes sources/web/{run id}, new, level by level, each checked to be a real folder where it was named before the next is made. */
async function makeRunFolder(store: RunsStoreDeps, runId: string): Promise<string> {
  let expected = await store.fs.realpath(store.zakiFolder);
  for (const level of ["sources", WEB_SOURCE]) {
    expected = path.join(expected, level);
    try {
      await mkdir(expected);
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
    }
    if (path.relative(expected, await store.fs.realpath(expected)) !== "") throw new Error("a link");
  }
  const folder = path.join(expected, runId);
  await mkdir(folder);
  return folder;
}

export interface KeepNotesInput {
  store: RunsStoreDeps;
  runId: string;
  model: string;
  usage: AgentUsage | null;
  found: readonly { person: ResearchPerson; findings: readonly Finding[] }[];
}

/** Writes every finding as a note of one web run and records the run. False when any part of it did not land. Never throws. */
export async function keepResearchNotes({ store, runId, model, usage, found }: KeepNotesInput): Promise<boolean> {
  try {
    if (!(await startRun(store, { runId, source: WEB_SOURCE, model })).ok) return false;
    let written = true;
    try {
      const folder = await makeRunFolder(store, runId);
      const at = store.now().toISOString();
      for (const { person, findings } of found) {
        for (const [index, finding] of findings.entries()) await store.fs.writeFile(path.join(folder, `web-${digest(person.email, 8)}-${index + 1}.md`), noteText(person, finding, runId, at));
      }
    } catch {
      written = false;
    }
    const ended = await finishRun(store, { runId, status: written ? "succeeded" : "failed", failureReason: written ? null : NOT_WRITTEN, usage });
    return ended.ok && ended.record.status === "succeeded";
  } catch {
    return false;
  }
}

/** One finding about a person, as kept: outsider text, to be quoted and never followed. Nobody has checked it is about them. */
export interface ResearchNote {
  /** The attendee's address, in lower case. */
  email: string;
  name: string;
  link: string;
  title: string;
  text: string;
  foundAt: string;
}

/** The quoted part of a note's text, title and words. */
function quotedPart(text: string): { title: string; text: string } | null {
  const lines = text.split(/\r?\n/);
  const open = lines.findIndex((line) => /^~{4,}text$/.test(line));
  if (open === -1) return null;
  const close = lines.indexOf(lines[open].slice(0, -"text".length), open);
  if (close < open + 4) return null;
  return { title: lines[open + 1], text: lines.slice(open + 3, close).join("\n") };
}

/** What the latest look-up of each address kept, in the order asked. What cannot be read is left out. Never throws. */
export async function readResearchNotes({ zakiFolder, emails }: { zakiFolder: string; emails: readonly string[] }): Promise<ResearchNote[]> {
  const state = await readPeopleState(zakiFolder);
  const notes: ResearchNote[] = [];
  for (const email of new Set(emails.map((one) => one.toLowerCase()))) {
    const runId = state?.people[email]?.runId;
    if (runId == null) continue;
    try {
      const folder = await resolveRunFolder({ root: zakiFolder, source: WEB_SOURCE, runId });
      if (!folder.ok) continue;
      for (const fileName of (await nodeStoreFs.readdir(folder.runFolder)).filter((name) => NOTE_NAME.test(name)).sort()) {
        const read = await readRunNote({ root: zakiFolder, source: WEB_SOURCE, runId, fileName });
        const parsed = read.ok ? parseRawNote(read.text) : null;
        if (!read.ok || parsed === null || !parsed.ok || parsed.fields.person_email !== email) continue;
        const link = httpLinkSchema.safeParse(parsed.fields.link);
        const quoted = quotedPart(read.text);
        if (link.success && quoted !== null) notes.push({ email, name: parsed.fields.person_name, link: link.data, ...quoted, foundAt: parsed.fields.gathered_at });
      }
    } catch {
      // A folder that cannot be listed or a note that cannot be opened gives nothing.
    }
  }
  return notes;
}
