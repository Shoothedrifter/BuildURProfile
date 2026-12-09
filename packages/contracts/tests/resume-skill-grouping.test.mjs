import assert from 'node:assert/strict';
import test from 'node:test';
import fixture from '../fixtures/resume-skill-grouping-acceptance.v1.json' with {type:'json'};
import * as contracts from '../src/resume-structure.ts';
import {validateResumeLayout} from '../src/resume-layout.ts';
const chars=s=>Array.from(s);
function inputFor(c){
 const units=c.layout.spans.slice(1).map((s,i)=>({unitId:'u'+i.toString(36),sourceRefs:[{spanId:s.spanId,start:0,end:chars(s.text).length}],page:s.page,text:s.text,bbox:s.bbox,fontSize:s.fontSize,bold:s.bold,identityKeys:[],private:false}));
 return{version:'resume-structure-input-v2',fileId:c.layout.fileId,sourceRevision:c.layout.sourceRevision,headings:[{text:c.layout.spans[0].text,page:1,bbox:c.layout.spans[0].bbox}],units,skillGroups:c.expected.skillGroups.map(g=>({...g,unitIds:units.filter(u=>g.contentRefs.some(r=>u.sourceRefs.some(s=>r.spanId===s.spanId&&r.start<s.end&&r.end>s.start))).map(u=>u.unitId)}))};
}
function proposalFor(c,i=inputFor(c)){
 return{version:'resume-structure-proposal-v2',entries:c.expected.items.map(item=>({kind:item.kind,unitIds:[],fragments:item.sourceRefs.map(r=>({unitId:i.units.find(u=>u.sourceRefs.some(s=>s.spanId===r.spanId&&s.start<=r.start&&s.end>=r.end)).unitId,quote:chars(c.layout.spans.find(s=>s.spanId===r.spanId).text).slice(r.start,r.end).join('')}))})),identity:[]};
}
for(const c of fixture.cases)test('skill grouping golden '+c.id,()=>{
 assert.deepEqual(validateResumeLayout(c.layout),c.layout);
 const i=inputFor(c),p=proposalFor(c,i);
 assert.deepEqual(contracts.validateResumeStructureInput(i),i);
 assert.deepEqual(contracts.validateResumeStructureProposal(p,i),p);
});
test('required category groups reject all categories merged into one skill item',()=>{
 const c=fixture.cases[0],i=contracts.validateResumeStructureInput(inputFor(c)),p=proposalFor(c,i);
 p.entries=[{kind:'skills',unitIds:[],fragments:p.entries.flatMap(e=>e.fragments)}];
 assert.throws(()=>contracts.validateResumeStructureProposal(p,i),{message:'SKILL_GROUPING'});
});
test('one explicit category cannot be split into one item per tool',()=>{
 const c=fixture.cases.find(c=>c.id==='same-category-many-tools'),i=contracts.validateResumeStructureInput(inputFor(c));
 const p={version:'resume-structure-proposal-v2',entries:[{kind:'skills',unitIds:[],fragments:[{unitId:'u0',quote:'软件工具：掌握 Aster'}]},{kind:'skills',unitIds:[],fragments:[{unitId:'u0',quote:'、Beryl、Coda、Delta。'}]}],identity:[]};
 assert.throws(()=>contracts.validateResumeStructureProposal(p,i),{message:'SKILL_GROUPING'});
});
test('required category body may not disappear from ordinary ownership',()=>{
 const c=fixture.cases[1],i=contracts.validateResumeStructureInput(inputFor(c)),p=proposalFor(c,i);p.entries.pop();
 assert.throws(()=>contracts.validateResumeStructureProposal(p,i),{message:'SKILL_GROUPING'});
});
test('group metadata references only source-bound public units and nonoverlapping bodies',()=>{
 const base=inputFor(fixture.cases[1]);assert.deepEqual(contracts.validateResumeStructureInput(base),base);
 for(const edit of[
  i=>i.skillGroups.push({...i.skillGroups[0]}),
  i=>i.skillGroups[0].unitIds.push('invented'),
  i=>i.skillGroups[0].unitIds.push(i.skillGroups[0].unitIds[0]),
  i=>i.skillGroups[0].contentRefs[0].end=12000,
  i=>i.skillGroups[0].sourceRefs[0].spanId='invented',
  i=>i.skillGroups[1].contentRefs=structuredClone(i.skillGroups[0].contentRefs),
  i=>i.units[0].private=true,
  i=>i.skillGroups[0].contentRefs[0].start=i.skillGroups[0].contentRefs[0].end,
 ]){const i=structuredClone(base);edit(i);assert.throws(()=>contracts.validateResumeStructureInput(i));}
});
test('a weak category cue never adds the strict category ownership constraint',()=>{
 const c=fixture.cases.find(c=>c.id==='weak-category-cues-do-not-lock-ownership'),i=contracts.validateResumeStructureInput(inputFor(c));
 const p={version:'resume-structure-proposal-v2',entries:[{kind:'skills',unitIds:[],fragments:[{unitId:'u0',quote:'技能概览：掌握 Aster'}]},{kind:'skills',unitIds:[],fragments:[{unitId:'u0',quote:' 和 Beryl。'}]}],identity:[]};
 assert.deepEqual(contracts.validateResumeStructureProposal(p,i),p);
});
test('an explicit category can move in full to another ordinary kind without becoming a skills lock',()=>{
 const c=fixture.cases[1],i=contracts.validateResumeStructureInput(inputFor(c)),p=proposalFor(c,i);p.entries[0].kind='awards';
 assert.deepEqual(contracts.validateResumeStructureProposal(p,i),p);
});
test('input v1 keeps its strict shape and its original granularity compatibility',()=>{
 const c=fixture.cases[0],i=inputFor(c),p=proposalFor(c,i);delete i.skillGroups;i.version='resume-structure-input-v1';
 p.entries=[{kind:'skills',unitIds:[],fragments:p.entries.flatMap(e=>e.fragments)}];
 assert.deepEqual(contracts.validateResumeStructureInput(i),i);
 assert.deepEqual(contracts.validateResumeStructureProposal(p,i),p);
 const bad={...i,skillGroups:[]};assert.throws(()=>contracts.validateResumeStructureInput(bad));
});

