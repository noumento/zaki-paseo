// His addresses (BT-5g/T-0213: TTY-6, DRM-5). know-how/me.md says who "he" is: one address or handle per line, at
// most 20, each an email address, an @handle or a phone number (isAddressShape). Only the plugin writes it (sessions
// are denied edits to it, T-0203), and only on his word: Confirm on the card, or one line added or removed on the
// status page. The learning run's guess waits in state/me-proposal.json until he answers; a proposal never
// replaces a waiting one and never touches a me.md that exists in any state, readable or not.
//
// File safety is the task type store's (T-0203) and the proposals store's (T-0204), imported, never copied:
// know-how/ must be a real folder exactly where it is named (childFolder), me.md a plain file with one name under
// exactly that name (isOwnName, isLoneFileOrMissing), opened without following a link and checked again once
// opened, written whole (writeWhole: a temporary file, then a rename); the proposal file goes through the
// proposals store's state-file reader and writer. A me.md with any line it cannot use is refused WHOLE, never read
// in part: an unusable line is never silently dropped. Every change to either file runs one at a time.
import path from "node:path";
import {
  addressKey,
  isAddressShape,
  ME_MAX_LINES,
  ME_PROPOSAL_FILE,
  ME_REFUSALS,
  meAddRpc,
  meConfirmRpc,
  meLaterRpc,
  type MeProposalFile,
  meProposalFileSchema,
  type MeReadOutput,
  meReadRpc,
  type MeRefusalReason,
  meRemoveRpc,
  type MeWriteOutput,
} from "../../shared/learning-rpc";
import { errorCode } from "../gather/notes";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { realpathOrNull } from "../notes-read";
import { isFullPath, isLoneFileOrMissing, isMissing, isNamedInside, nodeWriteCheckFs, type WriteCheckFs } from "../permission-checks";
import { nodeStoreFs, type StoreFs, writeWhole } from "../runs-store";
import { readStateFile, writeStateFile } from "../task-types/proposals";
import { childFolder, isOwnName, nodeTaskTypeStoreDeps, type TaskTypeStoreDeps } from "../task-types/store";
import { taskRoot } from "../tasks/store";

const KNOW_HOW = "know-how";
const ME_NAME = "me.md";
/** A me.md larger than this is not read. 20 lines of at most 254 characters fit with room to spare. */
export const MAX_ME_FILE_BYTES = 8 * 1024;

export interface MeDeps extends TaskTypeStoreDeps {
  fs: StoreFs;
  check: WriteCheckFs;
  now: () => Date;
}
export const nodeMeDeps: MeDeps = { ...nodeTaskTypeStoreDeps, fs: nodeStoreFs, check: nodeWriteCheckFs, now: () => new Date() };

/** What me.md says: no file, his lines, or a file that is there but cannot be used (which still counts as there). */
export type MeRead = { state: "missing" } | { state: "present"; addresses: string[] } | { state: "unreadable" };
/** What became of a run's proposal; a disk error is `ok: false` with its code, so the run is retried. */
/** rt1 N1: a me.md that cannot be read and a proposal file that cannot be read are told apart. */
export type MeOffer = { ok: true; outcome: "stored" | "confirmed" | "pending" | "me-unreadable" | "proposal-unreadable" } | { ok: false; code: string };

let queue: Promise<unknown> = Promise.resolve();
/** Runs every change to me.md and the proposal file one at a time in this process. */
function withMeLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

const refuse = (reason: MeRefusalReason, index?: number): MeWriteOutput & MeReadOutput =>
  index === undefined ? { ok: false, reason, message: ME_REFUSALS[reason] } : { ok: false, reason, message: ME_REFUSALS[reason], index };

/** The real know-how/ folder (null when it or the Zaki folder does not exist), or false when it is anything else. */
async function knowHowFolder(root: string, create: boolean, deps: MeDeps): Promise<string | null | false> {
  // path.join turns a leading "//" into "/" on macOS and Linux, so the folder's own text is checked first.
  if (!isFullPath(root) || !isNamedInside(root, [root])) return false;
  const realRoot = await realpathOrNull(deps.fs.realpath, root);
  if (realRoot === null) return null;
  const folder = await childFolder(realRoot, KNOW_HOW, create, deps);
  return folder.ok ? folder.folder : false;
}

/** me.md's text as his lines: a byte order mark, CRLF and blank lines allowed; any other unusable line refuses all. */
export function parseMe(text: string): string[] | null {
  const lines: string[] = [];
  const keys = new Set<string>();
  for (const raw of text.replace(/^﻿/, "").split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim() === "") continue;
    if (!isAddressShape(line) || keys.has(addressKey(line))) return null;
    keys.add(addressKey(line));
    lines.push(line);
  }
  return lines.length > ME_MAX_LINES ? null : lines;
}

