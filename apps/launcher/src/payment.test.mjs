import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { bindPaymentEnvironment } from "../../web/src/server/database.mjs";
import { openTestDatabase as openDatabase } from "./postgres-test-db.mjs";
import { createPaymentService } from "../../web/src/server/service.mjs";
import { createGenerationService } from "../../web/src/server/generations.mjs";
import { buildStaticHtml } from "../../web/src/server/export.mjs";
import { createPaymentHttpServer, createRequestHandler, dispatchWebRequest } from "../../web/src/server/http.mjs";
import { createAlipayGateway } from "../../web/src/server/gateway.mjs";
import { loadSandboxPaymentEnv, paymentConfig, resolveRepoRoot } from "../../web/src/server/config.mjs";

const config = JSON.parse(readFileSync(new URL("../../web/src/demo/config.json", import.meta.url)));
let db, gateway, service, time;
const merchant = { mode: "sandbox", priceFen: 199, appId: "sandbox-app", sellerId: "seller-1", sellerEmail: null, publicBaseUrl: "http://127.0.0.1:5173" };
const paidNotice = (order, overrides = {}) => ({ out_trade_no: order.outTradeNo, total_amount: "1.99", app_id: "sandbox-app",
  seller_id: "seller-1", trade_status: "TRADE_SUCCESS", trade_no: "2026sandbox1", ...overrides });
const setupProject = async () => (await service.createProject("owner", config)).id;
const pixelConfig = () => {
  const { expected } = JSON.parse(readFileSync("packages/contracts/fixtures/agent-golden.v3.json", "utf8"));
  const base = expected.config;
  for (const section of base.content.resume.sections) for (const item of section.items) item.supplement.images = [];
  return { ...base, templateId: "pixel-world-v1" };
};

beforeEach(async () => {
  time = 100_000;
  db = await openDatabase();
  await db.prepare("INSERT INTO sessions(id,created_at,expires_at) VALUES('owner',0,9999999999999),('other',0,9999999999999)").run();
  gateway = { verifyNotify: () => true, pagePay: async () => "<form>official SDK form</form>", query: async () => null };
  service = createPaymentService(db, { gateway, paymentConfig: merchant, now: () => time });
});
afterEach(async () => await db.close());

test("concurrent checkout reuses one pending order and a server price snapshot", async () => {
  const id = await setupProject();
  const [a, b] = await Promise.all([service.checkout("owner", id, "share"), service.checkout("owner", id, "share")]);
  assert.equal(a.outTradeNo, b.outTradeNo);
  assert.equal(a.amountYuan, "1.99");
  assert.equal((await db.prepare("SELECT count(*) AS count FROM orders").get()).count, 1);
  assert.equal((await db.prepare("SELECT amount_fen FROM orders").get()).amount_fen, 199);
});

test("an owned v11 pixel IP can be exported without implicitly changing an unsaved project", async t => {
  const assetRoot = mkdtempSync(join(tmpdir(), "burp-pixel-delivery-"));
  t.after(() => rmSync(assetRoot, { recursive: true, force: true }));
  const base = pixelConfig();
  const { id, revision } = await service.createProject("owner", base);
  const generation = createGenerationService({ db, assetRoot, minPixels: 1, pixelAvatarEnabled: true, now: () => time });
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl3AAAASUVORK5CYII=";
  const photo = await generation.savePortrait("owner", `data:image/png;base64,${image}`);
  const task = await generation.enqueue("owner", { config: base, portraitAssetId: photo.id, idempotencyKey: "delivery-preview" });
  const lease = await generation.leaseNext({ supportsPixelWorld: true, supportsPixelLayeredHairAvatar: true, supportsPixelClothingAvatar: true });
  assert.equal(lease?.workflow_version, "python-agent-v11");
  const assetId = await generation.storeOutput(task.id, { bytes: Buffer.from(image, "base64"), mime: "image/png" }, lease.lease_token);
  assert.equal(await generation.complete(task.id, { config: base, leaseToken: lease.lease_token }), true);
  const { heroArtwork, config: unchanged } = await generation.getTask("owner", task.id);
  assert.equal(heroArtwork.assetUrl, `/api/hero-assets/${assetId}`);
  const withPortrait = { ...unchanged, heroArtwork };
  await assert.rejects(async () => await service.createProject("owner", withPortrait), { status: 400 });
  await assert.rejects(async () => await service.updateProject("owner", id, withPortrait), { status: 400 });
  await assert.rejects(async () => await service.updateProject("owner", id, { ...unchanged,
    heroArtwork: { ...heroArtwork, assetUrl: `data:image/png;base64,${image}`, styleId: "forged-style" } }), { status: 400 });
  await assert.rejects(async () => await service.createProject("owner", { ...withPortrait, templateId: "cyber-creator-v1",
    heroArtwork: { ...heroArtwork, assetUrl: `data:image/png;base64,${image}` } }), { status: 400 });
  assert.equal((await service.getProject("owner", id)).revision, revision);
  await service.notify(paidNotice(await service.checkout("owner", id, "share")));
  const share = await service.publish("owner", id);
  const download = await service.issueDownload("owner", id);
  assert.deepEqual((await service.readShare(share.token)).config, unchanged);
  const html = buildStaticHtml((await service.getDownload("owner", download.token)).config, "", "");
  const art = readFileSync("apps/web/public/pixel-world-base.svg").toString("base64");
  assert.ok(html.includes(`data:image/svg+xml;base64,${art}`));
  assert.ok(!html.includes(assetId));
  const exporter = createPaymentService(db, { gateway, paymentConfig: merchant, now: () => time,
    readPixelAvatarAsset: (sessionId, assetId) => generation.readArtworkAsset(sessionId, assetId) });
  const options = { pixelAvatarAssetId: assetId };
  const personalized = await exporter.issueDownload("owner", id, options);
  const exported = (await exporter.getDownload("owner", personalized.token, options)).config;
  assert.equal(exported.heroArtwork?.assetUrl, `data:image/png;base64,${image}`);
  await db.prepare("UPDATE generations SET workflow_version='python-agent-v10' WHERE id=?").run(task.id);
  assert.equal((await exporter.getDownload("owner", personalized.token, options)).config.heroArtwork.assetUrl, exported.heroArtwork.assetUrl);
  await db.prepare("UPDATE generations SET workflow_version='python-agent-v11' WHERE id=?").run(task.id);
  const personalHtml = buildStaticHtml(exported, "", "");
  assert.ok(personalHtml.includes(`data:image/png;base64,${image}`));
  assert.ok(!personalHtml.includes(`data:image/svg+xml;base64,${art}`));
  assert.ok(!personalHtml.includes(`/api/hero-assets/${assetId}`));
  assert.deepEqual((await service.readShare(share.token)).config, unchanged);
  const otherProject = await service.createProject("other", base);
  await assert.rejects(() => exporter.issueDownload("other", otherProject.id, options), { status: 400 });
  await assert.rejects(() => exporter.getDownload("other", personalized.token, options), { status: 404 });
  await assert.rejects(() => exporter.issueDownload("owner", id, {pixelAvatarAssetId:"invalid"}), { status: 400 });
  for (const [field, value, restore] of [["workflow_version", "python-agent-v9", "python-agent-v11"],
    ["style_id", "wibi-v1", "pixel-halfbody-v1"], ["status", "FAILED", "SUCCEEDED"]]) {
    await db.prepare(`UPDATE generations SET ${field}=? WHERE id=?`).run(value, task.id);
    await assert.rejects(() => exporter.issueDownload("owner", id, options), { status: 400 });
    await assert.rejects(() => exporter.getDownload("owner", personalized.token, options), { status: 400 });
    await db.prepare(`UPDATE generations SET ${field}=? WHERE id=?`).run(restore, task.id);
  }
  await db.prepare("UPDATE avatar_assets SET expires_at=? WHERE id=?").run(time, assetId);
  await assert.rejects(() => exporter.getDownload("owner", personalized.token, options), { status: 400 });
  await db.prepare("UPDATE projects SET config_json=? WHERE id=?").run(JSON.stringify(withPortrait), id);
  await assert.rejects(async () => await service.publish("owner", id), { status: 400 });
  await assert.rejects(async () => await service.issueDownload("owner", id), { status: 400 });
  await assert.rejects(async () => await service.getDownload("owner", download.token), { status: 400 });
  await db.prepare("UPDATE shares SET config_json=? WHERE token=?").run(JSON.stringify(withPortrait), share.token);
  await assert.rejects(async () => await service.readShare(share.token), { status: 400 });
});

