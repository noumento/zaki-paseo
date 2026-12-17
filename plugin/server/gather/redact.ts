// Secrets out of a run's notes (BT-2/T-0053: GTH-13, NFR-7 (PRD)). The gather skill asks the session
// to redact, but what a session says it did is never trusted (AGT-4), so the plugin replaces every
// match of a fixed list of secret shapes itself, in each note directly in the run folder, before the
// notes are counted. Only the secret's value is replaced; its label stays. Nothing here returns,
// logs or throws the text it matched.
//
// Import cycle, known and safe: runs-store -> redact -> notes-read -> runs-store (and redact ->
// runs-store). Every imported binding is used only inside functions, never while a module loads.
import path from "node:path";
import { isValidNoteFileName, SECRET_MARKER } from "../../shared/gather";
import { isDirectChild, resolveRunFolder } from "../notes-read";
import { writeWhole, type RunsStoreDeps } from "../runs-store";
import { errorCode, MAX_NOTE_BYTES, parseRawNote, RAW_NOTE_LINE, splitRawNote } from "./notes";

export interface Redacted {
  text: string;
  /** How many secrets were replaced. */
  count: number;
}

/** A shape found by one pattern. */
export interface PatternShape {
  name: string;
  /** Patterns any text this shape changes matches, each one; text missing one is skipped (BT-2/T-0074). */
  needs: readonly RegExp[];
  /** A global pattern; `replace` gets the whole match and its groups. */
  pattern: RegExp;
  /** The text to put in place of the match, or null to keep it as it is. */
  replace(match: string, groups: string[]): string | null;
}

/** A shape found by reading the text's structure (a table), in one pass. */
export interface ScanShape {
  name: string;
  /** As PatternShape's. */
  needs: readonly RegExp[];
  scan(text: string): Redacted;
}

export type SecretShape = PatternShape | ScanShape;

const M = SECRET_MARKER;
/** A known prefix must not be glued to a letter, digit, underscore or hyphen before it. */
const START = "(?<![A-Za-z0-9_-])";

/** A shape replaced whole: a known-prefix token, a key block, a web token. */
function token(name: string, body: string, needs: readonly RegExp[]): SecretShape {
  return { name, needs, pattern: new RegExp(START + body, "g"), replace: () => M };
}

/** The label stays, the value (group 2) goes. */
const keepLabel = (_match: string, [label]: string[]) => label + M;

/** A word spelled in any letter case, so the label patterns need no `i` flag and can test case. */
const anyCase = (words: string) => words.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);

const PASSWORD_LABEL = anyCase(
  "password|passwd|pwd|passcode|passphrase|pass|pw|pin[ _-]?code|pin|seed phrase|recovery phrase|" +
    // A key named by the word before it; a bare "Key" is not a label (round 1, B3, orchestrator's ruling).
    "(?:wifi|wi-fi|license|licence|product|encryption|access)[ _-]?key",
);
const KEY_LABEL = anyCase(
  "api[ _-]?key|secret[ _-]?access[ _-]?key|secret[ _-]?key|client[ _-]?secret|private[ _-]?key|" +
    "(?:access|auth|refresh)[ _-]?token|token|secret",
);
/**
 * A label starts after no letter or digit (DB_PASSWORD), at a capital followed by a lower-case
 * letter (DBPassword, APIToken), at a change from lower case or a digit to upper case (dbPASSWORD),
 * after a digit when five letters follow (db2password), or after a capital when five capitals follow
 * (DBPASSWORD); never inside a word (xpassword, Spin, Hairpin). Checked in the pattern, so a word
 * that only ends like a label never takes the text after it (T-0053 round 4).
 */
const LABEL_AT =
  "(?:(?<![A-Za-z0-9])|(?=[A-Z][a-z])|(?<=[a-z0-9])(?=[A-Z])|(?<=[0-9])(?=[A-Za-z]{5})|(?<=[A-Z])(?=[A-Z]{5}))";
/**
 * After a label: digits, then up to three words in capitals after underscores (PASSWORD2,
 * SECRET_KEY_BASE). The bound keeps the pass linear: in "_PIN_PIN_PIN..." every PIN starts a label,
 * and an unbounded suffix would re-read every later word from each start (red-team round 1, B1).
 */
