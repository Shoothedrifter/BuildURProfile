import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTestDatabase as openDatabase } from "./postgres-test-db.mjs";
import { createGenerationService } from "../../../packages/storage/src/generations.mjs";
import { createPaymentHttpServer, createRequestHandler, dispatchWebRequest } from "../../web/src/server/http.mjs";

const token = "a".repeat(64);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl3AAAASUVORK5CYII=", "base64");
const published = JSON.parse(readFileSync("packages/contracts/fixtures/agent-golden.v3.json", "utf8")).expected.config;
for (const section of published.content.resume.sections) for (const item of section.items) item.supplement.images = [];
const brief = { role: "frontend-creative-developer", templateId: "cyber-creator-v1",
  content: { ...published.content, profile: { ...published.content.profile, name: "测试用户" } } };
function config() {
  return { ...published, templateId: brief.templateId, content: brief.content };
}
function jsonHeaders(extra = {}) { return { authorization: `Bearer ${token}`, "content-type": "application/json", ...extra }; }
async function post(base, path, body, headers = {}) {
  return fetch(`${base}${path}`, { method: "POST", headers: jsonHeaders(headers), body: JSON.stringify(body) });
}
function agentRequests(db, generationService) {
  const handler = createRequestHandler({ db, service: {}, generationService,
    agentToken: token, secret: Buffer.alloc(32, 7) });
  return (path, body, headers = {}) => dispatchWebRequest(new Request(`http://test/_internal/agent/${path}`, {
    method: body === undefined ? "GET" : "POST", headers: jsonHeaders(headers),
    body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body)
  }), handler);
}

test("internal Agent bridge requires token and leases only the versioned public brief", async () => {
  const root = mkdtempSync(join(tmpdir(), "burp-agent-bridge-"));
  const db = await openDatabase();
  await db.prepare("INSERT INTO sessions VALUES(?,?,?)").run("owner", 1, Date.now() + 100_000);
  const generationService = createGenerationService({ db, assetRoot: join(root, "assets") });
  const task = await generationService.enqueue("owner", { brief, idempotencyKey: "bridge-no-photo" });
  const server = createPaymentHttpServer({ db, service: {}, generationService,
    agentToken: token, secret: Buffer.alloc(32, 7) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const denied = await fetch(`${base}/_internal/agent/lease`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workerId: "python-1" }) });
    assert.equal(denied.status, 403);
    assert.equal((await post(base, "/_internal/agent/heartbeat", { workerId: "python-1" })).status, 200);
    assert.equal((await fetch(`${base}/readyz`)).status, 200);
    const leaseResponse = await post(base, "/_internal/agent/lease", { workerId: "python-1" });
    assert.equal(leaseResponse.status, 200);
    const leased = await leaseResponse.json();
    assert.equal(leased.id, task.id);
    assert.equal(leased.workflowVersion, "python-agent-v12");
    assert.equal(leased.brief.content.profile.name, "测试用户");
    assert.equal(leased.config, null);
    assert.ok(!JSON.stringify(leased).includes("owner_session_id"));
    assert.ok(!JSON.stringify(leased).includes("payment"));
    assert.equal((await post(base, `/_internal/agent/tasks/${task.id}/complete`, {
      leaseToken: "0".repeat(36), config: config() })).status, 409);
    const renewed = await post(base, `/_internal/agent/tasks/${task.id}/heartbeat`, { leaseToken: leased.leaseToken });
    assert.deepEqual(await renewed.json(), { ok: true, cancelRequested: false });
    const completed = await post(base, `/_internal/agent/tasks/${task.id}/complete`, {
      leaseToken: leased.leaseToken, config: config() });
    assert.equal(completed.status, 200);
    assert.equal((await generationService.getTask("owner", task.id)).status, "SUCCEEDED");
    assert.equal((await post(base, "/_internal/agent/lease", { workerId: "python-1" })).status, 204);
    const cancelling = await generationService.enqueue("owner", { brief, idempotencyKey: "bridge-cancel" });
    const secondLease = await (await post(base, "/_internal/agent/lease", { workerId: "python-1" })).json();
    assert.equal(secondLease.id, cancelling.id);
    await generationService.cancel("owner", cancelling.id);
    const cancellationHeartbeat = await post(base, `/_internal/agent/tasks/${cancelling.id}/heartbeat`,
      { leaseToken: secondLease.leaseToken });
    assert.equal((await cancellationHeartbeat.json()).cancelRequested, true);
    assert.equal((await post(base, `/_internal/agent/tasks/${cancelling.id}/ack-cancel`,
      { leaseToken: secondLease.leaseToken })).status, 200);
    assert.equal((await generationService.getTask("owner", cancelling.id)).status, "CANCELLED");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await db.close(); rmSync(root, { recursive: true, force: true });
  }
});

