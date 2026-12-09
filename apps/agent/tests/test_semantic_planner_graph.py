"""Versioned semantic graph acceptance, fallback, replay and source proofs."""

import asyncio
import copy
import json

import pytest
from langgraph.checkpoint.memory import MemorySaver

from buildurprofile_agent.graphs.resume_parse import build_resume_parse_graph, ResumeParseFailure
from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.skills.canonical_layout import extract_resume_layout
from buildurprofile_agent.transport.node_api import ResumeParseTask
from test_resume_parse import pdf_at


def task(version="resume-parse-v8"):
    return ResumeParseTask("semantic-task", "private-lease", version, "semantic-resume", "semantic-file", 1,
                           "2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z", [1] if version in {"resume-parse-v9","resume-parse-v11"} else [])


class Client:
    def __init__(self, *, cached=False):
        self.data = pdf_at((20, 210, "Synthetic"), (20, 170, "University"), (20, 130, "Scholarship"))
        self.stages, self.submissions = [], []
        self.structure_calls = 0
        self.cached = self.bundle(extract_resume_layout(self.data, file_id=task().file_id,
            uploaded_at=task().uploaded_at, expires_at=task().expires_at).model_dump()) if cached else None

    async def resume_source(self, _): return self.data

    async def heartbeat_resume(self, _, *, stage=None, progress=None):
        self.stages.append(stage)
        return {"ok": True}

    async def resume_structure_input(self, _, layout):
        self.structure_calls += 1
        return dict(version="resume-structure-input-v1", fileId=layout["fileId"], sourceRevision=layout["sourceRevision"], headings=[], units=[
            dict(unitId="u" + str(i), sourceRefs=[dict(spanId=s["spanId"], start=0, end=len(s["text"]))],
                 page=s["page"], text=s["text"], bbox=s["bbox"], fontSize=s["fontSize"], bold=s["bold"],
                 private=i == 0, identityKeys=["name"] if i == 0 else []) for i, s in enumerate(layout["spans"])])

    def bundle(self, layout, reason=None):
        return {"layout": layout, "plan": dict(version="resume-parse-plan-v3", fileId=layout["fileId"], sourceRevision=layout["sourceRevision"],
            planning=dict(method="rules-fallback" if reason else "model", reasonCode=reason), nonContentRefs=[],
            anchors=[dict(anchorId="a"+str(i), kind="basicInfo" if i == 0 else "other" if reason else ["basicInfo", "education", "awards"][i],
                          sourceRefs=[dict(spanId=s["spanId"], start=0, end=len(s["text"]))], needsReview=bool(reason))
                     for i, s in enumerate(layout["spans"])], identityFields=[dict(key="name", label="姓名", value=layout["spans"][0]["text"],
                        sourceRefs=[dict(spanId=layout["spans"][0]["spanId"], start=0, end=len(layout["spans"][0]["text"]))], confidence=.95)])}

    async def resume_layout_plan(self, _, layout=None, *, proposal=None, fallback_reason=None):
        if layout is None: return self.cached
        self.submissions.append(dict(proposal=copy.deepcopy(proposal), fallbackReason=fallback_reason))
        return self.bundle(layout, fallback_reason)


class Model:
    def __init__(self, *, failure=None): self.structure_calls, self.failure = 0, failure

    async def generate_json(self, name, schema, prompt):
        if name == "resume_structure_v1":
            self.structure_calls += 1
            if self.failure == "malformed": return {"private": "private-model-payload"}
            if self.failure == "hang": await asyncio.Event().wait()
            return dict(version="resume-structure-proposal-v1", entries=[dict(kind="education", unitIds=["u1"]), dict(kind="awards", unitIds=["u2"])],
                        identity=[dict(key="name", unitIds=["u0"])])
        assert name == "resume_format_v1"
        evidence = json.loads(prompt.split("\n", 1)[1])
        return {"items": [dict(anchorId=a["anchorId"], kind=a["kind"], title="合成条目", details="", confidence=.95) for a in evidence]}


