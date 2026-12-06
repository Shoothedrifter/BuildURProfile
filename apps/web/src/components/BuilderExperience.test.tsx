import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DesignConfig, DesignConfigV4, JobRole, TemplateId } from "../../../../packages/contracts/src/config";
import type { ResumeDraft } from "../lib/resume";
import type { OwnedProject } from "../lib/paymentApi";
import { createDemoShowcaseConfig } from "../demo/showcaseDemo";
import { BuilderExperience } from "./BuilderExperience";

const emptyField = (value = "") => ({ value, source: value, page: 1, included: true });
/** 浏览器解析草稿的最小形态：仅触发 quiz 渲染与预设答案应用路径。 */
const browserDraft = {
  version: "resume-candidate-v2",
  name: emptyField("林予安"),
  email: emptyField("lin@example.test"),
  basicInfo: [], jobIntent: [], selfEvaluation: [], education: [], workExperience: [],
  campusExperience: [], projects: [], awards: [], skills: [], other: []
} as ResumeDraft;

const macaronAnswers = {
  "e-presence": 3,
  "e-type": 2,
  "k-pace": 2,
  "k-cards": 2,
  "p-tone": 2,
  "p-strength": 2,
  "s-browse": 2,
  "s-control": 2
};

function renderStyleStep(overrides: Partial<Parameters<typeof BuilderExperience>[0]> = {}) {
  const props = {
    phase: "quiz" as const,
    fileName: "",
    selectedFile: null,
    progress: "",
    error: "",
    draft: null,
    hasConfirmedResume: true,
    confirmedContent: null,
    styleResumeId: "resume_synthetic",
    resultResumeId: null,
    role: "ui-ux-designer" as JobRole,
    selectedTemplate: null as TemplateId | null,
    generated: null,
    projectId: null,
    projectPaid: false,
    isTouch: false,
    share: null,
    savedShares: [],
    projects: [] as OwnedProject[],
    offer: null,
    quotedAmountYuan: null,
    paymentIntent: null,
    restoredDelivery: false,
    draftSaved: false,
    shareSnapshot: "",
    resultError: "",
    exporting: false,
    photoDataUrl: null as string | null,
    photoName: "",
    generatingAvatar: false,
    pixelAvatarAvailability: "disabled" as const,
    onPhaseChange: vi.fn(),
    onSelectFile: vi.fn(),
    onParseFile: vi.fn(),
    onPhoto: vi.fn(),
    onClearPhoto: vi.fn(),
    onUpdateSingle: vi.fn(),
    onUpdateGroup: vi.fn(),
    onReclassify: vi.fn(),
    onConfirm: vi.fn(),
    onApplyAnswers: vi.fn(),
    onSelectTemplate: vi.fn(),
    onGenerate: vi.fn(),
    onRunAvatarGeneration: vi.fn(),
    onEditGenerated: vi.fn(),
    onSaveDraft: vi.fn(),
    onRequestDelivery: vi.fn(),
    onConfirmPublish: vi.fn(),
    onStartPayment: vi.fn(),
    onCheckEntitlement: vi.fn(),
    onResumeProject: vi.fn(),
    onDeleteProject: vi.fn(async () => undefined),
    onCopyShare: vi.fn(),
    onRemoveShare: vi.fn(),
    onRemoveSavedShare: vi.fn(),
    onRestartQuiz: vi.fn(),
    ...overrides
  };
  render(<BuilderExperience {...props} />);
  const generate = () => screen.getByRole("button", { name: /生成我的 Showcase/ });
  return { props, generate };
}

