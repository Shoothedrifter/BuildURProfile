import {useEffect,useId,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import type {ResumeDisplayItem} from '../../../../packages/contracts/src/config';
import {AWARD_LEVELS,awardMetadata,compactAward} from '../lib/pixelAwards';
import './PixelAwardArchive.css';

export function PixelAwardArchive({items,title,renderEntry}:{items:readonly ResumeDisplayItem[];title:string;renderEntry:(item:ResumeDisplayItem)=>ReactNode}){
  const id=useId(),stage=useRef<HTMLDivElement>(null);
  const [selected,setSelected]=useState<string|undefined>(items[0]?.itemId);
  const [mode,setMode]=useState<'windows'|'list'>('windows');
  const [requestedLevel,setLevel]=useState('全部');
  const records=items.map((item,index)=>({item,index,meta:awardMetadata(item)}));
  const levels=[...AWARD_LEVELS,'其他'].filter(level=>records.some(record=>level==='其他'?!record.meta.levels.length:record.meta.levels.some(value=>value===level)));
  const level=levels.includes(requestedLevel)?requestedLevel:'全部';
  const visible=records.filter(record=>level==='全部'||(level==='其他'?!record.meta.levels.length:record.meta.levels.some(value=>value===level)));
  const current=visible.find(record=>record.item.itemId===selected)??visible[0];
  const position=current?visible.indexOf(current):0;
  const number=(value:number)=>String(value).padStart(2,'0');
  const label=(record:typeof records[number])=>record.item.title.trim()||`荣誉记录 ${number(record.index+1)}`;
  useEffect(()=>{
    const node=stage.current;
    if(!node||typeof IntersectionObserver!=='function')return;
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){node.setAttribute('data-entered','');observer.disconnect();}},{threshold:.15});
    observer.observe(node);return ()=>observer.disconnect();
  },[mode,Boolean(current)]);
  function choose(itemId:string,focus=false){setSelected(itemId);if(focus)stage.current?.focus({preventScroll:true});}
  function move(offset:number){if(visible.length)choose(visible[(position+offset+visible.length)%visible.length].item.itemId);}
  function keyboard(event:KeyboardEvent<HTMLDivElement>){
    if(event.target!==event.currentTarget||event.altKey||event.ctrlKey||event.metaKey)return;
    if(event.key==='ArrowRight'){event.preventDefault();move(1);}
    else if(event.key==='ArrowLeft'){event.preventDefault();move(-1);}
    else if(event.key==='Home'||event.key==='End'){event.preventDefault();choose(visible[event.key==='Home'?0:visible.length-1].item.itemId);}
  }
  if(!current)return null;
  const stack=Array.from({length:Math.min(3,visible.length)},(_,depth)=>({record:visible[(position+depth)%visible.length],depth})).reverse();
  return <section className="pixel-resume-section pixel-awards" aria-labelledby={id+'-heading'}>
    <p className="pixel-award-kicker pixel-label">HONORS / ACHIEVEMENTS <span aria-hidden="true">✦</span></p>
    <div className="pixel-award-heading"><h3 id={id+'-heading'}>{title}</h3><p>{items.length} 条荣誉记录</p></div>
    <div className="pixel-award-toolbar">
      <div className="pixel-award-views" aria-label="荣誉展示方式"><button type="button" className="pixel-label" aria-pressed={mode==='windows'} onClick={()=>setMode('windows')}>窗口视图</button><button type="button" className="pixel-label" aria-pressed={mode==='list'} onClick={()=>setMode('list')}>全部记录</button></div>
      <label>奖项级别 <select aria-label="筛选荣誉级别" value={level} onChange={event=>{setLevel(event.currentTarget.value);setSelected(undefined);}}><option>全部</option>{levels.map(value=><option key={value}>{value}</option>)}</select></label>
    </div>
    {mode==='windows'?<>
      <div ref={stage} className="pixel-award-deck" role="group" aria-label="荣誉窗口" tabIndex={0} onKeyDown={keyboard}>
        {stack.map(({record,depth})=><div key={record.item.itemId} className="pixel-award-window" data-depth={depth}>
          {depth>0?<><button type="button" className="pixel-award-backbar" aria-label={`置顶荣誉：${label(record)}`} onClick={()=>choose(record.item.itemId,true)}><span className="pixel-label">{number(record.index+1)}</span><span>{label(record)}</span><span aria-hidden="true">↗</span></button><div className="pixel-award-ghost" aria-hidden="true"/></>:
            <><div className="pixel-award-windowbar"><span className="pixel-label">RECORD {number(record.index+1)}</span><svg viewBox="0 0 16 16" aria-hidden="true" shapeRendering="crispEdges"><path d="M3 1h10v2h3v5h-2v2h-3v2H9v2h3v2H4v-2h3v-2H5v-2H2V8H0V3h3V1zm0 4H2v2h1V5zm10 0v2h1V5h-1z"/></svg></div>
              <div className="pixel-award-content" aria-live="polite" aria-atomic="false">
                <div className="pixel-award-tags">{record.meta.levels.map(value=><span key={value}>{value}</span>)}{record.meta.year&&<span>{record.meta.year}</span>}</div>
                {renderEntry({...compactAward(record.item),title:label(record)})}
              </div></>}
        </div>)}
      </div>
      <div className="pixel-award-navigation"><p>点击后层标题栏置顶 <span className="pixel-label">/ ← →</span></p><div><button type="button" aria-label="上一条荣誉" disabled={visible.length<2} onClick={()=>move(-1)}>←</button><output aria-label="当前荣誉位置">{number(position+1)} / {number(visible.length)}</output><button type="button" aria-label="下一条荣誉" disabled={visible.length<2} onClick={()=>move(1)}>→</button></div></div>
    </>:<ol className="pixel-award-list">{visible.map(record=><li key={record.item.itemId}><details><summary><span className="pixel-label">{number(record.index+1)}</span><span>{label(record)}</span><small>{record.meta.levels.join(' / ')||'未注明级别'}{record.meta.year?` · ${record.meta.year}`:''}</small><i aria-hidden="true">＋</i></summary><div className="pixel-award-list-detail">{renderEntry({...compactAward(record.item),title:''})}</div></details></li>)}</ol>}
  </section>;
}
