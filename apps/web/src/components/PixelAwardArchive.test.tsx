import {StrictMode} from 'react';
import {fireEvent,render,screen,within} from '@testing-library/react';
import {expect,it} from 'vitest';
import type {DesignConfigV4,ResumeDisplayItem} from '../../../../packages/contracts/src/config';
import {templateToConfig} from '../../../../packages/skills/src/mapping';
import {ShowcasePage} from '../ShowcasePage';
const award=(itemId:string,title:string,details=title,order=0):ResumeDisplayItem & {order:number}=>({itemId,title,details,order,facts:[],supplement:{text:'',links:[],images:[]}});
const entries=[award('a','国家级创新赛','国家级创新赛，一等奖',0),award('b','2024年省级设计赛','完整的获奖说明',1),award('c','校园竞赛','三等奖',2),award('d','另一项荣誉','已确认的荣誉说明',3)];
function config(items=entries):DesignConfigV4{const base=templateToConfig('pixel-world-v1','ui-ux-designer');return {...base,content:{...base.content,resume:{version:'resume-v3',sections:[{kind:'awards',order:0,items}]}}};}
function show(items=entries){return render(<StrictMode><ShowcasePage config={config(items)}/></StrictMode>);}
it('opens a compact stack with at most three windows and counts records accurately',()=>{
 const {container}=show();const region=screen.getByRole('region',{name:'荣誉奖项'});
 expect(region).toHaveTextContent('4 条荣誉记录');
 expect(container.querySelectorAll('.pixel-award-window')).toHaveLength(3);
 expect(within(region).getAllByRole('article')).toHaveLength(1);
 expect(within(region).getByText('一等奖')).toBeVisible();
 fireEvent.click(within(region).getByRole('button',{name:'置顶荣誉：2024年省级设计赛'}));
 expect(within(region).getByRole('heading',{name:'2024年省级设计赛'})).toBeVisible();
 expect(within(region).getByText('完整的获奖说明')).toBeVisible();
});
it('supports next/previous and keyboard navigation without hijacking browser shortcuts',()=>{
 show();const region=screen.getByRole('region',{name:'荣誉奖项'});
 fireEvent.click(screen.getByRole('button',{name:'下一条荣誉'}));expect(within(region).getByRole('heading',{name:entries[1].title})).toBeVisible();
 const stage=screen.getByRole('group',{name:'荣誉窗口'});stage.focus();fireEvent.keyDown(stage,{key:'End'});
 expect(within(region).getByRole('heading',{name:entries[3].title})).toBeVisible();expect(stage).toHaveFocus();
 fireEvent.keyDown(stage,{key:'ArrowLeft',altKey:true});expect(within(region).getByRole('heading',{name:entries[3].title})).toBeVisible();
 fireEvent.keyDown(stage,{key:'Home'});expect(within(region).getByRole('heading',{name:entries[0].title})).toBeVisible();
});
it('filters only explicit levels and offers all original records in a readable list',()=>{
 show();const region=screen.getByRole('region',{name:'荣誉奖项'});
 fireEvent.change(screen.getByRole('combobox',{name:'筛选荣誉级别'}),{target:{value:'省级'}});
 expect(within(region).getByRole('heading',{name:entries[1].title})).toBeVisible();expect(screen.getByRole('button',{name:'下一条荣誉'})).toBeDisabled();
 fireEvent.change(screen.getByRole('combobox',{name:'筛选荣誉级别'}),{target:{value:'全部'}});
 fireEvent.click(screen.getByRole('button',{name:'全部记录'}));
 expect(within(region).getAllByText(/国家级创新赛|2024年省级设计赛|校园竞赛|另一项荣誉/).length).toBeGreaterThanOrEqual(4);
 expect(region.querySelectorAll('.pixel-award-list > li')).toHaveLength(4);
});
it('retains facts, evidence, links, images and long content when switching records',()=>{
 const details='已确认的长段落。'.repeat(100);
 const rich={...entries[1],details,sourceText:'已确认的原文',facts:[{key:'organizer',label:'主办方',value:'合成机构'}],supplement:{text:'补充说明',links:[{label:'获奖材料',url:'https://example.test/award'}],images:[{imageId:'synthetic-award',caption:'合成证书'}]}};
 show([entries[0],rich]);fireEvent.click(screen.getByRole('button',{name:'下一条荣誉'}));
 const region=screen.getByRole('region',{name:'荣誉奖项'});
 expect(region.textContent).toContain(details);expect(within(region).getByText('合成机构')).toBeVisible();expect(within(region).getByRole('link',{name:/获奖材料/})).toHaveAttribute('href','https://example.test/award');
 expect(within(region).getByRole('img',{name:'合成证书'})).toHaveAttribute('src','/api/showcase-media/synthetic-award');expect(region.textContent).toContain('已确认的原文');
});
it('recovers after deletion or a disappearing filter and omits an empty module',()=>{
 const {rerender}=show();fireEvent.change(screen.getByRole('combobox',{name:'筛选荣誉级别'}),{target:{value:'省级'}});
 rerender(<StrictMode><ShowcasePage config={config([entries[0]])}/></StrictMode>);
 expect(screen.getByRole('combobox',{name:'筛选荣誉级别'})).toHaveValue('全部');expect(screen.getByRole('heading',{name:entries[0].title})).toBeVisible();
 rerender(<StrictMode><ShowcasePage config={config([])}/></StrictMode>);expect(screen.queryByRole('region',{name:'荣誉奖项'})).toBeNull();
});
