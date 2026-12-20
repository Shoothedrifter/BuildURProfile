import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { openDatabase as openSqlite } from "../../../packages/storage/src/legacy-sqlite.mjs";
import { openTestDatabase, testDatabaseUrl, testSchema } from "./postgres-test-db.mjs";
import { migrateDatabase, openDatabase } from "../../../packages/storage/src/database.mjs";

const exec = promisify(execFile);
const config = "{}";

test("SQLite CLI preserves private data, leases, payment records and binary assets", async t => {
  const folder = mkdtempSync(join(tmpdir(), "buildurprofile-import-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const resumeRoot = join(folder, "pdf"), avatarRoot = join(folder, "avatar");
  mkdirSync(resumeRoot);
  mkdirSync(avatarRoot);
  const fileId = randomUUID(), avatarId = randomUUID(), now = Date.now();
  const pdf = Buffer.from("synthetic migration fixture");
  const binary = Buffer.from([0, 1, 254, 255]);
  writeFileSync(join(resumeRoot, fileId + ".pdf"), pdf);
  writeFileSync(join(avatarRoot, avatarId), binary);
  const snapshot = join(folder, "original.sqlite");
  const source = openSqlite(snapshot);
  source.prepare("INSERT INTO sessions VALUES(?,?,?)").run("owner", now, now + 1_000_000);
  source.prepare("INSERT INTO app_meta VALUES('payment_environment','sandbox')").run();
  source.prepare("INSERT INTO avatar_assets VALUES(?,?,?,?,?,?,?)").run(avatarId, "owner", "portrait", "image/png",
    join(avatarRoot, avatarId), now, now + 1_000_000);
  source.prepare("INSERT INTO resume_files(id,owner_session_id,file_name,size,page_count,uploaded_at,expires_at) VALUES(?,?,?,?,?,?,?)")
    .run(fileId, "owner", "fixture.pdf", pdf.length, 1, now, now + 1_000_000);
  source.prepare("INSERT INTO resumes(id,file_id,owner_session_id,status,created_at,updated_at) VALUES('resume',?,'owner','SUCCEEDED',?,?)")
    .run(fileId, now, now);
  source.prepare("INSERT INTO resume_blocks VALUES('resume','z-first','{}'),('resume','a-second','{}')").run();
  source.prepare("INSERT INTO resume_images(id,resume_id,content_type,data,created_at) VALUES('image','resume','image/png',?,?)").run(binary, now);
  source.prepare("INSERT INTO projects(id,owner_session_id,config_json,created_at,updated_at,resume_id) VALUES('project','owner',?,?,?,'resume')").run(config, now, now);
  source.prepare("INSERT INTO orders(out_trade_no,project_id,amount_fen,status,payment_env,created_at,updated_at) VALUES('order','project',199,'PAID','sandbox',?,?)").run(now, now);
  source.prepare("INSERT INTO payment_events(id,out_trade_no,trade_status,accepted_at) VALUES(17,'order','TRADE_SUCCESS',?)").run(now);
  source.prepare("INSERT INTO entitlements(project_id,status,granted_by_order,granted_at) VALUES('project','ACTIVE','order',?)").run(now);
  source.prepare("INSERT INTO shares(token,project_id,revision,config_json,created_at,expires_at) VALUES('share','project',1,?,?,?)").run(config, now, now + 1_000_000);
  source.prepare("INSERT INTO generations(id,owner_session_id,idempotency_key,workflow_version,status,next_attempt_at,created_at,updated_at) VALUES('task','owner','key','python-agent-v2','QUEUED',?,?,?)").run(now + 1000, now, now);
  source.close();

  const target = await openTestDatabase();
  t.after(() => target.close());
  const run = (command, ...options) => exec(process.execPath, [
    "scripts/postgresql.mjs", command, "--source", snapshot, "--resume-root", resumeRoot, "--avatar-root", avatarRoot, ...options
  ], { env: { ...process.env, DATABASE_URL: testDatabaseUrl(), DATABASE_SCHEMA: target.schema, PAYMENT_ENV: "sandbox" } });
  const preview = JSON.parse((await run("import", "--dry-run")).stdout);
  assert.equal(preview.status, "preflight-passed");
  assert.equal(preview.externalFiles, 2);
  assert.equal((await target.query("SELECT count(*) AS n FROM sessions")).rows[0].n, 0);

  await target.exec("ALTER TABLE orders ADD CONSTRAINT synthetic_rejection CHECK (amount_fen > 200)");
  await assert.rejects(run("import", "--apply"), error => JSON.parse(error.stderr.trim().split("\n").at(-1)).code === "23514");
  assert.equal((await target.query("SELECT count(*) AS n FROM sessions")).rows[0].n, 0);
  await target.exec("ALTER TABLE orders DROP CONSTRAINT synthetic_rejection");

  assert.equal(JSON.parse((await run("import", "--apply")).stdout).status, "imported");
  assert.equal(JSON.parse((await run("verify")).stdout).externalSha256, preview.externalSha256);
  await assert.rejects(run("import", "--apply"), error => JSON.parse(error.stderr.trim().split("\n").at(-1)).code === "TARGET_NOT_EMPTY");
  assert.deepEqual((await target.query("SELECT block_id FROM resume_blocks ORDER BY insertion_order")).rows.map(row => row.block_id),
    ["z-first", "a-second"]);
  assert.deepEqual((await target.query("SELECT data FROM resume_images")).rows[0].data, binary);
  assert.equal((await target.query("SELECT next_attempt_at FROM generations")).rows[0].next_attempt_at, now + 1000);
  assert.equal((await target.query("INSERT INTO payment_events(out_trade_no,trade_status,accepted_at) VALUES('order','TRADE_SUCCESS',$1) RETURNING id", [now])).rows[0].id, 18);
});

test("project unification keeps the paid project and removes duplicate records before adding uniqueness", async t => {
  const schema = testSchema();
  const db = openDatabase(testDatabaseUrl(), { schema });
  t.after(async () => {
    try { await db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    finally { await db.close(); }
  });
  await migrateDatabase(db, { through: 2 });
  await db.exec(`
    INSERT INTO sessions VALUES('owner',1,9999999999999);
    INSERT INTO app_meta VALUES('payment_environment','sandbox');
    INSERT INTO resume_files(id,owner_session_id,file_name,size,page_count,uploaded_at,expires_at)
      VALUES('file','owner','fixture.pdf',100,1,1,9999999999999);
    INSERT INTO resumes(id,file_id,owner_session_id,status,created_at,updated_at) VALUES('resume','file','owner','SUCCEEDED',1,1);
    INSERT INTO projects(id,owner_session_id,config_json,created_at,updated_at,resume_id)
      VALUES('paid-project','owner','{}',1,10,'resume'),('newer-project','owner','{}',1,20,'resume'),
        ('older-payment','owner','{}',1,5,'resume');
    INSERT INTO orders(out_trade_no,project_id,amount_fen,status,created_at,updated_at)
      VALUES('paid-order','paid-project',199,'PAID',1,1),('pending-order','newer-project',199,'PENDING',1,1),
        ('older-order','older-payment',199,'PAID',1,1);
    INSERT INTO entitlements(project_id,status,granted_by_order,granted_at)
      VALUES('paid-project','ACTIVE','paid-order',1),('older-payment','ACTIVE','older-order',1);
    INSERT INTO payment_events(out_trade_no,trade_status,accepted_at)
      VALUES('paid-order','TRADE_SUCCESS',1),('older-order','TRADE_SUCCESS',1);
    INSERT INTO shares(token,project_id,revision,config_json,created_at,expires_at)
      VALUES('keep-link','paid-project',1,'{}',1,9999999999999),('drop-link','newer-project',1,'{}',1,9999999999999);
    INSERT INTO downloads(token,project_id,revision,expires_at) VALUES('drop-download','newer-project',1,9999999999999);
    INSERT INTO deliveries(project_id,kind,status) VALUES('newer-project','export','DELIVERED');
    INSERT INTO github_deployments(id,project_id,revision,repo,stage,updated_at)
      VALUES('drop-deployment','newer-project',1,'fixture','failed',1);
    INSERT INTO generations(id,owner_session_id,idempotency_key,status,created_at,updated_at,project_id,resume_request_json,lease_token)
      VALUES('finished','owner','finished','SUCCEEDED',1,1,'newer-project',NULL,NULL),
        ('pending','owner','pending','RUNNING',1,1,NULL,'{"resumeId":"resume"}','old-lease');
  `);
  const preview = await exec(process.execPath, ["scripts/postgresql.mjs", "preview-project-unification"], {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl(), DATABASE_SCHEMA: schema }
  });
  assert.deepEqual(JSON.parse(preview.stdout), {
    duplicateProjects: 2, removedOrders: 2, removedPaidOrders: 1, removedUnsettledOrders: 1, removedShareLinks: 1
  });
  await assert.rejects(() => migrateDatabase(db, { paymentEnvironment: "production" }), /refusing production/);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM projects").get()).n, 3);
  await migrateDatabase(db, { paymentEnvironment: "sandbox" });
  await migrateDatabase(db);
  assert.deepEqual(await db.prepare("SELECT id FROM projects").all(), [{ id: "paid-project" }]);
  assert.deepEqual(await db.prepare("SELECT out_trade_no FROM orders").all(), [{ out_trade_no: "paid-order" }]);
  assert.deepEqual(await db.prepare("SELECT out_trade_no FROM payment_events").all(), [{ out_trade_no: "paid-order" }]);
  assert.deepEqual(await db.prepare("SELECT token FROM shares").all(), [{ token: "keep-link" }]);
  assert.deepEqual(await db.prepare("SELECT id,status,lease_token FROM generations").all(), [
    { id: "pending", status: "CANCELLED", lease_token: null }
  ]);
  assert.equal((await db.prepare("SELECT status FROM entitlements WHERE project_id='paid-project'").get()).status, "ACTIVE");
  await assert.rejects(() => db.exec(`INSERT INTO projects(id,owner_session_id,config_json,created_at,updated_at,resume_id)
    VALUES('duplicate','owner','{}',1,1,'resume')`), { code: "23505" });
});

test("workflow retirement fences old leases and preserves current tasks and saved records", async t => {
  const schema = testSchema();
  const db = openDatabase(testDatabaseUrl(), { schema });
  t.after(async () => {
    try { await db.exec('DROP SCHEMA "' + schema + '" CASCADE'); }
    finally { await db.close(); }
  });
  await migrateDatabase(db, { through: 5 });
  await db.exec(`
    INSERT INTO sessions VALUES ('owner',1,9999999999999);
    INSERT INTO avatar_assets(id,owner_session_id,kind,path,mime,created_at,expires_at)
      VALUES ('photo','owner','portrait','fixture.png','image/png',1,9999999999999);
    INSERT INTO resume_files(id,owner_session_id,file_name,size,page_count,uploaded_at,expires_at)
      VALUES ('f1','owner','one.pdf',1,1,1,9999999999999),('f2','owner','two.pdf',1,1,1,9999999999999);
    INSERT INTO resumes(id,file_id,owner_session_id,status,draft_json,created_at,updated_at)
      VALUES ('pending','f1','owner','RUNNING',NULL,1,1),('ready','f2','owner','SUCCEEDED','{}',1,1);
    INSERT INTO resume_parse_tasks(id,resume_id,owner_session_id,file_id,workflow_version,idempotency_key,status,
         lease_token,lease_until,worker_id,candidate_id,created_at,updated_at)
      VALUES ('initial','pending','owner','f1','resume-parse-v5','initial','RUNNING','old',9999999999999,'worker',NULL,1,1),
             ('saved','ready','owner','f2','resume-parse-v6','saved','SUCCEEDED',NULL,NULL,NULL,NULL,1,1),
             ('candidate','ready','owner','f2','resume-parse-v7','candidate','CANCELLING','old',9999999999999,'worker','candidate',1,1),
             ('previous','ready','owner','f2','resume-parse-v8','previous','RUNNING','old',9999999999999,'worker','previous',1,1);
    INSERT INTO generations(id,owner_session_id,idempotency_key,workflow_version,status,portrait_asset_id,style_id,
         lease_token,lease_until,created_at,updated_at)
      VALUES ('base-old','owner','base-old','python-agent-v6','RUNNING',NULL,NULL,'old',9999999999999,1,1),
             ('pixel-old','owner','pixel-old','python-agent-v7','QUEUED','photo','pixel-halfbody-v1',NULL,NULL,1,1),
             ('wibi','owner','wibi','python-agent-v6','QUEUED','photo','lofi-print-anime',NULL,NULL,1,1),
             ('cyber','owner','cyber','python-agent-v6','RUNNING','photo','cyber-lofi-print-v1','active',9999999999999,1,1),
             ('pixel','owner','pixel','python-agent-v11','QUEUED','photo','pixel-halfbody-v1',NULL,NULL,1,1),
             ('saved','owner','saved','python-agent-v10','SUCCEEDED','photo','pixel-halfbody-v1',NULL,NULL,1,1);
  `);
  await migrateDatabase(db, { through: 6 });
  await db.exec(`
    INSERT INTO resume_parse_tasks(id,resume_id,owner_session_id,file_id,workflow_version,
      idempotency_key,status,candidate_id,created_at,updated_at)
    VALUES ('current','ready','owner','f2','resume-parse-v9','current','QUEUED','current',1,1);
  `);
  await migrateDatabase(db);
  await migrateDatabase(db);
  const taskQuery = "SELECT id,status,lease_token FROM ";
  assert.deepEqual((await db.query(taskQuery + "resume_parse_tasks ORDER BY id")).rows, [
    { id:"candidate",status:"CANCELLED",lease_token:null }, { id:"current",status:"QUEUED",lease_token:null },
    { id:"initial",status:"FAILED",lease_token:null }, { id:"previous",status:"FAILED",lease_token:null },
    { id:"saved",status:"SUCCEEDED",lease_token:null }
  ]);
  assert.deepEqual((await db.query(taskQuery + "generations ORDER BY id")).rows, [
    { id:"base-old",status:"FAILED",lease_token:null }, { id:"cyber",status:"RUNNING",lease_token:"active" },
    { id:"pixel",status:"QUEUED",lease_token:null }, { id:"pixel-old",status:"FAILED",lease_token:null },
    { id:"saved",status:"SUCCEEDED",lease_token:null }, { id:"wibi",status:"FAILED",lease_token:null }
  ]);
  assert.deepEqual((await db.query("SELECT id,status,draft_json FROM resumes ORDER BY id")).rows, [
    { id:"pending",status:"FAILED",draft_json:null }, { id:"ready",status:"SUCCEEDED",draft_json:"{}" }
  ]);
});

test("migration 008 extends only live shares without changing tokens or snapshots", async t => {
  const schema = testSchema();
  const db = openDatabase(testDatabaseUrl(), { schema });
  t.after(async () => {
    try { await db.exec('DROP SCHEMA "' + schema + '" CASCADE'); }
    finally { await db.close(); }
  });
  await migrateDatabase(db, { through: 7 });
  await db.exec(`
    INSERT INTO sessions VALUES ('owner',1,9999999999999);
    INSERT INTO projects(id,owner_session_id,config_json,created_at,updated_at,deleted_at)
      SELECT id,'owner','{}',1,1,CASE WHEN id='deleted' THEN 2 END
      FROM unnest(ARRAY['live','expired','revoked','deleted','inactive']) AS id;
    INSERT INTO orders(out_trade_no,project_id,amount_fen,status,created_at,updated_at)
      SELECT id,id,199,'PAID',1,1 FROM projects;
    INSERT INTO entitlements(project_id,status,granted_by_order,granted_at)
      SELECT id,CASE WHEN id='inactive' THEN 'REVOKED' ELSE 'ACTIVE' END,id,1 FROM projects;
    INSERT INTO shares(token,project_id,revision,config_json,created_at,expires_at,revoked_at)
      SELECT id,id,2,'{"saved":true}',1,CASE WHEN id='expired' THEN 2 ELSE 9999999999999 END,
        CASE WHEN id='revoked' THEN 2 END FROM projects;
  `);
  await migrateDatabase(db);
  await migrateDatabase(db);
  const rows = await db.prepare("SELECT * FROM shares ORDER BY token").all();
  assert.deepEqual(rows.map(row => [row.token, row.expires_at, row.revoked_at]), [
    ["deleted", 9999999999999, null], ["expired", 2, null], ["inactive", 9999999999999, null],
    ["live", null, null], ["revoked", 9999999999999, 2]
  ]);
  assert.ok(rows.every(row => row.revision === 2 && row.config_json === '{"saved":true}'));
});
