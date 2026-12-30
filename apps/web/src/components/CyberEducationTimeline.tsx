import { portfolioLinkedText } from "./portfolioLinkedText";
import { useEffect, useId, useRef } from "react";
import type { ResumeDisplayItem, ResumeFact } from "../../../../packages/contracts/src/config";
import { resumeItemHasContent } from "../../../../packages/contracts/src/resume-v2.mjs";
import { ResumeSupplement, type ResumeImageResolver } from "./ResumeDisplay";
import "./CyberEducationTimeline.css";

const schoolField = /^(?:school(?:Name)?|institution|university|学校(?:名称)?|院校(?:名称)?|毕业院校|就读院校)$/iu;
const studyField = /^(?:degree|educationLevel|学历|学位|major|专业(?:名称)?|dateRange|period|就读时间|起止时间|在校时间|时间)$/iu;

function matchesField(fact: ResumeFact, names: RegExp) {
  return names.test(fact.key.trim()) || names.test(fact.label.trim());
}

function EducationRecord({ item, index, resolveResumeImage }: {
  item: ResumeDisplayItem;
  index: number;
  resolveResumeImage: ResumeImageResolver;
}) {
  const facts = item.facts.filter(fact => fact.value.trim());
  const school = facts.find(fact => matchesField(fact, schoolField));
  const title = item.title.trim() || school?.value.trim() || `教育经历 ${index + 1}`;
  // Style an explicit separator in the confirmed title. An unspaced middle dot is part of the name.
  const separator = title.match(/\s+·\s+/u);
  const breakAt = separator?.index ?? title.length;
  const leadingTitle = title.slice(0, breakAt);
  const trailingTitle = title.slice(breakAt + (separator?.[0].length ?? 0));
  const remainingFacts = facts.filter(fact => !(matchesField(fact, schoolField)
    && (fact.value.trim() === title || fact.value.trim() === leadingTitle)));
  const metadata = remainingFacts.filter(fact => matchesField(fact, studyField));
  const otherFacts = remainingFacts.filter(fact => !matchesField(fact, studyField));
  const details = item.details.trim();
  const source = item.sourceText?.trim();
  const showSource = Boolean(source && source !== details);
  const { supplement, presentationHighlights } = item;
  const hasSupplement = Boolean(otherFacts.length || supplement.text.trim() || supplement.links.length || supplement.images.length);
  const hasBody = Boolean(details || hasSupplement || presentationHighlights?.length || showSource);

  return <article className="cyber-education-record" data-item-id={item.itemId}>
    <header className="cyber-education-identity">
      <h3>{portfolioLinkedText(leadingTitle)}{separator && <span className="cyber-education-title-tail">{separator[0]}{portfolioLinkedText(trailingTitle)}</span>}</h3>
      {metadata.length > 0 && <dl className="cyber-education-meta">
        {metadata.map(fact => <div key={fact.key}><dt>{fact.label}</dt><dd>{portfolioLinkedText(fact.value)}</dd></div>)}
      </dl>}
    </header>
    {hasBody && <div className="cyber-education-body">
      {details && <p className="cyber-education-summary cyber-preserve-lines">{portfolioLinkedText(item.details)}</p>}
      {hasSupplement && <ResumeSupplement item={{ ...item, facts: otherFacts }} resolveImage={resolveResumeImage} />}
      {!!presentationHighlights?.length && <dl className="cyber-education-meta" aria-label="学习成果">
        {presentationHighlights.map(highlight => <div key={highlight.id}><dt>{highlight.label}</dt><dd>{highlight.value}{highlight.unit}</dd></div>)}
      </dl>}
      {showSource && <details className="cyber-text-detail">
        <summary>查看完整原文</summary>
        <div className="cyber-detail-body"><p>{portfolioLinkedText(item.sourceText)}</p></div>
      </details>}
    </div>}
  </article>;
}

