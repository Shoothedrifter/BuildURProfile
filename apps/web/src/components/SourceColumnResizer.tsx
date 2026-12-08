"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

// 右侧面板的拖拽分割条，编辑页、风格页与结果页共用。它挂在右栏面板上，面板需紧跟在左侧主栏之后：
// 宽度与可调范围都按这两栏量出来，页面之间的差异（名称、范围、记忆键、布局变量）收在预设里

// 编辑页原文面板的最小宽度：PDF 还能读的下限，与样式表默认宽度的下限一致
export const SOURCE_PANEL_MIN_WIDTH = 240;
// 编辑页中间编辑栏的最小宽度：右栏再宽也不能把它挤到这个宽度以下
export const EDITOR_COLUMN_MIN_WIDTH = 360;
// 用户调过的右栏宽度记在本机，键名沿用 buildurprofile: 前缀
export const SOURCE_PANEL_WIDTH_KEY = "buildurprofile:editor-source-panel-width";
// 结果页编辑面板的最小宽度：表单与操作按钮还排得下的下限，与样式表 minmax 的下限一致
export const RESULT_INSPECTOR_MIN_WIDTH = 330;
// 结果页预览列的最小宽度：编辑面板再宽也不能把作品预览挤到这个宽度以下
export const PREVIEW_COLUMN_MIN_WIDTH = 480;
// 结果页编辑面板的宽度与编辑页分开记：两处的默认值和用途不同，不该互相带
export const RESULT_INSPECTOR_WIDTH_KEY = "buildurprofile:result-inspector-width";
export const STYLE_CONTROLS_WIDTH_KEY = "buildurprofile:style-controls-width";
// 方向键每按一次移动的距离
const KEYBOARD_STEP = 16;

// 一套分割条的页面差异
export type ColumnResizerPreset = {
  // 分割条的无障碍名称，说明它调整的是哪块面板
  label: string;
  // 右栏最小宽度
  minWidth: number;
  // 左侧主栏最小宽度：决定右栏的可调上限
  leadingMinWidth: number;
  // 本机记住宽度的键名
  storageKey: string;
  // 写在布局容器上的宽度变量，样式表的栏宽取它
  cssVar: string;
};

const SOURCE_PRESET: ColumnResizerPreset = {
  label: "调整原文面板宽度",
  minWidth: SOURCE_PANEL_MIN_WIDTH,
  leadingMinWidth: EDITOR_COLUMN_MIN_WIDTH,
  storageKey: SOURCE_PANEL_WIDTH_KEY,
  cssVar: "--proof-source-width"
};
const RESULT_INSPECTOR_PRESET: ColumnResizerPreset = {
  label: "调整编辑面板宽度",
  minWidth: RESULT_INSPECTOR_MIN_WIDTH,
  leadingMinWidth: PREVIEW_COLUMN_MIN_WIDTH,
  storageKey: RESULT_INSPECTOR_WIDTH_KEY,
  cssVar: "--proof-inspector-width"
};
const STYLE_CONTROLS_PRESET: ColumnResizerPreset = {
  label: "调整风格设置面板宽度",
  minWidth: 360,
  leadingMinWidth: 360,
  storageKey: STYLE_CONTROLS_WIDTH_KEY,
  cssVar: "--proof-style-controls-width"
};

// 读取本机记住的右栏宽度；缺失、非数字或小于下限都当作没调过
function readStoredWidth(preset: ColumnResizerPreset): number | null {
  try {
    const stored = Number(localStorage.getItem(preset.storageKey));
    return Number.isFinite(stored) && stored >= preset.minWidth ? stored : null;
  } catch {
    return null;
  }
}

// 右栏宽度：null 表示还在用样式表的默认宽度。本机副本在挂载后读取——编辑页三栏要等草稿加载完才渲染，
// 那时宽度已就位，不会先宽后窄地跳
function usePanelWidth(preset: ColumnResizerPreset): [number | null, (width: number) => void] {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => { setWidth(readStoredWidth(preset)); }, [preset]);
  // 落盘放在事件处理器里而不是 effect：拖动中的中间宽度不提交，只有松手的那一次算数
  const change = (next: number) => {
    try { localStorage.setItem(preset.storageKey, String(Math.round(next))); } catch { /* 存不进去（隐私模式等）时仅本次访问生效 */ }
    setWidth(next);
  };
  return [width, change];
}

/** 编辑页原文 PDF 面板的宽度。 */
export function useSourcePanelWidth(): [number | null, (width: number) => void] {
  return usePanelWidth(SOURCE_PRESET);
}

/** 结果页编辑面板的宽度。 */
export function useResultInspectorWidth(): [number | null, (width: number) => void] {
  return usePanelWidth(RESULT_INSPECTOR_PRESET);
}

/** 风格页设置面板的宽度，独立于编辑页与结果页保存。 */
export function useStyleControlsWidth(): [number | null, (width: number) => void] {
  return usePanelWidth(STYLE_CONTROLS_PRESET);
}

type Bounds = { width: number; maxWidth: number };
type Drag = { pointerId: number; startX: number; startWidth: number; maxWidth: number; width: number | null };

