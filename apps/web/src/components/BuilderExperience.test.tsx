import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DesignConfig } from "../../../../packages/contracts/src/config";
import type { CurrentTemplateId } from "../../../../packages/contracts/src/generation-request";
import { normalizeResumeDraft } from "../../../../packages/contracts/src/resume-draft";
import resumeDraftFixture from "../../../../packages/contracts/fixtures/resume-draft.v1.json";
import type { OwnedProject } from "../lib/paymentApi";
import { publicationSnapshot } from "../lib/publication";
import { createDemoShowcaseConfig } from "../demo/showcaseDemo";
import { RESULT_INSPECTOR_WIDTH_KEY, SOURCE_PANEL_WIDTH_KEY } from "./SourceColumnResizer";
import { StyleView, type StyleViewProps } from "./StyleView";
import { ReleaseView, type ReleaseViewProps } from "./ReleaseView";

type Props = StyleViewProps & ReleaseViewProps & { phase: "quiz" | "result" | "delivery" };
function StepView(props: Props) {
  return props.phase === "quiz" ? <StyleView {...props} /> : <ReleaseView {...props} publishing={props.phase === "delivery"} />;
}

it('resizes the style settings with the keyboard and remembers it independently of other pages', () => {
  localStorage.clear();
  localStorage.setItem(RESULT_INSPECTOR_WIDTH_KEY, '460');
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const panel = this.classList.contains('proof-style-controls');
    return { width: panel ? 600 : 800, left: panel ? 818 : 0, right: panel ? 1418 : 800,
      top: 0, bottom: 600, height: 600, x: panel ? 818 : 0, y: 0 } as DOMRect;
  });
  try {
    const view = renderStyleStep();
    const handle = screen.getByRole('separator', { name: '调整风格设置面板宽度' });
    const controls = screen.getByRole('region', { name: '网站模板与头像' });
    expect(controls).toContainElement(handle);
    expect(handle).toHaveAttribute('aria-controls', controls.id);
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(controls.parentElement?.style.getPropertyValue('--proof-style-controls-width')).toBe('616px');
    expect(localStorage.getItem(RESULT_INSPECTOR_WIDTH_KEY)).toBe('460');
    view.unmount();
    renderStyleStep();
    expect(screen.getByRole('region', { name: '网站模板与头像' }).parentElement?.style
      .getPropertyValue('--proof-style-controls-width')).toBe('616px');
  } finally { measure.mockRestore(); localStorage.clear(); }
});

it('drags the style boundary and saves the width only after releasing it', () => {
  localStorage.clear();
  const capture = vi.fn();
  const originalCapture = Object.getOwnPropertyDescriptor(Element.prototype, 'setPointerCapture');
  Object.defineProperty(Element.prototype, 'setPointerCapture', { configurable: true, value: capture });
  const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: this.classList.contains('proof-style-controls') ? 600 : 800 } as DOMRect;
  });
  try {
    renderStyleStep();
    const handle = screen.getByRole('separator', { name: '调整风格设置面板宽度' });
    const layout = screen.getByRole('region', { name: '网站模板与头像' }).parentElement!;
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 818 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 718 });
    expect(layout.style.getPropertyValue('--proof-style-controls-width')).toBe('700px');
    expect(layout).toHaveAttribute('data-resizing', 'true');
    expect(localStorage.getItem('buildurprofile:style-controls-width')).toBeNull();
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: -1000 });
    expect(layout.style.getPropertyValue('--proof-style-controls-width')).toBe('1040px');
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 2000 });
    expect(layout.style.getPropertyValue('--proof-style-controls-width')).toBe('360px');
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 718 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    expect(localStorage.getItem('buildurprofile:style-controls-width')).toBe('700');
    expect(layout).not.toHaveAttribute('data-resizing');
  } finally {
    measure.mockRestore(); localStorage.clear();
    if (originalCapture) Object.defineProperty(Element.prototype, 'setPointerCapture', originalCapture);
    else Reflect.deleteProperty(Element.prototype, 'setPointerCapture');
  }
});

function renderStyleStep(overrides: Partial<Parameters<typeof StepView>[0]> = {}) {
  const props = {
    phase: "quiz" as const,
    progress: "",
    error: "",
    confirmedContent: createDemoShowcaseConfig("warm-macaron-v1").content,
    styleResumeId: "resume_synthetic",
    resultResumeId: null,
    selectedTemplate: "warm-macaron-v1" as CurrentTemplateId,
    generated: null,
    projectId: "synthetic",
    projectPaid: false,
    isTouch: false,
    share: null,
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
    onReturnToEditor: vi.fn(), onHome: vi.fn(), onUpload: vi.fn(), publishing: false,
    onPhoto: vi.fn(),
    onClearPhoto: vi.fn(),
    onSelectTemplate: vi.fn(),
    onGenerate: vi.fn(),
    onEditResultDraft: vi.fn(),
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
    onChangeTemplate: vi.fn(),
    ...overrides
  };
  const view = render(<StepView {...props} />);
  const generate = () => screen.getByRole("button", { name: /生成我的 Showcase/ });
  const rerender = (next: Partial<typeof props>) => view.rerender(<StepView {...props} {...next} />);
  return { props, generate, rerender, unmount: view.unmount };
}

