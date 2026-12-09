import { createResumeRepository } from '../../../../packages/storage/src/resumes/repository.mjs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTestDatabase } from '../../../launcher/src/postgres-test-db.mjs';
import { createPaymentHttpServer } from '../../../web/src/server/http.mjs';

const root = mkdtempSync(join(tmpdir(), 'burp-resume-bridge-'));
const db = await openTestDatabase();
const owner = 'test-owner';
await db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(owner, Date.now(), Date.now() + 100_000);
const resumeRepository = createResumeRepository({ db, root });
const bytes = readFileSync(process.env.AGENT_TEST_PDF_PATH);
const { fileId } = await resumeRepository.upload(owner, bytes, 'synthetic.pdf', 'application/pdf');
const { resumeId } = await resumeRepository.queue.parse(owner, { fileId, idempotencyKey: 'bridge' });
const token = process.env.AGENT_SERVICE_TOKEN;
const server = createPaymentHttpServer({ db, service: {}, resumeRepository, agentToken: token, secret: Buffer.alloc(32, 7) });
server.listen(0, '127.0.0.1', () => {
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  process.stdout.write(JSON.stringify({ baseUrl, resumeId }) + '\n');
});
process.on('SIGTERM', () => server.close(async () => {
  await db.close();
  rmSync(root, { recursive: true, force: true });
}));
