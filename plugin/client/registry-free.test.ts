// BT-5b/T-0125 (SRC-1, client side): no client file imports the source registry (shared/sources). The
// screen takes its connectors from connectors.list instead. One matcher serves the real-tree sweep and
// its planted controls, so the sweep cannot pass by a matcher that sees nothing. Deleting the registry
// and widening the repository's source scan belong to BT-5b/T-0123.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CLIENT_DIR = dirname(fileURLToPath(import.meta.url));
const REGISTRY = ["shared", "sources"].join("/");

/** True when the text holds an import, export-from, require or dynamic import of the registry module. */
function importsRegistry(text: string): boolean {
  const specifier = /(?:from|import|require)\s*\(?\s*["'`]([^"'`]+)["'`]/g;
  for (const match of text.matchAll(specifier)) {
    const target = match[1].replace(/\\/g, "/").replace(/\.(ts|tsx|js)$/, "");
    if (target.endsWith("/" + REGISTRY) || target === REGISTRY) return true;
  }
  return false;
}

const clientFiles = () => readdirSync(CLIENT_DIR).filter((name) => /\.(ts|tsx)$/.test(name));

describe("the client is free of the source registry (SRC-1)", () => {
  it("importsRegistry flags each import form when a file names the registry", () => {
    const at = "../" + REGISTRY;
    expect([
      importsRegistry(`import { SOURCES } from "${at}";`),
      importsRegistry(`import type { SourceId } from '${at}.ts';`),
      importsRegistry(`export { SOURCES } from "${at}";`),
      importsRegistry(`const s = await import(\`${at}\`);`),
      importsRegistry(`const s = require("${at}");`),
      importsRegistry(`import {\n  SOURCES,\n} from\n  "${at}";`),
    ]).toEqual([true, true, true, true, true, true]);
  });

  it("importsRegistry clears a near-miss when a module only shares part of the name", () => {
    expect([
      importsRegistry(`import { x } from "../shared/sources-list";`),
      importsRegistry(`import { x } from "../shared/connectors";`),
      importsRegistry(`const label = "sources";`),
    ]).toEqual([false, false, false]);
  });

  it("no client file imports the registry when the client folder is swept", () => {
    const files = clientFiles();
    const offenders = files.filter((name) => importsRegistry(readFileSync(join(CLIENT_DIR, name), "utf8")));
    expect([files.length > 20, files.includes("zaki-screen.tsx"), offenders]).toEqual([true, true, []]);
  });
});
