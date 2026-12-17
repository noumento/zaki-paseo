// BT-5b/T-0123 (SRC-1): plugin code names no connector and none of a connector's tools, apart from SRC-5's
// one-time carry-over of Notion and the Claude Code settings template's Notion rules kept byte for byte. The
// sweep reads every production file the source scan reads (tests and fixtures left out) and is pinned by
// EQUALITY, so a name added anywhere fails; one helper serves the sweep and its planted control.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { connectorNamesIn } from "../../shared/connector-tool-names.fixture";
import { scanPluginTree } from "./source-scan";

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NOT_PRODUCTION = /\.test\.tsx?$|\.fixture\.ts$/;

/** Each production file that names a connector or tool, with the distinct names it holds, sorted. The bare
 * prefix claude_ai_ names no connector, so it is not counted. */
function connectorNamesByFile(root: string): { files: number; named: Record<string, string[]> } {
  const files = scanPluginTree(root).filesRead.filter((file) => !NOT_PRODUCTION.test(file));
  const named: Record<string, string[]> = {};
  for (const file of files) {
    const names = [...new Set(connectorNamesIn(readFileSync(join(root, file), "utf8")))].filter((name) => name !== "claude_ai_").sort();
    if (names.length > 0) named[file] = names;
  }
  return { files: files.length, named };
}

describe("no plugin code names a connector or its tools (SRC-1)", () => {
  let planted: string | undefined;
  afterEach(() => {
    if (planted) rmSync(planted, { recursive: true, force: true });
    planted = undefined;
  });

  it("connectorNamesByFile finds a planted server and tool name in a production file and passes over a test file", () => {
    planted = mkdtempSync(join(tmpdir(), "zaki-t0123-names-"));
    mkdirSync(join(planted, "server"), { recursive: true });
    writeFileSync(join(planted, "server", "gather.ts"), 'const tool = "mcp__claude_ai_Gmail__search";\nconst prefix = "claude_ai_";\n');
    writeFileSync(join(planted, "server", "gather.test.ts"), 'const s = "claude_ai_Slack";\n');
    writeFileSync(join(planted, "index.server.ts"), "export default 1;\n");
    expect(connectorNamesByFile(planted)).toEqual({ files: 2, named: { "server/gather.ts": ["claude_ai_Gmail__search"] } });
  });

  it("the only production files that name a connector are the SRC-5 carry-over, the settings template and the pinned data examples", () => {
    const { files, named } = connectorNamesByFile(PLUGIN_ROOT);
    const { "server/templates/claude-settings.ts": template = [], ...others } = named;
    expect([files > 100, others]).toEqual([
      true,
      {
        // Example notes and a brain page's timeline rows: compile is unchanged (the Human's design), and its
        // examples hold a source id and a link, not code for a connector.
        "server/brain/fixtures.ts": ["notion"],
        "server/templates/brain-page.ts": ["notion"],
        "server/templates/compile-skill.ts": ["notion"],
        // SRC-5's one-time carry-over: the seed connector and its two allowed tools.
        "server/connectors/store.ts": [
          "Notion",
          "claude_ai_Notion",
          "claude_ai_Notion__notion",
          "mcp__claude_ai_Notion__notion-fetch",
          "mcp__claude_ai_Notion__notion-search",
          "notion",
          "notion-fetch",
          "notion-search",
        ],
        // Secret formats the redactor removes from notes (GTH-13): token shapes, not a connector's code.
        "server/gather/redact.ts": ["Notion", "notion"],
        // A doc comment's example of a label.
        "shared/connectors.ts": ["claude_ai_Claude_Docs"],
        // SRC-5: the settings' source list only seeds a missing connectors file.
        "shared/settings.ts": ["Notion", "notion"],
      },
    ]);
  });

  it("the settings template names only Notion: its server and the 75 of its tools T-0120 recorded (SRC-1; all 76 are pinned in claude-settings.test.ts)", () => {
    const template = connectorNamesByFile(PLUGIN_ROOT).named["server/templates/claude-settings.ts"] ?? [];
    expect([template.filter((name) => !name.startsWith("notion-")), template.filter((name) => name.startsWith("notion-")).length]).toEqual([
      ["NOTION", "Notion", "claude_ai_Notion", "notion"],
      75,
    ]);
  });
});
