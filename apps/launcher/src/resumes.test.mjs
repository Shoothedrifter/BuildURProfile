import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, statSync, writeFileSync, utimesSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTestDatabase as openDatabase } from "./postgres-test-db.mjs";
import { createRequestHandler, dispatchWebRequest } from '../../web/src/server/http.mjs';
import { createPaymentService } from '../../web/src/server/service.mjs';

import { emptyParseWarnings, nativeResumeSource } from './test-fixtures/resume-v8.mjs';
import { pdf } from './test-fixtures/resume-pdf.mjs';
import { mergeEmptyDraft, overwriteDraft, reconcileCandidateSource } from '../../../packages/storage/src/resumes/candidates.mjs';
import {
 normalizeResumeDraft, projectConfirmedResumeV3, selectSiteIdentityFacts, validateResumeDraftV2
} from '../../../packages/contracts/src/resume-draft.ts';
async function setup(t) {
 const root=mkdtempSync(join(tmpdir(),'resume-test-')),db=await openDatabase();let time=Date.now();
 t.after(async ()=>{await db.close();rmSync(root,{recursive:true,force:true});});
 const {createResumeRepository}=await import('../../../packages/storage/src/resumes/repository.mjs');
 const repo=createResumeRepository({db,root,now:()=>time});
 const service=createPaymentService(db,{paymentConfig:null,resumeQueue:repo.queue,now:()=>time});
 const handler=createRequestHandler({db,service,resumeRepository:repo,secret:Buffer.alloc(32,7)});
 const session=await dispatchWebRequest(new Request('http://test/api/session'),handler);
 const cookie=session.headers.get('set-cookie').split(';')[0],csrf=(await session.json()).csrfToken;
 const request=(path,method='GET',body,extra={})=>dispatchWebRequest(new Request('http://test/api/resumes/'+path,{method,headers:{cookie,'x-csrf-token':csrf,'content-type':'application/pdf','x-file-name':'fixture.pdf',...extra},...(body?{body}: {})}),handler);
 const projectRequest=(path='',method='GET',body,headers={})=>dispatchWebRequest(new Request('http://test/api/projects'+path,{
  method,headers:{cookie,'x-csrf-token':csrf,'content-type':'application/json',...headers},
  ...(body ? {body:JSON.stringify(body)} : {})
 }),handler);
 return {root,db,repo,request,projectRequest,handler,advance:(ms=30*86400000)=>{time+=ms;}};
}
async function readyResume(t, configureDraft = () => {}) {
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const parsed=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'history'}))).json();
 const task=await s.repo.queue.lease('worker');
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 Object.assign(source,{fileId:file.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:file.fileId,resumeId:parsed.resumeId,revision:1});
 for(const section of draft.sections)for(const item of section.items)item.included=false;
 configureDraft(draft);
 await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings);
 return {...s,resumeId:parsed.resumeId};
}

test('a saved seven-page draft stays readable and editable while reparsing honors the six-page limit', async t => {
 const s = await readyResume(t);
 await s.db.prepare('UPDATE resume_files SET page_count=7').run();
 const read = await s.request(s.resumeId);
 assert.equal(read.status, 200);
 const { draft } = await read.json();
 const saved = await s.request(s.resumeId, 'PATCH', JSON.stringify({ revision:draft.revision, draft }));
 assert.equal(saved.status, 200);
 const current = (await saved.json()).draft;
 const reparse = await s.request(s.resumeId + '/reparse-candidates', 'POST', JSON.stringify({
  mode:'overwrite', expectedRevision:current.revision, idempotencyKey:'over-page-limit'
 }));
 assert.equal(reparse.status, 400);
 assert.equal((await reparse.json()).errorCode, 'PDF_PAGE_LIMIT');
 assert.equal((await s.request(s.resumeId)).status, 200);
});

test('first completion shows nonempty modules and later saves keep the chosen order and visibility', async t => {
 const s = await readyResume(t, draft => {
  const basic = draft.sections.find(section => section.kind === 'basicInfo');
  const [item] = basic.items.splice(0);
  const projects = draft.sections.find(section => section.kind === 'projects');
  const awards = draft.sections.find(section => section.kind === 'awards');
  projects.items = [{ ...item, itemId: 'project_one', facts: [] }, { ...item, itemId: 'project_two', order: 1, facts: [] }];
  projects.visible = false;
  awards.items = [{ ...item, itemId: 'award_one', facts: [] }];
  [awards.order, projects.order] = [projects.order, awards.order];
  draft.sections.reverse();
 });
 const stored = (await (await s.request(s.resumeId)).json()).draft;
 assert.deepEqual(stored.sections.map(section => section.kind), [
  'basicInfo', 'awards', 'projects', 'jobIntent', 'selfEvaluation', 'education', 'workExperience', 'campusExperience', 'skills', 'other'
 ]);
 assert.deepEqual(stored.sections.map(section => section.order), stored.sections.map((_, index) => index));
 assert.deepEqual(stored.sections[0].items, []);
 assert.deepEqual(stored.sections.slice(1).map(section => section.visible), [true, true, false, false, false, false, false, false, false]);
 assert.deepEqual(stored.sections[2].items.map(item => item.itemId), ['project_one', 'project_two']);
 const [basic] = stored.sections;
 const other = stored.sections.find(section => section.kind === 'other');
 [basic.order, other.order] = [other.order, basic.order];
 stored.sections[2].visible = false;
 const update = await s.request(s.resumeId, 'PATCH', JSON.stringify({ revision: stored.revision, draft: stored }));
 assert.equal(update.status, 200);
 const reopened = (await (await s.request(s.resumeId)).json()).draft;
 assert.equal(reopened.sections.find(section => section.order === 0).kind, 'other');
 assert.equal(reopened.sections.find(section => section.kind === 'projects').order, 2);
 assert.equal(reopened.sections.find(section => section.kind === 'projects').visible, false);
});

test('linked project saves use the shared resume and roll back on project conflicts', async t => {
 const s = await readyResume(t, draft => {
  const education = draft.sections.find(section => section.kind === 'education');
  const original = draft.sections[0].items[0];
  education.items = [{ ...original, itemId: 'linked_education', title: '测试教育条目', facts: [] }];
 });
 const config = JSON.parse(readFileSync('apps/web/src/demo/config.json','utf8'));
 const created = await s.projectRequest('', 'POST', { config, resumeId: s.resumeId });
 assert.equal(created.status, 201);
 const project = await created.json();
 const path = '/' + project.id;
 const read = async () => (await (await s.request(s.resumeId)).json()).draft;
 const name = draft => draft.sections[0].items.flatMap(item => item.facts).find(fact => fact.key === 'name');

 const fromEditor = await read();
 name(fromEditor).value = '第二步姓名';
 const uploaded = await s.request(s.resumeId + '/images', 'POST', png1x1, { 'content-type': 'image/png' });
 assert.equal(uploaded.status, 201);
 const { imageId } = await uploaded.json();
 fromEditor.sections.find(section => section.kind === 'education').items[0].supplements = {
  text: '第二步补充', links: [], images: [{ imageId, caption: '随后加入的图片' }]
 };
 const savedEditor = await s.request(s.resumeId, 'PATCH', JSON.stringify({ revision: fromEditor.revision, draft: fromEditor }));
 assert.equal(savedEditor.status, 200);
 const synced = await s.projectRequest(path, 'PUT', { config, revision: project.revision, resumeEdit: { revision: 2 } });
 assert.equal(synced.status, 200);
 const snapshot = await synced.json();
 assert.equal(snapshot.config.content.profile.name, '第二步姓名');
 assert.equal(snapshot.draft.revision, 2);
 const linkedImage = await s.db.prepare('SELECT media_id FROM project_media WHERE project_id=?').get(project.id);
 assert.equal(linkedImage.media_id, imageId);
 const download = await s.projectRequest(path + '/export', 'POST');
 assert.equal(download.status, 200);
 assert.ok((await download.json()).url.includes('/api/downloads/'));
 assert.equal((await read()).revision, 2);

 const fromResult = await read();
 name(fromResult).value = '第四步姓名';
 const edit = { revision: fromResult.revision, draft: fromResult };
 assert.equal((await s.projectRequest(path, 'PUT', { config, revision: project.revision, resumeEdit: edit })).status, 409);
 assert.equal(name(await read()).value, '第二步姓名');
 assert.equal((await s.projectRequest(path, 'PUT', { config, revision: snapshot.revision })).status, 409);
 assert.equal((await s.projectRequest(path, 'PUT', { config, revision: snapshot.revision, resumeEdit: edit }, { 'x-csrf-token': '' })).status, 403);
 const saved = await s.projectRequest(path, 'PUT', { config, revision: snapshot.revision, resumeEdit: edit });
 assert.equal(saved.status, 200);
 const updated = await saved.json();
 assert.equal(name(await read()).value, '第四步姓名');
 assert.equal(updated.config.content.profile.name, '第四步姓名');
 assert.equal(updated.draft.revision, 3);
 assert.equal((await s.projectRequest(path, 'PUT', { config, revision: updated.revision, resumeEdit: edit })).status, 409);

 const invalid = await read();
 name(invalid).value = '';
 const rejected = await s.projectRequest(path, 'PUT', { config, revision: updated.revision, resumeEdit: { revision: 3, draft: invalid } });
 assert.equal(rejected.status, 400);
 assert.equal((await read()).revision, 3);
 assert.equal((await (await s.projectRequest(path)).json()).config.content.profile.name, '第四步姓名');

 s.advance();
 const expired = await (await s.projectRequest(path)).json();
 assert.equal(expired.resumeId, undefined);
 assert.equal((await s.projectRequest(path, 'PUT', { config, revision: expired.revision })).status, 200);
});

