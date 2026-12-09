import { isDeepStrictEqual } from 'node:util';
import { materializeResumeSource } from '../../../contracts/src/resume-layout.ts';
import { normalizeEvidence, removeWhitespace } from '../../../contracts/src/resume-unicode.ts';

export const isSkillGroupingWorkflow = version => ['resume-parse-v10', 'resume-parse-v11'].includes(version);
export const isSemanticWorkflow = version => ['resume-parse-v8', 'resume-parse-v9'].includes(version) || isSkillGroupingWorkflow(version);
export const isCanonicalWorkflow = version => ['resume-parse-v6', 'resume-parse-v7'].includes(version) || isSemanticWorkflow(version);

function requireMatch(condition) {
  if (!condition) throw new Error('INVALID_DRAFT');
}

// The editor and history can mix revisions. Only the protected task snapshot
// represents canonical lineage. Keep evidence IDs in their existing read model.
export function legacyEvidenceView(source) {
  const { sourceRevision, blocks, ...metadata } = source;
  return {...metadata, version:'resume-source-v2', extractionVersion:'pdf-layout-v2',
    blocks:blocks.map(({sourceRefs, ...block}) => block)};
}

export function verifyCanonicalCompletion(bundle, source, draft) {
  const expected = materializeResumeSource(bundle.layout, bundle.plan);
  requireMatch(isDeepStrictEqual(source, expected));
  const items = new Map();
  for (const section of draft.sections) {
    for (const item of section.items) {
      const id = item.sourceBlockIds[0];
      requireMatch(!items.has(id) && item.origin === 'agent' && !item.included
        && item.facts.every(fact => fact.included === false));
      items.set(id, {kind: section.kind, item});
    }
  }
  requireMatch(items.size === bundle.plan.anchors.length);
  let cursor = 0;
  for (const anchor of bundle.plan.anchors) {
    const blocks = expected.blocks.slice(cursor, cursor + anchor.sourceRefs.length);
    cursor += blocks.length;
    const {kind, item} = items.get(blocks[0].blockId);
    requireMatch(isDeepStrictEqual(item.sourceBlockIds, blocks.map(block => block.blockId)));
    const sourceConfidence = blocks.reduce((confidence, block) =>
      block.sourceType === 'ocr' ? Math.min(confidence, block.ocrConfidence) : confidence, 1);
    requireMatch(item.segmentationConfidence === sourceConfidence && item.confidence <= sourceConfidence);
    requireMatch(kind === anchor.kind || (bundle.plan.version === 'resume-parse-plan-v2'
      && anchor.kind === 'other' && kind !== 'basicInfo' && item.confidence >= .9));
    const text = blocks.map(block => block.text).join('\n');
    const overflow = Array.from(text).length > 12000;
    requireMatch(item.sourceText === (overflow ? '' : text));
    requireMatch(!(overflow || anchor.needsReview || blocks.some(b => b.sourceType === 'ocr' && b.ocrConfidence < .8))
      || item.needsReview);
    const facts = bundle.plan.identityFields.filter(field => field.sourceRefs.every(ref =>
      anchor.sourceRefs.some(owner => owner.spanId === ref.spanId && owner.start <= ref.start && owner.end >= ref.end)))
      .map(({key,label,value}) => ({key,label,value:key === 'email' ? removeWhitespace(normalizeEvidence(value)) : value,included:false}));
    requireMatch(isDeepStrictEqual(item.facts, facts));
  }
  return legacyEvidenceView(expected);
}
