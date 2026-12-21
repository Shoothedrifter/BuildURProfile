"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { DesignConfig, ResumeContent, TemplateId } from "../../../../packages/contracts/src/config";
import { createDemoShowcaseConfig, demoTemplates, resolveSampleImage } from "../demo/showcaseDemo";
import type { CurrentTemplateId } from "../../../../packages/contracts/src/generation-request";
import type { Offer, OwnedProject } from "../lib/paymentApi";
import type { HeroArtwork } from "../lib/generationApi";
import { pixelAvatarUnavailableMessage, type PixelAvatarAvailability } from "../lib/usePixelAvatarAvailability";
import { ShowcasePage } from "../ShowcasePage";
import { MacaronTemplatePreview } from "./WarmMacaronPage";
import type { ResumeDraftV2 } from "../../../../packages/contracts/src/resume-draft";
import { resumeApi } from "../lib/resumeApi";
import { EditorPanel, ResumeDraftContentEditor } from "./EditorPanel";
import { ResultInspectorResizer, useResultInspectorWidth, StyleControlsResizer, useStyleControlsWidth } from "./SourceColumnResizer";
import { openShowcasePreview } from "../lib/showcasePreview";
import { publicationSnapshot } from "../lib/publication";
import "./result-ui.css";
import { pixelDefaultPortrait } from "./PixelWorldPage";
import { PixelTemplatePreview } from "./PixelHero";
import { LaunchPage } from "./LaunchPage";
import {
  BuilderChrome,
  ProjectRecoveryId,
  ProjectsDialog,
  ProofButton,
  ProofCard,
  StepHeader
} from "./BuilderChrome";
import type { BuilderAppPhase } from "./BuilderChrome";

export type DeliveryAction = "share" | "export";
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

const resultTabs = [
  ["content", "内容"],
  ["style", "样式"]
] as const;
type ResultTab = typeof resultTabs[number][0];

export type BuilderExperienceProps = {
  phase: BuilderAppPhase;
  restoringPayment?: boolean;
  progress: string;
  error: string;
  retryGeneration?: () => void;
  confirmedContent: ResumeContent | null;
  styleResumeId: string | null;
  retryStyleResume?: () => void;
  resultResumeId: string | null;
  selectedTemplate: CurrentTemplateId;
  generated: DesignConfig | null;
  projectId: string | null;
  projectPaid: boolean;
  isTouch: boolean;
  share: { id: string; url: string; expiresAt: number | null; updated?: boolean } | null;
  savedShares: Array<{ id: string; url: string; expiresAt: number | null }>;
  projects: readonly OwnedProject[];
  offer: Offer | null;
  quotedAmountYuan: string | null;
  paymentIntent: DeliveryAction | null;
  restoredDelivery: boolean;
  draftSaved: boolean;
  shareSnapshot: string;
  resultError: string;
  exporting: boolean;
  photoDataUrl: string | null;
  photoName: string;
  generatingAvatar: boolean;
  pixelAvatarAvailability: PixelAvatarAvailability;
  pixelArtwork?: HeroArtwork | null;
  onPhaseChange: (phase: BuilderAppPhase) => void;
  onPhoto: (file: File) => void;
  onClearPhoto: () => void;
  onSelectTemplate: (templateId: CurrentTemplateId) => void;
  onGenerate: () => void;
  sharedDraft?: ResumeDraftV2 | null;
  previewConfig?: DesignConfig | null;
  previewProblem?: string;
  previewLoading?: boolean;
  resumeUnavailable?: boolean;
  resultHasUnsavedChanges?: boolean;
  retryReadResume?: () => void;
  onEditResultDraft: (update: (current: ResumeDraftV2) => ResumeDraftV2) => void;
  onEditGenerated: (update: (current: DesignConfig) => DesignConfig) => void;
  onSaveDraft: () => void;
  onRequestDelivery: (action: DeliveryAction) => void;
  onGitHubPages?: () => void;
  githubPagesDialog?: ReactNode;
  onConfirmPublish: () => void;
  onStartPayment: () => void;
  onCheckEntitlement: () => void;
  onResumeProject: (project: OwnedProject) => void;
  onDeleteProject: (project: OwnedProject) => Promise<void>;
  onCopyShare: () => void;
  onRemoveShare: () => void;
  onRemoveSavedShare: (id: string) => void;
  onRestartQuiz: () => void;
};

