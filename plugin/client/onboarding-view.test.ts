// BT-5/T-0116: what the Zaki screen's Shape my brain section says and sends (ONB-6, ONB-7, ONB-8, US-ONB-1 (PRD)).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { OnboardingRun, OnboardingStatusOutput } from "../shared/onboarding-rpc";
import { ADD_TYPE_REFUSALS } from "../shared/ontology";
import { SUGGESTION_REFUSALS, type OpenSuggestion, type SuggestionsAcceptOutput, type SuggestionsListOutput, type SuggestionsSkipOutput } from "../shared/onboarding-result";
import {
  acceptInput,
  acceptNotice,
  ONBOARDING_INTRO,
  onboardingButton,
  onboardingStartLine,
  onboardingStatusLine,
  skipNotice,
  startLabel,
  stripWords,
  suggestionCards,
  suggestionsLines,
} from "./onboarding-view";
import { unreachableLine } from "./failure-lines";
import type { SetupStatus } from "./setup-view";
import { pipelineWords, withoutPaths } from "./status-labels";

const READY: SetupStatus = { state: "ok", folder: "/z", setUp: true, upToDate: true, pendingNew: [] };
const NOT_SET_UP: SetupStatus = { state: "ok", folder: "/z", setUp: false, upToDate: false, pendingNew: [] };
const RUN = "20261205T100000Z-0000000a";
// T-0169 (ruling Q2): true on first run step 4 and on the status page, which first run reaches by the status beside the tabs.
const SETTINGS_LINE = "The Zaki settings or folder need attention: How Zaki keeps up says what to press.";
const ALREADY_RUNNING = "An onboarding run is already going. Wait for it to finish before you start another.";

function run(over: Partial<OnboardingRun>): OnboardingRun {
  return { runId: RUN, status: "running", reason: null, suggestions: null, ...over };
}
const status = (running: boolean, last: OnboardingRun | null): OnboardingStatusOutput => ({ ok: true, running, last });

function suggestion(over: Partial<OpenSuggestion>): OpenSuggestion {
  return {
    id: "deal",
    heading: "Deals",
    description: "A sale he is working on",
    reason: "Deals recur",
    sources: [{ title: "Q3 pipeline", url: "https://example.com/p" }],
    status: "open",
    run_id: RUN,
    created: "2026-12-05T10:00:00.000Z",
    ...over,
  };
}

describe("onboardingButton", () => {
  it.each([
    ["a run is going", true, false, READY, { label: "Suggesting kinds of page...", disabled: true, note: null }],
    ["a press is pending", false, true, READY, { label: "Suggesting kinds of page...", disabled: true, note: null }],
    ["the folder is not checked yet", false, false, null, { label: "Shape my brain", disabled: true, note: null }],
    ["the folder is refused", false, false, { state: "refused", message: "no" } as SetupStatus, { label: "Shape my brain", disabled: true, note: null }],
    ["the folder is not set up", false, false, NOT_SET_UP, { label: "Shape my brain", disabled: true, note: "Set up the Zaki folder first." }],
    ["the folder is set up and nothing runs", false, false, READY, { label: "Shape my brain", disabled: false, note: null }],
  ])("onboardingButton reads as expected when %s", (_name, running, pending, setup, expected) => {
    expect(onboardingButton(running, pending, setup)).toEqual(expected);
  });
});

describe("onboardingStatusLine keeps the server's reason off the screen (BT-5c/T-0160, UI-19)", () => {
  const WALK = "the session could not be started: Provider 'claude' is not available. Available providers: none. Use one of those providers, or install/configure 'claude'.";
  const forbidden = (text: string) => ["Provider", "providers", "install/configure"].filter((word) => text.includes(word));

  it("the forbidden-word matcher finds each word in the walk's reason and none in a plain sentence", () => {
    expect([forbidden(WALK), forbidden("Zaki could not start Claude just now. Try again.")]).toEqual([["Provider", "providers", "install/configure"], []]);
  });

  it("no failed or timed-out line holds the reason it was given", () => {
    const lines = [
      onboardingStatusLine(status(false, run({ status: "failed", reason: WALK }))),
      onboardingStatusLine(status(false, run({ status: "failed", reason: "Provider x: install/configure providers" }))),
      onboardingStatusLine(status(false, run({ status: "timed_out", reason: "Provider x: install/configure providers" }))),
    ];
    expect(lines.flatMap(forbidden)).toEqual([]);
  });
});

