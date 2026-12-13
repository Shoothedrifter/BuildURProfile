import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openTestDatabase } from "./postgres-test-db.mjs";
import { createPaymentService } from "../../web/src/server/service.mjs";
import { createGenerationService } from "../../web/src/server/generations.mjs";
import { createRequestHandler, dispatchWebRequest } from "../../web/src/server/http.mjs";
import { buildStaticHtml } from "../../web/src/server/export.mjs";

const DAY = 86400000;
const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl3AAAASUVORK5CYII=";
const dataUrl = `data:image/png;base64,${image}`;
const merchant = { mode: "sandbox", priceFen: 199, appId: "sandbox-app", sellerId: "seller-1",
  sellerEmail: null, publicBaseUrl: "http://test" };
const capabilities = { supportsPixelWorld: true, supportsPixelLayeredHairAvatar: true, supportsPixelClothingAvatar: true };
let db, generation, service, assetRoot, time, sequence;
const gateway = { verifyNotify: () => true, pagePay: async () => "<form>synthetic signed-gateway fixture</form>", query: async () => null };
const pixelConfig = () => {
  const { expected: { config } } = JSON.parse(readFileSync("packages/contracts/fixtures/agent-golden.v3.json", "utf8"));
  for (const section of config.content.resume.sections) for (const item of section.items) item.supplement.images = [];
  return { ...config, templateId: "pixel-world-v1" };
};
const paymentService = () => createPaymentService(db, { gateway, paymentConfig: merchant, now: () => time,
  readPixelAvatarAsset: (owner, id) => generation.readArtworkAsset(owner, id) });
const artwork = () => ({ assetUrl: dataUrl, styleId: "pixel-halfbody-v1", alt: "个人像素头像" });

beforeEach(async () => {
  time = 100000;
  sequence = 0;
  db = await openTestDatabase();
  await db.prepare("INSERT INTO sessions(id,created_at,expires_at) VALUES('owner',0,9999999999999),('other',0,9999999999999)").run();
  assetRoot = mkdtempSync(join(tmpdir(), "burp-pixel-share-"));
  generation = createGenerationService({ db, assetRoot, minPixels: 1, pixelAvatarEnabled: true, now: () => time });
  service = paymentService();
});
afterEach(async () => {
  try { await db?.close(); }
  finally { if (assetRoot) rmSync(assetRoot, { recursive: true, force: true }); }
});

async function completedAvatar(owner = "owner", workflow = "python-agent-v11") {
  const base = pixelConfig();
  const photo = await generation.savePortrait(owner, dataUrl);
  const task = await generation.enqueue(owner, { config: base, portraitAssetId: photo.id,
    idempotencyKey: `pixel-share-${++sequence}` });
  const lease = await generation.leaseNext(capabilities);
  assert.equal(lease.id, task.id);
  assert.equal(lease.workflow_version, "python-agent-v11");
  const assetId = await generation.storeOutput(task.id, { bytes: Buffer.from(image, "base64"), mime: "image/png" }, lease.lease_token);
  assert.equal(await generation.complete(task.id, { config: base, leaseToken: lease.lease_token }), true);
  // Existing v10 output has the same original layered-art delivery contract.
  if (workflow === "python-agent-v10") await db.prepare("UPDATE generations SET workflow_version=? WHERE id=?").run(workflow, task.id);
  return { assetId, taskId: task.id, photoId: photo.id, base };
}

async function unlock(projectId, owner = "owner") {
  const order = await service.checkout(owner, projectId, "share");
  assert.ok(order.paymentHtml.includes("synthetic"));
  // A fake signature-verification gateway exercises the normal notice path;
  // these tests neither call Alipay nor write entitlement rows directly.
  await service.notify({ out_trade_no: order.outTradeNo, total_amount: "1.99", app_id: merchant.appId,
    seller_id: merchant.sellerId, trade_status: "TRADE_SUCCESS", trade_no: `synthetic-${++sequence}` });
}

