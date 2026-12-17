// Mentioned in (UI-23, BT-5c/T-0150): the other brain pages whose body links to one page, with their titles,
// for the rail beside that page. Read-only. The type and page name come from the client: the name must pass the
// page-name rule before anything is read, and it is only ever COMPARED with the links found in pages, never
// joined into a path. Every page is read through the brain reader's checks (resolveTypeFolder and
// readBrainPageFile: real path directly in wiki/{type}, no link, one name); links are found as brain health finds
// them (linkedPages), anywhere on a page. A page that does not read whole or parse is left out, as the page list
// leaves it out, so every page listed can be opened.
import { promises as fsp } from "node:fs";
import { isPageName, WIKI_FOLDER } from "../../shared/brain-names";
import { parseBrainPage } from "../../shared/brain-page";
import { type BrainPageMentionsOutput, brainPageMentionsRpc } from "../../shared/brain-rpc";
import { errorCode } from "../gather/notes";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { readTypeIds } from "../ontology/read";
import { linkedPages } from "./health";
import type { BrainListDeps } from "./pages-list";
import { brainRoot, readBrainPageFile, resolveTypeFolder } from "./pages-read";

export interface FindMentionsInput {
  /** Absolute path of the Zaki folder, from setup's folder check. */
  root: string;
  type: string;
  name: string;
  deps?: Partial<BrainListDeps>;
}

type MentionPage = Extract<BrainPageMentionsOutput, { ok: true }>["pages"][number];

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The pages that link to wiki/{type}/{name}, by type then title. Never throws. */
export async function findMentions(input: FindMentionsInput): Promise<BrainPageMentionsOutput> {
  const { root, type, name } = input;
  if (!isPageName(name)) return { ok: false, reason: "invalid-name" };
  const readdir = input.deps?.readdir ?? ((p: string) => fsp.readdir(p));
  const target = await resolveTypeFolder({ root, type, deps: input.deps });
  if (!target.ok) return target;
  const wanted = `${WIKI_FOLDER}/${type}/${name}`;
  const pages: MentionPage[] = [];
  try {
    for (const linkingType of await readTypeIds(root)) {
      const folder = await resolveTypeFolder({ root, type: linkingType, deps: input.deps });
      if (!folder.ok) continue;
      let entries: string[];
      try {
        entries = await readdir(folder.typeFolder);
      } catch {
        continue;
      }
      for (const entry of [...entries].sort()) {
        if (!isPageName(entry) || (linkingType === type && entry === name)) continue;
        const read = await readBrainPageFile({ root, type: linkingType, name: entry, deps: input.deps });
        if (!read.ok || read.truncated) continue;
        if (!linkedPages(read.text, `${WIKI_FOLDER}/${linkingType}`).includes(wanted)) continue;
        const parsed = parseBrainPage(read.text, linkingType);
        if (parsed.ok) pages.push({ type: linkingType, name: entry, title: parsed.page.frontmatter.title });
      }
    }
  } catch (error) {
    return { ok: false, reason: "unreadable", code: errorCode(error) };
  }
  pages.sort((a, b) => byText(a.type, b.type) || byText(a.title, b.title) || byText(a.name, b.name));
  return { ok: true, pages };
}

export function createPageMentionsHandler(deps: ReadNoteHandlerDeps) {
  return async (input: unknown): Promise<BrainPageMentionsOutput> => {
    // Parsed here whatever the caller's type says: the schema is the clearance boundary.
    const { type, name } = brainPageMentionsRpc.input.parse(input);
    const root = await brainRoot(deps);
    if (!root.ok) return root;
    return findMentions({ root: root.root, type, name });
  };
}
