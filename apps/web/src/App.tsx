"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DesignConfig, JobRole } from "../../../packages/contracts/src/config";
import type { CurrentTemplateId } from "../../../packages/contracts/src/generation-request";
import type { ResumeDraftV2 } from "../../../packages/contracts/src/resume-draft";
import { projectConfirmedResumeV3, withConfirmedResume } from "../../../packages/contracts/src/resume-draft";
import { cleanStructuredResume } from "../../../packages/contracts/src/validation.mjs";
import type { GenerationStatus } from "./lib/generationApi";
import type { GitHubDeployment, Offer, OwnedProject } from "./lib/paymentApi";
import type { DeliveryAction } from "./components/BuilderExperience";
import type { BuilderAppPhase } from "./components/BuilderChrome";
import { ShowcasePage } from "./ShowcasePage";
import { BuilderExperience } from "./components/BuilderExperience";
import { GitHubPagesDialog } from "./components/GitHubPagesDialog";
import { inlineConfigImages } from "./lib/export";
import { githubPagesApi, paymentApi, submitAlipayForm } from "./lib/paymentApi";
import { publicationSnapshot, toPublishedConfig } from "./lib/publication";
import { generationApi } from "./lib/generationApi";
import { preparePortrait, preloadPortraitImage } from "./lib/portrait";
import { pixelAvatarUnavailableMessage, usePixelAvatarAvailability } from "./lib/usePixelAvatarAvailability";
import { resumeApi } from "./lib/resumeApi";
import { normalizeEditorLinks } from "./lib/resumeEdit";

// 用户没选风格时的默认模板：像素世界风（首页样例的默认模板由样例页自己决定，不跟随这里）
const DEFAULT_TEMPLATE_ID: CurrentTemplateId = "pixel-world-v1";
const agentStatusText = (status: GenerationStatus): string => status === "QUEUED"
  ? "作品已排队，等待 Agent 工作流…"
  : status === "CANCELLING" ? "正在取消任务；已发出的图像请求可能无法撤回。" : "Agent 工作流正在生成作品…";

function touchInput(): boolean {
  return typeof navigator !== "undefined" && (navigator.maxTouchPoints > 0 ||
    (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches) || false);
}

function hasExplicitHomeTarget(): boolean {
  const hash = window.location.hash;
  // 首页现存分区锚点：带锚点进入时不打断用户去恢复未完成的生成
  return hash.startsWith("#share=") || /^#(?:intro|features|design|check|tips)$/.test(hash);
}

function shareToken(): string | null {
  if (typeof window === "undefined") return null;
  const match = /^#share=([A-Za-z0-9_-]{43})$/.exec(window.location.hash);
  return match?.[1] ?? null;
}


const isText = (value: unknown): value is string => typeof value === "string";
const isTextList = (value: unknown): boolean => Array.isArray(value) && value.every(isText);

