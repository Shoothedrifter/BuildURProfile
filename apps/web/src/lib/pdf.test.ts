import { describe, expect, it } from "vitest";
import { normalizePdfTextItems } from "./pdf";

describe("normalizePdfTextItems", () => {
  const at = (str: string, x: number, y: number, width: number) => ({
    str, hasEOL: true, transform: [10, 0, 0, 10, x, y], width
  });

  it("reads a sidebar before the main column while keeping a spanning header first", () => {
    const text = normalizePdfTextItems([
      at("林青 — 前端开发工程师求职简历，包含个人经历、专业能力与项目成果", 30, 800, 520),
      at("项目经历", 240, 740, 60),
      at("项目甲", 240, 710, 50),
      at("完成测试系统。", 240, 500, 200),
      at("林青", 70, 600, 20),
      at("个人信息 PERSONAL INFO", 30, 560, 160),
      at("sample@example.test", 30, 530, 150)
    ], 600);
    expect(text).toBe("林青 — 前端开发工程师求职简历，包含个人经历、专业能力与项目成果\n林青\n个人信息 PERSONAL INFO\nsample@example.test\n项目经历\n项目甲\n完成测试系统。");
  });

  it("joins nearby label and value baselines inside their own column", () => {
    const text = normalizePdfTextItems([
      at("项目经历", 240, 700, 60),
      at("项目甲", 240, 670, 50),
      at("完成测试系统。", 240, 650, 200),
      at("林青", 70, 700, 20),
      at("个人信息", 30, 670, 60),
      at("手 机：", 30, 640, 430),
      at("13924681357", 90, 640.6, 80)
    ], 600);
    expect(text).toBe("林青\n个人信息\n手 机： 13924681357\n项目经历\n项目甲\n完成测试系统。");
  });

  it("keeps right-aligned dates with their single-column entries", () => {
    const text = normalizePdfTextItems([
      at("示例公司甲", 30, 700, 80), at("2024.01", 490, 700, 60),
      at("示例公司乙", 30, 650, 80), at("2025.01", 490, 650, 60),
      at("示例公司丙", 30, 600, 80), at("2026.01", 490, 600, 60)
    ], 600);
    expect(text).toBe("示例公司甲 2024.01\n示例公司乙 2025.01\n示例公司丙 2026.01");
  });

  it("keeps indented single-column body paragraphs under their own headings", () => {
    const text = normalizePdfTextItems([
      at("教育背景", 30, 700, 40), at("示例大学 本科", 98, 675, 90),
      at("项目经历", 30, 640, 40), at("开发测试系统", 98, 615, 90),
      at("工作经历", 30, 580, 40), at("负责接口开发", 98, 555, 90)
    ], 600);
    expect(text).toBe("教育背景\n示例大学 本科\n项目经历\n开发测试系统\n工作经历\n负责接口开发");
  });

  it("keeps complete right-aligned date ranges with each single-column project", () => {
    const text = normalizePdfTextItems([
      at("示例项目甲", 30, 700, 80), at("2024.01 - 2024.06", 418, 700, 104),
      at("示例项目乙", 30, 650, 80), at("2025.01 - 2025.06", 418, 650, 104),
      at("示例项目丙", 30, 600, 80), at("2026.01 - 2026.06", 418, 600, 104)
    ], 600);
    expect(text).toBe("示例项目甲 2024.01 - 2024.06\n示例项目乙 2025.01 - 2025.06\n示例项目丙 2026.01 - 2026.06");
  });

  it("reads both columns above a centered spanning paragraph before continuing below it", () => {
    const text = normalizePdfTextItems([
      at("左栏上方第一行", 30, 760, 70), at("左栏上方第二行", 30, 720, 70),
      at("右栏上方第一行", 260, 760, 70), at("右栏上方第二行", 260, 720, 70),
      at("以下为作品展示与资格说明，供读者查看项目背景及全部证明", 180, 660, 240),
      at("左栏下方第一行", 30, 600, 70), at("左栏下方第二行", 30, 560, 70),
      at("右栏下方第一行", 260, 600, 70), at("右栏下方第二行", 260, 560, 70)
    ], 600);
    expect(text).toBe("左栏上方第一行\n左栏上方第二行\n右栏上方第一行\n右栏上方第二行\n以下为作品展示与资格说明，供读者查看项目背景及全部证明\n左栏下方第一行\n左栏下方第二行\n右栏下方第一行\n右栏下方第二行");
  });

  it("preserves PDF.js line endings and removes repeated intra-line whitespace", () => {
    const text = normalizePdfTextItems([
      { str: "Senior ", hasEOL: false },
      { str: "  Engineer", hasEOL: true },
      { str: "React\t TypeScript\u00a0", hasEOL: true },
      { str: "项目", hasEOL: false },
      { str: "：搜索系统", hasEOL: false }
    ]);

    expect(text).toBe("Senior Engineer\nReact TypeScript\n项目：搜索系统");
  });

  it("ignores marked content and blank lines without dropping neighboring text", () => {
    const text = normalizePdfTextItems([
      { type: "beginMarkedContent" },
      { str: "  ", hasEOL: true },
      { str: "教育", hasEOL: true },
      { type: "endMarkedContent" },
      { str: "硕士", hasEOL: true }
    ]);

    expect(text).toBe("教育\n硕士");
  });

  it("uses page positions when PDF drawing order puts headings before their content", () => {
    const at = (str: string, x: number, y: number) => ({
      str,
      hasEOL: true,
      transform: [1, 0, 0, 1, x, y]
    });
    const text = normalizePdfTextItems([
      at("教育背景", 67, 673),
      at("项目实践", 67, 452),
      at("GPA：4.04 / 5", 45, 650),
      at("基于物联网的系统", 40, 421)
    ]);

    expect(text).toBe("教育背景\nGPA：4.04 / 5\n项目实践\n基于物联网的系统");
  });
});
