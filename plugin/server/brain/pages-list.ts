// BRV-1 (BT-2/T-0061): list one type's brain pages for the Zaki screen. The type folder comes from
// resolveTypeFolder, the one containment guard for every reader of a type folder, and each page is
// read through readBrainPageFile, which checks the file. Only a page that reads whole and parses is
// listed, with its name, title and first summary line; every other entry is counted, never named.
import { promises as fsp } from "node:fs";
import { isPageName } from "../../shared/brain-names";
import { parseBrainPage } from "../../shared/brain-page";
import { type BrainPagesListOutput, brainPagesListRpc } from "../../shared/brain-rpc";
import { errorCode } from "../gather/notes";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { type BrainReadDeps, brainRoot, readBrainPageFile, resolveTypeFolder } from "./pages-read";

export interface BrainListDeps extends BrainReadDeps {
  readdir: (p: string) => Promise<string[]>;
}

export interface ListBrainPagesInput {
  /** Absolute path of the Zaki folder, from setup's folder check. */
  root: string;
  type: string;
  deps?: Partial<BrainListDeps>;
}

type ListedPage = Extract<BrainPagesListOutput, { ok: true }>["pages"][number];

/** Lists one type folder. Never throws: a failure to list the folder comes back as its code only. */
export async function listBrainPages(input: ListBrainPagesInput): Promise<BrainPagesListOutput> {
  const { root, type } = input;
  const readdir = input.deps?.readdir ?? ((p: string) => fsp.readdir(p));
  const folder = await resolveTypeFolder({ root, type, deps: input.deps });
  if (!folder.ok) return folder;
  let entries: string[];
  try {
    entries = await readdir(folder.typeFolder);
  } catch (error) {
    return { ok: false, reason: "unreadable", code: errorCode(error) };
  }
  const pages: ListedPage[] = [];
  for (const name of [...entries].sort()) {
    // Saves a read only: readBrainPageFile refuses the same names itself.
    if (!isPageName(name)) continue;
    const read = await readBrainPageFile({ root, type, name, deps: input.deps });
    if (!read.ok || read.truncated) continue;
    const parsed = parseBrainPage(read.text, type);
    if (parsed.ok) pages.push({ name, title: parsed.page.frontmatter.title, firstSummaryLine: parsed.page.firstSummaryLine });
  }
  return { ok: true, type, pages, others: entries.length - pages.length };
}

export function createListBrainPagesHandler(deps: ReadNoteHandlerDeps) {
  return async (input: unknown): Promise<BrainPagesListOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { type } = brainPagesListRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return root;
    return listBrainPages({ root: root.root, type });
  };
}