test('resume history is bounded, owner-only and restoring creates a new revision',async t=>{
 const s=await readyResume(t),first=await(await s.request(s.resumeId)).json();
 assert.match(first.cacheScope,/^[0-9a-f-]{36}$/);
 assert.equal((await(await s.request(s.resumeId)).json()).cacheScope,first.cacheScope);
 let draft=first.draft;
 for(let index=0;index<12;index++){
  draft.sections[0].items[0].title=`编辑 ${index}`;
  draft=(await(await s.request(s.resumeId,'PATCH',JSON.stringify({revision:draft.revision,draft}))).json()).draft;
 }
 const versions=await(await s.request(s.resumeId+'/versions')).json();
 assert.equal(versions.versions.length,11);
 assert.deepEqual(versions.versions.map(v=>v.revision),[13,12,11,10,9,8,7,6,5,4,3]);
 assert.equal((await s.request(s.resumeId+'/versions/2')).status,404);
 const snapshot=await(await s.request(s.resumeId+'/versions/3')).json();
 assert.equal(snapshot.draft.sections[0].items[0].title,'编辑 1');
 const restored=await s.request(s.resumeId+'/restore','POST',JSON.stringify({expectedRevision:13,targetRevision:3}),{'content-type':'application/json'});
 assert.equal(restored.status,200);
 const body=await restored.json();assert.equal(body.revision,14);assert.equal(body.draft.sections[0].items[0].title,'编辑 1');
 assert.equal((await s.request(s.resumeId+'/restore','POST',JSON.stringify({expectedRevision:13,targetRevision:3}),{'content-type':'application/json'})).status,409);
 const other=await dispatchWebRequest(new Request('http://test/api/session'),s.handler);
 const foreign={cookie:other.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await other.json()).csrfToken};
 assert.equal((await s.request(s.resumeId+'/versions','GET',null,foreign)).status,404);
 assert.equal((await s.request(s.resumeId+'/restore','POST',JSON.stringify({expectedRevision:14,targetRevision:3}),{'content-type':'application/json',...foreign})).status,404);
 await s.request(s.resumeId,'DELETE');
 assert.equal((await s.db.prepare('SELECT count(*) n FROM resume_versions').get()).n,0);
});

test('history keeps referenced images until old revisions are trimmed',async t=>{
 const s=await readyResume(t),upload=await s.request(s.resumeId+'/images','POST',png1x1,{'content-type':'image/png'});
 const {imageId}=await upload.json();let draft=(await(await s.request(s.resumeId)).json()).draft;
 draft.sections[0].items[0].supplements={text:'',links:[],images:[{imageId,caption:'历史图片'}]};
 draft=(await(await s.request(s.resumeId,'PATCH',JSON.stringify({revision:1,draft}))).json()).draft;
 draft.sections[0].items[0].supplements.images=[];
 draft=(await(await s.request(s.resumeId,'PATCH',JSON.stringify({revision:2,draft}))).json()).draft;
 assert.equal((await s.request(s.resumeId+'/images/'+imageId)).status,200);
 assert.equal((await s.request(s.resumeId+'/images/'+imageId,'DELETE')).status,409);
 assert.equal((await(await s.request(s.resumeId+'/images')).json()).images.some(image=>image.imageId===imageId),false);
 for(let index=0;index<10;index++){
  draft.sections[0].items[0].title=`裁剪 ${index}`;
  draft=(await(await s.request(s.resumeId,'PATCH',JSON.stringify({revision:draft.revision,draft}))).json()).draft;
 }
 assert.equal((await s.request(s.resumeId+'/images/'+imageId)).status,404);
});

test('reparse candidate keeps current draft live and applies only after revision review',async t=>{
 const s=await readyResume(t),before=await(await s.request(s.resumeId)).json();
 const start=()=>s.request(s.resumeId+'/reparse-candidates','POST',JSON.stringify({expectedRevision:1,mode:'overwrite',idempotencyKey:'candidate-one'}),{'content-type':'application/json'});
 const created=await start();assert.equal(created.status,202);const candidate=await created.json();
 assert.equal((await(await start()).json()).taskId,candidate.taskId);
 assert.equal((await(await s.request(s.resumeId+'/status')).json()).status,'SUCCEEDED');
 const task=await s.repo.queue.lease('candidate-worker');assert.equal(task.id,candidate.taskId);
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(before.draft.fileId);
 Object.assign(source,{fileId:before.draft.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:before.draft.fileId,resumeId:s.resumeId,revision:1});
 for(const section of draft.sections)for(const item of section.items)item.included=false;
 draft.sections[0].items[0].title='新解析标题';
 draft.sections.find(section => section.kind === 'projects').items = [
  {...draft.sections[0].items[0], itemId:'candidate_order_project', facts:[]}
 ];
 draft.sections.find(section => section.kind === 'projects').visible = false;
 await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings);
 assert.equal((await(await s.request(s.resumeId)).json()).draft.sections[0].items[0].title,before.draft.sections[0].items[0].title);
 const status=await(await s.request(s.resumeId+'/reparse-candidates/'+candidate.taskId)).json();
 assert.equal(status.status,'SUCCEEDED');assert.equal(status.mode,'overwrite');
 const applied=await s.request(s.resumeId+'/reparse-candidates/'+candidate.taskId+'/apply','POST',JSON.stringify({expectedRevision:1}),{'content-type':'application/json'});
 assert.equal(applied.status,200);
 const appliedDraft = await applied.json();
 assert.equal(appliedDraft.revision,2);
 assert.equal(appliedDraft.draft.sections.find(section => section.kind === 'projects').order,5);
 assert.equal(appliedDraft.draft.sections.find(section => section.kind === 'projects').visible,false);
 assert.equal((await(await s.request(s.resumeId)).json()).draft.sections[0].items[0].title,'新解析标题');
 assert.equal((await(await s.request(s.resumeId+'/reparse-candidates/'+candidate.taskId+'/apply','POST',JSON.stringify({expectedRevision:1}),{'content-type':'application/json'})).json()).revision,2);
 assert.equal((await(await s.request(s.resumeId+'/versions')).json()).versions.length,2);
});

test('reparse candidates select the identity facts too, so an overwrite keeps the default',async t=>{
 const s=await readyResume(t),before=await(await s.request(s.resumeId)).json();
 const created=await(await s.request(s.resumeId+'/reparse-candidates','POST',JSON.stringify({expectedRevision:1,mode:'overwrite',idempotencyKey:'candidate-identity'}),{'content-type':'application/json'})).json();
 const task=await s.repo.queue.lease('candidate-worker');
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(before.draft.fileId);
 Object.assign(source,{fileId:before.draft.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:before.draft.fileId,resumeId:s.resumeId,revision:1});
 for(const section of draft.sections)for(const item of section.items){item.included=false;for(const fact of item.facts)fact.included=false;}
 await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings);
 const applied=await s.request(s.resumeId+'/reparse-candidates/'+created.taskId+'/apply','POST',JSON.stringify({expectedRevision:1}),{'content-type':'application/json'});
 assert.equal(applied.status,200);
 assert.deepEqual((await applied.json()).draft.sections[0].items[0].facts.map(fact=>[fact.key,fact.included]),[['name',true],['email',true],['phone',true]]);
});

