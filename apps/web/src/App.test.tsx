import { pendingEdits } from "./useProjectList";
import type { GenerationResult } from "./lib/generationApi";
import type { OwnedProject } from "./lib/paymentApi";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesignConfig, DesignConfigV4 } from "../../../packages/contracts/src/config";
import { normalizeResumeDraft, projectConfirmedResumeV3, withConfirmedResume } from "../../../packages/contracts/src/resume-draft";
import { cleanConfig } from "../../../packages/contracts/src/validation.mjs";
import App from "./test/TestRouter";

import { ShowcasePage } from "./ShowcasePage";
import rawConfig from "./demo/config.json";
import legacyAgentFixture from "../../../packages/contracts/fixtures/agent-golden.v1.json";
import resumeDraftFixture from "../../../packages/contracts/fixtures/resume-draft.v1.json";
import resumeV2Fixture from "../../../packages/contracts/fixtures/resume-enrichment.v2.json";
import resumeV3Fixture from "../../../packages/contracts/fixtures/resume-enrichment.v3.json";
import { githubPagesApi, paymentApi } from "./lib/paymentApi";
import { generationApi } from "./lib/generationApi";
import { resumeApi } from "./lib/resumeApi";
import { preparePortrait, preloadPortraitImage } from "./lib/portrait";

vi.mock("./components/HomeEngagement", () => ({ HomeEngagement: () => null }));
vi.mock("./lib/generationApi", () => ({ generationApi: { stopPolling: vi.fn(), generatePortfolio: vi.fn(),
  generateAvatar: vi.fn(), pixelAvatarEnabled: vi.fn().mockResolvedValue(false),
  resumeGeneration: vi.fn().mockResolvedValue(null), clearSavedGeneration: vi.fn(),
  canResumeGeneration: vi.fn(),
  cancelSavedGeneration: vi.fn().mockResolvedValue(null) } }));
vi.mock("./lib/resumeApi", () => ({ resumeApi: { read: vi.fn(), imageUrl: (resumeId: string, imageId: string) => `/api/resumes/${resumeId}/images/${imageId}` } }));
vi.mock("./lib/portrait", () => ({ preparePortrait: vi.fn().mockResolvedValue("data:image/jpeg;base64,cG9ydHJhaXQ="),
  preloadPortraitImage: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./lib/paymentApi", () => ({
  githubPagesApi: { list: vi.fn().mockResolvedValue([]), status: vi.fn(), start: vi.fn() },
  paymentApi: {
    offer: vi.fn().mockResolvedValue({ configured: true, mode: "sandbox", priceFen: 199, priceYuan: "1.99", service: "正式托管分享与静态网站导出", shareDays: null }),
    projects: vi.fn().mockResolvedValue([]),
    readShare: vi.fn(),
    createProject: vi.fn().mockResolvedValue({ id: "project-1", config: null, revision: 1, paid: false, pendingAction: null }),
    project: vi.fn().mockResolvedValue({ id: "project-1", config: null, revision: 1, paid: false, pendingAction: null }),
    updateProject: vi.fn().mockResolvedValue({ id: "project-1", config: null, revision: 2, paid: false, pendingAction: null }),
    saveResumeProject: vi.fn(),
    showRecoveryId: vi.fn().mockResolvedValue({ recoveryId: "synthetic-recovery-id" }),
    restoreProject: vi.fn(),
    deleteProject: vi.fn().mockResolvedValue({ ok: true }),
    checkout: vi.fn().mockResolvedValue({ alreadyPaid: false, paymentHtml: "<form></form>" }),
    shares: vi.fn().mockResolvedValue([]),
    publish: vi.fn().mockResolvedValue({ token: "a".repeat(43), url: `http://localhost:3000/share/${"a".repeat(43)}`, expiresAt: null }),
    completePaidShare: vi.fn(),
    export: vi.fn().mockResolvedValue({ url: "/api/downloads/test", expiresAt: Date.now() + 1000 }),
    revoke: vi.fn().mockResolvedValue({ ok: true }),
    reconcile: vi.fn()
  },
  submitAlipayForm: vi.fn()
}));

const savedDraft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };

function renderStyle(draft = savedDraft) {
  window.history.replaceState(null, "", `/style/${draft.resumeId}`);
  vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: draft.revision, expiresAt: "2026-12-09T00:00:00Z" });
  return render(<App />, { reactStrictMode: true });
}

async function reachStyle() {
  renderStyle();
  await screen.findByRole("button", { name: /生成我的 Showcase/ });
}

async function restoreLegacyPreview(config = rawConfig as DesignConfig) {
  window.history.replaceState(null, "", "/release/project-1");
  vi.mocked(paymentApi.project).mockResolvedValue({ id: "project-1", config, revision: 1,
    paid: false, pendingAction: null, pendingAmountFen: null });
  render(<App />, { reactStrictMode: true });
  await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" });
}

async function reachPixelStyle() {
  window.history.replaceState(null, "", "/style/resume_synthetic");
  const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
  vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft, revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
  const config = { ...rawConfig, templateId: "pixel-world-v1", content: projectConfirmedResumeV3(draft) } as DesignConfigV4;
  vi.mocked(generationApi.generatePortfolio).mockResolvedValueOnce({ config });
  vi.mocked(generationApi.pixelAvatarEnabled).mockResolvedValue(true);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: /像素世界风/ }));
  return { config, input: await screen.findByLabelText("选择个人肖像照片") };
}

const pixelArtwork = { assetUrl: "/api/hero-assets/12345678-1234-1234-1234-123456789012", styleId: "pixel-halfbody-v1", alt: "个人像素头像" };

const scrollBoundLegacyConfig = {
  ...rawConfig,
  styleVector: { ...rawConfig.styleVector, S: 0.75 },
  marquee: { ...rawConfig.marquee, bindToScroll: true }
} as DesignConfig;

async function choosePixelPhoto(input: HTMLElement, name = "synthetic.png") {
  fireEvent.change(input, { target: { files: [new File(["photo"], name, { type: "image/png" })] } });
  await screen.findByText(name);
}

// Model the separate GET after navigation using the most recent successful write.
function latest<T>(mock: { settledResults: readonly { type: string; value?: unknown }[] }): T | undefined {
  const last = mock.settledResults.at(-1);
  return last?.type === "fulfilled" ? last.value as T : undefined;
}

function recoverTask() {
  vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, blob: async () => new Blob(["portrait"], { type: "image/png" }) } as Response);
  vi.mocked(generationApi.canResumeGeneration).mockReturnValue(true);
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "继续恢复历史生成任务" }));
}

