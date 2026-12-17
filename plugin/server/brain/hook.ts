// The agent.open.before hook that adds the brain to every interactive Paseo session (IDX-5,
// IDX-7 and its T-0059 note). Paseo hands the hook the whole open request and launches with the
// request it hands back; this hook only ever adds one entry to appendSystemPrompt and, with the brain
// text only, the three read-only brain tools (T-0075, session-tools.ts). A hook that
// throws makes Paseo refuse to open the session, and its time is added to every open (T-0048,
// MEASURED), so every failure becomes the one unavailable line, within a time budget.
import { constants, type BigIntStats, promises as fsp } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import type { PluginHookContext, PluginHookPayload, PluginHookResult, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { type FolderResolution, isDirectChild } from "../notes-read";
import type { ZakiSettings } from "../../shared/settings";
import { readZakiSettings, type ZakiSettingsHandle } from "../settings";
import { MANIFEST_PATH } from "../templates/registry";
import { createBrainTools } from "./session-tools";
import { readStyle, STYLE_REFUSALS } from "../style/store";
import { brainText, type StylePaths, UNAVAILABLE_LINE } from "./text";

/** The hook's whole read (settings, folder check, setup check, index) must finish within this. */
export const HOOK_BUDGET_MS = 1000;
/** IDX-7: the most of index.md ever read. */
export const INDEX_READ_CAP_BYTES = 64 * 1024;
/** The metadata key the plugin puts on the sessions it starts (gather/request.ts). */
export const PLUGIN_METADATA_KEY = "zaki-paseo";
const INDEX_FILE = "index.md";

export interface BrainFs {
  lstat: (p: string) => Promise<BigIntStats>;
  realpath: (p: string) => Promise<string>;
  open: (p: string, flags: number) => Promise<FileHandle>;
}

const nodeFs: BrainFs = {
  lstat: (p) => fsp.lstat(p, { bigint: true }),
  realpath: (p) => fsp.realpath(p),
  open: (p, flags) => fsp.open(p, flags),
};

export interface BrainHookDeps {
  /** Read on every open, so a changed setting applies at the next open (SET-2). */
  settings: ZakiSettingsHandle;
  /** The user's home folder, the same one `resolveFolder` checks against. */
  home: string;
  /** Setup's folder check (SET-3): the setting to the real Zaki folder, or why not. */
  resolveFolder: (setting: string) => FolderResolution | Promise<FolderResolution>;
  log: (line: string) => void;
  budgetMs?: number;
  fs?: Partial<BrainFs>;
  /** The style store's read (STY-3, T-0233); tests replace it. */
  readStyle?: typeof readStyle;
}

export type BrainHook = (
  payload: PluginHookPayload<"agent.open.before">,
  context: PluginHookContext,
) => Promise<PluginHookResult<"agent.open.before">>;

type Outcome = { kind: "skip" } | { kind: "unavailable"; reason: string } | { kind: "text"; text: string };

const unavailable = (reason: string): Outcome => ({ kind: "unavailable", reason });
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? "unknown error";
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The request with `line` added after anything an earlier hook appended, and `tools` after the tools
 * the plugin's earlier hooks returned; no other field changes.
 */
function withLine(request: PluginSessionOpenRequest, line: string, tools: PluginSessionOpenRequest["tools"] = []): PluginSessionOpenRequest {
  const earlier = Array.isArray(request?.appendSystemPrompt) ? request.appendSystemPrompt : [];
  const earlierTools = Array.isArray(request?.tools) ? request.tools : [];
  return { ...request, appendSystemPrompt: [...earlier, line], tools: [...earlierTools, ...tools] };
}

/** "yes" when setup has written its manifest, which it writes last (IDX-7 T-0059 note). */
export async function setupDone(folder: string, fs: Pick<BrainFs, "lstat">): Promise<"yes" | "no" | Outcome> {
  let st: BigIntStats;
  try {
    st = await fs.lstat(path.join(folder, ...MANIFEST_PATH.split("/")));
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || code === "ENOTDIR") return "no";
    return unavailable(`the setup manifest could not be read (${code})`);
  }
  return st.isFile() ? "yes" : unavailable("the setup manifest is not a plain file");
}

type IndexRead = { ok: true; text: string; cut: boolean } | { ok: false; reason: string };

/**
 * Reads index.md directly in the Zaki folder by real path, at most INDEX_READ_CAP_BYTES of it.
 * The folder is the checked real folder from the user's own setting (so a network-share folder on
 * Windows is not refused here), and the only path looked up is <that folder>/index.md: its text is
 * inside the folder before any lookup is made.
 */