/** DRM-5, TTY-6: me.md, read only as a plain file with one name directly in the real know-how/. Never throws. */
export async function readMe(root: string, deps: MeDeps = nodeMeDeps): Promise<MeRead> {
  const unreadable: MeRead = { state: "unreadable" };
  try {
    const folder = await knowHowFolder(root, false, deps);
    if (folder === false) return unreadable;
    if (folder === null) return { state: "missing" };
    if (!(await isOwnName(folder, ME_NAME, deps))) return unreadable;
    const file = path.join(folder, ME_NAME);
    let stats: { isFile(): boolean; nlink: number };
    try {
      stats = await deps.check.lstat(file);
    } catch (error) {
      return isMissing(error) ? { state: "missing" } : unreadable;
    }
    if (!stats.isFile() || stats.nlink !== 1) return unreadable;
    // The file opened must still be a plain file with one name (a link swapped in after the check is not followed).
    const opened = await deps.fs.readFileNoFollow(file, MAX_ME_FILE_BYTES);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > MAX_ME_FILE_BYTES) return unreadable;
    const lines = parseMe(opened.bytes.toString("utf8"));
    return lines === null ? unreadable : { state: "present", addresses: lines };
  } catch {
    return unreadable;
  }
}

/** Writes me.md whole with these lines; false when know-how/ or the name is not the plain one it must be. Throws a disk error. */
async function writeMe(root: string, lines: readonly string[], deps: MeDeps): Promise<boolean> {
  const folder = await knowHowFolder(root, true, deps);
  if (folder === null || folder === false) return false;
  if (!(await isOwnName(folder, ME_NAME, deps))) return false;
  const file = path.join(folder, ME_NAME);
  if (!(await isLoneFileOrMissing(file, deps.check))) return false;
  await writeWhole({ zakiFolder: root, now: deps.now, fs: deps.fs }, file, lines.join("\n") + "\n");
  return true;
}

/** The proposal file: null when missing, false when it cannot be used. Never throws. */
async function readProposal(root: string, deps: MeDeps): Promise<MeProposalFile | null | false> {
  const read = await readStateFile<{ file: MeProposalFile | null }>(
    root,
    deps.fs,
    ME_PROPOSAL_FILE,
    (value) => {
      const parsed = meProposalFileSchema.safeParse(value);
      return parsed.success ? { file: parsed.data } : null;
    },
    { file: null },
  );
  return read === null ? false : read.file;
}

const writeProposal = (root: string, deps: MeDeps, file: MeProposalFile) =>
  writeStateFile(root, deps.fs, deps.now, ME_PROPOSAL_FILE, JSON.stringify(meProposalFileSchema.parse(file), null, 2) + "\n");

const isWaiting = (file: MeProposalFile | null | false): file is MeProposalFile => file !== null && file !== false && (file.status === "open" || file.status === "later");

/**
 * TTY-6 (apply calls it after a run that succeeded): keeps the run's proposal as an open card, only when there is
 * no me.md in any state and no proposal is waiting. Never throws.
 */
export function offerAddresses(root: string, runId: string, proposal: { addresses: readonly string[]; notes: readonly string[] }, deps: MeDeps = nodeMeDeps): Promise<MeOffer> {
  return withMeLock(async (): Promise<MeOffer> => {
    const me = (await readMe(root, deps)).state;
    if (me === "unreadable") return { ok: true, outcome: "me-unreadable" };
    if (me !== "missing") return { ok: true, outcome: "confirmed" };
    const waiting = await readProposal(root, deps);
    if (waiting === false) return { ok: true, outcome: "proposal-unreadable" };
    if (isWaiting(waiting)) return { ok: true, outcome: "pending" };
    await writeProposal(root, deps, { schema: 1, status: "open", run_id: runId, created: deps.now().toISOString(), addresses: [...proposal.addresses], notes: [...proposal.notes] });
    return { ok: true, outcome: "stored" };
  }).catch((error: unknown): MeOffer => ({ ok: false, code: errorCode(error) }));
}

/** His lines and the waiting proposal, for the card and the status page. */
export async function readMeState(root: string, deps: MeDeps = nodeMeDeps): Promise<MeReadOutput> {
  const me = await readMe(root, deps);
  if (me.state === "unreadable") return refuse("me-unreadable");
  if (me.state === "present") return { ok: true, confirmed: me.addresses, proposal: null };
  const waiting = await readProposal(root, deps);
  if (waiting === false) return refuse("proposal-unreadable");
  return { ok: true, confirmed: null, proposal: isWaiting(waiting) ? { status: waiting.status as "open" | "later", addresses: waiting.addresses } : null };
}

/** The refusal for a list of lines he sent, or null when every line may be written. */
function checkLines(lines: readonly string[]): MeWriteOutput | null {
  if (lines.length === 0) return refuse("empty");
  if (lines.length > ME_MAX_LINES) return refuse("too-many");
  const keys = new Set<string>();
  for (const [index, line] of lines.entries()) {
    if (!isAddressShape(line)) return refuse("bad-shape", index);
    if (keys.has(addressKey(line))) return refuse("duplicate", index);
    keys.add(addressKey(line));
  }
  return null;
}

