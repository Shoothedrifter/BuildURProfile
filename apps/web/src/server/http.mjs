import { resumeImageIds } from '../../../../packages/contracts/src/resume-v2.mjs';
import { handleInternalResumeAgentRoutes } from './routes/internal-resume-agent.mjs';
import { Readable } from "node:stream";
import { handleResumeRoutes } from "./routes/resumes.mjs";
import { PDF_MAX_BYTES } from "../../../../packages/storage/src/resumes/files.mjs";
import { createServer } from "node:http";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ServiceError } from "./service.mjs";
import { buildStaticHtml } from "./export.mjs";
import { createPixelFontService } from "./pixel-font.mjs";
import { pixelFontHeadingText } from "../lib/pixelFontLabels.mjs";
import { handleGenerationRoutes } from "./routes/generations.mjs";
import { handleInternalAgentRoutes, validateAgentToken } from "./routes/internal-agent.mjs";
import { createGitHubPagesService } from "./github-pages.mjs";
import { createProjectRecovery } from "./project-recovery.mjs";

function resolveRepoRoot() {
  const cwd = process.cwd();
  return existsSync(/*turbopackIgnore: true*/ join(cwd, "packages/contracts/package.json")) ? cwd : resolve(cwd, "../..");
}

const root = resolveRepoRoot();
const COOKIE = "burp_session";
const SESSION_TTL = 365 * 24 * 60 * 60 * 1000;

export function loadSessionSecret(path = join(root, "data/session-secret")) {
  mkdirSync(join(root, "data"), { recursive: true, mode: 0o700 });
  chmodSync(join(root, "data"), 0o700);
  if (!existsSync(/*turbopackIgnore: true*/ path)) writeFileSync(/*turbopackIgnore: true*/ path, randomBytes(32), { mode: 0o600, flag: "wx" });
  chmodSync(path, 0o600);
  return readFileSync(/*turbopackIgnore: true*/ path);
}

