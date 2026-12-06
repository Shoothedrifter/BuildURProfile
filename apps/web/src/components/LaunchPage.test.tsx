import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LaunchPage } from "./LaunchPage";

vi.mock("./HomeEngagement", () => ({ HomeEngagement: () => <span aria-label="首页统计" /> }));

function renderLaunchPage() {
  const actions = { onProjects: vi.fn(), onSample: vi.fn(), onLegacyParse: vi.fn() };
  return { ...render(<LaunchPage projectCount={2} {...actions} />), actions };
}

describe("LaunchPage", () => {
  it("links each homepage control to its section and routes uploads to the standalone page", () => {
    const { container, actions } = renderLaunchPage();
    expect(screen.getByRole("heading", { name: /你的经历.*值得被看见/ })).toBeInTheDocument();
    expect(container.querySelector(".journey-header [aria-label='首页统计']")).toBeNull();
    expect(container.querySelector("#tips [aria-label='首页统计']")).not.toBeNull();

    const destinations = [
      ["了解功能", "features"],
      ["作品集样例", "design"],
      ["制作流程", "check"],
      ["温馨提示", "tips"],
      ["返回 BuildURProfile 首页顶部", "intro"]
    ];
    for (const [label, anchor] of destinations) {
      expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", '#' + anchor);
      expect(container.querySelector('#' + anchor)).toBeInTheDocument();
    }
    expect(Array.from(container.querySelectorAll("[data-journey-next]")).map(link => link.getAttribute("href")))
      .toEqual(["#features", "#design", "#check", "#tips", "#intro"]);
    // 写作演示区已被功能区取代
    expect(screen.queryByRole("region", { name: /把经历.*讲清楚/ })).not.toBeInTheDocument();
    // 样例工作台已下线
    expect(screen.queryByRole("heading", { name: "作品集预览与编辑" })).not.toBeInTheDocument();
    // 上传不再是首页内嵌锚点，而是跳转独立步骤页
    expect(screen.getByRole("link", { name: "开始制作 →" })).toHaveAttribute("href", "/upload");
    // Hero 主按钮与顶部按钮同去向，忽略设计稿 demo 的展开流程
    expect(screen.getByRole("link", { name: "开始制作作品集 →" })).toHaveAttribute("href", "/upload");
    expect(screen.getByText("上传个人简历，自由补充板块细节，生成专属于你的动态网站，快来开启创作之旅吧~")).toBeInTheDocument();
    expect(screen.queryByText("让一份静态简历，成为可交互的能力证明。")).not.toBeInTheDocument();
    expect(screen.queryByText(/将 PDF 拖到这里/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "上传并解析简历" })).not.toBeInTheDocument();

    // 完整样例按对比场景当前选中的模板打开：默认暖调马卡龙，切换后随之变化
    fireEvent.click(screen.getByRole("button", { name: "查看完整作品集样例" }));
    expect(actions.onSample).toHaveBeenCalledWith("warm-macaron-v1");
    fireEvent.click(screen.getByRole("button", { name: "像素世界风" }));
    fireEvent.click(screen.getByRole("button", { name: "查看完整作品集样例" }));
    expect(actions.onSample).toHaveBeenLastCalledWith("pixel-world-v1");
    fireEvent.click(screen.getByRole("button", { name: "我的项目，共 2 个" }));
    expect(actions.onProjects).toHaveBeenCalledOnce();
    // 兼容入口保留在页脚
    fireEvent.click(screen.getByRole("button", { name: "使用浏览器解析（兼容）" }));
    expect(actions.onLegacyParse).toHaveBeenCalledOnce();
  });

  it("presents the four product features in order", () => {
    renderLaunchPage();
    const region = within(screen.getByRole("region", { name: "不是套模板，而是重新组织你的故事。" }));
    const items = region.getAllByRole("listitem");
    expect(items.map(item => within(item).getByRole("heading", { level: 3 }).textContent))
      .toEqual(["AI智能解析", "模块化补充", "挑选网站风格", "一键发布"]);
    expect(items.map(item => within(item).getByText(/^\d{2}$/).textContent)).toEqual(["01", "02", "03", "04"]);
    expect(region.getByText("智能识别基本信息、教育背景、实习经历、项目经历、校园经历等模块。")).toBeInTheDocument();
  });

  it("animates the feature cards once they scroll into view and disconnects on unmount", () => {
    let intersect!: IntersectionObserverCallback;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: IntersectionObserverCallback) { intersect = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query.includes("no-preference"), addEventListener: vi.fn() })));
    const animate = vi.fn();
    const originalAnimate = Element.prototype.animate;
    Element.prototype.animate = animate;
    try {
      const { unmount } = renderLaunchPage();
      expect(observe).toHaveBeenCalledTimes(1);
      act(() => intersect([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
      expect(animate).toHaveBeenCalledTimes(4);
      expect(animate.mock.calls[3]![1]).toMatchObject({ duration: 280, delay: 195, fill: "backwards" });
      // 入场回调自己会断开一次；卸载清理必须再断开一次，否则下面的计数分不清是谁断的
      expect(disconnect).toHaveBeenCalledTimes(1);
      unmount();
      expect(disconnect).toHaveBeenCalledTimes(2);
    } finally {
      Element.prototype.animate = originalAnimate;
      vi.unstubAllGlobals();
    }
  });

  it("renders the feature cards without IntersectionObserver", () => {
    // jsdom 没有 IntersectionObserver；动效偏好置为「允许」，确保走到 IO 守卫而不是在 matchMedia 处短路
    expect("IntersectionObserver" in window).toBe(false);
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query.includes("no-preference"), addEventListener: vi.fn() })));
    const animate = vi.fn();
    const originalAnimate = Element.prototype.animate;
    Element.prototype.animate = animate;
    try {
      renderLaunchPage();
      const region = screen.getByRole("region", { name: "不是套模板，而是重新组织你的故事。" });
      expect(within(region).getAllByRole("heading", { level: 3 })).toHaveLength(4);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      Element.prototype.animate = originalAnimate;
      vi.unstubAllGlobals();
    }
  });

  it("drops the hero entry from the tab order once the intro title has faded", () => {
    // 同步版 rAF，让滚动回调在 act 内立即执行
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    try {
      const { container } = renderLaunchPage();
      const intro = container.querySelector<HTMLElement>("#intro")!;
      // 视口高 768、场景高 1550：top = -600 → 进度 ≈ .77（标题已完全淡出）；top = -200 → 进度 ≈ .26
      const rect = (top: number) => ({ top, height: 1550, width: 1600, left: 0, right: 1600, bottom: top + 1550, x: 0, y: top }) as DOMRect;
      const bounds = vi.spyOn(intro, "getBoundingClientRect");
      expect(intro).not.toHaveAttribute("data-journey-done");

      bounds.mockReturnValue(rect(-600));
      act(() => fireEvent.scroll(window));
      expect(intro).toHaveAttribute("data-journey-done");
      expect(Number(intro.style.getPropertyValue("--journey-progress"))).toBeCloseTo(600 / 782);

      bounds.mockReturnValue(rect(-200));
      act(() => fireEvent.scroll(window));
      expect(intro).not.toHaveAttribute("data-journey-done");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("skips the feature card animation when motion is reduced", () => {
    const Observer = vi.fn();
    vi.stubGlobal("IntersectionObserver", Observer);
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query.includes(": reduce"), addEventListener: vi.fn() })));
    try {
      renderLaunchPage();
      expect(Observer).not.toHaveBeenCalled();
      expect(within(screen.getByRole("region", { name: "不是套模板，而是重新组织你的故事。" })).getAllByRole("heading", { level: 3 })).toHaveLength(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("changes the comparison reveal and selects one of the three templates", () => {
    const { container } = renderLaunchPage();
    const scene = within(screen.getByRole("region", { name: /同一份经历.*你的表达/ }));
    expect(scene.getAllByRole("button", { pressed: false })).toHaveLength(2);
    const pixel = scene.getByRole("button", { name: "像素世界风" });
    fireEvent.click(pixel);
    expect(pixel).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelector('.journey-comparison-overlay .journey-sheet')).toHaveAttribute("data-template", "pixel-world-v1");

    fireEvent.change(scene.getByRole("slider", { name: "样式对比滑杆" }), { target: { value: "30" } });
    expect(container.querySelector(".journey-divider")).toHaveStyle("left:30%");
  });

  it("defaults the comparison scene to warm macaron", () => {
    const { container } = renderLaunchPage();
    const scene = within(screen.getByRole("region", { name: /同一份经历.*你的表达/ }));
    expect(scene.getByRole("button", { name: "暖调马卡龙" })).toHaveAttribute("aria-pressed", "true");
    expect(scene.queryByRole("button", { name: "温暖创意" })).not.toBeInTheDocument();
    expect(container.querySelector(".journey-comparison-overlay .journey-sheet"))
      .toHaveAttribute("data-template", "warm-macaron-v1");
  });

  it("explains the comparison with the design caption and keeps the full-sample entry", () => {
    renderLaunchPage();
    const scene = within(screen.getByRole("region", { name: /同一份经历.*你的表达/ }));
    expect(scene.getByText("切换风格，内容保留。拖动滑杆，比较前后效果。")).toBeInTheDocument();
    expect(scene.getByText("作品集样例 · 网站风格")).toBeInTheDocument();
    expect(scene.queryByText("拖动滑杆对比排版，切换模板时保留同一份示例内容。")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "试着编辑样例 ↓" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看完整作品集样例" })).toBeInTheDocument();
  });

  it("toggles the evidence magnifier's pinned state", () => {
    renderLaunchPage();
    const control = screen.getByRole("button", { name: "固定放大镜" });
    expect(control).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(control);
    expect(control).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(control);
    expect(control).toHaveAttribute("aria-pressed", "false");
  });

  it("lists the four creation steps beside the evidence magnifier", () => {
    renderLaunchPage();
    const region = within(screen.getByRole("region", { name: /四步开启.*创作之旅/ }));
    expect(region.getAllByRole("listitem").map(item => item.textContent)).toEqual(["上传 PDF", "确认内容", "选择风格", "预览发布"]);
    expect(region.queryByText("作品详情 · 过程与成果")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "上传简历，免费开始" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "从简历到作品集" })).not.toBeInTheDocument();
  });

  it("explains project pricing and the actual private retention policy", () => {
    renderLaunchPage();
    const region = within(screen.getByRole("region", { name: "温馨提示" }));
    expect(region.getAllByRole("heading", { level: 3 }).map(node => node.textContent)).toEqual(["按次购买", "信息安全"]);
    expect(region.getByText("了解网站收费与简历保存方式。")).toBeInTheDocument();
    expect(region.getByText(/30 天/)).toBeInTheDocument();
    expect(region.queryByText(/服务器不进行保存/)).toBeNull();
    expect(region.getByText(/以发布页面为准/)).toBeInTheDocument();
  });
});