// BT-5d/T-0169 (UI-19, ONB-8, UI-2): server sentences as the server can send them, each holding a path, a file
// name or a guardrail's words. Synthetic, written from the server's own templates; none may reach the screen.
const GUARDRAIL =
  "Onboarding is off: .claude/settings.json in the Zaki folder is not the file Zaki wrote, and it holds the onboarding's safety rules. Replace it with .claude/settings.json.zaki-new, or delete it and run setup again.";
const NOT_READ = "Onboarding is off: .claude/skills/zaki-onboarding/SKILL.md could not be read (EACCES: permission denied, open '/Users/jo/Zaki/.claude/skills/zaki-onboarding/SKILL.md').";
const WORK_WINDOWS = "Onboarding did not start: Zaki could not make its work folder C:\\Users\\Jo Smith\\AppData\\Roaming\\Zaki\\work\\onboarding (EPERM).";
const WORK_MAC = "Onboarding did not start: Zaki could not make its work folder /Users/jo/Library/Application Support/Zaki/work/onboarding (EPERM).";
const SESSION = "The onboarding did not start: the session could not be started: Provider 'claude' is not available.";
const SERVER_SENTENCES = [ALREADY_RUNNING, GUARDRAIL, NOT_READ, WORK_WINDOWS, WORK_MAC, SESSION] as const;

const START_REFUSED = "Zaki could not start looking for kinds of page. If one is already going, wait for it to finish; otherwise How Zaki keeps up says what needs attention.";
const UNREACHABLE = "Zaki could not be reached just now. Try again.";
const STATUS_REFUSED = "Zaki cannot check on suggested kinds of page just now.";
const UNREADABLE = "Zaki cannot read its saved suggestions just now, so it cannot show or change them.";
const NOT_OPEN = "This suggestion was already kept or skipped, or is gone.";
const UNWRITABLE = "Zaki could not save your choice, so nothing was changed. Try again.";

describe("onboardingStatusLine", () => {
  it("onboardingStatusLine's intro names only a sample of his switched-on sources when it is shown", () => {
    expect(ONBOARDING_INTRO).toBe(
      "Shape my brain looks at a sample of your switched-on sources and suggests new kinds of pages for your brain. You decide on each one.",
    );
  });

  // T-0169 (UI-2, ruling Q3): the lines use the action's screen name, never "Shape my brain" or a run.
  it.each([
    ["no answer has come", null, "Checking for suggested kinds of page..."],
    ["the server refused with a path", { ok: false, message: "Zaki cannot read its settings: /Users/jo/.paseo/config.json." }, STATUS_REFUSED],
    // rt1 S1: the record is kept in memory only, so this line must hold when none was made, a restart cut one off,
    // or one finished before a restart (its cards still listed below).
    ["no record since Paseo last started", status(false, null), "Zaki has not suggested kinds of page since Paseo last started."],
    ["one is starting before its record", status(true, null), "Zaki is starting to suggest kinds of page."],
    ["an ended one is shown while a new one starts", status(true, run({ status: "succeeded", suggestions: { kept: 1, dropped: 0 } })), "Zaki is starting to suggest kinds of page."],
    ["one is going", status(true, run({})), "Zaki is suggesting kinds of page: looking at a sample of your switched-on tools."],
    ["a going record has nothing going", status(false, run({})), "Zaki is not suggesting kinds of page just now."],
    ["it kept nothing", status(false, run({ status: "succeeded", suggestions: { kept: 0, dropped: 0 } })), "Zaki last found no new kinds of page to suggest."],
    ["it kept one", status(false, run({ status: "succeeded", suggestions: { kept: 1, dropped: 0 } })), "Zaki last found 1 new kind of page to suggest."],
    [
      "it kept three and dropped one",
      status(false, run({ status: "succeeded", suggestions: { kept: 3, dropped: 1 } })),
      "Zaki last found 3 new kinds of page to suggest. 1 suggestion was left out because it did not pass Zaki's checks.",
    ],
    [
      "it kept none and dropped two",
      status(false, run({ status: "succeeded", suggestions: { kept: 0, dropped: 2 } })),
      "Zaki last found no new kinds of page to suggest. 2 suggestions were left out because they did not pass Zaki's checks.",
    ],
    // BT-5c/T-0160: a failure says what happened in plain words; the run's own reason never reaches the screen.
    ["it failed", status(false, run({ status: "failed", reason: "the result file is missing" })), "Zaki did not finish suggesting kinds of page. Try again."],
    [
      "its session could not be started",
      status(false, run({ status: "failed", reason: "the session could not be started: Provider 'claude' is not available. Available providers: none. Use one of those providers, or install/configure 'claude'." })),
      "Zaki could not start Claude just now. Try again.",
    ],
    ["it timed out", status(false, run({ status: "timed_out", reason: "it ran past 20 minutes" })), "Zaki took too long suggesting kinds of page and stopped. Try again."],
  ] as const)("onboardingStatusLine says the expected sentence when %s", (_name, answer, expected) => {
    expect(onboardingStatusLine(answer as OnboardingStatusOutput | null)).toBe(expected);
  });
});

