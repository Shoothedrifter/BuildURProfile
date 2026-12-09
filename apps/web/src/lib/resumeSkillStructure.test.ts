import {expect,it} from 'vitest';
import corpus from '../../../../packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json';
import {materializeResumeSource,validateResumeParsePlanV3,type ResumeLayoutV1,type LayoutRef} from '../../../../packages/contracts/src/resume-layout';
import type {ResumeStructureInput,ResumeStructureProposalV2} from '../../../../packages/contracts/src/resume-structure';
import {prepareResumeStructure,compileResumeStructure,prepareResumeSkillStructure,compileResumeSkillStructure} from './resumeStructure';
const text=(l:ResumeLayoutV1,refs:LayoutRef[])=>refs.map(r=>Array.from(l.spans.find(s=>s.spanId===r.spanId)!.text).slice(r.start,r.end).join('')).join('');
function proposal(l:ResumeLayoutV1,input:ResumeStructureInput,items:{kind:string;sourceRefs:LayoutRef[]}[]):ResumeStructureProposalV2{
 return {version:'resume-structure-proposal-v2',identity:[],entries:items.map(item=>{
  const unitIds:string[]=[],fragments:{unitId:string;quote:string}[]=[];
  for(const u of input.units.filter(u=>!u.private)){
   const hits=u.sourceRefs.flatMap(r=>item.sourceRefs.filter(o=>r.spanId===o.spanId&&r.start<o.end&&r.end>o.start)
    .map(o=>({...r,start:Math.max(r.start,o.start),end:Math.min(r.end,o.end)})));
   if(!hits.length)continue;
   if(hits.reduce((n,r)=>n+r.end-r.start,0)===u.sourceRefs.reduce((n,r)=>n+r.end-r.start,0))unitIds.push(u.unitId);
   else for(const r of hits)fragments.push({unitId:u.unitId,quote:text(l,[r])});
  }
  return {kind:item.kind as ResumeStructureProposalV2['entries'][number]['kind'],unitIds,fragments};
 })};
}
for(const c of corpus.cases)it('new input and canonical compile preserve independent oracle: '+c.id,()=>{
 const l=c.layout as ResumeLayoutV1,input=prepareResumeSkillStructure(l);
 expect(input.version).toBe('resume-structure-input-v2');
 expect(input.skillGroups.map(g=>[g.label,g.required])).toEqual(c.expected.skillGroups.map(g=>[g.label,g.required]));
 const p=compileResumeSkillStructure(l,proposal(l,input,c.expected.items));
 expect(p.planning.method).toBe('model');expect(validateResumeParsePlanV3(p,l)).toEqual(p);
 for(const expected of c.expected.items){const target=text(l,expected.sourceRefs).replace(/\s/gu,'');
  expect(p.anchors.some(a=>a.kind===expected.kind&&text(l,a.sourceRefs).replace(/\s/gu,'').includes(target))).toBe(true);}
 expect(p.anchors).toHaveLength(c.expected.items.length);
});
for(const reason of ['MODEL_TIMEOUT','MODEL_UNAVAILABLE','INPUT_LIMIT','INVALID_PROPOSAL'] as const)
it('retains skill boundaries on '+reason,()=>{
 const c=corpus.cases[0],l=c.layout as ResumeLayoutV1,p=compileResumeSkillStructure(l,null,{fallbackReason:reason});
 expect(p.planning).toEqual({method:'rules-fallback',reasonCode:reason});
 expect(p.anchors.filter(a=>a.kind==='skills')).toHaveLength(6);
 expect(p.anchors.every(a=>a.needsReview)).toBe(true);
 expect(materializeResumeSource(l,p).blocks.map(b=>b.text).join('')).toBe(l.spans.slice(1).map(s=>s.text).join(''));
});
it('new policy repairs a source-valid giant skill without changing legacy interpretation',()=>{
 const c=corpus.cases[0],l=c.layout as ResumeLayoutV1,old=prepareResumeStructure(l),fresh=prepareResumeSkillStructure(l);
 const merged:ResumeStructureProposalV2={version:'resume-structure-proposal-v2',entries:[{kind:'skills',unitIds:old.units.filter(u=>!u.private).map(u=>u.unitId),fragments:[]}],identity:[]};
 expect(compileResumeStructure(l,merged).anchors).toHaveLength(1);
 expect(fresh.skillGroups).toHaveLength(6);
 const plan=compileResumeSkillStructure(l,merged);
 expect(plan.planning.method).toBe('rules-fallback');expect(plan.anchors.filter(a=>a.kind==='skills')).toHaveLength(6);
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});
it('keeps an independent honour in awards on grouping-aware source fallback',()=>{
 const c=corpus.cases.find(c=>c.id==='independent-honour-moves-out-of-skills')!,l=c.layout as ResumeLayoutV1;
 const p=compileResumeSkillStructure(l,null);
 expect(p.anchors.filter(a=>a.kind==='skills')).toHaveLength(2);
 expect(p.anchors.filter(a=>a.kind==='awards')).toHaveLength(1);
 expect(p.anchors.filter(a=>a.kind==='skills').map(a=>text(l,a.sourceRefs)).join('')).not.toContain('创新奖');
});
it('retains fragment-gap decoration when locally repairing a source-valid merged skill proposal',()=>{
 const c=corpus.cases.find(c=>c.id==='single-span-multiple-categories')!,l=c.layout as ResumeLayoutV1,input=prepareResumeSkillStructure(l);
 const merged=proposal(l,input,[{kind:'skills',sourceRefs:c.expected.items.flatMap(item=>item.sourceRefs)}]);
 const plan=compileResumeSkillStructure(l,merged);
 expect(plan.planning).toEqual({method:'rules-fallback',reasonCode:'INVALID_PROPOSAL'});
 expect(plan.anchors.filter(a=>a.kind==='skills')).toHaveLength(3);
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
 expect(plan.nonContentRefs.filter(r=>r.reason==='decoration').map(r=>text(l,[r])).join('')).toContain('；');
});
it('reports typed source capacity instead of silently splitting one oversized required category',()=>{
 const l=structuredClone(corpus.cases[0].layout) as ResumeLayoutV1,base=l.spans[0];
 l.spans=[{...base,spanId:'heading',text:'专业技能',fontSize:16,bold:true,bbox:[30,20,200,36]},
  {...base,spanId:'large1',text:'软件工具：'+'A'.repeat(6200),fontSize:12,bold:false,bbox:[30,60,550,72]},
  {...base,spanId:'large2',text:'B'.repeat(6200),fontSize:12,bold:false,bbox:[30,95,550,107]}];
 const input=prepareResumeSkillStructure(l);
 expect(input.skillGroups).toHaveLength(1);
 expect(input.skillGroups[0].contentRefs.reduce((n,r)=>n+r.end-r.start,0)).toBe(12400);
 const merged:ResumeStructureProposalV2={version:'resume-structure-proposal-v2',identity:[],entries:[{kind:'skills',unitIds:input.units.map(u=>u.unitId),fragments:[]}]};
 for(const candidate of [null,merged])expect(()=>compileResumeSkillStructure(l,candidate)).toThrowError(expect.objectContaining({name:'SourceCapacityError',message:'SOURCE_LIMIT'}));
 expect(l.spans[1].text.length+l.spans[2].text.length).toBe(12405);
});
