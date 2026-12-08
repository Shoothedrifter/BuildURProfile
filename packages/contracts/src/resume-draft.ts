import { resumeV1View, resumeDisplayContent, resumeItemHasContent, validHttpUrl } from './resume-v2.mjs';
import schema from '../schema/resume-draft.v1.json' with { type: 'json' };
import schemaV2 from '../schema/resume-draft.v2.json' with { type: 'json' };
import { cleanStructuredResume } from './validation.mjs';
import type { DesignConfig, PresentationHighlight, ResumeContent, ResumeDisplayItem, StructuredResumeV1, StructuredResumeV2, StructuredResumeV3 } from './config';
import { automaticDraftHighlightIds, highlightConflictsWithText, highlightIsPrivate, supportsHighlights, validDraftHighlights } from './presentation-highlights.mjs';
import { validateResumeSource, validateSchema } from './resume-source.ts';
export const RESUME_MODULE_MAPPING = { basicInfo: 'hero-profile', jobIntent: 'job-intent-strip', selfEvaluation: 'intro-card', education: 'education-timeline', workExperience: 'work-timeline', projects: 'project-stacked-cards', awards: 'award-badges', campusExperience: 'campus-timeline', skills: 'skill-tags', other: 'free-content-card' } as const;
export type ResumeModuleKind = keyof typeof RESUME_MODULE_MAPPING;
export type DraftFact = { key: string; label: string; value: string; included: boolean };
export type DraftPresentationHighlight = PresentationHighlight & {
  selected: boolean;
  origin: 'source' | 'user';
  sourceBlockId?: string;
};
// 条目补充内容：用户手写的补充文字、相关链接与上传图片（可选字段，历史草稿没有）
export type ItemSupplements = { text: string; links: { label?: string; url: string }[]; images: { imageId: string; caption: string }[] };
// sourceText：条目对应的简历原文摘录（可选），作品集详情展开按需展示，旧草稿无此键
export type ResumeDraftItem = { itemId: string; order: number; title: string; details: string; facts: DraftFact[]; sourceBlockIds: string[]; confidence: number; segmentationConfidence: number; needsReview: boolean; included: boolean; origin: 'agent' | 'user'; supplements?: ItemSupplements; sourceText?: string; presentationHighlights?: DraftPresentationHighlight[] };
export type ResumeDraftSection = { id: ResumeModuleKind; kind: ResumeModuleKind; mappedDesignModule: string; order: number; visible: boolean; items: ResumeDraftItem[] };
export type ResumeDraftV1 = { version: 'resume-draft-v1'; resumeId: string; fileId: string; revision: number; sections: ResumeDraftSection[] };
export type ResumeDraftItemV2 = ResumeDraftItem & { editedFields: string[]; derivedFromItemId?: string };
export type ResumeDraftSectionV2 = Omit<ResumeDraftSection, 'items'> & { items: ResumeDraftItemV2[] };
export type ResumeDraftV2 = Omit<ResumeDraftV1, 'version' | 'sections'> & { version: 'resume-draft-v2'; sections: ResumeDraftSectionV2[] };
const editableField = /^(title|details|sourceText|included|supplements|needsReview|presentationHighlights|fact:[A-Za-z0-9][A-Za-z0-9_-]{0,99})$/;
export function normalizeResumeDraft(raw: unknown): ResumeDraftV2 {
  if ((raw as {version?: string})?.version === 'resume-draft-v2') {
    validateSchema(raw, schemaV2);
    return structuredClone(raw as ResumeDraftV2);
  }
  const draft = validateShape(raw);
  return { ...draft, version: 'resume-draft-v2', sections: draft.sections.map(section => ({
    ...section, items: section.items.map(item => ({ ...item, editedFields: [] }))
  })) };
}
export const SITE_IDENTITY_FIELDS = { name: '姓名', email: '邮箱', phone: '电话' } as const;
export type SiteIdentityKey = keyof typeof SITE_IDENTITY_FIELDS;
export const SITE_IDENTITY_FACT_KEYS: ReadonlySet<string> = new Set(Object.keys(SITE_IDENTITY_FIELDS));

