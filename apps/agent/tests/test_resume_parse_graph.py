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
