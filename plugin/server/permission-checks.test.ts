// BT-2/T-0056: the checks the gather and compile judges share (CMP-3, GTH-5). They were moved out of
// gather/permission.ts unchanged; gather/permission.test.ts still drives them through the gather
// judge, and these arms pin each check on its own, on both path styles.
import { link, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allowResponse, isFullFilePath, isFullPath, isLoneFileOrMissing, isNamedInside, nodeWriteCheckFs, type WriteCheckFs } from "./permission-checks";

describe("isFullPath accepts only a full path with no . or .. part", () => {
  const accepted: readonly [string, string, typeof path.posix][] = [
    ["a POSIX file", "/Zaki/wiki/person/ada.md", path.posix],
    ["a POSIX folder ending in a separator", "/Zaki/wiki/", path.posix],
    ["a Windows file on a drive", "C:\\Zaki\\wiki\\ada.md", path.win32],
    ["a Windows file written with forward slashes", "C:/Zaki/wiki/ada.md", path.win32],
    ["a Windows network share", "\\\\server\\share\\Zaki\\index.md", path.win32],
    ["a POSIX name that starts with two dots", "/Zaki/..ada.md", path.posix],
  ];
  for (const [why, filePath, pathApi] of accepted) {
    it(`isFullPath accepts ${why}`, () => {
      expect(isFullPath(filePath, pathApi)).toBe(true);
    });
  }

  const refused: readonly [string, string, typeof path.posix][] = [
    ["a relative POSIX path", "Zaki/index.md", path.posix],
    ["an empty path", "", path.posix],
    ["a POSIX path with a .. part", "/Zaki/wiki/../index.md", path.posix],
    ["a POSIX path with a . part", "/Zaki/./index.md", path.posix],
    ["a POSIX path ending in a .. part", "/Zaki/wiki/..", path.posix],
    ["a POSIX path whose .. part follows a backslash", "/Zaki/wiki\\..\\index.md", path.posix],
    ["a Windows path with a .. part", "C:\\Zaki\\wiki\\..\\index.md", path.win32],
    ["a Windows path with a forward-slash .. part", "C:/Zaki/wiki/../index.md", path.win32],
    ["a Windows path rooted with no drive", "\\Zaki\\index.md", path.win32],
    ["a Windows path rooted with a forward slash and no drive", "/Zaki/index.md", path.win32],
    ["a Windows path relative to a drive", "C:Zaki\\index.md", path.win32],
  ];
  for (const [why, filePath, pathApi] of refused) {
    it(`isFullPath refuses ${why}`, () => {
      expect(isFullPath(filePath, pathApi)).toBe(false);
    });
  }
});

describe("isNamedInside allows a lookup only of a path whose text is inside a folder (T-0056)", () => {
  const W = path.win32;
  const P = path.posix;
  const inside: readonly [string, string, readonly string[], typeof path.posix][] = [
    ["a POSIX file in the folder", "/Zaki/wiki/a.md", ["/Zaki"], P],
    ["the folder itself", "/Zaki", ["/Zaki"], P],
    ["a POSIX file in the second folder given", "/private/Zaki/a.md", ["/Zaki", "/private/Zaki"], P],
    ["a Windows file in the folder", "C:\\Zaki\\wiki\\a.md", ["C:\\Zaki"], W],
    ["a Windows file in another letter case", "c:\\zaki\\WIKI\\a.md", ["C:\\Zaki"], W],
    ["a Windows file written with forward slashes", "C:/Zaki/wiki/a.md", ["C:\\Zaki"], W],
  ];
  for (const [why, target, folders, pathApi] of inside) {
    it(`isNamedInside allows ${why}`, () => {
      expect(isNamedInside(target, folders, pathApi)).toBe(true);
    });
  }

  const refused: readonly [string, string, readonly string[], typeof path.posix][] = [
    ["a POSIX file outside the folder", "/elsewhere/a.md", ["/Zaki"], P],
    ["a POSIX sibling sharing a name prefix", "/Zaki2/a.md", ["/Zaki"], P],
    ["a POSIX file in another letter case", "/zaki/a.md", ["/Zaki"], P],
    ["a POSIX path inside the folder that starts with two slashes", "//Zaki/a.md", ["/Zaki"], P],
    ["a Windows file on another drive", "D:\\Zaki\\a.md", ["C:\\Zaki"], W],
    ["a Windows network-share path", "\\\\evil.invalid\\share\\a.md", ["C:\\Zaki"], W],
    ["a Windows network-share path inside a folder that is itself on that share", "\\\\server\\share\\Zaki\\a.md", ["\\\\server\\share\\Zaki"], W],
    ["a Windows device path naming the folder", "\\\\?\\C:\\Zaki\\a.md", ["C:\\Zaki"], W],
    ["a Windows local-device path", "\\\\.\\C:\\Zaki\\a.md", ["C:\\Zaki"], W],
    ["a Windows path starting with a forward slash then a backslash", "/\\server\\share\\Zaki\\a.md", ["/\\server\\share\\Zaki"], W],
    ["a Windows path starting with a backslash then a forward slash", "\\/server/share/Zaki/a.md", ["\\/server/share/Zaki"], W],
    ["a Windows path starting with two forward slashes", "//server/share/Zaki/a.md", ["//server/share/Zaki"], W],
    ["any path when no folder is given", "/Zaki/a.md", [], P],
  ];
  for (const [why, target, folders, pathApi] of refused) {
    it(`isNamedInside refuses ${why}`, () => {
      expect(isNamedInside(target, folders, pathApi)).toBe(false);
    });
  }
});

