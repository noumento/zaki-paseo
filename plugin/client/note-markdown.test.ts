// A gathered note rendered as markdown must not fetch anything or open anything but a web page
// (GTH-10, GTH-6, critical path 4). Paseo's renderer loads remote images on render and opens
// pressed links; noteMarkdown backslash-escapes every character that starts a link, an image,
// raw HTML or a non-web autolink.
import { describe, expect, it } from "vitest";
import { noteMarkdown } from "./note-markdown";

// [arm, outsider text, expected output]
const ATTACKS: Array<[string, string, string]> = [
  ["javascript link", "[x](javascript:alert(1))", "\\[x\\](javascript\\:alert(1))"],
  ["mixed-case scheme", "[x](JaVaScRiPt:alert(1))", "\\[x\\](JaVaScRiPt\\:alert(1))"],
  ["entity-encoded bracket and scheme", "&#91;x&#93;(javascript&#58;y)", "&#91;x&#93;(javascript&#58;y)"],
  ["percent-encoded scheme", "[x](javascript%3Ay)", "\\[x\\](javascript%3Ay)"],
  ["newline inside the scheme", "[x](java\nscript:y)", "\\[x\\](java\nscript\\:y)"],
  ["angle autolink", "<javascript:alert(1)>", "\\<javascript\\:alert(1)>"],
  ["angle web autolink", "<https://example.com/a>", "\\<https://example.com/a>"],
  ["email autolink", "write to a@b.c", "write to a\\@b.c"],
  ["mailto link", "[m](mailto:a@b.c)", "\\[m\\](mailto\\:a\\@b.c)"],
  ["ftp autolink", "ftp://x.example/f", "ftp\\://x.example/f"],
  ["xmpp autolink", "xmpp:a@b.c", "xmpp\\:a\\@b.c"],
  ["file link", "[f](file:///etc/hosts)", "\\[f\\](file\\:///etc/hosts)"],
  ["path link", "[p](/etc/hosts)", "\\[p\\](/etc/hosts)"],
  ["reference-style definition", "[x][r]\n\n[r]: javascript:y", "\\[x\\]\\[r\\]\n\n\\[r\\]\\: javascript\\:y"],
  ["inline image", "![t](https://track.example/p.png)", "!\\[t\\](https://track.example/p.png)"],
  ["reference image", "![t][r]\n\n[r]: https://track.example/p.png", "!\\[t\\]\\[r\\]\n\n\\[r\\]\\: https://track.example/p.png"],
  ["raw HTML image", '<img src="https://track.example/p.png">', '\\<img src="https://track.example/p.png">'],
  ["raw HTML link", '<a href="file:///etc/hosts">x</a>', '\\<a href="file\\:///etc/hosts">x\\</a>'],
  ["pre-escaped bracket", "\\[x](javascript:y)", "\\\\\\[x\\](javascript\\:y)"],
];

describe("noteMarkdown", () => {
  it.each(ATTACKS)("noteMarkdown escapes a %s", (_arm, input, expected) => {
    expect(noteMarkdown(input)).toBe(expected);
  });

  it("noteMarkdown keeps a bare web address as written", () => {
    expect(noteMarkdown("see https://example.com/a?b=1 and http://example.org")).toBe("see https://example.com/a?b=1 and http://example.org");
  });

  it("noteMarkdown keeps plain prose, headings and lists as written", () => {
    expect(noteMarkdown("# Title\n\n- one\n- **two**\r\n")).toBe("# Title\n\n- one\n- **two**\r\n");
  });

  // The escape adds only backslashes: removing each added one gives back the outsider text.
  it("noteMarkdown output unescapes to the original text for every arm", () => {
    const unescape = (s: string) => s.replace(/\\([\\[\]<@:])/g, "$1");
    expect(ATTACKS.map(([, input]) => unescape(noteMarkdown(input)))).toEqual(ATTACKS.map(([, input]) => input));
  });

  // Parser independence: in the output, every character that can start link, image, HTML or
  // autolink syntax sits behind its own backslash, except the colon of a web address.
  it("noteMarkdown leaves no unescaped link-forming character in any arm", () => {
    const unescaped = (s: string) => {
      const found: string[] = [];
      for (let i = 0; i < s.length; i++) {
        if (s[i] === "\\") {
          i++;
          continue;
        }
        if ("[]<@".includes(s[i])) found.push(s[i]);
        const webAddress = /https?$/i.test(s.slice(0, i)) && s.startsWith("://", i);
        if (s[i] === ":" && !webAddress) found.push(":");
      }
      return found;
    };
    expect(ATTACKS.flatMap(([, input]) => unescaped(noteMarkdown(input)))).toEqual([]);
    expect(unescaped("[x](y) a@b <c> d:e")).toEqual(["[", "]", "@", "<", ":"]);
  });
});
