import LinkifyIt from "linkify-it";
import { validHttpUrl } from "../../../../packages/contracts/src/resume-v2.mjs";

const matcher = new LinkifyIt({ fuzzyEmail: false }).tlds(["dev", "app", "design", "tech", "site", "page", "cloud", "blog", "online", "xyz"], true);

export function portfolioTextLinks(text: string) {
  if (!text.includes(".") && !/https?:\/\//i.test(text)) return [];
  // Match against a copy so Chinese prose delimiters stay outside the URL and all text offsets stay intact.
  const searchable = text.replace(/[。，、；：！？“”‘’《》【】（）「」『』…]|[\u3400-\u9fff](?=https?:\/\/|www\.)/gi, " ");
  const links: { start: number; end: number; href: string }[] = [];
  for (const match of matcher.match(searchable) ?? []) {
    if (match.schema && match.schema !== "http:" && match.schema !== "https:") continue;
    const raw = text.slice(match.index, match.lastIndex);
    // Common filenames share their extensions with country-code domains.
    if (!match.schema && /^[\w-]+\.(?:md|py|rs|sh|pl)$/i.test(raw)) continue;
    const href = match.schema ? raw.replace(/^https?:/i, match.schema) : `https://${raw}`;
    if (validHttpUrl(href)) links.push({ start: match.index, end: match.lastIndex, href });
  }
  return links;
}

/** Keep an entire address when a character-limited project or hero excerpt ends inside it. */
export function portfolioTextExcerpt(text: string, limit: number) {
  const characters = Array.from(text);
  if (characters.length <= limit) return text;
  const cut = characters.slice(0, limit).join("").length;
  const end = portfolioTextLinks(text).find(link => link.start < cut && cut < link.end)?.end ?? cut;
  return end === text.length ? text : text.slice(0, end).trimEnd() + "…";
}