test("Pixel World default art is exportable for free and sharing requires entitlement", async () => {
  const base = pixelConfig();
  const { id } = await service.createProject("owner", base);
  const download = await service.issueDownload("owner", id);
  assert.equal((await service.getDownload("owner", download.token)).config.templateId, "pixel-world-v1");
  await assert.rejects(async () => await service.getDownload("other", download.token), { status: 404 });
  await assert.rejects(async () => await service.publish("owner", id), { status: 402 });
  assert.equal((await service.getProject("owner", id)).paid, false);
  await service.notify(paidNotice(await service.checkout("owner", id, "share")));
  const share = await service.publish("owner", id);
  assert.deepEqual((await service.readShare(share.token)).config.content.resume, base.content.resume);
});

test("personal pixel HTML routes preserve the avatar selection and enforce CSRF and session ownership", async t => {
  const assetRoot = mkdtempSync(join(tmpdir(), "burp-pixel-http-"));
  t.after(() => rmSync(assetRoot, { recursive: true, force: true }));
  const generation = createGenerationService({ db, assetRoot, minPixels: 1, pixelAvatarEnabled: true, now: () => time });
  const exporter = createPaymentService(db, { gateway, paymentConfig: merchant, now: () => time,
    readPixelAvatarAsset: (sessionId, assetId) => generation.readArtworkAsset(sessionId, assetId) });
  const server = createPaymentHttpServer({db, service: exporter, paymentConfig: merchant,
    secret: Buffer.alloc(32, 3), htmlBuilder: config => buildStaticHtml(config, "", "")});
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const session = await fetch(`${origin}/api/session`);
  const cookie = session.headers.get("set-cookie").split(";")[0], {csrfToken} = await session.json();
  const owner = cookie.split("=")[1].split(".")[0], base = pixelConfig();
  const project = await exporter.createProject(owner, base);
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl3AAAASUVORK5CYII=";
  const photo = await generation.savePortrait(owner, `data:image/png;base64,${image}`);
  const task = await generation.enqueue(owner, {config: base, portraitAssetId: photo.id, idempotencyKey: "http-personal"});
  const lease = await generation.leaseNext({supportsPixelWorld: true, supportsPixelLayeredHairAvatar: true, supportsPixelClothingAvatar: true});
  const assetId = await generation.storeOutput(task.id, {bytes: Buffer.from(image, "base64"), mime:"image/png"}, lease.lease_token);
  await generation.complete(task.id, {config:base, leaseToken:lease.lease_token});
  const path = `/api/projects/${project.id}/export?pixelAvatarAssetId=${assetId}`;
  assert.equal((await fetch(`${origin}${path}`, {method:"POST", headers:{cookie}})).status, 403);
  const issued = await fetch(`${origin}${path}`, {method:"POST", headers:{cookie, "x-csrf-token":csrfToken}});
  assert.equal(issued.status, 200);
  const {url} = await issued.json();
  assert.equal(new URL(url, origin).searchParams.get("pixelAvatarAssetId"), assetId);
  const downloaded = await fetch(`${origin}${url}`, {headers:{cookie}});
  assert.equal(downloaded.status, 200);
  const html = await downloaded.text();
  assert.ok(html.includes(`data:image/png;base64,${image}`));
  assert.ok(!html.includes(`/api/hero-assets/${assetId}`));
  assert.equal((await fetch(`${origin}${url}`)).status, 401);
  const otherSession = await fetch(`${origin}/api/session`);
  const otherCookie = otherSession.headers.get("set-cookie").split(";")[0];
  assert.equal((await fetch(`${origin}${url}`, {headers:{cookie:otherCookie}})).status, 404);
  assert.equal((await fetch(`${origin}${url.replace(assetId, photo.id)}`, {headers:{cookie}})).status, 400);
  assert.equal((await exporter.getProject(owner, project.id)).config.heroArtwork, undefined);
});

