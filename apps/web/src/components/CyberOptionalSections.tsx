import { portfolioLinkedText } from "./portfolioLinkedText";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ResumeDisplayItem } from "../../../../packages/contracts/src/config";
import { CyberLightbox } from "./CyberLightbox";
import { CyberAwardDeck } from "./CyberAwardDeck";
import { PortfolioLinks } from "./PortfolioLinks";
import { presentOptionalEntry, type OptionalSectionKind } from "../lib/cyber-optional-content";
import { cyberCardPointerLeave, cyberCardPointerMove } from "../lib/cyber-pointer-fx";
import { ResumeSupplement, type ResumeImageResolver } from "./ResumeDisplay";

type SectionProps = {
  items: readonly ResumeDisplayItem[];
  resolveResumeImage: ResumeImageResolver;
  animate: boolean;
};

const LEVEL_KEY_RE = /^(?:level|awardLevel|级别|获奖级别)$/iu;
const METRIC_RE = /^(\d+(?:\.\d+)?)(\D*)$/u;
const TIER_TONES = ["champagne", "violet", "cyan", "rose"] as const;

function parseMetric(raw: string): { num: number; unit: string } | null {
  const match = raw.trim().match(METRIC_RE);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  return { num, unit: match[2].trim() };
}

function awardLevelValues(item: ResumeDisplayItem): string[] {
  return item.facts
    .filter(fact => fact.value.trim() && (LEVEL_KEY_RE.test(fact.key.trim()) || LEVEL_KEY_RE.test(fact.label.trim())))
    .map(fact => fact.value.trim());
}

function pickHighlightTone(label: string, index: number, total?: true): string {
  if (total) return "total";
  if (/国际|global|world|intl/iu.test(label)) return "cyan";
  if (/国家|全国|国奖|national/iu.test(label)) return "champagne";
  if (/省|region|province|市/iu.test(label)) return "violet";
  if (/校|院|campus/iu.test(label)) return "rose";
  return TIER_TONES[index % TIER_TONES.length];
}

function AwardEmblem({ featured = false }: { featured?: boolean }) {
  return (
    <span className={`cyber-optional-emblem${featured ? " cyber-optional-emblem--featured" : ""}`} aria-hidden="true">
      <svg viewBox="0 0 28 28" fill="none">
        <path d="M14 2.5L23.5 8V20L14 25.5L4.5 20V8L14 2.5Z" stroke="currentColor" strokeWidth="1.2" opacity="0.55" />
        <path d="M14 7L16.2 11.8L21.4 12.3L17.5 15.8L18.6 21L14 18.2L9.4 21L10.5 15.8L6.6 12.3L11.8 11.8L14 7Z"
          fill="currentColor" opacity="0.9" />
      </svg>
    </span>
  );
}

function CampusEmblem() {
  return (
    <span className="cyber-optional-emblem cyber-optional-emblem--campus" aria-hidden="true">
      <svg viewBox="0 0 28 28" fill="none">
        <rect x="5" y="5" width="18" height="18" rx="4" transform="rotate(45 14 14)" stroke="currentColor" strokeWidth="1.2" opacity="0.55" />
        <circle cx="14" cy="14" r="3.4" fill="currentColor" opacity="0.9" />
      </svg>
    </span>
  );
}

function AwardEvidence({ item, resolveResumeImage }: { item: ResumeDisplayItem; resolveResumeImage: ResumeImageResolver }) {
  const images = item.supplement.images;
  const [zoomIndex, setZoomIndex] = useState<number | null>(null);
  const cover = images[0];
  const selected = zoomIndex === null ? undefined : images[zoomIndex];
  const caption = (index: number) => images[index].caption.trim() || `${item.title || "奖项"} · 附图 ${index + 1}`;

  return <>
    <figure className="cyber-award-evidence">
      <button type="button" className="cyber-award-preview" aria-haspopup="dialog"
        aria-label={`查看大图：${caption(0)}`} onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setZoomIndex(0);
        }}>
        <img loading="lazy" decoding="async" src={resolveResumeImage(cover.imageId)} alt={caption(0)} />
        <span className="cyber-award-zoom" aria-hidden="true">
          {images.length > 1 && <span>{images.length} 张</span>}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7" />
          </svg>
        </span>
      </button>
      {cover.caption.trim() && cover.caption.trim() !== item.title.trim() && <figcaption>{portfolioLinkedText(cover.caption)}</figcaption>}
    </figure>
    {selected && zoomIndex !== null && <CyberLightbox src={resolveResumeImage(selected.imageId)} caption={caption(zoomIndex)}
      onClose={() => setZoomIndex(null)}
      gallery={images.length > 1 ? { index: zoomIndex, count: images.length, select: setZoomIndex } : undefined} />}
  </>;
}

