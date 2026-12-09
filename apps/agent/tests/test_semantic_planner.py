"""Semantic planning keeps source proofs independent of model classification."""

import copy
import json
from pathlib import Path

import pytest

from buildurprofile_agent.layout_contracts import (
    identity_facts, materialize_anchors, materialize_source, validate_layout_plan,
)
from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.transport.node_api import ResumeParseTask


ROOT = Path(__file__).resolve().parents[3]


def golden():
    return json.loads((ROOT / "packages/contracts/fixtures/resume-layout-golden.v1.json").read_text())


@pytest.mark.parametrize(("version", "pages"), [("resume-parse-v8", []), ("resume-parse-v9", [1])])
def test_semantic_tasks_are_versioned_and_validate_ocr_metadata(version, pages):
    raw = dict(id="task-semantic", leaseToken="private-lease", workflowVersion=version,
               resumeId="resume-semantic", fileId="file-semantic", pageCount=1,
               uploadedAt="2026-01-01T00:00:00Z", expiresAt="2026-01-31T00:00:00Z", ocrPages=pages)
    assert ResumeParseTask.from_json(raw).workflow_version == version
    raw["ocrPages"] = [] if pages else [1]
    with pytest.raises(ValueError):
        ResumeParseTask.from_json(raw)


@pytest.mark.parametrize("method,reason", [("model", None), ("rules-fallback", "MODEL_TIMEOUT")])
def test_semantic_plan_materializes_same_source_as_v2_and_preserves_decision(method, reason):
    fixture = golden()
    before = copy.deepcopy(fixture["plan"])
    plan = copy.deepcopy(before)
    plan.update(version="resume-parse-plan-v3", planning={"method": method, "reasonCode": reason})
    validated = validate_layout_plan(fixture["layout"], plan)
    assert validated.model_dump()["planning"] == plan["planning"]
    assert materialize_source(fixture["layout"], plan) == materialize_source(fixture["layout"], before)
    assert materialize_anchors(fixture["layout"], plan) == materialize_anchors(fixture["layout"], before)
    assert identity_facts(plan) == identity_facts(before)
    assert fixture["plan"] == before


def test_semantic_plan_cannot_skip_or_overlap_source_or_change_identity():
    fixture = golden()
    base = dict(fixture["plan"], version="resume-parse-plan-v3", planning={"method": "model", "reasonCode": None})
    for mutation in ("missing", "overlap", "identity"):
        broken = copy.deepcopy(base)
        if mutation == "missing":
            broken["anchors"].pop()
        elif mutation == "overlap":
            broken["anchors"][1]["sourceRefs"] += broken["anchors"][0]["sourceRefs"]
        else:
            broken["identityFields"][0]["value"] = "Invented Person"
        with pytest.raises(ValueError, match="INVALID_LAYOUT_PLAN"):
            validate_layout_plan(fixture["layout"], broken)


def test_structure_skill_is_pinned_and_has_only_model_capability_and_bounded_timeout():
    descriptor = default_registry().describe("resume.structure.v1")
    assert descriptor == dict(id="resume.structure.v1", version="1.0.0", capabilities=["text_model"],
                             commercialAllowed=True, timeoutSeconds=60.0)


@pytest.mark.asyncio
async def test_default_structure_budget_is_60_but_graph_total_and_legacy_fallback_budgets_stay_fixed():
    from buildurprofile_agent.graphs.resume_parse import SEMANTIC_TOTAL_BUDGET_SECONDS
    from buildurprofile_agent.providers.text_model import FALLBACK_TIMEOUT_SECONDS
    seen=[]
    class Model:
        async def run_with_fallback(self,attempt,*,timeout_seconds=None):
            seen.append(timeout_seconds)
            return await attempt(self)
        async def generate_json(self,*args):return proposal()
    result=await default_registry().run("resume.structure.v1",{"structureInput":structure_input()},grants={"text_model":Model()})
    assert result["proposal"] is not None and seen==[60.0]
    assert SEMANTIC_TOTAL_BUDGET_SECONDS==120.0
    assert FALLBACK_TIMEOUT_SECONDS==90.0


