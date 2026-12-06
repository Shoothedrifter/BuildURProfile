import type { ResumeDraftItemV2, ResumeModuleKind } from "../../../../packages/contracts/src/resume-draft";

export type SuggestionState = "hidden" | "undecided" | "accepted" | "source";
// accept / useSource：未决定与内容已确认态的主、次按钮；undoAccept：内容已确认态的撤销；undoUseSource：已改用原文态的撤销
export type SuggestionAction = "accept" | "useSource" | "undoAccept" | "undoUseSource";

// 与像素模板折叠正文同阈值（PixelWorldPage.tsx 的 long 判定）
const LENGTHY_CHARS = 480;
const LENGTHY_LINES = 6;

// 四态全部由草稿现有字段派生，条件自上而下取第一条命中；页面读草稿不归一化，editedFields 可能缺失
export function suggestionState(item: ResumeDraftItemV2, kind: ResumeModuleKind): SuggestionState {
  const source = (item.sourceText ?? "").trim();
  const marked = (item.editedFields ?? []).includes("details");
  const same = source !== "" && item.details.trim() === source;
  if (kind === "basicInfo" || kind === "jobIntent" || item.origin !== "agent" || !source || (same && !marked)) return "hidden";
  if (same) return "source";
  return marked ? "accepted" : "undecided";
}

// 与 projectConfirmedResume 的投影校验同口径：未勾选且非空的字段值出现在原文里，内容就会被静默清空
export function useSourceBlocker(item: ResumeDraftItemV2): "private-value" | null {
  const source = item.sourceText ?? "";
  return item.facts.some((fact) => !fact.included && fact.value && source.includes(fact.value)) ? "private-value" : null;
}

export function isLengthySource(sourceText: string): boolean {
  return [...sourceText].length > LENGTHY_CHARS || sourceText.split(/\r?\n/).length > LENGTHY_LINES;
}
