import {expect,it} from 'vitest';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import acceptance from '../../../../packages/contracts/fixtures/resume-semantic-acceptance.v1.json';
import {materializeResumeSource,validateResumeLayout,validateResumeParsePlanV2,validateResumeParsePlanV3,type ResumeLayoutV1} from '../../../../packages/contracts/src/resume-layout.ts';
import {validateResumeStructureProposal,type ResumeStructureProposalV1,type ResumeStructureProposalV2,type ResumeStructureProposal} from '../../../../packages/contracts/src/resume-structure.ts';
import {prepareResumeStructure,compileResumeStructure} from './resumeStructure';

function text(layout:ResumeLayoutV1,refs:{spanId:string;start:number;end:number}[]) {
  return refs.map(r=>Array.from(layout.spans.find(s=>s.spanId===r.spanId)!.text).slice(r.start,r.end).join('')).join('');
}
function denseLayout(bodyCount:number):ResumeLayoutV1 {
 const l=structuredClone(acceptance.cases[1].layout) as ResumeLayoutV1;
 l.pageCount=Math.ceil((bodyCount+1)/300);
 l.pages=Array.from({length:l.pageCount},(_,i)=>({page:i+1,width:600,height:900}));
 l.rules=[];
 l.spans=Array.from({length:bodyCount+1},(_,i)=>({...l.spans[0],spanId:'dense'+i,
  page:Math.floor(i/300)+1,text:i===0?'项目经历':'合成正文',fontSize:2,
  bbox:[30,20+(i%300)*2,330,22+(i%300)*2]}));
 return l;
}
it('retains 5000 substantive spans when an additional recognised heading consumes no source block',()=>{
 const l=denseLayout(5000);
 expect(validateResumeLayout(l).spans).toHaveLength(5001);
 const p=compileResumeStructure(l,null,{fallbackReason:'INPUT_LIMIT'});
 expect(p.planning).toEqual({method:'rules-fallback',reasonCode:'INPUT_LIMIT'});
 expect(p.nonContentRefs).toContainEqual({spanId:'dense0',start:0,end:4,reason:'heading'});
 const source=materializeResumeSource(l,p);
 expect(source.blocks).toHaveLength(5000);
 expect(source.blocks.map(b=>b.text).join('')).toBe('合成正文'.repeat(5000));
 expect(p.anchors.every(a=>a.needsReview)).toBe(true);
},15000);
it('does not silently discard substantive spans when the exact source-block contract cannot represent them',()=>{
 const l=denseLayout(5001);
 expect(validateResumeLayout(l).spans).toHaveLength(5002);
 expect(()=>prepareResumeStructure(l)).toThrow('SOURCE_LIMIT');
 expect(()=>compileResumeStructure(l,null,{fallbackReason:'INPUT_LIMIT'})).toThrow('SOURCE_LIMIT');
});
it('checks source capacity after privacy splitting even when the raw span count fits',()=>{
 const l=denseLayout(4999);
 l.spans[0].text='样例大学 本科 | owner@example.test';
 expect(validateResumeLayout(l).spans).toHaveLength(5000);
 // School text and the private contact must have different owners. Keeping
 // both requires an extra exact source block, rather than one block per span.
 expect(()=>compileResumeStructure(l,null,{fallbackReason:'INPUT_LIMIT'})).toThrow('SOURCE_LIMIT');
});
function oracleProposal(c:typeof acceptance.cases[number]):ResumeStructureProposal {
  const layout=c.layout as ResumeLayoutV1,input=prepareResumeStructure(layout);
  if(c.proposalFragments)return {version:'resume-structure-proposal-v2',entries:c.expected.items.map((e,index)=>({
   kind:e.kind as ResumeStructureProposalV2['entries'][number]['kind'],unitIds:[],fragments:c.proposalFragments![index].map(f=>({
    unitId:input.units.find(u=>u.sourceRefs.some(r=>r.spanId===f.spanId)&&text(layout,u.sourceRefs).includes(f.quote))!.unitId,quote:f.quote
   }))
  })),identity:[]};
  const used=new Set<string>();
  const entries=c.expected.items.map((e,index)=>({kind:e.kind as ResumeStructureProposalV1['entries'][number]['kind'],unitIds:input.units.filter(u=>!u.private&&!used.has(u.unitId)&&(c.proposalSpans?u.sourceRefs.every(r=>c.proposalSpans![index].includes(r.spanId)):e.contains.some(target=>text(layout,u.sourceRefs).includes(target)))).map(u=>{used.add(u.unitId);return u.unitId;})}));
  const identity=Object.entries(c.expected.identity).map(([key,value])=>({key:key as 'name'|'email'|'phone',unitIds:input.units.filter(u=>u.identityKeys.includes(key as 'name'|'email'|'phone')&&text(layout,u.sourceRefs)===value).map(u=>u.unitId)}));
  return {version:'resume-structure-proposal-v1',entries,identity};
}
it('splits a school and an independent award within one undelimited PDF span using exact fragments',()=>{
 const c=acceptance.cases.at(-1)!,l=c.layout as ResumeLayoutV1,input=prepareResumeStructure(l);
 const unit=input.units.find(u=>u.sourceRefs.some(r=>r.spanId==='s1'))!;
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[
  {kind:'education',unitIds:[],fragments:[{unitId:unit.unitId,quote:'样例大学 本科 GPA3.9'}]},
  {kind:'awards',unitIds:[],fragments:[{unitId:unit.unitId,quote:'获得国家奖学金'}]}
 ],identity:[]});
 expect(p.planning).toEqual({method:'model',reasonCode:null});
 expect(p.anchors.map(a=>[a.kind,text(l,a.sourceRefs)])).toEqual([['education','样例大学 本科 GPA3.9'],['awards','获得国家奖学金']]);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});
