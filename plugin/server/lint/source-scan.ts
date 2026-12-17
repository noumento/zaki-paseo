// BT-1/T-0008 — ARC-1, WIN-1: a scan of the plugin's own source that fails CI
// when code imports Node's child-process module (processes must start through
// Paseo's spawnProcess / execCommand), a model-provider SDK, or names a model
// API host. The planted-offender tests and the real-tree scan both call this
// one helper (source-scan.test.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ScanRule = "raw-process" | "model-sdk" | "model-api-host";

export interface Finding {
  file: string;
  line: number;
  rule: ScanRule;
  match: string;
}

export interface TreeScan {
  filesRead: string[];
  findings: Finding[];
}

// Needles are built from fragments on purpose: this file is itself scanned, so
// writing them as literals would make the scan flag its own source.
const CHILD_PROCESS = ["child", "process"].join("_");
const SDK_PREFIXES = [["@anthropic", "ai/"].join("-"), ["@open", "ai/"].join("")];
const OPENAI_PACKAGE = ["open", "ai"].join("");
const API_HOSTS = [
  ["api", "anthropic", "com"],
  ["api", "openai", "com"],
].map((parts) => parts.join("."));

// A module specifier after `from`, `import`, `import(` or `require(`, in any
// quote; `\s` spans line breaks so a multi-line import is still read.
const SPECIFIER = /\b(?:from|import|require)\s*\(?\s*(['"`])([^'"`\r\n]+)\1/g;
const HOST = new RegExp(API_HOSTS.map((h) => h.replace(/\./g, "\\.")).join("|"), "gi");

const SOURCE_ROOTS = ["client", "server", "shared"];
const ENTRY_FILES = ["index.client.ts", "index.client.tsx", "index.server.ts", "index.server.tsx"];
const SOURCE_EXTENSIONS = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

function specifierRule(specifier: string): ScanRule | undefined {
  const bare = specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;
  if (bare === CHILD_PROCESS || bare.startsWith(`${CHILD_PROCESS}/`)) return "raw-process";
  if (specifier === OPENAI_PACKAGE || specifier.startsWith(`${OPENAI_PACKAGE}/`)) return "model-sdk";
  if (SDK_PREFIXES.some((prefix) => specifier.startsWith(prefix))) return "model-sdk";
  return undefined;
}

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function scanSource(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  for (const m of text.matchAll(SPECIFIER)) {
    const specifier = m[2];
    const rule = specifierRule(specifier);
    if (rule === undefined) continue;
    const at = (m.index ?? 0) + m[0].lastIndexOf(specifier);
    findings.push({ file, line: lineAt(text, at), rule, match: specifier });
  }
  for (const m of text.matchAll(HOST)) {
    findings.push({ file, line: lineAt(text, m.index ?? 0), rule: "model-api-host", match: m[0] });
  }
  return findings.sort((a, b) => a.line - b.line);
}

function walk(root: string, relDir: string, out: string[]): void {
  let entries;
  try {
    entries = readdirSync(join(root, relDir), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") walk(root, rel, out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name)) {
      out.push(rel);
    }
  }
}

/** Scans the plugin's source roots and entry files under `pluginRoot`, skipping node_modules. */
export function scanPluginTree(pluginRoot: string): TreeScan {
  const files: string[] = [];
  for (const name of ENTRY_FILES) {
    try {
      readFileSync(join(pluginRoot, name));
      files.push(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  for (const root of SOURCE_ROOTS) walk(pluginRoot, root, files);
  files.sort();
  const findings = files.flatMap((rel) =>
    scanSource(rel, readFileSync(join(pluginRoot, ...rel.split("/")), "utf8")),
  );
  return { filesRead: files, findings };
}
