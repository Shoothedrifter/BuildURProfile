import { StrictMode, type ReactNode } from "react";
import { fireEvent, render as renderComponent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { DesignConfigV4, PresentationHighlight, ResumeContent, ResumeFact, ResumeModuleKindV2, StructuredResumeV3 } from "../../../../packages/contracts/src/config";
import { resumeDisplayContent } from "../../../../packages/contracts/src/resume-v2.mjs";
import { templateToConfig } from "../../../../packages/skills/src/mapping";
import { buildWarmMacaronModel, type WarmMacaronModel } from "../lib/warmMacaron";
import { WarmMacaronSections } from "./WarmMacaronSections";
import { WarmMacaronPage } from "./WarmMacaronPage";

type Item = StructuredResumeV3["sections"][number]["items"][number];
type Section = StructuredResumeV3["sections"][number];

function render(ui: ReactNode) {
  return renderComponent(<StrictMode>{ui}</StrictMode>);
}

function supplementOf(title: string): HTMLElement {
  return screen.getByRole("complementary", { name: `${title || "条目"}的补充材料` });
}

function toggleSupplement(panel: HTMLElement) {
  fireEvent.click(panel.querySelector("summary")!);
}

function item(itemId: string, title: string, details = "", facts: readonly ResumeFact[] = [], overrides: Partial<Item> = {}): Item {
  return { itemId, order: 0, title, details, facts, supplement: { text: "", links: [], images: [] }, ...overrides };
}

function section(kind: ResumeModuleKindV2, order: number, items: readonly Item[]): Section {
  return { kind, order, items };
}

// 80+ 字超长中文标题：断言渲染层为它提供防溢出排版。
const longTitle = "跨端设计系统重构与品牌视觉语言升级以及无障碍可读性专项治理".repeat(3);

const awardHighlights: readonly PresentationHighlight[] = [
  { id: "hl-award-1", type: "award-tier", label: "奖项级别", value: "国家级", unit: "", level: "finalist" }
];

/** 全模块合成简历：五类区块各至少一条，覆盖有图/无图、多图、facts 与 highlights。 */
const fullResume: readonly Section[] = [
  section("basicInfo", 0, [item("identity", "", "", [
    { key: "name", label: "姓名", value: "林予安" },
    { key: "email", label: "邮箱", value: "lin@example.test" }
  ])]),
  section("skills", 1, [
    item("skill-1", "产品体验设计", "用户研究 / 信息架构", [
      { key: "tool", label: "工具", value: "Figma" },
      { key: "method", label: "方法", value: "卡片分类" }
    ]),
    item("skill-2", "视觉设计", "", [{ key: "tool", label: "工具", value: "Procreate" }], { order: 1 })
  ]),
  section("workExperience", 2, [item("work-1", "内容平台设计组", "负责组件库建设。\n推动设计令牌落地。", [
    { key: "dateRange", label: "任职时间", value: "2023 — 至今" },
    { key: "title", label: "职位", value: "高级设计师" }
  ], { supplement: { text: "", links: [], images: [
    { imageId: "img-work-1", caption: "工位白板" },
    { imageId: "img-work-2", caption: "组件库界面" },
    { imageId: "img-work-3", caption: "第三张不应上卡" }
  ] } })]),
  section("education", 3, [
    item("edu-1", "视觉传达设计", "关注交互系统与信息设计。", [
      { key: "dateRange", label: "在校时间", value: "2023.09 - 2027.06" },
      { key: "degree", label: "学历", value: "艺术学本科" },
      { key: "gpa", label: "GPA", value: "3.8/4.0" },
      { key: "ranking", label: "排名", value: "专业前 5%" }
    ]),
    item("edu-2", "香港大学", "交换学习一学期。", [
      { key: "dateRange", label: "在校时间", value: "2024.09 - 2025.01" }
    ], { order: 1, supplement: { text: "", links: [], images: [
      { imageId: "img-edu-2a", caption: "交换校园" },
      { imageId: "img-edu-2b", caption: "课堂" }
    ] } })
  ]),
  section("projects", 4, [
    item("proj-1", "城市通勤服务", "路线比较原型。", [
      { key: "dateRange", label: "项目时间", value: "2024.03 - 2024.08" },
      { key: "role", label: "项目角色", value: "用户研究" }
    ], { supplement: { text: "", links: [{ label: "项目链接", url: "https://example.com/commute" }], images: [
      { imageId: "img-proj-1", caption: "通勤原型" }
    ] } }),
    item("proj-2", longTitle, "长标题条目。", [], { order: 1 })
  ]),
  section("campusExperience", 5, [item("campus-1", "设计协会", "组织校园工作坊。", [], { supplement: { text: "", links: [], images: [
    { imageId: "img-campus-1", caption: "工作坊现场" },
    { imageId: "img-campus-2", caption: "社团展览" }
  ] } })]),
  section("awards", 6, [item("award-1", "校园设计奖", "决赛入围。", [
    { key: "issuer", label: "颁奖单位", value: "合成教育厅" }
  ], { order: 0, presentationHighlights: awardHighlights })])
];

function makeConfig(sections: readonly Section[]): DesignConfigV4 {
  const resume: StructuredResumeV3 = { version: "resume-v3", sections: [...sections] };
  return {
    ...templateToConfig("warm-macaron-v1", "ui-ux-designer"),
    content: { ...resumeDisplayContent(resume) as ResumeContent, resume }
  };
}

function makeModel(sections: readonly Section[] = fullResume): WarmMacaronModel {
  return buildWarmMacaronModel(makeConfig(sections));
}

const resolveImage = (imageId: string) => `/media/${imageId}`;

/** 定位某张内容卡：以三级标题为锚向上取最近的 article。 */
function cardOf(headingName: string | RegExp): HTMLElement {
  return screen.getByRole("heading", { level: 3, name: headingName }).closest("article")!;
}

it("keeps entries and their dates, facts and highlights in the resume panel", () => {
  render(<WarmMacaronSections model={makeModel()} resolveResumeImage={resolveImage} />);
  const education = document.getElementById("education")!;
  const main = education.querySelector<HTMLElement>(".macaron-resume-panel")!;
  expect(main).not.toBeNull();
  expect(within(main).getByRole("heading", { name: "视觉传达设计" })).toBeVisible();
  expect(within(main).getByText("2023.09 - 2027.06")).toBeVisible();
  expect(within(main).getByText("3.8/4.0")).toBeVisible();
  expect(within(main).getByText("艺术学本科")).toBeVisible();
  expect(within(document.getElementById("awards")!).getByText("国家级")).toBeVisible();
});

it("shows every supplement image in order with captions and resolved lightbox sources", () => {
  const onOpenImage = vi.fn();
  const model = makeModel();
  render(<WarmMacaronSections model={model} resolveResumeImage={resolveImage} onOpenImage={onOpenImage} />);
  const work = document.getElementById("workExperience")!;
  toggleSupplement(supplementOf("内容平台设计组"));
  expect(Array.from(work.querySelectorAll("img")).map(img => img.getAttribute("src"))).toEqual([
    "/media/img-work-1", "/media/img-work-2", "/media/img-work-3"
  ]);
  fireEvent.click(within(work).getByRole("button", { name: "第三张不应上卡" }));
  expect(onOpenImage).toHaveBeenCalledWith("/media/img-work-3", "第三张不应上卡");
  expect(within(work).getByText("组件库界面", { selector: "figcaption" })).toBeVisible();
  expect(model.sections.find(section => section.id === "workExperience")!.cards[0].images).toHaveLength(3);
});

it.each(["education", "workExperience", "projects", "awards", "campusExperience", "skills", "other"] as const)(
  "keeps every material type usable in the %s module drawer", kind => {
    const title = `${kind} 合成条目`;
    const note = `${kind} 的补充说明`;
    const onOpenImage = vi.fn();
    const model = makeModel([section(kind, 0, [item(`${kind}-materials`, title, "这段正文独立于补充材料。", [], {
      supplement: { text: note, links: [
        { label: "材料链接", url: `https://example.test/${kind}` },
        { label: "恶意链接", url: "javascript:alert(1)" }
      ], images: [
        { imageId: `${kind}-first`, caption: "第一张材料图片" },
        { imageId: `${kind}-second`, caption: "第二张材料图片" }
      ] }
    })])]);
    render(<WarmMacaronSections model={model} resolveResumeImage={resolveImage} onOpenImage={onOpenImage} />);

    const entry = cardOf(title);
    const panel = supplementOf(title);
    const drawer = panel.querySelector("details")!;
    expect(entry.closest(".macaron-content-grid")).toContainElement(panel);
    expect(drawer).not.toHaveAttribute("open");
    expect(within(panel).getByText(note)).not.toBeVisible();
    expect(within(entry).queryByText(note)).toBeNull();
    expect(within(entry).queryByRole("img")).toBeNull();
    expect(within(entry).queryByRole("link")).toBeNull();

    toggleSupplement(panel);
    expect(drawer).toHaveAttribute("open");
    expect(within(panel).getByText(note)).toBeVisible();
    expect(within(panel).getAllByRole("img").map(image => image.getAttribute("src"))).toEqual([
      `/media/${kind}-first`, `/media/${kind}-second`
    ]);
    expect(within(panel).getByText("第一张材料图片", { selector: "figcaption" })).toBeVisible();
    expect(within(panel).getByText("第二张材料图片", { selector: "figcaption" })).toBeVisible();
    const link = within(panel).getByRole("link", { name: "材料链接" });
    expect(link).toHaveAttribute("href", `https://example.test/${kind}`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "恶意链接" })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "第二张材料图片" }));
    expect(onOpenImage).toHaveBeenCalledWith(`/media/${kind}-second`, "第二张材料图片");

    toggleSupplement(panel);
    expect(drawer).not.toHaveAttribute("open");
    expect(within(panel).getByText(note)).not.toBeVisible();
    expect(link).not.toBeVisible();
    expect(within(panel).getByRole("img", { name: "第一张材料图片" })).not.toBeVisible();
    expect(within(entry).getByText("这段正文独立于补充材料。")).toBeVisible();
  }
);

