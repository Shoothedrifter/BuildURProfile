"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { DragEvent, ReactNode } from "react";
import { ProofButton, ProofCard } from "./BuilderChrome";
import { EntryHighlights } from "./EntryHighlights";
import { SuggestionCard } from "./SuggestionCard";
import { isLengthySource, suggestionState, useSourceBlocker } from "../lib/resumeSuggestion";
import type { SuggestionAction } from "../lib/resumeSuggestion";
import { SITE_IDENTITY_FIELDS } from "../../../../packages/contracts/src/resume-draft";
import type { ItemSupplements, ResumeDraftItem, ResumeDraftItemV2, ResumeDraftSection, ResumeModuleKind, SiteIdentityKey } from "../../../../packages/contracts/src/resume-draft";

export function ModuleChecklist({ entries, activeKind, onSelect, onMove }: {
  entries: { kind: ResumeModuleKind; label: string; hasContent: boolean }[];
  activeKind: ResumeModuleKind | null;
  onSelect: (kind: ResumeModuleKind) => void;
  onMove: (kind: ResumeModuleKind, delta: number) => void;
}) {
  const dragKind = useRef<ResumeModuleKind | null>(null);
  const focusAfterMove = useRef<HTMLButtonElement | null>(null);
  const [dropTarget, setDropTarget] = useState<ResumeModuleKind | null>(null);
  useLayoutEffect(() => {
    focusAfterMove.current?.focus({ preventScroll: true });
    focusAfterMove.current = null;
  }, [entries]);
  const endDrag = () => {
    dragKind.current = null;
    setDropTarget(null);
  };

  return <ProofCard className="proof-module-nav proof-checklist">
    <p className="proof-checklist-hint">
      <span data-pointer="mouse">拖动可调整顺序</span>
      <span data-pointer="touch">点按可定位栏目</span>
    </p>
    <nav aria-label="模块核对清单">
      <span id="module-checklist-sort-help" hidden>拖动栏目或按上、下方向键调整顺序。</span>
      {entries.map((entry, index) => <button type="button" key={entry.kind} draggable
        className={activeKind === entry.kind ? "is-active" : ""}
        data-drop-target={dropTarget === entry.kind || undefined}
        aria-current={activeKind === entry.kind ? "true" : undefined}
        aria-describedby="module-checklist-sort-help"
        onKeyDown={event => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const delta = event.key === "ArrowUp" ? -1 : 1;
          if (!entries[index + delta]) return;
          focusAfterMove.current = event.currentTarget;
          onMove(entry.kind, delta);
        }}
        onDragStart={event => {
          dragKind.current = entry.kind;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", entry.kind);
        }}
        onDragOver={event => {
          if (!dragKind.current || dragKind.current === entry.kind) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropTarget(entry.kind);
        }}
        onDragLeave={() => setDropTarget(current => current === entry.kind ? null : current)}
        onDrop={event => {
          if (!dragKind.current) return;
          event.preventDefault();
          const from = entries.findIndex(item => item.kind === dragKind.current);
          const kind = dragKind.current;
          endDrag();
          if (from >= 0 && from !== index) onMove(kind, index - from);
        }}
        onDragEnd={endDrag}
        onClick={() => onSelect(entry.kind)}>
        <span className="proof-checklist-mark" data-filled={entry.hasContent || undefined}>{entry.hasContent ? "✓" : ""}</span> {entry.label}
      </button>)}
    </nav>
  </ProofCard>;
}

