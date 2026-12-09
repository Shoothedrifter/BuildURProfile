"""Only synthetic text, PDF and OCR evidence."""

import json
from pathlib import Path
from importlib import import_module, util
import re
from types import SimpleNamespace
import subprocess

import pytest
from test_resume_parse import pdf_pages
from test_ocr import META, TSV

ROOT = Path(__file__).resolve().parents[3] / "packages/contracts"


def contract_api():
    name = "buildurprofile_agent.layout_contracts"
    assert util.find_spec(name), "canonical contract is missing"
    return import_module(name)


@pytest.fixture
def golden():
    return json.loads((ROOT / "fixtures/resume-layout-golden.v1.json").read_text())


def test_golden_cross_page_ranges_unicode_and_optional_identity(golden):
    api = contract_api()
    layout, plan = golden["layout"], golden["plan"]
    assert api.materialize_source(layout, plan).model_dump() == golden["source"]
    anchors = api.materialize_anchors(layout, plan)
    assert anchors[1]["text"] == "项目开发\n续行"
    assert anchors[1]["needsReview"]
    assert api.identity_facts(plan) == [
        dict(key="name", label="姓名", value="𠮷秋", included=False)
    ]
    plan["identityFields"] = []
    assert api.validate_layout_plan(layout, plan).identityFields == []


@pytest.mark.parametrize("body_count", [5000, 5001])
def test_dense_layout_source_capacity_counts_retained_ranges_not_headings(golden, body_count):
    api = contract_api()
    layout = golden["layout"]
    layout["pageCount"] = (body_count + 300) // 300
    layout["pages"] = [
        dict(page=i + 1, width=600, height=900)
        for i in range(layout["pageCount"])
    ]
    layout["rules"] = []
    prototype = layout["spans"][0]
    layout["spans"] = [
        dict(prototype, spanId=f"dense{i}", page=i // 300 + 1,
             text="项目经历" if i == 0 else "合成正文", fontSize=2,
             bbox=[30, 20 + (i % 300) * 2, 330, 22 + (i % 300) * 2])
        for i in range(body_count + 1)
    ]
    api.ResumeLayoutV1.model_validate(layout)
    refs = [dict(spanId=f"dense{i}", start=0, end=4) for i in range(1, body_count + 1)]
    plan = dict(
        version="resume-parse-plan-v3", fileId=layout["fileId"],
        sourceRevision=layout["sourceRevision"], identityFields=[],
        nonContentRefs=[dict(spanId="dense0", start=0, end=4, reason="heading")],
        planning=dict(method="rules-fallback", reasonCode="INPUT_LIMIT"),
        anchors=[
            dict(anchorId=f"a{i // 450}", kind="other", sourceRefs=refs[i:i + 450],
                 needsReview=True)
            for i in range(0, len(refs), 450)
        ],
    )
    if body_count == 5000:
        source = api.materialize_source(layout, plan)
        assert len(source.blocks) == 5000
        assert "".join(b.text for b in source.blocks) == "合成正文" * 5000
        assert len({b.sourceRefs[0].spanId for b in source.blocks}) == 5000
    else:
        # A plan cannot turn 5001 retained ranges into <=5000 exact, single-ref
        # source blocks. Preserve this rejection instead of truncating evidence.
        with pytest.raises(ValueError, match="^INVALID_LAYOUT_PLAN$"):
            api.materialize_source(layout, plan)


@pytest.mark.parametrize(
    "attack", ["hole", "overlap", "out-of-range", "forged", "wrong-owner", "revision"]
)
def test_invalid_plans_do_not_leak_source(golden, attack):
    api = contract_api()
    plan = golden["plan"]
    ref = plan["anchors"][0]["sourceRefs"][0]
    if attack == "hole":
        ref["start"] = 3
    if attack == "overlap":
        ref["start"] = 1
    if attack == "out-of-range":
        ref["end"] = 5
    if attack == "forged":
        plan["identityFields"][0]["value"] = "private-forgery"
    if attack == "wrong-owner":
        plan["anchors"][0]["kind"] = "education"
    if attack == "revision":
        plan["sourceRevision"] = "c" * 64
    with pytest.raises(ValueError, match="^INVALID_LAYOUT_PLAN$"):
        api.materialize_source(golden["layout"], plan)