it.each(['forged','normalised','ambiguous','whole-overlap','fragment-overlap','private','masked-contact'] as const)('rejects %s fragment claims without losing original evidence',attack=>{
 const c=acceptance.cases.at(-1)!,l=structuredClone(c.layout) as ResumeLayoutV1;
 if(attack==='ambiguous')l.spans[1].text='样例大学 本科 GPA3.9 获奖 和 获奖';
 if(attack==='private') {
  const h=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;l.spans=h.spans;
 }
 if(attack==='masked-contact')l.spans[1].text='给 colleague@example.test 配置通知。';
 const input=prepareResumeStructure(l),unit=input.units.find(u=>attack==='private'?u.private:attack==='masked-contact'?u.text==='[EMAIL]':u.sourceRefs.some(r=>r.spanId==='s1'))!;
 const quote=attack==='forged'?'虚构奖项':attack==='normalised'?'样例大学本科':attack==='ambiguous'?'获奖':attack==='private'?'檀晓':attack==='masked-contact'?'[EMAIL]':'样例大学 本科';
 const p={version:'resume-structure-proposal-v2',entries:[{kind:'education',unitIds:attack==='whole-overlap'?[unit.unitId]:[],fragments:[{unitId:unit.unitId,quote}]}],identity:[]};
 if(attack==='fragment-overlap')p.entries.push({kind:'awards',unitIds:[],fragments:[{unitId:unit.unitId,quote:'大学 本科 GPA3.9'}]});
 expect(()=>validateResumeStructureProposal(p,input)).toThrow();
 const plan=compileResumeStructure(l,p);
 expect(plan.planning).toEqual({method:'rules-fallback',reasonCode:'INVALID_PROPOSAL'});
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});
it('keeps all substantive fragment remainders in reviewed other and uses scalar source offsets',()=>{
 const l=structuredClone(acceptance.cases.at(-1)!.layout) as ResumeLayoutV1;
 l.spans[1].text='𠮷晓大学 本科 GPA3.9 获得国家奖学金';
 const input=prepareResumeStructure(l),unit=input.units.find(u=>u.sourceRefs.some(r=>r.spanId==='s1'))!;
 const quote='𠮷晓大学 本科 GPA3.9';
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[{kind:'education',unitIds:[],fragments:[{unitId:unit.unitId,quote}]}],identity:[]});
 expect(p.planning.method).toBe('model');
 expect(p.anchors[0]).toMatchObject({kind:'education',sourceRefs:[{spanId:'s1',start:0,end:Array.from(quote).length}]});
 expect(p.anchors[1]).toMatchObject({kind:'other',needsReview:true});
 expect(text(l,p.anchors[1].sourceRefs)).toBe(' 获得国家奖学金');
 expect(p.anchors.map(a=>text(l,a.sourceRefs)).join('')).toBe(l.spans[1].text);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});
for(const c of acceptance.cases)it('accepts independently labelled semantic case '+c.id,()=>{
  const layout=c.layout as ResumeLayoutV1,p=compileResumeStructure(layout,oracleProposal(c));
  expect(p.planning).toEqual({method:'model',reasonCode:null});
  const actual=p.anchors.map(a=>({kind:a.kind,text:text(layout,a.sourceRefs)}));
  expect(actual.filter(a=>a.kind!=='basicInfo')).toHaveLength(c.expected.items.length);
  for(const expected of c.expected.items)expect(actual.some(a=>a.kind===expected.kind&&expected.contains.every(t=>a.text.includes(t)))).toBe(true);
  expect(Object.fromEntries(p.identityFields.map(f=>[f.key,f.value]))).toEqual(c.expected.identity);
  for(const secret of c.expected.ordinaryExcludes)expect(actual.filter(a=>a.kind!=='basicInfo').map(a=>a.text).join('')).not.toContain(secret);
  expect(validateResumeParsePlanV3(p,layout)).toEqual(p);
  expect(materializeResumeSource(layout,p).blocks.length).toBeGreaterThan(0);
  expect(()=>validateResumeParsePlanV2(p,layout)).toThrow();
});
it('masks contacts and non-site header metadata before model planning',()=>{
 const c=acceptance.cases[0],input=prepareResumeStructure(c.layout as ResumeLayoutV1);
 expect(input.units.map(u=>u.text).join('')).not.toMatch(/138-0000|demo@example|示例省/);
 expect(input.units.some(u=>u.identityKeys.includes('name')&&u.text==='檀晓')).toBe(true);
});
it.each(['MODEL_TIMEOUT','MODEL_UNAVAILABLE','INVALID_PROPOSAL','INPUT_LIMIT'] as const)('keeps private identity and exact source on %s fallback',reason=>{
 const c=acceptance.cases[0],l=c.layout as ResumeLayoutV1,p=compileResumeStructure(l,null,{fallbackReason:reason});
 expect(p.planning).toEqual({method:'rules-fallback',reasonCode:reason});
 expect(Object.fromEntries(p.identityFields.map(f=>[f.key,f.value]))).toEqual(c.expected.identity);
 expect(p.anchors.filter(a=>a.kind!=='basicInfo').every(a=>a.needsReview)).toBe(true);
 for(const v of c.expected.ordinaryExcludes)expect(p.anchors.filter(a=>a.kind!=='basicInfo').map(a=>text(l,a.sourceRefs)).join('')).not.toContain(v);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});
