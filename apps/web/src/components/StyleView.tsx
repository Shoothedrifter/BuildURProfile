"use client";

import { useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { ResumeContent } from "../../../../packages/contracts/src/config";
import type { CurrentTemplateId } from "../../../../packages/contracts/src/generation-request";
import type { OwnedProject } from "../lib/paymentApi";
import { pixelAvatarUnavailableMessage, type PixelAvatarAvailability } from "../lib/usePixelAvatarAvailability";
import { MacaronTemplatePreview } from "./WarmMacaronPage";
import { StyleControlsResizer, useStyleControlsWidth } from "./SourceColumnResizer";
import "./result-ui.css";
import { pixelDefaultPortrait } from "./PixelWorldPage";
import { PixelTemplatePreview } from "./PixelHero";
import {
  BuilderChrome,
  ProjectsDialog,
  ProofButton,
  ProofCard,
  StepHeader
} from "./BuilderChrome";
import Link from "next/link";
import { routes } from "../lib/routes";
type StylePresetId = "macaron" | "cyber" | "pixel";

const stylePresets: Array<{ id: StylePresetId; templateId: CurrentTemplateId; label: string }> = [
  { id: "cyber", templateId: "cyber-creator-v1", label: "赛博科技" },
  { id: "pixel", templateId: "pixel-world-v1", label: "像素世界风" },
  { id: "macaron", templateId: "warm-macaron-v1", label: "暖调马卡龙" }
];

function AvatarPicker({ pixel = false, cyber = false, direct = false, enabled, photoDataUrl, photoName, generating, disabledReason, inline = false, onPhoto, onClear }: {
  pixel?: boolean;
  cyber?: boolean;
  /** 暖调马卡龙照片直出：原图进入作品集，不经过图像生成供应商。 */
  direct?: boolean;
  enabled: boolean;
  photoDataUrl: string | null;
  photoName: string;
  generating: boolean;
  disabledReason?: string;
  inline?: boolean;
  onPhoto: (file: File) => void;
  onClear: () => void;
}) {
  // ⑫ 拖放态：文件悬停在头像区时高亮虚线框，离开或放下后恢复。
  // 用 dragenter/dragleave 计数而非直接置 false：划过框内子元素时浏览器会先 enter 子元素再 leave label，否则高亮会闪
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const content = <>
    {/* 风格页标题按 style.html 标明「可选」；结果页「更换照片」面板里保持原名 */}
    <h2 id="avatar-heading">{inline ? "个人头像 · 可选" : "个人头像"}</h2>
    {/* 说明只留一句用途：供应商、保留期限这些实现细节不在这里展开 */}
    <p>{pixel
      ? "照片可选。将单人照片转为像素头像。"
      : cyber
        ? "照片可选。将单人照片转为赛博动漫头像。"
      : direct
        ? "照片可选。将单人照片用作首屏形象。"
        : "此模板使用默认头像。"}</p>
    {enabled ? <>
      <label className="proof-avatar-upload" data-dragging={dragging || undefined}
        onDragEnter={(event) => { event.preventDefault(); dragDepth.current++; setDragging(true); }}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => { if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } }}
        onDrop={(event) => {
          event.preventDefault(); dragDepth.current = 0; setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) onPhoto(file);
        }}>
        {/* ＋ 圆形只是装饰，上传入口的名字由 input 的 aria-label 提供；选好照片后换成这张照片的小预览，尺寸不变所以框的高度不随选图变化 */}
        {photoDataUrl
          ? <img className="proof-avatar-thumb" src={photoDataUrl} alt="已选照片预览" />
          : <span className="proof-avatar-plus" aria-hidden="true">＋</span>}
        <strong>{photoDataUrl ? "重新选择照片" : "上传照片"}</strong>
        <p className="proof-avatar-drop-hint">拖放照片到此处，或点击上传</p>
        <input aria-label="选择个人肖像照片" type="file" accept="image/png,image/jpeg,image/webp"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            if (file) onPhoto(file);
            // 清空 input 让同一文件可再次触发 change
            event.currentTarget.value = "";
          }} />
      </label>
      <p className="proof-avatar-formats">PNG、JPEG、WebP，单张不超过 10 MiB。</p>
      {photoName && <p className="proof-file-name">{photoName}</p>}
      {photoDataUrl && <ProofButton variant="quiet" aria-busy={generating || undefined} onClick={onClear}>移除照片</ProofButton>}
    </> : <>
      <p className="proof-muted">{disabledReason ?? "当前模板暂不支持照片生成；移除照片后可继续生成。"}</p>
      {photoDataUrl && <ProofButton variant="quiet" onClick={onClear}>移除照片</ProofButton>}
    </>}
  </>;
  return inline
    ? <ProofCard as="section" className="proof-style-card proof-avatar-inline" aria-labelledby="avatar-heading">{content}</ProofCard>
    : <ProofCard as="section" className="proof-avatar-card" aria-labelledby="avatar-heading">{content}</ProofCard>;
}

