import json
import logging

import httpx
import pytest

from buildurprofile_agent.contracts import RESUME_MODULE_MAPPING
from buildurprofile_agent.logging_config import AgentFormatter
from buildurprofile_agent.resume_dual.errors import ResumeParseFailure
from buildurprofile_agent.resume_dual.provider import ModelFailure
from buildurprofile_agent.resume_joint import provider
from buildurprofile_agent.resume_joint.output import merge_batches, validate_result
from buildurprofile_agent.resume_joint.provider import JointResumeModel
from buildurprofile_agent.resume_joint.workflow import build_joint_resume_graph
from buildurprofile_agent.transport.node_api import RESUME_PARSE_WORKFLOW, ResumeParseTask
from test_resume_dual import Client, entry, make_pdf


def response_for(batch):
    payload = json.loads(batch.body)
    assert payload["enable_thinking"] is True
    assert payload["response_format"] == {"type": "json_object"}
    assert "JSON Schema:" in payload["messages"][0]["content"]
    parts = payload["messages"][1]["content"]
    sections = {kind: [] for kind in RESUME_MODULE_MAPPING}
    for text, image in zip(parts[::2], parts[1::2], strict=True):
        assert image["image_url"]["url"].startswith("data:image/jpeg;base64,")
        data = json.loads(text["text"])
        page = data["page"]
        ids = [block["blockId"] for block in data["blocks"]]
        if page == 1:
            identity = entry("Ada Example", "Ada Example\nada@example.test", ids[:2], [
                {"key": "name", "value": "Ada Example"}, {"key": "email", "value": "ada@example.test"},
            ])
            if ids:
                identity["evidence"][0]["quote"] = ""
            sections["basicInfo"].append({**identity, "summary": ""})
        project = entry("Toolbox", "Toolbox\nBuilt a calendar.", ids[3:])
        project["evidence"][0]["page"] = page
        if ids:
            project["evidence"][0]["quote"] = ""
        sections["projects"].append({**project, "summary": "Built a calendar tool."})
    return {"pages": [{"page": page, "status": "parsed"} for page in batch.pages], "sections": sections}


class FakeJointModel(JointResumeModel):
    def __init__(self):
        super().__init__(None, "fixture")
        self.calls = []

    async def request(self, batch):
        self.calls.append(batch.pages)
        return response_for(batch)


def setup_run(pdf, model, count=1):
    task = ResumeParseTask("task", "lease", RESUME_PARSE_WORKFLOW, "r1", "f1", count,
                           "2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z")
    client = Client(pdf)
    run = build_joint_resume_graph(task, client, model=model)
    state = {"task_id": "task", "file_id": "f1", "resume_id": "r1",
             "workflow_version": RESUME_PARSE_WORKFLOW, "stage": "queued"}
    return run, state, client


@pytest.mark.asyncio
@pytest.mark.parametrize("scan", [False, True])
async def test_joint_graph_submits_one_request_with_distinct_summary_and_original(scan):
    model = FakeJointModel()
    run, state, client = setup_run(make_pdf(scan), model)
    await run.graph.ainvoke(state)
    assert model.calls == [(1,)]
    assert client.stages == ["validate_source", "prepare_pages", "parse_resume", "verify_evidence"]
    item = run.draft.sections[5].items[0]
    assert (item.title, item.details, item.sourceText) == (
        "Toolbox", "Built a calendar tool.", "Toolbox\nBuilt a calendar."
    )
    assert item.needsReview == scan
    assert all(block.sourceType == ("vision" if scan else "pdf") for block in run.source.blocks)
    assert run.warnings == {"visionUnavailablePages": [], "textUnavailablePages": [], "uncoveredPages": []}


def test_six_page_request_splits_only_at_local_budget(monkeypatch):
    model = FakeJointModel()
    pages = tuple(range(1, 7))
    # ASCII Base64 is accounted for in the actual serialized body.
    images = {page: "a" * (1_500_000 + page) for page in pages}
    blocks = {}
    batches = model.plan(pages, blocks, images)
    assert [batch.pages for batch in batches] == [(1, 2), (3, 4), (5, 6)]
    assert all(len(batch.body) <= provider.REQUEST_BYTES for batch in batches)
    assert model.plan(pages, blocks, {page: "a" for page in pages})[0].pages == pages
    monkeypatch.setattr(provider, "REQUEST_BYTES", 100)
    with pytest.raises(ModelFailure, match="REQUEST_TOO_LARGE"):
        model.plan(pages, blocks, images)