/** 旧草稿可能在多条记录里保存同一字段。编辑器和投影按同一顺序选择首个公开的非空值。 */
export function readSiteIdentityFacts(section: ResumeDraftSection | undefined) {
  const selected = new Map<string, { itemId: string; fact: DraftFact }>();
  for (const item of [...(section?.items ?? [])].sort((a, b) => a.order - b.order)) {
    for (const fact of item.facts) {
      if (fact.included && fact.value.trim() && SITE_IDENTITY_FACT_KEYS.has(fact.key) && !selected.has(fact.key)) {
        selected.set(fact.key, { itemId: item.itemId, fact });
      }
    }
  }
  return selected;
}
/** 解析草稿入库时给网站身份字段套上默认勾选：只动基本信息里有值且尚未勾选的姓名 / 邮箱 / 电话，不写 editedFields。 */
export function selectSiteIdentityFacts(draft: ResumeDraftV2): ResumeDraftV2 {
  return { ...draft, sections: draft.sections.map(section => section.kind !== 'basicInfo' ? section : {
    ...section, items: section.items.map(item => ({ ...item, facts: item.facts.map(fact =>
      fact.included || !fact.value.trim() || !SITE_IDENTITY_FACT_KEYS.has(fact.key) ? fact : { ...fact, included: true }) }))
  }) };
}
export function validateResumeDraftV2(raw: unknown, rawSource: unknown): ResumeDraftV2 {
  validateSchema(raw, schemaV2);
  const draft = raw as ResumeDraftV2;
  const source = validateResumeSource(rawSource);
  const unique = (values: unknown[]) => new Set(values).size === values.length;
  const allIds = draft.sections.flatMap(section => section.items.map(item => item.itemId));
  const sourceIds = new Set(source.blocks.map(block => block.blockId));
  if (draft.fileId !== source.fileId || !unique(draft.sections.map(section => section.kind))
      || !unique(allIds) || draft.sections.some(section => section.id !== section.kind
        || section.mappedDesignModule !== RESUME_MODULE_MAPPING[section.kind]
        || !unique(section.items.map(item => item.order))
        || section.items.some(item => item.origin === 'agent' && !item.sourceBlockIds.length
          || !unique(item.sourceBlockIds) || item.sourceBlockIds.some(id => !sourceIds.has(id))
          || !unique(item.facts.map(fact => fact.key)) || !unique(item.editedFields)
          || !validDraftHighlights(section.kind, item)
          || item.editedFields.some(field => !editableField.test(field))))
      || !unique(draft.sections.map(section => section.order))
      || draft.sections.some(section => section.order < 0 || section.order > 9
        || section.items.some(item => item.order < 0 || item.order >= section.items.length))) {
    throw new Error('Invalid draft v2');
  }
  return structuredClone(draft);
}
function validateShape(raw: unknown): ResumeDraftV1 {
  validateSchema(raw, schema);
  const draft = raw as ResumeDraftV1;
  const unique = (values: unknown[]) => new Set(values).size === values.length;
  if (!unique(draft.sections.map(s => s.kind)) || !unique(draft.sections.map(s => s.order)) || !unique(draft.sections.flatMap(s => s.items.map(i => i.itemId)))) throw new Error('Duplicate module/item');
  for (const s of draft.sections) {
    if (s.id !== s.kind || s.mappedDesignModule !== RESUME_MODULE_MAPPING[s.kind] || !unique(s.items.map(i => i.order))) throw new Error('Invalid module mapping/order');
    for (const i of s.items) if (i.origin === 'agent' && !i.sourceBlockIds.length || !unique(i.sourceBlockIds) || !unique(i.facts.map(f => f.key)) || !validDraftHighlights(s.kind, i)) throw new Error('Invalid evidence/facts');
  }
  const images = draft.sections.flatMap(s => s.items.flatMap(i => i.supplements?.images ?? []));
  if (images.length > 24) throw new Error('每份简历最多 24 张图片。');
  for (const s of draft.sections) for (const i of s.items) for (const link of i.supplements?.links ?? []) if (!validHttpUrl(link.url)) throw new Error('链接须为有效 HTTP(S) 地址。');
  return structuredClone(draft);
}
/** Cross-reference checks require the actual same-file source, never model-supplied IDs. */
export function validateResumeDraft(raw: unknown, rawSource: unknown): ResumeDraftV1 {
  const draft = validateShape(raw), source = validateResumeSource(rawSource);
  const ids = new Set(source.blocks.map(b => b.blockId));
  if (draft.fileId !== source.fileId || draft.sections.some(s => s.items.some(i => i.sourceBlockIds.some(id => !ids.has(id))))) throw new Error('Unknown PDF evidence');
  return draft;
}
/** Explicit allowlist projection. Private provenance and hidden values never enter generation. */
export function projectConfirmedResume(raw: ResumeDraftV1 | ResumeDraftV2): ResumeContent {
  if (raw.version === 'resume-draft-v2') validateSchema(raw, schemaV2);
  const draft = raw.version === 'resume-draft-v2'
    ? validateShape({ ...raw, version: 'resume-draft-v1', sections: raw.sections.map(section => ({
        ...section, items: section.items.map(({ editedFields: _editedFields, derivedFromItemId: _derivedFromItemId, ...item }) => item)
      })) })
    : validateShape(raw);
  // needsReview 只是 Agent 留下的置信度信号：条目去留由模块显示开关与逐条编辑决定，不再拦投影
  const sections = (Object.keys(RESUME_MODULE_MAPPING) as ResumeModuleKind[]).flatMap(kind => {
    const s = draft.sections.find(s => s.kind === kind)!;
    if (!s.visible) return [];
    const items = [...s.items].sort((a,b) => a.order-b.order).map(i => {
      const hidden = i.facts.filter(f => !f.included && f.value).map(f => f.value);
      const safe = (text: string) => hidden.some(v => text.includes(v)) ? '' : text;
      const supplement = {text:i.supplements?.text ?? '', links:(i.supplements?.links ?? []).map(l=>({label:l.label ?? '',url:l.url})),images:i.supplements?.images ?? []};
      if (hidden.some(v => [supplement.text,...supplement.links.flatMap(l=>[l.label,l.url,decodeURIComponent(l.url)]),...supplement.images.map(m=>m.caption)].some(t=>t.includes(v)))) throw new Error('补充内容包含未勾选字段，请移除后重试。');
      // 详情原文同样不得携带未勾选字段的值；基本信息/求职意向固定投影为空串
      if (!['basicInfo','jobIntent'].includes(kind) && hidden.some(v => (i.sourceText ?? '').includes(v))) throw new Error('详情原文包含未勾选字段，请删改后再试。');
      return {itemId:i.itemId,title: ['basicInfo','jobIntent'].includes(kind)?'':safe(i.title),details:['basicInfo','jobIntent'].includes(kind)?'':safe(i.details), facts:i.facts.filter(f=>f.included).map(({key,label,value})=>({key,label,value})),supplement,sourceText:['basicInfo','jobIntent'].includes(kind)?'':(i.sourceText ?? '')};
    });
    return items.length ? [{kind,items}] : [];
  });
  const resume = cleanStructuredResume({version:'resume-v2',sections}) as unknown as StructuredResumeV2;
  const structured = cleanStructuredResume(resumeV1View(resume)) as unknown as StructuredResumeV1;
  const basic = (key: string) => structured.basicInfo.find(f => f.key === key)?.value.trim() ?? '';
  if (!basic('name') || !(basic('email') || basic('phone'))) throw new Error('Name and email or phone required');
  const content = resumeDisplayContent(resume) as ResumeContent;
  // Reserve the exact fixed assessment envelope using the longest supported role.
  const envelope = { role: 'frontend-creative-developer', answers: {
    'e-presence': 3, 'e-type': 3, 'k-pace': 3, 'k-cards': 3,
    'p-tone': 3, 'p-strength': 3, 's-browse': 3, 's-control': 3
  }, content };
  if (new TextEncoder().encode(JSON.stringify(envelope)).byteLength > 256 * 1024) {
    throw new Error('生成内容超过 256 KiB，请精简展示内容；草稿内容未被截断。');
  }
  return content;
}