function PortfolioSnapshot({ name, intro, project, projectDescription = "", photo, tone = "cyber", draftPreview = false, hidePortrait = false }: {
  name: string; intro: string; project: string; projectDescription?: string; photo?: string | null; tone?: StylePresetId; draftPreview?: boolean; hidePortrait?: boolean;
}) {
  const displayName = name.trim() || "你的名字";
  if (tone === "pixel") return <PixelTemplatePreview name={name} intro={intro} />;
  if (tone === "macaron") return <MacaronTemplatePreview name={name} intro={intro} photo={photo} />;
  return <div className={`proof-portfolio-snapshot proof-portfolio-snapshot--${tone}${draftPreview ? " proof-portfolio-snapshot--draft" : ""}${draftPreview && photo && !hidePortrait ? " proof-portfolio-snapshot--draft-portrait" : ""}`}>
    <span>{displayName} / 个人作品集</span>
    <strong>{displayName}</strong>
    <h3>{intro.trim() || "用你的经历，讲述自己的故事。"}</h3>
    <div className="proof-snapshot-avatar" aria-hidden={hidePortrait || undefined}>{hidePortrait ? null : photo ? <img src={photo} alt={draftPreview && tone === "cyber" ? "赛博科技默认中性动漫形象" : "作品集头像预览"} /> : <span aria-label="姓名首字头像">{[...displayName][0]}</span>}</div>
    <b>精选项目&nbsp; 01</b>
    <h4>{project.trim() || "你的精选项目"}</h4>
    {projectDescription.trim() && <p className="proof-snapshot-project-description">{projectDescription.trim()}</p>}
  </div>;
}

export type StyleViewProps = {
  onHome: () => void;
  progress: string;
  error: string;
  retrySave?: boolean;
  retryGeneration?: () => void;
  confirmedContent: ResumeContent | null;
  styleResumeId: string | null;
  retryStyleResume?: () => void;
  selectedTemplate: CurrentTemplateId;
  isTouch: boolean;
  projects: readonly OwnedProject[];
  photoDataUrl: string | null;
  photoName: string;
  generatingAvatar: boolean;
  pixelAvatarAvailability: PixelAvatarAvailability;
  onPhoto: (file: File) => void;
  onClearPhoto: () => void;
  onSelectTemplate: (templateId: CurrentTemplateId) => void;
  onGenerate: () => void;
  onResumeProject: (project: OwnedProject) => void;
  onDeleteProject: (project: OwnedProject) => Promise<void>;
};

