"""Resume parse graph keeps private source outside checkpoint state."""

import pytest
from langgraph.checkpoint.memory import MemorySaver

from buildurprofile_agent.graphs.resume_parse import build_resume_parse_graph
from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.transport.node_api import ResumeParseTask
from buildurprofile_agent.worker import process_resume_task
from test_resume_parse import pdf_at
from test_resume_parse import pdf_pages
from types import SimpleNamespace
import subprocess
import base64
import json
from pathlib import Path


@pytest.mark.asyncio
async def test_two_column_pdf_crosses_web_plan_and_agent_graph_without_losing_identity():
    root = Path(__file__).resolve().parents[3]
    result = subprocess.run(['node', '--experimental-transform-types', '--input-type=module', '-e', '''
import { twoColumnResumePdf } from './apps/launcher/src/test-fixtures/two-column-resume.mjs';
import { planFromPdf } from './apps/web/src/server/resume-plan.mjs';
const pdf = twoColumnResumePdf();
console.log(JSON.stringify({pdf: pdf.toString('base64'), plan: await planFromPdf(pdf)}));
'''], cwd=root, capture_output=True, text=True, check=True, timeout=20)
    fixture = json.loads(result.stdout)

    class Client(FakeClient):
        async def resume_plan(self, task):
            return fixture['plan']

    class Model:
        async def generate_json(self, name, schema, prompt):
            anchors = json.loads(prompt.split('\n', 1)[1])
            return {'items': [{'anchorId': anchor['anchorId'], 'kind': anchor['kind'],
                              'title': '合成条目', 'details': '保留原文用于核对。',
                              'confidence': .95} for anchor in anchors]}

    task = ResumeParseTask('task-columns', 'lease-1', 'resume-parse-v4', 'resume-columns', 'file-1', 1,
                           '2026-11-09T00:00:00Z', '2026-12-09T00:00:00Z')
    client = Client(base64.b64decode(fixture['pdf']))
    run = build_resume_parse_graph(task, client, Model())
    await run.graph.ainvoke({'task_id': task.id, 'file_id': task.file_id, 'resume_id': task.resume_id,
                            'workflow_version': task.workflow_version, 'stage': 'queued'})
    assert client.stages[-1] == 'complete_draft'
    sections = {section.kind: section for section in run.draft.sections}
    facts = {fact.key: fact.value for item in sections['basicInfo'].items for fact in item.facts}
    assert facts['name'] == '林青'
    assert facts['email'] == 'sample@example.test'
    assert facts['phone'] == '13924681357'
    assert len(sections['projects'].items) == 2
    assert all('sample@' not in item.sourceText for item in sections['projects'].items)
    covered = [block_id for section in run.draft.sections for item in section.items
               for block_id in item.sourceBlockIds]
    assert len(covered) == len(set(covered)) == len(run.source.blocks)


class FakeClient:
    def __init__(self, data):
        self.data = data
        self.stages = []
        self.completed = None
        self.failed = None
        self.cancel_requested = False
        self.plan_read = False

    async def resume_source(self, task):
        return self.data

    async def resume_plan(self, task):
        self.plan_read = True
        anchors = [
            {"anchorId": "a0", "kind": "basicInfo", "page": 1,
             "text": "Jane Doe jane@example.com"},
        ]
        if b"Campus Student Union" in self.data:
            anchors.append({"anchorId": "a1", "kind": "campusExperience", "page": 1,
                            "text": "Campus Student Union"})
        return {"version": "resume-parse-plan-v1", "anchors": anchors}

    async def heartbeat_resume(self, task, *, stage=None, progress=None):
        self.stages.append(stage)
        return {"ok": True, "cancelRequested": self.cancel_requested}

    async def touch_worker(self, worker_id):
        return None

    async def complete_resume(self, task, source, draft):
        self.completed = (source, draft)
        return True

    async def fail_resume(self, task, code, *, retryable):
        self.failed = code
        return True

    async def ack_cancel_resume(self, task):
        self.failed = "CANCELLED"
        return True


