import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import { emptyParseWarnings, nativeResumeSource } from './test-fixtures/resume-v8.mjs';
import {join} from 'node:path';
import { openTestDatabase as openDatabase } from './postgres-test-db.mjs';
import {createGenerationService} from '../../../packages/storage/src/generations.mjs';
import {createResumeParseQueue} from '../../../packages/storage/src/resumes/queue.mjs';
import {normalizeResumeDraft} from '../../../packages/contracts/src/resume-draft.ts';
import {createPaymentService} from '../../web/src/server/service.mjs';
import {createProjectRecovery} from '../../web/src/server/project-recovery.mjs';
const fixture=JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/resume-draft.v1.json',import.meta.url)));
const source=JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/resume-source.v1.json',import.meta.url)));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl3AAAASUVORK5CYII=','base64');
async function setup(t){
 const db=await openDatabase(),root=mkdtempSync(join(tmpdir(),'enrichment-'));let time=Date.parse(source.uploadedAt);
 t.after(async ()=>{await db.close();rmSync(root,{recursive:true,force:true});});
 for(const owner of ['owner','other'])await db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(owner,time,time+365*86400000);
 const draft=structuredClone(fixture);draft.revision=1;
 await db.prepare('INSERT INTO resume_files(id,owner_session_id,file_name,size,page_count,uploaded_at,expires_at) VALUES(?,?,?,?,?,?,?)').run(draft.fileId,'owner','synthetic.pdf',100,1,time,time+30*86400000);
 await db.prepare("INSERT INTO resumes(id,file_id,owner_session_id,status,draft_json,created_at,updated_at) VALUES(?,?,'owner','SUCCEEDED',?,?,?)").run(draft.resumeId,draft.fileId,JSON.stringify(draft),time,time);
 for(const b of source.blocks)await db.prepare('INSERT INTO resume_blocks VALUES(?,?,?)').run(draft.resumeId,b.blockId,JSON.stringify(b));
 const queue=createResumeParseQueue({db,repository:{},now:()=>time});
 const service=createGenerationService({db,assetRoot:root,now:()=>time});
 const input={resumeId:draft.resumeId,revision:1,role:'frontend-creative-developer',templateId:'cyber-creator-v1',idempotencyKey:'request1'};
 return {db,queue,service,draft,input,advance:()=>{time+=31*86400000;}};
}
function addSyntheticProject(draft){
 const basic=draft.sections.find(section=>section.kind==='basicInfo').items[0];
 const item={...structuredClone(basic),itemId:'synthetic_project',order:0,title:'合成项目',details:'合成项目正文',
   facts:[],needsReview:false,included:true,supplements:{text:'',links:[],images:[]}};
 draft.sections.find(section=>section.kind==='projects').items=[item];
 return item;
}
test('new confirmed generation carries user module order in template brief',async (t)=>{
 const s=await setup(t),draft=normalizeResumeDraft(s.draft);
 const projects=draft.sections.find(section=>section.kind==='projects');
 projects.visible=true;
 projects.items=[{...draft.sections[0].items[0],itemId:'project-one',order:0,title:'项目甲',details:'正文',facts:[],included:true}];
 [projects,...draft.sections.filter(section=>section.kind!=='projects')].forEach((section,index)=>{section.order=index;});
 await s.db.prepare('UPDATE resumes SET draft_json=? WHERE id=?').run(JSON.stringify(draft),draft.resumeId);
 const task=await s.service.enqueueResume('owner',s.input);
 const row=await s.db.prepare('SELECT brief_json,workflow_version FROM generations WHERE id=?').get(task.id);
 assert.equal(row.workflow_version,'python-agent-v12');
 const resume=JSON.parse(row.brief_json).content.resume;
 assert.equal(resume.version,'resume-v3');
 assert.deepEqual(resume.sections.slice(0,2).map(section=>section.kind),['projects','basicInfo']);
 assert.doesNotMatch(row.brief_json,/sourceBlockIds|editedFields|confidence/);
});
test('template generation binds the selected template without hidden assessment answers',async (t)=>{
 const s=await setup(t);
 const input={resumeId:s.input.resumeId,revision:1,role:s.input.role,templateId:'cyber-creator-v1',idempotencyKey:'template-request'};
 const task=await s.service.enqueueResume('owner',input);
 const row=await s.db.prepare('SELECT brief_json,workflow_version FROM generations WHERE id=?').get(task.id);
 assert.equal(row.workflow_version,'python-agent-v12');
 const brief=JSON.parse(row.brief_json);
 assert.equal(brief.templateId,'cyber-creator-v1');
 assert.equal(brief.answers,undefined);
 await assert.rejects(async ()=>await s.service.enqueueResume('owner',{...input,templateId:'warm-macaron-v1'}),e=>e.status===409);
 await assert.rejects(async ()=>await s.service.enqueueResume('owner',{...input,revision:2}),e=>e.status===409);
 await assert.rejects(async ()=>await s.service.enqueueResume('other',{...input,idempotencyKey:'other'}));
});
test('Pixel World queues a confirmed revision exactly once', async (t) => {
 const s = await setup(t), item = addSyntheticProject(s.draft);
 const imageId = (await s.queue.saveImage('owner', s.draft.resumeId, 'image/png', png, item.itemId)).imageId;
 item.supplements.images = [{imageId, caption:'确认图片'}];
 const revision = (await s.queue.patch('owner', s.draft.resumeId, { revision: 1, draft: s.draft })).revision;
 const input = { resumeId:s.draft.resumeId, revision, role:s.input.role, templateId:'pixel-world-v1', idempotencyKey:'pixel' };
 const task = await s.service.enqueueResume('owner', input);
 assert.equal((await s.service.enqueueResume('owner', input)).id, task.id);
 await assert.rejects(async () => await s.service.enqueueResume('owner', {...input, revision:revision + 1}), {status:409});
 await assert.rejects(async () => await s.service.enqueueResume('owner', {...input, templateId:'warm-macaron-v1'}), {status:409});
 await assert.rejects(async () => await s.service.enqueueResume('other', input), {status:404});
 const lease = await s.service.leaseNext({ supportsPixelWorld:true });
 assert.equal(lease.workflow_version, 'python-agent-v12');
 const content = JSON.parse(lease.brief_json).content;
 const project = content.resume.sections.find(section => section.kind === 'projects').items[0];
 assert.equal(project.details, '合成项目正文');
 assert.deepEqual(project.supplement.images, [{imageId, caption:'确认图片'}]);
 const base = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/agent-golden.v1.json', import.meta.url))).expected.config;
 const config = { ...base, templateId:input.templateId, content };
 assert.equal(await s.service.complete(task.id, {leaseToken:lease.lease_token, config}), true);
 assert.equal(await s.service.complete(task.id, {leaseToken:lease.lease_token, config}), false);
 assert.ok((await s.service.getTask('owner', task.id)).projectId);
 assert.equal((await s.db.prepare('SELECT count(*) n FROM projects').get()).n, 1);
 assert.equal((await s.db.prepare('SELECT count(*) n FROM entitlements').get()).n, 0);
 assert.deepEqual((await s.service.readShowcaseMedia('owner', imageId)).bytes, png);
});

