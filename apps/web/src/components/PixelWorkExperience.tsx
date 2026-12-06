import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ResumeDisplayItem } from '../../../../packages/contracts/src/config';
import { dateField } from '../lib/pixelWorldPresentation';
import { brainRevealProgress, recordNearestToLine } from '../lib/pixelMotion';
import { usePixelMotionPreference } from '../lib/usePixelMotion';
import './PixelWorkExperience.css';

// Keep the broader second-version silhouette, with the original pixel texture clipped inside it.
const cortex = [
  '000001111100','000112222210','001223332221','012233422221',
  '012334422421','122344222421','123342234221','123422344221',
  '122422342221','124222342421','124233422421','122334222421',
  '123342224221','123422344221','122422342221','012222342221',
  '012233422221','001233222221','001223342210','000122342210',
  '000012222100','000001111000'
];
const brainSurface = 'M10 1H16V2H17V4H18V7H19V22H18V24H16V26H12V27H8V26H5V24H3V22H2V19H1V10H2V7H4V5H6V3H9V2H10Z';

function BrainLobe() {
  const textureClip = useId();
  return <svg viewBox="0 0 20 28" fill="none" shapeRendering="crispEdges" aria-hidden="true">
    <defs><clipPath id={textureClip}><path d={brainSurface} /></clipPath></defs>
    <path className="pixel-brain-outline" d="M10 0H16V1H18V3H19V6H20V22H19V25H17V27H13V28H8V27H5V25H3V23H2V20H1V17H0V10H1V7H3V5H5V3H8V1H10Z" />
    <path className="pixel-brain-surface" d={brainSurface} />
    <path className="pixel-brain-volume" d="M18 7H19V22H18V24H16V26H12V27H8V26H13V24H16V21H17V17H18Z" />
    <g clipPath={`url(#${textureClip})`}>
      <g transform="scale(1.6666667 1.2727273)">
        {cortex.flatMap((row,y)=>Array.from(row).flatMap((color,x)=>color==='3' || color==='4' ? [
          <rect key={`${x}:${y}`} x={x} y={y} width="1" height="1" className={`pixel-cortex-${color}`} />
        ] : []))}
      </g>
    </g>
  </svg>;
}

