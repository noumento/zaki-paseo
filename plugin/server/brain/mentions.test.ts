// BT-5c/T-0150 (UI-23): Mentioned in, the brain pages whose body links to one page, against a temporary Zaki
// folder. Synthetic pages only. The page name the client sends is only compared with links, never read.
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_TYPES } from "../templates/ontology";
import { findMentions } from "./mentions";
import { promises as fsp } from "node:fs";

const posixIt = it.skipIf(process.platform === "win32");
const TYPES = DEFAULT_TYPES.map((t) => t.id);

/** A page that passes the page parser, with `state` lines where a test puts its links. */
function page(type: string, title: string, state: string[] = ["- Active (observed)"]): string {
  return [
    "---", `type: ${type}`, `title: ${title}`, "---", "",
    "Works on engines.", "",
    "## State", "", ...state, "",
    "## Open threads", "", "- None (observed)", "",
    "## Timeline", "", "- 2026-11-12 [notion](../../sources/notion/20261112T090000Z-0a0b0c0d/note-12.md) First meeting.", "",
  ].join("\n");
}

let root: string;
let zaki: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0150-mentions-"));
  zaki = path.join(root, "Zaki");
  for (const type of TYPES) await mkdir(path.join(zaki, "wiki", type), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const put = (rel: string, text: string) => writeFile(path.join(zaki, ...rel.split("/")), text);

describe("findMentions lists the pages that link to one page (UI-23)", () => {
  it("findMentions returns only the other pages whose body links to the page, with their titles and kinds, by kind then title", async () => {
    await put("wiki/person/nell.md", page("person", "Nell Placeholdt", ["- Knows [Otto](otto.md) (observed)", "- Itself [Nell](nell.md) (observed)"]));
    await put("wiki/person/otto.md", page("person", "Otto Examplar", ["- Met [Nell](nell.md) (observed)"]));
    await put("wiki/company/pexample.md", page("company", "Pexample", ["- Founded by [Nell](../person/nell.md) (observed)"]));
    await put("wiki/company/acme.md", page("company", "Acme", ["- Advised by [Otto](../person/otto.md) (observed)"]));
    await put("wiki/topic/fintech.md", page("topic", "Fintech", ["- See [Pexample](../company/pexample.md) (observed)"]));
    expect(await findMentions({ root: zaki, type: "person", name: "nell.md" })).toEqual({
      ok: true,
      pages: [
        { type: "company", name: "pexample.md", title: "Pexample" },
        { type: "person", name: "otto.md", title: "Otto Examplar" },
      ],
    });
  });

  it("findMentions leaves out a page that links to the page but does not parse", async () => {
    await put("wiki/person/nell.md", page("person", "Nell Placeholdt"));
    await put("wiki/topic/broken.md", "no frontmatter here, only [Nell](../person/nell.md)\n");
    await put("wiki/company/pexample.md", page("company", "Pexample", ["- Founded by [Nell](../person/nell.md) (observed)"]));
    expect(await findMentions({ root: zaki, type: "person", name: "nell.md" })).toEqual({ ok: true, pages: [{ type: "company", name: "pexample.md", title: "Pexample" }] });
  });

  it("findMentions returns no page when no other page links to the page", async () => {
    await put("wiki/person/nell.md", page("person", "Nell Placeholdt", ["- Itself [Nell](nell.md) (observed)"]));
    await put("wiki/company/pexample.md", page("company", "Pexample", ["- Founded by [Otto](../person/otto.md) (observed)"]));
    expect(await findMentions({ root: zaki, type: "person", name: "nell.md" })).toEqual({ ok: true, pages: [] });
  });
});

describe("findMentions reads nothing outside the wiki folder (UI-23)", () => {
  it.each([["../company/pexample.md"], ["company/pexample.md"], ["..\\pexample.md"], [".."], ["nell"]])(
    "findMentions refuses the page name %s before any file operation",
    async (name) => {
      await put("wiki/company/pexample.md", page("company", "Pexample", ["- See [x](../company/pexample.md) (observed)"]));
      const calls: string[] = [];
      const deps = {
        readdir: async (p: string) => (calls.push("readdir " + p), fsp.readdir(p)),
        realpath: async (p: string) => (calls.push("realpath " + p), fsp.realpath(p)),
      };
      expect([await findMentions({ root: zaki, type: "person", name, deps }), calls]).toEqual([{ ok: false, reason: "invalid-name" }, []]);
    },
  );

  it("findMentions refuses a kind that is not in his type list", async () => {
    expect(await findMentions({ root: zaki, type: "spaceship", name: "nell.md" })).toEqual({ ok: false, reason: "unknown-type" });
  });

  posixIt("findMentions never reads a page that is a link to a file outside the wiki folder (POSIX only)", async () => {
    await put("wiki/person/nell.md", page("person", "Nell Placeholdt"));
    await put("wiki/company/pexample.md", page("company", "Pexample", ["- Founded by [Nell](../person/nell.md) (observed)"]));
    const outside = path.join(root, "outside.md");
    await writeFile(outside, page("topic", "Outside", ["- [Nell](../person/nell.md) (observed)"]));
    await symlink(outside, path.join(zaki, "wiki", "topic", "linker.md"));
    expect(await findMentions({ root: zaki, type: "person", name: "nell.md" })).toEqual({ ok: true, pages: [{ type: "company", name: "pexample.md", title: "Pexample" }] });
  });
});