const SUFFIX = "[0-9]*(?:_[A-Z0-9]+){0,3}";
/** The first letters of every label, checked first so most positions fail at once. */
const LABEL_FIRST = "(?=[AaCcEeLlPpRrSsTtWw])";
const PASSWORD = `${LABEL_FIRST}${LABEL_AT}(?:${PASSWORD_LABEL})${SUFFIX}`;
const KEY = `${LABEL_FIRST}${LABEL_AT}(?:${KEY_LABEL})${SUFFIX}`;
/** An emoji or symbol, its two halves matched together when it is a surrogate pair (no `u` flag here). */
const EMOJI = "(?:[\\u2190-\\u2bff]|[\\ud83c-\\ud83e][\\udc00-\\udfff])\\ufe0f?";
/**
 * What may sit between a password label and its separator (BT-2/T-0073): a bracketed qualifier of up
 * to 40 characters, an emoji, a number of up to three digits that is not part of a clock time
 * ("Password #2", never "pass 10:30"), "for" and up to three words, or the rest of a link the label is
 * written as ("[Password](url)"). A link's target ends at its first space or bracket.
 */
const DECORATION =
  "(?:[ \\t]*(?:\\([^()\\r\\n]{1,40}\\)|\\[[^[\\]\\r\\n]{1,40}\\]|" +
  EMOJI +
  ")|[ \\t]+(?:#?[0-9]{1,3}(?![:\\uff1a][0-9])|" +
  anyCase("for") +
  "(?:[ \\t]+[^\\s:=\\uff1a]+){1,3})|\\]\\([^()\\s]+\\))?";
const DECORATED_PASSWORD = `${PASSWORD}${DECORATION}`;
/** A label's separator on its own line: optional bold or quote marks, then ":" (or a full-width colon) or "=". */
const SEPARATOR_ON_LINE = `["']?(?:[*_]{1,2})?[ \\t]*[:=\\uff1a][ \\t]*(?:[*_]{1,2}[ \\t]*)?`;
/** A label's separator, then, at most, one line break. */
const SEPARATOR = `${SEPARATOR_ON_LINE}(?:\\r?\\n[ \\t]*)?`;
/** A value already replaced is never replaced again. */
const NOT_MARKER = `(?!${M.replace(/[[\]]/g, "\\$&")})`;
/** Words to the end of the line, stopping before a table's " | " (a password can hold spaces). */
const NOT_CELL_EDGE = "(?!\\|(?:\\s|$))";
// A dash between a label and its value: "-", "--", an en or em dash, or a minus sign.
const DASH = "(?:--?|[\\u2013\\u2014\\u2212])";
/** No word of a value starts at an HTML cell tag, so a label cell's closing tag stays (BT-2/T-0073). */
const NOT_CELL_TAG = `(?!<\\/?(?:${anyCase("td")}|${anyCase("th")}|${anyCase("tr")}|${anyCase("table")})\\b)`;
const WORDS = `${NOT_CELL_EDGE}${NOT_CELL_TAG}(?![*_]+(?:\\s|$))\\S+(?:[ \\t]+${NOT_CELL_EDGE}${NOT_CELL_TAG}\\S+)*`;
const CODE = /(?<![A-Za-z0-9-])(?=[A-Za-z0-9-]*\d)[A-Za-z0-9]{4,}(?:-[A-Za-z0-9]{3,})*(?![A-Za-z0-9-])/g;

