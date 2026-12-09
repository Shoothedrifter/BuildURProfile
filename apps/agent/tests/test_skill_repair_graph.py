"""Synthetic Python graph to real Web compiler repair, without API calls or DB."""

import copy
from hashlib import sha256
import json
from pathlib import Path
import subprocess

import pytest

from buildurprofile_agent.layout_contracts import ResumeLayoutV1
from buildurprofile_agent.providers.text_model import FallbackTextModel,ResumeTextModelError
from test_semantic_planner_graph import run

ROOT=Path(__file__).resolve().parents[3]


def web(operation,layout,proposal=None):
    program="""import {prepareResumeSkillStructure,compileResumeSkillStructure} from './apps/web/src/lib/resumeStructure.ts';
import {readFileSync} from 'node:fs';const v=JSON.parse(readFileSync(0,'utf8'));
console.log(JSON.stringify(v.operation==='input'?prepareResumeSkillStructure(v.layout):compileResumeSkillStructure(v.layout,v.proposal,{fallbackReason:'INVALID_PROPOSAL'})));"""
    result=subprocess.run(['node','--experimental-transform-types','--input-type=module','-e',program],cwd=ROOT,
        input=json.dumps(dict(operation=operation,layout=layout,proposal=proposal),ensure_ascii=False),text=True,capture_output=True,check=True)
    return json.loads(result.stdout)


@pytest.mark.asyncio
async def test_graph_preserves_non_skill_model_decision_when_web_locally_repairs_grouping(monkeypatch):
    cases=json.loads((ROOT/'packages/contracts/fixtures/resume-skill-grouping-acceptance.v1.json').read_text())['cases']
    layout=copy.deepcopy(next(c['layout'] for c in cases if c['id']=='explicit-three-categories'))
    pdf=b'%PDF-synthetic-repair-graph'
    layout.update(fileId='semantic-file',documentHash=sha256(pdf).hexdigest())
    prototype=layout['spans'][-1]
    layout['spans'] += [dict(prototype,spanId='other-heading',text='其他内容',bbox=[30,230,550,244]),
                        dict(prototype,spanId='volunteer',text='志愿服务 | 组织社区阅读活动。',bbox=[30,270,550,284])]
    monkeypatch.setattr('buildurprofile_agent.graphs.resume_parse.extract_resume_layout',lambda *a,**k:ResumeLayoutV1.model_validate(layout))
    class Client:
        def __init__(self):self.inputs=None;self.proposals=[]
        async def resume_source(self,_):return pdf
        async def heartbeat_resume(self,*args,**kwargs):return {'ok':True}
        async def resume_structure_input(self,task,source):
            self.inputs=web('input',source);return self.inputs
        async def resume_layout_plan(self,task,source=None,*,proposal=None,fallback_reason=None):
            if source is None:return None
            self.proposals.append(proposal)
            return dict(layout=source,plan=web('plan',source,proposal))
    client=Client()
    class First:
        async def generate_json(self,name,schema,prompt):
            if name=='resume_structure_v1':
                ids=lambda spanIds:[u['unitId'] for u in client.inputs['units'] if any(r['spanId'] in spanIds for r in u['sourceRefs'])]
                return dict(version='resume-structure-proposal-v2',entries=[dict(kind='skills',unitIds=ids({'s1','s2','s3'}),fragments=[]),
                    dict(kind='campusExperience',unitIds=ids({'volunteer'}),fragments=[])],identity=[])
            payload=json.loads(prompt.split('\n',1)[1])
            return dict(items=[dict(anchorId=a['anchorId'],kind=a['kind'],title='合成条目',details='',confidence=.95) for a in payload])
    class Unavailable:
        async def generate_json(self,*args):raise ResumeTextModelError(reason='NETWORK_ERROR')
    result=await run(client,FallbackTextModel([First(),Unavailable()]),version='resume-parse-v10')
    assert client.proposals and client.proposals[0] is not None
    sections={s.kind:s for s in result.draft.sections}
    assert len(sections['skills'].items)==3
    assert len(sections['campusExperience'].items)==1
    assert '志愿服务' in sections['campusExperience'].items[0].sourceText
    assert all(item.needsReview for item in sections['skills'].items)
    assert not any(a['kind']=='campusExperience' for a in web('plan',layout,None)['anchors'])
