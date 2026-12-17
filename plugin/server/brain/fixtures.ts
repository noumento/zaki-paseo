// Synthetic brain pages for the brain reader's tests (BT-2/T-0061). No real data.

/** A minimal page that passes the page parser for the given folder type. */
export function brainPage(type: string, title: string, summary: string): string {
  return [
    "---",
    `type: ${type}`,
    `title: ${title}`,
    "---",
    "",
    summary,
    "",
    "## State",
    "",
    "- Works on the Acme deal (observed)",
    "",
    "## Open threads",
    "",
    "- Send the term sheet (observed)",
    "",
    "## Timeline",
    "",
    "- 2026-11-12 [notion](../../sources/notion/20261112T091500Z-0a1b2c3d/2f1c03fd-217f-8000-a1b2-c3d4e5f60718.md) First meeting.",
    "",
  ].join("\n");
}
