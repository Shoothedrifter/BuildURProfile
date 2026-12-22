import type { DesignConfig } from "../../../../packages/contracts/src/config";
import type { ResumeDraftV2 } from "../../../../packages/contracts/src/resume-draft";
import { csrfToken } from "./sessionApi";

export type OwnedProject = { id: string; resumeId?: string; config: DesignConfig; revision: number; paid: boolean; pendingAction: "share" | "export" | "github-pages" | null; pendingAmountFen: number | null };
export type Offer = { configured: boolean; mode: "sandbox" | "production" | null; configurationError?: string | null; priceFen: number | null; priceYuan: string | null; service: string; shareDays: number | null; githubPagesEnabled?: boolean };
export type PublishedShare = { token: string; url: string; expiresAt: number | null; updated?: boolean };

async function request<T>(path: string, method = "GET", body?: unknown, refreshSession = false): Promise<T> {
  const csrf = await csrfToken(refreshSession);
  const response = await fetch(path, {
    method, credentials: "same-origin",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(method === "GET" ? {} : { "x-csrf-token": csrf }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { error?: string };
    throw Object.assign(new Error(data.error ?? `请求失败（${response.status}）。`), { status: response.status });
  }
  return response.json() as Promise<T>;
}

export const paymentApi = {
  offer: () => request<Offer>("/api/offer"),
  projects: () => request<OwnedProject[]>("/api/projects"),
  project: (id: string) => request<OwnedProject>(`/api/projects/${encodeURIComponent(id)}`),
  createProject: (config: DesignConfig, resumeId?: string, pixelAvatarAssetId?: string) => request<OwnedProject>("/api/projects", "POST",
    { config, resumeId, ...(pixelAvatarAssetId === undefined ? {} : { pixelAvatarAssetId }) }),
  updateProject: (id: string, config: DesignConfig, revision: number, pixelAvatarAssetId?: string) => request<OwnedProject>(`/api/projects/${encodeURIComponent(id)}`, "PUT",
    { config, revision, ...(pixelAvatarAssetId === undefined ? {} : { pixelAvatarAssetId }) }),
  saveResumeProject: (id: string, config: DesignConfig, revision: number, resumeEdit: { revision: number; draft?: ResumeDraftV2 }, pixelAvatarAssetId?: string) =>
    request<OwnedProject & { draft: ResumeDraftV2 }>(`/api/projects/${encodeURIComponent(id)}`, "PUT",
      { config, revision, resumeEdit, ...(pixelAvatarAssetId === undefined ? {} : { pixelAvatarAssetId }) }),
  showRecoveryId: (id: string) => request<{ recoveryId: string }>(`/api/projects/${encodeURIComponent(id)}/recovery-id`, "POST"),
  // The old Cookie can disappear without the current tab being reloaded.
  restoreProject: (recoveryId: string) => request<OwnedProject>("/api/projects/restore", "POST", { recoveryId }, true),
  deleteProject: (id: string) => request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, "DELETE"),
  checkout: (id: string, action: "share" | "export" | "github-pages") => request<{ alreadyPaid: boolean; paymentHtml?: string; amountYuan?: string }>(
    `/api/projects/${encodeURIComponent(id)}/checkout`, "POST", { action }),
  reconcile: (id: string) => request<OwnedProject>(`/api/projects/${encodeURIComponent(id)}/reconcile`, "POST"),
  publish: (id: string) => request<PublishedShare>(`/api/projects/${encodeURIComponent(id)}/publish`, "POST"),
  completePaidShare: (id: string) => request<(PublishedShare & { revision: number }) | null>(
    `/api/projects/${encodeURIComponent(id)}/publish?afterPayment=1`, "POST"),
  shares: (id: string) => request<Array<{ token: string; expires_at: number | null }>>(`/api/projects/${encodeURIComponent(id)}/shares`),
  revoke: (id: string, token: string) => request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/shares/${encodeURIComponent(token)}`, "DELETE"),
  export: (id: string, pixelAvatarAssetId?: string) => request<{ url: string; expiresAt: number }>(
    `/api/projects/${encodeURIComponent(id)}/export${pixelAvatarAssetId ? `?pixelAvatarAssetId=${encodeURIComponent(pixelAvatarAssetId)}` : ""}`, "POST"),
  readShare: (token: string) => request<{ config: DesignConfig; expiresAt: number | null }>(`/api/shares/${encodeURIComponent(token)}`)
};

export type GitHubDeployment = {
  id: string; projectId: string; repo: string; revision: number;
  stage: "authorizing" | "uploading" | "building" | "waiting" | "failed" | "published";
  error: string | null; siteUrl: string | null; repoUrl: string | null;
};

export const githubPagesApi = {
  list: (projectId: string) => request<GitHubDeployment[]>(`/api/projects/${encodeURIComponent(projectId)}/github-pages`),
  status: (id: string) => request<GitHubDeployment>(`/api/github-pages/${encodeURIComponent(id)}`),
  start: (projectId: string, input: { revision: number; repo: string; confirmed: boolean; deploymentId?: string }) =>
    request<{ deployment: GitHubDeployment; authorizationUrl: string | null }>(
      `/api/projects/${encodeURIComponent(projectId)}/github-pages`, "POST", input)
};

/** Submit only the official SDK generated form, never arbitrary script from an API response. */
export function submitAlipayForm(html: string, mode: "sandbox" | "production"): void {
  const template = document.createElement("template");
  template.innerHTML = html;
  const form = template.content.querySelector("form");
  if (!form) throw new Error("支付宝支付表单缺失。");
  const action = new URL(form.action);
  const host = mode === "sandbox" ? "openapi-sandbox.dl.alipaydev.com" : "openapi.alipay.com";
  if (form.method.toLowerCase() !== "post" || action.protocol !== "https:" || action.hostname !== host) {
    throw new Error("支付宝收银台地址无效。");
  }
  document.body.append(form);
  form.submit();
}
