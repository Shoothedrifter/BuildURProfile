import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTestDatabase} from './postgres-test-db.mjs';
import {pdf} from './test-fixtures/resume-pdf.mjs';
import {createRequestHandler,dispatchWebRequest} from '../../web/src/server/http.mjs';
import {createPaymentService} from '../../web/src/server/service.mjs';
import {createResumeRepository} from '../../../packages/storage/src/resumes/repository.mjs';
import {materializeResumeSource} from '../../../packages/contracts/src/resume-layout.ts';
import {normalizeResumeDraft,projectConfirmedResumeV3} from '../../../packages/contracts/src/resume-draft.ts';

const corpus=JSON.parse(readFileSync('packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json','utf8'));
const envKeys=['RESUME_CANONICAL_ENABLED','RESUME_SEMANTIC_ENABLED','RESUME_SKILL_GROUPING_ENABLED'];
function groupingEnv(t) {
 const previous=envKeys.map(key=>process.env[key]);
 process.env.RESUME_CANONICAL_ENABLED='1';process.env.RESUME_SEMANTIC_ENABLED='1';
 delete process.env.RESUME_SKILL_GROUPING_ENABLED;
 t.after(()=>envKeys.forEach((key,index)=>{if(previous[index]===undefined)delete process.env[key];else process.env[key]=previous[index];}));
}
async function setup(t) {
 groupingEnv(t);
 const root=mkdtempSync(join(tmpdir(),'resume-skills-test-')),db=await openTestDatabase();let time=Date.now();
 t.after(async()=>{try{await db.close();}finally{rmSync(root,{recursive:true,force:true});}});
 const repo=createResumeRepository({db,root,now:()=>time});
 const service=createPaymentService(db,{paymentConfig:null,resumeQueue:repo.queue,now:()=>time});
 const token='k'.repeat(64),handler=createRequestHandler({db,service,resumeRepository:repo,agentToken:token,secret:Buffer.alloc(32,7)});
 const session=async()=>{
  const response=await dispatchWebRequest(new Request('http://test/api/session'),handler);
  return {cookie:response.headers.get('set-cookie').split(';')[0],csrf:(await response.json()).csrfToken};
 };
 const owner=await session();
 const request=(path,method='GET',body,identity=owner)=>dispatchWebRequest(new Request('http://test/api/resumes/'+path,
  {method,headers:{cookie:identity.cookie,'x-csrf-token':identity.csrf,'content-type':'application/pdf','x-file-name':'synthetic.pdf'},
   ...(body===undefined?{}:{body:Buffer.isBuffer(body)?body:JSON.stringify(body)})}),handler);
 const internal=(path,method='POST',lease,body,auth=token)=>dispatchWebRequest(new Request('http://test/_internal/agent/resume-tasks/'+path,
  {method,headers:{authorization:'Bearer '+auth,'content-type':'application/json','x-agent-lease':lease??''},
   ...(body===undefined?{}:{body:JSON.stringify(body)})}),handler);
 const upload=async({ocr=false,key='skills'}={})=>{
  const bytes=pdf(1,!ocr),uploaded=await request('upload','POST',bytes);assert.equal(uploaded.status,201);
  const file=await uploaded.json(),parsed=await request('parse','POST',{fileId:file.fileId,idempotencyKey:key,ocrRequested:ocr});
  assert.equal(parsed.status,202);return{bytes,file,parsed:await parsed.json()};
 };
 return {db,repo,request,internal,session,upload,advance:(ms)=>{time+=ms;}};
}
async function skillTask(t,{caseId='explicit-three-categories',ocr=false,grouping=true}={}) {
 const s=await setup(t);
 if(!grouping)process.env.RESUME_SKILL_GROUPING_ENABLED='0';
 const uploaded=await s.upload({ocr});
 const versions=grouping?['resume-parse-v10','resume-parse-v11']:['resume-parse-v8','resume-parse-v9'];
 const caps={workerId:'skill-worker',supportedResumeWorkflows:versions};
 const response=await s.internal('lease','POST',null,caps);assert.equal(response.status,200);const task=await response.json();
 const sample=structuredClone(corpus.cases.find(item=>item.id===caseId)),layout=sample.layout;
 for(const span of layout.spans)span.bbox=[span.bbox[0],span.bbox[1]+100,span.bbox[2],span.bbox[3]+100];
 const line=(spanId,text,y,size=12)=>({spanId,page:1,bbox:[30,y,550,y+size],fontSize:size,bold:size>=16,text,
  sourceType:ocr?'ocr':'pdf',ocrConfidence:ocr?.9:null});
 layout.spans.unshift(line('author','姓名：林示例',20,24),line('contact','邮箱：author@example.test | 电话：13800000000',65));
 // Rules classify these as other. A local skills repair must keep the
 // model's otherwise valid project/award decisions rather than rerun rules.
 layout.spans.push(line('extra-heading','其他内容',480,16),line('project','案例甲：完成交互原型交付。',520),line('award','2024 年合成设计奖一等奖。',560));
 for(const span of layout.spans){span.sourceType=ocr?'ocr':'pdf';span.ocrConfidence=ocr?.9:null;}
 Object.assign(layout,{fileId:uploaded.file.fileId,documentHash:createHash('sha256').update(uploaded.bytes).digest('hex'),
  uploadedAt:task.uploadedAt,expiresAt:task.expiresAt});
 return {...s,...uploaded,sample,task,caps,layout};
}
const quote=(layout,refs)=>refs.map(ref=>Array.from(layout.spans.find(span=>span.spanId===ref.spanId).text).slice(ref.start,ref.end).join('')).join('\n');
function mergedProposal(input) {
 const skillIds=[...new Set(input.skillGroups.flatMap(group=>group.unitIds))];
 const idFor=spanId=>input.units.find(unit=>unit.sourceRefs.some(ref=>ref.spanId===spanId)).unitId;
 return {version:'resume-structure-proposal-v2',entries:[
  {kind:'skills',unitIds:skillIds,fragments:[]},{kind:'projects',unitIds:[idFor('project')],fragments:[]},
  {kind:'awards',unitIds:[idFor('award')],fragments:[]}
 ],identity:[]};
}
function draftFor(s,bundle) {
 const source=materializeResumeSource(bundle.layout,bundle.plan);
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{resumeId:s.parsed.resumeId,fileId:s.file.fileId,revision:1});
 for(const section of draft.sections){section.items=[];section.visible=false;}
 let cursor=0;
 for(const anchor of bundle.plan.anchors) {
  const blocks=source.blocks.slice(cursor,cursor+anchor.sourceRefs.length);cursor+=blocks.length;
  const section=draft.sections.find(section=>section.kind===anchor.kind);
  const group=s.sample.expected.skillGroups.find(group=>group.contentRefs.some(ref=>anchor.sourceRefs.some(owned=>ref.spanId===owned.spanId&&ref.start<owned.end&&ref.end>owned.start)));
  const confidence=blocks.reduce((min,block)=>block.sourceType==='ocr'?Math.min(min,block.ocrConfidence):min,1);
  const facts=bundle.plan.identityFields.filter(field=>field.sourceRefs.every(ref=>anchor.sourceRefs.some(owned=>ref.spanId===owned.spanId&&owned.start<=ref.start&&owned.end>=ref.end)))
   .map(({key,label,value})=>({key,label,value,included:false}));
  section.items.push({itemId:anchor.anchorId,order:section.items.length,title:group?.label??(anchor.kind==='basicInfo'?'':'合成'+anchor.kind),
   details:anchor.kind==='basicInfo'?'':blocks.map(block=>block.text).join('\n'),sourceText:blocks.map(block=>block.text).join('\n'),
   sourceBlockIds:blocks.map(block=>block.blockId),facts,confidence,segmentationConfidence:confidence,
   needsReview:anchor.needsReview,included:false,origin:'agent'});
 }
 return {source,draft};
}