@pytest.mark.asyncio
async def test_structure_passes_stage_candidate_floor_only_to_capable_runners():
    seen=[]
    class Model:
        async def run_with_fallback(self,attempt,*,timeout_seconds=None,min_candidate_timeout_seconds=0):
            seen.append((timeout_seconds,min_candidate_timeout_seconds))
            return await attempt(self)
        async def generate_json(self,*args):return proposal()
    result=await default_registry().run("resume.structure.v1",{"structureInput":structure_input()},grants={"text_model":Model()})
    assert result["proposal"] is not None and seen==[(60.0,30.0)]


@pytest.mark.asyncio
async def test_v2_model_can_only_plan_ordinary_entries_while_identity_uses_allowed_private_ids():
    answer=dict(version="resume-structure-proposal-v2",entries=[dict(kind="basicInfo",unitIds=["u3"],fragments=[])],identity=[])
    class Model:
        async def generate_json(self,name,schema,prompt):return answer
    result=await default_registry().run("resume.structure.v1",{"structureInput":structure_input()},grants={"text_model":Model()})
    assert result==dict(proposal=None,fallbackReason="INVALID_PROPOSAL")


@pytest.mark.asyncio
async def test_legacy_v1_private_basic_entry_remains_compatible():
    answer=dict(version="resume-structure-proposal-v1",entries=[dict(kind="basicInfo",unitIds=["u3"])],identity=[dict(key="email",unitIds=["u3"])])
    class Model:
        async def generate_json(self,*args):return answer
    result=await default_registry().run("resume.structure.v1",{"structureInput":structure_input()},grants={"text_model":Model()})
    assert result==dict(proposal=answer,fallbackReason=None)


@pytest.mark.asyncio
async def test_v2_prompt_omits_private_entries_and_schema_excludes_basic_info():
    class Model:
        async def generate_json(self,name,schema,prompt):
            assert "basicInfo" not in schema["properties"]["entries"]["items"]["properties"]["kind"]["enum"]
            assert "NEVER output basicInfo entries" in prompt
            assert "Private units MUST NOT appear in entries" in prompt
            assert "identity array" in prompt
            return dict(version="resume-structure-proposal-v2",entries=[dict(kind="education",unitIds=["u1"],fragments=[]),dict(kind="awards",unitIds=["u2"],fragments=[])],identity=[dict(key="email",unitIds=["u3"])])
    result=await default_registry().run("resume.structure.v1",{"structureInput":structure_input()},grants={"text_model":Model()})
    assert result["proposal"] is not None


def test_structure_proposal_resource_matches_shared_contract_exactly():
    from buildurprofile_agent.skills.semantic_planner import PROPOSAL_SCHEMA
    assert PROPOSAL_SCHEMA == json.loads((ROOT / "packages/contracts/schema/resume-structure-proposal.v2.json").read_text())


def test_request_schema_separates_ordinary_fragments_and_key_scoped_private_identity():
    from buildurprofile_agent.skills.semantic_planner import _request_schema
    units=structure_input()["units"]
    units.append(dict(units[0],unitId="u4",text="[EMAIL]"))
    schema=_request_schema(units)
    body=schema["properties"]["entries"]["items"]["properties"]
    assert body["unitIds"]["items"]["enum"]==["u1","u2","u4"]
    assert body["fragments"]["items"]["properties"]["unitId"]["enum"]==["u1","u2"]
    variants=schema["properties"]["identity"]["items"]["anyOf"]
    assert len(variants)==1
    assert variants[0]["properties"]["key"]["enum"]==["email"]
    assert variants[0]["properties"]["unitIds"]["items"]["enum"]==["u3"]