/** A single value that is not a plain word ("the password is required" stays). */
const notPlainWord = (_match: string, [label, value]: string[]) => {
  const core = value.replace(/[.,;:!?)"']+$/, "");
  if (/^[A-Za-z]*$/.test(core)) return null;
  return label + M + value.slice(core.length);
};

/** A line holding only recovery codes, in list, quote, to-do, bold or backtick markup, or a fence line. */
const CODE_WORD = "[`*]{0,2}(?=[A-Za-z0-9-]*\\d)[A-Za-z0-9]{4,}(?:-[A-Za-z0-9]{3,})*[`*]{0,2}";
const CODE_LINE =
  "(?:[ \\t\\u00a0]*(?:(?:[-*+>]|\\d{1,3}[.)])[ \\t]+)?(?:\\[[ xX]\\][ \\t]+)?" +
  `${CODE_WORD}(?:[ \\t,]+${CODE_WORD})*[ \\t,]*|[ \\t]*(?:\`{3,}|~{3,})[A-Za-z0-9]*[ \\t]*)(?=\\r?\\n|$)`;
/** Further paragraphs after a code list, each made only of code lines (T-0053 round 4, S2). */
const CODE_PARAGRAPHS = `((?:(?:\\r?\\n[ \\t]*(?=\\r?\\n))+(?:\\r?\\n${CODE_LINE})+(?=$|\\r?\\n[ \\t]*(?:\\r?\\n|$)))*)`;

/**
 * Every password label holds "pa", "pw", "pi" or "ph" (passphrase, seed phrase), or ends in "key", in
 * any letter case: what a password shape needs before it can match (BT-2/T-0074).
 */
const PASSWORD_NEED = new RegExp(anyCase("pa|pw|pi|ph|key"));

/**
 * The fixed list (GTH-13), applied in this order; each has one test arm and one near-miss. A shape's
 * needs are read off the parts of its pattern every match holds, so a short frontmatter line skips
 * the shapes that cannot match it (BT-2/T-0074).
 */
export const SECRET_SHAPES: readonly SecretShape[] = [
  {
    // A whole key block, or, when the 2,000-character excerpt cut it, its key and header lines. The
    // search for the END line stops at the next BEGIN or END line, so it stays linear in the note.
    name: "private-key",
    needs: [/-----BEGIN /],
    pattern:
      /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY( BLOCK)?-----(?:(?:(?!-----(?:BEGIN|END) )[\s\S])*?-----END \1PRIVATE KEY\2-----|(?:\r?\n(?:[ \t]*\r?\n)*(?:[A-Za-z0-9+/=]+|[A-Za-z][A-Za-z-]*: [^\r\n]*))*)/g,
    replace: () => M,
  },
  {
    // A scheme starts only where no scheme character comes before it, so it stays linear in the note.
    name: "url-password",
    needs: [/:\/\//],
    pattern: /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(?=@)/gi,
    replace: keepLabel,
  },
  token("jwt", "eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}", [/eyJ/]),
  token("anthropic-key", "sk-ant-[A-Za-z0-9_-]{20,}", [/sk-ant-/]),
  token("openai-key", "sk-(?!ant-)[A-Za-z0-9_-]{20,}", [/sk-/]),
  token("github-token", "gh[pousr]_[A-Za-z0-9]{36,}", [/gh[pousr]_/]),
  token("github-pat", "github_pat_[A-Za-z0-9_]{22,}", [/github_pat_/]),
  token("gitlab-token", "glpat-[A-Za-z0-9_-]{20,}", [/glpat-/]),
  token("slack-token", "xox[abposr]-[A-Za-z0-9-]{10,}", [/xox[abposr]-/]),
  token("aws-key-id", "(?:AKIA|ASIA)[A-Z0-9]{16}", [/A[KS]IA/]),
  token("google-api-key", "AIza[A-Za-z0-9_-]{35}", [/AIza/]),
  token("stripe-key", "[sr]k_(?:live|test)_[A-Za-z0-9]{16,}", [/[sr]k_(?:live|test)_/]),
  token("notion-secret", "secret_[A-Za-z0-9]{43}", [/secret_/]),
  token("notion-token", "ntn_[A-Za-z0-9]{40,}", [/ntn_/]),
  token("npm-token", "npm_[A-Za-z0-9]{36}", [/npm_/]),
  {
    name: "bearer",
    needs: [/(?:Bearer|bearer|Basic|basic)[ \t]/],
    pattern: /\b((?:Bearer|bearer|Basic|basic)[ \t]+)([A-Za-z0-9._~+/-]{20,}=*)/g,
    replace: keepLabel,
  },
  // A changed cell needs a label cell, on a line holding a pipe, whose letters (every label holds a p,
  // k or t) sit after a pipe or before the line's first pipe. It also needs a cell to change: on the
  // label's line, a pipe after the label's letters and then text that is not a space or a pipe; or
  // two lines in a row that each hold a pipe, for a column under a label. Each branch starts only at a
  // pipe or a line start and reads a span once.
  {
    name: "markdown-table",
    needs: [
      /\|[^\n|]*[PpKkTt]|(?:^|\n)(?=[^\n|]*\|)[^\n|]*?[PpKkTt]/,
      /(?:^|\n|\|)(?=[^\n|]*[PpKkTt])[^\n|]*\|(?:[^\S\n]|\|)*[^\s|]|(?:^|\n)[^\n|]*\|[^\n]*\n[^\n|]*\|/,
    ],
    scan: (text) => replaceCells(text, markdownTables(text)),
  },
  // Only an opening td or th tag starts a cell.
  { name: "html-table", needs: [/<t[dh]\b/i], scan: (text) => replaceCells(text, htmlTables(text)) },
  {
    // A quoted value keeps its quotes; an unquoted one runs to the end of its line.
    name: "password-label",
    needs: [PASSWORD_NEED, /[:=\uff1a]/],
    pattern: new RegExp(`((?:${DECORATED_PASSWORD})${SEPARATOR})${NOT_MARKER}("[^"\\r\\n]+"|'[^'\\r\\n]+'|${WORDS})`, "g"),
    replace: (_match, [label, value]) => {
      const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
      return label + quote + M + quote;
    },
  },
  {
    // "my password is X", "password is: X", "password is - X", "password is: - X", "Password - X", only when X is not a plain word.
    name: "password-is",
    // "is", "was" or a dash comes after a space or tab.
    needs: [PASSWORD_NEED, /[ \t][IiWw\-\u2013\u2014\u2212]/],
    pattern: new RegExp(
      `((?:${PASSWORD})(?:[ \\t]+(?:${anyCase("is|was")})(?:[ \\t]*[:\\uff1a])?(?:[ \\t]+${DASH})?|[ \\t]+${DASH})[ \\t\\u00a0]+)${NOT_MARKER}${NOT_CELL_EDGE}${NOT_CELL_TAG}(\\S+)`,
      "g",
    ),
    replace: notPlainWord,
  },
  {
    // A value one or two blank lines below its label, only when it is not a plain word.
    name: "password-below",
    // Two line breaks with only spaces or tabs between, so a single line never runs it.
    needs: [PASSWORD_NEED, /\n[ \t]*\r?\n/],
    pattern: new RegExp(`((?:${DECORATED_PASSWORD})${SEPARATOR_ON_LINE}(?:\\r?\\n[ \\t]*){2,3})${NOT_MARKER}(\\S+)`, "g"),
    replace: notPlainWord,
  },
  {
    // A key-like value of 16 characters or more ("Token: none" stays).
    name: "key-label",
    needs: [new RegExp(anyCase("key|secret|token")), /[A-Za-z0-9_./+=-]{16}/],
    pattern: new RegExp(`((?:${KEY})${SEPARATOR}["']?)([A-Za-z0-9_./+=-]{16,})`, "g"),
    replace: keepLabel,
  },
  {
    // Every code with a digit in it on the label's line and in the lines below it up to a blank
    // line. Blank lines straight after the label's line are always passed over, as under a heading,
    // whatever markup the list below is in; when unsure, this removes. Further paragraphs made only
    // of code lines are part of the list. In a frontmatter it sees one value at a time, so a Notion
    // link carrying the page title "Backup codes" never reaches the lines below it.
    name: "recovery-codes",
    needs: [/(?:recovery|backup)[ -]code/i],
    pattern: new RegExp(
      "\\b((?:recovery|backup)[ -]codes?\\b)([^\\r\\n]*)((?:\\r?\\n[ \\t]*(?=\\r?\\n))*)" +
        "((?:\\r?\\n(?![ \\t]*(?:\\r?\\n|$))[^\\r\\n]*)*)" +
        CODE_PARAGRAPHS,
      "gi",
    ),
    replace: (_match, [label, line, blanks, block, more]) => label + (line + blanks + block + more).replace(CODE, M),
  },
];

// ---------------------------------------------------------------------------------------------
// Tables (BT-2/T-0072). A label cell holds text ending in a password or key label. Row form: the
// cell right of a label cell is a secret, in every row. Column form: the first row's label cells
// name columns whose cells below are secrets. A first row marked as a header can still be a
// label-and-value row, so both forms apply to it; when unsure, this removes (red-team round 1, B2).
// Each table is read once, cell by cell.

/** Where a cell's text is: [start, end) in the text. */
type Cell = readonly [number, number];
interface Table {
  rows: Cell[][];
}

const LABEL_CELL = new RegExp(`(?:${PASSWORD}|${KEY})$`);

function isLabelCell(text: string, [start, end]: Cell): boolean {
  // The shortest label ("pw") has two letters.
  if (end - start < 2) return false;
  let plain = text.slice(start, end);
  if (plain.includes("<")) plain = plain.replace(/<[^<>]*>/g, "");
  if (plain.includes("*") || plain.includes("`")) plain = plain.replace(/[*`]/g, "");
  // A label written as a link counts by its text: "[Password](url)" (BT-2/T-0073).
  if (plain.includes("](")) plain = plain.replace(/\[([^[\]]*)\]\([^()]*\)/g, "$1");
  let last = trimLabelEnd(plain, plain.length);
  // At most one trailing "?" and one trailing bracketed qualifier of up to 40 characters, unnested:
  // "Password (wifi)?" is a label cell (red-team round 2, S3; orchestrator's ruling, option a).
  if (plain[last - 1] === "?") last = trimLabelEnd(plain, last - 1);
  const close = plain[last - 1];
  if (close === ")" || close === "]") {
    const open = plain.lastIndexOf(close === ")" ? "(" : "[", last - 2);
    if (open !== -1 && last - 2 - open <= MAX_QUALIFIER && !/[()[\]]/.test(plain.slice(open + 1, last - 1))) {
      last = trimLabelEnd(plain, open);
    }
  }
  return LABEL_CELL.test(plain.slice(0, last));
}

const MAX_QUALIFIER = 40;

/**
 * The end of a cell's text with its decoration left off: trailing spaces, colons, underscores, the
 * marks . - #, emoji and symbols, and then one number of up to three digits ("Password 1", "Password #2",
 * "Password" and an emoji; BT-2/T-0073). Digits right after a label are its own (SUFFIX), so stripping
 * them changes nothing there. "?" and brackets are never trimmed here.
 */
function trimLabelEnd(plain: string, end: number): number {
  end = trimDecoration(plain, end);
  let digits = end;
  while (digits > 0 && plain[digits - 1] >= "0" && plain[digits - 1] <= "9") digits -= 1;
  if (end - digits <= 3) end = trimDecoration(plain, digits);
  return end;
}

function trimDecoration(plain: string, end: number): number {
  while (end > 0 && isDecoration(plain.charCodeAt(end - 1))) end -= 1;
  return end;
}

/** Spaces, : _ . - #, a full-width colon, and emoji and symbols (either half of a surrogate pair, a variation selector, a joiner). */
function isDecoration(code: number): boolean {
  return (
    /[\s:_.\-#\uff1a]/.test(String.fromCharCode(code)) ||
    (code >= 0x2190 && code <= 0x2bff) ||
    (code >= 0xd800 && code <= 0xdfff) ||
    code === 0xfe0f ||
    code === 0x200d
  );
}

function secretCells(text: string, { rows }: Table): Cell[] {
  const found = new Set<Cell>();
  const columns = rows.length > 1 ? rows[0].flatMap((cell, i) => (isLabelCell(text, cell) ? [i] : [])) : [];
  rows.forEach((row, r) => {
    if (r > 0) for (const i of columns) if (i < row.length) found.add(row[i]);
    row.forEach((cell, i) => {
      if (!isLabelCell(text, cell)) return;
      // The first cell right of the label that is not empty, within this row (BT-2/T-0073).
      let next = i + 1;
      while (next < row.length && isEmptyCell(text.slice(...row[next]))) next += 1;
      if (next < row.length) found.add(row[next]);
    });
  });
  return [...found];
}

/** Replaces each secret cell's text, its spaces kept; an empty cell or one holding only the marker stays. */
function replaceCells(text: string, tables: Table[]): Redacted {
  const cells = tables.flatMap((table) => secretCells(text, table)).sort((a, b) => a[0] - b[0]);
  let out = "";
  let at = 0;
  let count = 0;
  for (const [start, end] of cells) {
    const content = text.slice(start, end);
    const core = content.trim();
    if (core === "" || core.replace(/<[^<>]*>/g, "").trim() === M) continue;
    const lead = start + content.indexOf(core);
    out += text.slice(at, lead) + M;
    at = lead + core.length;
    count += 1;
  }
  return { text: out + text.slice(at), count };
}

/** Markdown tables: runs of lines holding a "|"; a second line of only |, :, - and spaces is a delimiter row, never data. */
function markdownTables(text: string): Table[] {
  const tables: Table[] = [];
  let block: Cell[] = [];
  const flush = () => {
    if (block.length === 0) return;
    const delimiter = block.length > 1 && /^[\s|:-]*$/.test(text.slice(...block[1]));
    const lines = delimiter ? [block[0], ...block.slice(2)] : block;
    tables.push({ rows: lines.map((line) => markdownCells(text, line)) });
    block = [];
  };
  let start = 0;
  let pipe = text.indexOf("|");
  while (start <= text.length) {
    const newline = text.indexOf("\n", start);
    const next = newline === -1 ? text.length : newline;
    if (pipe !== -1 && pipe < start) pipe = text.indexOf("|", start);
    if (pipe !== -1 && pipe < next) block.push([start, next]);
    else flush();
    if (newline === -1) break;
    start = newline + 1;
  }
  flush();
  return tables;
}

/** A line's cells: the text between unescaped pipes, without an empty edge before the first. */
function markdownCells(text: string, [start, end]: Cell): Cell[] {
  const cells: Cell[] = [];
  let from = start;
  for (let i = start; i < end; i += 1) {
    if (text[i] === "|" && text[i - 1] !== "\\") {
      cells.push([from, i]);
      from = i + 1;
    }
  }
  cells.push([from, end]);
  const blank = ([s, e]: Cell) => text.slice(s, e).trim() === "";
  // An empty cell after the last pipe changes nothing: cells line up from the left.
  if (cells.length > 1 && blank(cells[0])) cells.shift();
  return cells;
}

/** HTML tables: cells from their tags, a table or row opened where none is (bare cells, a cut table). */
function htmlTables(text: string): Table[] {
  const tables: Table[] = [];
  let table: Table | null = null;
  let row: Cell[] | null = null;
  let cell: number | null = null;
  /** A cell its own end tag closes keeps all its text; any other cell ends at the end of its line (round 1, S2). */
  // The next line end at or after the open cell, found again only once the cells pass it, so the
  // search moves forward through the text once (each cell searching from its start would not).
  let lineEnd = -1;
  const closeCell = (at: number, ownEnd = false) => {
    if (cell === null) return;
    if (lineEnd !== text.length && lineEnd < cell) {
      lineEnd = text.indexOf("\n", cell);
      if (lineEnd === -1) lineEnd = text.length;
    }
    row!.push([cell, ownEnd ? at : Math.min(at, lineEnd)]);
    cell = null;
  };
  const closeTable = (at: number) => {
    closeCell(at);
    if (table !== null) tables.push(table);
    table = null;
    row = null;
  };
  const openRow = () => {
    if (table === null) table = { rows: [] };
    row = [];
    table.rows.push(row);
  };
  const tags = /<(\/?)(table|tr|td|th)\b([^<>]*)>/gi;
  for (let tag = tags.exec(text); tag !== null; tag = tags.exec(text)) {
    const [whole, close, rawName] = tag;
    const name = rawName.toLowerCase();
    closeCell(tag.index, close === "/" && (name === "td" || name === "th"));
    if (name === "table") {
      closeTable(tag.index);
      if (close === "") table = { rows: [] };
    } else if (name === "tr") {
      if (close === "") openRow();
    } else if (close === "") {
      if (row === null) openRow();
      cell = tag.index + whole.length;
    }
  }
  closeTable(text.length);
  return tables;
}

/** The frontmatter, only when the note reader parses it; a note that fails is read as all body (T-0053 round 2, S-2). The span is the reader's own (splitRawNote): a pattern of this file's own once disagreed with it over a lone "\r" (red-team round 2, S2). */
function frontmatterOf(text: string): string {
  if (!parseRawNote(text).ok) return "";
  const split = splitRawNote(text);
  return split.ok ? split.head : "";
}

/** No frontmatter line shorter than this can hold a match ("pw: x", "#pw=x"), so it skips the shapes (red-team round 2, S1). */
const SHORTEST_SECRET_LINE = 5;

/**
 * Replaces every match of every shape with the marker. Text already holding only markers is unchanged.
 * In a frontmatter the note reader parses, the shapes see one line at a time, so no replacement
 * crosses a line end (red-team round 1, S1); a line whose key the shapes would change is redacted in
 * its value alone, so no key or --- line changes, while a label written as the key still counts
 * ("password: x", red-team round 2, B1).
 */
export function redactText(text: string): Redacted {
  const head = frontmatterOf(text);
  let count = 0;
  let underRecoveryLabel = false;
  let carry: Carry | null = null;
  const lines = head.split("\n").map((whole) => {
    const line = whole.endsWith("\r") ? whole.slice(0, -1) : whole;
    const value = frontmatterValue(line);
    const above = carry;
    carry = nextCarry(above, line, value);
    if (value === null) return whole;
    const before = line.slice(0, line.length - value.length);
    // Codes on comment lines below a value naming recovery codes are part of its list; a comment line is
    // the only kind the note reader skips, so codes can sit on their own line in a valid frontmatter.
    // Likewise a comment line below a line ending in a label is that label's value (BT-2/T-0073); an
    // empty one holds none, and skipping it keeps a flood of them as fast as before.
    const isComment = before === "#";
    // A comment that is itself only a label holds no value: it is redacted alone and starts a new carry,
    // which keeps a flood of label comments as fast as before.
    const done =
      isComment && above !== null && value.trim() !== "" && carry?.labelOnly !== true
        ? withPrefix(before, belowLabel(above, value, underRecoveryLabel))
        : isComment && underRecoveryLabel
          ? withPrefix(before, replaceCodes(value))
          : redactLine(line, before, value);
    if (!isComment) underRecoveryLabel = RECOVERY_LABEL.test(value);
    count += done.count;
    return done.text + whole.slice(line.length);
  });
  const body = redactPart(text.slice(head.length));
  return { text: lines.join("\n") + body.text, count: count + body.count };
}

/**
 * A label waiting for its value on a comment line below (BT-2/T-0073): the label's kind, written as a
 * plain label the shapes read the same way, and the blank or empty comment lines passed since.
 */
interface Carry {
  label: typeof CARRY_PASSWORD | typeof CARRY_KEY;
  blanks: number;
  /** The line that set it held nothing but "#", spaces and the label. */
  labelOnly?: boolean;
}

const CARRY_PASSWORD = "pw:";
const CARRY_KEY = "token:";
/** A YAML value's closing quote after the separator: title: "Wifi password:" (red-team round 1, S2). */
const CLOSING_QUOTE = `(?:["'][ \\t]*)?`;
/** A line ending in a password label (decorations allowed) or a key label, then its separator. */
const PASSWORD_LINE_END = new RegExp(`(?:${DECORATED_PASSWORD})${SEPARATOR_ON_LINE}${CLOSING_QUOTE}$`);
const KEY_LINE_END = new RegExp(`(?:${KEY})${SEPARATOR_ON_LINE}${CLOSING_QUOTE}$`);

/**
 * The carry after a frontmatter line: kept over a blank or empty comment line, else set only by a line
 * ending in a label. The blank lines go into the text the shapes read, so they decide how many a
 * value may sit below its label, as in a body (password-below: one or two).
 */
function nextCarry(above: Carry | null, line: string, value: string | null): Carry | null {
  const blank = value === null ? line.trim() === "" : line.startsWith("#") && value.trim() === "";
  if (blank) return above === null ? null : { label: above.label, blanks: above.blanks + 1 };
  const password = PASSWORD_LINE_END.exec(line);
  const match = password ?? KEY_LINE_END.exec(line);
  if (match === null) return null;
  const labelOnly = /^#?[ \t]*$/.test(line.slice(0, match.index));
  return { label: password !== null ? CARRY_PASSWORD : CARRY_KEY, blanks: 0, labelOnly };
}

// A cell is empty when it holds only empty markup: br, p, span or div tags with no attributes, and
// no-break spaces. Any other tag may hold the value ("<hunter2>", a title attribute), so it is a value.
function isEmptyCell(cell: string): boolean {
  return cell.replace(/<\/?(?:br|p|span|div)[ \t]*\/?>|&nbsp;|&#160;|&#xa0;/gi, "").trim() === "";
}

// A carried comment line below a recovery-code label also loses its codes.
function belowLabel(carry: Carry, text: string, underRecoveryLabel: boolean): Redacted {
  const done = redactBelowLabel(carry, text);
  if (!underRecoveryLabel) return done;
  const codes = replaceCodes(done.text);
  return { text: codes.text, count: done.count + codes.count };
}

/**
 * A comment's text redacted as the value below its label: the shapes read the plain label, the line
 * breaks passed and the text, as they would in a body ("Password:\nhunter2"), and only the text is kept.
 * The plain label holds nothing any shape changes, so the text starts right after it.
 */
function redactBelowLabel(carry: Carry, text: string): Redacted {
  const prefix = carry.label + "\n".repeat(carry.blanks + 1);
  const done = redactPart(prefix + text);
  return { text: done.text.slice(prefix.length), count: done.count };
}

/**
 * A frontmatter line redacted with its key in view. A key the shapes would change is a secret written
 * as the key ("ghp_...: x"): the note reader accepts any key, so it is replaced by SECRET_KEY, which
 * the reader also accepts; a second such key in one note repeats it, so the parse guard counts that
 * note unchecked (orchestrator's ruling on red-team round 2, option b). No shape's match starts at a
 * comment's "#"; if one did, the line would stop parsing and the parse guard would count the note unchecked.
 */
function redactLine(line: string, before: string, value: string): Redacted {
  if (line.length < SHORTEST_SECRET_LINE) return { text: line, count: 0 };
  const whole = redactPart(line);
  if (whole.text.startsWith(before)) return whole;
  const done = redactPart(value);
  return { text: SECRET_KEY + before.slice(before.indexOf(":")) + done.text, count: 1 + done.count };
}

const SECRET_KEY = "secret_removed";

function withPrefix(prefix: string, done: Redacted): Redacted {
  return { text: prefix + done.text, count: done.count };
}

const RECOVERY_LABEL = /\b(?:recovery|backup)[ -]codes?\b/i;

/** A frontmatter line's value by the note reader's own grammar (RAW_NOTE_LINE), or a comment's text after its "#". */
function frontmatterValue(line: string): string | null {
  if (line.startsWith("#")) return line.slice(1);
  const match = RAW_NOTE_LINE.exec(line);
  return match?.[2] ?? null;
}

function replaceCodes(text: string): Redacted {
  let count = 0;
  const out = text.replace(CODE, () => {
    count += 1;
    return M;
  });
  return { text: out, count };
}

function redactPart(text: string): Redacted {
  let count = 0;
  let current = text;
  for (const shape of SECRET_SHAPES) {
    if (!mayChange(shape, current)) continue;
    const done = applyShape(shape, current);
    count += done.count;
    current = done.text;
  }
  return { text: current, count };
}

/**
 * One note's redaction, or null when the note must be left as it was and counted unchecked: a note
 * the reader parsed before the pass that it would not parse after it. A backstop only: with the
 * frontmatter read one value at a time no shape can reach a key or a --- line, and the tests show
 * no arm, near-miss or measured layout trips it. If it ever fires on real input, that source's run
 * fails on every retry until the shape is fixed (orchestrator's ruling, red-team round 1, S1).
 */
export function redactNoteText(text: string, redact: (text: string) => Redacted = redactText): Redacted | null {
  const redacted = redact(text);
  if (parseRawNote(text).ok && !parseRawNote(redacted.text).ok) return null;
  return redacted;
}

/** Whether the text holds every need of the shape; a shape skips text missing one, as no match is possible there. */
function mayChange(shape: SecretShape, text: string): boolean {
  for (const need of shape.needs) if (!need.test(text)) return false;
  return true;
}

function applyShape(shape: SecretShape, text: string): Redacted {
  if ("scan" in shape) return shape.scan(text);
  let count = 0;
  const out = text.replace(shape.pattern, (match: string, ...rest: unknown[]) => {
    // replace's trailing arguments are the offset and the whole string; the rest are groups.
    const groups = rest.slice(0, -2) as string[];
    const replaced = shape.replace(match, groups);
    if (replaced === null || replaced === match) return match;
    // A shape that replaces several codes in one match counts each marker it added.
    count += Math.max(1, occurrences(replaced, M) - occurrences(match, M));
    return replaced;
  });
  return { text: out, count };
}

function occurrences(haystack: string, needle: string): number {
  let found = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) found += 1;
  return found;
}

export interface RunRedaction {
  /** Secrets replaced across the run's notes. */
  removed: number;
  /** Notes passing the note-name rule that could not be checked; each was left as it was. */
  unchecked: number;
  /** Why the run folder itself could not be checked, or null. */
  folderProblem: string | null;
}

/** The start of the reason a run fails with when a note was not checked (GTH-13 note, T-0053). */
export const NOT_CHECKED_REASON = "notes not checked for secrets";
export const FOLDER_OUTSIDE_PROBLEM = "run folder leads outside its source folder";

/**
 * Removes secrets from every note directly in the run folder, by the note reader's own real-path
 * check (GTH-10 T-0012 note). Never throws: resolveRunFolder and readdir are each in a try; each
 * note is in its own try; the rest is arithmetic.
 */
export async function redactRunNotes(
  deps: RunsStoreDeps,
  source: string,
  runId: string,
  /** Replaced only by a test, to fault the redactor (the S1 backstop). */
  redact: (text: string) => Redacted = redactText,
): Promise<RunRedaction> {
  const result: RunRedaction = { removed: 0, unchecked: 0, folderProblem: null };
  let runFolder: string;
  let names: string[];
  try {
    const folder = await resolveRunFolder({ root: deps.zakiFolder, source, runId, deps: { realpath: deps.fs.realpath } });
    if (!folder.ok) {
      // A missing folder has no notes; the count reports it as missing.
      if (folder.reason === "outside-run-folder") result.folderProblem = FOLDER_OUTSIDE_PROBLEM;
      return result;
    }
    runFolder = folder.runFolder;
    names = await deps.fs.readdir(runFolder);
  } catch (error) {
    // A run folder that is a file, or is gone, holds no notes; the count reports it.
    const code = errorCode(error);
    if (code !== "ENOTDIR" && code !== "ENOENT") result.folderProblem = `run folder unreadable: ${code}`;
    return result;
  }
  for (const name of [...names].sort()) {
    if (!isValidNoteFileName(name)) continue;
    try {
      const removed = await redactNote(deps, runFolder, name, redact);
      if (removed === null) result.unchecked += 1;
      else result.removed += removed;
    } catch {
      result.unchecked += 1;
    }
  }
  return result;
}

/** Secrets replaced in one note, or null when the note may not be checked. Writes only on a match. */
async function redactNote(
  deps: RunsStoreDeps,
  runFolder: string,
  name: string,
  redact: (text: string) => Redacted,
): Promise<number | null> {
  const file = path.join(runFolder, name);
  const stats = await deps.fs.lstat(file);
  if (!stats.isFile() || stats.nlink !== 1) return null;
  if (!isDirectChild(runFolder, await deps.fs.realpath(file))) return null;
  const opened = await deps.fs.readFileNoFollow(file, MAX_NOTE_BYTES);
  if (!opened.isFile || opened.nlink !== 1 || opened.bytes.length > MAX_NOTE_BYTES) return null;
  const text = opened.bytes.toString("utf8");
  // Only text that is UTF-8 throughout is rewritten, so the bytes kept are the bytes read.
  if (!Buffer.from(text, "utf8").equals(opened.bytes)) return null;
  const redacted = redactNoteText(text, redact);
  if (redacted === null) return null;
  if (redacted.count === 0) return 0;
  await writeWhole(deps, file, redacted.text);
  return redacted.count;
}
