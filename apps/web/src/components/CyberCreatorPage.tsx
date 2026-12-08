import {ResumeDownload} from "./ResumeDownload";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./CyberCreatorPage.css";
import type { MouseEvent } from "react";
import type { DesignConfigV4, ResumeDisplayItem } from "../../../../packages/contracts/src/config";
import { RESUME_KINDS, RESUME_LABELS } from "../../../../packages/contracts/src/resume-v2.mjs";
import { buildCyberCreatorPresentation, type CyberProject } from "../lib/cyber-creator-presentation";
import { observeCyberProjectStack } from "../lib/cyber-project-stack";
import { CyberGlassBackdrop } from "./CyberGlassBackdrop";
import { CyberAwardsSection, CyberCampusSection } from "./CyberOptionalSections";
import { CyberWorkTimeline } from "./CyberWorkTimeline";
import { CyberSkillsDrum } from "./CyberSkillsDrum";
import { CyberEducationGallery } from "./CyberEducationGallery";
import { ResumeSupplement, type ResumeImageResolver } from "./ResumeDisplay";
import { PortfolioLinks } from "./PortfolioLinks";

type Props = {
  config: DesignConfigV4;
  resolveResumeImage: ResumeImageResolver;
  preserveShareHash?: boolean;
  touchDowngraded?: boolean;
  staticDecorations?: boolean;
  defaultPortraitUrl?: string;
  previewHeadline?: string;
};

function safeArtwork(value: string | undefined): boolean {
  return Boolean(value && /^(?:\/api\/hero-assets\/[0-9a-f-]{36}|data:image\/(?:png|jpeg|webp|gif);base64,)/i.test(value));
}

function greetingName(fullName: string): string {
  const name = fullName.trim().replace(/\s+/g, " ");
  if (!name) return "你好";
  const compact = name.replace(/\s/g, "");
  const familiar = /^\p{Script=Han}+$/u.test(compact)
    ? Array.from(compact).slice(-2).join("")
    : name.split(" ")[0];
  return `你好，我是${familiar}`;
}

function ProjectCard({ project, resolveResumeImage }: { project: CyberProject; resolveResumeImage: ResumeImageResolver }) {
  const { item, images, layout, link } = project;
  const primary = images.slice(0, 3);
  const remaining = images.slice(3);
  const detailText = item.sourceText?.trim() && item.sourceText.trim() !== item.details.trim() ? item.sourceText : "";
  // 灯箱：点任一项目图打开原生 dialog 看大图，关闭后焦点回到被点的那张图
  const [zoom, setZoom] = useState<{ src: string; caption: string } | null>(null);
  const imageButton = (image: CyberProject["images"][number]) => {
    const alt = image.caption || `${item.title}的项目图片`;
    const src = resolveResumeImage(image.imageId);
    return <button type="button" className="cyber-image-button" aria-label={`查看大图：${alt}`} onClick={() => setZoom({ src, caption: alt })}>
      <img loading="lazy" src={src} alt={alt} /></button>;
  };
  return <article className="cyber-project-card" data-layout={layout}>
    <div className="cyber-project-top"><span>{String(project.index).padStart(2, "0")}</span><h3>{item.title || `项目 ${project.index}`}</h3>
      {link && <a className="cyber-project-link" href={link.url} target="_blank" rel="noopener noreferrer">{link.label.trim() || "查看项目"} <span aria-hidden="true">↗</span></a>}</div>
    <div className={`cyber-project-content${layout === "text" ? " cyber-project-content--text" : ""}`}>
      <div className="cyber-project-copy">
        {item.details && <p className="cyber-preserve-lines">{item.details}</p>}
        {item.supplement.text && <p className="cyber-preserve-lines">{item.supplement.text}</p>}
        {item.facts.length > 0 && <dl>{item.facts.filter(fact => fact.value.trim()).map(fact => <div key={fact.key}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>}
        <PortfolioLinks links={item.supplement.links.filter(extra => extra !== link)} />
      </div>
      {primary.length > 0 && <div className={`cyber-project-mosaic cyber-project-mosaic--${layout}`}>
        {primary.map(image => <figure key={image.imageId}>{imageButton(image)}{image.caption && <figcaption>{image.caption}</figcaption>}</figure>)}
      </div>}
    </div>
    {detailText.trim() && <details className="cyber-text-detail cyber-project-detail"><summary>查看项目详情</summary><div className="cyber-detail-body"><p>{detailText}</p></div></details>}
    {remaining.length > 0 && <details className="cyber-project-more"><summary>查看其余图片</summary><div>{remaining.map(image => <figure key={image.imageId}>{imageButton(image)}{image.caption && <figcaption>{image.caption}</figcaption>}</figure>)}</div></details>}
    {zoom && <CyberLightbox {...zoom} onClose={() => setZoom(null)} />}
  </article>;
}

// 赛博灯箱：原生 <dialog> 看大图。Esc（cancel 与 keyDown 兜底）、点背景、关闭按钮三路都走 onClose；
// 挂载时锁 body 滚动并把焦点放到关闭按钮，卸载时恢复滚动与触发图焦点
function CyberLightbox({ src, caption, onClose }: { src: string; caption: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const trigger = document.activeElement as HTMLElement | null;
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    if (typeof dialog?.showModal === "function") dialog.showModal();
    else dialog?.setAttribute("open", "");
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = overflow;
      // jsdom 可能没有 showModal / close（上面已回退为 open 属性），这里同样回退为移除属性
      if (dialog?.open) { if (typeof dialog.close === "function") dialog.close(); else dialog.removeAttribute("open"); }
      trigger?.focus?.({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialogRef} className="cyber-lightbox" aria-modal="true" aria-label={caption || "图片预览"}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); onClose(); } }}>
    <button ref={closeRef} type="button" className="cyber-lightbox-close" aria-label="关闭图片预览" onClick={onClose}>关闭 ✕</button>
    <figure className="cyber-lightbox-figure"><img src={src} alt={caption} />{caption && <figcaption>{caption}</figcaption>}</figure>
  </dialog>;
}