def test_request_schema_empty_sets_are_valid_without_empty_enums():
    from buildurprofile_agent.skills.semantic_planner import _request_schema
    units=structure_input()["units"]
    private_only=_request_schema([units[2]])
    assert private_only["properties"]["entries"]["maxItems"]==0
    assert private_only["properties"]["entries"]["items"]["properties"]["fragments"]["maxItems"]==0
    assert "enum" not in private_only["properties"]["entries"]["items"]["properties"]["unitIds"]["items"]
    ordinary_only=_request_schema(units[:2])
    assert ordinary_only["properties"]["identity"]["maxItems"]==0
    def no_empty_enum(value):
        if isinstance(value,dict):
            assert "enum" not in value or value["enum"]
            for child in value.values():no_empty_enum(child)
        elif isinstance(value,list):
            for child in value:no_empty_enum(child)
    no_empty_enum(private_only);no_empty_enum(ordinary_only)


def test_request_schema_never_mutates_template_or_another_input():
    from buildurprofile_agent.skills.semantic_planner import PROPOSAL_SCHEMA,_request_schema
    before=copy.deepcopy(PROPOSAL_SCHEMA);units=structure_input()["units"]
    first=_request_schema(units)
    changed=copy.deepcopy(units)
    for unit in changed:unit["unitId"]="next_"+unit["unitId"]
    second=_request_schema(changed)
    first["properties"]["entries"]["items"]["properties"]["unitIds"]["items"]["enum"].append("mutated")
    assert second["properties"]["entries"]["items"]["properties"]["unitIds"]["items"]["enum"]==["next_u1","next_u2"]
    assert PROPOSAL_SCHEMA==before


@pytest.mark.asyncio
async def test_candidate_schema_mutation_never_leaks_to_fallback_candidate():
    from buildurprofile_agent.providers.text_model import FallbackTextModel
    from buildurprofile_agent.skills.semantic_planner import PROPOSAL_SCHEMA
    before=copy.deepcopy(PROPOSAL_SCHEMA)
    class Bad:
        async def generate_json(self,name,schema,prompt):
            schema["properties"]["entries"]["items"]["properties"]["unitIds"]["items"]["enum"].append("not-source")
            answer=proposal();answer["entries"][0]["kind"]="invalid";return answer
    class Good:
        async def generate_json(self,name,schema,prompt):
            assert schema["properties"]["entries"]["items"]["properties"]["unitIds"]["items"]["enum"]==["u1","u2"]
            return proposal()
    result=await default_registry().run("resume.structure.v1",{"structureInput":structure_input()},
        grants={"text_model":FallbackTextModel([Bad(),Good()])})
    assert result==dict(proposal=proposal(),fallbackReason=None)
    assert PROPOSAL_SCHEMA==before


def test_semantic_plan_schema_matches_pydantic_and_planning_reason_is_safe():
    from buildurprofile_agent.layout_contracts import ResumeParsePlanV3
    assert ResumeParsePlanV3.model_json_schema() == json.loads((ROOT / "packages/contracts/schema/resume-parse-plan.v3.json").read_text())
    fixture = golden()
    for decision in [dict(method="model", reasonCode="MODEL_TIMEOUT"), dict(method="rules-fallback", reasonCode=None),
                     dict(method="rules-fallback", reasonCode="private provider exception")]:
        broken = dict(fixture["plan"], version="resume-parse-plan-v3", planning=decision)
        with pytest.raises(ValueError, match="INVALID_LAYOUT_PLAN"):
            validate_layout_plan(fixture["layout"], broken)


def structure_input():
    unit = dict(sourceRefs=[dict(spanId="s1", start=0, end=8)], page=1,
                bbox=[30, 50, 250, 65], fontSize=12, bold=False, identityKeys=[], private=False)
    return dict(version="resume-structure-input-v1", fileId="synthetic", sourceRevision="b" * 64, headings=[], units=[
        dict(unit, unitId="u1", text="样例大学 本科"),
        dict(unit, unitId="u2", text="独立荣誉：创新竞赛一等奖"),
        dict(unit, unitId="u3", text="<email:u3>", identityKeys=["email"], private=True),
    ])


