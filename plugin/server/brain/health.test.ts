// BT-2/T-0060: brain health worked out by plugin code (CMP-10) against a temporary Zaki folder.
// Synthetic pages only.
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrainHealth } from "../../shared/brain-health";
import { nodeStoreFs } from "../runs-store";
import { DEFAULT_TYPES } from "../templates/ontology";
import { computeHealth, MAX_PAGES_TO_FIX, pagesToFixFrom, readHealth, writeHealth } from "./health";

const posixIt = it.skipIf(process.platform === "win32");
const TYPES = DEFAULT_TYPES.map((t) => t.id);
const NOW = new Date("2026-12-03T12:00:00.000Z");

function row(day: number, text: string): string {
  const d = String(day).padStart(2, "0");
  return `- 2026-11-${d} [notion](../../sources/notion/202611${d}T090000Z-0a0b0c0d/note-${d}.md) ${text}`;
}

interface PageOpts {
  updated?: string;
  state?: string[];
  rows?: string[];
  summary?: string;
}

/** A page that passes the page parser; `updated` omitted means no updated line. */
function pageLines(type: string, title: string, opts: PageOpts = {}): string[] {
  return [
    "---", `type: ${type}`, `title: ${title}`, ...(opts.updated ? [`updated: ${opts.updated}`] : []), "---", "",
    `# ${title}`, "", opts.summary ?? "Works on engines.", "",
    "## State", "", ...(opts.state ?? ["- Active (observed)"]), "",
    "## Open threads", "", "- None (observed)", "",
    "## Timeline", "", ...(opts.rows ?? [row(12, "First meeting.")]), "",
  ];
}
const page = (type: string, title: string, opts: PageOpts = {}) => pageLines(type, title, opts).join("\n");

let root: string;
let zaki: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0060-health-"));
  zaki = path.join(root, "Zaki");
  for (const type of TYPES) await mkdir(path.join(zaki, "wiki", type), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const at = (rel: string) => path.join(zaki, ...rel.split("/"));
const put = (rel: string, text: string) => writeFile(at(rel), text);
const health = () => computeHealth(zaki, TYPES, NOW);
/** Every page here is linked from the index unless a test says otherwise, so only staleness varies. */
const indexLinking = (...pages: string[]) => put("index.md", pages.map((p) => `- [x](${p})`).join("\n") + "\n");

describe("computeHealth stale pages (CMP-10)", () => {
  it("computeHealth names a page stale when its updated date is older than its newest timeline row", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", { updated: "2026-11-11", rows: [row(10, "a."), row(12, "b.")] }));
    await put("wiki/person/bob.md", page("person", "Bob", { updated: "2026-11-12", rows: [row(10, "a."), row(12, "b.")] }));
    await indexLinking("wiki/person/ada.md", "wiki/person/bob.md");
    expect((await health()).stale).toEqual(["wiki/person/ada.md"]);
  });

  it("computeHealth names a page stale when it has no updated date", async () => {
    await put("wiki/person/ada.md", page("person", "Ada"));
    await put("wiki/person/bob.md", page("person", "Bob", { updated: "2026-11-30" }));
    await indexLinking("wiki/person/ada.md", "wiki/person/bob.md");
    expect((await health()).stale).toEqual(["wiki/person/ada.md"]);
  });

  it("computeHealth reads the newest timeline row whatever the rows' order", async () => {
    await put("wiki/topic/engines.md", page("topic", "Engines", { updated: "2026-11-11", rows: [row(14, "late."), row(10, "early.")] }));
    await indexLinking("wiki/topic/engines.md");
    expect((await health()).stale).toEqual(["wiki/topic/engines.md"]);
  });
});

