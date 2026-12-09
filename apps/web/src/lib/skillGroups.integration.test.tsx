import { StrictMode } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import draftFixture from '../../../../packages/contracts/fixtures/resume-draft.v1.json';
import sourceFixture from '../../../../packages/contracts/fixtures/resume-source.v1.json';
import skillAcceptance from '../../../../packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json';
import type { DesignConfigV4, ResumeDisplayItem, StructuredResumeV3 } from '../../../../packages/contracts/src/config';
import { normalizeResumeDraft, projectConfirmedResumeV3, validateResumeDraftV2 } from '../../../../packages/contracts/src/resume-draft';
import { templateToConfig } from '../../../../packages/skills/src/mapping';
import { ShowcasePage } from '../ShowcasePage';
import { buildStaticHtml } from '../server/export.mjs';

type TemplateId = 'cyber-creator-v1' | 'pixel-world-v1';
type Group = { title: string; details: string; sourceText: string };
type OrderedItem = ResumeDisplayItem & { order: number };
const templates: TemplateId[] = ['cyber-creator-v1', 'pixel-world-v1'];
// Reuse the independently labelled source oracle, not the compiler's output.
// This proves propagation of correct upstream groups, not model understanding.
const cases = ['explicit-six-categories', 'explicit-three-categories', 'unknown-four-categories',
  'same-category-many-tools', 'wrapped-repeated-category-across-pages'].map(id => {
  const sample = skillAcceptance.cases.find(entry => entry.id === id)!;
  const spans = new Map(sample.layout.spans.map(span => [span.spanId, Array.from(span.text)]));
  const quote = (refs: { spanId: string; start: number; end: number }[]) =>
    refs.map(ref => spans.get(ref.spanId)!.slice(ref.start, ref.end).join('')).join('\n');
  const items = sample.expected.items.filter(item => item.kind === 'skills');
  return { name: id, groups: sample.expected.skillGroups.map((group, index) => ({
    title: group.label, details: quote(group.contentRefs), sourceText: quote(items[index].sourceRefs)
  })) satisfies Group[] };
});

afterEach(() => vi.unstubAllGlobals());

function reducedMotion(query: string): MediaQueryList {
  return { matches: query === '(prefers-reduced-motion: reduce)', media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true };
}

/** Exercise the real draft-save validator and JSON boundary before projection.
 * This portable Web test does not claim to perform a PostgreSQL/HTTP save. */
function savedProjection(groups: readonly Group[], visible = true) {
  const draft = normalizeResumeDraft(draftFixture), source = structuredClone(sourceFixture);
  for (const section of draft.sections) if (section.kind !== 'basicInfo') { section.items = []; section.visible = false; }
  const skills = draft.sections.find(section => section.kind === 'skills')!;
  skills.visible = visible;
  skills.items = groups.map((group, order) => {
    const blockId = `skill-source-${order}`;
    source.blocks.push({ ...structuredClone(source.blocks[0]), blockId, text: group.sourceText,
      readingOrder: order + 1, bbox: [0, 30 + order * 2, 100, 31 + order * 2] });
    return { ...structuredClone(draft.sections[0].items[0]), ...group, itemId: `skill-category-${order}`,
      order, facts: [], included: false, needsReview: true, sourceBlockIds: [blockId],
      supplements: { text: '', links: [], images: [] }, editedFields: [] };
  }).reverse(); // Array position must not override saved order.
  const validated = validateResumeDraftV2(draft, source);
  const reopened = validateResumeDraftV2(JSON.parse(JSON.stringify(validated)), source);
  expect(reopened).toEqual(validated);
  const content = projectConfirmedResumeV3(reopened);
  if (content.resume?.version !== 'resume-v3') throw new Error('Ordered public resume required');
  return { draft, source, reopened, content, resume: content.resume };
}

function expectedItems(groups: readonly Group[]) {
  return groups.map((group, order) => ({ ...group, itemId: `skill-category-${order}`, order }));
}

function expectIdentityAndText(items: readonly OrderedItem[], groups: readonly Group[]) {
  expect(items.map(({ itemId, order, title, details, sourceText }) => ({ itemId, order, title, details, sourceText })))
    .toEqual(expectedItems(groups));
}

