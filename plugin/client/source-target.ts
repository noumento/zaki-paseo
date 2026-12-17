// Where a source link may lead (BT-4/T-0104: PG-7, PRJ-7, PRJ-8). A task's or a suggestion's source link
// is text a compile wrote from outsiders' notes, so the board decides what pressing it does from its
// shape alone. A page link (projects/{slug}/pages/{page path}, PG-7) opens only through the page store's
// route, never as a web address. An http or https link opens only when openableLink passes it. Anything
// else is shown as plain text and cannot be pressed.
import { isPagePath } from "../shared/page-names";
import { isProjectSlug, PAGES_FOLDER, PROJECTS_FOLDER } from "../shared/projects";

/** Only an http or https link with a host and no whitespace or control character is opened. */
const OPENABLE_LINK = /^https?:\/\/[^\s\u0000-\u001f\u007f/][^\s\u0000-\u001f\u007f]*$/i;

export function openableLink(link: string): string | null {
  return OPENABLE_LINK.test(link) ? link : null;
}

/** R2: what the board says for a page link until the Zaki screen's projects view (T-0100) can open a page. */
export const OPEN_PAGE_LINE = "Open this page from the project's page list on the Zaki screen.";

export type SourceTarget = { kind: "page"; slug: string; path: string } | { kind: "web"; url: string } | { kind: "none" };

const NOWHERE: SourceTarget = { kind: "none" };

/**
 * A link that starts projects/{x}/pages/ is a page link or nothing: its slug must pass the slug check and
 * the rest the page path check (PG-1), or it leads nowhere. It is never tried as a web address.
 */
export function sourceTarget(link: string): SourceTarget {
  const [projects, slug, pages, ...rest] = link.split("/");
  if (projects === PROJECTS_FOLDER && pages === PAGES_FOLDER && slug !== undefined) {
    const path = rest.join("/");
    return isProjectSlug(slug) && isPagePath(path) ? { kind: "page", slug, path } : NOWHERE;
  }
  const url = openableLink(link);
  return url === null ? NOWHERE : { kind: "web", url };
}
