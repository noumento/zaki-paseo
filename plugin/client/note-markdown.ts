// A gathered note is text outsiders wrote (GTH-6); the Zaki screen renders it with Paseo's Markdown,
// which loads a remote image as soon as it renders and opens a pressed link.
//
// Every character that starts markdown link, image, raw HTML or autolink syntax is backslash-
// escaped: "[" and "]" (links, images, reference definitions), "<" (raw HTML, angle autolinks),
// "@" (email autolinks) and ":" (scheme autolinks such as ftp: or xmpp:), except the colon of a
// lower-case "http://" or "https://". "\" is escaped too, so a backslash already in the note cannot
// cancel an escape. Inside code blocks the added backslashes show as written.
// Not covered: Paseo also turns plain text that looks like a web address or a local file path
// into a tappable link; those are left as written.
const LINK_FORMING = /https?:\/\/|[\\[\]<@:]/g;

export function noteMarkdown(text: string): string {
  return text.replace(LINK_FORMING, (match) => (match.length > 1 ? match : "\\" + match));
}
