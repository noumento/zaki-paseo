// The project RPCs (BT-4/T-0097: PRJ-1, PRJ-2). The server parses each input again at its handler, so a
// slug that is not of the slug shape (with "..", a separator, upper case or a hyphen at an end) is refused
// before any file-system lookup. A refusal is a fixed reason word, or a fixed sentence the screen shows as
// sent, and never carries a path; a disk error sends only its system code. Workspaces (PRJ-3) are T-0099's.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { proposalReasonSchema, proposalSourceSchema, proposalTitleSchema } from "./compile-result";
import { PROJECT_TITLE_MAX, projectFileSchema, ProjectSlugSchema, ProposalIdSchema } from "./projects";
import { TASK_CAPS } from "./tasks";

/**
 * "settings-invalid": the folder setting is unusable (the screen points to Setup). "not-found": the Zaki
 * folder, its projects/ folder or the project's folder is missing. "outside-zaki-folder": projects/ or the
 * project's folder is a link, or the folder setting's text is not a full path. "not-a-plain-file": the
 * project file is a link, has a second name or is not a file. "not-a-project": the project file is missing,
 * does not parse, or names another slug. "bad-slug": a slug of the wrong shape (the input schema already
 * refuses one). A list never sends the last three: it counts.
 */
export const PROJECT_REFUSALS = ["settings-invalid", "not-found", "outside-zaki-folder", "not-a-plain-file", "not-a-project", "bad-slug"] as const;
export type ProjectRefusalReason = (typeof PROJECT_REFUSALS)[number];

export const projectRefusalSchema = z.strictObject({ ok: z.literal(false), reason: z.enum(PROJECT_REFUSALS) });
const systemCode = z.string().regex(/^[A-Z0-9_]{1,40}$|^error$/);
export const projectUnreadableSchema = z.strictObject({ ok: z.literal(false), reason: z.literal("unreadable"), code: systemCode });
export const projectUnwritableSchema = z.strictObject({ ok: z.literal(false), reason: z.literal("unwritable"), code: systemCode });

/** Fixed refusal sentences; the screen shows `message` exactly as sent. */
export const PROJECT_ACTION_REFUSALS = {
  "title-invalid": `A project title needs some text: one line of at most ${PROJECT_TITLE_MAX} characters.`,
  "general-cannot-archive": "General cannot be archived: it is where tasks with no project are worked on.",
} as const;
export type ProjectActionRefusalReason = keyof typeof PROJECT_ACTION_REFUSALS;
const actionRefusal = <R extends ProjectActionRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(PROJECT_ACTION_REFUSALS[reason]) });

/** A title as the screen sends it; the server cleans it to one line and checks it (cleanProjectTitle). */
const titleInput = z.string().max(1000);

const projectResult = z.strictObject({ ok: z.literal(true), project: projectFileSchema });
const storeRefusals = [projectRefusalSchema, projectUnreadableSchema, projectUnwritableSchema] as const;

export const projectsListRpc = defineRpc({
  name: "projects.list",
  input: z.strictObject({}),
  output: z.union([
    z.strictObject({
      ok: z.literal(true),
      /** Every project whose file parses, active and archived, by lower-cased title, then slug. */
      projects: z.array(projectFileSchema),
      /** Every other entry in projects/ that is not a plain file: counted, never named. */
      unreadable: z.number().int().nonnegative(),
    }),
    projectRefusalSchema,
    projectUnreadableSchema,
  ]),
});

export const projectsCreateRpc = defineRpc({
  name: "projects.create",
  input: z.strictObject({ title: titleInput }),
  output: z.union([projectResult, actionRefusal("title-invalid"), ...storeRefusals]),
});

/**
 * BT-4/T-0099 (PRJ-3): the project file was changed, but Paseo's workspace could not follow it. Fixed
 * sentences, shown as sent; Paseo's own error text never reaches the screen.
 */
export const WORKSPACE_NOT_UPDATED = {
  rename:
    "The project was renamed, but its Paseo workspace kept its old name. Zaki renames it the next time the project is opened or one of its tasks is started.",
  archive: "The project was archived, but Paseo could not archive its workspace. You can archive the workspace in Paseo's sidebar.",
} as const;
const notUpdated = (change: keyof typeof WORKSPACE_NOT_UPDATED) =>
  z.strictObject({ ok: z.literal(true), project: projectFileSchema, workspace: z.literal("not-updated"), message: z.literal(WORKSPACE_NOT_UPDATED[change]) });

export const projectsRenameRpc = defineRpc({
  name: "projects.rename",
  input: z.strictObject({ slug: ProjectSlugSchema, title: titleInput }),
  output: z.union([projectResult, notUpdated("rename"), actionRefusal("title-invalid"), ...storeRefusals]),
});

export const projectsArchiveRpc = defineRpc({
  name: "projects.archive",
  input: z.strictObject({ slug: ProjectSlugSchema }),
  output: z.union([projectResult, notUpdated("archive"), actionRefusal("general-cannot-archive"), ...storeRefusals]),
});

export const projectsUnarchiveRpc = defineRpc({
  name: "projects.unarchive",
  input: z.strictObject({ slug: ProjectSlugSchema }),
  output: z.union([projectResult, ...storeRefusals]),
});

