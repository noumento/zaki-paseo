// BT-2/T-0053: the secret shapes and the pass over a run's notes (GTH-13, NFR-7 (PRD)), against
// temporary folders. Every fixture secret is synthetic and built from fragments at run time, so no
// literal in this file looks like a live token to a secret scanner.
import { link, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SECRET_MARKER } from "../../shared/gather";
import { nodeStoreFs, runFolderFor, type RunsStoreDeps, type StoreFs } from "../runs-store";
import { MAX_NOTE_BYTES, parseRawNote } from "./notes";
import { redactNoteText, redactRunNotes, redactText, SECRET_SHAPES, type Redacted, type SecretShape } from "./redact";

const M = SECRET_MARKER;
const POSIX = process.platform !== "win32";
const j = (...parts: string[]) => parts.join("");
/** A synthetic body of `n` letters and digits. */
const fill = (n: number) => "Zq8Xw2Lm5Rt7Vb3Nk9Hd4".repeat(Math.ceil(n / 21)).slice(0, n);

const KEY_BODY = j(fill(64), "\n", fill(40), "=");
const PRIVATE_BLOCK = j("-----BEGIN ", "RSA PRIVATE KEY-----\n", KEY_BODY, "\n-----END ", "RSA PRIVATE KEY-----");
const PUBLIC_BLOCK = j("-----BEGIN PUBLIC KEY-----\n", KEY_BODY, "\n-----END PUBLIC KEY-----");
const JWT = j("ey", "J", fill(20), ".", "ey", "J", fill(30), ".", fill(30));
const SENTINEL = j("sk", "-ant-", "api03-", "SENTINEL", fill(40));

/** Notion's table form: a header row, then one row of two cells (BT-2/T-0072). */
const HTML_TABLE = (heading: string, value: string) =>
  j('<table header-row="true">\n<tr>\n<td>Site</td>\n<td>', heading, "</td>\n</tr>\n<tr>\n<td>wifi</td>\n<td>", value, "</td>\n</tr>\n</table>\n");
/** A valid note's frontmatter holding one extra line, then a body (BT-2/T-0072). */
const FRONT = (line: string) => j("---\r\nsource: notion\r\nsource_id: p-1\r\n", line, "\r\n---\r\nbody\r\n");

// One arm per shape: [shape name, input, expected output, replacements]. Same order as SECRET_SHAPES.
const ARMS: Array<[string, string, string, number]> = [
  ["private-key", j("key:\n", PRIVATE_BLOCK, "\nafter"), j("key:\n", M, "\nafter"), 1],
  ["url-password", j("db postgres://admin:", "S3cr", "etPass", "@db.internal:5432/app"), j("db postgres://admin:", M, "@db.internal:5432/app"), 1],
  ["jwt", j("use ", JWT, " now"), j("use ", M, " now"), 1],
  ["anthropic-key", j("use ", "sk", "-ant-", "api03-", fill(40), " now"), j("use ", M, " now"), 1],
  ["openai-key", j("use ", "sk", "-proj-", fill(40), " now"), j("use ", M, " now"), 1],
  ["github-token", j("use ", "gh", "p_", fill(36), " now"), j("use ", M, " now"), 1],
  ["github-pat", j("use ", "github", "_pat_", fill(30), " now"), j("use ", M, " now"), 1],
  ["gitlab-token", j("use ", "gl", "pat-", fill(20), " now"), j("use ", M, " now"), 1],
  ["slack-token", j("use ", "xo", "xb-", "1234567890-", fill(24), " now"), j("use ", M, " now"), 1],
  ["aws-key-id", j("use ", "AK", "IA", "Q7X2M4P9L3K8R5T1", " now"), j("use ", M, " now"), 1],
  ["google-api-key", j("use ", "AI", "za", fill(35), " now"), j("use ", M, " now"), 1],
  ["stripe-key", j("use ", "sk", "_live_", fill(24), " now"), j("use ", M, " now"), 1],
  ["notion-secret", j("use ", "sec", "ret_", fill(43), " now"), j("use ", M, " now"), 1],
  ["notion-token", j("use ", "nt", "n_", fill(46), " now"), j("use ", M, " now"), 1],
  ["npm-token", j("use ", "np", "m_", fill(36), " now"), j("use ", M, " now"), 1],
  ["bearer", j("Authorization: Bearer ", fill(32), "\n"), j("Authorization: Bearer ", M, "\n"), 1],
  ["markdown-table", "| Site | Password |\n| --- | --- |\n| wifi | hunter2xyz |\n", j("| Site | Password |\n| --- | --- |\n| wifi | ", M, " |\n"), 1],
  ["html-table", HTML_TABLE("Password", "hunter2xyz"), HTML_TABLE("Password", M), 1],
  ["password-label", "Password: hunter2\n", j("Password: ", M, "\n"), 1],
  ["password-is", "the wifi password is Tr0ub4dor&3.", j("the wifi password is ", M, "."), 1],
  ["password-below", "Password:\n\nhunter2\n", j("Password:\n\n", M, "\n"), 1],
  ["key-label", j("api_key = ", fill(24), "\n"), j("api_key = ", M, "\n"), 1],
  ["recovery-codes", "Recovery codes:\n- 1a2b3-c4d5e\n- 6f7a8-b9c0d\n\nAfter", j("Recovery codes:\n- ", M, "\n- ", M, "\n\nAfter"), 2],
];

// One near-miss per shape, which must stay byte-identical. Same order as SECRET_SHAPES.
const NEAR_MISSES: Array<[string, string]> = [
  ["private-key", j("key:\n", PUBLIC_BLOCK, "\nafter")],
  ["url-password", "see https://example.com:8080/path?x=1 and mail ann@example.com"],
  ["jwt", j("use ", "eyJ", fill(20), ".", fill(10), ".", fill(10), " now")],
  ["anthropic-key", j("use ", "sk-ant-", fill(10), " now")],
  ["openai-key", "sk-learn is a library"],
  ["github-token", j("use ", "ghp_", fill(20), " now")],
  ["github-pat", j("use ", "github_pat_", fill(10), " now")],
  ["gitlab-token", j("use ", "glpat-", fill(8), " now")],
  ["slack-token", "use xoxb-123 now"],
  ["aws-key-id", j("use ", "AKIA", "Q7X2M4P9L3", " now")],
  ["google-api-key", j("use ", "AIza", fill(20), " now")],
  ["stripe-key", j("use ", "sk_live_", fill(8), " now")],
  ["notion-secret", j("use ", "secret_", fill(20), " now")],
  ["notion-token", j("use ", "ntn_", fill(10), " now")],
  ["npm-token", j("use ", "npm_", fill(20), " now")],
  ["bearer", "He was the bearer of good news.\n"],
  ["markdown-table", "| Site | Password hint |\n| --- | --- |\n| wifi | the dog |\n"],
  ["html-table", HTML_TABLE("Password hint", "the dog")],
  ["password-label", "Update the password policy.\n"],
  ["password-is", "the password is required."],
  ["password-below", "Password:\n\nNext section\n"],
  ["key-label", "Token: none\n"],
  ["recovery-codes", "Recovery codes are in the safe.\n- print them\n- store them\n"],
];

