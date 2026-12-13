import { validPublicResume } from './public-resume.mjs';
import { cleanResumeV2 } from './resume-v2.mjs';
import { cleanResumeV3 } from './resume-v3.mjs';
export class ServiceError extends Error {
  constructor(status, message) { super(message); this.name = "ServiceError"; this.status = status; }
}

export function assertDeliverableConfig(config, { pixelAvatarExport = false, pixelAvatarDelivery = false } = {}) {
  if (config?.heroArtwork != null &&
      (config.templateId === "pixel-world-v1" || config.heroArtwork.styleId === "pixel-halfbody-v1")) {
    if ((pixelAvatarExport || pixelAvatarDelivery) && config.templateId === "pixel-world-v1" &&
        config.heroArtwork.styleId === "pixel-halfbody-v1" && !config.heroArtwork.cutoutAssetUrl &&
        /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(config.heroArtwork.assetUrl ?? "")) return;
    throw new ServiceError(400, "个人像素头像需要通过有效的本人头像资产保存，请重新生成后重试。");
  }
}

const RESUME_MODULES = ["selfEvaluation", "education", "workExperience", "projects", "awards", "campusExperience", "skills", "other"];

/** A strict allowlist prevents PDF evidence from entering queued or published content. */
export function cleanStructuredResume(resume) {
  if (resume?.version === 'resume-v3') {
    try { return cleanResumeV3(resume); } catch (error) { throw new ServiceError(400, error.message); }
  }
  if (resume?.version === "resume-v2") {
    try { return cleanResumeV2(resume); } catch (error) { throw new ServiceError(400, error.message); }
  }
  const record = (value, keys) => {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) {
      throw new ServiceError(400, "简历模块字段无效或包含来源原文。");
    }
    return value;
  };
  const text = (value) => {
    if (typeof value !== "string" || value.length > 12000 || value.includes("\0")) throw new ServiceError(400, "简历模块文本无效。");
    return value;
  };
  const list = (value, map) => {
    if (!Array.isArray(value) || value.length > 100) throw new ServiceError(400, "简历模块条目无效或过多。");
    return value.map(map);
  };
  const fact = (input) => {
    const value = record(input, ["key", "label", "value"]);
    return { key: text(value.key), label: text(value.label), value: text(value.value) };
  };
  const entry = (input) => {
    const value = record(input, ["title", "details", "facts"]);
    return { title: text(value.title), details: text(value.details), facts: list(value.facts, fact) };
  };
  const value = record(resume, ["version", "basicInfo", "jobIntent", ...RESUME_MODULES]);
  if (value.version !== "resume-v1") throw new ServiceError(400, "简历模块版本无效。");
  return {
    version: "resume-v1",
    basicInfo: list(value.basicInfo, fact), jobIntent: list(value.jobIntent, fact),
    ...Object.fromEntries(RESUME_MODULES.map((key) => [key, list(value[key], entry)]))
  };
}

