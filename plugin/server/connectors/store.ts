// BT-5b/T-0121 (TRD Part H: SRC-4, SRC-5, SRC-6, SRC-8, SRC-9, SRC-11): the plugin's two connector files.
// state/connectors.json holds his switches and rulings; state/connector-asks.json holds the asks a background
// session raised. They are two files so that recording an ask can never rewrite a ruling. Each is read afresh
// on every call, only as a plain file with one name, at most 64 KiB, in the Zaki folder's own state/ folder
// by real path (the ontology reader's rules); a file it cannot use answers unreadable, which switches every
// connector off and allows no tool, and is never rewritten. When the connectors file is missing it is
// seeded once (SRC-5). Every write, the seed included, runs one at a time in this process, re-reads inside
// that turn, is checked against the file's schema and the reader's cap before anything is written, and
// goes through the runs store's atomic write. A ruling is written before its ask is removed, so a fault
// between the two leaves an ask that openAsks no longer counts, never a lost ruling. Nothing here writes a
// Claude Code settings file (SRC-11). Never throws.
import path from "node:path";
import type { z } from "zod";
import {
  type AskJob,
  askJobs,
  ASKS_FILE,
  type ConnectorAsk,
  connectorAsksFileSchema,
  connectorsFileSchema,
  CONNECTORS_FILE,
  cleanAskDescription,
  collidingServers,
  isChangingTool,
  parseFullToolName,
  type Ruling,
  sourceIdFor,
} from "../../shared/connectors";
import { isFullPath, isNamedInside } from "../permission-checks";
import { isRefusal, nodeStoreFs, openStateDir, type RunsStoreDeps, type StoreFs, writeWhole } from "../runs-store";

/** The most bytes of either file the reader reads; a longer file is refused, and no write makes one. */
export const MAX_CONNECTORS_FILE_BYTES = 64 * 1024;
export const MAX_ASKS_FILE_BYTES = 64 * 1024;

/**
 * SRC-5's one-time carry-over, the only connector names in plugin code (SRC-1): Notion, and the two tools
 * the Human approved for gathers in BT-1 (GTH-5 T-0040 note).
 */
export const SEED_SERVER = "claude_ai_Notion";
export const SEED_ALLOWED_TOOLS: readonly string[] = ["mcp__claude_ai_Notion__notion-search", "mcp__claude_ai_Notion__notion-fetch"];
/** The settings' source id that switches the seed's connector on. */
const SEED_SOURCE_ID = "notion";

export interface ConnectorsStoreDeps {
  fs: StoreFs;
  now: () => Date;
}
export const nodeConnectorsDeps: ConnectorsStoreDeps = { fs: nodeStoreFs, now: () => new Date() };

/** What every consumer reads. Both lists are empty unless the status is valid. */
export type ConnectorsView = { status: "valid" | "unreadable"; switchedOn: string[]; rulings: Ruling[] };
export type AsksView = { status: "valid" | "unreadable"; asks: ConnectorAsk[] };

type FileRead<T> = { status: "valid"; value: T } | { status: "no-file" } | { status: "unreadable" };

/** The Zaki folder's own state/ folder by real path; null when missing, false when it is anything else. */
async function ownStateDir(zakiFolder: string, fs: StoreFs, create: boolean): Promise<string | null | false> {
  const store: RunsStoreDeps = { zakiFolder, fs, now: () => new Date() };
  const dir = await openStateDir(store, null, create);
  if (isRefusal(dir)) return false;
  if (dir === null) return null;
  return path.relative(path.join(await fs.realpath(zakiFolder), "state"), await fs.realpath(dir)) === "" ? dir : false;
}

/** One file in the Zaki folder's own state/ folder, looked up as a plain file with one name. Never throws. */
async function findStateFile(zakiFolder: string, name: string, fs: StoreFs): Promise<{ status: "file"; file: string } | { status: "no-file" } | { status: "unreadable" }> {
  // No lookup at all for a folder whose text is not a full path (as the ontology reader does).
  if (!isFullPath(zakiFolder) || !isNamedInside(zakiFolder, [zakiFolder])) return { status: "unreadable" };
  try {
    const dir = await ownStateDir(zakiFolder, fs, false);
    if (dir === false) return { status: "unreadable" };
    if (dir === null) return { status: "no-file" };
    const file = path.join(dir, name);
    let stats: { isFile(): boolean; nlink: number };
    try {
      stats = await fs.lstat(file);
    } catch (error) {
      if ((error as { code?: unknown }).code !== "ENOENT") return { status: "unreadable" };
      // Windows answers ENOENT, where POSIX answers ENOTDIR, for a name under a plain file: "no file" is
      // trusted only when state/ lists as a folder.
      try {
        await fs.readdir(dir);
      } catch {
        return { status: "unreadable" };
      }
      return { status: "no-file" };
    }
    if (!stats.isFile() || stats.nlink !== 1) return { status: "unreadable" };
    return { status: "file", file };
  } catch {
    return { status: "unreadable" };
  }
}

