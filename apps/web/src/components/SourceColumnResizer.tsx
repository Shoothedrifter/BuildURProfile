"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

// 编辑页三栏里中栏 / 右栏之间的拖拽分割条。它挂在原文面板（右栏）上，面板需紧跟在编辑区（中栏）之后：
// 宽度与可调范围都按这两栏量出来

// 原文面板的最小宽度：PDF 还能读的下限，与样式表默认宽度的下限一致
export const SOURCE_PANEL_MIN_WIDTH = 240;
// 中间编辑栏的最小宽度：右栏再宽也不能把它挤到这个宽度以下
export const EDITOR_COLUMN_MIN_WIDTH = 360;
// 用户调过的右栏宽度记在本机，键名沿用 buildurprofile: 前缀
export const SOURCE_PANEL_WIDTH_KEY = "buildurprofile:editor-source-panel-width";
// 方向键每按一次移动的距离
const KEYBOARD_STEP = 16;

// 读取本机记住的右栏宽度；缺失、非数字或小于可读下限都当作没调过
function readStoredWidth(): number | null {
  try {
    const stored = Number(localStorage.getItem(SOURCE_PANEL_WIDTH_KEY));
    return Number.isFinite(stored) && stored >= SOURCE_PANEL_MIN_WIDTH ? stored : null;
  } catch {
    return null;
  }
}

// 右栏宽度：null 表示还在用样式表的默认宽度。本机副本在挂载后读取——三栏要等草稿加载完才渲染，那时宽度已就位，不会先宽后窄地跳
export function useSourcePanelWidth(): [number | null, (width: number) => void] {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => { setWidth(readStoredWidth()); }, []);
  // 落盘放在事件处理器里而不是 effect：拖动中的中间宽度不提交，只有松手的那一次算数
  const change = (next: number) => {
    try { localStorage.setItem(SOURCE_PANEL_WIDTH_KEY, String(Math.round(next))); } catch { /* 存不进去（隐私模式等）时仅本次访问生效 */ }
    setWidth(next);
  };
  return [width, change];
}

type Bounds = { width: number; maxWidth: number };
type Drag = { pointerId: number; startX: number; startWidth: number; maxWidth: number; width: number | null };

const panelOf = (handle: HTMLElement, controls: string) => handle.ownerDocument.getElementById(controls);

// 量一次当前布局：右栏宽度，以及可调上限 = 右栏宽度 + 中栏能让出的宽度（中栏现有宽度减去它的最小宽度）。
// 两栏共享同一段总宽，栏间距不占这份额度
function measure(handle: HTMLElement, controls: string): Bounds {
  const panelRect = panelOf(handle, controls)?.getBoundingClientRect();
  const editorRect = panelOf(handle, controls)?.previousElementSibling?.getBoundingClientRect();
  const width = Math.round(panelRect?.width || SOURCE_PANEL_MIN_WIDTH);
  const maxWidth = panelRect && editorRect ? Math.round(width + editorRect.width - EDITOR_COLUMN_MIN_WIDTH) : width;
  return { width, maxWidth: Math.max(maxWidth, width) };
}

const clampWidth = (next: number, maxWidth: number) => Math.round(Math.min(Math.max(next, SOURCE_PANEL_MIN_WIDTH), maxWidth));

export function SourceColumnResizer({ value, onChange, controls }: {
  // 右栏当前宽度（px）；null 表示仍在用样式表默认宽度
  value: number | null;
  onChange: (width: number) => void;
  // 原文面板的 id：分割条按它找到面板与中栏，也供辅助技术建立关联
  controls: string;
}) {
  const drag = useRef<Drag | null>(null);
  // 读屏需要数值和值域：聚焦时补量一次布局
  const [measured, setMeasured] = useState<Bounds | null>(null);

  // 拖动中绕过 React 直接写布局变量：编辑页很重，逐帧重渲染会卡；松手后再交回 state 对齐
  const apply = (handle: HTMLElement, next: number, maxWidth: number) => {
    const width = clampWidth(next, maxWidth);
    panelOf(handle, controls)?.parentElement?.style.setProperty("--proof-source-width", `${width}px`);
    handle.setAttribute("aria-valuenow", String(width));
    return width;
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = measure(event.currentTarget, controls);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: bounds.width, maxWidth: bounds.maxWidth, width: null };
    // 捕获指针后划过 PDF iframe 也不会丢事件；布局上的 data-resizing 让样式屏蔽 iframe 与文本选择
    event.currentTarget.setPointerCapture(event.pointerId);
    panelOf(event.currentTarget, controls)?.parentElement?.setAttribute("data-resizing", "true");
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
    panelOf(event.currentTarget, controls)?.parentElement?.removeAttribute("data-resizing");
    // 只点一下没拖动时不提交：默认宽度继续跟随窗口
    if (session.width !== null) onChange(session.width);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const { width, maxWidth } = measure(event.currentTarget, controls);
    // 方向键移动的是分割条本身：向左 = 右栏变宽，向右 = 右栏变窄
    onChange(clampWidth(width + (event.key === "ArrowLeft" ? KEYBOARD_STEP : -KEYBOARD_STEP), maxWidth));
  };

  return <div className="proof-column-resizer" role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label="调整原文面板宽度" aria-controls={controls}
    aria-valuemin={SOURCE_PANEL_MIN_WIDTH} aria-valuemax={measured?.maxWidth} aria-valuenow={value ?? measured?.width}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
    onKeyDown={onKeyDown} onFocus={(event) => setMeasured(measure(event.currentTarget, controls))} />;
}
