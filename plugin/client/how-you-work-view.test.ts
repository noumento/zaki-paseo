// STY-4, UI-10, UI-18 (BT-5h/T-0245): a SOURCE PIN, because no unit test renders a React Native screen. A style line
// can hold a code fence opener, a quote before a heading, an HTML tag or a javascript: link (T-0224 N4), so the How you
// work view draws each line as plain Text: the file names no markdown, link-opening or web-view component, no Text in
// it is pressable, and That's wrong sends the file by `person` (null for the style file, the slug for a person).
// Boundary: this reads how-you-work-view.tsx and brain-correction.tsx only, not the modules they import; what the
// screen shows is proved by the walk in the real app (T-0241).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(join(HERE, file), "utf8");

/**
 * Each component, call or prop that could turn a line into markup or a link. The WHOLE file text is scanned, comments
 * and strings included (red-team S1: a comment stripper that does not know strings let a hazard after a "//" in a
 * string through), so the view's own comments name none of these.
 */
const HAZARDS: readonly (readonly [string, RegExp])[] = [
  ["Markdown", /\bMarkdown\b/],
  ["Linking", /\bLinking\b/],
  ["openExternal", /\bopenExternal\b/],
  ["openURL", /\bopenURL\b/],
  ["WebView", /\bWebView\b/],
  ["dangerouslySetInnerHTML", /\bdangerouslySetInnerHTML\b/],
  ["StreamedText", /\bStreamedText\b/],
  ["href", /\bhref\b/],
  ["onLongPress", /\bonLongPress\b/],
  ["link role", /\b(?:accessibilityRole|role)\s*=\s*\{?\s*["'`]link["'`]/],
];
function renderHazards(text: string): string[] {
  return HAZARDS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

/**
 * Every Text element, from "<Text" to its "</Text>" (or "/>" when that comes first), that carries onPress, onLongPress
 * or href. Bounded by the closing tag, not by the first ">", so an arrow function in an earlier prop cannot end it.
 */
function pressableTexts(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/<Text\b/g)) {
    const after = text.slice(match.index);
    const ends = [after.indexOf("</Text>"), after.indexOf("/>")].filter((at) => at >= 0);
    const element = after.slice(0, ends.length === 0 ? after.length : Math.min(...ends));
    if (/\b(?:onPress|onLongPress|href)\b/.test(element)) found.push(element);
  }
  return found;
}

/** The source of one top-level function, from its declaration to the next top-level declaration or the end. */
function span(text: string, head: string): string {
  const start = text.indexOf(head);
  if (start < 0) return "";
  const rest = text.slice(start + head.length);
  const next = rest.search(/\n(?:export )?(?:function|const|type|interface) /);
  return head + (next < 0 ? rest : rest.slice(0, next));
}

const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("the How you work view draws a style line as plain text (STY-4, UI-18)", () => {
  it("renderHazards flags each hazard in each form it can be written", () => {
    expect([
      renderHazards('import { Markdown } from "@getpaseo/plugin/client/ui";'),
      renderHazards('import { Linking, Text } from "react-native";'),
      renderHazards("RN.Linking.openURL(line);"),
      renderHazards("openExternal(line).catch(() => null);"),
      renderHazards("<WebView source={{ html: line }} />"),
      renderHazards("<div dangerouslySetInnerHTML={{ __html: line }} />"),
      renderHazards("<StreamedText text={line} />"),
      renderHazards("<Text href={line}>{line}</Text>"),
      renderHazards("<Text onLongPress={() => open(line)}>{line}</Text>"),
      renderHazards('<Text accessibilityRole="link">{line}</Text>'),
      renderHazards("<Text role={'link'}>{line}</Text>"),
    ]).toEqual([
      ["Markdown"],
      ["Linking"],
      ["Linking", "openURL"],
      ["openExternal"],
      ["WebView"],
      ["dangerouslySetInnerHTML"],
      ["StreamedText"],
      ["href"],
      ["onLongPress"],
      ["link role"],
      ["link role"],
    ]);
  });

  it("renderHazards flags a hazard the red-team hid behind a comment marker inside a string, and one in a comment", () => {
    expect([
      renderHazards('const sep = "a // b"; Linking.openURL(line);'),
      renderHazards('const s = "/*"; Linking.openURL(x); const t = "*/";'),
      renderHazards("// Markdown here"),
    ]).toEqual([["Linking", "openURL"], ["Linking", "openURL"], ["Markdown"]]);
  });

  it("renderHazards clears a name that only contains a hazard and a role that is not a link (near misses)", () => {
    expect([
      renderHazards("const markdownish = noteMarkdown; const LinkingLine = 1; const openExternally = 2; const hrefs = 3;"),
      renderHazards('<Pressable accessibilityRole="button" onPress={go}><Text>{line}</Text></Pressable>'),
      renderHazards('const url = "https://example.com"; const linked = "linkedin";'),
    ]).toEqual([[], [], []]);
  });

  it("pressableTexts flags a Text carrying onPress, onLongPress or href, even after an arrow function prop", () => {
    expect(
      [
        "<Text style={s} onPress={() => go(line)}>{line}</Text>",
        "<Text style={s} onLayout={() => f()} onPress={() => open(line)}>{line}</Text>",
        "<Text\n  style={s}\n  onLongPress={() => open(line)}\n>\n  {line}\n</Text>",
        "<Text href={line}>{line}</Text>",
        "<Text href={line} />",
      ].map((element) => pressableTexts(element).length),
    ).toEqual([1, 1, 1, 1, 1]);
  });

  it("pressableTexts clears a plain Text, a Text beside a pressable, and a TextInput (near misses)", () => {
    expect(
      [
        "<Text style={styles.lineText}>{line}</Text>",
        '<Text style={s}>{line}</Text><Button label="x" onPress={go} />',
        "<Pressable onPress={go}><Text>{line}</Text></Pressable>",
        "<TextInput onChangeText={set} onPress={go} />",
      ].map((element) => pressableTexts(element).length),
    ).toEqual([0, 0, 0, 0]);
  });

  // BT-5h/T-0231 (LRN-4, UI-18): the skill cards on Today draw a skill's files, its try, his version and chat titles,
  // all text from a file, so their view is held to the same rule.
  it.each(["how-you-work-view.tsx", "skill-cards.tsx"])("%s names no markdown, link-opening or web-view component, and no Text in it is pressable", (file) => {
    const text = read(file);
    expect([text.length > 1000, (text.match(/<Text\b/g) ?? []).length > 5, renderHazards(text), pressableTexts(text)]).toEqual([true, true, [], []]);
  });

  it("each style line is one plain Text holding the line", () => {
    const page = span(read("how-you-work-view.tsx"), "function StylePageView(");
    expect([page.length > 500, count(page, "<Text style={styles.lineText}>{line}</Text>"), count(page, ">{line}<")]).toEqual([true, 1, 1]);
  });

  it("span ends at the next top-level declaration (matcher control)", () => {
    const planted = "function StylePageView() {\n  return <Text>{line}</Text>;\n}\nfunction Other() {}";
    expect([span(planted, "function StylePageView(").includes("function Other"), span(planted, "function StylePageView(").includes("{line}")]).toEqual([false, true]);
  });
});

describe("That's wrong on a style line names the file by person (STY-4, UI-10)", () => {
  it("StyleThatsWrong sends the person, the line as drawn and his words to style.line.correct", () => {
    const box = span(read("brain-correction.tsx"), "export function StyleThatsWrong(");
    expect([count(box, "useRpc(styleLineCorrectRpc)"), count(box, "correct({ person: props.person, line: props.line, correction })"), count(box, "styleCorrectionLine(answer)")]).toEqual([1, 1, 1]);
  });

  it("the style page offers That's wrong on each line with the page's person and that same line", () => {
    const page = span(read("how-you-work-view.tsx"), "function StylePageView(");
    expect(count(page, "<StyleThatsWrong person={model.person} line={line} ")).toBe(1);
  });
});

// BT-5h/T-0231 (LRN-4, LRN-5, UI-18): a SOURCE PIN over skill-cards.tsx. Each text from a file is drawn once, as the
// only child of a plain Text with a style and nothing else; Approve sends approveInput(card), the digest the list gave,
// and its notice reads the answer. Boundary: this reads skill-cards.tsx only; what the screen shows is the walk (T-0241).
describe("the skill cards draw every text from a file as plain text and send the listed digest (LRN-4, LRN-5)", () => {
  const view = () => read("skill-cards.tsx");
  const PLAIN_TEXTS = ["{file.text}", "{file.heading}", "{card.heading}", "{card.version}", "{card.tryView.output}", "{card.tryView.his}", "{card.tryView.on}", "{card.tryView.line}", "{title}", "{chatLine}", "{line}", "{notice}"];

  it.each(PLAIN_TEXTS)("%s is drawn once, as the only child of a plain Text", (child) => {
    const text = view();
    const element = new RegExp("<Text(?: key=\\{[^}]*\\})? style=\\{styles\\.\\w+\\}>" + child.replace(/[{}.]/g, (c) => "\\" + c) + "</Text>", "g");
    expect([(text.match(element) ?? []).length, count(text, child)]).toEqual([1, 1]);
  });

  it("the plain Text matcher refuses a Markdown, a pressable Text and an extra prop (matcher control)", () => {
    const element = /<Text(?: key=\{[^}]*\})? style=\{styles\.\w+\}>\{file\.text\}<\/Text>/g;
    expect(
      [
        "<Text style={styles.lineText}>{file.text}</Text>",
        '<Text key={"f|" + i} style={styles.lineText}>{file.text}</Text>',
        "<Markdown style={styles.lineText}>{file.text}</Markdown>",
        "<Text style={styles.lineText} onPress={go}>{file.text}</Text>",
        "<Text selectable style={styles.lineText}>{file.text}</Text>",
      ].map((line) => (line.match(element) ?? []).length),
    ).toEqual([1, 1, 0, 0, 0]);
  });

  it("Approve sends approveInput(card) and its notice reads only the answer", () => {
    const text = view();
    expect([
      count(text, "approveNotice(await rpc.current.approve(approveInput(card)))"),
      count(text, "approveNotice("),
      count(text, "approve(approveInput(card))"),
      count(text, "rpc.current.approve("),
      count(text, "cardDigest"),
      /createHash|sha256|SHA-256|crypto|subtle/i.test(text),
    ]).toEqual([1, 1, 1, 1, 0, false]);
  });

  // rt1 S1: the plain-Text pins above bind each element's shape; this binds what Text IS. A Text taken from any other
  // module (a wrapper that draws markup, or another component imported under the name Text) fails here.
  it("Text is React Native's own: one import from react-native, and no other import names Text", () => {
    const imports = view().match(/^import [^;]*;$/gm) ?? [];
    const naming = imports.filter((line) => /\bText\b/.test(line.replace(/\bTextInput\b/g, "")));
    expect([imports.length > 5, naming]).toEqual([true, ['import { Text, View } from "react-native";']]);
  });

  it("the Text import matcher flags an aliased or a wrapped Text and clears TextInput (matcher control)", () => {
    const naming = (line: string) => /\bText\b/.test(line.replace(/\bTextInput\b/g, ""));
    expect(
      [
        'import { Prose as Text } from "./ui/components";',
        'import { Text } from "./ui/rich-text";',
        'import { TextInput } from "@getpaseo/plugin/client/ui";',
        'import { Button, useLook } from "./ui/components";',
      ].map(naming),
    ).toEqual([true, true, false, false]);
  });

  it("Not yet keeps the box open with his words unless it saved", () => {
    const text = view();
    expect([count(text, "notYetStaysOpen(answer)"), count(text, "if (!staysOpen) setNoting(null);")]).toEqual([1, 1]);
  });
});

// BT-5i/T-0260 rt1 S2 (INT-2, TRU-1, UI-18): a SOURCE PIN over the two new Today cards, as above for skill-cards.tsx.
// Each text from a file (the kind of work's name, a chat title) and each sentence is drawn once, as the only child of a
// plain Text with one style; Yes sends acceptInput(card) unchanged. Boundary: reads the two views only; the walk shows
// what the screen draws.
describe("the interview and trust cards draw text as plain text and Yes sends the listed card (T-0260)", () => {
  const plain = (child: string) => new RegExp("<Text(?: key=\\{[^}]*\\})? style=\\{(?:styles\\.\\w+|\\{[^{}]*\\})\\}>" + child.replace(/[{}.]/g, (c) => "\\" + c) + "</Text>", "g");

  it.each(["interview-card.tsx", "trust-cards.tsx"])("%s names no markdown, link-opening or web-view component, no pressable Text, and only React Native's Text", (file) => {
    const text = read(file);
    const naming = (text.match(/^import [^;]*;$/gm) ?? []).filter((line) => /\bText\b/.test(line.replace(/\bTextInput\b/g, "")));
    expect([text.length > 1000, (text.match(/<Text\b/g) ?? []).length >= 4, renderHazards(text), pressableTexts(text), naming]).toEqual([true, true, [], [], ['import { Text, View } from "react-native";']]);
  });

  it.each([
    ["interview-card.tsx", "{model.card.heading}"],
    ["interview-card.tsx", "{model.card.minutes}"],
    ["interview-card.tsx", "{line}"],
    ["interview-card.tsx", "{notice}"],
    ["trust-cards.tsx", "{card.heading}"],
    ["trust-cards.tsx", "{chat.title}"],
    ["trust-cards.tsx", "{chat.kept}"],
    ["trust-cards.tsx", "{card.now}"],
    ["trust-cards.tsx", "{card.moved}"],
    ["trust-cards.tsx", "{card.proposed}"],
    ["trust-cards.tsx", "{card.proposedLine}"],
    ["trust-cards.tsx", "{card.always}"],
    ["trust-cards.tsx", "{chatLine}"],
    ["trust-cards.tsx", "{line}"],
    ["trust-cards.tsx", "{notice}"],
  ])("%s draws %s once, as the only child of a plain Text", (file, child) => {
    const text = read(file);
    expect([(text.match(plain(child)) ?? []).length, count(text, child)]).toEqual([1, 1]);
  });

  it("the plain Text matcher takes a named or an inline style and refuses a Markdown, a pressable Text and an extra prop (matcher control)", () => {
    expect(
      [
        "<Text style={styles.rowSubtitle}>{chat.title}</Text>",
        '<Text style={{ color: colors.foreground, fontWeight: "700" }}>{chat.title}</Text>',
        "<Markdown style={styles.rowSubtitle}>{chat.title}</Markdown>",
        "<Text style={styles.rowSubtitle} onPress={go}>{chat.title}</Text>",
        "<Text selectable style={styles.rowSubtitle}>{chat.title}</Text>",
      ].map((line) => (line.match(plain("{chat.title}")) ?? []).length),
    ).toEqual([1, 1, 0, 0, 0]);
  });

  it("Yes sends acceptInput(card) unchanged and Not now sends only the card's id", () => {
    const text = read("trust-cards.tsx");
    expect([
      count(text, "accept: (card) => act(async () => acceptNotice(await rpc.current.accept(acceptInput(card)))),"),
      count(text, "rpc.current.accept("),
      count(text, "onPress={() => props.state.accept(card)}"),
      count(text, "dismiss: (id) => act(async () => dismissNotice(await rpc.current.dismiss({ id }))),"),
      count(text, "rpc.current.dismiss("),
      count(text, "onPress={() => props.state.dismiss(card.id)}"),
    ]).toEqual([1, 1, 1, 1, 1, 1]);
  });
});
