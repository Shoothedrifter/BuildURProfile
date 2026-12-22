import type { DesignConfig, DesignConfigV4, HeroPhoto } from "../../../../packages/contracts/src/config";
import { validateResumeGenerationRequest, type ResumeGenerationRequest } from '../../../../packages/contracts/src/generation-request';
import { toPublishedConfig } from "./publication";
import { CYBER_AVATAR_STYLE_ID, PIXEL_AVATAR_STYLE_ID } from "../../../../packages/skills/src/avatar-catalog";
import { csrfToken } from "./sessionApi";

export type HeroArtwork = NonNullable<DesignConfig["heroArtwork"]>;
export type ResumeGenerationInput = Pick<ResumeGenerationRequest, 'resumeId' | 'revision' | 'role' | 'templateId'>;
export type GenerationResult = { projectId?: string; projectRevision?: number; projectPaid?: boolean; resumeId?: string; restoredTaskId?: string; config: DesignConfig; heroArtwork?: HeroArtwork; heroPhoto?: HeroPhoto };
export type GenerationStatus = "QUEUED" | "RUNNING" | "CANCELLING";
// Retain the old key so a task started before this migration can still be restored.
const savedTaskKey = "burp-avatar-task";

const taskKey = (resumeId?: string) => resumeId ? "burp-base-task:" + resumeId : savedTaskKey;
// Each route owns its polling loop. Leaving stops observation, not the server task.
const observers = new Map<string, symbol>();
function observe(key: string) {
  const observer = Symbol();
  observers.set(key, observer);
  return observer;
}
let generationEpoch = 0;
function requireCurrent(epoch: number): void {
  if (epoch !== generationEpoch) throw new Error("肖像任务已取消。");
}
async function request<T>(path: string, body?: unknown): Promise<T> {
  const csrf = await csrfToken();
  const response = await fetch(path, { method: body === undefined ? "GET" : "POST", credentials: "same-origin",
    headers: body === undefined ? {} : { "content-type": "application/json", "x-csrf-token": csrf },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { error?: string; errorCode?: string };
    throw Object.assign(new Error(data.error ?? `请求失败（${response.status}）。`), { status: response.status, errorCode: data.errorCode });
  }
  return response.json() as Promise<T>;
}

async function retainTaskOrCancel(id: string, epoch: number, key: string, observer: symbol): Promise<void> {
  if (epoch !== generationEpoch || (observers.has(key) && observers.get(key) !== observer)) {
    // The task may have been queued while the user switched input. Cancel it
    // before it can consume an image API call.
    await request(`/api/generations/${encodeURIComponent(id)}/cancel`, {}).catch(() => {});
    throw new Error("肖像任务已取消。");
  }
  sessionStorage.setItem(key, id);
}

type GenerationTask = { projectId?: string; resumeId?: string; status: string; error?: string; heroArtwork?: HeroArtwork; config?: DesignConfig };
async function waitForTask(id: string, epoch: number, onStatus?: (status: GenerationStatus) => void, signal?: AbortSignal, key = savedTaskKey, observer?: symbol): Promise<GenerationResult> {
  const assertCurrent = () => {
    if (observer && observers.get(key) !== observer) throw new Error("已停止查询该作品。");
    if (signal) signal.throwIfAborted();
    else requireCurrent(epoch);
  };
  const forgetTask = () => {
    if (!signal && sessionStorage.getItem(key) === id) sessionStorage.removeItem(key);
  };
  // Local image generation may legitimately take longer than five minutes on Apple Silicon.
  const deadline = Date.now() + 35 * 60 * 1000;
  while (Date.now() < deadline) {
    assertCurrent();
    const current = await request<GenerationTask>(`/api/generations/${encodeURIComponent(id)}`).catch((cause: unknown) => {
      if ([404, 410].includes((cause as { status?: number })?.status ?? 0)) forgetTask();
      throw cause;
    });
    assertCurrent();
    if (current.status === "SUCCEEDED") {
      if (!current.config) { forgetTask(); throw new Error("生成任务缺少作品配置，请重新生成。"); }
      // 暖调马卡龙直出照片由服务端并入任务配置；这里统一转为兄弟字段，与 heroArtwork 同构。
      const heroPhoto = (current.config as DesignConfigV4).heroPhoto;
      if (heroPhoto) delete (current.config as { heroPhoto?: HeroPhoto }).heroPhoto;
      if (current.projectId) {
        const project = await request<{ id: string; revision: number; resumeId?: string; config: DesignConfig; paid: boolean }>(`/api/projects/${encodeURIComponent(current.projectId)}`).catch((cause: unknown) => {
          if ([404, 410].includes((cause as { status?: number })?.status ?? 0)) forgetTask();
          throw cause;
        });
        assertCurrent();
        forgetTask();
        return { config: project.config, projectId: project.id, projectRevision: project.revision, projectPaid: project.paid,
          ...(project.resumeId ? { resumeId: project.resumeId } : {}) };
      }
      return { config: current.config, ...(current.resumeId ? { resumeId: current.resumeId } : {}),
        ...(current.heroArtwork ? { heroArtwork: current.heroArtwork } : {}), ...(heroPhoto ? { heroPhoto } : {}) };
    }
    if (current.status === "FAILED" || current.status === "EXPIRED" || current.status === "CANCELLED") {
      forgetTask();
      throw new Error(current.status === "CANCELLED" ? "作品生成已取消。" : current.error ?? "作品生成失败，请重试。");
    }
    if (current.status === "QUEUED" || current.status === "RUNNING" || current.status === "CANCELLING") onStatus?.(current.status);
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  throw new Error(signal ? "头像生成超时，请重试。" : "生成仍在进行；刷新页面后会继续查询任务。");
}

export const generationApi = {
  stopPolling(resumeId?: string) { observers.delete(taskKey(resumeId)); },
  canResumeGeneration(resumeId?: string): boolean { return Boolean(sessionStorage.getItem(taskKey(resumeId))); },
  async pixelAvatarEnabled(): Promise<boolean> {
    const data = await request<{ styles: { id: string }[] }>("/api/avatar-styles");
    return data.styles.some(style => style.id === PIXEL_AVATAR_STYLE_ID);
  },
  async generateAvatar(dataUrl: string, config: DesignConfig, signal: AbortSignal): Promise<HeroArtwork> {
    const cyber = "templateId" in config && config.templateId === "cyber-creator-v1";
    const styleId = cyber ? CYBER_AVATAR_STYLE_ID : PIXEL_AVATAR_STYLE_ID;
    signal.throwIfAborted();
    const portrait = await request<{ id: string }>("/api/portraits", { dataUrl });
    signal.throwIfAborted();
    // Public download attachments stay with the Web project, never the avatar task.
    const { heroArtwork: _oldArtwork, publicResume: _publicResume, ...baseConfig } = config;
    const task = await request<{ id: string }>("/api/generations", { portraitAssetId: portrait.id, ...(cyber ? { styleId } : {}),
      idempotencyKey: crypto.randomUUID(), config: toPublishedConfig(baseConfig) });
    const cancel = () => request(`/api/generations/${encodeURIComponent(task.id)}/cancel`, {}).catch(() => {});
    if (signal.aborted) {
      await cancel();
      signal.throwIfAborted();
    }
    const cancelOnAbort = () => { void cancel(); };
    signal.addEventListener("abort", cancelOnAbort, { once: true });
    try {
      const result = await waitForTask(task.id, generationEpoch, undefined, signal);
      if (result.heroArtwork?.styleId !== styleId) throw new Error(cyber ? "生成任务缺少赛博头像，请重试。" : "生成任务缺少像素头像，请重试。");
      return result.heroArtwork;
    } catch (error) {
      if (!signal.aborted) await cancel();
      throw error;
    } finally {
      signal.removeEventListener("abort", cancelOnAbort);
    }
  },
  async generatePortfolio(brief: ResumeGenerationInput, portrait?: { dataUrl: string },
    onStatus?: (status: GenerationStatus) => void): Promise<GenerationResult> {
    const epoch = generationEpoch;
    const input = validateResumeGenerationRequest({ ...brief, idempotencyKey: crypto.randomUUID() });
    const key = taskKey(input.resumeId);
    const observer = observe(key);
    let photoAssetId: string | null = null;
    if (portrait) {
      if (input.templateId !== "warm-macaron-v1") throw new Error("原图直出仅支持暖调马卡龙模板。");
      const uploaded = await request<{ id: string }>("/api/portraits", { dataUrl: portrait.dataUrl });
      requireCurrent(epoch);
      photoAssetId = uploaded.id;
    }
    const task = await request<{ id: string }>("/api/generations", {
      ...input, portraitAssetId: null, ...(photoAssetId ? { photoAssetId } : {})
    });
    await retainTaskOrCancel(task.id, epoch, key, observer);
    return waitForTask(task.id, epoch, onStatus, undefined, key, observer);
  },
  async resumeGeneration(onStatus?: (status: GenerationStatus) => void, resumeId?: string): Promise<GenerationResult | null> {
    const id = sessionStorage.getItem(taskKey(resumeId));
    if (!id) return null;
    const result = await waitForTask(id, generationEpoch, onStatus, undefined, taskKey(resumeId), observe(taskKey(resumeId)));
    return result.projectId ? result : { ...result, restoredTaskId: id };
  },
  async cancelSavedGeneration(resumeId?: string): Promise<{ status: string } | null> {
    const id = sessionStorage.getItem(taskKey(resumeId));
    if (!resumeId) generationEpoch++;
    observe(taskKey(resumeId));
    sessionStorage.removeItem(taskKey(resumeId));
    if (!id) return null;
    try { return await request<{ status: string }>(`/api/generations/${encodeURIComponent(id)}/cancel`, {}); }
    catch { return null; }
  },
  clearSavedGeneration(expectedId?: string): void {
    if (expectedId !== undefined && sessionStorage.getItem(savedTaskKey) !== expectedId) return;
    generationEpoch++; sessionStorage.removeItem(savedTaskKey);
  }
};
