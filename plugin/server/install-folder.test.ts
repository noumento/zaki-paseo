// SET-3 (BT-1/T-0037): the plugin's own install folder comes from this plugin's entry in Paseo's
// config file, and anything unexpected on the way refuses. Every test builds its own Paseo home
// in a temporary folder; nothing here reads the real ~/.paseo.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLUGIN_ID, readInstallFolder, type InstallFolder } from "./install-folder";

const SECRET = "sk-SENTINEL-T0037";

let tmp: string;
let home: string;
let paseoHome: string;
let plugin: string;

function writeManifest(folder: string, body: string): void {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "paseo-plugin.json"), body);
}

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-install-")));
  home = path.join(tmp, "home");
  paseoHome = path.join(tmp, "paseo");
  plugin = path.join(tmp, "plugin");
  fs.mkdirSync(home);
  writeManifest(plugin, JSON.stringify({ id: "zaki-paseo", name: "Zaki Paseo" }));
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A config shaped like the one Paseo 0.18.2 writes, with `entry` under zaki-paseo. */
function configWith(entry: unknown): Record<string, unknown> {
  return {
    version: 1,
    daemon: { env: { OPENAI_API_KEY: SECRET } },
    app: {},
    pluginsEnabled: true,
    plugins: { "other-plugin": { source: "directory", path: tmp, enabled: true }, "zaki-paseo": entry },
  };
}

function validEntry(): Record<string, unknown> {
  return { source: "directory", path: plugin, enabled: true };
}

function writeConfig(value: unknown, dir: string = paseoHome): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value, null, 2));
  return file;
}

function read(env: Record<string, string | undefined> = { PASEO_HOME: paseoHome }): InstallFolder {
  return readInstallFolder({ env, home });
}

/** The refusal's code, whether its reason names the config file, and whether it leaks the secret. */
function refusal(result: InstallFolder, configFile: string) {
  return result.ok
    ? { ok: true }
    : { code: result.code, namesFile: result.reason.includes(configFile), leaks: result.reason.includes("SENTINEL") };
}

describe("readInstallFolder finds the folder", () => {
  it("readInstallFolder returns the folder named by the zaki-paseo entry when the config and the folder's manifest are valid", () => {
    writeConfig(configWith(validEntry()));
    expect(read()).toEqual({ ok: true, root: plugin });
  });

  it("readInstallFolder reads <home>/.paseo/config.json when PASEO_HOME is not set", () => {
    writeConfig(configWith(validEntry()), path.join(home, ".paseo"));
    expect(read({})).toEqual({ ok: true, root: plugin });
  });

  it("readInstallFolder expands a PASEO_HOME of ~/<folder> against the home folder", () => {
    writeConfig(configWith(validEntry()), path.join(home, "p"));
    expect(read({ PASEO_HOME: "~/p" })).toEqual({ ok: true, root: plugin });
  });

  it("readInstallFolder expands a PASEO_HOME of ~ to the home folder", () => {
    writeConfig(configWith(validEntry()), home);
    expect(read({ PASEO_HOME: "~" })).toEqual({ ok: true, root: plugin });
  });

  it("readInstallFolder accepts a config file that starts with a byte-order mark", () => {
    writeConfig("\uFEFF" + JSON.stringify(configWith(validEntry())));
    expect(read()).toEqual({ ok: true, root: plugin });
  });

  it("readInstallFolder accepts an entry with no enabled key, which Paseo treats as enabled", () => {
    writeConfig(configWith({ source: "directory", path: plugin }));
    expect(read()).toEqual({ ok: true, root: plugin });
  });

  it("readInstallFolder reads the config afresh on every call", () => {
    const second = path.join(tmp, "plugin-2");
    writeManifest(second, JSON.stringify({ id: "zaki-paseo" }));
    writeConfig(configWith(validEntry()));
    const first = read();
    writeConfig(configWith({ source: "directory", path: second, enabled: true }));
    expect([first, read()]).toEqual([
      { ok: true, root: plugin },
      { ok: true, root: second },
    ]);
  });

  it("PLUGIN_ID is the id in this repository's paseo-plugin.json", () => {
    const manifest = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "paseo-plugin.json");
    expect(PLUGIN_ID).toBe(JSON.parse(fs.readFileSync(manifest, "utf8")).id);
  });
});

