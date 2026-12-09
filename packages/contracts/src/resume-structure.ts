/** Source-bound semantic proposals. Model responses contain IDs, never rewritten facts. */
import inputSchema from '../schema/resume-structure-input.v1.json' with {type:'json'};
import proposalSchema from '../schema/resume-structure-proposal.v1.json' with {type:'json'};
import proposalSchemaV2 from '../schema/resume-structure-proposal.v2.json' with {type:'json'};
import {validateSchema} from './resume-source.ts';
import type {LayoutRef} from './resume-layout.ts';
import type {ResumeModuleKind} from './resume-draft.ts';
export {validateResumeParsePlanV3} from './resume-layout.ts';
export type {ResumeParsePlanV3,StructureFailureCode} from './resume-layout.ts';
export type IdentityKey = 'name'|'email'|'phone';
export type ResumeStructureUnit = {unitId:string;sourceRefs:LayoutRef[];page:number;text:string;bbox:number[];
  fontSize:number;bold:boolean;identityKeys:IdentityKey[];private:boolean};
export type ResumeStructureInputV1 = {version:'resume-structure-input-v1';fileId:string;sourceRevision:string;units:ResumeStructureUnit[];
 headings:{text:string;page:number;bbox:number[]}[]};
export type ResumeStructureProposalV1 = {version:'resume-structure-proposal-v1';
  entries:{kind:ResumeModuleKind;unitIds:string[]}[];identity:{key:IdentityKey;unitIds:string[]}[]};
export type ResumeStructureProposalV2 = {version:'resume-structure-proposal-v2';
 entries:{kind:Exclude<ResumeModuleKind,'basicInfo'>;unitIds:string[];fragments:{unitId:string;quote:string}[]}[];
 identity:{key:IdentityKey;unitIds:string[]}[]};
export type ResumeStructureProposal = ResumeStructureProposalV1|ResumeStructureProposalV2;
export const RESUME_STRUCTURE_INPUT_SCHEMA = inputSchema;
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
export function validateResumeStructureInput(raw:unknown):ResumeStructureInputV1 {
  try {plainJson(raw);validateSchema(raw,inputSchema);}catch {throw new Error('INVALID_PROPOSAL');}
  const input=raw as ResumeStructureInputV1;
  requireValid(new Set(input.units.map(u=>u.unitId)).size===input.units.length);
  for(const u of input.units) {
    requireValid(u.bbox[0]<=u.bbox[2]&&u.bbox[1]<=u.bbox[3]);
    requireValid(u.sourceRefs.every(r=>r.start<r.end));
    requireValid(new Set(u.identityKeys).size===u.identityKeys.length&&(!u.identityKeys.length||u.private));
  }
  return structuredClone(input);
}
export function validateResumeStructureProposal(raw:unknown,rawInput:ResumeStructureInputV1):ResumeStructureProposal {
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
  return structuredClone(proposal);
}