function configFor(templateId: TemplateId, groups: readonly Group[], visible = true): DesignConfigV4 {
  return { ...templateToConfig(templateId, 'ui-ux-designer'), content: savedProjection(groups, visible).content } as DesignConfigV4;
}

function regionOf(doc: ParentNode, templateId: TemplateId): HTMLElement {
  const region = doc.querySelector<HTMLElement>(templateId === 'cyber-creator-v1' ? '.cyber-capabilities' : '.pixel-skill-toolbox');
  expect(region).not.toBeNull();
  return region!;
}

function controlsOf(region: HTMLElement, templateId: TemplateId): HTMLButtonElement[] {
  return [...region.querySelectorAll<HTMLButtonElement>(templateId === 'cyber-creator-v1' ? '.cyber-skills-tabs button' : '.pixel-skill-slots button')];
}

function activeEntry(region: HTMLElement, templateId: TemplateId) {
  return region.querySelector<HTMLElement>(templateId === 'cyber-creator-v1' ? '.cyber-skill-detail' : '.pixel-skill-record .pixel-entry')!;
}

function expectActive(region: HTMLElement, templateId: TemplateId, group: Group) {
  const entry = activeEntry(region, templateId);
  expect(entry).not.toBeNull();
  expect(entry.querySelector('h3,h4')?.textContent).toBe(group.title);
  expect(entry.querySelector(templateId === 'cyber-creator-v1' ? ':scope > p.cyber-preserve-lines' : ':scope > p.pixel-copy')?.textContent)
    .toBe(group.details);
  if (group.sourceText.trim() !== group.details.trim()) expect(entry.querySelector('details p')?.textContent).toBe(group.sourceText);
  else expect(entry.textContent).toContain(group.sourceText); // Equal source is already displayed as the full summary.
}

async function until(predicate: () => boolean) {
  await vi.waitFor(() => expect(predicate()).toBe(true), { timeout: 3000, interval: 10 });
}