test("saved cyber artwork survives asset expiry and appears in HTML and paid sharing", async t => {
  const assetRoot = mkdtempSync(join(tmpdir(), "burp-cyber-delivery-"));
  t.after(() => rmSync(assetRoot, { recursive: true, force: true }));
  const generation = createGenerationService({ db, assetRoot, minPixels: 1, now: () => time });
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl3AAAASUVORK5CYII=", "base64");
  const embedded = `data:image/png;base64,${image.toString("base64")}`;
  const base = { ...pixelConfig(), templateId: "cyber-creator-v1" };
  const project = await service.createProject("owner", base);
  const photo = await generation.savePortrait("owner", embedded);
  const task = await generation.enqueue("owner", { config: base, portraitAssetId: photo.id, idempotencyKey: "cyber-delivery" });
  const lease = await generation.leaseNext({ supportsCyberAvatarV2: true });
  const completion = { config: base, leaseToken: lease.lease_token };
  assert.equal(await generation.complete(task.id, completion), false);
  await generation.storeOutput(task.id, { bytes: image, mime: "image/png" }, lease.lease_token);
  await generation.storeCutout(task.id, { bytes: image, mime: "image/png" }, lease.lease_token);
  assert.equal(await generation.complete(task.id, completion), true);
  const { heroArtwork } = await generation.getTask("owner", task.id);
  const readAsDataUrl = async (url) => {
    const asset = await generation.readArtworkAsset("owner", url.split("/").at(-1));
    return `data:${asset.mime};base64,${asset.bytes.toString("base64")}`;
  };
  const artwork = { ...heroArtwork, assetUrl: await readAsDataUrl(heroArtwork.assetUrl),
    cutoutAssetUrl: await readAsDataUrl(heroArtwork.cutoutAssetUrl) };
  await service.updateProject("owner", project.id, { ...base, heroArtwork: artwork }, project.revision);
  time += 8 * 86400000;
  assert.deepEqual((await service.getProject("owner", project.id)).config.heroArtwork, artwork);
  const download = await service.issueDownload("owner", project.id);
  const html = buildStaticHtml((await service.getDownload("owner", download.token)).config, "", "");
  assert.ok(html.includes(artwork.cutoutAssetUrl));
  assert.ok(!html.includes("/api/hero-assets/"));
  await assert.rejects(() => service.publish("owner", project.id), { status: 402 });
  await service.notify(paidNotice(await service.checkout("owner", project.id, "share")));
  const share = await service.publish("owner", project.id);
  assert.deepEqual((await service.readShare(share.token)).config.heroArtwork, artwork);
});

test("warm macaron hero photo stays embedded in share and export after the portrait expires", async t => {
  const assetRoot = mkdtempSync(join(tmpdir(), "burp-macaron-delivery-"));
  t.after(() => rmSync(assetRoot, { recursive: true, force: true }));
  const generation = createGenerationService({ db, assetRoot, minPixels: 1, now: () => time });
  const withReader = createPaymentService(db, { gateway, paymentConfig: merchant, now: () => time,
    readHeroPhotoAsset: (sessionId, id) => generation.readAsset(sessionId, id, "portrait") });
  const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl3AAAASUVORK5CYII=";
  const photo = await generation.savePortrait("owner", `data:image/png;base64,${image}`);
  const base = pixelConfig();
  const request = { ...base, templateId: "warm-macaron-v1",
    heroPhoto: { assetUrl: `/api/portraits/${photo.id}`, alt: "合成用户的个人照片" } };
  // 保存即内嵌：读回 data URL，不再依赖 avatar_assets 存活。
  const { id, config: saved } = await withReader.createProject("owner", request);
  assert.equal(saved.templateId, "warm-macaron-v1");
  assert.equal(saved.heroPhoto.assetUrl, `data:image/png;base64,${image}`);
  assert.equal(saved.heroPhoto.alt, "合成用户的个人照片");
  time += 30 * 86400000;
  assert.equal((await withReader.getProject("owner", id)).config.heroPhoto.assetUrl, `data:image/png;base64,${image}`);
  // 支付核实后的分享页与免费导出都读取内嵌值。
  await withReader.notify(paidNotice(await withReader.checkout("owner", id, "share")));
  const share = await withReader.publish("owner", id);
  assert.equal((await withReader.readShare(share.token)).config.heroPhoto.assetUrl, `data:image/png;base64,${image}`);
  const download = await withReader.issueDownload("owner", id);
  const html = buildStaticHtml((await withReader.getDownload("owner", download.token)).config, "", "");
  assert.ok(html.includes(`data:image/png;base64,${image}`));
  assert.ok(!html.includes("/api/portraits/"));
  // 非法形态交给 cleanConfig 拒绝（Task 1 的 schema 断言迁移到真实清洗路径）。
  await assert.rejects(async () => await withReader.createProject("owner", { ...request, heroPhoto: 123 }), { status: 400 });
  await assert.rejects(async () => await withReader.updateProject("owner", id, { ...request,
    heroPhoto: { assetUrl: "javascript:alert(1)", alt: "" } }), { status: 400 });
  // 照片资产已过期（上方已推进 30 天，肖像 TTL 为 1 天）：保存链路把读取器的 404 转为可操作的 400 文案。
  await assert.rejects(async () => await withReader.createProject("owner", request),
    { status: 400, message: "个人照片已过期，请移除后重新上传。" });
  await assert.rejects(async () => await withReader.updateProject("owner", id, request),
    { status: 400, message: "个人照片已过期，请移除后重新上传。" });
});

test("free export does not create an order or alter an existing legacy export order", async () => {
  const id = await setupProject();
  const order = await service.checkout("owner", id, "share");
  await db.prepare("UPDATE projects SET pending_action='export' WHERE id=?").run(id);
  const download = await service.issueDownload("owner", id);
  assert.equal((await service.getDownload("owner", download.token)).projectId, id);
  await assert.rejects(async () => await service.getDownload("other", download.token), /无权访问/);
  await assert.rejects(async () => await service.publish("owner", id), /请先完成/);
  await assert.rejects(service.checkout("owner", id, "export"), /导出免费/);
  assert.equal((await db.prepare("SELECT status FROM orders WHERE out_trade_no=?").get(order.outTradeNo)).status, "PENDING");
  assert.equal((await db.prepare("SELECT count(*) AS count FROM orders").get()).count, 1);
  assert.equal((await service.getProject("owner", id)).pendingAction, "export");
});

test("new configured price is 2.99 while existing pending order keeps its amount", async () => {
  const id = await setupProject();
  const previous = await service.checkout("owner", id, "share");
  const updated = createPaymentService(db, { gateway, paymentConfig: { ...merchant, priceFen: 299 }, now: () => time });
  assert.equal((await updated.checkout("owner", id, "share")).amountYuan, "1.99");
  assert.equal((await updated.checkout("owner", await setupProject(), "share")).amountYuan, "2.99");
  assert.equal((await db.prepare("SELECT amount_fen FROM orders WHERE out_trade_no=?").get(previous.outTradeNo)).amount_fen, 199);
});