function signature(secret, text) { return createHmac("sha256", secret).update(text).digest("base64url"); }
function safeEqual(left, right) {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}
function sendJson(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(data));
}
async function readBody(req, limit = 9 * 1024 * 1024) {
  if (req._webBinaryBuffer) {
    if (req._webBinaryBuffer.length > limit) throw new ServiceError(413, "请求内容过大。");
    return req._webBinaryBuffer.toString("utf8");
  }
  let total = 0; const chunks = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new ServiceError(413, "请求内容过大。");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function bodyJson(req, limit) {
  const raw = await readBody(req, limit);
  try { return JSON.parse(raw); } catch { throw new ServiceError(400, "请求 JSON 无效。"); }
}
async function sessionFromCookie(req, db, secret) {
  const raw = req.headers.cookie?.split(";").map((entry) => entry.trim()).find((entry) => entry.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const [id, sig] = raw?.split(".") ?? [];
  if (!id || !sig || !safeEqual(signature(secret, id), sig)) return null;
  const row = await db.prepare("SELECT id FROM sessions WHERE id=? AND expires_at>?").get(id, Date.now());
  return row?.id ?? null;
}
async function requireSession(req, db, secret) {
  const id = await sessionFromCookie(req, db, secret);
  if (!id) throw new ServiceError(401, "请先建立匿名会话。");
  return id;
}
function requireCsrf(req, secret, sessionId) {
  if (!safeEqual(req.headers["x-csrf-token"] ?? "", signature(secret, `csrf:${sessionId}`))) {
    throw new ServiceError(403, "请求验证失败，请刷新页面。");
  }
}
function parseRoute(path) {
  const raw = path.split("/").filter(Boolean);
  if (raw[0] === "api" && raw[1] === "_internal" && raw[2] === "agent") {
    return raw.slice(1);
  }
  return raw;
}

export function createRequestHandler({ db, service, generationService = null, resumeRepository = null, agentToken = null,
  agentStyleLoader, paymentConfig, priceFen, configurationError = null,
  secret = loadSessionSecret(), htmlBuilder = buildStaticHtml, pixelFont = createPixelFontService(),
  githubConfig = null, githubFetch, githubNow, registerCleanup, queueNotifications }) {
  const configuredAgentToken = validateAgentToken(agentToken);
  const projectRecovery = createProjectRecovery({ db, service, secret });
  async function renderHtml(sessionId, config) {
    const fontSubset = config?.templateId === "pixel-world-v1"
      ? await pixelFont.readSubset(pixelFontHeadingText(config))
      : null;
    const media = new Map();
    for (const id of resumeImageIds(config)) media.set(id, await service.readProjectMedia(sessionId, id));
    return Buffer.from(htmlBuilder(config, undefined, undefined, id => media.get(id), fontSubset));
  }
  const githubPages = createGitHubPagesService({ db, service, config: githubConfig, renderHtml, fetcher: githubFetch, now: githubNow });
  if (githubPages) registerCleanup?.(githubPages.cleanup);
  return async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost"), parts = parseRoute(url.pathname);
      if (req.method === "GET" && url.pathname === "/healthz") {
        await db.prepare("SELECT 1").get();
        sendJson(res, 200, { ok: true, component: "api" }); return;
      }
      if (req.method === "GET" && url.pathname === "/readyz") {
        await db.prepare("SELECT 1").get();
        const agentReady = await generationService?.workerHealthy?.() ?? false;
        sendJson(res, agentReady ? 200 : 503, { ok: agentReady, component: "api", agentReady }); return;
      }
      if (parts[0] === "_internal" && parts[1] === "agent") {
        if (!configuredAgentToken) throw new ServiceError(404, "接口不存在。");
        if (resumeRepository && await handleInternalResumeAgentRoutes({req,res,parts,repository:resumeRepository,agentToken:configuredAgentToken,queueNotifications,bodyJson,sendJson})) return;
        if (!generationService) throw new ServiceError(404, "接口不存在。");
        if (await handleInternalAgentRoutes({ req, res, parts, service: generationService,
          agentToken: configuredAgentToken, queueNotifications, bodyJson, sendJson, styleLoader: agentStyleLoader })) return;
        throw new ServiceError(404, "接口不存在。");
      }
      if (req.method === "POST" && url.pathname === "/api/payment/notify") {
        const raw = await readBody(req, 64 * 1024), params = Object.fromEntries(new URLSearchParams(raw));
        await service.notify(params);
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        res.end("success");
        return;
      }
      if (req.method === "GET" && parts[0] === "api" && parts[1] === "shares" && parts[3] === "media" && parts.length === 5) {
        const asset=await service.readShareMedia(parts[2],parts[4]);
        res.writeHead(200,{"content-type":asset.mime,"content-length":asset.bytes.length,"cache-control":"no-store","x-content-type-options":"nosniff"});res.end(asset.bytes);return;
      }
      if (req.method === "GET" && parts[0] === "api" && parts[1] === "shares" && parts.length === 3) {
        sendJson(res, 200, await service.readShare(parts[2])); return;
      }
      if (req.method === "GET" && url.pathname === "/api/session") {
        let id = await sessionFromCookie(req, db, secret);
        if (!id) {
          id = randomBytes(32).toString("base64url");
          await db.prepare("INSERT INTO sessions(id,created_at,expires_at) VALUES(?,?,?)").run(id, Date.now(), Date.now() + SESSION_TTL);
          const secure = req.socket?.encrypted || req.headers["x-forwarded-proto"] === "https";
          res.setHeader("set-cookie", `${COOKIE}=${id}.${signature(secret, id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}${secure ? "; Secure" : ""}`);
        }
        sendJson(res, 200, { csrfToken: signature(secret, `csrf:${id}`) }); return;
      }
      // 上传前披露用的文本模型供应商名单：公开 GET，无会话要求，与 /api/offer 同为配置回显
      if (req.method === "GET" && url.pathname === "/api/config") {
        sendJson(res, 200, { textProviders: ["硅基流动"] }); return;
      }
      if (req.method === "GET" && url.pathname === "/api/offer") {
        sendJson(res, 200, { configured: Boolean(paymentConfig), mode: paymentConfig?.mode ?? null,
          configurationError, priceFen: priceFen ?? null,
          priceYuan: priceFen ? (priceFen / 100).toFixed(2) : null,
          service: "一次付费解锁当前项目的发布与分享，后续更新无需重复付费。",
          shareDays: null, githubPagesEnabled: Boolean(githubPages) }); return;
      }
      // 像素字体子集：公开只读，分享页与预览共用，无会话数据。上限与组件端 GLYPH_LIMIT 一致。
      if (req.method === "GET" && url.pathname === "/api/pixel-font") {
        const text = Array.from((url.searchParams.get("text") ?? "").trim());
        if (!text.length || text.length > 192) throw new ServiceError(400, "字体请求无效。");
        const woff2 = await pixelFont.readSubset(text.join(""));
        res.writeHead(200, { "content-type": "font/woff2", "content-length": woff2.length,
          "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
        res.end(woff2);
        return;
      }
      if (parts[0] === "api") {
        const sessionId = await requireSession(req, db, secret);
        if (!["GET", "HEAD"].includes(req.method)) requireCsrf(req, secret, sessionId);
        if (githubPages && parts[1] === "github-pages" && parts.length === 3 && req.method === "GET") {
          if (parts[2] === "callback") {
            res.setHeader("referrer-policy", "no-referrer");
            const location = await githubPages.callback(sessionId, url.searchParams);
            res.writeHead(303, { location, "cache-control": "no-store" });
            res.end(); return;
          }
          sendJson(res, 200, await githubPages.status(sessionId, parts[2])); return;
        }
        if (resumeRepository && await handleResumeRoutes({ req, res, parts, sessionId, repository: resumeRepository, sendJson, bodyJson })) return;
        if (generationService && await handleGenerationRoutes({ req, res, url, parts, sessionId,
          service: generationService, bodyJson, sendJson })) return;
        if (req.method === "GET" && url.pathname === "/api/projects") { sendJson(res, 200, await service.listProjects(sessionId)); return; }
        if (req.method === "POST" && url.pathname === "/api/projects/restore") {
          const input = await bodyJson(req, 1024);
          sendJson(res, 200, await projectRecovery.restore(sessionId, input?.recoveryId)); return;
        }
        if (req.method === "POST" && url.pathname === "/api/projects") {
          const input = await bodyJson(req, 32 * 1024 * 1024);
          sendJson(res, 201, await service.createProject(sessionId, input.config, input.resumeId, {pixelAvatarAssetId:input.pixelAvatarAssetId})); return;
        }
        if (parts[1] === "projects" && parts[2]) {
          const id = parts[2];
          if (parts.length === 3 && req.method === "GET") { sendJson(res, 200, await service.getProject(sessionId, id)); return; }
          if (parts.length === 3 && req.method === "DELETE") { sendJson(res, 200, await service.deleteProject(sessionId, id)); return; }
          if (parts.length === 3 && req.method === "PUT") {
            const input = await bodyJson(req, 32 * 1024 * 1024);
            if (!Number.isSafeInteger(input?.revision) || input.revision < 1) throw new ServiceError(400, "作品版本无效，请重新打开项目。");
            sendJson(res, 200, await service.updateProject(sessionId, id, input.config, input.revision, input.resumeEdit, {pixelAvatarAssetId:input.pixelAvatarAssetId})); return;
          }
          if (parts.length === 4 && parts[3] === "recovery-id" && req.method === "POST") {
            sendJson(res, 200, await projectRecovery.issue(sessionId, id)); return;
          }
          if (parts[3] === "checkout" && req.method === "POST") {
            const { action } = await bodyJson(req);
            if (action === "github-pages" && !githubPages) throw new ServiceError(503, "GitHub Pages 部署尚未配置。");
            sendJson(res, 200, await service.checkout(sessionId, id, action)); return;
          }
          if (githubPages && parts[3] === "github-pages" && parts.length === 4) {
            if (req.method === "GET") { sendJson(res, 200, await githubPages.list(sessionId, id)); return; }
            if (req.method === "POST") { sendJson(res, 200, await githubPages.start(sessionId, id, await bodyJson(req, 4096))); return; }
          }
          if (parts[3] === "reconcile" && req.method === "POST") {
            sendJson(res, 200, await service.reconcile(sessionId, id)); return;
          }
          if (parts[3] === "publish" && req.method === "POST") {
            const share = await service.publish(sessionId, id, { afterPayment: url.searchParams.get("afterPayment") === "1" });
            sendJson(res, 200, share && { ...share, url: `${paymentConfig?.publicBaseUrl ?? ""}/#share=${share.token}` }); return;
          }
          if (parts[3] === "shares" && parts.length === 4 && req.method === "GET") {
            sendJson(res, 200, await service.listShares(sessionId, id)); return;
          }
          if (parts[3] === "shares" && parts[4] && req.method === "DELETE") {
            await service.revokeShare(sessionId, id, parts[4]); sendJson(res, 200, { ok: true }); return;
          }
          if (parts[3] === "export" && req.method === "POST") {
            const pixelAvatarAssetId = url.searchParams.get("pixelAvatarAssetId");
            const download = await service.issueDownload(sessionId, id, { pixelAvatarAssetId });
            const query = download.pixelAvatarAssetId ? `?pixelAvatarAssetId=${encodeURIComponent(download.pixelAvatarAssetId)}` : "";
            sendJson(res, 200, { ...download, url: `/api/downloads/${download.token}${query}` }); return;
          }
          if (parts[3] === "orders" && req.method === "GET") {
            sendJson(res, 200, await service.orderHistory(sessionId, id)); return;
          }
        }
        if (parts[1] === "downloads" && parts[2] && req.method === "GET") {
          const download = await service.getDownload(sessionId, parts[2], { pixelAvatarAssetId: url.searchParams.get("pixelAvatarAssetId") });
          const format = url.searchParams.get("format") ?? "html";
          if (format !== "html") throw new ServiceError(400, "导出格式无效。");
          let file;
          try { file = await renderHtml(sessionId, download.config); }
          catch (error) {
            try { await service.markDeliveryFailure(download.projectId, "export"); } catch { /* Keep packaging error. */ }
            throw error;
          }
          res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-disposition": "attachment; filename=buildurprofile-site.html",
            "content-length": file.length, "cache-control": "no-store", "x-content-type-options": "nosniff" });
          res.end(file, async () => {
            try { await service.markDownload(download.projectId, parts[2]); }
            catch { /* The paid owner can retry if delivery status could not be saved. */ }
          }); return;
        }
        throw new ServiceError(404, "接口不存在。");
      }
      throw new ServiceError(404, "接口不存在。");
    } catch (error) {
      const isNotify = req.url?.startsWith("/api/payment/notify");
      if (isNotify) { res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }); res.end("fail"); return; }
      const status = error instanceof ServiceError || error.errorCode ? error.status : 500;
      sendJson(res, status, { error: status === 500 ? "服务暂时不可用。" : error.message, ...(error.errorCode ? {errorCode:error.errorCode} : {}) });
    }
  };
}