describe("onboardingStartLine (T-0169: a refusal is one fixed plain line)", () => {
  it.each([...SERVER_SENTENCES.map((message) => [message, { ok: false, message } as const, START_REFUSED] as const), ["a new one started", { ok: true, runId: RUN } as const, null] as const])(
    "onboardingStartLine says the fixed line, never the server's, when the server answered %s",
    (_name, result, expected) => {
      expect(onboardingStartLine(result)).toBe(expected);
    },
  );
});

describe("unreachableLine (T-0169)", () => {
  it("unreachableLine says the fixed line and never the error's own text when the error names a path", () => {
    expect([unreachableLine(new Error("connect ECONNREFUSED /Users/jo/.paseo/daemon.sock")), unreachableLine("C:\\Users\\Jo Smith\\x.json")]).toEqual([UNREACHABLE, UNREACHABLE]);
  });
});

describe("suggestionCards", () => {
  it("suggestionCards keeps a reason and source titles byte-identical when they hold markdown and HTML", () => {
    const reason = "See [click](javascript:alert(1)) <img src=https://x.example/y.png> <script>x</script> \\[a\\]";
    const title = "**Bold** [t](https://evil.example) <b>b</b>";
    const answer: SuggestionsListOutput = { ok: true, suggestions: [suggestion({ reason, sources: [{ title, url: "https://example.com/p" }] })] };
    const [card] = suggestionCards(answer);
    expect([card.reason, card.sources[0].title]).toEqual([reason, title]);
  });

  it("suggestionCards gives a source a web target only when its link is http or https with a host", () => {
    const answer = {
      ok: true,
      suggestions: [
        suggestion({
          sources: [
            { title: "a", url: "https://example.com/p" },
            { title: "b", url: "javascript:alert(1)" },
            { title: "c", url: "projects/general/pages/x.md" },
          ],
        }),
      ],
    } as SuggestionsListOutput;
    expect(suggestionCards(answer)[0].sources.map((source) => source.target)).toEqual([{ kind: "web", url: "https://example.com/p" }, { kind: "none" }, { kind: "none" }]);
  });

  it("suggestionCards shows every suggestion the server sent, in its order, when the list answered", () => {
    const answer: SuggestionsListOutput = {
      ok: true,
      suggestions: [suggestion({ id: "fund", heading: "Funds" }), suggestion({ id: "deal" }), suggestion({ id: "board-seat", heading: "Board seats" })],
    };
    expect([suggestionCards(answer).map((card) => [card.id, card.heading, card.description]), suggestionCards(null), suggestionCards({ ok: false, reason: "settings-invalid" })]).toEqual([
      [
        ["fund", "Funds", "A sale he is working on"],
        ["deal", "Deals", "A sale he is working on"],
        ["board-seat", "Board seats", "A sale he is working on"],
      ],
      [],
      [],
    ]);
  });
});

describe("suggestionsLines", () => {
  it.each([
    ["no answer has come", null, []],
    ["the list answered", { ok: true, suggestions: [] }, []],
    ["the suggestions file cannot be read", { ok: false, reason: "suggestions-unreadable", message: SUGGESTION_REFUSALS["suggestions-unreadable"] }, [UNREADABLE]],
    ["the settings are invalid", { ok: false, reason: "settings-invalid" }, [SETTINGS_LINE]],
  ] as const)("suggestionsLines says the expected lines when %s", (_name, answer, expected) => {
    expect(suggestionsLines(answer as SuggestionsListOutput | null)).toEqual(expected);
  });
});

