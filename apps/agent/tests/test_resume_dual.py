import base64
import io
import json
from pathlib import Path

from PIL import Image
import pymupdf
import pytest

from buildurprofile_agent.contracts import RESUME_MODULE_MAPPING, ResumeSourceV4
from buildurprofile_agent.resume_dual.extract import Branch, Entry, extract_batch
from buildurprofile_agent.resume_dual.fusion import fuse
from buildurprofile_agent.resume_dual.pdf_text import extract_text
from buildurprofile_agent.resume_dual.provider import ModelFailure, parse_json
from buildurprofile_agent.resume_dual.render import render_pages
from buildurprofile_agent.resume_dual.workflow import build_dual_resume_graph
from buildurprofile_agent.skills.registry import default_registry
from buildurprofile_agent.transport.node_api import ResumeParseTask


def make_pdf(scan=False):
    with pymupdf.open() as doc:
        page = doc.new_page(width=360, height=480)
        for offset, value in enumerate(("Ada Example", "ada@example.test",
                                        "Projects", "Toolbox", "Built a calendar.")):
            page.insert_text((30, 40 + offset * 24), value)
        if not scan:
            return doc.tobytes()
        bitmap = page.get_pixmap(dpi=200)
        with pymupdf.open() as scanned:
            target = scanned.new_page(width=360, height=480)
            target.insert_image(target.rect, pixmap=bitmap)
            return scanned.tobytes()


def entry(title, quote, ids=(), fields=()):
    return {"title": title, "date": "", "fields": list(fields),
            "evidence": [{"page": 1, "quote": quote, "blockIds": list(ids)}]}


class FakeModel:
    def __init__(self, vision_fails=False):
        self.calls = []
        self.vision_fails = vision_fails

    async def request(self, stage, instructions, evidence, **kwargs):
        self.calls.append(stage)
        if stage == "vision" and self.vision_fails:
            raise ModelFailure("NETWORK_ERROR", retryable=True)
        ids = [block["blockId"] for block in evidence["pages"][0].get("blocks", [])]
        sections = {kind: [] for kind in RESUME_MODULE_MAPPING}
        sections["basicInfo"] = [entry("Ada Example", "Ada Example\nada@example.test", ids[:2], [
            {"key": "name", "value": "Ada Example"}, {"key": "email", "value": "ada@example.test"}])]
        sections["projects"] = [entry("Toolbox", "Toolbox\nBuilt a calendar.", ids[3:])]
        assert "untrusted" in instructions
        return {"pages": [{"page": 1, "status": "parsed"}], "sections": sections}


class Formatter:
    async def generate_json(self, name, schema, prompt):
        evidence = json.loads(prompt.split("\n")[-1])
        return {"items": [{"anchorId": anchor["anchorId"], "kind": anchor["kind"],
                           "title": "Toolbox", "details": "Built a calendar.", "confidence": .99}
                          for anchor in evidence]}


class InvalidFormatter:
    async def generate_json(self, name, schema, prompt):
        return {"items": []}


class Client:
    def __init__(self, pdf):
        self.pdf = pdf
        self.stages = []

    async def resume_source(self, _task):
        return self.pdf

    async def heartbeat_resume(self, _task, *, stage, progress):
        self.stages.append(stage)
        return {}


@pytest.mark.asyncio
@pytest.mark.parametrize("scan,vision_fails,format_fails", [
    (False, False, False), (True, False, False), (False, True, False), (False, False, True),
])
async def test_graph_completes_with_agreement_or_a_single_source(scan, vision_fails, format_fails, caplog):
    task = ResumeParseTask("task", "lease", "resume-parse-v8", "r1", "f1", 1,
                           "2026-01-01T00:00:00Z", "2026-01-31T00:00:00Z")
    client = Client(make_pdf(scan))
    model = FakeModel(vision_fails)
    formatter = InvalidFormatter() if format_fails else Formatter()
    run = build_dual_resume_graph(task, client, formatter, default_registry(), model=model)
    await run.graph.ainvoke({"task_id": "task", "file_id": "f1", "resume_id": "r1",
                             "workflow_version": "resume-parse-v8", "stage": "queued"})
    assert client.stages == ["validate_source", "extract_dual", "fuse_fields", "format_items", "verify_evidence"]
    assert run.source.version == "resume-source-v4"
    assert [value.value for value in run.draft.sections[0].items[0].facts] == ["Ada Example", "ada@example.test"]
    project = run.draft.sections[5].items[0]
    assert project.sourceText == "Toolbox\nBuilt a calendar."
    assert project.needsReview == (vision_fails or format_fails)
    if format_fails:
        assert project.details == project.sourceText
        assert project.confidence < .7
        assert project.sourceBlockIds
        assert any(record.message == "resume_format_batch_degraded" for record in caplog.records)
    assert all(block.sourceType == ("vision" if scan else "pdf") for block in run.source.blocks)
    assert model.calls.count("vision") == (2 if vision_fails else 1)
    assert model.calls.count("pdf_text") == (0 if scan else 1)
    assert run.warnings["visionUnavailablePages"] == ([1] if vision_fails else [])
    assert run.warnings["uncoveredPages"] == []
    degraded = [record for record in caplog.records if record.message == "resume_branch_degraded"]
    assert len(degraded) == int(vision_fails)
    if vision_fails:
        assert degraded[0].levelname == "ERROR"
        assert degraded[0].agent_fields["causes"] == ["NETWORK_ERROR"]



