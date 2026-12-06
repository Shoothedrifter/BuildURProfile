"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { ProofButton, ProofCard } from "./BuilderChrome";
import { EntryHighlights } from "./EntryHighlights";
import { SuggestionCard } from "./SuggestionCard";
import { isLengthySource, suggestionState, useSourceBlocker } from "../lib/resumeSuggestion";
import type { SuggestionAction } from "../lib/resumeSuggestion";
import type { ItemSupplements, ResumeDraftItem, ResumeDraftItemV2, ResumeDraftSection, ResumeModuleKind } from "../../../../packages/contracts/src/resume-draft";

// 左栏模块核对清单：进度环 + 每个模块的 ✓/待确认条数，点击展开对应模块
export function ModuleChecklist({ entries, activeKind, onSelect }: {
  entries: { kind: ResumeModuleKind; label: string; pending: boolean; pendingCount: number }[];
  activeKind: ResumeModuleKind | null;
  onSelect: (kind: ResumeModuleKind) => void;
}) {
  const done = entries.filter((entry) => !entry.pending).length;
  const total = entries.length;
  const pendingModules = total - done;
  return <ProofCard className="proof-module-nav proof-checklist">
    <div className="proof-checklist-head">
      <span className="proof-progress-ring" role="img" aria-label={`确认进度 ${done} / ${total}`}
        style={{ "--proof-progress": `${total ? Math.round(done / total * 100) : 0}%` } as CSSProperties}>
        <i>{done}/{total}</i>
      </span>
      <div>
        <h2>确认进度</h2>
        <p className="proof-microcopy">{pendingModules ? `还有 ${pendingModules} 个模块待确认` : "全部模块已核对"}</p>
      </div>
    </div>
    <nav aria-label="模块核对清单">
      {entries.map((entry) => <button type="button" key={entry.kind}
        className={activeKind === entry.kind ? "is-active" : ""}
        aria-current={activeKind === entry.kind ? "true" : undefined}
        onClick={() => onSelect(entry.kind)}>
        <span className="proof-checklist-mark" data-pending={entry.pending || undefined}
          data-done={!entry.pending || undefined}>{entry.pending ? entry.pendingCount : "✓"}</span> {entry.label}
        {entry.pending ? ` · ${entry.pendingCount} 条待确认` : ""}
      </button>)}
    </nav>
  </ProofCard>;
}