it.each(['invent','overlap','private-in-body','hide-body','extra-fields'] as const)('rejects %s proposals and returns an evidence-complete reviewed fallback',attack=>{
 const c=acceptance.cases[0],l=c.layout as ResumeLayoutV1,input=prepareResumeStructure(l),p=oracleProposal(c) as ResumeStructureProposalV1;
 if(attack==='invent')p.entries[0].unitIds.push('invented');
 if(attack==='overlap')p.entries.push(structuredClone(p.entries[0]));
 if(attack==='private-in-body')p.entries[0].unitIds.push(input.units.find(u=>u.private)!.unitId);
 if(attack==='hide-body')p.entries[0].kind='basicInfo';
 if(attack==='extra-fields')Object.assign(p,{nonContentRefs:[{spanId:'s0',start:0,end:2,reason:'heading'}]});
 expect(()=>validateResumeStructureProposal(p,input)).toThrow();
 const result=compileResumeStructure(l,p);
 expect(result.planning).toEqual({method:'rules-fallback',reasonCode:'INVALID_PROPOSAL'});
 expect(validateResumeParsePlanV3(result,l)).toEqual(result);
});
it('retains omitted substantive units as reviewed other rather than discarding them',()=>{
 const l=acceptance.cases[1].layout as ResumeLayoutV1;
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v1',entries:[],identity:[]});
 expect(p.planning.method).toBe('model');
 expect(p.anchors.every(a=>a.kind==='other'&&a.needsReview)).toBe(true);
 const all=p.anchors.map(a=>text(l,a.sourceRefs)).join('');
 expect(all).toContain('国家奖学金');expect(all).toContain('完成接口开发');
});
it('does not publish conflicting author identity candidates',()=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 l.spans.push({...l.spans[0],spanId:'alternate',text:'姓名：张示例',bbox:[30,87,150,99],fontSize:12});
 const input=prepareResumeStructure(l),names=input.units.filter(u=>u.identityKeys.includes('name'));
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v1',entries:[],identity:names.map(u=>({key:'name',unitIds:[u.unitId]}))});
 expect(p.identityFields.some(f=>f.key==='name')).toBe(false);
 expect(p.anchors.filter(a=>a.kind==='basicInfo').some(a=>a.needsReview)).toBe(true);
});
it.each(['name','email','phone'] as const)('does not let the model hide a conflicting explicit %s',key=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 const first=({name:'姓名：檀晓',email:'邮箱：one@example.test',phone:'电话：13800000000'})[key];
 const second=({name:'姓名：张示例',email:'邮箱：two@example.test',phone:'电话：13900000000'})[key];
 l.spans=l.spans.filter(s=>s.spanId!=='s1');
 l.spans.push({...l.spans[0],spanId:'first',text:first,bbox:[30,62,280,74],fontSize:12});
 l.spans.push({...l.spans[0],spanId:'second',text:second,bbox:[30,82,280,94],fontSize:12});
 const input=prepareResumeStructure(l),one=input.units.find(u=>u.sourceRefs.some(r=>r.spanId==='first')&&u.identityKeys.includes(key))!;
 const proposal={version:'resume-structure-proposal-v1',entries:[],identity:[{key,unitIds:[one.unitId]}]};
 for(const p of [compileResumeStructure(l,proposal),compileResumeStructure(l,null)]) {
  expect(p.identityFields.some(f=>f.key===key)).toBe(false);
  expect(p.anchors.filter(a=>a.kind==='basicInfo').some(a=>a.needsReview)).toBe(true);
 }
});

for(const version of ['resume-structure-proposal-v1','resume-structure-proposal-v2'] as const)
for(const keep of [null,'name','email','phone'] as const)
it(`retains independently verified local identity when ${version} ${keep?'keeps only '+keep:'omits all identity'}`,()=>{
 const c=acceptance.cases[0],l=c.layout as ResumeLayoutV1,oracle=oracleProposal(c);
 const proposal={...oracle,version,entries:oracle.entries.map(entry=>version==='resume-structure-proposal-v2'?{...entry,fragments:[]}:entry),
  identity:oracle.identity.filter(field=>field.key===keep)};
 const p=compileResumeStructure(l,proposal);
 expect(p.planning).toEqual({method:'model',reasonCode:null});
 expect(Object.fromEntries(p.identityFields.map(field=>[field.key,field.value]))).toEqual(c.expected.identity);
 expect(new Set(p.identityFields.map(field=>field.key)).size).toBe(3);
 expect(p.anchors.filter(anchor=>anchor.kind==='basicInfo').every(anchor=>!anchor.needsReview)).toBe(true);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
 const source=materializeResumeSource(l,p);
 expect(source.blocks.length).toBeGreaterThan(0);
 for(const field of p.identityFields)expect(text(l,field.sourceRefs)).toBe(field.value);
});

it('does not replace a local labelled name with a different model-selected display name',()=>{
 const c=acceptance.cases[0],l=structuredClone(c.layout) as ResumeLayoutV1;
 l.spans.push({...l.spans[0],spanId:'explicit-author',text:'姓名：林示例',bbox:[30,87,160,99],fontSize:12});
 const input=prepareResumeStructure(l),display=input.units.find(unit=>unit.identityKeys.includes('name')&&unit.sourceRefs.some(ref=>ref.spanId==='s0'))!;
 expect(display).toBeDefined();
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[{key:'name',unitIds:[display.unitId]}]});
 expect(p.planning.method).toBe('model');
 expect(p.identityFields.some(field=>field.key==='name')).toBe(false);
 expect(p.anchors.filter(anchor=>anchor.kind==='basicInfo').some(anchor=>anchor.needsReview)).toBe(true);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});

