import {StrictMode} from 'react';
import {act,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {templateToConfig} from '../../../../packages/skills/src/mapping';
import {ShowcasePage} from '../ShowcasePage';
import {PixelTemplatePreview} from './PixelHero';
const config=()=>{const base=templateToConfig('pixel-world-v1','ui-ux-designer');return {...base,content:{...base.content,resume:{version:'resume-v3' as const,sections:[]}}};};
const rect={x:0,y:0,left:0,top:0,right:1000,bottom:900,width:1000,height:900,toJSON:()=>({})};
function move(surface:Element){
 vi.spyOn(surface,'getBoundingClientRect').mockReturnValue(rect);
 const event=new MouseEvent('pointermove',{bubbles:true,clientX:120,clientY:210});Object.defineProperty(event,'pointerType',{value:'mouse'});
 fireEvent(surface,event);act(()=>vi.advanceTimersByTime(17));
}
function media(fine:boolean,reduced=false){vi.stubGlobal('matchMedia',vi.fn((query:string)=>({matches:query.includes('pointer: fine')?fine:query.includes('prefers-reduced-motion')?reduced:false,addEventListener:vi.fn(),removeEventListener:vi.fn()})));}
beforeEach(()=>vi.useFakeTimers({toFake:['setTimeout','clearTimeout','requestAnimationFrame','cancelAnimationFrame']}));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
it.each(['preview','share','export','picker'] as const)('includes the same mouse trail in the %s view',mode=>{
 media(true);
 const view=render(<StrictMode>{mode==='picker'?<PixelTemplatePreview name="合成用户" role="" intro=""/>:<ShowcasePage config={config()} preserveShareHash={mode==='share'} staticDecorations={mode==='export'}/>}</StrictMode>);
 const surface=view.container.querySelector('.pixel-world')!;move(surface);
 expect(surface.querySelectorAll('.pixel-pointer-cell')).toHaveLength(1);
});
it.each([[false,false],[true,true]])('does not draw for fine=%s, reduced=%s',(fine,reduced)=>{
 media(fine,reduced);const view=render(<StrictMode><ShowcasePage config={config()}/></StrictMode>);
 const surface=view.container.querySelector('.pixel-world')!;move(surface);
 expect(surface.querySelector('.pixel-pointer-cell')).toBeNull();
});
