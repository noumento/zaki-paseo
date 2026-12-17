// What the Zaki screen says about setup (SET-4, FLD-7, FLD-8). Plain functions, so tests reach them.
import type { RpcOutput } from "@getpaseo/plugin";
import type { runSetupRpc, setupStatusRpc } from "../shared/setup";

export type SetupStatus = RpcOutput<typeof setupStatusRpc>;
export type SetupRun = RpcOutput<typeof runSetupRpc>;

export interface SetupStatusView {
  lines: string[];
  /** `.zaki-new` files waiting beside files the user edited. */
  pendingNew: string[];
}

const inUse = (folder: string) => "Zaki folder in use: " + folder;

function count(n: number, one: string, many: string): string {
  return n + " " + (n === 1 ? one : many);
}

export function setupStatusView(status: SetupStatus): SetupStatusView {
  if (status.state === "refused") return { lines: [status.message], pendingNew: [] };
  if (status.state === "failed") return { lines: [inUse(status.folder), status.message], pendingNew: [] };
  const lines = [inUse(status.folder)];
  if (!status.setUp) lines.push("Not set up yet. Press Set up to create it.");
  else if (status.upToDate) lines.push("Set up and up to date.");
  else lines.push("Set up. An update to Zaki's own files is ready: press Set up to apply it.");
  if (status.pendingNew.length > 0) lines.push("You edited these files, so the new version was saved beside each one:");
  return { lines, pendingNew: status.pendingNew };
}

export function setupRunLine(result: SetupRun): string {
  if (result.state !== "ok") return result.message;
  if (!result.changed) return "Set up ran: nothing changed.";
  const parts = [
    count(result.created.length, "file created", "files created"),
    result.upgraded.length + " updated",
    count(result.newBeside.length, "new version saved beside an edited file", "new versions saved beside edited files"),
  ];
  const rebuilt = result.manifestRebuilt ? " Zaki's record of its own files could not be read and was rebuilt." : "";
  return "Set up ran: " + parts.join(", ") + "." + rebuilt;
}