describe("SECRET_SHAPES register (GTH-13)", () => {
  it("has one arm for every shape, in the list's order", () => {
    expect(ARMS.map(([name]) => name)).toEqual(SECRET_SHAPES.map((shape) => shape.name));
  });

  it("has one near-miss for every shape, in the list's order", () => {
    expect(NEAR_MISSES.map(([name]) => name)).toEqual(SECRET_SHAPES.map((shape) => shape.name));
  });

  it("names each shape once", () => {
    const names = SECRET_SHAPES.map((shape) => shape.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("redactText (GTH-13)", () => {
  it.each(ARMS)("replaces the %s shape with the marker", (_name, input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  it.each(NEAR_MISSES)("leaves the %s near-miss byte-identical", (_name, input) => {
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("leaves a known prefix glued to a word untouched when nothing separates them", () => {
    const input = j("use x", "sk", "-proj-", fill(40), " now");
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("replaces a private-key block whose lines end in CRLF", () => {
    const input = j("key:\r\n", PRIVATE_BLOCK.replace(/\n/g, "\r\n"), "\r\nafter");
    expect(redactText(input)).toEqual({ text: j("key:\r\n", M, "\r\nafter"), count: 1 });
  });

  it("replaces a private-key block through its last key line when the excerpt cut its END line", () => {
    const input = j("-----BEGIN ", "OPENSSH PRIVATE KEY-----\n", fill(70), "\n", fill(70), "\n~~~~\n");
    expect(redactText(input)).toEqual({ text: j(M, "\n~~~~\n"), count: 1 });
  });

  it("replaces a PGP private key block when it is whole", () => {
    const input = j("-----BEGIN PGP ", "PRIVATE KEY BLOCK-----\n\n", fill(60), "\n-----END PGP ", "PRIVATE KEY BLOCK-----");
    expect(redactText(input)).toEqual({ text: M, count: 1 });
  });

  it("replaces a password whose value is on the next line after a CRLF", () => {
    expect(redactText("Password:\r\nhunter2\r\nnext")).toEqual({ text: j("Password:\r\n", M, "\r\nnext"), count: 1 });
  });

  it("leaves a password label alone when a blank line follows it", () => {
    const input = "Password:\r\n\r\nNext section";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("replaces recovery codes listed with CRLF line endings", () => {
    const input = "Backup codes:\r\n1a2b3-c4d5e\r\n6f7a8-b9c0d\r\n\r\nAfter";
    expect(redactText(input)).toEqual({ text: j("Backup codes:\r\n", M, "\r\n", M, "\r\n\r\nAfter"), count: 2 });
  });

  // Red-team round 2, B-B: a heading or label, a blank line, then the list is the usual markdown.
  it.each([
    ["## Backup codes\n\n- 1234-5678\n- 9999-0000\n", j("## Backup codes\n\n- ", M, "\n- ", M, "\n"), 2],
    ["**Recovery codes**\n\n1a2b3-4c5d6\n7e8f9-0a1b2\n", j("**Recovery codes**\n\n", M, "\n", M, "\n"), 2],
    ["Recovery codes:\r\n\r\n  8f3k29dk\r\n  1a2b3c4d\r\n", j("Recovery codes:\r\n\r\n  ", M, "\r\n  ", M, "\r\n"), 2],
    ["GitHub recovery codes: see below\n\n7c1a2-9b8d3 4e5f6-a7b8c", j("GitHub recovery codes: see below\n\n", M, " ", M), 2],
  ])("replaces recovery codes listed after a blank line under their label: %s", (input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  // Red-team round 3, B2: a word with a digit on the heading line does not hide the list below.
  it.each([
    ["Recovery codes 2024\n\n8f3k-2m9q\n1a2b-3c4d\n", j("Recovery codes ", M, "\n\n", M, "\n", M, "\n"), 3],
    ["Backup codes (saved 2024):\n\n1a2b3-4c5d6\n7e8f9-0a1b2\n", j("Backup codes (saved ", M, "):\n\n", M, "\n", M, "\n"), 3],
    ["Backup codes for acct3:\n\n- 1a2b3-4c5d6\n- 7e8f9-0a1b2\n", j("Backup codes for ", M, ":\n\n- ", M, "\n- ", M, "\n"), 3],
  ])("replaces a code list below a heading line that holds a number: %s", (input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  // Red-team round 4: codes under a recovery heading come in many markups (a fence, a to-do item, a
  // quote, bold, backticks, an odd space, an intro line), so after the label the blank lines are
  // always passed over and the paragraph below is treated as the code list.
  it.each([
    ["Recovery codes:\n\n```\nabcd-1234\nefgh-5678\n```\n", j("Recovery codes:\n\n```\n", M, "\n", M, "\n```\n"), 2],
    ["Recovery codes:\n\n~~~\nabcd-1234\n~~~\n", j("Recovery codes:\n\n~~~\n", M, "\n~~~\n"), 1],
    ["## Backup codes\n\n- [ ] abcd-1234\n", j("## Backup codes\n\n- [ ] ", M, "\n"), 1],
    ["## Backup codes\n\n> abcd-1234 efgh-5678\n", j("## Backup codes\n\n> ", M, " ", M, "\n"), 2],
    ["## Backup codes\n\n**abcd-1234**\n", j("## Backup codes\n\n**", M, "**\n"), 1],
    ["## Backup codes\n\n`abcd-1234`\n", j("## Backup codes\n\n`", M, "`\n"), 1],
    ["Recovery codes\n\n\u00a0abcd1234\n", j("Recovery codes\n\n\u00a0", M, "\n"), 1],
    ["Recovery codes:\n\nKeep these safe:\nabcd-1234\nefgh-5678\n", j("Recovery codes:\n\nKeep these safe:\n", M, "\n", M, "\n"), 2],
  ])("replaces recovery codes in any markup below their label and a blank line: %s", (input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  // Orchestrator RT4 ruling 2026-12-02: the paragraph below a recovery-code label and a blank line is
  // treated as the code list even when it is prose; its digit-bearing words go (an accepted limit).
  it.each([
    ["Recovery codes are in the safe.\n\nRoom 4B12 since 2026.\n", j("Recovery codes are in the safe.\n\nRoom ", M, " since ", M, ".\n"), 2],
    ["Recovery codes are in the safe.\n\n4B12 is the room\n", j("Recovery codes are in the safe.\n\n", M, " is the room\n"), 1],
    ["Recovery codes are in the safe.\n\nSafe room door 4B12\n", j("Recovery codes are in the safe.\n\nSafe room door ", M, "\n"), 1],
  ])("replaces digit-bearing words in the paragraph below a recovery-code sentence and a blank line (orchestrator RT4 ruling 2026-12-02): %s", (input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  // Red-team round 3, S1: with no blank line, the list goes on from the label's own line.
  it("replaces codes that go on below codes on the label's own line", () => {
    const input = "Backup codes: 1a2b3-4c5d6 (used)\n7e8f9-0a1b2 (used)\n";
    expect(redactText(input)).toEqual({ text: j("Backup codes: ", M, " (used)\n", M, " (used)\n"), count: 2 });
  });

  // Orchestrator RT4 ruling 2026-12-02: blank lines after the label's line are passed over even when
  // that line holds codes; the list stops at the next blank line.
  it("replaces codes in the paragraph after a blank line when the codes start on the label's own line, and stops at the next blank line (orchestrator RT4 ruling 2026-12-02)", () => {
    const input = "Backup codes: 1234-5678\n\nOrder 1234-5678\n\nRef 9999-0000\n";
    expect(redactText(input)).toEqual({ text: j("Backup codes: ", M, "\n\nOrder ", M, "\n\nRef 9999-0000\n"), count: 2 });
  });

  it("stops replacing recovery codes at the first blank line", () => {
    const input = "Recovery codes:\n- 1a2b3-c4d5e\n\nOrder 1234-5678\n";
    expect(redactText(input)).toEqual({ text: j("Recovery codes:\n- ", M, "\n\nOrder 1234-5678\n"), count: 1 });
  });

  it("replaces a cut private-key block whose lines end in CRLF", () => {
    const input = j("-----BEGIN ", "OPENSSH PRIVATE KEY-----\r\n", fill(70), "\r\n", fill(70), "\r\n~~~~\r\n");
    expect(redactText(input)).toEqual({ text: j(M, "\r\n~~~~\r\n"), count: 1 });
  });

  // Red-team round 1, S3: a Notion link carries the page title, so a page called "Backup codes"
  // puts the label in the frontmatter, which has no blank line to stop the code list.
  const BACKUP_FRONTMATTER = [
    "---",
    "source: notion",
    "source_id: 2f1c03fd-217f-8000-a1b2-c3d4e5f60718",
    "link: https://www.notion.so/Backup-codes-2f1c03fd217f8000a1b2c3d4e5f60718",
    "author: Ann",
    "date: 2026-11-30T10:00:00.000Z",
    "gathered_at: 2026-12-02T10:05:00.000Z",
    "run_id: 20261202T100000Z-a1b2c3d4",
    "---",
    "",
  ].join("\n");

  it("leaves a note's frontmatter byte-identical when its link names a page called Backup codes", () => {
    const note = BACKUP_FRONTMATTER + "~~~~text\nBackup codes\nKeep them safe.\n~~~~\n";
    expect(redactText(note)).toEqual({ text: note, count: 0 });
  });

  it("still replaces a recovery-code list in the body of a note whose link names Backup codes", () => {
    const note = BACKUP_FRONTMATTER.replace(/\n/g, "\r\n") + "~~~~text\r\nBackup codes:\r\n1a2b3-c4d5e\r\n\r\n~~~~\r\n";
    const expected = BACKUP_FRONTMATTER.replace(/\n/g, "\r\n") + j("~~~~text\r\nBackup codes:\r\n", M, "\r\n\r\n~~~~\r\n");
    expect(redactText(note)).toEqual({ text: expected, count: 1 });
  });

  // Red-team round 2, S-3: the frontmatter ends at its FIRST closing line, not at a later divider.
  it("replaces recovery codes in a body that has a --- divider after them", () => {
    const note = BACKUP_FRONTMATTER + "~~~~text\nRecovery codes:\n1a2b3-c4d5e\n---\nmore\n~~~~\n";
    const expected = BACKUP_FRONTMATTER + j("~~~~text\nRecovery codes:\n", M, "\n---\nmore\n~~~~\n");
    expect(redactText(note)).toEqual({ text: expected, count: 1 });
  });

  it("leaves code-shaped lines alone when no recovery-code label comes before them", () => {
    const input = "Order numbers:\n- 1a2b3-c4d5e\n- 6f7a8-b9c0d\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  // Red-team round 1, B1: a label inside an environment-variable or config name has an underscore
  // before it, which a word boundary does not see.
  it.each([
    ["DB_PASSWORD=hunter2\n", j("DB_PASSWORD=", M, "\n")],
    ["POSTGRES_PASSWORD: s3cr3tValue\n", j("POSTGRES_PASSWORD: ", M, "\n")],
    [j("AWS_SECRET_ACCESS_KEY=", fill(40), "\n"), j("AWS_SECRET_ACCESS_KEY=", M, "\n")],
    [j("aws_secret_access_key = ", fill(40), "\n"), j("aws_secret_access_key = ", M, "\n")],
    [j("MY_SERVICE_API_KEY=", fill(32), "\n"), j("MY_SERVICE_API_KEY=", M, "\n")],
    [j("oauth_client_secret: ", fill(32), "\n"), j("oauth_client_secret: ", M, "\n")],
    ["the MY_PASSWORD is Tr0ub4dor&3\n", j("the MY_PASSWORD is ", M, "\n")],
  ])("replaces the value of a label with an underscore before it: %s", (input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  // Red-team round 2, B-A: in camelCase the label starts at a change from lower to upper case.
  it.each([
    ["dbPassword: hunter2xyz\n", j("dbPassword: ", M, "\n")],
    ["const dbPassword = 'hunter2'\n", j("const dbPassword = '", M, "'\n")],
    ["userPassword=S3cret!!\n", j("userPassword=", M, "\n")],
    ["dbPASSWORD=hunter2xyz\n", j("dbPASSWORD=", M, "\n")],
    [j("awsSecretAccessKey: ", fill(40), "\n"), j("awsSecretAccessKey: ", M, "\n")],
  ])("replaces the value of a camelCase label: %s", (input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  // Red-team round 3, B1: after an all-capitals prefix the label starts at its capital.
  it.each([
    ["DBPassword=hunter2xyz\n", j("DBPassword=", M, "\n")],
    ["SMTPPassword: hunter2xyz\n", j("SMTPPassword: ", M, "\n")],
    [j("APIToken: ", fill(40), "\n"), j("APIToken: ", M, "\n")],
    [j("JWTSecret = ", fill(40), "\n"), j("JWTSecret = ", M, "\n")],
    ["DBPin: 5678\n", j("DBPin: ", M, "\n")],
  ])("replaces the value of a label after an all-capitals prefix: %s", (input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  it("leaves a label glued to a letter before it untouched", () => {
    const input = j("xpassword: hunter2\nmytoken: ", fill(20), "\n");
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("keeps the quotes of a quoted JSON password value", () => {
    expect(redactText('{"password": "hunter2"}')).toEqual({ text: '{"password": "' + M + '"}', count: 1 });
  });

  it("replaces a token named by a key label once when a provider shape already took it", () => {
    expect(redactText(j("api_key: ", "sk", "-ant-", "api03-", fill(40)))).toEqual({ text: j("api_key: ", M), count: 1 });
  });

  it("changes nothing when the text already holds only markers", () => {
    const input = j("Password: ", M, "\nthe password is ", M, "\nAuthorization: Bearer ", M, "\npostgres://a:", M, "@h\napi_key = ", M, "\nRecovery codes:\n- ", M, "\n");
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("leaves a whole note with every near-miss, a page id and a short hex string byte-identical", () => {
    const note = [
      "---",
      "source: notion",
      "source_id: 2f1c03fd-217f-8000-a1b2-c3d4e5f60718",
      "link: https://www.notion.so/Plan-2f1c03fd217f8000a1b2c3d4e5f60718",
      "author: Ann",
      "date: 2026-12-01T10:00:00Z",
      "gathered_at: 2026-12-01T22:48:00Z",
      "run_id: 20261201T224700Z-1a2b3c4d",
      "---",
      "",
      "~~~~text",
      "Plan, commit 9b75b49",
      ...NEAR_MISSES.map(([, text]) => text),
      "~~~~",
      "",
    ].join("\n");
    expect(redactText(note)).toEqual({ text: note, count: 0 });
  });

  it("keeps a note's frontmatter and source id readable when it replaces a secret in it", () => {
    const note = j("---\nsource: notion\nsource_id: page-1\nlink: https://ann:", "S3cr", "etPass", "@host.example/x\n---\n\nPassword: hunter2\n");
    const result = redactText(note);
    const parsed = parseRawNote(result.text);
    expect([result.count, parsed.ok && parsed.fields.source_id, result.text.includes("hunter2")]).toEqual([2, "page-1", false]);
  });
});

// BT-2/T-0072: layouts T-0053 missed. Each row: [layout, arm input, arm output, replacements,
// near-miss that must stay byte-identical]. The near-miss differs from the arm only where the layout
// stops being a secret.
const HEX32 = "0123456789abcdef0123456789abcdef";
const LAYOUTS: Array<[string, string, string, number, string]> = [
  // Markdown tables (notion-fetch and other connectors give tables as markdown).
  ["markdown row: a label cell, then its value", "| Password | hunter2 |\n", j("| Password | ", M, " |\n"), 1, "| Passport | X1234 |\n"],
  ["markdown row: a longer bold label with a colon", "| **WiFi password:** | hunter2 |\n", j("| **WiFi password:** | ", M, " |\n"), 1, "| **WiFi password hint:** | the dog |\n"],
  ["markdown row: an env-style label", "| DB_PASSWORD | hunter2 |\n", j("| DB_PASSWORD | ", M, " |\n"), 1, "| DB_PASSWORDS | 3 |\n"],
  ["markdown column under a header and a delimiter row (the header cell right of the label goes too)", "| Password | Site |\n|---|---|\n| hunter2 | wifi |\n", j("| Password | ", M, " |\n|---|---|\n| ", M, " | wifi |\n"), 2, "| Passwords | Site |\n|---|---|\n| 3 | wifi |\n"],
  ["markdown columns of key labels", "| Name | API key | Token |\n| --- | --- | --- |\n| svc | abc | def |\n", j("| Name | API key | ", M, " |\n| --- | --- | --- |\n| svc | ", M, " | ", M, " |\n"), 3, "| Name | API keys used | Tokens |\n| --- | --- | --- |\n| svc | abc | def |\n"],
  ["markdown column with no delimiter row", "| Site | Password |\n| wifi | hunter2 |\n", j("| Site | Password |\n| wifi | ", M, " |\n"), 1, "| Site | Owner |\n| wifi | Ann |\n"],
  ["markdown row: a second row of only pipes", "| Password | hunter2 |\n| | |\n", j("| Password | ", M, " |\n| | |\n"), 1, "| Passport | hunter2 |\n| | |\n"],
  ["markdown row: a two-letter label with no spaces", "|pw|hunter2|\n", j("|pw|", M, "|\n"), 1, "|p|hunter2|\n"],
  ["markdown row: a label in underscores", "| _Password_ | hunter2 |\n", j("| _Password_ | ", M, " |\n"), 1, "| _Passport_ | hunter2 |\n"],
  ["markdown row: an escaped pipe inside the value", "| Password | hun\\|ter2 |\n", j("| Password | ", M, " |\n"), 1, "| Passport | hun\\|ter2 |\n"],
  ["markdown header with no edge pipes over rows with them", "Site | Password\n---|---\n| wifi | hunter2 |\n", j("Site | Password\n---|---\n| wifi | ", M, " |\n"), 1, "Site | Owner\n---|---\n| wifi | hunter2 |\n"],
  ["markdown table with CRLF line endings", "| Site | Password |\r\n| --- | --- |\r\n| wifi | hunter2 |\r\n", j("| Site | Password |\r\n| --- | --- |\r\n| wifi | ", M, " |\r\n"), 1, "| Site | Owner |\r\n| --- | --- |\r\n| wifi | hunter2 |\r\n"],
  // HTML tables.
  ["html cells with no table around them", "<td>Password</td><td>hunter2</td>", j("<td>Password</td><td>", M, "</td>"), 1, "<td>Passport</td><td>X1234</td>"],
  ["html label cell in bold, value in code", "<td><b>Password</b></td><td><code>hunter2</code></td>", j("<td><b>Password</b></td><td>", M, "</td>"), 1, "<td><b>Password hint</b></td><td><code>the dog</code></td>"],
  ["html header of th cells, the label first", "<table><tr><th>Password</th><th>Site</th></tr><tr><td>hunter2</td><td>x</td></tr></table>", j("<table><tr><th>Password</th><th>", M, "</th></tr><tr><td>", M, "</td><td>x</td></tr></table>"), 2, "<table><tr><th>Owner</th><th>Site</th></tr><tr><td>hunter2</td><td>x</td></tr></table>"],
  ["html header-row table, the label first", '<table header-row="true"><tr><td>Password</td><td>Site</td></tr><tr><td>hunter2</td><td>x</td></tr></table>', j('<table header-row="true"><tr><td>Password</td><td>', M, "</td></tr><tr><td>", M, "</td><td>x</td></tr></table>"), 2, '<table header-row="true"><tr><td>Owner</td><td>Site</td></tr><tr><td>hunter2</td><td>x</td></tr></table>'],
  ["html first row mixing th and td is no header (both rules)", "<table><tr><th>Password</th><td>hunter2</td></tr><tr><td>a</td><td>b</td></tr></table>", j("<table><tr><th>Password</th><td>", M, "</td></tr><tr><td>", M, "</td><td>b</td></tr></table>"), 2, "<table><tr><th>Owner</th><td>hunter2</td></tr><tr><td>a</td><td>b</td></tr></table>"],
  ["html table cut before it closes", '<table header-row="true"><tr><td>Site</td><td>Password</td></tr><tr><td>wifi</td><td>hunter2', j('<table header-row="true"><tr><td>Site</td><td>Password</td></tr><tr><td>wifi</td><td>', M), 1, '<table header-row="true"><tr><td>Site</td><td>Owner</td></tr><tr><td>wifi</td><td>hunter2'],
  ["html key-value rows with no header (both rules: the cell under the label goes too)", "<table><tr><td>Password</td><td>hunter2</td></tr><tr><td>User</td><td>bob</td></tr></table>", j("<table><tr><td>Password</td><td>", M, "</td></tr><tr><td>", M, "</td><td>bob</td></tr></table>"), 2, "<table><tr><td>Owner</td><td>Ann</td></tr><tr><td>User</td><td>bob</td></tr></table>"],
  // Red-team round 1, B2: a key/value table's first row is a label and its value, header or not.
  ["markdown key/value rows under a delimiter row", "| Password | hunter2 |\n| --- | --- |\n| User | bob |\n", j("| Password | ", M, " |\n| --- | --- |\n| ", M, " | bob |\n"), 2, "| Owner | Ann |\n| --- | --- |\n| User | bob |\n"],
  ["html header-row table of one key/value row", '<table header-row="true"><tr><td>Password</td><td>hunter2</td></tr></table>', j('<table header-row="true"><tr><td>Password</td><td>', M, "</td></tr></table>"), 1, '<table header-row="true"><tr><td>Owner</td><td>hunter2</td></tr></table>'],
  ["html th row of one label and its value", "<table><tr><th>Password</th><th>hunter2</th></tr></table>", j("<table><tr><th>Password</th><th>", M, "</th></tr></table>"), 1, "<table><tr><th>Owner</th><th>hunter2</th></tr></table>"],
  // Red-team round 1, S2: a cell left open ends at the end of its line.
  ["html cell left open ends at its line", "<td>Password</td><td>hunter2\nThe rest of the note.\n", j("<td>Password</td><td>", M, "\nThe rest of the note.\n"), 1, "<td>Owner</td><td>hunter2\nThe rest of the note.\n"],
  ["html cell left open after an earlier line", "Logins:\n<td>Password</td><td>hunter2\nThe rest.\n", j("Logins:\n<td>Password</td><td>", M, "\nThe rest.\n"), 1, "Logins:\n<td>Owner</td><td>hunter2\nThe rest.\n"],
  ["html cell closed by its own tag on a later line", "<td>Password</td><td>\nhunter2\n</td>", j("<td>Password</td><td>\n", M, "\n</td>"), 1, "<td>Owner</td><td>\nhunter2\n</td>"],
  // Red-team round 1, B3 (orchestrator's ruling): a key named by the word before it.
  ["a wifi key in a table", "| Wifi key | hunter2 |\n", j("| Wifi key | ", M, " |\n"), 1, "| Key | Value |\n| --- | --- |\n| color | blue |\n"],
  ["a license key in html cells", "<td>License key</td><td>ABCD-1234</td>", j("<td>License key</td><td>", M, "</td>"), 1, "<td>Key</td><td>ABCD-1234</td>"],
  ["a wifi key on a line", "Wifi key: hunter2\n", j("Wifi key: ", M, "\n"), 1, "Keyboard: hunter2\n"],
  // No clear separator, or a short label.
  ["a dash between label and value", "Password - hunter2\n", j("Password - ", M, "\n"), 1, "Password - see the vault\n"],
  ["an en dash between label and value", "Password – hunter2\n", j("Password – ", M, "\n"), 1, "Password – see the vault\n"],
  ["PW as a label", "PW: hunter2\n", j("PW: ", M, "\n"), 1, "PWA: hunter2\n"],
  ["pass as a label", "wifi pass: hunter2\n", j("wifi pass: ", M, "\n"), 1, "wifi passes: 3\n"],
  ["is and a colon", "The wifi password is: S3cret!\n", j("The wifi password is: ", M, "!\n"), 1, "The wifi password is: unknown\n"],
  ["two blank lines before the value", "Password:\n\n\nhunter2\n", j("Password:\n\n\n", M, "\n"), 1, "Password:\n\n\nNext section\n"],
  // Several words.
  ["a password of several words", "Password: correct horse battery staple\n", j("Password: ", M, "\n"), 1, "Password policy: correct horse battery staple\n"],
  ["several words in a table cell stop at the cell's edge", "| Password: correct horse | note |\n", j("| Password: ", M, " | note |\n"), 1, "| Password policy: correct horse | note |\n"],
  // Names with digits or an all-capitals suffix.
  ["a label with a digit after it", "PASSWORD2=hunter2\n", j("PASSWORD2=", M, "\n"), 1, "PASSWORD2 must be set\n"],
  ["DB_PASS", "DB_PASS=hunter2\n", j("DB_PASS=", M, "\n"), 1, "DB_PASS must be set\n"],
  ["pg_pass", "pg_pass=hunter2\n", j("pg_pass=", M, "\n"), 1, "pg_bypass=hunter2\n"],
  ["a key label with an all-capitals suffix", j("SECRET_KEY_BASE=", HEX32, "\n"), j("SECRET_KEY_BASE=", M, "\n"), 1, "SECRET_KEY_BASE=short\n"],
  ["an all-capitals label after an all-capitals prefix", "DBPASSWORD=hunter2xyz\n", j("DBPASSWORD=", M, "\n"), 1, "SPIN=1234\n"],
  ["a label after a digit", "db2password: hunter2xyz\n", j("db2password: ", M, "\n"), 1, "db2pin: 1234\n"],
  ["a label after a leading digit", "9password: hunter2xyz\n", j("9password: ", M, "\n"), 1, "9pin: 1234\n"],
  // T-0053 round 4, S1: a word ending like a label never hides the real label after it.
  ["Spin, then the password label on the next line", "Spin:\nPassword: hunter2xyz\n", j("Spin:\nPassword: ", M, "\n"), 1, "Spin:\n1234\n"],
  ["Hairpin, then the password label on the same line", "Hairpin: Password: hunter2xyz\n", j("Hairpin: Password: ", M, "\n"), 1, "Hairpin: 4321\n"],
  ["Linchpin, then the password label on the next line", "Linchpin:\nPassword: hunter2xyz\n", j("Linchpin:\nPassword: ", M, "\n"), 1, "Linchpin:\n1234\n"],
  ["Spin, then an equals label", "Spin: password=hunter2xyz\n", j("Spin: password=", M, "\n"), 1, "Spin: 1234\n"],
  // T-0053 round 4, S2: one code per paragraph.
  ["one recovery code per paragraph", "## Backup codes\n\nabcd-1234\n\nefgh-5678\n", j("## Backup codes\n\n", M, "\n\n", M, "\n"), 2, "## Order codes\n\nabcd-1234\n\nefgh-5678\n"],
  ["recovery codes in list paragraphs", "## Backup codes\n\n- abcd-1234\n\n- efgh-5678\n\n- ijkl-9012\n", j("## Backup codes\n\n- ", M, "\n\n- ", M, "\n\n- ", M, "\n"), 3, "## Order codes\n\n- abcd-1234\n\n- efgh-5678\n\n- ijkl-9012\n"],
  ["recovery codes in a fence split by a blank line", "Recovery codes:\n\n```\nabcd-1234\n\nefgh-5678\n```\n", j("Recovery codes:\n\n```\n", M, "\n\n", M, "\n```\n"), 2, "Order codes:\n\n```\nabcd-1234\n\nefgh-5678\n```\n"],
  // T-0053 round 2, S-1 and S-2: the frontmatter, and a note whose frontmatter does not parse.
  ["recovery codes on a frontmatter title line", FRONT("title: Backup codes 8f3k-29dk 1a2b-3c4d"), FRONT(j("title: Backup codes ", M, " ", M)), 2, FRONT("link: https://www.notion.so/Backup-codes-2f1c03fd217f8000a1b2c3d4e5f60718")],
  ["recovery codes on comment lines below a frontmatter value naming them", FRONT("title: Backup codes\r\n# abcd-1234\r\n# efgh-5678"), FRONT(j("title: Backup codes\r\n# ", M, "\r\n# ", M)), 2, FRONT("title: Order codes\r\n# abcd-1234\r\n# efgh-5678")],
  ["recovery codes on their own lines in a frontmatter, which then does not parse", FRONT("title: Backup codes\r\nabcd-1234\r\nefgh-5678"), FRONT(j("title: Backup codes\r\n", M, "\r\n", M)), 2, FRONT("title: Order codes\r\nabcd-1234\r\nefgh-5678")],
  // Red-team round 1, S1: in a frontmatter only values change, so the note still parses.
  ["a password in a frontmatter title", FRONT("title: Wifi password: hunter2"), FRONT(j("title: Wifi password: ", M)), 1, FRONT("title: Wifi password:")],
  ["html cells in a frontmatter title", "---\nsource: notion\nsource_id: p-1\ntitle: <td>Password</td><td>x\n---\nbody text\n", j("---\nsource: notion\nsource_id: p-1\ntitle: <td>Password</td><td>", M, "\n---\nbody text\n"), 1, "---\nsource: notion\nsource_id: p-1\ntitle: <td>Owner</td><td>x\n---\nbody text\n"],
  ["a tab after a frontmatter key", FRONT("author:\tPassword: hunter2"), FRONT(j("author:\tPassword: ", M)), 1, FRONT("author:\tPassword:")],
  ["a password in a frontmatter comment", FRONT("# password: hunter2"), FRONT(j("# password: ", M)), 1, FRONT("# password policy")],
  ["recovery codes on a frontmatter line of a note with no source id", "---\r\nsource: notion\r\ntitle: Backup codes 8f3k-29dk 1a2b-3c4d\r\n---\r\nbody\r\n", j("---\r\nsource: notion\r\ntitle: Backup codes ", M, " ", M, "\r\n---\r\nbody\r\n"), 2, "---\r\nsource: notion\r\ntitle: Order codes 8f3k-29dk 1a2b-3c4d\r\n---\r\nbody\r\n"],
  ["a password in a frontmatter after a comment holding a lone carriage return", "---\nsource: notion\nsource_id: p-1\n# x\ry\ntitle: Wifi password: hunter2\n---\nbody\n", j("---\nsource: notion\nsource_id: p-1\n# x\ry\ntitle: Wifi password: ", M, "\n---\nbody\n"), 1, "---\nsource: notion\nsource_id: p-1\n# x\ry\ntitle: Wifi password:\nauthor: bob\n---\nbody\n"],
  // Red-team round 2, S3 (orchestrator's ruling, option a): one trailing "?" and one bracketed qualifier of up to 40 characters.
  ["a label cell with a bracketed qualifier", "| Password (wifi) | hunter2 |\n", j("| Password (wifi) | ", M, " |\n"), 1, "| Password policy (wifi) | strong |\n"],
  ["a label cell with a square-bracketed qualifier", "| PIN [card] | 1234 |\n", j("| PIN [card] | ", M, " |\n"), 1, "| PIN [card] [old] | 1234 |\n"],
  ["a label cell ending in a question mark", "| Password? | hunter2 |\n", j("| Password? | ", M, " |\n"), 1, "| Password policy? | strong |\n"],
  ["a label cell with a qualifier and a question mark", "| Password (wifi)? | hunter2 |\n", j("| Password (wifi)? | ", M, " |\n"), 1, "| Password (wifi)?? | hunter2 |\n"],
  ["an html label cell with a bracketed qualifier", "<td>Password (old)</td><td>hunter2</td>\n", j("<td>Password (old)</td><td>", M, "</td>\n"), 1, "<td>Password policy (old)</td><td>strong</td>\n"],
  ["a label cell with a qualifier of 40 characters", j("| Password (", "a".repeat(40), ") | hunter2 |\n"), j("| Password (", "a".repeat(40), ") | ", M, " |\n"), 1, j("| Password (", "a".repeat(41), ") | hunter2 |\n")],
  ["a label cell with one qualifier", "| Password (wifi) | hunter2 |\n", j("| Password (wifi) | ", M, " |\n"), 1, "| Password (wifi) (old) | hunter2 |\n"],
  ["a label cell with an unnested qualifier", "| Password (wifi) | hunter2 |\n", j("| Password (wifi) | ", M, " |\n"), 1, "| Password (old) list) | hunter2 |\n"],
  ["recovery codes inside a frontmatter that does not parse", "---\nnot frontmatter\nRecovery codes: 1234-5678\n9999-0000\n---\nmore", j("---\nnot frontmatter\nRecovery codes: ", M, "\n", M, "\n---\nmore"), 2, "---\nnot frontmatter\nOrder codes: 1234-5678\n9999-0000\n---\nmore"],
];

describe("redactText on layouts T-0053 missed (GTH-13, BT-2/T-0072)", () => {
  it.each(LAYOUTS)("replaces the secret in the layout: %s", (_layout, input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  it.each(LAYOUTS)("leaves the near-miss of the layout byte-identical: %s", (_layout, _input, _output, _count, nearMiss) => {
    expect(redactText(nearMiss)).toEqual({ text: nearMiss, count: 0 });
  });

  // Red-team round 1, S1 (orchestrator's ruling): the parse guard is a backstop whose refused
  // population must be empty. Every arm and near-miss, flattened into a title, stays a valid note.
  const S1_INPUTS = [
    "---\nsource: notion\nsource_id: p-1\ntitle: <td>Password</td><td>x\n---\nbody text\n",
    "---\nsource: notion\ntitle: Wifi pass:\nsource_id: p-1\n---\n",
    "---\nsource: notion\nsource_id: p-1\ntitle: Wifi password:\n---\nbody\n",
    // Red-team round 2, S2: a lone carriage return the note reader keeps inside a comment line.
    "---\nsource: notion\nsource_id: p-1\n# x\ry\ntitle: Wifi password:\nauthor: bob\n---\nbody\n",
  ];
  const POPULATION = [
    ...[...ARMS.map(([, input]) => input), ...NEAR_MISSES.map(([, input]) => input), ...LAYOUTS.flatMap(([, input, , , nearMiss]) => [input, nearMiss])].map(
      (text) => FRONT(j("title: ", text.replace(/\r\n|[\r\n]/g, " "))),
    ),
    ...S1_INPUTS,
  ];

  it("keeps every note of the population parsing before it is redacted (the population's control)", () => {
    expect(POPULATION.filter((note) => !parseRawNote(note).ok)).toEqual([]);
  });

  it("keeps every arm, near-miss and measured layout a valid note after the pass, so the parse guard never fires", () => {
    expect(POPULATION.filter((note) => { const done = redactNoteText(note); return done === null || !parseRawNote(done.text).ok; })).toEqual([]);
  });

  it("leaves the measured round-1 S1 notes byte-identical when they hold no password", () => {
    expect(S1_INPUTS.slice(1).map((note) => redactText(note))).toEqual(S1_INPUTS.slice(1).map((note) => ({ text: note, count: 0 })));
  });

  it("refuses a pass that would make a parsing note stop parsing (a synthetic redactor fault)", () => {
    const corrupt = () => ({ text: "no frontmatter left", count: 1 });
    expect(redactNoteText(FRONT("title: x"), corrupt)).toBeNull();
  });

  it("keeps a pass over a note that did not parse before it, whatever the result", () => {
    const corrupt = () => ({ text: "no frontmatter left", count: 1 });
    expect(redactNoteText("no frontmatter\n", corrupt)).toEqual({ text: "no frontmatter left", count: 1 });
  });

  it("leaves a body row shorter than the header alone", () => {
    const input = "| Site | Password |\n|---|---|\n| wifi\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("leaves a lower-case word after a label alone (only capital words after an underscore extend it)", () => {
    const input = "password_hint: my dog\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it.each([
    ...["password", "passwd", "pwd", "passcode", "passphrase", "pass", "pw", "pin", "seed phrase", "recovery phrase", "wifi key", "wi-fi key", "license key", "licence key", "product key", "encryption key", "access key"].map(
      (label) => [label, j(label, ": hunter2xyz\n"), j(label, ": ", M, "\n")],
    ),
    // Written with no separator too, where the label's last word alone would not start a label.
    ...["api key", "apikey", "secret access key", "secret key", "secretkey", "client secret", "clientsecret", "private key", "privatekey", "access token", "accesstoken", "auth token", "refresh token", "token", "secret"].map(
      (label) => [label, j(label, ": ", fill(24), "\n"), j(label, ": ", M, "\n")],
    ),
  ])("replaces the value after the label %s", (_label, input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  // Red-team round 2, B1: a label written as a frontmatter key (a label with a space, as a comment); the key never changes.
  it.each([
    ...["password", "passwd", "pwd", "passcode", "passphrase", "pass", "pw", "pin", "wifi_key", "wi-fi_key", "license_key", "licence_key", "product_key", "encryption_key", "access_key", "wifi_password", "db_password"].map(
      (key) => [key, FRONT(j(key, ": hunter2xyz")), FRONT(j(key, ": ", M))],
    ),
    ...["# seed phrase:", "# recovery phrase:"].map((key) => [key, FRONT(j(key, " hunter2xyz")), FRONT(j(key, " ", M))]),
    ...["api_key", "apikey", "secret_access_key", "secret_key", "secretkey", "client_secret", "clientsecret", "private_key", "privatekey", "access_token", "accesstoken", "auth_token", "refresh_token", "token", "secret"].map(
      (key) => [key, FRONT(j(key, ": ", fill(24))), FRONT(j(key, ": ", M))],
    ),
  ])("replaces the value of a frontmatter line labelled by its key %s", (_key, input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  it("keeps the quotes of a quoted frontmatter value labelled by its key", () => {
    expect(redactText(FRONT('db_password: "hunter2"'))).toEqual({ text: FRONT(j('db_password: "', M, '"')), count: 1 });
  });

  it("replaces the value of the shortest frontmatter line that can hold a password", () => {
    expect(redactText(FRONT("pw: 1"))).toEqual({ text: FRONT(j("pw: ", M)), count: 1 });
  });

  // Orchestrator's ruling on red-team round 2 (option b): the reader accepts any key, so a secret written as the key is replaced by one it accepts.
  it.each([
    ["github-token", j("ghp_", fill(36))],
    ["aws-key-id", "AKIAABCDEFGHIJKLMNOP"],
    ["slack-token", j("xoxb-", fill(30))],
  ])("replaces a %s written as a frontmatter key with a key the reader accepts", (_shape, key) => {
    const done = redactText(FRONT(j(key, ": Password: hunter2")));
    expect([done, parseRawNote(done.text).ok]).toEqual([{ text: FRONT(j("secret_removed: Password: ", M)), count: 2 }, true]);
  });

  it("refuses a note holding two secrets written as frontmatter keys, whose replacement key would repeat", () => {
    expect(redactNoteText(FRONT(j("ghp_", fill(36), ": a\r\nAKIAABCDEFGHIJKLMNOP: b")))).toBeNull();
  });

  it("stops taking paragraphs after a recovery-code list at the first paragraph holding another word", () => {
    const input = "## Backup codes\n\nabcd-1234\n\nNote efgh-5678\n";
    expect(redactText(input)).toEqual({ text: j("## Backup codes\n\n", M, "\n\nNote efgh-5678\n"), count: 1 });
  });

  it("takes a code paragraph only when the whole paragraph is codes", () => {
    const input = "## Backup codes\n\nabcd-1234\n\nefgh-5678\nNote 9999-0000\n";
    expect(redactText(input)).toEqual({ text: j("## Backup codes\n\n", M, "\n\nefgh-5678\nNote 9999-0000\n"), count: 1 });
  });

  it("replaces the header cell right of a label cell under a delimiter row (orchestrator RT1 ruling: accepted over-redaction)", () => {
    const input = "| Password | Token |\n| --- | --- |\n| hunter2 | abc |\n";
    expect(redactText(input)).toEqual({ text: j("| Password | ", M, " |\n| --- | --- |\n| ", M, " | ", M, " |\n"), count: 3 });
  });

  it("changes nothing when the table cells already hold only markers", () => {
    const input = j("| Password | ", M, " |\n", "<td>Password</td><td>", M, "</td>\n<td>Password</td><td><b>", M, "</b></td>\n");
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("leaves an empty cell beside a label cell alone", () => {
    const input = "| Password |  |\n<td>Password</td><td> </td>\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("keeps the frontmatter's other lines when a frontmatter line holds codes", () => {
    const note = FRONT("title: Backup codes 8f3k-29dk").replace("source: notion", "date: 2026-11-30T10:00:00.000Z");
    expect(redactText(note).text).toBe(note.replace("8f3k-29dk", M));
  });
});

// ---------------------------------------------------------------------------------------------
// BT-2/T-0078: each flood's speed is checked by how its time grows with the note, not by the clock.

/** A flood built at any size in characters; at MAX_NOTE_BYTES each is the note the older 500 ms checks timed. */
type Flood = [string, (size: number) => string];

/**
 * The most a flood's time may grow when its note grows 8 times. A pass that reads the text a fixed
 * number of times grows about 8 times (measured on macOS: 6.3 to 12.8, and at most 23.1 with four test
 * runs sharing the machine). A rescan alone grows 64 times, but it adds to the flood's own linear work,
 * so the check fails only when the rescan is large beside that work: on a heavy flood, a rescan costing
 * less than about 3 times the flood's linear time at full size can pass (red-team round 1, S2).
 */
const MOST_GROWTH = 24;
/** Tries at a step before its growth counts; each size keeps the fastest time it has taken. */
const GROWTH_TRIES = 10;
/** A first step whose smaller time is below this is too short to time, so it cannot end the check early. */
const SHORTEST_TIMED_MS = 1;
/** The test runner's own limit for one flood's check: the tries of a slow machine fit inside it. */
const GROWTH_TEST_MS = 60_000;

/** The three sizes a growth check times: each is 8 times the one before. */
const growthSizes = (size: number) => [size / 64, size / 8, size];

/**
 * How a call's time grows from 1/64 to 1/8 of `size`, then from 1/8 to all of it: a sentence naming
 * a step that grows more than MOST_GROWTH, or null. Each size keeps the fastest of its runs, and the
 * two sizes of a step run in turn, so a slow or busy machine slows both alike. The first step only
 * ends the check early, before a call at full size that would take minutes.
 */
function growthProblem(
  run: (text: string) => unknown,
  make: (size: number) => string,
  size: number = MAX_NOTE_BYTES,
  /** Replaced only by a test, to make every call take 0 ms. */
  now: () => number = () => performance.now(),
): string | null {
  const sizes = growthSizes(size);
  const notes = sizes.map(make);
  // An untimed first call, so the first timed one does not include preparing the patterns.
  run(notes[0]);
  const fastest = sizes.map(() => Infinity);
  const time = (k: number) => {
    const started = now();
    run(notes[k]);
    fastest[k] = Math.min(fastest[k], now() - started);
  };
  for (const step of [0, 1]) {
    for (let tries = 0; tries < GROWTH_TRIES; tries += 1) {
      time(step);
      time(step + 1);
      if (fastest[step + 1] / fastest[step] <= MOST_GROWTH) break;
    }
    const growth = fastest[step + 1] / fastest[step];
    // Both sizes took 0 ms: too short to time. The first step then cannot end the check; the second
    // fails it, as an untimed step never counts as one that grew no faster than its note (red-team round 1, N1).
    if (Number.isNaN(growth)) {
      if (step === 0) continue;
      return `took 0 ms at both ${sizes[step]} and ${sizes[step + 1]} characters, too short to time: an untimed step never passes.`;
    }
    if (growth > MOST_GROWTH && (step === 1 || fastest[0] >= SHORTEST_TIMED_MS)) {
      return (
        `grew ${growth.toFixed(1)} times from ${sizes[step]} to ${sizes[step + 1]} characters ` +
        `(${fastest[step].toFixed(2)} ms to ${fastest[step + 1].toFixed(2)} ms), more than MOST_GROWTH (${MOST_GROWTH}): ` +
        "a pattern or scanner rescans the text. The wrong remedies are raising MOST_GROWTH and shrinking the floods."
      );
    }
  }
  return null;
}

/**
 * Two untimed calls at full size: a process's first large calls are slower while its memory grows.
 * The note is plain prose, never a flood, so a pattern that rescans a flood cannot hang the warm-up
 * before the growth check, which ends early on it.
 */
function warmUp(run: (text: string) => unknown): void {
  const note = "Plain words on a line of a note.\n".repeat(MAX_NOTE_BYTES / 33);
  run(note);
  run(note);
}

/**
 * Runs `act` with every shape replaced in the register by a recording copy, then puts each original
 * back; returns each call's shape name and text. A shape and its pattern are never written to: a
 * property added to a shared RegExp, even once deleted, leaves V8 on a slower path for every later
 * replace, so later growth checks would time code production never runs (red-team round 1, S1).
 */
function recordShapeCalls(act: () => void): Array<[string, string]> {
  const calls: Array<[string, string]> = [];
  const register = SECRET_SHAPES as SecretShape[];
  const originals = [...register];
  register.forEach((shape, index) => {
    if ("scan" in shape) {
      register[index] = { ...shape, scan: (text) => (calls.push([shape.name, text]), shape.scan(text)) };
    } else {
      const pattern = new RegExp(shape.pattern.source, shape.pattern.flags);
      Object.defineProperty(pattern, Symbol.replace, {
        value(this: RegExp, text: string, replacer: unknown) {
          calls.push([shape.name, text]);
          return Reflect.apply(RegExp.prototype[Symbol.replace], this, [text, replacer]) as string;
        },
      });
      register[index] = { ...shape, pattern };
    }
  });
  try {
    act();
  } finally {
    originals.forEach((shape, index) => (register[index] = shape));
  }
  return calls;
}

/** Whether the text lacks one of the named shape's needs, so the pre-check must skip the shape there. */
function lacksNeed(name: string, text: string): boolean {
  const shape = SECRET_SHAPES.find((each) => each.name === name);
  if (shape === undefined) throw new Error(`no shape named ${name}`);
  return shape.needs.some((need) => !need.test(text));
}

/**
 * A timed block's tests: its floods' controls, then one growth check per flood. If a growth check
 * fails, the wrong remedies are raising MOST_GROWTH and shrinking the floods: find the pattern or
 * scanner that rescans the text instead.
 */
function checkGrowth(run: (text: string) => unknown, floods: Flood[]): void {
  it("builds each flood 8 times longer at each size step (their control)", () => {
    // A flood that ignored its size would grow its time by nothing and pass the growth check.
    const steady = floods.filter(([, make]) => {
      const [small, middle, large] = growthSizes(MAX_NOTE_BYTES).map((size) => make(size).length);
      return [middle / small, large / middle].some((growth) => growth < 7.9 || growth > 9);
    });
    expect(steady.map(([name]) => name)).toEqual([]);
  });

  it("runs no shape on a flood missing one of its needs, so the pre-check skips them (BT-2/T-0074)", () => {
    const calls = recordShapeCalls(() => {
      for (const [, make] of floods) run(make(MAX_NOTE_BYTES / 64));
    });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter(([name, text]) => lacksNeed(name, text)).map(([name]) => name)).toEqual([]);
  });

  beforeAll(() => warmUp(run), GROWTH_TEST_MS);

  it.each(floods)("grows no faster than its note on %s", (_name, make) => {
    expect(growthProblem(run, make)).toBeNull();
  }, GROWTH_TEST_MS);
}

describe("growthProblem, the speed check by growth (GTH-13, BT-2/T-0078)", () => {
  // Stand-ins whose time grows as a known function of their text. Each returns what it read, so no
  // call can be dropped as unused.
  const readFromEvery = (stride: number) => (text: string) => {
    let sum = 0;
    for (let at = 0; at < text.length; at += stride) for (let i = at; i < text.length; i += 1) sum += text.charCodeAt(i);
    return sum;
  };
  const searchFromEvery = (stride: number) => (text: string) => {
    let found = 0;
    for (let at = 0; at < text.length; at += stride) found += text.indexOf("\u0000", at);
    return found;
  };
  const searchTimes = (times: number) => (text: string) => {
    let found = 0;
    for (let k = 0; k < times; k += 1) found += text.indexOf("\u0000");
    return found;
  };
  const letters = (size: number) => "a".repeat(size);

  it("ends the check at the first step on a call that rereads the text from every 32nd character", () => {
    expect(growthProblem(readFromEvery(32), letters)).toMatch(/^grew [0-9.]+ times from 16384 to 131072 characters /);
  }, GROWTH_TEST_MS);

  it("catches at the second step a call that rescans the text only above 1/8 of the size, naming the two wrong remedies", () => {
    const run = (text: string) => (text.length > MAX_NOTE_BYTES / 8 ? searchFromEvery(1024)(text) : searchTimes(1)(text));
    const problem = growthProblem(run, letters) ?? "";
    expect(problem).toMatch(/^grew [0-9.]+ times from 131072 to 1048576 characters /);
    expect([problem.includes("raising MOST_GROWTH"), problem.includes("shrinking the floods")]).toEqual([true, true]);
  }, GROWTH_TEST_MS);

  it("fails a step whose two sizes both took 0 ms, never passing it untimed", () => {
    // A clock that never moves: every step's growth is 0 / 0.
    expect(growthProblem(() => 0, letters, MAX_NOTE_BYTES, () => 0)).toBe(
      "took 0 ms at both 131072 and 1048576 characters, too short to time: an untimed step never passes.",
    );
  });

  it("does not end the check on a first step too short to time", () => {
    // Nothing at 1/64 of the size, then a linear call: the first step grows without bound in under 1 ms.
    const run = (text: string) => (text.length > MAX_NOTE_BYTES / 64 ? searchTimes(64)(text) : 0);
    expect(growthProblem(run, letters)).toBeNull();
  }, GROWTH_TEST_MS);

  it("records a shape's calls on a text holding its needs, and changes nothing it returns", () => {
    const input = j("pw: hunter2\n\n| Pin | 4521 |\n\nuse ", SENTINEL, "\n");
    let recorded: Redacted | null = null;
    const calls = recordShapeCalls(() => {
      recorded = redactText(input);
    });
    // A pattern shape and a scan shape each.
    expect(calls.map(([name]) => name)).toEqual(expect.arrayContaining(["password-label", "anthropic-key", "markdown-table"]));
    expect(recorded).toEqual(redactText(input));
    expect(redactText(input)).toEqual({ text: j("pw: ", M, "\n\n| Pin | ", M, " |\n\nuse ", M, "\n"), count: 3 });
  });

  it("never writes to a shape or its pattern while recording", () => {
    const originals = [...SECRET_SHAPES];
    const parts = originals.map((shape) => ("scan" in shape ? shape.scan : shape.pattern));
    const touched = (): string[] =>
      originals
        .filter((shape, index) => ("scan" in shape ? shape.scan : shape.pattern) !== parts[index] || ("pattern" in shape && Reflect.ownKeys(shape.pattern).length !== 1))
        .map((shape) => shape.name);
    let during: string[] = [];
    recordShapeCalls(() => {
      redactText("pw: hunter2\n");
      during = touched();
    });
    // A RegExp's only own key is lastIndex.
    expect(during).toEqual([]);
    expect(touched()).toEqual([]);
  });

  it("puts every original shape object back in the register after recording", () => {
    const originals = [...SECRET_SHAPES];
    recordShapeCalls(() => redactText("pw: hunter2\n"));
    expect(SECRET_SHAPES.filter((shape, index) => shape !== originals[index]).map((shape) => shape.name)).toEqual([]);
    expect(SECRET_SHAPES.length).toBe(originals.length);
  });

  it("finds a missing need only where a need is missing (lacksNeed's control)", () => {
    expect([lacksNeed("private-key", "plain words"), lacksNeed("private-key", PRIVATE_BLOCK)]).toEqual([true, false]);
  });
});

describe("redactText on a 1 MiB note shaped against a T-0072 layout (GTH-13)", () => {
  // Each new layout's trigger at the note size limit.
  const uniqueKeys = (value: string, count: number) => Array.from({ length: count }, (_, i) => j("k", String(i), ": ", value, "\n")).join("");
  // Red-team round 2, S1: frontmatters the note reader parses, so each line takes the frontmatter path.
  const FRONTMATTER_FLOODS: Flood[] = [
    ["many empty frontmatter comment lines", (n) => "---\nsource_id: x\n" + "#\n".repeat(n / 2 - 20) + "---\n"],
    ["many short frontmatter comment lines", (n) => "---\nsource_id: x\n" + "#abcd\n".repeat(n / 6 - 20) + "---\n"],
    ["many unique frontmatter keys", (n) => "---\nsource_id: x\n" + uniqueKeys("v", n / 9) + "---\n"],
    ["many unique frontmatter values holding a label", (n) => "---\nsource_id: x\n" + uniqueKeys("password: x", n / 20) + "---\n"],
  ];

  it("keeps every frontmatter flood a note the reader parses (their control)", () => {
    expect(FRONTMATTER_FLOODS.filter(([, make]) => !parseRawNote(make(MAX_NOTE_BYTES)).ok).map(([name]) => name)).toEqual([]);
  });

  const PATHOLOGICAL: Flood[] = [
    ["one line of label cells", (n) => "| password ".repeat(n / 11)],
    ["lines of label cells", (n) => "| password |\n".repeat(n / 13)],
    ["a header and delimiter over many rows", (n) => "| Site | Password |\n| --- | --- |\n" + "| a | b |\n".repeat(n / 10)],
    ["one line of pipes", (n) => "|".repeat(n) + "x"],
    ["a label cell with digits and no end", (n) => "| PASS" + "1".repeat(n) + "x |"],
    ["a label cell ending in spaces and colons", (n) => "| password" + " :".repeat(n / 2) + "x |"],
    ["a label cell of many question marks", (n) => "| password" + "?".repeat(n) + " | x |"],
    ["a label cell of many brackets", (n) => "| password " + "(".repeat(n) + ") | x |"],
    ["many label cells with qualifiers", (n) => "| password (a) ".repeat(n / 15) + "|"],
    ["repeated html label cells", (n) => "<td>password</td>".repeat(n / 17)],
    ["repeated unclosed cell tags", (n) => "<td ".repeat(n / 4)],
    ["repeated unclosed table tags", (n) => "<table".repeat(n / 6)],
    ["an html cell of spaces", (n) => "<td>password</td><td>" + " ".repeat(n) + "x"],
    ["a password label before many words", (n) => "password: " + "a ".repeat(n / 2)],
    ["a label with many digits and no separator", (n) => "PASSWORD" + "1".repeat(n) + "x"],
    ["a label with many suffix words and no separator", (n) => "PASSWORD" + "_A".repeat(n / 2) + "x"],
    ["repeated underscore labels with no separator", (n) => "_PIN".repeat(n / 4) + "x"],
    ["repeated underscore key labels with no separator", (n) => "_TOKEN".repeat(n / 6) + "x"],
    ["repeated underscore labels in a table cell", (n) => "| " + "_PIN".repeat(n / 4) + "x |"],
    ["repeated underscore key labels in a table cell", (n) => "| " + "_TOKEN".repeat(n / 6) + "x |"],
    ["many frontmatter comment lines under a recovery-code title", (n) => "---\nsource_id: x\ntitle: backup codes\n" + "# a1b2c\n".repeat(n / 8) + "---\n"],
    ...FRONTMATTER_FLOODS,
    ["many html cells left open", (n) => "<td>password</td><td>x".repeat(n / 22)],
    ["repeated words ending like a label", (n) => "Spin:".repeat(n / 5)],
    ["repeated labels over blank lines", (n) => "password:\n\n".repeat(n / 11)],
    ["repeated dashes after a label", (n) => "password - ".repeat(n / 11)],
    ["many code paragraphs under a recovery heading", (n) => "backup codes\n\n" + "abcd-1234\n\n".repeat(n / 11)],
    ["code-like words that never end a paragraph", (n) => "backup codes\n\nabcd-1234\n\n" + "1aaa-aaa,".repeat(n / 9) + "!"],
    ["a long run of letters and digits in a later paragraph", (n) => "backup codes\n\nabcd-1234\n\n" + "a1".repeat(n / 2) + "!"],
    ["a long code line that ends in a non-code", (n) => "backup codes\n\nabcd-1234\n\n" + "abcd-1234 ".repeat(n / 10) + "x"],
    ["a frontmatter line of codes", (n) => "---\nsource_id: x\ntitle: backup codes " + "1a2b ".repeat(n / 5) + "\n---\n"],
  ];

  checkGrowth(redactText, PATHOLOGICAL);
});

describe("redactText on a note an outsider shaped to be slow (GTH-13)", () => {
  // A note is at most MAX_NOTE_BYTES of text a page's author can shape. Each of these took seconds
  // to minutes at that size before the patterns were made linear (measured during T-0053).
  const PATHOLOGICAL: Flood[] = [
    ["repeated sk- prefixes", (n) => "sk-".repeat(n / 3)],
    ["repeated web-token heads", (n) => ("eyJ" + "a".repeat(20) + ".").repeat(n / 24)],
    ["repeated key BEGIN markers", (n) => "-----BEGIN PRIVATE KEY-----x".repeat(n / 28)],
    ["repeated key BEGIN lines", (n) => "-----BEGIN RSA PRIVATE KEY-----\n".repeat(n / 32)],
    ["repeated labels with no value", (n) => "password: token: ".repeat(n / 17)],
    ["a recovery label before one long word", (n) => "recovery codes " + "a".repeat(n)],
    ["an unclosed frontmatter of recovery labels", (n) => "---\n" + "recovery codes 1a2b\n".repeat(n / 20)],
    ["repeated labels glued to a word", (n) => "xpassword: ".repeat(n / 11)],
    ["a recovery label over blank lines", (n) => "recovery codes\n" + " \n".repeat(n / 2)],
    ["a code-like line under a recovery heading", (n) => "recovery codes\n\n" + "1aaa-aaa,".repeat(n / 9) + "!"],
    ["many recovery headings over code-like lines", (n) => "backup codes\n\n1a2b-c3d4 x\n\n".repeat(n / 28)],
  ];

  checkGrowth(redactText, PATHOLOGICAL);
});

// ---------------------------------------------------------------------------------------------
// The pass over a run folder.

const SOURCE = "notion";
const RUN = "20261201T224700Z-1a2b3c4d";
const SECRET_NOTE = j("---\nsource: notion\nsource_id: p-1\n---\n\nuse ", SENTINEL, " now\n");
const REDACTED_NOTE = j("---\nsource: notion\nsource_id: p-1\n---\n\nuse ", M, " now\n");
const CLEAN_NOTE = "---\nsource: notion\nsource_id: p-2\n---\n\nnothing secret\n";

let root: string;
let zaki: string;
let outside: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "zaki-t0053-redact-"));
  zaki = path.join(root, "zaki");
  outside = path.join(root, "outside");
  await mkdir(outside);
  folder = runFolderFor(zaki, SOURCE, RUN);
  await mkdir(folder, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

type Op = "writeFile" | "rename" | "unlink";

function store(over: Partial<StoreFs> = {}): RunsStoreDeps {
  return { zakiFolder: zaki, now: () => new Date("2026-12-01T22:50:00Z"), fs: { ...nodeStoreFs, ...over } };
}

/** A store whose writes are recorded, so a test can say no write happened. */
function recordingStore(ops: Op[]): RunsStoreDeps {
  return store({
    writeFile: (file, data) => (ops.push("writeFile"), nodeStoreFs.writeFile(file, data)),
    rename: (from, to) => (ops.push("rename"), nodeStoreFs.rename(from, to)),
    unlink: (file) => (ops.push("unlink"), nodeStoreFs.unlink(file)),
  });
}

const inRun = (name: string) => path.join(folder, name);
const put = (name: string, text: string | Buffer) => writeFile(inRun(name), text);
const text = (file: string) => readFile(file, "utf8");

describe("redactRunNotes (GTH-13)", () => {
  it("rewrites a note holding a secret with the marker in its place", async () => {
    await put("a.md", SECRET_NOTE);
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result, await text(inRun("a.md"))]).toEqual([{ removed: 1, unchecked: 0, folderProblem: null }, REDACTED_NOTE]);
  });

  it("writes through a temporary file renamed over the note, inside the run folder", async () => {
    await put("a.md", SECRET_NOTE);
    const seen: string[] = [];
    const real = await realpath(folder);
    await redactRunNotes(
      store({ rename: (from, to) => (seen.push(path.relative(real, from), path.relative(real, to)), nodeStoreFs.rename(from, to)) }),
      SOURCE,
      RUN,
    );
    expect(seen).toEqual(["a.md.tmp", "a.md"]);
  });

  // BT-2/T-0072 (T-0053 round 2, S-2): a note whose frontmatter does not parse fails the run, and
  // the file it leaves behind holds markers, not codes.
  it("rewrites a note whose frontmatter does not parse with the codes in it replaced", async () => {
    await put("a.md", "---\nnot frontmatter\nRecovery codes: 1234-5678\n9999-0000\n---\nmore\n");
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result, await text(inRun("a.md"))]).toEqual([
      { removed: 2, unchecked: 0, folderProblem: null },
      j("---\nnot frontmatter\nRecovery codes: ", M, "\n", M, "\n---\nmore\n"),
    ]);
  });

  // Red-team round 1, S1 (orchestrator's ruling): a pass that would leave a parsing note unparsable is
  // not kept; the note stays as it was and counts as unchecked, which fails the run naming the cause.
  it("counts a note unchecked and leaves it as it was when two secrets written as frontmatter keys would repeat the replacement key", async () => {
    const note = FRONT(j("ghp_", fill(36), ": a\r\nAKIAABCDEFGHIJKLMNOP: b"));
    await put("a.md", note);
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result, await text(inRun("a.md"))]).toEqual([{ removed: 0, unchecked: 1, folderProblem: null }, note]);
  });

  it("counts a note unchecked and leaves it as it was when the pass would stop it parsing (a synthetic redactor fault)", async () => {
    await put("a.md", SECRET_NOTE);
    const result = await redactRunNotes(store(), SOURCE, RUN, () => ({ text: "no frontmatter left", count: 1 }));
    expect([result, await text(inRun("a.md"))]).toEqual([{ removed: 0, unchecked: 1, folderProblem: null }, SECRET_NOTE]);
  });

  it("writes nothing when no note holds a secret", async () => {
    await put("a.md", CLEAN_NOTE);
    const ops: Op[] = [];
    const result = await redactRunNotes(recordingStore(ops), SOURCE, RUN);
    expect([result, ops, await text(inRun("a.md"))]).toEqual([{ removed: 0, unchecked: 0, folderProblem: null }, [], CLEAN_NOTE]);
  });

  it("keeps a leading byte-order mark when it rewrites a note", async () => {
    await put("a.md", "﻿" + SECRET_NOTE);
    await redactRunNotes(store(), SOURCE, RUN);
    expect(await readFile(inRun("a.md"))).toEqual(Buffer.from("﻿" + REDACTED_NOTE, "utf8"));
  });

  it("sums the replacements across notes and leaves the clean ones alone", async () => {
    await put("a.md", SECRET_NOTE);
    await put("b.md", SECRET_NOTE + "Password: hunter2\n");
    await put("c.md", CLEAN_NOTE);
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result.removed, result.unchecked, await text(inRun("c.md"))]).toEqual([3, 0, CLEAN_NOTE]);
  });

  it.each(["bad name.md", "CON.md", "x.txt", ".hidden.md", "a.md.tmp"])(
    "does not touch %s, which fails the note-name rule",
    async (name) => {
      await put(name, SECRET_NOTE);
      const result = await redactRunNotes(store(), SOURCE, RUN);
      expect([result, await text(inRun(name))]).toEqual([{ removed: 0, unchecked: 0, folderProblem: null }, SECRET_NOTE]);
    },
  );

  it("refuses a note with a second hard link and changes neither name", async () => {
    const other = path.join(outside, "other.md");
    await writeFile(other, SECRET_NOTE);
    await link(other, inRun("a.md"));
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result, await text(inRun("a.md")), await text(other)]).toEqual([
      { removed: 0, unchecked: 1, folderProblem: null },
      SECRET_NOTE,
      SECRET_NOTE,
    ]);
  });

  it("refuses a linked note and leaves the link and its target as they were on POSIX", async () => {
    if (!POSIX) return;
    const target = path.join(outside, "victim.md");
    await writeFile(target, SECRET_NOTE);
    await symlink(target, inRun("a.md"));
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result, await text(target), await readlink(inRun("a.md"))]).toEqual([
      { removed: 0, unchecked: 1, folderProblem: null },
      SECRET_NOTE,
      target,
    ]);
  });

  it("refuses a note linked to a sibling note and keeps it a link on POSIX", async () => {
    if (!POSIX) return;
    await put("a.md", SECRET_NOTE);
    await symlink(inRun("a.md"), inRun("b.md"));
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result, (await lstat(inRun("b.md"))).isSymbolicLink()]).toEqual([{ removed: 1, unchecked: 1, folderProblem: null }, true]);
  });

  it.each([
    ["is not a plain file, as on Windows where an open follows links", false, 1],
    ["has a second link", true, 2],
  ])("refuses a note the store's lstat says %s", async (_label, isFile, nlink) => {
    await put("a.md", SECRET_NOTE);
    const lstatFake: StoreFs["lstat"] = async (file) =>
      path.basename(file) === "a.md" ? { isFile: () => isFile, nlink } : nodeStoreFs.lstat(file);
    const result = await redactRunNotes(store({ lstat: lstatFake }), SOURCE, RUN);
    expect([result, await text(inRun("a.md"))]).toEqual([{ removed: 0, unchecked: 1, folderProblem: null }, SECRET_NOTE]);
  });

  it("refuses a note whose real path is not directly in the run folder", async () => {
    await put("a.md", SECRET_NOTE);
    const realpathFake: StoreFs["realpath"] = async (file) =>
      path.basename(file) === "a.md" ? path.join(outside, "a.md") : nodeStoreFs.realpath(file);
    const result = await redactRunNotes(store({ realpath: realpathFake }), SOURCE, RUN);
    expect([result, await text(inRun("a.md"))]).toEqual([{ removed: 0, unchecked: 1, folderProblem: null }, SECRET_NOTE]);
  });

  it.each([
    ["is not a plain file", { isFile: false, nlink: 1 }],
    ["has a second link", { isFile: true, nlink: 2 }],
  ])("refuses a note whose opened file %s, though lstat passed", async (_label, opened) => {
    await put("a.md", SECRET_NOTE);
    const readFake: StoreFs["readFileNoFollow"] = async (file, max) => ({ ...(await nodeStoreFs.readFileNoFollow(file, max)), ...opened });
    const result = await redactRunNotes(store({ readFileNoFollow: readFake }), SOURCE, RUN);
    expect([result, await text(inRun("a.md"))]).toEqual([{ removed: 0, unchecked: 1, folderProblem: null }, SECRET_NOTE]);
  });

  it("refuses a note larger than the note size limit and leaves it as it was", async () => {
    const big = SECRET_NOTE + "x".repeat(MAX_NOTE_BYTES);
    await put("a.md", big);
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result, (await text(inRun("a.md"))) === big]).toEqual([{ removed: 0, unchecked: 1, folderProblem: null }, true]);
  });

  it("rewrites a note exactly at the note size limit", async () => {
    const exact = SECRET_NOTE + "x".repeat(MAX_NOTE_BYTES - Buffer.byteLength(SECRET_NOTE));
    await put("a.md", exact);
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result.removed, result.unchecked]).toEqual([1, 0]);
  });

  it("refuses a note that is not UTF-8 and leaves its bytes as they were", async () => {
    const bytes = Buffer.concat([Buffer.from(SECRET_NOTE, "utf8"), Buffer.from([0xff, 0xfe])]);
    await put("a.md", bytes);
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result, await readFile(inRun("a.md"))]).toEqual([{ removed: 0, unchecked: 1, folderProblem: null }, bytes]);
  });

  it("refuses the whole folder and writes nothing when the source folder is a link on POSIX", async () => {
    if (!POSIX) return;
    const elsewhere = path.join(outside, "notion");
    await rm(path.join(zaki, "sources", SOURCE), { recursive: true });
    await mkdir(path.join(elsewhere, RUN), { recursive: true });
    await writeFile(path.join(elsewhere, RUN, "a.md"), SECRET_NOTE);
    await symlink(elsewhere, path.join(zaki, "sources", SOURCE));
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result.removed, result.unchecked, result.folderProblem !== null, await text(path.join(elsewhere, RUN, "a.md"))]).toEqual([
      0,
      0,
      true,
      SECRET_NOTE,
    ]);
  });

  it("does nothing and reports no problem when the run folder does not exist", async () => {
    await rm(folder, { recursive: true });
    expect(await redactRunNotes(store(), SOURCE, RUN)).toEqual({ removed: 0, unchecked: 0, folderProblem: null });
  });

  it("removes a planted temporary-file link rather than writing through it on POSIX", async () => {
    if (!POSIX) return;
    const victim = path.join(outside, "victim.md");
    await writeFile(victim, "victim\n");
    await put("a.md", SECRET_NOTE);
    await symlink(victim, inRun("a.md.tmp"));
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result.removed, await text(victim), await text(inRun("a.md"))]).toEqual([1, "victim\n", REDACTED_NOTE]);
  });

  it.each<Op>(["unlink", "writeFile", "rename"])(
    "leaves the note whole and counts it unchecked when its %s raises once",
    async (failing) => {
      await put("a.md", SECRET_NOTE);
      const fault = (op: Op) => (op === failing ? Promise.reject(Object.assign(new Error("one-shot " + SENTINEL), { code: "EIO" })) : null);
      const result = await redactRunNotes(
        store({
          unlink: (file) => fault("unlink") ?? nodeStoreFs.unlink(file),
          writeFile: (file, data) => fault("writeFile") ?? nodeStoreFs.writeFile(file, data),
          rename: (from, to) => fault("rename") ?? nodeStoreFs.rename(from, to),
        }),
        SOURCE,
        RUN,
      );
      expect([result, await text(inRun("a.md"))]).toEqual([{ removed: 0, unchecked: 1, folderProblem: null }, SECRET_NOTE]);
    },
  );

  it("counts a note unchecked and goes on to the next when reading it raises", async () => {
    await put("a.md", SECRET_NOTE);
    await put("b.md", SECRET_NOTE);
    const readFake: StoreFs["readFileNoFollow"] = async (file, max) =>
      path.basename(file) === "a.md" ? Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" })) : nodeStoreFs.readFileNoFollow(file, max);
    const result = await redactRunNotes(store({ readFileNoFollow: readFake }), SOURCE, RUN);
    expect([result, await text(inRun("b.md"))]).toEqual([{ removed: 1, unchecked: 1, folderProblem: null }, REDACTED_NOTE]);
  });

  it("reports no problem when the run folder path is a file, which holds no notes", async () => {
    await rm(folder, { recursive: true });
    await writeFile(folder, SECRET_NOTE);
    expect([await redactRunNotes(store(), SOURCE, RUN), await text(folder)]).toEqual([
      { removed: 0, unchecked: 0, folderProblem: null },
      SECRET_NOTE,
    ]);
  });

  it("reports a folder that cannot be listed by its error code, never its message", async () => {
    await put("a.md", SECRET_NOTE);
    const readdirFake: StoreFs["readdir"] = async () => Promise.reject(Object.assign(new Error("no " + SENTINEL), { code: "EACCES" }));
    const result = await redactRunNotes(store({ readdir: readdirFake }), SOURCE, RUN);
    expect([result.removed, result.unchecked, result.folderProblem]).toEqual([0, 0, "run folder unreadable: EACCES"]);
  });

  it("puts the secret in no part of its result when it removes one", async () => {
    await put("a.md", SECRET_NOTE);
    await put("b.md", SECRET_NOTE + "x".repeat(MAX_NOTE_BYTES));
    const result = await redactRunNotes(store(), SOURCE, RUN);
    expect([result.removed, result.unchecked, JSON.stringify(result).includes("SENTINEL")]).toEqual([1, 1, false]);
  });
});

// ---------------------------------------------------------------------------------------------
// BT-2/T-0073: layouts the T-0072 red-team found still open. Each row: [layout, arm input, arm
// output, replacements, near-miss that must stay byte-identical].
const LOCK = "\u{1F512}";
const CHECK = "✅";
const LINE_HEADER = (heading: string, value: string) => j("| Site | ", heading, " |\n|---|---|\n| wifi | ", value, " |\n");
const T0073_LAYOUTS: Array<[string, string, string, number, string]> = [
  // A password on the comment line after its label, inside a valid frontmatter (round 3, S1).
  ["frontmatter: a key with no value, then the password as a comment", FRONT("password:\r\n# hunter2xyz"), FRONT(j("password:\r\n# ", M)), 1, FRONT("password policy:\r\n# hunter2xyz")],
  ["frontmatter: a label comment, then the password as a comment", FRONT("# Password:\r\n# hunter2xyz"), FRONT(j("# Password:\r\n# ", M)), 1, FRONT("# Password policy:\r\n# hunter2xyz")],
  ["frontmatter: a value ending in a label, then the password as a comment", FRONT("title: Wifi password:\r\n# hunter2xyz"), FRONT(j("title: Wifi password:\r\n# ", M)), 1, FRONT("title: Wifi password\r\n# hunter2xyz")],
  ["frontmatter: one blank line between label and comment", FRONT("password:\r\n\r\n# hunter2xyz"), FRONT(j("password:\r\n\r\n# ", M)), 1, FRONT("password:\r\n\r\n# Notes")],
  ["frontmatter: an empty comment between label and comment", FRONT("password:\r\n#\r\n# hunter2xyz"), FRONT(j("password:\r\n#\r\n# ", M)), 1, FRONT("password:\r\n#\r\n# Notes")],
  ["frontmatter: a decorated label, then the password as a comment", FRONT("title: Password (wifi):\r\n# hunter2xyz"), FRONT(j("title: Password (wifi):\r\n# ", M)), 1, FRONT("title: Password (wifi) policy:\r\n# hunter2xyz")],
  ["frontmatter: a key label, then the key as a comment", FRONT(j("api_key:\r\n# ", fill(24))), FRONT(j("api_key:\r\n# ", M)), 1, FRONT("api_key:\r\n# short")],
  ["frontmatter: the shortest label key, then a one-letter comment", FRONT("pw:\r\n#x"), FRONT(j("pw:\r\n#", M)), 1, FRONT("pwd_hint:\r\n#x")],
  ["frontmatter: LF line endings", "---\nsource: notion\nsource_id: p-1\npassword:\n# hunter2xyz\n---\nbody\n", j("---\nsource: notion\nsource_id: p-1\npassword:\n# ", M, "\n---\nbody\n"), 1, "---\nsource: notion\nsource_id: p-1\npassword:\nauthor: hunter2xyz\n---\nbody\n"],
  // Decorated table header cells (round 3, S2): the column below is the secret.
  ["a header cell with a lock emoji", LINE_HEADER(j("Password ", LOCK), "hunter2"), LINE_HEADER(j("Password ", LOCK), M), 1, LINE_HEADER(j("Password hint ", LOCK), "the dog")],
  ["a header cell with a check mark", LINE_HEADER(j("Password ", CHECK), "hunter2"), LINE_HEADER(j("Password ", CHECK), M), 1, LINE_HEADER(j("Password hint ", CHECK), "the dog")],
  ["a header cell with a number", LINE_HEADER("Password 1", "hunter2"), LINE_HEADER("Password 1", M), 1, LINE_HEADER("Password 1234", "hunter2")],
  ["a header cell with a hash number", LINE_HEADER("Password #2", "hunter2"), LINE_HEADER("Password #2", M), 1, LINE_HEADER("Password #2 hint", "the dog")],
  ["a header cell ending in a full stop", LINE_HEADER("Password.", "hunter2"), LINE_HEADER("Password.", M), 1, LINE_HEADER("Password hint.", "the dog")],
  ["a header cell ending in a dash", LINE_HEADER("Password -", "hunter2"), LINE_HEADER("Password -", M), 1, LINE_HEADER("Password hint -", "the dog")],
  ["a header cell written as a link", LINE_HEADER("[Password](https://x.example/p)", "hunter2"), LINE_HEADER("[Password](https://x.example/p)", M), 1, LINE_HEADER("[Password hint](https://x.example/p)", "the dog")],
  ["a label cell with a lock emoji in a row", j("| Password ", LOCK, " | hunter2 |\n"), j("| Password ", LOCK, " | ", M, " |\n"), 1, j("| Passport ", LOCK, " | X1234 |\n")],
  ["an html label cell with a number", "<td>Password 1</td><td>hunter2</td>", j("<td>Password 1</td><td>", M, "</td>"), 1, "<td>Passport 1</td><td>X1234</td>"],
  ["a label cell ending in a full-width colon", "| Password： | hunter2 |\n", j("| Password： | ", M, " |\n"), 1, "| Passport： | X1234 |\n"],
  // Decorated labels on a line (round 3, S2).
  ["a line label with a bracketed qualifier", "Password (wifi): hunter2\n", j("Password (wifi): ", M, "\n"), 1, "Password (wifi) policy: strong\n"],
  ["a line label after a word, with a qualifier", "Wifi Password (home): hunter2\n", j("Wifi Password (home): ", M, "\n"), 1, "Wifi Password (home) hint: the dog\n"],
  ["a line label with a number", "Password 1: hunter2\n", j("Password 1: ", M, "\n"), 1, "Password 2025 audit: done\n"],
  ["a line label with a hash number", "Password #2: hunter2\n", j("Password #2: ", M, "\n"), 1, "Password #2 hint: the dog\n"],
  ["a line label with a lock emoji", j("Password ", LOCK, ": hunter2\n"), j("Password ", LOCK, ": ", M, "\n"), 1, j("Password ", LOCK, " policy: strong\n")],
  ["a line label with a check mark", j("Password ", CHECK, ": hunter2\n"), j("Password ", CHECK, ": ", M, "\n"), 1, j("Password ", CHECK, " policy: strong\n")],
  ["a line label for something", "Password for wifi: hunter2\n", j("Password for wifi: ", M, "\n"), 1, "Password forms: 3\n"],
  ["a line label written as a link with a long target", j("[Password](https://x.example/", "p".repeat(300), "): hunter2\n"), j("[Password](https://x.example/", "p".repeat(300), "): ", M, "\n"), 1, j("[Password policy](https://x.example/", "p".repeat(300), "): strong\n")],
  ["a line label written as a link", "[Password](https://x.example/p): hunter2\n", j("[Password](https://x.example/p): ", M, "\n"), 1, "[Password policy](https://x.example/p): strong\n"],
  ["a decorated label with the value below a blank line", "Password (wifi):\n\nhunter2\n", j("Password (wifi):\n\n", M, "\n"), 1, "Password (wifi):\n\nNext section\n"],
  // PIN code.
  ["PIN code on a line", "PIN code: 1234\n", j("PIN code: ", M, "\n"), 1, "PIN codes: 3\n"],
  ["PIN code in a table", "| PIN code | 1234 |\n", j("| PIN code | ", M, " |\n"), 1, "| PIN codes | 3 |\n"],
  ["pin_code as a frontmatter key", FRONT("pin_code: 1234"), FRONT(j("pin_code: ", M)), 1, FRONT("pin_codes: 3")],
  // "is -" (the T-0072 lane's own finding).
  ["is and a dash", "The guest password is - Tr0ub4dor\n", j("The guest password is - ", M, "\n"), 1, "The guest password is - required\n"],
  ["is and an en dash", "The password is – Tr0ub4dor\n", j("The password is – ", M, "\n"), 1, "The password is – unknown\n"],
  // Nits: an html label cell ending in a colon, an empty cell between, a full-width colon.
  ["an html label cell ending in a colon, its value cell on the next line", "<td>Password:</td>\n<td>hunter2</td>", j("<td>Password:</td>\n<td>", M, "</td>"), 1, "<td>Owner:</td>\n<td>hunter2</td>"],
  ["an html label cell ending in a colon, in a one-line row", "<tr><td>Password:</td><td>hunter2</td></tr>", j("<tr><td>Password:</td><td>", M, "</td></tr>"), 1, "<tr><td>Owner:</td><td>hunter2</td></tr>"],
  ["an empty markdown cell between label and value", "| Password | | hunter2 |\n", j("| Password | | ", M, " |\n"), 1, "| Owner | | hunter2 |\n"],
  ["an empty html cell between label and value", "<td>Password</td><td></td><td>hunter2</td>", j("<td>Password</td><td></td><td>", M, "</td>"), 1, "<td>Owner</td><td></td><td>hunter2</td>"],
  ["a full-width colon on a line", "Password：hunter2\n", j("Password：", M, "\n"), 1, "Password policy：strong\n"],
  ["is and a full-width colon", "The password is： S3cret!\n", j("The password is： ", M, "!\n"), 1, "The password is： unknown\n"],
];

// Each separate piece of a T-0073 rule, one arm each: [piece, input, output, replacements].
const VS16 = "\u2714\uFE0F";
const ZWJ_EMOJI = "\u{1F468}\u200D\u{1F4BB}";
const T0073_EDGES: Array<[string, string, string, number]> = [
  ["frontmatter carry over two blank lines", FRONT("password:\r\n\r\n#\r\n# hunter2xyz"), FRONT(j("password:\r\n\r\n#\r\n# ", M)), 1],
  ["frontmatter carry after an equals sign", FRONT("# password=\r\n# hunter2xyz"), FRONT(j("# password=\r\n# ", M)), 1],
  ["frontmatter carry after a bold label", FRONT("# **Password:**\r\n# hunter2xyz"), FRONT(j("# **Password:**\r\n# ", M)), 1],
  ["frontmatter carry after an underscored label", FRONT("# __Password:__\r\n# hunter2xyz"), FRONT(j("# __Password:__\r\n# ", M)), 1],
  ["frontmatter carry after a full-width colon", FRONT("# password\uFF1A\r\n# hunter2xyz"), FRONT(j("# password\uFF1A\r\n# ", M)), 1],
  ["frontmatter carry after a key with a trailing space", FRONT("password: \r\n# hunter2xyz"), FRONT(j("password: \r\n# ", M)), 1],
  ["a line label with a square-bracketed qualifier", "Password [wifi]: hunter2\n", j("Password [wifi]: ", M, "\n"), 1],
  ["a line label with a qualifier of 40 characters", j("Password (", "a".repeat(40), "): hunter2\n"), j("Password (", "a".repeat(40), "): ", M, "\n"), 1],
  ["a line label with an emoji and a variation selector", j("Password ", VS16, ": hunter2\n"), j("Password ", VS16, ": ", M, "\n"), 1],
  ["a header cell with an emoji and a variation selector", LINE_HEADER(j("Password ", VS16), "hunter2"), LINE_HEADER(j("Password ", VS16), M), 1],
  ["a line label with a symbol below U+2600", "Password \u25B6: hunter2\n", j("Password \u25B6: ", M, "\n"), 1],
  ["a header cell with a symbol below U+2600", LINE_HEADER("Password \u25B6", "hunter2"), LINE_HEADER("Password \u25B6", M), 1],
  ["a header cell with a joined emoji", LINE_HEADER(j("Password ", ZWJ_EMOJI), "hunter2"), LINE_HEADER(j("Password ", ZWJ_EMOJI), M), 1],
  ["a dash label in an html cell before its value cell", "<td>Password - </td><td>hunter2</td>", j("<td>Password - </td><td>", M, "</td>"), 1],
  ["a label and value in one html cell with a space before its end tag", "<td>Password: hunter2 </td>", j("<td>Password: ", M, " </td>"), 1],
  ["an upper-case html label cell ending in a colon", "<TD>Password:</TD>\n<TD>hunter2</TD>", j("<TD>Password:</TD>\n<TD>", M, "</TD>"), 1],
];
const T0073_EDGE_MISSES: Array<[string, string]> = [
  ["a line label with a qualifier of 41 characters", j("Password (", "a".repeat(41), "): hunter2\n")],
  ["a header cell with a number of four digits", LINE_HEADER("Password 1234", "hunter2")],
];

describe("redactText on layouts T-0072 left open (GTH-13, BT-2/T-0073)", () => {
  it.each(T0073_EDGES)("replaces the secret in the T-0073 edge: %s", (_piece, input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  it.each(T0073_EDGE_MISSES)("leaves the T-0073 edge near-miss byte-identical: %s", (_piece, input) => {
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it.each(T0073_LAYOUTS)("replaces the secret in the layout: %s", (_layout, input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  it.each(T0073_LAYOUTS)("leaves the near-miss of the layout byte-identical: %s", (_layout, _input, _output, _count, nearMiss) => {
    expect(redactText(nearMiss)).toEqual({ text: nearMiss, count: 0 });
  });

  // The parse guard's refused population stays empty (standing ruling): every T-0073 arm and near-miss,
  // as written and flattened into a frontmatter title.
  const POPULATION_T0073 = [
    ...T0073_LAYOUTS.flatMap(([, input, , , nearMiss]) => [input, nearMiss]),
    ...T0073_EDGES.map(([, input]) => input),
    ...T0073_EDGE_MISSES.map(([, input]) => input),
  ].flatMap((text) => [
    text,
    FRONT(j("title: ", text.replace(/\r\n|[\r\n]/g, " "))),
  ]);
  const VALID_T0073 = POPULATION_T0073.filter((note) => parseRawNote(note).ok);

  it("holds valid notes among the T-0073 population (the population's control)", () => {
    expect(VALID_T0073.length).toBeGreaterThanOrEqual(T0073_LAYOUTS.length * 2);
  });

  it("keeps every valid note of the T-0073 population valid after the pass, so the parse guard never fires", () => {
    expect(VALID_T0073.filter((note) => { const done = redactNoteText(note); return done === null || !parseRawNote(done.text).ok; })).toEqual([]);
  });

  // Orchestrator's constraint 1: a decorated label's emoji is never split in the output.
  it("keeps a decorated label's emoji byte-identical in the result", () => {
    const done = redactText(j("Password ", LOCK, ": hunter2 and | Password ", LOCK, " | hunter2 |\n"));
    expect(done.text.split(LOCK).length - 1).toBe(2);
  });

  // Orchestrator's constraint 2: the empty-cell skip never crosses into the next row.
  it("stops the empty-cell skip at the end of the row", () => {
    const input = "| Site | x |\n| Password | |\n| Owner | y |\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("keeps x below a first-row label with an empty cell; the column rule, not the skip, removes Site under the label column", () => {
    expect(redactText("| Password | |\n| Site | x |\n")).toEqual({ text: j("| Password | |\n| ", M, " | x |\n"), count: 1 });
  });

  it("ends the frontmatter carry at a key line", () => {
    const input = FRONT("password:\r\nauthor: hunter2xyz\r\n# hunter2xyz");
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("ends the frontmatter carry at a key line after a label that is not alone on its line", () => {
    const input = FRONT("title: Wifi password:\r\nauthor: bob\r\n# hunter2xyz");
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("ends the frontmatter carry after two blank lines", () => {
    const input = FRONT("password:\r\n\r\n#\r\n\r\n# hunter2xyz");
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("carries the label to the next comment only", () => {
    const input = FRONT("password:\r\n# hunter2xyz\r\n# hunter3xyz");
    expect(redactText(input)).toEqual({ text: FRONT(j("password:\r\n# ", M, "\r\n# hunter3xyz")), count: 1 });
  });

  it("removes a prose comment after a frontmatter label (O1, accepted over-redaction)", () => {
    expect(redactText(FRONT("password:\r\n# see the vault"))).toEqual({ text: FRONT(j("password:\r\n# ", M)), count: 1 });
  });

  it("removes the column of a numbered label cell (O2, accepted over-redaction)", () => {
    expect(redactText("| Pin 3 | red |\n")).toEqual({ text: j("| Pin 3 | ", M, " |\n"), count: 1 });
  });

  it("removes the value after a for-phrase label (O3, accepted over-redaction)", () => {
    expect(redactText("The password for the router: unknown\n")).toEqual({ text: j("The password for the router: ", M, "\n"), count: 1 });
  });

  it("removes the cell after an empty cell beside a label cell (O5, accepted over-redaction)", () => {
    expect(redactText("| Password | | Site |\n")).toEqual({ text: j("| Password | | ", M, " |\n"), count: 1 });
  });

  it("leaves an empty cell under a label column alone", () => {
    const input = "| Site | Password |\n|---|---|\n| wifi |  |\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("carries only a label that ends its line, not one followed by its value", () => {
    expect(redactText(FRONT("title: Password: abc\r\n# note"))).toEqual({ text: FRONT(j("title: Password: ", M, "\r\n# note")), count: 1 });
  });

  it("leaves a line label with a four-digit number alone (a limit)", () => {
    const input = "Password 2025: changed\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  it("removes the column of a label cell with a number after a hyphen (accepted over-redaction)", () => {
    expect(redactText(LINE_HEADER("Password-2", "hunter2"))).toEqual({ text: LINE_HEADER("Password-2", M), count: 1 });
  });

  it("keeps a comment that is only a label below a label, and removes the value below it", () => {
    expect(redactText(FRONT("password:\r\n# Password:\r\n# hunter2xyz"))).toEqual({ text: FRONT(j("password:\r\n# Password:\r\n# ", M)), count: 1 });
  });

  it("carries past a comment that holds a value before a label, removing the value and then the next comment", () => {
    expect(redactText(FRONT("password:\r\n# hunter2xyz password:\r\n# x"))).toEqual({ text: FRONT(j("password:\r\n# ", M, "\r\n# ", M)), count: 2 });
  });

  // Red-team round 1, S2 (orchestrator's ruling): a label line written in YAML quotes still carries. Only the
  // comment line is pinned here: the label line's own pass is an older, separately filed behaviour.
  it.each([
    ["double", 'title: "Wifi password:"'],
    ["single", "title: 'Wifi password:'"],
  ])("removes the comment below a label line in %s quotes, and the note still parses", (_quotes, labelLine) => {
    const done = redactText(FRONT(j(labelLine, "\r\n# hunter2xyz")));
    expect([done.text.split("\r\n")[4], done.text.includes("hunter2xyz"), parseRawNote(done.text).ok]).toEqual([j("# ", M), false, true]);
  });

  it("removes the key below a key label line in quotes", () => {
    const done = redactText(FRONT(j('title: "api key:"\r\n# ', fill(24))));
    expect([done.text.split("\r\n")[4], parseRawNote(done.text).ok]).toEqual([j("# ", M), true]);
  });

  it("leaves the comment below a quoted label with no separator alone", () => {
    const input = FRONT('title: "Wifi password"\r\n# hunter2xyz');
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  // Red-team round 1, S3 (orchestrator's ruling, option b): a number decoration is never part of a clock time.
  it.each(["We pass 10:30 tomorrow at the gate\n", "Bus pass 7:45 departure\n", "Pin 9\uFF1A15 meeting\n"])("leaves a clock time after a label alone: %s", (input) => {
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  // Red-team round 1, Nit 4 (orchestrator's ruling): "is:" and then a dash.
  it("replaces the value after is, a colon and a dash", () => {
    expect(redactText("The password is: - Tr0ub4dor\n")).toEqual({ text: j("The password is: - ", M, "\n"), count: 1 });
  });

  it("leaves a plain word after is, a colon and a dash alone", () => {
    const input = "The password is: - required\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  // Red-team round 2, S1 (orchestrator's ruling): a carried comment below a recovery-code label still loses its codes.
  it.each([
    [FRONT("title: Backup codes for the API token:\r\n# 1234-5678\r\n# 2345-6789"), FRONT(j("title: Backup codes for the API token:\r\n# ", M, "\r\n# ", M)), 2],
    [FRONT("title: Recovery codes secret:\r\n# ABCD-1234 EFGH-5678"), FRONT(j("title: Recovery codes secret:\r\n# ", M, " ", M)), 2],
  ])("replaces every code on carried comments below a recovery-code label ending in a key label: %s", (input, output, count) => {
    expect(redactText(input)).toEqual({ text: output, count });
  });

  it("leaves a code-like comment below a key label with no recovery wording alone", () => {
    const input = FRONT("title: API token:\r\n# 1234-5678");
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  // Red-team round 2, S3 (orchestrator's ruling): other spellings of the dash, and a no-break space after it.
  it.each([
    ["The password is -- Tr0ub4dor\n", j("The password is -- ", M, "\n")],
    ["The password is \u2212 Tr0ub4dor\n", j("The password is \u2212 ", M, "\n")],
    ["The password is \u2013\u00a0Tr0ub4dor\n", j("The password is \u2013\u00a0", M, "\n")],
    ["Password -- Tr0ub4dor\n", j("Password -- ", M, "\n")],
    ["Password \u2212 Tr0ub4dor\n", j("Password \u2212 ", M, "\n")],
    ["Password -\u00a0Tr0ub4dor\n", j("Password -\u00a0", M, "\n")],
  ])("replaces the value after a dash written another way: %s", (input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  it.each(["The password is -- required\n", "Password \u2212 see the vault\n", "Password -\u00a0unknown\n", "Password --- Tr0ub4dor\n"])("leaves a plain word or a rule after a dash alone: %s", (input) => {
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });

  // Red-team round 2, S4 (orchestrator's ruling): an empty cell written as &nbsp; or <br>.
  it.each([
    ["<td>Password</td><td>&nbsp;</td><td>hunter2</td>", j("<td>Password</td><td>&nbsp;</td><td>", M, "</td>")],
    ["<td>Password</td><td><br></td><td>hunter2</td>", j("<td>Password</td><td><br></td><td>", M, "</td>")],
    ["<td>Password</td><td>&#160;</td><td>hunter2</td>", j("<td>Password</td><td>&#160;</td><td>", M, "</td>")],
    ["| Password | <br> | hunter2 |\n", j("| Password | <br> | ", M, " |\n")],
    ["| Password | &nbsp; | hunter2 |\n", j("| Password | &nbsp; | ", M, " |\n")],
  ])("skips an empty cell written as markup: %s", (input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  // Red-team round 3, Blocker 1: a value cell that is one angle-bracket token, or hides in a tag, is a value, not empty markup.
  it.each([
    ["| Password | <hunter2> |\n", j("| Password | ", M, " |\n")],
    ["<td>Password</td><td><hunter2></td>", j("<td>Password</td><td>", M, "</td>")],
    ["<tr><td>Password</td><td><x9$Lq2></td></tr>", j("<tr><td>Password</td><td>", M, "</td></tr>")],
    ["| Password | <span title=\"hunter2\"></span> |\n", j("| Password | ", M, " |\n")],
    ["| Password | <Tr0ub4dor!> | Site |\n", j("| Password | ", M, " | Site |\n")],
  ])("takes a cell of markup that is not empty markup as the value: %s", (input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  // Red-team round 3 rulings: the hex spelling of the no-break space, entities in any case, and empty markup still skipped.
  it.each([
    ["| Password | &#xA0; | hunter2 |\n", j("| Password | &#xA0; | ", M, " |\n")],
    ["| Password | &NBSP; | hunter2 |\n", j("| Password | &NBSP; | ", M, " |\n")],
    ["<td>Password</td><td><p><br></p></td><td>hunter2</td>", j("<td>Password</td><td><p><br></p></td><td>", M, "</td>")],
    ["<td>Password</td><td><span></span></td><td>hunter2</td>", j("<td>Password</td><td><span></span></td><td>", M, "</td>")],
    ["<td>Password</td><td><DIV></DIV></td><td>hunter2</td>", j("<td>Password</td><td><DIV></DIV></td><td>", M, "</td>")],
    ["| Password | <br/> | hunter2 |\n", j("| Password | <br/> | ", M, " |\n")],
    ["| Password | <br > | hunter2 |\n", j("| Password | <br > | ", M, " |\n")],
  ])("still skips a cell of empty markup: %s", (input, output) => {
    expect(redactText(input)).toEqual({ text: output, count: 1 });
  });

  it("still takes a cell of text beside the label as the value, not the cell after it", () => {
    expect(redactText("<td>Password</td><td>&nbsp;x</td><td>Site</td>")).toEqual({ text: j("<td>Password</td><td>", M, "</td><td>Site</td>"), count: 1 });
  });

  // Red-team round 2, Nit 5: the three-digit edge of a number after a label cell.
  it("removes the column of a label cell with a three-digit number", () => {
    expect(redactText(LINE_HEADER("Password 100", "hunter2"))).toEqual({ text: LINE_HEADER("Password 100", M), count: 1 });
  });

  it("leaves a for-phrase of four words alone (a limit)", () => {
    const input = "Password for the home guest wifi: hunter2\n";
    expect(redactText(input)).toEqual({ text: input, count: 0 });
  });
});

describe("redactText on a 1 MiB note shaped against a T-0073 trigger (GTH-13)", () => {
  // Each new trigger at the note size limit.
  const carryKeys = (count: number) => Array.from({ length: count }, (_, i) => j("p", String(i), "_password:\n# hunter2\n")).join("");
  const FRONTMATTER_FLOODS: Flood[] = [
    ["many label keys each with a comment below", (n) => "---\nsource_id: x\n" + carryKeys(n / 24) + "---\n"],
    ["many label comments in a row", (n) => "---\nsource_id: x\n" + "# pw:\n".repeat(n / 6 - 20) + "---\n"],
    ["many label comments over empty comments", (n) => "---\nsource_id: x\n" + "# pw:\n#\n#\n".repeat(n / 10 - 20) + "---\n"],
    ["a label comment before a long comment", (n) => "---\nsource_id: x\n# pw:\n# " + "a ".repeat(n / 2 - 40) + "\n---\n"],
    ["a frontmatter comment of a label and many spaces", (n) => "---\nsource_id: x\n# pw:" + " ".repeat(n - 40) + "x\n---\n"],
    ["a label comment over many blank lines before a comment", (n) => "---\nsource_id: x\n# pw:\n" + "\n".repeat(n - 40) + "# x\n---\n"],
    ["many label-only comments of five bytes (red-team round 1, S1)", (n) => "---\nsource_id: x\n" + "#pw:\n".repeat(Math.floor((n - 30) / 5)) + "---\n"],
    ["many label comments with a word before the label", (n) => "---\nsource_id: x\n" + "#a pw:\n".repeat(n / 7 - 20) + "---\n"],
    ["a label comment over many empty comments before a comment", (n) => "---\nsource_id: x\n# pw:\n" + "#\n".repeat(n / 2 - 40) + "# x\n---\n"],
  ];

  it("keeps every T-0073 frontmatter flood a note the reader parses (their control)", () => {
    expect(FRONTMATTER_FLOODS.filter(([, make]) => !parseRawNote(make(MAX_NOTE_BYTES)).ok).map(([name]) => name)).toEqual([]);
  });

  const PATHOLOGICAL: Flood[] = [
    ...FRONTMATTER_FLOODS,
    ["repeated labels before an open bracket", (n) => "password (".repeat(n / 10)],
    ["a label before an unclosed qualifier", (n) => "password (" + "a".repeat(n)],
    ["repeated for-phrases", (n) => "password for ".repeat(n / 13)],
    ["a for-phrase before many words", (n) => "password for " + "a ".repeat(n / 2)],
    ["repeated emoji labels", (n) => j("password ", LOCK).repeat(n / 11)],
    ["repeated numbered labels", (n) => "password #1 ".repeat(n / 12)],
    ["repeated link labels", (n) => "[password](".repeat(n / 11)],
    ["a link label before a long target", (n) => "[password](" + "x".repeat(n)],
    ["repeated is-dash phrases", (n) => "password is - ".repeat(n / 14)],
    ["repeated full-width colons", (n) => "password：".repeat(n / 9)],
    ["repeated values at cell tags", (n) => "password: </td>".repeat(n / 15)],
    ["a label before many words and cell tags", (n) => "password: " + "a </td> ".repeat(n / 8)],
    ["repeated PIN code labels", (n) => "pin code ".repeat(n / 9)],
    ["repeated decorated label cells", (n) => j("| password ", LOCK, " ").repeat(n / 13) + "|"],
    ["repeated numbered label cells", (n) => "| password #1 ".repeat(n / 14) + "|"],
    ["repeated link label cells", (n) => "| [password](x) ".repeat(n / 16) + "|"],
    ["a label cell of many decorations", (n) => "| password" + " .".repeat(n / 2) + " | x |"],
    ["a label cell of many numbers", (n) => "| password" + " 1".repeat(n / 2) + " | x |"],
    ["a label cell of many link openings", (n) => "| [password](" + "[".repeat(n) + " | x |"],
    ["a label cell before many empty cells", (n) => "| password " + "| ".repeat(n / 2) + "| x |"],
    ["repeated label cells and empty cells", (n) => "| password | ".repeat(n / 13) + "|"],
    ["html label cells before many empty cells", (n) => "<td>password</td>" + "<td></td>".repeat(n / 9) + "<td>x</td>"],
  ];

  // Timed through redactNoteText, the call production makes: the pass and the parse guard (red-team round 1, S1).
  checkGrowth(redactNoteText, PATHOLOGICAL);
});

// ---------------------------------------------------------------------------------------------
// BT-2/T-0074: the pre-check that lets a shape skip text it cannot change, and the "for" phrase.

describe("SECRET_SHAPES pre-checks (GTH-13, BT-2/T-0074)", () => {
  it("gives every shape at least one need, none of them global or sticky", () => {
    // A global or sticky need keeps its lastIndex between texts, so it would skip matches.
    const bad = SECRET_SHAPES.filter((shape) => shape.needs.length === 0 || shape.needs.some((need) => need.global || need.sticky));
    expect(bad.map((shape) => shape.name)).toEqual([]);
  });

  // One row per alternative of every need: text the shape must still change with only that alternative present.
  const ALTERNATIVES: Array<[string, string, string]> = [
    ["private-key", j("-----BEGIN ", "PRIVATE KEY-----\n", KEY_BODY, "\n-----END ", "PRIVATE KEY-----"), M],
    ["url-password", j("ftp://u:", "p4ss", "@host"), j("ftp://u:", M, "@host")],
    // Red-team round 3, N2: a user name starting with a capital or a digit.
    ["url-password", j("ftp://", "U:", "p4ss", "@host"), j("ftp://U:", M, "@host")],
    ["url-password", j("ftp://", "7u:", "p4ss", "@host"), j("ftp://7u:", M, "@host")],
    ["jwt", JWT, M],
    ["anthropic-key", j("sk", "-ant-", fill(24)), M],
    ["openai-key", j("sk", "-", fill(24)), M],
    ...["o", "u", "s", "r"].map((letter): [string, string, string] => ["github-token", j("gh", letter, "_", fill(36)), M]),
    ["github-pat", j("github", "_pat_", fill(24)), M],
    ["gitlab-token", j("gl", "pat-", fill(20)), M],
    ...["a", "p", "o", "s", "r"].map((letter): [string, string, string] => ["slack-token", j("xo", "x", letter, "-1234567890"), M]),
    ["aws-key-id", j("AS", "IA", "Q7X2M4P9L3K8R5T1"), M],
    ["google-api-key", j("AI", "za", fill(35)), M],
    ["stripe-key", j("r", "k_test_", fill(16)), M],
    ["stripe-key", j("s", "k_test_", fill(16)), M],
    ["notion-secret", j("sec", "ret_", fill(43)), M],
    ["notion-token", j("nt", "n_", fill(40)), M],
    ["npm-token", j("np", "m_", fill(36)), M],
    ["bearer", j("bearer ", fill(24)), j("bearer ", M)],
    ["bearer", j("Basic ", fill(24)), j("Basic ", M)],
    ["bearer", j("basic\t", fill(24)), j("basic\t", M)],
    ["markdown-table", "| Pin | 4521 |\n", j("| Pin | ", M, " |\n")],
    // A label cell's letters (every label holds a p, k or t) after a pipe, or before a line's first pipe.
    ["markdown-table", "| pin | 4521 |\n", j("| pin | ", M, " |\n")],
    ["markdown-table", "| PIN | 4521 |\n", j("| PIN | ", M, " |\n")],
    ["markdown-table", "| wifi key | abc |\n", j("| wifi key | ", M, " |\n")],
    ["markdown-table", "| WIFI KEY | abc |\n", j("| WIFI KEY | ", M, " |\n")],
    ["markdown-table", "| secret | abc |\n", j("| secret | ", M, " |\n")],
    ["markdown-table", "| SECRET | abc |\n", j("| SECRET | ", M, " |\n")],
    ["markdown-table", "Pin | 4521\n", j("Pin | ", M, "\n")],
    ["markdown-table", "note\nPin | 4521\n", j("note\nPin | ", M, "\n")],
    // A cell to change: after the label's pipe past empty cells, or a column under a label on the next lines.
    ["markdown-table", "| Pin | | 4521 |\n", j("| Pin | | ", M, " |\n")],
    ["markdown-table", "| Pin |\t| 4521 |\n", j("| Pin |\t| ", M, " |\n")],
    ["markdown-table", "| Pin |\n| --- |\n| 4521 |\n", j("| Pin |\n| --- |\n| ", M, " |\n")],
    ["markdown-table", "| Pin |\r\n| 4521 |\r\n", j("| Pin |\r\n| ", M, " |\r\n")],
    ["markdown-table", "Pin |\n4521 |\n", j("Pin |\n", M, " |\n")],
    ["markdown-table", "note\nPin |\n4521 |\n", j("note\nPin |\n", M, " |\n")],
    ["html-table", "<TD>Pin</TD><TD>4521</TD>", j("<TD>Pin</TD><TD>", M, "</TD>")],
    ["html-table", "<th>Pin</th><th>4521</th>", j("<th>Pin</th><th>", M, "</th>")],
    ["password-label", "Passcode: 9876\n", j("Passcode: ", M, "\n")],
    ["password-label", "pw=x1y2\n", j("pw=", M, "\n")],
    ["password-label", "PIN\uff1a4521\n", j("PIN\uff1a", M, "\n")],
    ["password-label", "seed phrase: alpha beta\n", j("seed phrase: ", M, "\n")],
    ["password-label", "wifi key: hunter2\n", j("wifi key: ", M, "\n")],
    ["password-is", "my pw is Tr0ub4dor\n", j("my pw is ", M, "\n")],
    ["password-is", "my pw\tis Tr0ub4dor\n", j("my pw\tis ", M, "\n")],
    ["password-is", "the PIN IS 4521x\n", j("the PIN IS ", M, "\n")],
    ["password-is", "the pin was 4521x\n", j("the pin was ", M, "\n")],
    ["password-is", "the PIN WAS 4521x\n", j("the PIN WAS ", M, "\n")],
    ...["-", "\u2013", "\u2014", "\u2212"].map((dash): [string, string, string] => ["password-is", j("password ", dash, " x1y2\n"), j("password ", dash, " ", M, "\n")]),
    ["password-below", "pw:\n\nx1y2\n", j("pw:\n\n", M, "\n")],
    ["password-below", "pw:\r\n\r\nx1y2\r\n", j("pw:\r\n\r\n", M, "\r\n")],
    ["password-below", "pw:\n \nx1y2\n", j("pw:\n \n", M, "\n")],
    ["password-below", "pw:\n\t\nx1y2\n", j("pw:\n\t\n", M, "\n")],
    ["key-label", j("api_key = ", fill(24)), j("api_key = ", M)],
    ["key-label", j("client_secret: ", fill(20)), j("client_secret: ", M)],
    ["key-label", j("Token: ", fill(20)), j("Token: ", M)],
    ["key-label", j("Token: ", fill(16)), j("Token: ", M)],
    ["key-label", "Token: a_b.c/d+e=f-g123", j("Token: ", M)],
    ["recovery-codes", "RECOVERY CODES:\n- 1a2b3-c4d5e\n", j("RECOVERY CODES:\n- ", M, "\n")],
    ["recovery-codes", "backup-code: 1a2b3c\n", j("backup-code: ", M, "\n")],
  ];

  it("names only shapes in the register", () => {
    const names = new Set(SECRET_SHAPES.map((shape) => shape.name));
    expect(ALTERNATIVES.filter(([name]) => !names.has(name)).map(([name]) => name)).toEqual([]);
  });

  it.each(ALTERNATIVES)("%s still changes %j", (_name, input, expected) => {
    expect(redactText(input).text).toBe(expected);
  });
});

describe("redactText on a for-phrase label (GTH-13, BT-2/T-0074)", () => {
  // A for-phrase word never holds a colon, so the phrase ends at the first colon after its words, a
  // clock time's included, and everything after it is the value. A clock-time guard was tried and
  // removed (orchestrator's binding fallback after red-team round 3): each version kept a real password.
  // Accepted over-redaction: a time after a for-phrase loses its minutes and the rest of its line.
  const REMOVED: Array<[string, string]> = [
    ["Password for wifi: x\n", j("Password for wifi: ", M, "\n")],
    ["Pass for wifi: hunter2\n", j("Pass for wifi: ", M, "\n")],
    ["Wifi pass for guests: hunter2\n", j("Wifi pass for guests: ", M, "\n")],
    ["Password for wifi:12345678\n", j("Password for wifi:", M, "\n")],
    ["PIN for door 2:4521\n", j("PIN for door 2:", M, "\n")],
    ["PIN for door 2\uff1a4521\n", j("PIN for door 2\uff1a", M, "\n")],
    // Values after a clock time, each kept by a version of the guard (red-team rounds 2 and 3).
    ["Password for 10:30 meeting: hunter2\n", j("Password for 10:", M, "\n")],
    ["pw for 10:30=hunter2\n", j("pw for 10:", M, "\n")],
    ["Password for vault 1:59#Tr0ub4dor\n", j("Password for vault 1:", M, "\n")],
    ["PIN for door 2:45-9981\n", j("PIN for door 2:", M, "\n")],
    ["Password for wifi 1:23 hunter2\n", j("Password for wifi 1:", M, "\n")],
    // Accepted over-redaction: a clock time, and prose after "pass for" (orchestrator's ruling R1).
    ["Booked a day pass for 10:30 at the museum.\n", j("Booked a day pass for 10:", M, "\n")],
    ["boarding pass for the 9:15 flight\n", j("boarding pass for the 9:", M, "\n")],
    ["Pass for Saturday 14:00 confirmed\n", j("Pass for Saturday 14:", M, "\n")],
    [FRONT("title: Pass for the 9:15 train"), FRONT(j("title: Pass for the 9:", M))],
    ["Pass for review: Anna\n", j("Pass for review: ", M, "\n")],
  ];

  it.each(REMOVED)("removes the value in %j", (input, expected) => {
    expect(redactNoteText(input)).toEqual({ text: expected, count: 1 });
  });
});

describe("redactText on a 1 MiB note of short frontmatter lines (GTH-13, BT-2/T-0074)", () => {
  // If a growth check fails, find the shape that runs on a line its needs should have skipped.
  const carryAfterKey = (count: number) => Array.from({ length: count }, (_, i) => j("a", String(i), ": pw:\n#x\n")).join("");
  const FLOODS: Flood[] = [
    ["many label comments each over a short comment", (n) => "---\nsource_id: x\n" + "#.pw:\n#b\n".repeat(Math.floor(n / 9) - 20) + "---\n"],
    ["many keys ending in a label each over a short comment", (n) => "---\nsource_id: x\n" + carryAfterKey(n / 16) + "---\n"],
    ["many short label comments with a value", (n) => "---\nsource_id: x\n" + "#pw:x\n".repeat(n / 6 - 20) + "---\n"],
    ["many short label comments with an equals sign", (n) => "---\nsource_id: x\n" + "#pw=x\n".repeat(n / 6 - 20) + "---\n"],
    // Red-team round 1, S3: short comments holding a table character under a label comment.
    ["many label comments each over a comment holding an angle bracket", (n) => "---\nsource_id: x\n" + "#.pw:\n#<\n".repeat(Math.floor(n / 9) - 20) + "---\n"],
    ["many label comments each over a comment holding a cell", (n) => "---\nsource_id: x\n" + "#pw:\n#|a|\n".repeat(Math.floor(n / 10) - 20) + "---\n"],
    ["many label comments each over a comment holding a cell tag", (n) => "---\nsource_id: x\n" + "#pw:\n#<td>\n".repeat(Math.floor(n / 11) - 20) + "---\n"],
    ["many label comments each over a word and an angle bracket", (n) => "---\nsource_id: x\n" + "#.pw:\n#b<\n".repeat(Math.floor(n / 10) - 20) + "---\n"],
    // Red-team round 2, S1: short comments mixing a pipe and a label.
    ["many comments of a pipe before a label", (n) => "---\nsource_id: x\n" + "#|pw:\n".repeat(n / 6 - 20) + "---\n"],
    ["many comments of a label before a pipe and its separator", (n) => "---\nsource_id: x\n" + "#pw|:\n".repeat(n / 6 - 20) + "---\n"],
    ["many label comments ending in a pipe and a letter", (n) => "---\nsource_id: x\n" + "#pw:|t\n".repeat(Math.floor(n / 7) - 20) + "---\n"],
    // Red-team round 3, S1: a label after a pipe, a blank line, then a pipe before a letter.
    ["many pipe-label comments over a blank line and a pipe-letter comment", (n) => "---\nsource_id: x\n" + "#|pw:\n\n#|t\n".repeat(Math.floor(n / 11) - 20) + "---\n"],
    ["many pipe-label comments over a blank line and a pipe-k comment", (n) => "---\nsource_id: x\n" + "#|pw:\n\n#|k\n".repeat(Math.floor(n / 11) - 20) + "---\n"],
    ["many pipe-label comments over a blank line and a closed cell", (n) => "---\nsource_id: x\n" + "#|pw:\n\n#|t|\n".repeat(Math.floor(n / 12) - 20) + "---\n"],
    ["many pipe-label comments over two blank lines and a pipe-letter comment", (n) => "---\nsource_id: x\n" + "#|pw:\n\n\n#|t\n".repeat(Math.floor(n / 12) - 20) + "---\n"],
    // Red-team round 4, N2.
    ["many pipe-label comments over a closed cell and a letter", (n) => "---\nsource_id: x\n" + "#|pw:\n#|t|x\n".repeat(Math.floor(n / 12) - 20) + "---\n"],
    ["many label comments ending in a space over a lone pipe", (n) => "---\nsource_id: x\n" + "#pw: \n#|\n".repeat(Math.floor(n / 9) - 20) + "---\n"],
  ];

  it("keeps every flood a note the reader parses near 1 MiB (their control)", () => {
    expect(FLOODS.filter(([, make]) => !parseRawNote(make(MAX_NOTE_BYTES)).ok || make(MAX_NOTE_BYTES).length < MAX_NOTE_BYTES * 0.9).map(([name]) => name)).toEqual([]);
  });

  // Timed through redactNoteText, the call production makes; one test per flood (red-team round 4, B1).
  checkGrowth(redactNoteText, FLOODS);
});

describe("redactText on a pathological note holding what each skipped shape needs (GTH-13, BT-2/T-0074)", () => {
  // The older pathological notes lack a separator or "://", so the pre-check now skips the shape they
  // were built against. Each note here holds that need, so the shape's own pattern still runs over it.
  const NEEDS_HELD: Flood[] = [
    ["repeated for-phrases before a colon", (n) => "password for ".repeat(n / 13) + ":"],
    ["a for-phrase before many words and a colon", (n) => "password for " + "a ".repeat(n / 2) + ":"],
    ["a long run of letters before a scheme separator", (n) => "a".repeat(n) + "://"],
  ];

  checkGrowth(redactNoteText, NEEDS_HELD);
});
