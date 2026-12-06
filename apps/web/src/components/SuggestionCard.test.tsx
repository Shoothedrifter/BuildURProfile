import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import css from "./workflow-ui.css?raw";
import { SuggestionCard } from "./SuggestionCard";

const base = { canUndo: false, blocker: null, lengthy: false, onAction: vi.fn(),
  children: <textarea aria-label="内容" /> };

it("asks the author to accept or keep the source when undecided", () => {
  render(<SuggestionCard {...base} state="undecided" />);
  const badge = screen.getByText("AI 建议");
  const card = badge.closest(".proof-suggest")!;
  expect(card).toHaveAttribute("data-state", "undecided");
  expect(badge).toHaveClass("proof-module-badge");
  expect(badge).toHaveAttribute("data-state", "ai");
  expect(card).toHaveTextContent("AI 根据原文整理的要点，数字已对照原文核对。");
  expect(screen.getByRole("button", { name: "接受建议" })).toHaveClass("proof-button--primary", "proof-button--sm");
  expect(screen.getByRole("button", { name: "保留原文" })).toHaveClass("proof-button--secondary", "proof-button--sm");
  expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
  // 内容框夹在头部与按钮行之间：三态切换只换文案，输入时布局不跳
  const content = screen.getByLabelText("内容");
  const following = Node.DOCUMENT_POSITION_FOLLOWING;
  expect(badge.compareDocumentPosition(content) & following).toBeTruthy();
  expect(content.compareDocumentPosition(screen.getByRole("button", { name: "接受建议" })) & following).toBeTruthy();
});

it("offers the source and an undo once the content is confirmed", () => {
  render(<SuggestionCard {...base} state="accepted" />);
  expect(screen.getByText("✓ 内容已确认")).toHaveClass("proof-suggest-status");
  expect(screen.getByRole("button", { name: "改用原文" })).toHaveClass("proof-button--secondary", "proof-button--sm");
  expect(screen.getByRole("button", { name: "撤销" })).toHaveClass("proof-button--quiet", "proof-button--sm");
  expect(screen.queryByRole("button", { name: "接受建议" })).toBeNull();
});

it("only offers an undo with an undo point when the source is in use", () => {
  const view = render(<SuggestionCard {...base} state="source" />);
  expect(screen.getByText("✓ 已改用原文，作品集将直接展示这段内容")).toHaveClass("proof-suggest-status");
  expect(screen.queryByRole("button")).toBeNull();
  view.unmount();
  render(<SuggestionCard {...base} state="source" canUndo />);
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "撤销" })).toHaveClass("proof-button--quiet", "proof-button--sm");
});

it("disables keeping the source and explains why while an unchecked field value is in it", () => {
  render(<SuggestionCard {...base} state="undecided" blocker="private-value" />);
  const keep = screen.getByRole("button", { name: "保留原文" });
  expect(keep).toBeDisabled();
  expect(keep).toHaveAccessibleDescription("原文包含未勾选的字段，请先在详情原文中删改。");
  expect(screen.getByRole("button", { name: "接受建议" })).toBeEnabled();
});

it("warns about lengthy source text without disabling anything", () => {
  render(<SuggestionCard {...base} state="undecided" lengthy />);
  expect(screen.getByText("原文较长，部分风格会折叠或撑高卡片。")).toHaveClass("proof-suggest-note");
  expect(screen.getByRole("button", { name: "保留原文" })).toBeEnabled();
});

it("forwards each button press as its action", () => {
  const onAction = vi.fn();
  const undecided = render(<SuggestionCard {...base} onAction={onAction} state="undecided" />);
  fireEvent.click(screen.getByRole("button", { name: "接受建议" }));
  fireEvent.click(screen.getByRole("button", { name: "保留原文" }));
  undecided.unmount();
  const accepted = render(<SuggestionCard {...base} onAction={onAction} state="accepted" />);
  fireEvent.click(screen.getByRole("button", { name: "改用原文" }));
  fireEvent.click(screen.getByRole("button", { name: "撤销" }));
  accepted.unmount();
  render(<SuggestionCard {...base} onAction={onAction} state="source" canUndo />);
  fireEvent.click(screen.getByRole("button", { name: "撤销" }));
  expect(onAction.mock.calls).toEqual([["accept"], ["useSource"], ["useSource"], ["undoAccept"], ["undoUseSource"]]);
});

it("styles the card and the AI badge like the design mock", () => {
  expect(css).toMatch(/\.workflow-ui \.proof-suggest \{[^}]*border: 1\.5px dashed var\(--workflow-orange\)/);
  expect(css).toMatch(/\[data-state="ai"\] \{[^}]*background: var\(--proof-accent-soft\);[^}]*color: var\(--workflow-orange\)/);
});