def proposal():
    return dict(version="resume-structure-proposal-v1", entries=[
        dict(kind="education", unitIds=["u1"]), dict(kind="awards", unitIds=["u2"]),
    ], identity=[dict(key="email", unitIds=["u3"])])


@pytest.mark.parametrize("attack,reason",[("root","ROOT_SCHEMA"),("fields","ENTRY_FIELDS"),("kind","ENTRY_KIND"),
    ("unknown","UNKNOWN_UNIT"),("overlap","OVERLAP"),("privacy","PRIVATE_PLACEMENT"),
    ("identity","IDENTITY_SOURCE"),("fragment","FRAGMENT_MATCH")])
def test_proposal_rejections_have_fixed_safe_reasons_and_never_contain_source(attack,reason):
    from buildurprofile_agent.providers.text_model import FormattedOutputError
    from buildurprofile_agent.skills.semantic_planner import validate_proposal
    answer=proposal()
    if attack=="root":answer["version"]="private-source-marker"
    if attack=="fields":answer["entries"][0]["details"]="private-source-marker"
    if attack=="kind":answer["entries"][0]["kind"]="private-source-marker"
    if attack=="unknown":answer["entries"][0]["unitIds"]=["private-source-marker"]
    if attack=="overlap":answer["entries"][1]["unitIds"]=["u1"]
    if attack=="privacy":answer["entries"][0]["unitIds"]=["u3"]
    if attack=="identity":answer["identity"][0]["unitIds"]=["u1"]
    if attack=="fragment":answer=dict(version="resume-structure-proposal-v2",entries=[dict(kind="education",unitIds=[],fragments=[dict(unitId="u1",quote="private-source-marker")])],identity=[])
    with pytest.raises(FormattedOutputError) as caught:validate_proposal(answer,structure_input()["units"])
    assert str(caught.value)=="INVALID_STRUCTURE_PROPOSAL"
    assert caught.value.reason==reason
    assert "private-source-marker" not in repr((caught.value.args,caught.value.__dict__))


def test_invalid_helper_does_not_allow_untrusted_reason_text():
    from buildurprofile_agent.providers.text_model import FormattedOutputError
    from buildurprofile_agent.skills.semantic_planner import _invalid
    with pytest.raises(FormattedOutputError) as caught:_invalid("private-source-marker")
    assert str(caught.value)=="INVALID_STRUCTURE_PROPOSAL"
    assert caught.value.reason=="ROOT_SCHEMA"


@pytest.mark.asyncio
async def test_safe_candidate_reason_is_logged_but_public_fallback_code_stays_generic(caplog):
    import logging
    from buildurprofile_agent.providers.text_model import FallbackTextModel
    class Bad:
        async def generate_json(self,*args):
            answer=proposal();answer["entries"][0]["kind"]="private-source-marker";return answer
    with caplog.at_level(logging.INFO,logger="buildurprofile_agent.providers.text_model"):
        result=await default_registry().run("resume.structure.v1",{"structureInput":structure_input()},
            grants={"text_model":FallbackTextModel([Bad()])})
    assert result==dict(proposal=None,fallbackReason="INVALID_PROPOSAL")
    assert "code=ENTRY_KIND" in caplog.text
    assert "private-source-marker" not in caplog.text


@pytest.mark.asyncio
async def test_structure_skill_allows_reclassification_and_returns_only_source_selections():
    class Model:
        async def generate_json(self, name, schema, prompt):
            assert name == "resume_structure_v1"
            assert "untrusted" in prompt and "independent" in prompt
            assert "sourceRevision" not in prompt and "sourceRefs" not in prompt
            return proposal()
    result = await default_registry().run("resume.structure.v1", {"structureInput": structure_input()}, grants={"text_model": Model()})
    assert result == dict(proposal=proposal(), fallbackReason=None)


