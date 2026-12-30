import type { ReactNode } from "react";
import { portfolioTextLinks } from "../lib/portfolio-text-links";

export function portfolioLinkedText(text: string | undefined): ReactNode {
  if (!text) return text;
  const links = portfolioTextLinks(text);
  if (!links.length) return text;
  const result: ReactNode[] = [];
  let from = 0;
  for (const { start, end, href } of links) {
    result.push(text.slice(from, start), <a key={start} className="portfolio-inline-link"
      href={href} target="_blank" rel="noopener noreferrer">{text.slice(start, end)}</a>);
    from = end;
  }
  result.push(text.slice(from));
  return result;
}
