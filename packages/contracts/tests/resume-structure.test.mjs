import assert from 'node:assert/strict';
import test from 'node:test';
import golden from '../fixtures/resume-layout-golden.v1.json' with {type:'json'};
import {validateResumeParsePlanV3,validateResumeParsePlanV2,materializeResumeSource} from '../src/resume-layout.ts';
import {validateResumeStructureInput,validateResumeStructureProposal} from '../src/resume-structure.ts';
const input=()=>({version:'resume-structure-input-v1',fileId:'test',sourceRevision:'b'.repeat(64),headings:[],units:[
 {unitId:'author_r0_2',sourceRefs:[{spanId:'author',start:0,end:2}],page:1,text:'𠮷晓',bbox:[30,20,100,40],fontSize:20,bold:false,identityKeys:['name'],private:true},
 {unitId:'body_r0_10',sourceRefs:[{spanId:'body',start:0,end:10}],page:1,text:'合成项目',bbox:[30,80,200,95],fontSize:12,bold:false,identityKeys:[],private:false}]});
const proposal=()=>({version:'resume-structure-proposal-v1',entries:[{kind:'projects',unitIds:['body_r0_10']}],identity:[{key:'name',unitIds:['author_r0_2']}]});
test('semantic plan v3 preserves the v2 evidence semantics without weakening the old boundary',()=>{
 const plan={...golden.plan,version:'resume-parse-plan-v3',planning:{method:'model',reasonCode:null}};
 assert.deepEqual(validateResumeParsePlanV3(plan,golden.layout),plan);
 assert.deepEqual(materializeResumeSource(golden.layout,plan),golden.source);
 assert.throws(()=>validateResumeParsePlanV2(plan,golden.layout));
});
test('planning metadata admits only paired model or safe fallback decisions',()=>{
 for(const planning of [{method:'model',reasonCode:'MODEL_TIMEOUT'},{method:'rules-fallback',reasonCode:null},{method:'rules-fallback',reasonCode:'private diagnostic message'},{method:'invented',reasonCode:null}])
  assert.throws(()=>validateResumeParsePlanV3({...golden.plan,version:'resume-parse-plan-v3',planning},golden.layout));
});
test('a source-bound proposal may omit private units because the compiler owns them',()=>{
 assert.deepEqual(validateResumeStructureInput(input()),input());
 assert.deepEqual(validateResumeStructureProposal(proposal(),input()),proposal());
});
for(const [name,edit]of [
 ['invented ID',p=>p.entries[0].unitIds.push('nonexistent')],
 ['overlap',p=>p.entries.push({...p.entries[0]})],
 ['private into body',p=>p.entries[0].unitIds.push('author_r0_2')],
 ['body into private',p=>p.entries[0].kind='basicInfo'],
 ['body contact as author',p=>p.identity=[{key:'email',unitIds:['body_r0_10']}]],
 ['invented heading deletion',p=>p.nonContentRefs=[{spanId:'body',start:0,end:10,reason:'heading'}]],
 ['new fields',p=>p.identity[0].value='rewritten'],
])test('semantic proposal rejects '+name,()=>{
 const p=proposal();edit(p);assert.throws(()=>validateResumeStructureProposal(p,input()),{message:'INVALID_PROPOSAL'});
});
test('inherited fields and coercions do not count as JSON contract fields',()=>{
 const p=proposal();Object.setPrototypeOf(p,{constructor:'pollution'});assert.throws(()=>validateResumeStructureProposal(p,input()));
 for(const edit of [i=>i.units[0].private='true',i=>i.units[0].sourceRefs[0].start='0',i=>i.units[0].identityKeys.push('name'),i=>i.units.push(i.units[0]),i=>i.units[0].sourceRefs[0].end=0]){
  const i=input();edit(i);assert.throws(()=>validateResumeStructureInput(i));
 }
});

test('proposal v2 supports distinct exact fragments within one ordinary unit',()=>{
 const i=input();i.units[1].text='School bachelor GPA3.9 Scholarship';i.units[1].sourceRefs[0].end=i.units[1].text.length;
 const p={version:'resume-structure-proposal-v2',entries:[
  {kind:'education',unitIds:[],fragments:[{unitId:'body_r0_10',quote:'School bachelor GPA3.9'}]},
  {kind:'awards',unitIds:[],fragments:[{unitId:'body_r0_10',quote:'Scholarship'}]}
 ],identity:[]};
 assert.deepEqual(validateResumeStructureProposal(p,i),p);
 for(const edit of [
  p=>p.entries[0].fragments[0].quote='Schoolbachelor',
  p=>p.entries[1].fragments[0].quote='GPA3.9 Scholarship',
  p=>p.entries[0].unitIds.push('body_r0_10'),
  p=>p.entries[0].fragments[0].unitId='author_r0_2',
  p=>p.entries[0].fragments=[],
  p=>delete p.entries[0].unitIds,
 ]){const changed=structuredClone(p);edit(changed);assert.throws(()=>validateResumeStructureProposal(changed,i));}
});

test('v2 delegates all private ownership to the application while v1 keeps its compatibility contract',()=>{
 const i=input();
 const v1={version:'resume-structure-proposal-v1',entries:[{kind:'basicInfo',unitIds:['author_r0_2']}],identity:[{key:'name',unitIds:['author_r0_2']}]};
 assert.deepEqual(validateResumeStructureProposal(v1,i),v1);
 const v2={version:'resume-structure-proposal-v2',entries:[{kind:'basicInfo',unitIds:['author_r0_2'],fragments:[]}],identity:v1.identity};
 assert.throws(()=>validateResumeStructureProposal(v2,i),{message:'INVALID_PROPOSAL'});
 const nominationOnly={...v2,entries:[]};
 assert.deepEqual(validateResumeStructureProposal(nominationOnly,i),nominationOnly);
});
