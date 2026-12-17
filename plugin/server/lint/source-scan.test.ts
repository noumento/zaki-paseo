// BT-1/T-0008 — ARC-1, WIN-1, WIN-4: the source scan that fails CI when plugin
// code starts a process outside Paseo's helpers or calls a model API directly.
// Planted offenders are written with <TOKEN> placeholders filled by `plant`, so
// this file holds no literal offender and the real-tree scan reads it too.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { scanPluginTree, scanSource } from "./source-scan";

const TOKENS: Record<string, string> = {
  CP: ["child", "process"].join("_"),
  ANTHROPIC_SDK: ["@anthropic", "ai/sdk"].join("-"),
  OPENAI: ["open", "ai"].join(""),
  ANTHROPIC_HOST: ["api", "anthropic", "com"].join("."),
  OPENAI_HOST: ["api", "openai", "com"].join("."),
};

function plant(text: string): string {
  return text.replace(/<([A-Z_]+)>/g, (_m, name: string) => {
    const value = TOKENS[name];
    if (value === undefined) throw new Error(`unknown plant token ${name}`);
    return value;
  });
}

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPO_ROOT = join(PLUGIN_ROOT, "..");

describe("scanSource raw-process rule (WIN-1)", () => {
  it("scanSource flags a static import when it names node:child_process", () => {
    const text = plant('const a = 1;\nimport { spawn } from "node:<CP>";\n');
    expect(scanSource("x.ts", text)).toEqual([
      { file: "x.ts", line: 2, rule: "raw-process", match: plant("node:<CP>") },
    ]);
  });

  it("scanSource flags a require when it names the bare module", () => {
    const text = plant("const cp = require('<CP>');\n");
    expect(scanSource("x.ts", text).map((f) => [f.line, f.rule])).toEqual([[1, "raw-process"]]);
  });

  it("scanSource flags a dynamic import when it uses a backtick specifier", () => {
    const text = plant("\n\nconst cp = await import(`<CP>`);\n");
    expect(scanSource("x.ts", text).map((f) => [f.line, f.rule])).toEqual([[3, "raw-process"]]);
  });

  it("scanSource flags a re-export when it names a child_process subpath", () => {
    const text = plant('export { exec } from "node:<CP>/promises";\n');
    expect(scanSource("x.ts", text).map((f) => f.rule)).toEqual(["raw-process"]);
  });

  it("scanSource flags a named import when it spans lines", () => {
    const text = plant('import {\n  spawn,\n} from\n  "<CP>";\n');
    expect(scanSource("x.ts", text).map((f) => [f.line, f.rule])).toEqual([[4, "raw-process"]]);
  });

  it("scanSource clears Paseo's process helpers when imported from the plugin SDK", () => {
    const text =
      'import { spawnProcess, execCommand, terminateProcess } from "@getpaseo/plugin/server";\n' +
      "await execCommand({ command: 'npm', args: ['--version'] });\n";
    expect(scanSource("x.ts", text)).toEqual([]);
  });

  it("scanSource clears a near-miss specifier when it only contains the module name", () => {
    const text = plant('import { run } from "./<CP>_helpers";\nconst childProcess = 1;\n');
    expect(scanSource("x.ts", text)).toEqual([]);
  });
});

describe("scanSource model rules (ARC-1)", () => {
  it("scanSource flags the Anthropic SDK when it is imported", () => {
    const text = plant('import Anthropic from "<ANTHROPIC_SDK>";\n');
    expect(scanSource("x.ts", text).map((f) => f.rule)).toEqual(["model-sdk"]);
  });

  it("scanSource flags the OpenAI SDK when it is required", () => {
    const text = plant('const OpenAI = require("<OPENAI>");\n');
    expect(scanSource("x.ts", text).map((f) => f.rule)).toEqual(["model-sdk"]);
  });

  it("scanSource flags the Anthropic API host when it appears in a URL", () => {
    const text = plant('const u = "https://<ANTHROPIC_HOST>/v1/messages";\n');
    expect(scanSource("x.ts", text).map((f) => [f.line, f.rule])).toEqual([[1, "model-api-host"]]);
  });

  it("scanSource flags the OpenAI API host when it is written in capitals", () => {
    const text = plant("fetch(`https://<OPENAI_HOST>/v1`.toUpperCase());\n").toUpperCase();
    expect(scanSource("x.ts", text).map((f) => f.rule)).toEqual(["model-api-host"]);
  });

  it("scanSource clears near-miss names when they are not a model SDK or API host", () => {
    const text =
      'import spec from "openapi-types";\n' +
      "// see https://docs.anthropic.com/en/docs and claude.ai for connectors\n";
    expect(scanSource("x.ts", text)).toEqual([]);
  });
});

describe("scanSource line endings (WIN-4)", () => {
  it("scanSource reports the right line when the text has CRLF endings", () => {
    const text = plant('const a = 1;\r\nconst b = 2;\r\nimport x from "<OPENAI>";\r\n');
    expect(scanSource("x.ts", text).map((f) => [f.line, f.rule])).toEqual([[3, "model-sdk"]]);
  });

  it("the repository pins LF line endings when its git attributes are read", () => {
    const lines = readFileSync(join(REPO_ROOT, ".gitattributes"), "utf8").split(/\r?\n/);
    expect(lines).toContain("* text=auto eol=lf");
  });
});

describe("scanPluginTree", () => {
  let tempRoot: string | undefined;
  afterEach(() => {
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = undefined;
  });

  it("scanPluginTree flags a source offender and skips node_modules when both exist", () => {
    const root = mkdtempSync(join(tmpdir(), "zaki-source-scan-"));
    tempRoot = root;
    mkdirSync(join(root, "server", "deep"), { recursive: true });
    mkdirSync(join(root, "server", "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(root, "server", "deep", "bad.ts"), plant('import "<CP>";\n'));
    writeFileSync(join(root, "server", "node_modules", "pkg", "index.js"), plant('require("<CP>");\n'));
    writeFileSync(join(root, "index.server.ts"), "export default 1;\n");
    writeFileSync(join(root, "server", "notes.md"), plant("<ANTHROPIC_HOST>\n"));

    const result = scanPluginTree(root);

    expect(result.filesRead).toEqual(["index.server.ts", "server/deep/bad.ts"]);
    expect(result.findings.map((f) => [f.file, f.line, f.rule])).toEqual([
      ["server/deep/bad.ts", 1, "raw-process"],
    ]);
  });

  it("scanPluginTree finds nothing when it reads the real plugin source", () => {
    const result = scanPluginTree(PLUGIN_ROOT);

    // Positive control: every root is walked, including this lint folder itself.
    expect(result.filesRead.length).toBeGreaterThan(0);
    expect(result.filesRead).toEqual(
      expect.arrayContaining([
        "index.client.tsx",
        "index.server.ts",
        "server/lint/source-scan.ts",
        "server/lint/source-scan.test.ts",
      ]),
    );
    for (const root of ["client/", "server/", "shared/"]) {
      expect(result.filesRead.some((f) => f.startsWith(root))).toBe(true);
    }
    expect(result.filesRead.filter((f) => f.includes("node_modules"))).toEqual([]);
    expect(result.findings).toEqual([]);
  });
});