test("only the owner can delete a project and its content leaves the project list", async () => {
  const id = await setupProject();
  await assert.rejects(async () => await service.deleteProject("other", id), /不存在|无权/);
  assert.deepEqual(await service.deleteProject("owner", id), { ok: true });
  assert.deepEqual(await service.listProjects("owner"), []);
  await assert.rejects(async () => await service.getProject("owner", id), /不存在|无权/);
  await assert.rejects(async () => await service.deleteProject("owner", id), /不存在|无权/);
  const saved = await db.prepare("SELECT config_json,deleted_at FROM projects WHERE id=?").get(id);
  assert.equal(saved.config_json, "{}");
  assert.equal(saved.deleted_at, time);
});

test("deleting a paid project revokes delivery links but preserves verified payment facts", async () => {
  const id = await setupProject();
  const order = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(order));
  const share = await service.publish("owner", id);
  const download = await service.issueDownload("owner", id);
  assert.deepEqual(await service.deleteProject("owner", id), { ok: true });
  await assert.rejects(async () => await service.readShare(share.token), /失效/);
  await assert.rejects(async () => await service.getDownload("owner", download.token), /不存在|无权/);
  assert.equal((await db.prepare("SELECT config_json,revoked_at FROM shares WHERE token=?").get(share.token)).config_json, "{}");
  assert.equal((await db.prepare("SELECT status FROM orders WHERE project_id=?").get(id)).status, "PAID");
  assert.equal((await db.prepare("SELECT status FROM entitlements WHERE project_id=?").get(id)).status, "ACTIVE");
});

test("a project with an unsettled payment order cannot be deleted", async () => {
  const id = await setupProject();
  await service.checkout("owner", id, "share");
  await assert.rejects(async () => await service.deleteProject("owner", id), /订单|支付/);
  assert.equal((await service.listProjects("owner")).length, 1);
});

test("a pending order from another payment environment cannot be reused", async () => {
  const id = await setupProject();
  const order = await service.checkout("owner", id, "share");
  await db.prepare("UPDATE orders SET payment_env='production' WHERE out_trade_no=?").run(order.outTradeNo);
  await assert.rejects(service.checkout("owner", id, "share"), /另一支付环境/);
});

test("bad signature, wrong amount, wrong merchant, and unknown order cannot grant access", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  gateway.verifyNotify = () => false;
  await assert.rejects(service.notify(paidNotice(order)), /验签失败/);
  gateway.verifyNotify = () => true;
  await assert.rejects(service.notify(paidNotice(order, { total_amount: "0.01" })), /金额不一致/);
  await assert.rejects(service.notify(paidNotice(order, { app_id: "other" })), /商户身份不一致/);
  await assert.rejects(service.notify(paidNotice(order, { out_trade_no: "missing" })), /订单不存在/);
  await assert.rejects(async () => await service.publish("owner", id), /请先完成/);
  assert.ok((await service.issueDownload("owner", id)).token);
});

test("verified success is idempotent and unlocks sharing", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  await Promise.all([service.notify(paidNotice(order)), service.notify(paidNotice(order))]);
  assert.equal((await db.prepare("SELECT count(*) AS count FROM entitlements").get()).count, 1);
  const second = await service.checkout("owner", id, "share");
  assert.equal(second.alreadyPaid, true);
  assert.ok((await service.publish("owner", id)).token);
  assert.ok((await service.issueDownload("owner", id)).token);
});

test("the recovery API is private, CSRF-protected and limits failed attempts", async () => {
  const handler = createRequestHandler({ db, service, secret: Buffer.alloc(32, 9) });
  const send = (path, options = {}) => dispatchWebRequest(new Request(`http://test/api/${path}`, options), handler);
  const session = async () => {
    const response = await send("session");
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const { csrfToken } = await response.json();
    return {
      id: cookie.split("=")[1].split(".")[0],
      request: (path, method = "GET", body, csrf = csrfToken) => send(path, {
        method, headers: { cookie, "x-csrf-token": csrf },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
    };
  };
  const oldBrowser = await session();
  const { id } = await service.createProject(oldBrowser.id, config);
  const path = `projects/${id}/recovery-id`;
  assert.equal((await oldBrowser.request(path, "POST")).status, 402);
  await service.notify(paidNotice(await service.checkout(oldBrowser.id, id, "share")));
  const issued = await oldBrowser.request(path, "POST");
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get("cache-control"), "no-store");
  const { recoveryId } = await issued.json();
  assert.equal(recoveryId.includes(id), false);

  const freshBrowser = await session();
  assert.equal((await freshBrowser.request(path, "POST")).status, 404);
  assert.equal((await freshBrowser.request("projects/restore", "POST", { recoveryId }, "wrong")).status, 403);
  const restored = await freshBrowser.request("projects/restore", "POST", { recoveryId });
  assert.equal(restored.status, 200);
  assert.deepEqual(await restored.json(), await service.getProject(freshBrowser.id, id));
  assert.equal((await oldBrowser.request(`projects/${id}`)).status, 404);
  for (let attempt = 1; attempt < 12; attempt++) {
    assert.equal((await freshBrowser.request("projects/restore", "POST", { recoveryId: "invalid" })).status, 404);
  }
  assert.equal((await freshBrowser.request("projects/restore", "POST", { recoveryId })).status, 429);
});

test("verified notification accepts either configured seller identifier, never a mismatched one", async () => {
  const settings = { ...merchant, sellerEmail: "seller@example.test" };
  service = createPaymentService(db, { gateway, paymentConfig: settings, now: () => time });
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  await assert.rejects(service.notify(paidNotice(order, { seller_id: "wrong", seller_email: "wrong@example.test" })),
    /商户身份不一致/);
  await service.notify(paidNotice(order, { seller_email: undefined }));
  assert.equal((await service.getProject("owner", id)).paid, true);
});

test("refund-related notifications cannot grant a new payment entitlement", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  for (const field of ["out_biz_no", "gmt_refund", "refund_fee"]) {
    await service.notify(paidNotice(order, { [field]: "refund-event" }));
    assert.equal((await service.getProject("owner", id)).paid, false);
  }
  await service.notify(paidNotice(order));
  assert.equal((await service.getProject("owner", id)).paid, true);
});