test('reparse candidate conflicts after concurrent edit and failed task leaves current draft intact',async t=>{
 const s=await readyResume(t),base=(await(await s.request(s.resumeId)).json()).draft;
 const created=await(await s.request(s.resumeId+'/reparse-candidates','POST',JSON.stringify({expectedRevision:1,mode:'fillEmpty',idempotencyKey:'candidate-two'}),{'content-type':'application/json'})).json();
 base.sections[0].items[0].title='并发编辑';
 await s.request(s.resumeId,'PATCH',JSON.stringify({revision:1,draft:base}));
 const task=await s.repo.queue.lease('worker');await s.repo.queue.fail(task.id,task.leaseToken,'PARSE_FAILED',false);
 assert.equal((await(await s.request(s.resumeId+'/status')).json()).status,'SUCCEEDED');
 assert.equal((await(await s.request(s.resumeId+'/reparse-candidates/'+created.taskId)).json()).status,'FAILED');
 assert.equal((await s.request(s.resumeId+'/reparse-candidates/'+created.taskId+'/apply','POST',JSON.stringify({expectedRevision:1}),{'content-type':'application/json'})).status,409);
 assert.equal((await(await s.request(s.resumeId)).json()).draft.sections[0].items[0].title,'并发编辑');
});

test('fill-empty protects edited fields and deleted source entries while preserving order and assets',()=>{
 const current=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 current.version='resume-draft-v2';
 for(const section of current.sections)for(const item of section.items)item.editedFields=[];
 current.sections[0].items[0].title='用户标题';
 current.sections[0].items[0].details='';
 current.sections[0].items[0].editedFields=['title','fact:phone'];
 current.sections[0].items[0].facts[2].value='';
 current.sections[0].items[0].supplements={text:'手写补充',links:[],images:[{imageId:'image_saved',caption:''}]};
 current.sections[0].order=9;current.sections[9].order=0;
 const candidate=structuredClone(current);
 candidate.sections[0].items[0].title='模型标题';candidate.sections[0].items[0].details='模型正文';
 candidate.sections[0].items[0].facts[2].value='模型电话';
 candidate.sections[0].items[0].supplements={text:'',links:[],images:[]};
 candidate.sections[0].order=0;candidate.sections[9].order=9;
 candidate.sections[5].items=[{...candidate.sections[0].items[0],itemId:'new_project',order:0,
   sourceBlockIds:['block_2'],title:'新项目',details:'新正文',facts:[],editedFields:[]}];
 const filled=mergeEmptyDraft(current,candidate,new Set());
 assert.equal(filled.sections[0].order,9);
 assert.equal(filled.sections[0].items[0].itemId,'item_basic');
 assert.equal(filled.sections[0].items[0].title,'用户标题');
 assert.equal(filled.sections[0].items[0].details,'模型正文');
 assert.equal(filled.sections[0].items[0].facts[2].value,'');
 assert.equal(filled.sections[0].items[0].supplements.text,'手写补充');
 assert.equal(filled.sections[5].items[0].needsReview,true);
 assert.equal(filled.sections[5].items[0].included,false);
 assert.equal(mergeEmptyDraft(current,candidate,new Set(['block_2'])).sections[5].items.length,0);
 current.sections[5].visible=false;current.sections[5].items=[];
 const ocrFilled=mergeEmptyDraft(current,candidate,new Set(),true);
 assert.equal(ocrFilled.sections[5].visible,false);
 assert.equal(ocrFilled.sections[5].items[0].title,'新项目');
 assert.equal(ocrFilled.sections[5].items[0].needsReview,true);
 assert.equal(mergeEmptyDraft(current,candidate,new Set()).sections[5].items.length,0);
 const replaced=overwriteDraft(current,candidate);
 assert.equal(replaced.sections[0].items[0].itemId,'item_basic');
 assert.equal(replaced.sections[0].items[0].title,'模型标题');
 assert.equal(replaced.sections[0].order,0);
 const split=structuredClone(current);
 split.sections[5].items=[{...candidate.sections[5].items[0],itemId:'split-first'},
  {...candidate.sections[5].items[0],itemId:'split-second',order:1}];
 const two=structuredClone(candidate);
 two.sections[5].items=[{...candidate.sections[5].items[0],itemId:'candidate-one'},
  {...candidate.sections[5].items[0],itemId:'candidate-two',order:1}];
 const overwritten=overwriteDraft(split,two);
 assert.deepEqual(overwritten.sections[5].items.map(item=>item.itemId),['split-first','split-second']);
 const reordered=structuredClone(two);
 reordered.sections[5].items=[{...two.sections[5].items[0],itemId:'split-first',sourceBlockIds:['new-block']},
  {...two.sections[5].items[1],itemId:'candidate-matched',order:1}];
 const reserved=overwriteDraft(split,reordered).sections[5].items;
 assert.notEqual(reserved[0].itemId,'split-first');
 assert.equal(reserved[1].itemId,'split-first');
});

test('fill-empty fills sourceText from candidates, protects edited markers and overwrite carries it',()=>{
 const current=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 current.version='resume-draft-v2';
 for(const section of current.sections)for(const item of section.items)item.editedFields=[];
 current.sections[0].items[0].sourceText='';
 const candidate=structuredClone(current);
 candidate.sections[0].items[0].sourceText='候选原文';
 const filled=mergeEmptyDraft(current,candidate,new Set());
 assert.equal(filled.sections[0].items[0].sourceText,'候选原文');
 assert.equal(filled.sections[0].items[0].needsReview,true);
 current.sections[0].items[0].editedFields=['sourceText'];
 assert.equal(mergeEmptyDraft(current,candidate,new Set()).sections[0].items[0].sourceText,'');
 current.sections[0].items[0].editedFields=[];
 current.sections[0].items[0].sourceText=null;
 assert.equal(mergeEmptyDraft(current,candidate,new Set()).sections[0].items[0].sourceText,'候选原文');
 assert.equal(overwriteDraft(current,candidate).sections[0].items[0].sourceText,'候选原文');
});

test('reparse keeps explicit cleared highlights and demotes confirmed values on evidence changes', () => {
 const current = JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 current.version = 'resume-draft-v2';
 for (const section of current.sections) for (const item of section.items) item.editedFields = [];
 const section = current.sections.find(entry => entry.kind === 'awards');
 section.visible = true;
 section.items = [{ ...current.sections[0].items[0], itemId: 'awards-one', facts: [],
   presentationHighlights: [], editedFields: ['presentationHighlights'] }];
 const candidate = structuredClone(current);
 const incoming = candidate.sections.find(entry => entry.kind === 'awards').items[0];
 const evidence = incoming.sourceBlockIds[0];
 const highlight = { id: 'total', type: 'award-total', label: '奖项', value: '10', unit: '项',
   selected: false, origin: 'source', sourceBlockId: evidence };
 incoming.presentationHighlights = [highlight];
 const rows = draft => draft.sections.find(entry => entry.kind === 'awards').items[0].presentationHighlights;
 assert.deepEqual(rows(mergeEmptyDraft(current, candidate)), []);
 assert.deepEqual(rows(overwriteDraft(current, candidate)), []);
 section.items[0].presentationHighlights = [{ ...highlight, selected: true }];
 assert.equal(rows(overwriteDraft(current, candidate))[0].selected, true);
 incoming.sourceBlockIds.push('new-evidence');
 assert.equal(rows(overwriteDraft(current, candidate))[0].selected, false);
});

test('fill-empty merge selects a newly found contact fact and keeps the existing choices', () => {
 const current=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 current.version='resume-draft-v2';
 for(const section of current.sections)for(const item of section.items)item.editedFields=[];
 // 作者当前的选择原样保留：没勾的姓名与邮箱不会被偷偷勾上
 current.sections[0].items[0].facts=[{key:'name',label:'name',value:'合成用户',included:false},
   {key:'email',label:'email',value:'synthetic@example.test',included:false}];
 current.sections[0].items[0].editedFields=['fact:name','fact:email'];
 const candidate=structuredClone(current);
 candidate.sections[0].items[0].facts=[...structuredClone(current.sections[0].items[0].facts),
   {key:'phone',label:'phone',value:'新解析出的电话',included:false},{key:'age',label:'年龄',value:'30',included:false}];
 const merged=mergeEmptyDraft(current,candidate).sections[0].items[0].facts;
 assert.deepEqual(merged.map(fact=>[fact.key,fact.included]),[['name',false],['email',false],['phone',true],['age',false]]);
});

