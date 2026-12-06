"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { projectConfirmedResumeV3, RESUME_MODULE_MAPPING } from "../../../../../../packages/contracts/src/resume-draft";
import type { DraftFact, ResumeDraftItemV2, ResumeDraftSectionV2, ResumeDraftV2, ResumeModuleKind } from "../../../../../../packages/contracts/src/resume-draft";
import { validHttpUrl } from "../../../../../../packages/contracts/src/resume-v2.mjs";
import { supportsHighlights } from "../../../../../../packages/contracts/src/presentation-highlights.mjs";
import { resumeApi, type PendingResumeImage, type ResumeCandidate } from "../../../lib/resumeApi";
import { suggestionState, type SuggestionAction } from "../../../lib/resumeSuggestion";
import { createResumeAutosave } from "../../../lib/resumeAutosave";
import { applyLocalDelta, getLocalDelta, makeLocalDelta, putLocalDelta, removeLocalDelta, type ResumeLocalDelta } from "../../../lib/resumeLocalDraft";
import { AgentChrome } from "../../../components/AgentChrome";
import { ProofButton, ProofCard, StepHeader } from "../../../components/BuilderChrome";
import { ConfirmDialog, EntryCard, ModuleCard, ModuleChecklist } from "../../../components/AgentEditor";
import { SourceColumnResizer, useSourcePanelWidth } from "../../../components/SourceColumnResizer";
import { mergeResumeItems, moveResumeItem, moveResumeSection, splitResumeItem } from "../../../lib/resumeEdit";
import { applyManualFact } from "../../../lib/resumeFacts";

const labels: Record<ResumeModuleKind, string> = {
  basicInfo: "基本信息", jobIntent: "求职意向", selfEvaluation: "自我评价", education: "教育背景",
  workExperience: "实习 / 工作经历", projects: "项目经历", awards: "荣誉奖项",
  campusExperience: "校园经历", skills: "专业技能", other: "其他内容"
};
function normalizeEditorLinks(raw:ResumeDraftV2):ResumeDraftV2 {
  const normalized=structuredClone(raw);
  for(const section of normalized.sections)for(const item of section.items){
    if(!item.supplements)continue;
    item.supplements.links=item.supplements.links.filter(link=>link.url.trim()||link.label?.trim())
      .map(link=>({...link,url:link.url.trim()}));
    if(item.supplements.links.some(link=>!validHttpUrl(link.url)||[...link.url].length>2000||[...(link.label??'')].length>80))
      throw new Error('INVALID_LINK');
  }
  return normalized;
}

type DialogState = null | { kind: "removeResume" }
  | { kind:"reparseCandidate" } | { kind:"applyCandidate" }
  | { kind: "leave"; href:string }
  | { kind: "hideSection"; sectionKind: ResumeModuleKind }
  | { kind: "removeItem"; sectionKind: ResumeModuleKind; itemId: string }
  | { kind: "splitItem"; sectionKind: ResumeModuleKind; itemId: string }
  | { kind: "mergeItem"; sectionKind: ResumeModuleKind; itemId: string; nextId: string }
  | { kind: "saveFailed"; detail: string; retryStyle: boolean };

