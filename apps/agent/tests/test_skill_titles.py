"""Capability titles are rebuilt from synthetic immutable source evidence."""

import copy

import pytest

from buildurprofile_agent.skills.canonical_layout import extract_resume_layout
from buildurprofile_agent.providers.text_model import ResumeTextModelError
from test_semantic_planner_graph import Client,Model,run,task
from test_resume_parse import pdf_at


LABELS=['Programming','Visual tools','Language']


class CategoryClient(Client):
    def __init__(self,*,cached=False,labelled=True):
        super().__init__()
        self.data=pdf_at(*[(20,210-i*40,f'{label}: {body}' if labelled else body)
                          for i,(label,body) in enumerate(zip(LABELS,['Python SQL','Figma Photoshop','English']))])
        self.cached=self.bundle(extract_resume_layout(self.data,file_id=task().file_id,
            uploaded_at=task().uploaded_at,expires_at=task().expires_at).model_dump()) if cached else None

    async def resume_structure_input(self,task,layout):
        self.structure_calls+=1
        return dict(version='resume-structure-input-v2',fileId=layout['fileId'],sourceRevision=layout['sourceRevision'],headings=[],skillGroups=[],units=[
            dict(unitId=f'u{i}',sourceRefs=[dict(spanId=s['spanId'],start=0,end=len(s['text']))],
                 **{k:s[k] for k in ('page','text','bbox','fontSize','bold')},private=False,identityKeys=[])
            for i,s in enumerate(layout['spans'])])

    def bundle(self,layout,reason=None):
        return dict(layout=layout,plan=dict(version='resume-parse-plan-v3',fileId=layout['fileId'],sourceRevision=layout['sourceRevision'],
            planning=dict(method='model',reasonCode=None),identityFields=[],nonContentRefs=[],anchors=[
                dict(anchorId=f'a{i}',kind='skills',sourceRefs=[dict(spanId=s['spanId'],start=0,end=len(s['text']))],needsReview=False)
                for i,s in enumerate(layout['spans'])]))


class GenericTitles(Model):
    def __init__(self,*,offline=False):super().__init__();self.offline=offline
    async def generate_json(self,name,schema,prompt):
        if name=='resume_structure_v1':
            self.structure_calls+=1
            return dict(version='resume-structure-proposal-v2',entries=[dict(kind='skills',unitIds=[f'u{i}'],fragments=[]) for i in range(3)],identity=[])
        if self.offline:raise ResumeTextModelError(reason='NETWORK_ERROR')
        result=await super().generate_json(name,schema,prompt)
        for item in result['items']:item['title']='专业技能'
        return result


@pytest.mark.asyncio
@pytest.mark.parametrize('cached',[False,True])
@pytest.mark.parametrize('offline',[False,True])
async def test_new_workflow_restores_source_category_titles_with_or_without_model_and_on_replay(cached,offline):
    client=CategoryClient(cached=cached);model=GenericTitles(offline=offline)
    result=await run(client,model,version='resume-parse-v10')
    items=next(s for s in result.draft.sections if s.kind=='skills').items
    assert [item.title for item in items]==LABELS
    assert len(items)==3
    if cached:assert model.structure_calls==client.structure_calls==0
    if offline:assert all(item.details==item.sourceText for item in items)


@pytest.mark.asyncio
async def test_unlabelled_skills_keep_successful_ai_title_but_fallback_uses_exact_short_source():
    successful=await run(CategoryClient(cached=True,labelled=False),GenericTitles(),version='resume-parse-v10')
    assert [i.title for s in successful.draft.sections if s.kind=='skills' for i in s.items]==['专业技能']*3
    failed=await run(CategoryClient(cached=True,labelled=False),GenericTitles(offline=True),version='resume-parse-v10')
    items=[i for s in failed.draft.sections if s.kind=='skills' for i in s.items]
    assert [i.title for i in items]==['Python SQL','Figma Photoshop','English']
    assert all(i.title in i.sourceText for i in items)


@pytest.mark.asyncio
async def test_old_semantic_workflow_titles_keep_the_existing_formatter_behavior():
    success=await run(CategoryClient(cached=True),GenericTitles(),version='resume-parse-v8')
    assert [i.title for s in success.draft.sections if s.kind=='skills' for i in s.items]==['专业技能']*3
    failure=await run(CategoryClient(cached=True),GenericTitles(offline=True),version='resume-parse-v8')
    assert [i.title for s in failure.draft.sections if s.kind=='skills' for i in s.items]==['待核对原文']*3