/** One state file, read as a plain file with one name within the cap, then parsed. Never throws. */
export async function readStateFile<T>(zakiFolder: string, name: string, maxBytes: number, schema: z.ZodType<T>, fs: StoreFs): Promise<FileRead<T>> {
  try {
    const found = await findStateFile(zakiFolder, name, fs);
    if (found.status !== "file") return found;
    const file = found.file;
    const opened = await fs.readFileNoFollow(file, maxBytes + 1);
    if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > maxBytes) return { status: "unreadable" };
    const parsed = schema.safeParse(JSON.parse(opened.bytes.toString("utf8")));
    return parsed.success ? { status: "valid", value: parsed.data } : { status: "unreadable" };
  } catch {
    return { status: "unreadable" };
  }
}

export class FileFull extends Error {}

/**
 * Writes one state file whole. Parses first and refuses text over the reader's cap (FileFull), so the plugin
 * never writes a file it would refuse to read. Makes no Zaki folder: only state/ inside an existing one.
 */
export async function writeStateFile<T>(zakiFolder: string, name: string, maxBytes: number, schema: z.ZodType<T>, value: T, deps: ConnectorsStoreDeps): Promise<void> {
  const text = JSON.stringify(schema.parse(value), null, 2) + "\n";
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new FileFull(`${name} would be over its cap`);
  await deps.fs.realpath(zakiFolder);
  const dir = await ownStateDir(zakiFolder, deps.fs, true);
  if (dir === null || dir === false) throw Object.assign(new Error("the state folder is not the Zaki folder's own"), { code: "EOUTSIDE" });
  await writeWhole({ zakiFolder, fs: deps.fs, now: deps.now }, path.join(dir, name), text);
}

type ConnectorsFile = z.infer<typeof connectorsFileSchema>;
type AsksFile = z.infer<typeof connectorAsksFileSchema>;

const readConnectorsFile = (zakiFolder: string, fs: StoreFs) => readStateFile(zakiFolder, CONNECTORS_FILE, MAX_CONNECTORS_FILE_BYTES, connectorsFileSchema, fs);
const readAsksFile = (zakiFolder: string, fs: StoreFs) => readStateFile(zakiFolder, ASKS_FILE, MAX_ASKS_FILE_BYTES, connectorAsksFileSchema, fs);
const writeConnectorsFile = (zakiFolder: string, value: ConnectorsFile, deps: ConnectorsStoreDeps) =>
  writeStateFile(zakiFolder, CONNECTORS_FILE, MAX_CONNECTORS_FILE_BYTES, connectorsFileSchema, value, deps);
const writeAsksFile = (zakiFolder: string, value: AsksFile, deps: ConnectorsStoreDeps) => writeStateFile(zakiFolder, ASKS_FILE, MAX_ASKS_FILE_BYTES, connectorAsksFileSchema, value, deps);

const UNREADABLE: ConnectorsView = { status: "unreadable", switchedOn: [], rulings: [] };
const viewOf = (file: ConnectorsFile): ConnectorsView => ({ status: "valid", switchedOn: [...file.switchedOn], rulings: [...file.rulings] });

