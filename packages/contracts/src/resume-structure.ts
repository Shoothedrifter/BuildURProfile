/** Source-bound semantic proposals. Model responses contain IDs, never rewritten facts. */
import inputSchema from '../schema/resume-structure-input.v1.json' with {type:'json'};
import inputSchemaV2 from '../schema/resume-structure-input.v2.json' with {type:'json'};
import proposalSchema from '../schema/resume-structure-proposal.v1.json' with {type:'json'};
import proposalSchemaV2 from '../schema/resume-structure-proposal.v2.json' with {type:'json'};
import {validateSchema} from './resume-source.ts';
import type {LayoutRef} from './resume-layout.ts';
import type {ResumeModuleKind} from './resume-draft.ts';
import {decorationOnly} from './resume-unicode.ts';
export {validateResumeParsePlanV3} from './resume-layout.ts';
export type {ResumeParsePlanV3,StructureFailureCode} from './resume-layout.ts';
export type IdentityKey = 'name'|'email'|'phone';
export type ResumeStructureUnit = {unitId:string;sourceRefs:LayoutRef[];page:number;text:string;bbox:number[];
  fontSize:number;bold:boolean;identityKeys:IdentityKey[];private:boolean};
export type ResumeStructureInputV1 = {version:'resume-structure-input-v1';fileId:string;sourceRevision:string;units:ResumeStructureUnit[];
 headings:{text:string;page:number;bbox:number[]}[]};
export type ResumeSkillGroup = {groupId:string;label:string;sourceRefs:LayoutRef[];contentRefs:LayoutRef[];unitIds:string[];required:boolean};
export type ResumeStructureInputV2 = Omit<ResumeStructureInputV1,'version'> & {version:'resume-structure-input-v2';skillGroups:ResumeSkillGroup[]};
export type ResumeStructureInput = ResumeStructureInputV1|ResumeStructureInputV2;
export type ResumeStructureProposalV1 = {version:'resume-structure-proposal-v1';
  entries:{kind:ResumeModuleKind;unitIds:string[]}[];identity:{key:IdentityKey;unitIds:string[]}[]};
export type ResumeStructureProposalV2 = {version:'resume-structure-proposal-v2';
 entries:{kind:Exclude<ResumeModuleKind,'basicInfo'>;unitIds:string[];fragments:{unitId:string;quote:string}[]}[];
 identity:{key:IdentityKey;unitIds:string[]}[]};