def test_schemas():
    api = contract_api()
    for stem, model in [
        ("resume-layout.v1", api.ResumeLayoutV1),
        ("resume-parse-plan.v2", api.ResumeParsePlanV2),
        ("resume-source.v3", api.ResumeSourceV3),
    ]:
        assert (
            json.loads((ROOT / f"schema/{stem}.json").read_text())
            == model.model_json_schema()
        )


@pytest.mark.parametrize("normalized_length", [2000, 2001])
def test_plan_caps_email_after_compatibility_normalization(golden, normalized_length):
    layout, plan = golden["layout"], golden["plan"]
    raw = "a" * (normalized_length - 1999) + "\ufb03" * 662 + "@example.test"
    layout["spans"][0]["text"] = "邮箱" + raw
    ref = plan["anchors"][0]["sourceRefs"][0]
    ref["end"] = 2 + len(raw)
    plan["identityFields"][0].update(key="email", label="邮箱", value=raw, sourceRefs=[ref])
    if normalized_length == 2000:
        assert contract_api().validate_layout_plan(layout, plan).identityFields[0].value == raw
    else:
        with pytest.raises(ValueError, match="^INVALID_LAYOUT_PLAN$"):
            contract_api().validate_layout_plan(layout, plan)


def extractor():
    name = "buildurprofile_agent.skills.canonical_layout"
    assert util.find_spec(name), "canonical extractor is missing"
    return import_module(name).extract_resume_layout


def append_pdf_operators(pdf, page_index, commands, page_attributes=b"", font=None):
    # Rebuild stream length and xref after extending a synthetic content stream.
    objects = re.findall(rb"\d+ 0 obj\n(.*?)\nendobj", pdf, re.S)
    if font is not None:
        objects[-1] = font
    index = 3 + 2 * page_index
    objects[index - 1] = objects[index - 1].replace(
        b"/MediaBox", page_attributes + b" /MediaBox"
    )
    old = objects[index].split(b"stream\n", 1)[1].rsplit(b"\nendstream", 1)[0]
    stream = old + b"\n" + commands
    objects[index] = (
        f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream"
    )
    body = bytearray(b"%PDF-1.7\n")
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(body))
        body.extend(f"{i} 0 obj\n".encode() + obj + b"\nendobj\n")
    start = len(body)
    body.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        body.extend(f"{offset:010} 00000 n \n".encode())
    return (
        bytes(body)
        + f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF".encode()
    )


def test_blank_page_preserved_without_ocr():
    result = extractor()(pdf_pages([[(10, 200, "Native text")], []]), **META)
    assert result.pageCount == 2
    assert [span.text for span in result.spans] == ["Native text"]


def test_extract_separate_columns_stable_hash_and_rule():
    extract = extractor()
    pdf = pdf_pages([[(10, 200, "Left"), (200, 200, "Right")]])
    pdf = append_pdf_operators(pdf, 0, b"10 160 m 380 160 l S")
    result = extract(pdf, **META)
    assert [span.text for span in result.spans] == ["Left", "Right"]
    assert result.rules[0].bbox == [10, 80, 380, 80]
    assert extract(pdf, **META).sourceRevision == result.sourceRevision


def test_ocr_opt_in_preserves_native_page(monkeypatch):
    extract = extractor()
    pdf = pdf_pages([[(10, 200, "Native text")], []])
    pdf = append_pdf_operators(
        pdf, 1, b"q 380 0 0 200 10 20 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x00 EI Q"
    )
    calls = []

    def run(*args, **kwargs):
        calls.append(True)
        return SimpleNamespace(returncode=0, stdout=TSV.encode(), stderr=b"")

    monkeypatch.setattr(subprocess, "run", run)
    with pytest.raises(ValueError, match="^PDF_NO_TEXT$"):
        extract(pdf, **META)
    assert not calls
    result = extract(pdf, **META, ocr_requested=True, ocr_pages=[2])
    assert calls == [True]
    assert [(s.text, s.page) for s in result.spans if s.sourceType == "pdf"] == [
        ("Native text", 1)
    ]
    assert all(s.page == 2 for s in result.spans if s.sourceType == "ocr")


