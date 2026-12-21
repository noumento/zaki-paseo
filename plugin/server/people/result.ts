// Reading the result file of a people-research session (BT-6c/T-0298: PPL-2; critical path 5). The session wrote it
// after reading strangers' text, so it is data: checked here, field by field, before the plugin writes a note from it.
// A bad finding costs itself alone; a file that is not this run's costs the run.
import { z } from "zod";
import { cleanText, httpLinkSchema } from "../../shared/calendar";

const FINDINGS_MAX = 3;
const TITLE_MAX = 300;
const TEXT_MAX = 2000;

export interface Finding {
  title: string;
  /** An http or https address. */
  link: string;
  text: string;
}
export interface PersonResult {
  /** "found" holds at least one finding; "nothing" and "failed" hold none. */
  outcome: "found" | "nothing" | "failed";
  findings: Finding[];
}

const cleaned = (max: number, clean: (text: string) => string) => z.string().transform((text) => clean(text).slice(0, max).trim()).pipe(z.string().min(1));
const findingSchema = z.strictObject({
  title: cleaned(TITLE_MAX, (text) => cleanText(text.replace(/\s+/g, " "))),
  link: httpLinkSchema,
  text: cleaned(TEXT_MAX, cleanText),
});
const resultSchema = z.strictObject({
  run_id: z.string(),
  people: z.array(z.strictObject({ person: z.int(), outcome: z.enum(["found", "nothing", "failed"]), findings: z.array(z.unknown()) })),
});

function goodFindings(given: readonly unknown[]): Finding[] {
  const kept: Finding[] = [];
  for (const one of given) {
    const parsed = findingSchema.safeParse(one);
    if (parsed.success && !kept.some((finding) => finding.link === parsed.data.link)) kept.push(parsed.data);
  }
  return kept.slice(0, FINDINGS_MAX);
}

/** What the session says of person 1 to `count`, in order; null when the file is not this run's result. */
export function parseResearchResult(text: string, runId: string, count: number): PersonResult[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success || parsed.data.run_id !== runId) return null;
  return Array.from({ length: count }, (_, index): PersonResult => {
    const said = parsed.data.people.filter((entry) => entry.person === index + 1);
    const findings = said.length === 1 && said[0].outcome === "found" ? goodFindings(said[0].findings) : [];
    if (findings.length > 0) return { outcome: "found", findings };
    return { outcome: said.length === 1 && said[0].outcome === "nothing" ? "nothing" : "failed", findings };
  });
}