test('server projects exact revision, materializes only selected media atomically and isolates owners',async (t)=>{
 const s=await setup(t),item=addSyntheticProject(s.draft),id=(await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png,item.itemId)).imageId;
 item.supplements={text:'说明',links:[{label:'主页',url:'https://example.test'}],images:[{imageId:id,caption:'图'}]};
 const saved=await s.queue.patch('owner',s.draft.resumeId,{revision:1,draft:s.draft});s.input.revision=saved.revision;
 await assert.rejects(async ()=>await s.service.enqueueResume('other',s.input));
 await assert.rejects(async ()=>await s.service.enqueueResume('owner',{...s.input,revision:1}));
 const task=await s.service.enqueueResume('owner',s.input);assert.equal((await s.service.enqueueResume('owner',s.input)).id,task.id);
 const row=await s.db.prepare('SELECT * FROM generations WHERE id=?').get(task.id);
 assert.equal(row.workflow_version,'python-agent-v12');assert.doesNotMatch(row.brief_json,/sourceBlockIds|confidence|秘密电话/);
 assert.equal((await s.db.prepare('SELECT count(*) n FROM showcase_media').get()).n,1);
 assert.deepEqual((await s.service.readShowcaseMedia('owner',id)).bytes,png);
 await assert.rejects(async ()=>await s.service.readShowcaseMedia('other',id));
 await s.service.cancel('owner',task.id);
 await s.db.prepare('DELETE FROM resume_files WHERE id=?').run(s.draft.fileId);
 await assert.rejects(() => s.service.readShowcaseMedia('owner',id), { status: 404 });
 s.advance();await s.service.cleanupResumeMedia();
 assert.equal((await s.db.prepare('SELECT count(*) n FROM showcase_media').get()).n,0);
});
test('invalid bytes, per-item limits and foreign image references fail without copies',async (t)=>{
 const s=await setup(t),item=addSyntheticProject(s.draft);
 await assert.rejects(async ()=>await s.queue.saveImage('owner',s.draft.resumeId,'image/png',Buffer.from('fake'),item.itemId));
 for(let i=0;i<6;i++)await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png,item.itemId);
 await assert.rejects(async ()=>await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png,item.itemId));
 item.supplements={text:'',links:[],images:[{imageId:'not_owned',caption:''}]};await s.db.prepare('UPDATE resumes SET draft_json=?').run(JSON.stringify(s.draft));
 await assert.rejects(async ()=>await s.service.enqueueResume('owner',s.input));
 assert.equal((await s.db.prepare('SELECT count(*) n FROM generations').get()).n,0);
 assert.equal((await s.db.prepare('SELECT count(*) n FROM showcase_media').get()).n,0);
});
test('items flagged for review are enqueued like any other item',async t=>{
 // needsReview 只是 Agent 的置信度信号：核对页已无「已核对」步骤，服务端不能再据此拒绝入队
 const s=await setup(t),item=addSyntheticProject(s.draft);item.needsReview=true;
 await s.db.prepare('UPDATE resumes SET draft_json=?').run(JSON.stringify(s.draft));
 const task=await s.service.enqueueResume('owner',s.input);
 assert.equal((await s.db.prepare('SELECT count(*) n FROM generations WHERE id=?').get(task.id)).n,1);
});

