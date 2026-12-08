import { leaseWaitMs } from "../queue-notifications.mjs";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { ServiceError } from "../service.mjs";
import { loadStyleRecipe } from "../../../../../packages/skills/src/wibi.ts";
import { CYBER_AVATAR_STYLE_ID, PIXEL_AVATAR_STYLE_ID } from "../../../../../packages/skills/src/avatar-catalog.ts";
import { loadCyberAvatarRecipe } from "../../../../../packages/skills/src/cyber-avatar.ts";
import { loadPixelAvatarRecipe } from "../../../../../packages/skills/src/pixel-avatar.ts";
import {
  isPixelCandidateWorkflow, PIXEL_CANDIDATE_EXPIRED_MESSAGE, PIXEL_LAYER_WORKFLOW_VERSION,
  PIXEL_DETAILED_WORKFLOW_VERSION, PIXEL_LAYERED_HAIR_WORKFLOW_VERSION, PIXEL_CLOTHING_WORKFLOW_VERSION
} from "../../../../../packages/storage/src/generation/queue.mjs";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const RETRYABLE_CODES = new Set(["PROVIDER_RATE_LIMIT", "PROVIDER_UNAVAILABLE"]);
const SUPPORTED_GENERATION_WORKFLOWS = new Set([
  "python-agent-v2", "python-agent-v3", "python-agent-v4", "python-agent-v5", "python-agent-v6", "python-agent-v7",
  PIXEL_LAYER_WORKFLOW_VERSION, PIXEL_DETAILED_WORKFLOW_VERSION, PIXEL_LAYERED_HAIR_WORKFLOW_VERSION, PIXEL_CLOTHING_WORKFLOW_VERSION
]);
const ERROR_MESSAGES = {
  PROVIDER_RATE_LIMIT: "图像服务暂时繁忙，系统会在限定次数内重试。",
  PROVIDER_UNAVAILABLE: "图像服务暂时不可用，系统会在限定次数内重试。",
  PROVIDER_AUTH: "图像服务认证失败，请检查 Agent 的 Cloudflare Account ID 和 API Token。",
  PROVIDER_TIMEOUT: "图像生成超时。请检查任务状态后再尝试。",
  PROVIDER_REJECTED: "图像服务未能处理这张照片，请更换照片或风格。",
  PIXEL_OUTPUT_INVALID: "这次成图不符合像素头像要求。请重新生成或换一张照片。",
  PIXEL_PHOTO_INVALID: "照片格式或内容无效，请重新选择 PNG、JPEG 或 WebP 格式的照片。",
  PIXEL_PHOTO_UNCLEAR: "无法确认一位清晰的主要人物，请换一张清晰单人照。",
  PIXEL_TRAITS_INVALID: "照片特征识别结果无效，请重试。",
  PIXEL_NO_SUPPORTED_TRAITS: "这张照片没有可应用的造型特征。你可以保留当前头像、使用默认角色，或换一张照片。",
  PIXEL_PHOTO_EXPIRED: "源照片已过期，请重新选择照片。",
  PIXEL_CANDIDATE_EXPIRED: PIXEL_CANDIDATE_EXPIRED_MESSAGE,
  STYLE_UNAVAILABLE: "所选风格资源暂不可用。",
  SKILL_VERSION_MISMATCH: "生成规则已更新，请重新提交作品。",
  INVALID_BRIEF: "已确认的展示内容无效，请重新提交作品。",
  CANCELLED: "生成任务已取消。",
  UNKNOWN: "作品生成失败，请重试。"
};

function fixedTimeEqual(left, right) {
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}

function requireAgentToken(req, token) {
  const header = req.headers.authorization;
  const supplied = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!supplied || !fixedTimeEqual(supplied, token)) throw new ServiceError(403, "内部服务认证失败。");
}

async function requireLease(service, id, leaseToken) {
  if (typeof leaseToken !== "string" || !/^[0-9a-f-]{36}$/i.test(leaseToken)) {
    throw new ServiceError(409, "任务租约无效。");
  }
  const row = await service.getLeasedTask(id, leaseToken);
  if (!row) throw new ServiceError(409, "任务租约已过期或不存在。");
  return row;
}