for (const firstCanonical of [false,true]) for (const edited of [false,true]) {
 test(`fill-empty preserves an unchecked phone across ${firstCanonical?'split to joined':'joined to split'} evidence (${edited?'edited':'normalized v1'})`, () => {
  const current = normalizeResumeDraft(JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json')));
  const legacySource = JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json'));
  const basic = current.sections[0], original = basic.items[0];
  original.facts[2].value = '13800000000';
  const splitBlocks = original.facts.map((fact, i) => ({
   ...legacySource.blocks[0], blockId: `split_${i}`, readingOrder: i, text: fact.label+'：'+fact.value,
   sourceType: 'pdf', ocrConfidence: null
  }));
  legacySource.blocks[0].text = splitBlocks.map(block => block.text).join(' ');
  const canonicalView = {...legacySource, version:'resume-source-v2', extractionVersion:'pdf-layout-v2', blocks:splitBlocks};
  const splitItems = original.facts.map((fact,i) => ({
   ...structuredClone(original), order:i, itemId:`split_item_${i}`, sourceBlockIds:[splitBlocks[i].blockId],
   facts:[{...fact}]
  }));
  const candidate = structuredClone(current);
  if (firstCanonical) basic.items = splitItems;
  else candidate.sections[0].items = splitItems;
  if (edited) basic.items.find(item => item.facts.some(fact => fact.key==='phone')).editedFields = ['fact:phone'];
  assert.ok(!JSON.stringify(projectConfirmedResumeV3(current)).includes('13800000000'));
  const reconciled = reconcileCandidateSource(
   firstCanonical ? canonicalView : legacySource, firstCanonical ? legacySource : canonicalView,
   selectSiteIdentityFacts(candidate), '11111111-1111-4111-8111-111111111111'
  );
  const merged = validateResumeDraftV2(mergeEmptyDraft(current,reconciled.draft), reconciled.source);
  const phones = merged.sections[0].items.flatMap(item => item.facts).filter(fact => fact.key==='phone');
  const projected = projectConfirmedResumeV3(merged);
  assert.ok(!JSON.stringify(projected).includes('13800000000'));
  assert.ok(phones.length && phones.every(fact => !fact.included));
  assert.equal(projected.profile.email, 'synthetic@example.test');
 });
}

test('fill-empty candidate matches stable source, adds reviewed item and never changes edited text',async t=>{
 const s=await readyResume(t),current=(await(await s.request(s.resumeId)).json()).draft;
 current.sections.find(section => section.kind === 'projects').visible = true;
 current.sections[0].items[0].title='人工标题';
 current.sections[0].items[0].editedFields=['title'];
 current.sections[0].items[0].details='';
 const saved=await(await s.request(s.resumeId,'PATCH',JSON.stringify({revision:1,draft:current}))).json();
 const created=await(await s.request(s.resumeId+'/reparse-candidates','POST',JSON.stringify({expectedRevision:2,mode:'fillEmpty',idempotencyKey:'candidate-fill'}),{'content-type':'application/json'})).json();
 const task=await s.repo.queue.lease('worker');
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(current.fileId);
 Object.assign(source,{fileId:current.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 source.blocks.push({...source.blocks[0],blockId:'block_2',readingOrder:1,text:'new project'});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:current.fileId,resumeId:s.resumeId,revision:1});
 for(const section of draft.sections)for(const item of section.items)item.included=false;
 draft.sections[0].items[0].title='模型标题';draft.sections[0].items[0].details='模型正文';
 draft.sections[5].items=[{...structuredClone(draft.sections[0].items[0]),itemId:'candidate_project',order:0,
   sourceBlockIds:['block_2'],title:'新项目',details:'新内容',facts:[],needsReview:false}];
 await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings);
 const applied=await s.request(s.resumeId+'/reparse-candidates/'+created.taskId+'/apply','POST',JSON.stringify({expectedRevision:2}),{'content-type':'application/json'});
 assert.equal(applied.status,200);
 const merged=(await applied.json()).draft;
 assert.equal(merged.revision,3);
 assert.equal(merged.sections[0].items[0].itemId,saved.draft.sections[0].items[0].itemId);
 assert.equal(merged.sections[0].items[0].title,'人工标题');
 assert.equal(merged.sections[0].items[0].details,'模型正文');
 assert.equal(merged.sections[5].items[0].needsReview,true);
 assert.equal(merged.sections[5].items[0].included,false);
 assert.equal(merged.sections[5].visible,true);
 assert.equal((await(await s.request(s.resumeId+'/status')).json()).status,'SUCCEEDED');
});

test('candidate completion after an edit is discarded without touching the current resume',async t=>{
 const s=await readyResume(t),base=(await(await s.request(s.resumeId)).json()).draft;
 const created=await(await s.request(s.resumeId+'/reparse-candidates','POST',JSON.stringify({expectedRevision:1,mode:'overwrite',idempotencyKey:'stale-complete'}),{'content-type':'application/json'})).json();
 const task=await s.repo.queue.lease('worker');
 base.sections[0].items[0].title='新的人工作业';
 await s.request(s.resumeId,'PATCH',JSON.stringify({revision:1,draft:base}));
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(base.fileId);
 Object.assign(source,{fileId:base.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:base.fileId,resumeId:s.resumeId,revision:1});
 for(const section of draft.sections)for(const item of section.items)item.included=false;
 await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings);
 const candidate=await(await s.request(s.resumeId+'/reparse-candidates/'+created.taskId)).json();
 assert.equal(candidate.status,'FAILED');assert.equal(candidate.errorCode,'REVISION_CONFLICT');
 assert.equal((await(await s.request(s.resumeId)).json()).draft.sections[0].items[0].title,'新的人工作业');
});
test('upload retains one private PDF, source remains after parse, ownership and deletion enforced',async t=>{
 const s=await setup(t),r=await s.request('upload','POST',pdf());assert.equal(r.status,201);const file=await r.json();
 assert.equal(file.pageCount,1);assert.equal(readdirSync(s.root).length,1);assert.equal(statSync(s.root).mode&0o777,0o700);assert.equal(statSync(join(s.root,readdirSync(s.root)[0])).mode&0o777,0o600);
 const owner=(await s.db.prepare('SELECT owner_session_id FROM resume_files WHERE id=?').get(file.fileId)).owner_session_id;
 await s.db.prepare("INSERT INTO resumes(id,file_id,owner_session_id,status,draft_json,created_at,updated_at) VALUES('resume1',?,?,'SUCCEEDED','{}',0,0)").run(file.fileId,owner);
 assert.equal((await s.request('files/'+file.fileId,'DELETE')).status,409);
 const source=await s.request('resume1/source');assert.equal(source.status,200);assert.equal(source.headers.get('cache-control'),'no-store');assert.equal(source.headers.get('x-content-type-options'),'nosniff');assert.deepEqual(Buffer.from(await source.arrayBuffer()),pdf());
 const other=await dispatchWebRequest(new Request('http://test/api/session'),s.handler);const stolen=await s.request('resume1/source','GET',null,{cookie:other.headers.get('set-cookie').split(';')[0]});assert.equal(stolen.status,404);
 const otherCsrf=(await other.json()).csrfToken;assert.equal((await s.request('resume1','DELETE',null,{cookie:other.headers.get('set-cookie').split(';')[0],'x-csrf-token':otherCsrf})).status,404);
 await s.db.prepare("INSERT INTO resume_blocks(resume_id,block_id,block_json) VALUES('resume1','b1','{}')").run();
 assert.equal((await s.request('resume1','DELETE')).status,200);assert.equal((await s.request('resume1','DELETE')).status,200);assert.equal((await s.request('resume1/source')).status,404);assert.equal(readdirSync(s.root).length,0);assert.equal((await s.db.prepare('SELECT count(*) AS count FROM resume_blocks').get()).count,0);assert.equal(await s.db.prepare('SELECT draft_json FROM resumes WHERE id=?').get('resume1'),undefined);
});
test('upload rejects invalid type, malformed, oversized, empty text and page limit without orphan files',async t=>{
 const s=await setup(t);
 for(const [data,headers,code] of [[pdf(),{'x-file-name':'x.txt'},'FILE_TYPE_INVALID'],[pdf(),{'content-type':'text/plain'},'FILE_TYPE_INVALID'],[Buffer.from('bad'),{},'FILE_TYPE_INVALID'],[Buffer.from('%PDF-invalid'),{},'FILE_TYPE_INVALID'],[Buffer.alloc(10000001),{},'FILE_TOO_LARGE'],[pdf(7),{},'PDF_PAGE_LIMIT']]) {
  const r=await s.request('upload','POST',data,headers);assert.equal((await r.json()).errorCode,code);assert.equal(readdirSync(s.root).length,0);
 }
 for(const pages of [1,6])assert.equal((await s.request('upload','POST',pdf(pages))).status,201);
});
test('retention expires from upload and removes source and private drafts',async t=>{
 const s=await setup(t);const file=await(await s.request('upload','POST',pdf())).json();const row=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);assert.equal(row.expires_at-row.uploaded_at,30*86400000);
 await s.db.prepare("INSERT INTO resumes(id,file_id,owner_session_id,status,draft_json,created_at,updated_at) VALUES('expired',?,?,'SUCCEEDED','{}',0,0)").run(file.fileId,row.owner_session_id);s.advance();assert.equal((await s.request('expired/source')).status,410);assert.equal(readdirSync(s.root).length,0);assert.equal((await s.db.prepare('SELECT * FROM resumes').all()).length,0);
});
test('Next bridge rejects declared oversized upload before reading body',async()=>{
 let read=false;const request={url:'http://test/api/resumes/upload',method:'POST',headers:new Headers({'content-length':'10000001'}),arrayBuffer(){read=true;throw Error('must not read');}};
 const response=await dispatchWebRequest(request,()=>{throw Error('must not dispatch');});assert.equal(response.status,413);assert.equal(read,false);
});