async function readIndex(folder: string, fs: BrainFs): Promise<IndexRead> {
  const target = path.join(folder, INDEX_FILE);
  let st: BigIntStats;
  try {
    st = await fs.lstat(target);
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: "index.md is missing" };
    throw error;
  }
  if (st.isSymbolicLink()) return { ok: false, reason: "index.md is a link" };
  if (!st.isFile()) return { ok: false, reason: "index.md is not a plain file" };
  if (st.nlink > 1n) return { ok: false, reason: "index.md has another hard link" };
  const realFolder = await fs.realpath(folder);
  const realTarget = await fs.realpath(target);
  if (!isDirectChild(realFolder, realTarget) || path.basename(realTarget) !== INDEX_FILE) {
    return { ok: false, reason: "index.md leads outside the Zaki folder" };
  }
  let handle: FileHandle;
  try {
    handle = await fs.open(realTarget, constants.O_RDONLY | NOFOLLOW);
  } catch (error) {
    if (codeOf(error) === "ELOOP") return { ok: false, reason: "index.md is a link" };
    throw error;
  }
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== st.dev || opened.ino !== st.ino || opened.nlink > 1n) {
      return { ok: false, reason: "index.md changed while it was read" };
    }
    // Never more than the cap is read: the buffer is the cap, and the loop stops when it is full.
    const buffer = Buffer.alloc(INDEX_READ_CAP_BYTES);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return { ok: true, text: buffer.subarray(0, filled).toString("utf8"), cut: opened.size > BigInt(filled) };
  } finally {
    await handle.close();
  }
}

/**
 * The path setup's folder check (folder.ts resolveZakiFolder) touches first: the setting, or the
 * Zaki folder in the home folder when it is blank. Null when the check refuses it without touching
 * the disk (not a full path). The hook's tests pin it equal to the folder that check resolves.
 */
export function firstFolderLookup(setting: string, home: string): string | null {
  const trimmed = setting.trim();
  const raw = trimmed === "" ? path.join(home, "Zaki") : trimmed;
  return path.isAbsolute(raw) ? path.resolve(raw) : null;
}

/** The style read for one open: the folder's full paths for the line, or null to leave it out (STY-3, T-0233). */
type StyleFor = (folder: string) => Promise<StylePaths | null>;

/**
 * STY-3 (BT-5h/T-0233): the full paths of the style file and the people folder, only when the style store reads the
 * style file whole (`ok` with a style). No style file yet, any refusal (index-out-of-date included), a throw and a
 * read not done by `deadline` all give null, so the line is left out and the brain text is served without it. At
 * most one read per folder runs at a time (`reading`): while one has not settled, no other starts and the line is
 * left out (red-team round 1, S2). A dropped line is logged by a fixed reason only, never a message or a path (N2).
 */
async function stylePaths(
  folder: string,
  read: typeof readStyle,
  deadline: number,
  reading: Set<string>,
  log: (reason: string) => void,
): Promise<StylePaths | null> {
  if (reading.has(folder)) {
    log("an earlier style read has not finished");
    return null;
  }
  let style: Awaited<ReturnType<typeof readStyle>> | "timeout";
  try {
    reading.add(folder);
    const work = Promise.resolve(read(folder));
    const settled = () => void reading.delete(folder);
    work.then(settled, settled);
    style = await withinBudget(work, Math.max(0, deadline - Date.now()));
  } catch {
    reading.delete(folder);
    log("the style read failed");
    return null;
  }
  if (style === "timeout") {
    log("the style read took too long");
    return null;
  }
  if (!style.ok) {
    log(`the style file was refused (${(STYLE_REFUSALS as readonly string[]).includes(style.reason) ? style.reason : "unknown"})`);
    return null;
  }
  if (style.style === null) return null;
  return { file: path.join(folder, "know-how", "style.md"), peopleFolder: path.join(folder, "know-how", "style", "people") };
}

/**
 * Setup's folder check is synchronous (realpathSync, statSync), so a timer cannot cut it short. The
 * folder is looked up asynchronously first, by real path as that check begins, so the lookup follows a
 * folder that is a link (red-team round 3, B1-R3): on a disk or share that does not answer, that
 * lookup is what hangs, and a read whose budget has passed (`abandoned`) stops before the synchronous
 * check.
 * The check's other reads (Paseo's config file, the home and plugin folders) are on the local disk.
 */