describe("acceptInput", () => {
  it("acceptInput sends his edited heading and description, trimmed, when he edited both", () => {
    expect(acceptInput("deal", "  Deals in progress ", " Sales still open ")).toEqual({ id: "deal", heading: "Deals in progress", description: "Sales still open" });
  });
});

describe("acceptNotice", () => {
  const TYPE = { id: "deal", heading: "Deals in progress", description: "Sales still open" };
  const ok = (over: Partial<Extract<SuggestionsAcceptOutput, { ok: true }>>): SuggestionsAcceptOutput => ({ ok: true, type: TYPE, page: "written", pageMessage: null, closed: true, ...over });
  const ADDED = 'Added "Deals in progress" to your brain\'s page types.';
  it.each([
    ["the page was written", ok({}), ADDED],
    ["the page was unchanged", ok({ page: "unchanged" }), ADDED],
    ["the page was saved beside his edit", ok({ page: "new-beside" }), ADDED + " You had edited the page that lists your kinds of page, so Zaki kept your version and saved its new one beside it."],
    [
      "the page failed with a sentence naming ontology.md",
      ok({ page: "failed", pageMessage: "Zaki added the type but could not write ontology.md: /Users/jo/Zaki/ontology.md (EACCES) The next setup writes it." }),
      ADDED + " Zaki could not update the page that lists your kinds of page; How Zaki keeps up says what needs attention.",
    ],
    ["the suggestion could not be closed", ok({ closed: false }), ADDED + " Zaki could not mark this suggestion as accepted, so it still shows: press Skip to close it."],
    [
      "the type could not be added and the server names wiki/deal",
      { ok: false, reason: "type-failed", message: "Zaki could not make wiki/deal (EACCES). Nothing was changed." },
      "Zaki could not add this kind of page. Try again.",
    ],
    ["the file is unreadable", { ok: false, reason: "suggestions-unreadable", message: SUGGESTION_REFUSALS["suggestions-unreadable"] }, UNREADABLE],
    ["the suggestion is not open", { ok: false, reason: "suggestion-not-open", message: SUGGESTION_REFUSALS["suggestion-not-open"] }, NOT_OPEN],
    ["the settings are invalid", { ok: false, reason: "settings-invalid" }, SETTINGS_LINE],
  ] as const)("acceptNotice says the expected sentence when %s", (_name, answer, expected) => {
    expect(acceptNotice(answer as SuggestionsAcceptOutput)).toBe(expected);
  });

  // T-0169 (ONB-8: a refused accept says why, in plain words): one row per refusal the contract can carry,
  // each sent with a server sentence holding a path, so a row whose mapping is removed prints that path.
  const REFUSED: Record<(typeof ADD_TYPE_REFUSALS)[number], string> = {
    "invalid-id": "This kind of page's name does not meet Zaki's rules, so it was not added.",
    "reserved-id": "Zaki keeps this name for itself, so it was not added.",
    exists: "You already have a kind of page with this name, so it was not added.",
    "bad-heading": "The name must be one line of at most 40 characters. Nothing was changed.",
    "bad-description": "The description must be one line of at most 200 characters. Nothing was changed.",
    "too-many": "Zaki keeps at most 6 kinds of page of your own, so this one was not added.",
    "ontology-unreadable": "Zaki could not read your list of kinds of page, so it added nothing rather than lose the ones already there.",
    "folder-blocked": "Something in your Zaki folder is in the way, so this kind of page was not added.",
    "page-blocked": "Something in your Zaki folder is in the way, so this kind of page was not added.",
  };
  it("acceptNotice's refusal table covers every refusal the contract names, and no other", () => {
    expect([ADD_TYPE_REFUSALS.length, Object.keys(REFUSED).sort()]).toEqual([9, [...ADD_TYPE_REFUSALS].sort()]);
  });
  it.each(ADD_TYPE_REFUSALS.map((refusal) => [refusal] as const))("acceptNotice says the fixed reason, never the server's sentence, when the type was refused as %s", (refusal) => {
    const answer: SuggestionsAcceptOutput = { ok: false, reason: "type-refused", refusal, message: "wiki/deal in the Zaki folder (state/ontology.json, " + refusal + ") was refused." };
    expect(acceptNotice(answer)).toBe(REFUSED[refusal]);
  });
});