def test_validates_page_coverage_source_and_plain_text():
    model = FakeJointModel()
    batch = model.batch((1,), {}, {1: "a"})
    raw = response_for(batch)
    raw["sections"]["projects"][0]["summary"] = "**formatted**"
    with pytest.raises(ModelFailure, match="INVALID_DISPLAY_TEXT"):
        validate_result(raw, batch.pages, {})
    raw["sections"]["projects"][0]["summary"] = "Reduced costs by 99%."
    with pytest.raises(ModelFailure, match="UNGROUNDED_NUMBER"):
        validate_result(raw, batch.pages, {})
    raw["sections"]["projects"][0]["summary"] = "Plain C++ & C#."
    raw["sections"]["projects"][0]["evidence"][0]["blockIds"] = ["unknown"]
    with pytest.raises(ModelFailure, match="INVALID_EVIDENCE"):
        validate_result(raw, batch.pages, {})
    raw["pages"][0]["status"] = "unreadable"
    with pytest.raises(ModelFailure, match="UNREADABLE_PAGE"):
        validate_result(raw, batch.pages, {})


@pytest.mark.asyncio
async def test_joint_graph_recovers_native_quote_and_date_without_logging_content(caplog):
    class RecoverableModel(FakeJointModel):
        async def request(self, batch):
            raw = await super().request(batch)
            project = raw["sections"]["projects"][0]
            project["evidence"][0]["quote"] = "private incorrect excerpt"
            project["date"] = "private unsupported date"
            project["evidence"].append({"page": 1, "quote": "", "blockIds": ["private-id"]})
            return raw

    model = RecoverableModel()
    run, state, _ = setup_run(make_pdf(), model)
    with caplog.at_level(logging.WARNING):
        await run.graph.ainvoke(state)
    assert model.calls == [(1,)]
    item = run.draft.sections[5].items[0]
    assert item.sourceText == "Toolbox\nBuilt a calendar."
    assert item.needsReview
    formatted = [AgentFormatter().format(record) for record in caplog.records
                 if record.getMessage() == "resume_output_validation"]
    assert all("private" not in line and "calendar" not in line for line in formatted)
    records = [json.loads(line) for line in formatted]
    assert [(record["reason"], record["action"]) for record in records] == [
        ("NATIVE_QUOTE_MISMATCH", "use_native_blocks"),
        ("NO_VALID_BLOCK_IDS", "drop_reference"),
        ("DATE_ABSENT_FROM_SOURCE", "omit_date"),
    ]
    assert records[0]["task_id"] == "task"
    assert records[0]["section"] == "projects"
    assert records[0]["item_index"] == records[0]["page"] == records[0]["reference_index"] == 1


def test_deduplicates_local_blocks_and_rejects_lost_page_coverage(caplog):
    model = FakeJointModel()
    blocks = {
        1: [{"blockId": "local", "page": 1, "sourceType": "pdf", "text": "Toolbox"}],
        2: [{"blockId": "other", "page": 2, "sourceType": "pdf", "text": "Other project"}],
    }
    batch = model.batch((1, 2), {}, {1: "a", 2: "a"})
    raw = response_for(batch)
    project, _ = raw["sections"]["projects"]
    project["evidence"] = [{"page": 1, "blockIds": ["local", "local", "other", "missing"], "quote": ""},
                           {"page": 2, "blockIds": ["local"], "quote": ""}]
    raw["sections"]["projects"] = [project]
    with pytest.raises(ModelFailure, match="MISSING_PAGE"):
        validate_result(raw, batch.pages, blocks, task_id="fixture")
    issues = [json.loads(AgentFormatter().format(record)) for record in caplog.records
              if record.getMessage() == "resume_output_validation"]
    recovered = issues[0]
    assert recovered["valid_reference_count"] == recovered["duplicate_reference_count"] == 1
    assert recovered["wrong_page_reference_count"] == recovered["missing_reference_count"] == 1
    assert issues[-1]["reason"] == "PAGE_EVIDENCE_COVERAGE_MISMATCH"
    assert issues[-1]["affected_pages"] == [2]
    assert issues[-1]["level"] == "ERROR"