test('successful template task creates exactly one unpaid project and retains media beyond PDF expiry',async t=>{
 const s=await setup(t),item=addSyntheticProject(s.draft),id=(await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png,item.itemId)).imageId;
 item.supplements={text:'正文补充',links:[{label:'主页',url:'https://example.test'}],images:[{imageId:id,caption:'图片说明'}]};
 s.input.revision=(await s.queue.patch('owner',s.draft.resumeId,{revision:1,draft:s.draft})).revision;
 const task=await s.service.enqueueResume('owner',s.input), leased=await s.service.leaseNext();
 const base=JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/agent-golden.v1.json',import.meta.url))).expected.config;
 const config={...base,templateId:s.input.templateId,content:JSON.parse(leased.brief_json).content};
 assert.equal(await s.service.complete(task.id,{leaseToken:leased.lease_token,config}),true);
 const result=await s.service.getTask('owner',task.id);assert.ok(result.projectId);
 assert.equal(result.resumeId,s.draft.resumeId);
 assert.equal((await s.service.enqueueResume('owner',s.input)).projectId,result.projectId);
 assert.equal((await s.db.prepare('SELECT count(*) n FROM projects').get()).n,1);
 assert.equal((await s.db.prepare('SELECT count(*) n FROM entitlements').get()).n,0);
 const {createPaymentService}=await import('../../web/src/server/service.mjs');
 const payments=createPaymentService(s.db,{gateway:null,paymentConfig:null,now:()=>Date.parse(source.uploadedAt)});
 assert.equal((await payments.listProjects('owner'))[0].resumeId,s.draft.resumeId);
 assert.equal((await payments.createProject('owner',result.config,s.draft.resumeId)).id,result.projectId);
 await assert.rejects(() => payments.createProject('owner',base,s.draft.resumeId), { status: 409 });
 await assert.rejects(() => payments.createProject('other',base,s.draft.resumeId), { status: 404 });
 await s.db.prepare('DELETE FROM resume_files WHERE id=?').run(s.draft.fileId);s.advance();await s.service.cleanupResumeMedia();
 assert.equal((await payments.getProject('owner',result.projectId)).resumeId,undefined);
 assert.deepEqual((await s.service.readShowcaseMedia('owner',id)).bytes,png);
 const {buildStaticZip}=await import('../../web/src/server/export.mjs');
 const media = await s.service.readShowcaseMedia('owner', id);
 const zip=buildStaticZip(result.config, () => media);
 const entries=[];let at=0;while(zip.readUInt32LE(at)===0x04034b50){const size=zip.readUInt32LE(at+18),n=zip.readUInt16LE(at+26),extra=zip.readUInt16LE(at+28);entries.push({name:zip.subarray(at+30,at+30+n).toString(),body:zip.subarray(at+30+n+extra,at+30+n+extra+size)});at+=30+n+extra+size;}
 assert.equal(entries.length,2);assert.deepEqual(entries[1].body,png);
 assert.match(entries[0].body.toString(),/正文补充/);assert.match(entries[0].body.toString(),/图片说明/);assert.doesNotMatch(entries[0].body.toString(),/\/api\/resumes|sourceBlockIds/);
 await payments.deleteProject('owner',result.projectId);
 await assert.rejects(async ()=>await s.service.readShowcaseMedia('owner',id));
});

