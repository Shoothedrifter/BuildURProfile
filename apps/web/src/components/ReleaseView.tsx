"use client";

import Link from "next/link";
import { routes } from "../lib/routes";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { DesignConfig } from "../../../../packages/contracts/src/config";
import type { Offer, OwnedProject } from "../lib/paymentApi";
import { ShowcasePage } from "../ShowcasePage";
import type { ResumeDraftV2 } from "../../../../packages/contracts/src/resume-draft";
import { resumeApi } from "../lib/resumeApi";
import { EditorPanel, ResumeDraftContentEditor } from "./EditorPanel";
import { ResultInspectorResizer, useResultInspectorWidth } from "./SourceColumnResizer";
import { openShowcasePreview } from "../lib/showcasePreview";
import { publicationSnapshot } from "../lib/publication";
import "./result-ui.css";
import {
  BuilderChrome,
  CopyableInput,
  ProjectRecoveryId,
  ProjectsDialog,
  ProofButton,
  ProofCard,
  StepHeader
} from "./BuilderChrome";

function GitHubBrandIcon() {
  return <svg viewBox="0 0 496 512" width="16" height="16" fill="currentColor" aria-hidden="true">
    <path d="M165.9 397.4c0 2-2.3 3.6-5.2 3.6-3.3.3-5.6-1.3-5.6-3.6 0-2 2.3-3.6 5.2-3.6 3-.3 5.6 1.3 5.6 3.6zm-31.1-4.5c-.7 2 1.3 4.3 4.3 4.9 2.6 1 5.6 0 6.2-2s-1.3-4.3-4.3-5.2c-2.6-.7-5.5.3-6.2 2.3zm44.2-1.7c-2.9.7-4.9 2.6-4.6 4.9.3 2 2.9 3.3 5.9 2.6 2.9-.7 4.9-2.6 4.6-4.6-.3-1.9-3-3.2-5.9-2.9zM244.8 8C106.1 8 0 113.3 0 252c0 110.9 69.8 205.8 169.5 239.2 12.8 2.3 17.3-5.6 17.3-12.1 0-6.2-.3-40.4-.3-61.4 0 0-70 15-84.7-29.8 0 0-11.4-29.1-27.8-36.6 0 0-22.9-15.7 1.6-15.4 0 0 24.9 2 38.6 25.8 21.9 38.6 58.6 27.5 72.9 20.9 2.3-16 8.8-27.1 16-33.7-55.9-6.2-112.3-14.3-112.3-110.5 0-27.5 7.6-41.3 23.6-58.9-2.6-6.5-11.1-33.3 2.6-67.9 20.9-6.5 69 27 69 27 20-5.6 41.5-8.5 62.8-8.5s42.8 2.9 62.8 8.5c0 0 48.1-33.6 69-27 13.7 34.7 5.2 61.4 2.6 67.9 16 17.7 25.8 31.5 25.8 58.9 0 96.5-58.9 104.2-114.8 110.5 9.2 7.9 17 22.9 17 46.4 0 33.7-.3 75.4-.3 83.6 0 6.5 4.6 14.4 17.3 12.1C428.2 457.8 496 362.9 496 252 496 113.3 383.5 8 244.8 8zM97.2 352.9c-1.3 1-1 3.3.7 5.2 1.6 1.6 3.9 2.3 5.2 1 1.3-1 1-3.3-.7-5.2-1.6-1.6-3.9-2.3-5.2-1zm-10.8-8.1c-.7 1.3.3 2.9 2.3 3.9 1.6 1 3.6.7 4.3-.7.7-1.3-.3-2.9-2.3-3.9-2-.6-3.6-.3-4.3.7zm32.4 35.6c-1.6 1.3-1 4.3 1.3 6.2 2.3 2.3 5.2 2.6 6.5 1 1.3-1.3.7-4.3-1.3-6.2-2.2-2.3-5.2-2.6-6.5-1zm-11.4-14.7c-1.6 1-1.6 3.6 0 5.9 1.6 2.3 4.3 3.3 5.6 2.3 1.6-1.3 1.6-3.9 0-6.2-1.4-2.3-4-3.3-5.6-2z" />
  </svg>;
}
export type DeliveryAction = "share" | "export";
const resultTabs = [
  ["content", "内容"],
  ["style", "样式"]
] as const;
type ResultTab = typeof resultTabs[number][0];

