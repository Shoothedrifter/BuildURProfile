import { expect, it } from 'vitest';
import fixture from '../../../../packages/contracts/fixtures/resume-draft.v1.json';
import { normalizeResumeDraft } from '../../../../packages/contracts/src/resume-draft';
import { mergeResumeItems, moveResumeItem, moveResumeSection, splitResumeItem } from './resumeEdit';
import { MAX_HIGHLIGHTS } from '../../../../packages/contracts/src/presentation-highlights.mjs';

function projectDraft() {
  const draft = normalizeResumeDraft(fixture);
  const projects = draft.sections.find(section => section.kind === 'projects')!;
  projects.items = [{ ...draft.sections[0].items[0], itemId: 'project-one', order: 0,
    title: '项目甲', details: '第一段\n\n第二段', sourceBlockIds: ['block_1'],
    supplements: { text: '说明', links: [{url:'https://example.com'}],
      images: [{imageId:'img_1',caption:'截图'}] } }];
  return draft;
}

it('moves modules and items with contiguous explicit order', () => {
  const draft = projectDraft();
  const moved = moveResumeSection(draft, 'projects', -1);
  expect(moved.sections.map(section => section.kind).indexOf('projects')).toBe(4);
  expect(moved.sections.map(section => section.order)).toEqual(Array.from({length:10},(_,i)=>i));
  const section = draft.sections.find(section => section.kind === 'projects')!;
  section.items.push({...section.items[0],itemId:'project-two',order:1});
  expect(moveResumeItem(draft,'projects','project-two',-1).sections.find(s=>s.kind==='projects')!.items.map(i=>i.itemId))
    .toEqual(['project-two','project-one']);
});

it('splits only at a selected paragraph boundary and keeps supplements on the first item', () => {
  const draft = projectDraft();
  expect(() => splitResumeItem(draft,'projects','project-one',0,'new-id')).toThrow();
  const result = splitResumeItem(draft,'projects','project-one',1,'new-id');
  const [first,second] = result.sections.find(s=>s.kind==='projects')!.items;
  expect(first).toMatchObject({itemId:'project-one',details:'第一段',needsReview:true});
  expect(first.supplements?.images).toEqual([{imageId:'img_1',caption:'截图'}]);
  expect(second).toMatchObject({itemId:'new-id',details:'第二段',needsReview:true,derivedFromItemId:'project-one'});
  expect(second.supplements?.images).toEqual([]);
  expect(draft.sections.find(s=>s.kind==='projects')!.items).toHaveLength(1);
});

it('splits sourceText by its own blank-line paragraphs at the same boundary', () => {
  const draft = projectDraft();
  const section = draft.sections.find(s=>s.kind==='projects')!;
  section.items[0].sourceText = '原文甲\n\n原文乙';
  const result = splitResumeItem(draft,'projects','project-one',1,'new-id');
  const [first,second] = result.sections.find(s=>s.kind==='projects')!.items;
  expect(first.sourceText).toBe('原文甲');
  expect(second.sourceText).toBe('原文乙');
  expect(first.editedFields).toContain('sourceText');
  expect(second.editedFields).toEqual(['details','sourceText']);
});

it('keeps the full sourceText on the first item when its paragraphs are fewer than the boundary', () => {
  const draft = projectDraft();
  const section = draft.sections.find(s=>s.kind==='projects')!;
  section.items[0].sourceText = '只有一段原文';
  const result = splitResumeItem(draft,'projects','project-one',1,'new-id');
  const [first,second] = result.sections.find(s=>s.kind==='projects')!.items;
  expect(first.sourceText).toBe('只有一段原文');
  expect(second.sourceText).toBe('');
  expect(first.editedFields).toContain('sourceText');
  expect(second.editedFields).toEqual(['details','sourceText']);
});

it('merges sourceText with a blank line and rejects results over the per-item limit', () => {
  const draft = projectDraft();
  const section = draft.sections.find(s=>s.kind==='projects')!;
  section.items[0].sourceText = '原文甲';
  section.items.push({...section.items[0],itemId:'project-two',order:1,title:'项目乙',
    sourceText:'原文乙',supplements:{text:'',links:[],images:[]}});
  const merged = mergeResumeItems(draft,'projects','project-one','project-two','combine');
  const item = merged.sections.find(s=>s.kind==='projects')!.items[0];
  expect(item.sourceText).toBe('原文甲\n\n原文乙');
  expect(item.editedFields).toContain('sourceText');
  section.items[1].sourceText = '长'.repeat(12000);
  expect(() => mergeResumeItems(draft,'projects','project-one','project-two','combine'))
    .toThrow('合并后的详情原文超过单条上限。');
});

it('does not lose assets when merging over a per-item limit', () => {
  const draft = projectDraft();
  const section = draft.sections.find(s=>s.kind==='projects')!;
  section.items.push({...section.items[0],itemId:'project-two',order:1,title:'项目乙',
    supplements:{text:'第二条说明',links:[],images:Array.from({length:6},(_,i)=>({imageId:`img_${i+2}`,caption:''}))}});
  expect(() => mergeResumeItems(draft,'projects','project-one','project-two','combine')).toThrow();
  expect(section.items).toHaveLength(2);
  const merged = mergeResumeItems(draft,'projects','project-one','project-two','first');
  expect(merged.sections.find(s=>s.kind==='projects')!.items).toHaveLength(1);
  expect(merged.sections.find(s=>s.kind==='projects')!.items[0].supplements?.images).toHaveLength(1);
  expect(merged.sections.find(s=>s.kind==='projects')!.items[0].details).toContain('项目乙');
});

