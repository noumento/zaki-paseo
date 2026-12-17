// The default entity types (FLD-2). One list feeds both ontology.md and the
// wiki/<type>/ folders, so the two cannot disagree.
import type { CustomType } from "../../shared/ontology";

export const DEFAULT_TYPES = [
  { id: "person", about: "someone the user works with or hears from" },
  { id: "company", about: "an organisation: a firm, a fund, a portfolio company, a supplier" },
  { id: "project", about: "a piece of work with a goal, people and a timeline" },
  { id: "meeting", about: "a meeting or call that took place or is planned" },
  { id: "topic", about: "a subject that comes up across sources" },
  { id: "decision", about: "a choice that was made, with who made it and why" },
] as const;

/**
 * ONB-3 (BT-5/T-0111): one line of his text as a markdown code span. Nothing inside a code span is
 * parsed, so a heading or description cannot become a link, an image, raw HTML, emphasis, a heading or
 * a bare-URL autolink. The fence is one backtick longer than the longest run inside the text; one space
 * pads each side when the text starts or ends with a backtick, or starts and ends with a space (which
 * the renderer strips one of), so the text reads back unchanged.
 */
export function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") || (text.startsWith(" ") && text.endsWith(" ")) ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/**
 * The ontology page (FLD-2, ONB-3): the default types, then his custom types in the order he accepted
 * them, each with its folder. Only a custom type's checked heading and description reach the page, as
 * code spans; its id has the type-id shape.
 */
export function ontologyBody(custom: readonly CustomType[] = []): string {
  const rows = [
    ...DEFAULT_TYPES.map((t) => `- **${t.id}**: ${t.about}. Pages live in \`wiki/${t.id}/\`.`),
    ...custom.map((t) => `- ${codeSpan(t.heading)} (\`${t.id}\`): ${codeSpan(t.description)}. Pages live in \`wiki/${t.id}/\`.`),
  ];
  return `# Ontology\n\nThe kinds of things this brain keeps one page for.\n\n${rows.join("\n")}\n`;
}