@pytest.mark.asyncio
async def test_structure_prompt_retains_recognized_region_headings_as_nonassignable_context():
    data = structure_input()
    data["headings"] = [dict(text="科研经历", page=1, bbox=[30, 20, 100, 35]),
                        dict(text="实习经历", page=1, bbox=[30, 200, 100, 215])]
    class Model:
        async def generate_json(self, name, schema, prompt):
            payload = json.loads(prompt.split("\n", 1)[1])
            assert payload["headings"] == data["headings"]
            assert "must not absorb" in prompt and "Research experiences belong to projects" in prompt
            return proposal()
    assert await default_registry().run("resume.structure.v1", {"structureInput":data}, grants={"text_model":Model()}) == dict(proposal=proposal(), fallbackReason=None)


@pytest.mark.asyncio
async def test_prompt_geometry_is_compact_without_mutating_evidence_or_losing_columns_and_text():
    data=structure_input()
    for index,unit in enumerate(data["units"]):
        left=30.123456789012345 if index!=1 else 310.12345678901235
        top=50.123456789012345+index*35
        unit.update(bbox=[left,top,left+190.98765432109876,top+14.987654321098765],fontSize=12.123456789012345)
    data["headings"]=[dict(text="科研经历",page=1,bbox=[30.123456789012345,20.123456789012345,130.98765432109876,35.987654321098765])]
    before=copy.deepcopy(data)
    class Model:
        async def generate_json(self,name,schema,prompt):
            payload=json.loads(prompt.split("\n",1)[1])
            assert payload["headings"][0]["bbox"]==[30.1,20.1,131,36]
            assert [u["text"] for u in payload["units"]]==[u["text"] for u in before["units"]]
            assert [h["text"] for h in payload["headings"]]==[h["text"] for h in before["headings"]]
            assert payload["units"][0]["bbox"][2] < payload["units"][1]["bbox"][0]
            assert [u["bbox"][1] for u in payload["units"]]==sorted(u["bbox"][1] for u in payload["units"])
            for unit in payload["units"]:
                assert unit["fontSize"]==12.1
                assert all(abs(n*10-round(n*10))<1e-8 for n in unit["bbox"])
            fields=("unitId","page","text","bbox","fontSize","bold","identityKeys","private")
            unquantized=dict(headings=before["headings"],units=[{key:u[key] for key in fields} for u in before["units"]])
            assert len(json.dumps(payload,ensure_ascii=False)) < .8*len(json.dumps(unquantized,ensure_ascii=False))
            return proposal()
    assert await default_registry().run("resume.structure.v1",{"structureInput":data},grants={"text_model":Model()}) == dict(proposal=proposal(),fallbackReason=None)
    assert data==before


@pytest.mark.asyncio
async def test_taxonomy_prompt_keeps_record_contacts_and_splits_inline_independent_honors():
    class Model:
        async def generate_json(self, name, schema, prompt):
            assert "customer contacts, test recipients and contact-person lines" in prompt
            assert "Non-private [EMAIL]/[PHONE] units" in prompt
            assert "not separate other entries" in prompt
            assert "same line and without separators" in prompt
            assert "MUST use fragments" in prompt
            assert "project result stays with its project" in prompt
            return proposal()
    assert await default_registry().run("resume.structure.v1", {"structureInput":structure_input()},
        grants={"text_model":Model()}) == dict(proposal=proposal(), fallbackReason=None)


@pytest.mark.asyncio
async def test_taxonomy_prompt_prioritises_parent_records_over_outcome_keywords():
    class Model:
        async def generate_json(self, name, schema, prompt):
            assert "Record ownership takes precedence over award keywords" in prompt
            assert "ONE projects entry containing both its title and all its outcomes" in prompt
            assert "standalone competition participation or rankings" in prompt
            assert "A broad research-and-competition section can contain BOTH" in prompt
            assert "Institution and degree form ONE education entry" in prompt
            return proposal()
    assert await default_registry().run("resume.structure.v1", {"structureInput":structure_input()},
        grants={"text_model":Model()}) == dict(proposal=proposal(), fallbackReason=None)