def test_split_merge_requires_corroboration_and_preserves_evidence():
    model = FakeJointModel()
    first = validate_result(response_for(model.batch((1,), {}, {1: "a"})), (1,), {})
    raw = response_for(model.batch((2,), {}, {2: "a"}))
    raw["sections"]["projects"][0]["evidence"][0]["quote"] = "Toolbox\nBuilt a clock."
    second = validate_result(raw, (2,), {})
    ambiguous = merge_batches([first, second])
    assert len([item for item in ambiguous if item.kind == "projects"]) == 2
    assert all(item.review for item in ambiguous if item.kind == "projects")
    raw["sections"]["projects"][0]["evidence"][0]["quote"] = "Toolbox\nBuilt a calendar."
    second = validate_result(raw, (2,), {})
    merged = [item for item in merge_batches([first, second]) if item.kind == "projects"]
    assert len(merged) == 1
    assert merged[0].pages == {1, 2}


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [413, 429, 500])
async def test_provider_status_does_not_retry(status):
    attempts = []

    def send(request):
        attempts.append(request.content)
        return httpx.Response(status)

    async with httpx.AsyncClient(base_url="https://example.test/v1/", transport=httpx.MockTransport(send)) as client:
        model = JointResumeModel(client, "fixture")
        batch = model.batch((1,), {}, {1: "a"})
        with pytest.raises(ModelFailure, match=f"HTTP_{status}"):
            await model.request(batch)
    assert attempts == [batch.body]


@pytest.mark.asyncio
async def test_failed_inference_does_not_produce_a_draft():
    class FailingModel(FakeJointModel):
        async def request(self, batch):
            self.calls.append(batch.pages)
            raise ModelFailure("OUTPUT_TRUNCATED")

    model = FailingModel()
    run, state, _ = setup_run(make_pdf(), model)
    with pytest.raises(ResumeParseFailure, match="PARSE_FAILED"):
        await run.graph.ainvoke(state)
    assert model.calls == [(1,)]
    assert run.draft is None


@pytest.mark.asyncio
async def test_failed_split_batch_discards_other_results(monkeypatch):
    from buildurprofile_agent.resume_joint import workflow

    class FailingSplit(FakeJointModel):
        def plan(self, pages, blocks, images):
            return [self.batch(pages[:2], blocks, images), self.batch(pages[2:], blocks, images)]

        async def request(self, batch):
            self.calls.append(batch.pages)
            if batch.pages == (3,):
                raise ModelFailure("REQUEST_TIMEOUT")
            return response_for(batch)

    async def prepare_fixture(pdf, pages):
        return {page: [] for page in pages}, {page: "a" for page in pages}

    monkeypatch.setattr(workflow, "prepare", prepare_fixture)
    model = FailingSplit()
    run, state, _ = setup_run(b"%PDF-fixture", model, count=3)
    with pytest.raises(ResumeParseFailure, match="PARSE_TIMEOUT"):
        await run.graph.ainvoke(state)
    assert model.calls == [(1, 2), (3,)]
    assert run.source is None and run.draft is None


@pytest.mark.asyncio
async def test_six_pages_are_sent_with_original_page_numbers(monkeypatch):
    from buildurprofile_agent.resume_joint import workflow

    async def prepare_fixture(pdf, pages):
        return {page: [] for page in pages}, {page: "a" for page in pages}

    monkeypatch.setattr(workflow, "prepare", prepare_fixture)
    model = FakeJointModel()
    run, state, _ = setup_run(b"%PDF-fixture", model, count=6)
    await run.graph.ainvoke(state)
    assert model.calls == [(1, 2, 3, 4, 5, 6)]
    assert run.source.pageCount == 6
    assert {block.page for block in run.source.blocks} == set(range(1, 7))
