/** Application-owned category evidence. No model text or fixed category taxonomy. */
import type {LayoutRef,ResumeLayoutV1,ResumeParsePlanV2} from '../../../../packages/contracts/src/resume-layout.ts';
import type {ResumeSkillGroup,ResumeStructureUnit} from '../../../../packages/contracts/src/resume-structure.ts';
import {decorationOnly,normalizeEvidence,removeWhitespace} from '../../../../packages/contracts/src/resume-unicode.ts';
import {sectionNames} from './resume.ts';

type Span=ResumeLayoutV1['spans'][number];
type Piece={text:string;ref:LayoutRef;span:Span};
type Row={pieces:Piece[];page:number;x:number;right:number;y:number;bottom:number;em:number;flow:string};
export type SkillSourceSection=ResumeSkillGroup & {kind:'skills'|'awards';ownedRefs:LayoutRef[]};
const intersects=(a:LayoutRef,b:LayoutRef)=>a.spanId===b.spanId&&a.start<b.end&&a.end>b.start;
const normal=(s:string)=>removeWhitespace(normalizeEvidence(s));
const weak=/^(?:技能概览|技能概述|能力概览|能力概述|技能与专长|专业技能|相关技能|个人技能|概览|简介|其他)$/u;
const honour=/^(?:荣誉(?:资质|奖项|奖励|证书)?|获奖(?:情况|记录|成果)?|奖项(?:记录)?|竞赛成果|竞赛奖项|奖励情况)$/u;
const sentence=/^(?:熟悉|掌握|能够|可以|了解|具备|使用|精通|擅长|负责|完成|项目介绍|项目描述|项目职责|项目成果|工作职责|技术栈|电话|手机|邮箱|姓名)/u;
function moduleKind(text:string){
 const title=normal(text).replace(/^[•●·⚫▪◆◦∙‣⁃\uF000-\uF8FF]|[:：]$/gu,'');
 const bilingual=/^([\p{Script=Han}&]+)(?:[A-Za-z][A-Za-z& /-]*)?$/u.exec(title)?.[1]??title;
 const old=sectionNames[bilingual];
 return old??(/^(?:技能特长|技术技能|职业技能|SKILLS|TECHNICALSKILLS)$/iu.test(title)?'skills':undefined);
}
function refsSlice(pieces:Piece[],from:number,to:number):LayoutRef[]{
 const out:LayoutRef[]=[];let at=0;
 for(const p of pieces){const n=Array.from(p.text).length,a=Math.max(0,from-at),b=Math.min(n,to-at);
  if(a<b)out.push({...p.ref,start:p.ref.start+a,end:p.ref.start+b});at+=n;}
 return merge(out);
}
function merge(refs:LayoutRef[]){const out:LayoutRef[]=[];for(const r of refs){const last=out.at(-1);if(last&&last.spanId===r.spanId&&last.end===r.start)last.end=r.end;else out.push({...r});}return out;}
function rowText(row:Row){return row.pieces.map(p=>p.text).join('');}
function trimmed(pieces:Piece[],start:number,end:number){
 const chars=Array.from(pieces.map(p=>p.text).join(''));
 while(start<end&&/[\p{White_Space};；|｜]/u.test(chars[start]))start++;
 while(end>start&&/[\p{White_Space};；|｜]/u.test(chars[end-1]))end--;
 return refsSlice(pieces,start,end);
}
function validLabel(label:string){const s=label.trim();return Array.from(s).length>=2&&Array.from(s).length<=36
 &&/[\p{L}]/u.test(s)&&!/[。；，、!?！？@]/u.test(s)&&!/^\d/u.test(s)&&!sentence.test(normal(s));}