class FakeModel:
    async def generate_json(self, name, schema, prompt):
        assert name == "resume_format_v1"
        return {"items": [
            {"anchorId": "a0", "kind": "basicInfo", "title": "Jane Doe",
             "details": "jane@example.com", "confidence": .95},
            {"anchorId": "a1", "kind": "campusExperience", "title": "Campus Student Union",
             "details": "Campus Student Union", "confidence": .9},
        ]}


@pytest.mark.asyncio
async def test_graph_preserves_adjacent_awards_and_pdf_spaced_contacts():
    class Client(FakeClient):
        async def resume_plan(self, task):
            return {"version": "resume-parse-plan-v1", "anchors": [
                {"anchorId": "a0", "kind": "basicInfo", "page": 1,
                 "text": "Jane Doe\n139-2468-1357 | sample2042@example. test"},
                {"anchorId": "a1", "kind": "awards", "page": 1, "text": "2024 Regional award"},
                {"anchorId": "a2", "kind": "awards", "page": 1, "text": "2023 Campus award"},
            ]}

    class Model:
        async def generate_json(self, name, schema, prompt):
            return {"items": [
                {"anchorId": "a0", "kind": "basicInfo", "title": "Jane Doe",
                 "details": "sample2042@example.test", "confidence": .95},
                {"anchorId": "a1", "kind": "awards", "title": "Regional award",
                 "details": "2024", "confidence": .95},
                {"anchorId": "a2", "kind": "awards", "title": "Campus award",
                 "details": "2023", "confidence": .95},
            ]}

    task = ResumeParseTask("task-contacts", "lease-1", "resume-parse-v4", "resume-contacts", "file-1", 1,
                          "2026-11-09T00:00:00Z", "2026-12-09T00:00:00Z")
    client = Client(pdf_at((20, 220, "Jane Doe"), (20, 200, "139-2468-1357 | sample2042@example. test"),
                           (20, 140, r"\225 2024 Regional award"), (155, 140, r"\225 2023 Campus award")))
    saver = MemorySaver()
    run = build_resume_parse_graph(task, client, Model(), checkpointer=saver)
    await run.graph.ainvoke({"task_id": task.id, "file_id": task.file_id, "resume_id": task.resume_id,
                            "workflow_version": task.workflow_version, "stage": "queued"},
                           config={"configurable": {"thread_id": "contacts"}})
    basic = next(section for section in run.draft.sections if section.kind == "basicInfo")
    facts = {fact.key: fact for fact in basic.items[0].facts}
    assert facts["email"].value == "sample2042@example.test"
    assert facts["phone"].value == "139-2468-1357"
    assert not facts["email"].included and not facts["phone"].included
    awards = next(section for section in run.draft.sections if section.kind == "awards")
    assert len(awards.items) == 2
    assert set(awards.items[0].sourceBlockIds).isdisjoint(awards.items[1].sourceBlockIds)
    assert "sample2042" not in str(saver.storage)


@pytest.mark.asyncio
async def test_resume_graph_uses_browser_anchors_and_persists_only_metadata():
    task = ResumeParseTask("task-1", "lease-1", "resume-parse-v2", "resume-1", "file-1", 1,
                           "2026-11-09T00:00:00Z", "2026-12-09T00:00:00Z")
    client = FakeClient(pdf_at((20, 200, "Jane Doe jane@example.com"),
                               (20, 180, "Campus Student Union")))
    saver = MemorySaver()
    run = build_resume_parse_graph(task, client, FakeModel(), checkpointer=saver)
    config = {"configurable": {"thread_id": "test-resume"}}
    state = await run.graph.ainvoke({"task_id": task.id, "file_id": task.file_id,
                                     "resume_id": task.resume_id, "workflow_version": task.workflow_version,
                                     "stage": "queued"}, config=config)
    assert state["stage"] == "complete_draft"
    assert len(client.stages) == 7
    assert "format_items" in client.stages
    assert client.plan_read
    assert len(run.draft.sections) == 10
    assert run.source.fileId == task.file_id
    assert "Jane Doe" not in str(state)
    assert "Jane Doe" not in str(saver.storage)


