import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { DesignConfigV4, PresentationHighlight, ResumeDisplayItem, StructuredResumeV3 } from "../../../../packages/contracts/src/config";
import { templateToConfig } from "../../../../packages/skills/src/mapping";
import { ShowcasePage } from "../ShowcasePage";

const noSupplement = { text: "", links: [], images: [] };
const item = (itemId: string, title: string, order = 0): ResumeDisplayItem & { order: number } => ({
  itemId, title, order, details: "", facts: [], supplement: noSupplement
});
const basic = {
  kind: "basicInfo", order: 0, items: [{ ...item("name", ""), facts: [
    { key: "name", label: "姓名", value: "合成设计师" }, { key: "age", label: "年龄", value: "不公开年龄" }
  ] }]
} as const;

// 身份事实：默认 name+age；withEmail 用于渲染联系章节与「联系我」
const withEmail: ResumeDisplayItem["facts"] = [
  { key: "name", label: "姓名", value: "合成设计师" }, { key: "email", label: "邮箱", value: "hi@example.test" }
];

function config(sections: StructuredResumeV3["sections"], facts?: ResumeDisplayItem["facts"]): DesignConfigV4 {
  const mapped = templateToConfig("pixel-world-v1", "ui-ux-designer");
  const basicInfo = facts ? { ...basic, items: [{ ...basic.items[0], facts }] } : basic;
  return { ...mapped, content: { ...mapped.content, resume: { version: "resume-v3", sections: [basicInfo, ...sections] } } };
}

it("uses the supplied base SVG when no private pixel avatar is applied", () => {
  render(<ShowcasePage config={config([])} />);
  expect(screen.getByRole("img", { name: "像素世界风默认角色" })).toHaveAttribute("src", "/pixel-world-base.svg");
});