it('keeps confirmed highlights only where a split can locate their value', () => {
  const draft = projectDraft();
  const campus = draft.sections.find(section => section.kind === 'campusExperience')!;
  const initial = draft.sections.find(section => section.kind === 'projects')!.items[0];
  campus.items = [{ ...initial, title: '校园实践', details: '活动策划说明\n\n互动量增长40%',
    presentationHighlights: [
      { id: 'h1', type: 'campus-metric', label: '互动量增长', value: '40', unit: '%', selected: true, origin: 'user' },
      { id: 'h2', type: 'campus-metric', label: '活动场次', value: '3', unit: '场', selected: true, origin: 'user' }
    ]
  }];
  const result = splitResumeItem(draft, 'campusExperience', initial.itemId, 1, 'new-campus');
  const [first, second] = result.sections.find(section => section.kind === 'campusExperience')!.items;
  expect(first.presentationHighlights).toEqual([expect.objectContaining({ id: 'h2', selected: false })]);
  expect(second.presentationHighlights).toEqual([expect.objectContaining({ id: 'h1', selected: true })]);
  expect(second.editedFields).toContain('presentationHighlights');
});

it('returns conflicting merged highlights to review and preserves distinct award tiers', () => {
  const draft = projectDraft();
  const awards = draft.sections.find(section => section.kind === 'awards')!;
  const initial = draft.sections.find(section => section.kind === 'projects')!.items[0];
  const award = (id: string, level: string, value: string) => ({ id, type: 'award-tier' as const,
    label: level, level, value, unit: '项', selected: true, origin: 'user' as const });
  awards.items = [
    { ...initial, itemId: 'award-first', details: '省级奖项5项',
      presentationHighlights: [award('h1', '省级', '5')] },
    { ...initial, itemId: 'award-second', order: 1, details: '省级奖项6项，省部级奖项2项',
      supplements: { text: '', links: [], images: [] },
      presentationHighlights: [award('h1', '省级', '6'), award('h2', '省部级', '2')] }
  ];
  const result = mergeResumeItems(draft, 'awards', 'award-first', 'award-second', 'combine');
  const rows = result.sections.find(section => section.kind === 'awards')!.items[0].presentationHighlights!;
  expect(rows.map(row => [row.level, row.selected])).toEqual([['省级', false], ['省级', false], ['省部级', true]]);
  expect(new Set(rows.map(row => row.id)).size).toBe(3);
});

// 编辑页成果面板已移除、用户无处精简：合并后超过上限不再报错，直接截断并优先保留会进作品集的已选成果
it('truncates merged highlights to the per-item limit, keeping selected rows first', () => {
  const draft = projectDraft();
  const campus = draft.sections.find(section => section.kind === 'campusExperience')!;
  const initial = draft.sections.find(section => section.kind === 'projects')!.items[0];
  const metric = (id: string, label: string, selected: boolean) => ({ id, type: 'campus-metric' as const,
    label, value: '1', unit: '%', selected, origin: 'user' as const });
  const rows = (prefix: string, selected: number, unselected: number) => [
    ...Array.from({ length: selected }, (_, i) => metric(`${prefix}-s${i}`, `${prefix}指标${i}`, true)),
    ...Array.from({ length: unselected }, (_, i) => metric(`${prefix}-u${i}`, `${prefix}候选${i}`, false)),
  ];
  const item = (itemId: string, order: number, highlights: ReturnType<typeof metric>[]) => ({
    ...initial, itemId, order, title: '校园经历', details: '',
    supplements: { text: '', links: [], images: [] }, presentationHighlights: highlights });
  // 两个条目合计 14 条互不重复的成果：8 条已选 + 6 条候选，超过上限 12
  campus.items = [item('campus-first', 0, rows('甲', 5, 2)), item('campus-second', 1, rows('乙', 3, 4))];
  const merged = mergeResumeItems(draft, 'campusExperience', 'campus-first', 'campus-second', 'combine');
  const result = merged.sections.find(section => section.kind === 'campusExperience')!.items[0].presentationHighlights!;
  expect(result).toHaveLength(MAX_HIGHLIGHTS);
  // 8 条已选全部保留并排在前面；候选按原顺序补到上限：甲条目 2 条 + 乙条目前 2 条
  expect(result.map(row => row.id)).toEqual([
    '甲-s0', '甲-s1', '甲-s2', '甲-s3', '甲-s4', '乙-s0', '乙-s1', '乙-s2', '甲-u0', '甲-u1', '乙-u0', '乙-u1',
  ]);
  expect(result.slice(0, 8).every(row => row.selected)).toBe(true);
});

it('combine-merging appends the second item\'s images after the first item\'s images', () => {
  const draft = projectDraft();
  const projects = draft.sections.find(section => section.kind === 'projects')!;
  projects.items.push({ ...projects.items[0], itemId: 'project-two', order: 1,
    supplements: { text: '', links: [], images: [{ imageId: 'img_2', caption: '' }, { imageId: 'img_3', caption: '' }] } });
  const merged = mergeResumeItems(draft, 'projects', 'project-one', 'project-two', 'combine');
  expect(merged.sections.find(section => section.kind === 'projects')!.items[0].supplements?.images.map(image => image.imageId))
    .toEqual(['img_1', 'img_2', 'img_3']);
});