test("the latest generation updates the same paid project and recovery transfers its private draft and media", async t => {
  const s = await setup(t);
  let time = Date.parse(source.uploadedAt);
  const now = () => time;
  const merchant = { priceFen: 199, mode: "sandbox", appId: "fixture-app", sellerId: "fixture-seller" };
  const gateway = { pagePay: async () => "fixture form", verifyNotify: () => true };
  const payments = createPaymentService(s.db, { gateway, paymentConfig: merchant, now });
  const recovery = createProjectRecovery({ db: s.db, service: payments, secret: Buffer.alloc(32, 7), now });
  const item = addSyntheticProject(s.draft);
  const { imageId } = await s.queue.saveImage("owner", s.draft.resumeId, "image/png", png, item.itemId);
  item.supplements.images.push({ imageId, caption: "作品图片" });
  const { revision } = await s.queue.patch("owner", s.draft.resumeId, { revision: 1, draft: s.draft });
  const input = s.input;
  const base = JSON.parse(readFileSync("packages/contracts/fixtures/agent-golden.v3.json", "utf8")).expected.config;

  const start = async (idempotencyKey, templateId) => {
    const task = await s.service.enqueueResume("owner", { ...input, revision, idempotencyKey, templateId });
    const lease = await s.service.leaseNext();
    assert.equal(lease.id, task.id);
    const config = { ...base, templateId, content: JSON.parse(lease.brief_json).content };
    return { id: task.id, finish: () => s.service.complete(task.id, { leaseToken: lease.lease_token, config }) };
  };

  const older = await start("older", "warm-macaron-v1");
  const latest = await start("latest", "cyber-creator-v1");
  assert.equal(await older.finish(), true);
  assert.equal((await s.service.getTask("owner", older.id)).status, "FAILED");
  assert.deepEqual(await payments.listProjects("owner"), []);
  assert.equal(await latest.finish(), true);
  const { projectId } = await s.service.getTask("owner", latest.id);
  await assert.rejects(() => recovery.issue("owner", projectId), { status: 402 });
  const order = await payments.checkout("owner", projectId, "share");
  await payments.notify({ out_trade_no: order.outTradeNo, total_amount: "1.99",
    app_id: merchant.appId, seller_id: merchant.sellerId, trade_status: "TRADE_SUCCESS", trade_no: "fixture-trade" });
  const share = await payments.publish("owner", projectId);
  const regen = await start("new-template", "warm-macaron-v1");
  assert.equal(await regen.finish(), true);
  const [current] = await payments.listProjects("owner");
  assert.equal((await s.service.getTask("owner", regen.id)).projectId, projectId);
  assert.deepEqual([current.id, current.revision, current.config.templateId, current.paid], [projectId, 2, "warm-macaron-v1", true]);
  assert.equal((await payments.readShare(share.token)).config.templateId, "cyber-creator-v1");
  assert.equal((await payments.checkout("owner", projectId, "share")).alreadyPaid, true);
  assert.equal((await payments.orderHistory("owner", projectId)).length, 1);

  const editingRace = await start("manual-save-race", "cyber-creator-v1");
  const updated = await payments.updateProject("owner", projectId, { ...current.config,
    content: { ...current.config.content, profile: { ...current.config.content.profile, name: "保存的名字" } }
  }, current.revision);
  await assert.rejects(() => payments.updateProject("owner", projectId, current.config, current.revision), { status: 409 });
  assert.equal(await editingRace.finish(), true);
  assert.equal((await s.service.getTask("owner", editingRace.id)).status, "FAILED");

  const running = await start("before-recovery", "cyber-creator-v1");
  const pendingCandidate = await s.queue.createCandidate("owner", s.draft.resumeId, {
    expectedRevision: revision, mode: "fillEmpty", idempotencyKey: "recovery-candidate"
  });
  const parseLease = await s.queue.lease("fixture-worker",{supportedResumeWorkflows:["resume-parse-v9"]});
  const { recoveryId } = await recovery.issue("owner", projectId);
  assert.equal((await recovery.issue("owner", projectId)).recoveryId, recoveryId);
  await assert.rejects(() => recovery.restore("other", projectId), { status: 404 });
  const unrelated = await payments.createProject("owner", JSON.parse(readFileSync("apps/web/src/demo/config.json", "utf8")));
  const restored = await recovery.restore("other", recoveryId);
  assert.deepEqual(restored, updated);
  assert.equal((await recovery.restore("other", recoveryId)).id, projectId);
  await assert.rejects(() => recovery.issue("owner", projectId), { status: 404 });
  await assert.rejects(() => payments.getProject("owner", projectId), { status: 404 });
  await assert.rejects(() => s.service.getTask("owner", running.id), { status: 404 });
  await assert.rejects(() => s.queue.versions("owner", s.draft.resumeId), { status: 404 });
  assert.deepEqual((await s.queue.versions("other", s.draft.resumeId)).versions.map(version => version.revision), [2, 1]);
  await assert.rejects(() => s.queue.heartbeat(parseLease.id, parseLease.leaseToken), { errorCode: "LEASE_LOST" });
  assert.equal((await s.queue.candidate("other", s.draft.resumeId, pendingCandidate.taskId)).status, "CANCELLED");
  await assert.rejects(() => s.service.readShowcaseMedia("owner", imageId), { status: 404 });
  assert.deepEqual((await s.service.readShowcaseMedia("other", imageId)).bytes, png);
  assert.deepEqual((await payments.readShareMedia(share.token, imageId)).bytes, png);
  assert.equal(await running.finish(), true);
  assert.deepEqual(await payments.getProject("other", projectId), updated);
  assert.equal((await payments.getProject("owner", unrelated.id)).id, unrelated.id);

  time += 31 * 86400000;
  const expired = await recovery.restore("owner", recoveryId);
  assert.deepEqual([expired.id, expired.paid, expired.resumeId], [projectId, true, undefined]);
  assert.equal(expired.config.content.profile.name, "保存的名字");
  await payments.deleteProject("owner", projectId);
  await assert.rejects(() => recovery.restore("other", recoveryId), { status: 404 });
});