async def run(client, model, saver=None, registry=None, version="resume-parse-v8"):
    t = task(version)
    workflow = build_resume_parse_graph(t, client, model, registry=registry, checkpointer=saver)
    await workflow.graph.ainvoke(dict(task_id=t.id, file_id=t.file_id, resume_id=t.resume_id, workflow_version=t.workflow_version, stage="queued"),
                                {"configurable": {"thread_id": "semantic-test-thread"}})
    return workflow


@pytest.mark.asyncio
async def test_semantic_stage_splits_school_and_independent_award_and_keeps_identity_out_of_summary():
    client, model = Client(), Model()
    result = await run(client, model)
    assert client.structure_calls == model.structure_calls == 1
    assert client.submissions[0]["fallbackReason"] is None
    assert client.stages.index("structure_items") < client.stages.index("format_items")
    sections = {s.kind: s for s in result.draft.sections}
    assert len(sections["education"].items) == len(sections["awards"].items) == 1
    assert sections["basicInfo"].items[0].facts[0].value == "Synthetic"
    assert all(not fact.included for s in result.draft.sections for item in s.items for fact in item.facts)
    covered = [bid for s in result.draft.sections for item in s.items for bid in item.sourceBlockIds]
    assert len(covered) == len(set(covered)) == len(result.source.blocks)


@pytest.mark.asyncio
async def test_cached_semantic_snapshot_is_replayed_without_replanning():
    client, model = Client(cached=True), Model()
    await run(client, model)
    assert client.structure_calls == model.structure_calls == 0
    assert client.submissions == []


@pytest.mark.asyncio
@pytest.mark.parametrize("version", ["resume-parse-v10", "resume-parse-v11"])
async def test_grouped_workflow_uses_new_skill_and_input_but_keeps_v4_formatter(version):
    class Grouped(Client):
        async def resume_structure_input(self, task, layout):
            old=await super().resume_structure_input(task,layout)
            return dict(old,version="resume-structure-input-v2",skillGroups=[])
    class TrackingRegistry:
        def __init__(self):self.inner=default_registry();self.calls=[]
        def describe(self,skill):return self.inner.describe(skill)
        async def run(self,skill,*args,**kwargs):
            self.calls.append(skill)
            return await self.inner.run(skill,*args,**kwargs)
    registry=TrackingRegistry()
    result=await run(Grouped(),Model(),registry=registry,version=version)
    assert result.draft is not None
    assert registry.calls == ["resume.structure.v2","resume.format.v4"]


@pytest.mark.asyncio
async def test_invalid_model_proposal_falls_back_without_failing_entire_resume_or_checkpointing_source():
    client, model, saver = Client(), Model(failure="malformed"), MemorySaver()
    result = await run(client, model, saver)
    assert client.submissions == [dict(proposal=None, fallbackReason="INVALID_PROPOSAL")]
    assert result.draft is not None and client.stages[-1] == "complete_draft"
    saved = repr((saver.storage, saver.writes, saver.blobs))
    assert "Synthetic" not in saved and "University" not in saved and "private-model-payload" not in saved


@pytest.mark.asyncio
async def test_structure_timeout_is_a_rules_fallback_and_does_not_cancel_formatting(monkeypatch):
    monkeypatch.setattr("buildurprofile_agent.skills.semantic_planner.PLANNING_TIMEOUT_SECONDS", .01)
    client = Client()
    result = await run(client, Model(failure="hang"))
    assert client.submissions == [dict(proposal=None, fallbackReason="MODEL_TIMEOUT")]
    assert result.draft is not None


@pytest.mark.asyncio
async def test_registry_timeout_race_still_submits_safe_fallback():
    from dataclasses import replace
    registry = default_registry()
    registry._skills["resume.structure.v1"] = replace(registry._skills["resume.structure.v1"], timeout_seconds=.01)
    client = Client()
    result = await run(client, Model(failure="hang"), registry=registry)
    assert client.submissions == [dict(proposal=None, fallbackReason="MODEL_TIMEOUT")]
    assert result.draft is not None


