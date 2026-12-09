import {expect,it} from 'vitest';
import fixture from '../../../../packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json';
import type {LayoutRef,ResumeLayoutV1} from '../../../../packages/contracts/src/resume-layout.ts';
import type {ResumeModuleKind} from '../../../../packages/contracts/src/resume-draft.ts';
import type {ResumeStructureUnit} from '../../../../packages/contracts/src/resume-structure.ts';
import type {SkillSourceSection} from './resumeSkillGroups.ts';
import {repairResumeSkillEntries} from './resumeSkillFallback';
type Selected={kind:ResumeModuleKind;units:ResumeStructureUnit[]};
function refsFor(units:ResumeStructureUnit[]){return units.flatMap(u=>u.sourceRefs);}
function keys(refs:LayoutRef[]){return refs.flatMap(r=>Array.from({length:r.end-r.start},(_,i)=>r.spanId+':'+(r.start+i))).sort();}
function slice(u:ResumeStructureUnit,start:number,end:number){return {...u,sourceRefs:[{spanId:u.sourceRefs[0].spanId,start,end}]};}
function setup(id='explicit-six-categories'){
 const c=structuredClone(fixture.cases.find(c=>c.id===id)!);const layout=c.layout as ResumeLayoutV1;
 const units:ResumeStructureUnit[]=layout.spans.slice(1).map((s,i)=>({unitId:'u'+i,sourceRefs:[{spanId:s.spanId,start:0,end:Array.from(s.text).length}],page:s.page,text:s.text,bbox:s.bbox,fontSize:s.fontSize,bold:s.bold,identityKeys:[],private:false}));
 const sections:SkillSourceSection[]=c.expected.skillGroups.map(g=>{const ranges=[...g.sourceRefs,...g.contentRefs];return{...g,kind:'skills',unitIds:units.filter(u=>ranges.some(r=>u.sourceRefs.some(s=>r.spanId===s.spanId))).map(u=>u.unitId),ownedRefs:[...new Set(ranges.map(r=>r.spanId))].map(spanId=>({spanId,start:Math.min(...ranges.filter(r=>r.spanId===spanId).map(r=>r.start)),end:Math.max(...ranges.filter(r=>r.spanId===spanId).map(r=>r.end))}))};});
 return{layout,units,sections};
}
function run(s:ReturnType<typeof setup>,entries:Selected[],remaining:ResumeStructureUnit[]=[],preserveNonSkills=true){return repairResumeSkillEntries({...s,entries,remaining,preserveNonSkills});}
function checkCoverage(s:ReturnType<typeof setup>,result:ReturnType<typeof run>,expected=refsFor(s.units.filter(u=>!u.private))){
 const all=[...result.entries.flatMap(e=>e.sourceRefs),...result.nonContentRefs];expect(keys(all)).toEqual(keys(expected));expect(new Set(keys(all)).size).toBe(keys(all).length);
}
it('repairs six explicit categories merged by the model into six reviewed skill entries',()=>{
 const s=setup(),result=run(s,[{kind:'skills',units:s.units}]);expect(result.entries.map(e=>e.kind)).toEqual(Array(6).fill('skills'));
 expect(result.entries.every(e=>e.needsReview)).toBe(true);checkCoverage(s,result);
});
it('repairs a single category split by tool without creating a tool per item',()=>{
 const s=setup('same-category-many-tools'),u=s.units[0],cut=Array.from(u.text.slice(0,u.text.indexOf('、'))).length;
 const result=run(s,[{kind:'skills',units:[slice(u,0,cut)]},{kind:'skills',units:[slice(u,cut,u.sourceRefs[0].end)]}]);expect(result.entries).toHaveLength(1);checkCoverage(s,result);
});
it('splits several categories inside one span using exact codepoint source ranges',()=>{
 const s=setup('single-span-multiple-categories'),result=run(s,[{kind:'skills',units:s.units}]);expect(result.entries).toHaveLength(3);checkCoverage(s,result);
});
it('retains a valid non-skill project kind and exact evidence while repairing skills',()=>{
 const s=setup(),base=s.layout.spans[1],span={...base,spanId:'project',text:'完成合成项目并交付验证。',bbox:[30,500,550,514]};s.layout.spans.push(span);
 const project={...s.units[0],unitId:'project',text:span.text,sourceRefs:[{spanId:'project',start:0,end:Array.from(span.text).length}]};s.units.push(project);
 const result=run(s,[{kind:'projects',units:[project]},{kind:'skills',units:s.units.slice(0,-1)}]);expect(result.entries.find(e=>e.kind==='projects')).toEqual({kind:'projects',sourceRefs:project.sourceRefs,needsReview:false});checkCoverage(s,result);
});
it('keeps a whole category that the model classified as awards in awards',()=>{
 const s=setup('explicit-three-categories'),result=run(s,[{kind:'awards',units:[s.units[0]]},{kind:'skills',units:s.units.slice(1)}]);
 expect(result.entries.find(e=>e.kind==='awards')?.sourceRefs).toEqual(s.units[0].sourceRefs);expect(result.entries.filter(e=>e.kind==='skills')).toHaveLength(2);checkCoverage(s,result);
});
it('recovers a missing category from unclaimed public source units',()=>{
 const s=setup(),result=run(s,[{kind:'skills',units:s.units.slice(0,5)}],s.units.slice(5));expect(result.entries.filter(e=>e.kind==='skills')).toHaveLength(6);checkCoverage(s,result);
});
it('does not enforce grouping or splitting for weak category evidence',()=>{
 const s=setup('weak-category-cues-do-not-lock-ownership'),u=s.units[0],cut=8;
 const result=run(s,[{kind:'skills',units:[slice(u,0,cut)]},{kind:'skills',units:[slice(u,cut,u.sourceRefs[0].end)]}]);expect(result.entries).toHaveLength(2);checkCoverage(s,result);
});
it('does not reintroduce any private identity source into ordinary repair output',()=>{
 const s=setup(),base=s.layout.spans[1],span={...base,spanId:'private-author',text:'王示例',bbox:[30,5,100,20]};s.layout.spans.push(span);
 const u={...s.units[0],unitId:'author',text:span.text,private:true,identityKeys:['name' as const],sourceRefs:[{spanId:span.spanId,start:0,end:3}]};s.units.push(u);
 const result=run(s,[{kind:'skills',units:s.units}], [u]);expect(result.entries.flatMap(e=>e.sourceRefs).some(r=>r.spanId===span.spanId)).toBe(false);checkCoverage(s,result);
});
it('rules fallback uses explicit honour sections as awards and leaves other records separate',()=>{
 const s=setup('explicit-three-categories');s.sections[0].kind='awards';
 const result=run(s,[{kind:'skills',units:s.units}],[],false);expect(result.entries.map(e=>e.kind).sort()).toEqual(['awards','skills','skills']);checkCoverage(s,result);
});
it('preserves partial project body inside a category and repairs only its remaining skill source',()=>{
 const s=setup('same-category-many-tools'),u=s.units[0],body=s.sections[0].contentRefs[0],cut=body.start+8;
 const project=slice(u,cut,body.end),result=run(s,[{kind:'projects',units:[project]},{kind:'skills',units:[slice(u,0,cut)]}]);
 expect(result.entries.find(e=>e.kind==='projects')).toEqual({kind:'projects',sourceRefs:project.sourceRefs,needsReview:false});expect(result.entries.filter(e=>e.kind==='skills')).toHaveLength(1);checkCoverage(s,result);
});
it('moves only a detached category label out of a non-skill item to its skills owner',()=>{
 const s=setup('same-category-many-tools'),u=s.units[0],g=s.sections[0],label=g.sourceRefs[0],body=g.contentRefs[0];
 const result=run(s,[{kind:'other',units:[slice(u,label.start,label.end)]},{kind:'skills',units:[slice(u,body.start,body.end)]}],[slice(u,label.end,body.start)]);
 expect(result.entries).toHaveLength(1);expect(result.entries[0].kind).toBe('skills');checkCoverage(s,result);
});
it('keeps ungrouped original skill items separate and sends unclaimed outside text to reviewed other',()=>{
 const s=setup('unlabelled-short-list'),u=s.units[0],cut=8,result=run(s,[{kind:'skills',units:[slice(u,0,cut)]}],[slice(u,cut,u.sourceRefs[0].end)]);
 expect(result.entries.map(e=>e.kind)).toEqual(['skills','other']);expect(result.entries[1].needsReview).toBe(true);checkCoverage(s,result);
});
it('does not mutate supplied sections, selected entries, units, or remaining ranges',()=>{
 const s=setup(),selected=[{kind:'skills' as const,units:s.units}],before=structuredClone({s,selected});run(s,selected);expect({s,selected}).toEqual(before);
});
it('joins a repeated continuation category across lines and pages without joining different categories',()=>{
 const s=setup('wrapped-repeated-category-across-pages'),result=run(s,[{kind:'skills',units:s.units}]);
 expect(result.entries.filter(e=>e.kind==='skills')).toHaveLength(2);expect(result.entries[0].sourceRefs.some(r=>r.spanId==='s3')).toBe(true);checkCoverage(s,result);
});
it('uses explicit unknown category evidence without relying on a fixed category vocabulary',()=>{
 const s=setup('unknown-four-categories'),result=run(s,[{kind:'skills',units:s.units}]);expect(result.entries.filter(e=>e.kind==='skills')).toHaveLength(4);checkCoverage(s,result);
});
it('restores a detached label to a fully migrated award body without recreating a skills item',()=>{
 const s=setup('same-category-many-tools'),u=s.units[0],g=s.sections[0],label=g.sourceRefs[0],body=g.contentRefs[0];
 const result=run(s,[{kind:'skills',units:[slice(u,label.start,label.end)]},{kind:'awards',units:[slice(u,body.start,body.end)]}],[slice(u,label.end,body.start)]);
 expect(result.entries.map(e=>e.kind)).toEqual(['awards']);expect(keys(result.entries[0].sourceRefs)).toContain(u.sourceRefs[0].spanId+':0');checkCoverage(s,result);
});
it('leaves separate rule project records separate when restoring skill category boundaries',()=>{
 const s=setup('explicit-three-categories');const projects=Array.from({length:2},(_,i)=>{const span={...s.layout.spans[1],spanId:'project'+i,text:'合成项目'+i+'完成原型验证。'};s.layout.spans.push(span);const u={...s.units[0],unitId:span.spanId,text:span.text,sourceRefs:[{spanId:span.spanId,start:0,end:Array.from(span.text).length}]};s.units.push(u);return u;});
 const result=run(s,[...projects.map(u=>({kind:'projects' as const,units:[u]})),{kind:'skills',units:s.units.slice(0,-2)}],[],false);
 expect(result.entries.filter(e=>e.kind==='projects').map(e=>e.sourceRefs)).toEqual(projects.map(p=>p.sourceRefs));checkCoverage(s,result);
});
it('keeps codepoint source ranges intact around astral characters',()=>{
 const s=setup('same-category-many-tools'),t='软件工具：熟悉 𠮷星与 Vector。',end=Array.from(t).length;s.layout.spans[1].text=t;s.units[0].text=t;s.units[0].sourceRefs[0].end=end;s.sections[0].contentRefs[0].end=end;s.sections[0].ownedRefs[0].end=end;
 const cut=10,result=run(s,[{kind:'skills',units:[slice(s.units[0],0,cut)]},{kind:'skills',units:[slice(s.units[0],cut,end)]}]);expect(result.entries).toHaveLength(1);checkCoverage(s,result);
});