test('history protects saved images until pruning while unsaved uploads can be cancelled',async (t)=>{
 const s=await setup(t),item=s.draft.sections[0].items[0];
 const a=(await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png,item.itemId)).imageId;
 await s.queue.deleteImage('owner',s.draft.resumeId,a);
 await assert.rejects(async ()=>await s.queue.readImage('owner',s.draft.resumeId,a));
 const b=(await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png,item.itemId)).imageId;
 item.supplements={text:'',links:[],images:[{imageId:b,caption:''}]};
 const saved=await s.queue.patch('owner',s.draft.resumeId,{revision:1,draft:s.draft});
 await assert.rejects(async ()=>await s.queue.deleteImage('owner',s.draft.resumeId,b));
 saved.draft.sections[0].items[0].supplements.images=[];
 let latest=await s.queue.patch('owner',s.draft.resumeId,{revision:saved.revision,draft:saved.draft});
 assert.equal((await s.queue.readImage('owner',s.draft.resumeId,b)).contentType,'image/png');
 await assert.rejects(async ()=>await s.queue.deleteImage('owner',s.draft.resumeId,b));
 for(let index=0;index<10;index++){
  latest.draft.sections[0].items[0].title=`修订 ${index}`;
  latest=await s.queue.patch('owner',s.draft.resumeId,{revision:latest.revision,draft:latest.draft});
 }
 await assert.rejects(async ()=>await s.queue.readImage('owner',s.draft.resumeId,b));
});
test('upload budget checks total bytes/count and selected copies reject corrupt legacy image bytes',async (t)=>{
 const s=await setup(t),id=s.draft.resumeId,project=addSyntheticProject(s.draft);
 const large=Buffer.concat([png,Buffer.alloc(5*1024*1024-png.length)]);
 await assert.rejects(async ()=>await s.queue.saveImage('owner',id,'image/png',Buffer.concat([large,Buffer.from('x')])));
 for(let i=0;i<10;i++)await s.queue.saveImage('owner',id,'image/png',large);
 await assert.rejects(async ()=>await s.queue.saveImage('owner',id,'image/png',png));
 await s.db.prepare('DELETE FROM resume_images').run();
 for(let i=0;i<24;i++)await s.queue.saveImage('owner',id,'image/png',png);
 await assert.rejects(async ()=>await s.queue.saveImage('owner',id,'image/png',png));
 await s.db.prepare('DELETE FROM resume_images').run();
 await s.db.prepare('INSERT INTO resume_images(id,resume_id,content_type,data,created_at) VALUES(?,?,?,?,0)').run('old_bad',id,'image/png',Buffer.from('bad'));
 project.supplements={text:'',links:[],images:[{imageId:'old_bad',caption:''}]};
 await s.db.prepare('UPDATE resumes SET draft_json=?').run(JSON.stringify(s.draft));
 await assert.rejects(async ()=>await s.service.enqueueResume('owner',s.input));
 assert.equal((await s.db.prepare('SELECT count(*) n FROM generations').get()).n,0);
});

