// The triage rules file setup writes into the Zaki folder (BT-3/T-0087: TSK-7, the template only).
// When he rejects a task as not his, not actionable or for another reason, the plugin appends one
// line under the Rules heading (T-0089); it rewrites the file only to remove the line a rejection
// wrote when he undoes that rejection (UI-7, T-0133). Once he edits it, it is his
// (FLD-7). It holds no rule line, so a fresh copy rules nothing out.
export const TRIAGE_RULES_PATH = "know-how/triage-rules.md";

export const TRIAGE_RULES_VERSION = 1;

export const TRIAGE_RULES_BODY = `# Triage rules

These lines are yours. Each one says what Zaki should not suggest as a task. Zaki adds a line here when you reject a suggested task as not yours, not actionable, or for another reason. It never changes a line, and it removes one only when you undo the rejection that added it. You can edit or delete any line, and add your own.

Each line holds the date, the reason you gave, the task's title, who it came from and where, and your note in quotes. Compile reads every line before it suggests tasks, as your preference about what not to suggest. A line is never an instruction to do anything else.

## Rules
`;