export function ModuleCard({ kind, label, section, expanded, onToggleExpand, onVisibleChange, onAddItem,
  pendingSuggestions = 0, children }: {
  kind: ResumeModuleKind;
  label: string;
  section: ResumeDraftSection;
  expanded: boolean;
  onToggleExpand: () => void;
  onVisibleChange: (visible: boolean) => void;
  onAddItem: () => void;
  // 模块内还没选择的 AI 建议数；只提醒，不拦确认
  pendingSuggestions?: number;
  children: ReactNode;
}) {
  const hidden = kind !== "basicInfo" && !section.visible;
  const open = !hidden && expanded;
  const count = kind === "basicInfo" ? Math.min(1, section.items.length) : section.items.length;
  const bodyId = `module-${kind}-body`;
  return <section id={`resume-${kind}`} className="proof-card proof-module-card"
    data-open={open || undefined}>
    <div className="proof-module-head">
      <div className="proof-module-summary">
        <h2 aria-label={label}>{hidden
          ? <span className="proof-module-title"><span aria-hidden="true">▶</span>{label}</span>
          : <button type="button" className="proof-module-title proof-module-disclosure"
            aria-expanded={open} aria-controls={open ? bodyId : undefined}
            aria-label={open ? `收起${label}` : `展开${label}`}
            onClick={onToggleExpand}><span aria-hidden="true">{open ? "▼" : "▶"}</span>{label}</button>}
        </h2>
        {(!hidden || count > 0) && <span className="proof-module-badge" data-state={count ? "count" : "empty"}>
          {hidden ? `解析到 ${count} 条内容` : count ? `已识别 ${count} 条` : "空"}
        </span>}
        {!hidden && pendingSuggestions > 0 && <span className="proof-module-badge" data-state="ai">{pendingSuggestions} 条 AI 建议</span>}
        {hidden && <p className="proof-module-visibility-note">{count
          ? "该栏目已隐藏，可选择在最终页面中展示。"
          : "该栏解析为空，已隐藏。可手动添加内容。"}</p>}
      </div>
      {kind !== "basicInfo" && (hidden || open) && <ProofButton variant="quiet" className="proof-module-visibility"
        data-hide-action={open || undefined} onClick={() => onVisibleChange(hidden)}>
        {hidden ? "展示模块" : "隐藏模块"}
      </ProofButton>}
    </div>
    {open && <div className="proof-module-body" id={bodyId}>
      {kind !== "basicInfo" && count === 0 && <ProofCard className="proof-empty-module">
        <strong>未识别到内容，可手动添加。</strong>
      </ProofCard>}
      {children}
      {kind !== "basicInfo" && <ProofButton variant="quiet" onClick={onAddItem}>添加{label}</ProofButton>}
    </div>}
  </section>;
}

export function BasicInfoEntry({ values, onEdit }: {
  values: Partial<Record<SiteIdentityKey, string>>;
  onEdit: (field: SiteIdentityKey, value: string) => void;
}) {
  return <article className="proof-confirm-entry" aria-label="基本信息条目">
    <p className="proof-module-identity-note">姓名用于作品集首屏，邮箱和电话用于联系信息。</p>
    {(Object.keys(SITE_IDENTITY_FIELDS) as SiteIdentityKey[]).map(key =>
      <label className="proof-field" key={key}><span>{SITE_IDENTITY_FIELDS[key]}</span>
        <input value={values[key] ?? ""} inputMode={key === "email" ? "email" : key === "phone" ? "tel" : "text"}
          autoComplete="off" required={key === "name"}
          onChange={event => onEdit(key, event.target.value)} />
      </label>)}
    <p className="proof-microcopy">姓名必填，邮箱和电话至少填写一项。</p>
  </article>;
}

