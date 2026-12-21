// The template registry (FLD-1, FLD-2, FLD-3): every file and folder setup
// writes into the Zaki folder. Setup code reads only this registry, so a later
// ticket adds a template by adding an entry here.
import { CLAUDE_MD_BODY } from "./claude-md";
import { BRAIN_SEARCH_SKILL_BODY, BRAIN_SEARCH_SKILL_PATH, BRAIN_SEARCH_SKILL_VERSION } from "./brain-search-skill";
import { CLAUDE_SETTINGS_BODY, CLAUDE_SETTINGS_PATH, CLAUDE_SETTINGS_VERSION } from "./claude-settings";
import {
  COMPILE_SKILL_BODY,
  COMPILE_SKILL_PATH,
  COMPILE_SKILL_VERSION,
  DUPLICATES_BODY,
  DUPLICATES_PATH,
  INDEX_OVERFLOW_BODY,
  INDEX_OVERFLOW_PATH,
} from "./compile-skill";
import { CORRECTIONS_BODY, CORRECTIONS_PATH, CORRECTIONS_VERSION } from "./corrections";
import { GATHER_SKILL_BODY, GATHER_SKILL_PATH, GATHER_SKILL_VERSION } from "./gather-skill";
import { LOG_MD_BODY } from "./log-md";
import { ONBOARDING_SKILL_BODY, ONBOARDING_SKILL_PATH, ONBOARDING_SKILL_VERSION } from "./onboarding-skill";
import { CALENDAR_SKILL_BODY, CALENDAR_SKILL_PATH, CALENDAR_SKILL_VERSION } from "./calendar-skill";
import { LEARNING_SKILL_BODY, LEARNING_SKILL_PATH, LEARNING_SKILL_VERSION } from "./learning-skill";
import { PREP_SKILL_BODY, PREP_SKILL_PATH, PREP_SKILL_VERSION } from "./prep-skill";
import { TRIAGE_RULES_BODY, TRIAGE_RULES_PATH, TRIAGE_RULES_VERSION } from "./triage-rules";
import { WORK_FOLDER } from "../../shared/tasks";
import { GENERAL_SLUG, GENERAL_TITLE, OVERVIEW_PAGE, overviewPageText, PAGES_FOLDER, PROJECT_FILE, PROJECTS_FOLDER, serializeProjectFile } from "../../shared/projects";
import type { CustomType } from "../../shared/ontology";
import { DEFAULT_TYPE_IDS } from "../ontology/read";
import { ontologyBody } from "./ontology";

export interface TemplateFile {
  /** Relative to the Zaki folder, forward slashes only. */
  readonly path: string;
  /** Raise when the content changes; an unedited copy is then upgraded in place. */
  readonly version: number;
  readonly content: string;
}

/**
 * A file setup writes only when it is missing, then never records, upgrades or rewrites (PRJ-1: General's
 * project file and overview page, which are his to change). Its parent folder is one of the registry's folders.
 */
export interface SeedFile {
  /** Relative to the Zaki folder, forward slashes only. */
  readonly path: string;
  readonly content: (now: Date) => string;
}

export interface TemplateRegistry {
  readonly folders: readonly string[];
  readonly files: readonly TemplateFile[];
  readonly seeds?: readonly SeedFile[];
}

/** The plugin's record of what it wrote (FLD-7). Never a template path itself. */
export const MANIFEST_PATH = "state/templates.json";
/** Suffix of the new template written beside a file the user edited (FLD-7). */
export const NEW_SUFFIX = ".zaki-new";

/** The version marker each template file carries (FLD-3). */
export function versionMarker(path: string, version: number): string {
  if (path.endsWith(".md")) return `<!-- zaki-template: ${path} v${version} -->`;
  throw new Error(`No version marker format for template ${path}`);
}

/** The JSON key that carries a JSON template's version (FLD-3). A documented Claude Code settings
 * key, so it cannot make Claude Code refuse the file and drop its permission rules. */
export const JSON_VERSION_ENV_KEY = "ZAKI_TEMPLATE_VERSION";

/**
 * Adds the version marker to a template body. Markdown gets the comment on line 1, or on the line
 * after its frontmatter when it opens with one (a skill's frontmatter must open its file). JSON gets
 * an env entry. Anything else throws.
 */
