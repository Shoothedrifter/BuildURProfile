import layoutSchema from '../schema/resume-layout.v1.json' with {type:'json'};
import planSchema from '../schema/resume-parse-plan.v2.json' with {type:'json'};
import planSchemaV3 from '../schema/resume-parse-plan.v3.json' with {type:'json'};
import sourceSchema from '../schema/resume-source.v3.json' with {type:'json'};
import {comparableEmail, decorationOnly, lowercaseEmail, normalizeEvidence, removeWhitespace} from './resume-unicode.ts';
import { validateSchema } from './resume-source.ts';
import type { PdfBlock } from './resume-source.ts';
import type { ResumeModuleKind } from './resume-draft.ts';

export type LayoutRef = {spanId:string; start:number; end:number};
export type LayoutSpan = Omit<PdfBlock,'blockId'|'readingOrder'> & {
  spanId:string; sourceType:'pdf'|'ocr'; ocrConfidence:number|null;
};
type Metadata = {fileId:string; sourceRevision:string; extractionVersion:'canonical-layout-v1';
  uploadedAt:string; expiresAt:string; pageCount:number};
export type ResumeLayoutV1 = Metadata & {
  version:'resume-layout-v1'; documentHash:string; pages:{page:number;width:number;height:number}[];
  spans:LayoutSpan[]; rules:{page:number;bbox:number[]}[];
};
export type LayoutAnchor = {anchorId:string;kind:ResumeModuleKind;sourceRefs:LayoutRef[];needsReview:boolean};
export type IdentityField = {key:'name'|'phone'|'email';label:string;value:string;sourceRefs:LayoutRef[];confidence:number};
export type ResumeParsePlanV2 = {version:'resume-parse-plan-v2';fileId:string;sourceRevision:string;
  anchors:LayoutAnchor[];identityFields:IdentityField[];nonContentRefs:(LayoutRef & {reason:'heading'|'decoration'|'duplicate'})[]};
export type StructureFailureCode = 'MODEL_TIMEOUT'|'MODEL_UNAVAILABLE'|'INVALID_PROPOSAL'|'INPUT_LIMIT';
export type ResumeParsePlanV3 = Omit<ResumeParsePlanV2,'version'> & {version:'resume-parse-plan-v3';
  planning:{method:'model'|'rules-fallback';reasonCode:StructureFailureCode|null}};
type SourceBlock = PdfBlock & {sourceType:'pdf'|'ocr';ocrConfidence:number|null;sourceRefs:LayoutRef[]};
export type ResumeSourceV3 = Metadata & {version:'resume-source-v3';blocks:SourceBlock[]};

function requireValid(condition:unknown): asserts condition {
  if (!condition) throw new Error('INVALID_LAYOUT_PLAN');
}