test('a required label follows its skill body instead of becoming a heading-only other item',()=>{
 const c=fixture.cases[1],i=contracts.validateResumeStructureInput(inputFor(c)),p=proposalFor(c,i);
 const first=i.units[0],label=c.expected.skillGroups[0].sourceRefs[0],body=c.expected.skillGroups[0].contentRefs[0];
 p.entries[0].fragments=[{unitId:first.unitId,quote:chars(first.text).slice(body.start,body.end).join('')}];
 p.entries.push({kind:'other',unitIds:[],fragments:[{unitId:first.unitId,quote:chars(first.text).slice(label.start,label.end).join('')}]});
 assert.throws(()=>contracts.validateResumeStructureProposal(p,i),{message:'SKILL_GROUPING'});
 p.entries.pop();assert.throws(()=>contracts.validateResumeStructureProposal(p,i),{message:'SKILL_GROUPING'});
});
test('a fully reclassified body keeps its label in one of the entries that owns the body',()=>{
 const c=fixture.cases[1],i=contracts.validateResumeStructureInput(inputFor(c)),p=proposalFor(c,i),u=i.units[0];p.entries[0].kind='awards';
 const g=i.skillGroups[0],label=g.sourceRefs[0],body=g.contentRefs[0];p.entries[0].fragments=[{unitId:u.unitId,quote:chars(u.text).slice(body.start,body.end).join('')}];
 p.entries.push({kind:'other',unitIds:[],fragments:[{unitId:u.unitId,quote:chars(u.text).slice(label.start,label.end).join('')}]});
 assert.throws(()=>contracts.validateResumeStructureProposal(p,i),{message:'SKILL_GROUPING'});
});
test('a mixed skill and honour body can use different kinds while keeping the label with skills',()=>{
 const c=structuredClone(fixture.cases.find(c=>c.id==='same-category-many-tools'));const t='软件工具：掌握 Aster；荣誉：获得合成奖。';c.layout.spans[1].text=t;
 c.expected.skillGroups[0].contentRefs[0].end=chars(t).length;const i=contracts.validateResumeStructureInput(inputFor(c));
 const p={version:'resume-structure-proposal-v2',entries:[{kind:'skills',unitIds:[],fragments:[{unitId:'u0',quote:'软件工具：掌握 Aster'}]},{kind:'awards',unitIds:[],fragments:[{unitId:'u0',quote:'；荣誉：获得合成奖。'}]}],identity:[]};
 assert.deepEqual(contracts.validateResumeStructureProposal(p,i),p);
});
test('only whitespace and decoration gaps may be omitted from complete required body ownership',()=>{
 const c=structuredClone(fixture.cases.find(c=>c.id==='same-category-many-tools'));const t='软件工具：Aster， Beryl';c.layout.spans[1].text=t;c.expected.skillGroups[0].contentRefs[0].end=chars(t).length;const i=contracts.validateResumeStructureInput(inputFor(c));
 const p={version:'resume-structure-proposal-v2',entries:[{kind:'skills',unitIds:[],fragments:[{unitId:'u0',quote:'软件工具：Aster'},{unitId:'u0',quote:'Beryl'}]}],identity:[]};
 assert.deepEqual(contracts.validateResumeStructureProposal(p,i),p);
 const missing=structuredClone(p);missing.entries[0].fragments.pop();assert.throws(()=>contracts.validateResumeStructureProposal(missing,i),{message:'SKILL_GROUPING'});
});
test('source projection uses Unicode scalar positions even when fragments follow astral characters',()=>{
 const c=structuredClone(fixture.cases.find(c=>c.id==='single-span-multiple-categories'));const t='编程：使用 𠮷星工具；绘图：使用 Vector';c.layout.spans[1].text=t;const split=chars(t).indexOf('；');
 c.expected.skillGroups=[{groupId:'g0',label:'编程',sourceRefs:[{spanId:'s1',start:0,end:2}],contentRefs:[{spanId:'s1',start:3,end:split}],required:true},{groupId:'g1',label:'绘图',sourceRefs:[{spanId:'s1',start:split+1,end:split+3}],contentRefs:[{spanId:'s1',start:split+4,end:chars(t).length}],required:true}];
 c.expected.items=[{kind:'skills',sourceRefs:[{spanId:'s1',start:0,end:split}]},{kind:'skills',sourceRefs:[{spanId:'s1',start:split+1,end:chars(t).length}]}];
 const i=contracts.validateResumeStructureInput(inputFor(c)),p=proposalFor(c,i);assert.deepEqual(contracts.validateResumeStructureProposal(p,i),p);
});
