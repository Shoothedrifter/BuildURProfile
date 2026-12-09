import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTestDatabase } from './postgres-test-db.mjs';
import { createGenerationService } from '../../../packages/storage/src/generations.mjs';
import { createRequestHandler, dispatchWebRequest } from '../../web/src/server/http.mjs';
import { normalizeResumeDraft } from '../../../packages/contracts/src/resume-draft.ts';

test('public generation rejects retired requests while existing tasks remain readable and cancellable', async t => {
  const db = await openTestDatabase();
  const root = mkdtempSync(join(tmpdir(), 'burp-retired-generation-'));
  t.after(async () => { await db.close(); rmSync(root, { recursive: true, force: true }); });
  const generationService = createGenerationService({ db, assetRoot: root });
  const handler = createRequestHandler({ db, service: {}, generationService, secret: Buffer.alloc(32, 9) });
  const start = await dispatchWebRequest(new Request('http://test/api/session'), handler);
  const cookie = start.headers.get('set-cookie').split(';')[0];
  const csrf = (await start.json()).csrfToken;
  const session = await db.prepare('SELECT id FROM sessions').get();
  const golden = JSON.parse(readFileSync('packages/contracts/fixtures/agent-golden.v1.json', 'utf8'));
  const brief = golden.input?.brief ?? { role: golden.input.role, answers: golden.input.answers, content: golden.input.content };
  const task = { id: 'existing-old-task' };
  await db.prepare("INSERT INTO generations(id,owner_session_id,idempotency_key,workflow_version,status,brief_json,created_at,updated_at) VALUES(?,?,?,'python-agent-v2','QUEUED',?,?,?)")
    .run(task.id, session.id, task.id, JSON.stringify(brief), Date.now(), Date.now());
  const request = (path, method = 'GET', body, token = csrf) => dispatchWebRequest(new Request('http://test/api/' + path, {
    method, headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': token },
    ...(body ? { body: JSON.stringify(body) } : {})
  }), handler);
  for (const payload of [{ brief, idempotencyKey: 'new-old-task' },
    { brief, idempotencyKey: 'existing-old-task' },
    { resumeId: 'saved-resume', revision: 1, role: brief.role, answers: brief.answers, idempotencyKey: 'answers' }]) {
    const response = await request('generations', 'POST', payload);
    assert.equal(response.status, 410);
    assert.equal((await response.json()).errorCode, 'LEGACY_GENERATION_RETIRED');
  }
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM generations').get()).count, 1);
  assert.equal((await request('generations/' + task.id)).status, 200);
  assert.equal((await request('generations/' + task.id + '/cancel', 'POST', {})).status, 200);
  assert.equal((await request('generations', 'POST', { brief }, 'wrong')).status, 403);
});