beforeEach(() => {
  pendingEdits.clear();
  window.history.replaceState(null, "", "/");
  sessionStorage.clear();
  vi.stubGlobal("scrollTo", vi.fn());
  vi.mocked(generationApi.generatePortfolio).mockReset().mockImplementation(async (request) => {
    if (!request.templateId || request.resumeId !== savedDraft.resumeId || request.revision !== savedDraft.revision) {
      throw new Error("A current template and saved draft revision are required");
    }
    const config = {
      ...rawConfig,
      templateId: request.templateId,
      content: projectConfirmedResumeV3(savedDraft)
    } as DesignConfigV4;
    return { config, projectId: "project-1", projectRevision: 1, resumeId: savedDraft.resumeId };
  });
  vi.mocked(generationApi.generateAvatar).mockReset();
  vi.mocked(generationApi.pixelAvatarEnabled).mockReset().mockResolvedValue(false);
  vi.mocked(generationApi.resumeGeneration).mockReset().mockResolvedValue(null);
  vi.mocked(generationApi.canResumeGeneration).mockReset().mockReturnValue(false);
  vi.mocked(resumeApi.read).mockReset().mockRejectedValue(Object.assign(new Error("RESUME_NOT_FOUND"), { status: 404 }));
  vi.mocked(generationApi.clearSavedGeneration).mockClear();
  vi.mocked(generationApi.cancelSavedGeneration).mockClear();
  vi.mocked(preparePortrait).mockReset().mockResolvedValue("data:image/jpeg;base64,cG9ydHJhaXQ=");
  vi.mocked(preloadPortraitImage).mockReset().mockResolvedValue(undefined);
  vi.mocked(paymentApi.offer).mockReset().mockResolvedValue({
    configured: true, mode: "sandbox", priceFen: 199, priceYuan: "1.99",
    service: "正式托管分享与静态网站导出", shareDays: null
  });
  const project = { id: "project-1", config: rawConfig as DesignConfig, revision: 1, paid: false, pendingAction: null, pendingAmountFen: null };
  vi.mocked(paymentApi.createProject).mockReset().mockImplementation(async (config, resumeId, asset) =>
    ({ ...project, resumeId, config: asset ? { ...config, heroArtwork: { ...pixelArtwork, assetUrl: "data:image/png;base64,cGVyc29uYWw=" } } : config }));
  vi.mocked(paymentApi.project).mockReset().mockImplementation(async id => {
    const list = await paymentApi.projects().catch(() => []);
    const row = [paymentApi.reconcile, paymentApi.saveResumeProject, paymentApi.createProject]
      .map(api => latest<OwnedProject>(vi.mocked(api).mock)).find(value => value?.id === id);
    const result = latest<GenerationResult>(vi.mocked(generationApi.generatePortfolio).mock)
      ?? latest<GenerationResult>(vi.mocked(generationApi.resumeGeneration).mock);
    return row ?? list?.find(item => item.id === id) ?? (result?.projectId === id
      ? { ...project, id, config: result.config, revision: result.projectRevision ?? 1, resumeId: result.resumeId }
      : { ...project, id });
  });
  vi.mocked(paymentApi.updateProject).mockReset().mockImplementation(async (id, config) => ({ ...project, id, config, revision: 2 }));
  vi.mocked(paymentApi.saveResumeProject).mockReset().mockImplementation(async (id, config, revision, edit) => {
    const draft = edit.draft ?? normalizeResumeDraft(resumeDraftFixture);
    return { ...project, id, config, revision: revision + 1, resumeId: draft.resumeId,
      draft: { ...draft, revision: edit.revision + Number(Boolean(edit.draft)) } };
  });
  vi.mocked(paymentApi.checkout).mockClear();
  vi.mocked(paymentApi.projects).mockReset().mockResolvedValue([]);
  vi.mocked(paymentApi.deleteProject).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(paymentApi.reconcile).mockReset();
  vi.mocked(paymentApi.completePaidShare).mockReset().mockResolvedValue({
    token: "a".repeat(43), url: `http://localhost:3000/share/${"a".repeat(43)}`, expiresAt: null, revision: 1
  });
  vi.mocked(paymentApi.publish).mockClear();
  vi.mocked(paymentApi.export).mockClear();
});

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("showcase builder", () => {
  it.each(["payment", "deployment", "generation", "partial config"] as const)(
    "shows an actionable recovery error for a bad %s result", async (source) => {
      const badProject = { id: "broken-project", config: {} as DesignConfig, revision: 1, paid: true,
        pendingAction: "share" as const, pendingAmountFen: null };
      if (source === "payment") {
        window.history.replaceState(null, "", "/payment/return?project_id=broken-project");
        vi.mocked(paymentApi.reconcile).mockResolvedValueOnce(badProject);
      } else if (source === "deployment") {
        window.history.replaceState(null, "", "/?github_deployment=broken-deployment");
        vi.mocked(githubPagesApi.status).mockRejectedValueOnce(new Error("无法恢复部署"));
      } else {
        const config = source === "partial config" ? { ...rawConfig, content: {} } : {};
        vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({ config: config as DesignConfig });
      }
      if (source === "payment" || source === "deployment") render(<App />);
      else recoverTask();
      const error = await screen.findByRole("alert");
      expect(error).toHaveTextContent(/配置不完整|无法恢复部署/);
      expect(screen.getByRole("link", { name: /^(重新上传简历|返回首页)$/ })).toBeVisible();
      expect(screen.queryByLabelText("选择 PDF 简历")).not.toBeInTheDocument();
      expect(paymentApi.completePaidShare).not.toHaveBeenCalled();
      expect(paymentApi.publish).not.toHaveBeenCalled();
      expect(generationApi.cancelSavedGeneration).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["missing expertise headline", { ...rawConfig.content, expertise: { ...rawConfig.content.expertise, headline: undefined } }],
    ["null project item", { ...rawConfig.content, projects: [null] }],
    ["missing resume-v2 sections", { ...rawConfig.content, resume: { version: "resume-v2" } }],
    ["missing resume-v3 sections", { ...rawConfig.content, resume: { version: "resume-v3" } }]
  ] as const)("shows a recovery error for a historical config with %s", async (_name, content) => {
    vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({
      config: { ...rawConfig, content } as unknown as DesignConfig
    });
    recoverTask();
    expect(await screen.findByRole("alert")).toHaveTextContent("恢复的作品配置不完整");
    expect(screen.getByRole("link", { name: "重新上传简历" })).toHaveAttribute("href", "/upload");
    expect(screen.queryByTestId("showcase-page")).not.toBeInTheDocument();
  });

  it("restores an older preview with empty expertise copy and contact details", async () => {
    await restoreLegacyPreview({ ...rawConfig, content: {
      ...rawConfig.content,
      expertise: { ...rawConfig.content.expertise, headline: "", summary: "" },
      profile: { ...rawConfig.content.profile, email: "" }
    } } as DesignConfig);
    expect(await screen.findByRole("heading", { name: "Alex Morgan" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "技能与专长" })).toBeVisible();
  });

  it.each([
    ["resume-v1", legacyAgentFixture.input.content.resume, "Alex Morgan"],
    ["resume-v2", resumeV2Fixture, "合成用户"],
    ["resume-v3", resumeV3Fixture, "合成用户"]
  ] as const)("restores a valid %s preview", async (_version, resume, name) => {
    await restoreLegacyPreview({ ...rawConfig, content: { ...rawConfig.content, resume } } as DesignConfig);
    expect(screen.getByRole("heading", { name })).toBeVisible();
  });

  it("retries a temporarily unavailable historical task without starting another generation", async () => {
    sessionStorage.setItem("burp-avatar-task", "historical-task");
    vi.mocked(generationApi.canResumeGeneration).mockReturnValue(true);
    vi.mocked(generationApi.resumeGeneration).mockRejectedValueOnce(new Error("网络暂不可用"))
      .mockResolvedValueOnce({ config: rawConfig as DesignConfig });
    recoverTask();
    expect(await screen.findByRole("alert")).toHaveTextContent("网络暂不可用");
    fireEvent.click(screen.getByRole("button", { name: "重试恢复任务" }));
    expect(await screen.findByRole("heading", { name: "Alex Morgan" })).toBeVisible();
    expect(generationApi.resumeGeneration).toHaveBeenCalledTimes(2);
    expect(generationApi.generatePortfolio).not.toHaveBeenCalled();
    expect(generationApi.cancelSavedGeneration).not.toHaveBeenCalled();
  });

  it("keeps a StrictMode payment return isolated from an unrelated saved task", async () => {
    window.history.replaceState(null, "", "/payment/return?project_id=paid-project");
    sessionStorage.setItem("burp-avatar-task", "unrelated-task");
    vi.mocked(paymentApi.reconcile).mockResolvedValueOnce({
      id: "paid-project", config: rawConfig as DesignConfig, revision: 1,
      paid: true, pendingAction: "share", pendingAmountFen: null
    });
    vi.mocked(generationApi.resumeGeneration).mockResolvedValue({
      config: { ...rawConfig, content: {
        ...rawConfig.content, profile: { ...rawConfig.content.profile, name: "Unrelated task" }
      } } as DesignConfig
    });
    render(<App />, { reactStrictMode: true });
    await waitFor(() => expect(paymentApi.completePaidShare).toHaveBeenCalledWith("paid-project"));
    expect(generationApi.resumeGeneration).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "04 分享确认与发布" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Unrelated task" })).not.toBeInTheDocument();
  });

  it("keeps an older pending task active when opening a saved project", async () => {
    sessionStorage.setItem("burp-avatar-task", "historical-task");
    vi.mocked(generationApi.canResumeGeneration).mockReturnValue(true);
    vi.mocked(paymentApi.projects).mockResolvedValue([{
      id: "saved-project", config: rawConfig as DesignConfig, revision: 1,
      paid: false, pendingAction: null, pendingAmountFen: null
    }]);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "我的项目，共 1 个" }));
    fireEvent.click(screen.getByRole("button", { name: /继续编辑/ }));
    expect(generationApi.resumeGeneration).not.toHaveBeenCalled();
    expect(generationApi.cancelSavedGeneration).not.toHaveBeenCalled();
    expect(await screen.findByRole("heading", { name: "Alex Morgan" })).toBeVisible();
  });

  it("shows how to continue after a restored generation is cancelled", async () => {
    vi.mocked(generationApi.resumeGeneration).mockRejectedValueOnce(new Error("作品生成已取消。"));
    recoverTask();
    expect(await screen.findByRole("alert")).toHaveTextContent("作品生成已取消");
    expect(screen.getByRole("link", { name: "重新上传简历" })).toHaveAttribute("href", "/upload");
    expect(paymentApi.createProject).not.toHaveBeenCalled();
  });

  it("offers an upload for an unavailable project", async () => {
    window.history.replaceState(null, "", "/release/deleted");
    vi.mocked(paymentApi.project).mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 404 }));
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent("项目不存在");
    expect(screen.getByRole("link", { name: /重新上传简历/ })).toHaveAttribute("href", "/upload");
    expect(screen.queryByRole("button", { name: /生成我的 Showcase/ })).not.toBeInTheDocument();
    expect(generationApi.generatePortfolio).not.toHaveBeenCalled();
  });

  it("allows a temporary style read failure to be retried", async () => {
    const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    window.history.replaceState(null, "", `/style/${draft.resumeId}`);
    vi.mocked(resumeApi.read).mockRejectedValueOnce(new Error("网络暂不可用"))
      .mockResolvedValueOnce({ draft, revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent("网络暂不可用");
    fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
    expect(await screen.findByRole("button", { name: /生成我的 Showcase/ })).toBeEnabled();
  });

  it("backs out to upload when the draft on a style URL has expired", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    vi.mocked(resumeApi.read).mockRejectedValueOnce(Object.assign(new Error("RESUME_EXPIRED"), { status: 410 }));
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent("草稿已过期或删除");
    expect(screen.getByRole("link", { name: "重新上传简历" })).toHaveAttribute("href", "/upload");
    expect(screen.queryByRole("button", { name: "重试读取" })).not.toBeInTheDocument();
  });

  it("keeps a temporary linked-draft error retryable from the result preview", async () => {
    vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({
      config: rawConfig as DesignConfig, projectId: "project-1", projectRevision: 2, resumeId: savedDraft.resumeId
    });
    vi.mocked(resumeApi.read).mockRejectedValueOnce(new Error("网络暂不可用"))
      .mockResolvedValueOnce({ draft: savedDraft, revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    recoverTask();
    expect(await screen.findByRole("alert")).toHaveTextContent("网络暂不可用");
    fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
    expect(await screen.findByRole("textbox", { name: "姓名" })).toHaveValue("合成用户");
    expect(screen.getByRole("button", { name: "回到上一步" })).toBeEnabled();
  });

  it.each(["email", "phone"])("accepts a saved draft with only %s as contact", async contact => {
    const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    const identity = draft.sections.find(section => section.kind === "basicInfo")!.items[0];
    identity.facts = identity.facts.map(fact => ({ ...fact, included: fact.key === "name" || fact.key === contact,
      ...(fact.key === "phone" ? { value: "12345678" } : {}) }));
    renderStyle(draft);
    expect(await screen.findByRole("button", { name: /生成我的 Showcase/ })).toBeEnabled();
  });

  it.each(["name", "contact"])("requires the saved draft to have a %s", async missing => {
    const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    const identity = draft.sections.find(section => section.kind === "basicInfo")!.items[0];
    identity.facts = identity.facts.map(fact => ({ ...fact,
      included: missing === "name" ? fact.key === "email" : fact.key === "name" }));
    renderStyle(draft);
    expect(await screen.findByRole("alert")).toHaveTextContent("填写姓名，以及邮箱或电话");
    expect(screen.queryByRole("button", { name: /生成我的 Showcase/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "回到上一步" })).toHaveAttribute("href", "/editor/resume_synthetic");
  });

  it.each([404, 410])("keeps the saved preview when its linked resume returns %s", async status => {
    vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({
      config: rawConfig as DesignConfig, projectId: "historical-project", projectRevision: 2, resumeId: "unavailable-draft"
    });
    vi.mocked(resumeApi.read).mockRejectedValueOnce(Object.assign(new Error("Unavailable"), { status }));
    recoverTask();
    expect(await screen.findByTestId("showcase-page")).toBeInTheDocument();
    expect(screen.getByText(/简历草稿已过期或删除/)).toBeVisible();
    fireEvent.click(await screen.findByRole("tab", { name: "样式" }));
    expect(screen.getByRole("link", { name: /重新上传简历/ })).toHaveAttribute("href", "/upload");
    expect(paymentApi.createProject).not.toHaveBeenCalled();
  });

  it("restores the owning project and shows the public address after GitHub returns", async () => {
    const siteUrl = "https://test-owner.github.io/portfolio/";
    const id = "deployment-1";
    window.history.replaceState(null, "", `/?github_deployment=${id}#work`);
    vi.mocked(githubPagesApi.status).mockResolvedValue({ id, projectId: "project-1", repo: "portfolio", revision: 1,
      stage: "published", error: null, repoUrl: "https://github.com/test-owner/portfolio", siteUrl });
    vi.mocked(paymentApi.project).mockResolvedValueOnce({ id: "project-1", config: rawConfig as DesignConfig,
      revision: 1, paid: true, pendingAction: null, pendingAmountFen: null });
    try {
      render(<App />);
      const dialog = within(await screen.findByRole("dialog", { name: "部署到 GitHub Pages" }));
      expect(dialog.getByLabelText("公开网址")).toHaveValue(siteUrl);
      expect(dialog.getByRole("link", { name: "打开网站" })).toHaveAttribute("href", siteUrl);
      expect(generationApi.resumeGeneration).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole("button", { name: "关闭" }));
      expect(window.location.search).toBe("");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("continues GitHub deployment after payment without publishing a hosted share", async () => {
    window.history.replaceState(null, "", "/payment/return?project_id=project-1");
    sessionStorage.setItem("github-pages-repo:project-1", "my-portfolio");
    vi.mocked(paymentApi.reconcile).mockResolvedValueOnce({ id: "project-1", config: rawConfig as DesignConfig,
      revision: 1, paid: true, pendingAction: "github-pages", pendingAmountFen: null });
    try {
      render(<App />);
      const dialog = within(await screen.findByRole("dialog", { name: "部署到 GitHub Pages" }));
      expect(dialog.getByLabelText("新仓库名称")).toHaveValue("my-portfolio");
      expect(dialog.getByRole("checkbox")).not.toBeChecked();
      expect(dialog.getByText(/已解锁发布资格/)).toBeVisible();
      expect(paymentApi.completePaidShare).not.toHaveBeenCalled();
      expect(paymentApi.publish).not.toHaveBeenCalled();
      expect(githubPagesApi.start).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("reveals the pixel portfolio only after its personalized IP and image are ready", async () => {
    let finishAvatar!: (artwork: typeof pixelArtwork) => void;
    let finishImage!: () => void;
    vi.mocked(generationApi.generateAvatar).mockImplementationOnce(() => new Promise(resolve => { finishAvatar = resolve; }));
    vi.mocked(preloadPortraitImage).mockImplementationOnce(() => new Promise(resolve => { finishImage = resolve; }));
    const { input } = await reachPixelStyle();
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    await waitFor(() => expect(generationApi.generateAvatar).toHaveBeenCalled());
    expect(screen.queryByTestId("pixel-world-page")).toBeNull();
    expect(screen.getByRole("button", { name: /正在生成作品/ })).toBeDisabled();
    await act(async () => finishAvatar(pixelArtwork));
    await waitFor(() => expect(preloadPortraitImage).toHaveBeenCalledWith(pixelArtwork.assetUrl, expect.any(AbortSignal)));
    expect(screen.queryByTestId("pixel-world-page")).toBeNull();
    await act(async () => finishImage());
    const preview = within(await screen.findByTestId("pixel-world-page"));
    expect(preview.getByRole("img", { name: pixelArtwork.alt })).toHaveAttribute("src", "data:image/png;base64,cGVyc29uYWw=");
    expect(preview.queryByRole("img", { name: "像素世界风默认角色" })).toBeNull();
  });

  it("offers one shared photo upload and generates a private pixel IP with the portfolio", async () => {
    vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce(pixelArtwork);
    const { input, config } = await reachPixelStyle();
    expect(document.querySelectorAll('input[type="file"]')).toHaveLength(1);
    expect(screen.getByText("照片可选。将单人照片转为像素头像。")).toBeVisible();
    await choosePixelPhoto(input);
    expect(generationApi.generateAvatar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    const preview = within(await screen.findByTestId("pixel-world-page"));
    await waitFor(() => expect(preview.getByRole("img", { name: pixelArtwork.alt })).toHaveAttribute("src", "data:image/png;base64,cGVyc29uYWw="));
    expect(generationApi.generateAvatar).toHaveBeenCalledWith(expect.stringContaining("data:image/"), config, expect.any(AbortSignal));
    expect(vi.mocked(generationApi.generatePortfolio).mock.calls[0][1]).toBeUndefined();
    expect(screen.queryByRole("tab", { name: "设置" })).toBeNull();
    expect(screen.queryByLabelText("选择个人肖像照片")).toBeNull();
    expect(screen.queryByRole("button", { name: "识别照片特征" })).toBeNull();
  });

  it.each(["remove photo", "leave style"] as const)("cancels pixel IP generation on %s", async action => {
    let finish!: (artwork: typeof pixelArtwork) => void;
    vi.mocked(generationApi.generateAvatar).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { input } = await reachPixelStyle();
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    await waitFor(() => expect(generationApi.generateAvatar).toHaveBeenCalled());
    const [, , signal] = vi.mocked(generationApi.generateAvatar).mock.calls[0];
    if (action === "remove photo") {
      fireEvent.click(screen.getByRole("button", { name: "移除照片" }));
    } else {
      window.history.replaceState(null, "", "/");
      fireEvent.click(screen.getAllByRole("button", { name: "返回 BuildURProfile 首页" })[0]);
    }
    expect(signal.aborted).toBe(true);
    await act(async () => finish(pixelArtwork));
    expect(screen.queryByRole("img", { name: pixelArtwork.alt })).toBeNull();
  });

  it("clears a pending pixel task and the busy state when opening another project", async () => {
    let finish!: (artwork: typeof pixelArtwork) => void;
    vi.mocked(generationApi.generateAvatar).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const content = projectConfirmedResumeV3(normalizeResumeDraft(resumeDraftFixture));
    vi.mocked(paymentApi.projects).mockResolvedValue([{ id: "other", config: { ...rawConfig, templateId: "pixel-world-v1", content } as DesignConfigV4,
      revision: 1, paid: false, pendingAction: null, pendingAmountFen: null }]);
    const { input } = await reachPixelStyle();
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    await waitFor(() => expect(generationApi.generateAvatar).toHaveBeenCalled());
    const [, , signal] = vi.mocked(generationApi.generateAvatar).mock.calls[0];
    fireEvent.click(await screen.findByRole("button", { name: "我的项目，共 1 个" }));
    fireEvent.click(screen.getByRole("button", { name: /继续编辑/ }));
    expect(signal.aborted).toBe(true);
    const preview = within(await screen.findByTestId("pixel-world-page"));
    await act(async () => finish(pixelArtwork));
    expect(preview.queryByRole("img", { name: pixelArtwork.alt })).toBeNull();
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeEnabled();
  });

  it.each(["generation", "image loading"])("keeps the style step open for retry when pixel IP %s fails", async stage => {
    const message = stage === "generation" ? "照片识别失败，请重新选择照片。" : "个性化头像加载失败，请重新生成。";
    if (stage === "generation") vi.mocked(generationApi.generateAvatar).mockRejectedValueOnce(new Error(message));
    else {
      vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce(pixelArtwork);
      vi.mocked(preloadPortraitImage).mockRejectedValueOnce(new Error(message));
    }
    const { input } = await reachPixelStyle();
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByTestId("pixel-world-page")).toBeNull();
    expect(screen.getByRole("heading", { name: "挑选风格与头像" })).toBeVisible();
    expect(screen.getByRole("button", { name: /生成我的 Showcase/ })).toBeEnabled();
  });

  it("selecting Pixel World generates the confirmed resume without a portrait", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft, revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    let finish!: (result: Awaited<ReturnType<typeof generationApi.generatePortfolio>>) => void;
    vi.mocked(generationApi.generatePortfolio).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    try {
      render(<App />);
      await screen.findByRole("button", { name: "像素世界风" });
      expect(screen.queryByRole("navigation", { name: "主导航" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /我的项目/ })).toBeVisible();
      const preview = within(screen.getByRole("region", { name: "首屏实时预览" }));
      for (const template of ["赛博科技", "暖调马卡龙", "像素世界风"]) {
        fireEvent.click(screen.getByRole("button", { name: template }));
        expect(preview.getByText(template)).toBeVisible();
        expect(preview.getAllByText("合成用户").length).toBeGreaterThan(0);
        expect(preview.queryByText("前端 / 创意开发者")).not.toBeInTheDocument();
        expect(preview.queryByText("求职意向")).not.toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
      expect(screen.getByRole("button", { name: /赛博科技/ })).toBeDisabled();
      finish({ config: { ...rawConfig, templateId: "pixel-world-v1", content: projectConfirmedResumeV3(draft) } as DesignConfigV4 });
      expect(await screen.findByTestId("pixel-world-page")).toBeInTheDocument();
      expect(screen.queryByLabelText("选择个人像素头像照片")).toBeNull();
      expect(vi.mocked(generationApi.generatePortfolio).mock.calls[0].slice(0, 2)).toEqual([{
        resumeId: "resume_synthetic", revision: 1, role: "frontend-creative-developer", templateId: "pixel-world-v1"
      }, undefined]);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("submits an explicit cyber template from a confirmed Agent resume without preference answers", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    const nextDraft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft: nextDraft,
      revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    const confirmed = projectConfirmedResumeV3(nextDraft);
    vi.mocked(generationApi.generatePortfolio).mockResolvedValueOnce({ config: {
      ...rawConfig, templateId: "cyber-creator-v1", content: confirmed
    } as DesignConfigV4 });
    try {
      render(<App />);
      await screen.findByRole("heading", { name: "挑选风格与头像" });
      // 未选风格时样张默认是像素世界风；点赛博后换成赛博样张，已确认简历的姓名照常进入
      fireEvent.click(await screen.findByRole("button", { name: /赛博科技/ }));
      expect(screen.getByText("合成用户 / 个人作品集")).toBeInTheDocument();
      expect(within(screen.getByLabelText("首屏实时预览")).getByRole("img", { name: "赛博科技默认中性动漫形象" }))
        .toHaveAttribute("src", "/cyber-neutral-print-anime.webp");
      // 风格页没有偏好问卷，也不再出现「展示方向」选择：生成固定按默认方向
      expect(screen.queryByText("展示方向")).toBeNull();
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(screen.queryByText("你的偏好画像")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
      expect(await screen.findByTestId("cyber-creator-page")).toBeInTheDocument();
      expect(vi.mocked(generationApi.generatePortfolio).mock.calls[0][0]).toEqual({
        resumeId: "resume_synthetic", revision: 1,
        role: "frontend-creative-developer", templateId: "cyber-creator-v1"
      });
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  // 用户没选风格时的默认模板是像素世界风：样张与生成请求都跟着默认值走，用户仍可点别的模板
  it("preselects pixel world for a confirmed resume so it is the default showcase", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    const nextDraft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft: nextDraft,
      revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    const confirmed = projectConfirmedResumeV3(nextDraft);
    vi.mocked(generationApi.generatePortfolio).mockResolvedValueOnce({ config: {
      ...rawConfig, templateId: "pixel-world-v1", content: confirmed
    } as DesignConfigV4 });
    try {
      render(<App />);
      await screen.findByRole("heading", { name: "挑选风格与头像" });
      // 不点任何模板：像素卡已选中、马卡龙未选中，样张就是像素模板的首屏
      expect(screen.getByRole("button", { name: /像素世界风/ })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: /暖调马卡龙/ })).toHaveAttribute("aria-pressed", "false");
      expect(screen.getByTestId("pixel-template-preview")).toBeInTheDocument();
      // 不选风格也能直接生成，请求里带的就是默认模板
      fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
      await screen.findByTestId("pixel-world-page");
      expect(vi.mocked(generationApi.generatePortfolio).mock.calls[0][0]).toEqual({
        resumeId: "resume_synthetic", revision: 1,
        role: "frontend-creative-developer", templateId: "pixel-world-v1"
      });
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  // 「更换模板」回到风格页时带着当前作品的模板：默认值是像素，马卡龙作品不能因此被带成像素
  it("keeps a macaron work selected when its author changes the template", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    const nextDraft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    vi.mocked(resumeApi.read).mockResolvedValue({ draft: nextDraft,
      revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    vi.mocked(generationApi.generatePortfolio).mockResolvedValueOnce({ config: {
      ...rawConfig, templateId: "warm-macaron-v1", content: projectConfirmedResumeV3(nextDraft)
    } as DesignConfigV4, projectId: "project-1", projectRevision: 1, resumeId: "resume_synthetic" });
    try {
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: /暖调马卡龙/ }));
      fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
      await screen.findByTestId("warm-macaron-page");
      fireEvent.click(await screen.findByRole("tab", { name: "样式" }));
      fireEvent.click(screen.getByRole("button", { name: "更换模板" }));
      await screen.findByRole("heading", { name: "挑选风格与头像" });
      expect(screen.getByRole("button", { name: "暖调马卡龙" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "像素世界风" })).toHaveAttribute("aria-pressed", "false");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("keeps a supplemented project image attached through cyber editing and publication", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    const nextDraft = normalizeResumeDraft(resumeDraftFixture);
    const projectSection = nextDraft.sections.find(section => section.kind === "projects");
    if (!projectSection) throw new Error("Synthetic project section missing");
    const project = { itemId: "item_project", order: 0, title: "项目甲", details: "完整项目说明", facts: [],
      sourceBlockIds: [], confidence: 1, segmentationConfidence: 1, needsReview: false, included: true,
      origin: "user" as const, editedFields: [],
      supplements: { text: "项目补充", links: [], images: [{ imageId: "image_synthetic", caption: "原图片说明" }] } };
    projectSection.visible = true;
    projectSection.items.push(project);
    vi.mocked(resumeApi.read).mockResolvedValue({ draft: nextDraft,
      revision: nextDraft.revision, expiresAt: "2026-12-09T00:00:00Z" });
    const content = projectConfirmedResumeV3(nextDraft);
    vi.mocked(generationApi.generatePortfolio).mockResolvedValueOnce({ config: {
      ...rawConfig, templateId: "cyber-creator-v1", content
    } as DesignConfigV4, projectId: "project-1", projectRevision: 1, resumeId: nextDraft.resumeId });
    try {
      render(<App />);
      await screen.findByRole("heading", { name: "挑选风格与头像" });
      fireEvent.click(screen.getByRole("button", { name: /赛博科技/ }));
      fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
      const showcase = await screen.findByTestId("cyber-creator-page");
      expect(within(showcase).getByRole("img", { name: "原图片说明" })).toHaveAttribute("src", `/api/resumes/${nextDraft.resumeId}/images/image_synthetic`);
      fireEvent.change(screen.getByRole("textbox", { name: "图片说明 1" }), { target: { value: "修改后的图片说明" } });
      expect(within(showcase).getByRole("img", { name: "修改后的图片说明" })).toHaveAttribute("src", `/api/resumes/${nextDraft.resumeId}/images/image_synthetic`);
      fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
      fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
      await waitFor(() => expect(paymentApi.saveResumeProject).toHaveBeenCalledWith("project-1", expect.objectContaining({
        templateId: "cyber-creator-v1",
        content: expect.objectContaining({ resume: expect.objectContaining({
          sections: expect.arrayContaining([expect.objectContaining({ kind: "projects",
            items: expect.arrayContaining([expect.objectContaining({ itemId: project.itemId,
              supplement: expect.objectContaining({ images: [{ imageId: "image_synthetic", caption: "修改后的图片说明" }] }) })]) })])
        }) })
      }), 1, expect.objectContaining({ revision: nextDraft.revision, draft: expect.any(Object) })));
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("shows the style loading state immediately on the style route", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft: resumeDraftFixture as never,
      revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    try {
      const serverHtml = renderToString(<App />);
      expect(serverHtml).toContain("正在读取已确认的简历草稿");
      expect(serverHtml).not.toContain("launch-hero-title");
      render(<App />);
      expect(screen.queryByRole("heading", { name: /你的经历.*值得被看见/ })).not.toBeInTheDocument();
      expect(screen.getByText("正在读取已确认的简历草稿…")).toBeInTheDocument();
      await act(async () => {});
      expect(await screen.findByRole("heading", { name: "挑选风格与头像" })).toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("returns to the previous step from the header while progress stays read-only", async () => {
    await reachStyle();
    const progress = within(document.querySelector<HTMLElement>(".workflow-nav")!).getByRole("navigation", { name: "生成进度" });
    expect(within(progress).queryByRole("button")).toBeNull();
    expect(within(progress).queryByRole("link")).toBeNull();
    expect(screen.getByRole("link", { name: "回到上一步" })).toHaveAttribute("href", "/editor/resume_synthetic");
    expect(screen.getByRole("link", { name: "开始制作" })).toHaveAttribute("href", "/upload");
  });

  it("uses template selection without showing preference questions", async () => {
    await reachStyle();
    expect(screen.queryByText("你的偏好画像")).not.toBeInTheDocument();
    const generate = screen.getByRole("button", { name: /生成我的 Showcase/ });
    expect(generate).toBeEnabled();
    // 默认选中的是像素世界风，另外两张模板卡照常可点
    expect(screen.getByRole("button", { name: "像素世界风" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "赛博科技" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "暖调马卡龙" })).toBeEnabled();
  });

  it("opens a confirmed Agent resume in style instead of restoring an older showcase", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft: resumeDraftFixture as never,
      revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({ config: rawConfig as DesignConfig });
    try {
      render(<App />);
      expect(await screen.findByRole("button", { name: /生成我的 Showcase/ })).toBeEnabled();
      expect(generationApi.resumeGeneration).not.toHaveBeenCalled();
      expect(screen.queryByTestId("design-config-json")).not.toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("confirms deletion in My Projects and clears an open deleted project", async () => {
    const saved = { id: "saved-project", config: rawConfig as DesignConfig, revision: 1,
      paid: false, pendingAction: null, pendingAmountFen: null };
    vi.mocked(paymentApi.projects).mockResolvedValue([saved]);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "我的项目，共 1 个" }));
    fireEvent.click(screen.getByRole("button", { name: /继续编辑/ }));
    expect(await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "我的项目，共 1 个" }));
    fireEvent.click(screen.getByRole("button", { name: /删除项目/ }));
    expect(screen.getByText(/分享链接.*失效/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消删除" }));
    expect(paymentApi.deleteProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /删除项目/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(paymentApi.deleteProject).toHaveBeenCalledWith("saved-project"));
    await waitFor(() => expect(location.pathname).toBe("/"));
    expect(screen.getByRole("heading", { name: /你的经历.*值得被看见/ })).toBeInTheDocument();
  });

  it("loads the restored project's resume even on a different resume's style URL", async () => {
    window.history.replaceState(null, "", "/style/another-resume");
    vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft: resumeDraftFixture as never,
      revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    vi.mocked(resumeApi.read).mockResolvedValueOnce({
      draft: { ...normalizeResumeDraft(resumeDraftFixture), resumeId: "saved-resume" },
      revision: 1, expiresAt: "2026-12-09T00:00:00Z"
    });
    vi.mocked(paymentApi.projects).mockResolvedValue([{ id: "saved-project", resumeId: "saved-resume",
      config: rawConfig as DesignConfig, revision: 1, paid: false, pendingAction: null, pendingAmountFen: null }]);
    try {
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "我的项目，共 1 个" }));
      fireEvent.click(screen.getByRole("button", { name: /继续编辑/ }));
      expect(await screen.findByRole("textbox", { name: "姓名" })).toHaveValue("合成用户");
      expect(resumeApi.read).toHaveBeenLastCalledWith("saved-resume");
      expect(screen.getByRole("button", { name: "回到上一步" })).toBeEnabled();
      expect(screen.queryByText("返回编辑详细内容")).toBeNull();
      expect(await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" })).toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("keeps a restored project without a resume on the editable preview", async () => {
    vi.mocked(paymentApi.projects).mockResolvedValueOnce([{ id: "legacy-project", config: rawConfig as DesignConfig,
      revision: 1, paid: false, pendingAction: null, pendingAmountFen: null }]);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "我的项目，共 1 个" }));
    fireEvent.click(screen.getByRole("button", { name: /继续编辑/ }));
    expect(screen.queryByText("返回编辑详细内容")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("tab", { name: "样式" }));
    expect(screen.getByText("当前作品没有可用的关联简历草稿。")).toBeVisible();
    expect(screen.getByRole("link", { name: /重新上传简历/ })).toHaveAttribute("href", "/upload");
    expect(await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" })).toBeInTheDocument();
  });

  it("keeps unsaved legacy edits visible if saving before a new upload fails", async () => {
    vi.mocked(paymentApi.updateProject).mockRejectedValueOnce(new Error("保存未完成"));
    await restoreLegacyPreview();
    fireEvent.change(await screen.findByRole("textbox", { name: "展示姓名" }), { target: { value: "Unsaved Person" } });
    fireEvent.click(await screen.findByRole("tab", { name: "样式" }));
    fireEvent.click(screen.getByRole("link", { name: /重新上传简历/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存并离开" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存未完成");
    expect(screen.getByRole("heading", { name: "Unsaved Person" })).toBeVisible();
    expect(generationApi.generatePortfolio).not.toHaveBeenCalled();
  });

  it("keeps a project visible when the server refuses deletion", async () => {
    const saved = { id: "pending-project", config: rawConfig as DesignConfig, revision: 1,
      paid: false, pendingAction: "share" as const, pendingAmountFen: 199 };
    vi.mocked(paymentApi.projects).mockResolvedValueOnce([saved]);
    vi.mocked(paymentApi.deleteProject).mockRejectedValueOnce(new Error("项目仍有待核实的支付订单"));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "我的项目，共 1 个" }));
    fireEvent.click(screen.getByRole("button", { name: /删除项目/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("待核实的支付订单");
    expect(screen.getByRole("button", { name: /继续编辑/ })).toBeInTheDocument();
  });
  it("starts on the scrolling launch page and keeps the sample portfolio and projects available", async () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: /你的经历.*值得被看见/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "开始制作 →" })).toHaveAttribute("href", "/upload");
    expect(screen.queryByText("查看完整作品集样例")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "我的项目，共 0 个" }));
    expect(screen.getByRole("dialog", { name: "我的项目" })).toBeInTheDocument();
  });

  it.each([
    ["#features", "不是套模板，而是重新组织你的故事。"],
    ["#design", "同一份经历，你的表达。"],
    // 标题里是「四步开启<br/>创作之旅」，可访问名称按文本拼接，用正则容忍换行处的空白
    ["#check", /四步开启\s*创作之旅/],
    ["#tips", "温馨提示"]
  ])("keeps the direct %s target available despite a previously started generation", (hash, section) => {
    window.history.replaceState(null, "", "/" + hash);
    try {
      render(<App />);
      expect(screen.getByRole("region", { name: section })).toBeInTheDocument();
      expect(generationApi.resumeGeneration).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("keeps the style step visible when generation returns an incomplete config", async () => {
    vi.mocked(generationApi.generatePortfolio).mockResolvedValueOnce({ config: null as unknown as DesignConfig });
    await reachStyle();
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("作品配置不完整");
    expect(screen.getByRole("heading", { name: "挑选风格与头像" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "作品配置暂时不可用" })).not.toBeInTheDocument();
  });

  it("keeps the live preview without exposing the advanced configuration", async () => {
    await restoreLegacyPreview();
    expect(screen.getByRole("button", { name: /发布并获取链接/ })).toBeInTheDocument();
    expect(screen.queryByText(/高级参数|调试信息/)).toBeNull();
    expect(screen.getByRole("region", { name: "作品预览画布" })).toContainElement(screen.getByTestId("showcase-page"));
    expect(await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" })).toBeInTheDocument();
  });

  it("keeps a restored legacy portrait editable without offering new legacy generation", async () => {
    const heroArtwork = { assetUrl: "/api/hero-assets/12345678-1234-1234-1234-123456789012", styleId: "retro-flat-anime-head", alt: "旧肖像" };
    vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({ config: rawConfig as DesignConfig, heroArtwork });
    recoverTask();
    await screen.findByAltText("旧肖像");
    fireEvent.change(await screen.findByRole("textbox", { name: "展示姓名" }), { target: { value: "Edited Person" } });
    expect(screen.queryByRole("tab", { name: "设置" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Edited Person" })).toBeInTheDocument();
  });
  it("restores a completed local avatar task after refresh", async () => {
    vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({ config: rawConfig as DesignConfig,
      heroArtwork: { assetUrl: "/api/hero-assets/12345678-1234-1234-1234-123456789012", styleId: "retro-flat-anime-head", alt: "恢复的动画肖像" } });
    recoverTask();
    expect(await screen.findByAltText("恢复的动画肖像")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" })).toBeInTheDocument();
  });
  it("restores a completed no-photo Agent task after refresh", async () => {
    vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({ config: rawConfig as DesignConfig });
    recoverTask();
    const preview = within(await screen.findByRole("region", { name: "作品预览画布" }));
    expect(preview.getByRole("heading", { name: "Alex Morgan" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" })).toBeInTheDocument();
  });
  it("restores a warm macaron task with its direct hero photo", async () => {
    const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    const config = { ...rawConfig, templateId: "warm-macaron-v1", content: projectConfirmedResumeV3(draft) } as DesignConfigV4;
    vi.mocked(generationApi.resumeGeneration).mockResolvedValueOnce({ config,
      heroPhoto: { assetUrl: "/api/portraits/portrait-id", alt: "合成用户的个人照片" } });
    recoverTask();
    const page = within(await screen.findByTestId("warm-macaron-page"));
    expect(page.getByRole("img", { name: "合成用户的个人照片" })).toHaveAttribute("src", "data:image/png;base64,cG9ydHJhaXQ=");
  });
  it("offers cyber portraits independently of the pixel switch and saves the generated artwork", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    vi.mocked(generationApi.pixelAvatarEnabled).mockResolvedValue(false);
    const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    const content = projectConfirmedResumeV3(draft);
    const config = { ...rawConfig, templateId: "cyber-creator-v1", content } as DesignConfigV4;
    const heroArtwork = { styleId: "cyber-lofi-print-v1", assetUrl: "data:image/png;base64,AAAA",
      cutoutAssetUrl: "data:image/png;base64,BBBB", alt: "个人赛博头像" };
    vi.mocked(generationApi.generatePortfolio).mockResolvedValueOnce({
      config, projectId: "project-1", projectRevision: 1, resumeId: "resume_synthetic"
    });
    vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce(heroArtwork);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /赛博科技/ }));
    expect(within(screen.getByLabelText("首屏实时预览")).getByRole("img", { name: "赛博科技默认中性动漫形象" }))
      .toHaveAttribute("src", "/cyber-neutral-print-anime.webp");
    await choosePixelPhoto(screen.getByLabelText("选择个人肖像照片"));
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    expect(await screen.findByRole("img", { name: heroArtwork.alt })).toHaveAttribute("src", heroArtwork.cutoutAssetUrl);
    expect(generationApi.generateAvatar).toHaveBeenCalledWith(expect.any(String), config, expect.any(AbortSignal));
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(paymentApi.saveResumeProject).toHaveBeenCalledWith(
      "project-1", expect.objectContaining({ heroArtwork }), 1, { revision: 1 }));
    await screen.findByText("草稿已保存");
    expect(screen.queryByRole("tab", { name: "设置" })).toBeNull();
  });
  it("retains fourth-step edits on conflict and saves them before returning to style", async () => {
    const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 2 };
    window.history.replaceState(null, "", `/style/${draft.resumeId}`);
    vi.mocked(resumeApi.read).mockResolvedValue({ draft, revision: 2, expiresAt: "2026-12-09T00:00:00Z" });
    vi.mocked(generationApi.generatePortfolio).mockResolvedValue({
      config: { ...rawConfig, templateId: "warm-macaron-v1", content: projectConfirmedResumeV3(draft) } as DesignConfigV4,
      projectId: "project-1", projectRevision: 4, resumeId: draft.resumeId
    });
    vi.mocked(paymentApi.saveResumeProject).mockRejectedValueOnce(new Error("REVISION_CONFLICT"));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /生成我的 Showcase/ }));
    const name = await screen.findByRole("textbox", { name: "姓名" });
    expect(name).toHaveValue("合成用户");
    fireEvent.change(name, { target: { value: "同步后的姓名" } });
    const canvas = within(screen.getByRole("region", { name: "作品预览画布" }));
    expect(canvas.getByRole("heading", { name: "同步后的姓名" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "回到上一步" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("简历草稿已在别处更新");
    expect(name).toHaveValue("同步后的姓名");

    fireEvent.click(await screen.findByRole("tab", { name: "样式" }));
    vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft: { ...draft, revision: 3 }, revision: 3, expiresAt: "2026-12-09T00:00:00Z" });
    fireEvent.click(screen.getByRole("button", { name: "更换模板" }));
    await screen.findByRole("heading", { name: "挑选风格与头像" });
    const [, , projectRevision, edit] = vi.mocked(paymentApi.saveResumeProject).mock.calls[1];
    expect(projectRevision).toBe(4);
    expect(edit.revision).toBe(2);
    expect(edit.draft?.sections[0].items[0].facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "name", value: "同步后的姓名", included: true }),
      expect.objectContaining({ key: "phone", value: "秘密电话", included: false })
    ]));
    expect(screen.getByRole("link", { name: "回到上一步" })).toHaveAttribute("href", `/editor/${draft.resumeId}`);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    expect(generationApi.generatePortfolio).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 3 }), undefined, expect.any(Function));
  });

  it("saves the live draft without opening the payment flow", async () => {
    await restoreLegacyPreview();
    fireEvent.change(await screen.findByRole("textbox", { name: "展示姓名" }), { target: { value: "Saved Person" } });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    expect(await screen.findByText("草稿已保存")).toBeInTheDocument();
    expect(paymentApi.updateProject).toHaveBeenCalledWith("project-1", expect.objectContaining({
      content: expect.objectContaining({ profile: expect.objectContaining({ name: "Saved Person" }) })
    }), 1);
    expect(paymentApi.checkout).not.toHaveBeenCalled();
    expect(paymentApi.publish).not.toHaveBeenCalled();
  });

  it("clears the restored pointer after saving a legacy task without a project", async () => {
    const taskId = "historical-task";
    const pointer = "burp-avatar-task";
    sessionStorage.setItem(pointer, taskId);
    vi.mocked(generationApi.resumeGeneration).mockImplementation(async () => sessionStorage.getItem(pointer) === taskId
      ? { config: rawConfig as DesignConfig, restoredTaskId: taskId } : null);
    vi.mocked(generationApi.clearSavedGeneration).mockImplementation(expectedId => {
      if (sessionStorage.getItem(pointer) === expectedId) sessionStorage.removeItem(pointer);
    });
    try {
      vi.mocked(paymentApi.createProject).mockRejectedValueOnce(new Error("保存暂不可用"));
      vi.mocked(generationApi.canResumeGeneration).mockReturnValue(true);
      const view = render(<App />);
      fireEvent.click(screen.getByRole("button", { name: "继续恢复历史生成任务" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("保存暂不可用");
      expect(sessionStorage.getItem(pointer)).toBe(taskId);
      fireEvent.click(screen.getByRole("button", { name: "重试恢复任务" }));
      expect(await screen.findByRole("textbox", { name: "展示姓名" })).toHaveValue("Alex Morgan");
      expect(sessionStorage.getItem(pointer)).toBeNull();
      expect(generationApi.cancelSavedGeneration).not.toHaveBeenCalled();
      window.history.replaceState(null, "", "/");
      view.unmount();

      render(<App />);
      await act(async () => {});
      expect(screen.getByRole("heading", { name: /你的经历.*值得被看见/ })).toBeVisible();
      expect(screen.queryByRole("textbox", { name: "展示姓名" })).not.toBeInTheDocument();
    } finally {
      vi.mocked(generationApi.clearSavedGeneration).mockReset();
    }
  });

  it("asks for public-share confirmation before creating or publishing a project", async () => {
    await restoreLegacyPreview();
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    expect(within(screen.getByRole("complementary", { name: "分享与付费" })).getByRole("heading", { name: "准备好公开分享了吗？" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "作品预览画布" })).toContainElement(screen.getByTestId("showcase-page"));
    expect(screen.getByText(/展示内容及所附简历适合公开/)).toBeVisible();
    expect(screen.getByText(/后续更新沿用原链接/)).toBeVisible();
    expect(paymentApi.createProject).not.toHaveBeenCalled();
    expect(paymentApi.publish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "暂不分享，返回预览" }));
    expect(await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" })).toBeInTheDocument();
    expect(paymentApi.createProject).not.toHaveBeenCalled();
  });

  it("restores the editor when an existing cyber portrait uses the original poster", async () => {
    const content = projectConfirmedResumeV3(normalizeResumeDraft(resumeDraftFixture));
    await restoreLegacyPreview({ ...rawConfig, templateId: "cyber-creator-v1", content,
      heroArtwork: { assetUrl: "data:image/png;base64,cG9ydHJhaXQ=", styleId: "lofi-print-anime", alt: "动画肖像" }
    } as DesignConfigV4);
    expect(screen.queryByLabelText("选择个人肖像照片")).toBeNull();
    expect(await screen.findByText(/当前首屏使用带背景的完整头像/)).toBeInTheDocument();
  });
  it("lets the user explicitly skip a failed pixel avatar and generate with the default role", async () => {
    const { input, config } = await reachPixelStyle();
    vi.mocked(generationApi.generatePortfolio).mockResolvedValue({ config });
    vi.mocked(generationApi.generateAvatar).mockRejectedValueOnce(new Error("图像服务暂不可用"));
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    await screen.findByText("图像服务暂不可用");
    expect(screen.queryByTestId("pixel-world-page")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除照片" }));
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    const preview = within(await screen.findByTestId("pixel-world-page"));
    expect(preview.getByRole("img", { name: "像素世界风默认角色" })).toBeInTheDocument();
    expect(generationApi.generateAvatar).toHaveBeenCalledTimes(1);
  });

  it("reports a capability request failure separately from a disabled pixel avatar", async () => {
    window.history.replaceState(null, "", "/style/resume_synthetic");
    vi.mocked(generationApi.pixelAvatarEnabled).mockRejectedValue(new Error("bad gateway"));
    const draft = { ...normalizeResumeDraft(resumeDraftFixture), revision: 1 };
    vi.mocked(resumeApi.read).mockResolvedValueOnce({ draft, revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /像素世界风/ }));
    expect(await screen.findByText(/无法确认像素头像是否可用/)).toBeInTheDocument();
    expect(screen.queryByText(/未启用像素头像/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("选择个人肖像照片")).not.toBeInTheDocument();
  });
  it("loads published shares from the server when the hash changes", async () => {
    const originalHash = window.location.hash;
    const first = "a".repeat(43), second = "b".repeat(43);
    vi.mocked(paymentApi.readShare).mockImplementation(async (token) => ({ config: token === first ? rawConfig as DesignConfig : {
      ...rawConfig, content: { ...rawConfig.content, profile: { ...rawConfig.content.profile, name: "Second Person" } }
    } as DesignConfig, expiresAt: Date.now() + 1000 }));
    try {
      window.history.replaceState(null, "", `#share=${first}`);
      render(<App />);
      expect(await screen.findByRole("heading", { name: /Alex Morgan/i })).toBeInTheDocument();
      expect(window.location.pathname).toBe(`/share/${first}`);
      window.history.replaceState(null, "", `/share/${second}`);
      fireEvent(window, new PopStateEvent("popstate"));
      expect(await screen.findByRole("heading", { name: "Second Person" })).toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", originalHash || window.location.pathname);
    }
  });
  it("hydrates a shared link without a server/client mismatch", async () => {
    const originalHash = window.location.hash;
    const container = document.createElement("div");
    const errors: unknown[] = [];
    vi.mocked(paymentApi.readShare).mockResolvedValueOnce({ config: rawConfig as DesignConfig, expiresAt: Date.now() + 1000 });
    try {
      window.history.replaceState(null, "", window.location.pathname);
      container.innerHTML = renderToString(<App />);
      document.body.appendChild(container);
      window.history.replaceState(null, "", `#share=${"a".repeat(43)}`);
      let root: ReturnType<typeof hydrateRoot>;
      await act(async () => {
        root = hydrateRoot(container, <App />, { onRecoverableError: (error) => errors.push(error) });
      });
      expect(errors).toEqual([]);
      expect(await within(container).findByRole("heading", { name: /Alex Morgan/i })).toBeInTheDocument();
      await act(async () => root!.unmount());
    } finally {
      container.remove();
      window.history.replaceState(null, "", originalHash || window.location.pathname);
    }
  });
  it("uses the live preview edits when confirming publication", async () => {
    await restoreLegacyPreview();
    fireEvent.change(await screen.findByRole("textbox", { name: "展示姓名" }), { target: { value: "Edited Person" } });
    expect(screen.getByRole("heading", { name: "Edited Person" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await waitFor(() => expect(paymentApi.updateProject).toHaveBeenCalledWith("project-1", expect.objectContaining({
      content: expect.objectContaining({ profile: expect.objectContaining({ name: "Edited Person" }) })
    }), 1));
    expect(screen.getByRole("heading", { name: "解锁当前项目" })).toBeInTheDocument();
    expect(screen.getByText("¥1.99")).toBeInTheDocument();
    expect(screen.getByText(/普通支付宝无法支付沙箱订单/)).toBeInTheDocument();
    expect(paymentApi.export).not.toHaveBeenCalled();
  });

  it("exports an unpaid project without starting checkout", async () => {
    let filename = "";
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, blob: async () => new Blob(["<html></html>"]) } as Response);
    const createUrl = URL.createObjectURL;
    const revokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:export");
    URL.revokeObjectURL = vi.fn();
    try {
      await restoreLegacyPreview();
      fireEvent.click(await screen.findByRole("button", { name: /导出文件/ }));
      await waitFor(() => expect(filename).toBe("buildurprofile-site.html"));
      expect(fetchMock).toHaveBeenCalledWith("/api/downloads/test", { credentials: "same-origin" });
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(paymentApi.checkout).not.toHaveBeenCalled();
    } finally {
      click.mockRestore(); fetchMock.mockRestore();
      URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl;
    }
  });

  it("exports the saved personalized pixel IP without depending on its private asset", async () => {
    vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce(pixelArtwork);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, blob: async () => new Blob(["<html></html>"]) } as Response);
    const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:export");
    URL.revokeObjectURL = vi.fn();
    try {
      const { input, config } = await reachPixelStyle();
      const durableConfig = { ...config, heroArtwork: { ...pixelArtwork, assetUrl: "data:image/png;base64,cGVyc29uYWw=" } };
      vi.mocked(paymentApi.createProject).mockResolvedValueOnce({ id: "project-1", config: durableConfig,
        revision: 1, paid: false, pendingAction: null, pendingAmountFen: null });
      await choosePixelPhoto(input);
      fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
      await screen.findByTestId("pixel-world-page");
      fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
      fireEvent.click(screen.getByRole("button", { name: "暂不分享，返回预览" }));
      expect(screen.getByRole("img", { name: pixelArtwork.alt })).toBeInTheDocument();
      fireEvent.click(await screen.findByRole("button", { name: /导出文件/ }));
      await waitFor(() => expect(click).toHaveBeenCalled());
      expect(paymentApi.export).toHaveBeenCalledWith("project-1");
      expect(paymentApi.createProject).toHaveBeenCalledWith(expect.not.objectContaining({ heroArtwork: expect.anything() }),
        undefined, "12345678-1234-1234-1234-123456789012");
      expect(screen.getByRole("img", { name: pixelArtwork.alt })).toHaveAttribute("src", durableConfig.heroArtwork.assetUrl);
      expect(paymentApi.checkout).not.toHaveBeenCalled();
    } finally {
      click.mockRestore(); fetchMock.mockRestore();
      URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl;
    }
  });

  it("persists the chosen pixel IP before sharing and uses that durable role for GitHub Pages", async () => {
    vi.mocked(paymentApi.offer).mockResolvedValue({ configured: true, mode: "sandbox", priceFen: 199, priceYuan: "1.99",
      service: "正式托管分享", shareDays: null, githubPagesEnabled: true });
    const { input, config } = await reachPixelStyle();
    const durableConfig = { ...config, heroArtwork: { ...pixelArtwork, assetUrl: "data:image/png;base64,cGVyc29uYWw=" } };
    vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce(pixelArtwork);
    vi.mocked(paymentApi.createProject).mockResolvedValueOnce({ id: "pixel-paid", config: durableConfig,
      revision: 1, paid: true, pendingAction: null, pendingAmountFen: null });
    vi.mocked(paymentApi.updateProject).mockResolvedValue({ id: "pixel-paid", config: durableConfig,
      revision: 2, paid: true, pendingAction: null, pendingAmountFen: null });
    vi.mocked(githubPagesApi.start).mockResolvedValueOnce({ authorizationUrl: null, deployment: { id: "pixel-deployment", projectId: "pixel-paid",
      repo: "my-pixel-ip", revision: 2, stage: "authorizing", error: null, repoUrl: null, siteUrl: null } });
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    await screen.findByRole("img", { name: pixelArtwork.alt });
    expect(screen.queryByText(/正式分享使用默认角色/)).not.toBeInTheDocument();
    expect(screen.queryByText("HTML 导出和正式分享均保留当前角色形象。")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    expect(screen.queryByText("HTML 导出和正式分享均保留当前角色形象。")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await waitFor(() => expect(paymentApi.publish).toHaveBeenCalledWith("pixel-paid"));
    expect(paymentApi.createProject).toHaveBeenCalledWith(expect.not.objectContaining({ heroArtwork: expect.anything() }),
      undefined, "12345678-1234-1234-1234-123456789012");
    await waitFor(() => expect(screen.getByRole("img", { name: pixelArtwork.alt })).toHaveAttribute("src", durableConfig.heroArtwork.assetUrl));
    expect(screen.queryByText("预览已更新，重新发布后将同步至原链接。")).not.toBeInTheDocument();
    expect(paymentApi.checkout).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: /授权 GitHub 并一键部署/ }));
    const dialog = within(await screen.findByRole("dialog", { name: "部署到 GitHub Pages" }));
    expect(dialog.queryByText("发布的作品会保留当前角色形象。")).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText("新仓库名称"), { target: { value: "my-pixel-ip" } });
    fireEvent.click(dialog.getByRole("checkbox"));
    fireEvent.click(dialog.getByRole("button", { name: "前往 GitHub 授权" }));
    await waitFor(() => expect(githubPagesApi.start).toHaveBeenCalledWith("pixel-paid", {
      revision: 2, repo: "my-pixel-ip", confirmed: true, deploymentId: undefined
    }));
    expect(paymentApi.updateProject).toHaveBeenCalledWith("pixel-paid", expect.objectContaining({ heroArtwork: durableConfig.heroArtwork }), 1);
    expect(generationApi.generateAvatar).toHaveBeenCalledTimes(1);
  });

  it.each(["private", "embedded"] as const)("keeps a restored %s pixel role when saving the project again", async source => {
    const artwork = { ...pixelArtwork, ...(source === "embedded" ? { assetUrl: "data:image/png;base64,cGVyc29uYWw=" } : {}) };
    const config = { ...rawConfig, templateId: "pixel-world-v1", heroArtwork: artwork } as DesignConfig;
    const durableConfig = { ...config, heroArtwork: { ...pixelArtwork, assetUrl: "data:image/png;base64,cGVyc29uYWw=" } };
    vi.mocked(generationApi.resumeGeneration).mockResolvedValue({ config, projectId: "restored-pixel", projectRevision: 4 });
    vi.mocked(paymentApi.updateProject).mockResolvedValueOnce({ id: "restored-pixel", config: durableConfig,
      revision: 5, paid: false, pendingAction: null, pendingAmountFen: null });
    recoverTask();
    await screen.findByRole("img", { name: pixelArtwork.alt });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    if (source === "private") {
      await waitFor(() => expect(paymentApi.updateProject).toHaveBeenCalledWith("restored-pixel",
        expect.not.objectContaining({ heroArtwork: expect.anything() }), 4, "12345678-1234-1234-1234-123456789012"));
    } else {
      await waitFor(() => expect(paymentApi.updateProject).toHaveBeenCalledWith("restored-pixel",
        expect.objectContaining({ heroArtwork: artwork }), 4));
    }
    await waitFor(() => expect(screen.getByRole("img", { name: pixelArtwork.alt })).toHaveAttribute("src", durableConfig.heroArtwork.assetUrl));
    expect(generationApi.generateAvatar).not.toHaveBeenCalled();
  });

  it("saves the selected IP with its linked resume before checking payment", async () => {
    const { input, config } = await reachPixelStyle();
    vi.mocked(resumeApi.read).mockResolvedValue({ draft: savedDraft, revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    vi.mocked(generationApi.generatePortfolio).mockReset().mockResolvedValue({ config, projectId: "linked-pixel",
      projectRevision: 1, resumeId: savedDraft.resumeId });
    vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce(pixelArtwork);
    vi.mocked(paymentApi.saveResumeProject).mockImplementationOnce(async (id, base, revision, edit) => ({
      id, config: { ...base, heroArtwork: { ...pixelArtwork, assetUrl: "data:image/png;base64,cGVyc29uYWw=" } },
      revision: revision + 1, paid: false, pendingAction: null, pendingAmountFen: null, resumeId: savedDraft.resumeId,
      draft: { ...savedDraft, revision: edit.revision }
    }));
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    await screen.findByRole("img", { name: pixelArtwork.alt });
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await screen.findByRole("heading", { name: "解锁当前项目" });
    expect(paymentApi.saveResumeProject).toHaveBeenCalledWith("linked-pixel", expect.not.objectContaining({ heroArtwork: expect.anything() }),
      1, { revision: 1 }, "12345678-1234-1234-1234-123456789012");
    expect(paymentApi.publish).not.toHaveBeenCalled();
    expect(screen.getByRole("img", { name: pixelArtwork.alt })).toHaveAttribute("src", "data:image/png;base64,cGVyc29uYWw=");
  });

  it("publishes the saved personalized role after a payment return without its old private asset", async () => {
    window.history.replaceState(null, "", "/payment/return?project_id=pixel-return");
    const config = { ...rawConfig, templateId: "pixel-world-v1", heroArtwork: {
      ...pixelArtwork, assetUrl: "data:image/png;base64,cGVyc29uYWw="
    } } as DesignConfig;
    vi.mocked(paymentApi.reconcile).mockResolvedValueOnce({ id: "pixel-return", config, revision: 2,
      paid: true, pendingAction: "share", pendingAmountFen: null });
    vi.mocked(paymentApi.completePaidShare).mockResolvedValueOnce({
      token: "a".repeat(43), url: `http://localhost:3000/share/${"a".repeat(43)}`, expiresAt: null, revision: 2
    });
    try {
      render(<App />, { reactStrictMode: true });
      await waitFor(() => expect(paymentApi.completePaidShare).toHaveBeenCalledWith("pixel-return"));
      await screen.findByDisplayValue(`http://localhost:3000/share/${"a".repeat(43)}`);
      expect(screen.queryByText("预览已更新，重新发布后将同步至原链接。")).not.toBeInTheDocument();
      expect(screen.getByRole("img", { name: pixelArtwork.alt })).toHaveAttribute("src", config.heroArtwork!.assetUrl);
      expect(generationApi.generateAvatar).not.toHaveBeenCalled();
      expect(paymentApi.checkout).not.toHaveBeenCalled();
      expect(screen.queryByText(/正式分享使用默认角色/)).not.toBeInTheDocument();
    } finally { window.history.replaceState(null, "", "/"); }
  });

  it("refuses to save an invalid private pixel asset instead of publishing a default role", async () => {
    const { input } = await reachPixelStyle();
    vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce({ ...pixelArtwork, assetUrl: "/api/hero-assets/not-an-asset" });
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    expect(location.pathname).toBe("/style/resume_synthetic");
    expect(await screen.findByRole("alert")).toHaveTextContent("个人像素头像无法保存");
    expect(paymentApi.createProject).not.toHaveBeenCalled();
    expect(paymentApi.publish).not.toHaveBeenCalled();
  });

  it("keeps publishing blocked if a save response omits the selected personal role", async () => {
    const { input, config } = await reachPixelStyle();
    vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce(pixelArtwork);
    vi.mocked(paymentApi.createProject).mockResolvedValueOnce({ id: "missing-role", config,
      revision: 1, paid: true, pendingAction: null, pendingAmountFen: null });
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    expect(location.pathname).toBe("/style/resume_synthetic");
    expect(await screen.findByRole("alert")).toHaveTextContent("个人像素头像未能保存");
    expect(paymentApi.publish).not.toHaveBeenCalled();
  });

  it("compares a linked resume share by content after the server normalizes config keys", async () => {
    const config = { ...rawConfig, templateId: "pixel-world-v1", content: projectConfirmedResumeV3(savedDraft),
      heroArtwork: { ...pixelArtwork, assetUrl: "data:image/png;base64,cGVyc29uYWw=" } } as DesignConfig;
    vi.mocked(generationApi.resumeGeneration).mockResolvedValue({ config, projectId: "canonical-pixel",
      projectRevision: 1, resumeId: savedDraft.resumeId });
    vi.mocked(resumeApi.read).mockResolvedValue({ draft: savedDraft, revision: 1, expiresAt: "2026-12-09T00:00:00Z" });
    vi.mocked(paymentApi.saveResumeProject).mockImplementationOnce(async (id, submitted, revision) => ({ id,
      config: JSON.parse(cleanConfig(withConfirmedResume(submitted, savedDraft), { pixelAvatarDelivery: true })) as DesignConfig, revision: revision + 1,
      paid: true, pendingAction: null, pendingAmountFen: null, resumeId: savedDraft.resumeId, draft: savedDraft }));
    vi.mocked(paymentApi.publish).mockResolvedValueOnce({ token: "a".repeat(43),
      url: `http://localhost:3000/share/${"a".repeat(43)}`, expiresAt: null, updated: true });
    recoverTask();
    await screen.findByRole("textbox", { name: "姓名" });
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await screen.findByDisplayValue(`http://localhost:3000/share/${"a".repeat(43)}`);
    expect(screen.getByText("已更新公开内容，分享链接保持不变。")).toBeVisible();
    expect(screen.getByText("长期有效 · 可随时撤销")).toBeVisible();
    expect(screen.queryByText(/有效至|1970/)).not.toBeInTheDocument();
    expect(screen.queryByText("预览已更新，重新发布后将同步至原链接。")).not.toBeInTheDocument();
  });

  it.each(["cyber-creator-v1", "warm-macaron-v1"] as const)("keeps a %s image synchronized after saving it inline for sharing", async templateId => {
    const portrait = { assetUrl: pixelArtwork.assetUrl, styleId: "cyber-lofi-print-v1", alt: "合成个人肖像" };
    const config = { ...rawConfig, templateId, content: projectConfirmedResumeV3(savedDraft),
      ...(templateId === "cyber-creator-v1" ? { heroArtwork: portrait } : { heroPhoto: { assetUrl: portrait.assetUrl, alt: portrait.alt } }) } as DesignConfigV4;
    vi.mocked(paymentApi.updateProject).mockImplementationOnce(async (_id, submitted) => ({ id: "project-1",
      config: JSON.parse(cleanConfig(submitted)) as DesignConfig, revision: 1,
      paid: true, pendingAction: null, pendingAmountFen: null }));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true,
      blob: async () => new Blob(["portrait"], { type: "image/png" }) } as Response);
    try {
      await restoreLegacyPreview(config);
      fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
      fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
      await screen.findByDisplayValue(`http://localhost:3000/share/${"a".repeat(43)}`);
      expect(screen.getByRole("img", { name: portrait.alt })).toHaveAttribute("src", "data:image/png;base64,cG9ydHJhaXQ=");
      expect(screen.queryByText("预览已更新，重新发布后将同步至原链接。")).not.toBeInTheDocument();
    } finally { fetchMock.mockRestore(); }
  });

  it("shows the GitHub Pages action only after the project is unlocked and published", async () => {
    vi.mocked(paymentApi.offer).mockResolvedValue({
      configured: true, mode: "sandbox", priceFen: 199, priceYuan: "1.99",
      service: "正式托管分享", shareDays: null, githubPagesEnabled: true
    });
    vi.mocked(paymentApi.updateProject).mockResolvedValueOnce({
      id: "paid-project", config: rawConfig as DesignConfig, revision: 1,
      paid: true, pendingAction: null, pendingAmountFen: null
    });
    let finishPublish!: (share: Awaited<ReturnType<typeof paymentApi.publish>>) => void;
    vi.mocked(paymentApi.publish).mockImplementationOnce(() => new Promise(resolve => { finishPublish = resolve; }));

    const deploymentButton = () => screen.queryByRole("button", { name: /授权 GitHub 并一键部署/ });
    await restoreLegacyPreview();
    expect(deploymentButton()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    expect(deploymentButton()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await waitFor(() => expect(paymentApi.publish).toHaveBeenCalledWith("paid-project"));
    expect(deploymentButton()).not.toBeInTheDocument();

    await act(async () => finishPublish({
      token: "a".repeat(43), url: "/#share=" + "a".repeat(43), expiresAt: Date.now() + 60_000
    }));
    expect(deploymentButton()).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "回到上一步" }));
    expect(deploymentButton()).not.toBeInTheDocument();
  });

  it("uses one paid project for publishing and free HTML delivery without another checkout", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const paid = { id: "paid-project", config: rawConfig as DesignConfig, revision: 1,
      paid: true, pendingAction: null, pendingAmountFen: null };
    vi.mocked(paymentApi.updateProject).mockResolvedValue(paid);
    await restoreLegacyPreview();
    fireEvent.click(await screen.findByRole("button", { name: /发布并获取链接/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await waitFor(() => expect(paymentApi.publish).toHaveBeenCalledWith("paid-project"));
    fireEvent.click(await screen.findByRole("button", { name: "导出本地文件" }));
    await waitFor(() => expect(paymentApi.export).toHaveBeenCalledWith("paid-project"));
    expect(paymentApi.checkout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "回到上一步" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "展示姓名" }), { target: { value: "Updated paid project" } });
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await waitFor(() => expect(paymentApi.publish).toHaveBeenCalledTimes(2));
    expect(paymentApi.createProject).not.toHaveBeenCalled();
    expect(paymentApi.updateProject).toHaveBeenCalledWith("project-1", expect.any(Object), 1);
    expect(paymentApi.checkout).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it("renders the fourth-step recovery screen in the payment return HTML", () => {
    window.history.replaceState(null, "", "/payment/return?project_id=return-project");
    const html = document.createElement("div");
    html.innerHTML = renderToString(<App />);
    const page = within(html);
    const progress = page.getByRole("navigation", { name: "生成进度" });
    expect(progress.querySelector('[aria-current="step"]')).toHaveTextContent("生成网站");
    expect(page.getByRole("heading", { level: 1 })).toHaveTextContent("04 网站预览与轻量编辑");
    expect(page.getByRole("status")).toHaveTextContent("正在核实付款并恢复作品…");
    expect(page.queryByRole("navigation", { name: "首页导航" })).toBeNull();
    expect(paymentApi.reconcile).not.toHaveBeenCalled();
  });

  it.each(["sandbox", "production"] as const)("restores a %s payment on step four across a refresh", async (mode) => {
    const returnPath = "/payment/return?project_id=return-project";
    window.history.replaceState(null, "", `${returnPath}&trade_status=success`);
    vi.mocked(paymentApi.offer).mockResolvedValue({ ...(await paymentApi.offer()), mode });
    const project = { id: "return-project", config: rawConfig as DesignConfig, revision: 1,
      paid: true, pendingAction: "share" as const, pendingAmountFen: null };
    let finishFirstQuery!: (value: typeof project) => void;
    let finishRefreshedQuery!: (value: typeof project) => void;
    vi.mocked(paymentApi.reconcile)
      .mockImplementationOnce(() => new Promise(resolve => { finishFirstQuery = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { finishRefreshedQuery = resolve; }));

    const firstPage = render(<App />, { reactStrictMode: true });
    expect(await screen.findByRole("heading", { name: "04 网站预览与轻量编辑" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("正在核实付款并恢复作品…");
    expect(screen.queryByRole("navigation", { name: "首页导航" })).not.toBeInTheDocument();
    await waitFor(() => expect(paymentApi.reconcile).toHaveBeenCalledExactlyOnceWith(project.id));
    expect(paymentApi.completePaidShare).not.toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe(returnPath);

    firstPage.unmount();
    const refreshedPage = render(<App />, { reactStrictMode: true });
    expect(screen.getByRole("status")).toHaveTextContent("正在核实付款并恢复作品…");
    await waitFor(() => expect(paymentApi.reconcile).toHaveBeenCalledTimes(2));
    expect(paymentApi.reconcile).toHaveBeenLastCalledWith(project.id);
    await act(async () => { finishFirstQuery(project); });
    expect(paymentApi.completePaidShare).not.toHaveBeenCalled();

    await act(async () => { finishRefreshedQuery(project); });
    expect(screen.getByRole("heading", { name: "04 分享确认与发布" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "快速分享链接" })).toBeVisible();
    expect(paymentApi.completePaidShare).toHaveBeenCalledExactlyOnceWith(project.id);
    expect(paymentApi.publish).not.toHaveBeenCalled();
    expect(paymentApi.checkout).not.toHaveBeenCalled();
    expect(window.location.pathname + window.location.search).toBe("/release/return-project?panel=publish");

    refreshedPage.unmount();
    window.history.replaceState(null, "", returnPath);
    vi.mocked(paymentApi.reconcile).mockResolvedValueOnce(project);
    render(<App />, { reactStrictMode: true });
    expect(await screen.findByRole("textbox", { name: "分享链接" })).toHaveValue(`http://localhost:3000/share/${"a".repeat(43)}`);
    expect(paymentApi.completePaidShare).toHaveBeenCalledTimes(2);
    expect(paymentApi.publish).not.toHaveBeenCalled();
  });

  it("keeps the preview on step four and waits for payment confirmation before publishing", async () => {
    window.history.replaceState(null, "", "/payment/return?project_id=return-project&trade_status=TRADE_SUCCESS");
    vi.mocked(paymentApi.reconcile).mockResolvedValueOnce({ id: "return-project", config: rawConfig as DesignConfig,
      revision: 1, paid: false, pendingAction: "share", pendingAmountFen: 199 });
    render(<App />);
    expect(await screen.findByRole("heading", { name: "04 分享确认与发布" })).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("付款尚未确认");
    expect(paymentApi.completePaidShare).not.toHaveBeenCalled();
    expect(paymentApi.publish).not.toHaveBeenCalled();
  });

  it("restores the editor when revisiting a paid return with a revoked link", async () => {
    window.history.replaceState(null, "", "/payment/return?project_id=return-project");
    vi.mocked(paymentApi.reconcile).mockResolvedValueOnce({ id: "return-project", config: rawConfig as DesignConfig,
      revision: 1, paid: true, pendingAction: "share", pendingAmountFen: null });
    vi.mocked(paymentApi.completePaidShare).mockResolvedValueOnce(null);
    render(<App />);
    expect(await screen.findByRole("heading", { name: "调整你的网站" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "分享链接" })).not.toBeInTheDocument();
    expect(paymentApi.completePaidShare).toHaveBeenCalledExactlyOnceWith("return-project");
    expect(paymentApi.publish).not.toHaveBeenCalled();
  });

  it("restores the saved draft and shows a retryable error when return reconciliation fails", async () => {
    const original = window.location.href;
    vi.mocked(paymentApi.reconcile).mockRejectedValueOnce(new Error("查单暂不可用"));
    vi.mocked(paymentApi.project).mockResolvedValueOnce({ id: "return-project", config: rawConfig as DesignConfig,
      revision: 1, paid: false, pendingAction: "share", pendingAmountFen: 199 });
    try {
      window.history.replaceState(null, "", "/payment/return?project_id=return-project");
      render(<App />);
      expect(await screen.findByRole("heading", { name: "04 分享确认与发布" })).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("查单暂不可用");
      expect(paymentApi.completePaidShare).not.toHaveBeenCalled();
      expect(paymentApi.publish).not.toHaveBeenCalled();
    } finally { window.history.replaceState(null, "", original); }
  });

  it("continues a paid return delivery even when refreshing the project list fails", async () => {
    const original = window.location.href;
    vi.mocked(paymentApi.reconcile).mockResolvedValueOnce({ id: "return-project", config: rawConfig as DesignConfig,
      revision: 1, paid: true, pendingAction: "share", pendingAmountFen: null });
    vi.mocked(paymentApi.projects).mockRejectedValueOnce(new Error("列表暂不可用"));
    try {
      window.history.replaceState(null, "", "/payment/return?project_id=return-project");
      render(<App />);
      await waitFor(() => expect(paymentApi.completePaidShare).toHaveBeenCalledWith("return-project"));
    } finally { window.history.replaceState(null, "", original); }
  });

  it("saves edits made after opening the payment panel before starting checkout", async () => {
    await restoreLegacyPreview();
    fireEvent.click(await screen.findByRole("button", { name: /发布并获取链接/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await screen.findByRole("heading", { name: "解锁当前项目" });
    fireEvent.click(screen.getByRole("button", { name: "回到上一步" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "展示姓名" }), { target: { value: "支付前改名" } });
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认并发布" }));
    await screen.findByRole("heading", { name: "解锁当前项目" });
    const checkout = screen.getByRole("button", { name: /前往支付宝沙箱收银台/ });
    await waitFor(() => expect(checkout).toBeEnabled());
    fireEvent.click(checkout);
    await waitFor(() => expect(paymentApi.updateProject).toHaveBeenCalledWith("project-1",
      expect.objectContaining({ content: expect.objectContaining({
        profile: expect.objectContaining({ name: "支付前改名" })
      }) }), expect.any(Number)));
  });

  it("shows campus activities under their own heading in the showcase", () => {
    const config = {
      ...rawConfig,
      content: { ...rawConfig.content, workExperience: [], campusExperience: ["哈尔滨理工大学嵌入式创新实验室 成员"], education: ["哈尔滨理工大学"] }
    } as DesignConfig;
    render(<ShowcasePage config={config} />);
    expect(screen.getByRole("heading", { name: "校园经历" })).toBeInTheDocument();
    expect(screen.getByText("哈尔滨理工大学嵌入式创新实验室 成员")).toBeInTheDocument();
  });

  it("keeps card controls manual on touch input and explains the downgrade", async () => {
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 1 });
    try {
      await restoreLegacyPreview(scrollBoundLegacyConfig);
      fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
      await screen.findByText("草稿已保存");
      const config = vi.mocked(paymentApi.updateProject).mock.calls[0][1];
      expect(config.styleVector.S).toBe(0.75);
      expect(config.marquee.bindToScroll).toBe(true);
      expect(config.stackedCards.enableTilt).toBe(true);
      expect(config.stackedCards.autoPlay).toBe(false);
      expect(screen.getByTestId("marquee-track-0")).toHaveStyle({ animationName: "marquee-travel" });
    } finally {
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 0 });
    }
  });

  it("downgrades an already generated configuration after an actual touch event", async () => {
    await restoreLegacyPreview(scrollBoundLegacyConfig);
    expect(screen.getByTestId("marquee-track-0")).toHaveStyle({ animationName: "none" });
    fireEvent.touchStart(window);
    await waitFor(() => expect(screen.getByTestId("marquee-track-0")).toHaveStyle({ animationName: "marquee-travel" }));
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await screen.findByText("草稿已保存");
    const config = vi.mocked(paymentApi.updateProject).mock.calls[0][1];
    expect(config.marquee.bindToScroll).toBe(true);
    expect(config.stackedCards.autoPlay).toBe(false);
  });
});

describe("release URL and navigation", () => {
  it("loads a direct publish URL without posting or checking out and returns to the same project", async () => {
    history.replaceState(null, "", "/release/project-1?panel=publish");
    render(<App />, { reactStrictMode: true });
    await screen.findByRole("button", { name: "确认并发布" });
    expect(paymentApi.project).toHaveBeenCalledWith("project-1");
    expect(paymentApi.checkout).not.toHaveBeenCalled();
    expect(paymentApi.publish).not.toHaveBeenCalled();
    expect(paymentApi.updateProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "暂不分享，返回预览" }));
    expect(location.pathname + location.search).toBe("/release/project-1");
    expect(await screen.findByRole("textbox", { name: "展示姓名" })).toHaveValue("Alex Morgan");
  });

  it("keeps local edits when switching panels and offers recovery after history navigation", async () => {
    await restoreLegacyPreview();
    fireEvent.change(screen.getByRole("textbox", { name: "展示姓名" }), { target: { value: "Local edit" } });
    fireEvent.click(screen.getByRole("button", { name: /发布并获取链接/ }));
    expect(location.pathname + location.search).toBe("/release/project-1?panel=publish");
    const visit = (url: string) => {
      history.replaceState(null, "", url);
      fireEvent(window, new PopStateEvent("popstate"));
    };
    visit("/release/project-1");
    expect(screen.getByRole("textbox", { name: "展示姓名" })).toHaveValue("Local edit");
    visit("/");
    visit("/release/project-1");
    fireEvent.click(await screen.findByRole("button", { name: "恢复修改" }));
    expect(screen.getByRole("textbox", { name: "展示姓名" })).toHaveValue("Local edit");
    expect(paymentApi.updateProject).not.toHaveBeenCalled();
  });

  it("never applies edits to another revision", async () => {
    pendingEdits.set("project-1", { revision: 7, config: rawConfig as DesignConfig, draft: null });
    await restoreLegacyPreview();
    expect(await screen.findByRole("alert")).toHaveTextContent("版本已更新");
    expect(screen.queryByRole("button", { name: "恢复修改" })).toBeNull();
  });

  it("does not accept a deployment belonging to another project", async () => {
    history.replaceState(null, "", "/release/project-1?github_deployment=task");
    vi.mocked(githubPagesApi.status).mockResolvedValue({ id: "task", projectId: "other", repo: "other",
      revision: 1, stage: "published", siteUrl: null, repoUrl: null, error: null });
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent("部署记录与当前项目不匹配");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("retries avatar persistence without requesting another generation", async () => {
    const { input } = await reachPixelStyle();
    vi.mocked(generationApi.generateAvatar).mockResolvedValueOnce(pixelArtwork);
    vi.mocked(paymentApi.createProject).mockRejectedValueOnce(new Error("保存失败"));
    await choosePixelPhoto(input);
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    fireEvent.click(await screen.findByRole("button", { name: "重试保存作品" }));
    await screen.findByTestId("pixel-world-page");
    expect(location.pathname).toBe("/release/project-1");
    expect(generationApi.generatePortfolio).toHaveBeenCalledTimes(1);
    expect(generationApi.generateAvatar).toHaveBeenCalledTimes(1);
    expect(paymentApi.createProject).toHaveBeenCalledTimes(2);
  });
});
