import {attachOriginalResume} from './public-resume.mjs';
import { activeResumeProject } from "../project-matching.mjs";
import { isDeepStrictEqual } from 'node:util';
import { createResumeMediaStore } from './resume-media.mjs';
import { randomUUID } from "node:crypto";
import { ServiceError, cleanConfig } from "../../../contracts/src/validation.mjs";
import { transaction } from "../database.mjs";
import { CYBER_AVATAR_STYLE_ID, PIXEL_AVATAR_STYLE_ID } from "../../../skills/src/avatar-catalog.ts";
import { cleanGenerationBrief } from "./brief.mjs";
import { validateImage } from "./assets.mjs";

export const WORKFLOW_VERSION = "python-agent-v2";
export const PIXEL_LAYER_WORKFLOW_VERSION = "python-agent-v8";
export const PIXEL_DETAILED_WORKFLOW_VERSION = "python-agent-v9";
export const PIXEL_LAYERED_HAIR_WORKFLOW_VERSION = "python-agent-v10";
export const PIXEL_CLOTHING_WORKFLOW_VERSION = "python-agent-v11";
export const PIXEL_CANDIDATE_EXPIRED_MESSAGE = "候选头像已过期，请重新选择照片。";

export function isPixelCandidateWorkflow(version) {
  return version === PIXEL_LAYER_WORKFLOW_VERSION || version === PIXEL_DETAILED_WORKFLOW_VERSION ||
    version === PIXEL_LAYERED_HAIR_WORKFLOW_VERSION || version === PIXEL_CLOTHING_WORKFLOW_VERSION;
}

function directPhotoAlt(config) {
  return `${(config.content?.profile?.name ?? "").trim() || "设计师"}的个人照片`;
}