test('new queue defaults to v10/v11 and rollback switches do not upgrade queued workflows',async t=>{
 const s=await setup(t),pairs=[
  {canonical:'1',semantic:'1',grouping:undefined,versions:['resume-parse-v10','resume-parse-v11']},
  {canonical:'1',semantic:'1',grouping:'0',versions:['resume-parse-v8','resume-parse-v9']},
  {canonical:'1',semantic:'0',grouping:undefined,versions:['resume-parse-v6','resume-parse-v7']},
  {canonical:'0',semantic:'1',grouping:undefined,versions:['resume-parse-v4','resume-parse-v5']}
 ];
 for(const [index,pair]of pairs.entries()) {
  process.env.RESUME_CANONICAL_ENABLED=pair.canonical;process.env.RESUME_SEMANTIC_ENABLED=pair.semantic;
  if(pair.grouping===undefined)delete process.env.RESUME_SKILL_GROUPING_ENABLED;else process.env.RESUME_SKILL_GROUPING_ENABLED=pair.grouping;
  const native=await s.upload({key:'native-'+index}),ocr=await s.upload({key:'ocr-'+index,ocr:true});
  if(index===0)assert.equal((await s.internal('lease','POST',null,{workerId:'old-worker',supportedResumeWorkflows:['resume-parse-v8','resume-parse-v9']})).status,204);
  // Change current switches before claiming: task versions stay immutable.
  process.env.RESUME_SKILL_GROUPING_ENABLED=index===0?'0':'1';
  for(const [offset,created]of [native,ocr].entries()) {
   const lease=await s.internal('lease','POST',null,{workerId:'matrix-worker',supportedResumeWorkflows:pair.versions});
   assert.equal(lease.status,200);const task=await lease.json();
   assert.equal(task.resumeId,created.parsed.resumeId);assert.equal(task.workflowVersion,pair.versions[offset]);
   assert.deepEqual(task.ocrPages,offset?[1]:[]);
  }
 }
});