describe("BuilderExperience photo gating", () => {
  it("opens the macaron direct photo picker without the vendor gate and keeps generate enabled", () => {
    const { generate } = renderStyleStep({ selectedTemplate: "warm-macaron-v1", pixelAvatarAvailability: "disabled",
      photoDataUrl: "data:image/png;base64,aGVsbG8=", photoName: "me.png" });
    expect(screen.getByLabelText("选择个人肖像照片")).toBeInTheDocument();
    expect(generate()).toBeEnabled();
  });

  // 头像卡的说明只留一句用途：不再出现供应商、保留期限、资产区这些实现细节
  it.each([
    ["warm-macaron-v1", "照片可选。将单人照片用作首屏形象。"],
    ["cyber-creator-v1", "照片可选。将单人照片转为赛博动漫头像。"],
    ["pixel-world-v1", "照片可选。将单人照片转为像素头像。"]
  ] as const)("keeps the photo note of %s to one plain sentence", (templateId, note) => {
    renderStyleStep({ selectedTemplate: templateId, pixelAvatarAvailability: "enabled" });
    expect(screen.getByRole("region", { name: "个人头像 · 可选" })).toHaveTextContent(note);
    expect(screen.queryByText(/Cloudflare|OpenAI|保留 \d 天|私有资产区|图像生成供应商/)).toBeNull();
  });

  // 选完照片只给文件名看不出选的是哪张：上传框中央的 ＋ 圆标换成这张照片的小预览，点它即可重选
  it.each(["warm-macaron-v1", "cyber-creator-v1"] as const)("swaps the plus badge for a small preview of the chosen photo in %s", (templateId) => {
    renderStyleStep({ selectedTemplate: templateId, photoDataUrl: "data:image/png;base64,aGVsbG8=", photoName: "me.png" });
    const thumb = screen.getByRole("img", { name: "已选照片预览" });
    expect(thumb).toHaveAttribute("src", "data:image/png;base64,aGVsbG8=");
    expect(thumb).toHaveClass("proof-avatar-thumb");
    // 预览落在上传框里：整块仍是「重新选择照片」的点击与拖放目标
    const zone = thumb.closest<HTMLLabelElement>("label.proof-avatar-upload")!;
    expect(zone).toHaveTextContent("重新选择照片");
    expect(within(zone).queryByText("＋")).toBeNull();
    expect(screen.getByText("me.png")).toBeInTheDocument();
  });

  it("does not render a thumbnail before a photo is chosen", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    expect(screen.queryByRole("img", { name: "已选照片预览" })).toBeNull();
  });

  it("keeps the macaron picker open when pixel generation is enabled", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1", pixelAvatarAvailability: "enabled",
      photoDataUrl: "data:image/png;base64,aGVsbG8=" });
    expect(screen.getByLabelText("选择个人肖像照片")).toBeInTheDocument();
  });

  it("still blocks vendor photo generation for non-macaron templates", () => {
    const { generate } = renderStyleStep({ selectedTemplate: "warm-v1", pixelAvatarAvailability: "enabled",
      photoDataUrl: "data:image/png;base64,aGVsbG8=", photoName: "me.png" });
    expect(screen.queryByLabelText("选择个人肖像照片")).not.toBeInTheDocument();
    expect(screen.getByText(/当前模板暂不支持照片生成/)).toBeInTheDocument();
    expect(generate()).toBeDisabled();
  });

  it("shows the disabled notice for Pixel World", () => {
    renderStyleStep({ selectedTemplate: "pixel-world-v1", pixelAvatarAvailability: "disabled" });
    expect(screen.queryByLabelText("选择个人肖像照片")).not.toBeInTheDocument();
    expect(screen.getByText(/当前部署未启用像素头像生成/)).toBeInTheDocument();
  });

  it("invokes the generate handler from the macaron step", () => {
    const { props } = renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    fireEvent.click(screen.getByRole("button", { name: /生成我的 Showcase/ }));
    expect(props.onGenerate).toHaveBeenCalled();
  });
});