it.each([
  { name: "empty materials", links: [] },
  { name: "only unsafe links", links: [{ label: "恶意链接", url: "javascript:alert(1)" }] }
])("omits the drawer for $name and gives text-only modules the full content area", ({ links }) => {
  render(<WarmMacaronSections model={makeModel([section("workExperience", 0, [
    item("work", "独立设计工作室", "负责品牌视觉。", [], {
      supplement: { text: " \n ", links, images: [] }
    })
  ])])} resolveResumeImage={resolveImage} />);
  expect(screen.getByText("负责品牌视觉。")).toBeVisible();
  expect(document.querySelector(".macaron-side")).toBeNull();
  expect(document.querySelector("details")).toBeNull();
  expect(document.querySelector(".macaron-content-grid")).not.toHaveAttribute("data-has-side");
  expect(document.querySelector("img")).toBeNull();
  expect(screen.queryByText("选填")).toBeNull();
  expect(screen.queryByText("待补充")).toBeNull();
});

it("preserves project details and multi-image carousel actions", () => {
  const onOpenProject = vi.fn();
  const onOpenShowcase = vi.fn();
  render(<WarmMacaronSections model={makeModel()} resolveResumeImage={resolveImage}
    onOpenProject={onOpenProject} onOpenShowcase={onOpenShowcase} />);
  fireEvent.click(within(cardOf("城市通勤服务")).getByRole("button", { name: "了解详情 →" }));
  expect(onOpenProject.mock.calls[0][0]).toMatchObject({ itemId: "proj-1" });
  fireEvent.click(screen.getByRole("button", { name: "查看作品 →" }));
  expect(onOpenShowcase.mock.calls[0][0]).toMatchObject({ itemId: "campus-1" });
});

