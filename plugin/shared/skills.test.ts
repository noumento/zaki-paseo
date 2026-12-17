// LRN-5, LRN-6 (BT-5h/T-0222): the names a skill version may hold and the shape of state/skills.json.
import { describe, expect, it } from "vitest";
import {
  isReferenceFileName,
  isSkillFileName,
  isSkillSlug,
  isSkillVersionNumber,
  skillsStateSchema,
  versionFolderName,
  versionOfFolderName,
  type SkillsState,
} from "./skills";

const E1 = "e-0123456789ab";
const E2 = "e-00000000000b";
const DIGEST = "a".repeat(64);
const AT = "2026-12-13T10:00:00.000Z";

/** A full state the plugin may write: two slugs, one installed at version 2, one with Never and no version. */
function state(): SkillsState {
  return {
    schema: 1,
    skills: {
      "board-pack": {
        installed: 2,
        versions: [
          { number: 1, approvedAt: AT, episodes: [E1], digest: DIGEST },
          { number: 2, approvedAt: AT, episodes: [E1, E2], digest: "b".repeat(64) },
        ],
        never: false,
        lastUsed: AT,
      },
      "intro-calls": { installed: null, versions: [], never: true, lastUsed: null },
    },
  };
}

describe("LRN-5: the names a skill version may hold", () => {
  it.each(["board-pack", "a", "a1-b2", "a".repeat(60)])("isSkillSlug accepts the task type slug %j", (slug) => {
    expect(isSkillSlug(slug)).toBe(true);
  });

  it.each(["", "Board-Pack", "a/b", "..", "../x", "a.md", "a".repeat(61), "claude", "agents", "con", "-a", "a--b", 7])(
    "isSkillSlug refuses %j",
    (slug) => {
      expect(isSkillSlug(slug)).toBe(false);
    },
  );

  it.each(["partner-update.md", "lp-letter.md", "a.md"])("isReferenceFileName accepts the child slug file %j", (name) => {
    expect(isReferenceFileName(name)).toBe(true);
  });

  // skill.md is SKILL.md on a disk that ignores letter case; claude.md is CLAUDE.md, which Claude Code loads.
  it.each(["SKILL.md", "skill.md", "Skill.md", "claude.md", "agents.md", "a.txt", "a", ".md", "../a.md", "a/b.md", "a.md.", "A.md", "a.MD", ".claude.md", "con.md", "abmd"])(
    "isReferenceFileName refuses %j",
    (name) => {
      expect(isReferenceFileName(name)).toBe(false);
    },
  );

  it("isSkillFileName takes SKILL.md and reference names, and nothing else", () => {
    expect(["SKILL.md", "lp-letter.md", "skill.md", "Skill.MD", "notes.txt"].map(isSkillFileName)).toEqual([true, true, false, false, false]);
  });

  it("a version folder is v and the number, and only that spelling reads back as a number", () => {
    expect([versionFolderName(1), versionFolderName(12), versionOfFolderName("v1"), versionOfFolderName("v9999")]).toEqual(["v1", "v12", 1, 9999]);
    expect(["v0", "v01", "V1", "v", "v1.partial", ".v1-0a1b.partial", "v10000", "v1 ", "1", "v-1"].map(versionOfFolderName)).toEqual(
      Array(10).fill(null),
    );
  });

  it("isSkillVersionNumber takes integers 1 to 9999 only", () => {
    expect([1, 9999, 0, 10000, 1.5, -1, Number.NaN, "1"].map(isSkillVersionNumber)).toEqual([true, true, false, false, false, false, false, false]);
  });
});

describe("LRN-6: state/skills.json, schema 1", () => {
  it("skillsStateSchema accepts a full state and returns it unchanged", () => {
    expect(skillsStateSchema.parse(state())).toEqual(state());
  });

  const broken: Array<[string, (s: SkillsState) => unknown]> = [
    ["schema 2", (s) => ({ ...s, schema: 2 })],
    ["an unknown top-level key", (s) => ({ ...s, extra: 1 })],
    ["a slug key of the wrong shape", (s) => ({ ...s, skills: { "../x": s.skills["intro-calls"] } })],
    ["an unknown key in an entry", (s) => ({ ...s, skills: { ...s.skills, "intro-calls": { ...s.skills["intro-calls"], tools: "Bash" } } })],
    ["an unknown key in a version", (s) => ({ ...s, skills: { ...s.skills, "board-pack": { ...s.skills["board-pack"], versions: [{ ...s.skills["board-pack"].versions[0], model: "x" }], installed: 1 } } })],
    ["two versions with one number", (s) => ({ ...s, skills: { ...s.skills, "board-pack": { ...s.skills["board-pack"], versions: [s.skills["board-pack"].versions[0], s.skills["board-pack"].versions[0]], installed: 1 } } })],
    ["versions out of order", (s) => ({ ...s, skills: { ...s.skills, "board-pack": { ...s.skills["board-pack"], versions: [...s.skills["board-pack"].versions].reverse() } } })],
    ["installed naming no listed version", (s) => ({ ...s, skills: { ...s.skills, "board-pack": { ...s.skills["board-pack"], installed: 3 } } })],
    ["a version number of 0", (s) => ({ ...s, skills: { ...s.skills, "board-pack": { ...s.skills["board-pack"], versions: [{ ...s.skills["board-pack"].versions[0], number: 0 }], installed: null } } })],
    ["a digest that is not 64 hex", (s) => ({ ...s, skills: { ...s.skills, "board-pack": { ...s.skills["board-pack"], versions: [{ ...s.skills["board-pack"].versions[0], digest: "A".repeat(64) }], installed: 1 } } })],
    ["an episode id of the wrong shape", (s) => ({ ...s, skills: { ...s.skills, "board-pack": { ...s.skills["board-pack"], versions: [{ ...s.skills["board-pack"].versions[0], episodes: ["x"] }], installed: 1 } } })],
    ["an approval time that is not a date", (s) => ({ ...s, skills: { ...s.skills, "board-pack": { ...s.skills["board-pack"], versions: [{ ...s.skills["board-pack"].versions[0], approvedAt: "yesterday" }], installed: 1 } } })],
    ["a last use that is not a date", (s) => ({ ...s, skills: { ...s.skills, "intro-calls": { ...s.skills["intro-calls"], lastUsed: "now" } } })],
    ["never as a string", (s) => ({ ...s, skills: { ...s.skills, "intro-calls": { ...s.skills["intro-calls"], never: "true" } } })],
  ];

  it.each(broken)("skillsStateSchema refuses %s", (_, change) => {
    expect(skillsStateSchema.safeParse(change(state())).success).toBe(false);
  });

  it("each refused shape differs from the accepted state in one place (control: the base parses)", () => {
    expect([skillsStateSchema.safeParse(state()).success, broken.length]).toEqual([true, 14]);
  });
});
