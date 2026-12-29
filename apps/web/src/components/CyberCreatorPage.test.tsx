import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DesignConfig, DesignConfigV4, StructuredResumeV3 } from "../../../../packages/contracts/src/config";
import rawConfig from "../demo/config.json";
import { ShowcasePage } from "../ShowcasePage";
import cyberCss from "./CyberCreatorPage.css?raw";

function config(images: string[] = []): DesignConfigV4 {
  return { ...rawConfig, templateId: "cyber-creator-v1", content: { ...rawConfig.content,
    resume: { version: "resume-v3", sections: [
      { kind: "basicInfo", order: 0, items: [{ itemId: "basic", order: 0, title: "", details: "",
        facts: [{ key: "name", label: "姓名", value: "林青" }, { key: "email", label: "邮箱", value: "lin@example.test" }],
        supplement: { text: "", links: [], images: [] } }] },
      { kind: "selfEvaluation", order: 1, items: [{ itemId: "about", order: 0, title: "自我评价", details: "设计与开发并重。",
        facts: [], supplement: { text: "持续学习。", links: [], images: [] } }] },
      { kind: "skills", order: 2, items: [{ itemId: "skill", order: 0, title: "前端开发", details: "TypeScript 与 React",
        facts: [], supplement: { text: "", links: [], images: [] } }] },
      { kind: "projects", order: 3, items: [{ itemId: "project", order: 0, title: "项目甲", details: "完整说明\n第二段",
        facts: [], supplement: { text: "用户确认的成果", links: [{ label: "作品地址", url: "https://example.test/work" }],
          images: images.map(imageId => ({ imageId, caption: `图片${imageId}` })) } }] }
    ] } } } as unknown as DesignConfigV4;
}