it("reveals a next-screen link only after the scrollable screen content reaches its end", () => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 0; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  try {
    const { container } = renderLaunchPage();
    const scroller = container.querySelector<HTMLElement>("#features [data-journey-scroll]")!;
    const link = container.querySelector<HTMLElement>("#features [data-journey-next]")!;
    expect(scroller).not.toBeNull();
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 900 }
    });
    fireEvent.scroll(scroller);
    expect(link).toHaveAttribute("aria-hidden", "true");
    expect(link).toHaveAttribute("tabindex", "-1");
    scroller.scrollTop = 400;
    fireEvent.scroll(scroller);
    expect(link).not.toHaveAttribute("aria-hidden", "true");
    expect(link).toHaveAttribute("tabindex", "0");
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(link).toHaveAttribute("aria-hidden", "true");
  } finally { vi.unstubAllGlobals(); }
});

it("uses the confirmed production offer and avoids displaying a sandbox price as the public price", () => {
  const actions = { onProjects: vi.fn(), onSample: vi.fn(), onLegacyParse: vi.fn() };
  const offer = { configured: true, mode: "production" as const, priceFen: 299, priceYuan: "2.99", service: "", shareDays: 7 };
  const { rerender } = render(<LaunchPage projectCount={0} {...actions} offer={offer} />);
  expect(screen.getByText(/每个项目 ¥2.99/)).toBeInTheDocument();
  rerender(<LaunchPage projectCount={0} {...actions} offer={{ ...offer, mode: "sandbox", priceFen: 199, priceYuan: "1.99" }} />);
  expect(screen.queryByText(/¥1.99/)).toBeNull();
  expect(screen.getByText(/以发布页面为准/)).toBeInTheDocument();
});

