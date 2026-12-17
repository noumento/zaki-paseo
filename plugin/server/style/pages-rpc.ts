// STY-4 (BT-5h/T-0234): the two read calls How you work makes over his style file and the people files. Each parses
// its input here whatever the caller's type says, so a slug that is not the people-file shape is refused before the
// Zaki folder is even looked up; the store checks it again before it builds a path. Lines go back as the store
// parsed them, with LF line endings. A refusal carries the store's reason code only (its error code dropped), never a path.
import { styleReadRpc, type StyleReadOutput, stylePersonReadRpc, type StylePersonReadOutput } from "../../shared/style-rpc";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { taskRoot } from "../tasks/store";
import { listPeopleFiles, nodeStyleStoreDeps, readPeopleFile, readStyle, type StyleRefusal, type StyleStoreDeps } from "./store";

const settingsInvalid = { ok: false as const, reason: "settings-invalid" as const };
const refused = (refusal: StyleRefusal) => ({ ok: false as const, reason: "style-refused" as const, refusal: refusal.reason });

export function createStyleReadHandlers(handlerDeps: ReadNoteHandlerDeps, store: StyleStoreDeps = nodeStyleStoreDeps) {
  return {
    read: async (input: unknown): Promise<StyleReadOutput> => {
      styleReadRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const read = await readStyle(root.root, store);
      if (!read.ok) return refused(read);
      const listed = await listPeopleFiles(root.root, store);
      if (!listed.ok) return refused(listed);
      if (read.style === null) return { ok: true, style: null, unparsed: listed.unparsed };
      const { sections, people } = read.style;
      return {
        ok: true,
        style: { sections: { "Base voice": sections["Base voice"], Audiences: sections.Audiences, Channels: sections.Channels }, people: [...people] },
        unparsed: listed.unparsed,
      };
    },
    person: async (input: unknown): Promise<StylePersonReadOutput> => {
      const { slug } = stylePersonReadRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const read = await readPeopleFile(root.root, slug, store);
      if (!read.ok) return refused(read);
      return { ok: true, slug: read.file.slug, text: read.file.text };
    },
  };
}