describe("BuilderExperience preset handover", () => {
  it("lists three presets after retiring minimal and bold", () => {
    renderStyleStep();
    const presets = Array.from(document.querySelectorAll("[data-preset]"));
    expect(presets).toHaveLength(3);
    expect(screen.getByRole("button", { name: /暖调马卡龙/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /理性简约/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /大胆实验/ })).not.toBeInTheDocument();
  });

  it("selects the macaron template and applies the warm answer combination", () => {
    const { props } = renderStyleStep({ hasConfirmedResume: false, draft: browserDraft });
    fireEvent.click(screen.getByRole("button", { name: /暖调马卡龙/ }));
    expect(props.onSelectTemplate).toHaveBeenCalledWith("warm-macaron-v1");
    expect(props.onApplyAnswers).toHaveBeenCalledWith(macaronAnswers);
  });

  it("renders the real macaron hero preview with the default portrait", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    expect(document.querySelector(".macaron-template-preview")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "你的名字的默认形象" }))
      .toHaveAttribute("src", "/warm-macaron-default.svg");
    expect(screen.getByText(/马卡龙样张展示真实模板首屏/)).toBeInTheDocument();
  });

  it("shows the uploaded photo directly in the macaron hero preview", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1", photoDataUrl: "data:image/png;base64,aGVsbG8=" });
    expect(screen.getByRole("img", { name: "你的名字的个人照片" }))
      .toHaveAttribute("src", "data:image/png;base64,aGVsbG8=");
  });

  it("marks the selected template with a tick badge instead of label text", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    const card = screen.getByRole("button", { name: "暖调马卡龙" });
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(within(card).getByText("✓")).toHaveClass("proof-tpl-tick");
    expect(screen.queryByText(/已选/)).not.toBeInTheDocument();
    expect(within(screen.getByRole("button", { name: "赛博科技" })).queryByText("✓")).not.toBeInTheDocument();
  });

  // ⑫ 从 label 划到子元素（＋ / 「上传照片」）时浏览器会先 dragenter 子元素再 dragleave label：
  // 不计数的话高亮会在每次划过子元素时闪一下
  it("keeps the avatar drop zone highlighted while the drag passes over its child elements", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    const zone = screen.getByText("拖放照片到此处，或点击上传").closest("label")!;
    const child = within(zone).getByText("上传照片");
    fireEvent.dragEnter(zone);
    fireEvent.dragEnter(child);
    fireEvent.dragLeave(zone);
    expect(zone).toHaveAttribute("data-dragging", "true");
    fireEvent.dragLeave(child);
    expect(zone).not.toHaveAttribute("data-dragging");
  });

  it("accepts a dropped photo through the same handler as the file input", () => {
    const { props } = renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    const zone = screen.getByText("拖放照片到此处，或点击上传").closest("label")!;
    fireEvent.dragOver(zone);
    expect(zone).toHaveAttribute("data-dragging", "true");
    fireEvent.drop(zone, { dataTransfer: { files: [new File(["x"], "me.png", { type: "image/png" })] } });
    expect(zone).not.toHaveAttribute("data-dragging");
    expect(props.onPhoto).toHaveBeenCalledTimes(1);
    expect((vi.mocked(props.onPhoto).mock.calls[0][0] as File).name).toBe("me.png");
    fireEvent.change(screen.getByLabelText("选择个人肖像照片"), { target: { files: [new File(["y"], "you.png", { type: "image/png" })] } });
    expect(props.onPhoto).toHaveBeenCalledTimes(2);
    expect((vi.mocked(props.onPhoto).mock.calls[1][0] as File).name).toBe("you.png");
  });

  it("drops the role picker and only shows the fixed direction in the preview", () => {
    renderStyleStep();
    // 风格页不再让用户选展示方向：生成固定按默认方向，右栏既没有分段控件也没有单选钮
    expect(screen.queryByText("展示方向")).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    // 样张首屏的副标题仍写生成时会用的方向
    expect(within(screen.getByLabelText("首屏实时预览")).getByText("UI / UX 设计师")).toBeInTheDocument();
  });

  it("moves generate out of the template card", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1", generatingAvatar: true });
    expect(within(screen.getByRole("region", { name: "网站模板" })).queryByRole("button", { name: /生成我的 Showcase|正在生成作品/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "正在生成作品…" })).toHaveClass("proof-button--primary");
  });

  // style.html：右栏先选模板再看头像（头像行为随模板变），两张独立卡而不是一张大卡
  it("orders the right column template then avatar and splits it into two standalone cards", () => {
    renderStyleStep();
    const column = screen.getByRole("region", { name: "网站模板与头像" });
    expect(column).not.toHaveClass("proof-card");
    const text = column.textContent!;
    expect(text.indexOf("网站模板")).toBeLessThan(text.indexOf("个人头像"));
    expect(text.indexOf("个人头像")).toBeLessThan(text.indexOf("生成我的 Showcase"));
    const cards = Array.from(column.querySelectorAll(":scope > .proof-card"));
    expect(cards).toHaveLength(2);
    expect(screen.getByRole("region", { name: "个人头像 · 可选" })).toHaveClass("proof-card");
  });

  it("places the back link beside generate at the bottom of the right column", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    const bar = screen.getByRole("button", { name: /生成我的 Showcase/ }).closest("section")!;
    expect(bar).toHaveClass("proof-style-generate");
    expect(within(bar).getByRole("link", { name: "← 返回资料" })).toHaveAttribute("href", "/editor/resume_synthetic");
    expect(document.querySelector(".proof-style-actions")).not.toBeInTheDocument();
  });

  it("names the selected template in the preview caption instead of the heading", () => {
    renderStyleStep({ selectedTemplate: "cyber-creator-v1" });
    const sample = screen.getByLabelText("首屏实时预览");
    expect(within(sample).getByRole("heading", { name: "实时预览 / 首屏样张" })).toBeInTheDocument();
    expect(within(sample).getByText("赛博科技")).toHaveClass("proof-style-preview-name");
    expect(within(sample).queryByRole("heading", { name: /赛博科技/ })).not.toBeInTheDocument();
  });

  it("leads the avatar slot with a decorative plus glyph", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    const zone = screen.getByText("拖放照片到此处，或点击上传").closest("label")!;
    const plus = within(zone).getByText("＋");
    expect(plus).toHaveClass("proof-avatar-plus");
    expect(plus).toHaveAttribute("aria-hidden", "true");
    expect(within(zone).getByText("上传照片")).toBeInTheDocument();
  });
});

