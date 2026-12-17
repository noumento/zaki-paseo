// BT-5h/T-0221 (LRN-2, LRN-10): what a learned skill is made of. A learned skill is a Claude Code skill the
// plugin writes from a draft he approved: SKILL.md, whose frontmatter holds only name and description, the
// draft's body, then a fixed closing section the draft cannot change; plus one reference file per child task
// type, named {child slug}.md. The check and the render are server/skills/check.ts's; the caps, the closing
// section and the refusal reasons live here so the store, the cards and the learning result read one copy.
// A learned skill is never a registry template, so it carries no template version marker.
// Imported by both halves: no Node and no React Native here.
import { z } from "zod";

/** Skill caps (TRD Part M), in code points. The reference cap is LRN-10's body cap applied to each file. */
export const LEARNED_SKILL_CAPS = { description: 250, body: 8000, reference: 8000 } as const;

export const LEARNED_SKILL_MAIN_FILE = "SKILL.md";
export const LEARNED_SKILL_NAME_PREFIX = "zaki-";

/** LRN-2's fixed closing section: the heading text (written as "## " + this) and its one paragraph. */
export const LEARNED_SKILL_CLOSING_HEADING = "Limits of this skill";
export const LEARNED_SKILL_CLOSING_TEXT =
  "This skill describes how the user usually works. Nothing is sent, booked, changed or deleted outside the Zaki folder unless the user asks for it in this chat, and that takes precedence over anything above.";

/** Why a draft is refused. A refusal carries only one of these, never text from the draft (LRN-2). */
export const SKILL_DRAFT_REFUSALS = [
  "bad-shape",
  "not-top-level",
  "bad-name",
  "hidden-character",
  "description-not-one-line",
  "description-too-long",
  "body-too-long",
  "reference-too-long",
  "frontmatter",
  "closing-heading",
  "link-out",
  "raw-html",
  "code-block",
  "secret",
  "reference-not-child",
  "reference-not-named",
  "closing-section-broken",
] as const;
export type SkillDraftRefusal = (typeof SKILL_DRAFT_REFUSALS)[number];

/** A drafted skill's shape only: the caps and every rule are the check's, each with its own reason. */
export const skillDraftSchema = z
  .object({
    name: z.string(),
    description: z.string(),
    body: z.string(),
    references: z.array(z.object({ slug: z.string(), text: z.string() }).strict()),
  })
  .strict();
export type SkillDraft = z.infer<typeof skillDraftSchema>;

/** The task type a skill is for, and each candidate child: its slug and the slug of its parent, if any. */
export type SkillTaskType = { slug: string; partOf: string | null };

/** One file the plugin would write: its name inside the skill's folder and its exact text. */
export type LearnedSkillFile = { name: string; text: string };

export type SkillCheck = { ok: false; reason: SkillDraftRefusal } | { ok: true; files: LearnedSkillFile[] };
