"""Only synthetic capability categories and versioned grouping constraints."""

import copy
import json
from pathlib import Path
import subprocess

import pytest

from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.transport.node_api import ResumeParseTask

ROOT=Path(__file__).resolve().parents[3]
CASES=json.loads((ROOT/'packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json').read_text())['cases']


def grouped_input(case):
    units=[dict(unitId=f'u{i}',sourceRefs=[dict(spanId=s['spanId'],start=0,end=len(s['text']))],
                **{k:s[k] for k in ('page','text','bbox','fontSize','bold')},private=False,identityKeys=[])
           for i,s in enumerate(case['layout']['spans']) if s['spanId']!='s0']
    groups=copy.deepcopy(case['expected']['skillGroups'])
    for g in groups:
        g['unitIds']=[u['unitId'] for u in units if any(r['spanId']==u['sourceRefs'][0]['spanId'] for r in g['sourceRefs']+g['contentRefs'])]
    return dict(version='resume-structure-input-v2',headings=[],fileId='synthetic',sourceRevision='b'*64,units=units,skillGroups=groups)


def oracle(case,data):
    entries=[]
    for item in case['expected']['items']:
        ids,fragments=[],[]
        for r in item['sourceRefs']:
            u=next(u for u in data['units'] if u['sourceRefs'][0]['spanId']==r['spanId'])
            if r['start']==0 and r['end']==len(u['text']):ids.append(u['unitId'])
            else:fragments.append(dict(unitId=u['unitId'],quote=u['text'][r['start']:r['end']]))
        entries.append(dict(kind=item['kind'],unitIds=ids,fragments=fragments))
    return dict(version='resume-structure-proposal-v2',entries=entries,identity=[])


def test_grouped_structure_skill_is_versioned_without_replacing_legacy_skill():
    registry = default_registry()
    old = registry.describe("resume.structure.v1")
    new = registry.describe("resume.structure.v2")
    assert old == dict(id="resume.structure.v1", version="1.0.0", capabilities=["text_model"],
                       commercialAllowed=True, timeoutSeconds=60.0)
    assert new == dict(id="resume.structure.v2", version="2.0.0", capabilities=["text_model"],
                       commercialAllowed=True, timeoutSeconds=60.0)


@pytest.mark.parametrize("version,pages", [("resume-parse-v10", []), ("resume-parse-v11", [1])])
def test_grouped_workflows_preserve_native_and_explicit_ocr_metadata(version, pages):
    data = dict(id="task", leaseToken="private-lease", workflowVersion=version, resumeId="resume", fileId="file",
                pageCount=1, uploadedAt="2026-01-01T00:00:00Z", expiresAt="2026-01-31T00:00:00Z", ocrPages=pages)
    assert ResumeParseTask.from_json(data).workflow_version == version
    broken=copy.deepcopy(data)
    broken["ocrPages"] = [] if pages else [1]
    with pytest.raises(ValueError):
        ResumeParseTask.from_json(broken)


@pytest.mark.parametrize('case',CASES,ids=lambda c:c['id'])
def test_independent_skill_oracles_pass_exact_group_constraints(case):
    from buildurprofile_agent.skills.skill_grouping import prepare_skill_groups,validate_skill_groups
    from buildurprofile_agent.skills.semantic_planner import validate_proposal
    data=grouped_input(case);before=copy.deepcopy(data)
    proposal=validate_proposal(oracle(case,data),data['units'])
    prepared=prepare_skill_groups(data)
    validate_skill_groups(proposal,prepared)
    assert data==before


@pytest.mark.parametrize('case',CASES[:3],ids=lambda c:c['id'])
def test_collapsing_all_explicit_categories_into_one_is_rejected_with_safe_reason(case):
    from buildurprofile_agent.skills.skill_grouping import prepare_skill_groups,validate_skill_groups
    from buildurprofile_agent.providers.text_model import FormattedOutputError
    data=grouped_input(case)
    answer=dict(version='resume-structure-proposal-v2',entries=[dict(kind='skills',unitIds=[u['unitId'] for u in data['units']],fragments=[])],identity=[])
    with pytest.raises(FormattedOutputError) as error:validate_skill_groups(answer,prepare_skill_groups(data))
    assert str(error.value)=='INVALID_STRUCTURE_PROPOSAL' and error.value.reason=='SKILL_GROUPING'
    assert all(u['text'] not in str(error.value) for u in data['units'])