@pytest.mark.parametrize(
    "rotation,size,rule",
    [
        (0, (120, 160), [10, 60, 100, 60]),
        (90, (160, 120), [100, 10, 100, 100]),
        (180, (120, 160), [20, 100, 110, 100]),
        (270, (160, 120), [60, 20, 60, 110]),
    ],
)
def test_cropped_rotated_text_and_rules_share_display_space(rotation, size, rule):
    pdf = pdf_pages([[(52, 100, "Text"), (240, 150, "Hidden")]])
    pdf = append_pdf_operators(
        pdf,
        0,
        b"50 120 m 140 120 l S",
        f"/CropBox [40 20 160 180] /Rotate {rotation}".encode(),
    )
    layout = extractor()(pdf, **META)
    assert (layout.pages[0].width, layout.pages[0].height) == size
    assert [s.text for s in layout.spans] == ["Text"]
    assert layout.rules[0].bbox == rule
    centers = [
        (layout.spans[0].bbox[i] + layout.spans[0].bbox[i + 2]) / 2 for i in (0, 1)
    ]
    axis = 0 if rotation in (90, 270) else 1
    assert (centers[axis] > rule[axis]) == (rotation in (0, 270))


def test_missing_font_descriptor_still_extracts_readable_text():
    pdf = append_pdf_operators(
        pdf_pages([[(12, 40, "Readable")]]),
        0,
        b"",
        font=b"<< /Type /Font /Subtype /Type1 /BaseFont /UnlistedFont /FontDescriptor << /Type /FontDescriptor /FontName /UnlistedFont >> >>",
    )
    assert [span.text for span in extractor()(pdf, **META).spans] == ["Readable"]


@pytest.mark.parametrize(
    "bad",
    [
        "page",
        "box",
        "infinity",
        "span-limit",
        "retention",
        "empty",
        "repeated-span",
        "rule-limit",
    ],
)
def test_invalid_layout_rejected(bad, golden):
    api = contract_api()
    raw = golden["layout"]
    span = raw["spans"][0]
    if bad == "page":
        span["page"] = 3
    if bad == "box":
        span["bbox"][2] = 401
    if bad == "infinity":
        raw["pages"][0]["width"] = float("inf")
    if bad == "span-limit":
        span["text"] = "X" * 12001
    if bad == "retention":
        raw["expiresAt"] = "2026-12-10T00:00:00Z"
    if bad == "empty":
        span["text"] = "   "
    if bad == "repeated-span":
        raw["spans"].append(span)
    if bad == "rule-limit":
        raw["rules"] *= 5001
    with pytest.raises(ValueError, match="^INVALID_LAYOUT_PLAN$"):
        api.validate_layout_plan(raw, golden["plan"])


def test_page_and_byte_limit_and_all_blank_are_safe():
    extract = extractor()
    for pdf, code in [
        (pdf_pages([[]]), "PDF_NO_TEXT"),
        (pdf_pages([[]] * 21), "PARSE_FAILED"),
        (b"%PDF-" + b" " * 10000000, "PARSE_FAILED"),
    ]:
        with pytest.raises(ValueError, match=f"^{code}$"):
            extract(pdf, **META)


def test_grounding_cannot_reassemble_name_in_reverse(golden):
    plan = golden["plan"]
    field = plan["identityFields"][0]
    field.update(
        value="秋𠮷",
        sourceRefs=[
            dict(spanId="s0", start=3, end=4),
            dict(spanId="s0", start=2, end=3),
        ],
    )
    with pytest.raises(ValueError, match="^INVALID_LAYOUT_PLAN$"):
        contract_api().validate_layout_plan(golden["layout"], plan)


def test_off_crop_image_does_not_require_ocr():
    pdf = append_pdf_operators(
        pdf_pages([[(10, 200, "Native")], []]),
        1,
        b"q 10 0 0 10 200 100 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x00 EI Q",
        b"/CropBox [0 0 100 100]",
    )
    layout = extractor()(pdf, **META)
    assert [s.text for s in layout.spans] == ["Native"]


def test_ocr_requires_boolean_opt_in():
    with pytest.raises(ValueError, match="^OCR_FAILED$"):
        extractor()(pdf_pages([[(10, 20, "Native")]]), **META, ocr_requested="false")


def test_font_size_reflects_pdf_text_matrix_scale():
    pdf = append_pdf_operators(
        pdf_pages([[]]), 0, b"BT /F1 1 Tf 14 0 0 14 30 170 Tm (Scaled) Tj ET"
    )
    (span,) = extractor()(pdf, **META).spans
    assert span.text == "Scaled"
    assert span.fontSize == 14