it("renders the three unified publish cards, top-right offline export and icon copy buttons without redundant saved-links or return buttons", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const onGitHubPages = vi.fn();
  const { props, rerender } = renderStyleStep({ phase: "delivery", projectId: "published", projectPaid: true,
    generated: createDemoShowcaseConfig("warm-macaron-v1"), onGitHubPages });
  expect(screen.getByText(/当前项目已解锁长期分享/)).toBeVisible();
  expect(screen.queryByText(/一次付费/)).not.toBeInTheDocument();
  const offlineExport = screen.getByRole("button", { name: "导出本地文件" });
  expect(offlineExport).toBeEnabled();
  fireEvent.click(offlineExport);
  expect(props.onRequestDelivery).toHaveBeenCalledWith("export");

  rerender({
    restoredDelivery: true,
    share: { id: "saved", url: "https://burp.marshuni.fun/#share=saved", expiresAt: null }
  });
  expect(screen.getByRole("heading", { name: "项目恢复ID" })).toBeVisible();
  expect(screen.getByText("请妥善保存。清除网站 Cookie 或更换浏览器后，可用它恢复作品草稿和购买资格。持有该 ID 的人可以接管项目。")).toBeVisible();
  expect(screen.getByRole("heading", { name: "快速分享链接" })).toBeVisible();
  expect(screen.getByText("长期有效 · 可随时撤销")).toBeVisible();
  expect(screen.queryByText(/有效至|1970/)).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "已发布链接" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /返回预览，继续编辑/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "回到上一步" })).toBeEnabled();

  const copyShareButton = screen.getByRole("button", { name: "复制分享链接" });
  fireEvent.click(copyShareButton);
  expect(props.onCopyShare).toHaveBeenCalledTimes(1);

  expect(screen.getByRole("heading", { name: "部署到 GitHub Pages" })).toBeVisible();
  expect(screen.getByText("将作品托管至全球最大的代码平台 GitHub。免费获取 github.io 专属域名，长期稳定访问，把个人履历直接放进开发者生态里。")).toBeVisible();
  expect(screen.getByText("该功能须跳转至 GitHub 授权。BURP 会在你的账号下自动新建仓库，并完成页面的配置与上线。")).toBeVisible();
  const deployButton = screen.getByRole("button", { name: /授权 GitHub 并一键部署/ });
  fireEvent.click(deployButton);
  expect(onGitHubPages).toHaveBeenCalledTimes(1);
});

it("detects a changed personal pixel role even when the base project is unchanged", () => {
  const artwork = { assetUrl: "data:image/png;base64,YQ==", styleId: "pixel-halfbody-v1", alt: "合成角色" };
  const config = { ...createDemoShowcaseConfig("pixel-world-v1"), heroArtwork: artwork };
  const { rerender } = renderStyleStep({ phase: "delivery", generated: config, projectId: "pixel-project",
    projectPaid: true, restoredDelivery: true, share: { url: "/share/synthetic", id: "synthetic", expiresAt: Date.now() + 60_000 },
    shareSnapshot: publicationSnapshot(config) });
  expect(screen.queryByText("预览已更新，重新发布后将同步至原链接。")).not.toBeInTheDocument();
  rerender({ generated: { ...config, heroArtwork: { ...artwork, assetUrl: "data:image/png;base64,Yg==" } } });
  expect(screen.getByText("预览已更新，重新发布后将同步至原链接。")).toBeVisible();
});