test("the current Pixel World avatar publishes actionable failures without rescheduling", async t => {
  const root = mkdtempSync(join(tmpdir(), "burp-pixel-layer-errors-"));
  const db = await openDatabase();
  t.after(async () => { await db.close(); rmSync(root, { recursive: true, force: true }); });
  let now = Date.now();
  await db.prepare("INSERT INTO sessions VALUES(?,?,?)").run("owner", now, now + 100_000);
  const service = createGenerationService({ db, assetRoot: root, minPixels: 1, pixelAvatarEnabled: true, now: () => now });
  const { expected } = JSON.parse(readFileSync("packages/contracts/fixtures/agent-golden.v3.json", "utf8"));
  const config = { ...expected.config, templateId: "pixel-world-v1" };
  const photo = await service.savePortrait("owner", `data:image/png;base64,${png.toString("base64")}`);
  const request = agentRequests(db, service);
  const cases = {
    PIXEL_PHOTO_INVALID: /照片格式或内容无效/,
    PIXEL_PHOTO_UNCLEAR: /清晰单人照/,
    PIXEL_TRAITS_INVALID: /特征识别结果无效/,
    PIXEL_NO_SUPPORTED_TRAITS: /默认角色/,
    SKILL_VERSION_MISMATCH: /生成规则已更新/,
    PIXEL_CANDIDATE_EXPIRED: /候选头像已过期.*重新选择照片/,
    PIXEL_PHOTO_EXPIRED: /源照片已过期.*重新选择照片/
  };
  for (const [errorCode, message] of Object.entries(cases)) {
    const task = await service.enqueue("owner", { config, portraitAssetId: photo.id, idempotencyKey: errorCode });
    if (errorCode === "PIXEL_PHOTO_EXPIRED") now += 24 * 60 * 60 * 1000;
    const lease = await (await request("lease", { workerId: "pixel", supportsPixelWorld: true, supportsPixelLayeredHairAvatar: true, supportsPixelClothingAvatar: true })).json();
    assert.equal(lease.id, task.id);
    if (errorCode === "PIXEL_PHOTO_EXPIRED") {
      const headers = { "x-agent-lease": lease.leaseToken };
      assert.equal((await request(`tasks/${task.id}/portrait`, undefined, headers)).status, 404);
    }
    assert.equal((await request(`tasks/${task.id}/fail`, { leaseToken: lease.leaseToken, errorCode, retryable: true })).status, 200);
    const result = await service.getTask("owner", task.id);
    assert.equal(result.status, "FAILED");
    assert.match(result.error, message);
  }
});

test("new cyber tasks require a v2 worker and queued tasks retain their original recipe", async t => {
  const root = mkdtempSync(join(tmpdir(), "burp-cyber-recipe-"));
  const db = await openDatabase();
  t.after(async () => { await db.close(); rmSync(root, { recursive: true, force: true }); });
  await db.prepare("INSERT INTO sessions VALUES(?,?,?)").run("owner", 1, Date.now() + 100_000);
  const service = createGenerationService({ db, assetRoot: root, minPixels: 1 });
  const photo = await service.savePortrait("owner", `data:image/png;base64,${png.toString("base64")}`);
  const request = agentRequests(db, service);
  const input = { config: config(), portraitAssetId: photo.id, idempotencyKey: "current" };
  const current = await service.enqueue("owner", input);
  assert.equal((await request("lease", { workerId: "v1" })).status, 204);

  const previousInput = { ...input, idempotencyKey: "previous" };
  const previous = await service.enqueue("owner", previousInput);
  await db.prepare("UPDATE generations SET workflow_version='python-agent-v6' WHERE id=?").run(previous.id);
  assert.equal((await service.enqueue("owner", previousInput)).id, previous.id);
  for (const [task, capabilities, workflow, version] of [
    [previous, {}, "python-agent-v6", "1.0.0"],
    [current, { supportsCyberAvatarV2: true }, "python-agent-v13", "2.0.0"]
  ]) {
    const lease = await (await request("lease", { workerId: "test", ...capabilities })).json();
    assert.equal(lease.id, task.id);
    assert.equal(lease.workflowVersion, workflow);
    const headers = { "x-agent-lease": lease.leaseToken };
    const recipe = await (await request(`tasks/${task.id}/recipe`, undefined, headers)).json();
    assert.equal(recipe.id, "cyber-lofi-print-v1");
    assert.equal(recipe.version, version);
    assert.deepEqual(recipe.referenceImages, []);
    assert.equal((await request(`tasks/${task.id}/output`, png, { ...headers, "content-type": "image/png" })).status, 200);
    assert.equal((await request(`tasks/${task.id}/complete`, { leaseToken: lease.leaseToken })).status, 200);
    assert.equal((await service.getTask("owner", task.id)).status, "SUCCEEDED");
  }
});