export function CyberEducationTimeline({ items, resolveResumeImage }: {
  items: readonly ResumeDisplayItem[];
  resolveResumeImage: ResumeImageResolver;
}) {
  const headingId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLOListElement>(null);
  const entries = items.filter(resumeItemHasContent);
  useEffect(() => {
    const stage = stageRef.current;
    const rail = railRef.current;
    const runway = stage?.parentElement;
    if (!stage || !rail || !runway) return;

    const pane = runway.closest<HTMLElement>("[data-showcase-scroll]");
    const scrollRoot = pane ?? window;
    const nav = runway.closest(".cyber-creator-page")?.querySelector(".cyber-nav");
    const nativeMotion = window.matchMedia?.("(prefers-reduced-motion: reduce), (pointer: coarse)");
    let zoom = 1;
    let inset = 0;
    let travel = 0;
    let frame = 0;

    // Rects include the editor's preview zoom; scrollLeft and sticky offsets use local CSS pixels.
    const distanceFromStart = () =>
      ((pane?.getBoundingClientRect().top ?? 0) + (pane?.clientTop ?? 0) - runway.getBoundingClientRect().top) / zoom + inset;
    const syncFromPage = () => {
      frame = 0;
      if (travel) rail.scrollLeft = Math.max(0, Math.min(travel, distanceFromStart()));
    };
    const schedule = () => {
      if (travel && !frame) frame = window.requestAnimationFrame(syncFromPage);
    };
    const updateIndicator = () => {
      stage.style.setProperty("--education-offset", `${100 * rail.scrollLeft / (rail.scrollWidth || 1)}%`);
    };
    const measure = () => {
      const previousDistance = travel ? distanceFromStart() : 0;
      const previousTravel = travel;
      const bounds = stage.getBoundingClientRect();
      zoom = stage.offsetWidth ? bounds.width / stage.offsetWidth : 1;
      const viewportHeight = pane?.clientHeight ?? window.innerHeight;
      inset = ((nav?.getBoundingClientRect().height ?? 0) / zoom) + 12;
      travel = !nativeMotion?.matches && bounds.height > 0 && bounds.height + (inset + 16) * zoom <= viewportHeight
        ? Math.max(0, rail.scrollWidth - rail.clientWidth) : 0;
      runway.style.setProperty("--education-travel", `${travel}px`);
      stage.style.top = `${inset}px`;
      stage.style.setProperty("--education-visible", `${100 * rail.clientWidth / (rail.scrollWidth || 1)}%`);
      updateIndicator();
      runway.toggleAttribute("data-pinned", travel > 0);
      // Keep the open record in view when a disclosure or an image makes it too tall to pin.
      if (!travel && previousDistance > 0 && previousDistance <= previousTravel) {
        scrollRoot.scrollBy({ top: -previousDistance * zoom, behavior: "instant" });
      }
      schedule();
    };
    const syncFromRail = () => {
      updateIndicator();
      if (!travel || frame) return;
      const distance = distanceFromStart();
      const delta = rail.scrollLeft - distance;
      if (distance >= -1 && distance <= travel + 1 && Math.abs(delta) > 1) {
        scrollRoot.scrollBy({ top: delta * zoom, behavior: "instant" });
      }
    };
    // In short viewports the cards stay in normal flow so even a tall record can be read in full.
    const onWheel = (event: WheelEvent) => {
      if (travel || event.ctrlKey || event.metaKey || event.shiftKey || !event.cancelable ||
          Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rail.clientWidth : 1 / zoom;
      const next = Math.max(0, Math.min(rail.scrollWidth - rail.clientWidth, rail.scrollLeft + event.deltaY * unit));
      if (Math.abs(next - rail.scrollLeft) < 0.5) return;
      event.preventDefault();
      rail.scrollLeft = next;
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(stage);
    if (pane) observer?.observe(pane);
    if (nav) observer?.observe(nav);
    nativeMotion?.addEventListener("change", measure);
    window.addEventListener("resize", measure);
    scrollRoot.addEventListener("scroll", schedule, { passive: true });
    rail.addEventListener("scroll", syncFromRail, { passive: true });
    rail.addEventListener("wheel", onWheel, { passive: false });
    measure();
    return () => {
      observer?.disconnect();
      nativeMotion?.removeEventListener("change", measure);
      window.removeEventListener("resize", measure);
      scrollRoot.removeEventListener("scroll", schedule);
      rail.removeEventListener("scroll", syncFromRail);
      rail.removeEventListener("wheel", onWheel);
      window.cancelAnimationFrame(frame);
    };
  }, [entries.length]);
  if (!entries.length) return null;

  const single = entries.length === 1;
  const heading = <>
    <p className="cyber-eyebrow">EDUCATION</p>
    <h2 id={headingId}>教育背景</h2>
    <div className="cyber-section-rail" aria-hidden="true" />
  </>;
  return <section className="cyber-education cyber-page-width" id="education" aria-labelledby={headingId} data-layout={single ? "single" : "rail"}>
    {single ? <>{heading}<EducationRecord item={entries[0]} index={0} resolveResumeImage={resolveResumeImage} /></> :
      <div className="cyber-education-runway">
        <div ref={stageRef} className="cyber-education-stage">
          {heading}
          <ol ref={railRef} className="cyber-education-rail" role="list" aria-labelledby={headingId} tabIndex={0}>
            {entries.map((item, index) => <li key={item.itemId}>
              <EducationRecord item={item} index={index} resolveResumeImage={resolveResumeImage} />
            </li>)}
          </ol>
        </div>
      </div>}
  </section>;
}