type Marker={label:string;start:number;labelStart:number;labelEnd:number;bodyStart:number;continued:boolean};
function markers(text:string):Marker[]{
 const result:Marker[]=[];
 const re=/(?:^|[\n;；])\s*(?:[•●·⚫▪◆◦∙‣⁃\uF000-\uF8FF]\s*)?(?:[【\[]([^】\]\n:：]{1,36})[】\]]\s*[:：]?|([^\n;；:：【】\[\]]{1,40})[:：])\s*/gu;
 for(const m of text.matchAll(re)){
  const raw=(m[1]??m[2]).trim(),continued=/[（(]续[）)]$/u.test(raw),label=raw.replace(/[（(]续[）)]$/u,'').trim();
  if(!validLabel(label))continue;
  const pos=m.index!+m[0].indexOf(label),scalar=(n:number)=>Array.from(text.slice(0,n)).length;
  // Normalize only the grouping key. Ownership must retain the full printed
  // label: dropping a meaningful continuation suffix lets it escape as other.
  result.push({label,start:scalar(m.index!),labelStart:scalar(pos),labelEnd:scalar(pos+raw.length),bodyStart:scalar(m.index!+m[0].length),continued});
 }
 return result;
}

export function detectResumeSkillSections(layout:ResumeLayoutV1,rule:ResumeParsePlanV2,units:ResumeStructureUnit[]){
 const spans=new Map(layout.spans.map(s=>[s.spanId,s])),pages=new Map(layout.pages.map(p=>[p.page,p]));
 const slice=(r:LayoutRef)=>Array.from(spans.get(r.spanId)!.text).slice(r.start,r.end).join('');
 const headings=rule.nonContentRefs.filter(r=>r.reason==='heading').map(r=>({ref:r,span:spans.get(r.spanId)!,text:slice(r)}))
  .sort((a,b)=>a.span.page-b.span.page||a.span.bbox[1]-b.span.bbox[1]||a.span.bbox[0]-b.span.bbox[0]);
 const headingRows:{text:string;page:number;x:number;y:number;right:number;em:number;kind?:string}[]=[];
 for(const h of headings){const s=h.span,last=headingRows.at(-1),em=s.fontSize||12;
  if(last&&last.page===s.page&&Math.abs(last.y-s.bbox[1])<em*.5&&s.bbox[0]-last.right<em*4){last.text+=h.text;last.right=s.bbox[2];last.kind=moduleKind(last.text);}
  else headingRows.push({text:h.text,page:s.page,x:s.bbox[0],y:s.bbox[1],right:s.bbox[2],em,kind:moduleKind(h.text)});
 }
 const known=headings.length?headingRows.filter(h=>h.kind):[];
 const owners=rule.anchors.map(a=>({kind:a.kind,refs:a.sourceRefs}));
 const rows:Row[]=[],pending:{piece:Piece;flow:string}[]=[];
 for(const u of units){
  if(u.private)continue;
  const s=spans.get(u.sourceRefs[0].spanId)!,width=pages.get(s.page)!.width,em=s.fontSize||12;
  const owned=owners.filter(a=>u.sourceRefs.some(r=>a.refs.some(o=>intersects(r,o))));
  const explicitOther=owned.some(a=>!['skills','other','basicInfo'].includes(a.kind));
  const compatible=(h:typeof known[number])=>h.page<=s.page&&(h.page<s.page||h.y<=s.bbox[1]+em*.4)
   &&(Math.abs(h.x-s.bbox[0])<=Math.max(em*6,width*.18)||h.right-h.x>width*.65);
  const preceding=known.filter(compatible).sort((a,b)=>b.page-a.page||b.y-a.y||Math.abs(a.x-s.bbox[0])-Math.abs(b.x-s.bbox[0]));
  const active=preceding[0],isSkill=owned.some(a=>a.kind==='skills')||!explicitOther&&active?.kind==='skills';
  if(!isSkill)continue;
  const priorSkills=known.filter(h=>h.kind==='skills'&&h.page<=s.page&&(h.page<s.page||h.y<=s.bbox[1]+em*.4))
   .sort((a,b)=>b.page-a.page||b.y-a.y);
  const skillOwner=owned.find(a=>a.kind==='skills');
  // A line's later runs may be far to the right of its short heading glyphs.
  // Existing source ownership keeps those runs in the same region; their x
  // position must not manufacture a new flow for every software name.
  const head=active?.kind==='skills'?active:priorSkills.find(compatible)??(skillOwner?priorSkills[0]:undefined);
  const flow=head?`h${known.indexOf(head)}`:`r${owners.indexOf(skillOwner!)}`;
  for(const ref of u.sourceRefs){const span=spans.get(ref.spanId)!;pending.push({piece:{text:slice(ref),ref:{...ref},span},flow});}
 }
 // Extraction order and visual reading order differ when fonts have slightly
 // different ascenders. Rebuild complete spatial lines before reading labels.
 for(const {piece,flow}of pending.sort((a,b)=>a.piece.span.page-b.piece.span.page||a.piece.span.bbox[1]-b.piece.span.bbox[1]||a.piece.span.bbox[0]-b.piece.span.bbox[0]||a.piece.ref.start-b.piece.ref.start)) {
  const span=piece.span,em=span.fontSize||12,center=(span.bbox[1]+span.bbox[3])/2;
  const candidates=rows.filter(r=>r.flow===flow&&r.page===span.page
   &&Math.abs((r.y+r.bottom)/2-center)<=Math.max(r.em,em)*.6
   &&Math.max(r.x-span.bbox[2],span.bbox[0]-r.right,0)<Math.max(r.em,em)*3);
  const row=candidates.sort((a,b)=>Math.abs((a.y+a.bottom)/2-center)-Math.abs((b.y+b.bottom)/2-center))[0];
  if(row){row.pieces.push(piece);row.x=Math.min(row.x,span.bbox[0]);row.right=Math.max(row.right,span.bbox[2]);row.y=Math.min(row.y,span.bbox[1]);row.bottom=Math.max(row.bottom,span.bbox[3]);row.em=Math.max(row.em,em);}
  else rows.push({pieces:[piece],page:span.page,x:span.bbox[0],right:span.bbox[2],y:span.bbox[1],bottom:span.bbox[3],em,flow});
 }
 // Later pieces can bridge two clusters created from the rightmost and
 // leftmost runs of the same line. Coalesce them before final x ordering.
 for(let merged=true;merged;) {merged=false;
  outer:for(let a=0;a<rows.length;a++)for(let b=a+1;b<rows.length;b++) {
   const left=rows[a],right=rows[b];
   if(left.flow!==right.flow||left.page!==right.page||Math.abs((left.y+left.bottom-right.y-right.bottom)/2)>Math.max(left.em,right.em)*.6
    ||Math.max(left.x-right.right,right.x-left.right,0)>=Math.max(left.em,right.em)*3)continue;
   left.pieces.push(...right.pieces);left.x=Math.min(left.x,right.x);left.right=Math.max(left.right,right.right);
   left.y=Math.min(left.y,right.y);left.bottom=Math.max(left.bottom,right.bottom);left.em=Math.max(left.em,right.em);
   rows.splice(b,1);merged=true;break outer;
  }
 }
 for(const row of rows)row.pieces.sort((a,b)=>a.span.bbox[0]-b.span.bbox[0]||a.ref.start-b.ref.start);
 rows.sort((a,b)=>a.page-b.page||(Math.abs((a.y+a.bottom-b.y-b.bottom)/2)<=Math.max(a.em,b.em)*.6?a.x-b.x:a.y-b.y));
 const sections:SkillSourceSection[]=[],positions=new Map<SkillSourceSection,{left:number;flow:string}>();
 for(const flow of new Set(rows.map(r=>r.flow))){
  const region=rows.filter(r=>r.flow===flow);
  let active:{section:SkillSourceSection;left:number;right:number;inline:boolean}[]=[];
  for(let i=0;i<region.length;i++){
   const row=region[i],raw=rowText(row),length=Array.from(raw).length,width=pages.get(row.page)!.width,left=row.x/width,right=row.right/width;
   let current:{section:SkillSourceSection;left:number;right:number;inline:boolean}|undefined=active.filter(c=>Math.abs(c.left-left)<=Math.max(.15,row.em/width*6)||c.left<right&&c.right>left)
    .sort((a,b)=>Math.abs(a.left-left)-Math.abs(b.left-left))[0];
   let found=markers(raw);
   const neighbours=region.filter((r,j)=>j!==i&&(r.page===row.page||r.page===row.page+1)&&Math.abs(r.x/ pages.get(r.page)!.width-left)<.15)
    .filter(r=>r.page>row.page||r.y>row.y).slice(0,3);
   const bodySize=neighbours.length?Math.min(...neighbours.map(r=>r.em)):row.em;
   const label=raw.trim(),styled=row.pieces.every(p=>p.span.bold||p.span.fontSize>=bodySize*1.35);
   if(!found.length&&styled&&validLabel(label)&&!moduleKind(label)&&region[i+1]){
    const start=Array.from(raw.slice(0,raw.indexOf(label))).length;
    found=[{label,start:0,labelStart:start,labelEnd:start+Array.from(label).length,bodyStart:length,continued:false}];
   }
   if(!found.length){
    // A peer bullet following an already complete labelled paragraph is a
    // separate evidence record, not a proven continuation of that category.
    // Leave it free for semantic classification (e.g. an unlabelled language
    // result). Indented tools below a heading-only category stay together.
    const peer=/^\s*[•●·⚫▪◆◦∙‣⁃\uF000-\uF8FF]/u.test(raw)||layout.spans.some(s=>s.page===row.page&&/^[•●·⚫▪◆◦∙‣⁃\uF000-\uF8FF]\s*$/u.test(s.text)
     &&Math.abs((s.bbox[1]+s.bbox[3]-row.y-row.bottom)/2)<=row.em*.7&&s.bbox[2]<=row.x
     &&row.x-s.bbox[2]<=row.em*3);
    if(current&&current.inline&&peer){active=active.filter(c=>c!==current);current=undefined;}
    if(current){current.section.contentRefs.push(...trimmed(row.pieces,0,length));current.section.ownedRefs.push(...refsSlice(row.pieces,0,length));}continue;
   }
   if(found[0].start>0&&current){current.section.contentRefs.push(...trimmed(row.pieces,0,found[0].start));current.section.ownedRefs.push(...refsSlice(row.pieces,0,found[0].start));}
   for(let m=0;m<found.length;m++){
    const marker=found[m],end=found[m+1]?.start??length;
    const repeat=marker.continued&&[...sections].reverse().find(g=>g.label===marker.label&&positions.get(g)?.flow===flow&&Math.abs(positions.get(g)!.left-left)<.15);
    let section:SkillSourceSection;
    if(repeat)section=repeat;
    else {section={groupId:`${flow}_${sections.length}`.replace(/[^A-Za-z0-9_-]/gu,'_'),label:marker.label,sourceRefs:[],contentRefs:[],unitIds:[],required:!weak.test(normal(marker.label)),kind:honour.test(normal(marker.label))?'awards':'skills',ownedRefs:[]};sections.push(section);positions.set(section,{left,flow});}
    section.sourceRefs.push(...refsSlice(row.pieces,marker.labelStart,marker.labelEnd));
    section.contentRefs.push(...trimmed(row.pieces,marker.bodyStart,end));
    section.ownedRefs.push(...refsSlice(row.pieces,marker.start,end));
    active=active.filter(c=>right-left<=.65&&Math.abs(c.left-left)>Math.max(.15,row.em/width*4));
    current={section,left,right,inline:marker.bodyStart<end};active.push(current);
   }
  }
 }
 const valid=sections.filter(g=>g.contentRefs.some(r=>!decorationOnly(slice(r))));
 for(const g of valid){g.sourceRefs=merge(g.sourceRefs);g.contentRefs=merge(g.contentRefs);g.ownedRefs=merge(g.ownedRefs);
  g.unitIds=units.filter(u=>!u.private&&u.sourceRefs.some(r=>[...g.sourceRefs,...g.contentRefs].some(o=>intersects(r,o)))).map(u=>u.unitId);}
 return {sections:valid,skillGroups:valid.filter(g=>g.kind==='skills').map(({kind:_,ownedRefs:__,...g})=>g)};
}
