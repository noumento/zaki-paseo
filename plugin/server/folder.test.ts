// SET-3: the Zaki folder setting is checked before anything is written.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isInside, nodeStatId, resolveExisting, resolveZakiFolder } from "./folder";

let tmp: string;
let home: string;
let pluginRoot: string;

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-folder-")));
  home = path.join(tmp, "Home");
  pluginRoot = path.join(tmp, "plugin");
  fs.mkdirSync(home);
  fs.mkdirSync(pluginRoot);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function check(setting: string) {
  return resolveZakiFolder(setting, { home, pluginRoot });
}

function refusedMessage(setting: string): string {
  const result = check(setting);
  if (result.ok) throw new Error(`expected ${setting} to be refused, got ${result.folder}`);
  return result.message;
}

describe("resolveZakiFolder accepts", () => {
  it("resolveZakiFolder uses the Zaki folder in home when the setting is blank", () => {
    expect(check("")).toEqual({ ok: true, folder: path.join(home, "Zaki") });
  });

  it("resolveZakiFolder uses the Zaki folder in home when the setting is only spaces", () => {
    expect(check("   ")).toEqual({ ok: true, folder: path.join(home, "Zaki") });
  });

  it("resolveZakiFolder accepts a folder that does not exist yet when its parent exists", () => {
    expect(check(path.join(home, "Brain", "Zaki"))).toEqual({ ok: true, folder: path.join(home, "Brain", "Zaki") });
  });

  it("resolveZakiFolder accepts a sibling whose name starts with the plugin folder's name", () => {
    expect(check(path.join(tmp, "plugin-zaki"))).toEqual({ ok: true, folder: path.join(tmp, "plugin-zaki") });
  });

  it("resolveZakiFolder accepts a folder in home whose name starts with two dots", () => {
    expect(check(path.join(home, "..zaki"))).toEqual({ ok: true, folder: path.join(home, "..zaki") });
  });

  it("resolveZakiFolder resolves a symlinked folder to its target", () => {
    fs.mkdirSync(path.join(tmp, "real"));
    fs.symlinkSync(path.join(tmp, "real"), path.join(home, "link"), "junction");
    expect(check(path.join(home, "link", "Zaki"))).toEqual({ ok: true, folder: path.join(tmp, "real", "Zaki") });
  });
});

