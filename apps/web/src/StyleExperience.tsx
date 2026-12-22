"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DesignConfig, JobRole } from "../../../packages/contracts/src/config";
import type { CurrentTemplateId } from "../../../packages/contracts/src/generation-request";
import type { ResumeDraftV2 } from "../../../packages/contracts/src/resume-draft";
import { projectConfirmedResumeV3 } from "../../../packages/contracts/src/resume-draft";
import type { GenerationStatus } from "./lib/generationApi";
import { generationApi } from "./lib/generationApi";
import { preparePortrait, preloadPortraitImage } from "./lib/portrait";
import { pixelAvatarUnavailableMessage, usePixelAvatarAvailability } from "./lib/usePixelAvatarAvailability";
import { resumeApi } from "./lib/resumeApi";
import { useRouter } from "next/navigation";
import { StyleView } from "./components/StyleView";
import { useProjectList, useTouchInput } from "./useProjectList";
import { currentTemplate, routes } from "./lib/routes";
import { notifyRelease } from "./lib/releaseNotice";
import { isRenderableConfig, isUnavailableResume, persistProject, resumeResultError } from "./projectPersistence";

const agentStatusText = (status: GenerationStatus): string => status === "QUEUED"
  ? "作品已排队，等待 Agent 工作流…"
  : status === "CANCELLING" ? "正在取消任务；已发出的图像请求可能无法撤回。" : "Agent 工作流正在生成作品…";

