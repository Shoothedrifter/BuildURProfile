import { withConfirmedResume } from "../../../../packages/contracts/src/resume-draft.ts";
import {attachOriginalResume} from '../../../../packages/storage/src/generation/public-resume.mjs';
import { activeResumeProject } from "../../../../packages/storage/src/project-matching.mjs";
import { createResumeMediaStore } from '../../../../packages/storage/src/generation/resume-media.mjs';
import { randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { transaction } from "./database.mjs";
import { fenToYuan } from "./config.mjs";
import { assertDeliverableConfig, ServiceError, cleanConfig } from "../../../../packages/contracts/src/validation.mjs";
export { ServiceError, cleanConfig } from "../../../../packages/contracts/src/validation.mjs";

const DOWNLOAD_TTL = 15 * 60 * 1000;
const PAID = new Set(["TRADE_SUCCESS", "TRADE_FINISHED"]);

function token() { return randomBytes(32).toString("base64url"); }
function notFound() { throw new ServiceError(404, "项目不存在或无权访问。"); }
async function requirePaid(db, projectId) {
  const entitlement = await db.prepare("SELECT status FROM entitlements WHERE project_id=?").get(projectId);
  if (entitlement?.status !== "ACTIVE") throw new ServiceError(402, "请先完成本项目的支付。");
}
async function ownedProject(db, sessionId, projectId, lock = false) {
  const project = await db.prepare(`SELECT * FROM projects WHERE id=? AND owner_session_id=? AND deleted_at IS NULL${lock ? " FOR UPDATE" : ""}`).get(projectId, sessionId);
  if (!project) notFound();
  return project;
}
async function editableResume(db, owner, resumeId, time, lock = false) {
  return (await db.prepare(`SELECT r.id FROM resumes r JOIN resume_files f ON f.id=r.file_id
    WHERE r.id=? AND r.owner_session_id=? AND f.owner_session_id=? AND r.status='SUCCEEDED' AND f.expires_at>?
    ${lock ? "FOR UPDATE OF r" : ""}`)
    .get(resumeId, owner, owner, time))?.id;
}
async function publicProject(project, db, time) {
  const entitlement = await db.prepare("SELECT status FROM entitlements WHERE project_id=?").get(project.id);
  const pending = await db.prepare("SELECT amount_fen FROM orders WHERE project_id=? AND status='PENDING'").get(project.id);
  const resumeId = project.resume_id && await editableResume(db, project.owner_session_id, project.resume_id, time);
  return { id: project.id, config: JSON.parse(project.config_json), revision: project.revision,
    ...(resumeId ? { resumeId } : {}),
    paid: entitlement?.status === "ACTIVE", pendingAction: project.pending_action,
    pendingAmountFen: pending?.amount_fen ?? null };
}
export function createPaymentService(db, { gateway, paymentConfig, configurationError = null, now = () => Date.now(),
  resumeQueue = null, readResumeSource = null, readHeroPhotoAsset = null, readPixelAvatarAsset = null }) {
  const media=createResumeMediaStore({db,now});
  // 从本人已完成的原创 v10 / v11 资产读取字节，供保存与导出内嵌。
  async function embedPixelAvatar(sessionId, config, assetId) {
    if (assetId == null) return config;
    const unavailable = () => new ServiceError(400, "个人像素头像不可用或已过期，请重新生成后保存或导出。");
    if (config.templateId !== "pixel-world-v1" || !readPixelAvatarAsset ||
        typeof assetId !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(assetId)) throw unavailable();
    const asset = await db.prepare(`SELECT a.id FROM avatar_assets a JOIN generations g ON g.output_asset_id=a.id
      WHERE a.id=? AND a.owner_session_id=? AND g.owner_session_id=? AND a.kind='hero' AND a.expires_at>?
      AND g.status='SUCCEEDED' AND g.style_id='pixel-halfbody-v1' AND g.workflow_version IN ('python-agent-v10','python-agent-v11')`)
      .get(assetId, sessionId, sessionId, now());
    if (!asset) throw unavailable();
    let image;
    try { image = await readPixelAvatarAsset(sessionId, assetId); }
    catch (error) { if (error instanceof ServiceError && error.status === 404) throw unavailable(); throw error; }
    if (!["image/png", "image/webp"].includes(image.mime)) throw unavailable();
    return { ...config, heroArtwork: { assetUrl: `data:${image.mime};base64,${image.bytes.toString("base64")}`,
      styleId: "pixel-halfbody-v1", alt: "个人像素头像" } };
  }
  async function projectPixelAvatar(sessionId, config, assetId, existingConfig) {
    if (assetId !== undefined) {
      if (assetId === null) throw new ServiceError(400, "个人像素头像标识无效。");
      return { config: await embedPixelAvatar(sessionId, config, assetId), trusted: true };
    }
    const artwork = config?.heroArtwork;
    const pixel = artwork && (config.templateId === "pixel-world-v1" || artwork.styleId === "pixel-halfbody-v1");
    // Only an exact copy of the server-saved portrait can be retained without
    // a live asset. This allows later edits after the temporary asset expires.
    const trusted = Boolean(pixel && existingConfig?.templateId === "pixel-world-v1" &&
      isDeepStrictEqual(artwork, existingConfig.heroArtwork));
    return { config, trusted };
  }
  // 保存时把暖调马卡龙的直出照片从会话内预览 URL 内嵌为 data URL（服务端权威，镜像 heroArtwork 的内嵌约束）。
  async function embedHeroPhoto(sessionId, config) {
    if (!config?.heroPhoto) return config;
    const source = typeof config.heroPhoto.assetUrl === "string" ? config.heroPhoto.assetUrl : "";
    const match = /^\/api\/portraits\/([A-Za-z0-9-]+)$/.exec(source);
    if (!match) return config; // 已是 data URL 等形态，交给 cleanConfig 校验
    if (!readHeroPhotoAsset) throw new ServiceError(400, "个人照片暂不可用，请重新上传后再保存。");
    // 保存链路里资产过期/不存在（读取器的 404）转为可操作的 400 文案；其余错误原样抛出。
    const asset = await readHeroPhotoAsset(sessionId, match[1]).catch((error) => {
      if (error instanceof ServiceError && error.status === 404) {
        throw new ServiceError(400, "个人照片已过期，请移除后重新上传。");
      }
      throw error;
    });
    const alt = typeof config.heroPhoto.alt === "string" && config.heroPhoto.alt.trim()
      ? config.heroPhoto.alt.trim() : `${config.content?.profile?.name ?? ""}的个人照片`;
    return { ...config, heroPhoto: { assetUrl: `data:${asset.mime};base64,${asset.bytes.toString("base64")}`, alt } };
  }
  async function markDeliveryFailure(projectId, kind) {
    if (kind === "share") await requirePaid(db, projectId);
    await db.prepare(`INSERT INTO deliveries(project_id,kind,status,error) VALUES(?,?,'FAILED','DELIVERY_FAILED')
      ON CONFLICT(project_id,kind) DO UPDATE SET
        status=CASE WHEN deliveries.status='DELIVERED' THEN 'DELIVERED' ELSE 'FAILED' END,
        error=CASE WHEN deliveries.status='DELIVERED' THEN NULL ELSE 'DELIVERY_FAILED' END`)
      .run(projectId, kind);
  }
  async function deliveryProject(sessionId,projectId,lock=false){
    const project=await ownedProject(db,sessionId,projectId,lock);
    const original=JSON.parse(project.config_json);
    const config=await attachOriginalResume({db,owner:sessionId,resumeId:project.resume_id,config:original,readResumeSource,now});
    if(config!==original){
      await db.prepare('UPDATE projects SET config_json=?,revision=revision+1 WHERE id=? AND config_json=?').run(JSON.stringify(config),projectId,project.config_json);
      return ownedProject(db,sessionId,projectId,lock);
    }
    return project;
  }
  async function getProject(sessionId, projectId) { return await publicProject(await deliveryProject(sessionId, projectId), db, now()); }
  async function createProject(sessionId, config, resumeId, { pixelAvatarAssetId } = {}) {
    return await transaction(db,async ()=>{
    const portrait = await projectPixelAvatar(sessionId, config, pixelAvatarAssetId);
    const id = randomUUID(), time = now(), json = cleanConfig(await attachOriginalResume({db,owner:sessionId,resumeId,config:await embedHeroPhoto(sessionId, portrait.config),readResumeSource,now}), {pixelAvatarDelivery:portrait.trusted});
    if (resumeId !== undefined && (typeof resumeId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(resumeId))) {
      throw new ServiceError(400, "简历标识无效。");
    }
    if (resumeId !== undefined) {
      if (!await editableResume(db, sessionId, resumeId, time, true)) {
        throw new ServiceError(404, "简历不存在或已过期。");
      }
      const existing = await activeResumeProject(db, sessionId, resumeId);
      if (existing) {
        const { heroArtwork, heroPhoto, ...base } = JSON.parse(json);
        const { heroArtwork: previousArtwork, heroPhoto: previousPhoto, ...savedBase } = JSON.parse(existing.config_json);
        if (!isDeepStrictEqual(base, savedBase) ||
            (heroArtwork && previousArtwork && !isDeepStrictEqual(heroArtwork, previousArtwork)) ||
            (heroPhoto && previousPhoto && !isDeepStrictEqual(heroPhoto, previousPhoto))) {
          throw new ServiceError(409, "这份简历已有作品，请打开当前项目后继续编辑。");
        }
        // Compatibility for an older preview saving its first embedded portrait.
        if ((heroArtwork && !previousArtwork) || (heroPhoto && !previousPhoto)) {
          const withPortrait = { ...savedBase, ...(heroArtwork || previousArtwork ? { heroArtwork: heroArtwork ?? previousArtwork } : {}),
            ...(heroPhoto || previousPhoto ? { heroPhoto: heroPhoto ?? previousPhoto } : {}) };
          await db.prepare("UPDATE projects SET config_json=?,revision=revision+1,updated_at=? WHERE id=?")
            .run(cleanConfig(withPortrait, {pixelAvatarDelivery:portrait.trusted}), time, existing.id);
        }
        return getProject(sessionId, existing.id);
      }
    }
    await db.prepare("INSERT INTO projects(id,owner_session_id,config_json,created_at,updated_at,resume_id) VALUES(?,?,?,?,?,?)")
      .run(id, sessionId, json, time, time, resumeId ?? null);
    await media.attachProject(sessionId,id,JSON.parse(json));
    return await getProject(sessionId, id);
    });
  }
  async function updateProject(sessionId, projectId, config, expectedRevision, resumeEdit, { pixelAvatarAssetId } = {}) {
    const save = async (draft) => {
      const existing = await ownedProject(db, sessionId, projectId, true);
      if (expectedRevision !== undefined && expectedRevision !== existing.revision)
        throw new ServiceError(409, "作品已在别处更新，请重新打开项目后再编辑。");
      if (draft && existing.resume_id !== draft.resumeId) notFound();
      if (!draft && resumeQueue && existing.resume_id && await editableResume(db, sessionId, existing.resume_id, now()))
        throw new ServiceError(409, "请重新打开项目，从最新的简历草稿继续编辑。");
      let updated = config;
      if (draft) {
        try { updated = withConfirmedResume(config, draft); }
        catch (error) {
          const message = error.message;
          throw new ServiceError(400, message === "Name and email or phone required"
            ? "请填写姓名，以及邮箱或电话。" : message);
        }
      }
      const portrait = await projectPixelAvatar(sessionId, updated, pixelAvatarAssetId, JSON.parse(existing.config_json));
      const json = cleanConfig(await embedHeroPhoto(sessionId, portrait.config), {pixelAvatarDelivery:portrait.trusted});
      if (existing.config_json !== json) {
        await db.prepare("UPDATE projects SET config_json=?,revision=revision+1,updated_at=? WHERE id=?")
          .run(json, now(), projectId);
        if (draft) await media.copyToProject(sessionId, draft.resumeId, projectId, JSON.parse(json));
        else await media.attachProject(sessionId, projectId, JSON.parse(json));
        await media.pruneProject(projectId);
      }
      const project = await getProject(sessionId, projectId);
      return draft ? { ...project, draft } : project;
    };
    if (resumeEdit === undefined) return await transaction(db, () => save());
    if (!resumeQueue || !resumeEdit || !Number.isSafeInteger(resumeEdit.revision) || resumeEdit.revision < 1)
      throw new ServiceError(400, "简历草稿版本无效，请重新打开项目。");
    const project = await ownedProject(db, sessionId, projectId);
    if (!project.resume_id) throw new ServiceError(409, "此项目没有关联可编辑的简历。");
    // Generation already locks the resume before the project. Use that order here too.
    return await resumeQueue.patch(sessionId, project.resume_id, resumeEdit, save);
  }
  async function listProjects(sessionId) {
    const time = now();
    const projects = await db.prepare(`SELECT * FROM projects WHERE owner_session_id=? AND deleted_at IS NULL
      ORDER BY updated_at DESC, id`).all(sessionId);
    return Promise.all(projects.map(project => publicProject(project, db, time)));
  }
  async function deleteProject(sessionId, projectId) {
    return await transaction(db, async () => {
      await ownedProject(db, sessionId, projectId, true);
      const unsettled = await db.prepare("SELECT 1 FROM orders WHERE project_id=? AND status IN ('PENDING','CLOSED') LIMIT 1").get(projectId);
      if (unsettled) throw new ServiceError(409, "项目仍有待核实的支付订单，请完成订单核实后再删除。");
      const time = now();
      await db.prepare("UPDATE shares SET revoked_at=COALESCE(revoked_at,?),config_json='{}' WHERE project_id=?")
        .run(time, projectId);
      await db.prepare("UPDATE downloads SET expires_at=LEAST(expires_at,?) WHERE project_id=?")
        .run(time, projectId);
      await db.prepare("UPDATE projects SET deleted_at=?,config_json='{}',pending_action=NULL,updated_at=? WHERE id=?")
        .run(time, time, projectId);
      await media.pruneProject(projectId);
      return { ok: true };
    });
  }
  async function checkout(sessionId, projectId, action) {
    if (action !== "share" && action !== "github-pages") throw new ServiceError(400, "仅发布需要结账，导出免费。");
    const order = await transaction(db, async () => {
      const project = await deliveryProject(sessionId, projectId, true);
      assertDeliverableConfig(JSON.parse(project.config_json), {pixelAvatarDelivery:true});
      if (await db.prepare("SELECT 1 FROM entitlements WHERE project_id=? AND status='ACTIVE'").get(projectId)) {
        await db.prepare("UPDATE projects SET pending_action=? WHERE id=?").run(action, projectId);
        return null;
      }
      if (!paymentConfig || !gateway) throw new ServiceError(503, configurationError ?? "支付配置不完整，请配置沙箱商户参数与价格。");
      await db.prepare("UPDATE projects SET pending_action=? WHERE id=?").run(action, projectId);
      const pending = await db.prepare("SELECT * FROM orders WHERE project_id=? AND status='PENDING'").get(projectId);
      if (pending) {
        if ((pending.payment_env && pending.payment_env !== paymentConfig.mode) ||
          (pending.app_id && pending.app_id !== paymentConfig.appId)) {
          throw new ServiceError(409, "待支付订单属于另一支付环境，请联系支持人员核对。");
        }
        return pending;
      }
      const outTradeNo = `BURP${randomBytes(14).toString("hex").toUpperCase()}`;
      await db.prepare("INSERT INTO orders(out_trade_no,project_id,amount_fen,status,payment_env,app_id,seller_id,seller_email,created_at,updated_at) VALUES(?,?,?,'PENDING',?,?,?,?,?,?)")
        .run(outTradeNo, projectId, paymentConfig.priceFen, paymentConfig.mode ?? "sandbox", paymentConfig.appId,
          paymentConfig.sellerId, paymentConfig.sellerEmail, now(), now());
      return await db.prepare("SELECT * FROM orders WHERE out_trade_no=?").get(outTradeNo);
    });
    if (!order) return { alreadyPaid: true, project: await getProject(sessionId, projectId) };
    try {
      const paymentHtml = await gateway.pagePay(order);
      return { alreadyPaid: false, outTradeNo: order.out_trade_no, paymentHtml,
        amountFen: order.amount_fen, amountYuan: fenToYuan(order.amount_fen) };
    } catch {
      // A form-generation error is not proof of payment; allow a fresh attempt.
      await db.prepare("UPDATE orders SET status='ERROR',updated_at=? WHERE out_trade_no=? AND status='PENDING'")
        .run(now(), order.out_trade_no);
      throw new ServiceError(502, "支付宝收银台暂不可用，请稍后重试。");
    }
  }
  async function grantOrder(order, tradeNo, tradeStatus) {
    return await transaction(db, async () => {
      await db.prepare("SELECT id FROM projects WHERE id=? FOR UPDATE").get(order.project_id);
      const current = await db.prepare("SELECT * FROM orders WHERE out_trade_no=? FOR UPDATE").get(order.out_trade_no);
      if (!current) throw new ServiceError(404, "订单不存在。");
      if (current.alipay_trade_no && tradeNo && current.alipay_trade_no !== tradeNo) {
        throw new ServiceError(400, "支付宝交易号不一致。");
      }
      await db.prepare("UPDATE orders SET status='PAID',alipay_trade_no=COALESCE(alipay_trade_no,?),updated_at=? WHERE out_trade_no=?")
        .run(tradeNo || null, now(), order.out_trade_no);
      await db.prepare("INSERT INTO entitlements(project_id,status,granted_by_order,granted_at) VALUES(?,'ACTIVE',?,?) ON CONFLICT(project_id) DO NOTHING")
        .run(order.project_id, order.out_trade_no, now());
      await db.prepare("INSERT INTO payment_events(out_trade_no,alipay_trade_no,trade_status,accepted_at) VALUES(?,?,?,?)")
        .run(order.out_trade_no, tradeNo || null, tradeStatus, now());
      return { paid: true, projectId: order.project_id };
    });
  }
  function validatePaymentIdentity(order, payment, { notify = false } = {}) {
    if ((order.payment_env && order.payment_env !== paymentConfig.mode) ||
      (order.app_id && order.app_id !== paymentConfig.appId)) {
      throw new ServiceError(400, "订单与当前支付环境不一致。");
    }
    if (payment.out_trade_no !== order.out_trade_no || payment.total_amount !== fenToYuan(order.amount_fen)) {
      throw new ServiceError(400, "订单号或金额不一致。");
    }
    const sellerId = order.seller_id ?? paymentConfig.sellerId;
    const sellerEmail = order.seller_email ?? paymentConfig.sellerEmail;
    const sellerMatches = (sellerId && payment.seller_id === sellerId) ||
      (sellerEmail && payment.seller_email === sellerEmail);
    if (notify && (payment.app_id !== (order.app_id ?? paymentConfig.appId) || !sellerMatches)) {
      throw new ServiceError(400, "商户身份不一致。");
    }
    if (!notify && ((payment.app_id && payment.app_id !== (order.app_id ?? paymentConfig.appId)) ||
      ((payment.seller_id || payment.seller_email) && !sellerMatches))) {
      throw new ServiceError(400, "查单商户身份不一致。");
    }
  }
  async function notify(params) {
    if (!gateway || !paymentConfig || !gateway.verifyNotify(params)) throw new ServiceError(400, "支付宝通知验签失败。");
    const order = await db.prepare("SELECT * FROM orders WHERE out_trade_no=?").get(params.out_trade_no);
    if (!order) throw new ServiceError(404, "订单不存在。");
    validatePaymentIdentity(order, params, { notify: true });
    // Refund and settlement events may carry a paid trade status; they never grant a fresh entitlement.
    if (PAID.has(params.trade_status) && !params.out_biz_no && !params.gmt_refund && !params.refund_fee) {
      return await grantOrder(order, params.trade_no, params.trade_status);
    }
    // TRADE_CLOSED can mean timeout or full refund. Preserve an existing paid entitlement for review.
    await transaction(db, async () => {
      if (params.trade_status === "TRADE_CLOSED" && order.status !== "PAID") {
        await db.prepare("UPDATE orders SET status='CLOSED',updated_at=? WHERE out_trade_no=? AND status='PENDING'")
          .run(now(), order.out_trade_no);
      }
      await db.prepare("INSERT INTO payment_events(out_trade_no,alipay_trade_no,trade_status,accepted_at) VALUES(?,?,?,?)")
        .run(order.out_trade_no, params.trade_no || null, params.trade_status || "UNKNOWN", now());
    });
    return { paid: order.status === "PAID", projectId: order.project_id };
  }
  async function reconcile(sessionId, projectId) {
    await ownedProject(db, sessionId, projectId);
    if (await db.prepare("SELECT 1 FROM entitlements WHERE project_id=? AND status='ACTIVE'").get(projectId)) return await getProject(sessionId, projectId);
    if (!gateway) return await getProject(sessionId, projectId);
    // A newer unpaid checkout must not hide a late payment on an older closed order.
    const orders = await db.prepare("SELECT * FROM orders WHERE project_id=? AND status IN ('PENDING','CLOSED') ORDER BY created_at DESC, insertion_order DESC")
      .all(projectId);
    for (const order of orders) {
      let result;
      try { result = await gateway.query(order.out_trade_no); }
      catch { continue; }
      const payment = result?.alipayTradeQueryResponse ?? result;
      if (!payment || payment.code !== "10000") continue;
      validatePaymentIdentity(order, payment);
      if (PAID.has(payment.trade_status)) {
        await grantOrder(order, payment.trade_no, payment.trade_status);
        break;
      }
      if (payment.trade_status === "TRADE_CLOSED") {
        await db.prepare("UPDATE orders SET status='CLOSED',updated_at=? WHERE out_trade_no=? AND status='PENDING'")
          .run(now(), order.out_trade_no);
      }
    }
    return await getProject(sessionId, projectId);
  }
  async function publish(sessionId, projectId, { afterPayment = false } = {}) {
    try { return await transaction(db, async () => {
      const project = await deliveryProject(sessionId, projectId, true);
      assertDeliverableConfig(JSON.parse(project.config_json), {pixelAvatarDelivery:true});
      await requirePaid(db, projectId);
      // The project row is locked across publish, revoke and delete. Draft saves never touch this snapshot.
      const time = now();
      const existing = await db.prepare(`SELECT token,revision,expires_at FROM shares
        WHERE project_id=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)
        ORDER BY created_at DESC LIMIT 1`).get(projectId, time);
      // A return URL can be opened again after publication, draft edits or revocation.
      if (afterPayment && (project.pending_action !== "share" || existing ||
        await db.prepare("SELECT 1 FROM deliveries WHERE project_id=? AND kind='share' AND status='DELIVERED'").get(projectId))) {
        return existing ? { token: existing.token, expiresAt: existing.expires_at, revision: existing.revision } : null;
      }
      if (existing?.revision === project.revision && existing.expires_at === null) {
        return { token: existing.token, expiresAt: null };
      }
      const value = existing?.token ?? token();
      if (existing) {
        await db.prepare("UPDATE shares SET revision=?,config_json=?,expires_at=NULL WHERE token=?")
          .run(project.revision, project.config_json, value);
      } else {
        await db.prepare("INSERT INTO shares(token,project_id,revision,config_json,created_at,expires_at) VALUES(?,?,?,?,?,NULL)")
          .run(value, projectId, project.revision, project.config_json, time);
      }
      await db.prepare("INSERT INTO deliveries(project_id,kind,status,completed_at) VALUES(?,'share','DELIVERED',?) ON CONFLICT(project_id,kind) DO UPDATE SET status='DELIVERED',completed_at=excluded.completed_at,error=NULL")
        .run(projectId, now());
      await media.pruneProject(projectId);
      return { token: value, expiresAt: null, updated: Boolean(existing), ...(afterPayment && { revision: project.revision }) };
    }); }
    catch (error) {
      // Record a failed delivery after the publication transaction has rolled back.
      try { await markDeliveryFailure(projectId, "share"); } catch { /* Keep the original failure. */ }
      throw error;
    }
  }
  async function readShare(value) {
    const record = await db.prepare("SELECT shares.*,entitlements.status AS entitlement_status,projects.deleted_at FROM shares JOIN entitlements ON entitlements.project_id=shares.project_id JOIN projects ON projects.id=shares.project_id WHERE token=?").get(value);
    if (!record || record.deleted_at != null || record.revoked_at != null || (record.expires_at != null && record.expires_at <= now()) || record.entitlement_status !== "ACTIVE") {
      throw new ServiceError(404, "分享链接已失效。");
    }
    const config = JSON.parse(record.config_json);
    assertDeliverableConfig(config, {pixelAvatarDelivery:true});
    return { config, expiresAt: record.expires_at };
  }
  async function listShares(sessionId, projectId) {
    await ownedProject(db, sessionId, projectId);
    return await db.prepare("SELECT token,expires_at,revision FROM shares WHERE project_id=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC")
      .all(projectId, now());
  }
  async function revokeShare(sessionId, projectId, value) {
    return transaction(db, async () => {
      await ownedProject(db, sessionId, projectId, true);
      await db.prepare("UPDATE shares SET revoked_at=? WHERE token=? AND project_id=? AND revoked_at IS NULL").run(now(), value, projectId);
      await media.pruneProject(projectId);
    });
  }
  async function issueDownload(sessionId, projectId, { pixelAvatarAssetId } = {}) {
    const project = await deliveryProject(sessionId, projectId);
    const config = JSON.parse(project.config_json);
    assertDeliverableConfig(config, {pixelAvatarDelivery:true});
    await embedPixelAvatar(sessionId, config, pixelAvatarAssetId);
    const value = token(), expiry = now() + DOWNLOAD_TTL;
    await db.prepare("INSERT INTO downloads(token,project_id,revision,expires_at) VALUES(?,?,?,?)")
      .run(value, projectId, project.revision, expiry);
    await db.prepare(`INSERT INTO deliveries(project_id,kind,status) VALUES(?,'export','PENDING')
      ON CONFLICT(project_id,kind) DO UPDATE SET
        status=CASE WHEN deliveries.status='DELIVERED' THEN 'DELIVERED' ELSE 'PENDING' END,
        error=NULL`)
      .run(projectId);
    return { token: value, expiresAt: expiry, ...(pixelAvatarAssetId != null ? { pixelAvatarAssetId } : {}) };
  }
  async function getDownload(sessionId, value, { pixelAvatarAssetId } = {}) {
    const record = await db.prepare("SELECT downloads.*,projects.config_json,projects.owner_session_id,projects.deleted_at FROM downloads JOIN projects ON projects.id=downloads.project_id WHERE downloads.token=?").get(value);
    if (!record || record.owner_session_id !== sessionId || record.deleted_at != null || record.expires_at <= now()) notFound();
    let config = JSON.parse(record.config_json);
    assertDeliverableConfig(config, {pixelAvatarDelivery:true});
    config = await embedPixelAvatar(sessionId, config, pixelAvatarAssetId);
    assertDeliverableConfig(config, { pixelAvatarExport: true });
    return { projectId: record.project_id, config };
  }
  async function markDownload(projectId, value) {
    await db.prepare("UPDATE downloads SET used_at=? WHERE token=?").run(now(), value);
    await db.prepare("INSERT INTO deliveries(project_id,kind,status,completed_at) VALUES(?,'export','DELIVERED',?) ON CONFLICT(project_id,kind) DO UPDATE SET status='DELIVERED',completed_at=excluded.completed_at,error=NULL")
      .run(projectId, now());
  }
  async function orderHistory(sessionId, projectId) {
    await ownedProject(db, sessionId, projectId);
    return await db.prepare("SELECT out_trade_no,amount_fen,status,payment_env,app_id,seller_id,seller_email,alipay_trade_no,created_at FROM orders WHERE project_id=? ORDER BY created_at DESC").all(projectId);
  }
  return { readShareMedia: media.readShare, readProjectMedia: media.read, createProject, updateProject, deleteProject, getProject, listProjects, checkout, notify, reconcile,
    publish, readShare, listShares, revokeShare, issueDownload, getDownload, markDownload,
    markDeliveryFailure, orderHistory };
}