@pytest.mark.asyncio
@pytest.mark.parametrize("version, managed", [("resume-parse-v2", False), ("resume-parse-v4", True)])
async def test_worker_completes_resume_draft(version, managed):
    task = ResumeParseTask.from_json({
        "id": "task-2", "leaseToken": "lease-2", "workflowVersion": version, "resumeId": "resume-2",
        "fileId": "file-2", "pageCount": 1, "uploadedAt": "2026-11-09T00:00:00Z",
        "expiresAt": "2026-12-09T00:00:00Z",
    })
    client = FakeClient(pdf_at((20, 200, "Jane Doe jane@example.com"),
                               (20, 180, "Campus Student Union")))
    await process_resume_task(task, client, FakeModel(), default_registry(), MemorySaver())
    assert client.completed[1]["resumeId"] == "resume-2"
    campus = next(s for s in client.completed[1]["sections"] if s["kind"] == "campusExperience")
    assert ("presentationHighlights" in campus["items"][0]) is managed
    if managed:
        assert campus["items"][0]["presentationHighlights"] == []
    assert client.failed is None


@pytest.mark.parametrize("version, managed", [("resume-parse-v3", False), ("resume-parse-v5", True)])
def test_ocr_graph_version_validates_page_list(version, managed):
    payload = {
        "id": "task-ocr", "leaseToken": "lease-ocr", "workflowVersion": version, "resumeId": "resume-ocr",
        "fileId": "file-ocr", "pageCount": 1, "uploadedAt": "2026-11-09T00:00:00Z",
        "expiresAt": "2026-12-09T00:00:00Z", "ocrPages": [1],
    }
    assert ResumeParseTask.from_json(payload).ocr_pages == [1]
    with pytest.raises(ValueError, match="OCR page"):
        ResumeParseTask.from_json({**payload, "ocrPages": [2]})
    if managed:
        with pytest.raises(ValueError, match="OCR page"):
            ResumeParseTask.from_json({**payload, "ocrPages": []})


@pytest.mark.asyncio
@pytest.mark.parametrize("version, managed", [("resume-parse-v3", False), ("resume-parse-v5", True)])
async def test_ocr_graph_keeps_private_text_out_of_checkpoint_and_marks_review(monkeypatch, version, managed):
    tsv = ("level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n"
           "5\t1\t1\t1\t1\t1\t20\t30\t100\t18\t55\tJane Doe jane@example.com\n"
           "5\t1\t1\t2\t1\t1\t20\t50\t100\t18\t95\t共获学科竞赛奖项60项\n"
           "5\t1\t1\t2\t2\t1\t20\t70\t100\t18\t55\t国家级竞赛18项\n")
    monkeypatch.setattr(subprocess, "run", lambda *args, **kwargs: SimpleNamespace(
        returncode=0, stdout=tsv.encode(), stderr=b""))

    class OcrClient(FakeClient):
        async def resume_plan(self, task, pages=None):
            assert pages == ["Jane Doe jane@example.com\n共获学科竞赛奖项60项\n国家级竞赛18项"]
            return {"version": "resume-parse-plan-v1", "anchors": [
                {"anchorId": "a0", "kind": "basicInfo", "page": 1, "text": "Jane Doe jane@example.com"},
                {"anchorId": "a1", "kind": "awards", "page": 1,
                 "text": "共获学科竞赛奖项60项\n国家级竞赛18项"}]}

    class OcrModel:
        async def generate_json(self, name, schema, prompt):
            return {"items": [{"anchorId": "a0", "kind": "basicInfo",
                "title": "Jane Doe", "details": "jane@example.com", "confidence": .9},
                {"anchorId": "a1", "kind": "awards", "title": "竞赛", "details": "获奖经历",
                 "confidence": .9}]}

    task = ResumeParseTask("task-ocr", "lease-ocr", version, "resume-ocr", "file-ocr", 1,
                           "2026-11-09T00:00:00Z", "2026-12-09T00:00:00Z", [1])
    client = OcrClient(pdf_pages([[]]))
    saver = MemorySaver()
    await process_resume_task(task, client, OcrModel(), default_registry(), saver)
    assert client.failed is None
    source, draft = client.completed
    assert source["version"] == "resume-source-v2"
    assert source["blocks"][0]["sourceType"] == "ocr"
    assert draft["sections"][0]["items"][0]["needsReview"] is True
    award = next(s for s in draft["sections"] if s["kind"] == "awards")["items"][0]
    assert ("presentationHighlights" in award) is managed
    if managed:
        assert [(h["type"], h["value"]) for h in award["presentationHighlights"]] == [
            ("award-total", "60"),
        ]
    assert "Jane Doe" not in str(saver.storage)
    assert "共获学科竞赛奖项60项" not in str(saver.storage)