@pytest.mark.parametrize("value", [True, "1"])
def test_no_js_python_scalar_coercion(golden, value):
    api = contract_api()
    raw = golden["layout"]
    for key in ("page", "fontSize", "bold"):
        span = {**raw["spans"][0], key: value}
        if key == "bold" and type(value) is bool:
            continue
        with pytest.raises(ValueError):
            api.ResumeLayoutV1.model_validate({**raw, "spans": [span]})
    source = golden["source"]
    with pytest.raises(ValueError):
        api.ResumeSourceV3.model_validate(
            {**source, "blocks": [{**source["blocks"][0], "page": value}]}
        )
    plan = golden["plan"]
    plan["anchors"][0]["sourceRefs"][0]["start"] = value
    with pytest.raises(ValueError):
        api.ResumeParsePlanV2.model_validate(plan)
    plan["anchors"][0]["sourceRefs"][0]["start"] = 2
    plan["anchors"][0]["needsReview"] = "false"
    with pytest.raises(ValueError):
        api.ResumeParsePlanV2.model_validate(plan)


@pytest.mark.parametrize(
    "case",
    json.loads((ROOT / "fixtures/resume-layout-parity.v1.json").read_text()),
    ids=lambda c: c["name"],
)
def test_shared_parity(golden, case):
    for path, value in case["patches"]:
        parent = golden
        *parts, last = path.split(".")
        for part in parts:
            parent = parent[int(part) if isinstance(parent, list) else part]
        if isinstance(parent, list) and int(last) == len(parent):
            parent.append(value)
        else:
            parent[int(last) if isinstance(parent, list) else last] = value
    if case["accept"]:
        source = contract_api().materialize_source(golden["layout"], golden["plan"])
        if "firstBlockText" in case:
            assert source.blocks[0].text == case["firstBlockText"]
    else:
        with pytest.raises(ValueError):
            contract_api().materialize_source(golden["layout"], golden["plan"])


def test_rotated_text_matrix_on_rotated_page():
    pdf = append_pdf_operators(
        pdf_pages([[]]),
        0,
        b"BT /F1 12 Tf 0 1 -1 0 42 65 Tm (Canonical) Tj ET",
        b"/Rotate 90",
    )
    assert [s.text for s in extractor()(pdf, **META).spans] == ["Canonical"]


def test_outlined_glyph_ocr(monkeypatch):
    pdf = append_pdf_operators(
        pdf_pages([[(20, 20, "Native")], []]), 1, b"20 20 m 30 60 l 40 20 l S"
    )
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda *a, **kw: SimpleNamespace(returncode=0, stdout=TSV.encode(), stderr=b""),
    )
    layout = extractor()(pdf, **META, ocr_requested=True, ocr_pages=[2])
    assert layout.spans[0].sourceType == "pdf"
    assert any(s.page == 2 and s.sourceType == "ocr" for s in layout.spans)


@pytest.mark.parametrize(
    "text,n", [("a", 20001), ("a" * 12000, 17)], ids=["span-count", "text-limit"]
)
def test_limit_stops_consumption(monkeypatch, text, n):
    module = import_module("buildurprofile_agent.skills.canonical_layout")
    consumed = []

    def spans(*args):
        for _ in range(n + 1):
            consumed.append(True)
            yield dict(
                text=text,
                bbox=[0, 0, 1, 1],
                fontSize=1,
                bold=False,
                sourceType="pdf",
                ocrConfidence=None,
            )

    monkeypatch.setattr(module, "_native_spans", spans)
    with pytest.raises(ValueError, match="^PARSE_FAILED$"):
        extractor()(pdf_pages([[]]), **META)
    assert len(consumed) == n


