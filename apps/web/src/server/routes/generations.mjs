import { ServiceError } from "../service.mjs";
import { validateResumeGenerationRequest } from "../../../../../packages/contracts/src/generation-request.ts";

/** Session and CSRF checks are completed by the HTTP shell before this router runs. */
export async function handleGenerationRoutes({ req, res, url, parts, sessionId, service,
  bodyJson, sendJson }) {
  if (req.method === "GET" && url.pathname === "/api/avatar-styles") {
    sendJson(res, 200, { styles: service.avatarStyles }); return true;
  }
  if (req.method === "POST" && url.pathname === "/api/portraits") {
    sendJson(res, 201, await service.savePortrait(sessionId, (await bodyJson(req, 14 * 1024 * 1024)).dataUrl)); return true;
  }
  // 暖调马卡龙直出照片的预览 URL：会话隔离、限时、仅本人可读。
  if (req.method === "GET" && parts[1] === "portraits" && parts.length === 3) {
    const asset = await service.readAsset(sessionId, parts[2], "portrait");
    res.writeHead(200, { "content-type": asset.mime, "content-length": asset.bytes.length,
      "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
    res.end(asset.bytes); return true;
  }
  if (req.method === "POST" && url.pathname === "/api/generations") {
    // Legacy portrait regeneration may contain already embedded editor images.
    // Stored drafts are independently projected and capped by cleanGenerationBrief.
    const input = await bodyJson(req, 9 * 1024 * 1024);
    // Existing config avatar jobs remain supported. Retired briefs must never be
    // smuggled into that branch, even when they include a config and portrait.
    if (input && (Object.hasOwn(input, 'resumeId') || Object.hasOwn(input, 'brief') || Object.hasOwn(input, 'answers'))) {
      const request = validateResumeGenerationRequest(input);
      sendJson(res, 201, await service.enqueueResume(sessionId, request)); return true;
    }
    if (!(input?.portraitAssetId && input?.config)) {
      throw new ServiceError(400, "请先上传并确认简历，再选择模板生成作品。");
    }
    const avatarKeys = ['portraitAssetId', 'styleId', 'idempotencyKey', 'config'];
    if (Object.keys(input).some(key => !avatarKeys.includes(key))) throw new ServiceError(400, '头像生成请求无效。');
    sendJson(res, 201, await service.enqueue(sessionId, input)); return true;
  }
  if (req.method === "GET" && parts[1] === "generations" && parts.length === 3) {
    sendJson(res, 200, await service.getTask(sessionId, parts[2])); return true;
  }
  if (req.method === "POST" && parts[1] === "generations" && parts[3] === "cancel" && parts.length === 4) {
    sendJson(res, 200, await service.cancel(sessionId, parts[2])); return true;
  }
  if (req.method === "GET" && parts[1] === "showcase-media" && parts.length === 3) {
    const asset=await service.readShowcaseMedia(sessionId,parts[2]);
    res.writeHead(200,{"content-type":asset.mime,"content-length":asset.bytes.length,"cache-control":"no-store","x-content-type-options":"nosniff"}); res.end(asset.bytes); return true;
  }
  if (req.method === "GET" && parts[1] === "hero-assets" && parts.length === 3) {
    const asset = await service.readArtworkAsset(sessionId, parts[2]);
    res.writeHead(200, { "content-type": asset.mime, "content-length": asset.bytes.length,
      "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
    res.end(asset.bytes); return true;
  }
  return false;
}