for (const workflow of ["python-agent-v10", "python-agent-v11"]) {
  test(`saving a completed owned ${workflow} avatar embeds authoritative bytes in the project`, async () => {
    const { assetId, base } = await completedAvatar("owner", workflow);
    const project = await service.createProject("owner", base, undefined, { pixelAvatarAssetId: assetId });
    assert.deepEqual(project.config.heroArtwork, artwork());
    assert.deepEqual((await service.getProject("owner", project.id)).config.heroArtwork, artwork());
    const row = await db.prepare("SELECT config_json FROM projects WHERE id=?").get(project.id);
    assert.ok(row.config_json.includes(dataUrl));
    assert.ok(!row.config_json.includes(`/api/hero-assets/${assetId}`));
    assert.equal(project.paid, false);
    const download = await service.issueDownload("owner", project.id);
    assert.deepEqual((await service.getDownload("owner", download.token)).config.heroArtwork, artwork());
    await assert.rejects(() => service.publish("owner", project.id), { status: 402 });
  });
}

test("saving by asset ID rejects untrusted ownership, provenance, status, template and missing bytes", async () => {
  const { assetId, taskId, photoId, base } = await completedAvatar();
  const project = await service.createProject("owner", base);
  const options = { pixelAvatarAssetId: assetId };
  const rejectSave = async (owner = "owner", config = base, selected = options) => {
    await assert.rejects(() => service.createProject(owner, config, undefined, selected), { status: 400 });
    if (owner === "owner") await assert.rejects(() => service.updateProject(owner, project.id, config, project.revision, undefined, selected), { status: 400 });
    assert.equal((await service.getProject("owner", project.id)).revision, project.revision);
    assert.equal((await service.getProject("owner", project.id)).config.heroArtwork, undefined);
  };
  await rejectSave("other");
  await rejectSave("owner", base, { pixelAvatarAssetId: photoId });
  for (const value of ["invalid", null, "00000000-0000-4000-8000-000000000000"])
    await rejectSave("owner", base, { pixelAvatarAssetId: value });
  await rejectSave("owner", { ...base, templateId: "cyber-creator-v1" });
  for (const [column, invalid, valid] of [["workflow_version", "python-agent-v9", "python-agent-v11"],
    ["style_id", "wibi-v1", "pixel-halfbody-v1"], ["status", "FAILED", "SUCCEEDED"]]) {
    await db.prepare(`UPDATE generations SET ${column}=? WHERE id=?`).run(invalid, taskId);
    try { await rejectSave(); }
    finally { await db.prepare(`UPDATE generations SET ${column}=? WHERE id=?`).run(valid, taskId); }
  }
  await db.prepare("UPDATE avatar_assets SET expires_at=? WHERE id=?").run(time, assetId);
  try { await rejectSave(); }
  finally { await db.prepare("UPDATE avatar_assets SET expires_at=? WHERE id=?").run(time + DAY, assetId); }
  const row = await db.prepare("SELECT path FROM avatar_assets WHERE id=?").get(assetId);
  rmSync(row.path);
  await rejectSave();
});

test("a saved personal avatar survives source cleanup, service recreation, checkout, formal sharing and HTML export", async () => {
  const { assetId, base } = await completedAvatar();
  const project = await service.createProject("owner", base, undefined, { pixelAvatarAssetId: assetId });
  const row = await db.prepare("SELECT path FROM avatar_assets WHERE id=?").get(assetId);
  time += 8 * DAY;
  assert.ok(await generation.purgeExpired() >= 2);
  assert.equal(existsSync(row.path), false);
  assert.equal((await db.prepare("SELECT path FROM avatar_assets WHERE id=?").get(assetId)).path, "");
  await assert.rejects(() => generation.readArtworkAsset("owner", assetId), { status: 404 });
  // Reopening a service without an asset reader proves delivery is persisted.
  service = createPaymentService(db, { gateway, paymentConfig: merchant, now: () => time });
  assert.deepEqual((await service.getProject("owner", project.id)).config.heroArtwork, artwork());
  const free = await service.issueDownload("owner", project.id);
  assert.deepEqual((await service.getDownload("owner", free.token)).config.heroArtwork, artwork());
  await assert.rejects(() => service.publish("owner", project.id), { status: 402 });
  await unlock(project.id);
  const share = await service.publish("owner", project.id);
  const shared = await service.readShare(share.token);
  assert.deepEqual(shared.config.heroArtwork, artwork());
  assert.equal((await service.publish("owner", project.id)).token, share.token);
  const exported = await service.getDownload("owner", free.token);
  for (const config of [shared.config, exported.config]) {
    const html = buildStaticHtml(config, "", "");
    assert.ok(html.includes(dataUrl));
    assert.ok(!html.includes("/api/hero-assets/"));
    const defaultArt = readFileSync("apps/web/public/pixel-world-base.svg").toString("base64");
    assert.ok(!html.includes(`data:image/svg+xml;base64,${defaultArt}`));
  }
});