for(const ocr of [false,true])test(`v${ocr?11:10} serves source-bound input v2 without a provisional snapshot and enforces lease/PDF scope`,async t=>{
 const s=await skillTask(t,{ocr}),path=s.task.id+'/structure-input';
 assert.equal(s.task.workflowVersion,ocr?'resume-parse-v11':'resume-parse-v10');
 assert.equal((await s.internal(path,'POST',s.task.leaseToken,s.layout,'bad-token')).status,403);
 assert.equal((await s.internal(path,'POST','bad-lease',s.layout)).status,409);
 for(const patch of [{fileId:'other-file'},{documentHash:'0'.repeat(64)},{uploadedAt:'2020-01-01T00:00:00Z'}])
  assert.equal((await s.internal(path,'POST',s.task.leaseToken,{...s.layout,...patch})).status,400);
 if(!ocr){const invalid=structuredClone(s.layout);invalid.spans[0].sourceType='ocr';invalid.spans[0].ocrConfidence=.9;
  assert.equal((await s.internal(path,'POST',s.task.leaseToken,invalid)).status,400);}
 const response=await s.internal(path,'POST',s.task.leaseToken,s.layout);assert.equal(response.status,200);const input=await response.json();
 assert.equal(input.version,'resume-structure-input-v2');assert.equal(input.skillGroups.length,3);
 assert.deepEqual(input.skillGroups.map(group=>group.label),s.sample.expected.skillGroups.map(group=>group.label));
 assert.ok(!JSON.stringify(input).includes('author@example.test'));
 assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_layout_snapshots').get()).n,0);
 assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_blocks').get()).n,0);
 assert.equal((await s.db.prepare('SELECT draft_json FROM resumes WHERE id=?').get(s.parsed.resumeId)).draft_json,null);
 assert.equal((await s.internal(s.task.id+'/layout-plan','POST',s.task.leaseToken,s.layout)).status,400);
 assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_layout_snapshots').get()).n,0);
 const stranger=await s.session();assert.equal((await s.request(s.parsed.resumeId,'GET',undefined,stranger)).status,404);
 await s.request(s.parsed.resumeId+'/cancel','POST',{});
 assert.equal((await s.internal(path,'POST',s.task.leaseToken,s.layout)).status,409);
});

for(const ocr of [false,true])test(`queued v${ocr?9:8} keeps input v1 after the grouping switch is enabled`,async t=>{
 const s=await skillTask(t,{ocr,grouping:false});delete process.env.RESUME_SKILL_GROUPING_ENABLED;
 assert.equal(s.task.workflowVersion,ocr?'resume-parse-v9':'resume-parse-v8');
 const response=await s.internal(s.task.id+'/structure-input','POST',s.task.leaseToken,s.layout);assert.equal(response.status,200);
 const input=await response.json();assert.equal(input.version,'resume-structure-input-v1');assert.equal('skillGroups'in input,false);
 const spans=new Set(s.sample.expected.items.filter(item=>item.kind==='skills').flatMap(item=>item.sourceRefs.map(ref=>ref.spanId)));
 const ids=input.units.filter(unit=>unit.sourceRefs.some(ref=>spans.has(ref.spanId))).map(unit=>unit.unitId);
 const proposal=mergedProposal({...input,skillGroups:[{unitIds:ids}]});
 const planned=await s.internal(s.task.id+'/layout-plan','POST',s.task.leaseToken,{layout:s.layout,proposal});
 assert.equal(planned.status,200);const bundle=await planned.json();
 assert.equal(bundle.plan.anchors.filter(anchor=>anchor.kind==='skills').length,1,'old queued semantic tasks do not adopt grouping repairs');
 assert.deepEqual(bundle.plan.planning,{method:'model',reasonCode:null});
 assert.deepEqual(await(await s.internal(s.task.id+'/layout-plan','GET',s.task.leaseToken)).json(),bundle);
});

