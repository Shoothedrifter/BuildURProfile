import { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { normalizeResumeDraft, projectConfirmedResumeV3 } from '../../../packages/contracts/src/resume-draft';
import { validateResumeGenerationRequest, type CurrentTemplateId } from '../../../packages/contracts/src/generation-request';
import { templateToConfig } from '../../../packages/skills/src/mapping';
import fixture from '../../../packages/contracts/fixtures/resume-draft.v1.json';
import App from './App';
import { generationApi } from './lib/generationApi';

// Keep App, SDK, projection and renderers real. Only the HTTP transport and
// local photo decoding are simulated; real handler/DB validation lives in node:test.
vi.mock('./lib/portrait', () => ({ preparePortrait: vi.fn().mockResolvedValue('data:image/png;base64,c3ludGhldGlj'),
  preloadPortraitImage: vi.fn().mockResolvedValue(undefined) }));

beforeEach(() => {
  window.history.replaceState(null, '', '/style/resume_synthetic');
  sessionStorage.clear();
  generationApi.clearSavedGeneration();
  vi.stubGlobal('scrollTo', vi.fn());
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => { vi.unstubAllGlobals(); });

for (const [templateId, label, renderer] of [
  ['cyber-creator-v1', '赛博科技', 'cyber-creator-page'],
  ['pixel-world-v1', '像素世界风', 'pixel-world-page'],
  ['warm-macaron-v1', '暖调马卡龙', 'warm-macaron-page']
] as const) {
  it(`actual SDK carries selected ${templateId} from saved draft to its renderer`, async () => {
    const submitted = connectTransport(templateId);
    render(<StrictMode><App initialPhase="quiz" styleResumeId="resume_synthetic" /></StrictMode>);
    fireEvent.click(await screen.findByRole('button', { name: label }));
    fireEvent.click(screen.getByRole('button', { name: /生成我的 Showcase/ }));
    expect(await screen.findByTestId(renderer)).toHaveTextContent('合成用户');
    expect(submitted.requests).toHaveLength(1);
    expect(submitted.requests[0]).toMatchObject({ resumeId: 'resume_synthetic', revision: 1,
      role: 'frontend-creative-developer', templateId, portraitAssetId: null });
    for (const key of ['brief', 'content', 'answers', 'sourceRefs']) expect(submitted.requests[0]).not.toHaveProperty(key);
    expect(sessionStorage.getItem('burp-avatar-task')).toBeNull();
  });
}

it('macaron photo selection reaches the real SDK upload and renders the saved direct photo', async () => {
  const submitted = connectTransport('warm-macaron-v1');
  render(<StrictMode><App initialPhase="quiz" styleResumeId="resume_synthetic" /></StrictMode>);
  await screen.findByRole('button', { name: '暖调马卡龙' });
  // 默认选中的是像素世界风，马卡龙的照片直出链路要先点马卡龙卡
  fireEvent.click(screen.getByRole('button', { name: '暖调马卡龙' }));
  fireEvent.change(screen.getByLabelText('选择个人肖像照片'), {
    target: { files: [new File(['synthetic'], 'synthetic.png', { type: 'image/png' })] }
  });
  await waitFor(() => expect(screen.getByRole('button', { name: /生成我的 Showcase/ })).toBeEnabled());
  await screen.findByAltText('已选照片预览');
  fireEvent.click(screen.getByRole('button', { name: /生成我的 Showcase/ }));
  const page = await screen.findByTestId('warm-macaron-page');
  expect(submitted.photoUploads).toBe(1);
  expect(submitted.requests[0]).toMatchObject({ templateId: 'warm-macaron-v1', photoAssetId: 'photo_synthetic', portraitAssetId: null });
  expect(page.querySelector('img[src="data:image/png;base64,c3ludGhldGlj"]')).not.toBeNull();
});

function connectTransport(templateId: CurrentTemplateId) {
  const draft = { ...normalizeResumeDraft(fixture), revision: 1 };
  const content = projectConfirmedResumeV3(draft);
  const state = { requests: [] as Record<string, unknown>[], photoUploads: 0 };
  const config = { ...templateToConfig(templateId, 'frontend-creative-developer'), content };
  const project = () => ({ id: 'project_synthetic', resumeId: draft.resumeId, config: state.photoUploads ? {
    ...config, heroPhoto: { assetUrl: 'data:image/png;base64,c3ludGhldGlj', alt: '合成用户的个人照片' }
  } : config, revision: 1, paid: false, pendingAction: null });
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/session') return Response.json({ csrfToken: 'synthetic-csrf' });
    if (path === '/api/resumes/resume_synthetic') return Response.json({ draft });
    if (path === '/api/avatar-styles') return Response.json({ styles: [] });
    if (path === '/api/offer') return Response.json({ configured: false, priceFen: null, priceYuan: null, shareDays: 7 });
    if (path === '/api/projects') return Response.json(state.requests.length ? [project()] : []);
    if (path === '/api/projects/project_synthetic') return Response.json(project());
    if (path === '/api/portraits') {
      expect(JSON.parse(options!.body as string)).toEqual({ dataUrl: 'data:image/png;base64,c3ludGhldGlj' });
      state.photoUploads++;
      return Response.json({ id: 'photo_synthetic' });
    }
    if (path === '/api/generations') {
      const input = JSON.parse(options!.body as string);
      validateResumeGenerationRequest(input);
      expect(input.templateId).toBe(templateId);
      expect(options!.headers).toMatchObject({ 'x-csrf-token': 'synthetic-csrf' });
      state.requests.push(input);
      return Response.json({ id: 'task_synthetic', status: 'QUEUED' });
    }
    if (path === '/api/generations/task_synthetic') return Response.json({ status: 'SUCCEEDED', config, projectId: 'project_synthetic' });
    if (path.startsWith('/api/pixel-font')) return new Response(new Uint8Array());
    throw new Error(`Unexpected synthetic route: ${path}`);
  }));
  return state;
}
