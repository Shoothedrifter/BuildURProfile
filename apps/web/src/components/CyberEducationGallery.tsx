import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { ResumeDisplayItem } from "../../../../packages/contracts/src/config";
import { resumeItemHasContent } from "../../../../packages/contracts/src/resume-v2.mjs";
import { ResumeSupplement, type ResumeImageResolver } from "./ResumeDisplay";
import "./CyberEducationGallery.css";

type Props = {
  items: readonly ResumeDisplayItem[];
  resolveResumeImage: ResumeImageResolver;
  animate: boolean;
};

function coverTitle(item: ResumeDisplayItem, index: number): string {
  return item.title.trim() || item.facts.find(fact => ["school", "institution"].includes(fact.key) && fact.value.trim())?.value.trim()
    || `教育经历 ${index + 1}`;
}

/** Keep the confirmed record intact: decorative covers never infer schools, degrees or dates. */
export function CyberEducationGallery({ items, resolveResumeImage, animate }: Props) {
  const entries = items.filter(resumeItemHasContent);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const activeIndex = Math.max(0, entries.findIndex(item => item.itemId === selectedId));
  const activeId = entries[activeIndex]?.itemId;
  const itemOrder = entries.map(item => item.itemId).join("|");
  const headingId = useId();
  const idPrefix = useId();
  const railRef = useRef<HTMLDivElement>(null);
  const coverRefs = useRef(new Map<string, HTMLButtonElement>());
  const scrollOrigin = useRef<"control" | "scroll">("control");
  const scrollLock = useRef(0);
  const drag = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const suppressClick = useRef(0);

  const select = (index: number, focus = false) => {
    const item = entries[Math.max(0, Math.min(entries.length - 1, index))];
    if (!item) return;
    scrollOrigin.current = "control";
    setSelectedId(item.itemId);
    if (focus) coverRefs.current.get(item.itemId)?.focus({ preventScroll: true });
  };

  // Scroll the local rail only; preserve the page position and a share token in location.hash.
  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const align = () => {
      const card = Array.from(rail.children).find(node => (node as HTMLElement).dataset.itemId === activeId) as HTMLElement | undefined;
      if (!card || scrollOrigin.current === "scroll" || rail.scrollWidth <= rail.clientWidth) return;
      const bounds = rail.getBoundingClientRect();
      const scale = bounds.width / rail.clientWidth || 1;
      const left = rail.scrollLeft + (card.getBoundingClientRect().left - bounds.left) / scale - parseFloat(getComputedStyle(rail).paddingLeft || "0");
      scrollLock.current = performance.now() + (animate ? 750 : 60);
      rail.scrollTo?.({ left, behavior: animate ? "smooth" : "instant" });
    };
    align();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      scrollOrigin.current = "control";
      align();
    });
    observer.observe(rail);
    return () => observer.disconnect();
  }, [activeId, animate, itemOrder]);

  // Native horizontal swipes update the record after snapping, without locking vertical scrolling.
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    let timer: ReturnType<typeof setTimeout>;
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (performance.now() < scrollLock.current || rail.scrollWidth <= rail.clientWidth) return;
        const bounds = rail.getBoundingClientRect();
        const scale = bounds.width / rail.clientWidth || 1;
        const origin = bounds.left + parseFloat(getComputedStyle(rail).paddingLeft || "0") * scale;
        const cards = Array.from(rail.children) as HTMLElement[];
        const nearest = cards.reduce<HTMLElement | null>((best, card) => !best || Math.abs(card.getBoundingClientRect().left - origin) < Math.abs(best.getBoundingClientRect().left - origin) ? card : best, null);
        if (nearest?.dataset.itemId) {
          scrollOrigin.current = "scroll";
          setSelectedId(nearest.dataset.itemId);
        }
      }, 130);
    };
    const unlock = () => { scrollLock.current = 0; };
    rail.addEventListener("scroll", settle, { passive: true });
    rail.addEventListener("pointerdown", unlock, { passive: true });
    rail.addEventListener("wheel", unlock, { passive: true });
    return () => {
      clearTimeout(timer);
      rail.removeEventListener("scroll", settle);
      rail.removeEventListener("pointerdown", unlock);
      rail.removeEventListener("wheel", unlock);
    };
  }, [Boolean(entries.length)]);

  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const destinations: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: entries.length - 1 };
    if (!(event.key in destinations)) return;
    event.preventDefault();
    select(destinations[event.key], true);
  };
  const resetTilt = (node: HTMLButtonElement) => {
    node.style.removeProperty("--education-tilt-x");
    node.style.removeProperty("--education-tilt-y");
  };
  const pointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!animate || event.pointerType !== "mouse") return;
    const node = event.currentTarget;
    const bounds = node.getBoundingClientRect();
    node.style.setProperty("--education-tilt-x", `${((event.clientX - bounds.left) / bounds.width - .5) * 3}deg`);
    node.style.setProperty("--education-tilt-y", `${(.5 - (event.clientY - bounds.top) / bounds.height) * 2}deg`);
    if (drag.current && Math.abs(event.clientX - drag.current.x) > 12) node.setPointerCapture?.(event.pointerId);
  };

  if (!entries.length) return null;
  return <section className="cyber-education cyber-page-width" id="education" aria-labelledby={headingId} data-motion={animate ? undefined : "off"}>
    <div className="cyber-education-content">
      <div className="cyber-education-heading">
        <div><p className="cyber-education-eyebrow"><span aria-hidden="true">✦</span> ACADEMIC ARCHIVE</p><h2 id={headingId}>教育背景</h2></div>
        {entries.length > 1 && <p className="cyber-education-hint">点击档案展开 · 左右切换浏览</p>}
      </div>
      <div className="cyber-education-rail" ref={railRef} role="group" aria-label="学历档案" data-many={entries.length > 2 || undefined}>
        {entries.map((item, index) => {
          const title = coverTitle(item, index);
          const selected = index === activeIndex;
          const detailId = `${idPrefix}-record-${item.itemId}`;
          const metadata = item.facts.filter(fact => ["degree", "major", "dateRange"].includes(fact.key) && fact.value.trim());
          const source = item.sourceText?.trim();
          const hasDetails = Boolean(item.details.trim() || source || item.facts.some(fact => fact.value.trim())
            || item.supplement.text.trim() || item.supplement.links.length || item.supplement.images.length || item.presentationHighlights?.length);
          return <article className="cyber-education-card" key={item.itemId} data-item-id={item.itemId}
            data-selected={selected || undefined} data-tone={index % 2 ? "blue" : "purple"} data-has-details={hasDetails || undefined}>
            <div className="cyber-education-object">
              <button type="button" className="cyber-education-cover" aria-label={`查看学历档案：${title}`} aria-pressed={selected}
                aria-controls={hasDetails ? detailId : undefined} onKeyDown={event => keyDown(event, index)}
                ref={node => { if (node) coverRefs.current.set(item.itemId, node); else coverRefs.current.delete(item.itemId); }}
                onClick={() => { if (performance.now() > suppressClick.current) select(index); }}
                onPointerDown={event => {
                  if (event.button === 0 && event.pointerType === "mouse") drag.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
                }}
                onPointerMove={pointerMove}
                onPointerUp={event => {
                  const start = drag.current;
                  if (start?.pointerId === event.pointerId && Math.abs(event.clientX - start.x) > 65 && Math.abs(event.clientY - start.y) < 100) {
                    suppressClick.current = performance.now() + 200;
                    select(activeIndex + (event.clientX < start.x ? 1 : -1));
                  }
                  drag.current = null;
                  resetTilt(event.currentTarget);
                }}
                onPointerCancel={event => { drag.current = null; resetTilt(event.currentTarget); }}
                onLostPointerCapture={() => { drag.current = null; }}
                onPointerLeave={event => { resetTilt(event.currentTarget); if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) drag.current = null; }}>
                <span className="cyber-education-spine" aria-hidden="true">ACADEMIC / {String(index + 1).padStart(2, "0")}</span>
                <span className="cyber-education-cover-top"><span>{String(index + 1).padStart(2, "0")}</span><span>学习档案</span></span>
                <span className="cyber-education-mark" aria-hidden="true" />
                <span className="cyber-education-title">{title}</span>
                {metadata.length > 0 && <span className="cyber-education-cover-meta">{metadata.map(fact => <span key={fact.key}>{fact.value}</span>)}</span>}
                <span className="cyber-education-cover-bottom"><span className="cyber-education-number" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                  <span className="cyber-education-cover-action"><span aria-hidden="true">↗</span>{selected ? "当前档案" : "点击展开"}</span></span>
              </button>
              {hasDetails && <div className="cyber-education-record" id={detailId} role="region" aria-label={`${title}学习记录`}
                aria-hidden={!selected} inert={!selected}>
                <div className="cyber-education-record-inner">
                  <p className="cyber-education-record-label">学习记录 <span aria-hidden="true">[ {String(index + 1).padStart(2, "0")} ]</span></p>
                  {item.details.trim() && <p className="cyber-education-summary cyber-preserve-lines">{item.details}</p>}
                  <ResumeSupplement item={item} resolveImage={resolveResumeImage} />
                  {!!item.presentationHighlights?.length && <dl className="cyber-education-highlights" aria-label="学习成果">{item.presentationHighlights.map(highlight => <div key={highlight.id}><dt>{highlight.label}</dt><dd>{highlight.value}{highlight.unit}</dd></div>)}</dl>}
                  {source && source !== item.details.trim() && <details className="cyber-text-detail">
                    <summary>查看完整原文</summary><div className="cyber-detail-body"><p>{item.sourceText}</p></div>
                  </details>}
                </div>
              </div>}
            </div>
          </article>;
        })}
      </div>
      {entries.length > 1 && <div className="cyber-education-footer">
        <div className="cyber-education-position"><span role="status" aria-label="当前学历位置">{String(activeIndex + 1).padStart(2, "0")} <span>/ {String(entries.length).padStart(2, "0")}</span></span>
          <span className="cyber-education-pagination" role="group" aria-label="跳转学历">{entries.map((item, index) => <button type="button" key={item.itemId}
            aria-label={`跳转学历：${coverTitle(item, index)}`} aria-pressed={index === activeIndex} onClick={() => select(index)} />)}</span>
        </div>
        <div className="cyber-education-arrows"><button type="button" aria-label="上一条学历" disabled={activeIndex === 0} onClick={() => select(activeIndex - 1)}>←</button>
          <button type="button" aria-label="下一条学历" disabled={activeIndex === entries.length - 1} onClick={() => select(activeIndex + 1)}>→</button></div>
      </div>}
    </div>
  </section>;
}