describe("readInstallFolder refuses Paseo's home folder", () => {
  it.each([[""], ["relative/paseo"], ["./paseo"], ["~x"]])("readInstallFolder refuses a PASEO_HOME of %j without reading any file", (value) => {
    const reads: string[] = [];
    const result = readInstallFolder({
      env: { PASEO_HOME: value },
      home,
      readFile: (p) => {
        reads.push(p);
        throw new Error("must not read");
      },
    });
    expect({ code: result.ok ? "ok" : result.code, names: !result.ok && result.reason.includes("PASEO_HOME"), reads }).toEqual({
      code: "paseo-home",
      names: true,
      reads: [],
    });
  });
});

describe("readInstallFolder refuses the config file", () => {
  it("readInstallFolder refuses and names the file when Paseo's config file is missing", () => {
    const file = path.join(paseoHome, "config.json");
    const result = read();
    expect([refusal(result, file), !result.ok && result.reason.includes("ENOENT")]).toEqual([
      { code: "config-unreadable", namesFile: true, leaks: false },
      true,
    ]);
  });

  it("readInstallFolder refuses a config file that is not JSON and never quotes it", () => {
    const file = writeConfig(`{"daemon": {"env": {"OPENAI_API_KEY": "${SECRET}"}}, oops`);
    expect([fs.readFileSync(file, "utf8").includes(SECRET), refusal(read(), file)]).toEqual([
      true,
      { code: "config-not-json", namesFile: true, leaks: false },
    ]);
  });

  it.each([
    ["the top level is null", null],
    ["the top level is an array", [configWith(validEntry())]],
    ["there is no plugins key", { version: 1, daemon: { env: { OPENAI_API_KEY: SECRET } } }],
    ["plugins is an array", { version: 1, plugins: [validEntry()] }],
    ["plugins is a string", { version: 1, plugins: "zaki-paseo" }],
    ["plugins is empty", { version: 1, plugins: {} }],
    ["the entry sits under another id", "UNDER-OTHER-ID"],
  ])("readInstallFolder refuses when %s", (_label, config) => {
    const value = config === "UNDER-OTHER-ID" ? { version: 1, daemon: { env: { OPENAI_API_KEY: SECRET } }, plugins: { "zaki-paseo-2": validEntry() } } : config;
    const file = writeConfig(value);
    expect(refusal(read(), file)).toEqual({ code: "no-entry", namesFile: true, leaks: false });
  });

  it("readInstallFolder does not take the entry from the object prototype", () => {
    const file = writeConfig(`{"plugins": {"__proto__": {"zaki-paseo": ${JSON.stringify(validEntry())}}}}`);
    expect(refusal(read(), file)).toEqual({ code: "no-entry", namesFile: true, leaks: false });
  });
});

describe("readInstallFolder refuses an unexpected entry", () => {
  // Thunks, so each row is built after beforeEach and differs from a valid entry in one thing only.
  it.each([
    ["source is npm", () => ({ ...validEntry(), source: "npm" })],
    ["source is missing", () => ({ path: plugin, enabled: true })],
    ["it has an extra key", () => ({ ...validEntry(), build: [] })],
    ["path is missing", () => ({ source: "directory", enabled: true })],
    ["path is empty", () => ({ ...validEntry(), path: "" })],
    ["path is a number", () => ({ ...validEntry(), path: 42 })],
    ["enabled is a string", () => ({ ...validEntry(), enabled: "true" })],
    ["enabled is null", () => ({ ...validEntry(), enabled: null })],
    ["enabled is false", () => ({ ...validEntry(), enabled: false })],
    ["the entry is null", () => null],
    ["the entry is an array", () => [validEntry()]],
    ["the entry is a string", () => "directory"],
  ])("readInstallFolder refuses an entry where %s", (_label, entry) => {
    const file = writeConfig(configWith(entry()));
    expect(refusal(read(), file)).toEqual({ code: "entry-shape", namesFile: true, leaks: false });
  });

  it.each([
    ["a relative path", () => "plugin"],
    ["a path with a .. step", () => `${tmp}${path.sep}x${path.sep}..${path.sep}plugin`],
    ["a path with a trailing separator", () => `${plugin}${path.sep}`],
  ])("readInstallFolder refuses an entry whose path is %s", (_label, entryPath) => {
    const file = writeConfig(configWith({ ...validEntry(), path: entryPath() }));
    expect(refusal(read(), file)).toEqual({ code: "entry-path", namesFile: true, leaks: false });
  });
});

