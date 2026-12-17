// The agent.create.before hook that lets a new Claude session read the brain with Claude Code's own
// Read tool without being asked each time (BT-2/T-0077: IDX-5, US-BRN-5; the Human's Route R ruling of
// 2026-12-03). It appends Read rules to the session's own permission settings: Read of
// <real Zaki folder>/wiki/** and Read of <real Zaki folder>/index.md; and, where each check passes, Read of
// know-how/style.md and of know-how/style/people/** (BT-5h/T-0233, STY-3). Paseo passes those settings to
// Claude Code as flag settings, which Claude Code combines with the user's own rules (a deny anywhere
// still wins). Nothing else is granted: no other tool, no other file, no working folder.
//
// Every doubt grants nothing, and the create goes ahead as the caller asked: the plugin's own sessions,
// other providers, a caller that passes its own settings file (Paseo would replace that file's
// permissions with ours), options in a shape the hook does not know, setup not done, a refused folder
// setting, a folder whose real path holds a character outside the allow-list (an unescaped "*" or "["
// would widen the rule), wiki/ or index.md that is a link, and a read past the budget. The rules use
// the folder's real path, because Claude Code applies an allow rule only when both the path asked for
// and the file it resolves to match. The hook never throws: a throw would fail the create.
import { type BigIntStats, promises as fsp } from "node:fs";
import path from "node:path";
import type { PluginHookContext, PluginHookPayload, PluginHookResult } from "@getpaseo/plugin/server";
import type { FolderResolution } from "../notes-read";
import { readZakiSettings, type ZakiSettingsHandle } from "../settings";
import { firstFolderLookup, HOOK_BUDGET_MS, PLUGIN_METADATA_KEY, setupDone, withinBudget } from "./hook";

export type RulePlatform = "posix" | "win32";

// One folder name: letters and digits of any script, single spaces inside, and . _ - ~ + @ ' & =.
// Every other character is refused, never escaped: how Claude Code's path matcher reads an escape is
// not documented, so an escape could not be shown to keep the rule exact.
const SEGMENT = /^[\p{L}\p{M}\p{N}._\-~+@'&=]+(?: [\p{L}\p{M}\p{N}._\-~+@'&=]+)*$/u;
const DRIVE_ROOT = /^([A-Za-z]):\\$/;

/** A real Zaki folder in Claude Code's absolute "//" form, or null when it cannot be written exactly. */
function ruleBase(realFolder: string, platform: RulePlatform): string | null {
  let segments: string[];
  if (platform === "win32") {
    const parsed = path.win32.parse(realFolder);
    const drive = DRIVE_ROOT.exec(parsed.root);
    if (!drive) return null;
    segments = [drive[1].toLowerCase(), ...realFolder.slice(parsed.root.length).split("\\")];
  } else {
    if (!realFolder.startsWith("/")) return null;
    segments = realFolder.slice(1).split("/");
  }
  if (!segments.every((segment) => SEGMENT.test(segment))) return null;
  return "//" + segments.join("/");
}

/** The two Read rules for a real Zaki folder, in Claude Code's absolute "//" form, or null when it cannot be written exactly. */
export function readRulesFor(realFolder: string, platform: RulePlatform): string[] | null {
  const base = ruleBase(realFolder, platform);
  return base === null ? null : [`Read(${base}/wiki/**)`, `Read(${base}/index.md)`];
}

/**
 * BT-5h/T-0233 (STY-3; the Human's Decision of 2026-12-13, option a): the Read rules for the style file and the people
 * folder, or null when the folder cannot be written exactly. The people rule uses "**" because that is the form
 * measured in Claude Code for the wiki rule (T-0077); "*.md" is unmeasured. Sessions are denied edits there (v6).
 */
export function styleReadRulesFor(realFolder: string, platform: RulePlatform): [string, string] | null {
  const base = ruleBase(realFolder, platform);
  return base === null ? null : [`Read(${base}/know-how/style.md)`, `Read(${base}/know-how/style/people/**)`];
}

export interface CreateHookFs {
  lstat: (p: string) => Promise<BigIntStats>;
  realpath: (p: string) => Promise<string>;
}

const nodeFs: CreateHookFs = {
  lstat: (p) => fsp.lstat(p, { bigint: true }),
  realpath: (p) => fsp.realpath(p),
};

export interface BrainCreateHookDeps {
  /** Read on every create, so a changed setting applies to the next session. */
  settings: ZakiSettingsHandle;
  /** The user's home folder, the same one `resolveFolder` checks against. */
  home: string;
  /** Setup's folder check (SET-3): the setting to the Zaki folder, or why not. */
  resolveFolder: (setting: string) => FolderResolution | Promise<FolderResolution>;
  log: (line: string) => void;
  budgetMs?: number;
  /** The path form of the machine; tests set it. */
  platform?: RulePlatform;
  fs?: Partial<CreateHookFs>;
}

export type BrainCreateHook = (
  payload: PluginHookPayload<"agent.create.before">,
  context: PluginHookContext,
) => Promise<PluginHookResult<"agent.create.before">>;

