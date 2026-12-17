// BT-4/T-0101 (PG-4): saving a page from the Zaki tab, as a state machine with no React in it.
// R1 (the Human, 2026-12-05, "Editor checks itself"): the machine keeps exactly the text it loaded; before
// every save it reads the file again, and when the file differs from the text it loaded or last saved it
// writes nothing and goes to conflict. Paseo's own conflict error is only a backstop: it was measured not
// to fire (T-0096). The write never carries an option, so it is never forced.
// Accepted risk: another program can still change the file in the instant between the read and the write.
import { isPageName } from "../shared/page-names";
import type { PagesChangeOutput } from "../shared/pages-rpc";
import { unreachableLine } from "./failure-lines";
import { pageAnswerLine } from "./project-labels";

/** Autosave waits this long after the last edit. */
export const SAVE_DELAY_MS = 1000;
export const CONFLICT_LINE = "This page changed since you opened it.";
export const DELETED_LINE = "This page was deleted on disk.";
export const SAVE_FAILED_LINE = "Zaki could not save this page. It tries again when you type or leave the tab.";
export const UNREADABLE_LINE = "Zaki could not read this page.";
export const NO_FREE_NAME_LINE = "Zaki could not find a free name for the copy. Rename some earlier copies first.";
const COPY_TRIES = 9;

export type SaveStatus = "loading" | "idle" | "dirty" | "saving" | "conflict" | "deleted" | "unreadable";
export type SaverState = { status: SaveStatus; text: string; line: string | null; busy: boolean };
export type CopyResult = { ok: true; path: string } | { ok: false; line: string };

export type SaverDeps = {
  readText(): Promise<string>;
  /** Writes the page; takes the text only, so no caller can force it. */
  writeText(text: string): Promise<void>;
  setModified(modified: boolean): void;
  /** Saves his text as a new page beside this one (PG-2's create, never a write over the page). */
  createCopy(text: string): Promise<CopyResult>;
  onChange(state: SaverState): void;
};

export type PageSaver = {
  state(): SaverState;
  load(): void;
  edit(text: string): void;
  blur(): void;
  fileChanged(): void;
  fileDeleted(): void;
  useOther(): void;
  keepBoth(): void;
  saveAsNew(): void;
  dispose(): void;
};

/** Paseo's file errors, by the names its SDK gives them (PluginFileConflictError, PluginFileDeletedError). */
export function saveErrorKind(error: unknown): "conflict" | "deleted" | "other" {
  if (!(error instanceof Error)) return "other";
  if (error.name === "PluginFileConflictError") return "conflict";
  if (error.name === "PluginFileDeletedError") return "deleted";
  return "other";
}

const PAGE_EXTENSION = ".md";
const PAGE_NAME_MAX = 80;

/** The copy's name: the page's name with "(my edit", the date and a number from 2 added; null when no name fits PG-1. */
export function copyName(pageName: string, date: string, n: number): string | null {
  const base = pageName.endsWith(PAGE_EXTENSION) ? pageName.slice(0, -PAGE_EXTENSION.length) : pageName;
  const suffix = ` (my edit ${date}${n > 1 ? " " + n : ""})${PAGE_EXTENSION}`;
  const name = base.slice(0, Math.max(0, PAGE_NAME_MAX - suffix.length)) + suffix;
  return isPageName(name) ? name : null;
}