const panelOf = (handle: HTMLElement, controls: string) => handle.ownerDocument.getElementById(controls);

// 量一次当前布局：右栏宽度，以及可调上限 = 右栏宽度 + 左栏能让出的宽度（左栏现有宽度减去它的最小宽度）。
// 两栏共享同一段总宽，栏间距不占这份额度
function measure(handle: HTMLElement, controls: string, preset: ColumnResizerPreset): Bounds {
  const panel = panelOf(handle, controls);
  const panelRect = panel?.getBoundingClientRect();
  const leadingRect = panel?.previousElementSibling?.getBoundingClientRect();
  const width = Math.round(panelRect?.width || preset.minWidth);
  const maxWidth = panelRect && leadingRect ? Math.round(width + leadingRect.width - preset.leadingMinWidth) : width;
  return { width, maxWidth: Math.max(maxWidth, width) };
}

const clampWidth = (next: number, preset: ColumnResizerPreset, maxWidth: number) =>
  Math.round(Math.min(Math.max(next, preset.minWidth), maxWidth));

export function ColumnResizer({ value, onChange, controls, preset }: {
  // 右栏当前宽度（px）；null 表示仍在用样式表默认宽度
  value: number | null;
  onChange: (width: number) => void;
  // 右栏面板的 id：分割条按它找到面板与左栏，也供辅助技术建立关联
  controls: string;
  preset: ColumnResizerPreset;
}) {
  const drag = useRef<Drag | null>(null);
  const handle = useRef<HTMLDivElement>(null);
  // 读屏需要数值和值域：聚焦时补量一次布局
  const [measured, setMeasured] = useState<Bounds | null>(null);
  useEffect(() => {
    const resize = () => {
      if (handle.current) setMeasured(measure(handle.current, controls, preset));
    };
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [controls, preset]);

  // 拖动中绕过 React 直接写布局变量：编辑页很重，逐帧重渲染会卡；松手后再交回 state 对齐
  const apply = (handle: HTMLElement, next: number, maxWidth: number) => {
    const width = clampWidth(next, preset, maxWidth);
    panelOf(handle, controls)?.parentElement?.style.setProperty(preset.cssVar, `${width}px`);
    handle.setAttribute("aria-valuenow", String(width));
    return width;
  };
  const layoutOf = (handle: HTMLElement) => panelOf(handle, controls)?.parentElement;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = measure(event.currentTarget, controls, preset);
    setMeasured(bounds);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: bounds.width, maxWidth: bounds.maxWidth, width: null };
    // 捕获指针后划过 PDF iframe 也不会丢事件；布局上的 data-resizing 让样式屏蔽 iframe 与文本选择
    event.currentTarget.setPointerCapture(event.pointerId);
    layoutOf(event.currentTarget)?.setAttribute("data-resizing", "true");
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const session = drag.current;
    if (!session || session.pointerId !== event.pointerId) return;
    session.width = apply(event.currentTarget, session.startWidth - (event.clientX - session.startX), session.maxWidth);
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const session = drag.current;
    if (!session || session.pointerId !== event.pointerId) return;
    drag.current = null;
    layoutOf(event.currentTarget)?.removeAttribute("data-resizing");
    // 只点一下没拖动时不提交：默认宽度继续跟随窗口
    if (session.width !== null) onChange(session.width);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const bounds = measure(event.currentTarget, controls, preset);
    const { width, maxWidth } = bounds;
    setMeasured(bounds);
    // 方向键移动的是分割条本身：向左 = 右栏变宽，向右 = 右栏变窄
    onChange(clampWidth(width + (event.key === "ArrowLeft" ? KEYBOARD_STEP : -KEYBOARD_STEP), preset, maxWidth));
  };

  return <div ref={handle} className="proof-column-resizer" role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label={preset.label} aria-controls={controls}
    aria-valuemin={preset.minWidth} aria-valuemax={measured?.maxWidth}
    aria-valuenow={measured ? clampWidth(value ?? measured.width, preset, measured.maxWidth) : value ?? undefined}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
    onKeyDown={onKeyDown} onFocus={(event) => setMeasured(measure(event.currentTarget, controls, preset))} />;
}

type ResizerProps = {
  // 右栏当前宽度（px）；null 表示仍在用样式表默认宽度
  value: number | null;
  onChange: (width: number) => void;
  // 右栏面板的 id：分割条按它找到面板与左栏，也供辅助技术建立关联
  controls: string;
};

/** 编辑页中栏 / 右栏之间的分割条：调整原文 PDF 面板的宽度。 */
export function SourceColumnResizer(props: ResizerProps) {
  return <ColumnResizer {...props} preset={SOURCE_PRESET} />;
}

/** 结果页预览 / 编辑面板之间的分割条：调整编辑面板的宽度。 */
export function ResultInspectorResizer(props: ResizerProps) {
  return <ColumnResizer {...props} preset={RESULT_INSPECTOR_PRESET} />;
}

export function StyleControlsResizer(props: ResizerProps) {
  return <ColumnResizer {...props} preset={STYLE_CONTROLS_PRESET} />;
}