@pytest.mark.parametrize('syntax',['colon','brackets','bold-heading','larger-heading'])
@pytest.mark.parametrize('label',['𠮷色谱调度','Node.js 工程'])
def test_source_helper_recognises_owned_labels_without_a_fixed_category_dictionary(syntax,label):
    from buildurprofile_agent.skills.skill_titles import skill_source_titles
    first=dict(spanId='label',page=1,text=label,bbox=[30,20,180,35],fontSize=12,bold=syntax=='bold-heading')
    if syntax=='colon':first['text']+='：精确使用工具甲与乙'
    if syntax=='brackets':first['text']='【'+first['text']+'】精确使用工具甲与乙'
    if syntax=='larger-heading':first['fontSize']=18
    spans=[first]
    if syntax in {'bold-heading','larger-heading'}:spans.append(dict(first,spanId='body',text='精确使用工具甲与乙',fontSize=12,bold=False,bbox=[30,40,240,55]))
    anchor=dict(anchorId='a0',kind='skills',sourceRefs=[dict(spanId=s['spanId'],start=0,end=len(s['text'])) for s in spans])
    before=copy.deepcopy((spans,anchor))
    result=skill_source_titles(dict(spans=spans),dict(anchors=[anchor]))
    assert result['a0']['label']==label
    assert (spans,anchor)==before


def test_same_span_categories_use_their_own_scalar_range_and_never_borrow_an_unowned_label():
    from buildurprofile_agent.skills.skill_titles import skill_source_titles
    text='𠮷编程：Python；工具：Figma'
    split=text.index('工具')
    span=dict(spanId='s',page=1,text=text,bbox=[30,20,480,35],fontSize=12,bold=False)
    anchors=[dict(anchorId='first',kind='skills',sourceRefs=[dict(spanId='s',start=0,end=split)]),
             dict(anchorId='second',kind='skills',sourceRefs=[dict(spanId='s',start=split,end=len(text))]),
             dict(anchorId='body-only',kind='skills',sourceRefs=[dict(spanId='s',start=text.index('Python'),end=split)])]
    result=skill_source_titles(dict(spans=[span]),dict(anchors=anchors))
    assert result['first']['label']=='𠮷编程' and result['second']['label']=='工具'
    assert result['body-only']['label'] is None


@pytest.mark.parametrize('bullet',['•','●','—'])
@pytest.mark.parametrize('labelled',[False,True])
def test_decoration_only_first_run_does_not_hide_a_skill_title_or_become_its_fallback(bullet,labelled):
    from buildurprofile_agent.skills.skill_titles import skill_source_titles
    spans=[dict(spanId='bullet',page=1,text=bullet,bbox=[20,20,25,35],fontSize=12,bold=False),
           dict(spanId='body',page=1,text='编程：Python、SQL' if labelled else 'Python、SQL',bbox=[30,20,280,35],fontSize=12,bold=False)]
    anchor=dict(anchorId='a',kind='skills',sourceRefs=[dict(spanId=s['spanId'],start=0,end=len(s['text'])) for s in spans])
    result=skill_source_titles(dict(spans=spans),dict(anchors=[anchor]))['a']
    assert result['label']==('编程' if labelled else None)
    assert result['fallback']==spans[1]['text']


@pytest.mark.parametrize('split_label',[False,True])
def test_visual_row_owns_source_label_before_body_despite_font_and_bbox_y_offsets(split_label):
    from buildurprofile_agent.skills.skill_titles import skill_source_titles
    common=dict(page=1,bold=False)
    spans=[dict(common,spanId='label',text='编' if split_label else '编程：',bbox=[30,20,44 if split_label else 78,34],fontSize=14)]
    if split_label:spans.append(dict(common,spanId='rest',text='程：',bbox=[44,19.8,78,33.8],fontSize=14))
    spans.append(dict(common,spanId='body',text='Python、SQL',bbox=[80,19.2,300,31.2],fontSize=12))
    anchor=dict(anchorId='a',kind='skills',sourceRefs=[dict(spanId=s['spanId'],start=0,end=len(s['text'])) for s in spans])
    info=skill_source_titles(dict(spans=spans),dict(anchors=[anchor]))['a']
    assert info['label']=='编程'


def test_visual_row_never_uses_a_neighbouring_unowned_label():
    from buildurprofile_agent.skills.skill_titles import skill_source_titles
    spans=[dict(spanId='label',page=1,text='编程：',bbox=[30,20,78,34],fontSize=14,bold=True),
           dict(spanId='body',page=1,text='Python、SQL',bbox=[80,19.2,300,31.2],fontSize=12,bold=False)]
    anchor=dict(anchorId='a',kind='skills',sourceRefs=[dict(spanId='body',start=0,end=len(spans[1]['text']))])
    info=skill_source_titles(dict(spans=spans),dict(anchors=[anchor]))['a']
    assert info['label'] is None and info['fallback']=='Python、SQL'