test("internal Agent bridge streams only leased portrait and fences output and recipe", async () => {
  const root = mkdtempSync(join(tmpdir(), "burp-agent-bridge-photo-"));
  const reference = join(root, "reference.png");
  writeFileSync(reference, png);
  const db = await openDatabase();
  await db.prepare("INSERT INTO sessions VALUES(?,?,?)").run("owner", 1, Date.now() + 100_000);
  const generationService = createGenerationService({ db, assetRoot: join(root, "assets"), minPixels: 1 });
  const photo = await generationService.savePortrait("owner", `data:image/png;base64,${png.toString("base64")}`);
  const task = await generationService.enqueue("owner", { config: config(), idempotencyKey: "bridge-photo", portraitAssetId: photo.id });
  const server = createPaymentHttpServer({ db, service: {}, generationService,
    agentToken: token, secret: Buffer.alloc(32, 8), agentStyleLoader: () => ({ id: "cyber-lofi-print-v1", version: "test-v1",
      license: "test-noncommercial", sourceCommit: "test", manifestVersion: "1", attribution: "test",
      instructions: "test instructions", localSummary: "test summary", referencePaths: [reference] }) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const leased = await (await post(base, "/_internal/agent/lease", { workerId: "python-2", supportsCyberAvatarV2: true })).json();
    const path = `/_internal/agent/tasks/${task.id}`;
    const headers = { authorization: `Bearer ${token}`, "x-agent-lease": leased.leaseToken };
    const portraitResponse = await fetch(`${base}${path}/portrait`, { headers });
    assert.equal(portraitResponse.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await portraitResponse.arrayBuffer()), png);
    const recipe = await (await fetch(`${base}${path}/recipe`, { headers })).json();
    assert.equal(recipe.version, "test-v1");
    assert.equal(recipe.referenceImages[0].dataBase64, png.toString("base64"));
    assert.equal((await fetch(`${base}${path}/output`, { method: "POST", headers: {
      authorization: `Bearer ${token}`, "x-agent-lease": "0".repeat(36), "content-type": "image/png"
    }, body: png })).status, 409);
    const output = await fetch(`${base}${path}/output`, { method: "POST", headers: {
      ...headers, "content-type": "image/png" }, body: png });
    assert.equal(output.status, 200);
    const { assetId } = await output.json();
    assert.equal(await generationService.existingOutput(task.id), assetId);
    const outputStatus = await (await fetch(`${base}${path}/output`, { headers })).json();
    assert.deepEqual(outputStatus, { assetId, exists: true });
    assert.equal((await fetch(`${base}${path}/cutout`, { method: "POST", headers: {
      authorization: `Bearer ${token}`, "x-agent-lease": "0".repeat(36), "content-type": "image/png"
    }, body: png })).status, 409);
    const cutout = await fetch(`${base}${path}/cutout`, { method: "POST", headers: {
      ...headers, "content-type": "image/png" }, body: png });
    assert.equal(cutout.status, 200);
    const { assetId: cutoutId } = await cutout.json();
    assert.equal((await generationService.readArtworkAsset("owner", cutoutId)).mime, "image/png");
    assert.equal((await post(base, `${path}/complete`, { leaseToken: leased.leaseToken, config: config() })).status, 200);
    assert.equal((await generationService.getTask("owner", task.id)).heroArtwork.cutoutAssetUrl, `/api/hero-assets/${cutoutId}`);
    assert.equal((await fetch(`${base}${path}/portrait`, { headers })).status, 409);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await db.close(); rmSync(root, { recursive: true, force: true });
  }
});