export function projectConfirmedResumeV3(raw: ResumeDraftV2): ResumeContent {
  const draft = normalizeResumeDraft(raw);
  // Site identity is independent of the optional resume-style basic-info module.
  // Keep the draft's existing privacy choices and project the same values as the editor.
  const identity = readSiteIdentityFacts(draft.sections.find(section => section.kind === 'basicInfo'));
  const siteDraft = { ...draft, sections: draft.sections.map(section => section.kind === 'basicInfo'
    ? { ...section, visible: true, items: section.items.map(item => ({ ...item,
      facts: item.facts.map(fact => ({ ...fact, included: identity.get(fact.key)?.fact === fact })),
      supplements: { text: '', links: [], images: [] } })) }
    : section) };
  const previous = projectConfirmedResume(siteDraft);
  const v2 = previous.resume as StructuredResumeV2;
  const sections = v2.sections.map(section => {
    const privateSection = draft.sections.find(entry => entry.kind === section.kind)!;
    const originals = new Map(privateSection.items.map(item => [item.itemId, item]));
    const projected = section.items.map(item => projectHighlights(section.kind, item, originals.get(item.itemId)!));
    return { kind: section.kind, order: privateSection.order,
      items: projected.filter(resumeItemHasContent).map((item,index)=>({...item,order:index})) };
  }).filter(section=>section.items.length).sort((a,b)=>a.order-b.order);
  const resume = cleanStructuredResume({version:'resume-v3',sections}) as StructuredResumeV3;
  const content = resumeDisplayContent(resume) as ResumeContent;
  const envelope = {role:'frontend-creative-developer',answers:{
    'e-presence':3,'e-type':3,'k-pace':3,'k-cards':3,'p-tone':3,
    'p-strength':3,'s-browse':3,'s-control':3},content};
  if (new TextEncoder().encode(JSON.stringify(envelope)).byteLength > 256 * 1024)
    throw new Error('生成内容超过 256 KiB，请精简展示内容；草稿内容未被截断。');
  return content;
}