@pytest.mark.asyncio
async def test_structure_input_limit_falls_back_before_any_model_call():
    from buildurprofile_agent.transport.node_api import StructureInputLimit
    class Oversized(Client):
        async def resume_structure_input(self, task, layout): raise StructureInputLimit("INPUT_LIMIT")
    client, model = Oversized(), Model()
    result = await run(client, model)
    assert client.submissions == [dict(proposal=None, fallbackReason="INPUT_LIMIT")]
    assert model.structure_calls == 0 and result.draft is not None


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["structure-input", "layout-plan"])
async def test_source_capacity_failure_stops_without_retrying_rules_or_formatting(phase):
    from buildurprofile_agent.transport.node_api import SourceCapacityError
    class TooManyRanges(Client):
        async def resume_structure_input(self, task, layout):
            if phase == "structure-input": raise SourceCapacityError()
            return await super().resume_structure_input(task, layout)
        async def resume_layout_plan(self, task, layout=None, **kwargs):
            if layout is not None: raise SourceCapacityError()
            return await super().resume_layout_plan(task, layout, **kwargs)
    client,model,saver=TooManyRanges(),Model(),MemorySaver()
    with pytest.raises(ResumeParseFailure) as error:
        await run(client,model,saver)
    assert (error.value.code,error.value.reason,error.value.retryable)==("PARSE_FAILED","SOURCE_LIMIT",False)
    assert client.submissions == []
    assert model.structure_calls == (0 if phase == "structure-input" else 1)
    assert "format_items" not in client.stages
    assert "Synthetic" not in repr((saver.storage,saver.writes,saver.blobs))


def test_resume_failure_keeps_private_reason_when_checkpoint_node_wraps_it_again():
    from buildurprofile_agent.graphs.resume_parse import resume_parse_failure
    failure=ResumeParseFailure("PARSE_FAILED",reason="SOURCE_LIMIT")
    assert resume_parse_failure(failure) is failure


@pytest.mark.asyncio
async def test_semantic_planning_and_formatting_share_one_wall_clock_budget_and_keep_raw_draft(monkeypatch):
    monkeypatch.setattr("buildurprofile_agent.graphs.resume_parse.SEMANTIC_TOTAL_BUDGET_SECONDS", .06)
    class Slow(Model):
        async def generate_json(self, name, schema, prompt):
            await asyncio.sleep(.035 if name == "resume_structure_v1" else .06)
            return await super().generate_json(name, schema, prompt)
    result = await asyncio.wait_for(run(Client(), Slow()), 1)
    ordinary = [item for section in result.draft.sections if section.kind != "basicInfo" for item in section.items]
    assert ordinary and all(item.needsReview for item in ordinary)
    assert {item.sourceText for item in ordinary} == {"University", "Scholarship"}


@pytest.mark.asyncio
async def test_provider_outage_still_returns_source_complete_reviewable_semantic_draft(caplog):
    from buildurprofile_agent.providers.text_model import ResumeTextModelError
    class Offline(Model):
        async def generate_json(self, *args): raise ResumeTextModelError(reason="NETWORK_ERROR", retryable=True)
    client = Client()
    result = await run(client, Offline())
    assert client.submissions == [dict(proposal=None, fallbackReason="MODEL_UNAVAILABLE")]
    assert client.stages[-1] == "complete_draft"
    assert all(item.needsReview for s in result.draft.sections for item in s.items)
    assert {item.sourceText for s in result.draft.sections for item in s.items} == {"Synthetic", "University", "Scholarship"}
    assert all(item.details == item.sourceText for s in result.draft.sections if s.kind != "basicInfo" for item in s.items)
    assert all(item.details == "" for s in result.draft.sections if s.kind == "basicInfo" for item in s.items)
    assert "FORMAT_FALLBACK" in caplog.text and "Synthetic" not in caplog.text


@pytest.mark.asyncio
async def test_cached_semantic_ocr_plan_keeps_reviewable_source_on_format_outage():
    from buildurprofile_agent.providers.text_model import ResumeTextModelError
    class Offline(Model):
        async def generate_json(self, *args): raise ResumeTextModelError(reason="NETWORK_ERROR", retryable=True)
    result = await run(Client(cached=True), Offline(), version="resume-parse-v9")
    ordinary = [item for s in result.draft.sections if s.kind != "basicInfo" for item in s.items]
    assert ordinary and all(item.needsReview for item in ordinary)
    assert {item.sourceText for item in ordinary} == {"University", "Scholarship"}