test("raw pixel data URLs cannot create or replace an avatar, while exact saved art remains editable after expiry", async () => {
  const { assetId, base } = await completedAvatar();
  await assert.rejects(() => service.createProject("owner", { ...base, heroArtwork: artwork() }), { status: 400 });
  const defaultProject = await service.createProject("owner", base);
  await assert.rejects(() => service.updateProject("owner", defaultProject.id, { ...base, heroArtwork: artwork() }, defaultProject.revision), { status: 400 });
  const selected = await service.updateProject("owner", defaultProject.id, base, defaultProject.revision, undefined, { pixelAvatarAssetId: assetId });
  assert.equal(selected.revision, defaultProject.revision + 1);
  assert.deepEqual(selected.config.heroArtwork, artwork());
  time += 8 * DAY;
  await generation.purgeExpired();
  const changed = structuredClone(selected.config);
  changed.content.profile.name = "合成作品主人";
  const updated = await service.updateProject("owner", selected.id, changed, selected.revision);
  assert.equal(updated.revision, selected.revision + 1);
  assert.equal(updated.config.content.profile.name, changed.content.profile.name);
  assert.deepEqual(updated.config.heroArtwork, artwork());
  const anotherDataUrl = `data:image/png;base64,${Buffer.concat([Buffer.from(image, "base64"), Buffer.from("variant")]).toString("base64")}`;
  const forged = { ...changed, heroArtwork: { ...artwork(), assetUrl: anotherDataUrl } };
  await assert.rejects(() => service.updateProject("owner", selected.id, forged, updated.revision), { status: 400 });
  await assert.rejects(() => service.updateProject("owner", selected.id, { ...changed,
    heroArtwork: { ...artwork(), alt: "altered untrusted art metadata" } }, updated.revision), { status: 400 });
  await assert.rejects(() => service.createProject("owner", updated.config), { status: 400 });
  assert.deepEqual((await service.getProject("owner", selected.id)).config, updated.config);
});

test("stale revisions and rolled-back saves preserve both the current project and the published avatar snapshot", async () => {
  const { assetId, base } = await completedAvatar();
  const project = await service.createProject("owner", base, undefined, { pixelAvatarAssetId: assetId });
  await unlock(project.id);
  const original = await service.publish("owner", project.id);
  const changed = structuredClone(project.config);
  changed.content.profile.name = "新的合成姓名";
  await assert.rejects(() => service.updateProject("owner", project.id, changed, project.revision + 1), { status: 409 });
  await assert.rejects(() => service.updateProject("owner", project.id, changed, project.revision, undefined,
    { pixelAvatarAssetId: "00000000-0000-4000-8000-000000000000" }), { status: 400 });
  await db.exec(`CREATE FUNCTION reject_pixel_share_save() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic transaction failure'; END; $$;
    CREATE TRIGGER reject_pixel_share_save BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION reject_pixel_share_save();`);
  try { await assert.rejects(() => service.updateProject("owner", project.id, changed, project.revision), /synthetic transaction failure/); }
  finally { await db.exec("DROP TRIGGER reject_pixel_share_save ON projects; DROP FUNCTION reject_pixel_share_save();"); }
  const unchanged = await service.getProject("owner", project.id);
  assert.equal(unchanged.revision, project.revision);
  assert.deepEqual(unchanged.config, project.config);
  assert.deepEqual((await service.readShare(original.token)).config, project.config);
  assert.equal((await service.publish("owner", project.id)).token, original.token);
  const updated = await service.updateProject("owner", project.id, changed, project.revision);
  assert.deepEqual((await service.readShare(original.token)).config, project.config);
  const replacement = await service.publish("owner", project.id);
  assert.notEqual(replacement.token, original.token);
  await assert.rejects(() => service.readShare(original.token), { status: 404 });
  assert.deepEqual((await service.readShare(replacement.token)).config, updated.config);
});