export default function ResumeEditorPage({ params }: { params: Promise<{ resumeId: string }> }) {
  const [resumeId, setResumeId] = useState("");
  const [draft, setDraft] = useState<ResumeDraftV2 | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [pendingImages, setPendingImages] = useState<PendingResumeImage[]>([]);
  const [recoveryTargets, setRecoveryTargets] = useState<Record<string, string>>({});
  const [expiresAt, setExpiresAt] = useState("");
  const [ocrAvailable,setOcrAvailable]=useState(false);
  const [blocksById, setBlocksById] = useState<Record<string, { blockId: string; page: number; text: string }>>({});
  const uploading = useRef(false);
  const mounted = useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // 读取失败后原地重试：递增让 read effect 重跑
  const [reloadKey, setReloadKey] = useState(0);
  const [savedAt, setSavedAt] = useState("");
  const [saveStatus,setSaveStatus]=useState<'saved'|'dirty'|'saving'|'offline'|'conflict'|'invalid'>('saved');
  const [saveFeedback, setSaveFeedback] = useState('');
  // 原文面板页签与跳页：作品图库不自动展开，由用户点页签触发刷新；跳页记录当前定位的条目用于高亮
  const [sourceTab, setSourceTab] = useState<"pdf" | "images">("pdf");
  const [sourcePage, setSourcePage] = useState<number | null>(null);
  const [activeSourceItem, setActiveSourceItem] = useState<string | null>(null);
  // 右栏原文面板宽度：拖分割条或按方向键调整并记在本机；null 表示沿用样式表默认宽度
  const [sourceWidth, changeSourceWidth] = useSourcePanelWidth();
  const [imagesLoading, setImagesLoading] = useState(false);
  const [imagesError, setImagesError] = useState('');
  // 条目图片上传的类型 / 体积校验错误按 itemId 就近显示；服务端错误仍走页面顶部 error
  const [imageErrors, setImageErrors] = useState<Record<string, string>>({});
  const [candidateMode,setCandidateMode]=useState<'overwrite'|'fillEmpty'>('fillEmpty');
  const [candidateTaskId,setCandidateTaskId]=useState('');
  const [candidate,setCandidate]=useState<ResumeCandidate|null>(null);
  const [recoverableDelta,setRecoverableDelta]=useState<ResumeLocalDelta|null>(null);
  const [localReady,setLocalReady]=useState(false);
  const baseDraftRef=useRef<ResumeDraftV2|null>(null);
  const cacheScopeRef=useRef('');
  const autosaveRef=useRef<ReturnType<typeof createResumeAutosave<ResumeDraftV2>>|null>(null);
  const immediateSaveRef=useRef(false);
  const allowLeaveRef=useRef(false);
  const [expandedKind, setExpandedKind] = useState<ResumeModuleKind | null>("basicInfo");
  // 图库「定位到条目」的滚动目标：目标模块折叠时条目此刻还不在 DOM 里，同步 querySelector 查不到，
  // 所以先记下目标，等 React 提交（模块已展开、条目已渲染）后在 effect 里滚到条目；每次点击都是新对象，重复定位同一张图也会再滚
  const [locateTarget, setLocateTarget] = useState<{ itemId: string } | null>(null);
  useEffect(() => {
    if (!locateTarget) return;
    document.querySelector(`.proof-confirm-entry[data-item-id="${locateTarget.itemId}"]`)?.scrollIntoView?.({ block: "center" });
  }, [locateTarget]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [splitBoundary, setSplitBoundary] = useState(1);
  const [mergeChoice, setMergeChoice] = useState<'combine' | 'first' | 'second'>('combine');
  const dragged = useRef<{kind:'section';section:ResumeModuleKind} | {kind:'item';section:ResumeModuleKind;itemId:string} | null>(null);
  const basicSection = draft?.sections.find((section) => section.kind === "basicInfo");
  const selectedBasicFacts = basicSection ? basicSection.items
    .flatMap((item) => item.facts).filter((fact) => fact.included && fact.value.trim()) : [];
  const hasName = selectedBasicFacts.some((fact) => fact.key === "name");
  const hasContact = selectedBasicFacts.some((fact) => fact.key === "email" || fact.key === "phone");
  const pendingSections = draft?.sections.filter((section) => section.items.some((item) => item.needsReview)).length ?? 0;
  // 保存状态文案：异常态优先（保存中 / 待保存 / 离线 / 无效 / 冲突），其次手动保存的反馈，默认态给出自动保存时间
  const saveMessage = saveStatus==='saving'?'正在保存…':saveStatus==='dirty'?'待自动保存'
    :saveStatus==='offline'?'保存失败：修改保存在本机，可重试':saveStatus==='invalid'?'链接地址无效，请修改后保存'
    :saveStatus==='conflict'?'其他页面已更新：本机修改已保留':saveFeedback
    || (savedAt ? `草稿已于 ${savedAt} 自动保存` : "草稿已保存");
  const moduleOptions = Object.keys(RESUME_MODULE_MAPPING)
    .map((kind) => ({ kind: kind as ResumeModuleKind, label: labels[kind as ResumeModuleKind] }));

  useEffect(() => { void params.then(({ resumeId: id }) => setResumeId(id)); }, [params]);
  useEffect(()=>{
    if(!resumeId)return;
    const saved=sessionStorage.getItem(`burp-reparse-candidate-${resumeId}`);
    if(saved)setCandidateTaskId(saved);
  },[resumeId]);
  useEffect(()=>{
    if(!resumeId||!candidateTaskId)return;
    let active=true;let timer:ReturnType<typeof setTimeout>|undefined;
    const poll=async()=>{
      try{
        const result=await resumeApi.candidate(resumeId,candidateTaskId);
        if(!active)return;
        setCandidate(result);
        setError(current => current === '暂时无法读取重解析进度，正在重试。' ? '' : current);
        if(!['SUCCEEDED','FAILED','CANCELLED'].includes(result.status))timer=setTimeout(()=>void poll(),2000);
      }catch(cause){
        if (!active) return;
        const detail = cause instanceof Error ? cause.message : '';
        if (detail === 'CANDIDATE_NOT_FOUND') {
          sessionStorage.removeItem(`burp-reparse-candidate-${resumeId}`);
          setCandidate(null); setCandidateTaskId('');
          setError('旧的重解析候选已不存在，可以重新发起。');
        } else {
          setError('暂时无法读取重解析进度，正在重试。');
          timer = setTimeout(() => void poll(), 2000);
        }
      }
    };
    void poll();
    return()=>{active=false;if(timer)clearTimeout(timer);};
  },[resumeId,candidateTaskId]);
  useEffect(()=>{
    if(!resumeId)return;
    const controller=createResumeAutosave<ResumeDraftV2>({
      save:async next=>{
        const result=await resumeApi.save(resumeId,normalizeEditorLinks(next));
        // Only the persisted copy drops empty link rows. Keep the editor copy so
        // an autosave cannot remove a newly added input before it is filled in.
        return {...result,draft:{...next,revision:result.revision}};
      },
      onStatus:status=>{if(mounted.current){setSaveStatus(status);if(status==='dirty')setSaveFeedback('');}},
      onSaved:(result,sent)=>{
        baseDraftRef.current=normalizeEditorLinks(result.draft);
        if(!mounted.current)return;
        setSavedAt(new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}));
        setDraft(current=>{
          if(!current)return result.draft;
          const fingerprint=(value:ResumeDraftV2)=>JSON.stringify({...value,revision:0});
          return fingerprint(current)===fingerprint(sent)?result.draft:{...current,revision:result.revision};
        });
      }
    });
    autosaveRef.current=controller;
    return()=>{controller.dispose();if(autosaveRef.current===controller)autosaveRef.current=null;};
  },[resumeId]);
  useEffect(() => {
    if (!resumeId) return;
    let active = true;
    void resumeApi.read(resumeId).then((result) => {
      if (!active) return;
      baseDraftRef.current=result.draft;cacheScopeRef.current=result.cacheScope ?? '';
      autosaveRef.current?.initialize(result.draft);
      setDraft(result.draft); setExpiresAt(result.expiresAt);setOcrAvailable(Boolean(result.ocrAvailable));
      if(result.cacheScope)void getLocalDelta(result.cacheScope,resumeId)
        .then(local=>{if(active&&local)setRecoverableDelta(local);})
        .catch(()=>{}).finally(()=>{if(active)setLocalReady(true);});
      else setLocalReady(true);
    }).catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "草稿读取失败。"); });
    // 孤立图片只进作品图库的「未保存图片」分区，不自动切到图库页签
    void resumeApi.pendingImages(resumeId).then(result => {
      if (active) setPendingImages(result.images);
    }).catch(() => { /* 可以通过作品图库页签重试；不影响现有草稿。 */ });
    // 原文对照是辅助信息：拉取失败时静默降级为不显示，不阻塞编辑
    void resumeApi.blocks(resumeId).then((result) => {
      if (!active) return;
      setBlocksById(Object.fromEntries(result.blocks.map(({ blockId, page, text }) =>
        [blockId, { blockId, page, text }])));
    }).catch(() => { /* 原文对照不可用即隐藏 */ });
    return () => { active = false; };
  }, [resumeId, reloadKey]);

  useEffect(()=>{
    if(!draft||!resumeId||!baseDraftRef.current)return;
    autosaveRef.current?.update(draft);
    if(immediateSaveRef.current){immediateSaveRef.current=false;void autosaveRef.current?.flush().catch(()=>{});}
    if(!localReady||!cacheScopeRef.current||recoverableDelta)return;
    const fingerprint=(value:ResumeDraftV2)=>JSON.stringify({...value,revision:0});
    if(fingerprint(draft)===fingerprint(baseDraftRef.current)){
      void removeLocalDelta(cacheScopeRef.current,resumeId).catch(()=>{});
    }else{
      const delta=makeLocalDelta(baseDraftRef.current,draft,cacheScopeRef.current,resumeId,expiresAt);
      void putLocalDelta(delta).catch(()=>{});
    }
  },[draft,resumeId,expiresAt,localReady,recoverableDelta]);

  useEffect(()=>{
    const onBeforeUnload=(event:BeforeUnloadEvent)=>{
      if(!allowLeaveRef.current&&['dirty','saving','offline','conflict','invalid'].includes(autosaveRef.current?.status()??'')){
        event.preventDefault();event.returnValue='';
      }
    };
    window.addEventListener('beforeunload',onBeforeUnload);
    return()=>window.removeEventListener('beforeunload',onBeforeUnload);
  },[]);

  useEffect(()=>{
    const onClick=(event:MouseEvent)=>{
      const target=event.target;
      if(!(target instanceof Element))return;
      const anchor=target.closest('a[href]');
      if(!anchor||anchor.getAttribute('href')?.startsWith('#')||anchor.getAttribute('target')==='_blank')return;
      const href=(anchor as HTMLAnchorElement).href;
      if(!href.startsWith(window.location.origin))return;
      if(!['dirty','saving','offline','conflict','invalid'].includes(autosaveRef.current?.status()??''))return;
      event.preventDefault();event.stopPropagation();setDialog({kind:'leave',href});
    };
    document.addEventListener('click',onClick,true);
    return()=>document.removeEventListener('click',onClick,true);
  },[]);

  const updateSection = (kind: ResumeModuleKind, change: (section: ResumeDraftSectionV2) => Partial<ResumeDraftSectionV2>) => {
    setDraft((previous) => previous ? { ...previous, sections: previous.sections.map((section) =>
      section.kind === kind ? { ...section, ...change(section) } : section) } : previous);
    setError("");
  };
  const updateItem = (kind: ResumeModuleKind, itemId: string, change: (item: ResumeDraftItemV2) => ResumeDraftItemV2) =>
    updateSection(kind, (section) => ({ items: section.items.map((item) =>
      item.itemId === itemId ? change(item) : item) }));

  // AI 建议卡的撤销点：改用原文前的内容与当时的标记，只存内存，刷新即失
  const suggestionUndo = useRef(new Map<string, { details: string; hadMark: boolean }>());
  // AI 建议卡的操作。撤销点的读写留在 updater 之外：setState 的 updater 必须是纯函数，
  // StrictMode 与并发渲染会重复调用它，在里头删撤销点会让后一次调用空手而归、撤销丢失
  const chooseSuggestion = (kind: ResumeModuleKind, itemId: string, action: SuggestionAction) => {
    const current = draftRef.current?.sections.find((section) => section.kind === kind)?.items.find((item) => item.itemId === itemId);
    if (!current) return;
    const mark = (fields: string[]) => [...new Set([...fields, "details"])];
    const unmark = (fields: string[]) => fields.filter((field) => field !== "details");
    switch (action) {
      // 接受：内容不动，只记上「内容已确认」
      case "accept": updateItem(kind, itemId, (item) => ({ ...item, editedFields: mark(item.editedFields ?? []) })); break;
      // 保留原文：记下撤销点，内容整体换成详情原文，原文本身不动
      case "useSource":
        suggestionUndo.current.set(itemId, { details: current.details, hadMark: (current.editedFields ?? []).includes("details") });
        updateItem(kind, itemId, (item) => ({ ...item, details: item.sourceText ?? "", editedFields: mark(item.editedFields ?? []) }));
        break;
      case "undoAccept": updateItem(kind, itemId, (item) => ({ ...item, editedFields: unmark(item.editedFields ?? []) })); break;
      // 撤销改用原文：内容与标记都回到撤销点；没有撤销点（刷新后）什么都不做
      case "undoUseSource": {
        const point = suggestionUndo.current.get(itemId);
        if (!point) break;
        suggestionUndo.current.delete(itemId);
        updateItem(kind, itemId, (item) => ({ ...item, details: point.details,
          editedFields: point.hadMark ? item.editedFields ?? [] : unmark(item.editedFields ?? []) }));
      }
    }
  };

  const applyFact = (kind: ResumeModuleKind, itemId: string, fact: DraftFact): string | undefined => {
    const section = draftRef.current?.sections.find(section => section.kind === kind);
    if (!section) return "草稿未就绪，请稍后重试。";
    try {
      const updated = applyManualFact(section, itemId, fact);
      updateSection(kind, () => updated);
    } catch (cause) { return cause instanceof Error ? cause.message : "添加字段失败，请重试。"; }
  };

  const patchItem = (kind: ResumeModuleKind, itemId: string, patch: Partial<ResumeDraftItemV2>) => {
    const previous=draftRef.current?.sections.find(section=>section.kind===kind)?.items.find(item=>item.itemId===itemId)?.supplements;
    if(patch.supplements && (JSON.stringify(previous?.images ?? [])!==JSON.stringify(patch.supplements.images)
      || JSON.stringify(previous?.links)!==JSON.stringify(patch.supplements.links)
        && patch.supplements.links.every(link=>validHttpUrl(link.url))))immediateSaveRef.current=true;
    updateSection(kind, (section) => ({
      visible: patch.included ? true : section.visible,
      items: section.items.map((entry) => entry.itemId === itemId ? { ...entry, ...patch,
        editedFields: [...new Set([...(entry.editedFields ?? []), ...Object.keys(patch)])] } : entry)
    }));
  };

  const includeFact = (kind: ResumeModuleKind, itemId: string, factKey: string, included: boolean) =>
    updateSection(kind, (section) => ({
      visible: included || section.visible,
      items: section.items.map((entry) => entry.itemId === itemId ? {
        ...entry, included: included || entry.included,
        facts: entry.facts.map((fact) => fact.key === factKey ? { ...fact, included } : fact),
        editedFields: [...new Set([...(entry.editedFields ?? []), `fact:${factKey}`])]
      } : entry)
    }));

  const addItem = (kind: ResumeModuleKind) => {
    updateSection(kind, (section) => ({ visible: true, items: [...section.items, {
      itemId: `manual-${crypto.randomUUID()}`, order: section.items.length, title: "", details: "",
      facts: kind === "basicInfo" ? ["name", "email", "phone"].map((key) => ({ key,
        label: ({ name: "姓名", email: "邮箱", phone: "电话" } as Record<string, string>)[key],
        value: "", included: false })) : [],
      sourceBlockIds: [], confidence: 1, segmentationConfidence: 1, needsReview: false,
      included: false, origin: "user" as const, editedFields: [],
      ...(supportsHighlights(kind) ? { presentationHighlights: [] } : {})
    }] }));
  };

  const releaseImage = (imageId: string) => {
    void resumeApi.deleteImage(resumeId, imageId).then(() => {
      if (mounted.current) setPendingImages(previous => previous.filter(image => image.imageId !== imageId));
    }).catch(() => { /* 已保存的引用在下一次草稿保存时释放。 */ });
  };
  const removeItem = (kind: ResumeModuleKind, itemId: string) => {
    for(const m of draft?.sections.find(s=>s.kind===kind)?.items.find(i=>i.itemId===itemId)?.supplements?.images ?? []) releaseImage(m.imageId);
    updateSection(kind, (section) => ({
    items: section.items.filter((item) => item.itemId !== itemId).map((item, order) => ({ ...item, order }))
  }));
  };

  // 条目在模块内上下移动：交换位置后按新顺序重编 order，保存时由服务端全量校验
  const moveItemWithin = (kind: ResumeModuleKind, itemId: string, delta: number) =>
    setDraft(previous => previous ? moveResumeItem(previous, kind, itemId, delta) : previous);
  const moveModule = (kind: ResumeModuleKind, delta: number) =>
    setDraft(previous => previous ? moveResumeSection(previous, kind, delta) : previous);
  const dropOnModule = (kind: ResumeModuleKind) => {
    const drag = dragged.current;
    if (drag?.kind === 'section' && draft) {
      const from = draft.sections.find(section => section.kind === drag.section)?.order;
      const to = draft.sections.find(section => section.kind === kind)?.order;
      if (from !== undefined && to !== undefined) moveModule(drag.section, to - from);
    }
    dragged.current = null;
  };
  const dropOnItem = (kind: ResumeModuleKind, itemId: string) => {
    const drag = dragged.current;
    if (drag?.kind === 'item' && drag.section === kind && draft) {
      const section = draft.sections.find(section => section.kind === kind);
      const from = section?.items.find(item => item.itemId === drag.itemId)?.order;
      const to = section?.items.find(item => item.itemId === itemId)?.order;
      if (from !== undefined && to !== undefined) moveItemWithin(kind, drag.itemId, to - from);
    }
    dragged.current = null;
  };

  const moveItem = (from: ResumeModuleKind, itemId: string, to: ResumeModuleKind) => {
    if (!draft || from === to) return;
    const item = draft.sections.find((section) => section.kind === from)?.items.find((entry) => entry.itemId === itemId);
    if (!item) return;
    const moved = item.presentationHighlights?.length ? { ...item, needsReview: true,
      presentationHighlights: item.presentationHighlights.map(highlight => ({ ...highlight, selected: false })),
      editedFields: [...new Set([...(item.editedFields ?? []), 'presentationHighlights'])],
    } : item;
    setDraft({ ...draft, sections: draft.sections.map((section) => {
      if (section.kind === from) return { ...section, items: section.items.filter((entry) => entry.itemId !== itemId)
        .map((entry, order) => ({ ...entry, order })) };
      if (section.kind === to) return { ...section, visible: true, items: [...section.items, { ...moved,
        order: section.items.length }] };
      return section;
    }) });
    setError("");
  };

  const save = async (continueToStyle = false) => {
    if (!draft || !resumeId) return;
    if (uploading.current) { setError("请等待图片上传完成。"); return; }
    const pending = draft.sections.find(s => s.items.some(i => i.needsReview));
    if (continueToStyle && pending) { selectModule(pending.kind); setError("请先完成待核对条目。"); return; }
    let normalized:ResumeDraftV2;
    try{normalized=normalizeEditorLinks(draft);}catch{
      const section=draft.sections.find(section=>section.items.some(item=>item.supplements?.links.some(link=>!validHttpUrl(link.url))));
      if(section)selectModule(section.kind);
      setError('链接须为有效 HTTP(S) 地址。');return;
    }
    const alreadySaved = autosaveRef.current?.status() === "saved";
    setBusy(true); setError(""); setSaveFeedback("");
    try {
      if (continueToStyle) projectConfirmedResumeV3(normalized);
      setDraft(normalized);
      await autosaveRef.current?.flush(normalized);
      if(autosaveRef.current?.status()!=='saved')throw new Error('REVISION_CONFLICT');
      setDialog(null);
      if (continueToStyle){allowLeaveRef.current=true;window.location.assign(`/style/${encodeURIComponent(resumeId)}`);}
      else setSaveFeedback(alreadySaved ? "草稿已保存，无待保存修改。" : "草稿已保存。");
    } catch (cause) {
      // 保存失败走挽留弹窗：改动仍在页面上，可一键重试或继续编辑
      const detail = cause instanceof Error ? cause.message : "保存失败。";
      setDialog({ kind: "saveFailed",
        detail: detail === "REVISION_CONFLICT" ? "草稿已在别处更新，请刷新页面后重试。"
          : detail === "Name and email or phone required" ? "请在基本信息中勾选姓名，以及邮箱或电话，再继续。" : detail,
        retryStyle: continueToStyle });
    } finally { setBusy(false); }
  };

  // 上传条目补充图片：先做类型与体积前置校验，成功后把引用写入草稿
  const uploadSupplementImage = async (kind: ResumeModuleKind, itemId: string, file: File) => {
    if (!resumeId || uploading.current) return;
    const item = draft?.sections.find(s=>s.kind===kind)?.items.find(i=>i.itemId===itemId);
    if ((item?.supplements?.images.length ?? 0) >= 6 || (draft?.sections.flatMap(s=>s.items.flatMap(i=>i.supplements?.images ?? [])).length ?? 0) >= 24) { setImageErrors(prev => ({ ...prev, [itemId]: "每条最多 6 张、整份简历最多 24 张图片。" })); return; }
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setImageErrors(prev => ({ ...prev, [itemId]: "仅支持 PNG、JPG 或 WebP 图片。" })); return;
    }
    if (file.size > 5 * 1024 * 1024) { setImageErrors(prev => ({ ...prev, [itemId]: "每张图片不超过 5MB。" })); return; }
    try {
      uploading.current = true;
      const { imageId } = await resumeApi.uploadImage(resumeId, file, itemId);
      if(!mounted.current) { releaseImage(imageId); return; }
      const target = draftRef.current?.sections.find(section => section.items.some(entry => entry.itemId === itemId));
      if (!target) { await resumeApi.deleteImage(resumeId, imageId); return; }
      immediateSaveRef.current=true;
      updateItem(target.kind, itemId, current => ({ ...current,
        editedFields: [...new Set([...(current.editedFields ?? []), 'supplements'])],
        supplements: { ...(current.supplements ?? { text: "", links: [], images: [] }),
          images: [...(current.supplements?.images ?? []), { imageId, caption: "" }] } }));
      setImageErrors(prev => { const next = { ...prev }; delete next[itemId]; return next; });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "图片上传失败。");
    } finally { uploading.current = false; }
  };

  // 删除简历：确认弹窗后执行，成功即回上传页
  const confirmRemove = async () => {
    if (!resumeId) return;
    setBusy(true); setError("");
    try {
      await resumeApi.remove(resumeId);
      if(cacheScopeRef.current)void removeLocalDelta(cacheScopeRef.current,resumeId).catch(()=>{});
      sessionStorage.removeItem("burp-agent-resume-id");
      sessionStorage.removeItem("burp-agent-file-id");
      window.location.assign("/upload");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除失败。");
      setBusy(false); setDialog(null);
    }
  };

  const createCandidate=async(ocrRequested=false)=>{
    if(!resumeId||!draft)return;
    setBusy(true);setError('');
    try{
      await autosaveRef.current?.flush(draft);
      if(autosaveRef.current?.status()!=='saved')throw new Error('请先解决未保存修改。');
      const revision=autosaveRef.current.latest()?.revision??draft.revision;
      const created=await resumeApi.createCandidate(resumeId,revision,ocrRequested?'fillEmpty':candidateMode,ocrRequested);
      setCandidate(created);setCandidateTaskId(created.taskId);
      sessionStorage.setItem(`burp-reparse-candidate-${resumeId}`,created.taskId);
      setDialog(null);
    }catch(cause){setError(cause instanceof Error?cause.message:'重解析启动失败。');}
    finally{setBusy(false);}
  };
  const applyCandidate=async()=>{
    if(!resumeId||!draft||!candidate)return;
    setBusy(true);setError('');
    try{
      await autosaveRef.current?.flush(draft);
      if(autosaveRef.current?.status()!=='saved')throw new Error('请先解决未保存修改。');
      const revision=autosaveRef.current.latest()?.revision??draft.revision;
      const result=await resumeApi.applyCandidate(resumeId,candidate.taskId,revision);
      const updated=result.draft??(await resumeApi.read(resumeId)).draft;
      baseDraftRef.current=updated;autosaveRef.current?.initialize(updated);setDraft(updated);
      setCandidate(null);setCandidateTaskId('');setDialog(null);
      sessionStorage.removeItem(`burp-reparse-candidate-${resumeId}`);
    }catch(cause){setError(cause instanceof Error?cause.message:'候选应用失败，请重新核对。');}
    finally{setBusy(false);}
  };
  const cancelCandidate=async()=>{
    if(!candidate)return;
    try{const result=await resumeApi.cancelCandidate(resumeId,candidate.taskId);
      setCandidate({...candidate,status:result.status});
      if(result.status==='CANCELLED'){setCandidateTaskId('');sessionStorage.removeItem(`burp-reparse-candidate-${resumeId}`);}
    }catch(cause){setError(cause instanceof Error?cause.message:'取消候选失败。');}
  };

  // 每次点击「作品图库」页签都重新拉取未保存图片，再次点击即重试
  const refreshPendingImages = async () => {
    setImagesLoading(true);
    setImagesError("");
    try { setPendingImages((await resumeApi.pendingImages(resumeId)).images); }
    catch (cause) { setImagesError(cause instanceof Error ? cause.message : "未保存图片读取失败。"); }
    finally { setImagesLoading(false); }
  };
  const recoverImage = (imageId: string, itemId: string) => {
    const target = draft?.sections.find(section => section.items.some(item => item.itemId === itemId));
    const item = target?.items.find(item => item.itemId === itemId);
    const count = draft?.sections.flatMap(section => section.items.flatMap(item => item.supplements?.images ?? [])).length ?? 0;
    if (!target || !item) { setImagesError("请先选择要恢复的条目。"); return; }
    if ((item.supplements?.images.length ?? 0) >= 6 || count >= 24) { setError("每条最多 6 张、整份简历最多 24 张图片。"); return; }
    immediateSaveRef.current=true;
    updateItem(target.kind, itemId, current => ({...current,
      editedFields:[...new Set([...(current.editedFields??[]),'supplements'])],supplements: {
      ...(current.supplements ?? {text:"", links:[], images:[]}),
      images: [...(current.supplements?.images ?? []), {imageId, caption:""}]
    }}));
    selectModule(target.kind);
  };
  const discardPendingImage = async (imageId: string) => {
    setImagesError("");
    try {
      await resumeApi.deleteImage(resumeId, imageId);
      setPendingImages(previous => previous.filter(image => image.imageId !== imageId));
    } catch (cause) { setImagesError(cause instanceof Error ? cause.message : "图片删除失败。"); }
  };
  const recoverLocal=()=>{
    if(!draft||!recoverableDelta)return;
    try{
      setDraft(applyLocalDelta(draft,recoverableDelta,cacheScopeRef.current,resumeId,Date.now()));
      setRecoverableDelta(null);setError('');
    }catch(cause){setError(cause instanceof Error?cause.message:'本地草稿恢复失败。');}
  };
  const downloadLocalDelta=()=>{
    if(!recoverableDelta)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(recoverableDelta,null,2)],{type:'application/json'}));
    const anchor=document.createElement('a');anchor.href=url;anchor.download='简历未保存修改.json';anchor.click();
    setTimeout(()=>URL.revokeObjectURL(url),0);
  };
  const localImageIds = new Set(draft?.sections.flatMap(section => section.items.flatMap(item =>
    (item.supplements?.images ?? []).map(image => image.imageId))) ?? []);
  const recoverableImages = pendingImages.filter(image => !localImageIds.has(image.imageId));
  // 作品图库：已保存图片按编辑器的模块 / 条目显示顺序扁平化，带上所在条目与条目内序号（0 即首图）
  const savedImages = draft ? [...draft.sections].sort((a, b) => a.order - b.order).flatMap(section =>
    [...section.items].sort((a, b) => a.order - b.order).flatMap((item, itemIndex) =>
      (item.supplements?.images ?? []).map((image, imageIndex) =>
        ({ kind: section.kind, item, itemIndex, image, imageIndex })))) : [];
  const savedImageCount = savedImages.length;

  const selectModule = (kind: ResumeModuleKind) => {
    setExpandedKind(kind);
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(`resume-${kind}`)?.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  };
  // 删除条目图片：写回草稿并立即保存，释放服务端已上传的文件；该条目的校验错误随之清除。
  // 条目图片行的「移除图片」与作品图库的「删除图片」共用
  const removeImage = (kind: ResumeModuleKind, itemId: string, imageId: string) => {
    immediateSaveRef.current = true;
    updateItem(kind, itemId, current => ({ ...current,
      editedFields: [...new Set([...(current.editedFields ?? []), 'supplements'])],
      supplements: { ...(current.supplements ?? { text: "", links: [], images: [] }),
        images: (current.supplements?.images ?? []).filter(m => m.imageId !== imageId) } }));
    releaseImage(imageId);
    setImageErrors(prev => { const next = { ...prev }; delete next[itemId]; return next; });
  };
  // 设为首图：数组顺序即展示顺序，把该图片挪到 images[0]；已是首图则不写草稿也不触发保存
  const promoteImage = (kind: ResumeModuleKind, itemId: string, imageId: string) => {
    const images = draft?.sections.find(s => s.kind === kind)?.items.find(i => i.itemId === itemId)?.supplements?.images ?? [];
    if (!images.some(image => image.imageId === imageId) || images[0]?.imageId === imageId) return;
    immediateSaveRef.current = true;
    updateItem(kind, itemId, current => ({ ...current,
      editedFields: [...new Set([...(current.editedFields ?? []), 'supplements'])],
      supplements: { ...(current.supplements ?? { text: "", links: [], images: [] }),
        images: [images.find(image => image.imageId === imageId)!, ...images.filter(image => image.imageId !== imageId)] } }));
  };
  // 图库「定位到条目」：高亮条目、展开所在模块并滚到条目中间（滚动由 locateTarget 的 effect 在提交后执行）；不切页签，用户可以继续在图库操作。
  // 不走 selectModule：它会把页面滚到模块头，与滚到条目互相抢
  const locateEntry = (kind: ResumeModuleKind, itemId: string) => {
    setActiveSourceItem(itemId);
    setExpandedKind(kind);
    setLocateTarget({ itemId });
  };
  const splitTarget = dialog?.kind === 'splitItem'
    ? draft?.sections.find(section=>section.kind===dialog.sectionKind)?.items.find(item=>item.itemId===dialog.itemId)
    : undefined;
  const splitParts = splitTarget?.details.split(/\n\s*\n/).map(part=>part.trim()).filter(Boolean) ?? [];
  const confirmSplit = () => {
    if (dialog?.kind !== 'splitItem' || !draft) return;
    try {
      setDraft(splitResumeItem(draft,dialog.sectionKind,dialog.itemId,splitBoundary,`manual-${crypto.randomUUID()}`));
      setDialog(null);setError('');
    } catch(cause) {setError(cause instanceof Error?cause.message:'拆分失败。');}
  };
  const confirmMerge = () => {
    if (dialog?.kind !== 'mergeItem' || !draft) return;
    try {
      setDraft(mergeResumeItems(draft,dialog.sectionKind,dialog.itemId,dialog.nextId,mergeChoice));
      setDialog(null);setError('');
    } catch(cause) {setError(cause instanceof Error?cause.message:'合并失败。');}
  };

  if (!draft && error) return <AgentChrome phase="confirm" backHref="/upload" backLabel="← 返回上传"
    steps={{ 1: { href: "/upload" } }}>
    <section className="proof-step-page">
      <ProofCard className="proof-error-card">
        <h1>简历不存在或已过期</h1>
        <p>{error}</p>
        <div className="proof-actions" style={{ marginTop: 16 }}>
          {/* 网络抖动等临时错误可原地重读；真正过期时重试只会再次失败 */}
          <ProofButton onClick={() => { setError(""); setReloadKey((key) => key + 1); }}>重试</ProofButton>
          <ProofButton onClick={() => window.location.assign("/upload")}>返回上传</ProofButton>
        </div>
      </ProofCard>
    </section>
  </AgentChrome>;

  return <AgentChrome phase="confirm" backHref="/upload" backLabel="← 返回上传"
    // ⑨ 返回 / 保存草稿 / 重新解析并入顶栏小号按钮，页面不再保留独立状态行；保存状态进底部确认栏摘要
    actions={<>
      <a className="proof-button proof-button--sm" href="/upload">← 返回上传</a>
      <ProofButton className="proof-button--sm" disabled={busy || !draft} onClick={() => void save()}>保存草稿</ProofButton>
      <ProofButton className="proof-button--sm" disabled={busy || !draft || !!candidateTaskId}
        onClick={()=>setDialog({kind:'reparseCandidate'})}>重新解析原 PDF</ProofButton>
      {ocrAvailable&&<ProofButton className="proof-button--sm" disabled={busy || !draft || !!candidateTaskId}
        onClick={()=>void createCandidate(true)}>对无文字页尝试本机 OCR</ProofButton>}
    </>}
    steps={{ 1: { href: "/upload" }, 2: { onClick: () => window.scrollTo({ top: 0, behavior: "instant" }) },
      ...(draft && !busy ? { 3: { onClick: () => void save(true) } } : {}) }}>
    <section className="proof-step-page">
      <StepHeader number={2} title="核对经历，把你的能力补充完整"
        description={`Agent 已按模块整理内容，只有主动勾选的内容会用于作品。原 PDF 与草稿保留至 ${expiresAt ? new Date(expiresAt).toLocaleString("zh-CN") : "上传 30 天后"} 自动删除。`} />
      {error && <p role="alert" className="proof-inline-error">{error}</p>}
      {candidate&&<section className="proof-card" aria-label="重解析候选">
        <h2>重解析候选</h2>
        <p role="status">{candidate.mode==='fillEmpty'?'仅补充空白字段':'覆盖当前内容'} · {candidate.status} {candidate.progress??0}%</p>
        {candidate.errorCode&&<p role="alert">{candidate.errorCode}。当前草稿未更改。</p>}
        {candidate.status==='SUCCEEDED'&&candidate.preview&&<>
          <p>请与当前草稿及右侧原 PDF 对照。应用前若草稿版本变化，服务端会拒绝覆盖。</p>
          {candidate.preview.filter(section=>section.items.length).map(section=><div key={section.kind}>
            <h3>{labels[section.kind as ResumeModuleKind]} · 候选 {section.items.length} 条 / 当前 {draft?.sections.find(item=>item.kind===section.kind)?.items.length??0} 条</h3>
            {section.items.map(item=><article key={item.itemId}><strong>{item.title}</strong><p>{item.details}</p>
              {item.facts.map(fact=><p key={fact.key}>{fact.label}：{fact.value}</p>)}
            </article>)}
          </div>)}
          <ProofButton disabled={busy} onClick={()=>setDialog({kind:'applyCandidate'})}>审核后应用候选</ProofButton>
        </>}
        {['QUEUED','RUNNING'].includes(candidate.status)&&<ProofButton disabled={busy} onClick={()=>void cancelCandidate()}>取消候选解析</ProofButton>}
        {['FAILED','CANCELLED'].includes(candidate.status)&&<ProofButton onClick={()=>{
          setCandidate(null);setCandidateTaskId('');sessionStorage.removeItem(`burp-reparse-candidate-${resumeId}`);
        }}>关闭候选</ProofButton>}
      </section>}
      {recoverableDelta&&<section className="proof-card" aria-label="恢复本机草稿">
        <h2>发现未保存的本机修改</h2>
        <p>这份副本只适用于当前会话和原修订。若另一页面已保存新版本，请先下载差异留存。</p>
        <ProofButton onClick={recoverLocal}>恢复本机修改</ProofButton>
        <ProofButton onClick={downloadLocalDelta}>下载差异</ProofButton>
        <ProofButton onClick={()=>{if(cacheScopeRef.current)void removeLocalDelta(cacheScopeRef.current,resumeId).catch(()=>{});setRecoverableDelta(null);}}>丢弃本机副本</ProofButton>
      </section>}
      {/* 读取中：三栏骨架占位（清单 / 条目卡 / 原文面板），不含任何可操作元素；role=status 让读屏器把它当作加载中的活区域 */}
      {!draft && <div className="proof-confirm-layout proof-confirm-skeleton" role="status" aria-busy="true" aria-label="正在读取草稿">
        <div aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <span key={index} className="proof-skeleton-line" />)}</div>
        <div aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <div key={index} className="proof-skeleton-card" />)}</div>
        <div aria-hidden="true" className="proof-skeleton-card proof-skeleton-card--pdf" />
      </div>}
      {draft && <div className="proof-confirm-layout"
        style={sourceWidth === null ? undefined : { "--proof-source-width": `${sourceWidth}px` } as CSSProperties}>
        <ModuleChecklist entries={[...draft.sections].sort((a,b)=>a.order-b.order).map((section) => ({ kind: section.kind,
          label: labels[section.kind], pending: section.items.some((item) => item.needsReview),
          pendingCount: section.items.filter((item) => item.needsReview).length }))}
          activeKind={expandedKind} onSelect={selectModule} />
        <div className="proof-editor-column">
          {[...draft.sections].sort((a,b)=>a.order-b.order).map((section) => <ModuleCard key={section.kind} kind={section.kind}
            label={labels[section.kind]} section={section} expanded={expandedKind === section.kind}
            pendingSuggestions={section.items.filter((item) => suggestionState(item, section.kind) === "undecided").length}
            onMoveUp={() => moveModule(section.kind,-1)} onMoveDown={() => moveModule(section.kind,1)}
            onDragStart={() => {dragged.current={kind:'section',section:section.kind};}}
            onDrop={() => dropOnModule(section.kind)}
            onToggleExpand={() => setExpandedKind(expandedKind === section.kind ? null : section.kind)}
            onVisibleChange={(visible) => { if (!visible && section.items.some(i=>i.needsReview)) setDialog({kind:"hideSection",sectionKind:section.kind}); else updateSection(section.kind, () => ({visible})); }}
            onAddItem={() => addItem(section.kind)}>
            {[...section.items].sort((a,b)=>a.order-b.order).map((item, index) => <EntryCard key={item.itemId} kind={section.kind}
              label={labels[section.kind]} item={item} index={index} total={section.items.length} visible={section.visible}
              canAddFacts={section.kind === "basicInfo" || section.kind === "jobIntent"}
              moduleOptions={moduleOptions}
              sourceExcerpt={item.sourceBlockIds.map((id) => blocksById[id])
                .filter(Boolean)}
              onPatchItem={(patch) => patchItem(section.kind, item.itemId, patch)}
              onSuggestion={(action) => chooseSuggestion(section.kind, item.itemId, action)}
              canUndoSuggestion={suggestionUndo.current.has(item.itemId)}
              onPatchFactValue={(factKey, value) => updateItem(section.kind, item.itemId, (current) => ({ ...current,
                editedFields:[...new Set([...(current.editedFields ?? []),`fact:${factKey}`])],
                facts: current.facts.map((fact) => fact.key === factKey ? { ...fact, value } : fact) }))}
              onIncludeFact={(factKey, included) => includeFact(section.kind, item.itemId, factKey, included)}
              onAddFact={(label, value) => applyFact(section.kind, item.itemId,
                {key:`custom-${crypto.randomUUID()}`,label,value,included:false})}
              onPatchFactLabel={(factKey, label) => {
                const fact = item.facts.find(fact => fact.key === factKey);
                return fact ? applyFact(section.kind,item.itemId,{...fact,label}) : "字段不存在，请刷新草稿。";
              }}
              onUploadImage={(file) => { void uploadSupplementImage(section.kind, item.itemId, file); }}
              imageError={imageErrors[item.itemId]}
              onRemoveImage={(imageId) => removeImage(section.kind, item.itemId, imageId)}
              imageUrl={(imageId) => resumeApi.imageUrl(resumeId, imageId)}
              onMoveUp={() => moveItemWithin(section.kind, item.itemId, -1)}
              onMoveDown={() => moveItemWithin(section.kind, item.itemId, 1)}
              onDragStart={() => {dragged.current={kind:'item',section:section.kind,itemId:item.itemId};}}
              onDrop={() => dropOnItem(section.kind,item.itemId)}
              onSplit={['workExperience','projects','awards','campusExperience'].includes(section.kind)
                ? () => {setSplitBoundary(1);setDialog({kind:'splitItem',sectionKind:section.kind,itemId:item.itemId});} : undefined}
              onMerge={['workExperience','projects','awards','campusExperience'].includes(section.kind) && index < section.items.length-1
                ? () => {setMergeChoice('combine');setDialog({kind:'mergeItem',sectionKind:section.kind,itemId:item.itemId,
                    nextId:[...section.items].sort((a,b)=>a.order-b.order)[index+1].itemId});} : undefined}
              onRequestRemove={() => setDialog({ kind: "removeItem", sectionKind: section.kind, itemId: item.itemId })}
              onMoveTo={(to) => moveItem(section.kind, item.itemId, to)}
              onLocateSource={(page) => { setSourcePage(page); setSourceTab("pdf"); setActiveSourceItem(item.itemId); }}
              active={activeSourceItem === item.itemId} />)}
          </ModuleCard>)}
        </div>
        {/* ⑦ 原文面板：页签切换同一块面板的内容；图片区跟随面板在窄屏沉底，data-tab 供 CSS 在图片页签下解除粘性 */}
        <aside className="proof-pdf-panel" id="resume-source-panel" aria-label="原 PDF 预览" data-tab={sourceTab}>
          {/* 分割条挂在面板左外侧，随面板一起粘在视口内 */}
          <SourceColumnResizer value={sourceWidth} onChange={changeSourceWidth} controls="resume-source-panel" />
          <div className="proof-source-tabs" role="tablist" aria-label="原文对照">
            <button type="button" role="tab" id="source-tab-pdf" aria-selected={sourceTab === "pdf"} aria-controls="source-panel-pdf" onClick={() => setSourceTab("pdf")}>PDF 原文</button>
            <button type="button" role="tab" id="source-tab-images" aria-selected={sourceTab === "images"} aria-controls="source-panel-images" onClick={() => { setSourceTab("images"); void refreshPendingImages(); }}>作品图库{savedImageCount ? ` (${savedImageCount})` : ""}</button>
          </div>
          {/* iframe 只隐藏不卸载：切回 PDF 时不重新加载、保留阅读位置 */}
          <div role="tabpanel" id="source-panel-pdf" aria-labelledby="source-tab-pdf" hidden={sourceTab !== "pdf"}>
            <iframe title="原 PDF 预览" src={resumeApi.sourceUrl(resumeId) + (sourcePage ? `#page=${sourcePage}` : "")} />
          </div>
          {sourceTab === "images" && <div role="tabpanel" id="source-panel-images" aria-labelledby="source-tab-images">
          {/* 作品图库：上半是已保存图片（数组第一张即条目首图，可设为首图 / 删除 / 定位），下半是未保存图片 */}
          <section className="proof-card" aria-label="作品图库">
            <h2>作品图库</h2>
            {savedImages.length === 0 && <p>暂无已保存图片，在条目里上传后会出现在这里。</p>}
            {savedImages.length > 0 && <div className="proof-gallery-grid">{savedImages.map(({ kind, item, itemIndex, image, imageIndex }, n) => <article key={image.imageId}
              data-first={imageIndex === 0 || undefined}>
              <img src={resumeApi.imageUrl(resumeId, image.imageId)} alt={`图库图片 ${n + 1}`} />
              <p>{labels[kind]} · {item.title || `条目 ${itemIndex + 1}`}</p>
              {image.caption && <p>{image.caption}</p>}
              {imageIndex === 0 && <span className="proof-gallery-first">首图</span>}
              <ProofButton variant="quiet" disabled={imageIndex === 0} onClick={() => promoteImage(kind, item.itemId, image.imageId)}>设为首图</ProofButton>
              <ProofButton variant="quiet" onClick={() => removeImage(kind, item.itemId, image.imageId)}>删除图片</ProofButton>
              <ProofButton variant="quiet" onClick={() => locateEntry(kind, item.itemId)}>定位到条目</ProofButton>
            </article>)}</div>}
          </section>
          <section className="proof-card" aria-label="未保存图片">
            <h2>未保存图片{recoverableImages.length ? ` (${recoverableImages.length})` : ""}</h2>
            {imagesLoading && <p role="status">正在读取未保存图片…</p>}
            {imagesError && <p role="alert">{imagesError}</p>}
            {!imagesLoading && !imagesError && recoverableImages.length === 0 && <p>暂无未保存图片。</p>}
            {recoverableImages.length > 0 && <>
            <p>这些上传尚未进入已保存草稿，仍会占用图片额度。可恢复到条目或删除；请保留其他编辑页面仍在使用的图片。</p>
            <div className="resume-image-grid">{recoverableImages.map((image, index) => {
              const preferred = recoveryTargets[image.imageId] ?? image.itemId;
              const targetId = draft.sections.some(section => section.items.some(item => item.itemId === preferred)) ? preferred! : "";
              return <article key={image.imageId}>
                <img src={resumeApi.imageUrl(resumeId, image.imageId)} alt={`未保存图片 ${index + 1}`} />
                <label className="proof-field"><span>恢复到条目 {index + 1}</span>
                  <select value={targetId} onChange={event => setRecoveryTargets(previous => ({...previous, [image.imageId]:event.target.value}))}>
                    <option value="">请选择条目</option>
                    {draft.sections.flatMap(section => section.items.map((item, itemIndex) => <option key={item.itemId} value={item.itemId}>{labels[section.kind]} · {item.title || `条目 ${itemIndex + 1}`}</option>))}
                  </select>
                </label>
                <ProofButton disabled={!targetId} onClick={() => recoverImage(image.imageId, targetId)}>恢复图片 {index + 1}</ProofButton>
                <ProofButton onClick={() => void discardPendingImage(image.imageId)}>删除未保存图片 {index + 1}</ProofButton>
              </article>;
            })}</div>
            </>}
          </section>
          </div>}
        </aside>
      </div>}
      {draft && (!hasName || !hasContact) && <p className="proof-confirm-hint" id="resume-confirm-hint">
        请在基本信息中勾选姓名，以及邮箱或电话，再继续。<a href="#resume-basicInfo">返回基本信息 ↑</a>
      </p>}
      {/* ⑨ 底部粘性确认栏：摘要（模块进度 · 保存状态，全页唯一 status）→ 删除 → 主按钮 */}
      <div className="proof-actions proof-confirm-actions">
        <p className="proof-confirm-summary" role="status">
          {!draft ? "正在读取草稿…"
            : pendingSections > 0
              ? <span data-pending="true">还有 {pendingSections} 个模块待确认</span>
              : <span>✓ {draft.sections.length - pendingSections} / {draft.sections.length} 模块已核对</span>}
          {draft ? ` · ${saveMessage}` : ""}
        </p>
        <ProofButton variant="quiet" className="proof-danger-link" disabled={busy}
          onClick={() => setDialog({ kind: "removeResume" })}>删除本次简历</ProofButton>
        <ProofButton variant="primary" disabled={busy || !draft}
          aria-describedby={draft && (!hasName || !hasContact) ? "resume-confirm-hint" : undefined}
          onClick={() => void save(true)}>确认并选择风格 →</ProofButton>
      </div>
    </section>
    <ConfirmDialog open={dialog?.kind === "hideSection"} title="隐藏待核对模块"
      description="确认不展示该模块？内容会保留，待核对标记将清除。" confirmLabel="确认隐藏"
      onConfirm={() => { if (dialog?.kind === "hideSection") updateSection(dialog.sectionKind, s=>({visible:false,items:s.items.map(i=>({...i,needsReview:false}))})); setDialog(null); }} onClose={() => setDialog(null)} />
    <ConfirmDialog open={dialog?.kind==='reparseCandidate'} title="重新解析原 PDF"
      description={<><p>先保存当前修改，再在同一份简历上创建待审核候选；原草稿会保持可用。</p>
        <label>应用方式<select value={candidateMode} onChange={event=>setCandidateMode(event.target.value as typeof candidateMode)}>
          <option value="fillEmpty">仅补充空白字段，保留人工编辑</option>
          <option value="overwrite">覆盖当前内容，保留可恢复历史</option>
        </select></label></>}
      confirmLabel="开始解析" busy={busy} onConfirm={()=>void createCandidate()} onClose={()=>setDialog(null)} />
    <ConfirmDialog open={dialog?.kind==='applyCandidate'} title="应用重解析候选"
      description={candidate?.mode==='overwrite'
        ?'将以候选内容及顺序替换当前草稿；当前版本会保留在历史中。'
        :'只填未编辑的空白字段，新条目会标记待核对；人工修改和补充资产保留。'}
      confirmLabel="确认应用" busy={busy} onConfirm={()=>void applyCandidate()} onClose={()=>setDialog(null)} />
    <ConfirmDialog open={dialog?.kind === "removeItem"} title="删除条目"
      description="删除该条目及其补充内容？此操作不可撤销。" confirmLabel="确认删除"
      onConfirm={() => { if (dialog?.kind === "removeItem") removeItem(dialog.sectionKind, dialog.itemId); setDialog(null); }}
      onClose={() => setDialog(null)} />
    <ConfirmDialog open={dialog?.kind === 'splitItem'} title="拆分条目" confirmLabel="确认拆分"
      description={<><p>请选择两段经历之间的边界。第一条保留补充内容，第二条需要重新核对。</p>
        <p>{splitTarget?.details}</p><label>拆分位置<select value={splitBoundary}
          onChange={event=>setSplitBoundary(Number(event.target.value))}>
          {splitParts.slice(1).map((_,index)=><option key={index} value={index+1}>第 {index+1} 段后</option>)}
        </select></label></>}
      onConfirm={confirmSplit} onClose={() => setDialog(null)} />
    <ConfirmDialog open={dialog?.kind === 'mergeItem'} title="合并条目" confirmLabel="确认合并"
      description={<><p>选择两条经历的补充内容归属；超出单条上限时请先调整。</p>
        <label>补充内容<select value={mergeChoice}
          onChange={event=>setMergeChoice(event.target.value as typeof mergeChoice)}>
          <option value="combine">合并两条</option><option value="first">保留前一条</option>
          <option value="second">保留后一条</option>
        </select></label></>}
      onConfirm={confirmMerge} onClose={() => setDialog(null)} />
    <ConfirmDialog open={dialog?.kind === "removeResume"} title="删除简历与原 PDF"
      description="确定删除这份简历、原 PDF 和解析草稿吗？此操作无法撤销。" confirmLabel="确认删除"
      busy={busy} onConfirm={() => void confirmRemove()} onClose={() => setDialog(null)} />
    <ConfirmDialog open={dialog?.kind === "saveFailed"} title="保存失败"
      description={dialog?.kind === "saveFailed" ? <>
        <p>{dialog.detail}</p>
        <p>本次修改尚未保存，改动会保留在页面上。你可以重试保存，或先继续编辑。</p>
      </> : null}
      confirmLabel="重试保存" busy={busy}
      onConfirm={() => { if (dialog?.kind === "saveFailed") void save(dialog.retryStyle); }}
      onClose={() => setDialog(null)} />
    <ConfirmDialog open={dialog?.kind==='leave'} title="离开当前编辑页"
      description="尚有未保存修改。本机副本会保留到原 PDF 到期；离开前可继续编辑并重试保存。"
      confirmLabel="保留副本并离开" onConfirm={()=>{if(dialog?.kind==='leave'){allowLeaveRef.current=true;window.location.assign(dialog.href);}}}
      onClose={()=>setDialog(null)} />
  </AgentChrome>;
}