it("numbers only visible sections and puts copyright after the last module", () => {
  render(<WarmMacaronSections model={makeModel()} resolveResumeImage={resolveImage} />);
  expect(document.querySelector("#skills .macaron-page-index")).toHaveTextContent("02 / 07");
  expect(document.querySelector("#awards .macaron-page-index")).toHaveTextContent("07 / 07");
  expect(document.querySelector("#awards .macaron-footer-line")).toHaveTextContent("林予安");
  expect(document.querySelector("#skills .macaron-footer-line")).toBeNull();
});

it("keeps stable image names and renders passive figures without a lightbox callback", () => {
  render(<WarmMacaronSections model={makeModel([section("other", 0, [item("image", "", "展示图片", [], {
    supplement: { text: "", links: [], images: [{ imageId: "plain", caption: "" }] }
  })])])} resolveResumeImage={resolveImage} />);
  toggleSupplement(supplementOf(""));
  expect(screen.getByRole("img", { name: "作品图片" })).toHaveAttribute("src", "/media/plain");
  expect(screen.getByRole("img").closest("button")).toBeNull();
});

it("renders long titles and every section inside the shared page", () => {
  render(<WarmMacaronPage config={makeConfig(fullResume)} resolveResumeImage={resolveImage} />);
  expect(screen.getByRole("heading", { name: longTitle })).toBeVisible();
  expect(screen.getByRole("link", { name: "校园经历" })).toHaveAttribute("href", "#campusExperience");
  expect(screen.getByRole("link", { name: "荣誉奖项" })).toHaveAttribute("href", "#awards");
  expect(screen.getAllByRole("link", { name: "继续下滑，探索更多" })).toHaveLength(6);
});

