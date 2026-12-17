// Test-only (BT-1/T-0037): a synthetic Paseo home whose config.json names a plugin folder, with
// PASEO_HOME stubbed to it, so a test that drives the server entry never reads the real ~/.paseo.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";

/** This repository's plugin folder (holds the real paseo-plugin.json). */
export const REPO_PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export interface SyntheticPaseoHome {
  dir: string;
  /** Rewrites config.json with `plugins` as given. */
  writePlugins(plugins: Record<string, unknown>): void;
  restore(): void;
}

/**
 * Creates a temporary Paseo home naming `pluginDir` as the zaki-paseo folder and stubs PASEO_HOME
 * to it. Throws unless the stub took effect, so a test can never fall through to the real home.
 */
export function stubPaseoHome(pluginDir: string = REPO_PLUGIN_DIR): SyntheticPaseoHome {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "zaki-paseo-home-")));
  const writePlugins = (plugins: Record<string, unknown>) =>
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ version: 1, pluginsEnabled: true, plugins }, null, 2));
  writePlugins({ "zaki-paseo": { source: "directory", path: pluginDir, enabled: true } });
  vi.stubEnv("PASEO_HOME", dir);
  if (process.env.PASEO_HOME !== dir) throw new Error("PASEO_HOME stub did not take effect");
  return {
    dir,
    writePlugins,
    restore: () => {
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