const encryptedPdf=Buffer.from("JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPGFiNjNkODIxMTE+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKPj4KL01lZGlhQm94IFsgMC4wIDAuMCAyMDAgMjAwIF0KL1BhcmVudCAyIDAgUgo+PgplbmRvYmoKNSAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8MGU1MjI5MjVhM2U0ZTg3NGMzY2ZhY2JlZjUxMWE3M2FjNGVjMmJkODY1ZGNkM2Q0NjI3NjE0OTE3YWJmZDdlND4KL1UgPDk1N2M0M2M2NTcyYmU3ZjM2ZTE2YWVmMzJiYTBlZGI4MjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI2MSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDYKL1Jvb3QgMyAwIFIKL0luZm8gMSAwIFIKL0lEIFsgPDM1Mzk2MzMyMzA2MjYyNjE2NTYzMzgzMjY1MzE2MjM1NjMzNjMzNjM2MTYyNjU2NjM1NjE2NjYxNjU2NjMxMzE+IDwzNTM5NjMzMjMwNjI2MjYxNjU2MzM4MzI2NTMxNjIzNTYzMzYzMzYzNjE2MjY1NjYzNTYxNjY2MTY1NjYzMTMxPiBdCi9FbmNyeXB0IDUgMCBSCj4+CnN0YXJ0eHJlZgo0NzYKJSVFT0YK","base64");
test('encrypted PDF rejected, exact byte limit accepted, database failure leaves no orphan',async t=>{
 const s=await setup(t);
 assert.equal((await(await s.request('upload','POST',encryptedPdf)).json()).errorCode,'PDF_ENCRYPTED');
 const padded=Buffer.concat([pdf(),Buffer.alloc(10000000-pdf().length,32)]);
 assert.equal((await s.request('upload','POST',padded)).status,201);
 await s.db.exec("CREATE FUNCTION fail_resume_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END; $$; CREATE TRIGGER fail_resume_insert BEFORE INSERT ON resume_files FOR EACH ROW EXECUTE FUNCTION fail_resume_insert()");
 const before=readdirSync(s.root);assert.equal((await(await s.request('upload','POST',pdf())).json()).errorCode,'UPLOAD_FAILED');assert.deepEqual(readdirSync(s.root),before);
});
test('Next upload bridge counts a trailing-slash streamed body without Content-Length',async t=>{
 const s=await setup(t);const session=await dispatchWebRequest(new Request('http://test/api/session'),s.handler);const csrf=(await session.json()).csrfToken;
 const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array(6000000));c.enqueue(new Uint8Array(4000001));c.close();}});
 const request=new Request('http://test/api/resumes/upload/',{method:'POST',body:stream,duplex:'half',headers:{cookie:session.headers.get('set-cookie').split(';')[0],'x-csrf-token':csrf,'content-type':'application/pdf','x-file-name':'fixture.pdf'}});
 request.arrayBuffer=()=>{throw Error('unbounded read');};const response=await dispatchWebRequest(request,s.handler);assert.equal(response.status,413);assert.equal((await response.json()).errorCode,'FILE_TOO_LARGE');assert.equal(readdirSync(s.root).length,0);
});

test("empty-password encryption is still rejected as encrypted",async t=>{const s=await setup(t);const r=await s.request("upload","POST",Buffer.from("JVBERi0xLjMKJeLjz9MKMSAwIG9iago8PAovUHJvZHVjZXIgPDBkN2NmNWYxMmU+Cj4+CmVuZG9iagoyIDAgb2JqCjw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDQgMCBSIF0KPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL0NhdGFsb2cKL1BhZ2VzIDIgMCBSCj4+CmVuZG9iago0IDAgb2JqCjw8Ci9UeXBlIC9QYWdlCi9SZXNvdXJjZXMgPDwKPj4KL01lZGlhQm94IFsgMC4wIDAuMCAyMDAgMjAwIF0KL1BhcmVudCAyIDAgUgo+PgplbmRvYmoKNSAwIG9iago8PAovViAyCi9SIDMKL0xlbmd0aCAxMjgKL1AgNDI5NDk2NzI5MgovRmlsdGVyIC9TdGFuZGFyZAovTyA8MzY0NTFiZDM5ZDc1M2I3YzFkMTA5MjJjMjhlNjY2NWFhNGYzMzUzZmIwMzQ4YjUzNjg5M2UzYjFkYjVjNTc5Yj4KL1UgPGJkNTAwMjVlMzJjNWMwNTRhMmQ5YzgwMDM5ODA2NGI3MjhiZjRlNWU0ZTc1OGE0MTY0MDA0ZTU2ZmZmYTAxMDg+Cj4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMTUgMDAwMDAgbiAKMDAwMDAwMDA1OSAwMDAwMCBuIAowMDAwMDAwMTE4IDAwMDAwIG4gCjAwMDAwMDAxNjcgMDAwMDAgbiAKMDAwMDAwMDI2MSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDYKL1Jvb3QgMyAwIFIKL0luZm8gMSAwIFIKL0lEIFsgPDM1Mzk2MzMyMzA2MjYyNjE2NTYzMzgzMjY1MzE2MjM1NjMzNjMzNjM2MTYyNjU2NjM1NjE2NjYxNjU2NjMxMzE+IDwzNTM5NjMzMjMwNjI2MjYxNjU2MzM4MzI2NTMxNjIzNTYzMzYzMzYzNjE2MjY1NjYzNTYxNjY2MTY1NjYzMTMxPiBdCi9FbmNyeXB0IDUgMCBSCj4+CnN0YXJ0eHJlZgo0NzYKJSVFT0YK","base64"));assert.equal((await r.json()).errorCode,"PDF_ENCRYPTED");});

test('trailing slash uploads reject oversize before generic buffering',async()=>{
 let read=false;const request={url:'http://test/api/resumes/upload/',method:'POST',headers:new Headers({'content-length':'10000001'}),arrayBuffer(){read=true;throw Error('unbounded upload buffering');}};
 const response=await dispatchWebRequest(request,()=>{throw Error('must not dispatch');});assert.equal(response.status,413);assert.equal(read,false);
});
test('bounded cleanup reconciles stale crash PDF and temp orphans, preserving current and referenced files',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const orphan='11111111-1111-1111-1111-111111111111.pdf',temp='22222222-2222-2222-2222-222222222222.pdf.tmp',recent='33333333-3333-3333-3333-333333333333.pdf';
 for(const name of [orphan,temp,recent])writeFileSync(join(s.root,name),pdf());
 const stale=new Date(Date.now()-2*3600000);for(const name of [orphan,temp,file.fileId+'.pdf'])utimesSync(join(s.root,name),stale,stale);
 const before=readdirSync(s.root).length;await s.repo.cleanup(1);assert.ok(before-readdirSync(s.root).length<=1);
 for(let i=0;i<12;i++)await s.repo.cleanup(1);
 assert.deepEqual(readdirSync(s.root).sort(),[file.fileId+'.pdf',recent].sort());assert.equal((await s.repo.readFile((await s.db.prepare('SELECT owner_session_id FROM resume_files WHERE id=?').get(file.fileId)).owner_session_id,file.fileId)).length,pdf().length);
});
test('owner can cancel an upload before parse, with CSRF and ownership enforced',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const other=await dispatchWebRequest(new Request('http://test/api/session'),s.handler),csrf=(await other.json()).csrfToken;
 assert.equal((await s.request('files/'+file.fileId,'DELETE',null,{cookie:other.headers.get('set-cookie').split(';')[0],'x-csrf-token':csrf})).status,404);
 assert.equal((await s.request('files/'+file.fileId,'DELETE',null,{'x-csrf-token':'invalid'})).status,403);
 assert.equal((await s.request('files/'+file.fileId,'DELETE')).status,200);assert.equal((await s.request('files/'+file.fileId,'DELETE')).status,200);
 assert.equal(await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId),undefined);assert.equal(readdirSync(s.root).length,0);
});

