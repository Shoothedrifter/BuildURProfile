import { StrictMode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DesignConfigV4, ResumeDisplayItem } from "../../../../packages/contracts/src/config";
import rawConfig from "../demo/config.json";
import { ShowcasePage } from "../ShowcasePage";

type EducationItem = ResumeDisplayItem & { order: number };
const items: EducationItem[] = [
  { itemId: "masters", order: 0, title: "明川大学", details: "自然语言处理\n人机交互研究", sourceText: "完成对话工具的课程研究。",
    facts: [{ key: "degree", label: "学位", value: "理学硕士" }, { key: "major", label: "专业", value: "计算机科学" },
      { key: "dateRange", label: "时间", value: "2024 — 2026" }],
    supplement: { text: "团队协作课程", links: [{ label: "课程成果", url: "https://example.test/learning" }], images: [{ imageId: "certificate", caption: "课程证书" }] } },
  { itemId: "bachelors", order: 1, title: "知行理工大学", details: "软件工程实践", facts: [], supplement: { text: "", links: [], images: [] } }
];

function Portfolio({ entries = items }: { entries?: EducationItem[] }) {
  const config = { ...rawConfig, templateId: "cyber-creator-v1", content: { ...rawConfig.content, resume: { version: "resume-v3", sections: [
    { kind: "basicInfo", order: 0, items: [{ itemId: "identity", order: 0, title: "", details: "", facts: [{ key: "name", label: "姓名", value: "林青" }], supplement: { text: "", links: [], images: [] } }] },
    { kind: "education", order: 1, items: entries }
  ] } } } as unknown as DesignConfigV4;
  return <StrictMode><ShowcasePage config={config} resolveResumeImage={id => `/media/${id}`} /></StrictMode>;
}

function educationSection() {
  return within(screen.getByRole("region", { name: "教育背景" }));
}