it('offers every project link directly in its archive row before opening details', () => {
  render(<ShowcasePage config={config([{kind:'projects',order:1,items:[{
    ...item('linked-project','有链接的项目'), supplement:{text:'',images:[],links:[
      {label:'在线体验',url:'https://example.test/demo'},
      {label:'源代码',url:'https://github.com/synthetic/project'}
    ]}
  }]}])} />);
  const archive = within(screen.getByRole('region',{name:'作品档案'}));
  expect(archive.getByRole('link',{name:'在线体验'})).toBeVisible();
  expect(archive.getByRole('link',{name:'源代码'})).toHaveAttribute('href','https://github.com/synthetic/project');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it("shows one continuous story with ordered project rows, skill and experience chapters", () => {
  render(<ShowcasePage config={config([
    { kind: "projects", order: 5, items: [item("second", "第二个项目", 1), item("first", "无图项目", 0), item("empty", "", 2)] },
    { kind: "skills", order: 2, items: [item("skills", "数据处理")] },
    { kind: "workExperience", order: 1, items: [{ ...item("work", "合成实习"), details: "负责交互原型",
      facts: [{ key: "date", label: "任职时间", value: "2025.06—2025.12" }] }] },
    { kind: "selfEvaluation", order: 6, items: [{ ...item("intro", ""), details: "关注产品与交互。" }] }
  ])} />);
  const main = screen.getByRole("main");
  expect(within(main).getAllByRole("heading", { level: 1 }).map(node => node.textContent)).toEqual(["合成设计师"]);
  expect(main.querySelector("#top")).toHaveTextContent("关注产品与交互。");
  expect(within(main).getAllByRole("heading", { level: 2 }).map(node => node.textContent)).toEqual(["关于我", "作品档案", "经历与能力"]);
  const archive = screen.getByRole("region", { name: "作品档案" });
  const rows = within(archive).getAllByRole("article");
  expect(rows.map(row => within(row).getByRole("heading").textContent)).toEqual(["无图项目", "第二个项目"]);
  expect(within(rows[0]).queryByRole("img")).toBeNull();
  expect(screen.getByRole("heading", { name: "数据处理" })).toBeVisible();
  for (const date of screen.getAllByText("2025.06—2025.12")) expect(date).toBeVisible();
  expect(screen.queryByText("不公开年龄")).toBeNull();
  expect(screen.queryByRole("link", { name: "联系" })).toBeNull();

  fireEvent.click(screen.getByRole("link", { name: "查看作品" }));
  expect(screen.getByRole("heading", { name: "作品档案" })).toHaveFocus();
  expect(screen.getByRole("link", { name: "作品" })).toHaveAttribute("aria-current", "location");
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("合成设计师");
});

it("opens the right project by item ID, preserves evidence and restores focus on Escape", () => {
  const selected = { ...item("second", "同名作品", 1),
    details: "背景：访客难以找到展览。\n我的职责：负责调研与原型。\n设计选择：先验证地图阅读路径。\n交付：完成可用原型。",
    sourceText: "核对通过的原始摘录",
    supplement: { text: "现场验证环节", links: [
      { label: "演示原型", url: "https://example.test/" }, { label: "危险入口", url: "javascript:alert(1)" }
    ], images: [{ imageId: "cover", caption: "完整展板" }, { imageId: "process", caption: "过程图" }] } };
  render(<ShowcasePage config={config([
    { kind: "projects", order: 1, items: [{ ...item("first", "同名作品"), details: "第一个项目摘要" }, selected] }
  ])} resolveResumeImage={id => `/media/${id}`} />);
  const rows = within(screen.getByRole("region", { name: "作品档案" })).getAllByRole("article");
  const open = within(rows[1]).getByRole("link", { name: /进入项目/ });
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog", { name: "同名作品" });
  expect(within(dialog).getByRole("button", { name: "关闭项目详情" })).toHaveFocus();
  expect(within(dialog).getByRole("heading", { name: "设计选择" })).toBeVisible();
  expect(within(dialog).getByText("完成可用原型。")).toBeVisible();
  expect(within(dialog).getByText("核对通过的原始摘录")).toBeInTheDocument();
  expect(within(dialog).getByRole("link", { name: "演示原型" })).toHaveAttribute("href", "https://example.test/");
  expect(within(dialog).queryByText("危险入口")).toBeNull();
  expect(within(dialog).queryByText("第一个项目摘要")).toBeNull();
  expect(within(dialog).getByAltText("过程图")).toHaveAttribute("src", "/media/process");
  const zoom = within(dialog).getByRole("button", { name: "放大完整展板" });
  fireEvent.click(zoom);
  expect(zoom).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(zoom, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(open).toHaveFocus();
});

it("preserves share tokens, loads deep links, and handles back and unknown project IDs", () => {
  const history = window.location.href;
  const token = "x".repeat(43);
  window.history.replaceState(null, "", `/?section=works&case=second#share=${token}`);
  try {
    const projects = { kind: "projects", order: 4, items: [item("first", "第一个项目"), item("second", "无图项目", 1)] } as const;
    const page = <ShowcasePage config={config([projects])} preserveShareHash />;
    const { unmount } = render(page);
    const dialog = screen.getByRole("dialog", { name: "无图项目" });
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭项目详情" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const open = screen.getByRole("link", { name: "进入项目 无图项目" });
    expect(open).toHaveFocus();
    expect(location.search).toBe("?section=works");
    expect(location.hash).toBe(`#share=${token}`);
    expect(open).toHaveAttribute("href", `/?section=works&case=second#share=${token}`);
    fireEvent.click(open);
    expect(location.search).toBe("?section=works&case=second");
    expect(location.hash).toBe(`#share=${token}`);
    const caseHistory = window.history.state;

    window.history.replaceState(null, "", `/?section=works#share=${token}`);
    fireEvent(window, new PopStateEvent("popstate"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).toHaveFocus();
    window.history.replaceState(caseHistory, "", `/?section=works&case=second#share=${token}`);
    fireEvent(window, new PopStateEvent("popstate"));
    const goBack = vi.spyOn(window.history, "back").mockImplementation(() => {});
    try {
      fireEvent.click(within(screen.getByRole("dialog", { name: "无图项目" })).getByRole("button", { name: "关闭项目详情" }));
      expect(goBack).toHaveBeenCalledOnce();
      expect(location.search).toBe("?section=works&case=second");
    } finally { goBack.mockRestore(); }
    unmount();
    window.history.replaceState(null, "", `/?section=works&case=deleted#share=${token}`);
    render(page);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: "作品" })).toHaveAttribute("aria-current", "location");
  } finally {
    window.history.replaceState(null, "", history);
  }
});

it("uses the next available chapter and keeps the preview URL isolated", () => {
  const before = location.href;
  const { rerender } = render(<ShowcasePage config={config([
    { kind: "skills", order: 2, items: [{ ...item("skill", "专业技能"), details: "设计研究与原型验证" }] }
  ])} />);
  expect(screen.queryByRole("link", { name: "作品" })).toBeNull();
  expect(screen.queryByRole("link", { name: "关于" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "查看经历" }));
  expect(screen.getByRole("heading", { name: "经历与能力" })).toHaveFocus();
  expect(location.href).toBe(before);
  expect(screen.getByText("设计研究与原型验证")).toBeVisible();
  rerender(<ShowcasePage config={config([])} />);
  expect(screen.queryByRole("navigation", { name: "作品集导航" })).toBeNull();
  expect(screen.queryByRole("link", { name: "查看经历" })).toBeNull();
});

it("handles a repeated close while the browser is still navigating back", () => {
  const history = window.location.href;
  const token = "y".repeat(43);
  window.history.replaceState(null, "", `/?section=works#share=${token}`);
  const goBack = vi.spyOn(window.history, "back").mockImplementation(() => {});
  try {
    render(<ShowcasePage config={config([{ kind: "projects", order: 1, items: [item("project", "合成项目")] }])} preserveShareHash />);
    fireEvent.click(screen.getByRole("link", { name: "进入项目 合成项目" }));
    const close = screen.getByRole("button", { name: "关闭项目详情" });
    fireEvent.keyDown(close, { key: "Escape" });
    fireEvent.click(close);
    expect(goBack).toHaveBeenCalledTimes(1);
  } finally {
    goBack.mockRestore();
    window.history.replaceState(null, "", history);
  }
});

it("restores focus when dismissing the chapter menu", () => {
  render(<ShowcasePage config={config([{ kind: "projects", order: 1, items: [item("project", "合成项目")] }])} />);
  const menu = screen.getByRole("button", { name: "章节" });
  fireEvent.click(menu);
  const current = screen.getByRole("link", { name: "作品" });
  current.focus();
  fireEvent.keyDown(current, { key: "Escape" });
  expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(menu).toHaveFocus();
});

it("limits the project excerpt while keeping unstructured prose in the dialog", () => {
  const details = "负责原型验证与关键流程设计。".repeat(12);
  render(<ShowcasePage config={config([
    { kind: "projects", order: 1, items: [{ ...item("project", "设计项目"), details }] }
  ])} />);
  const row = within(screen.getByRole("region", { name: "作品档案" })).getByRole("article");
  const summary = row.querySelector(".pixel-project-excerpt");
  expect(summary?.textContent).toMatch(/…$/);
  expect(Array.from(summary?.textContent ?? "").length).toBeLessThanOrEqual(111);
  fireEvent.click(within(row).getByRole("link", { name: /进入项目/ }));
  expect(within(screen.getByRole("dialog")).getByText(details)).toBeVisible();
});

it("keeps line breaks in confirmed experience text without a title", () => {
  const duties = "独立完成需求文档\n参与上线评审";
  render(<ShowcasePage config={config([{ kind: "workExperience", order: 1, items: [
    { ...item("work", ""), details: `合成单位\n设计岗\n${duties}` }
  ] }])} />);
  expect(screen.getByText(/参与上线评审/).textContent).toContain(duties);
});

it("adds pixel-world decorations: speech bubble, scroll hint, chapter numbers, save slots and window lights", () => {
  render(<ShowcasePage config={config([
    { kind: "projects", order: 1, items: [item("project", "合成项目"), item("another", "第二个项目", 1)] }
  ])} />);
  // 头像对话气泡与向下滚动提示：纯装饰，对辅助技术隐藏
  const speech = document.querySelector(".pixel-speech");
  expect(speech?.getAttribute("aria-hidden")).toBe("true");
  expect(speech?.textContent).toContain("你好");
  const press = document.querySelector(".pixel-press");
  expect(press?.getAttribute("aria-hidden")).toBe("true");
  expect(press?.textContent).toContain("向下滚动");
  // 章节导航带关卡编号（起点 01，作品 02……编号对辅助技术隐藏）
  const worksLink = screen.getByRole("link", { name: "作品" });
  expect(worksLink.querySelector(".pixel-chapter-no")?.textContent).toBe("02");
  expect(worksLink.querySelector(".pixel-chapter-no")?.getAttribute("aria-hidden")).toBe("true");
  // 项目行带存档槽编号，打开链接文案进入像素语汇
  const rows = within(screen.getByRole("region", { name: "作品档案" })).getAllByRole("article");
  expect(rows[0].querySelector(".pixel-slot")?.textContent).toContain("存档 01");
  expect(rows[1].querySelector(".pixel-slot")?.textContent).toContain("存档 02");
  expect(within(rows[0]).getByRole("link", { name: /进入项目/ })).toBeVisible();
  // 项目弹窗顶栏带复古窗口灯装饰
  fireEvent.click(within(rows[0]).getByRole("link", { name: /进入项目/ }));
  const dialog = screen.getByRole("dialog", { name: "合成项目" });
  expect(dialog.querySelector(".pixel-case-lights")?.getAttribute("aria-hidden")).toBe("true");
  expect(dialog.querySelectorAll(".pixel-case-lights i")).toHaveLength(3);
});

it("reveals chapters with IntersectionObserver once they scroll into view", () => {
  const instances: { callback: IntersectionObserverCallback; targets: Element[] }[] = [];
  class FakeIntersectionObserver {
    constructor(callback: IntersectionObserverCallback) { instances.push({ callback, targets: [] }); }
    observe(target: Element) { instances.at(-1)?.targets.push(target); }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  }
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  try {
    render(<ShowcasePage config={config([
      { kind: "projects", order: 1, items: [item("project", "合成项目")] }
    ])} />);
    const observer = instances[0];
    expect(observer.targets.length).toBeGreaterThan(1);
    const works = observer.targets.find(node => (node as HTMLElement).dataset.pixelChapter === "works")!;
    observer.callback([{ isIntersecting: true, target: works } as IntersectionObserverEntry],
      observer as unknown as IntersectionObserver);
    expect((works as HTMLElement).dataset.revealed).toBe("");
    // 同一区块只 reveal 一次：再次触发不重复（unobserve 已被调用则无副作用，这里验证属性稳定）
    observer.callback([{ isIntersecting: true, target: works } as IntersectionObserverEntry],
      observer as unknown as IntersectionObserver);
    expect((works as HTMLElement).dataset.revealed).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps the reveal helper inert when IntersectionObserver is unavailable", () => {
  // jsdom 默认无 IntersectionObserver：导出态等无 JS 环境不得因缺 API 报错
  expect(() => render(<ShowcasePage config={config([
    { kind: "projects", order: 1, items: [item("project", "合成项目")] }
  ])} staticDecorations />)).not.toThrow();
});

it("applies the pixel label font to UI labels and injects the subset font once in preview", () => {
  render(<ShowcasePage config={config([
    { kind: "projects", order: 1, items: [item("project", "合成项目")] }
  ])} />);
  // 标签层使用像素字体 class：章节导航、主按钮、档案计数
  expect(screen.getByRole("link", { name: "作品" }).className).toContain("pixel-label");
  expect(screen.getByRole("link", { name: /查看作品/ }).className).toContain("pixel-label");
  expect(screen.getByText("1 个项目").className).toContain("pixel-label");
  // 预览模式注入一次子集字体样式，字符集包含姓名与标签字形
  const styleTags = Array.from(document.head.querySelectorAll("style")).filter(node => node.textContent?.includes("/api/pixel-font?text="));
  expect(styleTags).toHaveLength(1);
  expect(decodeURIComponent(styleTags[0].textContent ?? "")).toContain("合");
  expect(decodeURIComponent(styleTags[0].textContent ?? "")).toContain("起点");
  // 像素跑马灯装饰存在且对辅助技术隐藏
  const ticker = document.querySelector(".pixel-ticker");
  expect(ticker?.getAttribute("aria-hidden")).toBe("true");
});

it("skips the runtime font request for offline exports", () => {
  render(<ShowcasePage config={config([
    { kind: "projects", order: 1, items: [item("project", "合成项目")] }
  ])} staticDecorations />);
  const styleTags = Array.from(document.head.querySelectorAll("style"))
    .filter(node => node.textContent?.includes("/api/pixel-font"));
  expect(styleTags).toHaveLength(0);
});

it("跑马灯改为欢迎语并沿用像素字体，对辅助技术隐藏", () => {
  render(<ShowcasePage config={config([])} />);
  const ticker = document.querySelector(".pixel-ticker")!;
  expect(ticker.getAttribute("aria-hidden")).toBe("true");
  expect(ticker.querySelectorAll("span")).toHaveLength(2);
  expect(ticker.textContent).toContain("Welcome to my portfolio website!");
  expect(ticker.textContent).toContain("★");
  expect(ticker.textContent).not.toContain("像素世界");
  expect(ticker.textContent).not.toContain("✦");
});

it("标题后带英文像素副标题，仅经历章节带横线", () => {
  render(<ShowcasePage config={config([
    { kind: "selfEvaluation", order: 1, items: [{ ...item("intro", ""), details: "关注交互。" }] },
    { kind: "projects", order: 2, items: [item("project", "合成项目")] },
    { kind: "skills", order: 3, items: [{ ...item("skill", "专业技能"), details: "调研" }] }
  ], withEmail)} />);
  const en = screen.getByRole("heading", { level: 1 }).nextElementSibling!;
  expect(en.tagName).toBe("P");
  expect(en.className).toContain("pixel-en");
  expect(en.className).toContain("pixel-label");
  expect(en).toHaveAttribute("lang", "en");
  expect(en).toHaveAttribute("aria-hidden", "true");
  expect(en.textContent).toBe("Personal Portfolio");
  const english = (id: string) => document.querySelector(`#${id} h2`)!.nextElementSibling!.textContent;
  expect(english("about")).toBe("About me");
  expect(english("works")).toBe("Project archive");
  expect(english("experience")).toBe("Experience & skills");
  expect(english("contact")).toBe("Get in touch");
  expect(document.querySelectorAll(".pixel-rule")).toHaveLength(1);
  expect(document.querySelector("#experience .pixel-rule")).toHaveAttribute("aria-hidden", "true");
});

// 动效偏好桩：fine 为真、减弱动态按参数
function stubMotion(reduced = false) {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("pointer: fine") || (reduced && query.includes("prefers-reduced-motion")),
    media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn()
  })));
}