function OptionalEntry({ item, presentation, index, kind, resolveResumeImage, animate }: {
  item: ResumeDisplayItem;
  presentation: ReturnType<typeof presentOptionalEntry>;
  index: number;
  kind: OptionalSectionKind;
  resolveResumeImage: ResumeImageResolver;
  animate: boolean;
}) {
  const { summary, period, metadata, highlights, supplementalFacts } = presentation;
  const source = item.sourceText?.trim();
  const { text, images } = item.supplement;
  const isAward = kind === "awards";
  const hasEvidence = isAward && images.length > 0;
  const compact = isAward && !hasEvidence && highlights.length === 0;
  const totalHighlight = highlights.find(entry => entry.total);
  const hasTotal = Boolean(totalHighlight);
  const totalMetric = totalHighlight && parseMetric(totalHighlight.value);

  let tierCounter = 0;

  return (
    <article
      className="cyber-optional-entry"
      data-item-id={item.itemId}
      data-has-total={hasTotal || undefined}
      data-award-layout={isAward ? (hasEvidence ? "evidence" : compact ? "compact" : "metrics") : undefined}
      onPointerMove={event => cyberCardPointerMove(event, animate, compact ? 0 : hasTotal ? 1.8 : 2.8)}
      onPointerLeave={cyberCardPointerLeave}
    >
      <span className="cyber-card-corners" aria-hidden="true" />
      {hasEvidence && <AwardEvidence item={item} resolveResumeImage={resolveResumeImage} />}
      {!hasEvidence && !compact && <div className="cyber-optional-entry-head">
        <span className="cyber-optional-index" aria-hidden="true">
          {String(index + 1).padStart(2, "0")}
        </span>
        {isAward ? <AwardEmblem featured={hasTotal} /> : <CampusEmblem />}
      </div>}

      {item.title.trim() && <h3>{portfolioLinkedText(item.title)}</h3>}
      {(metadata.length > 0 || period) && <dl className="cyber-optional-meta">
        {metadata.map(fact => <div key={fact.key}><dt>{fact.label}</dt><dd>{portfolioLinkedText(fact.value)}</dd></div>)}
        {period && <div><dt>时间</dt><dd>{portfolioLinkedText(period)}</dd></div>}
      </dl>}

      {highlights.length > 0 && <dl
        className={`cyber-optional-highlights${hasTotal ? " cyber-optional-highlights--telemetry" : ""}`}
        aria-label={isAward ? "竞赛奖项统计" : "实践成果"}
      >
        {highlights.map(({ id, label, value, total }) => {
          const parsed = parseMetric(value);
          const share = totalMetric && totalMetric.num > 0 && parsed && parsed.unit === totalMetric.unit && parsed.num <= totalMetric.num
            ? (parsed.num / totalMetric.num) * 100
            : undefined;
          const tone = isAward ? pickHighlightTone(label, tierCounter, total) : "campus";
          if (!total) tierCounter += 1;
          return (
            <div
              key={id ?? JSON.stringify([label, value])}
              data-total={total || undefined}
              data-tone={tone}
              style={share !== undefined ? { ["--metric-share" as string]: `${share}%` } : undefined}
            >
              <dt>{label}</dt>
              <dd>{value}</dd>
              {share !== undefined && (
                <span className="cyber-metric-bar" aria-hidden="true">
                  <i />
                </span>
              )}
            </div>
          );
        })}
      </dl>}

      {summary.trim() && <p className="cyber-optional-summary cyber-preserve-lines">{portfolioLinkedText(summary)}</p>}
      {(text.trim() || supplementalFacts.length > 0) && <ResumeSupplement
        item={{ ...item, facts: supplementalFacts, supplement: { text, links: [], images: [] } }}
        resolveImage={resolveResumeImage} />}
      {source && source !== item.details.trim() && <details className="cyber-text-detail">
        <summary>查看详情</summary>
        <div className="cyber-detail-body"><p>{portfolioLinkedText(item.sourceText)}</p></div>
      </details>}
      <PortfolioLinks links={item.supplement.links} />
      {!isAward && images.length > 0 && <details className="cyber-text-detail cyber-optional-evidence">
        <summary>查看补充资料</summary>
        <ResumeSupplement item={{ ...item, facts: [], supplement: { text: "", links: [], images } }}
          resolveImage={resolveResumeImage} />
      </details>}
    </article>
  );
}

