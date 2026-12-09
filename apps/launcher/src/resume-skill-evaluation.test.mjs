import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {evaluateSkillSemanticPlan} from '../../../scripts/evaluate-resume-semantics.mjs';
import {planFromLayout} from '../../web/src/lib/resumeLayout.ts';
const corpus=JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json',import.meta.url)));
function oracle(c){const old=planFromLayout(c.layout);return{...old,version:'resume-parse-plan-v3',planning:{method:'model',reasonCode:null},anchors:c.expected.items.map((item,i)=>({anchorId:'g'+i,kind:item.kind,sourceRefs:item.sourceRefs,needsReview:false}))};}
test('skill semantic evaluation rejects a source-valid giant entry despite correct module membership',()=>{
 const c=corpus.cases[0],p=oracle(c);
 p.anchors=[{...p.anchors[0],sourceRefs:p.anchors.flatMap(a=>a.sourceRefs)}];
 const r=evaluateSkillSemanticPlan(c.layout,p,c.expected);
 assert.equal(r.passed,false);assert.ok(r.failures.includes('SKILL_CATEGORY_MERGED'));assert.ok(r.failures.includes('ITEM_GROUPING'));
 assert.ok(!r.failures.includes('SOURCE_VALIDATION'));
});
test('skill semantic evaluation accepts each independently labelled category and rejects one-tool-per-entry',()=>{
 const c=corpus.cases[0];assert.equal(evaluateSkillSemanticPlan(c.layout,oracle(c),c.expected).passed,true);
 const single=corpus.cases.find(c=>c.id==='same-category-many-tools'),p=oracle(single),r=p.anchors[0].sourceRefs[0];
 p.anchors=[{...p.anchors[0],sourceRefs:[{...r,end:12}]},{...p.anchors[0],anchorId:'extra',sourceRefs:[{...r,start:12}]}];
 const result=evaluateSkillSemanticPlan(single.layout,p,single.expected);
 assert.equal(result.passed,false);assert.ok(result.failures.includes('SKILL_CATEGORY_OWNERSHIP'));
});
test('skill semantic evaluation rejects honour text kept in the skills category',()=>{
 const c=corpus.cases.find(c=>c.id==='independent-honour-moves-out-of-skills'),p=oracle(c);
 p.anchors.find(a=>a.kind==='awards').kind='skills';
 assert.ok(evaluateSkillSemanticPlan(c.layout,p,c.expected).failures.includes('SKILL_CATEGORY_OWNERSHIP'));
});
