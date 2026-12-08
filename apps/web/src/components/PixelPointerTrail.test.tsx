import {StrictMode} from 'react';
import {act,fireEvent,render} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {PixelPointerTrail} from './PixelPointerTrail';

const rectangle=(left:number,top:number,width:number,height:number)=>({left,top,width,height,right:left+width,bottom:top+height,x:left,y:top,toJSON:()=>({})});
function Surface({enabled=true}:{enabled?:boolean}) {
 return <div className="pixel-world" data-testid="surface"><PixelPointerTrail enabled={enabled}/><h1>像素作品集</h1><button>打开作品</button><span>每一段经历</span></div>;
}
function pointer(node:Element,x:number,y:number,pointerType='mouse') {
 const event=new MouseEvent('pointermove',{bubbles:true,clientX:x,clientY:y});
 Object.defineProperty(event,'pointerType',{value:pointerType});fireEvent(node,event);
}
function setup(enabled=true){
 const view=render(<StrictMode><Surface enabled={enabled}/></StrictMode>);
 const root=view.getByTestId('surface');
 vi.spyOn(root,'getBoundingClientRect').mockReturnValue(rectangle(100,200,320,500));
 return {...view,root,cells:()=>[...root.querySelectorAll<HTMLElement>('.pixel-pointer-cell')],tick:()=>act(()=>vi.advanceTimersByTime(17))};
}
beforeEach(()=>vi.useFakeTimers({toFake:['setTimeout','clearTimeout','requestAnimationFrame','cancelAnimationFrame']}));
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});

it('draws a two-cell-wide grid-aligned staircase within the offset preview and expires it after one second',()=>{
 const {root,cells,tick}=setup();pointer(root,113,229);tick();
 expect(cells()).toHaveLength(4);expect(cells()[0].style.left).toBe('0px');expect(cells()[0].style.top).toBe('24px');
 pointer(root,185,277);tick();
 expect(cells().length).toBeGreaterThan(3);
 for(const cell of cells()){expect(parseFloat(cell.style.left)%24).toBe(0);expect(parseFloat(cell.style.top)%24).toBe(0);}
 act(()=>vi.advanceTimersByTime(1001));expect(cells()).toHaveLength(0);
});
it('covers plain text while leaving buttons operable and free of trail cells',()=>{
 const {root,cells,tick,getByText}=setup();
 vi.spyOn(getByText('像素作品集'),'getBoundingClientRect').mockReturnValue(rectangle(140,220,48,48));
 const button=getByText('打开作品');vi.spyOn(button,'getBoundingClientRect').mockReturnValue(rectangle(260,220,72,48));
 pointer(root,108,232);tick();pointer(root,230,232);tick();
 expect(cells().length).toBeGreaterThan(0);
 expect(cells().some(cell=>{const x=parseFloat(cell.style.left);return x<88 && x+24>40;})).toBe(true);
 pointer(root,350,232);tick();expect(cells().every(cell=>{const x=parseFloat(cell.style.left);return x+24<=156 || x>=236;})).toBe(true);
 const click=vi.fn();button.addEventListener('click',click);
 pointer(button,120,250);tick();fireEvent.click(button);expect(click).toHaveBeenCalledTimes(1);
 const layer=root.querySelector('.pixel-pointer-trail');expect(layer).toHaveAttribute('aria-hidden','true');
});
it('coalesces motion and caps live cells even after repeated fast sweeps',()=>{
 const {root,cells,tick}=setup();vi.spyOn(root,'getBoundingClientRect').mockReturnValue(rectangle(0,0,4000,2000));
 for(let y=24;y<1200;y+=24){pointer(root,12,y);pointer(root,3800,y);tick();}
 expect(cells().length).toBeGreaterThan(0);expect(cells().length).toBeLessThanOrEqual(128);
});
it('ignores touch input and removes trails on preference changes, scrolling, blur and unmount',()=>{
 const {root,cells,tick,rerender,unmount}=setup();
 pointer(root,110,230,'touch');tick();expect(cells()).toHaveLength(0);
 for(const event of ['scroll','resize','blur']){
  pointer(root,110,230);tick();expect(cells()).toHaveLength(4);fireEvent(window,new Event(event));expect(cells()).toHaveLength(0);
 }
 pointer(root,110,230);tick();rerender(<StrictMode><Surface enabled={false}/></StrictMode>);expect(cells()).toHaveLength(0);
 pointer(root,160,250);tick();expect(cells()).toHaveLength(0);
 rerender(<StrictMode><Surface/></StrictMode>);pointer(root,110,230);tick();expect(cells()).toHaveLength(4);
 unmount();expect(vi.getTimerCount()).toBe(0);
});
it('clears when leaving the surface or hiding the document, without bridging to an old point',()=>{
 const {root,cells,tick}=setup();pointer(root,110,230);tick();fireEvent(root,new Event('pointerleave'));expect(cells()).toHaveLength(0);
 pointer(root,300,500);tick();expect(cells()).toHaveLength(4);
 vi.spyOn(document,'hidden','get').mockReturnValue(true);fireEvent(document,new Event('visibilitychange'));expect(cells()).toHaveLength(0);
});