function OptionalSection({ kind, title, eyebrow, items, resolveResumeImage, animate }: SectionProps & {
  kind: OptionalSectionKind;
  title: string;
  eyebrow: string;
}) {
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const [selectedLevel, setSelectedLevel] = useState<string | null>(null);

  const levelOptions = useMemo(() => {
    if (kind !== "awards" || items.length < 2) return [];
    const seen = new Set<string>();
    for (const item of items) {
      for (const value of awardLevelValues(item)) seen.add(value);
    }
    return seen.size >= 2 ? [...seen] : [];
  }, [items, kind]);

  const activeLevel = selectedLevel && levelOptions.includes(selectedLevel) ? selectedLevel : null;
  const visibleEntries = useMemo(() => {
    const indexed = items.map((item, originalIndex) => {
      return { item, originalIndex, presentation: presentOptionalEntry(item, kind) };
    });
    if (activeLevel === null) return indexed;
    return indexed.filter(({ item }) => awardLevelValues(item).includes(activeLevel));
  }, [activeLevel, items, kind]);

  useEffect(() => {
    const section = sectionRef.current;
    if (!animate || !section || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      section.setAttribute("data-revealed", "");
      observer.disconnect();
    }, { rootMargin: "0px 0px -10% 0px" });
    observer.observe(section);
    return () => {
      observer.disconnect();
      section.removeAttribute("data-revealed");
    };
  }, [animate]);

  const renderItem = ({ item, originalIndex, presentation }: (typeof visibleEntries)[number]) => <OptionalEntry
    item={item} index={originalIndex} presentation={presentation} kind={kind} resolveResumeImage={resolveResumeImage} animate={animate} />;

  if (items.length === 0) return null;
  const variant = kind === "awards" ? "awards" : "campus";
  let body;
  if (visibleEntries.length === 1) {
    body = renderItem(visibleEntries[0]);
  } else if (kind === "awards") {
    body = <CyberAwardDeck key={activeLevel} cards={visibleEntries.map(entry => ({
      id: entry.item.itemId, title: entry.item.title, content: renderItem(entry)
    }))} />;
  } else {
    body = <ol className="cyber-optional-list" role="list">
      {visibleEntries.map(entry => <li key={entry.item.itemId}>{renderItem(entry)}</li>)}
    </ol>;
  }
  return (
    <section
      className={`cyber-optional-section cyber-optional-section--${variant} cyber-page-width`}
      id={kind}
      aria-labelledby={headingId}
      ref={sectionRef}
      data-single={items.length === 1 || undefined}
    >
      <div className="cyber-optional-header">
        <div>
          <p className="cyber-eyebrow">{eyebrow}</p>
          <h2 id={headingId}>{title}</h2>
        </div>
        <div className="cyber-optional-status" role="status" aria-atomic="true">
          <span>{visibleEntries.length}</span><small>{kind === "awards" ? "条获奖记录" : "条经历"}</small>
        </div>
      </div>
      <div className="cyber-section-rail" aria-hidden="true" />
      {levelOptions.length >= 2 && (
        <div className="cyber-award-filters" role="group" aria-label="按奖项级别筛选">
          <button type="button" aria-pressed={activeLevel === null} onClick={() => setSelectedLevel(null)}>
            全部 <span>{String(items.length).padStart(2, "0")}</span>
          </button>
          {levelOptions.map(level => {
            const count = items.filter(item => awardLevelValues(item).includes(level)).length;
            return (
              <button key={level} type="button" aria-pressed={activeLevel === level} onClick={() => setSelectedLevel(level)}>
                {level} <span>{String(count).padStart(2, "0")}</span>
              </button>
            );
          })}
        </div>
      )}
      {body}
    </section>
  );
}

export function CyberCampusSection(props: SectionProps) {
  return <OptionalSection {...props} kind="campusExperience" title="校园经历" eyebrow="CAMPUS ARCHIVE" />;
}

export function CyberAwardsSection(props: SectionProps) {
  return <OptionalSection {...props} kind="awards" title="荣誉奖项" eyebrow="ACHIEVEMENTS / HONORS" />;
}