export default function StyleExperience({ styleResumeId, template }: { styleResumeId: string; template?: string }) {
  const router = useRouter();
  const { projects, deleteProject } = useProjectList();
  const isTouch = useTouchInput();
  const portraitKey = "burp-pending-portrait:" + styleResumeId;
  const retrySave = useRef<null | (() => Promise<void>)>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [generationRestoreAttempt, setGenerationRestoreAttempt] = useState(0);
  const [canRetryGeneration, setCanRetryGeneration] = useState(false);
  const [agentDraft, setAgentDraft] = useState<ResumeDraftV2 | null>(null);
  const [styleReadAttempt, setStyleReadAttempt] = useState(0);
  const [styleResumeUnavailable, setStyleResumeUnavailable] = useState(false);
  // 风格页已不再让用户选展示方向：生成请求固定带默认方向（服务端要求必填且在白名单内）
  const role: JobRole = "frontend-creative-developer";
  const [selectedTemplate, setSelectedTemplate] = useState<CurrentTemplateId>(currentTemplate(template));
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState("");
  const pixelAvatarAvailability = usePixelAvatarAvailability();
  const avatarRequest = useRef<AbortController | null>(null);
  const [generatingAvatar, setGeneratingAvatar] = useState(false);
  const generationVersion = useRef(0);
  const photoDataRef = useRef<string | null>(null);
  const styleProjection = useMemo(() => {
    if (!styleResumeId || agentDraft?.resumeId !== styleResumeId) return null;
    try { return { content: projectConfirmedResumeV3(agentDraft), error: "" }; }
    catch (cause) { return { content: null, error: resumeResultError(cause) }; }
  }, [agentDraft, styleResumeId]);
  useEffect(() => {
    if (!styleResumeId) return;
    let active = true;
    setError("");
    setStyleResumeUnavailable(false);
    setProgress("正在读取已确认的简历草稿…");
    void resumeApi.read(styleResumeId).then(({ draft: nextDraft }) => {
      if (!active) return;
      if (nextDraft.resumeId !== styleResumeId) throw new Error("读取到的简历与当前页面不一致，请重试。");
      setAgentDraft(nextDraft);
      setProgress("");
    }).catch((cause) => {
      if (!active) return;
      const unavailable = isUnavailableResume(cause);
      setStyleResumeUnavailable(unavailable);
      setProgress("");
      setError(unavailable ? "简历草稿已过期或删除，请重新上传。" : resumeResultError(cause));
    });
    return () => { active = false; };
  }, [styleResumeId, styleReadAttempt]);

  useEffect(() => {
    const version = ++generationVersion.current;
    const active = () => generationVersion.current === version;
    if (generationApi.canResumeGeneration(styleResumeId)) {
      setGeneratingAvatar(true);
      setProgress("正在恢复生成任务…");
      void generationApi.resumeGeneration(status => {
        if (active()) setProgress(agentStatusText(status));
      }, styleResumeId).then(result => {
        if (!active() || !result) return;
        if (!result.projectId || !isRenderableConfig(result.config) || (result.resumeId && result.resumeId !== styleResumeId))
          throw new Error("恢复的作品配置不完整。");
        if (sessionStorage.getItem(portraitKey)) {
          setSelectedTemplate(currentTemplate(sessionStorage.getItem(portraitKey)));
          setError("基础作品已保存，个人头像尚未完成，请重新选择照片。");
          return;
        }
        router.replace(routes.release(result.projectId));
      }).catch(cause => {
        if (!active()) return;
        setError(resumeResultError(cause));
        setCanRetryGeneration(generationApi.canResumeGeneration(styleResumeId));
      }).finally(() => {
        if (active()) { setGeneratingAvatar(false); setProgress(""); }
      });
    } else if (sessionStorage.getItem(portraitKey)) {
      setSelectedTemplate(currentTemplate(sessionStorage.getItem(portraitKey)));
      setError("头像处理已中断，请重新选择照片。");
    }
    return () => {
      generationVersion.current++;
      generationApi.stopPolling(styleResumeId);
      avatarRequest.current?.abort();
    };
  }, [router, styleResumeId, generationRestoreAttempt, portraitKey]);

  // 照片来自文件选择或拖放，input 的 value 由 AvatarPicker 自行清空
  const onPhoto = (file: File) => {
    setError("");
    retrySave.current = null;
    const version = ++generationVersion.current;
    avatarRequest.current?.abort();
    photoDataRef.current = null;
    if (generatingAvatar) void generationApi.cancelSavedGeneration(styleResumeId);
    setGeneratingAvatar(false);
    setProgress("正在压缩照片…");
    setPhotoDataUrl(null);
    setPhotoName("");
    void preparePortrait(file).then((dataUrl) => {
      if (version !== generationVersion.current) return;
      photoDataRef.current = dataUrl;
      setPhotoDataUrl(dataUrl);
      setPhotoName(file.name);
      setProgress("");
    }).catch((cause) => {
      if (version !== generationVersion.current) return;
      const message = cause instanceof Error ? cause.message : "照片读取失败，请重新选择。";
      setError(message);
      setProgress("");
    });
  };

  const clearPhoto = () => {
    generationVersion.current++;
    retrySave.current = null;
    avatarRequest.current?.abort();
    sessionStorage.removeItem(portraitKey);
    photoDataRef.current = null;
    if (generatingAvatar) void generationApi.cancelSavedGeneration(styleResumeId);
    setPhotoDataUrl(null);
    setPhotoName("");
    setGeneratingAvatar(false);
    setProgress("");
  };
  const generatePortrait = async (dataUrl: string, sourceConfig: DesignConfig, signal: AbortSignal) => {
    const artwork = await generationApi.generateAvatar(dataUrl, sourceConfig, signal);
    await preloadPortraitImage(artwork.assetUrl, signal);
    if (!artwork.cutoutAssetUrl) return artwork;
    try {
      await preloadPortraitImage(artwork.cutoutAssetUrl, signal);
      return artwork;
    } catch {
      signal.throwIfAborted();
      const { cutoutAssetUrl: _unavailable, ...original } = artwork;
      return original;
    }
  };

  const generate = async () => {
    if (!agentDraft || !styleProjection?.content || generatingAvatar) return;
    // 暖调马卡龙支持照片直出：上传即入私有资产区直接展示，不受肖像生成门控限制。
    const macaronDirect = selectedTemplate === "warm-macaron-v1";
    const cyber = selectedTemplate === "cyber-creator-v1";
    const portrait = macaronDirect && photoDataUrl ? { dataUrl: photoDataUrl } : undefined;
    if (photoDataUrl && selectedTemplate === "pixel-world-v1" && pixelAvatarAvailability !== "enabled") {
      setError(pixelAvatarUnavailableMessage(pixelAvatarAvailability));
      return;
    }
    const avatarPhoto = cyber || selectedTemplate === "pixel-world-v1" ? photoDataUrl : null;
    const sourcePhoto = portrait || avatarPhoto ? photoDataRef.current : null;
    const version = ++generationVersion.current;
    setGeneratingAvatar(true);
    setError("");
    setProgress(portrait ? "正在上传肖像，准备 Agent 工作流…" : "正在提交 Agent 工作流…");
    let avatarController: AbortController | null = null;
    if (avatarPhoto) sessionStorage.setItem(portraitKey, selectedTemplate);
    else sessionStorage.removeItem(portraitKey);
    try {
      const result = await generationApi.generatePortfolio(
        { resumeId: agentDraft.resumeId, revision: agentDraft.revision, role, templateId: selectedTemplate },
        portrait,
        (status) => {
          if (version === generationVersion.current) setProgress(agentStatusText(status));
        });
      if (version !== generationVersion.current || (sourcePhoto && sourcePhoto !== photoDataRef.current)) return;
      if (!isRenderableConfig(result.config)) throw new Error("生成任务返回的作品配置不完整，请重试。");
      let artwork: NonNullable<DesignConfig["heroArtwork"]> | null = null;
      let avatarError = "";
      if (avatarPhoto) {
        avatarRequest.current?.abort();
        avatarController = new AbortController();
        avatarRequest.current = avatarController;
        setProgress(cyber ? "正在生成赛博头像，完成后将一起展示作品集…" : "正在生成你的个性化像素 IP，完成后将一起展示作品集…");
        try {
          artwork = await generatePortrait(avatarPhoto, result.config, avatarController.signal);
        } catch (cause) {
          if (!cyber) throw cause;
          avatarError = cause instanceof Error ? cause.message : "赛博头像生成失败。可回到上一步重新生成。";
        }
        if (avatarController.signal.aborted || version !== generationVersion.current || sourcePhoto !== photoDataRef.current) return;
      }
      const finish = async () => {
        let id = result.projectId;
        if (artwork || !id) {
          const heroArtwork = (cyber && artwork) || result.heroArtwork;
          const config = { ...result.config, ...(heroArtwork ? { heroArtwork } : {}),
            ...(result.heroPhoto ? { heroPhoto: result.heroPhoto } : {}) } as DesignConfig;
          const saved = await persistProject(config, id, result.projectRevision, result.resumeId ? agentDraft : null, false, cyber ? undefined : artwork ?? undefined);
          id = saved.id;
        }
        if (version !== generationVersion.current) return;
        sessionStorage.removeItem(portraitKey);
        if (avatarError) notifyRelease(id, { message: avatarError });
        router.push(routes.release(id));
      };
      retrySave.current = finish;
      await finish();
      retrySave.current = null;
    } catch (cause) {
      if (version !== generationVersion.current || avatarController?.signal.aborted) return;
      setCanRetryGeneration(generationApi.canResumeGeneration(styleResumeId));
      setError(cause instanceof Error ? cause.message : "作品生成失败，请重试。");
    } finally {
      if (avatarController && avatarRequest.current === avatarController) avatarRequest.current = null;
      if (version === generationVersion.current) {
        setProgress("");
        setGeneratingAvatar(false);
      }
    }
  };

  async function submit() {
    if (!retrySave.current) return generate();
    setGeneratingAvatar(true);
    setError("");
    try { await retrySave.current(); retrySave.current = null; }
    catch (cause) { setError(resumeResultError(cause)); }
    finally { setGeneratingAvatar(false); }
  }

  return <StyleView projects={projects} isTouch={isTouch}
    onHome={() => router.push(routes.home)}
    onResumeProject={project => router.push(routes.release(project.id))}
    onDeleteProject={deleteProject}
    progress={progress} error={error || styleProjection?.error || ""}
    retryGeneration={canRetryGeneration ? () => {
      setCanRetryGeneration(false);
      setError("");
      setProgress("正在恢复生成任务…");
      setGenerationRestoreAttempt(attempt => attempt + 1);
    } : undefined}
    confirmedContent={styleProjection?.content ?? null}
    styleResumeId={styleResumeUnavailable ? null : styleResumeId}
    retryStyleResume={styleResumeId && error && !styleResumeUnavailable ? () => setStyleReadAttempt(attempt => attempt + 1) : undefined}
    selectedTemplate={selectedTemplate}
    photoDataUrl={photoDataUrl}
    photoName={photoName}
    generatingAvatar={generatingAvatar}
    pixelAvatarAvailability={pixelAvatarAvailability}
    onPhoto={onPhoto}
    onClearPhoto={clearPhoto}
    onSelectTemplate={id => { retrySave.current = null; setSelectedTemplate(id); }}
    retrySave={Boolean(retrySave.current)}
    onGenerate={() => void submit()}
  />;
}