for (const sample of cases) {
  it(`preserves exact saved identity, order and source through projection: ${sample.name}`, () => {
    const { content, resume } = savedProjection(sample.groups);
    expectIdentityAndText(resume.sections.find(section => section.kind === 'skills')!.items, sample.groups);
    expect(JSON.stringify(content)).not.toMatch(/sourceBlockIds|confidence|editedFields|fileId/);
    expect(resume.sections.find(section => section.kind === 'skills')!.items).toHaveLength(sample.groups.length);
  });

  for (const templateId of templates) {
    it(`selects every projected category with motion disabled in ${templateId}: ${sample.name}`, () => {
      vi.stubGlobal('matchMedia', reducedMotion);
      const { container } = render(<StrictMode><ShowcasePage config={configFor(templateId, sample.groups)} touchDowngraded /></StrictMode>);
      const region = regionOf(container, templateId), controls = controlsOf(region, templateId);
      expect(controls).toHaveLength(sample.groups.length);
      if (templateId === 'cyber-creator-v1') expect(region.querySelector('.cyber-skills-stage')).toBeNull();
      sample.groups.forEach((group, index) => {
        expect(controls[index].textContent).toContain(group.title);
        fireEvent.click(controls[index]);
        expect(controls[index]).toHaveAttribute('aria-pressed', 'true');
        expect(controls.filter(button => button.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
        expectActive(region, templateId, group);
      });
    });

    it(`runs exported JS and opens each exact category in ${templateId}: ${sample.name}`, async () => {
      const config = configFor(templateId, sample.groups);
      const page = new JSDOM(buildStaticHtml(config), { runScripts: 'dangerously', pretendToBeVisual: true,
        beforeParse(window) { window.matchMedia = reducedMotion; } });
      try {
        const doc = page.window.document;
        await until(() => Boolean(doc.querySelector(templateId === 'cyber-creator-v1' ? '.cyber-skills-tabs' : '.pixel-skill-slots')));
        const embedded = JSON.parse(doc.getElementById('buildurprofile-config')!.textContent!).content.resume as StructuredResumeV3;
        expectIdentityAndText(embedded.sections.find(section => section.kind === 'skills')!.items, sample.groups);
        const region = regionOf(doc, templateId), controls = controlsOf(region, templateId);
        expect(controls).toHaveLength(sample.groups.length);
        if (templateId === 'cyber-creator-v1') await until(() => !region.querySelector('.cyber-skills-stage'));
        for (const [index, group] of sample.groups.entries()) {
          controls[index].click();
          await until(() => controls[index].getAttribute('aria-pressed') === 'true'
            && activeEntry(region, templateId)?.querySelector('h3,h4')?.textContent === group.title);
          expectActive(region, templateId, group);
          const details = activeEntry(region, templateId).querySelector<HTMLDetailsElement>('details')!;
          if (!details.open) details.querySelector('summary')!.click();
          await until(() => details.open);
          expect(details.querySelector('p')?.textContent).toBe(group.sourceText);
        }
        if (templateId === 'pixel-world-v1' && sample.groups.length > 1) {
          region.querySelector<HTMLButtonElement>('.pixel-skill-caption button')!.click();
          await until(() => region.querySelectorAll('.pixel-skill-record').length === sample.groups.length);
          for (const group of sample.groups) expect(region.textContent).toContain(group.details);
        }
      } finally { page.window.close(); }
    });
  }
}

it('retains a merged bad-input control instead of pretending the template repairs semantic grouping', () => {
  const groups = cases[0].groups;
  const merged = [{ title: '专业技能', details: groups.map(group => `${group.title}：${group.details}`).join('\n'),
    sourceText: groups.map(group => group.sourceText).join('\n') }];
  const items = savedProjection(merged).resume.sections.find(section => section.kind === 'skills')!.items;
  expect(items).toHaveLength(1);
  expect(() => expectIdentityAndText(items, groups)).toThrow();
  expectIdentityAndText(items, merged);
  vi.stubGlobal('matchMedia', reducedMotion);
  for (const templateId of templates) {
    const { container } = render(<StrictMode><ShowcasePage config={configFor(templateId, merged)} touchDowngraded /></StrictMode>);
    const region = regionOf(container, templateId);
    expect(controlsOf(region, templateId)).toHaveLength(1);
    expectActive(region, templateId, merged[0]);
  }
});

for (const templateId of templates) {
  it(`keeps every one of 100 confirmed categories selectable in ${templateId}`, () => {
    const groups = Array.from({ length: 100 }, (_, index) => ({ title: `自定义类别 ${index + 1}`,
      details: `第 ${index + 1} 条的完整说明。`, sourceText: `来源 ${index + 1}：保留原文。` }));
    vi.stubGlobal('matchMedia', reducedMotion);
    const config = configFor(templateId, groups);
    expectIdentityAndText(config.content.resume.sections.find(section => section.kind === 'skills')!.items, groups);
    const { container } = render(<StrictMode><ShowcasePage config={config} touchDowngraded /></StrictMode>);
    const region = regionOf(container, templateId), controls = controlsOf(region, templateId);
    expect(controls).toHaveLength(100);
    fireEvent.click(controls[99]);
    expect(controls[99]).toHaveAttribute('aria-pressed', 'true');
    expectActive(region, templateId, groups[99]);
  });

  it(`does not publish hidden skill categories in ${templateId} or its HTML export`, async () => {
    const config = configFor(templateId, cases[0].groups, false);
    expect(config.content.resume.sections.some(section => section.kind === 'skills')).toBe(false);
    const html = buildStaticHtml(config);
    for (const group of cases[0].groups) expect(html).not.toContain(group.sourceText);
    const page = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true,
      beforeParse(window) { window.matchMedia = reducedMotion; } });
    try {
      await until(() => Boolean(page.window.document.querySelector('h1')));
      expect(page.window.document.querySelector('.cyber-capabilities,.pixel-skill-toolbox')).toBeNull();
    } finally { page.window.close(); }
  });
}

it('rejects 101 saved skill categories without truncating the supplied draft', () => {
  const groups = Array.from({ length: 101 }, (_, index) => ({ title: `类别 ${index}`, details: `内容 ${index}`, sourceText: `原文 ${index}` }));
  expect(() => savedProjection(groups)).toThrow();
  expect(groups).toHaveLength(101);
  expect(groups[100]).toEqual({ title: '类别 100', details: '内容 100', sourceText: '原文 100' });
});
