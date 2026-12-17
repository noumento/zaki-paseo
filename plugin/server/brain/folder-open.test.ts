// UI-24 (BT-5c/T-0151): "Open folder" and "Show in folder" open only the Zaki folder, or the real type folder
// holding a page that passed the page check, with the system's own opener and the folder as one argument.
// Every refusal starts nothing. The process call is a recording fake that applies the host's own argument
// checks; nothing here opens Finder or Explorer.
import { promises as fsp, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
// Paseo's own launch decision, read from its installed module (the package does not export it by name).
import { resolveSpawnInvocation } from "../../node_modules/@getpaseo/plugin/dist/server/process.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZAKI_SETTINGS_ID, zakiSettings } from "../../shared/settings";
import { createFakeServer } from "../testing/fake-paseo";
import { brainPage } from "./fixtures";
import { createOpenBrainFolderHandler, type Launch, type OpenBrainFolderDeps, openerFor, paseoLaunch } from "./folder-open";

// Paseo's process call, for paseoLaunch only: a stand-in that starts nothing and emits what the test asks for.
const child = vi.hoisted(() => ({ next: "spawn" as "spawn" | "error" | "throw", calls: [] as unknown[][], unrefs: 0 }));
vi.mock("@getpaseo/plugin/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@getpaseo/plugin/server")>();
  const { EventEmitter } = await import("node:events");
  return {
    ...actual,
    spawnProcess: (...args: unknown[]) => {
      child.calls.push(args);
      if (child.next === "throw") throw new TypeError("ERR_INVALID_ARG_VALUE");
      const emitter = Object.assign(new EventEmitter(), { unref: () => void child.unrefs++ });
      const event = child.next;
      queueMicrotask(() => (event === "error" ? emitter.emit("error", new Error("ENOENT")) : emitter.emit("spawn")));
      return emitter;
    },
  };
});

const POSIX_ONLY = process.platform === "win32";
const WINDOWS_ENV = { SystemRoot: "C:\\Windows" };
const EXPLORER = "C:\\Windows\\explorer.exe";

let tmp: string;
let outside: string;

beforeEach(async () => {
  tmp = realpathSync.native(await fsp.mkdtemp(path.join(os.tmpdir(), "zaki-t0151-open-")));
  outside = tmp + "-outside";
  await fsp.mkdir(path.join(tmp, "wiki", "person", "dir.md"), { recursive: true });
  await fsp.mkdir(path.join(tmp, "wiki", "company"), { recursive: true });
  await fsp.mkdir(outside, { recursive: true });
  await fsp.writeFile(path.join(tmp, "wiki", "person", "jane-doe.md"), brainPage("person", "Jane Doe", "Jane runs finance (observed)"));
  await fsp.writeFile(path.join(outside, "secret.md"), brainPage("person", "Secret", "outside (observed)"));
});

afterEach(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
  await fsp.rm(outside, { recursive: true, force: true });
});

/** A recording stand-in for Paseo's process call that refuses what Node's own spawn refuses. */
function recordingLaunch(answer: "started" | "failed" = "started") {
  const calls: { command: string; args: string[] }[] = [];
  const launch: Launch = async (command, args) => {
    if (typeof command !== "string" || command === "" || command.includes("\0")) throw new TypeError("ERR_INVALID_ARG_VALUE: command");
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) throw new TypeError("ERR_INVALID_ARG_VALUE: args");
    calls.push({ command, args: [...args] });
    return answer;
  };
  return { calls, launch };
}

function handlerFor(options: { folder?: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; answer?: "started" | "failed"; fs?: OpenBrainFolderDeps["fs"]; invalid?: boolean } = {}) {
  const server = createFakeServer();
  const settings = server.registerSettings(zakiSettings);
  server.setSettingsValues(ZAKI_SETTINGS_ID, {});
  if (options.invalid) server.setSettingsInvalid(ZAKI_SETTINGS_ID, "sentinel-broken");
  const recorder = recordingLaunch(options.answer);
  const handler = createOpenBrainFolderHandler({
    settings,
    resolveFolder: () => ({ ok: true, folder: options.folder ?? tmp }),
    platform: options.platform ?? "darwin",
    env: options.env ?? {},
    launch: recorder.launch,
    fs: options.fs,
  });
  return { handler, calls: recorder.calls };
}