it.each(['invented','body-contact'] as const)('keeps local identity when an invalid %s nomination triggers fallback',attack=>{
 const c=acceptance.cases[0],l=structuredClone(c.layout) as ResumeLayoutV1;
 l.spans.push({...l.spans[1],spanId:'body-contact',text:'项目联系人：colleague@example.test',bbox:[30,680,330,692]});
 const input=prepareResumeStructure(l),body=input.units.find(unit=>unit.sourceRefs.some(ref=>ref.spanId==='body-contact')&&unit.text==='[EMAIL]')!;
 expect(body.identityKeys).toEqual([]);
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[{key:'email',unitIds:[attack==='invented'?'invented-author-id':body.unitId]}]});
 expect(p.planning).toEqual({method:'rules-fallback',reasonCode:'INVALID_PROPOSAL'});
 expect(Object.fromEntries(p.identityFields.map(field=>[field.key,field.value]))).toEqual(c.expected.identity);
 expect(p.identityFields.some(field=>field.value==='colleague@example.test')).toBe(false);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});

it.each(['name','email','phone'] as const)('does not use model omission to resolve local %s conflicts',key=>{
 const c=acceptance.cases[0],l=structuredClone(c.layout) as ResumeLayoutV1;
 const values={name:['林示例','张示例'],email:['one@example.test','two@example.test'],phone:['13800000000','13900000000']}[key];
 const label={name:'姓名',email:'邮箱',phone:'电话'}[key];
 for(const [index,value]of values.entries())l.spans.push({...l.spans[1],spanId:'conflict-'+index,text:label+'：'+value,
  bbox:[30,82+index*12,330,94+index*12],fontSize:10});
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[]});
 expect(p.identityFields.some(field=>field.key===key)).toBe(false);
 expect(p.anchors.filter(anchor=>anchor.kind==='basicInfo').some(anchor=>anchor.needsReview)).toBe(true);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});

it('fills only supported local identity when the model omits a malformed email',()=>{
 const c=acceptance.cases[0],l=structuredClone(c.layout) as ResumeLayoutV1;
 l.spans[1].text+='\uFEFF';
 const input=prepareResumeStructure(l);
 expect(input.units.some(unit=>unit.identityKeys.includes('email'))).toBe(false);
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[]});
 expect(Object.fromEntries(p.identityFields.map(field=>[field.key,field.value]))).toEqual({name:c.expected.identity.name,phone:c.expected.identity.phone});
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});

it('does not mistake equivalent repeated local contacts for a conflict when identity is omitted',()=>{
 const c=acceptance.cases[0],l=structuredClone(c.layout) as ResumeLayoutV1;
 l.spans.push({...l.spans[1],spanId:'repeat-email',text:'邮箱：'+c.expected.identity.email,bbox:[30,85,330,97],fontSize:10});
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[]});
 expect(Object.fromEntries(p.identityFields.map(field=>[field.key,field.value]))).toEqual(c.expected.identity);
 expect(p.anchors.filter(anchor=>anchor.kind==='basicInfo').every(anchor=>!anchor.needsReview)).toBe(true);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});

it('keeps locally completed identity source-validated and unchecked across the Python boundary',()=>{
 const c=acceptance.cases[0],l=c.layout as ResumeLayoutV1;
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[]});
 const py=process.env.PYTHON??resolve(existsSync('apps/agent/.venv/bin/python')?'apps/agent/.venv/bin/python':'apps/agent/.venv/Scripts/python.exe');
 const result=spawnSync(py,['-c',[
  'import json,sys',
  'from buildurprofile_agent.layout_contracts import validate_layout_plan,identity_facts',
  'layout,plan=json.load(sys.stdin)',
  'print(json.dumps(identity_facts(validate_layout_plan(layout,plan)),ensure_ascii=False))'
 ].join('\n')],{input:JSON.stringify([l,p]),encoding:'utf8',env:{...process.env,PYTHONPATH:resolve('apps/agent/src')}});
 expect(result.status,result.stderr).toBe(0);
 const facts=JSON.parse(result.stdout) as {key:string;value:string;included:boolean}[];
 expect(Object.fromEntries(facts.map(fact=>[fact.key,fact.value]))).toEqual(c.expected.identity);
 expect(facts).toHaveLength(3);
 expect(facts.every(fact=>fact.included===false)).toBe(true);
});