for(const [caseId,count]of [['explicit-three-categories',3],['explicit-six-categories',6]])
 for(const ocr of [false,true])test(`v${ocr?11:10} locally repairs merged ${count} categories, preserves other classifications and persists exact item boundaries`,async t=>{
  const s=await skillTask(t,{caseId,ocr}),path=s.task.id+'/layout-plan';
  const prepared=await s.internal(s.task.id+'/structure-input','POST',s.task.leaseToken,s.layout);assert.equal(prepared.status,200);
  const input=await prepared.json(),proposal=mergedProposal(input);
  assert.equal(proposal.entries.filter(entry=>entry.kind==='skills').length,1,'negative model control merges every category');
  const response=await s.internal(path,'POST',s.task.leaseToken,{layout:s.layout,proposal});assert.equal(response.status,200);
  const bundle=await response.json(),skills=bundle.plan.anchors.filter(anchor=>anchor.kind==='skills');
  assert.equal(bundle.plan.version,'resume-parse-plan-v3');assert.equal(skills.length,count);
  assert.deepEqual(skills.map(anchor=>quote(s.layout,anchor.sourceRefs)),s.sample.expected.items.filter(item=>item.kind==='skills').map(item=>quote(s.layout,item.sourceRefs)));
  for(const [spanId,kind]of [['project','projects'],['award','awards']]) {
   const anchor=bundle.plan.anchors.find(anchor=>anchor.sourceRefs.some(ref=>ref.spanId===spanId));
   assert.equal(anchor.kind,kind,'local skills repair preserves source-valid non-skills decisions');
   assert.equal(quote(s.layout,anchor.sourceRefs),s.layout.spans.find(span=>span.spanId===spanId).text);
   assert.equal(anchor.needsReview,false);
  }
  assert.deepEqual(await(await s.internal(path,'GET',s.task.leaseToken)).json(),bundle);
  assert.deepEqual(await(await s.internal(path,'POST',s.task.leaseToken,{layout:s.layout,proposal:null,fallbackReason:'MODEL_TIMEOUT'})).json(),bundle);
  assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_layout_snapshots').get()).n,1);
  const {source,draft}=draftFor(s,bundle),merged=structuredClone(draft),section=merged.sections.find(section=>section.kind==='skills');
  section.items=[{...section.items[0],sourceBlockIds:section.items.flatMap(item=>item.sourceBlockIds),
   sourceText:section.items.map(item=>item.sourceText).join('\n'),details:section.items.map(item=>item.details).join('\n')}];
  const complete=body=>s.internal(s.task.id+'/complete','POST',s.task.leaseToken,{leaseToken:s.task.leaseToken,source,draft:body});
  const invalid=await complete(merged);assert.equal(invalid.status,400);assert.equal((await invalid.json()).errorCode,'INVALID_DRAFT');
  const tampered=structuredClone(draft);tampered.sections.find(section=>section.kind==='skills').items[0].sourceText='替换来源';
  assert.equal((await complete(tampered)).status,400);
  assert.equal((await complete(draft)).status,200);
  const opened=await s.request(s.parsed.resumeId);assert.equal(opened.status,200);const stored=(await opened.json()).draft;
  const expected=draft.sections.find(section=>section.kind==='skills').items.map(({itemId,order,title,sourceText})=>({itemId,order,title,sourceText}));
  const actual=stored.sections.find(section=>section.kind==='skills');assert.equal(actual.visible,true);
  assert.deepEqual(actual.items.map(({itemId,order,title,sourceText})=>({itemId,order,title,sourceText})),expected);
  const projected=projectConfirmedResumeV3(normalizeResumeDraft(stored)).resume;
  assert.equal(projected.version,'resume-v3');
  assert.deepEqual(projected.sections.find(section=>section.kind==='skills').items.map(({itemId,order,title,sourceText})=>({itemId,order,title,sourceText})),expected);
  assert.equal(JSON.stringify(projected).includes('sourceBlockIds'),false);
 });

test('skill preparation rechecks expiry after input work and a fresh lease reuses only the final snapshot',async t=>{
 const s=await skillTask(t);
 await assert.rejects(s.repo.queue.structureInput(s.task.id,s.task.leaseToken,s.layout,async()=>{
  s.advance(31000);return {version:'resume-structure-input-v2',units:[],skillGroups:[]};
 }),{errorCode:'LEASE_LOST'});
 assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_layout_snapshots').get()).n,0);
 await s.request(s.parsed.resumeId+'/status');s.advance(1100);
 const response=await s.internal('lease','POST',null,s.caps);assert.equal(response.status,200);const retry=await response.json();
 assert.notEqual(retry.leaseToken,s.task.leaseToken);assert.equal(retry.workflowVersion,'resume-parse-v10');
 const plan=await s.internal(retry.id+'/layout-plan','POST',retry.leaseToken,{layout:s.layout,proposal:null,fallbackReason:'MODEL_UNAVAILABLE'});
 assert.equal(plan.status,200);const bundle=await plan.json();assert.equal(bundle.plan.anchors.filter(anchor=>anchor.kind==='skills').length,3);
 assert.equal((await s.internal(retry.id+'/layout-plan','GET',s.task.leaseToken)).status,409);
 assert.deepEqual(await(await s.internal(retry.id+'/layout-plan','GET',retry.leaseToken)).json(),bundle);
});
