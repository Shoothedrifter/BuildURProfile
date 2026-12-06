import type {ResumeDisplayItem} from '../../../../packages/contracts/src/config';
export const AWARD_LEVELS=['国际级','国家级','省部级','省级','市级','校级'] as const;
export function awardMetadata(item:ResumeDisplayItem){
  const text=[item.title,item.details,...item.facts.flatMap(fact=>[fact.label,fact.value])].join(' ').normalize('NFKC');
  const levels=AWARD_LEVELS.filter(level=>{
    const denied=new RegExp(`(?:非|不是|不属于|未获(?:得)?|争取|目标|计划|冲击)\\s*${level}`).test(text);
    const explicit=text.includes(level)&&!new RegExp(`${level}\\s*[:：]?\\s*0\\s*项`).test(text);
    return !denied&&(explicit||(item.presentationHighlights??[]).some(h=>h.type==='award-tier'&&h.level===level&&Number(h.value)>0));
  });
  const yearValues:string[]=[];
  for(const match of text.matchAll(/(?<!\d)((?:19|20)\d{2})(?:\s*年|[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])(?!\d))/gu))yearValues.push(match[1]);
  for(const match of text.matchAll(/(?<!\d)((?:19|20)\d{2})\s*年?\s*[-—–~～至]\s*((?:19|20)\d{2})\s*年/gu))yearValues.push(match[1],match[2]);
  for(const fact of item.facts)if(/(?:date|year|时间|日期|年份)/iu.test(fact.key+' '+fact.label))yearValues.push(...(fact.value.match(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu)??[]));
  const years=[...new Set(yearValues)];
  return {levels,year:years.length===1?years[0]:undefined};
}
const normalized=(text:string)=>text.normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'');
/** Presentation-only copy; all attachments, facts and source material remain intact. */
export function compactAward(item:ResumeDisplayItem):ResumeDisplayItem{
  const title=item.title.trim(),body=item.details.trim();
  if(!title)return item;
  if(normalized(title)===normalized(body))return {...item,details:''};
  if(body.startsWith(title))return {...item,details:body.slice(title.length).replace(/^[\s：:，,。·—-]+/u,'')};
  return item;
}