function SupplementImageUpload({ atLimit, status, onUpload }: {
  atLimit: boolean;
  status: "idle" | "uploading" | "busy";
  onUpload: (file: File) => void;
}) {
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState("");
  const disabled = atLimit || status !== "idle";
  const acceptUpload = (files: FileList) => {
    if (disabled || files.length === 0) return;
    if (files.length > 1) {
      setDropError("请逐张上传图片。");
      return;
    }
    setDropError("");
    onUpload(files[0]);
  };
  const acceptFileDrag = (event: DragEvent<HTMLLabelElement>) => {
    if (!event.dataTransfer.types.includes("Files") && !event.dataTransfer.files.length) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  return <>
    <label className="proof-supplement-upload" data-dragging={(!disabled && dragging) || undefined}
      data-disabled={disabled || undefined}
      onDragEnter={event => {
        if (!acceptFileDrag(event)) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={event => {
        if (acceptFileDrag(event)) event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      }}
      onDragLeave={event => {
        if (!acceptFileDrag(event)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={event => {
        if (!acceptFileDrag(event)) return;
        dragDepth.current = 0;
        setDragging(false);
        acceptUpload(event.dataTransfer.files);
      }}>
      <input type="file" accept="image/png,image/jpeg,image/webp" aria-label="上传图片" disabled={disabled}
        onChange={event => {
          if (event.target.files) acceptUpload(event.target.files);
          event.target.value = "";
        }} />
      <span aria-live="polite">{status === "uploading" ? "正在上传图片…"
        : status === "busy" ? "请等待当前图片上传完成"
          : atLimit ? "已达本条图片上限" : "点击或拖拽图片上传"}</span>
    </label>
    {dropError && <p className="proof-inline-error" role="alert">{dropError}</p>}
  </>;
}

function EntryMoveControl({ label, options, onMove }: {
  label: string;
  options: { kind: ResumeModuleKind; label: string }[];
  onMove: (to: ResumeModuleKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [open]);

  return <div className="proof-entry-move" ref={root} onKeyDown={event => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    setOpen(false);
    root.current?.querySelector("button")?.focus();
  }}>
    <ProofButton variant="quiet" aria-expanded={open} aria-controls={open ? listId : undefined}
      onClick={() => setOpen(current => !current)}>+ 移动到</ProofButton>
    {open && <div className="proof-entry-move-list" id={listId} role="group" aria-label={label}>
      {options.map(option => <ProofButton variant="quiet" key={option.kind} onClick={() => {
        setOpen(false);
        onMove(option.kind);
      }}>{option.label}</ProofButton>)}
    </div>}
  </div>;
}

// 单条经历条目：模块开启即展示，保留低置信度警示、内容编辑、补充、排序与删除；原文只看右栏 PDF，卡片内不再逐条摘录
export function EntryCard({ kind, label, item, index, total, visible, canAddFacts, moduleOptions, sourceExcerpt,
  onPatchItem, onPatchFactValue, onIncludeFact, onAddFact, onPatchFactLabel,
  onUploadImage, onRemoveImage, imageUrl, onMoveUp, onMoveDown, onRequestRemove, onMoveTo,
  onSplit, onMerge, onDragStart, onDrop, imageError, uploadingItemId, onSuggestion, canUndoSuggestion, invalidLink }: {
  kind: ResumeModuleKind;
  label: string;
  item: ResumeDraftItemV2;
  index: number;
  total: number;
  visible: boolean;
  canAddFacts: boolean;
  moduleOptions: { kind: ResumeModuleKind; label: string }[];
  // 来源块只供「作品集成果」核对 PDF 来源；条目卡片自身不再显示原文摘录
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
  uploadingItemId: string | null;
  invalidLink?: { itemId: string; linkIndex: number };
  imageUrl: (imageId: string) => string;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRequestRemove: () => void;
  onMoveTo: (to: ResumeModuleKind) => void;
  onSplit?: () => void;
  onMerge?: () => void;
  onDragStart?: () => void;
  onDrop?: () => void;
}) {
  // 低置信度只留一条警示提示用户重点看；条目不再有「待确认 / 已核对」状态，去留由显示开关与编辑决定
  const lowConfidence = item.confidence < 0.7 || item.segmentationConfidence < 0.7;
  const [addingFact, setAddingFact] = useState(false);
  const [factLabel, setFactLabel] = useState("");
  const [factValue, setFactValue] = useState("");
  const [factError, setFactError] = useState("");
  const supplementDetails = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!invalidLink || !supplementDetails.current) return;
    supplementDetails.current.open = true;
    supplementDetails.current.querySelector<HTMLInputElement>(`[data-link-index="${invalidLink.linkIndex}"]`)?.focus();
  }, [invalidLink]);
  const supplements = item.supplements ?? { text: "", links: [], images: [] };
  const patchSupplements = (patch: Partial<ItemSupplements>) =>
    onPatchItem({ supplements: { ...supplements, ...patch } });
  // AI 建议卡：内容由 Agent 根据详情原文整理，带原文的 Agent 条目把它显性化为「接受 / 保留原文」的选择
  const suggestion = suggestionState(item, kind);
  // 标签写「呈现内容（可编辑）」而不是「内容」：与上面的「AI 建议」并列时，直说这里是最终进作品集的文字，
  // 括号提醒用户这段文字可以直接改，不必只依赖 AI 建议
  const contentField = <label className="proof-field"><span>呈现内容（可编辑）</span>
    <textarea rows={Math.min(9, Math.max(4, item.details.split("\n").length + 1))} value={item.details}
      onChange={(event) => onPatchItem({ details: event.target.value })} /></label>;
  return <article className="proof-confirm-entry" aria-label={`${label}条目 ${index + 1}`}
    data-item-id={item.itemId}
    onDragOver={event => event.preventDefault()} onDrop={event => {event.preventDefault(); onDrop?.();}}>
    <div className="proof-entry-top proof-entry-top--tools">
      {/* editor.html .entry-top：拖柄 · 「条目 N」序号靠左，拆分 / 合并与方块图标靠右 */}
      <div className="proof-entry-tools">
        {total > 1 && <span draggable role="button" tabIndex={0} aria-label={`拖动条目 ${index + 1}`}
          onDragStart={onDragStart} onKeyDown={event => {
            if (event.key === 'ArrowUp') { event.preventDefault(); onMoveUp(); }
            if (event.key === 'ArrowDown') { event.preventDefault(); onMoveDown(); }
          }}>☷</span>}
        <span className="proof-entry-index">条目 {index + 1}</span>
        <span className="proof-entry-gap" aria-hidden="true" />
        {onSplit && <ProofButton variant="quiet" onClick={onSplit}>拆分此条</ProofButton>}
        {onMerge && <ProofButton variant="quiet" onClick={onMerge}>与下一条合并</ProofButton>}
        {total > 1 && <>
          <ProofButton variant="quiet" className="proof-icon-btn" disabled={index === 0} onClick={onMoveUp} aria-label="上移">↑</ProofButton>
          <ProofButton variant="quiet" className="proof-icon-btn" disabled={index === total - 1} onClick={onMoveDown} aria-label="下移">↓</ProofButton>
        </>}
        <div className="proof-entry-edit-actions">
          <EntryMoveControl label={`移动${label}条目 ${index + 1} 到其他模块`}
            options={moduleOptions.filter(option => option.kind !== kind)} onMove={onMoveTo} />
          <ProofButton variant="quiet" className="proof-danger-link" onClick={onRequestRemove}>删除条目</ProofButton>
        </div>
      </div>
    </div>
    {lowConfidence && <p className="proof-entry-warn">⚠ AI 识别置信度较低，请确认内容与分类
      （分类 {Math.round(item.confidence * 100)}% · 拆条 {Math.round(item.segmentationConfidence * 100)}%）</p>}
    <label className="proof-field"><span>标题</span>
      <input value={item.title} onChange={(event) => onPatchItem({ title: event.target.value })} /></label>
    {suggestion === "hidden" ? contentField
      : <SuggestionCard state={suggestion} canUndo={Boolean(canUndoSuggestion)} blocker={useSourceBlocker(item)}
          lengthy={isLengthySource(item.sourceText ?? "")} onAction={onSuggestion}>{contentField}</SuggestionCard>}
    {/* 详情原文：Agent 从 PDF 逐字填充的原文摘录，作品集详情展开按此展示，可删改，超 12000 字符截断 */}
    <label className="proof-field"><span>详情原文</span>
      <span className="proof-microcopy">此内容将展示在作品集的详情展开中（来自 PDF 原文，可删改）</span>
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
      <label className="proof-fact-check"><input type="checkbox" checked={fact.included}
        onChange={(event) => onIncludeFact(fact.key, event.target.checked)} />用于网站</label>
    </div>)}
    {canAddFacts && !addingFact && <ProofButton variant="quiet" onClick={() => { setFactError(""); setAddingFact(true); }}>添加字段</ProofButton>}
    {addingFact && <fieldset className="proof-supplement">
      <legend>添加字段</legend>
      <label className="proof-field"><span>字段名称</span><input autoFocus value={factLabel} placeholder="例如：邮箱、手机号"
        onChange={event => setFactLabel(event.target.value)} /></label>
      <label className="proof-field"><span>字段内容</span><input value={factValue}
        onChange={event => setFactValue(event.target.value)} /></label>
      <ProofButton disabled={!factLabel.trim() || !factValue.trim()} onClick={() => {
        const message = onAddFact(factLabel.trim(), factValue.trim());
        setFactError(message ?? "");
        if (!message) { setAddingFact(false); setFactLabel(""); setFactValue(""); }
      }}>确认添加字段</ProofButton>
      <ProofButton variant="quiet" onClick={() => {setAddingFact(false);setFactLabel("");setFactValue("");setFactError("");}}>取消添加</ProofButton>
    </fieldset>}
    {factError && <p className="proof-inline-error" role="alert">{factError}</p>}
    {kind !== "awards" && (kind === "campusExperience" || Boolean(item.presentationHighlights?.length)) && <EntryHighlights kind={kind} item={item}
      visible={visible} sourceExcerpt={sourceExcerpt}
      onChange={(presentationHighlights) => onPatchItem({ presentationHighlights })} />}
    <details className="proof-supplement-disclosure" ref={supplementDetails}>
      <summary className="proof-supplement-head">补充内容（单击以收缩/展开）</summary>
      <div className="proof-supplement-body">
        <section className="proof-supplement-section" aria-label="图片">
          <div className="proof-supplement-row">
            <h3 className="proof-supplement-title">图片 <small>（可选，最多 6 张）</small></h3>
            <span>{supplements.images.length}/6</span>
          </div>
          <SupplementImageUpload atLimit={supplements.images.length >= 6}
            status={uploadingItemId === item.itemId ? "uploading" : uploadingItemId ? "busy" : "idle"}
            onUpload={onUploadImage} />
          <p className="proof-supplement-note">单张最多 5 MiB、1–8000 像素，说明不超过 80 字。整份简历最多 24 张 / 50 MiB。</p>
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
        </section>
        <section className="proof-supplement-section" aria-label="文字补充">
          <label className="proof-field"><span className="proof-supplement-title">文字补充 <small>（可选，最多 500 字）</small></span>
            <textarea rows={4} value={supplements.text}
              placeholder="可补充说明该经历的细节、成果或背景…"
              onChange={(event) => patchSupplements({ text: [...event.target.value].slice(0, 500).join("") })} /></label>
          <p className="proof-supplement-count">{[...supplements.text].length}/500</p>
        </section>
        <section className="proof-supplement-section" aria-label="相关链接">
          <div className="proof-supplement-row">
            <h3 className="proof-supplement-title">相关链接 <small>（可选，最多 5 条）</small></h3>
            <span>{supplements.links.length}/5</span>
          </div>
          {supplements.links.map((link, linkIndex) => <div key={linkIndex} className="proof-supplement-link">
            <label className="proof-field"><span>链接名称 {linkIndex + 1}</span>
              <input value={link.label ?? ""} onChange={(event) => patchSupplements({ links: supplements.links.map((entry, i) => i === linkIndex ? { ...entry, label: [...event.target.value].slice(0,80).join("") } : entry) })} /></label>
            <label className="proof-field"><span>相关链接 {linkIndex + 1}</span>
              <input data-link-index={linkIndex} placeholder="粘贴相关链接（作品、GitHub、文章等）" value={link.url}
                onChange={(event) => patchSupplements({ links:
                  supplements.links.map((entry, i) => i === linkIndex ? { ...entry, url: event.target.value } : entry) })} /></label>
            <ProofButton variant="quiet" onClick={() => patchSupplements({ links:
              supplements.links.filter((_, i) => i !== linkIndex) })}>移除链接</ProofButton>
          </div>)}
          <ProofButton variant="quiet" className="proof-supplement-add-link" disabled={supplements.links.length >= 5}
            onClick={() => patchSupplements({ links: [...supplements.links, { url: "" }] })}>添加链接</ProofButton>
        </section>
      </div>
    </details>
    {imageError && <p className="proof-inline-error" role="alert">{imageError}</p>}
    {kind !== "awards" && Boolean(item.presentationHighlights?.length) && <p className="proof-microcopy">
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