export type ProjectsListOutput = z.output<typeof projectsListRpc.output>;
export type ProjectsCreateOutput = z.output<typeof projectsCreateRpc.output>;
export type ProjectsRenameOutput = z.output<typeof projectsRenameRpc.output>;
export type ProjectsArchiveOutput = z.output<typeof projectsArchiveRpc.output>;
export type ProjectsUnarchiveOutput = z.output<typeof projectsUnarchiveRpc.output>;

// BT-4/T-0099 (PRJ-3, PRJ-9): open a project's workspace, making it first when needed. The answer is the
// workspace id for Paseo's navigation; it never carries a path.

/** Fixed refusal sentences for projects.open; the screen shows `message` exactly as sent. */
export const PROJECT_OPEN_REFUSALS = {
  "project-archived": "This project is archived. Unarchive it to open it.",
  "workspace-failed": "Paseo could not open the project's workspace. Try again.",
  "workspace-elsewhere": "Paseo opened the project's workspace in a different folder than Zaki expected, so Zaki did not use it.",
} as const;
export type ProjectOpenRefusalReason = keyof typeof PROJECT_OPEN_REFUSALS;
const openRefusal = <R extends ProjectOpenRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(PROJECT_OPEN_REFUSALS[reason]) });

export const projectsOpenRpc = defineRpc({
  name: "projects.open",
  input: z.strictObject({ slug: ProjectSlugSchema }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), workspaceId: projectFileSchema.shape.workspace.unwrap() }),
    openRefusal("project-archived"),
    openRefusal("workspace-failed"),
    openRefusal("workspace-elsewhere"),
    ...storeRefusals,
  ]),
});

export type ProjectsOpenOutput = z.output<typeof projectsOpenRpc.output>;

// BT-4/T-0103 (PRJ-6, PRJ-7): proposals. A compile lists them; the plugin checks each and keeps it in
// state/project-proposals.json, which only the plugin writes; he accepts or dismisses each one.

/** The proposals file, in the Zaki folder's state/ folder. */
export const PROPOSALS_FILE = "project-proposals.json";

export const PROPOSAL_STATUSES = ["open", "accepted", "dismissed"] as const;

/** One stored proposal (PRJ-6): the compile's title, reason and sources, and the plugin's id, status and time. */
export const projectProposalSchema = z.strictObject({
  id: ProposalIdSchema,
  title: proposalTitleSchema,
  reason: proposalReasonSchema,
  sources: z.array(proposalSourceSchema).min(1).max(TASK_CAPS.sources),
  status: z.enum(PROPOSAL_STATUSES),
  created: z.iso.datetime(),
});
export type ProjectProposal = z.infer<typeof projectProposalSchema>;

/** The proposals file as a whole. */
export const proposalsFileSchema = z.strictObject({ schema: z.literal(1), proposals: z.array(projectProposalSchema) });
export type ProposalsFile = z.infer<typeof proposalsFileSchema>;

/** Fixed refusal sentences; the board shows `message` exactly as sent (T-0104). */
export const PROPOSAL_REFUSALS = {
  "proposals-unreadable":
    "Project suggestions are paused: Zaki cannot read its suggestions file (state/project-proposals.json in the Zaki folder). Compile suggests no new project until that file is a plain file Zaki can read.",
  "proposal-not-open": "This suggestion was already accepted or dismissed, or is no longer in the suggestions file.",
} as const;
export type ProposalRefusalReason = keyof typeof PROPOSAL_REFUSALS;
const proposalRefusal = <R extends ProposalRefusalReason>(reason: R) =>
  z.strictObject({ ok: z.literal(false), reason: z.literal(reason), message: z.literal(PROPOSAL_REFUSALS[reason]) });

const settingsInvalid = z.strictObject({ ok: z.literal(false), reason: z.literal("settings-invalid") });
const count = z.number().int().nonnegative();
/** How many tasks naming the proposal were changed and how many could not be written; null when tasks/ could not be listed. */
const taskChanges = z.strictObject({ updated: count, failed: count }).nullable();

export const proposalsListRpc = defineRpc({
  name: "proposals.list",
  input: z.strictObject({}),
  output: z.union([
    /** Every stored proposal, in the order they were made; the board shows the open ones. */
    z.strictObject({ ok: z.literal(true), proposals: z.array(projectProposalSchema) }),
    proposalRefusal("proposals-unreadable"),
    settingsInvalid,
  ]),
});

export const proposalsAcceptRpc = defineRpc({
  name: "proposals.accept",
  /** `title` is his edit of the proposal's title; left out, the proposal's own title is used. */
  input: z.strictObject({ id: ProposalIdSchema, title: titleInput.optional() }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), project: projectFileSchema, tasks: taskChanges }),
    proposalRefusal("proposals-unreadable"),
    proposalRefusal("proposal-not-open"),
    actionRefusal("title-invalid"),
    ...storeRefusals,
  ]),
});

export const proposalsDismissRpc = defineRpc({
  name: "proposals.dismiss",
  input: z.strictObject({ id: ProposalIdSchema }),
  output: z.union([
    z.strictObject({ ok: z.literal(true), tasks: taskChanges }),
    proposalRefusal("proposals-unreadable"),
    proposalRefusal("proposal-not-open"),
    settingsInvalid,
    projectUnwritableSchema,
  ]),
});

export type ProposalsListOutput = z.output<typeof proposalsListRpc.output>;
export type ProposalsAcceptOutput = z.output<typeof proposalsAcceptRpc.output>;
export type ProposalsDismissOutput = z.output<typeof proposalsDismissRpc.output>;
