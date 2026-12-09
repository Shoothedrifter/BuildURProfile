/** Repair category ownership without replacing valid model decisions elsewhere. */
import type {LayoutRef,ResumeLayoutV1} from '../../../../packages/contracts/src/resume-layout.ts';
import type {ResumeModuleKind} from '../../../../packages/contracts/src/resume-draft.ts';
import type {ResumeStructureUnit} from '../../../../packages/contracts/src/resume-structure.ts';
import {decorationOnly} from '../../../../packages/contracts/src/resume-unicode.ts';
import type {SkillSourceSection} from './resumeSkillGroups.ts';
export type SkillRepairEntry={kind:ResumeModuleKind;sourceRefs:LayoutRef[];needsReview:boolean};
type Input={layout:ResumeLayoutV1;units:ResumeStructureUnit[];sections:SkillSourceSection[];
 entries:{kind:ResumeModuleKind;units:ResumeStructureUnit[]}[];remaining:ResumeStructureUnit[];preserveNonSkills:boolean};
const overlaps=(a:LayoutRef,b:LayoutRef)=>a.spanId===b.spanId&&a.start<b.end&&a.end>b.start;
function subtract(refs:LayoutRef[],cuts:LayoutRef[]):LayoutRef[] {
 return refs.flatMap(ref=>{const result:LayoutRef[]=[];let at=ref.start;
  for(const cut of cuts.filter(c=>overlaps(ref,c)).sort((a,b)=>a.start-b.start)) {
   if(cut.start>at)result.push({...ref,start:at,end:Math.min(cut.start,ref.end)});
   at=Math.max(at,cut.end);if(at>=ref.end)break;
  }
  if(at<ref.end)result.push({...ref,start:at});return result;
 });
}
function intersection(refs:LayoutRef[],within:LayoutRef[]):LayoutRef[] {
 return refs.flatMap(ref=>within.filter(r=>overlaps(ref,r)).map(r=>({...ref,start:Math.max(ref.start,r.start),end:Math.min(ref.end,r.end)})));
}
export function repairResumeSkillEntries({layout,units,sections,entries,remaining,preserveNonSkills}:Input):{
 entries:SkillRepairEntry[];nonContentRefs:{spanId:string;start:number;end:number;reason:'decoration'}[]
} {
 const order=new Map<string,number>();for(const u of units)for(const r of u.sourceRefs)if(!order.has(r.spanId))order.set(r.spanId,order.size);
 const compare=(a:LayoutRef,b:LayoutRef)=>(order.get(a.spanId)??Infinity)-(order.get(b.spanId)??Infinity)||a.start-b.start;
 const merge=(refs:LayoutRef[])=>{const result:LayoutRef[]=[];for(const ref of refs.map(r=>({...r})).sort(compare)) {
  const last=result.at(-1);if(last&&last.spanId===ref.spanId&&ref.start<=last.end)last.end=Math.max(last.end,ref.end);else result.push(ref);
 }return result;};
 const privateRefs=units.filter(u=>u.private).flatMap(u=>u.sourceRefs);
 const publicRefs=merge(subtract(units.filter(u=>!u.private).flatMap(u=>u.sourceRefs),privateRefs));
 const publicOnly=(values:ResumeStructureUnit[])=>intersection(values.filter(u=>!u.private).flatMap(u=>u.sourceRefs),publicRefs);
 const selected=entries.map(e=>({kind:e.kind==='basicInfo'?'other' as const:e.kind,sourceRefs:publicOnly(e.units)}));
 const unclaimed=publicOnly(remaining),available=merge([...selected.flatMap(e=>e.sourceRefs),...unclaimed]);
 const spans=new Map(layout.spans.map(s=>[s.spanId,Array.from(s.text)]));
 const decoration=(refs:LayoutRef[])=>refs.every(r=>decorationOnly(spans.get(r.spanId)!.slice(r.start,r.end).join('')));
 const intersectsBody=(refs:LayoutRef[],body:LayoutRef[])=>{const part=intersection(refs,body);return part.length>0&&!decoration(part);};
 const nonSkills=selected.filter(e=>e.kind!=='skills').flatMap(e=>e.sourceRefs);
 const skills=selected.filter(e=>e.kind==='skills').flatMap(e=>e.sourceRefs);
 const removed:LayoutRef[]=[],created:SkillRepairEntry[]=[],labelsByOwner=new Map<number,LayoutRef[]>();
 for(const section of sections.filter(s=>s.required)) {
  const owned=subtract(merge(intersection(section.ownedRefs,available)),removed);if(!owned.length)continue;
  const repair=!preserveNonSkills||intersectsBody(skills,section.contentRefs)||intersectsBody(unclaimed,section.contentRefs);
  if(repair) {
   // Non-skill body is protected. Only the precise category label may move
   // back beside its repaired skill body; nearby project prose stays put.
   const protectedRefs=preserveNonSkills?subtract(nonSkills,section.sourceRefs):[];
   const take=merge(subtract(owned,protectedRefs));if(!take.length)continue;
   removed.push(...take);created.push({kind:section.kind,sourceRefs:take,needsReview:true});
  } else {
   // A category already migrated entirely to another module keeps that
   // decision. Restore a detached label to a body owner without changing it.
   const owners=selected.flatMap((e,index)=>e.kind!=='skills'&&intersectsBody(e.sourceRefs,section.contentRefs)?[index]:[]);
   if(!owners.length)continue;
   const labelRefs=intersection(section.sourceRefs,available);
   const missing=subtract(labelRefs,owners.flatMap(i=>selected[i].sourceRefs));
   if(missing.length){removed.push(...missing);labelsByOwner.set(owners[0],[...labelsByOwner.get(owners[0])??[],...missing]);}
  }
 }
 const result:SkillRepairEntry[]=[],nonContentRefs:{spanId:string;start:number;end:number;reason:'decoration'}[]=[];
 for(let index=0;index<selected.length;index++) {
  const original=selected[index],kept=subtract(original.sourceRefs,removed),labels=labelsByOwner.get(index)??[];
  const sourceRefs=labels.length?merge([...kept,...labels]):kept;if(!sourceRefs.length)continue;
  if(decoration(sourceRefs)){nonContentRefs.push(...sourceRefs.map(r=>({...r,reason:'decoration' as const})));continue;}
  const changed=JSON.stringify(sourceRefs)!==JSON.stringify(original.sourceRefs);
  result.push({kind:original.kind,sourceRefs,needsReview:!preserveNonSkills||original.kind==='skills'||original.kind==='other'||changed});
 }
 result.push(...created);
 const remainingBody:LayoutRef[]=[];
 for(const ref of subtract(unclaimed,removed)) {
  if(decoration([ref]))nonContentRefs.push({...ref,reason:'decoration'});else remainingBody.push(ref);
 }
 if(remainingBody.length)result.push({kind:'other',sourceRefs:remainingBody,needsReview:true});
 result.sort((a,b)=>compare([...a.sourceRefs].sort(compare)[0],[...b.sourceRefs].sort(compare)[0]));
 return {entries:result,nonContentRefs};
}