export function PixelWorkExperience({ items, title, renderEntry }: {
  items: readonly ResumeDisplayItem[];
  title: string;
  renderEntry: (item: ResumeDisplayItem) => ReactNode;
}) {
  const headingId = useId();
  const recordPrefix = useId();
  const root = useRef<HTMLElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const records = useRef(new Map<string, HTMLDivElement>());
  const motion = usePixelMotionPreference();
  const [selected, setSelected] = useState(items[0]?.itemId);
  const active = items.some(item=>item.itemId===selected) ? selected : items[0]?.itemId;
  const number = (index: number) => String(index + 1).padStart(2,'0');
  const dateOf = (item: ResumeDisplayItem) => item.facts.find(fact=>fact.value.trim() &&
    (dateField.test(fact.key.trim()) || dateField.test(fact.label.trim())));

  useEffect(()=>{
    const node=root.current, intro=scene.current;
    if(!node || !intro) return;
    const pane=node.closest<HTMLElement>('[data-showcase-scroll]');
    let frame=0;
    let lastProgress=-1;
    const update=()=>{
      frame=0;
      const paneTop=pane?.getBoundingClientRect().top ?? 0;
      const height=pane?.clientHeight ?? window.innerHeight;
      intro.style.setProperty("--brain-viewport", `${height}px`);
      const rect=intro.getBoundingClientRect();
      const top=rect.top-paneTop;
      intro.toggleAttribute('data-visible',top<height && top+rect.height>0);
      // Leave the CSS static-open fallback intact when layout APIs have no useful dimensions.
      const progress=motion.reduced ? 1 : rect.height>0 ? brainRevealProgress(top,rect.height,height) : 1;
      if(progress!==lastProgress){intro.style.setProperty('--brain-progress',String(progress));lastProgress=progress;}
      // Shortcuts center their destination, so the reading line must use that same anchor.
      const line=paneTop+height*.5;
      const visible=items.flatMap(item=>{
        const card=records.current.get(item.itemId);
        if(!card)return [];
        const box=card.getBoundingClientRect();
        return box.height>0 && box.bottom>paneTop && box.top<paneTop+height ? [{id:item.itemId,box}] : [];
      });
      const current=recordNearestToLine(visible.map(({id,box})=>({id,top:box.top,bottom:box.bottom})),line);
      if(current)setSelected(previous=>previous===current?previous:current);
    };
    const schedule=()=>{if(!frame)frame=window.requestAnimationFrame(update);};
    const observer=typeof ResizeObserver==='function' ? new ResizeObserver(schedule) : null;
    observer?.observe(node);
    window.addEventListener('scroll',schedule,{capture:true,passive:true});
    window.addEventListener('resize',schedule);
    update();
    return()=>{
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('scroll',schedule,true);
      window.removeEventListener('resize',schedule);
    };
  },[items,motion.reduced]);

  const locate=(itemId:string)=>{
    setSelected(itemId);
    const card=records.current.get(itemId);
    const pane=root.current?.closest<HTMLElement>('[data-showcase-scroll]');
    const available=(pane?.clientHeight ?? window.innerHeight)-200;
    const oversized=card ? card.getBoundingClientRect().height>available : false;
    card?.focus({preventScroll:true});
    card?.scrollIntoView?.({block:oversized?'start':'center',behavior:motion.reduced?'instant':'smooth'});
  };

  if(!items.length)return null;
  return <section ref={root} className="pixel-resume-section pixel-work" aria-labelledby={headingId}
    data-reduced={motion.reduced || undefined}>
    <div ref={scene} className="pixel-brain-intro"><div className="pixel-brain-stage">
      <span className="pixel-brain-eyebrow pixel-label">FROM THOUGHT TO PRACTICE</span>
      <span className="pixel-brain-corner pixel-label" aria-hidden="true">[ {String(items.length).padStart(2,'0')} ]</span>
      <div className="pixel-brain-art" aria-hidden="true">
        <div className="pixel-brain-lobe pixel-brain-lobe--left"><BrainLobe /></div>
        <div className="pixel-brain-lobe pixel-brain-lobe--right"><BrainLobe /></div>
      </div>
      <div className="pixel-brain-copy">
        <span className="pixel-brain-signal" aria-hidden="true">✦</span>
        <p>想法，<br />在实践中生长</p>
        <span className="pixel-brain-subtitle">每一段经历，都是一次真实的探索。</span>
      </div>
      <button type="button" className="pixel-brain-skip pixel-label" data-pixel-ripple=""
        onClick={()=>locate(items[0].itemId)}>直接阅读经历 <span aria-hidden="true">↓</span></button>
      <span className="pixel-brain-conduit" aria-hidden="true" />
    </div></div>
    <header className="pixel-work-heading"><div>
      <p className="pixel-work-kicker pixel-label">EXPERIENCE LOG</p>
      <h3 id={headingId}>{title}</h3>
    </div><span className="pixel-work-count pixel-label">{String(items.length).padStart(2,'0')} RECORDS</span></header>
    <div className="pixel-work-layout">
      <nav className="pixel-work-nav" aria-label="工作经历存档">
        {items.map((item,index)=><button type="button" key={item.itemId} data-pixel-ripple=""
          aria-label={`定位经历 ${index+1}：${item.title || `经历 ${index+1}`}`}
          aria-controls={`${recordPrefix}-${item.itemId}`} aria-pressed={active===item.itemId}
          onClick={()=>locate(item.itemId)}>
          <span className="pixel-work-slot pixel-label">{number(index)}</span>
          <span><strong>{item.title || `经历 ${index+1}`}</strong>
            {dateOf(item) && <small>{dateOf(item)!.value}</small>}</span>
          <span className="pixel-work-nav-arrow" aria-hidden="true">↗</span>
        </button>)}
      </nav>
      <div className="pixel-work-records">
        {items.map((item,index)=>{
          const date=dateOf(item);
          const entry=date ? {...item,facts:item.facts.filter(fact=>fact!==date)} : item;
          return <div key={item.itemId} id={`${recordPrefix}-${item.itemId}`} tabIndex={-1}
            ref={node=>{if(node)records.current.set(item.itemId,node);else records.current.delete(item.itemId);}}
            className="pixel-work-record" data-current={active===item.itemId || undefined}>
            <div className="pixel-work-record-head"><span className="pixel-label">RECORD {number(index)}</span>
              {date && <span className="pixel-work-date">{date.value}</span>}</div>
            {renderEntry(entry)}
          </div>;
        })}
      </div>
    </div>
  </section>;
}