// 单个模块卡片：折叠头（标题、已识别/待确认徽章、显示开关、展开）+ 隐藏提示 + 展开内容
export function ModuleCard({ kind, label, section, expanded, onToggleExpand, onVisibleChange, onAddItem,
  onMoveUp, onMoveDown, onDragStart, onDrop, pendingSuggestions = 0, children }: {
  kind: ResumeModuleKind;
  label: string;
  section: ResumeDraftSection;
  expanded: boolean;
  onToggleExpand: () => void;
  onVisibleChange: (visible: boolean) => void;
  onAddItem: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDragStart?: () => void;
  onDrop?: () => void;
  // 模块内还没选择的 AI 建议数；只提醒，不计入「待确认」，也不拦确认
  pendingSuggestions?: number;
  children: ReactNode;
}) {
  const pendingCount = section.items.filter((item) => item.needsReview).length;
  const pending = pendingCount > 0;
  const badgeState = section.items.length === 0 ? "empty" : pending ? "wait" : "ok";
  return <section id={`resume-${kind}`} className="proof-card proof-module-card" data-pending={pending || undefined}
    onDragOver={event => event.preventDefault()} onDrop={event => {event.preventDefault(); onDrop?.();}}>
    <div className="proof-module-head">
      <span draggable aria-label="拖动模块" role="button" tabIndex={0}
        onDragStart={onDragStart} onKeyDown={event => {
          if (event.key === 'ArrowUp') { event.preventDefault(); onMoveUp(); }
          if (event.key === 'ArrowDown') { event.preventDefault(); onMoveDown(); }
        }}>☷</span>
      <h2>{label}</h2>
      <span className="proof-module-badge" data-state={badgeState}>
        {section.items.length === 0 ? "空" : pending ? `待确认 ${pendingCount} 条` : `已识别 ${section.items.length} 条`}
      </span>
      {/* AI 建议徽标（editor.html .badge--ai）：模块内还有未选择的 AI 建议，只提醒不阻断 */}
      {pendingSuggestions > 0 && <span className="proof-module-badge" data-state="ai">{pendingSuggestions} 条 AI 建议</span>}
      {kind !== "basicInfo" && <label className="proof-module-switch">
          <input type="checkbox" checked={section.visible} aria-label={`显示${label}`}
            onChange={(event) => onVisibleChange(event.target.checked)} />
          显示
        </label>}
      {/* editor.html .icon-btn：上移 / 下移 / 收起做成方块图标按钮，靠 aria-label 保留可读名称 */}
      <ProofButton variant="quiet" className="proof-icon-btn" onClick={onMoveUp} aria-label="模块上移">↑</ProofButton>
      <ProofButton variant="quiet" className="proof-icon-btn" onClick={onMoveDown} aria-label="模块下移">↓</ProofButton>
      <ProofButton variant="quiet" className="proof-icon-btn" aria-expanded={expanded} aria-controls={`module-${kind}-body`}
        aria-label={expanded ? `收起${label}` : `展开${label}`}
        onClick={onToggleExpand}>{expanded ? "⌃" : "⌄"}</ProofButton>
    </div>
    {kind === "basicInfo" && <p className="proof-module-identity-note">姓名用于作品集首屏；已勾选的邮箱或电话仅用于页尾联系。其他字段与补充内容只留在草稿，不进入网站。</p>}
    {!section.visible && kind !== "basicInfo" && <div className="proof-hidden-note">
      <p>已隐藏，不进入生成网站；数据仍保留。</p>
      <ProofButton variant="quiet" onClick={() => onVisibleChange(true)}>显示模块</ProofButton>
    </div>}
    {expanded && <div className="proof-module-body" id={`module-${kind}-body`}>
      {section.items.length === 0 && <ProofCard className="proof-empty-module">
        <strong>未识别到内容，可手动添加。</strong>
      </ProofCard>}
      {children}
      <ProofButton variant="quiet" onClick={onAddItem}>添加{label}</ProofButton>
    </div>}
  </section>;
}