describe("readInstallFolder refuses a folder that is not this plugin", () => {
  it.each([
    ["has no paseo-plugin.json", () => fs.rmSync(path.join(plugin, "paseo-plugin.json"))],
    ["has another plugin's id", () => writeManifest(plugin, JSON.stringify({ id: "other-plugin" }))],
    ["has a manifest with no id", () => writeManifest(plugin, JSON.stringify({ name: "Zaki Paseo" }))],
    ["has a manifest that is not JSON", () => writeManifest(plugin, `{"id": "zaki-paseo", ${SECRET}`)],
    ["has a manifest that is a folder", () => {
      fs.rmSync(path.join(plugin, "paseo-plugin.json"));
      fs.mkdirSync(path.join(plugin, "paseo-plugin.json"));
    }],
    ["is a file", () => {
      fs.rmSync(plugin, { recursive: true });
      fs.writeFileSync(plugin, JSON.stringify({ id: "zaki-paseo" }));
    }],
  ])("readInstallFolder refuses when the named folder %s", (_label, arrange) => {
    arrange();
    const file = writeConfig(configWith(validEntry()));
    expect(refusal(read(), file)).toEqual({ code: "manifest", namesFile: true, leaks: false });
  });
});

describe("readInstallFolder on Windows paths", () => {
  const winHome = "C:\\Users\\Ali";
  const winPlugin = "C:\\Users\\Ali\\zaki-paseo\\plugin";
  const winConfig = "C:\\Users\\Ali\\.paseo\\config.json";

  function readWin(entryPath: string, env: Record<string, string | undefined> = {}): InstallFolder {
    const files: Record<string, string> = {
      [winConfig]: JSON.stringify(configWith({ source: "directory", path: entryPath, enabled: true })),
      "D:\\paseo\\config.json": JSON.stringify(configWith({ source: "directory", path: entryPath, enabled: true })),
      [`${winPlugin}\\paseo-plugin.json`]: JSON.stringify({ id: "zaki-paseo" }),
      "\\a\\plugin\\paseo-plugin.json": JSON.stringify({ id: "zaki-paseo" }),
      "C:\\Users\\Ali\\zaki-paseo\\plugin\\\\paseo-plugin.json": JSON.stringify({ id: "zaki-paseo" }),
    };
    return readInstallFolder({
      env,
      home: winHome,
      pathApi: path.win32,
      readFile: (p) => {
        const body = files[p];
        if (body === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
        return body;
      },
    });
  }

  it("readInstallFolder returns a Windows folder with a drive letter from <home>\\.paseo\\config.json", () => {
    expect(readWin(winPlugin)).toEqual({ ok: true, root: winPlugin });
  });

  it("readInstallFolder reads a Windows PASEO_HOME with a drive letter", () => {
    expect(readWin(winPlugin, { PASEO_HOME: "D:\\paseo" })).toEqual({ ok: true, root: winPlugin });
  });

  it.each([["\\a\\plugin"], ["C:/Users/Ali/zaki-paseo/plugin"], ["C:\\Users\\Ali\\zaki-paseo\\plugin\\"]])(
    "readInstallFolder refuses the Windows entry path %j",
    (entryPath) => {
      expect(refusal(readWin(entryPath), winConfig)).toEqual({ code: "entry-path", namesFile: true, leaks: false });
    },
  );

  it("readInstallFolder refuses a Windows PASEO_HOME with no drive letter", () => {
    const result = readWin(winPlugin, { PASEO_HOME: "\\paseo" });
    expect(result.ok ? "ok" : result.code).toBe("paseo-home");
  });
});
