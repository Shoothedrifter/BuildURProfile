import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CSSProperties } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  PREVIEW_COLUMN_MIN_WIDTH, RESULT_INSPECTOR_MIN_WIDTH, RESULT_INSPECTOR_WIDTH_KEY, EDITOR_COLUMN_MIN_WIDTH,
  SOURCE_PANEL_MIN_WIDTH, SOURCE_PANEL_WIDTH_KEY, ResultInspectorResizer, SourceColumnResizer,
  useResultInspectorWidth, useSourcePanelWidth
} from "./SourceColumnResizer";

// jsdom 没有布局：右栏右缘钉在容器右侧，宽度跟随布局上的 --proof-source-width（未设置时取默认 320），
// 左缘随宽度左移，中栏同步让出这部分并固定在左侧，两栏间距 24px。
// 可调上限 = 右栏当前宽度 + 中栏能让出的宽度：两栏共享同一段总宽，栏间距不占这份额度
const PANEL_LEFT = 1024, PANEL_DEFAULT = 320, EDITOR_LEFT = 200, EDITOR_DEFAULT = 800;
const GAP = PANEL_LEFT - EDITOR_LEFT - EDITOR_DEFAULT;
const MAX_WIDTH = PANEL_DEFAULT + EDITOR_DEFAULT - EDITOR_COLUMN_MIN_WIDTH;
function panelWidthOf(element: HTMLElement) {
  const px = parseFloat(element.closest<HTMLElement>(".proof-confirm-layout")?.style.getPropertyValue("--proof-source-width") ?? "");
  return px > 0 ? px : PANEL_DEFAULT;
}
function fakeLayout() {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const panelWidth = panelWidthOf(this);
    const editorWidth = EDITOR_DEFAULT + PANEL_DEFAULT - panelWidth;
    const isPanel = this.classList.contains("proof-pdf-panel");
    const left = isPanel ? EDITOR_LEFT + editorWidth + GAP : EDITOR_LEFT;
    const width = isPanel ? panelWidth : editorWidth;
    return { left, right: left + width, width, top: 0, bottom: 600, height: 600, x: left, y: 0 } as DOMRect;
  });
}

// jsdom 没实现指针捕获；浏览器靠它在指针划过 PDF iframe 时仍把事件交给分割条
const setPointerCapture = vi.fn();
beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(Element.prototype, "setPointerCapture", { configurable: true, value: setPointerCapture });
  setPointerCapture.mockReset();
});
afterEach(() => vi.restoreAllMocks());

// 与编辑页相同的接线：hook 给出宽度写进布局变量，分割条挂在原文面板上，面板紧跟在中栏之后
function Harness({ onResize }: { onResize?: (width: number) => void } = {}) {
  const [width, setWidth] = useSourcePanelWidth();
  const change = (next: number) => { onResize?.(next); setWidth(next); };
  return <div className="proof-confirm-layout" data-testid="layout"
    style={width === null ? undefined : { "--proof-source-width": `${width}px` } as CSSProperties}>
    <div className="proof-editor-column">编辑区</div>
    <aside className="proof-pdf-panel" id="source-panel" aria-label="原 PDF 预览">
      <SourceColumnResizer value={width} onChange={change} controls="source-panel" />
    </aside>
  </div>;
}
const splitter = () => screen.getByRole("separator", { name: "调整原文面板宽度" });
const layoutWidth = () => screen.getByTestId("layout").style.getPropertyValue("--proof-source-width");

it("lives on the source panel as a focusable vertical splitter", () => {
  render(<Harness />);
  const handle = splitter();
  const panel = screen.getByRole("complementary", { name: "原 PDF 预览" });
  expect(panel).toContainElement(handle);
  expect(panel.previousElementSibling).toHaveClass("proof-editor-column");
  expect(handle).toHaveAttribute("aria-orientation", "vertical");
  expect(handle).toHaveAttribute("aria-controls", panel.id);
  expect(handle.tabIndex).toBe(0);
});

it("ArrowRight narrows the source panel and ArrowLeft widens it by 16px", () => {
  fakeLayout();
  render(<Harness />);
  fireEvent.keyDown(splitter(), { key: "ArrowRight" });
  expect(layoutWidth()).toBe("304px");
  expect(splitter()).toHaveAttribute("aria-valuenow", "304");
  fireEvent.keyDown(splitter(), { key: "ArrowLeft" });
  expect(layoutWidth()).toBe("320px");
});