@pytest.mark.asyncio
async def test_image_renderer_preserves_whole_page():
    image = (await render_pages(make_pdf(), [1]))[1]
    with Image.open(io.BytesIO(base64.b64decode(image))) as decoded:
        assert decoded.size == (1100, 1467)


def test_pdf_coordinates_are_within_rotated_crop():
    with pymupdf.open() as doc:
        page = doc.new_page(width=360, height=480)
        page.insert_text((105, 120), "Rotated evidence")
        page.set_cropbox(pymupdf.Rect(80, 80, 280, 380))
        page.set_rotation(90)
        pdf = doc.tobytes()
    blocks = extract_text(pdf, 1)[1]
    assert blocks
    for block in blocks:
        x0, y0, x1, y1 = block["bbox"]
        assert 0 <= x0 <= x1 <= 300
        assert 0 <= y0 <= y1 <= 200


@pytest.mark.asyncio
async def test_invented_reference_retries_then_marks_page():
    class Invented(FakeModel):
        async def request(self, *args, **kwargs):
            raw = await super().request(*args, **kwargs)
            raw["sections"]["projects"][0]["evidence"][0]["blockIds"] = ["fake"]
            return raw

    model = Invented()
    result = await extract_batch(model, extract_text(make_pdf(), 1))
    assert result.states == {1: "unreadable"}
    assert result.entries == []
    assert len(model.calls) == 2


@pytest.mark.asyncio
async def test_judge_selects_evidenced_branch_and_leaves_conflicted_identity_blank():
    node = {"page": 1, "text": "Repository Toolbox", "readingOrder": 0}
    native = Branch([Entry("workExperience", "Toolbox", "", [node]),
                     Entry("basicInfo", "", "", [node], {"name": "Ada Example"})], {1: "parsed"})
    vision = Branch([Entry("projects", "Toolbox", "", [node]),
                     Entry("basicInfo", "", "", [node], {"name": "Grace Example"})], {1: "parsed"})

    class Judge:
        async def request(self, stage, prompt, evidence, **kwargs):
            assert stage == "judge"
            assert [case["field"] for case in evidence["conflicts"]] == ["name", None]
            return {"decisions": [{"id": 0, "choice": "review"}, {"id": 1, "choice": "vision"}]}

    async def render(pages):
        assert pages == [1]
        return {}

    outputs = await fuse(native, vision, Judge(), render)
    assert [entry.kind for entry in outputs] == ["projects", "basicInfo"]
    assert outputs[1].fields == {} and outputs[1].review


def test_contract_and_fenced_json():
    schema = Path(__file__).resolve().parents[3] / "packages/contracts/schema/resume-source.v4.json"
    assert json.loads(schema.read_text()) == ResumeSourceV4.model_json_schema()
    assert parse_json("```JSON\r\n{\"pages\": []}\r\n```") == {"pages": []}
    with pytest.raises(ModelFailure):
        parse_json("text before {\"pages\": []}")


@pytest.mark.asyncio
async def test_standalone_heading_and_visual_punctuation_do_not_trigger_judge():
    pdf = Entry("projects", "Toolbox", "", [{"page": 1, "text": "Projects\nToolbox\nBuilt a calendar."}])
    image = Entry("projects", "Toolbox", "", [{"page": 1, "text": "Toolbox\nBuilt a calendar"}])
    async def unexpected_render(_pages):
        raise AssertionError("Punctuation and heading differences should be resolved without a model")
    result = await fuse(Branch([pdf]), Branch([image]), None, unexpected_render)
    assert result == [pdf]
