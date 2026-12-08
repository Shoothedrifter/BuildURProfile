import {useEffect,useRef} from 'react';
import {PIXEL_TRAIL_CELL,pixelTrailBrushCells,type PixelTrailPoint} from '../lib/pixelTrail';

// Plain typography is part of the trail; interactive and visual components keep a clear footprint.
const protectedComponents = 'a,button,summary,label,input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="toolbar"],dialog,[role="dialog"],img,svg,canvas,video,iframe,figure,.pixel-header,.pixel-stage,.pixel-project-row,.pixel-work-nav,.pixel-work-record,.pixel-award-window,.pixel-skill-inventory,.pixel-skill-details,.pixel-tools-wrap';
const lifetime = 1000;
const maxCells = 128;

/** Text-overlaid decoration shared by the live picker, showcase and offline export. */
export function PixelPointerTrail({enabled}:{enabled:boolean}) {
 const layer=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const surface=layer.current;
  const root=surface?.parentElement;
  if(!enabled || !surface || !root)return;
  root.setAttribute('data-pixel-trail-surface','');
  const cells=new Map<string,{node:HTMLSpanElement;timer:number}>();
  let frame=0;
  let previous:PixelTrailPoint|null=null;
  let pending:PixelTrailPoint|null=null;
  const remove=(key:string)=>{
   const cell=cells.get(key);
   if(!cell)return;
   window.clearTimeout(cell.timer);cell.node.remove();cells.delete(key);
  };
  const clear=()=>{
   window.cancelAnimationFrame(frame);frame=0;pending=null;previous=null;
   for(const key of cells.keys())remove(key);
  };
  const paint=()=>{
   frame=0;
   if(!pending || document.hidden)return;
   const rect=root.getBoundingClientRect();
   if(rect.width<=0 || rect.height<=0)return;
   // Template samples may be scaled; all cells are placed in the root's CSS coordinate space.
   const scaleX=(root.offsetWidth || rect.width)/rect.width;
   const scaleY=(root.offsetHeight || rect.height)/rect.height;
   const point={x:(pending.x-rect.left)*scaleX,y:(pending.y-rect.top)*scaleY};
   pending=null;
   if(previous && Math.floor(previous.x/PIXEL_TRAIL_CELL)===Math.floor(point.x/PIXEL_TRAIL_CELL) &&
    Math.floor(previous.y/PIXEL_TRAIL_CELL)===Math.floor(point.y/PIXEL_TRAIL_CELL))return;
   const width=root.offsetWidth || rect.width,height=root.offsetHeight || rect.height;
   const forbidden=Array.from(root.querySelectorAll(`${protectedComponents},[data-pixel-trail-surface]`),element=>element.getBoundingClientRect())
    .filter(box=>box.width>0 && box.height>0 && box.bottom>0 && box.top<window.innerHeight)
    .map(box=>({left:(box.left-rect.left)*scaleX-4,top:(box.top-rect.top)*scaleY-4,
     right:(box.right-rect.left)*scaleX+4,bottom:(box.bottom-rect.top)*scaleY+4}));
   for(const cell of pixelTrailBrushCells(previous,point)){
    if(cell.x<0 || cell.y<0 || cell.x+PIXEL_TRAIL_CELL>width || cell.y+PIXEL_TRAIL_CELL>height ||
     forbidden.some(box=>cell.x<box.right && cell.x+PIXEL_TRAIL_CELL>box.left && cell.y<box.bottom && cell.y+PIXEL_TRAIL_CELL>box.top))continue;
    const key=`${cell.x}:${cell.y}`;
    // The starting cell keeps fading; revisiting another cell lights it up for a fresh second.
    if(cells.has(key)){
     if(previous && cell.x>=Math.floor(previous.x/PIXEL_TRAIL_CELL)*PIXEL_TRAIL_CELL &&
      cell.x<(Math.floor(previous.x/PIXEL_TRAIL_CELL)+2)*PIXEL_TRAIL_CELL &&
      cell.y>=Math.floor(previous.y/PIXEL_TRAIL_CELL)*PIXEL_TRAIL_CELL &&
      cell.y<(Math.floor(previous.y/PIXEL_TRAIL_CELL)+2)*PIXEL_TRAIL_CELL)continue;
     remove(key);
    }
    if(cells.size>=maxCells)remove(cells.keys().next().value!);
    const node=document.createElement('span');
    node.className='pixel-pointer-cell';node.style.left=`${cell.x}px`;node.style.top=`${cell.y}px`;
    surface.appendChild(node);
    const timer=window.setTimeout(()=>{remove(key);if(!cells.size)previous=null;},lifetime);
    cells.set(key,{node,timer});
   }
   previous=point;
  };
  const move=(event:PointerEvent)=>{
   if(event.pointerType!=='mouse' || event.buttons || document.hidden)return;
   const target=event.target instanceof Element?event.target:null;
   if(target?.closest('[data-pixel-trail-surface]')!==root || target?.closest(protectedComponents)){previous=null;pending=null;return;}
   pending={x:event.clientX,y:event.clientY};
   if(!frame)frame=window.requestAnimationFrame(paint);
  };
  const visibility=()=>{if(document.hidden)clear();};
  const resize=typeof ResizeObserver==='function'?new ResizeObserver(clear):null;
  resize?.observe(root);
  root.addEventListener('pointermove',move,{passive:true});
  root.addEventListener('pointerleave',clear);
  window.addEventListener('scroll',clear,{capture:true,passive:true});
  window.addEventListener('resize',clear);
  window.addEventListener('blur',clear);
  document.addEventListener('visibilitychange',visibility);
  return()=>{
   clear();resize?.disconnect();root.removeAttribute('data-pixel-trail-surface');
   root.removeEventListener('pointermove',move);root.removeEventListener('pointerleave',clear);
   window.removeEventListener('scroll',clear,true);window.removeEventListener('resize',clear);window.removeEventListener('blur',clear);
   document.removeEventListener('visibilitychange',visibility);
  };
 },[enabled]);
 return <div ref={layer} className="pixel-pointer-trail" aria-hidden="true"/>;
}
