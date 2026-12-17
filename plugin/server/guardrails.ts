// The template files a background job's guarantees rest on (BT-2/T-0057, taken from the gather's
// check of BT-1/T-0006 and T-0042). A job is refused unless each of its guardrail files is a plain
// file inside the Zaki folder whose bytes equal the template the plugin writes: a user's own copy is
// kept by setup (FLD-7), and a job must not run under rules or a skill the plugin did not write.
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isInside } from "./folder";
import { TEMPLATES, type TemplateRegistry } from "./templates/registry";

/** How a job's refusals name it: "Gather" / "gather" or "Compile" / "compile". */
export interface GuardrailJob {
  title: string;
  name: string;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function checkTemplateGuardrails(
  zakiFolder: string,
  paths: readonly string[],
  job: GuardrailJob,
  registry: TemplateRegistry = TEMPLATES,
): Promise<string | null> {
  const realRoot = await realpath(zakiFolder);
  for (const rel of paths) {
    const entry = registry.files.find((file) => file.path === rel);
    if (!entry) return `Zaki has no template for ${rel}, so a ${job.name} cannot be checked.`;
    const file = path.join(zakiFolder, ...rel.split("/"));
    try {
      const stats = await lstat(file);
      if (!stats.isFile()) return `${job.title} is off: ${rel} in the Zaki folder is not a plain file.`;
      if (!isInside(realRoot, await realpath(file))) {
        return `${job.title} is off: ${rel} leads outside the Zaki folder.`;
      }
      const bytes = await readFile(file);
      if (!bytes.equals(Buffer.from(entry.content, "utf8"))) {
        return `${job.title} is off: ${rel} in the Zaki folder is not the file Zaki wrote, and it holds the ${job.name}'s safety rules. Replace it with ${rel}.zaki-new, or delete it and run setup again.`;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return `Set up the Zaki folder first: ${rel} is missing.`;
      return `${job.title} is off: ${rel} could not be read (${describe(error)}).`;
    }
  }
  return null;
}