/** The local calendar date as YYYY-MM-DD. */
export function localDate(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

export type CreatePage = (input: { slug: string; folder: string; name: string; text: string }) => Promise<PagesChangeOutput>;

const unreachable = unreachableLine;

/** "Keep both" and "Save as a new page": his text as a new page in the page's folder, the next free number on "exists". */
export async function createPageCopy(create: CreatePage, page: { slug: string; path: string }, text: string, date: string): Promise<CopyResult> {
  const cut = page.path.lastIndexOf("/");
  const folder = cut === -1 ? "" : page.path.slice(0, cut);
  const pageName = page.path.slice(cut + 1);
  for (let n = 1; n <= COPY_TRIES; n += 1) {
    const name = copyName(pageName, date, n);
    if (name === null) return { ok: false, line: NO_FREE_NAME_LINE };
    let answer: PagesChangeOutput;
    try {
      answer = await create({ slug: page.slug, folder, name, text });
    } catch (error) {
      return { ok: false, line: unreachable(error) };
    }
    if (answer.ok) return { ok: true, path: answer.path };
    if (answer.reason !== "exists") return { ok: false, line: pageAnswerLine(answer) };
  }
  return { ok: false, line: NO_FREE_NAME_LINE };
}

type FileLike = { readText(): Promise<string>; writeText(text: string, options?: { force?: boolean }): Promise<void> };

/** The machine's read and write on Paseo's file handle; the write passes the text and nothing else. */
export function fileSaverDeps(file: FileLike): Pick<SaverDeps, "readText" | "writeText"> {
  return { readText: () => file.readText(), writeText: (text) => file.writeText(text) };
}

export const savedAsLine = (path: string) => `Your text was saved as a new page: ${path}.`;

export function createPageSaver(deps: SaverDeps): PageSaver {
  let status: SaveStatus = "loading";
  let draft = "";
  let baseline = "";
  let line: string | null = null;
  let busy = false;
  // Bumped by every reload and deletion; an answer started under an older value is dropped.
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let inflight: Promise<void> | null = null;

  const snapshot = (): SaverState => ({ status, text: draft, line, busy });
  const emit = () => {
    if (!disposed) deps.onChange(snapshot());
  };
  const cancelTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    cancelTimer();
    if (disposed) return;
    timer = setTimeout(() => {
      timer = null;
      void startSave();
    }, SAVE_DELAY_MS);
  };
  // After dispose the tab may already show another file (Paseo reuses it), so its unsaved mark is left alone.
  const setModified = (modified: boolean) => {
    if (!disposed) deps.setModified(modified);
  };
  const startSave = () => (inflight = save());

  function enter(next: SaveStatus, nextLine: string | null) {
    status = next;
    line = nextLine;
    if (next === "conflict" || next === "deleted" || next === "unreadable") cancelTimer();
  }

  function failWith(error: unknown) {
    const kind = saveErrorKind(error);
    if (kind === "conflict") enter("conflict", CONFLICT_LINE);
    else if (kind === "deleted") enter("deleted", DELETED_LINE);
    else enter("dirty", SAVE_FAILED_LINE);
  }

  async function save() {
    if (status !== "dirty") return;
    const mine = generation;
    const text = draft;
    status = "saving";
    emit();
    let disk: string;
    try {
      disk = await deps.readText();
    } catch (error) {
      if (mine !== generation) return;
      failWith(error);
      emit();
      return;
    }
    if (mine !== generation) return;
    if (disk !== baseline) {
      enter("conflict", CONFLICT_LINE);
      emit();
      return;
    }
    try {
      await deps.writeText(text);
    } catch (error) {
      if (mine !== generation) return;
      failWith(error);
      emit();
      return;
    }
    if (mine !== generation) return;
    baseline = text;
    line = null;
    if (draft === baseline) {
      status = "idle";
      setModified(false);
    } else {
      status = "dirty";
      schedule();
    }
    emit();
  }

  /** Reads the file and makes it both the text shown and the text a save compares with. */
  function reload(keepLine: string | null) {
    const mine = ++generation;
    cancelTimer();
    status = "loading";
    emit();
    deps.readText().then(
      (text) => {
        if (mine !== generation) return;
        draft = text;
        baseline = text;
        enter("idle", keepLine);
        setModified(false);
        emit();
      },
      (error) => {
        if (mine !== generation) return;
        if (saveErrorKind(error) === "deleted") enter("deleted", DELETED_LINE);
        else enter("unreadable", UNREADABLE_LINE);
        emit();
      },
    );
  }

  function copy(after: (path: string) => void) {
    if (busy) return;
    busy = true;
    emit();
    deps.createCopy(draft).then(
      (result) => {
        busy = false;
        if (result.ok) after(result.path);
        else {
          line = result.line;
          emit();
        }
      },
      (error) => {
        busy = false;
        line = unreachable(error);
        emit();
      },
    );
  }

  /**
   * G1 (PG-4 "never silently lost"): when the tab goes away with unsaved text, one last checked save; when
   * that cannot write (the file changed or was deleted, the write failed, or the editor was already in
   * conflict), his text becomes a copy beside the page through pages.create, never a write over the page.
   * A copy that also fails loses the text: the tab is gone, so nothing can show it, and nothing retries.
   */
  async function finish() {
    if (status === "loading" || busy) return;
    if (status === "saving" && inflight !== null) await inflight;
    if (draft === baseline) return;
    if (status === "dirty") {
      await startSave();
      if (draft === baseline) return;
    }
    await deps.createCopy(draft).catch(() => undefined);
  }

  return {
    state: snapshot,
    load: () => reload(null),
    edit(text) {
      if (status === "loading" || status === "unreadable") return;
      draft = text;
      if (status === "idle" || status === "dirty") {
        if (draft === baseline) {
          cancelTimer();
          status = "idle";
          setModified(false);
        } else {
          status = "dirty";
          setModified(true);
          schedule();
        }
      } else {
        setModified(draft !== baseline);
      }
      emit();
    },
    blur() {
      if (status !== "dirty") return;
      cancelTimer();
      void startSave();
    },
    fileChanged() {
      if (status !== "idle" || draft !== baseline) return;
      const mine = generation;
      deps.readText().then(
        (text) => {
          if (mine !== generation || status !== "idle" || draft !== baseline) return;
          draft = text;
          baseline = text;
          emit();
        },
        () => {},
      );
    },
    fileDeleted() {
      generation += 1;
      enter("deleted", DELETED_LINE);
      emit();
    },
    useOther() {
      if (status !== "conflict" || busy) return;
      reload(null);
    },
    keepBoth() {
      if (status !== "conflict") return;
      copy((path) => reload(savedAsLine(path)));
    },
    saveAsNew() {
      if (status !== "deleted") return;
      copy((path) => {
        baseline = draft;
        line = savedAsLine(path);
        setModified(false);
        emit();
      });
    },
    dispose() {
      cancelTimer();
      disposed = true;
      void finish();
    },
  };
}
