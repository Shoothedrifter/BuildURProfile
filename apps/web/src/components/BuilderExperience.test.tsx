import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesignConfig } from "../../../../packages/contracts/src/config";
import type { CurrentTemplateId } from "../../../../packages/contracts/src/generation-request";
import { normalizeResumeDraft } from "../../../../packages/contracts/src/resume-draft";
import resumeDraftFixture from "../../../../packages/contracts/fixtures/resume-draft.v1.json";
import type { OwnedProject } from "../lib/paymentApi";
import { publicationSnapshot } from "../lib/publication";
import { createDemoShowcaseConfig } from "../demo/showcaseDemo";
import { RESULT_INSPECTOR_WIDTH_KEY, SOURCE_PANEL_WIDTH_KEY } from "./SourceColumnResizer";
import { BuilderExperience } from "./BuilderExperience";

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

function renderStyleStep(overrides: Partial<Parameters<typeof BuilderExperience>[0]> = {}) {
  const props = {
    phase: "quiz" as const,
    progress: "",
    error: "",
    confirmedContent: createDemoShowcaseConfig("warm-macaron-v1").content,
    styleResumeId: "resume_synthetic",
    resultResumeId: null,
    selectedTemplate: "warm-macaron-v1" as CurrentTemplateId,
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
    onRemoveSavedShare: vi.fn(),
    onRestartQuiz: vi.fn(),
    ...overrides
  };
  const view = render(<BuilderExperience {...props} />);
  const generate = () => screen.getByRole("button", { name: /生成我的 Showcase/ });
  // 阶段由父组件通过 props 切换：模拟父组件响应 onPhaseChange 后的重渲染
  const rerender = (next: Partial<typeof props>) => view.rerender(<BuilderExperience {...props} {...next} />);
  return { props, generate, rerender, unmount: view.unmount };
}

it("describes stable links for unlocked projects and renders undated saved links", () => {
  const { rerender } = renderStyleStep({ phase: "delivery", projectId: "published", projectPaid: true,
    generated: createDemoShowcaseConfig("warm-macaron-v1"),
    savedShares: [{ id: "saved", url: "/#share=saved", expiresAt: null }] });
  expect(screen.getByText(/当前项目已解锁长期分享/)).toBeVisible();
  expect(screen.queryByText(/一次付费/)).not.toBeInTheDocument();
  rerender({ restoredDelivery: true });
  expect(screen.getByText("长期有效")).toBeVisible();
  expect(screen.getByRole("button", { name: "撤销分享 saved" })).toBeVisible();
  expect(screen.queryByText(/有效至|1970/)).not.toBeInTheDocument();
});

it("detects a changed personal pixel role even when the base project is unchanged", () => {
  const artwork = { assetUrl: "data:image/png;base64,YQ==", styleId: "pixel-halfbody-v1", alt: "合成角色" };
  const config = { ...createDemoShowcaseConfig("pixel-world-v1"), heroArtwork: artwork };
  const { rerender } = renderStyleStep({ phase: "delivery", generated: config, projectId: "pixel-project",
    projectPaid: true, restoredDelivery: true, share: { url: "/share/synthetic", id: "synthetic", expiresAt: Date.now() + 60_000 },
    shareSnapshot: publicationSnapshot(config) });
  expect(screen.queryByText("预览已更新，重新发布后将同步至原链接。")).not.toBeInTheDocument();
  rerender({ pixelArtwork: { ...artwork, assetUrl: "data:image/png;base64,Yg==" } });
  expect(screen.getByText("预览已更新，重新发布后将同步至原链接。")).toBeVisible();
});