/** The connectors file as it is on disk, with no seed: no-file when it is missing. Never throws. */
export async function readConnectors(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<ConnectorsView | { status: "no-file"; switchedOn: string[]; rulings: Ruling[] }> {
  const read = await readConnectorsFile(zakiFolder, fs);
  if (read.status === "valid") return viewOf(read.value);
  return read.status === "no-file" ? { status: "no-file", switchedOn: [], rulings: [] } : UNREADABLE;
}

/** The asks; a missing file is no asks. Never throws. */
export async function readAsks(zakiFolder: string, fs: StoreFs = nodeStoreFs): Promise<AsksView> {
  const read = await readAsksFile(zakiFolder, fs);
  if (read.status === "valid") return { status: "valid", asks: [...read.value.asks] };
  return read.status === "no-file" ? { status: "valid", asks: [] } : { status: "unreadable", asks: [] };
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs every write to either file, and the seed, one at a time in this process. */
function withConnectorsLock<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * BT-5d/T-0177 (SRC-5 note): the name, in state/, of Set up's record of the files it wrote (the registry's
 * MANIFEST_PATH, which it writes last; named here because the registry's imports lead back to this module, and
 * pinned equal to it by test). Its presence is what tells a folder Set up has set up from one it has not.
 */
export const SETUP_RECORD_FILE = "templates.json";

/** The seed: nothing switched on unless `notionOn`; Notion's two read tools allowed either way. */
function seedFile(notionOn: boolean, deps: ConnectorsStoreDeps): ConnectorsFile {
  const at = deps.now().toISOString();
  return { schema: 1, switchedOn: notionOn ? [SEED_SERVER] : [], rulings: SEED_ALLOWED_TOOLS.map((tool) => ({ tool, answer: "allow" as const, at })) };
}

/**
 * The connectors file, seeded when missing. Call only inside the lock. Notion is switched on only in a folder
 * Set up has set up (its record is a plain file) whose settings' sources hold notion; a folder with no record
 * gets nothing switched on; a record that cannot be looked at writes nothing and answers unreadable.
 */
async function loadUnlocked(zakiFolder: string, settingsSources: readonly string[], deps: ConnectorsStoreDeps): Promise<FileRead<ConnectorsFile>> {
  const read = await readConnectorsFile(zakiFolder, deps.fs);
  if (read.status !== "no-file") return read;
  const record = await findStateFile(zakiFolder, SETUP_RECORD_FILE, deps.fs);
  if (record.status === "unreadable") return { status: "unreadable" };
  const seed = seedFile(record.status === "file" && settingsSources.includes(SEED_SOURCE_ID), deps);
  try {
    await writeConnectorsFile(zakiFolder, seed, deps);
  } catch {
    return { status: "unreadable" };
  }
  // Answer what is on disk, read back, never the value meant to be written.
  const back = await readConnectorsFile(zakiFolder, deps.fs);
  return back.status === "valid" ? back : { status: "unreadable" };
}

/**
 * SRC-4, SRC-5: the switches and rulings every consumer reads, afresh on each call. A missing file is seeded
 * once (Notion on when Set up has set up the folder and the settings' source list holds notion, otherwise
 * nothing on; Notion's two gather tools allowed either way, BT-5d/T-0177); a file that
 * cannot be used, or a seed that cannot be written, answers unreadable. Never throws.
 */
export async function loadConnectors(zakiFolder: string, settingsSources: readonly string[], deps: ConnectorsStoreDeps = nodeConnectorsDeps): Promise<ConnectorsView> {
  try {
    const read = await readConnectorsFile(zakiFolder, deps.fs);
    const loaded = read.status === "no-file" ? await withConnectorsLock(() => loadUnlocked(zakiFolder, settingsSources, deps)) : read;
    return loaded.status === "valid" ? viewOf(loaded.value) : UNREADABLE;
  } catch {
    return UNREADABLE;
  }
}

/**
 * BT-5d/T-0177: Set up, on a folder it has not set up before, writes the connectors file with nothing switched
 * on before any other write. Only when there is no file: one that exists, or that cannot be read, is never
 * rewritten. Throws when the write fails, so Set up stops before it writes its record.
 */
export function writeNewFolderConnectors(zakiFolder: string, deps: ConnectorsStoreDeps = nodeConnectorsDeps): Promise<void> {
  return withConnectorsLock(async () => {
    const read = await readConnectorsFile(zakiFolder, deps.fs);
    if (read.status !== "no-file") return;
    await writeConnectorsFile(zakiFolder, seedFile(false, deps), deps);
  });
}

export type WriteRefusal = "connectors-unreadable" | "asks-unreadable" | "full" | "unwritable";
const writeRefusal = (error: unknown): "full" | "unwritable" => (error instanceof FileFull ? "full" : "unwritable");

export type SwitchResult = { ok: true; switchedOn: string[] } | { ok: false; reason: Exclude<WriteRefusal, "asks-unreadable"> | "bad-source-id" | "source-id-collision" };

/**
 * Switches one connector on or off (his click). Switching on refuses a server whose source id SRC-2 refuses,
 * and one whose source id another switched-on connector already gives. Rulings are kept either way.
 */
export function setSwitch(
  zakiFolder: string,
  settingsSources: readonly string[],
  server: string,
  on: boolean,
  deps: ConnectorsStoreDeps = nodeConnectorsDeps,
): Promise<SwitchResult> {
  return withConnectorsLock(async (): Promise<SwitchResult> => {
    const read = await loadUnlocked(zakiFolder, settingsSources, deps);
    if (read.status !== "valid") return { ok: false, reason: "connectors-unreadable" };
    const file = read.value;
    if (file.switchedOn.includes(server) === on) return { ok: true, switchedOn: [...file.switchedOn] };
    if (on && sourceIdFor(server) === null) return { ok: false, reason: "bad-source-id" };
    if (on && collidingServers([...file.switchedOn, server]).has(server)) return { ok: false, reason: "source-id-collision" };
    const switchedOn = on ? [...file.switchedOn, server] : file.switchedOn.filter((name) => name !== server);
    try {
      await writeConnectorsFile(zakiFolder, { ...file, switchedOn }, deps);
    } catch (error) {
      return { ok: false, reason: writeRefusal(error) };
    }
    return { ok: true, switchedOn };
  }).catch((): SwitchResult => ({ ok: false, reason: "unwritable" }));
}

export type RuleResult =
  | { ok: true; ruling: Ruling; askRemoved: boolean }
  | { ok: false; reason: WriteRefusal | "bad-name" | "changing-tool" | "not-switched-on" | "not-asked" };

/**
 * SRC-9: his answer for one tool. Refuses a name outside the full form, a changing tool whatever the answer
 * (SRC-6, T-0121 Q3), a connector that is not switched on, and a tool with neither an ask nor a ruling.
 * Writes the ruling, then removes the ask; `askRemoved` is false when the second write failed.
 */
export function setRuling(
  zakiFolder: string,
  settingsSources: readonly string[],
  tool: string,
  answer: "allow" | "never",
  deps: ConnectorsStoreDeps = nodeConnectorsDeps,
): Promise<RuleResult> {
  return withConnectorsLock(async (): Promise<RuleResult> => {
    const name = parseFullToolName(tool);
    if (name === null) return { ok: false, reason: "bad-name" };
    if (isChangingTool(name.tool)) return { ok: false, reason: "changing-tool" };
    const read = await loadUnlocked(zakiFolder, settingsSources, deps);
    if (read.status !== "valid") return { ok: false, reason: "connectors-unreadable" };
    const file = read.value;
    if (!file.switchedOn.includes(name.server)) return { ok: false, reason: "not-switched-on" };
    const asks = await readAsksFile(zakiFolder, deps.fs);
    if (asks.status === "unreadable") return { ok: false, reason: "asks-unreadable" };
    const pending = asks.status === "valid" ? asks.value.asks : [];
    const asked = pending.some((ask) => ask.tool === tool);
    if (!asked && !file.rulings.some((r) => r.tool === tool)) return { ok: false, reason: "not-asked" };
    const ruling: Ruling = { tool, answer, at: deps.now().toISOString() };
    const rulings = file.rulings.some((r) => r.tool === tool) ? file.rulings.map((r) => (r.tool === tool ? ruling : r)) : [...file.rulings, ruling];
    try {
      await writeConnectorsFile(zakiFolder, { ...file, rulings }, deps);
    } catch (error) {
      return { ok: false, reason: writeRefusal(error) };
    }
    if (!asked) return { ok: true, ruling, askRemoved: true };
    try {
      await writeAsksFile(zakiFolder, { schema: 1, asks: pending.filter((ask) => ask.tool !== tool) }, deps);
    } catch {
      return { ok: true, ruling, askRemoved: false };
    }
    return { ok: true, ruling, askRemoved: true };
  }).catch((): RuleResult => ({ ok: false, reason: "unwritable" }));
}

export type RecordAskResult = { ok: true; recorded: boolean } | { ok: false; reason: "bad-name" | "changing-tool" | "asks-unreadable" | "full" | "unwritable" };

/**
 * SRC-8: records one ask for the job that met the tool. A changing tool never becomes an ask. A tool already asked
 * stays one ask, and a job that had not raised it is added to it (BT-6c/T-0307). Reads and writes only the asks
 * file, never the connectors file.
 */
export function recordAsk(
  zakiFolder: string,
  ask: { tool: string; job: AskJob; description?: string | null },
  deps: ConnectorsStoreDeps = nodeConnectorsDeps,
): Promise<RecordAskResult> {
  return withConnectorsLock(async (): Promise<RecordAskResult> => {
    const name = parseFullToolName(ask.tool);
    if (name === null) return { ok: false, reason: "bad-name" };
    if (isChangingTool(name.tool)) return { ok: false, reason: "changing-tool" };
    const read = await readAsksFile(zakiFolder, deps.fs);
    if (read.status === "unreadable") return { ok: false, reason: "asks-unreadable" };
    const asks = read.status === "valid" ? read.value.asks : [];
    const open = asks.find((pending) => pending.tool === ask.tool);
    if (open !== undefined && askJobs(open).includes(ask.job)) return { ok: true, recorded: false };
    const added: ConnectorAsk = { tool: ask.tool, server: name.server, job: ask.job, at: deps.now().toISOString(), description: cleanAskDescription(ask.description) };
    const next = open === undefined ? [...asks, added] : asks.map((pending) => (pending === open ? { ...open, alsoJobs: [...(open.alsoJobs ?? []), ask.job] } : pending));
    try {
      await writeAsksFile(zakiFolder, { schema: 1, asks: next }, deps);
    } catch (error) {
      return { ok: false, reason: writeRefusal(error) };
    }
    return { ok: true, recorded: true };
  }).catch((): RecordAskResult => ({ ok: false, reason: "unwritable" }));
}