@pytest.mark.asyncio
async def test_raw_format_fallback_preserves_long_source_without_summarizing_or_truncating():
    from buildurprofile_agent.providers.text_model import ResumeTextModelError
    client = Client(cached=True)
    original = "合成来源段落。" * 1000
    span = client.cached["layout"]["spans"][1]
    span["text"] = original
    client.cached["plan"]["anchors"][1]["sourceRefs"][0]["end"] = len(original)
    class Offline(Model):
        async def generate_json(self, *args): raise ResumeTextModelError(reason="NETWORK_ERROR", retryable=True)
    result = await run(client, Offline())
    item = next(i for s in result.draft.sections if s.kind == "education" for i in s.items)
    assert item.details == item.sourceText == original
    assert item.needsReview and item.confidence == .5


@pytest.mark.asyncio
async def test_exhausted_model_budget_keeps_raw_draft_without_another_model_call(monkeypatch):
    monkeypatch.setattr("buildurprofile_agent.graphs.resume_parse.SEMANTIC_TOTAL_BUDGET_SECONDS", 0)
    class NeverCalled(Model):
        async def generate_json(self, *args): raise AssertionError("no model request after deadline")
    client = Client()
    result = await run(client, NeverCalled())
    assert client.submissions == [dict(proposal=None, fallbackReason="MODEL_TIMEOUT")]
    assert result.draft is not None
    assert all(item.needsReview for s in result.draft.sections for item in s.items)


@pytest.mark.asyncio
async def test_ungrounded_format_output_falls_back_to_source_without_invented_numbers():
    class Invents(Model):
        async def generate_json(self, name, schema, prompt):
            result = await super().generate_json(name, schema, prompt)
            if name == "resume_format_v1": result["items"][0]["details"] = "创造 999999 项成果"
            return result
    result = await run(Client(), Invents())
    assert all("999999" not in item.details for s in result.draft.sections for item in s.items)
    assert all(item.needsReview for s in result.draft.sections if s.kind != "basicInfo" for item in s.items)


@pytest.mark.asyncio
async def test_format_source_contract_errors_are_not_swallowed_by_model_fallback():
    class BrokenSource(Model):
        async def generate_json(self, name, schema, prompt):
            if name == "resume_format_v1": raise ValueError("private-contract-error")
            return await super().generate_json(name, schema, prompt)
    with pytest.raises(ResumeParseFailure) as error: await run(Client(), BrokenSource())
    assert error.value.code == "PARSE_FAILED"


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["cancel", "lease"])
async def test_format_control_flow_is_not_converted_to_raw_fallback(failure):
    from buildurprofile_agent.transport.node_api import CancelRequested, LeaseLost
    error = CancelRequested if failure == "cancel" else LeaseLost
    class Controlled(Model):
        async def generate_json(self, name, schema, prompt):
            if name == "resume_format_v1": raise error("private-control-error")
            return await super().generate_json(name, schema, prompt)
    with pytest.raises(error): await run(Client(), Controlled())


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["cancel", "lease"])
async def test_semantic_model_control_flow_cannot_be_swallowed_into_rules_fallback(failure):
    from buildurprofile_agent.transport.node_api import CancelRequested, LeaseLost
    error = CancelRequested if failure == "cancel" else LeaseLost
    class Controlled(Model):
        async def generate_json(self, *args): raise error("private-control-payload")
    client = Client()
    with pytest.raises(error): await run(client, Controlled())
    assert client.submissions == []


@pytest.mark.asyncio
async def test_semantic_formatting_cannot_reclassify_other_after_plan_is_finalized():
    from buildurprofile_agent.layout_contracts import materialize_source, materialize_anchors
    client = Client(cached=True)
    client.cached["plan"]["anchors"][1]["kind"] = "other"
    source, anchors = materialize_source(client.cached["layout"], client.cached["plan"]), materialize_anchors(client.cached["layout"], client.cached["plan"])
    class Reclassifies(Model):
        async def generate_json(self, name, schema, prompt):
            out = await super().generate_json(name, schema, prompt)
            out["items"][0]["kind"] = "projects"
            return out
    result = await default_registry().run("resume.format.v4", {"source":source, "anchors":anchors}, grants={"text_model":Reclassifies()})
    assert result[1]["kind"] == "other" and anchors[1]["needsReview"]
