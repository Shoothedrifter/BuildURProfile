import { validHttpUrl } from '../../../../packages/contracts/src/resume-v2.mjs';

type Link = Readonly<{ label?: string; url: string }>;

/** Public, confirmed links only. Keep the author's order and make the destination visible. */
export function PortfolioLinks({ links }: { links: readonly Link[] }) {
  const safeLinks = links.filter(link => validHttpUrl(link.url));
  if (!safeLinks.length) return null;
  return <ul className="portfolio-links" aria-label="相关链接">
    {safeLinks.map((link, index) => {
      const label = link.label?.trim();
      return <li key={`${link.url}:${index}`}>
        <a className="portfolio-link" href={link.url} target="_blank" rel="noopener noreferrer"
          aria-label={label || link.url} title="在新标签页打开">
          <span className="portfolio-link-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
          <span className="portfolio-link-copy"><span className="portfolio-link-name">{label || link.url}</span>
            {label && <small className="portfolio-link-host">{new URL(link.url).hostname}</small>}
          </span>
          <span className="portfolio-link-arrow" aria-hidden="true">↗</span>
        </a>
      </li>;
    })}
  </ul>;
}
