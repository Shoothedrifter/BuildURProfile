import type { DesignConfig } from "../../../packages/contracts/src/config";
import type { ResumeDraftV2 } from "../../../packages/contracts/src/resume-draft";
import { cleanStructuredResume } from "../../../packages/contracts/src/validation.mjs";
import type { OwnedProject } from "./lib/paymentApi";
import { inlineConfigImages } from "./lib/export";
import { paymentApi } from "./lib/paymentApi";
import { toPublishedConfig } from "./lib/publication";
import { normalizeEditorLinks } from "./lib/resumeEdit";
const isText = (value: unknown): value is string => typeof value === "string";
const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every(isText);

export function isRenderableConfig(value: DesignConfig | null | undefined): value is DesignConfig {
  if (!value?.marquee || !value.stackedCards || !value.styleVector || !value.content) return false;
  const { profile, expertise, projects, workExperience, campusExperience, education, resume } = value.content;
  if (resume !== undefined) {
    try { cleanStructuredResume(resume); }
    catch { return false; }
  }
  const { items = [] } = value.marquee;
  return Boolean(profile && expertise &&
    [profile.name, profile.email, profile.role, profile.location, profile.availability, profile.intro, profile.summary].every(isText) &&
    [expertise.eyebrow, expertise.headline, expertise.summary].every(isText) &&
    isTextList(expertise.skills) && isTextList(expertise.disciplines) &&
    [workExperience, campusExperience, education].every(entries => entries === undefined || isTextList(entries)) &&
    Array.isArray(items) && items.every(item => isText(item) || isText(item?.label)) &&
    Array.isArray(projects) && projects.every(project => project &&
      [project.id, project.index, project.title, project.category, project.year, project.description].every(isText) &&
      isTextList(project.tags) && (project.sourceText === undefined || isText(project.sourceText))));
}

/** Private pixel images cross the save boundary only by their server-validated asset ID. */
function pixelProjectSave(config: DesignConfig, current: DesignConfig["heroArtwork"] | null) {
  if (!("templateId" in config) || config.templateId !== "pixel-world-v1") return { config };
  const artwork = current ?? config.heroArtwork;
  if (!artwork) return { config };
  if (artwork.assetUrl.startsWith("data:image/")) return { config: { ...config, heroArtwork: artwork } as DesignConfig };
  const pixelAvatarAssetId = /^\/api\/hero-assets\/([a-f0-9-]{36})$/i.exec(artwork.assetUrl)?.[1];
  if (!pixelAvatarAssetId) throw new Error("个人像素头像无法保存，请重新生成后重试。");
  const base = { ...config };
  delete base.heroArtwork;
  return { config: base, pixelAvatarAssetId };
}

export function isUnavailableResume(cause: unknown): boolean {
  const status = (cause as { status?: number } | null)?.status;
  return status === 404 || status === 410;
}

export function resumeResultError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : "";
  switch (message) {
    case "Name and email or phone required": return "请在基本信息中填写姓名，以及邮箱或电话。";
    case "INVALID_LINK": return "链接须为有效 HTTP(S) 地址。";
    case "REVISION_CONFLICT": return "简历草稿已在别处更新。本次修改仍保留在页面上。";
    case "RESUME_NOT_FOUND":
    case "RESUME_EXPIRED": return "简历已过期或删除，请重新打开项目后继续。";
    default: return message || "无法读取或保存简历草稿，请重试。";
  }
}

export async function persistProject(config: DesignConfig, id: string | undefined, revision: number | undefined,
  draft?: ResumeDraftV2 | null, dirty = false, artwork?: DesignConfig["heroArtwork"]) {
  if (id && revision == null) throw new Error("请重新打开项目后再保存。");
  const selectedRole = pixelProjectSave(config, artwork ?? null);
  const published = toPublishedConfig(await inlineConfigImages(selectedRole.config));
  let project: OwnedProject & { draft?: ResumeDraftV2 };
  const asset = selectedRole.pixelAvatarAssetId;
  if (id && revision != null) {
    if (draft) {
      const edit = { revision: draft.revision, ...(dirty ? { draft: normalizeEditorLinks(draft) } : {}) };
      project = asset ? await paymentApi.saveResumeProject(id, published, revision, edit, asset)
        : await paymentApi.saveResumeProject(id, published, revision, edit);
    } else {
      project = asset ? await paymentApi.updateProject(id, published, revision, asset)
        : await paymentApi.updateProject(id, published, revision);
    }
  } else {
    project = asset ? await paymentApi.createProject(published, undefined, asset) : await paymentApi.createProject(published);
  }
  if (!isRenderableConfig(project.config)) throw new Error("保存的作品配置不完整，请重试。");
  const persistedRole = "templateId" in project.config
    && project.config.templateId === "pixel-world-v1" && project.config.heroArtwork
    && /^data:image\/(?:png|webp);base64,/.test(project.config.heroArtwork.assetUrl);
  const expectsPixelRole = selectedRole.pixelAvatarAssetId || ("templateId" in published
    && published.templateId === "pixel-world-v1" && published.heroArtwork);
  if (expectsPixelRole && !persistedRole) throw new Error("个人像素头像未能保存，请重试。");
  return project;
}
