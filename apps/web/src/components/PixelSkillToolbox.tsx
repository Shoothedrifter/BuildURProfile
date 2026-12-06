import {useId,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
import type {ResumeDisplayItem} from '../../../../packages/contracts/src/config';
import './PixelSkillToolbox.css';

// Original decorative inventory icons. Slot order does not imply skill level or category.
const icons=[
  'M4 2h2v2h2v2h2v2h2v2h2v2H9v3H7v-3H4V2z',
  'M2 2h5v5H2V2zm7 0h5v5H9V2zM2 9h5v5H2V9zm7 0h5v5H9V9z',
  'M6 3H4v2H2v2H0v2h2v2h2v2h2v-2H4V9H2V7h2V5h2V3zm4 0h2v2h2v2h2v2h-2v2h-2v2h-2v-2h2V9h2V7h-2V5h-2V3z',
  'M10 1h3v2h2v3h-2v2h-2v2H9v2H7v2H2V9h2V7h2V5h2V3h2V1zM4 10v2h2v-2H4z',
  'M5 1h6v2h3v2h2v2h-2v2h-3v2H5V9H2V7H0V5h2V3h3V1zm0 12h6v-2h3v2h-3v2H5v-2H2v-2h3v2z',
  'M7 0h2v5h2v2h5v2h-5v2H9v5H7v-5H5V9H0V7h5V5h2V0z'
];
export function PixelSkillToolbox({items,title,renderEntry}:{
  items:readonly ResumeDisplayItem[];title:string;renderEntry:(item:ResumeDisplayItem)=>ReactNode;
}){
  const id=useId();
  const [selected,setSelected]=useState(items[0]?.itemId);
  const [expanded,setExpanded]=useState(false);
  const controls=useRef(new Map<string,HTMLButtonElement>());
  const active=items.find(item=>item.itemId===selected)??items[0];
  const number=(value:number)=>String(value).padStart(2,'0');
  const label=(item:ResumeDisplayItem,index:number)=>item.title.trim()||`技能 ${number(index+1)}`;
  function move(event:KeyboardEvent<HTMLButtonElement>,index:number){
    if(event.altKey||event.ctrlKey||event.metaKey)return;
    let next=index;
    if(event.key==='ArrowRight'||event.key==='ArrowDown')next=(index+1)%items.length;
    else if(event.key==='ArrowLeft'||event.key==='ArrowUp')next=(index+items.length-1)%items.length;
    else if(event.key==='Home')next=0;
    else if(event.key==='End')next=items.length-1;
    else return;
    event.preventDefault();setExpanded(false);setSelected(items[next].itemId);controls.current.get(items[next].itemId)?.focus();
  }
  if(!active)return null;
  const current=items.indexOf(active);
  return <section className="pixel-resume-section pixel-skill-toolbox" aria-labelledby={id+'-heading'}>
    <p className="pixel-skill-kicker pixel-label">SKILL INVENTORY <span aria-hidden="true">＋</span></p>
    <h3 id={id+'-heading'}>技能工具箱</h3>
    <div className="pixel-skill-caption"><p>{title} <span className="pixel-label">/ {number(items.length)} ITEMS</span></p>
      {items.length>1&&<button type="button" className="pixel-label" aria-expanded={expanded} aria-controls={id+'-details'} onClick={()=>setExpanded(value=>!value)}>{expanded?'收起全部技能':'展开全部技能'} <span aria-hidden="true">{expanded?'−':'＋'}</span></button>}
    </div>
    <div className="pixel-skill-layout">
      <div className="pixel-skill-inventory"><p className="pixel-skill-instruction">选择格子，查看技能与材料 <span aria-hidden="true">↘</span></p>
        <div className="pixel-skill-slots" role="toolbar" aria-label="技能格子">
          {items.map((item,index)=><button key={item.itemId} type="button" className="pixel-skill-slot" data-pixel-ripple=""
            ref={node=>{if(node)controls.current.set(item.itemId,node);else controls.current.delete(item.itemId);}}
            aria-label={`查看技能 ${index+1}：${label(item,index)}`} aria-pressed={item.itemId===active.itemId}
            aria-controls={id+'-details'} tabIndex={item.itemId===active.itemId?0:-1}
            onClick={()=>{setExpanded(false);setSelected(item.itemId);}} onKeyDown={event=>move(event,index)}>
            <span className="pixel-skill-slot-no pixel-label">{number(index+1)}</span>
            <svg viewBox="0 0 16 16" aria-hidden="true" shapeRendering="crispEdges"><path d={icons[index%icons.length]}/></svg>
            <span className="pixel-skill-name">{label(item,index)}</span>
            <span className="pixel-skill-selected" aria-hidden="true">{item.itemId===active.itemId?'◆':'＋'}</span>
          </button>)}
        </div>
        <p className="pixel-skill-keyboard">← → 切换技能 <span className="pixel-label">/ ENTER</span> 查看</p>
      </div>
      <div className="pixel-skill-details" id={id+'-details'}>
        <div className="pixel-skill-windowbar"><span aria-hidden="true"><i/><i/><i/></span><span className="pixel-label">{expanded?'ALL ITEMS':`ITEM ${number(current+1)}`} / {number(items.length)}</span></div>
        <div className="pixel-skill-detail-body" aria-live="polite" aria-atomic="false">
          {(expanded?items:[active]).map(item=><div key={item.itemId} className="pixel-skill-record">{renderEntry(item)}</div>)}
        </div>
      </div>
    </div>
  </section>;
}
