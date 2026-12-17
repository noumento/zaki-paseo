// The server's reader for the Zaki settings (SET-2): read fresh at the start of every job, never
// cached, so a change applies from the next run without restarting Paseo.
import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import { type ZakiSettings, zakiSettings, zakiSettingsSchema } from "../shared/settings";

export type ZakiSettingsHandle = Pick<PluginSettings<typeof zakiSettingsSchema>, "read">;

export type ZakiSettingsRead = { ok: true; settings: ZakiSettings } | { ok: false; message: string };

export function registerZakiSettings(server: Pick<PluginServerContext, "registerSettings">): ZakiSettingsHandle {
  return server.registerSettings(zakiSettings);
}

function refused(reason: string): ZakiSettingsRead {
  return {
    ok: false,
    message: "The Zaki settings are invalid (" + reason + "). Open Zaki's settings and save them again.",
  };
}

export async function readZakiSettings(handle: ZakiSettingsHandle): Promise<ZakiSettingsRead> {
  const state = await handle.read();
  if (state.status !== "ready") return refused(state.error);
  // Re-parsed here because the folder value later decides where files are written.
  const parsed = zakiSettingsSchema.safeParse(state.values);
  if (!parsed.success) return refused(parsed.error.issues.map((issue) => issue.path.join(".") + ": " + issue.message).join("; "));
  return { ok: true, settings: parsed.data };
}