@pytest.mark.asyncio
async def test_worker_reports_model_failure_without_saving_draft():
    class BadModel:
        called = False

        async def generate_json(self, name, schema, prompt):
            self.called = True
            raise ValueError("PARSE_FAILED: model unavailable")

    task = ResumeParseTask("task-3", "lease-3", "resume-parse-v2", "resume-3", "file-3", 1,
                           "2026-11-09T00:00:00Z", "2026-12-09T00:00:00Z")
    client = FakeClient(pdf_at((20, 200, "Jane Doe jane@example.com")))
    bad = BadModel()
    await process_resume_task(task, client, bad, default_registry(), MemorySaver())
    assert bad.called
    assert client.completed is None
    assert client.failed == "PARSE_FAILED"


@pytest.mark.asyncio
async def test_cancelled_resume_does_not_complete():
    task = ResumeParseTask("task-4", "lease-4", "resume-parse-v2", "resume-4", "file-4", 1,
                           "2026-11-09T00:00:00Z", "2026-12-09T00:00:00Z")
    client = FakeClient(pdf_at((20, 200, "Jane Doe jane@example.com")))
    client.cancel_requested = True
    await process_resume_task(task, client, FakeModel(), default_registry(), MemorySaver())
    assert client.completed is None
    assert client.failed == "CANCELLED"