describe("resolveZakiFolder refuses", () => {
  it("resolveZakiFolder refuses a relative path and names the setting", () => {
    expect(refusedMessage("Zaki")).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses the file-system root", () => {
    expect(refusedMessage(path.parse(tmp).root)).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses the home folder itself", () => {
    expect(refusedMessage(home)).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses the home folder written with a trailing separator", () => {
    expect(refusedMessage(home + path.sep)).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses a dot-dot path that resolves to the home folder", () => {
    expect(refusedMessage(path.join(home, "sub") + path.sep + "..")).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses the plugin's install folder itself", () => {
    expect(refusedMessage(pluginRoot)).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses a folder inside the plugin's install folder", () => {
    expect(refusedMessage(path.join(pluginRoot, "server", "Zaki"))).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses a symlink that resolves to the home folder", () => {
    fs.symlinkSync(home, path.join(tmp, "to-home"), "junction");
    expect(refusedMessage(path.join(tmp, "to-home"))).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses a symlink that resolves into the plugin's install folder", () => {
    fs.symlinkSync(pluginRoot, path.join(home, "to-plugin"), "junction");
    expect(refusedMessage(path.join(home, "to-plugin", "Zaki"))).toMatch(/Zaki folder/);
  });

  it("resolveZakiFolder refuses the home folder when home itself is given through a symlink", () => {
    fs.symlinkSync(home, path.join(tmp, "home-link"), "junction");
    expect(resolveZakiFolder(home, { home: path.join(tmp, "home-link"), pluginRoot }).ok).toBe(false);
  });

  it("resolveZakiFolder refuses a folder inside the plugin folder when the plugin folder is given through a symlink", () => {
    fs.symlinkSync(pluginRoot, path.join(tmp, "plugin-link"), "junction");
    expect(resolveZakiFolder(path.join(pluginRoot, "Zaki"), { home, pluginRoot: path.join(tmp, "plugin-link") }).ok).toBe(false);
  });

  it.skipIf(process.platform === "win32")("resolveZakiFolder refuses a folder behind a symlink loop (POSIX only)", () => {
    fs.symlinkSync(path.join(tmp, "loop-b"), path.join(tmp, "loop-a"));
    fs.symlinkSync(path.join(tmp, "loop-a"), path.join(tmp, "loop-b"));
    expect(refusedMessage(path.join(tmp, "loop-a", "Zaki"))).toMatch(/cannot be read/);
  });

  // macOS firmlinks: /System/Volumes/Data/<path> is the same folder as <path> without being a symlink.
  it.skipIf(process.platform !== "darwin")("resolveZakiFolder refuses the home folder named through the data-volume firmlink (macOS only)", () => {
    expect(refusedMessage("/System/Volumes/Data" + home)).toMatch(/home folder/);
  });

  it.skipIf(process.platform !== "darwin")("resolveZakiFolder refuses a folder in the plugin folder named through the data-volume firmlink (macOS only)", () => {
    expect(refusedMessage("/System/Volumes/Data" + path.join(pluginRoot, "Zaki"))).toMatch(/plugin's own folder/);
  });

  it.skipIf(process.platform !== "darwin")("resolveZakiFolder refuses home spelled in another case when the disk ignores case (macOS only)", () => {
    expect(refusedMessage(path.join(tmp, "home"))).toMatch(/Zaki folder/);
  });
});

describe("resolveZakiFolder on Windows paths", () => {
  const win = {
    home: "C:\\Users\\Ali",
    pluginRoot: "C:\\Users\\Ali\\zaki-paseo\\plugin",
    pathApi: path.win32,
    realpath: (p: string) => p,
    statId: () => null,
  };

  it("resolveZakiFolder uses the Zaki folder in a Windows home when the setting is blank", () => {
    expect(resolveZakiFolder("", win)).toEqual({ ok: true, folder: "C:\\Users\\Ali\\Zaki" });
  });

  it("resolveZakiFolder refuses a Windows drive root", () => {
    expect(resolveZakiFolder("C:\\", win).ok).toBe(false);
  });

  it("resolveZakiFolder refuses a Windows drive-relative path", () => {
    expect(resolveZakiFolder("C:Zaki", win).ok).toBe(false);
  });

  it("resolveZakiFolder refuses a Windows path rooted with no drive letter", () => {
    expect(resolveZakiFolder("\\Zaki", win).ok).toBe(false);
  });

  it("resolveZakiFolder refuses the Windows home folder written in another case", () => {
    expect(resolveZakiFolder("c:\\users\\ALI", win).ok).toBe(false);
  });

  it("resolveZakiFolder refuses a folder inside the plugin folder written in another case", () => {
    expect(resolveZakiFolder("c:\\USERS\\ali\\Zaki-Paseo\\PLUGIN\\Zaki", win).ok).toBe(false);
  });

  it("resolveZakiFolder accepts a folder on another drive", () => {
    expect(resolveZakiFolder("D:\\Zaki", win)).toEqual({ ok: true, folder: "D:\\Zaki" });
  });
});

describe("isInside", () => {
  it("isInside counts a folder as inside itself", () => {
    expect(isInside("/a/b", "/a/b")).toBe(true);
  });

  it("isInside counts a nested folder as inside", () => {
    expect(isInside("/a/b", "/a/b/c")).toBe(true);
  });

  it("isInside counts a nested folder named with two leading dots as inside", () => {
    expect(isInside("/a/b", "/a/b/..c")).toBe(true);
  });

  it("isInside does not count a sibling sharing a name prefix", () => {
    expect(isInside("/a/b", "/a/b-c")).toBe(false);
  });

  it("isInside does not count a parent", () => {
    expect(isInside("/a/b", "/a")).toBe(false);
  });

  it("isInside does not count another Windows drive", () => {
    expect(isInside("C:\\a", "D:\\a", path.win32)).toBe(false);
  });
});

describe("resolveExisting", () => {
  it("resolveExisting resolves the existing part and keeps the missing tail", () => {
    fs.mkdirSync(path.join(tmp, "real"));
    fs.symlinkSync(path.join(tmp, "real"), path.join(tmp, "link"), "junction");
    expect(resolveExisting(path.join(tmp, "link", "a", "b"))).toBe(path.join(tmp, "real", "a", "b"));
  });
});

describe("resolveZakiFolder decides sameness by file identity", () => {
  const ids: Record<string, string> = { "/a/home": "1:1", "/b/alias": "1:1", "/a/plugin": "2:2", "/c/plugin-alias": "2:2", "/d": "3:3" };
  // POSIX path rules named explicitly, so these drive-less paths are full paths on Windows too.
  const env = { home: "/a/home", pluginRoot: "/a/plugin", pathApi: path.posix, realpath: (p: string) => p, statId: (p: string) => ids[p] ?? null };

  it("resolveZakiFolder refuses another name for the home folder", () => {
    const result = resolveZakiFolder("/b/alias", env);
    expect(result.ok === false && /home folder/.test(result.message)).toBe(true);
  });

  it("resolveZakiFolder refuses a folder under another name for the plugin folder", () => {
    const result = resolveZakiFolder("/c/plugin-alias/x/Zaki", env);
    expect(result.ok === false && /plugin's own folder/.test(result.message)).toBe(true);
  });

  it("resolveZakiFolder refuses another name for the plugin folder itself", () => {
    const result = resolveZakiFolder("/c/plugin-alias", env);
    expect(result.ok === false && /plugin's own folder/.test(result.message)).toBe(true);
  });

  it("resolveZakiFolder accepts a folder whose identity matches neither", () => {
    expect(resolveZakiFolder("/d/Zaki", env)).toEqual({ ok: true, folder: "/d/Zaki" });
  });

  it("resolveZakiFolder refuses when a folder's identity cannot be read", () => {
    const failing = { ...env, statId: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } };
    const result = resolveZakiFolder("/d/Zaki", failing);
    expect(result.ok === false && /cannot be read/.test(result.message)).toBe(true);
  });
});

describe("resolveZakiFolder decides sameness by file identity on Windows paths", () => {
  // Every second name differs from the first by more than letter case, so only identity can match them.
  const ids: Record<string, string> = { "C:\\a\\home": "1:1", "E:\\b\\alias": "1:1", "C:\\a\\plugin": "2:2", "F:\\c\\plugin-alias": "2:2", "D:\\d": "3:3" };
  const env = { home: "C:\\a\\home", pluginRoot: "C:\\a\\plugin", pathApi: path.win32, realpath: (p: string) => p, statId: (p: string) => ids[p] ?? null };

  it("resolveZakiFolder refuses another name for the home folder on Windows paths", () => {
    const result = resolveZakiFolder("E:\\b\\alias", env);
    expect(result.ok === false && /home folder/.test(result.message)).toBe(true);
  });

  it("resolveZakiFolder refuses a folder under another name for the plugin folder on Windows paths", () => {
    const result = resolveZakiFolder("F:\\c\\plugin-alias\\x\\Zaki", env);
    expect(result.ok === false && /plugin's own folder/.test(result.message)).toBe(true);
  });

  it("resolveZakiFolder refuses another name for the plugin folder itself on Windows paths", () => {
    const result = resolveZakiFolder("F:\\c\\plugin-alias", env);
    expect(result.ok === false && /plugin's own folder/.test(result.message)).toBe(true);
  });

  it("resolveZakiFolder accepts a folder whose identity matches neither on Windows paths", () => {
    expect(resolveZakiFolder("D:\\d\\Zaki", env)).toEqual({ ok: true, folder: "D:\\d\\Zaki" });
  });

  it("resolveZakiFolder refuses when a folder's identity cannot be read on Windows paths", () => {
    const failing = { ...env, statId: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } };
    const result = resolveZakiFolder("D:\\d\\Zaki", failing);
    expect(result.ok === false && /cannot be read/.test(result.message)).toBe(true);
  });
});

describe("nodeStatId", () => {
  it("nodeStatId gives two names of one folder the same identity", () => {
    fs.symlinkSync(home, path.join(tmp, "home-link"), "junction");
    expect(nodeStatId(path.join(tmp, "home-link"))).toBe(nodeStatId(home));
  });

  it("nodeStatId gives two different folders different identities", () => {
    expect(nodeStatId(home) === nodeStatId(pluginRoot)).toBe(false);
  });

  it("nodeStatId returns null for a path where nothing exists", () => {
    expect(nodeStatId(path.join(tmp, "missing"))).toBe(null);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("nodeStatId raises when a path cannot be read (POSIX only, not as root)", () => {
    const locked = path.join(tmp, "locked");
    fs.mkdirSync(path.join(locked, "inner"), { recursive: true });
    fs.chmodSync(locked, 0o000);
    try {
      expect(() => nodeStatId(path.join(locked, "inner"))).toThrow();
    } finally {
      fs.chmodSync(locked, 0o700);
    }
  });
});