export function withVersionMarker(path: string, version: number, body: string): string {
  if (path.endsWith(".md")) {
    const marker = versionMarker(path, version);
    if (!body.startsWith("---\n")) return `${marker}\n${body}`;
    const closing = body.indexOf("\n---\n", 3);
    if (closing < 0) throw new Error(`Template ${path} opens frontmatter that never closes`);
    const end = closing + "\n---\n".length;
    return `${body.slice(0, end)}${marker}\n${body.slice(end)}`;
  }
  if (path.endsWith(".json")) {
    const value: unknown = JSON.parse(body);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Template ${path} is not a JSON object`);
    if (Object.hasOwn(value, "env")) throw new Error(`Template ${path} already has an env key`);
    return JSON.stringify({ ...value, env: { [JSON_VERSION_ENV_KEY]: String(version) } }, null, 2) + "\n";
  }
  throw new Error(`No version marker format for template ${path}`);
}

function file(path: string, version: number, body: string): TemplateFile {
  return { path, version, content: withVersionMarker(path, version, body) };
}

/**
 * Refuses a template path that is not a plain relative forward-slash path
 * inside the folder. Template paths are code, but setup checks them anyway.
 */
export function assertTemplatePath(path: string): void {
  const segments = path.split("/");
  const bad =
    path === MANIFEST_PATH ||
    path.endsWith(NEW_SUFFIX) ||
    /[\\:]/.test(path) ||
    segments.some((s) => s === "" || s === "." || s === "..");
  if (bad) throw new Error(`Template path ${JSON.stringify(path)} is not a plain relative path inside the Zaki folder`);
}

/** The ontology page's path in the Zaki folder (FLD-2, ONB-3). */
export const ONTOLOGY_PAGE_PATH = "ontology.md";

/**
 * ONB-3: the ontology page as the plugin writes it for this list of custom types (the reader's list).
 * Its content follows the ontology file, so setup and the ontology writer build the entry per folder;
 * FLD-7's recorded hash decides whether it may replace the page on disk.
 */
export function ontologyTemplate(custom: readonly CustomType[]): TemplateFile {
  // Version 2 (T-0111): written from the ontology file, custom types included.
  return file(ONTOLOGY_PAGE_PATH, 2, ontologyBody(custom));
}

/** PRJ-1: General's project folder, which is also TSK-10's work folder, and its pages folder. */
const GENERAL_FOLDER = `${PROJECTS_FOLDER}/${GENERAL_SLUG}`;
const GENERAL_PAGES = `${GENERAL_FOLDER}/${PAGES_FOLDER}`;

export const TEMPLATES: TemplateRegistry = {
  folders: [
    "sources",
    "wiki",
    // The default types' folders, from the ontology reader (ONB-1); a custom type's folder is made by ONB-3.
    ...DEFAULT_TYPE_IDS.map((id) => `wiki/${id}`),
    "know-how",
    // TTY-1 (BT-5g/T-0203): the task type pages the plugin writes, made here so no file can take the name first.
    "know-how/task-types",
    // LRN-5 (BT-5h/T-0222): every approved skill version the plugin keeps, made here so no file can take the name first.
    "know-how/skills",
    // STY-1 (BT-5h/T-0224): the style file's people folder, each level listed so a file at either name is refused.
    "know-how/style",
    "know-how/style/people",
    "state",
    "tasks",
    // TRU-4, FLD-2 (BT-5i/T-0262): a prepare run's drafts, one folder per task, made by copy-back only.
    "drafts",
    // EPI-4 (BT-5f/T-0190): the episodes the plugin writes; month folders are made by the episode store.
    "episodes",
    "projects",
    // TSK-10: the working folder of task sessions, which is General's project folder (PRJ-1).
    WORK_FOLDER,
    GENERAL_PAGES,
  ],
  files: [
    // Version 2 (T-0055): corrections-first rules and the extended layout. Version 3 (T-0097, PRJ-1): the
    // projects/ line names project.json as the plugin's and pages/ as his. Version 4 (T-0112, ONB-4): no list
    // of the types; they are listed in ontology.md. Version 5 (BT-5h/T-0250, LRN-4): rule 3 states how to read a
    // Not yet line.
    file("CLAUDE.md", 5, CLAUDE_MD_BODY),
    ontologyTemplate([]),
    // index.md is rewritten by compile and log.md is appended to by every run,
    // so once used they read as edited: raising either version writes a
    // .zaki-new beside them rather than upgrading them in place.
    file("index.md", 1, ""),
    file("log.md", 1, LOG_MD_BODY),
    file(CLAUDE_SETTINGS_PATH, CLAUDE_SETTINGS_VERSION, CLAUDE_SETTINGS_BODY),
    file(GATHER_SKILL_PATH, GATHER_SKILL_VERSION, GATHER_SKILL_BODY),
    // FLD-10. Compile rewrites wiki/more.md and adds to wiki/duplicates.md, so once used they read
    // as edited, like index.md.
    file(CORRECTIONS_PATH, CORRECTIONS_VERSION, CORRECTIONS_BODY),
    file(INDEX_OVERFLOW_PATH, 1, INDEX_OVERFLOW_BODY),
    file(DUPLICATES_PATH, 1, DUPLICATES_BODY),
    file(COMPILE_SKILL_PATH, COMPILE_SKILL_VERSION, COMPILE_SKILL_BODY),
    file(BRAIN_SEARCH_SKILL_PATH, BRAIN_SEARCH_SKILL_VERSION, BRAIN_SEARCH_SKILL_BODY),
    // TSK-7: the plugin appends a line when he rejects a task (T-0089), so once used it reads as edited.
    file(TRIAGE_RULES_PATH, TRIAGE_RULES_VERSION, TRIAGE_RULES_BODY),
    // ONB-6 (BT-5/T-0114): the onboarding skill; the onboarding guardrail checks it byte for byte.
    file(ONBOARDING_SKILL_PATH, ONBOARDING_SKILL_VERSION, ONBOARDING_SKILL_BODY),
    // DRM-2, DRM-5 (BT-5g/T-0206): the learning skill; the learning guardrail checks it byte for byte.
    file(LEARNING_SKILL_PATH, LEARNING_SKILL_VERSION, LEARNING_SKILL_BODY),
    // CAL-1 (BT-6c/T-0295): the calendar skill; the calendar guardrail checks it byte for byte.
    file(CALENDAR_SKILL_PATH, CALENDAR_SKILL_VERSION, CALENDAR_SKILL_BODY),
    // MTG-2 (BT-6c/T-0300): the meeting prep skill; the prep guardrail checks it byte for byte.
    file(PREP_SKILL_PATH, PREP_SKILL_VERSION, PREP_SKILL_BODY),
  ],
  seeds: [
    {
      path: `${GENERAL_FOLDER}/${PROJECT_FILE}`,
      content: (now) => {
        const at = now.toISOString();
        return serializeProjectFile({ title: GENERAL_TITLE, slug: GENERAL_SLUG, status: "active", created: at, updated: at, workspace: null });
      },
    },
    { path: `${GENERAL_PAGES}/${OVERVIEW_PAGE}`, content: () => overviewPageText(GENERAL_TITLE) },
  ],
};
