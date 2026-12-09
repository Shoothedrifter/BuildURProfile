import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {planFromLayout} from '../../web/src/lib/resumeLayout.ts';
import {evaluateSemanticPlan} from '../../../scripts/evaluate-resume-semantics.mjs';

const corpus = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/resume-semantic-acceptance.v1.json', import.meta.url)));
const sample = corpus.cases.find(c => c.id === 'independent-award-inside-education');

test('semantic evaluation rejects source-valid but wrongly classified awards', () => {
  const result = evaluateSemanticPlan(sample.layout, planFromLayout(sample.layout), sample.expected);
  assert.equal(result.passed, false);
  assert.ok(result.failures.includes('MODULE_ASSIGNMENT'));
});

test('semantic evaluation accepts the independently labelled grouping and rejects merged entries', () => {
  const plan = planFromLayout(sample.layout);
  const award = sample.layout.spans.find(s => s.text.includes('国家奖学金'));
  const education = plan.anchors.find(a => a.kind === 'education');
  const refs = education.sourceRefs.filter(r => r.spanId === award.spanId);
  education.sourceRefs = education.sourceRefs.filter(r => r.spanId !== award.spanId);
  plan.anchors.push({anchorId:'semantic-award',kind:'awards',sourceRefs:refs,needsReview:false});
  assert.equal(evaluateSemanticPlan(sample.layout, plan, sample.expected).passed, true);
  const expected = structuredClone(sample.expected);
  const project = expected.items.find(i => i.kind === 'projects');
  expected.items.push(structuredClone(project));
  assert.ok(evaluateSemanticPlan(sample.layout, plan, expected).failures.includes('ITEM_GROUPING'));
});

test('semantic evaluation rejects missing identity and identity leaked to ordinary modules', () => {
  const sample = corpus.cases.find(c => c.id === 'unlabelled-header-rare-surname');
  const result = evaluateSemanticPlan(sample.layout, planFromLayout(sample.layout), sample.expected);
  assert.ok(result.failures.includes('IDENTITY_FIELDS'));
  assert.ok(result.failures.includes('IDENTITY_ISOLATION'));
});
