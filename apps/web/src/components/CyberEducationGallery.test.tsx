import { StrictMode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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

describe("赛博教育档案", () => {
  it("keeps confirmed order and exposes both covers while only the selected record is readable", () => {
    render(<Portfolio entries={[items[1], items[0]]} />);
    const region = within(screen.getByRole("region", { name: "教育背景" }));
    expect(region.getAllByRole("button", { name: /查看学历档案/ }).map(button => button.textContent)).toEqual([
      expect.stringContaining("明川大学"), expect.stringContaining("知行理工大学")
    ]);
    expect(region.getByRole("button", { name: "查看学历档案：明川大学" })).toHaveAttribute("aria-pressed", "true");
    expect(region.getByRole("region", { name: "明川大学学习记录" })).toBeVisible();
    expect(region.queryByRole("region", { name: "知行理工大学学习记录" })).not.toBeInTheDocument();
  });

  it("switches cards with bounded previous and next controls", () => {
    render(<Portfolio />);
    expect(screen.getByRole("button", { name: "上一条学历" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "下一条学历" }));
    expect(screen.getByRole("button", { name: "查看学历档案：知行理工大学" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("region", { name: "知行理工大学学习记录" })).toHaveTextContent("软件工程实践");
    expect(screen.getByRole("button", { name: "下一条学历" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "上一条学历" }));
    expect(screen.getByRole("button", { name: "查看学历档案：明川大学" })).toHaveAttribute("aria-pressed", "true");
  });

  it("supports arrow and endpoint keys on covers without hijacking detail controls", () => {
    render(<Portfolio />);
    const first = screen.getByRole("button", { name: "查看学历档案：明川大学" });
    fireEvent.keyDown(first, { key: "End" });
    const last = screen.getByRole("button", { name: "查看学历档案：知行理工大学" });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "ArrowLeft" });
    expect(first).toHaveFocus();
    const details = screen.getByText("查看完整原文");
    fireEvent.keyDown(details, { key: "ArrowRight" });
    expect(first).toHaveAttribute("aria-pressed", "true");
  });

  it("moves relative to the focused cover when focus differs from the selection", () => {
    render(<Portfolio entries={[...items, { ...items[1], itemId: "third", order: 2, title: "远山学院" }]} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "查看学历档案：远山学院" }), { key: "ArrowLeft" });
    expect(screen.getByRole("button", { name: "查看学历档案：知行理工大学" })).toHaveAttribute("aria-pressed", "true");
  });

  it("retains full text, metadata and supplemental assets on the right record", () => {
    render(<Portfolio />);
    const record = within(screen.getByRole("region", { name: "明川大学学习记录" }));
    expect(record.getByText("自然语言处理 人机交互研究")).toBeVisible();
    expect(record.getByText("理学硕士")).toBeVisible();
    expect(record.getByRole("link", { name: "课程成果" })).toHaveAttribute("href", "https://example.test/learning");
    expect(record.getByRole("img", { name: "课程证书" })).toHaveAttribute("src", "/media/certificate");
    fireEvent.click(record.getByText("查看完整原文"));
    expect(record.getByText("完成对话工具的课程研究。")).toBeVisible();
  });

  it("renders sparse and single entries without invented academic data or unusable navigation", () => {
    render(<Portfolio entries={[{ ...items[1], title: "", facts: [{ key: "school", label: "学校", value: "示例学院" }] }]} />);
    expect(screen.getByRole("button", { name: "查看学历档案：示例学院" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "下一条学历" })).not.toBeInTheDocument();
    expect(screen.queryByText(/MSc\.|BEng\.|2024/)).not.toBeInTheDocument();
  });

  it("realigns a selected record after its position changes during editing", () => {
    const { rerender, container } = render(<Portfolio />);
    const rail = container.querySelector(".cyber-education-rail") as HTMLDivElement;
    Object.defineProperties(rail, { scrollWidth: { value: 1800 }, clientWidth: { value: 500 } });
    const scrollTo = vi.fn();
    rail.scrollTo = scrollTo;
    fireEvent.click(screen.getByRole("button", { name: "查看学历档案：知行理工大学" }));
    scrollTo.mockClear();
    rerender(<Portfolio entries={[{ ...items[1], order: 0 }, { ...items[0], order: 1 }]} />);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("tracks the selected item by ID after reorder and falls back after deletion", () => {
    const { rerender } = render(<Portfolio />);
    fireEvent.click(screen.getByRole("button", { name: "查看学历档案：知行理工大学" }));
    rerender(<Portfolio entries={[{ ...items[1], order: 0 }, { ...items[0], order: 1 }]} />);
    expect(screen.getByRole("button", { name: "查看学历档案：知行理工大学" })).toHaveAttribute("aria-pressed", "true");
    rerender(<Portfolio entries={[items[0]]} />);
    expect(screen.getByRole("button", { name: "查看学历档案：明川大学" })).toHaveAttribute("aria-pressed", "true");
    rerender(<Portfolio entries={[]} />);
    expect(screen.queryByRole("region", { name: "教育背景" })).not.toBeInTheDocument();
  });
});