it('converts scaled template samples into their own CSS pixel grid',()=>{
 const {root,cells,tick}=setup();
 Object.defineProperty(root,'offsetWidth',{value:640,configurable:true});
 Object.defineProperty(root,'offsetHeight',{value:1000,configurable:true});
 pointer(root,137,250);tick();
 expect(cells()).toHaveLength(4);expect(cells()[0].style.left).toBe('72px');expect(cells()[0].style.top).toBe('96px');
});

it('refreshes a fading cell when the mouse crosses it again',()=>{
 const {root,cells,tick}=setup();pointer(root,110,230);tick();
 act(()=>vi.advanceTimersByTime(600));pointer(root,210,230);tick();pointer(root,110,230);tick();
 act(()=>vi.advanceTimersByTime(450));
 expect(cells().some(cell=>cell.style.left==='0px' && cell.style.top==='24px')).toBe(true);
 act(()=>vi.advanceTimersByTime(600));expect(cells()).toHaveLength(0);
});

it('keeps nested black scenes independent without painting a duplicate trail behind them',()=>{
 const view=render(<StrictMode><div className="pixel-world" data-testid="outer"><PixelPointerTrail enabled/><div className="pixel-brain-stage" data-testid="inner"><PixelPointerTrail enabled/></div></div></StrictMode>);
 const outer=view.getByTestId('outer'),inner=view.getByTestId('inner');
 vi.spyOn(outer,'getBoundingClientRect').mockReturnValue(rectangle(0,0,1000,2000));
 vi.spyOn(inner,'getBoundingClientRect').mockReturnValue(rectangle(100,200,320,500));
 pointer(inner,113,229);act(()=>vi.advanceTimersByTime(17));
 expect(inner.querySelectorAll('.pixel-pointer-cell')).toHaveLength(4);
 expect(outer.querySelector(':scope > .pixel-pointer-trail')?.children).toHaveLength(0);
});


it('also paints over plain span text such as brain subtitles and footer names',()=>{
 const {root,cells,tick,getByText}=setup();
 vi.spyOn(getByText('每一段经历'),'getBoundingClientRect').mockReturnValue(rectangle(140,220,48,48));
 pointer(root,108,232);tick();pointer(root,230,232);tick();
 expect(cells().length).toBeGreaterThan(0);
 expect(cells().some(cell=>{const x=parseFloat(cell.style.left);return x<88 && x+24>40;})).toBe(true);
});


it('keeps full component panels and images clear even when a wide stroke passes across them',()=>{
 const view=render(<StrictMode><div className="pixel-world" data-testid="surface"><PixelPointerTrail enabled/><article className="pixel-work-record">经历卡片</article><img src="data:image/png,test" alt="项目图片"/></div></StrictMode>);
 const root=view.getByTestId('surface');vi.spyOn(root,'getBoundingClientRect').mockReturnValue(rectangle(100,200,500,500));
 vi.spyOn(view.getByText('经历卡片'),'getBoundingClientRect').mockReturnValue(rectangle(180,220,72,72));
 vi.spyOn(view.getByAltText('项目图片'),'getBoundingClientRect').mockReturnValue(rectangle(300,220,72,72));
 pointer(root,110,232);act(()=>vi.advanceTimersByTime(17));pointer(root,430,232);act(()=>vi.advanceTimersByTime(17));
 const cells=[...root.querySelectorAll<HTMLElement>('.pixel-pointer-cell')];expect(cells.length).toBeGreaterThan(0);
 for(const cell of cells){const x=parseFloat(cell.style.left);expect((x+24<=76||x>=156)&&(x+24<=196||x>=276)).toBe(true);}
});

it('clips the wide outer brush at nested scene boundaries even during fast jumps',()=>{
 const view=render(<StrictMode><div className="pixel-world" data-testid="outer"><PixelPointerTrail enabled/><div className="pixel-brain-stage" data-testid="inner"><PixelPointerTrail enabled/></div></div></StrictMode>);
 const outer=view.getByTestId('outer'),inner=view.getByTestId('inner');
 vi.spyOn(outer,'getBoundingClientRect').mockReturnValue(rectangle(0,0,1000,2000));
 vi.spyOn(inner,'getBoundingClientRect').mockReturnValue(rectangle(100,200,320,500));
 pointer(outer,113,189);act(()=>vi.advanceTimersByTime(17));
 pointer(outer,113,720);act(()=>vi.advanceTimersByTime(17));
 const cells=[...outer.querySelector(':scope > .pixel-pointer-trail')!.querySelectorAll<HTMLElement>('.pixel-pointer-cell')];
 expect(cells.length).toBeGreaterThan(0);
 for(const cell of cells){const x=parseFloat(cell.style.left),y=parseFloat(cell.style.top);expect(x+24<=100||x>=420||y+24<=200||y>=700).toBe(true);}
});
