import { portfolioLinkedText } from "./portfolioLinkedText";
import type { MouseEvent } from "react";
import { macaronImageAlt, type WarmMacaronCard, type WarmMacaronModel, type WarmMacaronSection } from "../lib/warmMacaron";
import type { ResumeImageResolver } from "./ResumeDisplay";
import { PortfolioLinks } from "./PortfolioLinks";

export const MACARON_NEXT_LABEL = "继续下滑，探索更多";

type Props = Readonly<{
  model: WarmMacaronModel;
  resolveResumeImage: ResumeImageResolver;
  onOpenImage?: (src: string, caption: string) => void;
  onOpenProject?: (card: WarmMacaronCard) => void;
  onOpenShowcase?: (card: WarmMacaronCard) => void;
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>, id: string) => void;
  actHref?: (id: string) => string;
}>;

function MacaronEntry({ card, index, sectionId, onOpenProject, onOpenShowcase }: {
  card: WarmMacaronCard; index: number; sectionId: WarmMacaronSection["id"];
  onOpenProject: Props["onOpenProject"]; onOpenShowcase: Props["onOpenShowcase"];
}) {
  const canShowcase = ["campusExperience", "awards", "other", "showcase"].includes(sectionId);
  return <article className="macaron-card" data-item-id={card.itemId}>
    <div className="macaron-entry-head">
      <div className="macaron-card-copy">
        <p className="macaron-entry-index">ENTRY {String(index + 1).padStart(2, "0")}</p>
        <h3 className="macaron-card-title">{portfolioLinkedText(card.title)}</h3>
      </div>
      {card.time && <p className="macaron-card-time">{portfolioLinkedText(card.time)}</p>}
    </div>
    {card.paragraphs.length > 0 && <ul className="macaron-dot-list">
      {card.paragraphs.map((line, i) => <li key={i}>{portfolioLinkedText(line)}</li>)}
    </ul>}
    {card.facts.length > 0 && <dl className="macaron-facts">
      {card.facts.map((fact, i) => <div key={`${fact.key}:${i}`}><dt>{fact.label}</dt><dd>{portfolioLinkedText(fact.value)}</dd></div>)}
    </dl>}
    {card.highlights.length > 0 && <dl className="macaron-highlights">
      {card.highlights.map(highlight => <div key={highlight.id}>
        <dt>{highlight.label}</dt><dd>{highlight.value}{highlight.unit}</dd>
      </div>)}
    </dl>}
    {sectionId === "projects" && onOpenProject && <button type="button" className="macaron-more"
      onClick={() => onOpenProject(card)}>了解详情 →</button>}
    {canShowcase && card.images.length > 1 && onOpenShowcase && <button type="button" className="macaron-more"
      onClick={() => onOpenShowcase(card)}>查看作品 →</button>}
  </article>;
}

