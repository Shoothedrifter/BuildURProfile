"use client";

import { useId } from "react";
import type { ReactNode } from "react";
import { ProofButton } from "./BuilderChrome";
import type { SuggestionAction, SuggestionState } from "../lib/resumeSuggestion";

// 条目内的「AI 建议」卡（editor.html .suggest）：包住「内容」输入框。三态共用同一容器结构——
// 头部一行、内容框、按钮行、可选提示——只换文案与按钮，用户在内容框里输入时布局不跳动。
// 状态行不加 role="status"：底栏摘要已占用页面唯一的 status 角色，现有测试按单数查询它。
export function SuggestionCard({ state, canUndo, blocker, lengthy, onAction, children }: {
  state: Exclude<SuggestionState, "hidden">;
  // 已改用原文时，本页是否有撤销点
  canUndo: boolean;
  blocker: "private-value" | null;
  lengthy: boolean;
  onAction: (action: SuggestionAction) => void;
  children: ReactNode;
}) {
  const noteId = useId();
  // 提示按优先级只出一条：禁用原因优先于长文提醒
  const note = blocker === "private-value" ? "原文包含未勾选的字段，请先在详情原文中删改。"
    : lengthy ? "原文较长，部分风格会折叠或撑高卡片。" : "";
  // 未决定与内容已确认都提供「用原文」：前者叫保留原文，后者叫改用原文
  const useSource = state !== "source" && <ProofButton variant="secondary" className="proof-button--sm"
    disabled={blocker !== null} aria-describedby={note ? noteId : undefined}
    onClick={() => onAction("useSource")}>{state === "undecided" ? "保留原文" : "改用原文"}</ProofButton>;
  const showUndo = state === "accepted" || (state === "source" && canUndo);
  return <div className="proof-suggest" data-state={state}>
    {state === "undecided"
      ? <div className="proof-suggest-head">
          <span className="proof-module-badge" data-state="ai">AI 建议</span>
          <p>AI 根据原文整理的要点，数字已对照原文核对。</p>
        </div>
      : <p className="proof-suggest-status">
          {state === "accepted" ? "✓ 内容已确认" : "✓ 已改用原文，作品集将直接展示这段内容"}</p>}
    {children}
    <div className="proof-suggest-ops">
      {state === "undecided" && <ProofButton variant="primary" className="proof-button--sm"
        onClick={() => onAction("accept")}>接受建议</ProofButton>}
      {useSource}
      {showUndo && <ProofButton variant="quiet" className="proof-button--sm"
        onClick={() => onAction(state === "accepted" ? "undoAccept" : "undoUseSource")}>撤销</ProofButton>}
    </div>
    {note && <p className="proof-suggest-note" id={noteId}>{note}</p>}
  </div>;
}