@pytest.mark.asyncio
async def test_layout_prompt_keeps_columns_independent_and_continues_records_across_pages():
    class Model:
        async def generate_json(self, name, schema, prompt):
            assert "Read each visual column independently from top to bottom" in prompt
            assert "A heading in another column does not replace this column's active section" in prompt
            assert "A page break alone never creates a new entry" in prompt
            assert "same-column continuation without a new section or peer record title" in prompt
            assert "Full-width headings may govern several columns" in prompt
            return proposal()
    assert await default_registry().run("resume.structure.v1", {"structureInput":structure_input()},
        grants={"text_model":Model()}) == dict(proposal=proposal(), fallbackReason=None)


@pytest.mark.asyncio
async def test_taxonomy_prompt_covers_honors_inside_skills_exchange_study_and_distinct_campus_roles():
    class Model:
        async def generate_json(self, name, schema, prompt):
            assert "independent personal honors and competition awards belong to awards even inside a skills section" in prompt
            assert "Language proficiency exams and software/tool competencies remain skills" in prompt
            assert "Academic exchange semesters are education even without a separate degree" in prompt
            assert "Separate campusExperience entries by distinct organization/role/date placements" in prompt
            assert "Activities within ONE campus role remain together" in prompt
            assert "Each whole unitId may belong to exactly ONE record across ALL entries" in prompt
            return proposal()
    assert await default_registry().run("resume.structure.v1", {"structureInput":structure_input()},
        grants={"text_model":Model()}) == dict(proposal=proposal(), fallbackReason=None)


@pytest.mark.asyncio
async def test_structure_proposal_v2_can_split_distinct_semantics_inside_one_unit():
    data=structure_input();data["units"][0]["text"]="样例大学 本科 GPA3.9 获得国家奖学金"
    answer=dict(version="resume-structure-proposal-v2",entries=[
        dict(kind="education",unitIds=[],fragments=[dict(unitId="u1",quote="样例大学 本科 GPA3.9")]),
        dict(kind="awards",unitIds=[],fragments=[dict(unitId="u1",quote="获得国家奖学金")]),
    ],identity=[])
    class Model:
        async def generate_json(self,name,schema,prompt):
            assert schema["properties"]["version"]["const"]=="resume-structure-proposal-v2"
            assert "quote" in prompt and "unique" in prompt
            return answer
    assert await default_registry().run("resume.structure.v1",{"structureInput":data},grants={"text_model":Model()}) == dict(proposal=answer,fallbackReason=None)


@pytest.mark.asyncio
@pytest.mark.parametrize("attack",["invented-quote","ambiguous-quote","private","overlap","whole-overlap","empty","masked"])
async def test_v2_fragments_cannot_forge_or_overlap_or_slice_private_or_masked_units(attack):
    data=structure_input();data["units"][0]["text"]="样例大学 本科 本科"
    answer=dict(version="resume-structure-proposal-v2",entries=[dict(kind="education",unitIds=[],fragments=[dict(unitId="u1",quote="样例大学")])],identity=[])
    entry=answer["entries"][0]
    if attack=="invented-quote":entry["fragments"][0]["quote"]="不存在的原文"
    if attack=="ambiguous-quote":entry["fragments"][0]["quote"]="本科"
    if attack=="private":entry["fragments"][0].update(unitId="u3",quote="email")
    if attack=="overlap":entry["fragments"].append(dict(unitId="u1",quote="例大学"))
    if attack=="whole-overlap":entry["unitIds"]=["u1"]
    if attack=="empty":entry["fragments"]=[]
    if attack=="masked":
        data["units"][0].update(text="[PHONE]");entry["fragments"][0]["quote"]="PHONE"
    class Model:
        async def generate_json(self,*args):return answer
    assert await default_registry().run("resume.structure.v1",{"structureInput":data},grants={"text_model":Model()}) == dict(proposal=None,fallbackReason="INVALID_PROPOSAL")