// 单条经历条目：模块开启即展示，保留低置信度警示、原文对照、内容编辑、补充、排序与删除
export function EntryCard({ kind, label, item, index, total, visible, canAddFacts, moduleOptions, sourceExcerpt,
  onPatchItem, onPatchFactValue, onIncludeFact, onAddFact, onPatchFactLabel,
  onUploadImage, onRemoveImage, imageUrl, onMoveUp, onMoveDown, onRequestRemove, onMoveTo,
  onSplit, onMerge, onDragStart, onDrop, onLocateSource, active, imageError, onSuggestion, canUndoSuggestion }: {
  kind: ResumeModuleKind;
  label: string;
  item: ResumeDraftItemV2;
  index: number;
  total: number;
  visible: boolean;
  canAddFacts: boolean;
  moduleOptions: { kind: ResumeModuleKind; label: string }[];
  sourceExcerpt?: { blockId: string; page: number; text: string }[];
  onPatchItem: (patch: Partial<ResumeDraftItem>) => void;
  // AI 建议卡的按钮：接受 / 保留（改用）原文 / 撤销，由页面改写条目
  onSuggestion: (action: SuggestionAction) => void;
  // 已改用原文时，本页是否有撤销点；缺省即没有（刷新后）
  canUndoSuggestion?: boolean;
  onPatchFactValue: (factKey: string, value: string) => void;
  onIncludeFact: (factKey: string, included: boolean) => void;
  onAddFact: (label: string, value: string) => string | undefined;
  onPatchFactLabel: (factKey: string, label: string) => string | undefined;
  onUploadImage: (file: File) => void;
  onRemoveImage: (imageId: string) => void;
  // 该条目最近一次图片校验错误（类型 / 体积 / 数量），就近渲染；缺省即无错误
  imageError?: string;
  imageUrl: (imageId: string) => string;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRequestRemove: () => void;
  onMoveTo: (to: ResumeModuleKind) => void;
  onSplit?: () => void;
  onMerge?: () => void;
  onDragStart?: () => void;
  onDrop?: () => void;
  onLocateSource?: (page: number) => void;
  active?: boolean;
}) {
  const lowConfidence = item.confidence < 0.7 || item.segmentationConfidence < 0.7;
  // 三态徽标：待确认 / 已核对（低置信度但用户点过）/ 已识别（高置信度自动通过）；
  // 隐藏模块与用户新建的条目不显示——隐藏会批量清掉 needsReview，低置信度条目不该因此显绿
  const state = !visible || item.origin !== "agent" ? null : item.needsReview ? "wait" : lowConfidence ? "ok" : "auto";
  const [addingFact, setAddingFact] = useState(false);
  const [factLabel, setFactLabel] = useState("");
  const [factValue, setFactValue] = useState("");
  const [factError, setFactError] = useState("");
  // 条目头图片入口只负责把焦点送到下方隐藏的 file input，不依赖按钮 ref 转发
  const imageInputRef = useRef<HTMLInputElement>(null);
  const supplements = item.supplements ?? { text: "", links: [], images: [] };
  const patchSupplements = (patch: Partial<ItemSupplements>) =>
    onPatchItem({ supplements: { ...supplements, ...patch } });
  // AI 建议卡：内容由 Agent 根据详情原文整理，带原文的 Agent 条目把它显性化为「接受 / 保留原文」的选择
  const suggestion = suggestionState(item, kind);
  const contentField = <label className="proof-field"><span>内容</span>
    <textarea rows={Math.min(9, Math.max(4, item.details.split("\n").length + 1))} value={item.details}
      onChange={(event) => onPatchItem({ details: event.target.value })} /></label>;
  return <article className="proof-confirm-entry" aria-label={`${label}条目 ${index + 1}`} data-state={state ?? undefined}
    data-item-id={item.itemId} data-active={active || undefined}
    onDragOver={event => event.preventDefault()} onDrop={event => {event.preventDefault(); onDrop?.();}}>
    <div className="proof-entry-top proof-entry-top--tools">
      {/* editor.html .entry-top：拖柄 · 「条目 N」序号 · 徽标靠左，拆分 / 合并与方块图标靠右 */}
      <div className="proof-entry-tools">
        <span draggable role="button" tabIndex={0} aria-label={`拖动条目 ${index + 1}`}
          onDragStart={onDragStart} onKeyDown={event => {
            if (event.key === 'ArrowUp') { event.preventDefault(); onMoveUp(); }
            if (event.key === 'ArrowDown') { event.preventDefault(); onMoveDown(); }
          }}>☷</span>
        <span className="proof-entry-index">条目 {index + 1}</span>
        {state && <span className="proof-entry-badge" data-state={state}>
          {state === "wait" ? "待确认" : state === "ok" ? "已核对" : "已识别"}</span>}
        <span className="proof-entry-gap" aria-hidden="true" />
        <ProofButton variant="quiet" disabled={supplements.images.length >= 6} onClick={() => imageInputRef.current?.focus()}>
          {supplements.images.length > 0 ? `图片 ${supplements.images.length}` : "+ 图片"}</ProofButton>
        {onSplit && <ProofButton variant="quiet" onClick={onSplit}>拆分此条</ProofButton>}
        {onMerge && <ProofButton variant="quiet" onClick={onMerge}>与下一条合并</ProofButton>}
        <ProofButton variant="quiet" className="proof-icon-btn" disabled={index === 0} onClick={onMoveUp} aria-label="上移">↑</ProofButton>
        <ProofButton variant="quiet" className="proof-icon-btn" disabled={index === total - 1} onClick={onMoveDown} aria-label="下移">↓</ProofButton>
      </div>
    </div>
    {lowConfidence && <p className="proof-entry-warn">⚠ AI 识别置信度较低，请确认内容与分类
      （分类 {Math.round(item.confidence * 100)}% · 拆条 {Math.round(item.segmentationConfidence * 100)}%）</p>}
    {!lowConfidence && item.needsReview && <p className="proof-entry-warn">请核对条目的内容与分类。</p>}
    {!!sourceExcerpt?.length && <div className="proof-entry-source">
      {/* 可跳页时标题变成按钮：点击让右栏 PDF 跳到首个摘录块所在页，并用左侧橙线标出当前条目 */}
      {onLocateSource
        ? <button type="button" className="proof-entry-source-head" onClick={() => onLocateSource(sourceExcerpt[0].page)}>原文对照 · PDF 第 {sourceExcerpt[0].page} 页</button>
        : <p className="proof-entry-source-head">原文对照 · PDF 第 {sourceExcerpt[0].page} 页</p>}
      {sourceExcerpt.map((block, blockIndex) => <p key={block.blockId} className="proof-entry-source-text">
        {/* 首页页码已写进标题；后续摘录换页时才再标一次，避免逐行重复 */}
        {blockIndex > 0 && sourceExcerpt[blockIndex - 1].page !== block.page &&
          <span className="proof-entry-source-page">第 {block.page} 页</span>}{block.text}</p>)}
    </div>}
    {/* editor.html：待确认条目的「✓ 已核对」是原文对照下方的主操作，删除统一为红字下划线链接 */}
    <div className="proof-entry-actions">
      {item.needsReview && <ProofButton variant="primary" className="proof-button--sm"
        onClick={() => onPatchItem({ needsReview: false })}>✓ 已核对</ProofButton>}
      <ProofButton variant="quiet" className="proof-danger-link" onClick={onRequestRemove}>删除条目</ProofButton>
    </div>
    <label className="proof-field"><span>标题</span>
      <input value={item.title} onChange={(event) => onPatchItem({ title: event.target.value })} /></label>
    {suggestion === "hidden" ? contentField
      : <SuggestionCard state={suggestion} canUndo={Boolean(canUndoSuggestion)} blocker={useSourceBlocker(item)}
          lengthy={isLengthySource(item.sourceText ?? "")} onAction={onSuggestion}>{contentField}</SuggestionCard>}
    {/* 详情原文：Agent 从 PDF 逐字填充的原文摘录，作品集详情展开按此展示，可删改，超 12000 字符截断 */}
    <label className="proof-field"><span>详情原文</span>
      <span className="proof-microcopy">{kind === "basicInfo" ? "基本信息原文仅留在草稿中供核对，不进入作品集。" : "此内容将展示在作品集的详情展开中（来自 PDF 原文，可删改）"}</span>
      <textarea rows={Math.min(9, Math.max(4, (item.sourceText ?? "").split("\n").length + 1))}
        value={item.sourceText ?? ""}
        onChange={(event) => onPatchItem({ sourceText: [...event.target.value].slice(0, 12000).join("") })} /></label>
    <p className="proof-supplement-count">{[...(item.sourceText ?? "")].length}/12000</p>
    {item.facts.map((fact) => <div key={fact.key} className="proof-fact-row">
      <div>
        {fact.key.startsWith("custom-") && <label className="proof-field"><span>字段名称</span>
          {/* Commit the full name, so typing “邮箱说明” does not stop at “邮箱”. */}
          <input key={fact.label} defaultValue={fact.label}
            onBlur={(event) => setFactError(onPatchFactLabel(fact.key, event.target.value) ?? "")} /></label>}
        <label className="proof-field"><span>{fact.label || "字段内容"}</span>
          <input value={fact.value} onChange={(event) => onPatchFactValue(fact.key, event.target.value)} /></label>
      </div>
      {kind === "basicInfo" && !["name", "email", "phone"].includes(fact.key)
        ? <span className="proof-fact-private">不进入作品集</span>
        : <label className="proof-fact-check"><input type="checkbox" checked={fact.included}
          onChange={(event) => onIncludeFact(fact.key, event.target.checked)} />用于网站</label>}
    </div>)}
    {canAddFacts && !addingFact && <ProofButton variant="quiet" onClick={() => { setFactError(""); setAddingFact(true); }}>添加字段</ProofButton>}
    {addingFact && <fieldset className="proof-supplement">
      <legend>添加字段</legend>
      <label className="proof-field"><span>字段名称</span><input autoFocus value={factLabel} placeholder="例如：邮箱、手机号"
        onChange={event => setFactLabel(event.target.value)} /></label>
      <label className="proof-field"><span>字段内容</span><input value={factValue}
        onChange={event => setFactValue(event.target.value)} /></label>
      {kind === "basicInfo" && <p className="proof-microcopy">姓名、邮箱和电话可选择用于网站；其他字段仅保存在草稿。</p>}
      <ProofButton disabled={!factLabel.trim() || !factValue.trim()} onClick={() => {
        const message = onAddFact(factLabel.trim(), factValue.trim());
        setFactError(message ?? "");
        if (!message) { setAddingFact(false); setFactLabel(""); setFactValue(""); }
      }}>确认添加字段</ProofButton>
      <ProofButton variant="quiet" onClick={() => {setAddingFact(false);setFactLabel("");setFactValue("");setFactError("");}}>取消添加</ProofButton>
    </fieldset>}
    {factError && <p className="proof-inline-error" role="alert">{factError}</p>}
    {(kind === "campusExperience" || kind === "awards" || Boolean(item.presentationHighlights?.length)) && <EntryHighlights kind={kind} item={item}
      visible={visible} sourceExcerpt={sourceExcerpt}
      onChange={(presentationHighlights) => onPatchItem({ presentationHighlights })} />}
    <div className="proof-supplement">
      <p className="proof-supplement-head">补充内容</p>
      <label className="proof-field"><span>补充说明</span>
        <textarea rows={3}  value={supplements.text}
          placeholder="可补充说明该经历的细节、成果或背景…"
          onChange={(event) => patchSupplements({ text: [...event.target.value].slice(0, 500).join("") })} /></label>
      <p className="proof-supplement-count">{[...supplements.text].length}/500</p>
      <div className="proof-supplement-row">
        <span>相关链接 {supplements.links.length}/5</span>
        <ProofButton variant="quiet" disabled={supplements.links.length >= 5}
          onClick={() => patchSupplements({ links: [...supplements.links, { url: "" }] })}>添加链接</ProofButton>
      </div>
      {kind === 'basicInfo' && <p className="proof-supplement-note">基本信息的补充材料仅保存在草稿。需要在作品集展示的个人主页链接，请添加到「其他内容」等模块并开启显示。</p>}
      {supplements.links.map((link, linkIndex) => <div key={linkIndex} className="proof-supplement-link">
        <label className="proof-field"><span>链接名称 {linkIndex + 1}</span>
          <input value={link.label ?? ""} onChange={(event) => patchSupplements({ links: supplements.links.map((entry, i) => i === linkIndex ? { ...entry, label: [...event.target.value].slice(0,80).join("") } : entry) })} /></label>
        <label className="proof-field"><span>相关链接 {linkIndex + 1}</span>
          <input placeholder="粘贴相关链接（作品、GitHub、文章等）" value={link.url}
            onChange={(event) => patchSupplements({ links:
              supplements.links.map((entry, i) => i === linkIndex ? { ...entry, url: event.target.value } : entry) })} /></label>
        <ProofButton variant="quiet" onClick={() => patchSupplements({ links:
          supplements.links.filter((_, i) => i !== linkIndex) })}>移除链接</ProofButton>
      </div>)}
      <div className="proof-supplement-row">
        <span>图片 {supplements.images.length}/6</span>
        <label className="proof-supplement-upload">
          <input ref={imageInputRef} type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传图片" disabled={supplements.images.length >= 6}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) onUploadImage(file);
            }} />
          + 上传图片
        </label>
      </div>
      <p className="proof-supplement-note">每条最多 6 张，整份最多 24 张 / 50 MiB；单张最多 5 MiB、1–8000 像素，说明不超过 80 字</p>
      {imageError && <p className="proof-inline-error" role="alert">{imageError}</p>}
      {supplements.images.map((image, imageIndex) => <div key={image.imageId} className="proof-supplement-image">
        <img src={imageUrl(image.imageId)} alt={`补充图片 ${imageIndex + 1}`} />
        {/* 数组顺序即展示顺序（第一张是首图）：↑↓ 只交换相邻两项，再整体写回 images */}
        <div className="proof-supplement-image-tools">
          <ProofButton variant="quiet" className="proof-icon-btn" disabled={imageIndex === 0} aria-label={`上移图片 ${imageIndex + 1}`}
            onClick={() => patchSupplements({ images: supplements.images.flatMap((entry, i) =>
              i === imageIndex - 1 ? [supplements.images[imageIndex], entry] : i === imageIndex ? [] : [entry]) })}>↑</ProofButton>
          <ProofButton variant="quiet" className="proof-icon-btn" disabled={imageIndex === supplements.images.length - 1} aria-label={`下移图片 ${imageIndex + 1}`}
            onClick={() => patchSupplements({ images: supplements.images.flatMap((entry, i) =>
              i === imageIndex ? [supplements.images[imageIndex + 1], entry] : i === imageIndex + 1 ? [] : [entry]) })}>↓</ProofButton>
        </div>
        <label className="proof-field"><span>图片说明</span>
          <input value={image.caption}
            onChange={(event) => patchSupplements({ images:
              supplements.images.map((entry, i) => i === imageIndex ? { ...entry, caption: [...event.target.value].slice(0,80).join("") } : entry) })} /></label>
        <ProofButton variant="quiet" onClick={() => onRemoveImage(image.imageId)}>移除图片</ProofButton>
      </div>)}
    </div>
    <label className="proof-field proof-entry-move"><span>移动到</span>
      <select value={kind} aria-label={`移动${label}条目 ${index + 1} 到其他模块`}
        onChange={(event) => onMoveTo(event.target.value as ResumeModuleKind)}>
        {moduleOptions.map((option) => <option key={option.kind} value={option.kind}>{option.label}</option>)}
      </select></label>
    {Boolean(item.presentationHighlights?.length) && <p className="proof-microcopy">
      移动到其他模块后，请按新模块重新核对成果。
    </p>}
  </article>;
}

// 通用确认弹窗：删除条目、删除简历、重新解析等危险操作前的二次确认
export function ConfirmDialog({ open, title, description, confirmLabel = "确认", busy = false, onConfirm, onClose }: {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);
  if (!open) return null;
  return <div className="proof-dialog-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="proof-dialog proof-dialog--confirm" role="dialog" aria-modal="true" aria-label={title}>
      <header><div><p>CONFIRM</p><h2>{title}</h2></div></header>
      <div className="proof-dialog-body">{description}</div>
      <div className="proof-dialog-actions">
        <ProofButton onClick={onClose} disabled={busy}>取消</ProofButton>
        <ProofButton variant="primary" onClick={onConfirm} disabled={busy}>{busy ? "处理中…" : confirmLabel}</ProofButton>
      </div>
    </section>
  </div>;
}