it("主按钮在鼠标环境下按 2px 网格磁吸，离开或触控时不吸附", () => {
  stubMotion();
  try {
    render(<ShowcasePage config={config([{ kind: "projects", order: 1, items: [item("project", "合成项目")] }])} />);
    const button = screen.getByRole("link", { name: /查看作品/ });
    fireEvent.pointerMove(button, { clientX: 90, clientY: 30, pointerType: "mouse" });
    const x = Number.parseInt(button.style.getPropertyValue("--pixel-x"));
    expect(Number.isInteger(x / 2)).toBe(true);
    expect(Math.abs(x)).toBeLessThanOrEqual(4);
    expect(button.style.getPropertyValue("--pixel-y")).toMatch(/^-?\d+px$/);
    fireEvent.pointerLeave(button);
    expect(button.style.getPropertyValue("--pixel-x")).toBe("");
    fireEvent.pointerMove(button, { clientX: 90, clientY: 30, pointerType: "touch" });
    expect(button.style.getPropertyValue("--pixel-x")).toBe("");
  } finally { vi.unstubAllGlobals(); }
});

it("默认环境（jsdom 的 matchMedia 对所有查询均为 false）不启用磁吸", () => {
  render(<ShowcasePage config={config([{ kind: "projects", order: 1, items: [item("project", "合成项目")] }])} />);
  const button = screen.getByRole("link", { name: /查看作品/ });
  fireEvent.pointerMove(button, { clientX: 90, clientY: 30, pointerType: "mouse" });
  expect(button.style.getPropertyValue("--pixel-x")).toBe("");
});