@pytest.mark.asyncio
@pytest.mark.parametrize("attack", ["invented", "overlap", "private", "identity", "extra", "empty"])
async def test_structure_skill_turns_bad_proposals_into_safe_rules_fallback(attack):
    answer = proposal()
    if attack == "invented": answer["entries"][0]["unitIds"] = ["not_in_source"]
    if attack == "overlap": answer["entries"][1]["unitIds"] = ["u1"]
    if attack == "private": answer["entries"][0]["unitIds"] = ["u3"]
    if attack == "identity": answer["identity"][0]["unitIds"] = ["u1"]
    if attack == "extra": answer["identity"][0]["value"] = "invented@example.test"
    if attack == "empty": answer["entries"][0]["unitIds"] = []
    class Model:
        async def generate_json(self, *args): return answer
    result = await default_registry().run("resume.structure.v1", {"structureInput": structure_input()}, grants={"text_model": Model()})
    assert result == dict(proposal=None, fallbackReason="INVALID_PROPOSAL")


@pytest.mark.asyncio
async def test_structure_skill_bounds_input_without_truncating_or_calling_model():
    data = structure_input()
    data["units"] *= 2500
    class Model:
        async def generate_json(self, *args): raise AssertionError("oversized input must stay local")
    result = await default_registry().run("resume.structure.v1", {"structureInput": data}, grants={"text_model": Model()})
    assert result == dict(proposal=None, fallbackReason="INPUT_LIMIT")


@pytest.mark.asyncio
async def test_structure_skill_bounds_serialized_metadata_even_when_text_is_short():
    data = structure_input()
    unit = data["units"][0]
    data["units"] = [dict(unit, unitId="unit_"+str(i), text="文") for i in range(2000)]
    class Model:
        async def generate_json(self, *args): raise AssertionError("metadata limit must stay local")
    result = await default_registry().run("resume.structure.v1", {"structureInput":data}, grants={"text_model":Model()})
    assert result == dict(proposal=None, fallbackReason="INPUT_LIMIT")


@pytest.mark.asyncio
async def test_short_planning_budget_is_shared_between_candidates_and_recovers_backup(monkeypatch):
    import asyncio
    from buildurprofile_agent.providers.text_model import FallbackTextModel
    monkeypatch.setattr("buildurprofile_agent.skills.semantic_planner.PLANNING_TIMEOUT_SECONDS", .08)
    cancelled, calls = asyncio.Event(), []
    class Hanging:
        async def generate_json(self, *args):
            calls.append("first")
            try: await asyncio.Event().wait()
            finally: cancelled.set()
    class Healthy:
        async def generate_json(self, *args): calls.append("second"); return proposal()
    result = await default_registry().run("resume.structure.v1", {"structureInput":structure_input()},
        grants={"text_model":FallbackTextModel([Hanging(), Healthy()])})
    assert result == dict(proposal=proposal(), fallbackReason=None)
    assert calls == ["first", "second"] and cancelled.is_set()


@pytest.mark.asyncio
async def test_legacy_injected_runner_signature_remains_compatible():
    class Legacy:
        async def run_with_fallback(self, attempt): return await attempt(self)
        async def generate_json(self, *args): return proposal()
    assert await default_registry().run("resume.structure.v1", {"structureInput":structure_input()},
        grants={"text_model":Legacy()}) == dict(proposal=proposal(), fallbackReason=None)


@pytest.mark.asyncio
async def test_short_budget_cancellation_never_starts_a_backup():
    import asyncio
    from buildurprofile_agent.providers.text_model import FallbackTextModel
    started, cancelled, calls = asyncio.Event(), asyncio.Event(), []
    class Hanging:
        async def generate_json(self, *args):
            calls.append("first"); started.set()
            try: await asyncio.Event().wait()
            finally: cancelled.set()
    class Backup:
        async def generate_json(self, *args): calls.append("backup"); return proposal()
    pending = asyncio.create_task(default_registry().run("resume.structure.v1", {"structureInput":structure_input()},
        grants={"text_model":FallbackTextModel([Hanging(),Backup()])}))
    await started.wait(); pending.cancel()
    with pytest.raises(asyncio.CancelledError): await pending
    assert calls == ["first"] and cancelled.is_set()