test('parse queue is idempotent, session scoped, cancellable and retry keeps resume identity',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const parse=(key,id=file.fileId,extra={})=>s.request('parse','POST',JSON.stringify({fileId:id,idempotencyKey:key}),{'content-type':'application/json',...extra});
 assert.equal((await parse('key1',file.fileId,{'x-csrf-token':'bad'})).status,403);
 const first=await parse('key1');assert.equal(first.status,202);const a=await first.json();assert.equal(a.status,'QUEUED');
 assert.deepEqual(await(await parse('key1')).json(),a);
 assert.equal((await parse('key1','missing')).status,409);
 const restored=await s.request(a.resumeId+'/status');assert.equal(restored.status,200);assert.equal((await restored.json()).fileId,file.fileId);
 assert.equal((await s.request(a.resumeId)).status,409);
 assert.equal((await s.request(a.resumeId+'/cancel','POST','{}')).status,200);
 assert.equal((await(await s.request(a.resumeId+'/status')).json()).status,'CANCELLED');
 assert.equal((await(await parse('key2')).json()).resumeId,a.resumeId);
 const other=await dispatchWebRequest(new Request('http://test/api/session'),s.handler),otherCsrf=(await other.json()).csrfToken;
 const headers={cookie:other.headers.get('set-cookie').split(';')[0],'x-csrf-token':otherCsrf};
 assert.equal((await s.request(a.resumeId+'/status','GET',null,headers)).status,404);
 assert.equal((await parse('other',file.fileId,headers)).status,404);
});

test('private resume lease authenticates, reclaims, fences cancelled workers and never leaks PDF in task',async t=>{
 const s=await setup(t),token='r'.repeat(64);
 const handler=createRequestHandler({db:s.db,service:{},resumeRepository:s.repo,agentToken:token,secret:Buffer.alloc(32,7)});
 const internal=async(path,method='POST',body={},lease,auth=token)=>dispatchWebRequest(new Request('http://test/_internal/agent/resume-tasks/'+path,{method,headers:{authorization:'Bearer '+auth,'content-type':'application/json',...(lease?{'x-agent-lease':lease}:{})},...(method==='POST'?{body:JSON.stringify(body)}:{})}),handler);
 const worker={workerId:'worker',supportedResumeWorkflows:['resume-parse-v9']};
 const file=await(await s.request('upload','POST',pdf())).json(),r=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'lease'}))).json();
 assert.equal((await internal('lease','POST',{workerId:'worker'},null,'bad')).status,403);
 assert.equal((await internal('lease','POST',{workerId:'legacy_worker',supportedResumeWorkflows:['resume-parse-v4']})).status,204);
 const response=await internal('lease','POST',worker);assert.equal(response.status,200);const task=await response.json();assert.equal(task.workflowVersion,'resume-parse-v9');assert.equal(task.fileId,file.fileId);assert.equal(task.resumeId,r.resumeId);assert.equal('blocks' in task,false);
 assert.deepEqual(Buffer.from(await(await internal(task.id+'/source','GET',{},task.leaseToken)).arrayBuffer()),pdf());
 s.advance(20_000);assert.equal((await internal(task.id+'/heartbeat','POST',{leaseToken:task.leaseToken,stage:'prepare_pages',progress:20})).status,200);
 s.advance(20_000);assert.equal((await internal(task.id+'/source','GET',{},task.leaseToken)).status,200);
 assert.equal((await(await s.request(r.resumeId+'/status')).json()).progress,20);
 assert.equal((await internal(task.id+'/heartbeat','POST',{leaseToken:task.leaseToken,stage:'parse_resume',progress:75})).status,200);
 assert.equal((await s.request(r.resumeId+'/cancel','POST','{}')).status,200);
 assert.equal((await internal(task.id+'/source','GET',{},task.leaseToken)).status,409);
 assert.equal((await internal(task.id+'/complete','POST',{leaseToken:task.leaseToken,source:{},draft:{}})).status,409);
 assert.equal((await(await internal(task.id+'/heartbeat','POST',{leaseToken:task.leaseToken})).json()).cancelRequested,true);
 assert.equal((await internal(task.id+'/ack-cancel','POST',{leaseToken:task.leaseToken})).status,200);
 await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'retry'}));
 const next=await(await internal('lease','POST',worker)).json();assert.notEqual(next.id,task.id);
 assert.equal((await internal(task.id+'/fail','POST',{leaseToken:task.leaseToken,errorCode:'PARSE_FAILED'})).status,409);
 await s.db.prepare('UPDATE resume_parse_tasks SET lease_until=0 WHERE id=?').run(next.id);
 const status=await(await s.request(r.resumeId+'/status')).json();assert.equal(status.status,'FAILED');assert.equal(status.errorCode,'PARSE_TIMEOUT');
 assert.equal((await internal('lease','POST',{...worker,workerId:'worker2'})).status,204);
 assert.equal((await internal(next.id+'/source','GET',{},next.leaseToken)).status,409);
 assert.equal((await internal(next.id+'/heartbeat','POST',{leaseToken:next.leaseToken})).status,409);
});


test('complete persists validated source and draft atomically; edits use revision and source evidence',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const parsed=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'complete'}))).json();
 const task=await s.repo.queue.lease('worker');
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 Object.assign(source,{fileId:file.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:file.fileId,resumeId:parsed.resumeId,revision:1});for(const section of draft.sections)for(const item of section.items)item.included=false;
 const bad=structuredClone(draft);bad.sections[0].items[0].sourceBlockIds=['invented'];
 await assert.rejects(async ()=>await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),bad,emptyParseWarnings),e=>e.status===400);
 assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_blocks').get()).n,0);
 const omitted=structuredClone(draft);for(const section of omitted.sections)section.items=[];
 await assert.rejects(async ()=>await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),omitted,emptyParseWarnings),e=>e.status===400);
 const wrongSource=structuredClone(source);wrongSource.uploadedAt='2020-01-01T00:00:00Z';
 await assert.rejects(async ()=>await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(wrongSource),draft,emptyParseWarnings),e=>e.status===400);
 await s.db.exec("CREATE FUNCTION reject_resume_complete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END; $$; CREATE TRIGGER reject_resume_complete BEFORE UPDATE OF draft_json ON resumes FOR EACH ROW EXECUTE FUNCTION reject_resume_complete()");
 await assert.rejects(async ()=>await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings));assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_blocks').get()).n,0);
 await s.db.exec('DROP TRIGGER reject_resume_complete ON resumes');await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings);
 assert.equal((await(await s.request(parsed.resumeId+'/status')).json()).status,'SUCCEEDED');
 const saved=await(await s.request(parsed.resumeId)).json();assert.equal(saved.draft.version,'resume-draft-v2');assert.deepEqual(saved.draft.sections[0].items[0].editedFields,[]);assert.equal(saved.draft.sections[0].items[0].title,draft.sections[0].items[0].title);assert.equal(saved.expiresAt,source.expiresAt);
 assert.equal((await(await s.request(parsed.resumeId+'/status')).json()).expiresAt,source.expiresAt);
 draft.sections[0].items[0].title='User edit';
 const update=await s.request(parsed.resumeId,'PATCH',JSON.stringify({revision:1,draft}));assert.equal(update.status,200);assert.equal((await update.json()).revision,2);
 assert.equal((await s.request(parsed.resumeId,'PATCH',JSON.stringify({revision:1,draft}))).status,409);
 await assert.rejects(async ()=>await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings),e=>e.status===409);
 await s.request(parsed.resumeId,'DELETE');assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_parse_tasks').get()).n,0);assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_parse_requests').get()).n,0);
});

test('new parse completions preserve private unchecked candidates and reject user-origin or unattached rows',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const parsed=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'highlights'}))).json();
 const task=await s.repo.queue.lease('worker');
 assert.equal(task.workflowVersion,'resume-parse-v9');
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 Object.assign(source,{fileId:file.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),
  expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:file.fileId,resumeId:parsed.resumeId,revision:1});
 const basicItem=draft.sections[0].items[0];
 basicItem.included=false;
 const award=draft.sections.find(section=>section.kind==='awards');
 const block={...source.blocks[0],blockId:'award_block',readingOrder:1,text:'共获学科竞赛奖项60项'};
 source.blocks.push(block);
 const item={...basicItem,itemId:'item_award',title:'学科竞赛',facts:[],sourceBlockIds:[block.blockId]};
 award.items=[item];
 const candidate={id:'source-highlight-0',type:'award-total',label:'学科竞赛奖项',value:'60',unit:'项',
  origin:'source',sourceBlockId:block.blockId,selected:false};
 const {sourceBlockId: _sourceBlockId,...manual}=candidate;
 for (const row of [{...candidate,selected:true},{...manual,origin:'user'},
  {...candidate,sourceBlockId:source.blocks[0].blockId}]) {
  item.presentationHighlights=[row];
  await assert.rejects(async ()=>await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings),error=>error.status===400);
 }
 item.presentationHighlights=[candidate];
 assert.equal((await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings)).ok,true);
 const saved=(await(await s.request(parsed.resumeId)).json()).draft;
 assert.deepEqual(saved.sections.find(section=>section.kind==='awards').items[0].presentationHighlights,[candidate]);
 assert.equal('presentationHighlights' in saved.sections[0].items[0],false);
});