test("query recovery grants only signed paid status, never a return redirect or unknown status", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  gateway.query = async () => ({ code: "10000", out_trade_no: order.outTradeNo, total_amount: "1.99", trade_status: "WAIT_BUYER_PAY" });
  assert.equal((await service.reconcile("owner", id)).paid, false);
  gateway.query = async () => ({ code: "10000", out_trade_no: order.outTradeNo, total_amount: "1.99", trade_status: "TRADE_SUCCESS", trade_no: "query-1" });
  assert.equal((await service.reconcile("owner", id)).paid, true);
  assert.equal((await service.reconcile("owner", id)).paid, true);
  assert.equal((await db.prepare("SELECT count(*) AS count FROM entitlements").get()).count, 1);
});

test("query with wrong amount does not grant access", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  gateway.query = async () => ({ code: "10000", out_trade_no: order.outTradeNo, total_amount: "0.01", trade_status: "TRADE_SUCCESS" });
  await assert.rejects(service.reconcile("owner", id), /金额不一致/);
  assert.equal((await service.getProject("owner", id)).paid, false);
});

test("paid TRADE_CLOSED does not revoke an entitlement without refund verification", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(order));
  await service.notify(paidNotice(order, { trade_status: "TRADE_CLOSED" }));
  assert.equal((await service.getProject("owner", id)).paid, true);
});

test("an out-of-order closed notice remains queryable for later verified payment recovery", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(order, { trade_status: "TRADE_CLOSED" }));
  gateway.query = async () => ({ code: "10000", out_trade_no: order.outTradeNo, total_amount: "1.99",
    trade_status: "TRADE_SUCCESS", trade_no: "late-paid" });
  assert.equal((await service.reconcile("owner", id)).paid, true);
});

test("query recovery checks an older closed order even after a newer pending checkout", async () => {
  const id = await setupProject(), older = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(older, { trade_status: "TRADE_CLOSED" }));
  time += 1;
  const newer = await service.checkout("owner", id, "share");
  assert.notEqual(newer.outTradeNo, older.outTradeNo);
  gateway.query = async (outTradeNo) => ({ code: "10000", out_trade_no: outTradeNo, total_amount: "1.99",
    trade_status: outTradeNo === older.outTradeNo ? "TRADE_SUCCESS" : "WAIT_BUYER_PAY",
    ...(outTradeNo === older.outTradeNo ? { trade_no: "older-paid" } : {}) });
  assert.equal((await service.reconcile("owner", id)).paid, true);
  assert.equal((await db.prepare("SELECT granted_by_order FROM entitlements WHERE project_id=?").get(id)).granted_by_order,
    older.outTradeNo);
});

test("concurrent publishing keeps a stable link until explicit revocation", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(order));
  const [first, retry] = await Promise.all([service.publish("owner", id), service.publish("owner", id)]);
  assert.equal(first.token, retry.token);
  assert.equal(first.expiresAt, null);
  const start = time;
  for (const days of [7, 30, 365]) {
    time = start + days * 86400000;
    assert.equal((await service.readShare(first.token)).expiresAt, null);
    assert.deepEqual((await service.listShares("owner", id)).map(row => row.token), [first.token]);
  }
  await service.revokeShare("owner", id, first.token);
  const second = await service.publish("owner", id);
  assert.notEqual(second.token, first.token);
  await assert.rejects(() => service.readShare(first.token), /已失效/);
  assert.equal((await service.orderHistory("owner", id)).length, 1);
});

test("payment return publishes once and restores the public snapshot without sharing later drafts", async () => {
  const id = await setupProject();
  const order = await service.checkout("owner", id, "share");
  const afterPayment = { afterPayment: true };
  await assert.rejects(() => service.publish("owner", id, afterPayment), { status: 402 });
  gateway.query = async () => ({ code: "10000", out_trade_no: order.outTradeNo, total_amount: "1.99",
    trade_status: "TRADE_SUCCESS", trade_no: "return-paid" });
  const paidProject = await service.reconcile("owner", id);
  assert.equal(paidProject.paid, true);

  const [published, retried] = await Promise.all([
    service.publish("owner", id, afterPayment),
    service.publish("owner", id, afterPayment)
  ]);
  assert.equal(published.revision, paidProject.revision);
  assert.equal(published.expiresAt, null);
  assert.equal(retried.token, published.token);
  assert.equal(retried.revision, published.revision);

  const original = await service.readShare(published.token);
  const draft = structuredClone(paidProject.config);
  draft.content.profile.name = "尚未公开的合成修改";
  const saved = await service.updateProject("owner", id, draft);
  assert.notEqual(saved.revision, published.revision);
  const refreshed = await service.publish("owner", id, afterPayment);
  assert.equal(refreshed.token, published.token);
  assert.equal(refreshed.revision, published.revision);
  assert.deepEqual(await service.readShare(published.token), original);

  await service.revokeShare("owner", id, published.token);
  assert.equal(await service.publish("owner", id, afterPayment), null);
  assert.deepEqual(await service.listShares("owner", id), []);
  const manuallyPublished = await service.publish("owner", id);
  assert.notEqual(manuallyPublished.token, published.token);
  assert.equal((await service.readShare(manuallyPublished.token)).config.content.profile.name, draft.content.profile.name);
  assert.equal((await service.orderHistory("owner", id)).length, 1);
});

test("payment return does not publish a hosted share for a GitHub Pages checkout", async () => {
  const id = await setupProject();
  const order = await service.checkout("owner", id, "github-pages");
  await service.notify(paidNotice(order));
  await assert.rejects(() => service.publish("other", id, { afterPayment: true }), { status: 404 });
  assert.equal(await service.publish("owner", id, { afterPayment: true }), null);
  assert.deepEqual(await service.listShares("owner", id), []);
});

test("a legacy revocation at timestamp zero still disables the link", async () => {
  const id = await setupProject();
  await service.notify(paidNotice(await service.checkout("owner", id, "share")));
  const first = await service.publish("owner", id);
  await db.prepare("UPDATE shares SET revoked_at=0 WHERE token=?").run(first.token);
  await assert.rejects(() => service.readShare(first.token), { status: 404 });
  assert.deepEqual(await service.listShares("owner", id), []);
});

