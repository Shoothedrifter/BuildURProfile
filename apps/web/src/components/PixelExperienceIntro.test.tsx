import {StrictMode} from 'react';
import {fireEvent,render,screen} from '@testing-library/react';
import {expect,it,vi} from 'vitest';
import type {DesignConfigV4,ResumeModuleKindV2} from '../../../../packages/contracts/src/config';
import {templateToConfig} from '../../../../packages/skills/src/mapping';
import {ShowcasePage} from '../ShowcasePage';
const entry=(itemId:string)=>({itemId,order:0,title:'合成条目',details:'已确认的内容',facts:[],supplement:{text:'',links:[],images:[]}});
function config(kinds:ResumeModuleKindV2[]):DesignConfigV4{const base=templateToConfig('pixel-world-v1','ui-ux-designer');return {...base,content:{...base.content,resume:{version:'resume-v3',sections:kinds.map((kind,order)=>({kind,order,items:[entry(kind)]}))}}};}
it.each(['education','awards','skills'] as const)('shows the brain for %s without requiring work experience',kind=>{
 const {container}=render(<StrictMode><ShowcasePage config={config([kind])}/></StrictMode>);
 expect(container.querySelectorAll('.pixel-brain-intro')).toHaveLength(1);
 expect(screen.getByRole('region',{name:'经历与能力'})).toContainElement(screen.getByText('想法，在实践中生长'));
 expect(screen.queryByRole('navigation',{name:'工作经历存档'})).toBeNull();
});
it('skips the chapter opener to the first visible module even when that is education or skills',()=>{
 const {rerender}=render(<StrictMode><ShowcasePage config={config(['education','skills'])}/></StrictMode>);
 const education=screen.getByRole('heading',{name:'教育背景'});const scroll=vi.fn();Object.defineProperty(education,'scrollIntoView',{value:scroll,configurable:true});
 fireEvent.click(screen.getByRole('button',{name:'直接阅读经历'}));
 expect(education).toHaveFocus();expect(scroll).toHaveBeenCalledWith(expect.objectContaining({block:'start'}));
 rerender(<StrictMode><ShowcasePage config={config(['skills','education'])}/></StrictMode>);
 fireEvent.click(screen.getByRole('button',{name:'直接阅读经历'}));expect(screen.getByRole('heading',{name:'技能工具箱'})).toHaveFocus();
});
it('omits an empty experience chapter and recovers when its first module changes',()=>{
 const {container,rerender}=render(<StrictMode><ShowcasePage config={config(['projects'])}/></StrictMode>);
 expect(screen.queryByRole('region',{name:'经历与能力'})).toBeNull();expect(container.querySelector('.pixel-brain-intro')).toBeNull();
 rerender(<StrictMode><ShowcasePage config={config(['education'])}/></StrictMode>);expect(container.querySelectorAll('.pixel-brain-intro')).toHaveLength(1);
 rerender(<StrictMode><ShowcasePage config={config(['education','workExperience','awards'])}/></StrictMode>);expect(container.querySelectorAll('.pixel-brain-intro')).toHaveLength(1);
});
