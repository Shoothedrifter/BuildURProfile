/** Semantic planning sees bounded, source-bound units. Only the compiler reads original values. */
import {validateResumeLayout,validateResumeParsePlanV2,validateResumeParsePlanV3,type ResumeLayoutV1,type ResumeParsePlanV2,type ResumeParsePlanV3,type LayoutRef,type LayoutAnchor,type IdentityField,type StructureFailureCode} from '../../../../packages/contracts/src/resume-layout.ts';
import {validateResumeStructureInput,validateResumeStructureProposal,type ResumeStructureInputV1,type ResumeStructureInputV2,type ResumeStructureUnit,type ResumeStructureProposal,type IdentityKey} from '../../../../packages/contracts/src/resume-structure.ts';
import {comparableEmail,decorationOnly,lowercaseEmail,normalizeEvidence,removeWhitespace} from '../../../../packages/contracts/src/resume-unicode.ts';
import {planFromLayout} from './resumeLayout.ts';
import {sectionNames} from './resume.ts';
import {detectResumeSkillSections} from './resumeSkillGroups.ts';
import {repairResumeSkillEntries} from './resumeSkillFallback.ts';
const reasons=new Set<StructureFailureCode>(['MODEL_TIMEOUT','MODEL_UNAVAILABLE','INVALID_PROPOSAL','INPUT_LIMIT']);
export class SourceCapacityError extends Error {
 constructor(){super('SOURCE_LIMIT');this.name='SourceCapacityError';}
}
const compact=(s:string)=>removeWhitespace(normalizeEvidence(s));
const nameShape=/^(?:[\p{Script=Han}]{2,5}|[\p{L}\p{M}'-]+(?: [\p{L}\p{M}'-]+){1,4})$/u;
const metadata=/^(?:年龄|性别|民族|籍贯|出生|现居|住址|政治面貌|国籍|婚姻|学历|身份|个人作品集|作品集|个人简历|求职简历)/u;
const regionWord=/(?:省|市|区|县|国|学历|大学|学院|经历|经验|记录|项目|技能|信息|简历|评价|介绍|背景|奖项|方向|计划|能力)$/u;
const careerText=/(?:大学|学院|学校|本科|硕士|博士|学士|专业|公司|工程师|设计师|实习生|求职|职业|方向|目标|意向)/u;
const identityLabel=/^(?:姓名|电话|手机|手机号|邮箱|电子邮件|电子邮箱|Name|Email|Phone)[:：]?$/iu;
const emailPattern=/[\p{L}\p{M}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const phonePattern=/(?<![\d@])(?:(?:\(\+?86\)|\+?86)[ -]*)?1[3-9]\d[ -]*\d{4}[ -]*\d{4}(?![\d@])|(?:\(\+\d{1,3}\)|\+\d{1,3})[ ()\d-]{6,25}/gu;
const explicitName=/^\p{White_Space}*(?:姓\p{White_Space}*名|Name)\p{White_Space}*[:：]?\p{White_Space}*/iu;
const trimEdges=(s:string)=>s.replace(/^[\p{White_Space}|｜,，;；]+|[\p{White_Space}|｜,，;；]+$/gu,'');
type Token={start:number;end:number;key:IdentityKey;supported?:boolean};
type IdentityEvidence={key:IdentityKey;refs:LayoutRef[];explicit:boolean};
type Span=ResumeLayoutV1['spans'][number];
const spanSize=(span:Span)=>span.fontSize||span.bbox[3]-span.bbox[1];
const sameRow=(a:Span,b:Span)=>a.page===b.page&&Math.abs((a.bbox[1]+a.bbox[3]-b.bbox[1]-b.bbox[3])/2)
 <=.6*Math.max(a.bbox[3]-a.bbox[1],b.bbox[3]-b.bbox[1]);
function labelGroups(spans:Span[],label:string) {
 const clean=(s:Span)=>compact(s.text).replace(/[:：]$/u,'');
 const result:Span[][]=spans.filter(s=>clean(s)===label).map(s=>[s]);
 for(const first of spans.filter(s=>clean(s)===label[0])) {
  const last=spans.filter(s=>clean(s)===label[1]&&sameRow(first,s)&&s.bbox[0]>=first.bbox[2]
   &&s.bbox[0]-first.bbox[2]<=3*Math.max(spanSize(first),spanSize(s))).sort((a,b)=>a.bbox[0]-b.bbox[0])[0];
  if(last)result.push([first,last]);
 }
 return result;
}
function tableNameHints(spans:Span[],groups:Span[][]) {
 const values=new Set<string>();
 for(const group of groups) {
  const last=group.at(-1)!,right=last.bbox[2];
  const value=spans.filter(s=>s.bbox[0]>=right&&sameRow(last,s)&&!group.includes(s)
   &&s.bbox[0]-right<=8*Math.max(spanSize(last),spanSize(s))&&!decorationOnly(s.text)&&!/^\p{White_Space}*[:：]\p{White_Space}*$/u.test(s.text))
   .sort((a,b)=>a.bbox[0]-b.bbox[0])[0];
  if(value&&nameShape.test(normalizeEvidence(trimEdges(value.text)))&&!metadata.test(compact(value.text))
   &&!regionWord.test(compact(value.text))&&!careerText.test(compact(value.text)))values.add(value.spanId);
 }
 return values;
}
function secondaryContactScopes(layout:ResumeLayoutV1,spans:Span[]) {
 const secondary=new Set<string>(),author=new Set<string>();
 const normal=(s:Span)=>compact(s.text).replace(/^[【\[]|[】\]]$/gu,'');
 const role=/^(?:推荐联系人|推荐人|证明人|紧急联系人|项目联系人|客户联系人)(?:基本信息|联系信息|联系方式|信息|资料)?(?:[:：](.*))?$/u;
 const roles=spans.flatMap(s=>{const match=role.exec(normal(s));return match?[{s,inline:Boolean(match[1])}]:[];});
 if(!roles.length)return {secondary,author};
 const authorHeading=/^(?:个人基本信息|基本信息|个人信息|个人资料|联系信息|联系方式)[:：]?$/u;
 const headings=new Set([...Object.keys(sectionNames),'科研经历','科研项目','科研实践','科研竞赛','学科竞赛','科研与竞赛','竞赛经历']);
 const resets=spans.flatMap<{s:Span;kind:'author'|'body'}>(s=>authorHeading.test(normal(s))?[{s,kind:'author'}]
  :headings.has(normal(s).replace(/[:：]$/u,''))?[{s,kind:'body'}]:[]);
 const resetIds=new Set(resets.map(reset=>reset.s.spanId));
 const pages=new Map(layout.pages.map(p=>[p.page,p]));
 const before=(a:Span,b:Span)=>a.page<b.page||a.page===b.page&&a.bbox[1]<b.bbox[1];
 const sizes=spans.map(spanSize).sort((a,b)=>a-b),median=sizes[Math.floor(sizes.length/2)]??12;
 // Only clear contact roles create a scope. Nearby independent columns bound
 // that scope; a label in the left column cannot suppress the author's right
 // column. Normalised coordinates keep the same column across PDF pages.
 for(const {s:start,inline}of roles) {
  const page=pages.get(start.page)!,em=spanSize(start);
  const left=Math.max(0,(start.bbox[0]-2*em)/page.width);
  let right=1;
  if(start.bbox[2]-start.bbox[0]<page.width*.6)for(const candidate of spans) {
   const title=resetIds.has(candidate.spanId);
   const standout=spanSize(candidate)>=median*1.45&&nameShape.test(normalizeEvidence(trimEdges(candidate.text)))
    &&!careerText.test(normal(candidate))&&!regionWord.test(normal(candidate));
   if(candidate.page!==start.page||candidate.bbox[0]-start.bbox[0]<4*Math.max(em,spanSize(candidate))
    ||Math.abs(candidate.bbox[1]-start.bbox[1])>(title?6:2)*em||!title&&!standout)continue;
   right=Math.min(right,(start.bbox[2]+candidate.bbox[0])/(2*page.width));
  }
  const inColumn=(s:Span)=>{const width=pages.get(s.page)!.width,center=(s.bbox[0]+s.bbox[2])/(2*width);return center>=left&&center<right;};
  const reset=inline?undefined:resets.find(r=>before(start,r.s)&&inColumn(r.s));
  for(const s of spans)if(!before(s,start)&&(!reset||before(s,reset.s))&&inColumn(s)
   &&(!inline||sameRow(start,s)))secondary.add(s.spanId);
  if(reset?.kind==='author') {
   const end=[...resets.filter(r=>r.kind==='body').map(r=>r.s),...roles.map(r=>r.s)]
    .filter(s=>before(reset.s,s)&&inColumn(s)).sort((a,b)=>a.page-b.page||a.bbox[1]-b.bbox[1])[0];
   for(const s of spans)if(!before(s,reset.s)&&(!end||before(s,end))&&inColumn(s))author.add(s.spanId);
  }
 }
 return {secondary,author};
}
function wrappedEmails(spans:Span[],mailLabels:Set<string>):IdentityEvidence[] {
 const runs=spans.flatMap(span=>{
  const prefix=/^\p{White_Space}*(?:(?:电子邮箱|电子邮件|邮箱|Email)\p{White_Space}*[:：]\p{White_Space}*)?/iu.exec(span.text)![0];
  const body=span.text.slice(prefix.length),value=body.replace(/\p{White_Space}+$/gu,'');
  if(!value||!comparableEmail(value))return [];
  const start=Array.from(prefix).length;
  return [{span,value,ref:{spanId:span.spanId,start,end:start+Array.from(value).length},
   local:/^[A-Za-z0-9._%+'-]+@?$/u.test(value),domain:/^@?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u.test(value)}];
 });
 const pairs:{left:typeof runs[number];right:typeof runs[number]}[]=[],domains=runs.filter(run=>run.domain);
 for(const left of runs.filter(run=>run.local)) {
  let match:typeof runs[number]|undefined,ambiguous=false;
  for(const right of domains) {
  const a=left.span,b=right.span,em=Math.max(spanSize(a),spanSize(b)),small=Math.min(spanSize(a),spanSize(b));
  if(a.spanId===b.spanId||a.page!==b.page||small<=0||em>small*1.25||b.bbox[1]<a.bbox[3]
   ||b.bbox[1]-a.bbox[3]>3*em||!left.value.includes('@')&&!right.value.startsWith('@'))continue;
  const x0=Math.max(a.bbox[0],b.bbox[0]),x1=Math.min(a.bbox[2],b.bbox[2]);
  if(x1<=x0||Math.abs(a.bbox[0]-b.bbox[0])>1.6*em
   &&Math.abs((a.bbox[0]+a.bbox[2]-b.bbox[0]-b.bbox[2])/2)>em)continue;
  const email=left.value+right.value;
  if(Array.from(email).length>2000||!comparableEmail(email)||!new RegExp('^'+emailPattern.source+'$','u').test(email))continue;
   // Several geometrically plausible continuations are uncertain, even if
   // one could be preferred by source order. Do not guess between them.
   if(match){ambiguous=true;break;}match=right;
  }
  if(!match||ambiguous)continue;
  const a=left.span,b=match.span,x0=Math.max(a.bbox[0],b.bbox[0]),x1=Math.min(a.bbox[2],b.bbox[2]);
  if(spans.some(s=>s.page===a.page&&s!==a&&s!==b&&!mailLabels.has(s.spanId)&&!decorationOnly(s.text)
    &&(s.bbox[1]+s.bbox[3])/2>a.bbox[3]&&(s.bbox[1]+s.bbox[3])/2<b.bbox[1]
    &&s.bbox[0]<x1&&s.bbox[2]>x0))continue;
  pairs.push({left,right:match});
 }
 const rightCounts=new Map<string,number>();
 pairs.forEach(pair=>rightCounts.set(pair.right.span.spanId,(rightCounts.get(pair.right.span.spanId)??0)+1));
 return pairs.filter(pair=>rightCounts.get(pair.right.span.spanId)===1)
  .map(pair=>({key:'email',refs:[pair.left.ref,pair.right.ref],explicit:false}));
}
function contacts(text:string):Token[] {
 const found:Token[]=[];
 for(const [key,pattern]of [['email',emailPattern],['phone',phonePattern]] as const) {
  // Without '@' no email is possible; avoid quadratic regex backtracking
  // through a long source run made entirely of letters.
  if(key==='email'&&!text.includes('@'))continue;
  for(const m of text.matchAll(pattern)) {
  const start=Array.from(text.slice(0,m.index!)).length,end=start+Array.from(m[0]).length;
  if(found.some(t=>start<t.end&&end>t.start))continue;
  // A forbidden format character immediately adjacent to an address is part
  // of the unsupported token, never silently trimmed into a valid address.
  const value=compact(m[0]);
  const supported=key!=='email'||comparableEmail(text.slice(Math.max(0,m.index!-1),m.index!+m[0].length+1))&&Array.from(value).length<=2000;
  if(key==='phone'&&!/^\+?\d{3,20}$/.test(value.replace(/[()-]/g,'')))continue;
  found.push({start,end,key,supported});
 }
 }
 return found.sort((a,b)=>a.start-b.start);
}
function refsText(layout:ResumeLayoutV1,refs:LayoutRef[]) {
 const spans=new Map(layout.spans.map(s=>[s.spanId,Array.from(s.text)]));
 return refs.map(r=>spans.get(r.spanId)!.slice(r.start,r.end).join('')).join('');
}
function valueFor(key:IdentityKey,text:string) {
 return key==='email'?lowercaseEmail(removeWhitespace(normalizeEvidence(text))):trimEdges(text);
}
function compareValue(key:IdentityKey,text:string) {
 const v=compact(valueFor(key,text));return key==='phone'?v.replace(/[()-]/g,''):v;
}
function mergeRefs(refs:LayoutRef[]) {
 const result:LayoutRef[]=[];
 for(const r of refs){const last=result.at(-1);if(last&&last.spanId===r.spanId&&last.end===r.start)last.end=r.end;else result.push({...r});}
 return result;
}
function safeRulePlan(layout:ResumeLayoutV1):ResumeParsePlanV2 {
 try{return planFromLayout(layout);}catch {
  // The old grouping heuristics may form an overlong anchor from a valid
  // layout. They cannot veto semantic planning before a model is invoked.
  // Keep original spans in bounded reviewed chunks rather than weakening the
  // canonical source contract or silently truncating the original evidence.
  const anchors:LayoutAnchor[]=[],nonContentRefs:ResumeParsePlanV2['nonContentRefs']=[];
  const headings=new Set([...Object.keys(sectionNames),'科研经历','科研项目','科研实践','科研竞赛','学科竞赛','科研与竞赛','竞赛经历']);
  let sourceRefs:LayoutRef[]=[],length=-1,retained=0;
  const flush=()=>{if(sourceRefs.length)anchors.push({anchorId:`a${anchors.length+1}`,kind:'other',sourceRefs,needsReview:true});sourceRefs=[];length=-1;};
  for(const s of [...layout.spans].sort((a,b)=>a.page-b.page||a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0]||a.spanId.localeCompare(b.spanId))) {
   const ref={spanId:s.spanId,start:0,end:Array.from(s.text).length};
   if(headings.has(compact(s.text).replace(/[:：]$/u,''))||decorationOnly(s.text)) {
    nonContentRefs.push({...ref,reason:decorationOnly(s.text)?'decoration':'heading'});continue;
   }
   if(++retained>5000)throw new SourceCapacityError();
   if(sourceRefs.length===450||length+ref.end+1>12000)flush();
   sourceRefs.push(ref);length+=ref.end+1;
  }
  flush();
  return validateResumeParsePlanV2({version:'resume-parse-plan-v2',fileId:layout.fileId,sourceRevision:layout.sourceRevision,anchors,identityFields:[],nonContentRefs},layout);
 }
}
function parts(layout:ResumeLayoutV1,rulePlan:ResumeParsePlanV2) {
 const nonContent=structuredClone(rulePlan.nonContentRefs);
 const excluded=new Map<string,LayoutRef[]>();
 for(const r of nonContent){const g=excluded.get(r.spanId)??[];g.push(r);excluded.set(r.spanId,g);}
 const ordered=[...layout.spans].sort((a,b)=>a.page-b.page||a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0]||a.spanId.localeCompare(b.spanId));
 const scopes=secondaryContactScopes(layout,ordered);
 const nameGroups=labelGroups(ordered,'姓名'),mailGroups=labelGroups(ordered,'邮箱');
 const tableNames=tableNameHints(ordered,nameGroups),tableLabels=new Set([...nameGroups,...mailGroups].flatMap(group=>group.map(s=>s.spanId)));
 const wrapped=wrappedEmails(ordered,new Set(mailGroups.flatMap(group=>group.map(s=>s.spanId))))
  .filter(field=>field.refs.every(ref=>!scopes.secondary.has(ref.spanId)));
 const wrappedRefs=wrapped.flatMap(field=>field.refs),wrappedSpans=new Set(wrappedRefs.map(ref=>ref.spanId));
 const ruleFields=rulePlan.identityFields.filter(field=>field.sourceRefs.every(ref=>!scopes.secondary.has(ref.spanId)))
  .filter(field=>field.key!=='phone'||!field.sourceRefs.every(ref=>wrappedRefs.some(r=>r.spanId===ref.spanId&&r.start<=ref.start&&r.end>=ref.end)));
 const tokens=new Map(ordered.map(s=>[s.spanId,contacts(s.text).filter(token=>!wrappedRefs.some(ref=>ref.spanId===s.spanId&&ref.start<=token.start&&ref.end>=token.end))]));
 const page=layout.pages.find(p=>p.page===1)!;
 const top=Math.min(...ordered.filter(s=>s.page===1).map(s=>s.bbox[1]));
 const spansById=new Map(ordered.map(s=>[s.spanId,s]));
 const bodyHeading=nonContent.filter(r=>r.reason==='heading').map(r=>({s:spansById.get(r.spanId)!,text:compact(refsText(layout,[r]))}))
  .filter(({s,text})=>s.page===1&&!/^(?:基本信息|个人信息|联系方式|个人简历|求职简历|RESUME|CURRICULUMVITAE)$/iu.test(text));
 const bodyTop=Math.min(Infinity,...bodyHeading.map(h=>h.s.bbox[1]));
 const headerCandidates=ordered.filter(s=>s.page===1&&s.bbox[1]<bodyTop&&s.bbox[1]<=top+Math.min(180,page.height*.25));
 const signals=headerCandidates.filter(s=>!scopes.secondary.has(s.spanId)
  &&(tokens.get(s.spanId)!.some(t=>t.supported!==false)||explicitName.test(s.text)||tableNames.has(s.spanId)||wrappedSpans.has(s.spanId)));
 const headerBottom=signals.length?Math.min(bodyTop,Math.max(...signals.map(s=>s.bbox[3]+s.fontSize))):-Infinity;
 const priorFacts=new Set(ruleFields.flatMap(f=>f.sourceRefs.map(r=>r.spanId)));
 const priorNames=new Set(ruleFields.filter(f=>f.key==='name').flatMap(f=>f.sourceRefs.map(r=>r.spanId)));
 const priorContacts=ruleFields.filter(f=>f.key!=='name').flatMap(f=>f.sourceRefs.map(r=>spansById.get(r.spanId)!));
 const columnAuthors=new Set<string>();
 const sizes=ordered.map(s=>s.fontSize).sort((a,b)=>a-b),em=sizes[Math.floor(sizes.length/2)]??12;
 const prominentHeaderName=headerCandidates.some(s=>!scopes.secondary.has(s.spanId)&&s.fontSize>=1.45*em&&nameShape.test(normalizeEvidence(trimEdges(s.text)))
  &&!careerText.test(compact(s.text))&&!regionWord.test(compact(s.text)));
 for(const s of ordered) {
  const name=trimEdges(s.text);
  if(scopes.secondary.has(s.spanId)||s.page!==1||s.fontSize<1.45*em||!nameShape.test(normalizeEvidence(name))||careerText.test(compact(name))||regionWord.test(compact(name)))continue;
  const aligned=(contact:typeof s)=>contact.page===s.page&&contact.bbox[1]>=s.bbox[3]
   &&contact.bbox[1]-s.bbox[3]<=Math.min(300,page.height*.4)
   &&Math.abs(contact.bbox[0]-s.bbox[0])<=3*Math.max(s.fontSize,contact.fontSize)
   &&!bodyHeading.some(h=>h.s.bbox[1]<=contact.bbox[1]
    &&h.s.bbox[0]<=Math.max(s.bbox[2],contact.bbox[2])&&h.s.bbox[2]>=Math.min(s.bbox[0],contact.bbox[0]));
  const local=ordered.filter(c=>!scopes.secondary.has(c.spanId)&&aligned(c)&&tokens.get(c.spanId)!.some(t=>t.supported!==false));
  const kinds=new Set(local.flatMap(c=>tokens.get(c.spanId)!.filter(t=>t.supported!==false).map(t=>t.key)));
  if(!priorContacts.some(aligned)&&kinds.size<2)continue;
  columnAuthors.add(s.spanId);local.forEach(c=>columnAuthors.add(c.spanId));
 }
 const priorBasic=new Set(rulePlan.anchors.filter(a=>a.kind==='basicInfo').flatMap(a=>a.sourceRefs.map(r=>r.spanId)));
 const units:ResumeStructureUnit[]=[],identityEvidence:IdentityEvidence[]=ruleFields.map(f=>({key:f.key,refs:f.sourceRefs,
  explicit:f.key==='name'&&f.sourceRefs.some(r=>explicitName.test(spansById.get(r.spanId)!.text))}));
 for(const s of ordered) {
  const chars=Array.from(s.text),blocked=excluded.get(s.spanId)??[];
  const actualContact=tokens.get(s.spanId)!;
  const inHeader=s.page===1&&s.bbox[1]<headerBottom&&s.bbox[1]<bodyTop;
  const explicit=explicitName.exec(s.text);
  const eligible=!scopes.secondary.has(s.spanId)&&(inHeader||priorFacts.has(s.spanId)||columnAuthors.has(s.spanId)||scopes.author.has(s.spanId));
  // A legacy basicInfo flow can swallow an unknown following section. Only
  // actual identity/metadata lines inherit privacy; ordinary prose does not.
  const candidates:Token[]=actualContact.map(t=>({...t}));
  for(const r of wrappedRefs)if(r.spanId===s.spanId)candidates.push({start:r.start,end:r.end,key:'email'});
  for(const f of ruleFields)for(const r of f.sourceRefs)if(r.spanId===s.spanId&&!candidates.some(t=>t.start===r.start&&t.end===r.end&&t.key===f.key))
   candidates.push({start:r.start,end:r.end,key:f.key});
  if(eligible)for(const t of actualContact)if(t.supported!==false)identityEvidence.push({key:t.key,refs:[{spanId:s.spanId,start:t.start,end:t.end}],explicit:false});
  const labelledName=explicit!==null||tableNames.has(s.spanId);
  const nameEvidence=labelledName||priorNames.has(s.spanId)||s.fontSize>=1.45*em||columnAuthors.has(s.spanId)
   ||s.page===1&&s.bbox[1]===top&&!prominentHeaderName;
  if(eligible&&nameEvidence) {
   const prefix=explicit?.[0].length??0;
   const stop=explicit?s.text.slice(prefix).search(/(?:电话|手机|邮箱|电子邮件)\p{White_Space}*[:：]/u):-1;
   const body=stop>=0?s.text.slice(prefix,prefix+stop):s.text.slice(prefix);
   const name=trimEdges(body);
   if(nameShape.test(normalizeEvidence(name))&&(labelledName||!regionWord.test(compact(name))&&!metadata.test(compact(name))&&!careerText.test(compact(name)))) {
    const start=Array.from(s.text.slice(0,prefix+body.indexOf(name))).length;
    candidates.push({start,end:start+Array.from(name).length,key:'name'});
    identityEvidence.push({key:'name',refs:[{spanId:s.spanId,start,end:start+Array.from(name).length}],explicit:labelledName});
   }
  }
  const cuts=new Set([0,chars.length]);
  for(const r of blocked){cuts.add(r.start);cuts.add(r.end);}
  for(const t of candidates){cuts.add(t.start);cuts.add(t.end);}
  chars.forEach((c,i)=>{if(c==='\n'||c===';'||c==='；')cuts.add(i+1);});
  // A long PDF run is divided without discarding characters. The model can
  // regroup consecutive units into one semantic item.
  for(let i=300;i<chars.length;i+=300)if(!candidates.some(t=>t.key!=='name'&&t.supported!==false&&t.start<i&&i<t.end))cuts.add(i);
  const sorted=[...cuts].sort((a,b)=>a-b);
  for(let i=0;i+1<sorted.length;i++) {
   const start=sorted[i],end=sorted[i+1];if(start===end||blocked.some(r=>r.start<=start&&r.end>=end))continue;
   const raw=chars.slice(start,end).join(''),sourceRefs=[{spanId:s.spanId,start,end}];
   if(!removeWhitespace(raw)){nonContent.push({...sourceRefs[0],reason:'decoration'});continue;}
   const token=candidates.find(t=>t.start===start&&t.end===end);
   const sensitive=candidates.find(t=>t.key!=='name'&&t.start<end&&start<t.end);
   const identityKeys:IdentityKey[]=eligible&&token&&token.supported!==false?[token.key]:[];
   const personal=eligible||priorBasic.has(s.spanId);
   const residual=trimEdges(raw),normal=compact(residual);
   const privateUnit=scopes.secondary.has(s.spanId)||identityKeys.length>0||personal&&(Boolean(token)||Boolean(sensitive)||metadata.test(normal)||identityLabel.test(normal)||tableLabels.has(s.spanId)
    ||!normal||decorationOnly(raw)||/^[\p{Script=Han}]{1,12}(?:省|市|区|县)$/u.test(normal)||/^[\p{Cf}]+$/u.test(raw));
   let text=raw;
   if(sensitive?.key==='email')text='[EMAIL]';else if(sensitive?.key==='phone')text='[PHONE]';
   else if(privateUnit&&!identityKeys.includes('name'))text='[PRIVATE]';
   // IDs are local to this immutable ordered layout. Keep source references
   // in the private map while avoiding long, token-heavy IDs in model JSON.
   units.push({unitId:`u${units.length.toString(36)}`,sourceRefs,page:s.page,text,bbox:[...s.bbox],fontSize:s.fontSize,bold:s.bold,identityKeys,private:privateUnit});
  }
 }
 const replacements=new Map<string,ResumeStructureUnit>(),removed=new Set<string>();
 for(const field of wrapped) {
  const members=field.refs.map(ref=>units.find(u=>u.private&&u.identityKeys.includes('email')&&u.sourceRefs.length===1
   &&u.sourceRefs[0].spanId===ref.spanId&&u.sourceRefs[0].start===ref.start&&u.sourceRefs[0].end===ref.end));
  if(members.some(member=>!member))continue;
  const first=members[0]!,rest=members.slice(1) as ResumeStructureUnit[];
  replacements.set(first.unitId,{...first,sourceRefs:field.refs,text:'[EMAIL]',
   bbox:[Math.min(...members.map(u=>u!.bbox[0])),Math.min(...members.map(u=>u!.bbox[1])),Math.max(...members.map(u=>u!.bbox[2])),Math.max(...members.map(u=>u!.bbox[3]))]});
  rest.forEach(u=>removed.add(u.unitId));identityEvidence.push(field);
 }
 return {units:units.filter(u=>!removed.has(u.unitId)).map((u,index)=>({...replacements.get(u.unitId)??u,unitId:`u${index.toString(36)}`})),nonContent,identityEvidence};
}
export function prepareResumeStructure(raw:unknown,rawRulePlan?:ResumeParsePlanV2):ResumeStructureInputV1 {
 const layout=validateResumeLayout(raw),rulePlan=rawRulePlan?validateResumeParsePlanV2(rawRulePlan,layout):safeRulePlan(layout);
 const {units}=parts(layout,rulePlan);
 if(units.length>5000||units.reduce((sum,u)=>sum+Array.from(u.text).length,0)>30000)throw new Error('INPUT_LIMIT');
 const byId=new Map(layout.spans.map(s=>[s.spanId,s]));
 const headings=rulePlan.nonContentRefs.filter(r=>r.reason==='heading').map(r=>({text:refsText(layout,[r]),page:byId.get(r.spanId)!.page,bbox:[...byId.get(r.spanId)!.bbox]}));
 return validateResumeStructureInput({version:'resume-structure-input-v1',fileId:layout.fileId,sourceRevision:layout.sourceRevision,units,headings});
}
export function prepareResumeSkillStructure(raw:unknown,rawRulePlan?:ResumeParsePlanV2):ResumeStructureInputV2 {
 const layout=validateResumeLayout(raw),rule=rawRulePlan?validateResumeParsePlanV2(rawRulePlan,layout):safeRulePlan(layout);
 const base=prepareResumeStructure(layout,rule),{skillGroups}=detectResumeSkillSections(layout,rule,base.units);
 return validateResumeStructureInput({...base,version:'resume-structure-input-v2',skillGroups});
}
function addAnchors(anchors:LayoutAnchor[],kind:LayoutAnchor['kind'],units:ResumeStructureUnit[],review:boolean) {
 const first=anchors.length;
 let refs:LayoutRef[]=[],length=0;
 const flush=()=>{if(!refs.length)return;anchors.push({anchorId:`a${anchors.length+1}`,kind,sourceRefs:mergeRefs(refs),needsReview:review});refs=[];length=0;};
 for(const u of units) {
  const n=u.sourceRefs.reduce((sum,r)=>sum+r.end-r.start+1,0);
  if(refs.length+u.sourceRefs.length>450||length+n>11000)flush();
  refs.push(...u.sourceRefs);length+=n;
 }
 flush();
 // A resource bound is a mechanical split, not a semantic judgment that the
 // original model entry contained several independent experiences.
 if(anchors.length-first>1)for(let i=first;i<anchors.length;i++)anchors[i].needsReview=true;
}
function resolveIdentity(layout:ResumeLayoutV1,units:ResumeStructureUnit[],anchors:LayoutAnchor[],proposal:ResumeStructureProposal|null,evidence:IdentityEvidence[]) {
 const byId=new Map(units.map(u=>[u.unitId,u]));
 const fields:IdentityField[]=[];
 for(const key of ['name','email','phone'] as const) {
  let local=evidence.filter(e=>e.key===key);
  if(key==='name'&&local.some(e=>e.explicit))local=local.filter(e=>e.explicit);
  const localValues=new Set(local.map(e=>compareValue(key,refsText(layout,e.refs))));
  const markConflict=()=>{for(const a of anchors)if(a.kind==='basicInfo')a.needsReview=true;};
  // The model may omit candidates, but omission cannot resolve a conflict in
  // the original author region or silently override a labelled name.
  if(localValues.size>1){markConflict();continue;}
  const nominations=proposal?.identity.filter(f=>f.key===key)??[];
  const candidates=nominations.length?nominations.map(f=>{
   const refs=mergeRefs(f.unitIds.flatMap(id=>byId.get(id)!.sourceRefs));
   return {refs,value:valueFor(key,refsText(layout,refs))};
  }):local.map(e=>({refs:e.refs,value:valueFor(key,refsText(layout,e.refs))}));
  const values=new Set(candidates.map(c=>compareValue(key,c.value)));
  if(values.size!==1){if(values.size>1)markConflict();continue;}
  const c=candidates[0];if(!c)continue;
  if(localValues.size&&!localValues.has(compareValue(key,c.value))){markConflict();continue;}
  if(key==='name'&&!nameShape.test(normalizeEvidence(c.value))){markConflict();continue;}
  // The identity model only nominates source. All values and evidence owners
  // remain deterministic and pass the existing canonical validator.
  fields.push({key,label:({name:'姓名',email:'邮箱',phone:'电话'})[key],value:c.value,sourceRefs:c.refs,confidence:nominations.length?0.9:0.85});
 }
 return fields;
}
function unitSlice(unit:ResumeStructureUnit,start:number,end:number):ResumeStructureUnit {
 let offset=0;const sourceRefs:LayoutRef[]=[];
 for(const r of unit.sourceRefs) {
  const length=r.end-r.start,from=Math.max(start-offset,0),to=Math.min(end-offset,length);
  if(from<to)sourceRefs.push({spanId:r.spanId,start:r.start+from,end:r.start+to});
  offset+=length;
 }
 if(!sourceRefs.length)throw new Error('INVALID_PROPOSAL');
 return {...unit,sourceRefs};
}
function selectProposal(layout:ResumeLayoutV1,proposal:ResumeStructureProposal,units:ResumeStructureUnit[]) {
 const byId=new Map(units.map((unit,index)=>[unit.unitId,{unit,index}]));
 const coverage=new Map<string,{start:number;end:number}[]>();
 const nonContent:ResumeParsePlanV3['nonContentRefs']=[];
 const entries=proposal.entries.map(entry=>{
  const selected:{unit:ResumeStructureUnit;index:number;start:number}[]=[];
  const add=(id:string,start:number,end:number)=>{
   const {unit,index}=byId.get(id)!;const prior=coverage.get(id)??[];
   if(prior.some(r=>start<r.end&&end>r.start))throw new Error('INVALID_PROPOSAL');
   prior.push({start,end});coverage.set(id,prior);
   selected.push({unit:unitSlice(unit,start,end),index,start});
  };
  for(const id of entry.unitIds) {
   const unit=byId.get(id)!.unit;
   add(id,0,unit.sourceRefs.reduce((sum,r)=>sum+r.end-r.start,0));
  }
  if('fragments'in entry)for(const fragment of entry.fragments) {
   const unit=byId.get(fragment.unitId)!.unit,raw=refsText(layout,unit.sourceRefs);
   if(unit.private||unit.identityKeys.length||unit.text!==raw)throw new Error('INVALID_PROPOSAL');
   const index=raw.indexOf(fragment.quote);
   if(index<0||index!==raw.lastIndexOf(fragment.quote))throw new Error('INVALID_PROPOSAL');
   const start=Array.from(raw.slice(0,index)).length;
   add(fragment.unitId,start,start+Array.from(fragment.quote).length);
  }
  selected.sort((a,b)=>a.index-b.index||a.start-b.start);
  return {kind:entry.kind,units:selected.map(p=>p.unit)};
 });
 const remaining:ResumeStructureUnit[]=[];
 for(const unit of units) {
  if(unit.private)continue;
  const total=unit.sourceRefs.reduce((sum,r)=>sum+r.end-r.start,0);
  const ranges=[...(coverage.get(unit.unitId)??[])].sort((a,b)=>a.start-b.start);
  let offset=0;
  for(const range of [...ranges,{start:total,end:total}]) {
   if(range.start>offset) {
    const rest=unitSlice(unit,offset,range.start),raw=refsText(layout,rest.sourceRefs);
    if(decorationOnly(raw))nonContent.push(...rest.sourceRefs.map(r=>({...r,reason:'decoration' as const})));
    else remaining.push(rest);
   }
   offset=range.end;
  }
 }
 return {entries,remaining,nonContent};
}
function compileStructure(raw:unknown,rawProposal:unknown|null,options:{fallbackReason?:StructureFailureCode},skillGrouping:boolean):ResumeParsePlanV3 {
 const layout=validateResumeLayout(raw),rulePlan=safeRulePlan(layout),{units,nonContent,identityEvidence}=parts(layout,rulePlan);
 const detected=skillGrouping?detectResumeSkillSections(layout,rulePlan,units):null;
 let proposal:ResumeStructureProposal|null=null,selected:ReturnType<typeof selectProposal>|null=null;
 let repairable:ReturnType<typeof selectProposal>|null=null;
 let reason:StructureFailureCode=options.fallbackReason&&reasons.has(options.fallbackReason)?options.fallbackReason:'MODEL_UNAVAILABLE';
 if(rawProposal!==null) {
  try {proposal=validateResumeStructureProposal(rawProposal,skillGrouping?prepareResumeSkillStructure(layout,rulePlan):prepareResumeStructure(layout,rulePlan));selected=selectProposal(layout,proposal,units);}
  catch(error){
   if(skillGrouping&&error instanceof Error&&error.message==='SKILL_GROUPING'){
    // A source-valid proposal can be repaired locally without replacing its
    // otherwise valid project/education/work classifications with old rules.
    const sourceValid=validateResumeStructureProposal(rawProposal,prepareResumeStructure(layout,rulePlan));
    repairable=selectProposal(layout,sourceValid,units);
   }
   proposal=null;selected=null;reason=error instanceof Error&&error.message==='INPUT_LIMIT'?'INPUT_LIMIT':'INVALID_PROPOSAL';
  }
 }
 const anchors:LayoutAnchor[]=[];
 addAnchors(anchors,'basicInfo',units.filter(u=>u.private),false);
 const claimed=new Set<string>();
 if(proposal&&selected) {
  for(const entry of selected.entries) {
   if(entry.kind!=='basicInfo')addAnchors(anchors,entry.kind,entry.units,entry.kind==='other');
  }
  nonContent.push(...selected.nonContent);
  addAnchors(anchors,'other',selected.remaining,true);
 } else if(detected) {
  const rules=rulePlan.anchors.map(a=>{
   const own=units.filter(u=>!u.private&&u.sourceRefs.every(r=>a.sourceRefs.some(o=>o.spanId===r.spanId&&o.start<=r.start&&o.end>=r.end)));
   own.forEach(u=>claimed.add(u.unitId));return{kind:a.kind==='basicInfo'?'other' as const:a.kind,units:own};
  });
  const repaired=repairResumeSkillEntries({layout,units,sections:detected.sections,
   entries:repairable?.entries??rules,remaining:repairable?.remaining??units.filter(u=>!u.private&&!claimed.has(u.unitId)),preserveNonSkills:Boolean(repairable)});
  for(const entry of repaired.entries){
   const pieces=entry.sourceRefs.map(ref=>({...units.find(u=>u.sourceRefs.some(r=>r.spanId===ref.spanId&&r.start<ref.end&&r.end>ref.start))!,sourceRefs:[ref]}));
   addAnchors(anchors,entry.kind,pieces,entry.needsReview);
  }
  if(repairable)nonContent.push(...repairable.nonContent);
  if(repaired.nonContentRefs)nonContent.push(...repaired.nonContentRefs);
 } else {
  for(const a of rulePlan.anchors) {
   const own=units.filter(u=>!u.private&&u.sourceRefs.every(r=>a.sourceRefs.some(o=>o.spanId===r.spanId&&o.start<=r.start&&o.end>=r.end)));
   own.forEach(u=>claimed.add(u.unitId));
   addAnchors(anchors,a.kind==='basicInfo'?'other':a.kind,own,true);
  }
  addAnchors(anchors,'other',units.filter(u=>!u.private&&!claimed.has(u.unitId)),true);
 }
 const plan:ResumeParsePlanV3={version:'resume-parse-plan-v3',fileId:layout.fileId,sourceRevision:layout.sourceRevision,
  anchors,identityFields:resolveIdentity(layout,units,anchors,proposal,identityEvidence),nonContentRefs:nonContent,
  planning:proposal?{method:'model',reasonCode:null}:{method:'rules-fallback',reasonCode:reason}};
 if(!proposal&&anchors.reduce((sum,anchor)=>sum+anchor.sourceRefs.length,0)>5000)throw new SourceCapacityError();
 if(detected){
  // A category which cannot fit one item is a source-contract capacity
  // failure, rather than permission to silently create several same-class
  // template controls or drop part of its evidence.
  for(const g of detected.skillGroups.filter(g=>g.required))if(anchors.filter(a=>a.kind==='skills'
   &&a.sourceRefs.some(r=>g.contentRefs.some(o=>o.spanId===r.spanId&&r.start<o.end&&r.end>o.start))).length>1)throw new SourceCapacityError();
 }
 try {return validateResumeParsePlanV3(plan,layout);}
 catch(error) {
  if(proposal)return compileStructure(layout,null,{fallbackReason:'INVALID_PROPOSAL'},skillGrouping);
  throw error;
 }
}
export function compileResumeStructure(raw:unknown,rawProposal:unknown|null,options:{fallbackReason?:StructureFailureCode}={}):ResumeParsePlanV3 {
 return compileStructure(raw,rawProposal,options,false);
}
export function compileResumeSkillStructure(raw:unknown,rawProposal:unknown|null,options:{fallbackReason?:StructureFailureCode}={}):ResumeParsePlanV3 {
 return compileStructure(raw,rawProposal,options,true);
}