test('HTTP synthetic flow retains PDF comparison and enforces signed share media and portable export',async t=>{
 const {createResumeRepository}=await import('../../../packages/storage/src/resumes/repository.mjs');
 const {createPaymentService}=await import('../../web/src/server/service.mjs');
 const {createRequestHandler,dispatchWebRequest}=await import('../../web/src/server/http.mjs');
 const {createAlipayGateway}=await import('../../web/src/server/gateway.mjs');
 const {generateKeyPairSync,sign}=await import('node:crypto');
 const {pdf}=await import('./test-fixtures/resume-pdf.mjs');
 const db=await openDatabase(),root=mkdtempSync(join(tmpdir(),'enrichment-flow-'));let time=Date.now();
 t.after(async ()=>{await db.close();rmSync(root,{recursive:true,force:true});});
 const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
 const merchant={mode:'sandbox',priceFen:199,appId:'synthetic-app',sellerId:'synthetic-seller',sellerEmail:null,privateKey:keys.privateKey,alipayPublicKey:keys.publicKey,gateway:'https://example.test',publicBaseUrl:'http://test'};
 const gateway=createAlipayGateway(merchant);gateway.pagePay=async()=>'<form>synthetic checkout</form>';
 const payments=createPaymentService(db,{gateway,paymentConfig:merchant,now:()=>time});
 const generations=createGenerationService({db,assetRoot:join(root,'avatars'),now:()=>time});
 const repository=createResumeRepository({db,root:join(root,'pdf'),now:()=>time});
 const token='synthetic-agent-token-for-test-only-32';
 const handler=createRequestHandler({db,service:payments,generationService:generations,resumeRepository:repository,agentToken:token,secret:Buffer.alloc(32,9)});
 const session=await dispatchWebRequest(new Request('http://test/api/session'),handler);
 const cookie=session.headers.get('set-cookie').split(';')[0],csrf=(await session.json()).csrfToken;
 const request=(path,method='GET',body,headers={},anonymous=false)=>dispatchWebRequest(new Request('http://test'+path,{method,headers:{...(anonymous?{}:{cookie,'x-csrf-token':csrf}),...(body && !Buffer.isBuffer(body)?{'content-type':'application/json'}:{}),...headers},...(body?{body:Buffer.isBuffer(body)?body:JSON.stringify(body)}:{})}),handler);
 const upload=await request('/api/resumes/upload','POST',pdf(),{'content-type':'application/pdf','x-file-name':'synthetic.pdf'});assert.equal(upload.status,201);
 const file=await upload.json();
 const parsed=await(await request('/api/resumes/parse','POST',{fileId:file.fileId,idempotencyKey:'parse-request'})).json();
 const lease=await repository.queue.lease('fake_parser');
 const parsedSource={...structuredClone(source),fileId:file.fileId,uploadedAt:lease.uploadedAt,expiresAt:lease.expiresAt};
 const parsedDraft={...structuredClone(fixture),resumeId:parsed.resumeId,fileId:file.fileId,revision:1};
 const projectSection=parsedDraft.sections.find(section=>section.kind==='projects');
 const projectItem={...structuredClone(parsedDraft.sections[0].items[0]),itemId:'synthetic_project',order:0,
   title:'合成项目',details:'合成项目正文',facts:[],needsReview:false,included:true};
 projectSection.items=[projectItem];
 const evidence={...parsedSource.blocks[0],blockId:'block_campus',readingOrder:1,text:'活动互动量增长40%'};
 parsedSource.blocks.push(evidence);
 const campus=parsedDraft.sections.find(section=>section.kind==='campusExperience');
 campus.visible=true;
 const publicMetric={id:'metric_interactions',type:'campus-metric',label:'活动互动量增长',value:'40',unit:'%'};
 campus.items=[{...projectItem,itemId:'campus_practice',sourceBlockIds:[evidence.blockId],
   title:'合成校园活动',details:'活动反馈见记录',presentationHighlights:[
     {...publicMetric,origin:'source',sourceBlockId:evidence.blockId,selected:false}
   ]}];
 const awards=parsedDraft.sections.find(section=>section.kind==='awards');
 awards.visible=true;
 awards.items=[{...projectItem,itemId:'synthetic_awards',title:'合成奖项',
   details:'共获竞赛奖项4项',presentationHighlights:[]}];
 const highlightStates=config=>config.content.resume.sections
   .filter(section=>['awards','campusExperience'].includes(section.kind))
   .map(section=>section.items[0].presentationHighlights);
 for(const s of parsedDraft.sections) for(const i of s.items)i.included=false;
 await repository.queue.complete(lease.id,lease.leaseToken,nativeResumeSource(parsedSource),parsedDraft,emptyParseWarnings);
 const original=await request(`/api/resumes/${parsed.resumeId}/source`);assert.equal(original.status,200);assert.deepEqual(Buffer.from(await original.arrayBuffer()),pdf());
 const imageResponse=await request(`/api/resumes/${parsed.resumeId}/images`,'POST',png,{'content-type':'image/png','x-resume-item':projectItem.itemId});assert.equal(imageResponse.status,201);const {imageId}=await imageResponse.json();
 const i=projectItem;i.included=true;i.needsReview=false;i.supplements={text:'合成补充正文',links:[{label:'合成主页',url:'https://example.test/work'}],images:[{imageId,caption:'合成图片说明'}]};
 campus.items[0].presentationHighlights[0].selected=true;
 const saved=await(await request(`/api/resumes/${parsed.resumeId}`,'PATCH',{revision:1,draft:parsedDraft})).json();assert.equal(saved.revision,2);
 assert.equal((await request('/api/generations','POST',{resumeId:parsed.resumeId,revision:1,role:'frontend-creative-developer',templateId:'cyber-creator-v1',idempotencyKey:'stale'})).status,409);
 const queued=await(await request('/api/generations','POST',{resumeId:parsed.resumeId,revision:2,role:'frontend-creative-developer',templateId:'cyber-creator-v1',idempotencyKey:'generation'})).json();assert.ok(queued.id);
 const agentHeaders={authorization:`Bearer ${token}`};
 const worker=await(await request('/api/_internal/agent/lease','POST',{workerId:'fake_generator',supportsPresentationHighlights:true},agentHeaders,true)).json();assert.equal(worker.workflowVersion,'python-agent-v12');
 const base=JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/agent-golden.v1.json',import.meta.url))).expected.config;
 const completion=await request(`/api/_internal/agent/tasks/${worker.id}/complete`,'POST',{leaseToken:worker.leaseToken,config:{...base,templateId:worker.brief.templateId,content:worker.brief.content}},agentHeaders,true);assert.equal(completion.status,200);
 const result=await(await request(`/api/generations/${queued.id}`)).json();assert.ok(result.projectId);
 assert.deepEqual(highlightStates(result.config),[[],[publicMetric]]);
 const project=await payments.getProject((await db.prepare('SELECT owner_session_id FROM projects WHERE id=?').get(result.projectId)).owner_session_id,result.projectId);assert.equal(project.paid,false);
 const owner=(await db.prepare('SELECT owner_session_id FROM projects WHERE id=?').get(project.id)).owner_session_id;
 await assert.rejects(async ()=>await payments.publish(owner,project.id));
 const order=await payments.checkout(owner,project.id,'share');
 const notice={out_trade_no:order.outTradeNo,total_amount:'1.99',app_id:merchant.appId,seller_id:merchant.sellerId,trade_status:'TRADE_SUCCESS',trade_no:'synthetic-trade'};
 const canonical=Object.keys(notice).sort().map(k=>`${k}=${notice[k]}`).join('&');
 await payments.notify({...notice,sign_type:'RSA2',sign:sign('sha256',Buffer.from(canonical),keys.privateKey).toString('base64')});
 const share=await payments.publish(owner,project.id);
 const publicShare=await request(`/api/shares/${share.token}`,'GET',undefined,{},true);
 assert.equal(publicShare.status,200);
 assert.deepEqual(highlightStates((await publicShare.json()).config),highlightStates(result.config));
 const shared=await request(`/api/shares/${share.token}/media/${imageId}`,'GET',undefined,{},true);assert.equal(shared.status,200);assert.equal(shared.headers.get('cache-control'),'no-store');assert.deepEqual(Buffer.from(await shared.arrayBuffer()),png);
 assert.equal((await request(`/api/shares/${share.token}/media/not_referenced`,'GET',undefined,{},true)).status,404);
 // Updating the current config must not break the already published snapshot.
 const withoutImage=structuredClone(result.config);withoutImage.content.resume.sections.find(section=>section.kind==='projects').items[0].supplement.images=[];
 await payments.updateProject(owner,project.id,withoutImage);
 assert.equal((await request(`/api/shares/${share.token}/media/${imageId}`,'GET',undefined,{},true)).status,200);
 await payments.updateProject(owner,project.id,result.config);
 assert.equal((await request(`/api/resumes/${parsed.resumeId}`,'DELETE')).status,200);
 assert.equal((await request(`/api/showcase-media/${imageId}`)).status,200);
 assert.equal((await request(`/api/resumes/${parsed.resumeId}/source`)).status,404);
 const download=await payments.issueDownload(owner,project.id);
 const exported=await request(`/api/downloads/${download.token}`);assert.equal(exported.status,200);
 const html=await exported.text();
 assert.match(html,/合成补充正文/);
 const exportedConfig=JSON.parse(html.match(/<script type="application\/json" id="buildurprofile-config">([\s\S]*?)<\/script>/)[1]);
 assert.deepEqual(highlightStates(exportedConfig),highlightStates(result.config));
 await payments.revokeShare(owner,project.id,share.token);
 assert.equal((await request(`/api/shares/${share.token}/media/${imageId}`,'GET',undefined,{},true)).status,404);
 const newer=await payments.publish(owner,project.id);time+=365*86400000;
 assert.notEqual(newer.token,share.token);
 assert.equal((await request(`/api/shares/${newer.token}/media/${imageId}`,'GET',undefined,{},true)).status,200);
 await payments.updateProject(owner,project.id,withoutImage);
 assert.equal((await request(`/api/shares/${newer.token}/media/${imageId}`,'GET',undefined,{},true)).status,200);
 assert.equal((await payments.publish(owner,project.id)).token,newer.token);
 assert.equal((await request(`/api/shares/${newer.token}/media/${imageId}`,'GET',undefined,{},true)).status,404);
 await payments.deleteProject(owner,project.id);
 assert.equal((await request(`/api/showcase-media/${imageId}`)).status,404);
 assert.equal((await request(`/api/shares/${newer.token}/media/${imageId}`,'GET',undefined,{},true)).status,404);
 assert.equal((await(await request(`/api/generations/${queued.id}`)).json()).status,'EXPIRED');
});

