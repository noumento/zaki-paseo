// STY-4 (BT-5h/T-0234): style.read and style.person.read answer his style file and one people file exactly as the
// store read them, every line as stored (markdown structure included: the screen shows it as plain text, T-0245), and
// a refusal only as the store's reason code, never a path or a raw message. Synthetic folders only.
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import { serializePeopleFile } from "../../shared/style";
import { STYLE_STORE_REFUSALS, stylePersonReadRpc, styleReadRpc } from "../../shared/style-rpc";
import { brainPage } from "../brain/fixtures";
import { createFakeServer } from "../testing/fake-paseo";
import { createStyleReadHandlers } from "./pages-rpc";
import { nodeStyleStoreDeps, replaceStyleSections, STYLE_REFUSALS, writePeopleFile, type StyleStoreDeps } from "./store";

const E1 = "e-0123456789ab";
const E2 = "e-00000000000b";

// T-0224 N4: lines a learned section can hold that carry markdown structure, each ending with a citation.
const FENCE = `\`\`\`js [${E1}]`;
const QUOTED_HEADING = `> ## Not a heading [${E1}]`;
const HTML = `<b>bold</b> <img src=x onerror=alert(1)> [${E2}]`;
const JS_LINK = `[click](javascript:alert(1)) [${E1}]`;
const BASE = `- Short replies. [${E1}]`;
const AUDIENCE = `- LPs: formal. [${E2}]`;
const JANE = `- First names only. [${E2}]` + "\n" + JS_LINK;

let tmp: string;
let root: string;

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0234-read-"));
  root = path.join(tmp, "Zaki");
  await fsp.mkdir(path.join(root, "know-how", "style", "people"), { recursive: true });
  await fsp.mkdir(path.join(root, "wiki", "person"), { recursive: true });
  await fsp.writeFile(path.join(root, "wiki", "person", "jane-doe.md"), brainPage("person", "Jane Doe", "Jane runs finance (observed)"));
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

async function seed() {
  const sections = await replaceStyleSections(root, { "Base voice": [BASE, FENCE, QUOTED_HEADING].join("\n"), Audiences: AUDIENCE + "\n\n" + HTML, Channels: "" });
  const jane = await writePeopleFile(root, "jane-doe", JANE);
  if (!sections.ok || !jane.ok) throw new Error("seed refused");
}

function settingsHandle() {
  const server = createFakeServer();
  const handle = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, {});
  return handle;
}

const handlers = (store: StyleStoreDeps = nodeStyleStoreDeps) => createStyleReadHandlers({ settings: settingsHandle(), resolveFolder: () => ({ ok: true, folder: root }) }, store);

describe("style.read (STY-4)", () => {
  it("answers the three learned sections exactly as stored, markdown lines included, and the people files present", async () => {
    await seed();
    const answer = await handlers().read({});
    expect([answer, styleReadRpc.output.parse(answer)]).toEqual([
      {
        ok: true,
        style: { sections: { "Base voice": [BASE, FENCE, QUOTED_HEADING].join("\n"), Audiences: AUDIENCE + "\n\n" + HTML, Channels: "" }, people: ["jane-doe"] },
        unparsed: 0,
      },
      answer,
    ]);
  });

  it("answers style null when there is no style file yet", async () => {
    expect(await handlers().read({})).toEqual({ ok: true, style: null, unparsed: 0 });
  });

  it("counts an entry of the people folder that is not a people file Zaki can read, never naming it", async () => {
    await seed();
    await fsp.writeFile(path.join(root, "know-how", "style", "people", "notes.txt"), "his notes");
    const answer = await handlers().read({});
    expect([answer.ok && answer.unparsed, JSON.stringify(answer).includes("notes")]).toEqual([1, false]);
  });

  it("refuses with the code index-out-of-date, never a sentence or a path, when a people file was added by hand", async () => {
    await seed();
    await fsp.writeFile(path.join(root, "know-how", "style", "people", "bob-ray.md"), serializePeopleFile({ slug: "bob-ray", text: BASE }));
    expect(await handlers().read({})).toEqual({ ok: false, reason: "style-refused", refusal: "index-out-of-date" });
  });

  it("refuses an unreadable style file with the reason only, dropping the error code and its text", async () => {
    await seed();
    const failing: StyleStoreDeps = {
      ...nodeStyleStoreDeps,
      open: async (file) => {
        throw Object.assign(new Error("EACCES: permission denied, open " + file), { code: "EACCES" });
      },
    };
    expect(await handlers(failing).read({})).toEqual({ ok: false, reason: "style-refused", refusal: "unreadable" });
  });

  it.each([[{ path: "know-how/style.md" }], [{ person: "jane-doe" }], [null]])("throws a ZodError on the input %o", async (input) => {
    await expect(handlers().read(input)).rejects.toMatchObject({ name: "ZodError" });
  });

  it("refuses as settings-invalid when the folder cannot be resolved", async () => {
    const refusing = createStyleReadHandlers({ settings: settingsHandle(), resolveFolder: () => ({ ok: false, message: "no" }) });
    expect(await refusing.read({})).toEqual({ ok: false, reason: "settings-invalid" });
  });
});

describe("style.person.read (STY-4)", () => {
  it("answers one people file's text exactly as stored", async () => {
    await seed();
    const answer = await handlers().person({ slug: "jane-doe" });
    expect([answer, stylePersonReadRpc.output.parse(answer)]).toEqual([{ ok: true, slug: "jane-doe", text: JANE }, answer]);
  });

  it("refuses a person with no people file as not-found", async () => {
    await seed();
    expect(await handlers().person({ slug: "bob-ray" })).toEqual({ ok: false, reason: "style-refused", refusal: "not-found" });
  });

  it.each(["../jane-doe", "jane-doe.md", "Jane-Doe", "claude", "a/b", ""])("throws a ZodError on the slug %o before the folder is looked up", async (slug) => {
    let looked = 0;
    const counting = createStyleReadHandlers({ settings: settingsHandle(), resolveFolder: () => ((looked += 1), { ok: true, folder: root }) });
    await expect(counting.person({ slug })).rejects.toMatchObject({ name: "ZodError" });
    expect(looked).toBe(0);
  });

  it("the counting resolver sees the lookup of a valid slug (matcher control)", async () => {
    await seed();
    let looked = 0;
    const counting = createStyleReadHandlers({ settings: settingsHandle(), resolveFolder: () => ((looked += 1), { ok: true, folder: root }) });
    expect([(await counting.person({ slug: "jane-doe" })).ok, looked]).toEqual([true, 1]);
  });

  it("throws a ZodError on an extra path field", async () => {
    await expect(handlers().person({ slug: "jane-doe", path: "know-how/style/people/jane-doe.md" })).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("the shared refusal list", () => {
  it("STYLE_STORE_REFUSALS in shared equals the store's STYLE_REFUSALS, in order", () => {
    expect([...STYLE_STORE_REFUSALS]).toEqual([...STYLE_REFUSALS]);
  });
});