describe("isFullFilePath also refuses a path that names a folder", () => {
  it("isFullFilePath accepts a full POSIX file path", () => {
    expect(isFullFilePath("/Zaki/index.md", path.posix)).toBe(true);
  });

  it("isFullFilePath refuses a POSIX path ending in a separator", () => {
    expect(isFullFilePath("/Zaki/index.md/", path.posix)).toBe(false);
  });

  it("isFullFilePath refuses a Windows path ending in a backslash", () => {
    expect(isFullFilePath("C:\\Zaki\\index.md\\", path.win32)).toBe(false);
  });

  it("isFullFilePath refuses a path isFullPath refuses", () => {
    expect(isFullFilePath("/Zaki/../index.md", path.posix)).toBe(false);
  });
});

describe("isLoneFileOrMissing (CMP-3, GTH-5)", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0056-checks-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  /** Links need privileges on Windows; these arms run on macOS and Linux only. */
  const posixIt = it.skipIf(process.platform === "win32");

  it("isLoneFileOrMissing accepts a file that does not exist yet", async () => {
    expect(await isLoneFileOrMissing(path.join(root, "new.md"), nodeWriteCheckFs)).toBe(true);
  });

  it("isLoneFileOrMissing accepts a plain file with one name", async () => {
    await writeFile(path.join(root, "a.md"), "x");
    expect(await isLoneFileOrMissing(path.join(root, "a.md"), nodeWriteCheckFs)).toBe(true);
  });

  it("isLoneFileOrMissing refuses a folder", async () => {
    await mkdir(path.join(root, "a.md"));
    expect(await isLoneFileOrMissing(path.join(root, "a.md"), nodeWriteCheckFs)).toBe(false);
  });

  it("isLoneFileOrMissing refuses a folder even when the file system reports one link to it", async () => {
    // Some file systems (btrfs) report a link count of 1 for a folder; macOS and ext4 report 2 or more.
    const oneLinkFolder: WriteCheckFs = {
      realpath: (file) => realpath(file),
      lstat: async () => ({ isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false, nlink: 1 }),
    };
    expect(await isLoneFileOrMissing(path.join(root, "a.md"), oneLinkFolder)).toBe(false);
  });

  posixIt("isLoneFileOrMissing refuses a file with a second hard link on POSIX", async () => {
    await writeFile(path.join(root, "outside.md"), "x");
    await link(path.join(root, "outside.md"), path.join(root, "a.md"));
    expect(await isLoneFileOrMissing(path.join(root, "a.md"), nodeWriteCheckFs)).toBe(false);
  });

  posixIt("isLoneFileOrMissing refuses a link to a plain file on POSIX", async () => {
    await writeFile(path.join(root, "outside.md"), "x");
    await symlink(path.join(root, "outside.md"), path.join(root, "a.md"));
    expect(await isLoneFileOrMissing(path.join(root, "a.md"), nodeWriteCheckFs)).toBe(false);
  });

  posixIt("isLoneFileOrMissing refuses a dangling link on POSIX", async () => {
    await symlink(path.join(root, "not-yet.md"), path.join(root, "a.md"));
    expect(await isLoneFileOrMissing(path.join(root, "a.md"), nodeWriteCheckFs)).toBe(false);
  });

  it("isLoneFileOrMissing throws a file-system error other than missing", async () => {
    const failing: WriteCheckFs = {
      realpath: (file) => realpath(file),
      lstat: async () => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      },
    };
    await expect(isLoneFileOrMissing(path.join(root, "a.md"), failing)).rejects.toMatchObject({ code: "EACCES" });
  });

  it("isLoneFileOrMissing reads the target with lstat, never with a call that follows links", async () => {
    const calls: string[] = [];
    const recording: WriteCheckFs = {
      realpath: async (file) => {
        calls.push("realpath " + file);
        return realpath(file);
      },
      lstat: async (file) => {
        calls.push("lstat " + file);
        return lstat(file);
      },
    };
    await writeFile(path.join(root, "a.md"), "x");
    await isLoneFileOrMissing(path.join(root, "a.md"), recording);
    expect(calls).toEqual(["lstat " + path.join(root, "a.md")]);
  });
});

describe("allowResponse", () => {
  it("allowResponse is a one-time allow that carries no permission update or changed input", () => {
    expect(allowResponse()).toStrictEqual({ behavior: "allow" });
  });
});