/** Runs one change under the lock; a disk error is the fixed unwritable refusal. */
const change = (work: () => Promise<MeWriteOutput>): Promise<MeWriteOutput> => withMeLock(work).catch((): MeWriteOutput => refuse("unwritable"));

/** TTY-6, Confirm: writes me.md with exactly his lines, only while there is no me.md and a proposal waits. */
export function confirmMe(root: string, addresses: readonly string[], deps: MeDeps = nodeMeDeps): Promise<MeWriteOutput> {
  return change(async () => {
    const me = await readMe(root, deps);
    if (me.state === "unreadable") return refuse("me-unreadable");
    if (me.state === "present") return refuse("already-confirmed");
    const waiting = await readProposal(root, deps);
    if (waiting === false) return refuse("proposal-unreadable");
    if (!isWaiting(waiting)) return refuse("no-proposal");
    const refused = checkLines(addresses);
    if (refused !== null) return refused;
    if (!(await writeMe(root, addresses, deps))) return refuse("me-unreadable");
    try {
      await writeProposal(root, deps, { ...waiting, status: "confirmed" });
    } catch {
      // me.md stands, and its being there is what hides the card.
    }
    return { ok: true };
  });
}

/** TTY-6, Not now: the proposal waits as later, and Today stops showing it. */
export function laterMe(root: string, deps: MeDeps = nodeMeDeps): Promise<MeWriteOutput> {
  return change(async () => {
    const me = await readMe(root, deps);
    if (me.state === "unreadable") return refuse("me-unreadable");
    if (me.state === "present") return refuse("already-confirmed");
    const waiting = await readProposal(root, deps);
    if (waiting === false) return refuse("proposal-unreadable");
    if (!isWaiting(waiting)) return refuse("no-proposal");
    if (waiting.status !== "later") await writeProposal(root, deps, { ...waiting, status: "later" });
    return { ok: true };
  });
}

/** The status page's Add: one line appended to me.md (made when there is none). */
export function addMe(root: string, address: string, deps: MeDeps = nodeMeDeps): Promise<MeWriteOutput> {
  return change(async () => {
    const me = await readMe(root, deps);
    if (me.state === "unreadable") return refuse("me-unreadable");
    const lines = me.state === "present" ? me.addresses : [];
    if (!isAddressShape(address)) return refuse("bad-shape", 0);
    if (lines.some((line) => addressKey(line) === addressKey(address))) return refuse("duplicate", 0);
    if (lines.length >= ME_MAX_LINES) return refuse("too-many");
    return (await writeMe(root, [...lines, address], deps)) ? { ok: true } : refuse("me-unreadable");
  });
}

/** The status page's Remove: exactly that line out of me.md, never its last line. */
export function removeMe(root: string, address: string, deps: MeDeps = nodeMeDeps): Promise<MeWriteOutput> {
  return change(async () => {
    const me = await readMe(root, deps);
    if (me.state === "unreadable") return refuse("me-unreadable");
    if (me.state === "missing") return refuse("not-confirmed");
    const kept = me.addresses.filter((line) => line !== address);
    if (kept.length === me.addresses.length) return refuse("not-found");
    if (kept.length === 0) return refuse("last-line");
    return (await writeMe(root, kept, deps)) ? { ok: true } : refuse("me-unreadable");
  });
}

/** The five address calls. Each parses its input here, whatever the caller's type says, before any file is read. */
export function createMeHandlers(handlerDeps: ReadNoteHandlerDeps, deps: MeDeps = nodeMeDeps) {
  const rooted = async <T>(act: (root: string) => Promise<T>): Promise<T | MeWriteOutput> => {
    const root = await taskRoot(handlerDeps);
    return root.ok ? act(root.root) : refuse("settings-invalid");
  };
  return {
    read: async (input: unknown): Promise<MeReadOutput> => {
      meReadRpc.input.parse(input);
      return (await rooted((root) => readMeState(root, deps))) as MeReadOutput;
    },
    confirm: async (input: unknown): Promise<MeWriteOutput> => {
      const { addresses } = meConfirmRpc.input.parse(input);
      return rooted((root) => confirmMe(root, addresses, deps));
    },
    later: async (input: unknown): Promise<MeWriteOutput> => {
      meLaterRpc.input.parse(input);
      return rooted((root) => laterMe(root, deps));
    },
    add: async (input: unknown): Promise<MeWriteOutput> => {
      const { address } = meAddRpc.input.parse(input);
      return rooted((root) => addMe(root, address, deps));
    },
    remove: async (input: unknown): Promise<MeWriteOutput> => {
      const { address } = meRemoveRpc.input.parse(input);
      return rooted((root) => removeMe(root, address, deps));
    },
  };
}