export function createGenerationQueue({ db, assets, minPixels, now, leaseMs, maxAttempts, retryBaseMs,
  pixelAvatarEnabled, requireBrief, readResumeSource }) {
  const media=createResumeMediaStore({db,now});
  const ownsSource = `(g.resume_request_json IS NULL OR EXISTS (
    SELECT 1 FROM resumes r WHERE r.id=(g.resume_request_json::jsonb->>'resumeId')
      AND r.owner_session_id=g.owner_session_id
  ))`;
  const ownedTask = `SELECT g.* FROM generations g WHERE g.id=? AND g.owner_session_id=?
    AND (g.project_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id=g.project_id AND p.owner_session_id=g.owner_session_id
    ) OR g.project_id IS NULL AND ${ownsSource})`;
  async function publicTask(row) {
    const deleted = row.project_id && (await db.prepare("SELECT deleted_at FROM projects WHERE id=?").get(row.project_id))?.deleted_at != null;
    const expired = deleted || row.status === "SUCCEEDED" && row.output_asset_id && !await assets.outputExists(row.output_asset_id);
    const cancelling = row.status === "RUNNING" && row.cancel_requested_at != null;
    const expiredMessage = isPixelCandidateWorkflow(row.workflow_version) ? PIXEL_CANDIDATE_EXPIRED_MESSAGE : "成图已过期，请重新上传照片生成。";
    const request = row.resume_request_json ? JSON.parse(row.resume_request_json) : null;
    const resumeId = request?.resumeId;
    // 任务侧的临时预览链接按照片资产期限失效，作品项目使用内嵌照片。
    const config = row.status === "SUCCEEDED" && !expired && row.config_json ? JSON.parse(row.config_json) : null;
    const heroPhoto = request?.photoAssetId && config && !config.heroPhoto
      && await db.prepare("SELECT 1 FROM avatar_assets WHERE id=? AND owner_session_id=? AND kind='portrait' AND expires_at>?")
        .get(request.photoAssetId, row.owner_session_id, now())
      ? { assetUrl: `/api/portraits/${request.photoAssetId}`,
        alt: directPhotoAlt(config) }
      : null;
    return { id: row.id, ...(row.project_id ? {projectId:row.project_id} : {}), ...(resumeId ? {resumeId} : {}), status: expired ? "EXPIRED" : cancelling ? "CANCELLING" : row.status, styleId: row.style_id,
      error: deleted ? "作品已删除，请重新生成。" : expired ? expiredMessage : row.error,
      ...(config ? { config: heroPhoto ? { ...config, heroPhoto } : config } : {}),
      ...(row.status === "SUCCEEDED" && row.output_asset_id && !expired ? { heroArtwork: { assetUrl: `/api/hero-assets/${row.output_asset_id}`, styleId: row.style_id,
        alt: row.style_id === PIXEL_AVATAR_STYLE_ID ? "个人像素头像" : "根据本人肖像生成的动画风格虚拟形象",
        ...(row.cutout_asset_id && await assets.cutoutExists(row.cutout_asset_id) ? { cutoutAssetUrl: `/api/hero-assets/${row.cutout_asset_id}` } : {}) } } : {}) };
  }
  async function getTask(sessionId, id) {
    const row = await db.prepare(ownedTask).get(id, sessionId);
    if (!row) throw new ServiceError(404, "生成任务不存在或无权访问。");
    return await publicTask(row);
  }
  async function cancel(sessionId, id) {
    return await transaction(db, async () => {
      const row = await db.prepare(ownedTask + " FOR UPDATE OF g").get(id, sessionId);
      if (!row) throw new ServiceError(404, "生成任务不存在或无权访问。");
      const time = now();
      if (row.status === "QUEUED") {
        await db.prepare("UPDATE generations SET status='CANCELLED',cancel_requested_at=?,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND status='QUEUED'")
          .run(time, time, id);
      } else if (row.status === "RUNNING" && row.cancel_requested_at == null) {
        await db.prepare("UPDATE generations SET cancel_requested_at=?,updated_at=? WHERE id=? AND status='RUNNING'")
          .run(time, time, id);
      }
      return await publicTask(await db.prepare("SELECT * FROM generations WHERE id=?").get(id));
    });
  }
  async function enqueue(sessionId, { portraitAssetId = null, styleId = null, idempotencyKey, config = null, brief = null }) {
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(idempotencyKey)) throw new ServiceError(400, "生成请求标识无效。");
    if (portraitAssetId && config?.templateId === "pixel-world-v1" && !pixelAvatarEnabled) {
      throw new ServiceError(403, "当前部署未启用像素头像生成。");
    }
    const cyberPortrait = portraitAssetId && config?.templateId === "cyber-creator-v1";
    if (requireBrief && !brief && !cyberPortrait) throw new ServiceError(400, "请先确认简历内容并完成测评。");
    if (brief && config) throw new ServiceError(400, "生成请求不能同时包含已生成配置和确认内容。");
    // Web-only download attachments must never enter checkpoints or Agent input.
    const safeConfig = config ? cleanConfig({ ...config, publicResume: undefined }) : null;
    const safeBrief = brief ? JSON.stringify(cleanGenerationBrief(brief)) : null;
    const templateId = brief?.templateId ?? config?.templateId;
    if (portraitAssetId) {
      if (brief?.templateId === "pixel-world-v1") throw new ServiceError(400, "请先生成基础作品，再添加个人像素头像。");
      const expectedStyle = cyberPortrait ? CYBER_AVATAR_STYLE_ID
        : config?.templateId === "pixel-world-v1" ? PIXEL_AVATAR_STYLE_ID : null;
      if (!expectedStyle) throw new ServiceError(400, "当前模板暂不支持照片生成。");
      if (styleId && styleId !== expectedStyle) throw new ServiceError(400, "头像风格与网站模板不匹配。");
      styleId = expectedStyle;
    } else if (styleId) throw new ServiceError(400, "未上传照片时不能选择生图风格。");
    const existing = await db.prepare("SELECT * FROM generations WHERE owner_session_id=? AND idempotency_key=?").get(sessionId, idempotencyKey);
    const reuse = existing => {
      if (existing.portrait_asset_id !== portraitAssetId || existing.style_id !== styleId ||
        (!safeBrief && existing.config_json !== safeConfig) || existing.brief_json !== safeBrief) throw new ServiceError(409, "生成请求标识已用于其他内容。");
      return publicTask(existing);
    };
    if (existing) return reuse(existing);
    if (portraitAssetId) {
      const asset = await db.prepare("SELECT id FROM avatar_assets WHERE id=? AND owner_session_id=? AND kind='portrait' AND expires_at>?")
        .get(portraitAssetId, sessionId, now());
      if (!asset) throw new ServiceError(404, "照片不存在或无权访问。");
    }
    const id = randomUUID(), time = now();
    const resumeVersion = (brief ?? config)?.content?.resume?.version;
    const workflowVersion = templateId === "pixel-world-v1" && portraitAssetId ? PIXEL_CLOTHING_WORKFLOW_VERSION
      : templateId === "pixel-world-v1" ? "python-agent-v7"
      : templateId ? "python-agent-v6"
      : resumeVersion === "resume-v3" ? "python-agent-v4"
      : resumeVersion === "resume-v2" ? "python-agent-v3"
      : WORKFLOW_VERSION;
    const inserted = await db.prepare("INSERT INTO generations(id,owner_session_id,portrait_asset_id,style_id,config_json,brief_json,idempotency_key,workflow_version,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'QUEUED',?,?) ON CONFLICT(owner_session_id,idempotency_key) DO NOTHING")
      .run(id, sessionId, portraitAssetId, styleId, safeConfig, safeBrief, idempotencyKey, workflowVersion, time, time);
    if (!inserted.changes) return reuse(await db.prepare("SELECT * FROM generations WHERE owner_session_id=? AND idempotency_key=?").get(sessionId, idempotencyKey));
    return getTask(sessionId, id);
  }
  async function leaseNext({ supportsPresentationHighlights = true, supportsPixelWorld = false, supportsPixelLayerAvatar = false,
    supportsPixelDetailedAvatar = false, supportsPixelLayeredHairAvatar = false, supportsPixelClothingAvatar = false } = {}) {
    const canLeaseClothing = supportsPixelWorld === true && supportsPixelClothingAvatar === true;
    const canLeaseLayeredHair = supportsPixelWorld === true && supportsPixelLayeredHairAvatar === true;
    return transaction(db, async () => {
      await db.prepare(`UPDATE generations SET status='CANCELLED',lease_token=NULL,lease_until=NULL,updated_at=?
        WHERE id IN (SELECT g.id FROM generations g WHERE g.status IN ('QUEUED','RUNNING')
          AND NOT ${ownsSource} LIMIT 20 FOR UPDATE OF g SKIP LOCKED)`).run(now());
      for (let scanned = 0; scanned < 20; scanned++) {
        const time = now();
        await db.prepare("UPDATE generations SET status='CANCELLED',error=NULL,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id IN (SELECT id FROM generations WHERE status='RUNNING' AND cancel_requested_at IS NOT NULL AND lease_until<=? ORDER BY lease_until LIMIT 20 FOR UPDATE SKIP LOCKED)")
          .run(time, time);
        // Older Agents cannot decode even an explicit empty array. Leave those tasks queued for a capable worker.
        const row = await db.prepare(`SELECT g.* FROM generations g
          WHERE ((status='QUEUED' AND next_attempt_at<=?) OR (status='RUNNING' AND cancel_requested_at IS NULL AND lease_until<=?))
            AND ${ownsSource}
            AND (?::boolean OR workflow_version <> 'python-agent-v7')
            AND (?::boolean OR workflow_version <> '${PIXEL_LAYER_WORKFLOW_VERSION}')
            AND (?::boolean OR workflow_version <> '${PIXEL_DETAILED_WORKFLOW_VERSION}')
            AND (?::boolean OR workflow_version <> '${PIXEL_LAYERED_HAIR_WORKFLOW_VERSION}')
            AND (?::boolean OR workflow_version <> '${PIXEL_CLOTHING_WORKFLOW_VERSION}')
            AND (?::boolean OR NOT EXISTS (
              SELECT 1 WHERE jsonb_path_exists(COALESCE(brief_json, config_json, '{}')::jsonb, '$.content.resume.sections.**.presentationHighlights')
            ))
          ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`).get(time, time, supportsPixelWorld, supportsPixelLayerAvatar,
            supportsPixelDetailedAvatar, canLeaseLayeredHair, canLeaseClothing, supportsPresentationHighlights);
        if (!row) return null;
        // A task with a stored candidate can finalize once without classifying the photo again.
        const canFinalize = isPixelCandidateWorkflow(row.workflow_version) && row.output_asset_id && row.attempt_count === maxAttempts;
        if (row.attempt_count >= maxAttempts && !canFinalize) {
          await db.prepare("UPDATE generations SET status='FAILED',error=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND ((status='QUEUED' AND next_attempt_at<=?) OR (status='RUNNING' AND cancel_requested_at IS NULL AND lease_until<=?))")
            .run("生成任务重试次数已达上限。", time, row.id, time, time);
          continue;
        }
        const leaseToken = randomUUID();
        const result = await db.prepare("UPDATE generations SET status='RUNNING',lease_token=?,lease_until=?,attempt_count=attempt_count+1,error=NULL,updated_at=? WHERE id=? AND ((status='QUEUED' AND next_attempt_at<=?) OR (status='RUNNING' AND cancel_requested_at IS NULL AND lease_until<=?))")
          .run(leaseToken, time + leaseMs, time, row.id, time, time);
        if (result.changes) return { ...row, status: "RUNNING", lease_token: leaseToken, lease_until: time + leaseMs,
          attempt_count: row.attempt_count + 1 };
      }
      return null;
    });
  }
  async function heartbeat(id, leaseToken) {
    const time = now();
    return (await db.prepare(`UPDATE generations g SET lease_until=?,updated_at=?
      WHERE id=? AND status='RUNNING' AND lease_token=? AND lease_until>? AND ${ownsSource}`)
      .run(time + leaseMs, time, id, leaseToken, time)).changes === 1;
  }
  async function isCancelRequested(id, leaseToken) {
    const row = await db.prepare("SELECT status,lease_token,lease_until,cancel_requested_at FROM generations WHERE id=?").get(id);
    return !row || row.status !== "RUNNING" || row.lease_token !== leaseToken || row.lease_until <= now() ||
      row.cancel_requested_at != null;
  }
  async function getLeasedTask(id, leaseToken, lock = false) {
    if (!leaseToken) return null;
    return await db.prepare(`SELECT g.* FROM generations g WHERE id=? AND status='RUNNING' AND lease_token=?
      AND lease_until>? AND ${ownsSource}${lock ? " FOR UPDATE OF g" : ""}`)
      .get(id, leaseToken, now()) ?? null;
  }
  async function acknowledgeCancel(id, leaseToken) {
    return (await db.prepare("UPDATE generations SET status='CANCELLED',error=NULL,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND status='RUNNING' AND lease_token=? AND cancel_requested_at IS NOT NULL AND lease_until>?")
      .run(now(), id, leaseToken, now())).changes === 1;
  }
  async function storeOutput(id, image, leaseToken = null) {
    let created = null;
    try {
      return await transaction(db, async () => {
        const row = await db.prepare("SELECT * FROM generations WHERE id=? FOR UPDATE").get(id);
        if (!row) throw new Error("Generation missing");
        if (row.cancel_requested_at != null) throw new Error("Generation cancelled");
        if (row.output_asset_id) return row.output_asset_id;
        if (!row.portrait_asset_id) throw new Error("No portrait on generation");
        if (row.status === "RUNNING" && (!leaseToken || row.lease_token !== leaseToken || row.lease_until <= now())) {
          throw new Error("Generation lease is no longer active");
        }
        if (row.status !== "RUNNING" && row.status !== "QUEUED") throw new Error("Generation is no longer writable");
        const mime = validateImage(image.bytes, image.mime, minPixels);
        created = (await assets.store(row.owner_session_id, "hero", image.bytes, mime)).id;
        const result = await db.prepare("UPDATE generations SET output_asset_id=?,updated_at=? WHERE id=? AND output_asset_id IS NULL")
          .run(created, now(), id);
        if (!result.changes) throw new Error("Generation output was already stored");
        return created;
      });
    } catch (error) {
      if (created) assets.deleteFile(created);
      throw error;
    }
  }
  async function existingOutput(taskId) {
    return (await db.prepare("SELECT output_asset_id FROM generations WHERE id=?").get(taskId))?.output_asset_id ?? null;
  }
  async function storeCutout(id, image, leaseToken) {
    let created = null;
    try {
      return await transaction(db, async () => {
        const row = await getLeasedTask(id, leaseToken, true);
        if (!row || row.cancel_requested_at != null || !row.output_asset_id) throw new Error("Generation cutout lease is no longer active");
        if (row.cutout_asset_id) return row.cutout_asset_id;
        if (!["image/png", "image/webp"].includes(image.mime)) throw new ServiceError(415, "透明肖像格式无效。");
        const mime = validateImage(image.bytes, image.mime, minPixels);
        created = (await assets.store(row.owner_session_id, "hero_cutout", image.bytes, mime)).id;
        await db.prepare("UPDATE generations SET cutout_asset_id=?,updated_at=? WHERE id=? AND cutout_asset_id IS NULL")
          .run(created, now(), id);
        return created;
      });
    } catch (error) {
      if (created) assets.deleteFile(created);
      throw error;
    }
  }
  async function complete(id, { config = null, leaseToken = null } = {}) {
    return await transaction(db,async ()=>{
      const time=now(),row=await db.prepare('SELECT * FROM generations WHERE id=? FOR UPDATE').get(id);
      if(!row || row.cancel_requested_at!=null || (leaseToken ? row.status!=='RUNNING' || row.lease_token!==leaseToken || row.lease_until<=time : row.status!=='QUEUED')) return false;
      const safeConfig=config ? cleanConfig(config) : row.config_json;
      if (isPixelCandidateWorkflow(row.workflow_version)) {
        const queuedConfig = JSON.parse(row.config_json);
        if (!row.portrait_asset_id || row.brief_json || row.style_id !== PIXEL_AVATAR_STYLE_ID || queuedConfig?.templateId !== "pixel-world-v1"
          || !isDeepStrictEqual(JSON.parse(safeConfig), queuedConfig)) {
          throw new ServiceError(400, "头像生成结果与原作品配置不一致。");
        }
        if (!row.output_asset_id || !await assets.outputExists(row.output_asset_id)) return false;
      } else if(['python-agent-v3','python-agent-v4','python-agent-v5','python-agent-v6','python-agent-v7'].includes(row.workflow_version)){
        const confirmedBrief=JSON.parse(row.brief_json || row.config_json), published=JSON.parse(safeConfig || 'null');
        if(!published || !isDeepStrictEqual(published.content,confirmedBrief.content)
          || ['python-agent-v5','python-agent-v6','python-agent-v7'].includes(row.workflow_version) && published.templateId!==confirmedBrief.templateId)
          throw new ServiceError(400,'生成结果与确认内容不一致。');
        if (row.style_id === CYBER_AVATAR_STYLE_ID &&
            (!row.output_asset_id || !await assets.outputExists(row.output_asset_id))) return false;
      }
      const request = row.resume_request_json && JSON.parse(row.resume_request_json);
      let existing = null;
      if (request?.resumeId) {
        const resume = await db.prepare(`SELECT r.*,f.expires_at FROM resumes r JOIN resume_files f ON f.id=r.file_id
          WHERE r.id=? AND r.owner_session_id=? FOR UPDATE OF r`).get(request.resumeId, row.owner_session_id);
        existing = resume && await activeResumeProject(db, row.owner_session_id, resume.id);
        if (!resume || resume.expires_at <= time || resume.latest_generation_id !== id ||
            resume.revision !== request.revision || (existing?.id ?? null) !== row.base_project_id ||
            (existing?.revision ?? null) !== row.base_project_revision) {
          await db.prepare(`UPDATE generations SET status='FAILED',error=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=?`)
            .run("简历或作品已更新，请使用当前版本重新生成。", time, id);
          return true;
        }
      }
      let projectConfig = safeConfig;
      if (request?.photoAssetId) {
        let photo;
        try { photo = await assets.readAsset(row.owner_session_id, request.photoAssetId, "portrait"); }
        catch (error) {
          if (!(error instanceof ServiceError) || error.status !== 404) throw error;
          await db.prepare("UPDATE generations SET status='FAILED',error=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=?")
            .run("照片已过期，请重新上传后生成。",time,id);
          return true;
        }
        const base = JSON.parse(safeConfig);
        projectConfig = cleanConfig({ ...base, heroPhoto: {
          assetUrl: `data:${photo.mime};base64,${photo.bytes.toString("base64")}`, alt: directPhotoAlt(base)
        } });
      }
      if(request?.resumeId)projectConfig=JSON.stringify(await attachOriginalResume({db,owner:row.owner_session_id,
        resumeId:request.resumeId,config:JSON.parse(projectConfig),readResumeSource,now}));
      await db.prepare("UPDATE generations SET status='SUCCEEDED',config_json=?,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=?").run(safeConfig,time,id);
      if(['python-agent-v3','python-agent-v4','python-agent-v5','python-agent-v6','python-agent-v7'].includes(row.workflow_version) && !row.portrait_asset_id){
        const owner = row.owner_session_id;
        const projectId = existing ? existing.id : randomUUID();
        const config = JSON.parse(projectConfig);
        // Attach input media before linking the task to the project.
        if (!existing) {
          await db.prepare("INSERT INTO projects(id,owner_session_id,config_json,created_at,updated_at,resume_id) VALUES(?,?,?,?,?,?)")
            .run(projectId,owner,projectConfig,time,time,request?.resumeId ?? null);
          await media.attachProject(owner,projectId,config);
        } else {
          const previous = JSON.parse(existing.config_json);
          const { heroPhoto, heroArtwork, ...previousBase } = previous;
          if (!isDeepStrictEqual(previous, config) && (config.heroPhoto || !isDeepStrictEqual(previousBase, config))) {
            await db.prepare("UPDATE projects SET config_json=?,revision=revision+1,updated_at=? WHERE id=?")
              .run(projectConfig,time,projectId);
            await media.attachProject(owner,projectId,config);
            await media.pruneProject(projectId);
          }
        }
        await db.prepare('UPDATE generations SET project_id=? WHERE id=?').run(projectId,id);
      }
      return true;
    });
  }
  async function fail(id, message, { leaseToken = null, retryable = false } = {}) {
    return transaction(db, async () => {
      const time = now();
      const row = await db.prepare("SELECT attempt_count,cancel_requested_at FROM generations WHERE id=? FOR UPDATE").get(id);
      if (!row) return false;
      const shouldRetry = row.cancel_requested_at == null && retryable && row.attempt_count < maxAttempts;
      const status = row.cancel_requested_at != null ? "CANCELLED" : shouldRetry ? "QUEUED" : "FAILED";
      const next = shouldRetry ? time + Math.min(60_000, retryBaseMs * 2 ** Math.max(0, row.attempt_count - 1)) : 0;
      const condition = leaseToken ? "status='RUNNING' AND lease_token=? AND lease_until>?" : "status='QUEUED'";
      const params = leaseToken ? [leaseToken, time] : [];
      return (await db.prepare(`UPDATE generations SET status=?,error=?,next_attempt_at=?,lease_token=NULL,lease_until=NULL,updated_at=? WHERE id=? AND ${condition}`)
        .run(status, String(message).slice(0, 300), next, time, id, ...params)).changes === 1;
    });
  }
  function recoverRunning() {
    // Leases belong to workers, not processes. A new process must wait for expiry.
  }
  async function touchWorker(workerId) {
    if (typeof workerId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(workerId)) throw new Error("Invalid worker ID");
    await db.prepare("INSERT INTO worker_heartbeats(worker_id,touched_at) VALUES(?,?) ON CONFLICT(worker_id) DO UPDATE SET touched_at=excluded.touched_at")
      .run(workerId, now());
  }
  async function workerHealthy(maxAgeMs = 45_000) {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) throw new Error("Invalid worker heartbeat age");
    return Boolean(await db.prepare("SELECT 1 FROM worker_heartbeats WHERE touched_at>=? LIMIT 1").get(now() - maxAgeMs));
  }
  return { enqueue, getTask, cancel, leaseNext, heartbeat, isCancelRequested, getLeasedTask, acknowledgeCancel,
    storeOutput, storeCutout, existingOutput, complete, fail, recoverRunning,
    touchWorker, workerHealthy };
}
