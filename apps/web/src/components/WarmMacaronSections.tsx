import type { MouseEvent } from "react";
import { macaronImageAlt, type WarmMacaronCard, type WarmMacaronModel, type WarmMacaronSection } from "../lib/warmMacaron";
import type { ResumeImageResolver } from "./ResumeDisplay";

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

function PanelLabel({ number, children }: { number: string; children: string }) {
  return <p className="macaron-panel-label"><span aria-hidden="true">{number}</span>{children}</p>;
}

function MacaronEntry({ card, index, sectionId, onOpenProject, onOpenShowcase }: {
  card: WarmMacaronCard; index: number; sectionId: WarmMacaronSection["id"];
  onOpenProject: Props["onOpenProject"]; onOpenShowcase: Props["onOpenShowcase"];
}) {
  const canShowcase = ["campusExperience", "awards", "other", "showcase"].includes(sectionId);
  return <article className="macaron-card" data-item-id={card.itemId}>
    <div className="macaron-entry-head">
      <div className="macaron-card-copy">
        <p className="macaron-entry-index">ENTRY {String(index + 1).padStart(2, "0")}</p>
        <h3 className="macaron-card-title">{card.title}</h3>
      </div>
      {card.time && <p className="macaron-card-time">{card.time}</p>}
    </div>
    {card.paragraphs.length > 0 && <ul className="macaron-dot-list">
      {card.paragraphs.map((line, i) => <li key={i}>{line}</li>)}
    </ul>}
    {card.facts.length > 0 && <dl className="macaron-facts">
      {card.facts.map((fact, i) => <div key={`${fact.key}:${i}`}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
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

/** 补充材料按条目保留来源；没有材料时整栏省略，正文自然扩展为全宽。 */
function SectionContent({ section, resolveResumeImage, onOpenImage, onOpenProject, onOpenShowcase }: {
  section: WarmMacaronSection;
} & Pick<Props, "resolveResumeImage" | "onOpenImage" | "onOpenProject" | "onOpenShowcase">) {
  const linked = section.cards.filter(card => card.links.length > 0);
  const noted = section.cards.filter(card => card.supplementText);
  const pictured = section.cards.filter(card => card.images.length > 0);
  const hasSide = linked.length > 0 || noted.length > 0 || pictured.length > 0;
  return <div className="macaron-content-grid" data-has-side={hasSide || undefined}>
    <div className="macaron-panel macaron-resume-panel">
      <PanelLabel number="01">简历内容</PanelLabel>
      <div className="macaron-entries">
        {section.cards.map((card, index) => <MacaronEntry key={card.itemId} card={card} index={index}
          sectionId={section.id} onOpenProject={onOpenProject} onOpenShowcase={onOpenShowcase} />)}
      </div>
    </div>
    {hasSide && <div className="macaron-side">
      {linked.length > 0 && <aside className="macaron-panel">
        <PanelLabel number="02">相关链接</PanelLabel>
        <div className="macaron-material-groups">{linked.map(card => <div key={card.itemId}>
          {card.title && <p className="macaron-material-context">{card.title}</p>}
          <ul className="macaron-supp-links">{card.links.map((link, i) => <li key={i}>
            <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label.trim() || link.url}<span aria-hidden="true"> ↗</span></a>
          </li>)}</ul>
        </div>)}</div>
      </aside>}
      {noted.length > 0 && <aside className="macaron-panel">
        <PanelLabel number="03">补充说明</PanelLabel>
        <div className="macaron-material-groups">{noted.map(card => <div className="macaron-note" key={card.itemId}>
          {card.title && <p className="macaron-material-context">{card.title}</p>}
          <p>{card.supplementText}</p>
        </div>)}</div>
      </aside>}
      {pictured.length > 0 && <aside className="macaron-panel macaron-gallery-panel">
        <PanelLabel number="04">图片</PanelLabel>
        <div className="macaron-material-groups">{pictured.map(card => <div key={card.itemId}>
          {card.title && <p className="macaron-material-context">{card.title}</p>}
          <div className="macaron-supp-gallery">{card.images.map((image, index) => {
            const src = resolveResumeImage(image.imageId);
            const alt = macaronImageAlt(image.caption, card.title);
            const img = <img src={src} alt={alt} loading="lazy" decoding="async" />;
            return <figure key={`${image.imageId}:${index}`} className="macaron-supp-figure">
              {onOpenImage ? <button type="button" onClick={() => onOpenImage(src, image.caption)}>{img}</button> : img}
              {image.caption.trim() && <figcaption>{image.caption}</figcaption>}
            </figure>;
          })}</div>
        </div>)}</div>
      </aside>}
    </div>}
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