it("falls back to the URL when an author leaves a supplementary link unnamed", () => {
  render(<WarmMacaronSections model={makeModel([section("other", 0, [item("link", "相关阅读", "", [], {
    supplement: { text: "", links: [{ label: "", url: "https://example.test/notes" }], images: [] }
  })])])} resolveResumeImage={resolveImage} />);
  toggleSupplement(supplementOf("相关阅读"));
  expect(screen.getByRole("link", { name: "https://example.test/notes" })).toHaveAttribute("href", "https://example.test/notes");
});


it("keeps each entry's materials in an independent drawer that starts closed", () => {
  render(<WarmMacaronSections model={makeModel([section("education", 0, [
    item("first", "第一段学习经历", "第一段正文", [], { supplement: {
      text: "第一段补充说明", links: [{ label: "第一段课程", url: "https://example.test/first" }],
      images: [{ imageId: "first-image", caption: "第一段作品" }]
    } }),
    item("second", "第二段学习经历", "第二段正文", [], { order: 1, supplement: {
      text: "第二段补充说明", links: [{ label: "第二段课程", url: "https://example.test/second" }],
      images: [{ imageId: "second-image", caption: "第二段作品" }]
    } })
  ])])} resolveResumeImage={resolveImage} />);

  const first = supplementOf("第一段学习经历");
  const second = supplementOf("第二段学习经历");
  const firstDrawer = first.querySelector("details")!;
  const secondDrawer = second.querySelector("details")!;
  expect(cardOf("第一段学习经历").closest(".macaron-content-grid")).toContainElement(first);
  expect(cardOf("第二段学习经历").closest(".macaron-content-grid")).toContainElement(second);
  expect(firstDrawer).not.toHaveAttribute("open");
  expect(secondDrawer).not.toHaveAttribute("open");
  expect(within(first).getByRole("img", { name: "第一段作品" })).not.toBeVisible();
  expect(within(second).getByRole("link", { name: "第二段课程" })).not.toBeVisible();
  expect(within(first).queryByText("第二段补充说明")).toBeNull();
  expect(within(second).queryByText("第一段补充说明")).toBeNull();

  toggleSupplement(first);
  expect(firstDrawer).toHaveAttribute("open");
  expect(secondDrawer).not.toHaveAttribute("open");
  expect(within(first).getByText("第一段补充说明")).toBeVisible();
  expect(within(first).getByRole("img", { name: "第一段作品" })).toHaveAttribute("src", "/media/first-image");
  expect(within(first).getByRole("link", { name: "第一段课程" })).toHaveAttribute("href", "https://example.test/first");
  expect(within(second).getByText("第二段补充说明")).not.toBeVisible();

  toggleSupplement(second);
  expect(firstDrawer).toHaveAttribute("open");
  expect(secondDrawer).toHaveAttribute("open");
  expect(within(second).getByRole("img", { name: "第二段作品" })).toHaveAttribute("src", "/media/second-image");
  expect(within(second).getByRole("link", { name: "第二段课程" })).toHaveAttribute("href", "https://example.test/second");

  toggleSupplement(first);
  expect(firstDrawer).not.toHaveAttribute("open");
  expect(within(first).getByText("第一段补充说明")).not.toBeVisible();
  expect(within(second).getByText("第二段补充说明")).toBeVisible();
  expect(screen.getByText("第一段正文")).toBeVisible();
  expect(screen.getByText("第二段正文")).toBeVisible();
});