export function BuilderExperience(props: BuilderExperienceProps) {
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [publishConfirmed, setPublishConfirmed] = useState(false);
  const [resultTab, setResultTab] = useState<ResultTab>("content");
  const [zoom, setZoom] = useState(100);
  // 结果页右栏（编辑面板）的宽度：拖过才写进布局变量，没拖过时沿用样式表的默认范围
  const [inspectorWidth, changeInspectorWidth] = useResultInspectorWidth();
  const [styleControlsWidth, changeStyleControlsWidth] = useStyleControlsWidth();
  const [previewError, setPreviewError] = useState("");
  // 完整样例按首页对比场景选中的模板打开；默认与首页一致（暖调马卡龙）
  const [sampleTemplate, setSampleTemplate] = useState<TemplateId>("warm-macaron-v1");
  const sampleConfig = useMemo(() => createDemoShowcaseConfig(sampleTemplate), [sampleTemplate]);
  const deliveryHeading = useRef<HTMLHeadingElement>(null);
  const publishButton = useRef<HTMLButtonElement>(null);
  const focusPublish = useRef(false);
  const {
    phase, progress, error, confirmedContent, generated, isTouch, share, savedShares,
    projects, projectId, projectPaid, offer, quotedAmountYuan, paymentIntent, shareSnapshot, resultError, exporting, photoDataUrl, photoName,
    generatingAvatar, pixelAvatarAvailability
  } = props;
  const selectedPreset = stylePresets.find(preset => preset.templateId === props.selectedTemplate)?.id ?? null;
  const pixelSelected = props.selectedTemplate === "pixel-world-v1";
  const cyberSelected = props.selectedTemplate === "cyber-creator-v1";
  // 暖调马卡龙：照片直出模板，上传不经过肖像生成门控。
  const macaronSelected = props.selectedTemplate === "warm-macaron-v1";
  const pixelResult = generated && "templateId" in generated && generated.templateId === "pixel-world-v1";
  const cyberResult = generated && "templateId" in generated && generated.templateId === "cyber-creator-v1";
  const pixelArtwork = props.pixelArtwork ?? null;
  useEffect(() => { if (phase === "result") setPublishConfirmed(false); }, [phase]);
  useEffect(() => {
    if (phase === "delivery") {
      if (props.restoredDelivery) setPublishConfirmed(true);
      deliveryHeading.current?.focus();
    }
    if (phase === "result" && focusPublish.current) {
      focusPublish.current = false;
      publishButton.current?.focus();
    }
  }, [phase, props.restoredDelivery]);
  useEffect(() => {
    setResultTab("content");
    setZoom(100);
    setPreviewError("");
  }, [projectId, generated && "templateId" in generated ? generated.templateId : null]);

  const go = (next: BuilderAppPhase) => {
    props.onPhaseChange(next);
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const goLanding = (section?: "design") => {
    const id = section === "design" ? "design" : undefined;
    const url = id ? `/#${id}` : "/";
    if (window.location.pathname !== "/") {
      window.location.assign(url);
      return;
    }
    props.onPhaseChange("landing");
    window.history.replaceState(null, "", url);
    window.setTimeout(() => {
      const target = id ? document.getElementById(id) : null;
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (target) target.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth" });
      else window.scrollTo({ top: 0, behavior: "instant" });
    }, 0);
  };
  const isPresetSelected = (presetId: StylePresetId) => selectedPreset === presetId;
  const deliveryUnlocked = projectPaid || Boolean(projects.find((project) => project.id === projectId)?.paid);
  const styleResumeId = props.styleResumeId;
  const editorHref = styleResumeId ? `/editor/${encodeURIComponent(styleResumeId)}` : null;
  const previewProject = confirmedContent?.projects[0];
  if (phase === "mock") {
    return <div className="proof-demo-page">
      {/* 工具条的按钮沿用首页的描边样式：三个模板与首页对比场景是同一组 */}
      <div className="proof-demo-toolbar">
        <button type="button" className="journey-button" onClick={() => goLanding("design")}>← 返回生成器</button>
        <span className="proof-demo-title">作品集样例 · 林予安（虚构示例）</span>
        <div className="journey-template-options" role="group" aria-label="样例模板">
          {demoTemplates.map(option => <button type="button" key={option.id} className="journey-button"
            aria-pressed={option.id === sampleTemplate}
            onClick={() => { setSampleTemplate(option.id); window.scrollTo({ top: 0, behavior: "instant" }); }}>{option.name}</button>)}
        </div>
      </div>
      <ShowcasePage config={sampleConfig} resolveResumeImage={resolveSampleImage} />
    </div>;
  }

  if (phase === "landing") {
    return <div className="launch-shell">
      <LaunchPage projectCount={projects.length} offer={offer}
        onProjects={() => setProjectsOpen(true)}
        onSample={(templateId) => { setSampleTemplate(templateId); go("mock"); }} />
      <ProjectsDialog open={projectsOpen} projects={projects} onClose={() => setProjectsOpen(false)}
        onSelect={props.onResumeProject} onDelete={props.onDeleteProject} />
    </div>;
  }

  const previewConfig = props.previewConfig === undefined ? generated : props.previewConfig;
  const workbenchConfig = previewConfig && pixelResult && pixelArtwork ? { ...previewConfig, heroArtwork: pixelArtwork } : previewConfig;
  const shareNeedsUpdate = Boolean(share && shareSnapshot !== publicationSnapshot(workbenchConfig));
  const sharedDraft = props.sharedDraft;
  const canChangeTemplate = Boolean(sharedDraft);
  const resolveImage = sharedDraft ? (imageId: string) => resumeApi.imageUrl(sharedDraft.resumeId, imageId) : undefined;
  const openPreview = () => {
    if (!workbenchConfig) return;
    setPreviewError("");
    void openShowcasePreview(workbenchConfig, { resumeId: sharedDraft?.resumeId }).catch((cause: unknown) => {
      setPreviewError(cause instanceof Error ? cause.message : "无法打开预览，请重试。");
    });
  };
  const returnToEditor = () => {
    setPublishConfirmed(false);
    focusPublish.current = true;
    props.onPhaseChange("result");
  };

  const back = phase === "quiz" && editorHref ? <a className="proof-button" href={editorHref}>回到上一步</a>
    : phase === "delivery" && generated ? <ProofButton disabled={exporting} onClick={returnToEditor}>回到上一步</ProofButton>
    : phase === "result" && canChangeTemplate
      ? <ProofButton disabled={exporting} onClick={props.onRestartQuiz}>回到上一步</ProofButton> : null;

  return <BuilderChrome phase={phase} back={back} projectCount={projects.length}
    onHome={() => goLanding()}
    onProjects={() => setProjectsOpen(true)}>
    {phase === "quiz" && !confirmedContent && <section className="proof-step-page">
      <StepHeader title="挑选风格与头像" description="选择模板前需要一份已确认的简历草稿。" />
      <ProofCard>
        <p role={error || !styleResumeId ? "alert" : "status"}>
          {error || (styleResumeId ? progress || "正在读取已确认的简历草稿…" : "没有可用的简历草稿。")}
        </p>
        {props.retryStyleResume && <ProofButton onClick={props.retryStyleResume}>重试读取</ProofButton>}
        {!styleResumeId && <a className="proof-button proof-button--primary" href="/upload">重新上传简历</a>}
      </ProofCard>
    </section>}

    {phase === "quiz" && confirmedContent && <section className="proof-step-page">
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
          <p className="proof-style-preserve">更换模板会保留已确认的资料和照片。</p>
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
          <ProofButton variant="primary" disabled={generatingAvatar || Boolean(photoDataUrl && pixelSelected && pixelAvatarAvailability !== "enabled")} onClick={props.onGenerate}>
            {generatingAvatar ? "正在生成作品…" : "生成我的 Showcase →"}
          </ProofButton>
        </section>
        </section>
      </div>
    </section>}

    {props.restoringPayment && <section className="proof-step-page">
      <StepHeader title="04 网站预览与轻量编辑" description="左侧预览作品，右侧调整内容与发布。" />
      <ProofCard><p role="status">正在核实付款并恢复作品…</p></ProofCard>
    </section>}

    {(phase === "result" || phase === "delivery") && !generated && !props.restoringPayment && <section className="proof-step-page" aria-labelledby="missing-result-title">
      <StepHeader title="作品配置暂时不可用" description="可以从我的项目重新打开已有作品，或上传简历开始制作。" />
      <ProofCard className="proof-error-card">
        <strong id="missing-result-title">没有可预览的作品配置</strong>
        <p role={progress ? "status" : "alert"}>{progress || error || resultError || "生成结果不完整，请重新生成后再继续。"}</p>
        <div className="proof-actions">
          {props.retryGeneration && <ProofButton onClick={props.retryGeneration}>重试恢复任务</ProofButton>}
          <a className="proof-button proof-button--primary" href="/upload">重新上传简历</a>
        </div>
      </ProofCard>
    </section>}

    {(phase === "result" || phase === "delivery") && generated && <section className="proof-step-page result-workbench">
      <div className="result-heading">
        <div>
          <h1>04 网站预览与轻量编辑</h1>
          <p>左侧预览作品，右侧调整内容与发布。</p>
        </div>
        {props.draftSaved && <span role="status">草稿已保存</span>}
      </div>
      <div className={`proof-result-layout${phase === "result" ? " proof-result-layout--editing" : ""}`}
        style={inspectorWidth === null ? undefined : { "--proof-inspector-width": `${inspectorWidth}px` } as CSSProperties}>
        <div className="proof-preview-column">
          <div className="proof-preview-frame result-canvas">
            <div className="proof-preview-toolbar">
              <span>{share || deliveryUnlocked ? "作品预览" : "草稿预览 · 尚未公开"}</span>
              <div className="result-preview-controls">
                <div className="result-zoom" role="group" aria-label="预览缩放">
                  <ProofButton variant="quiet" aria-label="缩小预览" disabled={!workbenchConfig || zoom <= 50}
                    onClick={() => setZoom(value => value - 10)}>−</ProofButton>
                  <ProofButton variant="quiet" aria-label={`重置预览缩放，当前 ${zoom}%`} disabled={!workbenchConfig}
                    onClick={() => setZoom(100)}>{zoom}%</ProofButton>
                  <ProofButton variant="quiet" aria-label="放大预览" disabled={!workbenchConfig || zoom >= 140}
                    onClick={() => setZoom(value => value + 10)}>＋</ProofButton>
                </div>
                <ProofButton variant="quiet" disabled={!workbenchConfig} onClick={openPreview}>
                  在新标签页中预览 <span aria-hidden="true">↗</span>
                </ProofButton>
              </div>
            </div>
            {props.resumeUnavailable && <p className="proof-note result-preview-note" role="status">
              关联简历草稿已过期或删除，当前展示已保存的作品内容。
            </p>}
            {(previewError || (cyberResult && generated.heroArtwork && !generated.heroArtwork.cutoutAssetUrl)) &&
              <p className="proof-note result-preview-note" role={previewError ? "alert" : "status"}>
                {previewError || "当前首屏使用带背景的完整头像。"}
              </p>}
            <div className="result-canvas-scroll" data-showcase-scroll tabIndex={0} role="region" aria-label="作品预览画布">
              {workbenchConfig ? <div style={{ zoom: zoom / 100 }}>
                <ShowcasePage config={workbenchConfig} touchDowngraded={isTouch} resolveResumeImage={resolveImage} />
              </div> : <div className="result-preview-placeholder">
                <p role={props.previewLoading ? "status" : "alert"}>{props.previewProblem}</p>
                {props.retryReadResume && <ProofButton onClick={props.retryReadResume}>重试读取</ProofButton>}
              </div>}
            </div>
          </div>
        </div>
        <aside className="proof-editor-column result-inspector" id="result-inspector" aria-label={phase === "delivery" ? "分享与付费" : "作品集编辑"}>
          {/* 分割条挂在编辑面板左外侧：调整面板与预览列的宽度 */}
          <ResultInspectorResizer value={inspectorWidth} onChange={changeInspectorWidth} controls="result-inspector" />
          {phase === "result" ? <>
            <div className="result-inspector-heading">
              <h2>调整你的网站</h2>
              <ProofButton disabled={exporting || !workbenchConfig} onClick={props.onSaveDraft}>保存草稿</ProofButton>
            </div>
            <div className="result-tabs" role="tablist" aria-label="作品集编辑选项" onKeyDown={(event) => {
              const index = resultTabs.findIndex(([id]) => id === resultTab);
              const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
              if (!offset && event.key !== "Home" && event.key !== "End") return;
              event.preventDefault();
              const next = event.key === "Home" ? 0 : event.key === "End" ? resultTabs.length - 1
                : (index + offset + resultTabs.length) % resultTabs.length;
              setResultTab(resultTabs[next][0]);
              event.currentTarget.querySelectorAll("button")[next]?.focus();
            }}>
              {resultTabs.map(([id, label]) => <button type="button" role="tab" key={id} id={`result-tab-${id}`}
                aria-selected={resultTab === id} aria-controls="result-tab-panel"
                tabIndex={resultTab === id ? 0 : -1} onClick={() => setResultTab(id)}>{label}</button>)}
            </div>
            <div role="tabpanel" id="result-tab-panel" aria-labelledby={`result-tab-${resultTab}`}>
              {resultTab === "content" && <fieldset className="result-editor-fields" disabled={exporting}>
                {sharedDraft ? <ResumeDraftContentEditor draft={sharedDraft} onChange={props.onEditResultDraft} />
                  : !props.resultResumeId && <EditorPanel config={generated} onChange={props.onEditGenerated} />}
              </fieldset>}
              {resultTab === "style" && <div className="result-tab-content">
                {props.resultResumeId
                  ? <ProofButton disabled={!canChangeTemplate || exporting} onClick={props.onRestartQuiz}>更换模板</ProofButton>
                  : <>
                    {!props.resumeUnavailable && <p className="proof-note">当前作品没有可用的关联简历草稿。</p>}
                    <a className="proof-button" href="/upload" aria-disabled={exporting || undefined}
                      onClick={(event) => {
                        if (exporting || props.resultHasUnsavedChanges) {
                          event.preventDefault();
                          if (!exporting) props.onRestartQuiz();
                        }
                      }}>重新上传简历制作新作品</a>
                  </>}
              </div>}
            </div>
            <div className="result-inspector-footer">
              {pixelResult && <p className="proof-note">HTML 导出和正式分享均保留当前角色形象。</p>}
              {resultError && <p className="proof-inline-error" role="alert">{resultError}</p>}
              <div className="result-actions">
                <ProofButton disabled={exporting || !workbenchConfig} onClick={() => props.onRequestDelivery("export")}>导出文件</ProofButton>
                <ProofButton ref={publishButton} variant="primary" disabled={exporting || !workbenchConfig}
                  onClick={() => props.onRequestDelivery("share")}>发布并获取链接 →</ProofButton>
              </div>
            </div>
          </> : <>
            <h2 ref={deliveryHeading} tabIndex={-1}>04 分享确认与发布</h2>
            {deliveryUnlocked && projectId && <ProjectRecoveryId key={projectId} projectId={projectId} />}
            {pixelResult && <p className="proof-note">HTML 导出和正式分享均保留当前角色形象。</p>}
            {!publishConfirmed ? <ProofCard className="proof-unlock-card">
              <h2>准备好公开分享了吗？</h2>
              <p>任何获得链接的人都可以查看你的作品集。分享前，请确认展示内容及所附简历适合公开。</p>
              <p>{deliveryUnlocked
                ? "当前项目已解锁长期分享。更新发布后，原链接将展示最新内容，你也可以随时撤销分享。"
                : "当前项目一次付费即可解锁长期分享。后续更新沿用原链接，无需重复付费，也可随时撤销。"}</p>
              <div className="proof-unlock-actions">
                <ProofButton variant="primary" disabled={exporting} onClick={() => { setPublishConfirmed(true); props.onConfirmPublish(); }}>确认并发布</ProofButton>
                <ProofButton disabled={exporting} onClick={returnToEditor}>暂不分享，返回预览</ProofButton>
              </div>
            </ProofCard> : !deliveryUnlocked && !share &&
            <ProofCard className="proof-unlock-card">
              <h2>{projectId ? "解锁当前项目" : "保存当前作品"}</h2>
              <p>单项目一次付费 · {offer?.shareDays == null ? "长期分享" : `${offer.shareDays} 天分享链接`}</p>
              <strong className="proof-price">{quotedAmountYuan || offer?.priceYuan ? `¥${quotedAmountYuan ?? offer?.priceYuan}` : "服务端尚未配置价格"}</strong>
              <p>{offer?.service || "一次付费解锁当前项目的发布与分享，后续更新无需重复付费。"}</p>
              {offer?.mode === "sandbox" && <p className="proof-note">沙箱测试：普通支付宝无法支付沙箱订单，请使用对应沙箱买家账号。</p>}
              {offer?.configurationError && <p className="proof-inline-error" role="alert">支付配置：{offer.configurationError}</p>}
              {!projectId && !exporting && <ProofButton onClick={props.onConfirmPublish}>重试保存并检查权益</ProofButton>}
              <div className="proof-unlock-actions">
                <ProofButton variant="primary" disabled={!offer?.configured || exporting || !paymentIntent || !projectId} onClick={props.onStartPayment}>
                  {offer?.mode === "production" ? "支付宝支付并解锁 →" : "前往支付宝沙箱收银台 →"}
                </ProofButton>
                <ProofButton disabled={exporting || !paymentIntent || !projectId} onClick={props.onCheckEntitlement}>{exporting ? "正在检查…" : "检查已有权益"}</ProofButton>
              </div>
              <span className="proof-microcopy">支付渠道：支付宝 · 服务端确认权益后才能发布分享</span>
            </ProofCard>}
            {publishConfirmed && <>
              {deliveryUnlocked && !share && <ProofCard className="proof-unlock-card">
                <h3>当前项目已解锁</h3>
                {exporting ? <p role="status">正在发布分享链接…</p> :
                  <ProofButton onClick={props.onConfirmPublish}>重试发布分享链接</ProofButton>}
              </ProofCard>}
              {share && <ProofCard className="proof-share-card">
                <div><strong role="status">{share.updated ? "已更新公开内容，分享链接保持不变。" : "正式链接已创建"}</strong>
                  <span>{share.expiresAt == null ? "长期有效 · 可随时撤销" : `有效至 ${new Date(share.expiresAt).toLocaleString("zh-CN")}`}</span>
                </div>
                <p>任何获得链接的人均可免费访问。更新发布后，原链接将展示最新内容。</p>
                {shareNeedsUpdate && <p className="proof-warning">预览已更新，重新发布后将同步至原链接。</p>}
                <label className="proof-field"><span>分享链接</span><input readOnly value={share.url} onFocus={(event) => event.currentTarget.select()} /></label>
                <div className="proof-share-actions">
                  <a href={share.url} target="_blank" rel="noopener noreferrer">在新标签页打开 →</a>
                  <ProofButton variant="quiet" onClick={props.onCopyShare}>复制链接</ProofButton>
                  <ProofButton variant="quiet" onClick={props.onRemoveShare}>撤销链接</ProofButton>
                  {shareNeedsUpdate && <ProofButton disabled={exporting} onClick={props.onConfirmPublish}>更新发布内容</ProofButton>}
                </div>
                {props.onGitHubPages && <ProofButton disabled={exporting} onClick={props.onGitHubPages}>部署到 GitHub Pages</ProofButton>}
              </ProofCard>}
              {savedShares.length > 0 && <ProofCard as="section" className="proof-saved-shares">
                <h2>已发布链接</h2>
                <ul>{savedShares.map((saved) => <li key={saved.id}><div><strong>{saved.id.slice(0, 12)}…</strong><span>{saved.expiresAt == null ? "长期有效" : `有效至 ${new Date(saved.expiresAt).toLocaleString("zh-CN")}`}</span></div>
                  <a href={saved.url} target="_blank" rel="noopener noreferrer">打开分享 →</a>
                  <ProofButton variant="quiet" aria-label={`撤销分享 ${saved.id}`} onClick={() => props.onRemoveSavedShare(saved.id)}>撤销</ProofButton></li>)}</ul>
              </ProofCard>}
              <div className="result-actions">
                <ProofButton disabled={exporting} onClick={returnToEditor}>返回预览，继续编辑</ProofButton>
                <ProofButton disabled={exporting} onClick={() => props.onRequestDelivery("export")}>导出文件</ProofButton>
              </div>
            </>}
          </>}
          {error && <p className="proof-inline-error" role="alert">{error}</p>}
          {phase === "delivery" && resultError && <p className="proof-inline-error" role="alert">{resultError}</p>}
        </aside>
      </div>
    </section>}

    <ProjectsDialog open={projectsOpen} projects={projects} onClose={() => setProjectsOpen(false)}
      onSelect={props.onResumeProject} onDelete={props.onDeleteProject} />
    {props.githubPagesDialog}
  </BuilderChrome>;
}