@pytest.mark.parametrize('attack',['split-tools','omit-content','omit-label','heading-only-other'])
def test_one_required_category_cannot_be_split_or_lose_its_content_or_label(attack):
    from buildurprofile_agent.skills.skill_grouping import prepare_skill_groups,validate_skill_groups
    from buildurprofile_agent.providers.text_model import FormattedOutputError
    case=CASES[3];data=grouped_input(case);u=data['units'][0];text=u['text'];g=data['skillGroups'][0]
    start=g['contentRefs'][0]['start'];mid=start+5
    def entry(kind,quote):return dict(kind=kind,unitIds=[],fragments=[dict(unitId=u['unitId'],quote=quote)])
    if attack=='split-tools':entries=[entry('skills',text[:mid]),entry('skills',text[mid:])]
    elif attack=='omit-content':entries=[entry('skills',text[:mid])]
    elif attack=='omit-label':entries=[entry('skills',text[start:])]
    else:entries=[entry('other',g['label']),entry('skills',text[start:])]
    with pytest.raises(FormattedOutputError) as error:
        validate_skill_groups(dict(entries=entries),prepare_skill_groups(data))
    assert error.value.reason=='SKILL_GROUPING'


def test_weak_groups_do_not_create_new_rejections_and_independent_honors_may_move_out():
    from buildurprofile_agent.skills.skill_grouping import prepare_skill_groups,validate_skill_groups
    data=grouped_input(CASES[-1])
    validate_skill_groups(dict(entries=[]),prepare_skill_groups(data))
    data=grouped_input(CASES[3]);answer=oracle(CASES[3],data)
    answer['entries'][0]['kind']='awards'
    validate_skill_groups(answer,prepare_skill_groups(data))


def test_partial_honor_migration_keeps_the_category_label_with_its_skill_owner():
    from buildurprofile_agent.skills.skill_grouping import prepare_skill_groups,validate_skill_groups
    data=grouped_input(CASES[3]);u=data['units'][0];split=data['skillGroups'][0]['contentRefs'][0]['start']+5
    answer=dict(entries=[dict(kind='skills',unitIds=[],fragments=[dict(unitId=u['unitId'],quote=u['text'][:split])]),
                         dict(kind='awards',unitIds=[],fragments=[dict(unitId=u['unitId'],quote=u['text'][split:])])])
    validate_skill_groups(answer,prepare_skill_groups(data))


def test_printed_continuation_marker_cannot_escape_to_a_separate_other_record():
    from buildurprofile_agent.skills.skill_grouping import prepare_skill_groups,validate_skill_groups
    from buildurprofile_agent.skills.semantic_planner import validate_proposal
    from buildurprofile_agent.providers.text_model import FormattedOutputError
    case=next(c for c in CASES if c['id']=='wrapped-repeated-category-across-pages')
    data=grouped_input(case);answer=oracle(case,data)
    unit=next(u for u in data['units'] if u['sourceRefs'][0]['spanId']=='s3')
    raw=unit['text'];colon=raw.index('：');label_end=len(data['skillGroups'][0]['label'])
    entry=answer['entries'][0];entry['unitIds'].remove(unit['unitId'])
    entry['fragments'] += [dict(unitId=unit['unitId'],quote=raw[:label_end]),dict(unitId=unit['unitId'],quote=raw[colon+1:])]
    answer['entries'].append(dict(kind='other',unitIds=[],fragments=[dict(unitId=unit['unitId'],quote=raw[label_end:colon+1])]))
    validate_proposal(answer,data['units'])
    with pytest.raises(FormattedOutputError) as error:validate_skill_groups(answer,prepare_skill_groups(data))
    assert error.value.reason=='SKILL_GROUPING'