describe("赛博教育背景横向栏", () => {
  it("places all confirmed records in order in a keyboard-focusable rail", () => {
    render(<Portfolio entries={[items[1], items[0]]} />);
    const rail = educationSection().getByRole("list", { name: "教育背景" });
    expect(rail).toHaveAttribute("tabindex", "0");
    const records = within(rail).getAllByRole("article");
    expect(records).toHaveLength(2);
    expect(within(records[0]).getByRole("heading", { level: 3, name: "明川大学" })).toBeVisible();
    expect(within(records[0]).getByText("自然语言处理 人机交互研究")).toBeVisible();
    expect(within(records[1]).getByRole("heading", { level: 3, name: "知行理工大学" })).toBeVisible();
    expect(within(records[1]).getByText("软件工程实践")).toBeVisible();
  });

  it("keeps facts, supplements and the source disclosure with the matching record", () => {
    render(<Portfolio />);
    const [masters, bachelors] = educationSection().getAllByRole("article");
    const record = within(masters);
    for (const value of ["理学硕士", "计算机科学", "2024 — 2026", "团队协作课程"]) {
      expect(record.getByText(value)).toBeVisible();
    }
    expect(record.getByRole("link", { name: "课程成果" })).toHaveAttribute("href", "https://example.test/learning");
    expect(record.getByRole("img", { name: "课程证书" })).toHaveAttribute("src", "/media/certificate");
    expect(within(bachelors).queryByRole("link")).not.toBeInTheDocument();
    const source = record.getByText("完成对话工具的课程研究。");
    expect(source).not.toBeVisible();
    fireEvent.click(record.getByText("查看完整原文"));
    expect(source).toBeVisible();
  });

  it("lets the page take over at either end of an unpinned rail and preserves zoom gestures", () => {
    render(<Portfolio />);
    const rail = educationSection().getByRole("list", { name: "教育背景" });
    Object.defineProperties(rail, { clientWidth: { value: 360 }, scrollWidth: { value: 720 } });
    const wheel = (deltaY: number, modifiers: WheelEventInit = {}) =>
      fireEvent.wheel(rail, { deltaY, cancelable: true, ...modifiers });
    expect(wheel(-80)).toBe(true);
    expect(wheel(120, { ctrlKey: true })).toBe(true);
    expect(wheel(10, { deltaX: 90 })).toBe(true);
    expect(rail.scrollLeft).toBe(0);
    expect(wheel(120)).toBe(false);
    expect(rail.scrollLeft).toBe(120);
    expect(wheel(500)).toBe(false);
    expect(rail.scrollLeft).toBe(360);
    expect(wheel(100)).toBe(true);
    expect(wheel(-90)).toBe(false);
    expect(rail.scrollLeft).toBe(270);
  });

  it("uses a confirmed school when the title is empty and exposes each metadata value once", () => {
    render(<Portfolio entries={[{
      ...items[0], title: "", facts: [
        { key: "fact1", label: "学校", value: "合成师范学院" },
        { key: "fact2", label: "学历", value: "硕士" },
        { key: "fact3", label: "专业", value: "工业设计" },
        { key: "fact4", label: "起止时间", value: "2024.09–2026.06" },
        { key: "laboratory", label: "实验室", value: "交互实验室" }
      ]
    }]} />);
    const record = within(educationSection().getByRole("article"));
    expect(record.getByRole("heading", { level: 3, name: "合成师范学院" })).toBeVisible();
    for (const value of ["合成师范学院", "硕士", "工业设计", "2024.09–2026.06", "交互实验室"]) {
      expect(record.getByText(value)).toBeVisible();
    }
  });

  it("preserves a composite title, keeps a text-only record useful and omits duplicate source text", () => {
    const title = "明川大学 ｜ 工程硕士 · 产品设计";
    const details = "课程实践从 2024 年开始。";
    render(<Portfolio entries={[{ ...items[1], title, details, sourceText: details }]} />);
    const record = within(educationSection().getByRole("article"));
    expect(record.getByRole("heading", { level: 3, name: title })).toBeVisible();
    expect(record.getByText(details)).toBeVisible();
    expect(record.queryByText("查看完整原文")).not.toBeInTheDocument();
    expect(record.queryByText("2024")).not.toBeInTheDocument();
  });

  it("renders a single bachelor's degree as a standalone record with all its evidence", () => {
    render(<Portfolio entries={[{
      ...items[1], facts: [
        { key: "degree", label: "学历", value: "本科" }, { key: "major", label: "专业", value: "数字媒体" },
        { key: "dateRange", label: "在校时间", value: "2020 — 2024" }
      ],
      supplement: { text: "完成毕业作品", links: [], images: [{ imageId: "exhibit", caption: "毕业展" }] }
    }]} />);
    const section = screen.getByRole("region", { name: "教育背景" });
    expect(section).toHaveAttribute("data-layout", "single");
    const record = within(section).getByRole("article");
    expect(record.parentElement).toBe(section);
    expect(within(record).getByRole("heading", { name: "知行理工大学" })).toBeVisible();
    for (const value of ["本科", "数字媒体", "2020 — 2024", "软件工程实践", "完成毕业作品"]) {
      expect(within(record).getByText(value)).toBeVisible();
    }
    expect(within(record).getByRole("img", { name: "毕业展" })).toHaveAttribute("src", "/media/exhibit");
  });

  it("updates record order and hides an education section with no visible content", () => {
    const { rerender } = render(<Portfolio />);
    rerender(<Portfolio entries={[{ ...items[1], order: 0 }, { ...items[0], order: 1 }]} />);
    expect(educationSection().getAllByRole("heading", { level: 3 }).map(heading => heading.textContent)).toEqual(["知行理工大学", "明川大学"]);
    rerender(<Portfolio entries={[{ ...items[1], details: "" }]} />);
    const section = screen.getByRole("region", { name: "教育背景" });
    const record = within(section).getByRole("article");
    expect(record.parentElement).toBe(section);
    expect(record).toHaveTextContent(/^知行理工大学$/);
    expect(section.querySelector("ol, dl, .cyber-education-body, details, button")).toBeNull();
    rerender(<Portfolio entries={[{ ...items[1], title: "", details: "" }]} />);
    expect(screen.queryByRole("region", { name: "教育背景" })).not.toBeInTheDocument();
  });
});