function ItemContent({ item, resolveResumeImage }: { item: ResumeDisplayItem; resolveResumeImage: ResumeImageResolver }) {
  const detailText = item.sourceText?.trim() && item.sourceText.trim() !== item.details.trim() ? item.sourceText : "";
  return <article className="cyber-entry">{item.title && <h3>{item.title}</h3>}{item.details && <p className="cyber-preserve-lines">{item.details}</p>}
    {detailText.trim() && <details className="cyber-text-detail"><summary>查看详情</summary><div className="cyber-detail-body"><p>{detailText}</p></div></details>}
    <ResumeSupplement item={item} resolveImage={resolveResumeImage} />
  </article>;
}

export function CyberCreatorPage({ config, resolveResumeImage, preserveShareHash = false, touchDowngraded = false, staticDecorations = false, defaultPortraitUrl = "/cyber-neutral-print-anime.webp", previewHeadline }: Props) {
  const view = buildCyberCreatorPresentation(config);
  const [defaultPortraitFailed, setDefaultPortraitFailed] = useState(false);
  const [staticMode, setStaticMode] = useState(touchDowngraded);
  const projectStackRef = useRef<HTMLDivElement>(null);
  const { profile } = view;
  const email = profile.email.trim();
  const phone = config.content.resume.sections.find(section => section.kind === "basicInfo")?.items
    .flatMap(item => item.facts).find(fact => fact.key === "phone")?.value.trim() ?? "";
  const phoneHref = `tel:${phone.replace(/[^+\d]/g, "")}`;
  const hasContact = Boolean(email || phone);
  const hasAbout = view.sections.some(section => section.kind === "selfEvaluation");
  const hasSkills = view.sections.some(section => section.kind === "skills");
  const hasProjects = view.projects.length > 0;
  const heroIntro = previewHeadline?.trim()
    || view.sections.find(section => section.kind === "selfEvaluation")?.items
      .map(item => item.details.trim() || (item.title.trim() !== "自我评价" ? item.title.trim() : "")).filter(Boolean).join(" ")
    || view.sections.find(section => section.kind === "skills")?.items.map(item => item.title.trim()).filter(Boolean).slice(0, 4).join(" · ")
    || [profile.role, profile.location].filter(Boolean).join(" · ");
  const exploreSection = view.sections.find(section => section.kind !== "basicInfo" && section.kind !== "jobIntent");
  const hasArtwork = safeArtwork(config.heroArtwork?.assetUrl);
  const [cutoutFailed, setCutoutFailed] = useState(false);
  const hasCutout = hasArtwork && safeArtwork(config.heroArtwork?.cutoutAssetUrl) && !cutoutFailed;

  useEffect(() => setCutoutFailed(false), [config.heroArtwork?.cutoutAssetUrl]);
  useEffect(() => setDefaultPortraitFailed(false), [defaultPortraitUrl]);

  useEffect(() => {
    const pointer = window.matchMedia?.("(pointer: coarse)");
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => setStaticMode(touchDowngraded || navigator.maxTouchPoints > 0 || Boolean(pointer?.matches || motion?.matches));
    update();
    pointer?.addEventListener?.("change", update);
    motion?.addEventListener?.("change", update);
    return () => { pointer?.removeEventListener?.("change", update); motion?.removeEventListener?.("change", update); };
  }, [touchDowngraded]);

  useEffect(() => {
    if (staticMode || !projectStackRef.current) return;
    return observeCyberProjectStack(projectStackRef.current);
  }, [config.content.resume, staticMode]);

  const preserveHash = (event: MouseEvent<HTMLDivElement>) => {
    if (!preserveShareHash || !(event.target instanceof Element)) return;
    const link = event.target.closest("a[href^='#']");
    const id = link?.getAttribute("href")?.slice(1);
    if (id && document.getElementById(id)) { event.preventDefault(); document.getElementById(id)?.scrollIntoView(); }
  };

  return <div className="cyber-creator-page" data-testid="cyber-creator-page" data-skin="dark-tech" data-static={staticMode || staticDecorations ? "true" : undefined} onClickCapture={preserveHash}>
    <header className="cyber-nav"><a href="#top" aria-label="返回作品集首页">✦</a>
      <nav aria-label="作品集导航">{hasAbout && <a href="#selfEvaluation">关于</a>}{hasSkills && <a href="#skills">能力</a>}{hasProjects && <a href="#projects">项目</a>}{hasContact && <a href="#contact">联系</a>}</nav></header>
    <main>
      <section className={`cyber-hero${hasCutout ? " cyber-hero--cutout" : hasArtwork ? " cyber-hero--poster" : ""}`} id="top" aria-labelledby="cyber-hero-title">
        <CyberGlassBackdrop hero />
        {profile.role && <p className="cyber-hero-kicker">{profile.role}</p>}
        <h1 id="cyber-hero-title">{greetingName(profile.name)}</h1>
        <div className={`cyber-hero-figure${hasCutout ? " cyber-hero-figure--cutout" : hasArtwork ? " cyber-hero-figure--poster" : ""}`}>{hasArtwork
          ? <img src={hasCutout ? config.heroArtwork?.cutoutAssetUrl : config.heroArtwork?.assetUrl} alt={config.heroArtwork?.alt || "用户肖像"}
              onError={hasCutout ? () => setCutoutFailed(true) : undefined} />
          : !defaultPortraitFailed && <img src={defaultPortraitUrl} alt="赛博科技默认中性动漫形象" onError={() => setDefaultPortraitFailed(true)} />}</div>
        <div className="cyber-hero-bottom">{heroIntro && <p>{heroIntro}</p>}
          <div className="cyber-hero-actions">
            {hasProjects ? <a href="#projects" className="cyber-contact-button cyber-hero-primary">查看项目 ↗</a>
              : exploreSection && <a href={`#${exploreSection.kind}`} className="cyber-contact-button cyber-hero-primary">探索作品集 ↓</a>}
            {hasContact && <a href="#contact" className="cyber-contact-button">联系我 ↗</a>}
            <ResumeDownload resume={config.publicResume} className="cyber-contact-button"/>
          </div></div>
        <span className="cyber-hero-side">SCROLL TO EXPLORE ↓</span>
      </section>

      {view.sections.map(section => {
        if (section.kind === "basicInfo") return null;
        if (section.kind === "education") return <CyberEducationGallery key={section.kind}
          items={section.items} resolveResumeImage={resolveResumeImage} animate={!staticMode} />;
        if (section.kind === "workExperience") return <CyberWorkTimeline key={section.kind}
          items={section.items} resolveResumeImage={resolveResumeImage} animate={!staticMode} />;
        if (section.kind === "campusExperience") return <CyberCampusSection key={section.kind}
          items={section.items} resolveResumeImage={resolveResumeImage} animate={!staticMode} />;
        if (section.kind === "awards") return <CyberAwardsSection key={section.kind}
          items={section.items} resolveResumeImage={resolveResumeImage} animate={!staticMode} />;
        if (section.kind === "jobIntent") {
          const items = section.items.filter(item => item.facts.some(fact => fact.value.trim() && !["name", "email", "location", "targetRole"].includes(fact.key))
            || item.supplement.text.trim() || item.supplement.links.length || item.supplement.images.length);
          if (!items.length) return null;
          return <section className="cyber-generic cyber-page-width" id={section.kind} key={section.kind}>
            <h2>{RESUME_LABELS[RESUME_KINDS.indexOf(section.kind)]}</h2><div className="cyber-entry-grid">{items.map(item => <ItemContent item={{ ...item, facts: item.facts.filter(fact => !["name", "email", "location", "targetRole"].includes(fact.key)) }} resolveResumeImage={resolveResumeImage} key={item.itemId} />)}</div></section>;
        }
        if (section.kind === "selfEvaluation") return <section className="cyber-about cyber-page-width" id={section.kind} key={section.kind}>
          <h2>关于我</h2>
          <div className="cyber-about-copy">{section.items.map(item => <ItemContent item={item} resolveResumeImage={resolveResumeImage} key={item.itemId} />)}</div>
          {hasContact && <a href="#contact" className="cyber-contact-button">联系我 ↗</a>}
        </section>;
        if (section.kind === "skills") return <section className="cyber-capabilities" id={section.kind} key={section.kind}><div className="cyber-page-width">
          <CyberSkillsDrum items={section.items} animate={!staticMode} resolveResumeImage={resolveResumeImage} />
        </div></section>;
        if (section.kind === "projects") return <section className="cyber-projects" id={section.kind} key={section.kind}><div className="cyber-page-width">
          <h2>项目作品</h2>
          <div className="cyber-project-stack" ref={projectStackRef}>{view.projects.map(project => <ProjectCard project={project} resolveResumeImage={resolveResumeImage} key={project.item.itemId} />)}</div>
        </div></section>;
        return <section className="cyber-generic cyber-page-width" id={section.kind} key={section.kind}>
          <h2>{RESUME_LABELS[RESUME_KINDS.indexOf(section.kind)]}</h2><div className="cyber-entry-grid">{section.items.map(item => <ItemContent item={item} resolveResumeImage={resolveResumeImage} key={item.itemId} />)}</div></section>;
      })}
    </main>
    <footer className="cyber-contact" id="contact">
      {hasContact && <section className="cyber-contact-cta" aria-labelledby="cyber-contact-heading">
        <CyberGlassBackdrop />
        <div className="cyber-contact-content">
          <h2 id="cyber-contact-heading"><span>一起做点</span><span>有意思的事。</span></h2>
          <p>欢迎聊聊项目、合作与新的想法。</p>
          <div className="cyber-contact-actions">
            <a className="cyber-contact-button" href={email ? `mailto:${email}` : phoneHref}>联系我 ↗</a>
            {hasProjects && <a className="cyber-contact-secondary" href="#projects">查看项目 ↗</a>}
          </div>
        </div>
      </section>}
      <div className="cyber-footer"><span>{profile.name}</span><div className="cyber-contact-links">{email && <a href={`mailto:${email}`}>{email} ↗</a>}{phone && <a href={phoneHref}>{phone} ↗</a>}</div><a href="#top">返回顶部 ↑</a></div>
    </footer>
  </div>;
}