@pytest.mark.asyncio
async def test_new_skill_rejects_merged_candidate_then_uses_healthy_fallback_without_changing_budgets(caplog):
    from buildurprofile_agent.providers.text_model import FallbackTextModel
    case=CASES[0];data=grouped_input(case);seen=[]
    merged=dict(version='resume-structure-proposal-v2',entries=[dict(kind='skills',unitIds=[u['unitId'] for u in data['units']],fragments=[])],identity=[])
    class Candidate:
        def __init__(self,answer):self.answer=answer
        async def generate_json(self,name,schema,prompt):
            assert name=='resume_structure_v1'  # Keep the established provider profile.
            payload=json.loads(prompt.split('\n',1)[1])
            assert len(payload['skillGroups'])==6
            assert all('sourceRefs' not in str(g) and 'contentRefs' not in str(g) for g in payload['skillGroups'])
            assert 'same category' in prompt and 'different required groups' in prompt
            seen.append(self.answer)
            return self.answer
    with caplog.at_level('INFO',logger='buildurprofile_agent.providers.text_model'):
        result=await default_registry().run('resume.structure.v2',{'structureInput':data},grants={'text_model':FallbackTextModel([Candidate(merged),Candidate(oracle(case,data))])})
    assert result==dict(proposal=oracle(case,data),fallbackReason=None)
    assert len(seen)==2 and 'SKILL_GROUPING' in caplog.text
    assert case['layout']['spans'][1]['text'] not in caplog.text


@pytest.mark.asyncio
async def test_v1_keeps_legacy_semantics_and_v2_retains_source_valid_candidate_for_web_repair():
    case=CASES[1];data=grouped_input(case)
    merged=dict(version='resume-structure-proposal-v2',entries=[dict(kind='skills',unitIds=[u['unitId'] for u in data['units']],fragments=[])],identity=[])
    class Model:
        async def generate_json(self,*args):return merged
    new=await default_registry().run('resume.structure.v2',{'structureInput':data},grants={'text_model':Model()})
    assert new==dict(proposal=merged,fallbackReason='INVALID_PROPOSAL')
    from buildurprofile_agent.skills.structure_recovery import _slot
    assert _slot.get() is None
    old=copy.deepcopy(data);old['version']='resume-structure-input-v1';old.pop('skillGroups')
    assert await default_registry().run('resume.structure.v1',{'structureInput':old},grants={'text_model':Model()}) == dict(proposal=merged,fallbackReason=None)


def merged_candidate(data):
    return dict(version='resume-structure-proposal-v2',entries=[dict(kind='skills',unitIds=[u['unitId'] for u in data['units']],fragments=[])],identity=[])


@pytest.mark.asyncio
@pytest.mark.parametrize('successor',['timeout','unknown-unit','overlap','private','forged-quote','later-grouping'])
async def test_only_base_source_valid_grouping_candidate_survives_exhausted_successors(successor):
    from buildurprofile_agent.providers.text_model import FallbackTextModel,ResumeTextModelError
    data=grouped_input(CASES[1]);first=merged_candidate(data);later=copy.deepcopy(first)
    if successor=='unknown-unit':later['entries'][0]['unitIds'].append('absent')
    if successor=='overlap':later['entries'].append(copy.deepcopy(later['entries'][0]))
    if successor=='private':
        data['units'].append(dict(data['units'][0],unitId='private',private=True,identityKeys=['name'],sourceRefs=[dict(spanId='private',start=0,end=3)],text='示例人'))
        later['entries'][0]['unitIds'].append('private')
    if successor=='forged-quote':later['entries'][0]['fragments']=[dict(unitId=data['units'][0]['unitId'],quote='invented source text')]
    if successor=='later-grouping':later['entries'][0]['unitIds'].reverse()
    class Candidate:
        def __init__(self,answer):self.answer=answer
        async def generate_json(self,*args):
            if self.answer is None:raise ResumeTextModelError(reason='REQUEST_TIMEOUT',retryable=True)
            return self.answer
    result=await default_registry().run('resume.structure.v2',{'structureInput':data},grants={'text_model':FallbackTextModel([Candidate(first),Candidate(None if successor=='timeout' else later)])})
    assert result==dict(proposal=later if successor=='later-grouping' else first,fallbackReason='INVALID_PROPOSAL')


