import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateResumeGenerationRequest } from '../src/generation-request.ts';

const request = { resumeId: 'resume_synthetic', revision: 1, role: 'frontend-creative-developer',
  templateId: 'cyber-creator-v1', idempotencyKey: 'synthetic-request' };

test('current saved-resume requests allow each public template and preserve asset fields', () => {
  for (const templateId of ['cyber-creator-v1', 'pixel-world-v1', 'warm-macaron-v1']) {
    const input = { ...request, templateId };
    assert.deepEqual(validateResumeGenerationRequest(input), input);
  }
  const photo = { ...request, templateId: 'warm-macaron-v1', photoAssetId: 'photo_synthetic' };
  assert.deepEqual(validateResumeGenerationRequest(photo), photo);
});

test('retired browser brief and preference requests cannot start a new task', () => {
  for (const input of [{ brief: {} }, { ...request, answers: {} },
    { ...request, templateId: undefined }, { ...request, brief: {} }]) {
    assert.throws(() => validateResumeGenerationRequest(input), { status: 410, errorCode: 'LEGACY_GENERATION_RETIRED' });
  }
});

test('new requests reject invalid fields without weakening historical config contracts', () => {
  for (const input of [null, [], {}, { ...request, resumeId: '' }, { ...request, resumeId: '../private' },
    { ...request, revision: 0 }, { ...request, revision: 1.2 }, { ...request, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...request, role: 'unknown' }, { ...request, templateId: 'warm-v1' },
    { ...request, idempotencyKey: '' }, { ...request, content: {} }, { ...request, rawPdf: 'private' },
    { ...request, photoAssetId: '' }, { ...request, portraitAssetId: 42 }]) {
    assert.throws(() => validateResumeGenerationRequest(input), { status: 400 });
  }
});

test('asset combinations cannot route a photo to a different template or mix workflows', () => {
  for (const input of [{ ...request, photoAssetId: 'photo' },
    { ...request, portraitAssetId: 'portrait_synthetic', styleId: 'cyber-lofi-print-v1' },
    { ...request, templateId: 'pixel-world-v1', portraitAssetId: 'portrait' },
    { ...request, styleId: 'cyber-lofi-print-v1' },
    { ...request, portraitAssetId: 'portrait', styleId: 'pixel-halfbody-v1' },
    { ...request, templateId: 'warm-macaron-v1', photoAssetId: 'photo', portraitAssetId: 'portrait' }]) {
    assert.throws(() => validateResumeGenerationRequest(input), { status: 400 });
  }
});