describe("BuilderExperience result photo settings", () => {
  function renderMacaronResult(overrides: Partial<Parameters<typeof BuilderExperience>[0]> = {},
    heroPhoto?: { assetUrl: string; alt: string }) {
    const base = createDemoShowcaseConfig("warm-macaron-v1") as DesignConfig;
    const generated = heroPhoto ? { ...base, heroPhoto } as DesignConfig : base;
    return { generated, ...renderStyleStep({ phase: "result", generated, ...overrides }) };
  }

  function openPhotoSettings() {
    fireEvent.click(screen.getByRole("tab", { name: "设置" }));
    fireEvent.click(screen.getByText("更换照片 →"));
  }

  it("swaps the embedded photo through the picker without a vendor task", () => {
    const { props, generated } = renderMacaronResult({
      photoDataUrl: "data:image/png;base64,bmV3cGhvdG8=", photoName: "new.png"
    });
    openPhotoSettings();
    expect(screen.getByText("照片可选。将单人照片用作首屏形象。")).toBeInTheDocument();
    expect(props.onRunAvatarGeneration).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /应用新照片/ }));
    expect(props.onEditGenerated).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    const update = vi.mocked(props.onEditGenerated).mock.calls[0][0];
    expect((update(generated) as DesignConfigV4).heroPhoto).toEqual({
      assetUrl: "data:image/png;base64,bmV3cGhvdG8=",
      alt: "林予安的个人照片"
    });
  });

  it("offers removal when the work embeds a photo but no local copy is held", () => {
    const { props } = renderMacaronResult({ photoDataUrl: null, photoName: "" },
      { assetUrl: "/api/portraits/expired", alt: "林予安的个人照片" });
    openPhotoSettings();
    expect(screen.queryByLabelText("选择个人肖像照片")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /移除作品中的照片/ }));
    expect(props.onClearPhoto).toHaveBeenCalledOnce();
  });
});