describe("StepView photo gating", () => {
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

  it("requires removing the selected photo when pixel generation is disabled", () => {
    const { generate } = renderStyleStep({ selectedTemplate: "pixel-world-v1", pixelAvatarAvailability: "disabled",
      photoDataUrl: "data:image/png;base64,aGVsbG8=", photoName: "me.png" });
    expect(screen.getByRole("button", { name: "移除照片" })).toBeVisible();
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

describe("StepView preset handover", () => {
  it("lists three presets after retiring minimal and bold", () => {
    renderStyleStep();
    const presets = Array.from(document.querySelectorAll("[data-preset]"));
    expect(presets).toHaveLength(3);
    expect(screen.getByRole("button", { name: /暖调马卡龙/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /理性简约/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /大胆实验/ })).not.toBeInTheDocument();
  });

  it("changes the selected template when its card is pressed", () => {
    const { props } = renderStyleStep({ selectedTemplate: "cyber-creator-v1" });
    fireEvent.click(screen.getByRole("button", { name: "暖调马卡龙" }));
    expect(props.onSelectTemplate).toHaveBeenCalledWith("warm-macaron-v1");
  });

  it("renders the real macaron hero preview with the default portrait", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    expect(document.querySelector(".macaron-template-preview")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "林予安的默认形象" }))
      .toHaveAttribute("src", "/warm-macaron-default.svg");
    expect(screen.getByText(/马卡龙样张展示真实模板首屏/)).toBeInTheDocument();
  });

  it("shows the uploaded photo directly in the macaron hero preview", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1", photoDataUrl: "data:image/png;base64,aGVsbG8=" });
    expect(screen.getByRole("img", { name: "林予安的个人照片" }))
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

  it("omits the role picker and the default role subtitle from the style step", () => {
    renderStyleStep();
    // 风格页不再让用户选展示方向：生成固定按默认方向，右栏既没有分段控件也没有单选钮
    expect(screen.queryByText("展示方向")).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(within(screen.getByLabelText("首屏实时预览")).queryByText("前端 / 创意开发者")).not.toBeInTheDocument();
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

  it("places the back link in the workflow header", () => {
    renderStyleStep({ selectedTemplate: "warm-macaron-v1" });
    const bar = screen.getByRole("button", { name: /生成我的 Showcase/ }).closest("section")!;
    expect(bar).toHaveClass("proof-style-generate");
    expect(within(document.querySelector<HTMLElement>(".workflow-nav")!).getByRole("link", { name: "回到上一步" })).toHaveAttribute("href", "/editor/resume_synthetic");
    expect(within(bar).queryByRole("link")).toBeNull();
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

describe("StepView result actions", () => {
  it("places preview and editing actions around the two panels", () => {
    const generated = createDemoShowcaseConfig("warm-macaron-v1");
    const { props } = renderStyleStep({ phase: "result", generated, resultResumeId: "resume_synthetic",
      sharedDraft: normalizeResumeDraft(resumeDraftFixture) });
    const zoom = screen.getByRole("group", { name: "预览缩放" });
    expect(zoom.nextElementSibling).toBe(screen.getByRole("button", { name: "在新标签页中预览" }));
    expect(screen.getByRole("button", { name: "保存草稿" }).parentElement).toHaveTextContent("调整你的网站");
    expect(screen.getByRole("button", { name: "导出文件" }).nextElementSibling).toBe(screen.getByRole("button", { name: /发布并获取链接/ }));
    expect(screen.queryByRole("tab", { name: "设置" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("tab", { name: "内容" }), { key: "ArrowRight" });
    const style = screen.getByRole("tab", { name: "样式", selected: true });
    expect(style).toHaveFocus();
    const changeTemplate = screen.getByRole("button", { name: "更换模板" });
    expect(screen.getByRole("tabpanel")).toHaveTextContent(/^更换模板$/);
    fireEvent.click(changeTemplate);
    fireEvent.click(within(document.querySelector<HTMLElement>(".workflow-nav")!).getByRole("button", { name: "回到上一步" }));
    expect(props.onChangeTemplate).toHaveBeenCalledTimes(2);
  });
});

describe("StepView result layout", () => {
  // 结果页与编辑页一样能拖动两栏边界：分割条挂在编辑面板左外侧，宽度记在结果页自己的键下
  it("splits the preview and the editing panel with a splitter that widens the panel", () => {
    localStorage.removeItem(RESULT_INSPECTOR_WIDTH_KEY);
    try {
      renderStyleStep({ phase: "result", generated: createDemoShowcaseConfig("warm-macaron-v1") as DesignConfig });
      const splitter = screen.getByRole("separator", { name: "调整编辑面板宽度" });
      const inspector = screen.getByRole("complementary", { name: "作品集编辑" });
      expect(splitter).toHaveAttribute("aria-controls", inspector.id);
      expect(inspector).toContainElement(splitter);
      expect(inspector.previousElementSibling).toHaveClass("proof-preview-column");
      // jsdom 没有布局：给出右栏 380px、预览列 1120px 的矩形
      vi.spyOn(inspector, "getBoundingClientRect")
        .mockReturnValue({ left: 1140, right: 1520, width: 380, top: 0, bottom: 600, height: 600, x: 1140, y: 0 } as DOMRect);
      vi.spyOn(document.querySelector(".proof-preview-column")!, "getBoundingClientRect")
        .mockReturnValue({ left: 0, right: 1120, width: 1120, top: 0, bottom: 600, height: 600, x: 0, y: 0 } as DOMRect);
      fireEvent.keyDown(splitter, { key: "ArrowLeft" });
      expect(document.querySelector<HTMLElement>(".proof-result-layout")!.style.getPropertyValue("--proof-inspector-width")).toBe("396px");
      expect(localStorage.getItem(RESULT_INSPECTOR_WIDTH_KEY)).toBe("396");
      // 编辑页原文面板的宽度各记各的
      expect(localStorage.getItem(SOURCE_PANEL_WIDTH_KEY)).toBeNull();
    } finally {
      localStorage.removeItem(RESULT_INSPECTOR_WIDTH_KEY);
    }
  });
});