function fragmentedAuthorLayout(table=false):ResumeLayoutV1 {
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 const line=(spanId:string,value:string,bbox:number[],fontSize=11)=>({...l.spans[0],spanId,text:value,bbox,fontSize,bold:false});
 l.spans=table?[
  line('surname-label','姓',[51,80,61,91]),line('given-label','名',[73,80,82,91]),line('author','干示例',[129,80,161,91]),
  line('phone-label','联系电话',[46,190,89,201]),line('phone','13800000000',[116,191,175,201]),
  line('mail-label-left','邮',[204,190,213,201]),line('mail-label-right','箱',[225,190,236,202]),
  line('mail-local','table.user@',[259,175,322,186]),line('mail-domain','example.test',[274,209,306,218])
 ]:[
  line('author','黄示例',[32,72,98,94],22),line('phone','13800000000',[268,115,338,125]),
  line('mail-local','split.user',[365,106,429,116]),line('mail-domain','@example.test',[365,118,466,129])
 ];
 l.spans.push(line('education-heading','教育背景',[30,260,130,276],16),line('school','合成大学 本科',[30,290,210,302]));
 return l;
}
it.each([false,true])('recognises same-column wrapped email with interleaved off-column text (table=%s)',table=>{
 const l=fragmentedAuthorLayout(table),input=prepareResumeStructure(l);
 const mail=input.units.filter(unit=>unit.identityKeys.includes('email'));
 expect(mail).toHaveLength(1);
 expect(mail[0]).toMatchObject({private:true,text:'[EMAIL]'});
 expect(mail[0].sourceRefs.map(ref=>ref.spanId)).toEqual(['mail-local','mail-domain']);
 expect(input.units.filter(unit=>unit.sourceRefs.some(ref=>ref.spanId==='phone')).every(unit=>!unit.identityKeys.includes('email'))).toBe(true);
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[]});
 const expected={name:table?'干示例':'黄示例',email:table?'table.user@example.test':'split.user@example.test',phone:'13800000000'};
 expect(Object.fromEntries(p.identityFields.map(field=>[field.key,field.value]))).toEqual(expected);
 const email=p.identityFields.find(field=>field.key==='email')!;
 expect(text(l,email.sourceRefs)).toBe(expected.email);
 const owner=p.anchors.find(anchor=>email.sourceRefs.every(ref=>anchor.sourceRefs.some(r=>r.spanId===ref.spanId&&r.start<=ref.start&&r.end>=ref.end)))!;
 const positions=email.sourceRefs.map(ref=>owner.sourceRefs.findIndex(r=>r.spanId===ref.spanId&&r.start<=ref.start&&r.end>=ref.end));
 expect(positions[1]).toBe(positions[0]+1);
 if(table)for(const id of ['surname-label','given-label','mail-label-left','mail-label-right'])
  expect(p.anchors.filter(anchor=>anchor.kind!=='basicInfo').some(anchor=>anchor.sourceRefs.some(ref=>ref.spanId===id))).toBe(false);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
 const py=process.env.PYTHON??resolve(existsSync('apps/agent/.venv/bin/python')?'apps/agent/.venv/bin/python':'apps/agent/.venv/Scripts/python.exe');
 const result=spawnSync(py,['-c','import json,sys;from buildurprofile_agent.layout_contracts import validate_layout_plan,identity_facts;l,p=json.load(sys.stdin);print(json.dumps(identity_facts(validate_layout_plan(l,p))))'],
  {input:JSON.stringify([l,p]),encoding:'utf8',env:{...process.env,PYTHONPATH:resolve('apps/agent/src')}});
 expect(result.status,result.stderr).toBe(0);
 const facts=JSON.parse(result.stdout);
 expect(Object.fromEntries(facts.map((fact:{key:string;value:string})=>[fact.key,fact.value]))).toEqual(expected);
 expect(facts.every((fact:{included:boolean})=>fact.included===false)).toBe(true);
});
it.each(['off-column','intervening-text','large-gap','different-font','ambiguous-local'] as const)('does not invent an email across %s fragments',kind=>{
 const l=fragmentedAuthorLayout(),local=l.spans.find(s=>s.spanId==='mail-local')!,domain=l.spans.find(s=>s.spanId==='mail-domain')!;
 if(kind==='off-column')domain.bbox=[30,118,150,129];
 if(kind==='large-gap')domain.bbox=[365,175,466,186];
 if(kind==='different-font')domain.fontSize=28;
 if(kind==='intervening-text'){
  domain.bbox=[365,145,466,156];
  l.spans.push({...local,spanId:'intervening',text:'这一行是其他内容',bbox:[365,123,466,134]});
 }
 if(kind==='ambiguous-local')l.spans.push({...local,spanId:'alternative-local',text:'another.user',bbox:[366,106,430,116]});
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[]});
 expect(p.identityFields.some(field=>field.key==='email')).toBe(false);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});