it("keeps the source panel readable and never starves the editor column", () => {
  fakeLayout();
  render(<Harness />);
  for (let step = 0; step < 8; step++) fireEvent.keyDown(splitter(), { key: "ArrowRight" });
  expect(layoutWidth()).toBe(`${SOURCE_PANEL_MIN_WIDTH}px`);
  for (let step = 0; step < 40; step++) fireEvent.keyDown(splitter(), { key: "ArrowLeft" });
  expect(layoutWidth()).toBe(`${MAX_WIDTH}px`);
});

it("follows the pointer while dragging and commits the final width once on release", () => {
  fakeLayout();
  const onResize = vi.fn();
  render(<Harness onResize={onResize} />);
  const layout = screen.getByTestId("layout");
  fireEvent.pointerDown(splitter(), { pointerId: 7, clientX: PANEL_LEFT, clientY: 300 });
  expect(setPointerCapture).toHaveBeenCalledWith(7);
  expect(layout).toHaveAttribute("data-resizing", "true");
  fireEvent.pointerMove(splitter(), { pointerId: 7, clientX: PANEL_LEFT - 160, clientY: 300 });
  expect(layoutWidth()).toBe("480px");
  // 拖动过程只改布局，不逐帧提交：宽度记录与回调都留到松手
  expect(localStorage.getItem(SOURCE_PANEL_WIDTH_KEY)).toBeNull();
  fireEvent.pointerMove(splitter(), { pointerId: 7, clientX: 100, clientY: 300 });
  expect(layoutWidth()).toBe(`${MAX_WIDTH}px`);
  expect(splitter()).toHaveAttribute("aria-valuenow", String(MAX_WIDTH));
  expect(onResize).not.toHaveBeenCalled();
  fireEvent.pointerUp(splitter(), { pointerId: 7, clientX: 100, clientY: 300 });
  expect(layout).not.toHaveAttribute("data-resizing");
  expect(onResize).toHaveBeenCalledExactlyOnceWith(MAX_WIDTH);
  expect(localStorage.getItem(SOURCE_PANEL_WIDTH_KEY)).toBe(String(MAX_WIDTH));
});

it("ignores pointer moves from a different pointer during a drag", () => {
  fakeLayout();
  render(<Harness />);
  fireEvent.pointerDown(splitter(), { pointerId: 7, clientX: PANEL_LEFT, clientY: 300 });
  fireEvent.pointerMove(splitter(), { pointerId: 9, clientX: PANEL_LEFT - 160, clientY: 300 });
  expect(layoutWidth()).toBe("");
});

it("restores the width remembered by an earlier visit", async () => {
  localStorage.setItem(SOURCE_PANEL_WIDTH_KEY, "480");
  render(<Harness />);
  await waitFor(() => expect(layoutWidth()).toBe("480px"));
  expect(splitter()).toHaveAttribute("aria-valuenow", "480");
});

it.each(["", "abc", "12", "Infinity"])("falls back to the default width when the remembered value %j is unusable", (stored) => {
  localStorage.setItem(SOURCE_PANEL_WIDTH_KEY, stored);
  render(<Harness />);
  expect(layoutWidth()).toBe("");
  expect(splitter()).not.toHaveAttribute("aria-valuenow");
});

// 结果页几何：布局 1520 宽，预览列 1120 在左，编辑面板默认 380 贴右缘，间距 20px
const INSPECTOR_LEFT = 1140, INSPECTOR_DEFAULT = 380, PREVIEW_DEFAULT = 1120;
const INSPECTOR_MAX = INSPECTOR_DEFAULT + PREVIEW_DEFAULT - PREVIEW_COLUMN_MIN_WIDTH;
function inspectorWidthOf(element: HTMLElement) {
  const px = parseFloat(element.closest<HTMLElement>(".proof-result-layout")?.style.getPropertyValue("--proof-inspector-width") ?? "");
  return px > 0 ? px : INSPECTOR_DEFAULT;
}
function fakeResultLayout() {
  return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const panelWidth = inspectorWidthOf(this);
    const isInspector = this.classList.contains("result-inspector");
    const left = isInspector ? INSPECTOR_LEFT + INSPECTOR_DEFAULT - panelWidth : 0;
    const width = isInspector ? panelWidth : PREVIEW_DEFAULT + INSPECTOR_DEFAULT - panelWidth;
    return { left, right: left + width, width, top: 0, bottom: 600, height: 600, x: left, y: 0 } as DOMRect;
  });
}

