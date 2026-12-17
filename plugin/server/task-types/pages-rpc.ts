// How you work (BT-5g/T-0210: TTY-4): the Brain tab's three calls over his task type pages. list and read only read;
// set-status turns a page off (no tagging, no use in Start) or back on, through T-0203's store, which changes only
// the page's status and updated lines. Each call parses its input here whatever the caller's type says, so a slug
// that is not T-0203's shape is refused before the Zaki folder is even looked up; the store checks it again before
// it builds a path. A refusal carries the store's reason code, never a path.
// LRN-10 (BT-5h/T-0246): make-top-level makes a child page a top-level one; only its part_of and updated lines change.
// TRU-1 (BT-5i/T-0253): set-trust sets his trust level; only its trust and trust_set lines change. Rows carry the level.
import {
  taskTypesListRpc,
  type TaskTypesListOutput,
  taskTypesMakeTopLevelRpc,
  type TaskTypesMakeTopLevelOutput,
  taskTypesReadRpc,
  type TaskTypesReadOutput,
  taskTypesSetStatusRpc,
  type TaskTypesSetStatusOutput,
  taskTypesSetTrustRpc,
  type TaskTypesSetTrustOutput,
} from "../../shared/task-types-rpc";
import type { ReadNoteHandlerDeps } from "../notes-read";
import { taskRoot } from "../tasks/store";
import { listTaskTypes, makeTopLevel, nodeTaskTypeStoreDeps, readTaskType, setStatus, setTrust, type TaskTypeRefusal, type TaskTypeStoreDeps } from "./store";

export interface TaskTypePagesDeps {
  store: TaskTypeStoreDeps;
  now: () => Date;
}
export const nodeTaskTypePagesDeps: TaskTypePagesDeps = { store: nodeTaskTypeStoreDeps, now: () => new Date() };

const settingsInvalid = { ok: false as const, reason: "settings-invalid" as const };
const refused = (refusal: TaskTypeRefusal) => ({ ok: false as const, reason: "type-refused" as const, refusal: refusal.reason });

export function createTaskTypePageHandlers(handlerDeps: ReadNoteHandlerDeps, deps: TaskTypePagesDeps = nodeTaskTypePagesDeps) {
  return {
    list: async (input: unknown): Promise<TaskTypesListOutput> => {
      taskTypesListRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const listed = await listTaskTypes(root.root, deps.store);
      if (!listed.ok) return refused(listed);
      return { ok: true, taskTypes: listed.taskTypes.map(({ slug, name, partOf, status, trust }) => ({ slug, name, partOf, status, trust })), unparsed: listed.unparsed };
    },
    read: async (input: unknown): Promise<TaskTypesReadOutput> => {
      const { slug } = taskTypesReadRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const read = await readTaskType(root.root, slug, deps.store);
      if (!read.ok) return refused(read);
      const { name, partOf, status, trust, sections } = read.page;
      return { ok: true, page: { slug: read.page.slug, name, partOf, status, trust, sections } };
    },
    setStatus: async (input: unknown): Promise<TaskTypesSetStatusOutput> => {
      const { slug, status } = taskTypesSetStatusRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const written = await setStatus(root.root, slug, status, deps.store, deps.now);
      if (!written.ok) return refused(written);
      return { ok: true, slug: written.page.slug, status: written.page.status };
    },
    makeTopLevel: async (input: unknown): Promise<TaskTypesMakeTopLevelOutput> => {
      const { slug } = taskTypesMakeTopLevelRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const written = await makeTopLevel(root.root, slug, deps.store, deps.now);
      if (!written.ok) return refused(written);
      const { name, partOf, status, trust } = written.page;
      return { ok: true, taskType: { slug: written.page.slug, name, partOf, status, trust } };
    },
    setTrust: async (input: unknown): Promise<TaskTypesSetTrustOutput> => {
      const { slug, trust } = taskTypesSetTrustRpc.input.parse(input);
      const root = await taskRoot(handlerDeps);
      if (!root.ok) return settingsInvalid;
      const written = await setTrust(root.root, slug, trust, deps.store, deps.now);
      if (!written.ok) return refused(written);
      const { name, partOf, status, trust: level } = written.page;
      return { ok: true, taskType: { slug: written.page.slug, name, partOf, status, trust: level } };
    },
  };
}