it('does not promote wrapped project contacts or a labelled table participant to the author',()=>{
 const l=fragmentedAuthorLayout(true);
 const body=l.spans.find(s=>s.spanId==='education-heading')!;body.text='项目经历';body.bbox=[30,20,130,36];
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[]});
 expect(p.identityFields).toEqual([]);
 expect(p.anchors.filter(anchor=>anchor.kind!=='basicInfo').map(anchor=>text(l,anchor.sourceRefs)).join('')).toContain('干示例');
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});
it.each(['demo@example.test\uFEFF','\uFEFFdemo@example.test'])('does not promote an unsupported email token at a span edge',email=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 l.spans[1].text=email;
 const input=prepareResumeStructure(l);
 expect(input.units.some(u=>u.identityKeys.includes('email'))).toBe(false);
 expect(input.units.map(u=>u.text).join('')).not.toContain('demo@example.test');
 expect(compileResumeStructure(l,null).identityFields.some(f=>f.key==='email')).toBe(false);
});
it('uses verified multi-span email evidence without losing the address to tokenisation',()=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 l.spans[0].text='个人信息';l.spans[0].fontSize=12;
 l.spans[1].text='邮箱：';l.spans[1].bbox=[30,65,70,77];
 l.spans.push({...l.spans[1],spanId:'local',text:'sample',bbox:[72,65,120,77]},
  {...l.spans[1],spanId:'domain',text:'@example.test',bbox:[122,65,230,77]});
 const input=prepareResumeStructure(l),ids=input.units.filter(u=>u.identityKeys.includes('email')).map(u=>u.unitId);
 expect(ids.length).toBe(2);
 expect(input.units.map(u=>u.text).join('')).not.toContain('sample');
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v1',entries:[],identity:[{key:'email',unitIds:ids}]});
 expect(p.identityFields.find(f=>f.key==='email')?.value).toBe('sample@example.test');
});
it('can compile an input-size fallback without repeating the model input limit',()=>{
 const l=structuredClone(acceptance.cases[1].layout) as ResumeLayoutV1;
 l.spans=[{...l.spans[0],text:'项目经历'},...Array.from({length:12},(_,i)=>({...l.spans[1],spanId:'long'+i,text:'2024.01-2024.03 合成项目 '+'合成内容'.repeat(750),bbox:[30,60+i*45,560,72+i*45]}))];
 expect(()=>prepareResumeStructure(l)).toThrow('INPUT_LIMIT');
 const p=compileResumeStructure(l,null,{fallbackReason:'INPUT_LIMIT'});
 expect(p.planning).toEqual({method:'rules-fallback',reasonCode:'INPUT_LIMIT'});
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
});
it.each([['求职意向：交互设计师','jobIntent'],['样例大学 本科','education']] as const)('keeps pre-contact header content %s available for semantic classification', (line,kind)=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 l.spans.push({...l.spans[0],spanId:'headerContent',text:line,bbox:[30,50,300,62],fontSize:12});
 const input=prepareResumeStructure(l),unit=input.units.find(u=>u.sourceRefs.some(r=>r.spanId==='headerContent'))!;
 expect(unit.private).toBe(false);expect(unit.identityKeys).toEqual([]);expect(unit.text).toBe(line);
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v1',entries:[{kind,unitIds:[unit.unitId]}],identity:[]});
 expect(p.planning.method).toBe('model');
 expect(p.anchors.some(a=>a.kind===kind&&text(l,a.sourceRefs).includes(line))).toBe(true);
});
it('keeps a school and a contact on the same header line in separate privacy scopes',()=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 l.spans[1].text='样例大学 本科 | 13800000000 | demo@example.test';
 const input=prepareResumeStructure(l),school=input.units.find(u=>u.text.includes('样例大学'))!;
 expect(school.private).toBe(false);expect(school.identityKeys).toEqual([]);
 expect(input.units.filter(u=>u.identityKeys.includes('phone')).every(u=>u.private&&u.text==='[PHONE]')).toBe(true);
});
it.each(['left','right'] as const)('identifies a rare surname above a corroborated %s contact sidebar beside an earlier body heading', side=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 const author=side==='left'?30:400,body=side==='left'?240:30;
 const rows:[string,number,number,number,number][]=[['檀晓',author,30,60,24],['项目经历',body,30,110,12],
 ['检索平台（负责人）',body,75,170,12],['电话：13800000000',author,100,155,12],
 ['• 完成接口。',body,105,170,12],['邮箱：owner@example.test',author,135,170,12],['• 完成验证。',body,145,170,12]];
 l.spans=rows.map(([text,x,y,w,size],i)=>({...l.spans[0],spanId:'s'+i,text,bbox:[x,y,x+w,y+size],fontSize:size}));
 const input=prepareResumeStructure(l),names=input.units.filter(u=>u.identityKeys.includes('name'));
 expect(names.map(u=>u.text)).toEqual(['檀晓']);
 const p=compileResumeStructure(l,null);
 expect(p.identityFields.find(f=>f.key==='name')?.value).toBe('檀晓');
 expect(p.anchors.filter(a=>a.kind!=='basicInfo').map(a=>text(l,a.sourceRefs)).join('')).not.toContain('檀晓');
});
it('does not let an oversized legacy anchor prevent semantic planning and bounded fallback',()=>{
 const l=structuredClone(acceptance.cases[1].layout) as ResumeLayoutV1;
 l.spans=[{...l.spans[0],text:'项目经历'},...Array.from({length:6},(_,i)=>({...l.spans[1],spanId:'run'+i,text:'合成正文'.repeat(1500),bbox:[30,65+i*30,560,77+i*30]}))];
 expect(()=>prepareResumeStructure(l)).toThrow('INPUT_LIMIT');
 const p=compileResumeStructure(l,null,{fallbackReason:'INPUT_LIMIT'});
 expect(p.planning.method).toBe('rules-fallback');
 expect(p.anchors.every(a=>text(l,a.sourceRefs).length+a.sourceRefs.length-1<=12000&&a.sourceRefs.length<=500&&a.needsReview)).toBe(true);
 expect(validateResumeParsePlanV3(p,l)).toEqual(p);
 expect(p.anchors.map(a=>text(l,a.sourceRefs)).join('').length).toBe(36000);
});
it('provides recognised headings as immutable model context without granting deletion or ownership',()=>{
 const l=acceptance.cases[3].layout as ResumeLayoutV1,input=prepareResumeStructure(l);
 expect(input.headings.some(h=>h.text==='科研经历')).toBe(true);
 expect(input.units.some(u=>u.text==='科研经历')).toBe(false);
 const plan=compileResumeStructure(l,oracleProposal(acceptance.cases[3]));
 expect(plan.nonContentRefs.some(r=>r.spanId==='s0'&&r.reason==='heading')).toBe(true);
 expect(plan.anchors.flatMap(a=>a.sourceRefs).some(r=>r.spanId==='s0')).toBe(false);
});
it.each([10,50])('keeps an ordinary header tagline at y=%i out of author-name conflicts and privacy',y=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 l.spans.push({...l.spans[0],spanId:'tagline',text:'热爱生活',fontSize:12,bbox:[30,y,120,y+12]});
 const input=prepareResumeStructure(l),tagline=input.units.find(u=>u.sourceRefs.some(r=>r.spanId==='tagline'))!;
 expect(tagline.identityKeys).toEqual([]);expect(tagline.private).toBe(false);expect(tagline.text).toBe('热爱生活');
 const name=input.units.find(u=>u.text==='檀晓')!;
 const p=compileResumeStructure(l,{version:'resume-structure-proposal-v1',entries:[{kind:'selfEvaluation',unitIds:[tagline.unitId]}],identity:[{key:'name',unitIds:[name.unitId]}]});
 expect(p.identityFields.find(f=>f.key==='name')?.value).toBe('檀晓');
 expect(p.anchors.some(a=>a.kind==='selfEvaluation'&&text(l,a.sourceRefs)==='热爱生活')).toBe(true);
});
it('uses short deterministic planning IDs while retaining the full source map across input and page order',()=>{
 const l=structuredClone(acceptance.cases.find(c=>c.id==='two-columns-cross-page-continuation')!.layout) as ResumeLayoutV1;
 const before=prepareResumeStructure(l),reordered=structuredClone(l);
 reordered.spans.reverse();reordered.pages.reverse();reordered.rules.reverse();
 expect(prepareResumeStructure(reordered)).toEqual(before);
 expect(before.units.every(u=>/^u[0-9a-z]{1,3}$/u.test(u.unitId)&&u.unitId.length<=4)).toBe(true);
 expect(new Set(before.units.map(u=>u.unitId)).size).toBe(before.units.length);
 const shortCharacters=before.units.reduce((sum,u)=>sum+u.unitId.length,0);
 const priorCharacters=before.units.reduce((sum,u)=>sum+`${u.sourceRefs[0].spanId}_r${u.sourceRefs[0].start}_${u.sourceRefs[0].end}`.length,0);
 expect(shortCharacters).toBeLessThan(priorCharacters*.5);
 for(const unit of before.units)expect(unit.sourceRefs.every(r=>r.spanId.startsWith('s')&&r.start<r.end)).toBe(true);
});
it('marks every contract-bounded part of a single oversized model entry for review',()=>{
 const l=structuredClone(acceptance.cases[1].layout) as ResumeLayoutV1;
 l.spans=[{...l.spans[0],text:'项目经历'},...Array.from({length:3},(_,i)=>({...l.spans[1],spanId:'bounded'+i,text:'合成正文'.repeat(1500),bbox:[30,65+i*30,560,77+i*30]}))];
 const input=prepareResumeStructure(l);
 const plan=compileResumeStructure(l,{version:'resume-structure-proposal-v1',entries:[{kind:'projects',unitIds:input.units.map(u=>u.unitId)}],identity:[]});
 expect(plan.planning).toEqual({method:'model',reasonCode:null});
 expect(plan.anchors).toHaveLength(2);
 expect(plan.anchors.every(a=>a.kind==='projects'&&a.needsReview)).toBe(true);
 expect(plan.anchors.map(a=>text(l,a.sourceRefs)).join('')).toBe(l.spans.slice(1).map(s=>s.text).join(''));
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});
it.each(['x'.repeat(2100)+'@example.test','\uFB03'.repeat(700)+'@example.test'])('masks every piece of an over-limit address without nominating an identity value',address=>{
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 l.spans[1].text='示例省 | 13800000000 | '+address;
 const input=prepareResumeStructure(l);
 expect(input.units.map(u=>u.text).join('')).not.toContain(address.slice(0,100));
 const addressStart=Array.from(l.spans[1].text.slice(0,l.spans[1].text.indexOf(address))).length;
 const pieces=input.units.filter(u=>u.sourceRefs.some(r=>r.spanId==='s1'&&r.start>=addressStart));
 expect(pieces.length).toBeGreaterThan(1);
 expect(pieces.every(u=>u.text==='[EMAIL]'&&!u.identityKeys.includes('email'))).toBe(true);
 const plan=compileResumeStructure(l,null);
 expect(plan.identityFields.some(f=>f.key==='email')).toBe(false);
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});
it('keeps a supported long email as one masked unit that can be nominated by source',()=>{
 const address='x'.repeat(500)+'@example.test';
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 l.spans[1].text='示例省 | 13800000000 | '+address;
 const input=prepareResumeStructure(l),units=input.units.filter(u=>u.identityKeys.includes('email'));
 expect(units).toHaveLength(1);expect(units[0].text).toBe('[EMAIL]');
 expect(input.units.map(u=>u.text).join('')).not.toContain(address.slice(0,100));
 const plan=compileResumeStructure(l,{version:'resume-structure-proposal-v1',entries:[],identity:[{key:'email',unitIds:[units[0].unitId]}]});
 expect(plan.planning.method).toBe('model');
 expect(plan.identityFields.find(f=>f.key==='email')?.value).toBe(address);
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});