// 与结果页相同的接线：布局是 .proof-result-layout，预览列在前，编辑面板紧跟其后
function InspectorHarness() {
  const [width, setWidth] = useResultInspectorWidth();
  return <div className="proof-result-layout" data-testid="layout"
    style={width === null ? undefined : { "--proof-inspector-width": `${width}px` } as CSSProperties}>
    <div className="proof-preview-column">预览</div>
    <aside className="result-inspector" id="inspector" aria-label="作品集编辑">
      <ResultInspectorResizer value={width} onChange={setWidth} controls="inspector" />
    </aside>
  </div>;
}
const inspectorSplitter = () => screen.getByRole("separator", { name: "调整编辑面板宽度" });
const inspectorLayoutWidth = () => screen.getByTestId("layout").style.getPropertyValue("--proof-inspector-width");

it("restores the result page panel width without borrowing the editor's remembered width", async () => {
  localStorage.setItem(SOURCE_PANEL_WIDTH_KEY, "480");
  localStorage.setItem(RESULT_INSPECTOR_WIDTH_KEY, "460");
  render(<InspectorHarness />);
  const handle = inspectorSplitter();
  expect(handle).toHaveAttribute("aria-controls", "inspector");
  expect(handle).toHaveAttribute("aria-valuemin", String(RESULT_INSPECTOR_MIN_WIDTH));
  await waitFor(() => expect(inspectorLayoutWidth()).toBe("460px"));
  expect(handle).toHaveAttribute("aria-valuenow", "460");
  expect(localStorage.getItem(SOURCE_PANEL_WIDTH_KEY)).toBe("480");
});

it("ArrowLeft widens the result page editing panel and ArrowRight narrows it by 16px", () => {
  fakeResultLayout();
  render(<InspectorHarness />);
  fireEvent.keyDown(inspectorSplitter(), { key: "ArrowLeft" });
  expect(inspectorLayoutWidth()).toBe("396px");
  expect(inspectorSplitter()).toHaveAttribute("aria-valuenow", "396");
  fireEvent.keyDown(inspectorSplitter(), { key: "ArrowRight" });
  expect(inspectorLayoutWidth()).toBe("380px");
});

it("keeps the editing panel wide enough for its form and the preview wide enough to read", () => {
  fakeResultLayout();
  render(<InspectorHarness />);
  for (let step = 0; step < 6; step++) fireEvent.keyDown(inspectorSplitter(), { key: "ArrowRight" });
  expect(inspectorLayoutWidth()).toBe(`${RESULT_INSPECTOR_MIN_WIDTH}px`);
  for (let step = 0; step < 60; step++) fireEvent.keyDown(inspectorSplitter(), { key: "ArrowLeft" });
  expect(inspectorLayoutWidth()).toBe(`${INSPECTOR_MAX}px`);
});

it("commits a dragged editing panel width once on release", () => {
  fakeResultLayout();
  render(<InspectorHarness />);
  fireEvent.pointerDown(inspectorSplitter(), { pointerId: 7, clientX: INSPECTOR_LEFT, clientY: 300 });
  expect(screen.getByTestId("layout")).toHaveAttribute("data-resizing", "true");
  fireEvent.pointerMove(inspectorSplitter(), { pointerId: 7, clientX: INSPECTOR_LEFT - 80, clientY: 300 });
  expect(inspectorLayoutWidth()).toBe("460px");
  expect(localStorage.getItem(RESULT_INSPECTOR_WIDTH_KEY)).toBeNull();
  fireEvent.pointerUp(inspectorSplitter(), { pointerId: 7, clientX: INSPECTOR_LEFT - 80, clientY: 300 });
  expect(screen.getByTestId("layout")).not.toHaveAttribute("data-resizing");
  expect(localStorage.getItem(RESULT_INSPECTOR_WIDTH_KEY)).toBe("460");
});

it('announces the actual clamped panel width after a narrower viewport', () => {
  localStorage.setItem(RESULT_INSPECTOR_WIDTH_KEY, '900');
  let panelWidth = 900;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: this.classList.contains('result-inspector') ? panelWidth : 480 } as DOMRect;
  });
  render(<InspectorHarness />);
  fireEvent.focus(inspectorSplitter());
  expect(inspectorSplitter()).toHaveAttribute('aria-valuenow', '900');
  panelWidth = 460;
  fireEvent(window, new Event('resize'));
  expect(inspectorSplitter()).toHaveAttribute('aria-valuemax', '460');
  expect(inspectorSplitter()).toHaveAttribute('aria-valuenow', '460');
  fireEvent.keyDown(inspectorSplitter(), { key: 'ArrowRight' });
  expect(inspectorSplitter()).toHaveAttribute('aria-valuenow', '444');
});