describe("computeHealth orphan pages (CMP-10)", () => {
  const fresh = { updated: "2026-11-30" };
  // A control page nothing links to: a reader that names no orphan at all fails every test here.
  const ZED = "wiki/person/zed.md";
  const zed = () => put(ZED, page("person", "Zed", fresh));

  it("computeHealth names a page no other page and not the index links to an orphan", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", fresh));
    await put("wiki/person/bob.md", page("person", "Bob", fresh));
    await indexLinking("wiki/person/bob.md");
    expect((await health()).orphans).toEqual(["wiki/person/ada.md"]);
  });

  it("computeHealth does not name a page linked only from index.md", async () => {
    await zed();
    await put("wiki/person/ada.md", page("person", "Ada", fresh));
    await put("index.md", "# Index\n\n- [Ada](wiki/person/ada.md#state) works on engines\n");
    expect((await health()).orphans).toEqual([ZED]);
  });

  it("computeHealth does not name a page linked only from wiki/more.md", async () => {
    await zed();
    await put("wiki/person/ada.md", page("person", "Ada", fresh));
    await put("wiki/more.md", "- [Ada](person/ada.md)\n");
    expect((await health()).orphans).toEqual([ZED]);
  });

  it("computeHealth does not name a page linked from another page's State", async () => {
    await zed();
    await put("wiki/person/ada.md", page("person", "Ada", fresh));
    await put("wiki/topic/engines.md", page("topic", "Engines", { ...fresh, state: ["- Led by [Ada](../person/ada.md) (observed)"] }));
    await indexLinking("wiki/topic/engines.md");
    expect((await health()).orphans).toEqual([ZED]);
  });

  it("computeHealth does not name a page linked only from another page's timeline row", async () => {
    await zed();
    await put("wiki/person/ada.md", page("person", "Ada", fresh));
    await put("wiki/topic/engines.md", page("topic", "Engines", { ...fresh, rows: [row(12, "Met [Ada](../person/ada.md).")] }));
    await indexLinking("wiki/topic/engines.md");
    expect((await health()).orphans).toEqual([ZED]);
  });

  it("computeHealth does not name a page linked from a page of its own type by a bare name", async () => {
    await zed();
    await put("wiki/person/ada.md", page("person", "Ada", fresh));
    await put("wiki/person/bob.md", page("person", "Bob", { ...fresh, state: ["- Works with [Ada](ada.md) and [Ada](./ada.md) (observed)"] }));
    await indexLinking("wiki/person/bob.md");
    expect((await health()).orphans).toEqual([ZED]);
  });

  it("computeHealth names a page that links only to itself an orphan", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", { ...fresh, state: ["- See [Ada](../person/ada.md) (observed)"] }));
    expect((await health()).orphans).toEqual(["wiki/person/ada.md"]);
  });

  it("computeHealth does not count a link that resolves outside wiki/ or to another file", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", fresh));
    await put("wiki/topic/engines.md", page("topic", "Engines", {
      ...fresh,
      state: ["- [a](../../person/ada.md) [b](../person/ada.txt) [c](/wiki/person/ada.md) [d](https://x.test/wiki/person/ada.md) (observed)"],
    }));
    await indexLinking("wiki/topic/engines.md");
    expect((await health()).orphans).toEqual(["wiki/person/ada.md"]);
  });

  it("computeHealth counts links from a page that fails the parser, and never names that page", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", fresh));
    await zed();
    await put("wiki/topic/broken.md", "no frontmatter, but links [Ada](../person/ada.md)\n");
    const result = await health();
    expect([result.orphans, result.stale, result.skipped]).toEqual([[ZED], [], 1]);
  });
});

describe("computeHealth open conflicts (CMP-10)", () => {
  it("computeHealth names each line carrying the conflict marker with its line number", async () => {
    const lines = pageLines("person", "Ada", { updated: "2026-11-30", state: ["- Role: CTO [conflict] CEO (observed)", "- Other (observed)"] });
    await put("wiki/person/ada.md", lines.join("\n"));
    await indexLinking("wiki/person/ada.md");
    const line = lines.findIndex((l) => l.includes("[conflict]")) + 1;
    expect((await health()).conflicts).toEqual([{ page: "wiki/person/ada.md", line }]);
  });

  it("computeHealth does not name a line that mentions a conflict without the marker", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", { updated: "2026-11-30", state: ["- A conflict between two notes, conflict (observed)"] }));
    await put("wiki/person/bob.md", page("person", "Bob", { updated: "2026-11-30", state: ["- [conflict] Role (observed)"] }));
    await indexLinking("wiki/person/ada.md", "wiki/person/bob.md");
    expect((await health()).conflicts.map((c) => c.page)).toEqual(["wiki/person/bob.md"]);
  });

  it("computeHealth reads the marker where the page parser counts it: not in the timeline", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", { updated: "2026-11-30", rows: [row(12, "Noted [conflict] in the minutes.")] }));
    await put("wiki/person/bob.md", page("person", "Bob", { updated: "2026-11-30", state: ["- [conflict] Role (observed)"] }));
    await indexLinking("wiki/person/ada.md", "wiki/person/bob.md");
    expect((await health()).conflicts.map((c) => c.page)).toEqual(["wiki/person/bob.md"]);
  });
});