describe("openerFor", () => {
  it("openerFor names the full path of open on macOS", () => {
    expect(openerFor("darwin", {})).toEqual({ ok: true, command: "/usr/bin/open" });
  });

  it("openerFor names explorer.exe in the system folder on Windows", () => {
    expect(openerFor("win32", WINDOWS_ENV)).toEqual({ ok: true, command: EXPLORER });
  });

  it.each([
    ["linux", {}],
    ["win32", {}],
    ["win32", { SystemRoot: "Windows" }],
    ["win32", { SystemRoot: "\\\\server\\share" }],
    ["win32", { SystemRoot: "C:\\Windows\\..\\Temp" }],
  ] as const)("openerFor refuses when the system is %s with environment %o", (platform, env) => {
    expect(openerFor(platform, env)).toEqual({ ok: false });
  });
});

describe("brain.folder.open opens a folder", () => {
  // macOS reveals with -R (Finder shows the item's folder with the item selected), so nothing is opened or launched.
  it("the open-folder handler reveals the real Zaki folder's wiki folder with open -R on macOS, showing the Zaki folder", async () => {
    const { handler, calls } = handlerFor();
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: true }, [{ command: "/usr/bin/open", args: ["-R", path.join(tmp, "wiki")] }]]);
  });

  it("the open-folder handler reveals the real page file with open -R on macOS, showing the folder holding it", async () => {
    const { handler, calls } = handlerFor();
    expect([await handler({ target: "page", type: "person", name: "jane-doe.md" }), calls]).toEqual([
      { ok: true },
      [{ command: "/usr/bin/open", args: ["-R", path.join(tmp, "wiki", "person", "jane-doe.md")] }],
    ]);
  });

  it("the open-folder handler opens the Zaki folder with explorer.exe on Windows, started directly with no shell", async () => {
    const { handler, calls } = handlerFor({ platform: "win32", env: WINDOWS_ENV });
    const result = await handler({ target: "brain" });
    const invocation = resolveSpawnInvocation(calls[0].command, calls[0].args, false, "win32", WINDOWS_ENV);
    expect([result, calls, invocation]).toEqual([{ ok: true }, [{ command: EXPLORER, args: [tmp] }], { command: EXPLORER, args: [tmp], shell: false }]);
  });

  it("the open-folder handler opens the page's type folder with explorer.exe on Windows", async () => {
    const { handler, calls } = handlerFor({ platform: "win32", env: WINDOWS_ENV });
    expect([await handler({ target: "page", type: "person", name: "jane-doe.md" }), calls]).toEqual([
      { ok: true },
      [{ command: EXPLORER, args: [path.join(tmp, "wiki", "person")] }],
    ]);
  });

  it("the open-folder handler passes a Zaki folder whose name holds a comma and a space as one argument (Explorer may still split it at the comma)", async () => {
    const odd = path.join(tmp, "a, b");
    await fsp.mkdir(odd);
    const { handler, calls } = handlerFor({ folder: odd, platform: "win32", env: WINDOWS_ENV });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: true }, [{ command: EXPLORER, args: [odd] }]]);
  });

  it("the open-folder handler opens a Zaki folder whose name holds a dot on Windows, where no folder is launched as an app", async () => {
    const dotted = path.join(tmp, "Brain.app");
    await fsp.mkdir(dotted);
    const { handler, calls } = handlerFor({ folder: dotted, platform: "win32", env: WINDOWS_ENV });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: true }, [{ command: EXPLORER, args: [dotted] }]]);
  });
});