function structure(raw:unknown, schema:unknown) {
  // The legacy schema walker uses the JS 'in' operator. At this boundary
  // inherited property names must never count as declared JSON fields.
  function plainJson(value:unknown):void {
    if (typeof value === 'string') {
      requireValid(!/[\uD800-\uDFFF]/u.test(value));
    } else if (Array.isArray(value)) {
      value.forEach(plainJson);
    } else if (value !== null && typeof value === 'object') {
      requireValid(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
      for (const [key, child] of Object.entries(value)) {
        requireValid(!Object.hasOwn(Object.prototype,key));
        plainJson(child);
      }
    }
  }
  try {
    validateSchema(raw, schema);
    plainJson(raw);
  }
  catch { throw new Error('INVALID_LAYOUT_PLAN'); }
}

function retention(raw:Metadata) {
  const dates = [raw.uploadedAt,raw.expiresAt].map(t => {
    const millis = Date.parse(t);
    requireValid(!t.startsWith('0000-') && Number.isFinite(millis) && new Date(millis).toISOString().replace('.000Z','Z') === t);
    return millis;
  });
  requireValid(dates[1] - dates[0] === 30 * 86400000);
}
function provenance(raw:LayoutSpan | SourceBlock) {
  const c = raw.ocrConfidence;
  requireValid(raw.sourceType === 'pdf' ? c === null : typeof c === 'number' && Number.isFinite(c) && c>=0 && c<=1);
}

export function validateResumeLayout(raw:unknown):ResumeLayoutV1 {
  structure(raw,layoutSchema);
  const layout = raw as ResumeLayoutV1;
  retention(layout);
  const pages = new Map(layout.pages.map(p => [p.page,p]));
  requireValid(pages.size === layout.pageCount && layout.pages.length === layout.pageCount);
  for (const p of pages.values()) requireValid(p.page<=layout.pageCount && p.width>0 && p.height>0);
  requireValid(new Set(layout.spans.map(s => s.spanId)).size === layout.spans.length);
  let length = 0;
  for (const s of layout.spans) {
    provenance(s);
    requireValid(removeWhitespace(s.text));
    length += Array.from(s.text).length;
  }
  requireValid(length<=200000);
  for (const item of [...layout.spans,...layout.rules]) {
    const p = pages.get(item.page);
    const [x,y,r,b] = item.bbox;
    requireValid(p && x<=r && y<=b && r<=p.width && b<=p.height);
  }
  return structuredClone(layout);
}

function append<T>(map:Map<string,T[]>, key:string, value:T) {
  const group = map.get(key);
  if (group) group.push(value);
  else map.set(key,[value]);
}

function identityCharacters(key:IdentityField['key'],text:string) {
  const value = removeWhitespace(normalizeEvidence(text));
  return key==='phone' ? value.replace(/[()-]/g,'') : value;
}

function comparison(key:IdentityField['key'],text:string) {
  const value = identityCharacters(key,text);
  if (key==='phone') {
    requireValid(/^\+?[0-9]{3,20}$/.test(value));
    return value;
  }
  if (key === 'email') {
    requireValid(Array.from(value).length <= 2000 && comparableEmail(value) && /^[^@]+@[^@]+\.[^@]+$/u.test(value));
    return lowercaseEmail(value);
  }
  return value;
}

function nonoverlapping(refs:LayoutRef[]) {
  refs.sort((a,b) => a.start-b.start);
  return refs.every((r,i) => i===0 || refs[i-1].end<=r.start);
}

function checkPlan(raw:unknown,layout:ResumeLayoutV1):ResumeParsePlanV2 {
  structure(raw,planSchema);
  const plan = raw as ResumeParsePlanV2;
  requireValid(plan.fileId === layout.fileId && plan.sourceRevision === layout.sourceRevision);
  requireValid(new Set(plan.anchors.map(a => a.anchorId)).size === plan.anchors.length);
  const spans = new Map(layout.spans.map(s => [s.spanId,Array.from(s.text)]));
  const ranges = new Map<string,LayoutRef[]>();
  const basic = new Map<string,{ref:LayoutRef;owner:string;order:number}[]>();
  const counts = new Map<ResumeModuleKind,number>();
  const spanDetails = new Map(layout.spans.map(s => [s.spanId,s]));
  const retained = new Set<string>();
  function duplicateKey(id:string) {
    const s = spanDetails.get(id)!;
    return JSON.stringify([s.page,s.bbox.map(n => Math.floor(n*2+.5)),
      removeWhitespace(normalizeEvidence(s.text))]);
  }
  let blockCount = 0;
  function slice(ref:LayoutRef) {
    const chars = spans.get(ref.spanId);
    requireValid(chars && ref.start < ref.end && ref.end<=chars.length);
    return chars.slice(ref.start,ref.end).join('');
  }
  for (const a of plan.anchors) {
    const count = (counts.get(a.kind) ?? 0)+1;
    counts.set(a.kind,count);
    blockCount += a.sourceRefs.length;
    requireValid(count<=100 && blockCount<=5000);
    let length = -1;
    let hasContent = false;
    for (const [order,ref] of a.sourceRefs.entries()) {
      if (removeWhitespace(slice(ref))) hasContent = true;
      if (ref.start===0 && ref.end===spans.get(ref.spanId)!.length) retained.add(duplicateKey(ref.spanId));
      length += ref.end-ref.start+1;
      append(ranges,ref.spanId,ref);
      if (a.kind==='basicInfo') append(basic,ref.spanId,{ref,owner:a.anchorId,order});
    }
    requireValid(hasContent && length<=12000);
  }
  for (const r of plan.nonContentRefs) {
    const chars = spans.get(r.spanId);
    requireValid(chars && r.start<r.end && r.end<=chars.length);
    if (r.reason==='duplicate') {
      requireValid(r.start===0 && r.end===chars.length && retained.has(duplicateKey(r.spanId)));
    } else if (r.reason==='decoration') {
      requireValid(decorationOnly(chars.slice(r.start,r.end).join('')));
    }
    append(ranges,r.spanId,r);
  }
  for (const [id,chars] of spans) {
    const refs = ranges.get(id) ?? [];
    refs.sort((a,b) => a.start-b.start);
    let end = 0;
    for (const ref of refs) {
      requireValid(ref.start===end);
      end = ref.end;
    }
    requireValid(end===chars.length);
  }
  requireValid(new Set(plan.identityFields.map(f => f.key)).size === plan.identityFields.length);
  const ownerRefs = new Map(plan.anchors.map(a => [a.anchorId,a.sourceRefs]));
  for (const f of plan.identityFields) {
    const owners = new Set<string>();
    const endsBySpan = new Map<string,number>();
    let previous:LayoutRef | undefined;
    let lastOrder = -1;
    let lastEnd = 0;
    const pieces = [];
    for (const r of f.sourceRefs) {
      pieces.push(slice(r));
      const hit = basic.get(r.spanId)?.find(({ref}) => ref.start<=r.start && r.end<=ref.end);
      requireValid(hit);
      const previousEnd = endsBySpan.get(r.spanId);
      if (previousEnd !== undefined) {
        requireValid(r.start>=previousEnd);
        const gap = spans.get(r.spanId)!.slice(previousEnd,r.start).join('');
        requireValid(!identityCharacters(f.key,gap));
      }
      if (previous) {
        requireValid(owners.has(hit.owner));
        if (previous.spanId !== r.spanId) {
          const tail = spans.get(previous.spanId)!.slice(previous.end).join('');
          const prefix = spans.get(r.spanId)!.slice(0,r.start).join('');
          requireValid(!identityCharacters(f.key,tail) && !identityCharacters(f.key,prefix));
        }
        for (const skipped of ownerRefs.get(hit.owner)!.slice(lastOrder+1,hit.order)) {
          requireValid(!identityCharacters(f.key,slice(skipped)));
        }
      }
      previous = r;
      endsBySpan.set(r.spanId,r.end);
      owners.add(hit.owner);
      requireValid(hit.order>lastOrder || hit.order===lastOrder && r.start>=lastEnd);
      lastOrder = hit.order;
      lastEnd = r.end;
    }
    const value = comparison(f.key,f.value);
    requireValid(owners.size===1 && value && value===comparison(f.key,pieces.join('')));
  }
  return plan;
}

export function validateResumeParsePlanV2(raw:unknown,layout:ResumeLayoutV1):ResumeParsePlanV2 {
  return structuredClone(checkPlan(raw,validateResumeLayout(layout)));
}

export function validateResumeParsePlanV3(raw:unknown,layout:ResumeLayoutV1):ResumeParsePlanV3 {
  structure(raw,planSchemaV3);
  const plan = raw as ResumeParsePlanV3;
  requireValid(plan.planning.reasonCode === null || ['MODEL_TIMEOUT','MODEL_UNAVAILABLE','INVALID_PROPOSAL','INPUT_LIMIT'].includes(plan.planning.reasonCode));
  requireValid(plan.planning.method === 'model' ? plan.planning.reasonCode === null : plan.planning.reasonCode !== null);
  const {planning, ...rest} = plan;
  checkPlan({...rest,version:'resume-parse-plan-v2'},validateResumeLayout(layout));
  return structuredClone(plan);
}

export function validateResumeParsePlan(raw:unknown,layout:ResumeLayoutV1):ResumeParsePlanV2|ResumeParsePlanV3 {
  return (raw as {version?:string})?.version === 'resume-parse-plan-v3'
    ? validateResumeParsePlanV3(raw,layout) : validateResumeParsePlanV2(raw,layout);
}

export function validateResumeSourceV3(raw:unknown):ResumeSourceV3 {
  structure(raw,sourceSchema);
  const source = raw as ResumeSourceV3;
  retention(source);
  const ids = new Set<string>();
  const orders = new Map<number,number>();
  const ranges = new Map<string,LayoutRef[]>();
  let total = 0;
  for (const b of source.blocks) {
    provenance(b);
    const [x,y,r,bottom] = b.bbox;
    requireValid(!ids.has(b.blockId) && b.page<=source.pageCount && b.readingOrder>(orders.get(b.page) ?? -1));
    requireValid(x>=0 && y>=0 && x<=r && y<=bottom && r<=100000 && bottom<=100000);
    ids.add(b.blockId);
    orders.set(b.page,b.readingOrder);
    const ref = b.sourceRefs[0];
    const length = Array.from(b.text).length;
    requireValid(ref.end-ref.start===length);
    total += length;
    append(ranges,ref.spanId,ref);
  }
  requireValid(total<=200000);
  for (const refs of ranges.values()) requireValid(nonoverlapping(refs));
  return structuredClone(source);
}

export function materializeResumeSource(input:ResumeLayoutV1, rawPlan:ResumeParsePlanV2|ResumeParsePlanV3):ResumeSourceV3 {
  const layout = validateResumeLayout(input);
  const plan = validateResumeParsePlan(rawPlan,layout);
  const spans = new Map(layout.spans.map((s,index) => [s.spanId,{s,index,chars:Array.from(s.text)}]));
  const blocks:SourceBlock[] = [];
  const orders = new Map<number,number>();
  for (const a of plan.anchors) {
    for (const ref of a.sourceRefs) {
      const {s,index,chars} = spans.get(ref.spanId)!;
      const readingOrder = orders.get(s.page) ?? 0;
      orders.set(s.page,readingOrder+1);
      blocks.push({blockId:`b${index}_${ref.start}_${ref.end}`,page:s.page,
        bbox:s.bbox,fontSize:s.fontSize,bold:s.bold,readingOrder,text:chars.slice(ref.start,ref.end).join(''),
        sourceType:s.sourceType,ocrConfidence:s.ocrConfidence,sourceRefs:[{...ref}]});
    }
  }
  const {fileId,extractionVersion,sourceRevision,uploadedAt,expiresAt,pageCount} = layout;
  return {version:'resume-source-v3',fileId,extractionVersion,sourceRevision,uploadedAt,expiresAt,pageCount,blocks};
}