export async function dispatchWebRequest(request, handler) {
  const url = new URL(request.url);
  const headers = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  // 大体积上传（原 PDF 与条目补充图片）保持流式转发，不预读进内存；声明的体积超限直接拒绝
  const route = parseRoute(url.pathname).join("/");
  const isPdfUpload = request.method === "POST" && route === "api/resumes/upload";
  const isImageUpload = request.method === "POST" && /^api\/resumes\/[^/]+\/images$/.test(route);
  const isResumeUpload = isPdfUpload || isImageUpload;
  const isLayoutPlan = request.method === "POST" && /^_internal\/agent\/resume-tasks\/[^/]+\/layout-plan$/.test(route);
  const streamBody = isResumeUpload || isLayoutPlan;
  const uploadLimit = isPdfUpload ? PDF_MAX_BYTES : 5 * 1024 * 1024;
  if (isResumeUpload && headers["content-length"] && (!/^\d+$/.test(headers["content-length"]) || Number(headers["content-length"]) > uploadLimit)) {
    await request.body?.cancel();
    return Response.json({errorCode:isPdfUpload?"FILE_TOO_LARGE":"IMAGE_TOO_LARGE",error:isPdfUpload?"FILE_TOO_LARGE":"IMAGE_TOO_LARGE"},{status:413,headers:{"cache-control":"no-store","x-content-type-options":"nosniff"}});
  }
  let binaryBuffer = Buffer.alloc(0);
  if (!streamBody && !["GET", "HEAD"].includes(request.method)) {
    const ab = await request.arrayBuffer();
    binaryBuffer = Buffer.from(ab);
  }
  const req = Object.assign(streamBody ? (request.body ? Readable.fromWeb(request.body) : Readable.from([])) : {}, {
    method: request.method,
    signal: request.signal,
    url: url.pathname + url.search,
    headers,
    socket: { encrypted: url.protocol === "https:" },
    ...(streamBody ? {} : {_webBinaryBuffer: binaryBuffer})
  });
  let statusCode = 200;
  const responseHeaders = new Headers();
  let responseBody = null;
  let endCallback = null;
  const res = {
    setHeader(name, value) {
      responseHeaders.set(name, String(value));
    },
    writeHead(status, hdrs = {}) {
      statusCode = status;
      for (const [k, v] of Object.entries(hdrs)) {
        if (v !== undefined) responseHeaders.set(k, String(v));
      }
    },
    end(body, cb) {
      if (typeof body === "function") {
        endCallback = body;
      } else {
        if (body !== undefined) {
          responseBody = Buffer.isBuffer(body) ? new Uint8Array(body) : body;
        }
        if (typeof cb === "function") endCallback = cb;
      }
    }
  };
  try {
    await handler(req, res);
  } finally {
    if (isLayoutPlan) req.destroy();
  }
  if (endCallback) {
    try { await endCallback(); } catch { /* Ignore post-response callback errors */ }
  }
  return new Response(statusCode === 204 || request.method === "HEAD" ? null : responseBody, {
    status: statusCode,
    headers: responseHeaders
  });
}

export function createPaymentHttpServer(options) {
  const handler = createRequestHandler(options);
  return createServer((req, res) => {
    const controller = new AbortController();
    req.signal = controller.signal;
    res.once("close", () => controller.abort());
    void handler(req, res);
  });
}
