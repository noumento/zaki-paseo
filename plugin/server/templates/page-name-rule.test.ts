// BT-2/T-0057 (pin owed from T-0055 and T-0056): one page-name rule. The compile skill states the
// sentence the compile judge's shared rule states, and moving the template's copy to a re-export
// left the skill's bytes unchanged.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PAGE_NAME_RULE as SHARED_RULE } from "../../shared/brain-names";
import { PAGE_NAME_RULE as TEMPLATE_RULE } from "./brain-page";
import { COMPILE_SKILL_BODY } from "./compile-skill";

// T-0057 measured the skill's bytes equal before and after the re-export, on base commit cb58a83
// (2026-12-02). Re-pinned by BT-2/T-0076 for skill version 2, by BT-3/T-0094 for skill version 3, and by
// BT-4/T-0103 for skill version 4 and by BT-5/T-0112 for skill version 5, whose new lines (ontology page) are
// pinned by equality in compile-skill.test.ts. Re-pinned by BT-5c/T-0136 for one added bullet in the
// corrections rule (ZAKI_SCREEN_ENTRY_RULE, pinned by equality in corrections.test.ts); the version stays 5.
// Re-pinned by BT-5d/T-0174 for skill version 6, whose new block (PAGE_MARKUP_RULE) is pinned by equality in
// compile-skill.test.ts. Re-pinned by BT-5g/T-0211 for
// skill version 7, whose new block (TASK_TYPES_RULE), value line and step 7 bullet are pinned by equality in
// compile-skill.test.ts. Re-pinned by BT-5h/T-0250 for
// skill version 8, whose one added bullet (SKILL_NOT_YET_RULE) is pinned by equality in corrections.test.ts; removing
// that bullet gave back version 7's hash, 9ee89213d4ec915e2b36da5ef781397d9a2f4db2e9e5495b1cef67cf542e5d60. Re-pinned by BT-6/T-0282
// for skill version 9, which changes only example names: version 8's body with the T-0282 name map applied.
// Re-pinned by BT-6b/T-0287 for skill version 10: version 9's body (fd54c086…) with T-0287's edits applied, pinned by equality in compile-skill.test.ts.
// Re-pinned by BT-6c/T-0299 for skill version 11: version 10's body (66a4ac5c…) with the web note rule and step 3's pointer to it added.
// Re-pinned by BT-6d/T-0311 for skill version 12: version 11's body (160e202c…) with one step 7 bullet (CMP-12) added after the task_id bullet.
const SKILL_SHA256_AT_BASE = "0bc858613d0e66da86f228ca38f30f85a18a10d435d64e77c71186dcf5bc474e";

describe("the page-name rule has one definition", () => {
  it("the template's PAGE_NAME_RULE equals the shared rule the judge uses", () => {
    expect(TEMPLATE_RULE).toBe(SHARED_RULE);
  });

  it("the compile skill's bytes equal those pinned for skill version 12", () => {
    expect(createHash("sha256").update(COMPILE_SKILL_BODY, "utf8").digest("hex")).toBe(SKILL_SHA256_AT_BASE);
  });

  it("the compile skill states the shared rule word for word", () => {
    expect(COMPILE_SKILL_BODY.split(SHARED_RULE).length).toBe(2);
  });
});