test("failed publication retains the live snapshot and an expired token is never reused", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(order));
  const { token } = await service.publish("owner", id);
  const original = await service.readShare(token);
  const changed = structuredClone(original.config);
  changed.content.profile.name = "合成更新";
  await service.updateProject("owner", id, changed);
  await db.exec("ALTER TABLE shares ADD CONSTRAINT reject_update CHECK (revision=1)");
  await assert.rejects(() => service.publish("owner", id), { code: "23514" });
  assert.deepEqual(await service.readShare(token), original);
  await db.exec("ALTER TABLE shares DROP CONSTRAINT reject_update");
  await db.prepare("UPDATE shares SET expires_at=? WHERE token=?").run(time, token);
  await assert.rejects(() => service.readShare(token), { status: 404 });
  assert.deepEqual(await service.listShares("owner", id), []);
  assert.notEqual((await service.publish("owner", id)).token, token);
  await assert.rejects(() => service.readShare(token), { status: 404 });
});

test("owner and download session are enforced; another project is separately charged", async () => {
  const id = await setupProject(), otherId = await setupProject(), order = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(order));
  await assert.rejects(async () => await service.publish("other", id), /无权访问/);
  const download = await service.issueDownload("owner", id);
  await assert.rejects(async () => await service.getDownload("other", download.token), /无权访问/);
  assert.equal((await service.getDownload("owner", download.token)).projectId, id);
  await assert.rejects(async () => await service.publish("owner", otherId), /请先完成/);
});

test("server stores only publication fields, excluding raw PDF and client payment claims", async () => {
  const id = (await service.createProject("owner", {
    ...config, isPaid: true, originalPdf: "private binary", content: { ...config.content,
      sourceRefs: { name: { page: 1, excerpt: "PRIVATE PDF EXCERPT" } } }
  })).id;
  const stored = (await db.prepare("SELECT config_json FROM projects WHERE id=?").get(id)).config_json;
  assert.ok(!stored.includes("PRIVATE PDF EXCERPT"));
  assert.ok(!stored.includes("originalPdf"));
  assert.ok(!stored.includes("isPaid"));
  assert.equal((await service.getProject("owner", id)).paid, false);
});

test("long confirmed project text is preserved in the stored publication", async () => {
  const description = "项目职责与成果。".repeat(15_000);
  const id = (await service.createProject("owner", { ...config, content: { ...config.content,
    projects: [{ ...config.content.projects[0], description }] } })).id;
  assert.equal((await service.getProject("owner", id)).config.content.projects[0].description, description);
});

