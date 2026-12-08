import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { DesignConfigV4, ResumeDisplayItem } from '../../../../packages/contracts/src/config';
import { templateToConfig } from '../../../../packages/skills/src/mapping';
import { ShowcasePage } from '../ShowcasePage';

const entry = (itemId: string, order: number, title = itemId) => ({
  itemId, order, title, details:`${title}的已确认正文`, facts:[],
  supplement:{text:'',links:[],images:[]}
});
function config(items: (ResumeDisplayItem & {order:number})[] = [entry('first',0),entry('second',1)]): DesignConfigV4 {
  const base=templateToConfig('pixel-world-v1','ui-ux-designer');
  return {...base,content:{...base.content,resume:{version:'resume-v3',sections:[
    {kind:'education',order:0,items:[entry('education',0,'教育条目')]},
    {kind:'workExperience',order:1,items},
    {kind:'skills',order:2,items:[entry('skill',0,'技能条目')]}
  ]}}};
}

it('places one chapter opener before all modules without changing the confirmed module or entry order',()=>{
  const {container}=render(<ShowcasePage config={config([entry('second',1),entry('first',0)])} />);
  const brain=screen.getByText('想法，在实践中生长');
  const work=screen.getByRole('region',{name:'实习/工作经历'});
  const experience=screen.getByRole('region',{name:'经历与能力'});
  expect(experience).toContainElement(brain);
  expect(work).not.toContainElement(brain);
  expect(brain.compareDocumentPosition(screen.getByRole('heading',{name:'教育背景'})) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(brain.compareDocumentPosition(within(work).getByRole('heading',{name:'实习/工作经历'})) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect([...container.querySelectorAll('.pixel-resume-section > h3, .pixel-work-heading h3')].map(e=>e.textContent))
    .toEqual(['教育背景','实习/工作经历','技能工具箱']);
  expect(within(work).getAllByRole('article').map(e=>e.textContent)).toEqual(['firstfirst的已确认正文','secondsecond的已确认正文']);
});

it('locates a work record by keyboard-accessible button while keeping every record readable',()=>{
  render(<ShowcasePage config={config()} />);
  const nav=screen.getByRole('navigation',{name:'工作经历存档'});
  const target=within(nav).getByRole('button',{name:'定位经历 2：second'});
  fireEvent.click(target);
  expect(target).toHaveAttribute('aria-pressed','true');
  expect(document.getElementById(target.getAttribute('aria-controls')!)).toHaveFocus();
  expect(screen.getByText('first的已确认正文')).toBeVisible();
  expect(screen.getByText('second的已确认正文')).toBeVisible();
});

it('recovers the current work record while retaining the chapter opener without work',()=>{
  const {rerender}=render(<ShowcasePage config={config()} />);
  fireEvent.click(screen.getByRole('button',{name:'定位经历 2：second'}));
  rerender(<ShowcasePage config={config([entry('first',0)])} />);
  expect(screen.getByRole('button',{name:'定位经历 1：first'})).toHaveAttribute('aria-pressed','true');
  rerender(<ShowcasePage config={config([])} />);
  expect(screen.getByText('想法，在实践中生长')).toBeInTheDocument();
  expect(screen.queryByRole('navigation',{name:'工作经历存档'})).not.toBeInTheDocument();
});

it('keeps the centered destination selected when scrolling after a record shortcut',()=>{
  render(<ShowcasePage config={config()} />);
  const target=screen.getByRole('button',{name:'定位经历 2：second'});
  fireEvent.click(target);
  const [first,second]=document.querySelectorAll<HTMLElement>('.pixel-work-record');
  const firstBox=vi.spyOn(first,'getBoundingClientRect').mockReturnValue({top:20,bottom:300,height:280} as DOMRect);
  const secondBox=vi.spyOn(second,'getBoundingClientRect').mockReturnValue({top:350,bottom:650,height:300} as DOMRect);
  const frame=vi.spyOn(window,'requestAnimationFrame').mockImplementation(callback=>{callback(0);return 1;});
  try{
    fireEvent.scroll(window);
    expect(target).toHaveAttribute('aria-pressed','true');
  }finally{firstBox.mockRestore();secondBox.mockRestore();frame.mockRestore();}
});

it('keeps a static open brain and usable records when reduced motion is requested',()=>{
  vi.stubGlobal('matchMedia',vi.fn(query=>({matches:query.includes('prefers-reduced-motion'),addEventListener(){},removeEventListener(){}})));
  try{
    const {container}=render(<ShowcasePage config={config()} />);
    expect(container.querySelector('.pixel-work')).toHaveAttribute('data-reduced','true');
    expect(container.querySelector('.pixel-brain-intro')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'定位经历 2：second'}));
    expect(screen.getByText('second的已确认正文')).toBeVisible();
  }finally{vi.unstubAllGlobals();}
});

it('locates the beginning of an oversized record so its heading remains readable',()=>{
  render(<ShowcasePage config={config()} />);
  const card=document.querySelector<HTMLElement>('.pixel-work-record')!;
  const box=vi.spyOn(card,'getBoundingClientRect').mockReturnValue({top:0,bottom:2000,height:2000} as DOMRect);
  const scroll=vi.fn();
  Object.defineProperty(card,'scrollIntoView',{value:scroll,configurable:true});
  try{
    fireEvent.click(screen.getByRole('button',{name:'定位经历 1：first'}));
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({block:'start'}));
    expect(card).toHaveFocus();
  }finally{box.mockRestore();delete (card as unknown as {scrollIntoView?:unknown}).scrollIntoView;}
});