@pytest.mark.asyncio
@pytest.mark.parametrize("stop", [None, "classify_sections", "format_items"])
async def test_canonical_graph_uses_snapshot_stage_and_cancellation(stop):
    task = ResumeParseTask("task-new", "lease-new", "resume-parse-v6", "resume-new", "file-new", 1,
                           "2026-11-09T00:00:00Z", "2026-12-09T00:00:00Z")

    class Client(FakeClient):
        async def resume_layout_plan(self, task, layout=None):
            if layout is None:
                return None
            assert self.stages[-1] == "classify_sections"
            if stop == "classify_sections":
                raise ValueError("synthetic failure")
            anchors = []
            fields = []
            for i, span in enumerate(layout["spans"]):
                ref = {"spanId": span["spanId"], "start": 0, "end": len(span["text"])}
                anchors.append({"anchorId": f"a{i}", "kind": "basicInfo", "sourceRefs": [ref], "needsReview": False})
                if i < 3:
                    key = ["name", "email", "phone"][i]
                    fields.append({"key": key, "label": key, "value": span["text"], "sourceRefs": [ref], "confidence": 1})
            return {"layout": layout, "plan": {"version": "resume-parse-plan-v2", "fileId": task.file_id,
                "sourceRevision": layout["sourceRevision"], "anchors": anchors, "identityFields": fields,
                "nonContentRefs": []}}

        async def heartbeat_resume(self, task, *, stage=None, progress=None):
            self.stages.append(stage)
            self.last_progress = progress
            return {"ok": True, "cancelRequested": stage == stop == "format_items"}

    client = Client(pdf_at((20, 200, "Alex"), (20, 170, "sample2042 @example. test"),
                           (20, 140, "13924681357"), (20, 110, "MA")))
    saver = MemorySaver()
    await process_resume_task(task, client, object(), default_registry(), saver)
    if stop:
        assert client.stages[-1] == stop
        assert client.failed == ("CANCELLED" if stop == "format_items" else "PARSE_FAILED")
        assert not client.completed
        if stop == "classify_sections":
            assert client.last_progress == 20
    else:
        assert client.failed is None
        assert client.completed[0]["version"] == "resume-source-v3"
        items = client.completed[1]["sections"][0]["items"]
        assert [[(f["key"], f["value"], f["included"]) for f in i["facts"]] for i in items] == [
            [("name", "Alex", False)], [("email", "sample2042@example.test", False)],
            [("phone", "13924681357", False)], []]
        assert "sample2042" not in str(saver.storage)


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["success", "failure", "cancel", "timeout"])
async def test_canonical_formatter_bounds_batch_size_concurrency_and_lifetime(mode):
    import asyncio
    from dataclasses import replace
    from buildurprofile_agent.layout_contracts import materialize_source
    fixture = json.loads((Path(__file__).resolve().parents[3] / "packages/contracts/fixtures/resume-layout-golden.v1.json").read_text())
    source = materialize_source(fixture["layout"], fixture["plan"])
    lengths = [1000] * 32 + [12000, 1]
    anchors = [{"anchorId": f"a{i}", "kind": "projects", "page": 1, "text": "A"*size,
                "needsReview": False} for i, size in enumerate(lengths)]
    started = asyncio.Event()
    calls = []
    active = 0
    peak = 0

    class Model:
        async def generate_json(self, name, schema, prompt):
            nonlocal active, peak
            batch = json.loads(prompt.split("\n", 1)[1])
            calls.append([len(a["text"]) for a in batch])
            active += 1
            peak = max(peak, active)
            try:
                if active == 3:
                    started.set()
                if mode == "failure" and batch[0]["anchorId"] == "a0":
                    await started.wait()
                    raise ValueError("synthetic failure")
                if mode != "success":
                    await asyncio.Event().wait()
                await asyncio.sleep(.001)
                return {"items": [dict(anchorId=a["anchorId"], kind="projects", title="A", details="A", confidence=1)
                                  for a in reversed(batch)]}
            finally:
                active -= 1

    registry = default_registry()
    assert registry.describe("resume.format.v3")["timeoutSeconds"] == 120
    if mode == "timeout":
        registry._skills["resume.format.v3"] = replace(registry._skills["resume.format.v3"], timeout_seconds=.05)
    work = asyncio.create_task(registry.run("resume.format.v3", {"source": source, "anchors": anchors},
                                            grants={"text_model": Model()}))
    if mode == "cancel":
        await asyncio.wait_for(started.wait(), 1)
        work.cancel()
    if mode == "success":
        result = await work
        assert [a["anchorId"] for a in result] == [a["anchorId"] for a in anchors]
        assert all(len(batch) <= 8 and sum(batch) <= 12000 for batch in calls)
        assert [12000] in calls
    else:
        with pytest.raises({"failure": ValueError, "cancel": asyncio.CancelledError, "timeout": TimeoutError}[mode]):
            await work
    assert active == 0 and peak == 3