export function cleanConfig(config, { pixelAvatarDelivery = false } = {}) {
  if (!config || typeof config !== "object" || Array.isArray(config) ||
    !config.styleVector || !config.skin || !config.marquee || !config.stackedCards ||
    !config.content?.profile || !config.content?.expertise || !Array.isArray(config.content?.projects)) {
    throw new ServiceError(400, "Design Config 数据无效。");
  }
  assertDeliverableConfig(config, { pixelAvatarDelivery });
  if (config.publicResume !== undefined && (!["pixel-world-v1", "cyber-creator-v1", "warm-macaron-v1"].includes(config.templateId) || !validPublicResume(config.publicResume))) throw new ServiceError(400, "公开简历必须是 10 MB 以内的 PDF 文件。");
  const text = (value) => typeof value === "string" ? value : "";
  const imageText = (value) => typeof value === "string" ? value : "";
  const textList = (value) => {
    if (!Array.isArray(value)) return [];
    if (value.length > 100) throw new ServiceError(413, "项目字段数量超过限制，内容未被截断。");
    return value.map(text);
  };
  if (config.content.projects.length > 100 || (config.marquee.items?.length ?? 0) > 100) {
    throw new ServiceError(413, "项目条目数量超过限制，内容未被截断。");
  }
  const profile = config.content.profile, expertise = config.content.expertise;
  // Explicit allowlist: sourceRefs, PDF extraction data, and client-supplied ownership/payment flags are discarded.
  const clone = {
    ...(config.templateId === undefined ? {} : { templateId: text(config.templateId) }),
    ...(config.publicResume ? { publicResume: {filename: config.publicResume.filename, dataUrl: config.publicResume.dataUrl} } : {}),
    styleVector: { E: Number(config.styleVector.E), K: Number(config.styleVector.K),
      P: Number(config.styleVector.P), S: Number(config.styleVector.S), PChoice: text(config.styleVector.PChoice) },
    skin: text(config.skin),
    marquee: { direction: text(config.marquee.direction), speed: Number(config.marquee.speed),
      bindToScroll: Boolean(config.marquee.bindToScroll), rows: Number(config.marquee.rows),
      tileSize: Number(config.marquee.tileSize), pauseOnHover: Boolean(config.marquee.pauseOnHover),
      items: Array.isArray(config.marquee.items) ? config.marquee.items.map((item) =>
        typeof item === "string" ? text(item) : ({ label: text(item?.label), image: imageText(item?.image) })) : [] },
    stackedCards: { scaleStep: Number(config.stackedCards.scaleStep), offsetStep: Number(config.stackedCards.offsetStep),
      stickyTop: Number(config.stackedCards.stickyTop), layout: text(config.stackedCards.layout),
      cardRadius: Number(config.stackedCards.cardRadius), enableTilt: Boolean(config.stackedCards.enableTilt),
      autoPlay: Boolean(config.stackedCards.autoPlay) },
    ...(config.heroArtwork ? { heroArtwork: { assetUrl: imageText(config.heroArtwork.assetUrl),
      styleId: text(config.heroArtwork.styleId), alt: text(config.heroArtwork.alt),
      ...(config.heroArtwork.cutoutAssetUrl ? { cutoutAssetUrl: imageText(config.heroArtwork.cutoutAssetUrl) } : {}) } } : {}),
    // 暖调马卡龙直出照片：只保留内嵌图片与替代文本，其余字段（含伪造键）一律丢弃。
    ...(config.heroPhoto ? { heroPhoto: { assetUrl: imageText(config.heroPhoto?.assetUrl), alt: text(config.heroPhoto?.alt) } } : {}),
    content: {
      profile: Object.fromEntries(["name", "role", "location", "availability", "intro", "summary", "email"]
        .map((key) => [key, text(profile[key])])),
      expertise: { eyebrow: text(expertise.eyebrow), headline: text(expertise.headline),
        summary: text(expertise.summary), skills: textList(expertise.skills), disciplines: textList(expertise.disciplines) },
      projects: config.content.projects.map((project) => ({
        id: text(project?.id), index: text(project?.index), title: text(project?.title),
        category: text(project?.category), year: text(project?.year), description: text(project?.description),
        tags: textList(project?.tags), visual: text(project?.visual),
        ...(project?.image ? { image: imageText(project.image) } : {}),
        ...(project?.link ? { link: text(project.link) } : {}),
        // 详情原文：非空才保留（条件展开，与 image/link 同款）
        ...(project?.sourceText?.trim() ? { sourceText: text(project.sourceText) } : {})
      })),
      workExperience: textList(config.content.workExperience),
      campusExperience: textList(config.content.campusExperience), education: textList(config.content.education),
      ...(config.content.resume === undefined ? {} : { resume: cleanStructuredResume(config.content.resume) })
    }
  };
  if (![clone.styleVector.E, clone.styleVector.K, clone.styleVector.P, clone.styleVector.S].every((score) =>
    Number.isFinite(score) && score >= 0 && score <= 1) ||
    !["dark-tech", "light-minimal", "high-saturation"].includes(clone.skin) ||
    !["left", "right"].includes(clone.marquee.direction) ||
    !["center", "offset", "fan"].includes(clone.stackedCards.layout) ||
    !Number.isFinite(clone.marquee.speed) || !Number.isFinite(clone.stackedCards.scaleStep)) {
    throw new ServiceError(400, "Design Config 参数无效。");
  }
  if (clone.templateId && !["cyber-creator-v1", "pixel-world-v1", "warm-v1", "warm-macaron-v1"].includes(clone.templateId)) {
    throw new ServiceError(400, "作品模板无效。");
  }
  if (clone.templateId === "pixel-world-v1" && clone.content.resume?.version !== "resume-v3") {
    throw new ServiceError(400, "像素世界风需要已确认的新版简历。");
  }
  if (clone.heroArtwork && !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(clone.heroArtwork.assetUrl)) throw new ServiceError(400, "肖像图片需要先在浏览器内嵌入。");
  if (clone.heroPhoto && !/^data:image\/(png|jpeg|webp);base64,/i.test(clone.heroPhoto.assetUrl)) throw new ServiceError(400, "个人照片需要先在保存时内嵌。");
  if (clone.heroArtwork?.cutoutAssetUrl && !/^data:image\/(png|webp);base64,/i.test(clone.heroArtwork.cutoutAssetUrl)) throw new ServiceError(400, "透明肖像需要先在浏览器内嵌入。");
  for (const project of clone.content.projects) {
    if (project?.image && !/^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/i.test(project.image)) {
      throw new ServiceError(400, "项目图片需要先在浏览器内嵌入。");
    }
  }
  for (const item of clone.marquee.items ?? []) {
    if (typeof item === "object" && item?.image && !/^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/i.test(item.image)) {
      throw new ServiceError(400, "跑马灯图片需要先在浏览器内嵌入。");
    }
  }
  const json = JSON.stringify(clone);
  if (Buffer.byteLength(json) > 8 * 1024 * 1024) throw new ServiceError(413, "项目内容超过 8 MiB 限制。");
  return json;
}