test("free endpoints reject direct delivery; notification response is plain fail on invalid signature", async () => {
  const id = await setupProject();
  const server = createPaymentHttpServer({ db, service, paymentConfig: merchant, priceFen: 199, secret: Buffer.alloc(32, 1) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const bypass = await fetch(`${base}/api/projects/${id}/publish`, { method: "POST" });
    assert.equal(bypass.status, 401);
    gateway.verifyNotify = () => false;
    const notify = await fetch(`${base}/api/payment/notify`, { method: "POST", body: new URLSearchParams({ out_trade_no: "x" }) });
    assert.equal(await notify.text(), "fail");
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("HTTP handler serves healthz, readyz, offer and config endpoints", async () => {
  const server = createPaymentHttpServer({ db, service, paymentConfig: merchant, priceFen: 199, secret: Buffer.alloc(32, 5) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const offer = await fetch(`${base}/api/offer`);
    assert.equal(offer.status, 200);
    assert.equal((await offer.json()).priceFen, 199);
    // 上传前披露用的供应商名单：公开 GET，无会话要求，与 /api/offer 同为配置回显
    const config = await fetch(`${base}/api/config`);
    assert.equal(config.status, 200);
    assert.deepEqual((await config.json()).textProviders, ["硅基流动"]);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("official SDK generates sandbox page-pay POST form with frozen amount and product code", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const settings = paymentConfig({ PAYMENT_ENV: "sandbox", PAYMENT_PRICE_FEN: "199", PUBLIC_BASE_URL: "http://127.0.0.1:5173",
    ALIPAY_APP_ID: "sandbox-app", ALIPAY_PRIVATE_KEY: privateKey, ALIPAY_PRIVATE_KEY_TYPE: "PKCS8",
    ALIPAY_PUBLIC_KEY: publicKey, ALIPAY_SELLER_ID: "seller-1" });
  const form = createAlipayGateway(settings).pagePay({ out_trade_no: "BURPTEST123", project_id: "project-1", amount_fen: 199 });
  assert.match(form, /openapi-sandbox\.dl\.alipaydev\.com/);
  assert.match(form, /method="post"/i);
  assert.match(form, /FAST_INSTANT_TRADE_PAY/);
  assert.match(form, /1\.99/);
  assert.match(form, /BURPTEST123/);
  assert.doesNotMatch(form, /BEGIN PRIVATE KEY/);
});

test("checkout rejects unspecified bind addresses as public origins", () => {
  const base = { PAYMENT_ENV: "sandbox", PAYMENT_PRICE_FEN: "299", PUBLIC_BASE_URL: "http://0.0.0.0:5173",
    ALIPAY_APP_ID: "app", ALIPAY_PRIVATE_KEY: "key", ALIPAY_PUBLIC_KEY: "key", ALIPAY_SELLER_ID: "seller" };
  assert.throws(() => paymentConfig(base), /reachable host/);
  assert.throws(() => paymentConfig({ ...base, PUBLIC_BASE_URL: "http://[::]:5173" }), /reachable host/);
  assert.equal(paymentConfig({ ...base, PUBLIC_BASE_URL: "http://127.0.0.1:5173" }).publicBaseUrl, "http://127.0.0.1:5173");
});

test("production checkout rejects missing price, HTTP origin, or an incorrect notification path", () => {
  const base = { PAYMENT_ENV: "production", PAYMENT_PRICE_FEN: "199", PUBLIC_BASE_URL: "https://portfolio.example",
    ALIPAY_APP_ID: "app", ALIPAY_PRIVATE_KEY: "key", ALIPAY_PUBLIC_KEY: "key", ALIPAY_SELLER_ID: "seller" };
  assert.throws(() => paymentConfig({ ...base, PAYMENT_PRICE_FEN: "" }), /PAYMENT_PRICE_FEN/);
  assert.throws(() => paymentConfig({ ...base, PUBLIC_BASE_URL: "http://portfolio.example",
    ALIPAY_NOTIFY_URL: "https://portfolio.example/api/payment/notify" }), /HTTPS/);
  assert.throws(() => paymentConfig({ ...base, ALIPAY_NOTIFY_URL: "https://portfolio.example/wrong" }), /\/api\/payment\/notify/);
});

test("sandbox loader maps one protected app record without exposing credentials to the client", () => {
  const directory = mkdtempSync(join(tmpdir(), "burp-sandbox-"));
  const path = join(directory, ".alipay-sandbox.json");
  const sandbox = { appIds: [{ appId: "sandbox-app", appPrivatePkcsKey: "private-test-value",
    alipayPublicKey: "public-test-value", pid: "seller-2088" }],
  sandboxAccounts: { partner: { userId: "seller-2088", email: "seller@example.test" } } };
  try {
    writeFileSync(path, JSON.stringify(sandbox), { mode: 0o600 });
    const mapped = loadSandboxPaymentEnv({ PAYMENT_ENV: "sandbox", PAYMENT_PRICE_FEN: "199",
      PUBLIC_BASE_URL: "http://127.0.0.1:5173" }, path);
    assert.equal(mapped.ALIPAY_APP_ID, "sandbox-app");
    assert.equal(mapped.ALIPAY_SELLER_ID, "seller-2088");
    assert.equal(mapped.ALIPAY_PRIVATE_KEY_TYPE, "PKCS1");
    assert.equal(paymentConfig(mapped).privateKeyType, "PKCS1");
    assert.equal(loadSandboxPaymentEnv({ PAYMENT_ENV: "production" }, path).ALIPAY_APP_ID, undefined);
    if (process.platform !== "win32") {
      chmodSync(path, 0o644);
      assert.throws(() => loadSandboxPaymentEnv({ PAYMENT_ENV: "sandbox" }, path), /0600/);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("sandbox project root is independent of the current working directory", () => {
  const original = process.cwd();
  const expected = resolveRepoRoot();
  try {
    process.chdir(tmpdir());
    assert.equal(resolveRepoRoot(), expected);
  } finally {
    process.chdir(original);
  }
});

test("official SDK signs a sandbox page form with the Skill's PKCS#1 key format", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const settings = paymentConfig({ PAYMENT_ENV: "sandbox", PAYMENT_PRICE_FEN: "199",
    PUBLIC_BASE_URL: "http://127.0.0.1:5173", ALIPAY_APP_ID: "sandbox-app",
    ALIPAY_PRIVATE_KEY: privateKey, ALIPAY_PRIVATE_KEY_TYPE: "PKCS1",
    ALIPAY_PUBLIC_KEY: publicKey, ALIPAY_SELLER_ID: "seller-1" });
  const form = createAlipayGateway(settings).pagePay({ out_trade_no: "BURPPKCS1", project_id: "p", amount_fen: 199 });
  assert.match(form, /BURPPKCS1/);
  assert.match(form, /openapi-sandbox\.dl\.alipaydev\.com/);
  assert.doesNotMatch(form, /BEGIN RSA PRIVATE KEY/);
});

test("a paid entitlement survives database close and reopen", async () => {
  const directory = mkdtempSync(join(tmpdir(), "burp-payment-"));
  try {
    const firstDb = await openDatabase({ cleanup: false });
    await firstDb.prepare("INSERT INTO sessions(id,created_at,expires_at) VALUES('owner',0,9999999999999)").run();
    const firstService = createPaymentService(firstDb, { gateway, paymentConfig: merchant, now: () => time });
    const id = (await firstService.createProject("owner", config)).id;
    const order = await firstService.checkout("owner", id, "share");
    await firstService.notify(paidNotice(order));
    await firstDb.close();
    const reopened = await openDatabase({ schema: firstDb.schema });
    try {
      const restored = createPaymentService(reopened, { gateway, paymentConfig: merchant, now: () => time });
      assert.equal((await restored.getProject("owner", id)).paid, true);
      assert.equal((await restored.checkout("owner", id, "share")).alreadyPaid, true);
    } finally { await reopened.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("a database with sandbox payment history cannot be reopened for production payments", async () => {
  const directory = mkdtempSync(join(tmpdir(), "burp-environment-"));
  try {
    const first = await openDatabase({ cleanup: false });
    await bindPaymentEnvironment(first, "sandbox");
    await first.close();
    const second = await openDatabase({ schema: first.schema });
    try { await assert.rejects(async () => await bindPaymentEnvironment(second, "production"), /sandbox.*production/); }
    finally { await second.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("HTTP flow protects publication and download, then delivers both after verified notification", async () => {
  const server = createPaymentHttpServer({ db, service, paymentConfig: merchant, priceFen: 199, secret: Buffer.alloc(32, 2) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const sessionResponse = await fetch(`${base}/api/session`);
    const cookie = sessionResponse.headers.get("set-cookie").split(";")[0];
    const { csrfToken } = await sessionResponse.json();
    const ownerHeaders = { cookie, "x-csrf-token": csrfToken, "content-type": "application/json" };
    const post = (path, body) => fetch(`${base}${path}`, { method: "POST", headers: ownerHeaders, body: JSON.stringify(body ?? {}) });
    const forged = await fetch(`${base}/api/projects`, { method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ config }) });
    assert.equal(forged.status, 403);
    const projectResponse = await post("/api/projects", { config });
    assert.equal(projectResponse.status, 201);
    const project = await projectResponse.json();
    assert.equal((await post(`/api/projects/${project.id}/publish`)).status, 402);
    const freeDownload = await (await post(`/api/projects/${project.id}/export`)).json();
    const htmlResponse = await fetch(`${base}${freeDownload.url}?format=html`, { headers: { cookie } });
    assert.equal(htmlResponse.status, 200);
    assert.match(htmlResponse.headers.get("content-type"), /^text\/html/);
    assert.match(await htmlResponse.text(), /buildurprofile-config/);
    assert.equal((await fetch(`${base}${freeDownload.url}?format=html`)).status, 401);
    assert.equal((await fetch(`${base}${freeDownload.url}?format=invalid`, { headers: { cookie } })).status, 400);
    assert.equal((await post(`/api/projects/${project.id}/checkout`, { action: "export" })).status, 400);
    const checkout = await (await post(`/api/projects/${project.id}/checkout`, { action: "share" })).json();
    assert.equal(checkout.amountYuan, "1.99");
    const notification = await fetch(`${base}/api/payment/notify`, { method: "POST",
      body: new URLSearchParams(paidNotice(checkout)) });
    assert.equal(await notification.text(), "success");
    const share = await (await post(`/api/projects/${project.id}/publish`)).json();
    assert.equal(share.url, `${merchant.publicBaseUrl}/share/${share.token}`);
    const publicRead = await fetch(`${base}/api/shares/${share.token}`);
    assert.equal(publicRead.status, 200);
    assert.equal((await publicRead.json()).config.content.profile.name, config.content.profile.name);
    const download = await (await post(`/api/projects/${project.id}/export`)).json();
    assert.equal((await fetch(`${base}${download.url}`)).status, 401);
    const response = await fetch(`${base}${download.url}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/html/);
    assert.match(response.headers.get("content-disposition"), /buildurprofile-site\.html/);
    assert.match(await response.text(), /BuildURProfile Showcase/);
    assert.equal((await fetch(`${base}${download.url}?format=zip`, { headers: { cookie } })).status, 400);
    assert.equal((await db.prepare("SELECT count(*) AS count FROM deliveries WHERE project_id=? AND status='DELIVERED'").get(project.id)).count, 2);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("HTTP project deletion requires CSRF and the owning session", async () => {
  const server = createPaymentHttpServer({ db, service, paymentConfig: merchant, priceFen: 199, secret: Buffer.alloc(32, 4) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ownerSession = await fetch(`${base}/api/session`);
    const ownerCookie = ownerSession.headers.get("set-cookie").split(";")[0];
    const ownerCsrf = (await ownerSession.json()).csrfToken;
    const created = await fetch(`${base}/api/projects`, { method: "POST",
      headers: { cookie: ownerCookie, "x-csrf-token": ownerCsrf, "content-type": "application/json" },
      body: JSON.stringify({ config }) });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const path = `${base}/api/projects/${id}`;
    assert.equal((await fetch(path, { method: "DELETE", headers: { cookie: ownerCookie } })).status, 403);
    const otherSession = await fetch(`${base}/api/session`);
    const otherCookie = otherSession.headers.get("set-cookie").split(";")[0];
    const otherCsrf = (await otherSession.json()).csrfToken;
    assert.equal((await fetch(path, { method: "DELETE", headers: { cookie: otherCookie, "x-csrf-token": otherCsrf } })).status, 404);
    assert.equal((await fetch(path, { method: "DELETE", headers: { cookie: ownerCookie, "x-csrf-token": ownerCsrf } })).status, 200);
    assert.deepEqual(await (await fetch(`${base}/api/projects`, { headers: { cookie: ownerCookie } })).json(), []);
    assert.equal((await fetch(path, { headers: { cookie: ownerCookie } })).status, 404);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("a packaging failure leaves the paid entitlement and a retry can deliver", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(order));
  const download = await service.issueDownload("owner", id);
  assert.equal((await db.prepare("SELECT status FROM deliveries WHERE project_id=? AND kind='export'").get(id)).status, "PENDING");
  let fail = true;
  const server = createPaymentHttpServer({ db, service, paymentConfig: merchant, priceFen: 199,
    secret: Buffer.alloc(32, 3), htmlBuilder: () => { if (fail) throw new Error("packaging failure"); return "<html>retry</html>"; } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const session = await fetch(`${base}/api/session`);
    const cookie = session.headers.get("set-cookie").split(";")[0];
    // This HTTP session is not the project owner; create one tied to its signed cookie for this route check.
    const signedId = cookie.split("=")[1].split(".")[0];
    await db.prepare("UPDATE projects SET owner_session_id=? WHERE id=?").run(signedId, id);
    const first = await fetch(`${base}/api/downloads/${download.token}`, { headers: { cookie } });
    assert.equal(first.status, 500);
    assert.equal((await service.getProject(signedId, id)).paid, true);
    assert.equal((await db.prepare("SELECT status FROM deliveries WHERE project_id=? AND kind='export'").get(id)).status, "FAILED");
    fail = false;
    const second = await fetch(`${base}/api/downloads/${download.token}`, { headers: { cookie } });
    assert.equal(second.status, 200);
    await second.arrayBuffer();
    assert.equal((await db.prepare("SELECT status FROM deliveries WHERE project_id=? AND kind='export'").get(id)).status, "DELIVERED");
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("a publication failure records failed delivery without losing payment or leaking a share", async () => {
  const id = await setupProject(), order = await service.checkout("owner", id, "share");
  await service.notify(paidNotice(order));
  await db.exec("CREATE FUNCTION reject_share() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'share storage unavailable'; END; $$; CREATE TRIGGER reject_share BEFORE INSERT ON shares FOR EACH ROW EXECUTE FUNCTION reject_share()");
  await assert.rejects(async () => await service.publish("owner", id), /share storage unavailable/);
  assert.equal((await service.getProject("owner", id)).paid, true);
  assert.equal((await db.prepare("SELECT count(*) AS count FROM shares WHERE project_id=?").get(id)).count, 0);
  assert.equal((await db.prepare("SELECT status FROM deliveries WHERE project_id=? AND kind='share'").get(id)).status, "FAILED");
  await db.exec("DROP TRIGGER reject_share ON shares");
  assert.ok((await service.publish("owner", id)).token);
  assert.equal((await db.prepare("SELECT status FROM deliveries WHERE project_id=? AND kind='share'").get(id)).status, "DELIVERED");
});

test("public resume survives project persistence and can be removed without changing ownership", async () => {
  const base = pixelConfig();
  const publicResume = { filename: "resume.pdf", dataUrl: "data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=" };
  const project = await service.createProject("owner", { ...base, publicResume });
  assert.deepEqual((await service.getProject("owner", project.id)).config.publicResume, publicResume);
  await assert.rejects(() => service.getProject("other", project.id), {status:404});
  const html = buildStaticHtml((await service.getProject("owner", project.id)).config, "", "");
  assert.ok(html.includes(publicResume.dataUrl));
  await service.notify(paidNotice(await service.checkout("owner", project.id, "share")));
  const { token } = await service.publish("owner", project.id);
  time += 365 * 86400000;
  assert.deepEqual((await service.readShare(token)).config.publicResume, publicResume);
  await service.updateProject("owner", project.id, base);
  assert.equal((await service.getProject("owner", project.id)).config.publicResume, undefined);
  assert.deepEqual((await service.readShare(token)).config.publicResume, publicResume);
  assert.equal((await service.publish("owner", project.id)).token, token);
  assert.equal((await service.readShare(token)).config.publicResume, undefined);
});
