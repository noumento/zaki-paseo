// BT-5/T-0112 (ONB-4): the compile skill, the brain-search skill and the Zaki folder's CLAUDE.md name no
// list of the page types; the types come from ontology.md, and compile refuses the version 4 skill.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkCompileGuardrails } from "../compile/run";
import { BRAIN_SEARCH_SKILL_BODY } from "./brain-search-skill";
import { CLAUDE_MD_BODY } from "./claude-md";
import { CLAUDE_SETTINGS_PATH } from "./claude-settings";
import { COMPILE_SKILL_BODY, COMPILE_SKILL_PATH } from "./compile-skill";
import { COMPILE_SKILL_V4_BODY } from "./compile-skill-v4.fixture";
import { TEMPLATES, withVersionMarker } from "./registry";
import { typeListSentences } from "../testing/type-list";

// The version 4 compile skill body as T-0103 pinned it (page-name-rule.test.ts at base commit 4f989e4).
// BT-6/T-0282 replaced its example names (the T-0282 name map) and re-pinned it; no other byte changed.
const COMPILE_SKILL_V4_SHA256 = "3c266bb051498c0e7344ea913af540db1fa5226bd69b8e7b35954b32b54ff554";

describe("no template names a list of the page types (ONB-4)", () => {
  it.each([
    ["the compile skill", COMPILE_SKILL_BODY],
    ["the brain-search skill", BRAIN_SEARCH_SKILL_BODY],
    ["CLAUDE.md", CLAUDE_MD_BODY],
  ])("%s holds no sentence naming three or more default types", (_name, body) => {
    expect(typeListSentences(body)).toEqual([]);
  });

  it("the version 4 fixture is the text T-0103 pinned, names replaced", () => {
    expect(createHash("sha256").update(COMPILE_SKILL_V4_BODY, "utf8").digest("hex")).toBe(COMPILE_SKILL_V4_SHA256);
  });

  it.each([
    ["the version 4 compile skill", COMPILE_SKILL_V4_BODY],
    [
      "the version 1 brain-search description",
      "description: Find and read pages in the user's Zaki brain and cite them. Use when a question may be answered by what his work tools say about a person, company, project, meeting, topic or decision.",
    ],
    [
      "the version 1 brain-search opening",
      "The brain is the user's record of his work: one markdown page per person, company, project, meeting, topic or decision under `wiki/{type}/`, compiled by Zaki from raw notes under `sources/`.",
    ],
    [
      "the version 3 CLAUDE.md layout line, wrapped",
      "- `wiki/` holds one page per person, company, project, meeting, topic or decision,\n  in one subfolder per type. The types are listed in [the ontology](ontology.md).",
    ],
    ["a plural list", "The brain keeps pages on people, companies and projects."],
  ])("the matcher finds the list in %s", (_name, text) => {
    expect(typeListSentences(text).length).toBeGreaterThan(0);
  });

  it("the matcher clears a sentence naming two types", () => {
    expect(typeListSentences("For a person or company page, put a note on an existing page only on evidence.")).toEqual([]);
  });
});

// CLAUDE.md version 4: the layout line says where the types are listed, with no list of its own.
const EXPECTED_WIKI_LINES = [
  "- `wiki/` holds the brain's pages, one subfolder per type and one page per thing of",
  "  that type. The types, what each holds and its folder are listed in [the ontology](ontology.md).",
].join("\n");

describe("CLAUDE.md points to the ontology page for the types (ONB-4)", () => {
  it("the wiki/ layout line equals the pinned text and links ontology.md once", () => {
    expect([CLAUDE_MD_BODY.split("\n" + EXPECTED_WIKI_LINES + "\n").length, CLAUDE_MD_BODY.split("(ontology.md)").length]).toEqual([2, 2]);
  });
});

describe("compile refuses the version 4 skill (ONB-4)", () => {
  let zaki = "";

  beforeEach(async () => {
    zaki = await mkdtemp(path.join(os.tmpdir(), "zaki-t0112-"));
    for (const rel of [CLAUDE_SETTINGS_PATH, COMPILE_SKILL_PATH]) {
      await mkdir(path.join(zaki, ...path.posix.dirname(rel).split("/")), { recursive: true });
      await writeFile(path.join(zaki, ...rel.split("/")), TEMPLATES.files.find((f) => f.path === rel)?.content ?? "");
    }
  });

  afterEach(async () => {
    await rm(zaki, { recursive: true, force: true });
  });

  it("checkCompileGuardrails passes the current skill and refuses the version 4 skill on disk", async () => {
    const passed = await checkCompileGuardrails(zaki);
    await writeFile(path.join(zaki, ...COMPILE_SKILL_PATH.split("/")), withVersionMarker(COMPILE_SKILL_PATH, 4, COMPILE_SKILL_V4_BODY));
    expect([passed, await checkCompileGuardrails(zaki)]).toEqual([
      null,
      `Compile is off: ${COMPILE_SKILL_PATH} in the Zaki folder is not the file Zaki wrote, and it holds the compile's safety rules. Replace it with ${COMPILE_SKILL_PATH}.zaki-new, or delete it and run setup again.`,
    ]);
  });
});