describe("BuilderExperience sample page", () => {
  // 打开样例、切换模板和返回首页都会滚动；jsdom 没有实现 scrollTo，桩掉以免打印未实现提示
  beforeEach(() => vi.stubGlobal("scrollTo", vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  // 「查看完整作品集样例」不再是旧皮肤的英文样例：同一份林予安内容，按首页选中的模板打开
  it("opens the fictional portfolio on the template picked in the homepage comparison", () => {
    const { props, rerender } = renderStyleStep({ phase: "landing" });
    fireEvent.click(screen.getByRole("button", { name: "赛博科技" }));
    fireEvent.click(screen.getByRole("button", { name: "查看完整作品集样例" }));
    expect(props.onPhaseChange).toHaveBeenCalledWith("mock");
    rerender({ phase: "mock" });
    expect(screen.getByTestId("cyber-creator-page")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "你好，我是予安" })).toBeInTheDocument();
  });

  it("switches the sample between the three templates", () => {
    renderStyleStep({ phase: "mock" });
    const templates = within(screen.getByRole("group", { name: "样例模板" }));
    const resume = createDemoShowcaseConfig("warm-macaron-v1").publicResume!;
    const expectResumeDownload = () => {
      // 按可访问名称直接定位链接，避开大型 PDF data URL 下的昂贵角色查询。
      const download = screen.getByLabelText("下载简历", { selector: "a" });
      expect(download.getAttribute("href") === resume.dataUrl).toBe(true);
      expect(download).toHaveAttribute("download", resume.filename);
    };
    expect(templates.getByRole("button", { name: "暖调马卡龙" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("warm-macaron-page")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "林予安" })).toBeInTheDocument();
    expectResumeDownload();

    fireEvent.click(templates.getByRole("button", { name: "赛博科技" }));
    expect(screen.getByTestId("cyber-creator-page")).toBeInTheDocument();
    expect(screen.queryByTestId("warm-macaron-page")).not.toBeInTheDocument();
    // 样例配图来自仓库内置的插图
    expect(document.querySelector('img[src="/sample/route.svg"]')).toBeInTheDocument();
    expectResumeDownload();

    fireEvent.click(templates.getByRole("button", { name: "像素世界风" }));
    expect(screen.getByTestId("pixel-world-page")).toBeInTheDocument();
    expect(screen.queryByTestId("cyber-creator-page")).not.toBeInTheDocument();
    expectResumeDownload();
  });

  // 像素样例的荣誉奖项是档案柜：样例要带足记录，堆叠窗口、切换、级别筛选和清单才有内容可演示
  it("shows a stacked award archive with level filters on the pixel sample", () => {
    renderStyleStep({ phase: "mock" });
    fireEvent.click(within(screen.getByRole("group", { name: "样例模板" })).getByRole("button", { name: "像素世界风" }));
    const region = screen.getByRole("region", { name: "荣誉奖项" });
    expect(region).toHaveTextContent("4 条荣誉记录");
    expect(region.querySelectorAll(".pixel-award-window")).toHaveLength(3);
    const levels = within(region).getByRole("combobox", { name: "筛选荣誉级别" });
    expect(within(levels).getAllByRole("option").map(option => option.textContent)).toEqual(["全部", "国家级", "省级", "校级", "其他"]);
    fireEvent.click(within(region).getByRole("button", { name: "下一条荣誉" }));
    expect(within(region).getByRole("heading", { name: "省级高校设计作品展" })).toBeVisible();
    fireEvent.change(levels, { target: { value: "国家级" } });
    expect(within(region).getByRole("heading", { name: "全国高校信息设计竞赛" })).toBeVisible();
    fireEvent.click(within(region).getByRole("button", { name: "全部记录" }));
    // 清单跟随当前筛选：国家级只剩 1 条，切回全部才是完整的 4 条
    expect(region.querySelectorAll(".pixel-award-list > li")).toHaveLength(1);
    fireEvent.change(levels, { target: { value: "全部" } });
    expect(region.querySelectorAll(".pixel-award-list > li")).toHaveLength(4);
  });

  // 同一份荣誉在另外两个模板上完整列出：样例换了模板也不丢记录
  it("lists every sample award on the cyber and macaron templates", () => {
    const titles = createDemoShowcaseConfig("pixel-world-v1").content.resume.sections
      .find(section => section.kind === "awards")?.items.map(item => item.title) ?? [];
    expect(titles).toHaveLength(4);
    renderStyleStep({ phase: "mock" });
    const templates = within(screen.getByRole("group", { name: "样例模板" }));
    for (const [name, testId] of [["暖调马卡龙", "warm-macaron-page"], ["赛博科技", "cyber-creator-page"]] as const) {
      fireEvent.click(templates.getByRole("button", { name }));
      expect(screen.getByTestId(testId)).toBeInTheDocument();
      for (const title of titles) expect(screen.getByRole("heading", { name: title })).toBeVisible();
    }
  });

  // 从样例幕点进来，返回时落回样例幕，而不是长卷顶部
  it("returns to the homepage sample scene", async () => {
    const { props } = renderStyleStep({ phase: "mock" });
    try {
      fireEvent.click(screen.getByRole("button", { name: /返回生成器/ }));
      expect(props.onPhaseChange).toHaveBeenCalledWith("landing");
      expect(window.location.hash).toBe("#design");
      // 落点滚动推迟到下一帧：等它执行完再恢复桩
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  // 旧样例的皮肤切换面板随旧样例一起下线
  it("drops the legacy skin switch panel", () => {
    renderStyleStep({ phase: "mock" });
    expect(screen.queryByText(/LIVE PREVIEW|Config-driven showcase demo/)).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Preview skin selector" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /Alex Morgan/i })).toBeNull();
  });
});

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

describe("BuilderExperience preset handover", () => {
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

describe("BuilderExperience result actions", () => {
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
    expect(props.onRestartQuiz).toHaveBeenCalledTimes(2);
  });
});

describe("BuilderExperience result layout", () => {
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