@pytest.mark.asyncio
async def test_outer_registry_timeout_preserves_only_its_own_source_valid_repair_candidate_and_isolates_concurrent_runs():
    import asyncio
    from dataclasses import replace
    from buildurprofile_agent.providers.text_model import FallbackTextModel
    registry=default_registry();skill=registry._skills['resume.structure.v2']
    registry._skills['resume.structure.v2']=replace(skill,timeout_seconds=.03)
    data=grouped_input(CASES[1]);answer=merged_candidate(data);cancelled=[]
    class Merged:
        async def generate_json(self,*args):return answer
    class Hanging:
        async def generate_json(self,*args):
            try:await asyncio.Event().wait()
            finally:cancelled.append(True)
    with_candidate,without_candidate=await asyncio.gather(
        registry.run('resume.structure.v2',{'structureInput':data},grants={'text_model':FallbackTextModel([Merged(),Hanging()])}),
        asyncio.gather(registry.run('resume.structure.v2',{'structureInput':data},grants={'text_model':Hanging()}),return_exceptions=True))
    assert with_candidate==dict(proposal=answer,fallbackReason='INVALID_PROPOSAL')
    assert isinstance(without_candidate[0],TimeoutError) and len(cancelled)==2


@pytest.mark.asyncio
async def test_registry_does_not_treat_a_skill_raised_timeout_as_its_own_deadline():
    from dataclasses import replace
    from buildurprofile_agent.skills.structure_recovery import retain_grouping_candidate,_slot
    registry=default_registry();data=grouped_input(CASES[1])
    async def intrinsic_timeout(*args):
        retain_grouping_candidate(merged_candidate(data))
        raise TimeoutError('intrinsic timeout')
    skill=registry._skills['resume.structure.v2']
    registry._skills['resume.structure.v2']=replace(skill,execute=intrinsic_timeout)
    with pytest.raises(TimeoutError,match='intrinsic timeout'):
        await registry.run('resume.structure.v2',{'structureInput':data},grants={'text_model':object()})
    assert _slot.get() is None


@pytest.mark.asyncio
@pytest.mark.parametrize('control',['cancel','lease','external-cancel'])
async def test_cached_repair_candidate_never_masks_control_flow(control):
    import asyncio
    from buildurprofile_agent.providers.text_model import FallbackTextModel
    from buildurprofile_agent.transport.node_api import CancelRequested,LeaseLost
    data=grouped_input(CASES[1]);started=asyncio.Event()
    class Merged:
        async def generate_json(self,*args):return merged_candidate(data)
    class Interrupted:
        async def generate_json(self,*args):
            if control=='cancel':raise CancelRequested()
            if control=='lease':raise LeaseLost()
            started.set();await asyncio.Event().wait()
    pending=asyncio.create_task(default_registry().run('resume.structure.v2',{'structureInput':data},grants={'text_model':FallbackTextModel([Merged(),Interrupted()])}))
    if control=='external-cancel':await started.wait();pending.cancel()
    expected={'cancel':CancelRequested,'lease':LeaseLost,'external-cancel':asyncio.CancelledError}[control]
    with pytest.raises(expected):await pending


@pytest.mark.asyncio
@pytest.mark.parametrize('attack',['unknown-unit','overlap','private','forged-quote'])
async def test_invalid_source_proposal_alone_is_never_retained_for_local_repair(attack):
    data=grouped_input(CASES[1]);answer=merged_candidate(data)
    if attack=='unknown-unit':answer['entries'][0]['unitIds'].append('absent')
    if attack=='overlap':answer['entries'].append(copy.deepcopy(answer['entries'][0]))
    if attack=='private':
        data['units'].append(dict(data['units'][0],unitId='private',private=True,identityKeys=['name'],sourceRefs=[dict(spanId='private',start=0,end=3)],text='示例人'))
        answer['entries'][0]['unitIds'].append('private')
    if attack=='forged-quote':answer['entries'][0]['fragments']=[dict(unitId=data['units'][0]['unitId'],quote='invented source text')]
    class Model:
        async def generate_json(self,*args):return answer
    assert await default_registry().run('resume.structure.v2',{'structureInput':data},grants={'text_model':Model()}) == dict(proposal=None,fallbackReason='INVALID_PROPOSAL')