describe("skipNotice", () => {
  it.each([
    ["the skip worked", { ok: true }, "Suggestion skipped. Zaki will not suggest it again."],
    ["the file is unreadable", { ok: false, reason: "suggestions-unreadable", message: SUGGESTION_REFUSALS["suggestions-unreadable"] }, UNREADABLE],
    ["the suggestion is not open", { ok: false, reason: "suggestion-not-open", message: SUGGESTION_REFUSALS["suggestion-not-open"] }, NOT_OPEN],
    ["the file cannot be saved", { ok: false, reason: "unwritable", message: SUGGESTION_REFUSALS.unwritable }, UNWRITABLE],
    ["the settings are invalid", { ok: false, reason: "settings-invalid" }, SETTINGS_LINE],
  ] as const)("skipNotice says the expected sentence when %s", (_name, answer, expected) => {
    expect(skipNotice(answer as SuggestionsSkipOutput)).toBe(expected);
  });
});

// A SOURCE PIN, not a runtime guard: the strip shows stranger-written text as plain Text (ONB-7, Q1).
describe("onboarding strip source pin", () => {
  const importsMarkdown = (file: string) => /import\s*\{[^}]*\bMarkdown\b[^}]*\}\s*from/.test(readFileSync(join(dirname(fileURLToPath(import.meta.url)), file), "utf8"));
  it("onboarding strip imports no Markdown renderer when the projects strip (positive control) does", () => {
    expect([importsMarkdown("proposals-strip.tsx"), importsMarkdown("onboarding-strip.tsx")]).toEqual([true, false]);
  });
});

// BT-5c/T-0139 (ONB-8, UI-2, UI-14): the strip's own words, and the plain words first run hands it.
describe("stripWords and startLabel", () => {
  const PLAIN = { heading: "Suggested kinds of page", intro: "Zaki looks at a sample of your tools.", start: "Suggest kinds of page" };

  it("stripWords keeps the status page's words with Keep and Skip, and takes a page's own heading, intro and start label", () => {
    expect([stripWords(), stripWords(PLAIN)]).toEqual([
      {
        heading: "Shape my brain",
        intro: "Shape my brain looks at a sample of your switched-on sources and suggests new kinds of pages for your brain. You decide on each one.",
        start: "Shape my brain",
        keep: "Keep",
        skip: "Skip",
      },
      { heading: "Suggested kinds of page", intro: "Zaki looks at a sample of your tools.", start: "Suggest kinds of page", keep: "Keep", skip: "Skip" },
    ]);
  });

  it("startLabel puts the page's start label on the idle button only, and keeps the button's running label", () => {
    const words = stripWords(PLAIN);
    expect([
      startLabel(onboardingButton(false, false, READY), words),
      startLabel(onboardingButton(false, false, NOT_SET_UP), words),
      startLabel(onboardingButton(true, false, READY), words),
      startLabel(onboardingButton(false, false, READY), stripWords()),
    ]).toEqual(["Suggest kinds of page", "Suggest kinds of page", "Suggesting kinds of page...", "Shape my brain"]);
  });
});

