import assert from 'node:assert/strict';
import test from 'node:test';
import golden from '../fixtures/resume-layout-golden.v1.json' with {type:'json'};

test('canonical plan and source preserve non-BMP ranges across pages', async () => {
  const api = canonical;
  assert.equal(typeof api.validateResumeLayout,'function');
  const layout=api.validateResumeLayout(golden.layout);
  assert.deepEqual(api.materializeResumeSource(layout, golden.plan), golden.source);
  assert.deepEqual(api.validateResumeSourceV3(golden.source), golden.source);
  for (const edit of [
    p => p.anchors[0].sourceRefs[0].start++,
    p => p.anchors[0].sourceRefs[0].start--,
    p => p.anchors[0].sourceRefs[0].end++,
    p => p.identityFields[0].value='forged',
    p => p.anchors[0].kind='education',
  ]) {
    const plan = structuredClone(golden.plan);
    edit(plan);
    assert.throws(() => api.validateResumeParsePlanV2(plan, layout));
  }
  assert.deepEqual(api.validateResumeParsePlanV2({...golden.plan,identityFields:[]}, layout).identityFields, []);
});

test('invalid geometry, provenance, retention, limits and unexpected keys are rejected',async () => {
  const {validateResumeLayout} = await import('../src/resume-layout.ts');
  for (const edit of [
    l => l.spans[0].page=3,
    l => l.spans[0].bbox[2]=401,
    l => l.pages[0].width=Infinity,
    l => l.spans[0].text='X'.repeat(12001),
    l => l.expiresAt='2026-12-10T00:00:00Z',
    l => l.spans[0].text='   ',
    l => l.spans.push(l.spans[0]),
    l => l.rules=Array(5001).fill(l.rules[0]),
    l => l.spans[0].ocrConfidence='1',
    l => l.spans[0].constructor='unrecognized field',
    l => l.fileId='id\n',
  ]) {
    const input = structuredClone(golden.layout);
    edit(input);
    assert.throws(() => validateResumeLayout(input));
  }
});

test('identity ranges retain their source order',async () => {
  const {validateResumeParsePlanV2} = await import('../src/resume-layout.ts');
  const plan = structuredClone(golden.plan);
  Object.assign(plan.identityFields[0], {value:'秋𠮷',sourceRefs:[
    {spanId:'s0',start:3,end:4},{spanId:'s0',start:2,end:3}
  ]});
  assert.throws(() => validateResumeParsePlanV2(plan,golden.layout));
});

test('legacy coercions stay outside canonical contracts',async () => {
  const api = await import('../src/resume-layout.ts');
  for (const value of [true,'1']) {
    for (const key of ['page','fontSize']) {
      const layout = structuredClone(golden.layout);
      layout.spans[0][key]=value;
      assert.throws(() => api.validateResumeLayout(layout));
    }
    const source=structuredClone(golden.source);
    source.blocks[0].page=value;
    assert.throws(() => api.validateResumeSourceV3(source));
    const plan=structuredClone(golden.plan);
    plan.anchors[0].sourceRefs[0].start=value;
    assert.throws(() => api.validateResumeParsePlanV2(plan,golden.layout));
    plan.anchors[0].sourceRefs[0].start=2;
    plan.anchors[0].needsReview='false';
    assert.throws(() => api.validateResumeParsePlanV2(plan,golden.layout));
  }
});

import cases from '../fixtures/resume-layout-parity.v1.json' with {type:'json'};
import * as canonical from '../src/resume-layout.ts';

test('plan caps email after compatibility normalization', () => {
  for (const normalizedLength of [2000, 2001]) {
    const {layout, plan} = structuredClone(golden);
    const raw = 'a'.repeat(normalizedLength - 1999) + '\uFB03'.repeat(662) + '@example.test';
    layout.spans[0].text = '邮箱' + raw;
    const ref = plan.anchors[0].sourceRefs[0];
    ref.end = 2 + raw.length;
    Object.assign(plan.identityFields[0], {key:'email',label:'邮箱',value:raw,sourceRefs:[ref]});
    const validate = () => canonical.validateResumeParsePlanV2(plan, layout);
    if (normalizedLength === 2000) assert.equal(validate().identityFields[0].value, raw);
    else assert.throws(validate, {message:'INVALID_LAYOUT_PLAN'});
  }
});

for (const {name,accept,patches,firstBlockText} of cases) {
  test(name,() => {
    const sample=structuredClone(golden);
    for (const [path,value] of patches) {
      const parts=path.split('.');
      const key=parts.pop();
      parts.reduce((parent,part)=>parent[part],sample)[key]=value;
    }
    const validate=()=>canonical.materializeResumeSource(sample.layout,sample.plan);
    if (accept) {
      const source = validate();
      if (firstBlockText !== undefined) assert.equal(source.blocks[0].text, firstBlockText);
    } else {
      assert.throws(validate);
    }
  });
}