def test_native_can_finish_while_ocr_waits(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    waiting, release = Event(), Event()

    def fake_ocr(*args, **kwargs):
        waiting.set()
        release.wait(3)
        return SimpleNamespace(returncode=0, stdout=TSV.encode(), stderr=b"")

    monkeypatch.setattr(subprocess, "run", fake_ocr)
    scan = append_pdf_operators(
        pdf_pages([[]]),
        0,
        b"q 380 0 0 200 10 20 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x00 EI Q",
    )
    with ThreadPoolExecutor(2) as pool:
        ocr = pool.submit(extractor(), scan, **META, ocr_requested=True)
        try:
            assert waiting.wait(2)
            native = pool.submit(extractor(), pdf_pages([[(10, 20, "Native")]]), **META)
            assert native.result(timeout=1).spans[0].text == "Native"
        finally:
            release.set()
        assert ocr.result().spans[0].sourceType == "ocr"


def test_white_filled_page_is_blank():
    pdf = append_pdf_operators(
        pdf_pages([[(20, 20, "Native")], []]), 1, b"1 g 0 0 400 240 re f"
    )
    assert extractor()(pdf, **META).pageCount == 2


def test_agent_and_web_ship_identical_unicode_tables():
    from importlib.resources import files

    agent = files("buildurprofile_agent") / "resources/canonical-resume/resume-unicode-14.json"
    web = ROOT / "resources/resume-unicode-14.json"
    assert agent.read_bytes() == web.read_bytes()


@pytest.mark.asyncio
async def test_cancelled_canonical_render_hands_pdfium_off_to_legacy_ocr(monkeypatch):
    import asyncio
    from threading import Event, Lock, local
    from PIL import Image
    from buildurprofile_agent.skills import canonical_layout, ocr, pdfium_runtime

    canonical_rendering = Event()
    successor_ready = Event()
    release_render = Event()
    canonical_closed = Event()
    native_overlap = []
    native_without_guard = []
    ocr_under_guard = []
    jobs = local()

    class ObservedLock:
        def __init__(self):
            self.lock = Lock()

        def __enter__(self):
            if jobs.kind == "legacy":
                successor_ready.set()
            self.lock.acquire()
            jobs.in_native_guard = True

        def __exit__(self, *exc):
            jobs.in_native_guard = False
            self.lock.release()

    guard = ObservedLock()
    monkeypatch.setattr(pdfium_runtime, "lock", guard)

    def check_native(operation):
        if not getattr(jobs, "in_native_guard", False):
            native_without_guard.append((jobs.kind, operation))

    class Bitmap:
        def to_pil(self):
            check_native("to_pil")
            return Image.new("RGB", (16, 16))

        def close(self):
            check_native("bitmap close")

    class Page:
        def render(self, *, scale):
            check_native("render")
            if jobs.kind == "canonical":
                canonical_rendering.set()
                if not release_render.wait(5):
                    raise TimeoutError
            return Bitmap()

        def close(self):
            check_native("page close")

    class Document:
        def __init__(self, _):
            check_native("document open")
            if jobs.kind == "legacy":
                native_overlap.append(canonical_rendering.is_set() and not release_render.is_set())
                successor_ready.set()

        def __len__(self):
            check_native("page count")
            return 1

        def __getitem__(self, index):
            check_native("page open")
            return Page()

        def close(self):
            check_native("document close")
            if jobs.kind == "canonical":
                canonical_closed.set()

    def fake_ocr(*args, **kwargs):
        if getattr(jobs, "in_native_guard", False):
            ocr_under_guard.append(jobs.kind)
        return SimpleNamespace(returncode=0, stdout=TSV.encode(), stderr=b"")

    monkeypatch.setattr(pdfium_runtime, "PdfDocument", Document)
    monkeypatch.setattr(canonical_layout, "PageSpace", lambda page: SimpleNamespace(width=400, height=240))
    monkeypatch.setattr(canonical_layout, "_graphics", lambda *args: True)
    monkeypatch.setattr(canonical_layout, "_native_spans", lambda *args: (span for span in ()))
    monkeypatch.setattr(subprocess, "run", fake_ocr)
    document = pdf_pages([[]])

    def run_canonical():
        jobs.kind = "canonical"
        canonical_layout.extract_resume_layout(document, **META, ocr_requested=True)

    def run_legacy():
        jobs.kind = "legacy"
        return ocr.ocr_pdf_pages(document, [1], **META)

    first = asyncio.create_task(asyncio.to_thread(run_canonical))
    try:
        assert await asyncio.to_thread(canonical_rendering.wait, 3)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        second = asyncio.create_task(asyncio.to_thread(run_legacy))
        assert await asyncio.to_thread(successor_ready.wait, 3)
        assert native_overlap == []
    finally:
        release_render.set()

    assert (await second).blocks[0].sourceType == "ocr"
    assert await asyncio.to_thread(canonical_closed.wait, 3)
    assert native_overlap == [False]
    assert native_without_guard == []
    assert ocr_under_guard == []
