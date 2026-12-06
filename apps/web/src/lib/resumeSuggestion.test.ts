import { describe, expect, it } from "vitest";
import fixture from "../../../../packages/contracts/fixtures/resume-draft.v1.json";
import { normalizeResumeDraft, projectConfirmedResume } from "../../../../packages/contracts/src/resume-draft";
import type { ResumeDraftItemV2, ResumeModuleKind } from "../../../../packages/contracts/src/resume-draft";
import { isLengthySource, suggestionState, useSourceBlocker } from "./resumeSuggestion";

const SOURCE = "Urban Commute Service (2022.03 - 2022.12)\nFrom user interviews to interactive prototypes.";
// 最小的 Agent 条目：带原文、未编辑过
const agentItem = (patch: Partial<ResumeDraftItemV2> = {}): ResumeDraftItemV2 => ({
  itemId: "proj-1", order: 0, title: "城市通勤服务", details: "从用户访谈到交互原型：负责研究计划与可用性测试",
  facts: [], sourceBlockIds: [], confidence: 1, segmentationConfidence: 1, needsReview: false, included: true,
  origin: "agent", sourceText: SOURCE, editedFields: [], ...patch
});

describe("suggestionState", () => {
  it("leaves an untouched agent entry with source text undecided", () => {
    expect(suggestionState(agentItem(), "projects")).toBe("undecided");
  });

  it.each([
    ["基本信息模块", agentItem(), "basicInfo"],
    ["求职意向模块", agentItem(), "jobIntent"],
    ["用户手动添加的条目", agentItem({ origin: "user" }), "projects"],
    ["没有原文", Object.assign(agentItem(), { sourceText: undefined }), "projects"],
    ["原文只有空白", agentItem({ sourceText: " \n " }), "projects"],
    ["内容与原文天生相同且未编辑", agentItem({ details: `  ${SOURCE}  ` }), "projects"]
  ] as [string, ResumeDraftItemV2, ResumeModuleKind][])("hides the card for %s", (_label, item, kind) => {
    expect(suggestionState(item, kind)).toBe("hidden");
  });

  it("reports source in use only when the content equals the source and was edited", () => {
    expect(suggestionState(agentItem({ details: SOURCE, editedFields: ["details"] }), "projects")).toBe("source");
  });

  it("treats an entry whose content was edited as confirmed, other edits do not count", () => {
    expect(suggestionState(agentItem({ editedFields: ["details"] }), "projects")).toBe("accepted");
    expect(suggestionState(agentItem({ editedFields: ["fact:custom-phone"] }), "projects")).toBe("undecided");
  });

  it("reads a legacy entry without editedFields as undecided", () => {
    expect(suggestionState({ ...agentItem(), editedFields: undefined } as never, "projects")).toBe("undecided");
  });
});

describe("useSourceBlocker", () => {
  const withPhone = (included: boolean) => agentItem({ sourceText: "联系方式 13800000000",
    facts: [{ key: "custom-phone", label: "电话", value: "13800000000", included }] });

  it("blocks source text that carries an unchecked field value", () => {
    expect(useSourceBlocker(withPhone(false))).toBe("private-value");
  });

  it("allows source text once the field is checked", () => {
    expect(useSourceBlocker(withPhone(true))).toBeNull();
  });

  it("allows source text when the unchecked value is empty or absent from it", () => {
    expect(useSourceBlocker(agentItem({ facts: [{ key: "custom-k", label: "字段", value: "", included: false }] }))).toBeNull();
    expect(useSourceBlocker(agentItem({ facts: [{ key: "custom-k", label: "字段", value: "不在原文里的值", included: false }] }))).toBeNull();
  });

  it("agrees with the projector on which source text is unsafe to show", () => {
    const draft = normalizeResumeDraft(fixture);
    const item: ResumeDraftItemV2 = { ...structuredClone(draft.sections[0].items[0]), itemId: "proj-1", order: 0, title: "项目",
      details: "联系方式 13800000000", sourceText: "联系方式 13800000000",
      facts: [{ key: "custom-phone", label: "电话", value: "13800000000", included: false }] };
    const withItem = (entry: ResumeDraftItemV2) => ({ ...draft, sections: draft.sections.map((section) =>
      section.kind === "projects" ? { ...section, visible: true, items: [entry] } : section) });
    expect(useSourceBlocker(item)).toBe("private-value");
    expect(() => projectConfirmedResume(withItem(item))).toThrow("详情原文包含未勾选字段");
    // 值不在原文里：判定放行，投影也不会因「未勾选字段」清空内容或报错
    const clean = { ...item, details: "整理后的要点", sourceText: "整理后的要点" };
    expect(useSourceBlocker(clean)).toBeNull();
    expect(() => projectConfirmedResume(withItem(clean))).not.toThrow(/未勾选字段/);
  });
});

describe("isLengthySource", () => {
  it("flags source text longer than the pixel template folds", () => {
    expect(isLengthySource("字".repeat(480))).toBe(false);
    expect(isLengthySource("字".repeat(481))).toBe(true);
    expect(isLengthySource(Array(6).fill("行").join("\n"))).toBe(false);
    expect(isLengthySource(Array(7).fill("行").join("\n"))).toBe(true);
  });

  it("counts CRLF line breaks as lines", () => {
    expect(isLengthySource(Array(7).fill("行").join("\r\n"))).toBe(true);
  });
});