@pytest.mark.asyncio
@pytest.mark.parametrize(("failing_stage", "failure"), [
    (stage, failure) for stage in ("validate_source", "extract_layout", "classify_sections", "map_design_modules",
                                  "format_items", "verify_evidence", "complete_draft")
    for failure in ("validation", "cancel")
] + [("format_items", "timeout"), ("format_items", "provider"), ("format_items", "request_timeout"), ("format_items", "lease")])
async def test_resume_graph_checkpoint_excludes_private_exception_payload(failing_stage, failure, caplog):
    from pydantic import ValidationError
    from buildurprofile_agent.contracts import DraftFact
    from buildurprofile_agent.providers.text_model import ResumeTextModelError
    from buildurprofile_agent.transport.node_api import CancelRequested, LeaseLost

    task = ResumeParseTask("task-private", "lease-private", "resume-parse-v6", "resume-private", "file-private", 1,
                           "2026-11-09T00:00:00Z", "2026-12-09T00:00:00Z")
    marker = "privateqa@"

    class Client(FakeClient):
        retryable = None

        async def fail_resume(self, task, code, *, retryable):
            self.retryable = retryable
            return await super().fail_resume(task, code, retryable=retryable)

        async def heartbeat_resume(self, task, *, stage: str | None = None, progress=None):
            if stage == failing_stage:
                if failure == "cancel":
                    raise CancelRequested(marker)
                if failure == "timeout":
                    raise TimeoutError(marker)
                if failure == "provider":
                    raise ResumeTextModelError(reason=marker, retryable=True)
                if failure == "request_timeout":
                    raise ResumeTextModelError(reason="REQUEST_TIMEOUT", retryable=True)
                if failure == "lease":
                    raise LeaseLost(marker)
                with pytest.raises(ValidationError) as error:
                    DraftFact.model_validate(dict(key="email", label="邮箱", value=marker + "x" * 2000, included=False))
                raise error.value
            return {"ok": True}

        async def resume_layout_plan(self, task, layout=None):
            if layout is None:
                return None
            span = layout["spans"][0]
            return {"layout": layout, "plan": {"version": "resume-parse-plan-v2", "fileId": task.file_id,
                "sourceRevision": layout["sourceRevision"], "identityFields": [], "nonContentRefs": [],
                "anchors": [{"anchorId": "a1", "kind": "basicInfo", "needsReview": False, "sourceRefs": [
                    {"spanId": span["spanId"], "start": 0, "end": len(span["text"])}]}]}}

    client = Client(pdf_at((20, 200, "Synthetic")))
    saver = MemorySaver()
    await process_resume_task(task, client, object(), default_registry(), saver)
    assert (client.failed, client.retryable) == {
        "cancel": ("CANCELLED", None), "lease": (None, None), "timeout": ("PARSE_TIMEOUT", True),
        "provider": ("PARSE_FAILED", True), "request_timeout": ("PARSE_TIMEOUT", True),
        "validation": ("PARSE_FAILED", False)
    }[failure]
    assert client.completed is None
    assert saver.writes
    assert marker not in repr((saver.storage, saver.writes, saver.blobs))
    assert marker not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize(("ocr_confidence", "model_confidence", "proposed_kind", "expected_kind"), [
    (.85, .99, "projects", "other"),
    (.99, .85, "projects", "other"),
    (.99, .99, "basicInfo", "other"),
    (.99, .99, "projects", "projects"),
])
async def test_canonical_formatter_preserves_uncertain_or_identity_reclassification(
        ocr_confidence, model_confidence, proposed_kind, expected_kind):
    from buildurprofile_agent.layout_contracts import materialize_anchors, materialize_source

    fixture = json.loads((Path(__file__).resolve().parents[3] / "packages/contracts/fixtures/resume-layout-golden.v1.json").read_text())
    layout, plan = fixture["layout"], fixture["plan"]
    layout["spans"][1].update(sourceType="ocr", ocrConfidence=ocr_confidence)
    plan["anchors"][1]["kind"] = "other"

    class Model:
        async def generate_json(self, name, schema, prompt):
            return {"items": [dict(anchorId="a1", kind=proposed_kind, title="项目开发",
                                   details="", confidence=model_confidence)]}

    result = await default_registry().run("resume.format.v3", {
        "source": materialize_source(layout, plan), "anchors": materialize_anchors(layout, plan),
    }, grants={"text_model": Model()})
    assert [item["kind"] for item in result] == ["basicInfo", expected_kind]


