import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTestDatabase } from '../../../launcher/src/postgres-test-db.mjs';
import { createGenerationService } from '../../../../packages/storage/src/generations.mjs';
import { createPaymentHttpServer } from '../../../web/src/server/http.mjs';
import { normalizeResumeDraft } from '../../../../packages/contracts/src/resume-draft.ts';
import { createPaymentService } from '../../../web/src/server/service.mjs';

const root = mkdtempSync(join(tmpdir(), 'burp-current-bridge-'));
const db = await openTestDatabase();
const generationService = createGenerationService({ db, assetRoot: join(root, 'assets'), minPixels: 1 });
const service = createPaymentService(db, { gateway: null, paymentConfig: null,
  readHeroPhotoAsset: (owner, id) => generationService.readAsset(owner, id, 'portrait') });
const server = createPaymentHttpServer({ db, service, generationService,
  agentToken: process.env.AGENT_SERVICE_TOKEN, secret: Buffer.alloc(32, 8) });
server.listen(0, '127.0.0.1', async () => {
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const session = await fetch(baseUrl + '/api/session');
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const csrfToken = (await session.json()).csrfToken;
  const owner = (await db.prepare('SELECT id FROM sessions').get()).id;
  const draft = normalizeResumeDraft(JSON.parse(readFileSync('packages/contracts/fixtures/resume-draft.v1.json', 'utf8')));
  draft.revision = 1;
  const time = Date.now();
  await db.prepare('INSERT INTO resume_files(id,owner_session_id,file_name,size,page_count,uploaded_at,expires_at) VALUES(?,?,?,?,?,?,?)')
    .run(draft.fileId, owner, 'synthetic.pdf', 100, 1, time, time + 30 * 86400000);
  await db.prepare("INSERT INTO resumes(id,file_id,owner_session_id,status,draft_json,revision,created_at,updated_at) VALUES(?,?,?,'SUCCEEDED',?,1,?,?)")
    .run(draft.resumeId, draft.fileId, owner, JSON.stringify(draft), time, time);
  process.stdout.write(JSON.stringify({ baseUrl, cookie, csrfToken, resumeId: draft.resumeId }) + '\n');
});
process.on('SIGTERM', () => server.close(async () => { await db.close(); rmSync(root, { recursive: true, force: true }); }));