type Rules = { ok: true; rules: string[] } | { ok: false; reason: string | null };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The rules for the folder in the user's setting, or why none (null: setup not done, nothing to log). */
async function findRules(deps: BrainCreateHookDeps, fs: CreateHookFs, platform: RulePlatform, abandoned: () => boolean): Promise<Rules> {
  const read = await readZakiSettings(deps.settings);
  if (!read.ok) return { ok: false, reason: read.message };
  // As the open hook does: the folder is looked up asynchronously first, so storage that does not
  // answer hangs here, and a create past its budget never starts setup's synchronous folder check.
  const lookup = firstFolderLookup(read.settings.folder, deps.home);
  if (lookup !== null) {
    try {
      await fs.realpath(lookup);
    } catch (error) {
      // No folder yet: setup has not run, so there is nothing to grant and nothing to log.
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, reason: null };
      throw error;
    }
  }
  if (abandoned()) return { ok: false, reason: "the read was abandoned after its budget" };
  const folder = await deps.resolveFolder(read.settings.folder);
  if (!folder.ok) return { ok: false, reason: folder.message };
  const setup = await setupDone(folder.folder, fs);
  if (setup === "no") return { ok: false, reason: null };
  if (setup !== "yes") return { ok: false, reason: "the setup manifest could not be checked" };
  const real = await fs.realpath(folder.folder);
  // lstat does not follow a link, so a link is neither a folder nor a file here; a folder's link count is 2 or more.
  const wiki = await fs.lstat(path.join(real, "wiki"));
  if (!wiki.isDirectory()) return { ok: false, reason: "wiki is not a plain folder" };
  const index = await fs.lstat(path.join(real, "index.md"));
  if (!index.isFile() || index.nlink !== 1n) return { ok: false, reason: "index.md is not a plain file with one name" };
  const rules = readRulesFor(real, platform);
  const style = styleReadRulesFor(real, platform);
  if (rules === null || style === null) return { ok: false, reason: "the Zaki folder's path holds a character a Read rule cannot hold exactly" };
  return { ok: true, rules: [...rules, ...(await styleRules(real, fs, style))] };
}

/** lstat does not follow a link, so a link at any level is neither a folder nor a file here. */
async function isPlainFolder(p: string, fs: CreateHookFs): Promise<boolean> {
  return (await fs.lstat(p)).isDirectory();
}

/**
 * STY-3 (T-0233): the style rules this folder earns, each only where its own check passes. The style file rule needs
 * know-how/ a real folder and style.md a plain file with one name; the people rule also needs style/ and people/ real
 * folders, and is given only with the style file rule (there is nothing to read in people/ without the style file
 * naming it). A missing file or any error gives no rule for what it guards; the brain rules stand either way.
 */
async function styleRules(real: string, fs: CreateHookFs, [fileRule, peopleRule]: [string, string]): Promise<string[]> {
  const knowHow = path.join(real, "know-how");
  try {
    if (!(await isPlainFolder(knowHow, fs))) return [];
    const file = await fs.lstat(path.join(knowHow, "style.md"));
    if (!file.isFile() || file.nlink !== 1n) return [];
  } catch {
    return [];
  }
  try {
    const style = path.join(knowHow, "style");
    if (!(await isPlainFolder(style, fs)) || !(await isPlainFolder(path.join(style, "people"), fs))) return [fileRule];
  } catch {
    return [fileRule];
  }
  return [fileRule, peopleRule];
}

/**
 * The options with the rules appended to settings.permissions.allow, or null when the options are in
 * a shape the hook does not know. Every other key, ask and deny included, is kept as it was.
 */
function withRules(options: Record<string, unknown>, rules: string[]): Record<string, unknown> | null {
  const settings = options.settings ?? {};
  if (!isRecord(settings)) return null;
  const permissions = settings.permissions ?? {};
  if (!isRecord(permissions)) return null;
  const allow = permissions.allow ?? [];
  if (!Array.isArray(allow) || !allow.every((rule) => typeof rule === "string")) return null;
  const added = rules.filter((rule) => !allow.includes(rule));
  return { ...options, settings: { ...settings, permissions: { ...permissions, allow: [...allow, ...added] } } };
}

export function createBrainCreateHook(deps: BrainCreateHookDeps): BrainCreateHook {
  const budgetMs = deps.budgetMs ?? HOOK_BUDGET_MS;
  const fs: CreateHookFs = { ...nodeFs, ...deps.fs };
  const platform: RulePlatform = deps.platform ?? (process.platform === "win32" ? "win32" : "posix");

  function log(reason: string): void {
    try {
      deps.log("zaki-paseo: no brain read rules for a new session: " + reason);
    } catch {
      // A log that fails must not stop the session being created.
    }
  }

  return async (payload) => {
    try {
      const request = payload?.request;
      if (!isRecord(request) || !isRecord(request.config)) return undefined;
      if (Object.prototype.hasOwnProperty.call(request.metadata ?? {}, PLUGIN_METADATA_KEY)) return undefined;
      const config = request.config;
      if (config.provider !== "claude") return undefined;
      const options = config.providerOptions ?? {};
      if (!isRecord(options)) return undefined;
      if (isRecord(options.extraArgs) && options.extraArgs.settings != null) return undefined;
      let timedOut = false;
      const rules = await withinBudget(findRules(deps, fs, platform, () => timedOut), budgetMs);
      if (rules === "timeout") {
        timedOut = true;
        log(`the Zaki folder took longer than ${budgetMs} ms to check`);
        return undefined;
      }
      if (!rules.ok) {
        if (rules.reason !== null) log(rules.reason);
        return undefined;
      }
      const providerOptions = withRules(options, rules.rules);
      if (providerOptions === null) return undefined;
      return { ...request, config: { ...config, providerOptions } } as PluginHookResult<"agent.create.before">;
    } catch (error) {
      log(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };
}