export function StyleView(props: StyleViewProps) {
  const { progress, error, confirmedContent, isTouch, projects, photoDataUrl, photoName, generatingAvatar, pixelAvatarAvailability } = props;
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [styleControlsWidth, changeStyleControlsWidth] = useStyleControlsWidth();
  const selectedPreset = stylePresets.find(preset => preset.templateId === props.selectedTemplate)?.id ?? null;
  const pixelSelected = props.selectedTemplate === "pixel-world-v1";
  const cyberSelected = props.selectedTemplate === "cyber-creator-v1";
  // 暖调马卡龙：照片直出模板，上传不经过肖像生成门控。
  const macaronSelected = props.selectedTemplate === "warm-macaron-v1";
  const isPresetSelected = (presetId: StylePresetId) => selectedPreset === presetId;
  const styleResumeId = props.styleResumeId;
  const previewProject = confirmedContent?.projects[0];
  const back = styleResumeId ? <Link className="proof-button" href={routes.editor(styleResumeId)}>回到上一步</Link> : null;
  return <BuilderChrome phase="quiz" back={back} projectCount={projects.length} onHome={props.onHome}
    onProjects={() => setProjectsOpen(true)}>
    {!confirmedContent && <section className="proof-step-page">
      <StepHeader title="挑选风格与头像" description="选择模板前需要一份已确认的简历草稿。" />
      <ProofCard>
        <p role={error || !styleResumeId ? "alert" : "status"}>
          {error || (styleResumeId ? progress || "正在读取已确认的简历草稿…" : "没有可用的简历草稿。")}
        </p>
        {props.retryStyleResume && <ProofButton onClick={props.retryStyleResume}>重试读取</ProofButton>}
        {!styleResumeId && <Link className="proof-button proof-button--primary" href={routes.upload}>重新上传简历</Link>}
      </ProofCard>
    </section>}

    {confirmedContent && <section className="proof-step-page">
      <StepHeader title="挑选风格与头像" description="头像可选；选择网站风格后首屏样张实时联动，再生成完整作品集。" />
      <div className="proof-style-layout"
        style={styleControlsWidth === null ? undefined : { "--proof-style-controls-width": `${styleControlsWidth}px` } as CSSProperties}>
        <ProofCard as="section" className="proof-style-preview" aria-label="首屏实时预览">
          {/* style.html：顶栏左侧固定、右侧跟模板名，预览区紧贴顶栏换肤 */}
          <div className="proof-style-preview-bar">
            <h2>实时预览 / 首屏样张</h2>
            <span className="proof-style-preview-name">{stylePresets.find((preset) => preset.id === selectedPreset)?.label ?? "风格示意"}</span>
          </div>
          <PortfolioSnapshot name={confirmedContent.profile.name}
            intro={confirmedContent.profile.summary ?? ""}
            project={previewProject?.title ?? ""} projectDescription={previewProject?.description ?? ""} tone={selectedPreset ?? "cyber"}
            photo={selectedPreset === "cyber" ? "/cyber-neutral-print-anime.webp" : pixelSelected ? pixelDefaultPortrait : photoDataUrl}
            draftPreview hidePortrait={selectedPreset !== "cyber"} />
          <p className="proof-style-preview-foot">{pixelSelected ? "当前样张展示默认像素角色；头像功能可用时，可以上传照片生成个性化像素 IP。" : selectedPreset === "cyber" ? "当前样张展示赛博科技默认形象。" : macaronSelected ? "马卡龙样张展示真实模板首屏；上传照片后将直接展示原图。" : "完整首屏样张会随模板更新。"}</p>
        </ProofCard>
        {/* style.html：右栏三张独立卡，模板在前——头像行为随模板切换，先选模板再看头像 */}
        <section className="proof-style-controls" id="style-controls" aria-label="网站模板与头像">
        <StyleControlsResizer value={styleControlsWidth} onChange={changeStyleControlsWidth} controls="style-controls" />
        <ProofCard as="section" className="proof-style-card" aria-labelledby="website-style-heading">
          <h2 id="website-style-heading">网站模板</h2>
          <div className="proof-style-options">
            {stylePresets.map((preset) => <button type="button" key={preset.id} data-preset={preset.id} className={isPresetSelected(preset.id) ? "is-selected" : ""}
              aria-pressed={isPresetSelected(preset.id)} disabled={generatingAvatar} onClick={() => props.onSelectTemplate(preset.templateId)}>
              <strong aria-hidden="true">{preset.id === "cyber" ? "3D" : "Aa"}</strong><b>{preset.label}</b>
              {/* ⑩ 选中态由 aria-pressed 与右上角对勾角标表达，不再把「✓ 已选」拼进标签文字 */}
              {isPresetSelected(preset.id) && <span className="proof-tpl-tick" aria-hidden="true">✓</span>}
            </button>)}
          </div>
          <p className="proof-style-preserve">切换模板会保留本页的照片，重新进入本页需再次选择。</p>
          {isTouch && <p className="proof-note">检测到触屏：卡片可手动切换，跑马灯恒定滚动。</p>}
          {progress && <p className="proof-status" role="status">{progress}</p>}
          {error && <p className="proof-inline-error" role="alert">{error}</p>}
        </ProofCard>
        <AvatarPicker inline pixel={pixelSelected} cyber={cyberSelected} direct={macaronSelected}
          enabled={pixelSelected ? pixelAvatarAvailability === "enabled" : cyberSelected || macaronSelected}
          disabledReason={pixelSelected ? pixelAvatarUnavailableMessage(pixelAvatarAvailability) : undefined}
          photoDataUrl={photoDataUrl} photoName={photoName}
          generating={generatingAvatar} onPhoto={props.onPhoto} onClear={props.onClearPhoto} />
        <section className="proof-style-generate">
          {props.retryGeneration && <ProofButton disabled={generatingAvatar} onClick={props.retryGeneration}>重试恢复任务</ProofButton>}
          <ProofButton variant="primary" disabled={generatingAvatar || Boolean(photoDataUrl && pixelSelected && pixelAvatarAvailability !== "enabled")} onClick={props.onGenerate}>
            {generatingAvatar ? "正在生成作品…" : props.retrySave ? "重试保存作品" : "生成我的 Showcase →"}
          </ProofButton>
        </section>
        </section>
      </div>
    </section>}
    <ProjectsDialog open={projectsOpen} projects={projects} onClose={() => setProjectsOpen(false)}
      onSelect={props.onResumeProject} onDelete={props.onDeleteProject} />
  </BuilderChrome>;
}