function secondaryContactLayout(title='推荐人信息',size=16):ResumeLayoutV1 {
 const l=structuredClone(acceptance.cases[0].layout) as ResumeLayoutV1;
 const line=(spanId:string,text:string,x:number,y:number,width=160,fontSize=12)=>
  ({...l.spans[0],spanId,text,bbox:[x,y,x+width,y+fontSize],fontSize,bold:false});
 l.spans=[line('role',title,30,20,130,size),line('ref-name-label','姓名',30,60,40),line('ref-name','林示例',90,60,70),
  line('ref-mail-label','邮箱',30,95,40),line('ref-mail-local','reference.user',90,95,120),line('ref-mail-domain','@example.test',90,112,120),
  line('ref-phone-label','电话',30,145,40),line('ref-phone','13900000000',90,145,120),
  line('body-heading','教育背景',30,200,130,16),line('school','合成大学 本科',30,235,200)];
 return l;
}
it.each(['推荐人信息','证明人资料','紧急联系人','项目联系人信息','客户联系人联系方式'])('keeps %s in a private secondary scope without author evidence',title=>{
 const l=secondaryContactLayout(title),input=prepareResumeStructure(l);
 const secondary=input.units.filter(u=>u.sourceRefs.some(r=>r.spanId==='role'||r.spanId.startsWith('ref-')));
 expect(secondary.length).toBeGreaterThan(0);
 expect(secondary.every(u=>u.private&&u.identityKeys.length===0)).toBe(true);
 expect(input.units.map(u=>u.text).join('')).not.toContain('reference.user');
 for(const proposal of [null,{version:'resume-structure-proposal-v2',entries:[],identity:[]}]) {
  const plan=compileResumeStructure(l,proposal);
  expect(plan.identityFields).toEqual([]);
  expect(plan.anchors.filter(a=>a.kind!=='basicInfo').map(a=>text(l,a.sourceRefs)).join('')).not.toMatch(/林示例|13900000000|reference\.user/);
  expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
 }
});
it('excludes legacy rule identity evidence inside an ordinary-sized secondary heading',()=>{
 const l=secondaryContactLayout('推荐人信息',12);
 l.spans.find(s=>s.spanId==='ref-name')!.text='姓名：林示例';
 const plan=compileResumeStructure(l,null);
 expect(plan.identityFields).toEqual([]);
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});
it('does not let a model restore a forbidden secondary contact as the author',()=>{
 const l=secondaryContactLayout(),input=prepareResumeStructure(l);
 const unit=input.units.find(u=>u.sourceRefs.some(r=>r.spanId==='ref-name'))!;
 const proposal={version:'resume-structure-proposal-v2',entries:[],identity:[{key:'name',unitIds:[unit.unitId]}]};
 expect(()=>validateResumeStructureProposal(proposal,input)).toThrow();
 const plan=compileResumeStructure(l,proposal);
 expect(plan.planning).toEqual({method:'rules-fallback',reasonCode:'INVALID_PROPOSAL'});
 expect(plan.identityFields).toEqual([]);
});
it.each([true,false])('does not hide a true author in a separate column beside a recommender (explicit heading=%s)',withHeading=>{
 const l=secondaryContactLayout();
 const line=(spanId:string,value:string,y:number,size=12)=>({...l.spans[0],spanId,text:value,bbox:[350,y,550,y+size],fontSize:size});
 l.spans.push(...(withHeading?[line('own-heading','个人信息',20,16)]:[]),
  line('own-name',withHeading?'姓名：王示例':'王示例',withHeading?60:25,withHeading?12:24),
  line('own-mail','邮箱：author@example.test',95),line('own-phone','电话：13800000000',145));
 const plan=compileResumeStructure(l,{version:'resume-structure-proposal-v2',entries:[],identity:[]});
 expect(Object.fromEntries(plan.identityFields.map(f=>[f.key,f.value]))).toEqual({name:'王示例',email:'author@example.test',phone:'13800000000'});
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});
it('resets a secondary-contact column at an explicit later personal-information heading',()=>{
 const l=secondaryContactLayout(),base=l.spans[0];
 l.spans.find(s=>s.spanId==='body-heading')!.bbox=[30,370,160,386];
 l.spans.find(s=>s.spanId==='school')!.bbox=[30,405,230,417];
 const line=(spanId:string,value:string,y:number,size=12)=>({...base,spanId,text:value,bbox:[30,y,280,y+size],fontSize:size});
 l.spans.push(line('own-heading','个人基本信息',220,16),line('own-name','姓名：王示例',260),
  line('own-mail','邮箱：author@example.test',295),line('own-phone','电话：13800000000',330));
 const plan=compileResumeStructure(l,null);
 expect(Object.fromEntries(plan.identityFields.map(f=>[f.key,f.value]))).toEqual({name:'王示例',email:'author@example.test',phone:'13800000000'});
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});
it('limits an inline project contact to its contact row and retains following project narrative',()=>{
 const l=secondaryContactLayout(),base=l.spans[0];
 l.spans=[{...base,spanId:'projects',text:'项目经历',bbox:[30,20,160,36]},
  {...base,spanId:'project-contact',text:'客户联系人：林示例 邮箱：reference@example.test',bbox:[30,70,530,82],fontSize:12},
  {...base,spanId:'project-body',text:'完成原型设计并交付验证。',bbox:[30,90,530,102],fontSize:12}];
 const input=prepareResumeStructure(l),narrative=input.units.filter(u=>u.sourceRefs.some(r=>r.spanId==='project-body'));
 expect(narrative.every(u=>!u.private)).toBe(true);
 const plan=compileResumeStructure(l,null);
 expect(plan.identityFields).toEqual([]);
 expect(plan.anchors.filter(a=>a.kind!=='basicInfo').map(a=>text(l,a.sourceRefs)).join('')).toContain('完成原型设计并交付验证。');
 expect(validateResumeParsePlanV3(plan,l)).toEqual(plan);
});
it('does not treat a project sentence beginning with a role-like word as a contact heading',()=>{
 const l=secondaryContactLayout(),base=l.spans[0];
 l.spans=[{...base,spanId:'projects',text:'项目经历',bbox:[30,20,160,36]},
  {...base,spanId:'body',text:'推荐人选评估与人才筛选方案获得通过。',bbox:[30,70,530,82],fontSize:12}];
 expect(prepareResumeStructure(l).units.filter(u=>u.sourceRefs.some(r=>r.spanId==='body')).every(u=>!u.private)).toBe(true);
});