test('expired abandoned queued copies are collected and malformed generation requests return 400',async (t)=>{
 const s=await setup(t),id=(await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png)).imageId;
 s.draft.sections[0].items[0].supplements={text:'',links:[],images:[{imageId:id,caption:''}]};
 s.input.revision=(await s.queue.patch('owner',s.draft.resumeId,{revision:1,draft:s.draft})).revision;
 await assert.rejects(async ()=>await s.service.enqueueResume('owner',{...s.input,idempotencyKey:undefined}),e=>e.status===400);
 const task=await s.service.enqueueResume('owner',s.input);
 s.advance();await s.service.cleanupResumeMedia();
 assert.equal((await s.service.getTask('owner',task.id)).status,'FAILED');
 assert.equal((await s.db.prepare('SELECT count(*) n FROM showcase_media').get()).n,0);
});

test('unsaved uploads can be recovered after reload without deleting another editor uploads',async (t)=>{
 const s=await setup(t),item=s.draft.sections[0].items[0];
 const ids=await Promise.all(Array.from({length:6},async ()=>(await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png,item.itemId)).imageId));
 assert.equal((await s.queue.pendingImages('owner',s.draft.resumeId)).images.length,6);
 await assert.rejects(async ()=>await s.queue.pendingImages('other',s.draft.resumeId));
 const saved=await s.queue.patch('owner',s.draft.resumeId,{revision:1,draft:s.draft});
 // Saving an unchanged draft cannot blindly purge uploads from another active editor.
 assert.equal((await s.queue.pendingImages('owner',s.draft.resumeId)).images.length,6);
 await s.queue.deleteImage('owner',s.draft.resumeId,ids[0]);
 assert.equal((await s.queue.pendingImages('owner',s.draft.resumeId)).images.length,5);
 const replacement=(await s.queue.saveImage('owner',s.draft.resumeId,'image/png',png,item.itemId)).imageId;
 saved.draft.sections[0].items[0].supplements={text:'',links:[],images:[{imageId:replacement,caption:''}]};
 await s.queue.patch('owner',s.draft.resumeId,{revision:saved.revision,draft:saved.draft});
 assert.equal((await s.queue.pendingImages('owner',s.draft.resumeId)).images.length,5);
 await assert.rejects(async ()=>await s.queue.deleteImage('owner',s.draft.resumeId,replacement));
 assert.deepEqual(Buffer.from((await s.queue.readImage('owner',s.draft.resumeId,ids[1])).bytes),png);
});

