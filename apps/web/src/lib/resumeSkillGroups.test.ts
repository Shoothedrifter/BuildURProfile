import {expect,it} from 'vitest';
import corpus from '../../../../packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json';
import type {ResumeLayoutV1} from '../../../../packages/contracts/src/resume-layout';
import {planFromLayout} from './resumeLayout';
import {prepareResumeStructure} from './resumeStructure';
import {detectResumeSkillSections} from './resumeSkillGroups';
import {prepareResumeSkillStructure} from './resumeStructure';
import {validateResumeStructureProposal} from '../../../../packages/contracts/src/resume-structure';

const text=(l:ResumeLayoutV1,refs:{spanId:string;start:number;end:number}[])=>refs.map(r=>Array.from(l.spans.find(s=>s.spanId===r.spanId)!.text).slice(r.start,r.end).join('')).join('');
it.each(['编程（续）：能够维护 Coda。','【编程（续）】：能够维护 Coda。','编程(续):能够维护 Coda。','[编程(续)]:能够维护 Coda。'])('retains the full printed continuation label in its ownership evidence: %s',line=>{
 const l=structuredClone(corpus.cases.find(c=>c.id==='wrapped-repeated-category-across-pages')!.layout) as ResumeLayoutV1;
 l.spans.find(s=>s.spanId==='s3')!.text=line;
 const input=prepareResumeSkillStructure(l),group=input.skillGroups.find(g=>g.label==='编程')!;
 expect(text(l,group.sourceRefs.filter(r=>r.spanId==='s3'))).toBe(line.includes('（')?'编程（续）':'编程(续)');
});
it('rejects routing the continuation suffix alone to other while retaining its normalized category label and body in skills',()=>{
 const l=corpus.cases.find(c=>c.id==='wrapped-repeated-category-across-pages')!.layout as ResumeLayoutV1,input=prepareResumeSkillStructure(l);
 const continuation=input.units.find(u=>u.sourceRefs.some(r=>r.spanId==='s3'))!,raw=continuation.text;
 const ids=(spanIds:string[])=>input.units.filter(u=>u.sourceRefs.some(r=>spanIds.includes(r.spanId))).map(u=>u.unitId);
 const colon=raw.indexOf('：');
 const proposal={version:'resume-structure-proposal-v2',entries:[
  {kind:'skills',unitIds:ids(['s1','s2']),fragments:[{unitId:continuation.unitId,quote:raw.slice(0,2)},{unitId:continuation.unitId,quote:raw.slice(colon+1)}]},
  {kind:'skills',unitIds:ids(['s4']),fragments:[]},
  {kind:'other',unitIds:[],fragments:[{unitId:continuation.unitId,quote:raw.slice(2,colon+1)}]}
 ],identity:[]};
 expect(()=>validateResumeStructureProposal(proposal,input)).toThrow('SKILL_GROUPING');
});
for(const c of corpus.cases)it('derives source-backed skill boundaries: '+c.id,()=>{
 const l=c.layout as ResumeLayoutV1,rule=planFromLayout(l),input=prepareResumeStructure(l);
 const result=detectResumeSkillSections(l,rule,input.units);
 expect(result.skillGroups.map(g=>[g.label,g.required])).toEqual(c.expected.skillGroups.map(g=>[g.label,g.required]));
 for(const expected of c.expected.skillGroups){
  const found=result.skillGroups.find(g=>g.label===expected.label)!;
  expect(found.contentRefs.map(r=>text(l,[r]))).toEqual(expected.contentRefs.map(r=>text(l,[r])));
  expect(found.sourceRefs.map(r=>text(l,[r]))).toEqual(expected.sourceRefs.map(r=>text(l,[r])));
 }
});
it('recognises styled sibling category headings without a fixed vocabulary',()=>{
 const l=structuredClone(corpus.cases[0].layout) as ResumeLayoutV1;
 l.spans=l.spans.slice(0,5);
 l.spans[1]={...l.spans[1],text:'器械调度',bold:true};
 l.spans[2]={...l.spans[2],text:'使用合成器械完成实验。'};
 l.spans[3]={...l.spans[3],text:'彩谱表达',bold:true};
 l.spans[4]={...l.spans[4],text:'完成合成颜色方案。'};
 const result=detectResumeSkillSections(l,planFromLayout(l),prepareResumeStructure(l).units);
 expect(result.skillGroups.map(g=>g.label)).toEqual(['器械调度','彩谱表达']);
 expect(result.skillGroups.every(g=>g.required)).toBe(true);
});
it('does not create categories from tool names, sentence colons or a project in another column',()=>{
 const l=structuredClone(corpus.cases[0].layout) as ResumeLayoutV1;
 l.spans=[l.spans[0],{...l.spans[1],text:'熟悉：Aster、Beryl；能够完成：数据处理。'},
 {...l.spans[2],spanId:'project-heading',text:'项目经历',bbox:[330,25,550,43]},
 {...l.spans[3],spanId:'project-body',text:'项目介绍：合成工具开发。',bbox:[330,70,550,84]}];
 l.spans[0].bbox=[30,25,160,43];l.spans[1].bbox=[30,70,290,84];
 const result=detectResumeSkillSections(l,planFromLayout(l),prepareResumeStructure(l).units);
 expect(result.skillGroups).toEqual([]);
});
it('keeps an unlabelled peer ability free instead of binding it to the preceding category',()=>{
 const l=structuredClone(corpus.cases[0].layout) as ResumeLayoutV1;
 l.spans=l.spans.slice(0,3);l.spans[1].text='• 软件工具：使用 Aster。';l.spans[2].text='• 英语阅读与交流能力。';
 const result=detectResumeSkillSections(l,planFromLayout(l),prepareResumeStructure(l).units);
 expect(result.skillGroups).toHaveLength(1);
 expect(result.skillGroups[0].contentRefs.map(r=>text(l,[r])).join('')).not.toContain('英语');
});
it('retains indented tool bullets under a heading-only category',()=>{
 const l=structuredClone(corpus.cases[0].layout) as ResumeLayoutV1;
 l.spans=l.spans.slice(0,4);l.spans[1].text='软件工具';l.spans[1].bold=true;
 l.spans[2].text='• 使用 Aster。';l.spans[2].bbox[0]=55;l.spans[3].text='• 使用 Beryl。';l.spans[3].bbox[0]=55;
 const result=detectResumeSkillSections(l,planFromLayout(l),prepareResumeStructure(l).units);
 expect(result.skillGroups).toHaveLength(1);
 const contents=result.skillGroups[0].contentRefs.map(r=>text(l,[r])).join('');
 expect(contents).toContain('Aster');expect(contents).toContain('Beryl');
});
function visualLayout(lines:{id:string;text:string;x:number;y:number;right:number;size?:number;bold?:boolean}[]):ResumeLayoutV1 {
 const l=structuredClone(corpus.cases[0].layout) as ResumeLayoutV1,base=l.spans[0];
 l.spans=[{...base,spanId:'heading',text:'专业技能',bbox:[30,20,570,40],fontSize:20,bold:true},...lines.map(r=>({...base,spanId:r.id,text:r.text,bbox:[r.x,r.y,r.right,r.y+(r.size??12)],fontSize:r.size??12,bold:r.bold??false}))];
 return l;
}
function detected(l:ResumeLayoutV1){return detectResumeSkillSections(l,planFromLayout(l),prepareResumeStructure(l).units).skillGroups;}
it('reconstructs one visual line before classifying micro-baseline mixed-font pieces',()=>{
 const l=visualLayout([{id:'tail',text:'和乙进行验证。',x:270,y:70.05,right:420,size:11},
  {id:'label',text:'器械调度：',x:55,y:70.4,right:125,size:12},
  {id:'body',text:'使用合成工具甲',x:130,y:69.8,right:260,size:11},
  {id:'bullet',text:'•',x:30,y:73,right:34,size:5}]);
 const groups=detected(l);expect(groups).toHaveLength(1);
 expect(text(l,groups[0].contentRefs)).toBe('使用合成工具甲和乙进行验证。');
});
it('keeps simultaneous visual columns separate while joining each line fragments',()=>{
 const l=visualLayout([{id:'leftlabel',text:'语言沟通：',x:30,y:70.4,right:115,size:12},
  {id:'leftbody',text:'能够进行书面交流。',x:120,y:70,right:270,size:11},
  {id:'rightlabel',text:'计算机类：',x:330,y:70,right:415,size:12},
  {id:'rightbody',text:'完成合成网络验证。',x:420,y:70.3,right:570,size:11}]);
 const groups=detected(l);expect(groups.map(g=>g.label)).toEqual(['语言沟通','计算机类']);
 expect(text(l,groups[0].contentRefs)).toBe('能够进行书面交流。');expect(text(l,groups[1].contentRefs)).toBe('完成合成网络验证。');
});
it.each(['•','⚫','\uF06C'])('uses external peer bullet %s to release a later unlabelled ability after fragmented inline categories',bullet=>{
 const l=visualLayout([{id:'firstlabel',text:'器械调度：',x:55,y:70.4,right:125,size:12},
  {id:'firstbody',text:'使用合成工具甲和乙。',x:130,y:69.8,right:350,size:11},
  {id:'bullet1',text:bullet,x:30,y:73,right:34,size:5},
  {id:'peerbody',text:'英语阅读与交流能力。',x:55,y:104,right:350,size:11},
  {id:'bullet2',text:bullet,x:30,y:107,right:34,size:5}]);
 const groups=detected(l);expect(groups).toHaveLength(1);
 expect(text(l,groups[0].contentRefs)).toBe('使用合成工具甲和乙。');
});
it('recognizes non-bold larger category titles relative to neighbouring body text',()=>{
 const l=visualLayout([{id:'large1',text:'器械调度',x:30,y:70,right:180,size:18},
  {id:'body1',text:'使用合成器械完成验证。',x:30,y:100,right:300,size:12},
  {id:'large2',text:'彩谱表达',x:30,y:150,right:180,size:18},
  {id:'body2',text:'完成合成颜色方案。',x:30,y:180,right:300,size:12}]);
 expect(detected(l).map(g=>g.label)).toEqual(['器械调度','彩谱表达']);
});
it('continues each heading-only column without assigning the left body to the right category',()=>{
 const l=visualLayout([{id:'leftlabel',text:'器械调度：',x:30,y:70,right:150,size:12},
  {id:'rightlabel',text:'彩谱表达：',x:330,y:70,right:450,size:12},
  {id:'leftbody',text:'使用合成器械完成验证。',x:30,y:100,right:270,size:12},
  {id:'rightbody',text:'完成合成颜色方案。',x:330,y:100,right:570,size:12}]);
 const groups=detected(l);expect(groups.map(g=>g.label)).toEqual(['器械调度','彩谱表达']);
 expect(text(l,groups[0].contentRefs)).toBe('使用合成器械完成验证。');expect(text(l,groups[1].contentRefs)).toBe('完成合成颜色方案。');
});