describe("赛博科技固定模板", () => {
  it("fills the hero with confirmed introduction and a working project entry without a job intent", () => {
    const { container } = render(<ShowcasePage config={config()} />);
    const hero = within(container.querySelector("#top") as HTMLElement);
    expect(hero.getByText("设计与开发并重。")).toBeVisible();
    expect(hero.getByRole("link", { name: "查看项目 ↗" })).toHaveAttribute("href", "#projects");
    expect(hero.getByRole("link", { name: "联系我 ↗" })).toHaveAttribute("href", "#contact");
  });

  it("uses confirmed skill names when no introduction is available and explores an existing section", () => {
    const base = config();
    const sections = base.content.resume.sections.filter(section => !["selfEvaluation", "projects"].includes(section.kind));
    const { container } = render(<ShowcasePage config={{ ...base, content: { ...base.content,
      resume: { ...base.content.resume, sections } } }} />);
    const hero = within(container.querySelector("#top") as HTMLElement);
    expect(hero.getByText("前端开发")).toBeVisible();
    expect(hero.queryByRole("link", { name: "查看项目 ↗" })).not.toBeInTheDocument();
    expect(hero.getByRole("link", { name: "探索作品集 ↓" })).toHaveAttribute("href", "#skills");
  });

  it("omits the explore entry when the portfolio has no visible content sections", () => {
    const base = config();
    const { container } = render(<ShowcasePage config={{ ...base, content: { ...base.content,
      resume: { ...base.content.resume, sections: base.content.resume.sections.slice(0, 1) } } }} />);
    const hero = within(container.querySelector("#top") as HTMLElement);
    expect(hero.queryByRole("link", { name: /探索作品集|查看项目/ })).not.toBeInTheDocument();
  });

  it("keeps a title-only confirmed introduction in the hero", () => {
    const base = config();
    const sections = base.content.resume.sections.map(section => section.kind === "selfEvaluation"
      ? { ...section, items: [{ ...section.items[0], title: "专注于设计与工程的协作", details: "" }] } : section);
    const { container } = render(<ShowcasePage config={{ ...base, content: { ...base.content,
      resume: { ...base.content.resume, sections } } }} />);
    expect(within(container.querySelector("#top") as HTMLElement).getByText("专注于设计与工程的协作")).toBeVisible();
  });

  it('keeps award links visible without expanding supplemental materials', () => {
    const base = config();
    render(<ShowcasePage config={{...base,content:{...base.content,resume:{...base.content.resume,sections:[
      ...base.content.resume.sections,
      {kind:'awards',order:4,items:[{itemId:'linked-award',order:0,title:'设计奖项',details:'获奖记录',facts:[],
        supplement:{text:'',images:[],links:[{label:'获奖名单',url:'https://example.test/results'}]}}]}
    ]}}}} />);
    expect(screen.getByRole('link',{name:'获奖名单'})).toBeVisible();
    expect(screen.getByRole('link',{name:'获奖名单'}).closest('details')).toBeNull();
  });
  it("loads the skills drum geometry with the template even when export decorations are static", () => {
    const base = config();
    const sections = base.content.resume.sections.map(section => section.kind === "skills"
      ? { ...section, items: [...section.items, { ...section.items[0], itemId: "skill-2", title: "产品设计" }] }
      : section);
    const { container } = render(<ShowcasePage config={{ ...base, content: { ...base.content,
      resume: { ...base.content.resume, sections } } }} staticDecorations />);
    const style = (selector: string) => getComputedStyle(container.querySelector(selector)!);
    expect(style(".cyber-skills-layout").display).toBe("grid");
    expect(style(".cyber-skills-stage").perspective).toBe("1100px");
    expect(style(".cyber-skills-ring").transformStyle).toBe("preserve-3d");
    expect(style(".cyber-skill-face").position).toBe("absolute");
    expect(style(".cyber-skill-face").width).toBe("280px");
    expect(style(".cyber-skill-face").height).toBe("212px");
    expect(style(".cyber-skill-face").backfaceVisibility).toBe("hidden");
  });

  it("skips empty optional sections and shows a compact campus entry without invented content", () => {
    const base = config();
    const empty = { itemId: "blank", order: 0, title: " ", details: "", facts: [], supplement: { text: "", links: [], images: [] } };
    const withSections = (sections: StructuredResumeV3["sections"]): DesignConfigV4 => ({
      ...base,
      content: { ...base.content, resume: { ...base.content.resume, sections: [...base.content.resume.sections, ...sections] } }
    });
    const { container, rerender } = render(<ShowcasePage config={base} />);
    expect(container.querySelector("#campusExperience, #awards")).toBeNull();
    rerender(<ShowcasePage config={withSections([
      { kind: "awards", order: 4, items: [empty] },
      { kind: "campusExperience", order: 5, items: [{ ...empty, itemId: "campus", title: "志愿服务队", details: "负责现场协调。" }] }
    ])} />);
    const campus = within(screen.getByRole("region", { name: "校园经历" }));
    expect(campus.getByRole("heading", { name: "志愿服务队" })).toBeVisible();
    expect(campus.getByText("负责现场协调。")).toBeVisible();
    expect(campus.queryByText("查看详情")).not.toBeInTheDocument();
    expect(campus.queryByRole("list")).not.toBeInTheDocument();
    expect(container.querySelector("#awards, a[href='#awards']")).toBeNull();
  });

  it("keeps award order and attaches evidence to the correct entry", () => {
    const base = config();
    const empty = { details: "", facts: [], supplement: { text: "", links: [], images: [] } };
    const awards = { kind: "awards" as const, order: 4, items: [
      { ...empty, itemId: "text-award", order: 1, title: "设计竞赛优胜奖", details: "2024 年获奖" },
      { ...empty, itemId: "evidence-award", order: 0, title: "", sourceText: "活动主办方发布的详细说明",
        supplement: { text: "", links: [{ label: "获奖名单", url: "https://example.test/results" }],
          images: [{ imageId: "award-image", caption: "获奖证书" }, { imageId: "award-back", caption: "证书背面" }] } }
    ] };
    render(<ShowcasePage config={{ ...base, content: { ...base.content, resume: {
      ...base.content.resume, sections: [...base.content.resume.sections, awards]
    } } }} resolveResumeImage={id => `/media/${id}`} />);
    const region = within(screen.getByRole("region", { name: "荣誉奖项" }));
    const evidence = region.getByRole("article");
    expect(evidence).toHaveAttribute("data-award-layout", "evidence");
    const cover = within(evidence).getByRole("button", { name: "查看大图：获奖证书" });
    expect(cover.closest("details")).toBeNull();
    expect(within(cover).getByRole("img")).toHaveAttribute("src", "/media/award-image");
    fireEvent.click(cover);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("img", { name: "获奖证书" })).toBeVisible();
    fireEvent.keyDown(dialog, { key: "ArrowRight" });
    expect(within(dialog).getByRole("img", { name: "证书背面" })).toHaveAttribute("src", "/media/award-back");
    fireEvent.click(within(dialog).getByRole("button", { name: "上一张" }));
    expect(within(dialog).getByRole("img", { name: "获奖证书" })).toBeVisible();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(cover).toHaveFocus();
    expect(within(evidence).getByRole("link", { name: "获奖名单" })).toHaveAttribute("href", "https://example.test/results");
    expect(screen.queryByRole("region", { name: "校园经历" })).not.toBeInTheDocument();
    fireEvent.click(within(evidence).getByText("查看详情"));
    expect(within(evidence).getByText("活动主办方发布的详细说明")).toBeVisible();
    expect(region.getByRole("button", { name: "上一奖项" })).toBeDisabled();
    fireEvent.click(region.getByRole("button", { name: "切换至设计竞赛优胜奖" }));
    const text = region.getByRole("article");
    expect(text).toHaveAttribute("data-award-layout", "compact");
    expect(within(text).getByRole("heading", { name: "设计竞赛优胜奖" })).toBeVisible();
    expect(region.queryByRole("link")).not.toBeInTheDocument();
    expect(region.getByRole("button", { name: "下一奖项" })).toBeDisabled();
    expect(region.getByLabelText("奖项页码")).toHaveTextContent("2 / 2");
    fireEvent.keyDown(region.getByRole("group", { name: "横向浏览荣誉奖项" }), { key: "ArrowLeft" });
    expect(region.getByRole("article")).toBe(evidence);
    expect(within(evidence).getByText("活动主办方发布的详细说明")).toBeVisible();
  });

  it("starts each award level at its first record and omits paging for a single match", () => {
    const base = config();
    const items = ["校级", "省级", "校级"].map((level, order) => ({
      itemId: `award-${order}`, order, title: `设计奖 ${order + 1}`, details: "",
      facts: [{ key: "level", label: "级别", value: level }], supplement: { text: "", links: [], images: [] }
    }));
    render(<ShowcasePage config={{ ...base, content: { ...base.content, resume: { ...base.content.resume,
      sections: [...base.content.resume.sections, { kind: "awards", order: 4, items }] } } }} />);
    const awards = within(screen.getByRole("region", { name: "荣誉奖项" }));
    const next = () => fireEvent.click(awards.getByRole("button", { name: "下一奖项" }));
    next();
    next();
    fireEvent.click(awards.getByRole("button", { name: /校级/ }));
    expect(awards.getByLabelText("奖项页码")).toHaveTextContent("1 / 2");
    expect(awards.getByRole("heading", { name: "设计奖 1" })).toBeVisible();
    next();
    expect(awards.getByRole("heading", { name: "设计奖 3" })).toBeVisible();
    fireEvent.click(awards.getByRole("button", { name: /省级/ }));
    expect(awards.getByRole("heading", { name: "设计奖 2" })).toBeVisible();
    expect(awards.queryByLabelText("奖项页码")).toBeNull();
    fireEvent.click(awards.getByRole("button", { name: /全部/ }));
    expect(awards.getByLabelText("奖项页码")).toHaveTextContent("1 / 3");
  });

  it("counts award records independently of totals and draws exact proportions", () => {
    const base = config();
    const awards: StructuredResumeV3["sections"][number] = {
      kind: "awards", order: 4, items: [{
        itemId: "summary", order: 0, title: "获奖汇总", details: "", facts: [],
        supplement: { text: "", links: [], images: [] },
        presentationHighlights: [
          { id: "total", type: "award-total", label: "总数", value: "100", unit: "项" },
          { id: "national", type: "award-tier", label: "国家级", level: "国家级", value: "1", unit: "项" },
          { id: "city", type: "award-tier", label: "市级", level: "市级", value: "0", unit: "项" }
        ]
      }]
    };
    render(<ShowcasePage config={{ ...base, content: { ...base.content, resume: {
      ...base.content.resume, sections: [...base.content.resume.sections, awards]
    } } }} />);
    const region = within(screen.getByRole("region", { name: "荣誉奖项" }));
    expect(region.getByRole("status")).toHaveTextContent(/1\s*条获奖记录/);
    expect(region.getByText("100项")).toBeVisible();
    expect(region.getByText("1项").parentElement?.style.getPropertyValue("--metric-share")).toBe("1%");
    expect(region.getByText("0项").parentElement?.style.getPropertyValue("--metric-share")).toBe("0%");
  });
  it("ends with a contact CTA linked to confirmed email and projects", () => {
    const { container } = render(<ShowcasePage config={config()} />);
    const cta = container.querySelector(".cyber-contact-cta") as HTMLElement;
    expect(cta).not.toBeNull();
    expect(within(cta).getByRole("heading", { name: "一起做点有意思的事。" })).toBeInTheDocument();
    expect(within(cta).getByRole("link", { name: "联系我 ↗" })).toHaveAttribute("href", "mailto:lin@example.test");
    expect(within(cta).getByRole("link", { name: "查看项目 ↗" })).toHaveAttribute("href", "#projects");
    expect(container.querySelector("#contact")).toContainElement(cta);
  });

  it("uses the confirmed phone for the CTA when email is absent", () => {
    const value = config();
    const sections = value.content.resume.sections.map(section => section.kind === "basicInfo"
      ? { ...section, items: section.items.map(item => ({ ...item, facts: [
        { key: "name", label: "姓名", value: "林青" }, { key: "phone", label: "电话", value: "123456789" }
      ] })) } : section);
    const { container } = render(<ShowcasePage config={{ ...value, content: { ...value.content,
      resume: { version: "resume-v3", sections } } } as DesignConfigV4} />);
    const cta = container.querySelector(".cyber-contact-cta") as HTMLElement;
    expect(within(cta).getByRole("link", { name: "联系我 ↗" })).toHaveAttribute("href", "tel:123456789");
  });

  it("omits the contact CTA when no confirmed contact method exists", () => {
    const value = config();
    const sections = value.content.resume.sections.map(section => section.kind === "basicInfo"
      ? { ...section, items: section.items.map(item => ({ ...item, facts: [
        { key: "name", label: "姓名", value: "林青" }
      ] })) } : section);
    const { container } = render(<ShowcasePage config={{ ...value, content: { ...value.content,
      resume: { version: "resume-v3", sections } } } as DesignConfigV4} />);
    expect(container.querySelector(".cyber-contact-cta")).toBeNull();
    expect(within(container.querySelector("#contact") as HTMLElement).getByText("林青")).toBeInTheDocument();
  });

  it("uses selected contact fields at the footer without a basic-info resume section", () => {
    const value = config();
    const sections = value.content.resume.sections.map(section => section.kind === "basicInfo"
      ? { ...section, items: section.items.map(item => ({ ...item, facts: [
        ...item.facts, { key: "phone", label: "电话", value: "123456789" },
        { key: "age", label: "年龄", value: "30" }
      ] })) } : section);
    const { container } = render(<ShowcasePage config={{ ...value, content: { ...value.content,
      resume: { version: "resume-v3", sections } } } as DesignConfigV4} />);
    expect(container.querySelector("#basicInfo")).toBeNull();
    expect(within(container.querySelector("#contact") as HTMLElement).getByText("林青")).toBeInTheDocument();
    expect(container.querySelector(".cyber-nav")).not.toHaveTextContent("林青");
    expect(within(container.querySelector("#contact") as HTMLElement).getByRole("link", { name: /123456789/ })).toHaveAttribute("href", "tel:123456789");
    expect(within(container.querySelector("#contact") as HTMLElement).getByRole("link", { name: /lin@example.test/ })).toHaveAttribute("href", "mailto:lin@example.test");
    expect(screen.queryByText("30")).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /联系我/ })[0]).toHaveAttribute("href", "#contact");
  });

  it("puts over-height desktop project cards in document flow", async () => {
    const value = config();
    const projects = value.content.resume.sections.find(section => section.kind === "projects")!;
    const first = projects.items[0];
    const sections = value.content.resume.sections.map(section => section.kind === "projects"
      ? { ...section, items: [{ ...first, details: "长正文".repeat(600) }, { ...first, itemId: "project-two", order: 1, title: "项目乙" }] }
      : section);
    let firstCardHeight = 1600;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(960);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.textContent?.includes("长正文") ? firstCardHeight : 500;
    });
    try {
      const { container } = render(<ShowcasePage config={{ ...value, content: { ...value.content,
        resume: { version: "resume-v3", sections } } } as DesignConfigV4} />);
      const stack = container.querySelector(".cyber-project-stack");
      expect(stack).not.toHaveAttribute("data-stacked");
      firstCardHeight = 300;
      fireEvent.resize(window);
      await waitFor(() => expect(stack).toHaveAttribute("data-stacked"));
    } finally { vi.restoreAllMocks(); }
  });

  it("marks coarse-pointer rendering static and constrains project link layout", async () => {
    const { container } = render(<ShowcasePage config={config()} touchDowngraded />);
    await waitFor(() => expect(screen.getByTestId("cyber-creator-page")).toHaveAttribute("data-static", "true"));
    expect(container.querySelector(".cyber-project-top > a")).toHaveClass("cyber-project-link");
  });

  it("detects a coarse pointer without relying on its caller", async () => {
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
      matches: query === "(pointer: coarse)", media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn()
    })));
    try {
      render(<ShowcasePage config={config()} />);
      await waitFor(() => expect(screen.getByTestId("cyber-creator-page")).toHaveAttribute("data-static", "true"));
    } finally { vi.unstubAllGlobals(); }
  });

  it("keeps an older dark-tech config on the legacy renderer", () => {
    const oldConfig = { ...rawConfig, skin: "dark-tech" } as DesignConfig;
    const { container } = render(<ShowcasePage config={oldConfig} />);
    expect(screen.queryByTestId("cyber-creator-page")).not.toBeInTheDocument();
    expect(container.querySelector(".showcase-page")).not.toBeNull();
  });

  it("uses a full-screen figure hero and confirmed sections in user order", () => {
    const { container } = render(<ShowcasePage config={config()} />);
    expect(screen.getByTestId("cyber-creator-page")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "你好，我是林青" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "赛博科技默认中性动漫形象" })).toHaveAttribute("src", "/cyber-neutral-print-anime.webp");
    expect(screen.queryByText(/CREATOR PORTFOLIO|PORTFOLIO\./)).not.toBeInTheDocument();
    expect(Array.from(container.querySelectorAll("main section[id]")).map(section => section.id))
      .toEqual(["top", "selfEvaluation", "skills", "projects"]);
    expect(screen.getByRole("heading", { name: "能力与专长" })).toBeInTheDocument();
    expect(screen.getByText("TypeScript 与 React")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /作品地址/ })).toHaveAttribute("href", "https://example.test/work");
    expect(screen.getByText("用户确认的成果")).toBeInTheDocument();
  });

  it("shows portfolio sections without resume-style module markers", () => {
    const value = config();
    const sections = value.content.resume.sections.map(section => section.kind === "basicInfo"
      ? { ...section, items: section.items.map(item => ({ ...item, facts: [...item.facts,
        { key: "phone", label: "电话", value: "123456789" }] })) }
      : section);
    const withExperience = { ...value, content: { ...value.content, resume: { version: "resume-v3", sections: [
      ...sections, { kind: "workExperience", order: 4, items: [{ itemId: "work", order: 0, title: "实习经历", details: "完成项目交付", facts: [], supplement: { text: "", links: [], images: [] } }] }
    ] } } } as DesignConfigV4;
    const { container } = render(<ShowcasePage config={withExperience} />);
    expect(container.querySelector(".cyber-section-label")).toBeNull();
    expect(screen.getByRole("heading", { name: "实习与工作经历" })).toBeInTheDocument();
    expect(container.querySelectorAll("#workExperience h2")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "实习经历" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "项目作品" })).toBeInTheDocument();
  });

  it("uses the given name in the hero and keeps the full name only in contact", () => {
    for (const [fullName, greeting] of [["林青", "你好，我是林青"], ["高艺云", "你好，我是艺云"], ["欧阳艺云", "你好，我是艺云"]]) {
      const value = config();
      const sections = value.content.resume.sections.map(section => section.kind === "basicInfo"
        ? { ...section, items: section.items.map(item => ({ ...item, facts: item.facts.map(fact => fact.key === "name" ? { ...fact, value: fullName } : fact) })) }
        : section);
      const { container, unmount } = render(<ShowcasePage config={{ ...value, content: { ...value.content,
        resume: { version: "resume-v3", sections } } } as DesignConfigV4} />);
      expect(within(container).getByRole("heading", { level: 1, name: greeting })).toBeInTheDocument();
      expect(container.querySelector(".cyber-nav")).not.toHaveTextContent(fullName);
      expect(within(container.querySelector("#contact") as HTMLElement).getByText(fullName)).toBeInTheDocument();
      unmount();
    }
  });

  it("presents confirmed work in order without duplicating titles or guessing dates", () => {
    const value = config();
    const supplement = { text: "", links: [], images: [] };
    const sections = [...value.content.resume.sections,
      { kind: "workExperience" as const, order: 4, items: [
        { itemId: "work-b", order: 1, title: "岗位经历", details: "协助团队完成设计", facts: [], supplement },
        { itemId: "work-a", order: 0, title: "示例公司 - 前端开发实习生", details: "完成项目交付",
          sourceText: "协助业务团队交付完整项目", facts: [{ key: "dateRange", label: "任职时间", value: "2024.06 至 2024.09" }], supplement }
      ] }];
    const { rerender } = render(<ShowcasePage config={{ ...value, content: { ...value.content,
      resume: { version: "resume-v3", sections } } } as DesignConfigV4} />);
    const region = within(screen.getByRole("region", { name: "实习与工作经历" }));
    const [first, second] = region.getAllByRole("listitem");
    expect(within(first).getByRole("heading", { name: "示例公司" })).toBeInTheDocument();
    expect(region.getAllByText("前端开发实习生")).toHaveLength(1);
    expect(within(first).getByText("2024.06 至 2024.09")).toBeInTheDocument();
    expect(within(second).getByRole("heading", { name: "岗位经历" })).toBeInTheDocument();
    expect(within(second).queryByText(/2024/)).not.toBeInTheDocument();
    const detail = within(first).getByText("查看详情");
    fireEvent.click(detail);
    expect(detail.closest("details")).toHaveAttribute("open");
    expect(within(first).getByText("协助业务团队交付完整项目")).toBeVisible();
    rerender(<ShowcasePage config={value} />);
    expect(screen.queryByRole("region", { name: "实习与工作经历" })).not.toBeInTheDocument();
  });

  it("renders a three-image mosaic and keeps additional images accessible", () => {
    const { container } = render(<ShowcasePage config={config(["a", "b", "c", "d"])} resolveResumeImage={id => `/media/${id}`} />);
    expect(container.querySelectorAll(".cyber-project-mosaic img")).toHaveLength(3);
    expect(screen.getByRole("img", { name: "图片a" })).toHaveAttribute("src", "/media/a");
    fireEvent.click(screen.getByText("查看其余图片"));
    expect(screen.getByRole("img", { name: "图片d" })).toHaveAttribute("src", "/media/d");
  });

  it("frames a supplied portrait separately from the default 3D figure", () => {
    const value = { ...config(), heroArtwork: { assetUrl: "data:image/png;base64,AQID", alt: "本人照片" } } as DesignConfigV4;
    const { container } = render(<ShowcasePage config={value} />);
    expect(container.querySelector(".cyber-hero-figure--poster img")).toHaveAttribute("alt", "本人照片");
  });

  it("places a transparent portrait on the hero stage when a cutout is available", () => {
    const value = { ...config(), heroArtwork: { assetUrl: "data:image/png;base64,AQID",
      cutoutAssetUrl: "data:image/webp;base64,BAUG", alt: "透明人物" } } as DesignConfigV4;
    const { container } = render(<ShowcasePage config={value} />);
    expect(container.querySelector(".cyber-hero-figure--cutout img")).toHaveAttribute("src", value.heroArtwork?.cutoutAssetUrl);
    expect(container.querySelector(".cyber-hero-figure--poster")).toBeNull();
    fireEvent.error(container.querySelector(".cyber-hero-figure--cutout img")!);
    expect(container.querySelector(".cyber-hero-figure--poster img")).toHaveAttribute("src", value.heroArtwork?.assetUrl);
  });

  it("keeps project source text behind a readable detail control", () => {
    const value = config();
    const sections = value.content.resume.sections.map(section => section.kind === "projects"
      ? { ...section, items: section.items.map(item => ({ ...item, details: "简短概述", sourceText: "完整原文第一段\n完整原文第二段" })) }
      : section);
    const { container } = render(<ShowcasePage config={{ ...value, content: { ...value.content,
      resume: { version: "resume-v3", sections } } } as DesignConfigV4} />);
    const card = container.querySelector(".cyber-project-card") as HTMLElement;
    expect(within(card).getByText("简短概述")).toBeInTheDocument();
    const detail = within(card).getByText("查看项目详情").closest("details");
    expect(detail).not.toBeNull();
    expect(detail).toHaveTextContent("完整原文第一段");
    expect(detail).toHaveTextContent("完整原文第二段");
    expect(card.querySelector(".cyber-project-content--text")).not.toBeNull();
  });

  it("keeps source text accessible for non-project resume sections", () => {
    const value = config();
    const sections = value.content.resume.sections.map(section => section.kind === "skills"
      ? { ...section, items: section.items.map(item => ({ ...item, sourceText: "技能原文说明" })) }
      : section);
    const { container } = render(<ShowcasePage config={{ ...value, content: { ...value.content,
      resume: { version: "resume-v3", sections } } } as DesignConfigV4} />);
    const entry = container.querySelector("#skills .cyber-entry") as HTMLElement;
    expect(within(entry).getByText("查看详情").closest("details")).toHaveTextContent("技能原文说明");
  });

  it("does not invent a project section or email action when both are absent", () => {
    const value = config();
    const sections = value.content.resume.sections.filter(section => section.kind !== "projects");
    const basic = sections[0];
    const withoutEmail = { ...value, content: { ...value.content, resume: { version: "resume-v3", sections: [
      { ...basic, items: basic.items.map(item => ({ ...item, facts: item.facts.filter(fact => fact.key !== "email") })) }, ...sections.slice(1)
    ] } } } as DesignConfigV4;
    render(<ShowcasePage config={withoutEmail} />);
    expect(screen.queryByRole("heading", { name: "项目甲" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /联系我/ })).not.toBeInTheDocument();
  });

  it("opens a native dialog lightbox from project images and restores focus on close", () => {
    const props = { resolveResumeImage: (id: string) => `/media/${id}` };
    render(<ShowcasePage config={config(["a", "b"])} {...props} />);
    const first = screen.getByRole("button", { name: "查看大图：图片a" });
    first.focus();
    fireEvent.click(first);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(within(dialog).getByRole("img", { name: "图片a" })).toHaveAttribute("src", "/media/a");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(first).toHaveFocus();
    // 关闭按钮
    fireEvent.click(screen.getByRole("button", { name: "查看大图：图片b" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /关闭图片预览/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // 点击背景（target === currentTarget）
    fireEvent.click(screen.getByRole("button", { name: "查看大图：图片a" }));
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // 图片本身仍在卡片里
    expect(screen.getByRole("img", { name: "图片a" })).toBeInTheDocument();
  });

  it("keeps the lightbox available under static decorations and for folded images", () => {
    render(<ShowcasePage config={config(["a", "b", "c", "d"])} staticDecorations />);
    fireEvent.click(screen.getByText("查看其余图片"));
    fireEvent.click(screen.getByRole("button", { name: "查看大图：图片d" }));
    expect(within(screen.getByRole("dialog")).getByRole("img", { name: "图片d" })).toBeInTheDocument();
  });

  it("centers the lightbox against the Tailwind preflight margin reset", () => {
    // Tailwind preflight 把所有元素的 margin 清零，覆盖了 UA 对 <dialog> 的 margin: auto；
    // 少了它，inset: 0 的 fixed dialog 会钉在视口左上角。jsdom 不做真实布局，这里静态校验源文本
    const rule = cyberCss.match(/(?:^|\n)\.cyber-lightbox\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toMatch(/;\s*margin:\s*auto\s*;/);
  });
});

it("tracks the actual reading section in a scrolled preview pane, including awards and a short footer", async () => {
  const base = config();
  const [basic, about, skills, projects] = base.content.resume.sections;
  const sections: StructuredResumeV3["sections"] = [
    basic, { ...skills, order: 4 }, { ...projects, order: 1 }, { ...about, order: 5 },
    { ...about, kind: "awards", order: 2 }, { ...about, kind: "campusExperience", order: 3 },
  ];
  const { container } = render(<div data-showcase-scroll><ShowcasePage config={{ ...base, content: {
    ...base.content, resume: { ...base.content.resume, sections }
  } }} /></div>);
  const pane = container.querySelector<HTMLElement>("[data-showcase-scroll]")!;
  const header = within(container.querySelector("header")!);
  expect(within(header.getByRole("navigation")).getAllByRole("link").map(link => link.getAttribute("href")))
    .toEqual(["#projects", "#awards", "#skills", "#selfEvaluation", "#contact"]);

  Object.defineProperties(pane, { clientHeight: { value: 300 }, scrollHeight: { value: 2250 } });
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 185, 600, 300));
  ["top", "projects", "awards", "campusExperience", "skills", "selfEvaluation", "contact"].forEach((id, i) => {
    const section = pane.querySelector<HTMLElement>(`#${id}`)!;
    vi.spyOn(section, "getBoundingClientRect").mockImplementation(() =>
      new DOMRect(0, 185 + i * 360 - pane.scrollTop, 600, id === "contact" ? 90 : 360));
  });
  const stops = [[0, "#top"], [720, "#awards"], [1080, null], [1440, "#skills"], [1840, "#selfEvaluation"], [1950, "#contact"]] as const;
  for (const [offset, expectedHref] of stops) {
    pane.scrollTop = offset;
    fireEvent.scroll(pane);
    await waitFor(() => expect(pane.querySelector("header [aria-current]")?.getAttribute("href") ?? null).toBe(expectedHref));
  }
});