test('reuses the project for a repeat generation and for saving the equivalent portrait', async t => {
  const s = await setup(t);
  const time = Date.parse(source.uploadedAt);
  const {createPaymentService} = await import('../../web/src/server/service.mjs');
  const payments = createPaymentService(s.db, {gateway:null,paymentConfig:null,now:()=>time});
  const base = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/agent-golden.v1.json',import.meta.url))).expected.config;
  async function generate(key) {
    const queued = await s.service.enqueueResume('owner', {...s.input,idempotencyKey:key});
    const lease = await s.service.leaseNext();
    assert.equal(lease.id,queued.id);
    await s.service.complete(queued.id,{leaseToken:lease.lease_token,config:{...base,templateId:s.input.templateId,content:JSON.parse(lease.brief_json).content}});
    return s.service.getTask('owner',queued.id);
  }
  const first = await generate('first');
  assert.equal((await generate('repeat')).projectId, first.projectId);
  const portrait = { ...first.config, heroArtwork:{assetUrl:'data:image/png;base64,'+png.toString('base64'),styleId:'lofi-print-anime',alt:'合成头像'} };
  assert.equal((await payments.createProject('owner',portrait,s.draft.resumeId)).id,first.projectId);
  assert.deepEqual((await payments.listProjects('owner')).map(project=>project.id),[first.projectId]);
  assert.equal((await payments.getProject('owner',first.projectId)).config.heroArtwork.assetUrl,portrait.heroArtwork.assetUrl);
});

for(const templateId of ['pixel-world-v1','cyber-creator-v1','warm-macaron-v1'])test(`${templateId} automatically delivers the original PDF to visitors without putting it in the Agent task`,async t=>{
 const s=await setup(t), bytes=Buffer.from('%PDF-1.7\n% synthetic original\n%%EOF');
 const root=mkdtempSync(join(tmpdir(),'auto-resume-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const readResumeSource=async(owner,id)=>{assert.equal(owner,'owner');assert.equal(id,s.draft.resumeId);return bytes;};
 const service=createGenerationService({db:s.db,assetRoot:root,now:()=>Date.parse(source.uploadedAt),readResumeSource});
 const task=await service.enqueueResume('owner',{resumeId:s.draft.resumeId,revision:1,role:s.input.role,templateId,idempotencyKey:'auto-pdf'});
 const lease=await service.leaseNext({supportsPixelWorld:true,supportsTemplateGeneration:true});
 assert.doesNotMatch(lease.brief_json,/application\/pdf|publicResume/);
 const base=JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/agent-golden.v1.json',import.meta.url))).expected.config;
 await service.complete(task.id,{leaseToken:lease.lease_token,config:{...base,templateId,content:JSON.parse(lease.brief_json).content}});
 const result=await service.getTask('owner',task.id);
 const stored=JSON.parse((await s.db.prepare('SELECT config_json FROM projects WHERE id=?').get(result.projectId)).config_json);
 assert.deepEqual(Buffer.from(stored.publicResume.dataUrl.split(',')[1],'base64'),bytes);
 assert.doesNotMatch((await s.db.prepare('SELECT config_json FROM generations WHERE id=?').get(task.id)).config_json,/publicResume/);
 const payments=createPaymentService(s.db,{gateway:null,paymentConfig:null,readResumeSource,now:()=>Date.parse(source.uploadedAt)});
 await s.db.prepare('UPDATE projects SET config_json=? WHERE id=?').run(JSON.stringify({...stored,publicResume:undefined}),result.projectId);
 const backfilled=await payments.getProject('owner',result.projectId);
 assert.deepEqual(backfilled.config.publicResume,stored.publicResume);
 await assert.rejects(()=>payments.getProject('other',result.projectId),{status:404});
 await s.db.prepare('UPDATE resume_files SET expires_at=0 WHERE id=?').run(s.draft.fileId);
 assert.deepEqual((await payments.getProject('owner',result.projectId)).config.publicResume,stored.publicResume);
});