async function readBrain(deps: BrainHookDeps, fs: BrainFs, settings: ZakiSettings, abandoned: () => boolean, styleFor: StyleFor): Promise<Outcome> {
  const lookup = firstFolderLookup(settings.folder, deps.home);
  if (lookup !== null) {
    try {
      await fs.realpath(lookup);
    } catch (error) {
      const code = codeOf(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") return unavailable(`the Zaki folder could not be reached (${code})`);
    }
  }
  if (abandoned()) return unavailable("the read was abandoned after its budget");
  const folder = await deps.resolveFolder(settings.folder);
  if (!folder.ok) return unavailable(folder.message);
  const setup = await setupDone(folder.folder, fs);
  if (setup === "no") return { kind: "skip" };
  if (setup !== "yes") return setup;
  let index: IndexRead;
  try {
    index = await readIndex(folder.folder, fs);
  } catch (error) {
    return unavailable(`index.md could not be read (${codeOf(error)})`);
  }
  if (!index.ok) return unavailable(index.reason);
  const style = await styleFor(folder.folder);
  const text = brainText({ folder: folder.folder, index: index.text, readWasCut: index.cut, ...(style ? { style } : {}) });
  return text.ok ? { kind: "text", text: text.text } : unavailable(text.reason);
}

/** The read, or "timeout" once `ms` has passed; a read that settles later is ignored. */
export async function withinBudget<T>(work: Promise<T>, ms: number): Promise<T | "timeout"> {
  work.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** One read of the brain for one folder setting, shared by the opens that arrive while it runs. */
interface ReadEntry {
  folderSetting: string;
  read: Promise<Outcome>;
  stalled: boolean;
}

export function createBrainHook(deps: BrainHookDeps): BrainHook {
  const budgetMs = deps.budgetMs ?? HOOK_BUDGET_MS;
  const fs: BrainFs = { ...nodeFs, ...deps.fs };
  // T-0075: given only with the brain text. Each call reads the settings and the folder afresh.
  const brainTools = createBrainTools({ settings: deps.settings, resolveFolder: deps.resolveFolder, fs: deps.fs });
  // The settings are read on every open. The read of the folder is shared by the opens that arrive
  // while it runs for the same folder setting; once it has overrun its budget, opens with that
  // setting get the unavailable line at once until it settles, so storage that does not answer costs
  // each open nothing and leaves one read waiting on it (red-team round 1, B1). A changed folder
  // setting starts a fresh read, so the user can move off storage that hangs (red-team round 2, S-D).
  let current: ReadEntry | null = null;
  // The folders whose style read has not settled (STY-3, T-0233, red-team round 1, S2).
  const styleReading = new Set<string>();

  function startRead(settings: ZakiSettings, openedAt: number): ReadEntry {
    if (current && current.folderSetting === settings.folder) return current;
    const entry: ReadEntry = { folderSetting: settings.folder, read: Promise.resolve({ kind: "skip" }), stalled: false };
    // The style read may use at most half the budget, counted from the start of the open that starts this read (its
    // budget began before its settings read), so a slow or hung style read leaves the brain text time to arrive
    // within the budget, without the style line (STY-3, T-0233, red-team round 1, S1). An open that joins this read
    // later started later, so its budget ends later still.
    const styleDeadline = openedAt + budgetMs / 2;
    const styleFor: StyleFor = (folder) => stylePaths(folder, deps.readStyle ?? readStyle, styleDeadline, styleReading, logStyle);
    entry.read = readBrain(deps, fs, settings, () => entry.stalled, styleFor);
    const clear = () => {
      if (current === entry) current = null;
    };
    entry.read.then(clear, clear);
    current = entry;
    return entry;
  }

  function log(reason: string): void {
    try {
      deps.log("zaki-paseo: brain unavailable for a session: " + reason);
    } catch {
      // A log that fails must not stop the session opening.
    }
  }

  function logStyle(reason: string): void {
    try {
      deps.log("zaki-paseo: no style line for a session: " + reason);
    } catch {
      // A log that fails must not stop the session opening.
    }
  }

  return async (payload) => {
    const request = payload?.request;
    const openedAt = Date.now();
    try {
      // IDX-5: interactive, foreground opens only, and never the plugin's own sessions.
      if (request.purpose !== "interactive" || request.background !== false) return undefined;
      if (Object.prototype.hasOwnProperty.call(request.metadata ?? {}, PLUGIN_METADATA_KEY)) return undefined;
      // `timedOut` is set when this open gives up; a read not yet started by then never starts
      // (red-team round 3, S1), so the synchronous folder check never runs past the budget.
      const used: { entry: ReadEntry | null; timedOut: boolean } = { entry: null, timedOut: false };
      const work = (async (): Promise<Outcome> => {
        const read = await readZakiSettings(deps.settings);
        if (!read.ok) return unavailable(read.message);
        if (used.timedOut) return unavailable("the open gave up before the read began");
        if (current?.stalled && current.folderSetting === read.settings.folder) {
          return unavailable("an earlier read of the brain has not finished");
        }
        used.entry = startRead(read.settings, openedAt);
        return used.entry.read;
      })();
      const outcome = await withinBudget(work, budgetMs);
      if (outcome === "timeout") {
        used.timedOut = true;
        if (used.entry) used.entry.stalled = true;
        log(`the brain took longer than ${budgetMs} ms to read`);
        return withLine(request, UNAVAILABLE_LINE);
      }
      if (outcome.kind === "skip") return undefined;
      if (outcome.kind === "unavailable") {
        log(outcome.reason);
        return withLine(request, UNAVAILABLE_LINE);
      }
      return withLine(request, outcome.text, brainTools);
    } catch (error) {
      log(describe(error));
      return withLine(request, UNAVAILABLE_LINE);
    }
  };
}