test('parse completion selects name, email and phone for the site by default',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const parsed=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'identity'}))).json();
 const task=await s.repo.queue.lease('worker');
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 Object.assign(source,{fileId:file.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:file.fileId,resumeId:parsed.resumeId,revision:1});
 // Agent 提交的事实一律未勾选；年龄不是网站身份，必须保持私有
 for(const section of draft.sections)for(const item of section.items){item.included=false;for(const fact of item.facts)fact.included=false;}
 draft.sections[0].items[0].facts.push({key:'age',label:'年龄',value:'30',included:false});
 assert.equal((await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings)).ok,true);
 const saved=(await(await s.request(parsed.resumeId)).json()).draft;
 const identity=draft=>draft.sections[0].items[0].facts.map(fact=>[fact.key,fact.included]);
 assert.deepEqual(identity(saved),[['name',true],['email',true],['phone',true],['age',false]]);
 assert.equal(saved.sections[0].items[0].included,false);assert.deepEqual(saved.sections[0].items[0].editedFields,[]);
 // 默认值只在入库时套一次：作者取消电话后保存，不会被重新勾选
 saved.sections[0].items[0].facts.find(fact=>fact.key==='phone').included=false;
 const update=await s.request(parsed.resumeId,'PATCH',JSON.stringify({revision:1,draft:saved}),{'content-type':'application/json'});
 assert.equal(update.status,200);assert.deepEqual(identity((await update.json()).draft),[['name',true],['email',true],['phone',false],['age',false]]);
});

test('parse completion still rejects a worker draft that publishes private facts itself',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const parsed=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'worker-claim'}))).json();
 const task=await s.repo.queue.lease('worker');
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 Object.assign(source,{fileId:file.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:file.fileId,resumeId:parsed.resumeId,revision:1});
 for(const section of draft.sections)for(const item of section.items){item.included=false;for(const fact of item.facts)fact.included=true;}
 // 被拒后任务仍留在租约中等 Agent 改稿重提，不会被结算成完成
 await assert.rejects(async ()=>await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings),error=>error.status===400);
 assert.equal((await(await s.request(parsed.resumeId+'/status')).json()).status,'RUNNING');
});

test('owner can read trimmed source blocks for original-text cross-check after completion',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const parsed=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'blocks'}))).json();
 assert.equal((await s.request(parsed.resumeId+'/blocks')).status,409);
 const task=await s.repo.queue.lease('worker');
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 Object.assign(source,{fileId:file.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:file.fileId,resumeId:parsed.resumeId,revision:1});for(const section of draft.sections)for(const item of section.items)item.included=false;
 await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings);
 const response=await s.request(parsed.resumeId+'/blocks');assert.equal(response.status,200);
 const body=await response.json();
 // 只暴露对照所需的四个字段，bbox/字号等私有布局细节不下发
 assert.deepEqual(body.blocks.map(b=>Object.keys(b).sort()),[['blockId','page','readingOrder','text']]);
 assert.deepEqual(body.blocks,[{blockId:'block_1',page:1,readingOrder:0,text:'source text'}]);
 const other=await dispatchWebRequest(new Request('http://test/api/session'),s.handler);
 assert.equal((await s.request(parsed.resumeId+'/blocks','GET',null,{cookie:other.headers.get('set-cookie').split(';')[0]})).status,404);
});

const png1x1=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082','hex');
test('owner can attach supplement images to a completed resume draft',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const parsed=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'images'}))).json();
 const task=await s.repo.queue.lease('worker');
 const metadata=await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);
 const source=JSON.parse(readFileSync('packages/contracts/fixtures/resume-source.v1.json','utf8'));
 Object.assign(source,{fileId:file.fileId,uploadedAt:new Date(metadata.uploaded_at).toISOString().replace('.000Z','Z'),expiresAt:new Date(metadata.expires_at).toISOString().replace('.000Z','Z')});
 const draft=JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json','utf8'));
 Object.assign(draft,{fileId:file.fileId,resumeId:parsed.resumeId,revision:1});for(const section of draft.sections)for(const item of section.items)item.included=false;
 await s.repo.queue.complete(task.id,task.leaseToken,nativeResumeSource(source),draft,emptyParseWarnings);
 // 上传补充图片：属主 + 受限类型 + 5MB 上限
 const up=await s.request(parsed.resumeId+'/images','POST',png1x1,{'content-type':'image/png'});
 assert.equal(up.status,201);const {imageId}=await up.json();assert.match(imageId,/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
 const img=await s.request(parsed.resumeId+'/images/'+imageId);
 assert.equal(img.status,200);assert.equal(img.headers.get('content-type'),'image/png');
 assert.equal(img.headers.get('x-content-type-options'),'nosniff');
 assert.deepEqual(Buffer.from(await img.arrayBuffer()),png1x1);
 const other=await dispatchWebRequest(new Request('http://test/api/session'),s.handler);
 const stranger={cookie:other.headers.get('set-cookie').split(';')[0]};
 assert.equal((await s.request(parsed.resumeId+'/images/'+imageId,'GET',null,stranger)).status,404);
 assert.equal((await(await s.request(parsed.resumeId+'/images','POST',png1x1,{'content-type':'text/plain'})).json()).errorCode,'IMAGE_TYPE_INVALID');
 assert.equal((await s.request(parsed.resumeId+'/images','POST',Buffer.alloc(5*1024*1024+1),{'content-type':'image/png'})).status,413);
 // 草稿可引用已上传图片；悬空引用被整体拒绝
 draft.sections[0].items[0].supplements={text:'补充',links:[{url:'https://example.com/work'}],images:[{imageId,caption:'作品截图'}]};
 const update=await s.request(parsed.resumeId,'PATCH',JSON.stringify({revision:1,draft}));
 assert.equal(update.status,200);assert.equal((await update.json()).revision,2);
 draft.sections[0].items[0].supplements.images=[{imageId:'ghost_image',caption:''}];draft.revision=2;
 assert.equal((await s.request(parsed.resumeId,'PATCH',JSON.stringify({revision:2,draft}))).status,400);
 // 简历删除后图片字节随级联清理
 await s.request(parsed.resumeId,'DELETE');
 assert.equal((await s.db.prepare('SELECT COUNT(*) AS n FROM resume_images').get()).n,0);
});

test('parse session rate limit and terminal failures do not affect other queues',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();let id;
 for(let i=0;i<10;i++){const r=await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'rate'+i}));assert.equal(r.status,202);id=(await r.json()).resumeId;}
 const limited=await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'limited'}));assert.equal(limited.status,429);assert.equal((await limited.json()).errorCode,'RATE_LIMITED');
 const task=await s.repo.queue.lease('worker');assert.ok(task);await s.repo.queue.fail(task.id,task.leaseToken,'PARSE_FAILED',true);
 assert.equal((await s.repo.queue.status((await s.db.prepare('SELECT owner_session_id FROM resume_files').get()).owner_session_id,id)).status,'FAILED');assert.equal(await s.repo.queue.lease('worker'),null);assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM generations').get()).n,0);
});

test('the old reparse route cannot create another draft from the same upload',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const original=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'original'}))).json();
 const response=await s.request(original.resumeId+'/reparse','POST',JSON.stringify({idempotencyKey:'reparse'}));
 assert.equal(response.status,404);
 assert.equal((await s.request(original.resumeId+'/status')).status,200);
 assert.equal((await s.request(original.resumeId+'/source')).status,200);
 assert.equal((await s.db.prepare('SELECT COUNT(*) n FROM resume_files').get()).n,1);
 const other=await dispatchWebRequest(new Request('http://test/api/session'),s.handler);
 const cookie=other.headers.get('set-cookie').split(';')[0],csrf=(await other.json()).csrfToken;
 assert.equal((await s.request(original.resumeId+'/reparse','POST',JSON.stringify({idempotencyKey:'stolen'}),
   {cookie,'x-csrf-token':csrf})).status,404);
});


test('UI wait timeout does not terminate queued work and malformed parse input is rejected',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 for(const input of ['null','[]','{}','{"fileId":"x","idempotencyKey":3}'])assert.equal((await s.request('parse','POST',input)).status,400);
 const parsed=await(await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'wait'}))).json();
 s.advance(60_001);const status=await(await s.request(parsed.resumeId+'/status')).json();assert.equal(status.status,'QUEUED');assert.equal(status.errorCode,null);
 assert.equal((await s.request(parsed.resumeId+'/source')).status,200);
});