/** Only explicit, short headings can become animated labels; never truncate skill prose. */
export function skillShortLabels(skills: readonly string[]): string[] {
  return skills.flatMap((skill) => {
    const heading = skill.match(/^([^\n：:]{1,24})\s*[:：]/u)?.[1]?.trim();
    return heading ? [heading] : [];
  });
}

export function withConfirmedResume(config: DesignConfig, draft: ResumeDraftV2): DesignConfig {
  const content = projectConfirmedResumeV3(draft);
  return { ...config, content, marquee: { ...config.marquee, items: skillShortLabels(content.expertise.skills) } };
}

function projectHighlights(kind: ResumeModuleKind, published: ResumeDisplayItem, item: ResumeDraftItemV2): ResumeDisplayItem {
  if (item.presentationHighlights === undefined || !supportsHighlights(kind)) return published;
  const hidden = item.facts.filter(fact => !fact.included && fact.value).map(fact => fact.value);
  const confirmedTexts = [item.title, item.details, ...item.facts.filter(fact => fact.included)
    .map(fact => fact.label + '：' + fact.value)];
  const automatic = automaticDraftHighlightIds(kind, { ...item, sourceText: published.sourceText });
  const presentationHighlights = item.presentationHighlights
    .filter(highlight => (highlight.selected || automatic.has(highlight.id))
      && !highlightIsPrivate(highlight, hidden)
      && !highlightConflictsWithText(kind, highlight, confirmedTexts))
    .map(({ id, type, label, value, unit, level }) => ({
      id, type, label: label.trim(), value, unit, ...(level === undefined ? {} : { level })
    }));
  return { ...published, presentationHighlights };
}