async function readBinary(req, limit = MAX_IMAGE_BYTES) {
  if (req._webBinaryBuffer) {
    if (req._webBinaryBuffer.length > limit) throw new ServiceError(413, "图片内容过大。");
    return req._webBinaryBuffer;
  }
  let total = 0;
  const chunks = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new ServiceError(413, "图片内容过大。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendBytes(res, bytes, contentType) {
  res.writeHead(200, { "content-type": contentType, "content-length": bytes.length,
    "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
  res.end(bytes);
}

export function validateAgentToken(token) {
  if (token == null || token === "") return null;
  if (typeof token !== "string" || token.length < 32 || token.length > 512 || /\s/.test(token)) {
    throw new Error("AGENT_SERVICE_TOKEN must be a private 32–512 character token without whitespace.");
  }
  return token;
}

function loadAvatarRecipe(id) {
  if (id === CYBER_AVATAR_STYLE_ID) return loadCyberAvatarRecipe();
  return id === PIXEL_AVATAR_STYLE_ID ? loadPixelAvatarRecipe(id) : loadStyleRecipe(id);
}

/** The Node service remains the sole owner of task, session, asset and payment storage. */
export async function handleInternalAgentRoutes({ req, res, parts, service, agentToken, queueNotifications,
  bodyJson, sendJson, styleLoader = loadAvatarRecipe }) {
  requireAgentToken(req, agentToken);
  if (req.method === "POST" && parts.length === 3 && parts[2] === "lease") {
    const input = await bodyJson(req, 4096);
    if (typeof input?.workerId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(input.workerId)) {
      throw new ServiceError(400, "worker ID 无效。");
    }
    const capabilities = {
      supportsPresentationHighlights: input.supportsPresentationHighlights === true,
      supportsPixelWorld: input.supportsPixelWorld === true,
      supportsPixelLayerAvatar: input.supportsPixelLayerAvatar === true,
      supportsPixelDetailedAvatar: input.supportsPixelDetailedAvatar === true,
      supportsPixelLayeredHairAvatar: input.supportsPixelLayeredHairAvatar === true,
      supportsPixelClothingAvatar: input.supportsPixelClothingAvatar === true
    };
    const take = async () => {
      for (let skipped = 0; skipped <= 20; skipped++) {
        const candidate = await service.leaseNext(capabilities);
        if (!candidate || SUPPORTED_GENERATION_WORKFLOWS.has(candidate.workflow_version)) return candidate;
        await service.fail(candidate.id, "生成规则已更新，请重新提交作品。", { leaseToken: candidate.lease_token, retryable: false });
      }
      return null;
    };
    const task = queueNotifications
      ? await queueNotifications.claim("generations", leaseWaitMs(input.waitMs), req.signal, take)
      : await take();
    if (!task) { res.writeHead(204, { "cache-control": "no-store" }); res.end(); return true; }
    sendJson(res, 200, { id: task.id, leaseToken: task.lease_token,
      workflowVersion: task.workflow_version, brief: task.brief_json ? JSON.parse(task.brief_json) : null,
      config: task.config_json ? JSON.parse(task.config_json) : null,
      portraitAssetId: task.portrait_asset_id, styleId: task.style_id, outputAssetId: task.output_asset_id });
    return true;
  }
  if (req.method === "POST" && parts.length === 3 && parts[2] === "heartbeat") {
    const input = await bodyJson(req, 4096);
    if (typeof input?.workerId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(input.workerId)) {
      throw new ServiceError(400, "worker ID 无效。");
    }
    await service.touchWorker(input.workerId);
    sendJson(res, 200, { ok: true }); return true;
  }
  if (parts[2] !== "tasks" || parts.length !== 5) return false;
  const id = parts[3], action = parts[4];
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ServiceError(404, "任务不存在。");
  if (req.method === "POST" && action === "heartbeat") {
    const input = await bodyJson(req, 4096);
    const row = await requireLease(service, id, input?.leaseToken);
    const ok = await service.heartbeat(id, input.leaseToken);
    sendJson(res, 200, { ok, cancelRequested: Boolean(row.cancel_requested_at) || await service.isCancelRequested(id, input.leaseToken) });
    return true;
  }
  if (req.method === "POST" && action === "ack-cancel") {
    const input = await bodyJson(req, 4096);
    await requireLease(service, id, input?.leaseToken);
    const ok = await service.acknowledgeCancel(id, input.leaseToken);
    sendJson(res, ok ? 200 : 409, { ok }); return true;
  }
  if (req.method === "GET" && action === "portrait") {
    const row = await requireLease(service, id, req.headers["x-agent-lease"]);
    if (!row.portrait_asset_id || await service.isCancelRequested(id, req.headers["x-agent-lease"])) {
      throw new ServiceError(409, "当前任务没有可读取的肖像。");
    }
    const asset = await service.readAssetForWorker(row.portrait_asset_id);
    sendBytes(res, asset.bytes, asset.mime); return true;
  }
  if (req.method === "GET" && action === "recipe") {
    const row = await requireLease(service, id, req.headers["x-agent-lease"]);
    if (!row.style_id || isPixelCandidateWorkflow(row.workflow_version) ||
      await service.isCancelRequested(id, req.headers["x-agent-lease"])) {
      throw new ServiceError(409, "当前任务没有可用的肖像风格。");
    }
    const recipe = styleLoader(row.style_id);
    const referenceImages = recipe.referencePaths.map((path) => ({ mime: IMAGE_MIME[extname(path).toLowerCase()],
      dataBase64: readFileSync(/*turbopackIgnore: true*/ path).toString("base64") }));
    if (referenceImages.some(({ mime }) => !mime)) throw new Error("Unsupported pinned style reference format");
    sendJson(res, 200, { id: recipe.id, version: recipe.version, license: recipe.license,
      sourceCommit: recipe.sourceCommit, manifestVersion: recipe.manifestVersion, attribution: recipe.attribution,
      instructions: recipe.instructions, localSummary: recipe.localSummary, referenceImages });
    return true;
  }
  if (req.method === "GET" && action === "output") {
    const leaseToken = req.headers["x-agent-lease"];
    const row = await requireLease(service, id, leaseToken);
    if (await service.isCancelRequested(id, leaseToken)) throw new ServiceError(409, "任务已取消。");
    sendJson(res, 200, { assetId: row.output_asset_id ?? null,
      exists: Boolean(row.output_asset_id && await service.outputExists(row.output_asset_id)) });
    return true;
  }
  if (req.method === "POST" && action === "output") {
    const leaseToken = req.headers["x-agent-lease"];
    await requireLease(service, id, leaseToken);
    if (await service.isCancelRequested(id, leaseToken)) throw new ServiceError(409, "任务已取消。");
    const contentType = req.headers["content-type"];
    if (!["image/png", "image/jpeg", "image/webp"].includes(contentType)) {
      throw new ServiceError(415, "成图格式无效。");
    }
    const bytes = await readBinary(req);
    const assetId = await service.storeOutput(id, { bytes, mime: contentType }, leaseToken);
    sendJson(res, 200, { assetId }); return true;
  }
  if (req.method === "POST" && action === "cutout") {
    const leaseToken = req.headers["x-agent-lease"];
    await requireLease(service, id, leaseToken);
    if (await service.isCancelRequested(id, leaseToken)) throw new ServiceError(409, "任务已取消。");
    const contentType = req.headers["content-type"];
    if (!["image/png", "image/webp"].includes(contentType)) throw new ServiceError(415, "透明肖像格式无效。");
    const bytes = await readBinary(req);
    sendJson(res, 200, { assetId: await service.storeCutout(id, { bytes, mime: contentType }, leaseToken) }); return true;
  }
  if (req.method === "POST" && action === "complete") {
    const input = await bodyJson(req, 9 * 1024 * 1024);
    const row = await requireLease(service, id, input?.leaseToken);
    if (row.brief_json && !input.config) throw new ServiceError(400, "图未返回作品配置。");
    if (await service.isCancelRequested(id, input.leaseToken)) throw new ServiceError(409, "任务已取消。");
    if (row.portrait_asset_id && (!row.output_asset_id || !await service.outputExists(row.output_asset_id))) {
      throw new ServiceError(409, "肖像成图尚未通过资产校验。");
    }
    const ok = await service.complete(id, { config: input.config, leaseToken: input.leaseToken });
    sendJson(res, ok ? 200 : 409, { ok }); return true;
  }
  if (req.method === "POST" && action === "fail") {
    const input = await bodyJson(req, 4096);
    await requireLease(service, id, input?.leaseToken);
    const code = typeof input.errorCode === "string" && Object.hasOwn(ERROR_MESSAGES, input.errorCode)
      ? input.errorCode : "UNKNOWN";
    const retryable = input.retryable === true && RETRYABLE_CODES.has(code);
    const ok = await service.fail(id, ERROR_MESSAGES[code], { leaseToken: input.leaseToken, retryable });
    sendJson(res, ok ? 200 : 409, { ok }); return true;
  }
  return false;
}