// BT-5d/T-0169 (UI-19, UI-2): every line the panel can print, over every answer shape the tests above use, is a
// plain sentence: the T-0167 scrubber leaves it as it is, and it holds no file mark, guardrail word or pipeline word.
describe("the panel's lines are plain (T-0169)", () => {
  const MARKS = [/\//, /\\/, /\.md\b/, /\.json\b/, /zaki-new/, /settings\.json/, /\.claude/, /safety rules/, /Shape my brain/];
  const flagged = (line: string) => MARKS.some((mark) => mark.test(line)) || pipelineWords(line).length > 0 || withoutPaths(line) !== line;
  const TYPE = { id: "deal", heading: "Deals", description: "Sales still open" };
  const accepted = (over: object) => ({ ok: true, type: TYPE, page: "written", pageMessage: null, closed: true, ...over }) as SuggestionsAcceptOutput;
  const pathy = "wiki/deal in the Zaki folder (state/ontology.json) " + GUARDRAIL;
  const runs: OnboardingRun[] = [
    run({}),
    run({ status: "succeeded", suggestions: { kept: 0, dropped: 0 } }),
    run({ status: "succeeded", suggestions: { kept: 1, dropped: 1 } }),
    run({ status: "succeeded", suggestions: { kept: 2, dropped: 2 } }),
    run({ status: "failed", reason: pathy }),
    run({ status: "failed", reason: "the session could not be started: " + pathy }),
    run({ status: "timed_out", reason: pathy }),
  ];
  const lines = [
    ...[null, { ok: false, message: pathy } as const, status(false, null), status(true, null), ...runs.flatMap((r) => [status(true, r), status(false, r)])].map(onboardingStatusLine),
    ...SERVER_SENTENCES.map((message) => onboardingStartLine({ ok: false, message })),
    unreachableLine(new Error(pathy)),
    onboardingButton(true, false, READY).label,
    ...suggestionsLines({ ok: false, reason: "suggestions-unreadable", message: SUGGESTION_REFUSALS["suggestions-unreadable"] }),
    ...suggestionsLines({ ok: false, reason: "settings-invalid" }),
    ...(["written", "unchanged", "new-beside"] as const).map((page) => acceptNotice(accepted({ page, closed: false }))),
    acceptNotice(accepted({ page: "failed", pageMessage: pathy })),
    ...ADD_TYPE_REFUSALS.map((refusal) => acceptNotice({ ok: false, reason: "type-refused", refusal, message: pathy })),
    acceptNotice({ ok: false, reason: "type-failed", message: pathy }),
    acceptNotice({ ok: false, reason: "suggestions-unreadable", message: SUGGESTION_REFUSALS["suggestions-unreadable"] }),
    acceptNotice({ ok: false, reason: "suggestion-not-open", message: SUGGESTION_REFUSALS["suggestion-not-open"] }),
    acceptNotice({ ok: false, reason: "settings-invalid" }),
    skipNotice({ ok: true }),
    skipNotice({ ok: false, reason: "suggestions-unreadable", message: SUGGESTION_REFUSALS["suggestions-unreadable"] }),
    skipNotice({ ok: false, reason: "suggestion-not-open", message: SUGGESTION_REFUSALS["suggestion-not-open"] }),
    skipNotice({ ok: false, reason: "unwritable", message: SUGGESTION_REFUSALS.unwritable }),
    skipNotice({ ok: false, reason: "settings-invalid" }),
  ];

  it("the matcher flags every server sentence the panel is handed, and the old lines, and clears a plain line", () => {
    const offenders = [
      ...SERVER_SENTENCES,
      pathy,
      SUGGESTION_REFUSALS["suggestions-unreadable"],
      "The last Shape my brain run found 1 new suggestion.",
      "You had edited ontology.md, so Zaki saved its new version beside it as ontology.md.zaki-new.",
    ];
    expect([offenders.filter((line) => !flagged(line)), flagged("Zaki could not add this kind of page. Try again.")]).toEqual([[], false]);
  });

  it("no line the panel can print is flagged, over every answer shape", () => {
    expect([lines.length > 40, lines.filter((line) => line === null || flagged(line))]).toEqual([true, []]);
  });
});

// A SOURCE PIN, not a runtime guard (T-0169): the strip and first run print no error's own text; their failure line
// is unreachableLine's. Positive control: a planted sample of the old helper, which the pattern must find.
describe("onboarding strip and first run error-text pin", () => {
  const ERROR_TEXT = /\.message\b|String\(error\)/;
  const PLANTED = 'const unreachable = (error: unknown) => "Could not reach the Zaki plugin: " + (error instanceof Error ? error.message : String(error));';
  const readsErrorText = (file: string) => ERROR_TEXT.test(readFileSync(join(dirname(fileURLToPath(import.meta.url)), file), "utf8"));
  it("onboarding strip and first-run view read no error's text when the planted sample (positive control) does", () => {
    expect([ERROR_TEXT.test(PLANTED), readsErrorText("onboarding-strip.tsx"), readsErrorText("first-run-view.tsx")]).toEqual([true, false, false]);
  });
});