test('expiry while submitting queue work returns expired rather than nesting transactions',async t=>{
 const s=await setup(t),file=await(await s.request('upload','POST',pdf())).json();
 const owner=(await s.db.prepare('SELECT owner_session_id FROM resume_files').get()).owner_session_id;
 s.advance();await assert.rejects(async ()=>await s.repo.queue.parse(owner,{fileId:file.fileId,idempotencyKey:'expired'}),e=>e.status===410&&e.errorCode==='RESUME_EXPIRED');
});

test('expired parse leases are terminal and stale writers are fenced', async t => {
 const root = mkdtempSync(join(tmpdir(), 'resume-status-race-'));
 const dbA = await openDatabase();
 const dbB = await openDatabase({ schema: dbA.schema, cleanup: false });
 t.after(async () => { await dbB.close(); await dbA.close(); rmSync(root, { recursive: true, force: true }); });
 let time = Date.now();
 await dbA.prepare('INSERT INTO sessions VALUES(?,?,?)').run('owner', time, time + 86400000);
 const { createResumeRepository } = await import('../../../packages/storage/src/resumes/repository.mjs');
 const repoA = createResumeRepository({ db: dbA, root: join(root, 'files'), now: () => time });
 const repoB = createResumeRepository({ db: dbB, root: join(root, 'files'), now: () => time });
 const file = await repoA.upload('owner', pdf(), 'synthetic.pdf', 'application/pdf');
 const parsed = await repoA.queue.parse('owner', { fileId: file.fileId, idempotencyKey: 'status-race' });
 const expired = await repoA.queue.lease('worker-a');
 time += 31_000;
 await Promise.all([repoA.queue.status('owner', parsed.resumeId), repoB.queue.lease('worker-b')]);
 time += 2000;
 const leases = await Promise.all([repoA.queue.lease('worker-a'), repoB.queue.lease('worker-b')]);
 assert.deepEqual(leases, [null, null]);
 await assert.rejects(repoA.queue.heartbeat(expired.id, expired.leaseToken), { errorCode: 'LEASE_LOST' });
 assert.equal((await repoB.queue.status('owner', parsed.resumeId)).status, 'FAILED');
 await repoA.queue.parse('owner', { fileId: file.fileId, idempotencyKey: 'explicit-retry' });
 const retried = await repoB.queue.lease('worker-b');
 assert.notEqual(retried.id, expired.id);
 assert.equal(retried.resumeId, parsed.resumeId);
 await repoB.queue.fail(retried.id, retried.leaseToken, 'PARSE_TIMEOUT', true);
 assert.equal(await repoA.queue.lease('worker-a'), null);
});

for (const contact of ['email','phone']) {
 test(`basic identity form persists only ${contact} and requires a contact only for projection`, async t => {
  const s = await readyResume(t);
  let draft = (await (await s.request(s.resumeId)).json()).draft;
  draft.sections[0].visible = false;
  for (const fact of draft.sections[0].items[0].facts) {
   fact.included = fact.key === 'name' || fact.key === contact;
   if (fact.key === contact) fact.value = contact === 'email' ? 'only@example.test' : '13800000000';
   if (['email','phone'].includes(fact.key) && fact.key !== contact) fact.value = '';
  }
  let response = await s.request(s.resumeId,'PATCH',JSON.stringify({revision:draft.revision,draft}),{'content-type':'application/json'});
  assert.equal(response.status,200);
  draft = (await response.json()).draft;
  const published = projectConfirmedResumeV3(draft);
  const facts = published.resume.sections.find(section => section.kind === 'basicInfo').items.flatMap(item => item.facts);
  assert.deepEqual(facts.map(fact => fact.key),['name',contact]);
  assert.equal(published.profile.name,'合成用户');
  assert.equal(JSON.stringify(published).includes(contact === 'email' ? 'only@example.test' : '13800000000'),true);
  const lastContact = draft.sections[0].items[0].facts.find(fact => fact.key === contact);
  lastContact.value = ''; lastContact.included = false;
  draft.sections[0].items[0].editedFields = [`fact:${contact}`];
  response = await s.request(s.resumeId,'PATCH',JSON.stringify({revision:draft.revision,draft}),{'content-type':'application/json'});
  assert.equal(response.status,200);
  const incomplete = (await response.json()).draft;
  assert.throws(() => projectConfirmedResumeV3(incomplete),/Name and email or phone required/);
 });
}

test('dual parser is the default and persists visual evidence and coverage for candidates', async t => {
 const s = await setup(t);
 const {createResumeRepository} = await import('../../../packages/storage/src/resumes/repository.mjs');
 const repo = createResumeRepository({db:s.db,root:s.root});
 const file = await (await s.request('upload','POST',pdf())).json();
 const legacy = await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'ocr',ocrRequested:true}));
 assert.equal(legacy.status,410);
 assert.equal((await legacy.json()).errorCode,'OCR_RETIRED');
 const response = await s.request('parse','POST',JSON.stringify({fileId:file.fileId,idempotencyKey:'dual'}));
 assert.equal(response.status,202);
 const {resumeId} = await response.json();
 assert.equal(await repo.queue.lease('old-agent',{supportedResumeWorkflows:['resume-parse-v7']}),null);
 const lease = () => repo.queue.lease('new-agent',{supportedResumeWorkflows:['resume-parse-v9']});
 const task = await lease();
 assert.equal(task.workflowVersion,'resume-parse-v9');
 assert.equal('ocrPages' in task,false);
 const fixture = JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json'));
 const owner = (await s.db.prepare('SELECT owner_session_id FROM resumes WHERE id=?').get(resumeId)).owner_session_id;
 const draft = {...fixture,resumeId,fileId:file.fileId,revision:1,sections:fixture.sections.map(section=>({...section,visible:false,items:[]}))};
 const projects = draft.sections.find(section=>section.kind==='projects');
 const example = fixture.sections.flatMap(section=>section.items)[0];
 projects.items = [{...example,itemId:'visual-1',order:0,title:'Visual Project',details:'Project detail',
   facts:[],sourceBlockIds:['v1'],sourceText:'Visual Project',included:false,origin:'agent'}];
 const source = {version:'resume-source-v4',extractionVersion:'pdf-layout-v4',fileId:file.fileId,
   pageCount:task.pageCount,uploadedAt:task.uploadedAt,expiresAt:task.expiresAt,
   blocks:[{blockId:'v1',page:1,text:'Visual Project',sourceType:'vision',readingOrder:0}]};
 const row = await s.db.prepare('SELECT * FROM resume_files WHERE id=?').get(file.fileId);
 assert.equal(source.fileId,task.fileId);
 assert.equal(source.pageCount,row.page_count);
 assert.equal(source.uploadedAt,new Date(row.uploaded_at).toISOString().replace('.000Z','Z'));
 assert.equal(source.expiresAt,new Date(row.expires_at).toISOString().replace('.000Z','Z'));
 assert.equal(draft.resumeId,task.resumeId);
 const warnings = {textUnavailablePages:[1],visionUnavailablePages:[],uncoveredPages:[]};
 await assert.rejects(repo.queue.complete(task.id,task.leaseToken,source,draft,{...warnings,uncoveredPages:[99]}),
   {errorCode:'INVALID_DRAFT'});
 await repo.queue.complete(task.id,task.leaseToken,source,draft,warnings);
 const stored = await repo.queue.draft(owner,resumeId);
 assert.deepEqual(stored.parseWarnings,warnings);
 assert.equal(stored.ocrAvailable,false);
 await assert.rejects(repo.queue.createCandidate(owner,resumeId,{
   expectedRevision:1,mode:'fillEmpty',idempotencyKey:'ocr',ocrRequested:true}), {errorCode:'OCR_RETIRED'});
 const candidate = await repo.queue.createCandidate(owner,resumeId,{
   expectedRevision:1,mode:'fillEmpty',idempotencyKey:'new'});
 const next = await lease();
 assert.equal(candidate.taskId,next.id);
 await repo.queue.complete(next.id,next.leaseToken,source,draft,warnings);
 assert.deepEqual((await repo.queue.candidate(owner,resumeId,next.id)).parseWarnings,warnings);
 const applied = await repo.queue.applyCandidate(owner,resumeId,next.id,{expectedRevision:1});
 assert.equal(applied.revision,2);
 assert.equal(applied.draft.sections.find(section=>section.kind==='projects').items.length,1);
 assert.deepEqual((await repo.queue.draft(owner,resumeId)).parseWarnings,warnings);
 const overwrite = await repo.queue.createCandidate(owner,resumeId,{
   expectedRevision:2,mode:'overwrite',idempotencyKey:'overwrite'});
 const overwriteTask = await lease();
 await repo.queue.complete(overwriteTask.id,overwriteTask.leaseToken,source,draft,warnings);
 const replaced = await repo.queue.applyCandidate(owner,resumeId,overwrite.taskId,{expectedRevision:2});
 assert.equal(replaced.draft.sections.find(section=>section.kind==='projects').visible,true);
});