test("personal-avatar shares still respect explicit revocation, expiry and project deletion", async () => {
  const { assetId, base } = await completedAvatar();
  const project = await service.createProject("owner", base, undefined, { pixelAvatarAssetId: assetId });
  await unlock(project.id);
  const first = await service.publish("owner", project.id);
  await assert.rejects(() => service.revokeShare("other", project.id, first.token), { status: 404 });
  await service.revokeShare("owner", project.id, first.token);
  await assert.rejects(() => service.readShare(first.token), { status: 404 });
  const second = await service.publish("owner", project.id);
  time = second.expiresAt;
  await generation.purgeExpired();
  await assert.rejects(() => service.readShare(second.token), { status: 404 });
  const third = await service.publish("owner", project.id);
  const download = await service.issueDownload("owner", project.id);
  await assert.rejects(() => service.deleteProject("other", project.id), { status: 404 });
  await service.deleteProject("owner", project.id);
  await assert.rejects(() => service.getProject("owner", project.id), { status: 404 });
  await assert.rejects(() => service.readShare(third.token), { status: 404 });
  await assert.rejects(() => service.getDownload("owner", download.token), { status: 404 });
  assert.equal((await db.prepare("SELECT config_json FROM projects WHERE id=?").get(project.id)).config_json, "{}");
  assert.ok((await db.prepare("SELECT config_json FROM shares WHERE project_id=?").all(project.id)).every(row => row.config_json === "{}"));
});

test("HTTP JSON avatar saves enforce CSRF and ownership and deliver the saved avatar without query parameters", async () => {
  const handler = createRequestHandler({ db, service, paymentConfig: merchant, secret: Buffer.alloc(32, 5),
    htmlBuilder: config => buildStaticHtml(config, "", "") });
  const session = async () => {
    const response = await dispatchWebRequest(new Request("http://test/api/session"), handler);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    return { cookie, csrf: (await response.json()).csrfToken, owner: cookie.split("=")[1].split(".")[0] };
  };
  const owner = await session(), other = await session();
  const request = (path, method = "GET", body, who = owner, csrf = true) => dispatchWebRequest(new Request(`http://test${path}`, {
    method, headers: { cookie: who.cookie, ...(csrf ? { "x-csrf-token": who.csrf } : {}), "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), handler);
  const { assetId, base } = await completedAvatar(owner.owner);
  const body = { config: base, pixelAvatarAssetId: assetId };
  assert.equal((await request("/api/projects", "POST", body, owner, false)).status, 403);
  assert.equal((await request("/api/projects", "POST", body, other)).status, 400);
  const created = await request("/api/projects", "POST", body);
  assert.equal(created.status, 201);
  const project = await created.json();
  assert.deepEqual(project.config.heroArtwork, artwork());
  const path = `/api/projects/${project.id}`;
  assert.equal((await request(path, "PUT", { ...body, revision: project.revision }, owner, false)).status, 403);
  assert.equal((await request(path, "PUT", { ...body, revision: project.revision }, other)).status, 404);
  const edited = structuredClone(project.config);
  edited.content.profile.name = "HTTP 合成姓名";
  const saved = await request(path, "PUT", { config: edited, revision: project.revision, pixelAvatarAssetId: assetId });
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).config.heroArtwork, artwork());
  assert.equal((await request(`${path}/publish`, "POST")).status, 402);
  const issued = await request(`${path}/export`, "POST");
  assert.equal(issued.status, 200);
  const { url } = await issued.json();
  assert.equal(new URL(url, "http://test").search, "");
  const exported = await request(url);
  assert.equal(exported.status, 200);
  assert.ok((await exported.text()).includes(dataUrl));
  assert.equal((await request(url, "GET", undefined, other)).status, 404);
  await unlock(project.id, owner.owner);
  assert.equal((await request(`${path}/publish`, "POST", undefined, owner, false)).status, 403);
  const published = await request(`${path}/publish`, "POST");
  assert.equal(published.status, 200);
  const { token } = await published.json();
  const shared = await dispatchWebRequest(new Request(`http://test/api/shares/${token}`), handler);
  assert.equal(shared.status, 200);
  assert.deepEqual((await shared.json()).config.heroArtwork, artwork());
});