def test_python_and_shared_typescript_enforce_the_same_grouping_boundaries():
    from buildurprofile_agent.skills.skill_grouping import prepare_skill_groups,validate_skill_groups
    from buildurprofile_agent.skills.semantic_planner import validate_proposal
    from buildurprofile_agent.providers.text_model import FormattedOutputError
    samples=[]
    for case in CASES:
        data=grouped_input(case);samples.append(dict(input=data,proposal=oracle(case,data)))
    data=grouped_input(CASES[0]);merged=dict(version='resume-structure-proposal-v2',entries=[dict(kind='skills',unitIds=[u['unitId'] for u in data['units']],fragments=[])],identity=[])
    samples.append(dict(input=data,proposal=merged))
    for kind in ['skills','awards']:
        data=grouped_input(CASES[3]);answer=oracle(CASES[3],data);answer['entries'][0]['kind']=kind
        samples.append(dict(input=data,proposal=answer))
    astral=copy.deepcopy(CASES[5]);position=astral['expected']['skillGroups'][0]['contentRefs'][0]['start']+1
    astral['layout']['spans'][1]['text']=astral['layout']['spans'][1]['text'][:position]+'𠮷'+astral['layout']['spans'][1]['text'][position:]
    refs=[r for g in astral['expected']['skillGroups'] for r in g['sourceRefs']+g['contentRefs']]
    refs.extend(r for item in astral['expected']['items'] for r in item['sourceRefs'])
    for ref in refs:
        if ref['start']>=position:ref['start']+=1
        if ref['end']>position:ref['end']+=1
    data=grouped_input(astral);samples.append(dict(input=data,proposal=oracle(astral,data)))
    data=grouped_input(CASES[1]);answer=oracle(CASES[1],data)
    refs=[r for u in data['units'] for r in u['sourceRefs']]
    refs.extend(r for g in data['skillGroups'] for r in g['sourceRefs']+g['contentRefs'])
    for ref in refs:ref['start']=float(ref['start']);ref['end']=float(ref['end'])
    samples.append(dict(input=data,proposal=answer))
    expected=[]
    for sample in samples:
        try:
            answer=validate_proposal(sample['proposal'],sample['input']['units'])
            validate_skill_groups(answer,prepare_skill_groups(sample['input']))
            expected.append(dict(accepted=True))
        except FormattedOutputError as error:expected.append(dict(accepted=False,reason=error.reason))
    program="""import {validateResumeStructureProposal} from './packages/contracts/src/resume-structure.ts';
import {readFileSync} from 'node:fs';
const out=JSON.parse(readFileSync(0,'utf8')).map(s=>{try{validateResumeStructureProposal(s.proposal,s.input);return {accepted:true};}catch(e){return {accepted:false,reason:e.message};}});
console.log(JSON.stringify(out));"""
    result=subprocess.run(['node','--experimental-transform-types','--input-type=module','-e',program],input=json.dumps(samples,ensure_ascii=False),text=True,capture_output=True,cwd=ROOT,check=True)
    assert json.loads(result.stdout)==expected


@pytest.mark.asyncio
@pytest.mark.parametrize('attack',['private-label','private-body','unknown-unit','overlap-groups','boolean-offset'])
async def test_invalid_category_evidence_never_reaches_a_model(attack):
    data=grouped_input(CASES[1]);group=data['skillGroups'][0]
    private=dict(data['units'][0],unitId='private',private=True,identityKeys=['name'],text='private-name-marker',sourceRefs=[dict(spanId='private',start=0,end=19)])
    data['units'].append(private)
    if attack=='private-label':group['sourceRefs']=[dict(spanId='private',start=0,end=19)]
    if attack=='private-body':group['contentRefs']=[dict(spanId='private',start=0,end=19)]
    if attack=='unknown-unit':group['unitIds']=['absent']
    if attack=='overlap-groups':data['skillGroups'][1]['contentRefs']=copy.deepcopy(group['contentRefs'])
    if attack=='boolean-offset':group['contentRefs'][0]['start']=True
    class Model:
        async def generate_json(self,*args):pytest.fail('invalid cue data was sent to a model')
    result=await default_registry().run('resume.structure.v2',{'structureInput':data},grants={'text_model':Model()})
    assert result==dict(proposal=None,fallbackReason='INVALID_PROPOSAL')