async function savedResume(t) {
  const db = await openTestDatabase();
  const root = mkdtempSync(join(tmpdir(), 'burp-current-generation-'));
  t.after(async () => { await db.close(); rmSync(root, { recursive: true, force: true }); });
  let time = Date.now();
  const service = createGenerationService({ db, assetRoot: root, now: () => time });
  const handler = createRequestHandler({ db, service: {}, generationService: service, secret: Buffer.alloc(32, 9) });
  const session = await dispatchWebRequest(new Request('http://test/api/session'), handler);
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const csrf = (await session.json()).csrfToken;
  const owner = (await db.prepare('SELECT id FROM sessions').get()).id;
  const draft = normalizeResumeDraft(JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json', 'utf8')));
  draft.revision = 1;
  await db.prepare('INSERT INTO resume_files(id,owner_session_id,file_name,size,page_count,uploaded_at,expires_at) VALUES(?,?,?,?,?,?,?)')
    .run(draft.fileId, owner, 'synthetic.pdf', 100, 1, time, time + 30 * 86400000);
  await db.prepare("INSERT INTO resumes(id,file_id,owner_session_id,status,draft_json,revision,created_at,updated_at) VALUES(?,?,?,'SUCCEEDED',?,1,?,?)")
    .run(draft.resumeId, draft.fileId, owner, JSON.stringify(draft), time, time);
  const input = { resumeId: draft.resumeId, revision: 1, role: 'frontend-creative-developer',
    templateId: 'cyber-creator-v1', idempotencyKey: 'current-request' };
  const post = async (body, sessionCookie = cookie) => dispatchWebRequest(new Request('http://test/api/generations', {
    method: 'POST', headers: { cookie: sessionCookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify(body)
  }), handler);
  return { db, service, handler, owner, draft, input, post, expire: () => { time += 31 * 86400000; },
    save: () => db.prepare('UPDATE resumes SET draft_json=? WHERE id=?').run(JSON.stringify(draft), draft.resumeId) };
}

for (const templateId of ['cyber-creator-v1', 'pixel-world-v1', 'warm-macaron-v1']) {
  test(`HTTP saved draft generates ${templateId}, fences completion and keeps private facts out`, async t => {
    const s = await savedResume(t);
    const input = { ...s.input, templateId };
    const response = await s.post(input);
    assert.equal(response.status, 201);
    const task = await response.json();
    assert.equal((await (await s.post(input)).json()).id, task.id);
    assert.equal((await s.post({ ...input, revision: 2 })).status, 409);
    assert.equal((await s.post({ ...input, content: {}, idempotencyKey: 'injected' })).status, 400);
    assert.equal((await s.post({ ...input, portraitAssetId: 'portrait_synthetic',
      styleId: 'cyber-lofi-print-v1', idempotencyKey: 'portrait-in-base' })).status, 400);
    const row = await s.service.leaseNext({ supportsPixelWorld: true });
    const brief = JSON.parse(row.brief_json);
    assert.equal(brief.templateId, templateId);
    assert.equal(brief.content.resume.version, 'resume-v3');
    assert.equal(brief.content.profile.name, '合成用户');
    assert.equal(brief.answers, undefined);
    assert.doesNotMatch(row.brief_json, /秘密电话|sourceBlockIds|sourceRefs|confidence/);
    const base = JSON.parse(readFileSync('packages/contracts/fixtures/agent-golden.v3.json', 'utf8')).expected.config;
    const config = { ...base, templateId, content: brief.content };
    await assert.rejects(s.service.complete(task.id, { leaseToken: row.lease_token,
      config: { ...config, templateId: templateId === 'cyber-creator-v1' ? 'warm-macaron-v1' : 'cyber-creator-v1' } }), { status: 400 });
    assert.equal(await s.service.complete(task.id, { leaseToken: row.lease_token, config }), true);
    const result = await s.service.getTask(s.owner, task.id);
    assert.ok(result.projectId);
    assert.equal(result.config.templateId, templateId);
    const stored = await s.db.prepare('SELECT config_json FROM projects WHERE id=?').get(result.projectId);
    assert.equal(JSON.parse(stored.config_json).templateId, templateId);
  });
}

for (const [email, phone, expected] of [[true, false, 201], [false, true, 201], [true, true, 201], [false, false, 400]]) {
  test(`HTTP generation identity requires one contact: email=${email}, phone=${phone}`, async t => {
    const s = await savedResume(t);
    const facts = s.draft.sections[0].items[0].facts;
    facts.find(fact => fact.key === 'email').included = email;
    Object.assign(facts.find(fact => fact.key === 'phone'), { included: phone, value: '13900000000' });
    s.draft.sections[0].visible = false;
    await s.save();
    assert.equal((await s.post(s.input)).status, expected);
    assert.equal((await s.db.prepare('SELECT count(*) n FROM generations').get()).n, expected === 201 ? 1 : 0);
  });
}

test('HTTP generation checks draft revision, expiration and session ownership before enqueueing', async t => {
  const s = await savedResume(t);
  assert.equal((await s.post({ ...s.input, revision: 2 })).status, 409);
  const foreign = await dispatchWebRequest(new Request('http://test/api/session'), s.handler);
  const cookie = foreign.headers.get('set-cookie').split(';')[0];
  const csrf = (await foreign.json()).csrfToken;
  const response = await dispatchWebRequest(new Request('http://test/api/generations', {
    method: 'POST', headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify(s.input)
  }), s.handler);
  assert.equal(response.status, 404);
  s.expire();
  assert.equal((await s.post(s.input)).status, 404);
  assert.equal((await s.db.prepare('SELECT count(*) n FROM generations').get()).n, 0);
});