it("config 变化让主按钮重新挂载后磁吸仍然生效", () => {
  stubMotion();
  try {
    const { rerender } = render(<ShowcasePage config={config([])} />);
    expect(screen.queryByRole("link", { name: /查看/ })).toBeNull();
    rerender(<ShowcasePage config={config([{ kind: "projects", order: 1, items: [item("project", "合成项目")] }])} />);
    const button = screen.getByRole("link", { name: /查看作品/ });
    fireEvent.pointerMove(button, { clientX: 90, clientY: 30, pointerType: "mouse" });
    expect(Number.isInteger(Number.parseInt(button.style.getPropertyValue("--pixel-x")) / 2)).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});

it("首屏地台随滚动按 4px 步进下沉，滚出视口后复位", () => {
  stubMotion();
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    render(<ShowcasePage config={config([{ kind: "projects", order: 1, items: [item("project", "合成项目")] }])} />);
    const hero = document.querySelector<HTMLElement>("#top")!;
    const rect = vi.spyOn(hero, "getBoundingClientRect");
    rect.mockReturnValue(new DOMRect(0, -10, 1000, 510));
    fireEvent.scroll(window);
    vi.advanceTimersToNextFrame();
    expect(hero.style.getPropertyValue("--pixel-depth")).toBe("4px");
    rect.mockReturnValue(new DOMRect(0, 10, 1000, 510));
    fireEvent.scroll(window);
    vi.advanceTimersToNextFrame();
    expect(hero.style.getPropertyValue("--pixel-depth")).toBe("0px");
    rect.mockReturnValue(new DOMRect(0, -2000, 1000, 510));
    fireEvent.scroll(window);
    vi.advanceTimersToNextFrame();
    expect(hero.style.getPropertyValue("--pixel-depth")).toBe("");
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("按下带标记的控件时在按下位置生成像素涟漪，480ms 后移除，卸载时清理", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { unmount } = render(<ShowcasePage config={config([
      { kind: "projects", order: 1, items: [item("project", "合成项目")] }
    ], withEmail)} />);
    const button = screen.getByRole("link", { name: /查看作品/ });
    for (const node of [button, screen.getByRole("link", { name: "联系我" }), screen.getByRole("button", { name: "章节" }),
      screen.getByRole("link", { name: "作品" }), screen.getByRole("link", { name: "进入项目 合成项目" })]) {
      expect(node).toHaveAttribute("data-pixel-ripple");
    }
    // 按在内层 span 上也命中（closest 向上查找），触屏同样播放
    fireEvent.pointerDown(button.querySelector("span")!, { button: 0, clientX: 50, clientY: 20, pointerType: "touch" });
    const ripple = button.querySelector<HTMLElement>(".pixel-ripple")!;
    expect(ripple).toHaveAttribute("aria-hidden", "true");
    expect(ripple.style.left).toBe("44px");
    expect(ripple.style.top).toBe("14px");
    vi.advanceTimersByTime(480);
    expect(button.querySelector(".pixel-ripple")).toBeNull();
    // 右键与非标记区域不触发
    fireEvent.pointerDown(button, { button: 2, clientX: 50, clientY: 20 });
    expect(button.querySelector(".pixel-ripple")).toBeNull();
    fireEvent.pointerDown(screen.getByRole("heading", { level: 1 }), { button: 0, clientX: 50, clientY: 20 });
    expect(document.querySelector(".pixel-ripple")).toBeNull();
    // 卸载清理 pending：cleanup 必须自己 remove 涟漪并清掉定时器（父节点整体游离不算）
    fireEvent.pointerDown(button, { button: 0, clientX: 50, clientY: 20 });
    const pending = button.querySelector<HTMLElement>(".pixel-ripple")!;
    expect(pending.parentNode).not.toBeNull();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(pending.parentNode).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("减弱动态下不生成涟漪", () => {
  stubMotion(true);
  try {
    render(<ShowcasePage config={config([{ kind: "projects", order: 1, items: [item("project", "合成项目")] }])} />);
    const button = screen.getByRole("link", { name: /查看作品/ });
    fireEvent.pointerDown(button, { button: 0, clientX: 50, clientY: 20 });
    expect(button.querySelector(".pixel-ripple")).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});

// 已确认成果测试辅助：构造一条 PresentationHighlight
const hl = (id: string, type: string, label: string, value: string, unit: string, level?: string) =>
  ({ id, type, label, value, unit, ...(level ? { level } : {}) }) as PresentationHighlight;

it("已确认成果渲染为像素数据卡片：校园指标网格与奖项条形图", () => {
  render(<ShowcasePage config={config([
    { kind: "campusExperience", order: 1, items: [{ ...item("campus", "学生会"), details: "运营公众号", presentationHighlights: [
      hl("c1", "campus-metric", "粉丝增长", "25", "%"), hl("c2", "campus-metric", "互动量增长", "40", "%"), hl("c3", "campus-metric", "阅读量突破", "3", "万")] }] },
    { kind: "awards", order: 2, items: [{ ...item("awards", "竞赛成果"), details: "获 60 项", presentationHighlights: [
      hl("a0", "award-total", "奖项", "60", "项"), hl("a1", "award-tier", "国家级", "18", "项", "国家级"),
      hl("a2", "award-tier", "省级", "33", "项", "省级"), hl("a3", "award-tier", "国际级", "9", "项", "国际级")] }] },
    { kind: "skills", order: 3, items: [{ ...item("skill", "专业技能"), details: "调研" }] }
  ])} />);
  const cards = document.querySelectorAll("figure.pixel-data");
  expect(cards).toHaveLength(2);
  expect(cards[0].getAttribute("aria-label")).toBe("已确认成果");
  const metrics = cards[0].querySelectorAll("dl.pixel-metrics dd");
  expect([...metrics].map(node => node.textContent)).toEqual(["25%", "40%", "3万"]);
  expect(metrics[0]).toHaveAttribute("data-count", "25");
  expect(metrics[0]).toHaveAttribute("data-unit", "%");
  expect(metrics[0]).toHaveAttribute("aria-label", "25%");
  expect(metrics[0].className).toContain("pixel-label");
  expect(cards[0].querySelector(".pixel-bars")).toBeNull();
  expect(cards[1].querySelectorAll("dl.pixel-metrics dd")).toHaveLength(1);
  const bars = cards[1].querySelectorAll(".pixel-bar");
  expect(bars).toHaveLength(3);
  expect([...bars].map(bar => (bar.querySelector("i") as HTMLElement).style.getPropertyValue("--share"))).toEqual(["30%", "55%", "15%"]);
  expect(bars[0].textContent).toBe("国家级18项");
  expect(document.querySelector(".pixel-highlights")).toBeNull();
  expect(screen.getByText("调研").closest("article")!.querySelector(".pixel-data")).toBeNull();
});

it("奖项分层总量为 0 时占比为 0% 而非 NaN", () => {
  render(<ShowcasePage config={config([
    { kind: "awards", order: 1, items: [{ ...item("awards", "竞赛"), details: "参赛", presentationHighlights: [
      hl("z1", "award-tier", "校级", "0", "项", "校级")] }] }
  ])} />);
  const bar = document.querySelector<HTMLElement>(".pixel-bar i")!;
  expect(bar.style.getPropertyValue("--share")).toBe("0%");
});

// 数字滚动用例辅助：记录每个 IntersectionObserver 实例观察的目标
let observers: { callback: IntersectionObserverCallback; targets: Element[] }[] = [];
function stubObserver() {
  observers = [];
  vi.stubGlobal("IntersectionObserver", class {
    callback: IntersectionObserverCallback; targets: Element[] = [];
    constructor(callback: IntersectionObserverCallback) { this.callback = callback; observers.push(this); }
    observe(target: Element) { this.targets.push(target); }
    unobserve() {} disconnect() { this.targets = []; } takeRecords() { return []; }
  });
}
const watching = (target: Element) => observers.find(observer => observer.targets.includes(target));
// 单条校园指标（25%），config() 内联以保留字面量上下文推断
const metricConfig = () => config([{ kind: "campusExperience", order: 1, items: [{ ...item("campus", "学生会"), details: "运营",
  presentationHighlights: [hl("c1", "campus-metric", "粉丝增长", "25", "%")] }] }]);

it("数据卡片进入视口后数字按步进滚动、条形生长，只播一次，卸载时清理", () => {
  stubObserver();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    const { unmount } = render(<ShowcasePage config={metricConfig()} />);
    const dd = document.querySelector<HTMLElement>("dl.pixel-metrics dd")!;
    const panel = document.querySelector<HTMLElement>("figure.pixel-data")!;
    expect(dd.textContent).toBe("25%");
    const observer = watching(panel)!;
    const hit = () => observer.callback([{ isIntersecting: true, target: panel } as unknown as IntersectionObserverEntry], observer as unknown as IntersectionObserver);
    hit();
    expect(panel).toHaveAttribute("data-playing");
    expect(dd.textContent).toBe("0%");
    expect(dd).toHaveAttribute("aria-label", "25%");
    vi.advanceTimersByTime(850);
    expect(dd.textContent).toBe("25%");
    hit();
    expect(dd.textContent).toBe("25%");
    unmount();
    expect(panel.hasAttribute("data-playing")).toBe(false);
    expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("config 变化后新增的数据卡片也被观察", () => {
  stubObserver();
  try {
    const { rerender } = render(<ShowcasePage config={config([])} />);
    rerender(<ShowcasePage config={metricConfig()} />);
    expect(watching(document.querySelector("figure.pixel-data")!)).toBeDefined();
  } finally { vi.unstubAllGlobals(); }
});

it("减弱动态或无 IntersectionObserver 时数字直接显示终值", () => {
  stubObserver();
  stubMotion(true);
  try {
    render(<ShowcasePage config={metricConfig()} />);
    expect(watching(document.querySelector("figure.pixel-data")!)).toBeUndefined();
    expect(document.querySelector("dl.pixel-metrics dd")!.textContent).toBe("25%");
  } finally { vi.unstubAllGlobals(); }
  render(<ShowcasePage config={metricConfig()} />);  // jsdom 无 IntersectionObserver
  expect(document.querySelector("dl.pixel-metrics dd")!.textContent).toBe("25%");
  expect(document.querySelector("figure.pixel-data")!.hasAttribute("data-playing")).toBe(false);
});

it("播放中途卸载时清掉数字滚动的定时器", () => {
  stubObserver();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    const { unmount } = render(<ShowcasePage config={metricConfig()} />);
    const panel = document.querySelector<HTMLElement>("figure.pixel-data")!;
    const observer = watching(panel)!;
    observer.callback([{ isIntersecting: true, target: panel } as unknown as IntersectionObserverEntry], observer as unknown as IntersectionObserver);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("与成果无关的 config 变化不会让数字滚动重新订阅或重播", () => {
  stubObserver();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    // 编辑预览里改项目描述：config 引用变了，但成果内容没变
    const projects = (details: string): StructuredResumeV3["sections"] => [
      { kind: "projects", order: 0, items: [{ ...item("p1", "合成项目"), details }] },
      { kind: "campusExperience", order: 1, items: [{ ...item("campus", "学生会"), details: "运营",
        presentationHighlights: [hl("c1", "campus-metric", "粉丝增长", "25", "%")] }] },
    ];
    const { rerender } = render(<ShowcasePage config={config(projects("一句话说明"))} />);
    const panel = document.querySelector<HTMLElement>("figure.pixel-data")!;
    const dd = document.querySelector<HTMLElement>("dl.pixel-metrics dd")!;
    const observer = watching(panel)!;
    observer.callback([{ isIntersecting: true, target: panel } as unknown as IntersectionObserverEntry], observer as unknown as IntersectionObserver);
    vi.advanceTimersByTime(850);
    expect(dd.textContent).toBe("25%");
    const created = observers.length;
    rerender(<ShowcasePage config={config(projects("改过的说明"))} />);
    expect(observers.length).toBe(created);
    expect(panel.hasAttribute("data-playing")).toBe(true);
    expect(dd.textContent).toBe("25%");
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it("播放中途成果值变化时，数字先回到新的终值而不是卡在中间帧", () => {
  stubObserver();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    const campus = (value: string) => config([{ kind: "campusExperience", order: 1, items: [{ ...item("campus", "学生会"), details: "运营",
      presentationHighlights: [hl("c1", "campus-metric", "粉丝增长", value, "%")] }] }]);
    const { rerender } = render(<ShowcasePage config={campus("25")} />);
    const panel = document.querySelector<HTMLElement>("figure.pixel-data")!;
    const dd = document.querySelector<HTMLElement>("dl.pixel-metrics dd")!;
    const observer = watching(panel)!;
    observer.callback([{ isIntersecting: true, target: panel } as unknown as IntersectionObserverEntry], observer as unknown as IntersectionObserver);
    vi.advanceTimersByTime(150);
    expect(dd.textContent).not.toBe("25%");
    rerender(<ShowcasePage config={campus("40")} />);
    expect(dd.textContent).toBe("40%");
    expect(dd).toHaveAttribute("aria-label", "40%");
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it('loads actual pixel heading glyphs for sample previews as well as generated portfolios',()=>{
  render(<ShowcasePage config={config([])} samplePreview/>);
  const fonts=Array.from(document.head.querySelectorAll('style')).filter(node=>node.textContent?.includes('/api/pixel-font?text='));
  expect(fonts).toHaveLength(1);
  expect(decodeURIComponent(fonts[0].textContent!)).toContain('合');
});