function isRenderableConfig(value: DesignConfig | null | undefined): value is DesignConfig {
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

type ResultResume =
  | { key: string; status: "ready"; draft: ResumeDraftV2; saved: ResumeDraftV2 }
  | { key: string; status: "unavailable" }
  | { key: string; status: "failed"; message: string };

function isUnavailableResume(cause: unknown): boolean {
  const status = (cause as { status?: number } | null)?.status;
  return status === 404 || status === 410;
}

function resumeResultError(cause: unknown): string {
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

export default function App({ initialPhase = "landing", styleResumeId = null, paymentReturn = false }: {
  initialPhase?: BuilderAppPhase;
  styleResumeId?: string | null;
  paymentReturn?: boolean;
}) {
  const [shareView, setShareView] = useState<{ requested: boolean; config: DesignConfig | null; loading: boolean }>({ requested: false, config: null, loading: false });
  const [restoredDelivery, setRestoredDelivery] = useState(false);
  const [savedConfig, setSavedConfig] = useState<DesignConfig | null>(null);
  const [phase, setPhase] = useState<BuilderAppPhase>(paymentReturn ? "result" : initialPhase);
  const [restoringPayment, setRestoringPayment] = useState(paymentReturn);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [generationRestoreAttempt, setGenerationRestoreAttempt] = useState(0);
  const [canRetryGeneration, setCanRetryGeneration] = useState(false);
  const [agentDraft, setAgentDraft] = useState<ResumeDraftV2 | null>(null);
  const [styleReadAttempt, setStyleReadAttempt] = useState(0);
  const [styleResumeUnavailable, setStyleResumeUnavailable] = useState(false);
  // 风格页已不再让用户选展示方向：生成请求固定带默认方向（服务端要求必填且在白名单内）
  const role: JobRole = "frontend-creative-developer";
  const [selectedTemplate, setSelectedTemplate] = useState<CurrentTemplateId>(DEFAULT_TEMPLATE_ID);
  const [generated, setGenerated] = useState<DesignConfig | null>(null);
  const [resultResumeId, setResultResumeId] = useState<string | null>(null);
  const [resultResume, setResultResume] = useState<ResultResume | null>(null);
  const [resumeReadAttempt, setResumeReadAttempt] = useState(0);
  const [legacyContentEdited, setLegacyContentEdited] = useState(false);
  const [isTouch, setIsTouch] = useState(false);
  const [share, setShare] = useState<{ id: string; url: string; expiresAt: number | null; updated?: boolean } | null>(null);
  const [savedShares, setSavedShares] = useState<Array<{ id: string; url: string; expiresAt: number | null }>>([]);
  const [projects, setProjects] = useState<OwnedProject[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectRevision, setProjectRevision] = useState<number | null>(null);
  const [projectPaid, setProjectPaid] = useState(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [quotedAmountYuan, setQuotedAmountYuan] = useState<string | null>(null);
  const [paymentIntent, setPaymentIntent] = useState<DeliveryAction | null>(null);
  const [shareSnapshot, setShareSnapshot] = useState("");
  const [resultError, setResultError] = useState("");
  const [exporting, setExporting] = useState(false);
  const savingProject = useRef(false);
  const restoredTaskId = useRef<string | null>(null);
  const allowResultLeave = useRef(false);
  const [githubDialog, setGitHubDialog] = useState<{ paymentReturn: boolean; deployment: GitHubDeployment | null } | null>(null);
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState("");
  const pixelAvatarAvailability = usePixelAvatarAvailability();
  const [pixelArtwork, setPixelArtwork] = useState<NonNullable<DesignConfig["heroArtwork"]> | null>(null);
  const avatarRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => avatarRequest.current?.abort();
  }, []);
  useEffect(() => {
    if (phase !== "result" && phase !== "delivery") {
      avatarRequest.current?.abort();
      setPixelArtwork(null);
    }
  }, [phase]);
  const [generatingAvatar, setGeneratingAvatar] = useState(false);
  const generationVersion = useRef(0);
  const photoDataRef = useRef<string | null>(null);

  const editingResult = phase === "result" || phase === "delivery";
  const resultResumeKey = resultResumeId ? `${projectId ?? ""}:${resultResumeId}` : null;
  const resumeState = resultResumeKey && resultResume?.key === resultResumeKey ? resultResume : null;
  const sharedDraft = resumeState?.status === "ready" ? resumeState.draft : null;
  const linkedResume = resumeState?.status === "unavailable" ? null : resultResumeId;
  const pendingResume = Boolean(linkedResume && !resumeState);
  const draftDirty = Boolean(resumeState?.status === "ready" && resumeState.draft !== resumeState.saved);

  useEffect(() => {
    if (!editingResult || !resultResumeId || !resultResumeKey) return;
    let active = true;
    void resumeApi.read(resultResumeId).then(({ draft: stored }) => {
      if (active) setResultResume({ key: resultResumeKey, status: "ready", draft: stored, saved: stored });
    }).catch((cause: unknown) => {
      if (!active) return;
      setResultResume(isUnavailableResume(cause) ? { key: resultResumeKey, status: "unavailable" }
        : { key: resultResumeKey, status: "failed", message: resumeResultError(cause) });
    });
    return () => { active = false; };
  }, [editingResult, resultResumeId, resultResumeKey, resumeReadAttempt]);

  useEffect(() => {
    if (!editingResult || (!draftDirty && !legacyContentEdited)) return;
    const warn = (event: BeforeUnloadEvent) => { if (!allowResultLeave.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editingResult, draftDirty, legacyContentEdited]);

  const resultProjection = useMemo(() => {
    if (!sharedDraft || !generated) return null;
    try { return { config: withConfirmedResume(generated, normalizeEditorLinks(sharedDraft)), error: "" }; }
    catch (cause) { return { config: null, error: resumeResultError(cause) }; }
  }, [generated, sharedDraft]);
  const previewConfig = linkedResume ? resultProjection?.config ?? null : generated;
  const styleProjection = useMemo(() => {
    if (!styleResumeId || agentDraft?.resumeId !== styleResumeId) return null;
    try { return { content: projectConfirmedResumeV3(agentDraft), error: "" }; }
    catch (cause) { return { content: null, error: resumeResultError(cause) }; }
  }, [agentDraft, styleResumeId]);
  const previewProblem = pendingResume ? "正在读取简历草稿…"
    : resumeState?.status === "failed" ? resumeState.message : resultProjection?.error ?? "";

  useEffect(() => {
    if (initialPhase !== "landing" || paymentReturn || window.location.pathname.startsWith("/style/") ||
      hasExplicitHomeTarget() ||
      new URLSearchParams(window.location.search).has("github_deployment")) return;
    let active = true;
    const version = generationVersion.current;
    void generationApi.resumeGeneration((status) => {
      if (active && version === generationVersion.current && !hasExplicitHomeTarget()) setProgress(agentStatusText(status));
    }).then((result) => {
      if (!active || version !== generationVersion.current || hasExplicitHomeTarget()) return;
      if (!result) {
        if (generationRestoreAttempt > 0) {
          setProgress("");
          setError("无法找到需要恢复的生成任务。");
        }
        return;
      }
      if (!isRenderableConfig(result.config)) {
        if (result.restoredTaskId) generationApi.clearSavedGeneration(result.restoredTaskId);
        setProgress("");
        setError("恢复的作品配置不完整。");
        setPhase("result");
        return;
      }
      restoredTaskId.current = result.restoredTaskId ?? null;
      setProjectId(result.projectId ?? null);
      setProjectRevision(result.projectRevision ?? null);
      setProjectPaid(result.projectPaid ?? false);
      setGenerated({ ...result.config, ...(result.heroArtwork ? { heroArtwork: result.heroArtwork } : {}),
        ...(result.heroPhoto ? { heroPhoto: result.heroPhoto } : {}) } as DesignConfig);
      setResultResumeId(result.resumeId ?? null);
      setProgress("");
      setPhase("result");
    }).catch((cause) => {
      if (!active || version !== generationVersion.current || hasExplicitHomeTarget()) return;
      setProgress("");
      setError(cause instanceof Error ? cause.message : "恢复生成任务失败。");
      setCanRetryGeneration(generationApi.canResumeGeneration());
      setPhase("result");
    });
    return () => { active = false; };
  }, [generationRestoreAttempt, initialPhase, paymentReturn]);

  useEffect(() => {
    if (paymentReturn) return;
    let sequence = 0;
    const onHashChange = () => {
      const current = ++sequence;
      const token = shareToken();
      if (!window.location.hash.startsWith("#share=")) {
        setShareView({ requested: false, config: null, loading: false });
        return;
      }
      setShareView({ requested: true, config: null, loading: true });
      if (!token) {
        setShareView({ requested: true, config: null, loading: false });
        return;
      }
      void paymentApi.readShare(token).then((value) => {
        if (current === sequence) setShareView({ requested: true, config: value.config, loading: false });
      }).catch(() => {
        if (current === sequence) setShareView({ requested: true, config: null, loading: false });
      });
    };
    onHashChange();
    window.addEventListener("hashchange", onHashChange);
    return () => { sequence++; window.removeEventListener("hashchange", onHashChange); };
  }, [paymentReturn]);

  useEffect(() => {
    void paymentApi.offer().then(setOffer).catch(() => {});
    void paymentApi.projects().then(setProjects).catch(() => {});
  }, []);

  useEffect(() => {
    if (!paymentReturn) return;
    const id = new URLSearchParams(window.location.search).get("project_id");
    const returnUrl = id ? `/payment/return?project_id=${encodeURIComponent(id)}` : "/payment/return";
    if (window.location.pathname + window.location.search + window.location.hash !== returnUrl) {
      window.history.replaceState(null, "", returnUrl);
    }
    if (!id) {
      setError("支付返回缺少项目编号，请从我的项目重新打开作品。");
      setRestoringPayment(false);
      return;
    }
    let active = true;
    const version = generationVersion.current;
    const isCurrent = () => active && version === generationVersion.current;
    // StrictMode 会先清理首个 effect，再启动查单。
    void Promise.resolve().then(async () => {
      if (!isCurrent()) return;
      let project: OwnedProject;
      let queryError = "";
      try {
        project = await paymentApi.reconcile(id);
      } catch (cause) {
        if (!isCurrent()) return;
        queryError = cause instanceof Error ? cause.message : "支付状态查询失败，请稍后重试。";
        try {
          project = await paymentApi.project(id);
        } catch {
          if (!isCurrent()) return;
          setError(queryError);
          setRestoringPayment(false);
          return;
        }
      }
      if (!isCurrent()) return;
      setRestoringPayment(false);
      if (!isRenderableConfig(project.config)) {
        setError("支付返回的作品配置不完整，请从我的项目重新打开作品。");
        return;
      }
      setProjectId(id);
      setProjectRevision(project.revision);
      setProjectPaid(project.paid);
      setGenerated(project.config);
      setResultResumeId(project.resumeId ?? null);
      void paymentApi.projects().then(setProjects).catch(() => {});
      if (project.pendingAction === "github-pages") {
        setPhase("result");
        setGitHubDialog({ paymentReturn: true, deployment: null });
        if (queryError) setResultError(queryError);
        return;
      }
      setPaymentIntent(project.pendingAction);
      setRestoredDelivery(project.pendingAction === "share");
      setQuotedAmountYuan(project.pendingAmountFen ? (project.pendingAmountFen / 100).toFixed(2) : null);
      setPhase("delivery");
      if (queryError) {
        setResultError(`${queryError}。作品草稿已保留，请重试原操作。`);
        return;
      }
      if (!project.paid) {
        setResultError("付款尚未确认。作品草稿已保留，稍后可重试或再次查单。");
        return;
      }
      setExporting(true);
      try {
        if (project.pendingAction === "share") {
          const published = await paymentApi.completePaidShare(id);
          if (!isCurrent()) return;
          if (!published) {
            setRestoredDelivery(false);
            setPhase("result");
            return;
          }
          setShare({ id: published.token, url: published.url, expiresAt: published.expiresAt, updated: published.updated });
          setShareSnapshot(published.revision === project.revision ? publicationSnapshot(project.config) : "");
        } else if (project.pendingAction === "export") {
          const download = await paymentApi.export(id);
          if (isCurrent()) window.location.assign(download.url);
        }
      } catch (cause) {
        if (isCurrent()) setResultError(cause instanceof Error ? cause.message : "交付失败，请重试原操作。");
      } finally {
        if (isCurrent()) setExporting(false);
      }
    });
    return () => { active = false; };
  }, [paymentReturn]);

  useEffect(() => {
    if (paymentReturn) return;
    const id = new URLSearchParams(window.location.search).get("github_deployment");
    if (!id) return;
    let active = true;
    const version = generationVersion.current;
    void (async () => {
      try {
        const deployment = await githubPagesApi.status(id);
        const project = await paymentApi.project(deployment.projectId);
        if (!active || version !== generationVersion.current) return;
        if (!isRenderableConfig(project.config)) throw new Error("无法读取部署对应的作品。");
        setProjectId(project.id);
        setProjectRevision(project.revision);
        setProjectPaid(project.paid);
        setGenerated(project.config);
        setResultResumeId(project.resumeId ?? null);
        setPhase("result");
        setGitHubDialog({ paymentReturn: false, deployment });
      } catch (cause) {
        if (!active || version !== generationVersion.current) return;
        setPhase("result");
        setError(cause instanceof Error ? cause.message : "无法恢复 GitHub Pages 部署。");
      }
    })();
    return () => { active = false; };
  }, [paymentReturn]);

  useEffect(() => {
    if (!styleResumeId) return;
    let active = true;
    const version = generationVersion.current;
    setError("");
    setStyleResumeUnavailable(false);
    setProgress("正在读取已确认的简历草稿…");
    void resumeApi.read(styleResumeId).then(({ draft: nextDraft }) => {
      if (!active || version !== generationVersion.current) return;
      if (nextDraft.resumeId !== styleResumeId) throw new Error("读取到的简历与当前页面不一致，请重试。");
      setAgentDraft(nextDraft);
      setProgress("");
    }).catch((cause) => {
      if (!active || version !== generationVersion.current) return;
      const unavailable = isUnavailableResume(cause);
      setStyleResumeUnavailable(unavailable);
      setProgress("");
      setError(unavailable ? "简历草稿已过期或删除，请重新上传。" : resumeResultError(cause));
    });
    return () => { active = false; };
  }, [styleResumeId, styleReadAttempt]);

  useEffect(() => {
    setIsTouch(touchInput());
    const onTouch = () => setIsTouch(true);
    window.addEventListener("touchstart", onTouch, { passive: true, once: true });
    return () => window.removeEventListener("touchstart", onTouch);
  }, []);

  // 照片来自文件选择或拖放，input 的 value 由 AvatarPicker 自行清空
  const onPhoto = (file: File) => {
    setError("");
    setResultError("");
    const version = ++generationVersion.current;
    avatarRequest.current?.abort();
    photoDataRef.current = null;
    if (generatingAvatar) void generationApi.cancelSavedGeneration();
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
      if (phase === "result") setResultError(message);
      else setError(message);
      setProgress("");
    });
  };

  const clearPhoto = () => {
    generationVersion.current++;
    avatarRequest.current?.abort();
    setPixelArtwork(null);
    photoDataRef.current = null;
    if (generatingAvatar) void generationApi.cancelSavedGeneration();
    setPhotoDataUrl(null);
    setPhotoName("");
    setGeneratingAvatar(false);
    setProgress("");
    setResultError("");
  };

  const showResult = (config: DesignConfig) => {
    restoredTaskId.current = null;
    setResultResume(null);
    setLegacyContentEdited(false);
    setSavedConfig(null);
    setGenerated(config);
    setPixelArtwork(null);
    setShare(null);
    setShareSnapshot("");
    setResultError("");
    setPaymentIntent(null);
    setPhase("result");
    window.scrollTo({ top: 0, behavior: "instant" });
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
      setProjectId(result.projectId ?? null);
      setProjectRevision(result.projectRevision ?? null);
      setProjectPaid(result.projectPaid ?? false);
      setResultResumeId(result.resumeId ?? null);
      void paymentApi.projects().then(setProjects).catch(()=>{});
      const heroArtwork = (cyber && artwork) || result.heroArtwork;
      showResult({ ...result.config, ...(heroArtwork ? { heroArtwork } : {}),
        ...(result.heroPhoto ? { heroPhoto: result.heroPhoto } : {}) } as DesignConfig);
      if (artwork && !cyber) setPixelArtwork(artwork);
      if (avatarError) setResultError(avatarError);
    } catch (cause) {
      if (version !== generationVersion.current || avatarController?.signal.aborted) return;
      setError(cause instanceof Error ? cause.message : "作品生成失败，请重试。");
    } finally {
      if (avatarController && avatarRequest.current === avatarController) avatarRequest.current = null;
      if (version === generationVersion.current) {
        setProgress("");
        setGeneratingAvatar(false);
      }
    }
  };

  const editGenerated = (update: (current: DesignConfig) => DesignConfig) => {
    setGenerated((previous) => previous ? update(previous) : previous);
    setLegacyContentEdited(true);
    setResultError("");
  };

  const editResultDraft = (update: (current: ResumeDraftV2) => ResumeDraftV2) => {
    setResultResume(previous => previous?.status === "ready" && previous.key === resultResumeKey
      ? { ...previous, draft: update(previous.draft) } : previous);
    setResultError("");
  };

  const saveProject = async (): Promise<OwnedProject> => {
    if (!generated || !previewConfig) throw new Error(previewProblem || "请先生成作品。");
    if (savingProject.current) throw new Error("正在保存，请稍候。");
    if (projectId && projectRevision == null) throw new Error("请重新打开项目后再保存。");
    if (sharedDraft && (!projectId || projectRevision == null)) throw new Error("未找到简历对应的项目，请重新生成作品。");
    const version = generationVersion.current;
    const restoredId = restoredTaskId.current;
    savingProject.current = true;
    try {
      const selectedRole = pixelProjectSave(previewConfig, pixelArtwork);
      const published = toPublishedConfig(await inlineConfigImages(selectedRole.config));
      let project: OwnedProject;
      if (sharedDraft && projectId && projectRevision != null && resultResumeKey) {
        const resumeEdit = { revision: sharedDraft.revision, ...(draftDirty ? { draft: normalizeEditorLinks(sharedDraft) } : {}) };
        const result = selectedRole.pixelAvatarAssetId
          ? await paymentApi.saveResumeProject(projectId, published, projectRevision, resumeEdit, selectedRole.pixelAvatarAssetId)
          : await paymentApi.saveResumeProject(projectId, published, projectRevision, resumeEdit);
        if (version === generationVersion.current) {
          setResultResume({ key: resultResumeKey, status: "ready", draft: result.draft, saved: result.draft });
          setAgentDraft(result.draft);
        }
        project = result;
      } else {
        project = projectId && projectRevision != null
          ? selectedRole.pixelAvatarAssetId
            ? await paymentApi.updateProject(projectId, published, projectRevision, selectedRole.pixelAvatarAssetId)
            : await paymentApi.updateProject(projectId, published, projectRevision)
          : selectedRole.pixelAvatarAssetId
            ? await paymentApi.createProject(published, undefined, selectedRole.pixelAvatarAssetId)
            : await paymentApi.createProject(published);
        if (!projectId && restoredId) generationApi.clearSavedGeneration(restoredId);
      }
      if (!isRenderableConfig(project.config)) throw new Error("保存的作品配置不完整，请重试。");
      const persistedRole = "templateId" in project.config
        && project.config.templateId === "pixel-world-v1" && project.config.heroArtwork
        && /^data:image\/(?:png|webp);base64,/.test(project.config.heroArtwork.assetUrl);
      const expectsPixelRole = selectedRole.pixelAvatarAssetId || ("templateId" in published
        && published.templateId === "pixel-world-v1" && published.heroArtwork);
      if (expectsPixelRole && !persistedRole) throw new Error("个人像素头像未能保存，请重试。");
      if (version === generationVersion.current) {
        setProjectId(project.id);
        setProjectRevision(project.revision);
        setProjectPaid(project.paid);
        setResultResumeId(project.resumeId ?? null);
        setGenerated(project.config);
        if (persistedRole) setPixelArtwork(null);
        setSavedConfig(project.config);
        setLegacyContentEdited(false);
      }
      void paymentApi.projects().then(setProjects).catch(() => {});
      return project;
    } finally { savingProject.current = false; }
  };

  const saveDraft = async () => {
    if (!generated || exporting || savingProject.current) return false;
    const version = generationVersion.current;
    setExporting(true);
    setResultError("");
    try {
      await saveProject();
      return version === generationVersion.current;
    } catch (cause) {
      if (version === generationVersion.current) setResultError(resumeResultError(cause));
      return false;
    } finally {
      setExporting(false);
    }
  };

  const returnToStyle = async () => {
    if (exporting || savingProject.current || (linkedResume && !sharedDraft)) return;
    if ((draftDirty || legacyContentEdited) && !await saveDraft()) return;
    if (!linkedResume || styleResumeId !== linkedResume) {
      allowResultLeave.current = true;
      window.location.assign(linkedResume ? `/style/${encodeURIComponent(linkedResume)}` : "/upload");
      return;
    }
    const templateId = generated && "templateId" in generated ? generated.templateId : null;
    // 当前作品用的是哪个在用模板就带回哪个（含马卡龙，不能被默认值覆盖）；已退役的模板才回到默认值
    setSelectedTemplate(templateId === "cyber-creator-v1" || templateId === "pixel-world-v1" || templateId === "warm-macaron-v1" ? templateId : DEFAULT_TEMPLATE_ID);
    if (sharedDraft && !draftDirty) setAgentDraft(sharedDraft);
    setError("");
    setPhase("quiz");
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  const syncShares = async (id: string) => {
    const links = await paymentApi.shares(id);
    setSavedShares(links.map((link) => ({
      id: link.token,
      url: `${window.location.origin}/#share=${link.token}`,
      expiresAt: link.expires_at
    })));
  };

  const deliver = async (id: string, action: DeliveryAction, config: DesignConfig) => {
    if (action === "share") {
      const next = await paymentApi.publish(id);
      setShare({
        id: next.token,
        url: next.url.startsWith("http") ? next.url : `${window.location.origin}/#share=${next.token}`,
        expiresAt: next.expiresAt, updated: next.updated
      });
      setShareSnapshot(publicationSnapshot(config));
      await syncShares(id);
    } else {
      let pixelAvatarAssetId: string | undefined;
      if ("templateId" in config && config.templateId === "pixel-world-v1" && config.heroArtwork
        && !config.heroArtwork.assetUrl.startsWith("data:image/")) {
        pixelAvatarAssetId = /^\/api\/hero-assets\/([a-f0-9-]{36})$/i.exec(config.heroArtwork.assetUrl)?.[1];
        if (!pixelAvatarAssetId) throw new Error("个人像素头像无法导出，请重新生成后重试。");
      }
      const download = pixelAvatarAssetId ? await paymentApi.export(id, pixelAvatarAssetId) : await paymentApi.export(id);
      const response = await fetch(download.url, { credentials: "same-origin" });
      if (!response.ok) throw new Error("导出文件生成失败，请重试。");
      const url = URL.createObjectURL(await response.blob());
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = "buildurprofile-site.html";
        document.body.append(link);
        link.click();
        link.remove();
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
    }
  };

  const requestDelivery = async (action: DeliveryAction, confirmed = false) => {
    if (!generated || exporting) return;
    if (action === "share") {
      setPaymentIntent(action);
      if (!confirmed) setRestoredDelivery(false);
      setPhase("delivery");
      if (!confirmed) return;
    }
    setExporting(true);
    setResultError("");
    try {
      const project = await saveProject();
      if (action === "export") {
        await deliver(project.id, action, project.config);
        return;
      }
      const checked = !project.paid && project.pendingAmountFen ? await paymentApi.reconcile(project.id) : project;
      setProjectPaid(checked.paid);
      if (checked.paid) {
        await deliver(project.id, action, project.config);
      } else {
        const currentOffer = await paymentApi.offer();
        setOffer(currentOffer);
        setQuotedAmountYuan(checked.pendingAmountFen ? (checked.pendingAmountFen / 100).toFixed(2) : currentOffer.priceYuan);
      }
    } catch (cause) {
      setResultError(resumeResultError(cause));
    } finally {
      setExporting(false);
    }
  };

  const startPayment = async () => {
    if (!projectId || !paymentIntent || exporting) return;
    setExporting(true);
    setResultError("");
    try {
      const project = await saveProject();
      const result = await paymentApi.checkout(project.id, paymentIntent);
      if (result.alreadyPaid) {
        setProjectPaid(true);
        await deliver(project.id, paymentIntent, project.config);
      } else {
        if (result.amountYuan !== quotedAmountYuan) {
          setQuotedAmountYuan(result.amountYuan ?? null);
          throw new Error("订单金额已更新，请确认当前价格后重试。");
        }
        if (!result.paymentHtml) throw new Error("支付宝支付表单缺失。");
        if (!offer?.mode) throw new Error("支付宝支付环境未配置。");
        submitAlipayForm(result.paymentHtml, offer.mode);
      }
    } catch (cause) {
      setResultError(cause instanceof Error ? cause.message : "启动支付失败，请重试。");
    } finally {
      setExporting(false);
    }
  };

  const checkEntitlement = async () => {
    if (!generated || !paymentIntent || exporting) return;
    setExporting(true);
    setResultError("");
    try {
      const project = await saveProject();
      const checked = await paymentApi.reconcile(project.id);
      setProjectId(checked.id);
      setProjectPaid(checked.paid);
      const currentOffer = await paymentApi.offer();
      setOffer(currentOffer);
      setQuotedAmountYuan(checked.pendingAmountFen ? (checked.pendingAmountFen / 100).toFixed(2) : currentOffer.priceYuan);
      if (!checked.paid) {
        setResultError("尚未检测到当前项目的有效权益，请先完成支付。");
        return;
      }
      await deliver(checked.id, paymentIntent, checked.config);
    } catch (cause) {
      setResultError(cause instanceof Error ? cause.message : "权益检查失败，请重试。");
    } finally {
      setExporting(false);
    }
  };

  const resumeProject = (project: OwnedProject) => {
    if (!isRenderableConfig(project.config)) {
      setError("该项目的作品配置不完整，无法继续编辑。");
      if (phase === "landing") {
        generationVersion.current++;
        setGenerated(null);
        setPhase("result");
      }
      return;
    }
    generationVersion.current++;
    if (paymentReturn && window.location.pathname === "/payment/return") window.history.replaceState(null, "", "/");
    setRestoringPayment(false);
    if (paymentReturn) setExporting(false);
    avatarRequest.current?.abort();
    restoredTaskId.current = null;
    setGeneratingAvatar(false);
    setPixelArtwork(null);
    if (generatingAvatar) void generationApi.cancelSavedGeneration();
    if (project.id !== projectId) setAgentDraft(null);
    setProgress("");
    setError("");
    setResultError("");
    setProjectId(project.id);
    setProjectRevision(project.revision);
    setProjectPaid(project.paid);
    setGenerated(project.config);
    setResultResume(null);
    setResumeReadAttempt(attempt => attempt + 1);
    setLegacyContentEdited(false);
    setSavedConfig(project.resumeId ? null : project.config);
    setRestoredDelivery(false);
    setResultResumeId(project.resumeId ?? null);
    setPaymentIntent(null);
    setShare(null);
    setShareSnapshot("");
    setPhase("result");
    void syncShares(project.id).catch(() => {});
    void paymentApi.projects().then(setProjects).catch(() => {});
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  const deleteProject = async (project: OwnedProject) => {
    await paymentApi.deleteProject(project.id);
    setProjects((previous) => previous.filter((item) => item.id !== project.id));
    if (projectId !== project.id) return;
    generationVersion.current++;
    if (paymentReturn && window.location.pathname === "/payment/return") window.history.replaceState(null, "", "/");
    if (paymentReturn) setExporting(false);
    restoredTaskId.current = null;
    photoDataRef.current = null;
    setAgentDraft(null);
    setSelectedTemplate(DEFAULT_TEMPLATE_ID);
    setPhotoDataUrl(null);
    setPhotoName("");
    setGenerated(null);
    setResultResumeId(null);
    setProjectId(null);
    setProjectRevision(null);
    setProjectPaid(false);
    setShare(null);
    setSavedShares([]);
    setShareSnapshot("");
    setPaymentIntent(null);
    setProgress("");
    setError("");
    setResultError("");
    setPhase("landing");
  };

  const removeShare = async () => {
    if (!share || !projectId) return;
    try {
      await paymentApi.revoke(projectId, share.id);
      setShare(null);
      setShareSnapshot("");
      await syncShares(projectId);
      setResultError("");
    } catch (cause) {
      setResultError(cause instanceof Error ? cause.message : "撤销分享链接失败，请重试。");
    }
  };

  const copyShare = async () => {
    if (!share || !projectId) return;
    try {
      const [project, links] = await Promise.all([paymentApi.project(projectId), paymentApi.shares(projectId)]);
      if (!project.paid || !links.some((link) => link.token === share.id)) {
        setShare(null);
        throw new Error("当前分享链接已失效，请重新发布。");
      }
      if (!navigator.clipboard?.writeText) throw new Error("当前浏览器无法自动复制，请选中链接手动复制。");
      await navigator.clipboard.writeText(share.url);
      setResultError("");
    } catch (cause) {
      setResultError(cause instanceof Error ? cause.message : "复制失败，请选中链接手动复制。");
    }
  };

  const removeSavedShare = async (id: string) => {
    if (!projectId) return;
    try {
      await paymentApi.revoke(projectId, id);
      await syncShares(projectId);
      if (share?.id === id) {
        setShare(null);
        setShareSnapshot("");
      }
      setError("");
      setResultError("");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "撤销分享链接失败，请重试。";
      setError(message);
      setResultError(message);
    }
  };

  if (shareView.requested) {
    if (shareView.loading) return <div className="share-unavailable proof-share-unavailable"><p>正在读取分享作品…</p></div>;
    if (shareView.config) return <ShowcasePage config={shareView.config} resolveResumeImage={id=>`/api/shares/${encodeURIComponent(shareToken() ?? "")}/media/${encodeURIComponent(id)}`} preserveShareHash touchDowngraded={isTouch} />;
    return <div className="share-unavailable proof-share-unavailable">
      <div className="builder-brand"><span>b<span>u</span>.</span><strong>BUILD YOUR PROFILE</strong></div>
      <h1>分享链接已失效</h1>
      <p>该链接已失效，作品可能已被撤销分享或删除。</p>
      <button className="proof-button proof-button--primary" onClick={() => {
        window.history.replaceState(null, "", "/");
        setShareView({ requested: false, config: null, loading: false });
        setPhase("landing");
      }}>返回生成器 →</button>
    </div>;
  }

  return <BuilderExperience
    phase={phase}
    restoringPayment={restoringPayment}
    progress={progress}
    error={error || (phase === "quiz" ? styleProjection?.error ?? "" : "")}
    retryGeneration={canRetryGeneration ? () => {
      setCanRetryGeneration(false);
      setError("");
      setProgress("正在恢复生成任务…");
      setGenerationRestoreAttempt(attempt => attempt + 1);
    } : undefined}
    confirmedContent={styleProjection?.content ?? null}
    styleResumeId={styleResumeUnavailable ? null : styleResumeId}
    retryStyleResume={styleResumeId && error && !styleResumeUnavailable ? () => setStyleReadAttempt(attempt => attempt + 1) : undefined}
    resultResumeId={linkedResume}
    sharedDraft={sharedDraft}
    previewConfig={previewConfig}
    previewProblem={previewProblem}
    resumeUnavailable={resumeState?.status === "unavailable"}
    resultHasUnsavedChanges={draftDirty || legacyContentEdited}
    previewLoading={pendingResume}
    retryReadResume={resumeState?.status === "failed" ? () => {
      setResultResume(null);
      setResumeReadAttempt(attempt => attempt + 1);
    } : undefined}
    selectedTemplate={selectedTemplate}
    generated={generated}
    projectId={projectId}
    projectPaid={projectPaid}
    isTouch={isTouch}
    share={share}
    savedShares={savedShares}
    projects={projects}
    offer={offer}
    quotedAmountYuan={quotedAmountYuan}
    paymentIntent={paymentIntent}
    restoredDelivery={restoredDelivery}
    draftSaved={Boolean(generated && generated === savedConfig && !draftDirty)}
    shareSnapshot={shareSnapshot}
    resultError={resultError}
    exporting={exporting}
    photoDataUrl={photoDataUrl}
    photoName={photoName}
    generatingAvatar={generatingAvatar}
    pixelAvatarAvailability={pixelAvatarAvailability}
    pixelArtwork={pixelArtwork ?? null}
    onPhaseChange={next => {
      // 用户主动查看样例后，迟到的生成恢复结果不能覆盖当前页面。
      if (next === "mock") generationVersion.current++;
      setPhase(next);
    }}
    onPhoto={onPhoto}
    onClearPhoto={clearPhoto}
    onSelectTemplate={setSelectedTemplate}
    onGenerate={() => void generate()}
    onEditResultDraft={editResultDraft}
    onEditGenerated={editGenerated}
    onSaveDraft={() => void saveDraft()}
    onRequestDelivery={(action) => void requestDelivery(action)}
    onGitHubPages={offer?.githubPagesEnabled ? () => setGitHubDialog({ paymentReturn: false, deployment: null }) : undefined}
    githubPagesDialog={githubDialog && generated && <GitHubPagesDialog
      projectId={projectId} paid={projectPaid} offer={offer} pixel={"templateId" in generated && generated.templateId === "pixel-world-v1"}
      paymentReturn={githubDialog.paymentReturn} initialDeployment={githubDialog.deployment}
      saveProject={saveProject} onPaid={() => setProjectPaid(true)} onClose={() => {
        if (new URLSearchParams(window.location.search).has("github_deployment")) {
          window.history.replaceState(null, "", "/#work");
        }
        setGitHubDialog(null);
      }} />}
    onConfirmPublish={() => void requestDelivery("share", true)}
    onStartPayment={() => void startPayment()}
    onCheckEntitlement={() => void checkEntitlement()}
    onResumeProject={resumeProject}
    onDeleteProject={deleteProject}
    onCopyShare={() => void copyShare()}
    onRemoveShare={() => void removeShare()}
    onRemoveSavedShare={(id) => void removeSavedShare(id)}
    onRestartQuiz={() => void returnToStyle()}
  />;
}