it("navigates to a screen with reduced motion, resets its reader and focuses its heading", () => {
  const previousUrl = window.location.href;
  const scrollTo = vi.fn();
  vi.stubGlobal("scrollTo", scrollTo);
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({ matches: query.includes(": reduce"), addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  try {
    const { container } = renderLaunchPage();
    const scroller = container.querySelector<HTMLElement>("#check [data-journey-scroll]")!;
    const reset = vi.fn();
    Object.defineProperty(scroller, "scrollTo", { configurable: true, value: reset });
    fireEvent.click(within(screen.getByRole("navigation", { name: "首页导航" })).getByRole("link", { name: "制作流程" }));
    expect(window.location.hash).toBe("#check");
    expect(scrollTo).toHaveBeenLastCalledWith({ top: expect.any(Number), behavior: "instant" });
    expect(reset).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    expect(screen.getByRole("heading", { name: /四步开启.*创作之旅/ })).toHaveFocus();
  } finally {
    window.history.replaceState(null, "", previousUrl);
    vi.unstubAllGlobals();
  }
});

it("returns keyboard focus to the intro even while its animated title is hidden", () => {
  const previousUrl = window.location.href;
  vi.stubGlobal("scrollTo", vi.fn());
  try {
    const { container } = renderLaunchPage();
    const intro = container.querySelector<HTMLElement>("#intro")!;
    intro.setAttribute("data-journey-done", "");
    const back = container.querySelector<HTMLAnchorElement>("#tips [data-journey-next]")!;
    back.focus();
    fireEvent.click(back);
    expect(intro).toHaveFocus();
    expect(window.location.hash).toBe("#intro");
  } finally {
    window.history.replaceState(null, "", previousUrl);
    vi.unstubAllGlobals();
  }
});