describe("brain.folder.open refuses and starts nothing", () => {
  it.each([
    [{ target: "page", type: "person", name: "../jane-doe.md" }],
    [{ target: "page", type: "person", name: "/etc/passwd" }],
    [{ target: "page", type: "person", name: "$(touch x).md" }],
    [{ target: "page", type: "person", name: "a;b.md" }],
    [{ target: "page", type: "person", name: "claude.md" }],
    [{ target: "page", type: "..", name: "jane-doe.md" }],
    [{ target: "page", type: "person" }],
    [{ target: "page", type: "person", name: "jane-doe.md", path: "/etc" }],
    [{ target: "brain", path: "/etc" }],
    [{ target: "folder" }],
    [{}],
  ])("the open-folder handler rejects an input failing its schema, %o", async (input) => {
    const { handler, calls } = handlerFor();
    await expect(handler(input)).rejects.toMatchObject({ name: "ZodError" });
    expect(calls).toEqual([]);
  });

  it("the open-folder handler refuses a type that is not in the type list as unknown-type", async () => {
    const { handler, calls } = handlerFor();
    expect([await handler({ target: "page", type: "widget", name: "jane-doe.md" }), calls]).toEqual([{ ok: false, reason: "unknown-type" }, []]);
  });

  it("the open-folder handler refuses a page that does not exist as not-found", async () => {
    const { handler, calls } = handlerFor();
    expect([await handler({ target: "page", type: "company", name: "jane-doe.md" }), calls]).toEqual([{ ok: false, reason: "not-found" }, []]);
  });

  it("the open-folder handler refuses a page name that is a folder as not-a-file", async () => {
    const { handler, calls } = handlerFor();
    expect([await handler({ target: "page", type: "person", name: "dir.md" }), calls]).toEqual([{ ok: false, reason: "not-a-file" }, []]);
  });

  it.skipIf(POSIX_ONLY)("the open-folder handler refuses a type folder that is a symlink to a folder outside as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(outside, path.join(tmp, "wiki", "project"));
    const { handler, calls } = handlerFor();
    expect([await handler({ target: "page", type: "project", name: "secret.md" }), calls]).toEqual([{ ok: false, reason: "outside-type-folder" }, []]);
  });

  it.skipIf(POSIX_ONLY)("the open-folder handler refuses a page that is a symlink to a file outside as outside-type-folder (POSIX only)", async () => {
    await fsp.symlink(path.join(outside, "secret.md"), path.join(tmp, "wiki", "person", "secret.md"));
    const { handler, calls } = handlerFor();
    expect([await handler({ target: "page", type: "person", name: "secret.md" }), calls]).toEqual([{ ok: false, reason: "outside-type-folder" }, []]);
  });

  it("the open-folder handler refuses as settings-invalid when the settings are invalid", async () => {
    const { handler, calls } = handlerFor({ invalid: true });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: false, reason: "settings-invalid" }, []]);
  });

  it("the open-folder handler refuses a Zaki folder named from a network share before any lookup", async () => {
    const { handler, calls } = handlerFor({ folder: "//server/share/Zaki" });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: false, reason: "outside-type-folder" }, []]);
  });

  it("the open-folder handler refuses a Zaki folder that does not exist as not-found", async () => {
    const { handler, calls } = handlerFor({ folder: path.join(tmp, "gone") });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: false, reason: "not-found" }, []]);
  });

  it("the open-folder handler refuses a Zaki folder that is a file as not-found", async () => {
    // No dot in its name, so the macOS dot rule cannot be what refuses it.
    const file = path.join(tmp, "zaki-file");
    await fsp.writeFile(file, "a file where the Zaki folder should be\n");
    const { handler, calls } = handlerFor({ folder: file });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: false, reason: "not-found" }, []]);
  });

  it.each([
    ["linux", {}],
    ["win32", {}],
  ] as const)("the open-folder handler refuses on system %s with environment %o as unsupported-system", async (platform, env) => {
    const { handler, calls } = handlerFor({ platform, env });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: false, reason: "unsupported-system" }, []]);
  });

  it("the open-folder handler refuses on macOS a Zaki folder whose name holds a dot, which open could launch as an app", async () => {
    const dotted = path.join(tmp, "Brain.app");
    await fsp.mkdir(path.join(dotted, "wiki"), { recursive: true });
    const { handler, calls } = handlerFor({ folder: dotted });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: false, reason: "unsupported-folder" }, []]);
  });

  it("the open-folder handler refuses on macOS a Zaki folder setup has not reached, with no wiki folder, as not-found", async () => {
    const bare = path.join(tmp, "bare");
    await fsp.mkdir(bare);
    const { handler, calls } = handlerFor({ folder: bare });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: false, reason: "not-found" }, []]);
  });

  it.skipIf(POSIX_ONLY)("the open-folder handler refuses on macOS a wiki folder that is a symlink as outside-type-folder (POSIX only)", async () => {
    const linked = path.join(tmp, "linked");
    await fsp.mkdir(linked);
    await fsp.symlink(outside, path.join(linked, "wiki"));
    const { handler, calls } = handlerFor({ folder: linked });
    expect([await handler({ target: "brain" }), calls]).toEqual([{ ok: false, reason: "outside-type-folder" }, []]);
  });

  it.each([
    ["darwin", { target: "brain" }, {}, () => path.join(tmp, "wiki"), "file"],
    ["darwin", { target: "page", type: "person", name: "jane-doe.md" }, {}, () => path.join(tmp, "wiki", "person", "jane-doe.md"), "folder"],
    ["win32", { target: "brain" }, WINDOWS_ENV, () => tmp, "file"],
    ["win32", { target: "page", type: "person", name: "jane-doe.md" }, WINDOWS_ENV, () => path.join(tmp, "wiki", "person"), "file"],
  ] as const)(
    "the open-folder handler on %s refuses as not-found, starting nothing, when the item to show changes kind between its check and the launch, %o",
    async (platform, input, env, item, becomes) => {
      const watched = item();
      let count = 0;
      const lstat: NonNullable<OpenBrainFolderDeps["fs"]>["lstat"] = async (p) => {
        const real = await fsp.lstat(p, { bigint: true });
        if (p !== watched) return real;
        count += 1;
        return count > 1 ? { isFile: () => becomes === "file", isDirectory: () => becomes === "folder", dev: real.dev, ino: real.ino } : real;
      };
      const { handler, calls } = handlerFor({ platform, env, fs: { lstat } });
      expect([await handler(input), calls, count]).toEqual([{ ok: false, reason: "not-found" }, [], 2]);
    },
  );

  it("the open-folder handler answers not-opened when the opener does not start, without throwing", async () => {
    const { handler, calls } = handlerFor({ answer: "failed" });
    expect([await handler({ target: "brain" }), calls.length]).toEqual([{ ok: false, reason: "not-opened" }, 1]);
  });
});

describe("paseoLaunch", () => {
  beforeEach(() => {
    child.calls.length = 0;
    child.unrefs = 0;
  });

  it("paseoLaunch answers started once the opener has started, with the shell off and the child let go", async () => {
    child.next = "spawn";
    const answer = await paseoLaunch("/usr/bin/open", ["/z"]);
    expect([answer, child.calls, child.unrefs]).toEqual(["started", [["/usr/bin/open", ["/z"], { shell: false, stdio: "ignore", windowsHide: true }]], 1]);
  });

  it("paseoLaunch answers failed when the opener cannot start", async () => {
    child.next = "error";
    expect([await paseoLaunch("/usr/bin/open", ["/z"]), child.unrefs]).toEqual(["failed", 0]);
  });

  it("paseoLaunch answers failed, without throwing, when Paseo's process call refuses its arguments", async () => {
    child.next = "throw";
    expect(await paseoLaunch("/usr/bin/open", ["/z"])).toBe("failed");
  });
});