export type ReleaseViewProps = {
  publishing: boolean;
  onUpload: () => void;
  onHome: () => void;
  onReturnToEditor: () => void;
  error: string;
  retryProject?: () => void;
  resultResumeId: string | null;
  generated: DesignConfig | null;
  projectId: string;
  projectPaid: boolean;
  isTouch: boolean;
  share: { id: string; url: string; expiresAt: number | null; updated?: boolean } | null;
  projects: readonly OwnedProject[];
  offer: Offer | null;
  quotedAmountYuan: string | null;
  paymentIntent: DeliveryAction | null;
  restoredDelivery: boolean;
  draftSaved: boolean;
  shareSnapshot: string;
  resultError: string;
  exporting: boolean;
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
  onCopyShare: () => Promise<boolean> | boolean | void;
  onRemoveShare: () => void;
  onChangeTemplate: () => void;
};

export function ReleaseView(props: ReleaseViewProps) {
  const { publishing, error, generated, isTouch, share, projects,
    projectId, projectPaid, offer, quotedAmountYuan, paymentIntent, shareSnapshot, resultError, exporting } = props;
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [publishConfirmed, setPublishConfirmed] = useState(false);
  const [resultTab, setResultTab] = useState<ResultTab>("content");
  const [zoom, setZoom] = useState(100);
  // 结果页右栏（编辑面板）的宽度：拖过才写进布局变量，没拖过时沿用样式表的默认范围
  const [inspectorWidth, changeInspectorWidth] = useResultInspectorWidth();
  const [previewError, setPreviewError] = useState("");
  const deliveryHeading = useRef<HTMLHeadingElement>(null);
  const publishButton = useRef<HTMLButtonElement>(null);
  const focusPublish = useRef(false);
  const cyberResult = generated && "templateId" in generated && generated.templateId === "cyber-creator-v1";
  useEffect(() => { if (!publishing) setPublishConfirmed(false); }, [publishing]);
  useEffect(() => {
    if (publishing) {
      if (props.restoredDelivery) setPublishConfirmed(true);
      deliveryHeading.current?.focus();
    }
    if (!publishing && focusPublish.current) {
      focusPublish.current = false;
      publishButton.current?.focus();
    }
  }, [publishing, props.restoredDelivery]);
  useEffect(() => {
    setResultTab("content");
    setZoom(100);
    setPreviewError("");
  }, [projectId, generated && "templateId" in generated ? generated.templateId : null]);

  const deliveryUnlocked = projectPaid || Boolean(projects.find((project) => project.id === projectId)?.paid);
  const workbenchConfig = props.previewConfig === undefined ? generated : props.previewConfig;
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
    props.onReturnToEditor();
  };

  const back = publishing && generated ? <ProofButton disabled={exporting} onClick={returnToEditor}>回到上一步</ProofButton>
    : !publishing && canChangeTemplate
      ? <ProofButton disabled={exporting} onClick={props.onChangeTemplate}>回到上一步</ProofButton> : null;
  return <BuilderChrome phase="result" back={back} projectCount={projects.length} onHome={props.onHome} onUpload={props.onUpload}
    onProjects={() => setProjectsOpen(true)}>
    {!generated && <section className="proof-step-page" aria-labelledby="missing-result-title">
      <StepHeader title="作品配置暂时不可用" description="可以从我的项目重新打开已有作品，或上传简历开始制作。" />
      <ProofCard className="proof-error-card">
        <strong id="missing-result-title">没有可预览的作品配置</strong>
        <p role="alert">{error || resultError || "生成结果不完整，请重新生成后再继续。"}</p>
        <div className="proof-actions">
          {props.retryProject && <ProofButton onClick={props.retryProject}>重试读取项目</ProofButton>}
          <Link className="proof-button proof-button--primary" href={routes.upload}>重新上传简历</Link>
        </div>
      </ProofCard>
    </section>}

    {generated && <section className="proof-step-page result-workbench">
      <div className="result-heading">
        <div>
          <h1>04 网站预览与轻量编辑</h1>
          <p>左侧预览作品，右侧调整内容与发布。</p>
        </div>
        {props.draftSaved && <span role="status">草稿已保存</span>}
      </div>
      <div className={`proof-result-layout${!publishing ? " proof-result-layout--editing" : ""}`}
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
        <aside className="proof-editor-column result-inspector" id="result-inspector" aria-label={publishing ? "分享与付费" : "作品集编辑"}>
          {/* 分割条挂在编辑面板左外侧：调整面板与预览列的宽度 */}
          <ResultInspectorResizer value={inspectorWidth} onChange={changeInspectorWidth} controls="result-inspector" />
          {!publishing ? <>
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
                  ? <ProofButton disabled={!canChangeTemplate || exporting} onClick={props.onChangeTemplate}>更换模板</ProofButton>
                  : <>
                    {!props.resumeUnavailable && <p className="proof-note">当前作品没有可用的关联简历草稿。</p>}
                    <Link className="proof-button" href={routes.upload} aria-disabled={exporting || undefined}
                      onClick={(event) => {
                        if (exporting || props.resultHasUnsavedChanges) {
                          event.preventDefault();
                          if (!exporting) props.onUpload();
                        }
                      }}>重新上传简历制作新作品</Link>
                  </>}
              </div>}
            </div>
            <div className="result-inspector-footer">
              {resultError && <p className="proof-inline-error" role="alert">{resultError}</p>}
              <div className="result-actions">
                <ProofButton disabled={exporting || !workbenchConfig} onClick={() => props.onRequestDelivery("export")}>导出文件</ProofButton>
                <ProofButton ref={publishButton} variant="primary" disabled={exporting || !workbenchConfig}
                  onClick={() => props.onRequestDelivery("share")}>发布并获取链接 →</ProofButton>
              </div>
            </div>
          </> : <>
            <div className="result-delivery-heading">
              <h2 ref={deliveryHeading} tabIndex={-1}>04 分享确认与发布</h2>
              <p className="result-offline-backup">
                需要离线备份？{" "}
                <button type="button" className="result-offline-export" disabled={exporting || !workbenchConfig}
                  onClick={() => props.onRequestDelivery("export")}>导出本地文件</button>
              </p>
            </div>
            {deliveryUnlocked && <ProjectRecoveryId key={projectId} projectId={projectId} />}
            {!publishConfirmed ? <ProofCard className="proof-unlock-card">
              <h2>准备好公开分享了吗？</h2>
              <p>任何获得链接的人都可以查看你的作品集。分享前，请确认展示内容及所附简历适合公开。</p>
              <p>{deliveryUnlocked
                ? "当前项目已解锁长期分享。更新发布后，原链接将展示最新内容，你也可以随时撤销分享。"
                : "当前项目一次付费即可解锁长期分享。后续更新沿用原链接，无需重复付费，也可随时撤销。"}</p>
              <div className="proof-unlock-actions">
                <ProofButton variant="primary" disabled={exporting || !workbenchConfig} onClick={() => { setPublishConfirmed(true); props.onConfirmPublish(); }}>确认并发布</ProofButton>
                <ProofButton disabled={exporting} onClick={returnToEditor}>暂不分享，返回预览</ProofButton>
              </div>
            </ProofCard> : !deliveryUnlocked && !share &&
            <ProofCard className="proof-unlock-card">
              <h2>解锁当前项目</h2>
              <p>单项目一次付费 · {offer?.shareDays == null ? "长期分享" : `${offer.shareDays} 天分享链接`}</p>
              <strong className="proof-price">{quotedAmountYuan || offer?.priceYuan ? `¥${quotedAmountYuan ?? offer?.priceYuan}` : "服务端尚未配置价格"}</strong>
              <p>{offer?.service || "一次付费解锁当前项目的发布与分享，后续更新无需重复付费。"}</p>
              {offer?.mode === "sandbox" && <p className="proof-note">沙箱测试：普通支付宝无法支付沙箱订单，请使用对应沙箱买家账号。</p>}
              {offer?.configurationError && <p className="proof-inline-error" role="alert">支付配置：{offer.configurationError}</p>}
              <div className="proof-unlock-actions">
                <ProofButton variant="primary" disabled={!offer?.configured || exporting || !paymentIntent} onClick={props.onStartPayment}>
                  {offer?.mode === "production" ? "支付宝支付并解锁 →" : "前往支付宝沙箱收银台 →"}
                </ProofButton>
                <ProofButton disabled={exporting || !paymentIntent} onClick={props.onCheckEntitlement}>{exporting ? "正在检查…" : "检查已有权益"}</ProofButton>
              </div>
              <span className="proof-microcopy">支付渠道：支付宝 · 服务端确认权益后才能发布分享</span>
            </ProofCard>}
            {publishConfirmed && <>
              {deliveryUnlocked && !share && <ProofCard className="proof-unlock-card">
                <h3>当前项目已解锁</h3>
                {exporting ? <p role="status">正在发布分享链接…</p> :
                  <ProofButton onClick={props.onConfirmPublish}>重试发布分享链接</ProofButton>}
              </ProofCard>}
              {share && <ProofCard as="section" className="proof-share-card proof-delivery-card">
                <div className="proof-delivery-card-head">
                  <h3 className="proof-delivery-card-title">快速分享链接</h3>
                  <span>{share.expiresAt == null ? "长期有效 · 可随时撤销" : `有效至 ${new Date(share.expiresAt).toLocaleString("zh-CN")}`}</span>
                </div>
                <p>任何获得链接的人均可免费访问。更新发布后，原链接将展示最新内容。</p>
                {share.updated && !shareNeedsUpdate && <p className="proof-share-updated" role="status">已更新公开内容，分享链接保持不变。</p>}
                {shareNeedsUpdate && <p className="proof-warning">预览已更新，重新发布后将同步至原链接。</p>}
                <CopyableInput label="分享链接" copyLabel="复制分享链接" value={share.url} onCopy={props.onCopyShare} />
                <div className="proof-share-actions">
                  <a href={share.url} target="_blank" rel="noopener noreferrer">在新标签页打开 →</a>
                  <ProofButton variant="quiet" onClick={props.onRemoveShare}>撤销链接</ProofButton>
                  {shareNeedsUpdate && <ProofButton variant="quiet" disabled={exporting} onClick={props.onConfirmPublish}>更新发布内容</ProofButton>}
                </div>
              </ProofCard>}
              {share && props.onGitHubPages && <ProofCard as="section" className="proof-github-card proof-delivery-card">
                <h3 className="proof-delivery-card-title">部署到 GitHub Pages</h3>
                <p>将作品托管至全球最大的代码平台 GitHub。免费获取 github.io 专属域名，长期稳定访问，把个人履历直接放进开发者生态里。</p>
                <button type="button" className="proof-github-deploy-button" disabled={exporting} onClick={props.onGitHubPages}>
                  <GitHubBrandIcon />
                  <span>授权 GitHub 并一键部署 →</span>
                </button>
                <p className="proof-github-footnote">该功能须跳转至 GitHub 授权。BURP 会在你的账号下自动新建仓库，并完成页面的配置与上线。</p>
              </ProofCard>}
            </>}
          </>}
          {error && <p className="proof-inline-error" role="alert">{error}</p>}
          {publishing && resultError && <p className="proof-inline-error" role="alert">{resultError}</p>}
        </aside>
      </div>
    </section>}

    <ProjectsDialog open={projectsOpen} projects={projects} onClose={() => setProjectsOpen(false)}
      onSelect={props.onResumeProject} onDelete={props.onDeleteProject} />
    {props.githubPagesDialog}
  </BuilderChrome>;
}