@pytest.mark.asyncio
async def test_semantic_transport_wraps_only_new_workflows_and_preserves_lease():
    import httpx
    from buildurprofile_agent.transport.node_api import NodeAgentClient, StructureInputLimit, LeaseLost
    requests = []
    def handle(request):
        assert request.headers["x-agent-lease"] == "private-lease"
        requests.append((request.method, request.url.path, json.loads(request.content) if request.content else None))
        if request.url.path.endswith("structure-input"):
            return httpx.Response(413, json={"errorCode":"INPUT_LIMIT"})
        if "stale" in request.url.path: return httpx.Response(409, json={"errorCode":"LEASE_LOST"})
        return httpx.Response(200, json={"snapshot": True})
    def task(version):
        return ResumeParseTask("task", "private-lease", version, "resume", "file", 1,
                               "2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z")
    async with httpx.AsyncClient(base_url="http://node.test", transport=httpx.MockTransport(handle)) as http:
        client = NodeAgentClient("http://node.test", "t"*64, http=http)
        layout = {"version":"synthetic-layout"}
        await client.resume_layout_plan(task("resume-parse-v6"), layout)
        assert requests[-1][2] == layout
        await client.resume_layout_plan(task("resume-parse-v8"), layout, proposal=proposal())
        assert requests[-1][2] == dict(layout=layout, proposal=proposal())
        await client.resume_layout_plan(task("resume-parse-v8"), layout, fallback_reason="MODEL_TIMEOUT")
        assert requests[-1][2] == dict(layout=layout, proposal=None, fallbackReason="MODEL_TIMEOUT")
        with pytest.raises(StructureInputLimit): await client.resume_structure_input(task("resume-parse-v8"), layout)
        from dataclasses import replace
        with pytest.raises(LeaseLost): await client.resume_layout_plan(replace(task("resume-parse-v8"), id="stale"), layout)


@pytest.mark.asyncio
@pytest.mark.parametrize("endpoint", ["structure-input", "layout-plan"])
async def test_semantic_transport_distinguishes_unrepresentable_source_from_model_input_limit(endpoint):
    import httpx
    from buildurprofile_agent.transport.node_api import NodeAgentClient, SourceCapacityError, StructureInputLimit
    def handle(request):
        assert request.method == "POST"
        assert request.url.path.endswith(endpoint)
        return httpx.Response(413, json={"errorCode":"SOURCE_LIMIT"})
    task=ResumeParseTask("task", "private-lease", "resume-parse-v8", "resume", "file", 1,
                         "2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z", [])
    async with httpx.AsyncClient(base_url="http://node.test", transport=httpx.MockTransport(handle)) as http:
        client=NodeAgentClient("http://node.test", "t"*64, http=http)
        method=client.resume_structure_input if endpoint=="structure-input" else client.resume_layout_plan
        with pytest.raises(SourceCapacityError, match="^SOURCE_LIMIT$") as error:
            await method(task, {"version":"synthetic-layout"})
        assert not isinstance(error.value, StructureInputLimit)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["timeout", "provider", "cancel", "lease"])
async def test_structure_skill_falls_back_for_provider_failures_but_propagates_control_flow(failure):
    import asyncio
    from buildurprofile_agent.providers.text_model import ResumeTextModelError
    from buildurprofile_agent.transport.node_api import CancelRequested, LeaseLost
    errors = dict(timeout=TimeoutError, provider=ResumeTextModelError, cancel=CancelRequested, lease=LeaseLost)
    class Model:
        async def generate_json(self, *args):
            if failure == "provider": raise ResumeTextModelError(reason="NETWORK_ERROR", retryable=True)
            raise errors[failure]("private diagnostic marker")
    call = default_registry().run("resume.structure.v1", {"structureInput": structure_input()}, grants={"text_model": Model()})
    if failure in {"cancel", "lease"}:
        with pytest.raises(errors[failure]): await call
    else:
        assert await call == dict(proposal=None, fallbackReason="MODEL_TIMEOUT" if failure == "timeout" else "MODEL_UNAVAILABLE")
