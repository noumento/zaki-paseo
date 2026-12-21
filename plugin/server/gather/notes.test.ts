// BT-1/T-0011: raw-note parsing and counting from the run folder (GTH-3, GTH-4, WIN-4).
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countRunNotes, MAX_NOTE_BYTES, parseRawNote } from "./notes";

// GTH-20 / B4: counts every readFile the note counter makes, so a test can tell one read per note from two.
const reads = vi.hoisted(() => ({ files: [] as string[] }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: (async (file: string, ...rest: unknown[]) => {
      reads.files.push(String(file));
      return (actual.readFile as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    }) as typeof actual.readFile,
  };
});

const VALID = [
  "---",
  "source: gmail",
  "source_id: msg-1",
  "link: https://mail.example/msg-1",
  'author: "Ann <ann@example.com>"',
  "date: 2026-12-01T10:00:00Z",
  "gathered_at: 2026-12-01T22:48:00Z",
  "run_id: 20261201T224700Z-1a2b3c4d",
  "---",
  "",
  "> quoted excerpt",
  "",
].join("\n");

describe("parseRawNote", () => {
  it("returns every field when the frontmatter is well formed", () => {
    const parsed = parseRawNote(VALID);
    expect(parsed).toEqual({
      ok: true,
      fields: {
        source: "gmail",
        source_id: "msg-1",
        link: "https://mail.example/msg-1",
        author: "Ann <ann@example.com>",
        date: "2026-12-01T10:00:00Z",
        gathered_at: "2026-12-01T22:48:00Z",
        run_id: "20261201T224700Z-1a2b3c4d",
      },
    });
  });

  it("accepts the note when its line endings are CRLF", () => {
    const parsed = parseRawNote(VALID.replace(/\n/g, "\r\n"));
    expect(parsed.ok && parsed.fields.source_id).toBe("msg-1");
  });

  it("reads the last field without a carriage return when the line endings are CRLF", () => {
    const parsed = parseRawNote(VALID.replace(/\n/g, "\r\n"));
    expect(parsed.ok && parsed.fields.run_id).toBe("20261201T224700Z-1a2b3c4d");
  });

  it("accepts the note when it starts with a byte-order mark", () => {
    const parsed = parseRawNote("﻿" + VALID);
    expect(parsed.ok && parsed.fields.source_id).toBe("msg-1");
  });

  it("strips single quotes when a value is single-quoted", () => {
    const parsed = parseRawNote("---\nsource_id: 'a b'\n---\n");
    expect(parsed.ok && parsed.fields.source_id).toBe("a b");
  });

  it("keeps blank lines and comments out of the fields when the frontmatter has them", () => {
    const parsed = parseRawNote("---\n# a comment\n\nsource_id: x\n---\n");
    expect(parsed).toEqual({ ok: true, fields: { source_id: "x" } });
  });

  it("accepts a key with no value when the colon ends the line", () => {
    const parsed = parseRawNote("---\nlink:\nsource_id: x\n---\n");
    expect(parsed).toEqual({ ok: true, fields: { link: "", source_id: "x" } });
  });

  it("refuses the note when source_id is missing", () => {
    expect(parseRawNote(VALID.replace("source_id: msg-1\n", ""))).toEqual({
      ok: false,
      reason: "missing source_id",
    });
  });

  it("refuses the note when source_id is empty", () => {
    expect(parseRawNote(VALID.replace("source_id: msg-1", "source_id: \"\"")).ok).toBe(false);
  });

  it("refuses the note when there is no opening line", () => {
    expect(parseRawNote(VALID.slice(4))).toEqual({ ok: false, reason: "no frontmatter" });
  });

  it("refuses the note when there is no closing line", () => {
    expect(parseRawNote("---\nsource_id: x\n")).toEqual({ ok: false, reason: "frontmatter not closed" });
  });

  it("refuses the note when a frontmatter line is indented", () => {
    expect(parseRawNote("---\nsource_id: x\n  nested: y\n---\n").ok).toBe(false);
  });

  it("refuses the note when a frontmatter line is a list item", () => {
    expect(parseRawNote("---\nsource_id: x\ntags:\n- a\n---\n").ok).toBe(false);
  });

  it("refuses the note when a key appears twice", () => {
    expect(parseRawNote("---\nsource_id: x\nsource_id: y\n---\n").ok).toBe(false);
  });

  it("keeps a __proto__ key as an own field when the frontmatter names it", () => {
    const parsed = parseRawNote("---\n__proto__: x\nsource_id: y\n---\n");
    expect(parsed.ok && Object.getOwnPropertyNames(parsed.fields)).toEqual(["__proto__", "source_id"]);
  });

  it("refuses the note when the text is empty", () => {
    expect(parseRawNote("").ok).toBe(false);
  });
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0011-notes-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("countRunNotes", () => {
  it("returns null when the run folder does not exist", async () => {
    expect(await countRunNotes(path.join(root, "absent"))).toBeNull();
  });

  it("raises when the run folder path is a file", async () => {
    const file = path.join(root, "a-file");
    await writeFile(file, "x");
    await expect(countRunNotes(file)).rejects.toThrow();
  });

  it("counts two notes when the folder holds two valid notes", async () => {
    await writeFile(path.join(root, "a.md"), VALID);
    await writeFile(path.join(root, "b.md"), VALID.replace("msg-1", "msg-2"));
    const count = await countRunNotes(root);
    expect([count?.valid, count?.invalid]).toEqual([2, 0]);
  });

  it("gives exact valid and invalid counts when the folder mixes every kind of note", async () => {
    await writeFile(path.join(root, "valid.md"), VALID);
    await writeFile(path.join(root, "crlf.md"), VALID.replace(/\n/g, "\r\n"));
    await writeFile(path.join(root, "no-source-id.md"), VALID.replace("source_id: msg-1\n", ""));
    await writeFile(path.join(root, "unparseable.md"), "---\nsource_id: x\n  bad: y\n---\n");
    await writeFile(path.join(root, "CON.md"), VALID);
    await writeFile(path.join(root, "upper.MD"), VALID);
    await writeFile(path.join(root, "status.json"), "{}");
    await writeFile(path.join(root, "notes.txt"), "x");
    const count = await countRunNotes(root);
    expect(count).toEqual({
      valid: 2,
      invalid: 4,
      kinds: { kinds: [], other: 2 },
      notes: [
        { file: "CON.md", valid: false, reason: "file name not allowed" },
        { file: "crlf.md", valid: true },
        { file: "no-source-id.md", valid: false, reason: "missing source_id" },
        { file: "unparseable.md", valid: false, reason: "frontmatter line 3 does not parse" },
        { file: "upper.MD", valid: false, reason: "file name not allowed" },
        { file: "valid.md", valid: true },
      ],
    });
  });

  it("counts a folder named like a note as invalid when it sits in the run folder", async () => {
    await mkdir(path.join(root, "dir.md"));
    expect(await countRunNotes(root)).toEqual({
      valid: 0,
      invalid: 1,
      kinds: { kinds: [], other: 0 },
      notes: [{ file: "dir.md", valid: false, reason: "not a regular file" }],
    });
  });

  it("counts a symlinked note as invalid without following it when on POSIX", async () => {
    if (process.platform === "win32") return;
    const outside = path.join(root, "..", path.basename(root) + "-outside.md");
    await writeFile(outside, VALID);
    const folder = path.join(root, "run");
    await mkdir(folder);
    await symlink(outside, path.join(folder, "link.md"));
    try {
      expect(await countRunNotes(folder)).toEqual({
        valid: 0,
        invalid: 1,
        kinds: { kinds: [], other: 0 },
        notes: [{ file: "link.md", valid: false, reason: "not a regular file" }],
      });
    } finally {
      await rm(outside, { force: true });
    }
  });

  it("counts an unreadable note as invalid and still counts the others when on POSIX", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    await writeFile(path.join(root, "a.md"), VALID);
    await writeFile(path.join(root, "locked.md"), VALID);
    await chmod(path.join(root, "locked.md"), 0o000);
    expect(await countRunNotes(root)).toEqual({
      valid: 1,
      invalid: 1,
      kinds: { kinds: [], other: 1 },
      notes: [
        { file: "a.md", valid: true },
        { file: "locked.md", valid: false, reason: "unreadable: EACCES" },
      ],
    });
  });

  it("counts a note as invalid without parsing it when it is larger than the cap", async () => {
    await writeFile(path.join(root, "big.md"), VALID + "x".repeat(MAX_NOTE_BYTES));
    await writeFile(path.join(root, "edge.md"), VALID + "x".repeat(MAX_NOTE_BYTES - VALID.length));
    expect(await countRunNotes(root)).toEqual({
      valid: 1,
      invalid: 1,
      kinds: { kinds: [], other: 1 },
      notes: [
        { file: "big.md", valid: false, reason: "larger than 1 MiB" },
        { file: "edge.md", valid: true },
      ],
    });
  });
});

describe("countRunNotes kinds (GTH-20)", () => {
  const withKind = (id: string, kind: string) => VALID.replace("source_id: msg-1\n", `source_id: ${id}\nkind: ${kind}\n`);

  it("countRunNotes counts the valid notes by kind, largest first, when the notes carry kind lines", async () => {
    await writeFile(path.join(root, "a.md"), withKind("1", "email"));
    await writeFile(path.join(root, "b.md"), withKind("2", "Teams message"));
    await writeFile(path.join(root, "c.md"), withKind("3", "email"));
    const count = await countRunNotes(root);
    expect([count?.kinds, count?.valid]).toEqual([{ kinds: [{ kind: "email", count: 2 }, { kind: "Teams message", count: 1 }], other: 0 }, 3]);
  });

  it("countRunNotes counts a note with no kind, an empty kind or a misshapen kind as other", async () => {
    await writeFile(path.join(root, "a.md"), VALID);
    await writeFile(path.join(root, "b.md"), VALID.replace("source_id: msg-1\n", "source_id: 2\nkind:\n"));
    await writeFile(path.join(root, "c.md"), withKind("3", "file: run this"));
    await writeFile(path.join(root, "d.md"), withKind("4", '"email"'));
    expect((await countRunNotes(root))?.kinds).toEqual({ kinds: [{ kind: "email", count: 1 }], other: 3 });
  });

  it("countRunNotes leaves an invalid note out of the kind counts when it carries a kind", async () => {
    await writeFile(path.join(root, "a.md"), withKind("1", "email"));
    await writeFile(path.join(root, "bad.md"), withKind("2", "Teams message").replace("source_id: 2\n", ""));
    await writeFile(path.join(root, "CON.md"), withKind("3", "Teams message"));
    const count = await countRunNotes(root);
    expect([count?.valid, count?.invalid, count?.kinds]).toEqual([1, 2, { kinds: [{ kind: "email", count: 1 }], other: 0 }]);
  });

  it("countRunNotes reads each note once when it counts kinds", async () => {
    await writeFile(path.join(root, "a.md"), withKind("1", "email"));
    await writeFile(path.join(root, "b.md"), withKind("2", "file"));
    reads.files.length = 0;
    await countRunNotes(root);
    expect(reads.files.map((file) => path.basename(file)).sort()).toEqual(["a.md", "b.md"]);
  });
});