export type ResumeStructureProposal = ResumeStructureProposalV1|ResumeStructureProposalV2;
export const RESUME_STRUCTURE_INPUT_SCHEMA = inputSchema;
export const RESUME_STRUCTURE_INPUT_V2_SCHEMA = inputSchemaV2;
export const RESUME_STRUCTURE_PROPOSAL_SCHEMA = proposalSchema;
export const RESUME_STRUCTURE_PROPOSAL_V2_SCHEMA = proposalSchemaV2;
function requireValid(value:unknown):asserts value {if(!value)throw new Error('INVALID_PROPOSAL');}
function plainJson(value:unknown):void {
  if(typeof value === 'string')requireValid(!/[\uD800-\uDFFF]/u.test(value));
  else if(Array.isArray(value))value.forEach(plainJson);
  else if(value && typeof value === 'object') {
    requireValid(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
    for(const [key,child]of Object.entries(value)){requireValid(!Object.hasOwn(Object.prototype,key));plainJson(child);}
  }
}
const intersects=(a:LayoutRef,b:LayoutRef)=>a.spanId===b.spanId&&a.start<b.end&&a.end>b.start;
function gaps(ref:LayoutRef,refs:LayoutRef[]):LayoutRef[] {
 const remaining:LayoutRef[]=[];let next=ref.start;
 for(const r of refs.filter(r=>intersects(ref,r)).sort((a,b)=>a.start-b.start)) {
  if(r.start>next)remaining.push({...ref,start:next,end:Math.min(r.start,ref.end)});
  next=Math.max(next,r.end);if(next>=ref.end)break;
 }
 if(next<ref.end)remaining.push({...ref,start:next});return remaining;
}
export function validateResumeStructureInput(raw:ResumeStructureInputV1):ResumeStructureInputV1;
export function validateResumeStructureInput(raw:ResumeStructureInputV2):ResumeStructureInputV2;
export function validateResumeStructureInput(raw:unknown):ResumeStructureInput;
export function validateResumeStructureInput(raw:unknown):ResumeStructureInput {
  const v2=(raw as {version?:string})?.version==='resume-structure-input-v2';
  try {plainJson(raw);validateSchema(raw,v2?inputSchemaV2:inputSchema);}catch {throw new Error('INVALID_PROPOSAL');}
  const input=raw as ResumeStructureInput;
  requireValid(new Set(input.units.map(u=>u.unitId)).size===input.units.length);
  for(const u of input.units) {
    requireValid(u.bbox[0]<=u.bbox[2]&&u.bbox[1]<=u.bbox[3]);
    requireValid(u.sourceRefs.every(r=>r.start<r.end));
    requireValid(new Set(u.identityKeys).size===u.identityKeys.length&&(!u.identityKeys.length||u.private));
  }
  if(input.version==='resume-structure-input-v2') {
   requireValid(new Set(input.skillGroups.map(g=>g.groupId)).size===input.skillGroups.length);
   requireValid(input.skillGroups.reduce((n,g)=>n+g.sourceRefs.length+g.contentRefs.length,0)<=5000);
   requireValid(input.skillGroups.reduce((n,g)=>n+g.unitIds.length,0)<=10000);
   const units=new Map(input.units.map(u=>[u.unitId,u])),publicRefs=input.units.filter(u=>!u.private).flatMap(u=>u.sourceRefs);
   const privateRefs=input.units.filter(u=>u.private).flatMap(u=>u.sourceRefs),bodies:LayoutRef[]=[];
   for(const group of input.skillGroups) {
    requireValid(new Set(group.unitIds).size===group.unitIds.length);
    const candidates=group.unitIds.map(id=>units.get(id));requireValid(candidates.every(u=>u&&!u.private&&!u.identityKeys.length));
    for(const ref of [...group.sourceRefs,...group.contentRefs])requireValid(ref.start<ref.end&&!gaps(ref,publicRefs).length&&!privateRefs.some(r=>intersects(ref,r)));
    const candidateRefs=candidates.flatMap(u=>u!.sourceRefs);
    for(const ref of group.contentRefs) {
     requireValid(!gaps(ref,candidateRefs).length&&!bodies.some(r=>intersects(ref,r)));
     bodies.push(ref);
    }
   }
  }
  return structuredClone(input);
}
export function validateResumeStructureProposal(raw:unknown,rawInput:ResumeStructureInput):ResumeStructureProposal {
  const input=validateResumeStructureInput(rawInput);
  const v2=(raw as {version?:string})?.version==='resume-structure-proposal-v2';
  try {plainJson(raw);validateSchema(raw,v2?proposalSchemaV2:proposalSchema);}catch {throw new Error('INVALID_PROPOSAL');}
  const proposal=raw as ResumeStructureProposal,units=new Map(input.units.map(u=>[u.unitId,u]));
  const claimed=new Map<string,{start:number;end:number}[]>();
  let count=0;
  function claim(id:string,start:number,end:number) {
   requireValid(++count<=5000);
   const prior=claimed.get(id)??[];
   requireValid(!prior.some(r=>start<r.end&&end>r.start));
   prior.push({start,end});claimed.set(id,prior);
  }
  for(const entry of proposal.entries) {
   if(v2)requireValid(entry.kind!=='basicInfo');
   const fragments='fragments'in entry?entry.fragments:[];
   requireValid(entry.unitIds.length+fragments.length>0);
   for(const fragment of fragments) {
    const u=units.get(fragment.unitId);
    requireValid(u&&!u.private&&!u.identityKeys.length&&entry.kind!=='basicInfo'&&!/^\[(?:EMAIL|PHONE|PRIVATE)\]$/u.test(u.text));
    const start=u.text.indexOf(fragment.quote);
    requireValid(start>=0&&start===u.text.lastIndexOf(fragment.quote));
    claim(u.unitId,start,start+fragment.quote.length);
   }
   for(const id of entry.unitIds) {
    const u=units.get(id);requireValid(u);claim(id,0,u.text.length);
    requireValid(entry.kind==='basicInfo'?u.private:!u.private);
   }
  }
  for(const field of proposal.identity) {
    requireValid(new Set(field.unitIds).size===field.unitIds.length);
    for(const id of field.unitIds)requireValid(units.get(id)?.identityKeys.includes(field.key));
  }
  if(input.version==='resume-structure-input-v2')validateResumeSkillGrouping(proposal,input);
  return structuredClone(proposal);
}

/** Category cues restrict source ownership, never semantic module selection. */
export function validateResumeSkillGrouping(proposal:ResumeStructureProposal,input:ResumeStructureInput):void {
 if(input.version!=='resume-structure-input-v2'||!input.skillGroups.some(g=>g.required))return;
 const fail=()=>{throw new Error('SKILL_GROUPING');};
 const units=new Map(input.units.map(u=>[u.unitId,u]));
 const project=(unit:ResumeStructureUnit,start:number,end:number):LayoutRef[]=>{
  if(Array.from(unit.text).length!==unit.sourceRefs.reduce((n,r)=>n+r.end-r.start,0))return fail();
  const refs:LayoutRef[]=[];let offset=0;
  for(const r of unit.sourceRefs) {const length=r.end-r.start,a=Math.max(start,offset),b=Math.min(end,offset+length);
   if(a<b)refs.push({...r,start:r.start+a-offset,end:r.start+b-offset});offset+=length;}
  return refs;
 };
 const entries=proposal.entries.filter(e=>e.kind!=='basicInfo').map(entry=>({kind:entry.kind,refs:[...entry.unitIds.flatMap(id=>units.get(id)!.sourceRefs),
  ...('fragments'in entry?(entry.fragments as {unitId:string;quote:string}[]).flatMap(f=>{const u=units.get(f.unitId)!;const start=u.text.indexOf(f.quote);
   return project(u,Array.from(u.text.slice(0,start)).length,Array.from(u.text.slice(0,start+f.quote.length)).length);}):[])]}));
 const sourceParts=input.units.flatMap(u=>{
  const chars=Array.from(u.text);if(chars.length!==u.sourceRefs.reduce((n,r)=>n+r.end-r.start,0))return [];
  let offset=0;return u.sourceRefs.map(r=>{const text=chars.slice(offset,offset+r.end-r.start).join('');offset+=r.end-r.start;return {ref:r,text};});
 });
 const ignorable=(ref:LayoutRef)=>{const parts=sourceParts.filter(p=>intersects(ref,p.ref));
  return !gaps(ref,parts.map(p=>p.ref)).length&&parts.every(p=>decorationOnly(Array.from(p.text).slice(Math.max(ref.start,p.ref.start)-p.ref.start,Math.min(ref.end,p.ref.end)-p.ref.start).join('')));};
 const covered=(ref:LayoutRef,refs:LayoutRef[])=>gaps(ref,refs).every(ignorable);
 const skillOwners=new Map<number,string>();
 for(const group of input.skillGroups.filter(g=>g.required)) {
  const owners=entries.flatMap((e,index)=>group.contentRefs.some(r=>e.refs.some(s=>intersects(r,s)))?[index]:[]);
  if(group.contentRefs.some(r=>!covered(r,owners.flatMap(index=>entries[index].refs))))fail();
  const skills=owners.filter(index=>entries[index].kind==='skills');
  if(skills.length>1)fail();
  if(skills.length) {const owner=skills[0];if(skillOwners.has(owner)&&skillOwners.get(owner)!==group.groupId)fail();skillOwners.set(owner,group.groupId);}
  const labels=skills.length?skills:owners;
  if(group.sourceRefs.some(r=>!covered(r,labels.flatMap(index=>entries[index].refs))))fail();
 }
}