/** 每条经历独立收纳补充材料，默认收起；图片、说明与链接保持条目归属。 */
function MacaronSupplement({ card, resolveResumeImage, onOpenImage }: {
  card: WarmMacaronCard;
} & Pick<Props, "resolveResumeImage" | "onOpenImage">) {
  const types = [card.images.length > 0 && "IMAGE", card.supplementText && "NOTE", card.links.length > 0 && "LINK"].filter(Boolean);
  if (!types.length) return null;
  const count = card.images.length + (card.supplementText ? 1 : 0) + card.links.length;
  const label = `${card.title || "条目"}的补充材料`;
  return <aside className="macaron-side" aria-label={label}>
    <details className="macaron-panel macaron-supplement" data-item-id={card.itemId}>
      <summary className="macaron-supplement-toggle" aria-label={label}>
        <span className="macaron-supplement-heading">
          <span className="macaron-supplement-title">补充材料</span>
          <span className="macaron-supplement-types" aria-hidden="true">{types.join(" · ")}</span>
        </span>
        <span className="macaron-supplement-count">{count} 项材料</span>
        <svg className="macaron-supplement-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </summary>
      <div className="macaron-supplement-body">
        {card.images.length > 0 && <div className="macaron-supplement-group">
          <h4 className="macaron-material-label">图片</h4>
          <div className="macaron-supp-gallery">{card.images.map((image, index) => {
            const src = resolveResumeImage(image.imageId);
            const alt = macaronImageAlt(image.caption, card.title);
            const img = <img src={src} alt={alt} loading="lazy" decoding="async" />;
            return <figure key={`${image.imageId}:${index}`} className="macaron-supp-figure">
              {onOpenImage ? <button type="button" onClick={() => onOpenImage(src, image.caption)}>{img}</button> : img}
              {image.caption.trim() && <figcaption>{portfolioLinkedText(image.caption)}</figcaption>}
            </figure>;
          })}</div>
        </div>}
        {card.supplementText && <div className="macaron-supplement-group">
          <h4 className="macaron-material-label">文字说明</h4>
          <div className="macaron-note"><p>{portfolioLinkedText(card.supplementText)}</p></div>
        </div>}
        {card.links.length > 0 && <div className="macaron-supplement-group">
          <h4 className="macaron-material-label">相关链接</h4>
          <PortfolioLinks links={card.links} />
        </div>}
      </div>
    </details>
  </aside>;
}

/** 同一模块的主栏对齐；整栏没有材料时正文自然扩展为全宽。 */
function SectionContent({ section, resolveResumeImage, onOpenImage, onOpenProject, onOpenShowcase }: {
  section: WarmMacaronSection;
} & Pick<Props, "resolveResumeImage" | "onOpenImage" | "onOpenProject" | "onOpenShowcase">) {
  const hasSide = section.cards.some(card => card.links.length > 0 || card.supplementText || card.images.length > 0);
  return <div className="macaron-content-list">
    {section.cards.map((card, index) => <div key={card.itemId} className="macaron-content-grid" data-has-side={hasSide || undefined}>
      <div className="macaron-panel macaron-resume-panel">
        <MacaronEntry card={card} index={index} sectionId={section.id}
          onOpenProject={onOpenProject} onOpenShowcase={onOpenShowcase} />
      </div>
      <MacaronSupplement card={card} resolveResumeImage={resolveResumeImage} onOpenImage={onOpenImage} />
    </div>)}
  </div>;
}

export function WarmMacaronSections({ model, resolveResumeImage, onOpenImage, onOpenProject, onOpenShowcase, onNavigate, actHref }: Props) {
  return <>
    {model.sections.map((section, index) => {
      const next = model.sections[index + 1];
      return <section key={section.id} id={section.id} data-macaron-section={section.id}
        className="macaron-act" aria-labelledby={`macaron-${section.id}-title`}>
        <div className="macaron-act-inner">
          <div className="macaron-section-head">
            <div><p className="macaron-eyebrow">{section.eyebrow}</p>
              <h2 id={`macaron-${section.id}-title`} tabIndex={-1}>{section.title}</h2></div>
            <p className="macaron-page-index"><span>{String(index + 2).padStart(2, "0")}</span> / {String(model.sections.length + 1).padStart(2, "0")}</p>
          </div>
          <div className="macaron-act-body">
            <SectionContent section={section} resolveResumeImage={resolveResumeImage}
              onOpenImage={onOpenImage} onOpenProject={onOpenProject} onOpenShowcase={onOpenShowcase} />
          </div>
          {!next && <p className="macaron-footer-line">© {new Date().getFullYear()}{model.hero.name ? ` ${model.hero.name}` : ""}</p>}
        </div>
        {next && <a className="macaron-next" href={actHref ? actHref(next.id) : `#${next.id}`}
          onClick={event => onNavigate?.(event, next.id)}>{MACARON_NEXT_LABEL}</a>}
      </section>;
    })}
  </>;
}
