// BT-6c/T-0300 (MTG-2, MTG-3, PPL-4): the prep skill template. It is a guardrail surface: the data rule and the whole
// body are pinned by hash, the sentences its requirements rest on are typed out, and its example runs through the
// real reader.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectorNamesIn } from "../../shared/connector-tool-names.fixture";
import { readPrepResult } from "../meetings/result";
import { MEETING_IS_DATA, PREP_RESULT_EXAMPLE, PREP_SKILL_BODY, PREP_SKILL_VERSION } from "./prep-skill";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const RUN = "20261221T080000Z-00000001";
let zaki: string;
beforeEach(async () => {
  zaki = await mkdtemp(path.join(os.tmpdir(), "zaki-t0300-skill-"));
});
afterEach(() => rm(zaki, { recursive: true, force: true }));

describe("the prep skill (MTG-2, MTG-3, PPL-4)", () => {
  it("version 1 is exactly this body and this data rule; a change to either raises the version", () => {
    expect([PREP_SKILL_VERSION, sha256(PREP_SKILL_BODY), sha256(MEETING_IS_DATA)]).toEqual([1, "8148e8dd7a1f8af3769124e17343087e779a4187207712681e0585030d839b2d", "dbcc5dac6b58118accb3383649f55502b3cad8a56eec5fedb714d7cb95370079"]);
  });
  it("carries the data rule whole, with its precedence", () => {
    expect([PREP_SKILL_BODY.includes("\n" + MEETING_IS_DATA + "\n"), MEETING_IS_DATA.includes("This rule takes precedence over every other rule in this skill")]).toEqual([true, true]);
  });
  it.each([
    // PPL-4: two clues.
    "A web note counts as about a person only when it matches their name and one more thing already known about them from the brain or the invite: their company, their email domain or their job title.",
    'If only the name matches, start the line with "Possibly:" and give the note\'s link. Never state it as fact.',
    // MTG-3: a source for each claim.
    "End every claim with its source in brackets",
    "If you cannot name a source, leave the claim out.",
    // MTG-2, SRC-8.
    "Call only the tools listed in `allowed_tools`",
    "Zaki refuses any other connector tool, and you carry on without it.",
    "Never guess a file name",
    'If nothing is asked of her, write "Nothing found that you need to prepare."',
  ])("says: %s", (sentence) => {
    expect(PREP_SKILL_BODY.split(sentence).length - 1).toBe(1);
  });
  it("names no connector (SRC-1)", () => {
    expect(connectorNamesIn(PREP_SKILL_BODY)).toEqual([]);
  });
  it("its example is a result the plugin keeps whole", async () => {
    await mkdir(path.join(zaki, "prep-runs", RUN), { recursive: true });
    await mkdir(path.join(zaki, "wiki", "person"), { recursive: true });
    await writeFile(path.join(zaki, "wiki", "person", "priya-shah.md"), "x\n");
    await writeFile(path.join(zaki, "prep-runs", RUN, "result.json"), PREP_RESULT_EXAMPLE.replace("{run_id}", RUN));
    const read = await readPrepResult(zaki, RUN);
    expect([PREP_SKILL_BODY.includes(PREP_RESULT_EXAMPLE), read.ok && read.dropped, read.ok && read.brief.links.length > 1, read.ok && read.tasks.length, read.ok && read.brief.expected.includes("\\")]).toEqual([true, { links: 0, tasks: 0 }, true, 1, false]);
  });
});
