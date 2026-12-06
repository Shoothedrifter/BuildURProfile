import {StrictMode} from 'react';
import {fireEvent,render,screen,within} from '@testing-library/react';
import {expect,it} from 'vitest';
import type {DesignConfigV4,ResumeDisplayItem} from '../../../../packages/contracts/src/config';
import {templateToConfig} from '../../../../packages/skills/src/mapping';
import {ShowcasePage} from '../ShowcasePage';
const item=(itemId:string,title:string,details:string):ResumeDisplayItem & {order:number}=>({itemId,title,details,order:0,facts:[],supplement:{text:'',links:[],images:[]}});
const first=item('research','用户研究','访谈与可用性验证');
const second={...item('prototype','交互原型','Figma / 原型制作'),order:1,supplement:{text:'可交付的原型文档',links:[{label:'原型案例',url:'https://example.test/prototype'}],images:[{imageId:'synthetic-image',caption:'原型预览'}]}};
function config(items=[first,second]):DesignConfigV4{const base=templateToConfig('pixel-world-v1','ui-ux-designer');return {...base,content:{...base.content,resume:{version:'resume-v3',sections:[{kind:'skills',order:0,items}]}}};}
function show(items=[first,second]){return render(<StrictMode><ShowcasePage config={config(items)}/></StrictMode>);}
it('opens the first confirmed skill and switches to complete linked materials',()=>{
 show();
 const region=screen.getByRole('region',{name:'技能工具箱'});
 expect(within(region).getByText(first.details)).toBeVisible();
 const button=within(region).getByRole('button',{name:'查看技能 2：交互原型'});
 fireEvent.click(button);
 expect(button).toHaveAttribute('aria-pressed','true');
 expect(region.querySelector('.pixel-skill-caption')).toHaveTextContent('/ 02 ITEMS');
 expect(region.querySelector('.pixel-skill-windowbar')).toHaveTextContent('ITEM 02 / 02');
 expect(within(region).getByText(second.details)).toBeVisible();
 expect(within(region).getByText('可交付的原型文档')).toBeVisible();
 expect(within(region).getByRole('link',{name:/原型案例/})).toHaveAttribute('href','https://example.test/prototype');
 expect(within(region).getByRole('img',{name:'原型预览'})).toHaveAttribute('src','/api/showcase-media/synthetic-image');
});
it('supports arrow, Home and End navigation while retaining keyboard focus',()=>{
 show();const first=screen.getByRole('button',{name:'查看技能 1：用户研究'}),last=screen.getByRole('button',{name:'查看技能 2：交互原型'});
 first.focus();fireEvent.keyDown(first,{key:'ArrowRight'});expect(last).toHaveFocus();expect(last).toHaveAttribute('aria-pressed','true');
 fireEvent.keyDown(last,{key:'Home'});expect(first).toHaveFocus();fireEvent.keyDown(first,{key:'End'});expect(last).toHaveFocus();
 fireEvent.keyDown(last,{key:'ArrowLeft',altKey:true});expect(last).toHaveAttribute('aria-pressed','true');
});
it('expands all confirmed skills without losing long text or source material',()=>{
 const details=Array.from({length:15},(_,i)=>`已确认说明 ${i}`).join('\n');
 show([{...first,details,sourceText:'已确认的完整条目原文'},second]);
 fireEvent.click(screen.getByRole('button',{name:'展开全部技能'}));
 const region=screen.getByRole('region',{name:'技能工具箱'});
 expect(within(region).getAllByRole('article')).toHaveLength(2);
 expect(within(region).getByText(second.details)).toBeVisible();
 expect(region.textContent).toContain('已确认说明 14');
 expect(region.textContent).toContain('已确认的完整条目原文');
});
it('recovers after the selected skill is removed and omits an empty toolbox',()=>{
 const {rerender}=show();fireEvent.click(screen.getByRole('button',{name:'查看技能 2：交互原型'}));
 rerender(<StrictMode><ShowcasePage config={config([first])}/></StrictMode>);
 expect(screen.getByRole('button',{name:'查看技能 1：用户研究'})).toHaveAttribute('aria-pressed','true');
 expect(screen.getByText(first.details)).toBeVisible();
 rerender(<StrictMode><ShowcasePage config={config([])}/></StrictMode>);
 expect(screen.queryByRole('region',{name:'技能工具箱'})).toBeNull();
});

it('opens a picked slot from the expanded overview and keeps module order',()=>{
 show();fireEvent.click(screen.getByRole('button',{name:'展开全部技能'}));
 fireEvent.click(screen.getByRole('button',{name:'查看技能 2：交互原型'}));
 expect(screen.getByRole('button',{name:'展开全部技能'})).toHaveAttribute('aria-expanded','false');
 expect(within(screen.getByRole('region',{name:'技能工具箱'})).getAllByRole('article')).toHaveLength(1);
 expect(screen.getByText(second.details)).toBeVisible();
});