describe("computeHealth reads only page-named plain files directly in wiki/{type} (CMP-10)", () => {
  it("computeHealth skips and counts a file without a page name and a folder with one", async () => {
    await put("wiki/person/Ada.md", page("person", "Ada"));
    await mkdir(at("wiki/person/bob.md"));
    const result = await health();
    expect(result).toEqual({ computedAt: NOW.toISOString(), stale: [], orphans: [], conflicts: [], skipped: 2 });
  });

  posixIt("computeHealth never reads a page that is a link, so its links do not count (POSIX only)", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", { updated: "2026-11-30" }));
    const outside = path.join(root, "outside.md");
    await writeFile(outside, page("topic", "Linker", { updated: "2026-11-30", state: ["- [Ada](../person/ada.md) (observed)"] }));
    await symlink(outside, at("wiki/topic/linker.md"));
    const result = await health();
    expect([result.orphans, result.skipped]).toEqual([["wiki/person/ada.md"], 1]);
  });

  posixIt("computeHealth never reads an index.md that is a link (POSIX only)", async () => {
    await put("wiki/person/ada.md", page("person", "Ada", { updated: "2026-11-30" }));
    const outside = path.join(root, "index.md");
    await writeFile(outside, "- [Ada](wiki/person/ada.md)\n");
    await symlink(outside, at("index.md"));
    expect((await health()).orphans).toEqual(["wiki/person/ada.md"]);
  });

  it("computeHealth reports nothing for a folder with no wiki", async () => {
    await rm(at("wiki"), { recursive: true });
    expect(await health()).toEqual({ computedAt: NOW.toISOString(), stale: [], orphans: [], conflicts: [], skipped: 0 });
  });
});

const SAMPLE: BrainHealth = {
  computedAt: NOW.toISOString(),
  stale: ["wiki/person/ada.md"],
  orphans: ["wiki/topic/engines.md"],
  conflicts: [{ page: "wiki/person/ada.md", line: 14 }],
  skipped: 3,
};
const store = () => ({ zakiFolder: zaki, now: () => NOW, fs: nodeStoreFs });

describe("writeHealth and readHealth (CMP-10)", () => {
  it("writeHealth writes state/health.json whole and readHealth reads it back", async () => {
    expect(await writeHealth(store(), SAMPLE)).toEqual({ ok: true });
    expect(JSON.parse(await readFile(at("state/health.json"), "utf8"))).toEqual(SAMPLE);
    expect(await readHealth(zaki)).toEqual(SAMPLE);
  });

  it("readHealth returns null when the file is missing", async () => {
    expect(await readHealth(zaki)).toBeNull();
  });

  it("readHealth returns null when the file is not JSON", async () => {
    await mkdir(at("state"), { recursive: true });
    await put("state/health.json", "{not json");
    expect(await readHealth(zaki)).toBeNull();
  });

  it("readHealth returns null when a listed page is not a brain page path", async () => {
    await mkdir(at("state"), { recursive: true });
    await put("state/health.json", JSON.stringify({ ...SAMPLE, stale: ["wiki/person/../../CLAUDE.md"] }));
    expect(await readHealth(zaki)).toBeNull();
  });

  posixIt("readHealth returns null when the file is a link (POSIX only)", async () => {
    await mkdir(at("state"), { recursive: true });
    const outside = path.join(root, "health.json");
    await writeFile(outside, JSON.stringify(SAMPLE));
    await symlink(outside, at("state/health.json"));
    expect(await readHealth(zaki)).toBeNull();
  });
});

describe("pagesToFixFrom (CMP-1, CMP-10)", () => {
  it("pagesToFixFrom hands the stale pages then the orphans, each once", () => {
    const h = { ...SAMPLE, stale: ["wiki/person/ada.md", "wiki/topic/engines.md"], orphans: ["wiki/topic/engines.md", "wiki/person/bob.md"] };
    expect(pagesToFixFrom(h, TYPES)).toEqual({ pages: ["wiki/person/ada.md", "wiki/topic/engines.md", "wiki/person/bob.md"], more: 0 });
  });

  it("pagesToFixFrom drops a page whose type the compile may not write in", () => {
    const h = { ...SAMPLE, stale: ["wiki/widget/ada.md", "wiki/person/ada.md"], orphans: [] };
    expect(pagesToFixFrom(h, TYPES)).toEqual({ pages: ["wiki/person/ada.md"], more: 0 });
  });

  it("pagesToFixFrom caps the list and counts the rest", () => {
    const stale = Array.from({ length: MAX_PAGES_TO_FIX + 3 }, (_, i) => `wiki/person/p${i}.md`);
    const result = pagesToFixFrom({ ...SAMPLE, stale, orphans: [] }, TYPES);
    expect([MAX_PAGES_TO_FIX, result.pages, result.more]).toEqual([20, stale.slice(0, 20), 3]);
  });

  it("pagesToFixFrom hands nothing when there is no health", () => {
    expect(pagesToFixFrom(null, TYPES)).toEqual({ pages: [], more: 0 });
  });
});
