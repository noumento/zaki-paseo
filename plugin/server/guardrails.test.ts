// BT-2/T-0057: the guardrail check shared by gather and compile, pinned by equality per job, so the
// extraction from the gather runner cannot change either job's refusals (GTH-5, CMP-3).
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkCompileGuardrails, COMPILE_GUARDRAIL_PATHS } from "./compile/run";
import { checkGatherGuardrails, GUARDRAIL_PATHS } from "./gather/run";
import { TEMPLATES } from "./templates/registry";

let zaki: string;

beforeEach(async () => {
  zaki = await mkdtemp(path.join(os.tmpdir(), "zaki-t0057-guard-"));
});
afterEach(async () => {
  await rm(zaki, { recursive: true, force: true });
});

async function writeTemplates(paths: readonly string[]): Promise<void> {
  for (const rel of paths) {
    const entry = TEMPLATES.files.find((file) => file.path === rel);
    const file = path.join(zaki, ...rel.split("/"));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, entry?.content ?? "", "utf8");
  }
}

describe("checkTemplateGuardrails through each job", () => {
  it.each([
    ["gather", () => checkGatherGuardrails(zaki), GUARDRAIL_PATHS, "Gather", "gather"],
    ["compile", () => checkCompileGuardrails(zaki), COMPILE_GUARDRAIL_PATHS, "Compile", "compile"],
  ] as const)("the %s check passes the templates and names the job when the skill was edited", async (_job, check, paths, title, name) => {
    await writeTemplates(paths);
    const passed = await check();
    const skill = paths[1];
    await writeFile(path.join(zaki, ...skill.split("/")), "edited", "utf8");
    expect([passed, await check()]).toEqual([
      null,
      `${title} is off: ${skill} in the Zaki folder is not the file Zaki wrote, and it holds the ${name}'s safety rules. Replace it with ${skill}.zaki-new, or delete it and run setup again.`,
    ]);
  });

  it("the compile check refuses a permission file the user edited, naming the compile", async () => {
    await writeTemplates(COMPILE_GUARDRAIL_PATHS);
    await writeFile(path.join(zaki, ".claude", "settings.json"), "{}", "utf8");
    expect(await checkCompileGuardrails(zaki)).toBe(
      "Compile is off: .claude/settings.json in the Zaki folder is not the file Zaki wrote, and it holds the compile's safety rules. Replace it with .claude/settings.json.zaki-new, or delete it and run setup again.",
    );
  });

  it("the gather check names the gather when the permission file is a folder", async () => {
    await writeTemplates(GUARDRAIL_PATHS);
    await rm(path.join(zaki, ".claude", "settings.json"));
    await mkdir(path.join(zaki, ".claude", "settings.json"));
    expect(await checkGatherGuardrails(zaki)).toBe("Gather is off: .claude/settings.json in the Zaki folder is not a plain file.");
  });
});