@pytest.mark.asyncio
@pytest.mark.parametrize(('source_kind', 'proposed_kind'), [
    ('projects', 'workExperience'), ('education', 'projects'),
    ('campusExperience', 'education'), ('skills', 'basicInfo'),
])
async def test_canonical_formatter_keeps_fixed_source_kind_and_marks_disagreement(source_kind, proposed_kind):
    from buildurprofile_agent.layout_contracts import materialize_anchors, materialize_source
    fixture = json.loads((Path(__file__).resolve().parents[3] / 'packages/contracts/fixtures/resume-layout-golden.v1.json').read_text())
    fixture['plan']['anchors'][1].update(kind=source_kind, needsReview=False)
    anchors = materialize_anchors(fixture['layout'], fixture['plan'])
    class Model:
        async def generate_json(self, *args):
            return {'items':[dict(anchorId='a1',kind=proposed_kind,title='合成条目',details='',confidence=.95)]}
    result = await default_registry().run('resume.format.v3', {
        'source':materialize_source(fixture['layout'],fixture['plan']), 'anchors':anchors,
    }, grants={'text_model':Model()})
    assert [item['kind'] for item in result] == ['basicInfo', source_kind]
    assert anchors[1]['needsReview'] is True


@pytest.mark.asyncio
async def test_rejected_candidate_does_not_leave_review_flags_on_the_winning_candidate():
    from buildurprofile_agent.layout_contracts import materialize_anchors, materialize_source
    from buildurprofile_agent.providers.text_model import FallbackTextModel
    fixture = json.loads((Path(__file__).resolve().parents[3] / 'packages/contracts/fixtures/resume-layout-golden.v1.json').read_text())
    fixture['plan']['anchors'][1].update(kind='projects', needsReview=False)
    anchors = materialize_anchors(fixture['layout'], fixture['plan'])
    class Bad:
        async def generate_json(self, *args):
            # 新数字必须使该候选失败；尝试改分类带来的核对标记不能泄漏到下一个候选。
            return {'items':[dict(anchorId='a1',kind='education',title='合成条目',details='准确率 987654321%',confidence=.95)]}
    class Good:
        async def generate_json(self, *args):
            return {'items':[dict(anchorId='a1',kind=anchors[1]['kind'],title='合成条目',details='',confidence=.95)]}
    result = await default_registry().run('resume.format.v3', {
        'source':materialize_source(fixture['layout'],fixture['plan']), 'anchors':anchors,
    }, grants={'text_model':FallbackTextModel([Bad(),Good()])})
    assert result[1]['details'] == ''
    assert anchors[1]['needsReview'] is False


@pytest.mark.asyncio
async def test_canonical_worker_lost_lease_cancels_model_and_keeps_secret_out_of_checkpoint(monkeypatch):
    import asyncio
    from buildurprofile_agent.transport.node_api import LeaseLost
    task = ResumeParseTask("task-cl", "test-lease-secret", "resume-parse-v6", "resume-cl", "file-cl", 1,
                           "2026-11-09T00:00:00Z", "2026-12-09T00:00:00Z")
    started = asyncio.Event()
    cancelled = asyncio.Event()
    original_sleep = asyncio.sleep

    async def sleep(delay):
        if delay == 15:
            await started.wait()
        else:
            await original_sleep(delay)
    monkeypatch.setattr(asyncio, "sleep", sleep)

    class Client(FakeClient):
        async def heartbeat_resume(self, task, *, stage=None, progress=None):
            if stage is None:
                raise LeaseLost("lost")
            return {"ok": True}

        async def resume_layout_plan(self, task, layout=None):
            if layout is None:
                return None
            span = layout["spans"][0]
            return {"layout": layout, "plan": {"version":"resume-parse-plan-v2","fileId":task.file_id,
                "sourceRevision":layout["sourceRevision"],"identityFields":[],"nonContentRefs":[],
                "anchors":[{"anchorId":"a1","kind":"projects","needsReview":False,"sourceRefs":[
                    {"spanId":span["spanId"],"start":0,"end":len(span["text"])}]}]}}

    class Model:
        async def generate_json(self, name, schema, prompt):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()

    client = Client(pdf_at((20, 200, "Synthetic")))
    saver = MemorySaver()
    await asyncio.wait_for(process_resume_task(task,client,Model(),default_registry(),saver),2)
    assert cancelled.is_set() and client.completed is None and client.failed is None
    assert task.lease_token not in str(saver.storage)
