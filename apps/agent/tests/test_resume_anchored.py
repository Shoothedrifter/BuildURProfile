"""The legacy browser parser fixes item boundaries before AI formatting."""

from datetime import datetime, timedelta, timezone

import pytest

from buildurprofile_agent.contracts import ResumeSourceV1, ResumeSourceV2, validate_resume_draft
from buildurprofile_agent.providers.text_model import FallbackTextModel, FormattedOutputError
from buildurprofile_agent.skills.anchored_formatter import (
    align_anchors, format_anchors, make_anchored_draft,
)
from buildurprofile_agent.skills.item_splitter import _facts


@pytest.mark.parametrize("separator", ["|", "｜", " "])
def test_basic_facts_recognize_pdf_spaced_email_and_segmented_phone(separator):
    text = f"合成用户\n139-2468-1357 {separator} sample2042@example. test"
    facts = {fact["key"]: fact for fact in _facts("basicInfo", text)}
    assert facts["email"]["value"] == "sample2042@example.test"
    assert facts["phone"]["value"] == "139-2468-1357"
    assert not facts["email"]["included"]
    assert not facts["phone"]["included"]


@pytest.mark.parametrize("email", ["13924681357@example.test", "123456789@example. test"])
def test_basic_facts_do_not_mistake_email_digits_for_a_phone(email):
    facts = {fact["key"]: fact for fact in _facts("basicInfo", f"合成用户\n{email}")}
    assert facts["email"]["value"] == email.replace(" ", "")
    assert "phone" not in facts


def source(*lines: str) -> dict:
    uploaded = datetime(2026, 11, 9, tzinfo=timezone.utc)
    return {
        "version": "resume-source-v1", "fileId": "file-1", "extractionVersion": "pdf-layout-v1",
        "uploadedAt": uploaded.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "expiresAt": (uploaded + timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "pageCount": 1,
        "blocks": [{"blockId": f"p1_b{index}", "page": 1,
                    "bbox": [20, 10 + index * 20, 200, 25 + index * 20],
                    "fontSize": 12, "bold": False, "readingOrder": index, "text": line}
                   for index, line in enumerate(lines)],
    }


def v2_source(*pages: list[dict]) -> dict:
    """构造 v2 来源：每个参数是一页的块规格（text/sourceType/ocrConfidence）。"""
    uploaded = datetime(2026, 11, 9, tzinfo=timezone.utc)
    blocks = []
    for page, specs in enumerate(pages, start=1):
        for index, spec in enumerate(specs):
            blocks.append({"blockId": f"p{page}_b{index}", "page": page,
                           "bbox": [20, 10 + index * 20, 200, 25 + index * 20],
                           "fontSize": 12, "bold": False, "readingOrder": index, **spec})
    return {"version": "resume-source-v2", "fileId": "file-1",
            "extractionVersion": "pdf-layout-v2",
            "uploadedAt": uploaded.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "expiresAt": (uploaded + timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "pageCount": len(pages), "blocks": blocks}


@pytest.mark.parametrize("award_lines", [
    ["共获学科竞赛 60 项", "国家级竞赛 18 项，省级竞赛 33 项，国际级竞赛 9 项"],
    ["共获学科竞赛奖项60项（其中国家级18项、省级33项、国际级9项）"],
    ["共获学科竞赛60项。", "包括：国家级18项，省级33项，国际级9项。"],
    ["共获学科竞赛60项：国家级竞赛18项，省级竞赛33项，国际级竞赛9项。"],
])
def test_highlight_candidates_use_only_anchored_source_and_preserve_legacy_drafts(award_lines):
    lines = [*award_lines,
        "国家级竞赛 2 项", "成果：平台粉丝增长２５％，互动量增长40.0%",
        "预计收藏量增长15%", "粉丝增长30%", "报名人数降低了-12.0%，转发量提升+10%",
    ]
    split = len(award_lines)
    raw = source(*lines)
    plan = {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "awards", "page": 1, "text": "\n".join(award_lines)},
        {"anchorId": "a1", "kind": "awards", "page": 1, "text": lines[split]},
        {"anchorId": "a2", "kind": "campusExperience", "page": 1, "text": "\n".join(lines[split + 1:])},
    ]}
    anchors = align_anchors(raw, plan)
    formatted = [{"anchorId": anchor["anchorId"], "kind": anchor["kind"],
                  "title": "摘要", "details": "同一来源", "confidence": .95} for anchor in anchors]

    def items(draft, kind):
        return next(section["items"] for section in draft["sections"] if section["kind"] == kind)

    def build(formatted_items, **kwargs):
        return make_anchored_draft(raw, "resume-1", anchors, formatted_items,
                                   **kwargs).model_dump(exclude_none=True)

    first = build(formatted, include_highlights=True)
    second = build([{**item, "details": "另一种措辞和换行\n"} for item in formatted],
                   include_highlights=True)
    expected = [
        ("award-total", "学科竞赛奖项", "60", "项", "p1_b0"),
        ("award-tier", "国家级", "18", "项", f"p1_b{split - 1}"),
        ("award-tier", "省级", "33", "项", f"p1_b{split - 1}"),
        ("award-tier", "国际级", "9", "项", f"p1_b{split - 1}"),
    ]
    for draft in (first, second):
        award, isolated = items(draft, "awards")
        actual = award["presentationHighlights"]
        assert [(h["type"], h["label"], h["value"], h["unit"], h["sourceBlockId"])
                for h in actual] == expected
        assert all(h["selected"] is False and h["origin"] == "source" for h in actual)
        assert isolated["presentationHighlights"] == []
        campus = items(draft, "campusExperience")[0]["presentationHighlights"]
        assert [(h["label"], h["value"], h["unit"], h["sourceBlockId"]) for h in campus] == [
            ("互动量增长", "40", "%", f"p1_b{split + 1}"),
            ("报名人数降低", "-12", "%", f"p1_b{split + 4}"),
            ("转发量提升", "10", "%", f"p1_b{split + 4}"),
        ]
    assert "presentationHighlights" not in items(build(formatted), "awards")[0]


def test_optional_highlight_error_keeps_item_source_and_formatted_details(monkeypatch):
    from buildurprofile_agent.skills import anchored_formatter

    def fail(*args):
        raise ValueError("synthetic extractor failure")

    monkeypatch.setattr(anchored_formatter, "extract_presentation_highlights", fail)
    raw = source("共获学科竞赛奖项60项")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "awards", "page": 1, "text": "共获学科竞赛奖项60项"},
    ]})
    draft = make_anchored_draft(raw, "resume-1", anchors, [
        {"anchorId": "a0", "kind": "awards", "title": "竞赛经历", "details": "奖项汇总", "confidence": .95},
    ], include_highlights=True)
    item = next(section.items[0] for section in draft.sections if section.kind == "awards")
    assert item.presentationHighlights == []
    assert item.sourceText == "共获学科竞赛奖项60项"
    assert item.details == "奖项汇总"


def test_browser_anchor_without_pdfplumber_evidence_cannot_disappear_silently():
    raw = source("项目甲", "完成模型训练")
    plan = {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1, "text": "项目甲\n完成模型训练"},
        {"anchorId": "a1", "kind": "awards", "page": 1, "text": "校级创新奖"},
    ]}
    with pytest.raises(ValueError, match="unaligned browser anchor"):
        align_anchors(raw, plan)


@pytest.mark.parametrize("contact_first", [True, False])
def test_shared_contact_evidence_prefers_the_specific_anchor_regardless_of_plan_order(contact_first):
    raw = source("邮箱：sample@example.test", "完成合成项目开发")
    contact = {"anchorId": "a0", "kind": "basicInfo", "page": 1,
               "text": "sample@example.test"}
    project = {"anchorId": "a1", "kind": "projects", "page": 1,
               "text": "完成合成项目开发\nsample@example.test"}
    plan = {"version": "resume-parse-plan-v1",
            "anchors": [contact, project] if contact_first else [project, contact]}
    anchors = {anchor["anchorId"]: anchor for anchor in align_anchors(raw, plan)}
    assert anchors["a0"]["sourceBlockIds"] == ["p1_b0"]
    assert anchors["a1"]["sourceBlockIds"] == ["p1_b1"]


@pytest.mark.parametrize("heading", ["项目经验 PROJECT EXPERIENCE", "• 项目经验 PROJECT EXPERIENCE："])
def test_bilingual_section_heading_belongs_to_the_following_anchor(heading):
    raw = source("个人简介样例", heading, "完成合成项目开发")
    plan = {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "basicInfo", "page": 1, "text": "个人简介样例"},
        {"anchorId": "a1", "kind": "projects", "page": 1, "text": "完成合成项目开发"},
    ]}
    anchors = align_anchors(raw, plan)
    assert anchors[0]["sourceBlockIds"] == ["p1_b0"]
    assert anchors[1]["sourceBlockIds"] == ["p1_b1", "p1_b2"]
    assert not any(anchor["needsReview"] for anchor in anchors)


class FakeModel:
    def __init__(self, answer: dict):
        self.answer = answer
        self.calls = []

    async def generate_json(self, name: str, schema: dict, prompt: str) -> dict:
        self.calls.append(name)
        return self.answer


@pytest.mark.asyncio
async def test_browser_anchors_keep_a_paragraph_inside_one_project_item():
    raw = source("项目经历", "项目甲 2025.01-2025.06", "完成数据清洗和模型训练",
                 "实现模型部署并验证效果", "校园经历", "学生会主席 2024.09-2025.06",
                 "组织校园活动")
    plan = {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲 2025.01-2025.06\n完成数据清洗和模型训练\n实现模型部署并验证效果"},
        {"anchorId": "a1", "kind": "campusExperience", "page": 1,
         "text": "学生会主席 2024.09-2025.06\n组织校园活动"},
    ]}
    anchors = align_anchors(raw, plan)
    assert len(anchors) == 2
    assert [anchor["sourceBlockIds"] for anchor in anchors] == [
        ["p1_b0", "p1_b1", "p1_b2", "p1_b3"], ["p1_b4", "p1_b5", "p1_b6"]]
    model = FakeModel({"items": [
        {"anchorId": "a0", "kind": "projects", "title": "项目甲", "details": "- 完成数据清洗和模型训练\n- 实现模型部署并验证效果", "confidence": .9},
        {"anchorId": "a1", "kind": "campusExperience", "title": "学生会主席", "details": "- 组织校园活动", "confidence": .9},
    ]})
    formatted = await format_anchors(raw, anchors, model)
    draft = make_anchored_draft(raw, "resume-1", anchors, formatted)
    assert model.calls == ["resume_format_v1"]
    sections = {section.kind: section for section in draft.sections}
    assert len(sections["projects"].items) == 1
    assert len(sections["campusExperience"].items) == 1
    assert sections["projects"].items[0].details.startswith("- 完成")
    assert not sections["projects"].items[0].included


@pytest.mark.asyncio
async def test_format_prompt_pins_summary_language_to_the_resume_language():
    # 语言约束回归钉：全英文指令会把中文简历的总结带偏成英文，
    # prompt 必须要求 title/details 跟随简历语言（中文简历用中文，不切换英文）
    raw = source("项目甲", "完成模型训练")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1, "text": "项目甲\n完成模型训练"}]})

    class PromptSpy:
        def __init__(self):
            self.prompts = []

        async def generate_json(self, name: str, schema: dict, prompt: str) -> dict:
            self.prompts.append(prompt)
            return {"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                               "details": "- 完成模型训练", "confidence": .9}]}

    spy = PromptSpy()
    await format_anchors(raw, anchors, spy)
    assert spy.prompts, "应至少发出一次格式化请求"
    assert "same language as the resume" in spy.prompts[0]
    assert "never in English" in spy.prompts[0]


@pytest.mark.asyncio
async def test_formatter_rejects_a_model_that_splits_one_anchor_into_two_items():
    raw = source("项目甲", "第一句职责", "第二句职责")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲\n第一句职责\n第二句职责"}]})
    model = FakeModel({"items": [
        {"anchorId": "a0", "kind": "projects", "title": "项目甲", "details": "第一句职责", "confidence": .95},
        {"anchorId": "a0", "kind": "projects", "title": "项目甲", "details": "第二句职责", "confidence": .95},
    ]})
    with pytest.raises(ValueError, match="anchor|duplicate|format"):
        await format_anchors(raw, anchors, model)


@pytest.mark.asyncio
async def test_only_a_whole_other_anchor_can_move_to_skills():
    raw = source("编程技能", "熟悉 Python 与 SQL")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "other", "page": 1,
         "text": "编程技能\n熟悉 Python 与 SQL"}]})
    high = FakeModel({"items": [{"anchorId": "a0", "kind": "skills", "title": "编程技能",
                                  "details": "- 熟悉 Python 与 SQL", "confidence": .95}]})
    draft = make_anchored_draft(raw, "resume-1", anchors, await format_anchors(raw, anchors, high))
    assert len(next(section for section in draft.sections if section.kind == "skills").items) == 1
    low = FakeModel({"items": [{"anchorId": "a0", "kind": "skills", "title": "编程技能",
                                 "details": "- 熟悉 Python 与 SQL", "confidence": .6}]})
    with pytest.raises(ValueError, match="kind|confidence"):
        await format_anchors(raw, anchors, low)


@pytest.mark.asyncio
async def test_formatter_rejects_unseen_numeric_claims():
    raw = source("项目甲", "完成模型训练")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲\n完成模型训练"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                  "details": "训练准确率提升 90%", "confidence": .99}]})
    with pytest.raises(ValueError, match="number|source|claim"):
        await format_anchors(raw, anchors, model)


@pytest.mark.asyncio
async def test_formatter_accepts_date_spacing_changes_without_inventing_numbers():
    raw = source("项目甲 2025.01 - 2025.06")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲 2025.01 - 2025.06"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                  "details": "2025.01-2025.06", "confidence": .9}]})
    assert (await format_anchors(raw, anchors, model))[0]["details"] == "2025.01-2025.06"


@pytest.mark.asyncio
async def test_formatter_accepts_chinese_calendar_dates_normalized_to_numeric():
    # 中文简历常写「2022年9月」，模型规范化为 2022.09 时数字必须按等价类回源，而非逐字匹配
    raw = source("华大学 2022年9月 - 2026年6月 本科在读")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "education", "page": 1,
         "text": "华大学 2022年9月 - 2026年6月 本科在读"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "education", "title": "华大学",
                                  "details": "2022.09-2026.06 本科在读", "confidence": .9}]})
    formatted = await format_anchors(raw, anchors, model)
    assert formatted[0]["details"] == "2022.09-2026.06 本科在读"


@pytest.mark.asyncio
async def test_formatter_accepts_separator_and_leading_zero_variants():
    # 分隔符（/ - .）与月份前导零属于排版差异：2022/9 与 2022.09 是同一个数字
    raw = source("某公司 2022/9 - 2026/6 前端实习")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "workExperience", "page": 1,
         "text": "某公司 2022/9 - 2026/6 前端实习"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "workExperience", "title": "某公司",
                                  "details": "2022.09 - 2026.06 前端实习", "confidence": .9}]})
    formatted = await format_anchors(raw, anchors, model)
    assert formatted[0]["details"] == "2022.09 - 2026.06 前端实习"


@pytest.mark.asyncio
async def test_formatter_accepts_dates_from_split_pdf_text_items():
    # PDF 常把日期拆成独立文本块（2022 09），去空白后粘连成 202209；按数字位整体等价即可回源
    raw = source("某公司 2022 09 - 2026 06 前端实习")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "workExperience", "page": 1,
         "text": "某公司 2022 09 - 2026 06 前端实习"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "workExperience", "title": "某公司",
                                  "details": "2022.09-2026.06 前端实习", "confidence": .9}]})
    formatted = await format_anchors(raw, anchors, model)
    assert formatted[0]["details"] == "2022.09-2026.06 前端实习"


@pytest.mark.asyncio
async def test_formatter_still_rejects_rearranged_or_invented_number_segments():
    # 等价类只容忍排版差异：把 9 月改写成 90、或凭空多一个数量级，依然必须拒绝
    raw = source("华大学 2022年9月 入学", "服务 3000 万用户")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "education", "page": 1, "text": "华大学 2022年9月 入学"},
        {"anchorId": "a1", "kind": "projects", "page": 1, "text": "服务 3000 万用户"}]})
    model = FakeModel({"items": [
        {"anchorId": "a0", "kind": "education", "title": "华大学",
         "details": "2022.90 入学", "confidence": .9},
        {"anchorId": "a1", "kind": "projects", "title": "增长项目",
         "details": "服务 30000 万用户", "confidence": .9}]})
    with pytest.raises(ValueError, match="number|source|claim"):
        await format_anchors(raw, anchors, model)


@pytest.mark.asyncio
async def test_number_rejection_does_not_log_private_anchor_text():
    raw = source("项目甲", "完成模型训练")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲\n完成模型训练"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                  "details": "训练准确率提升 90%", "confidence": .99}]})
    with pytest.raises(ValueError, match=r"absent from source") as error:
        await format_anchors(raw, anchors, model)
    assert "项目甲" not in str(error.value)
    assert "90" not in str(error.value)


@pytest.mark.asyncio
async def test_number_rejection_is_a_formatted_output_error_with_anchor_id():
    # 数字回源失败属于「该候选输出不合格」：抛 FormattedOutputError 并带 anchorId 定位条目；
    # 被拒数字与锚文本原文仍不进消息（隐私护栏）
    raw = source("项目甲", "完成模型训练")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲\n完成模型训练"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                  "details": "训练准确率提升 90%", "confidence": .99}]})
    with pytest.raises(FormattedOutputError, match=r"absent from source anchor=a0") as error:
        await format_anchors(raw, anchors, model)
    assert "90" not in str(error.value)


@pytest.mark.asyncio
async def test_format_anchors_switches_candidate_when_number_grounding_fails():
    # 主力候选输出的数字不可回源时，经链的 run_with_fallback 换下一候选重新格式化，任务不再终结
    raw = source("项目甲", "完成模型训练")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲\n完成模型训练"}]})
    bad = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                "details": "训练准确率提升 90%", "confidence": .99}]})
    good = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                 "details": "- 完成模型训练", "confidence": .9}]})
    formatted = await format_anchors(raw, anchors, FallbackTextModel([bad, good]))
    assert formatted[0]["details"] == "- 完成模型训练"
    # bad 候选输出恒不可回源：立即切换，保留备用候选的执行预算。
    assert bad.calls == ["resume_format_v1"]
    assert good.calls == ["resume_format_v1"]


@pytest.mark.asyncio
async def test_invalid_candidate_does_not_exhaust_formatter_skill_before_fallback():
    import asyncio
    from dataclasses import replace
    from buildurprofile_agent.skills.registry import default_registry
    raw = source("项目甲", "完成模型训练")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1, "text": "项目甲\n完成模型训练"}]})
    class SlowInvalid(FakeModel):
        async def generate_json(self, *args):
            await asyncio.sleep(.04)
            return await super().generate_json(*args)
    bad = SlowInvalid({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                 "details": "训练准确率提升 90%", "confidence": .9}]})
    good = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                "details": "- 完成模型训练", "confidence": .9}]})
    registry = default_registry()
    registry._skills['resume.format.v1'] = replace(registry._skills['resume.format.v1'], timeout_seconds=.1)
    result = await registry.run('resume.format.v1', {'source': raw, 'anchors': anchors},
                                grants={'text_model': FallbackTextModel([bad, good])})
    assert result[0]['details'] == '- 完成模型训练'
    assert bad.calls == ['resume_format_v1']
    assert good.calls == ['resume_format_v1']


@pytest.mark.asyncio
async def test_compaction_retry_stays_inside_the_same_candidate_budget(monkeypatch):
    import asyncio
    from buildurprofile_agent.providers import text_model
    monkeypatch.setattr(text_model, 'FALLBACK_TIMEOUT_SECONDS', .12)
    raw = source('项目甲', '完成模型训练' * 80)
    anchors = align_anchors(raw, {'version':'resume-parse-plan-v1','anchors':[
        {'anchorId':'a0','kind':'projects','page':1,'text':'项目甲\n'+'完成模型训练'*80}]})
    cancelled = asyncio.Event()
    class NeedsCompaction:
        calls = 0
        async def generate_json(self, *args):
            self.calls += 1
            if self.calls == 1:
                return {'items':[dict(anchorId='a0',kind='projects',title='项目甲',
                                      details='完成模型训练'*80,confidence=.9)]}
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()
    first = NeedsCompaction()
    good = FakeModel({'items':[dict(anchorId='a0',kind='projects',title='项目甲',
                                   details='- 完成模型训练',confidence=.9)]})
    result = await asyncio.wait_for(format_anchors(raw, anchors, FallbackTextModel([first, good])), .5)
    assert result[0]['details'] == '- 完成模型训练'
    assert first.calls == 2 and cancelled.is_set()
    assert good.calls == ['resume_format_v1']


@pytest.mark.asyncio
async def test_formatter_accepts_a_label_and_score_fused_after_whitespace_removal():
    # 「CET-6：575」被写成「CET-6 575」后去空白粘连成 6575：按原文数字流的子串回源
    raw = source("英语类：雅思：6.5 CET-6：575 CET-4：542")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "skills", "page": 1,
         "text": "英语类：雅思：6.5 CET-6：575 CET-4：542"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "skills", "title": "语言能力",
                                  "details": "CET-6 575、CET-4 542", "confidence": .9}]})
    formatted = await format_anchors(raw, anchors, model)
    assert formatted[0]["details"] == "CET-6 575、CET-4 542"


@pytest.mark.asyncio
async def test_unseen_latin_terms_require_review_without_fragmenting_the_item():
    raw = source("项目甲", "完成模型训练")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲\n完成模型训练"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                  "details": "使用 NewTech 完成模型训练", "confidence": .9}]})
    formatted = await format_anchors(raw, anchors, model)
    draft = make_anchored_draft(raw, "resume-1", anchors, formatted)
    project = next(section for section in draft.sections if section.kind == "projects").items[0]
    assert project.needsReview
    assert len(next(section for section in draft.sections if section.kind == "projects").items) == 1


@pytest.mark.asyncio
async def test_long_anchor_is_retried_until_it_becomes_short_readable_bullets():
    body = "负责模型训练、验证与部署。" * 35
    raw = source("项目甲", body)
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "projects", "page": 1,
         "text": "项目甲\n" + body}]})

    class SequenceModel:
        calls = 0

        async def generate_json(self, name, schema, prompt):
            self.calls += 1
            details = body[:int(len(body) * .9)] if self.calls == 1 else (
                "- 负责模型训练与验证\n- 完成模型部署")
            return {"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                               "details": details, "confidence": .9}]}

    model = SequenceModel()
    output = await format_anchors(raw, anchors, model)
    assert model.calls == 2
    assert output[0]["details"] == "- 负责模型训练与验证\n- 完成模型部署"


@pytest.mark.asyncio
async def test_basic_name_survives_when_browser_anchor_contains_many_contact_lines():
    profile = "个人主页：https://example.com/" + "a" * 100
    raw = source("林青", profile, "lin@example.com", "电话：13800138000", "所在地：杭州")
    anchors = align_anchors(raw, {"version": "resume-parse-plan-v1", "anchors": [
        {"anchorId": "a0", "kind": "basicInfo", "page": 1,
         "text": f"林青\n{profile}\nlin@example.com\n电话：13800138000\n所在地：杭州"}]})
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "basicInfo", "title": "林青",
                                  "details": "所在地：杭州", "confidence": .9}]})
    draft = make_anchored_draft(raw, "resume-1", anchors, await format_anchors(raw, anchors, model))
    item = next(section for section in draft.sections if section.kind == "basicInfo").items[0]
    assert {fact.key for fact in item.facts} >= {"name", "email", "phone"}


def test_facts_cut_name_at_next_labeled_field_on_a_merged_header_line():
    # 浏览器 anchor 把「姓名行（值）」「纯邮箱行」「电话邮箱行」「姓名标签行」按 field 顺序拼在一起，
    # 首行是姓名与年龄、政治面貌混排的文本，姓名必须锚定到「姓名：」行并截断到下一个键之前
    text = ("李纳 年龄：22岁 政治面貌：中共党员\n"
            "2684417753@example.com\n"
            "电话： 13800138000 邮箱： 2684417753@example.com\n"
            "姓名：李纳 年龄：22岁 政治面貌：中共党员")
    facts = {fact["key"]: fact["value"] for fact in _facts("basicInfo", text)}
    assert facts["name"] == "李纳"
    assert facts["phone"] == "13800138000"


def test_facts_phone_prefers_mobile_number_over_bare_email_digits():
    text = "王芳\n1234567890@example.com\n电话： 13900139000 邮箱： 1234567890@example.com"
    facts = {fact["key"]: fact["value"] for fact in _facts("basicInfo", text)}
    assert facts["phone"] == "13900139000"
    assert facts["name"] == "王芳"


def test_facts_phone_fallback_skips_digits_followed_by_an_at_sign():
    # 简历只有座机时，放宽匹配不得把邮箱本地部分的数字当成电话
    text = "王芳\n1234567890@example.com\n电话： 0571-87654321"
    facts = {fact["key"]: fact["value"] for fact in _facts("basicInfo", text)}
    assert facts["phone"] == "0571-87654321"


@pytest.mark.asyncio
async def test_source_text_joins_anchored_blocks_verbatim_across_pages_and_ocr():
    # sourceText 是锚定 source blocks 的逐字拼接：跨页锚定块按文档序（第 1 页在前），
    # OCR 块照常计入、不因低置信度裁剪；needsReview 机制另行把关
    raw = v2_source([{"text": "项目甲", "sourceType": "pdf"},
                     {"text": "完成模型训练", "sourceType": "pdf"}],
                    [{"text": "实现模型部署", "sourceType": "ocr", "ocrConfidence": .6}])
    # align_anchors 只把块分配给同页锚点，跨页锚定（条目原文跨第 1、2 页）按其输出形状手工构造
    anchors = [{"anchorId": "a0", "kind": "projects", "page": 1,
                "text": "项目甲\n完成模型训练\n实现模型部署",
                "sourceBlockIds": ["p1_b0", "p1_b1", "p2_b0"],
                "confidence": 1.0, "needsReview": True}]
    model = FakeModel({"items": [{"anchorId": "a0", "kind": "projects", "title": "项目甲",
                                  "details": "- 完成模型训练\n- 实现模型部署", "confidence": .9}]})
    draft = make_anchored_draft(raw, "resume-1", anchors, await format_anchors(raw, anchors, model))
    item = next(section for section in draft.sections if section.kind == "projects").items[0]
    assert item.sourceText == "项目甲\n完成模型训练\n实现模型部署"
    assert item.needsReview
    validate_resume_draft(draft.model_dump(), ResumeSourceV2.model_validate(raw))


@pytest.mark.asyncio
async def test_oversized_source_text_is_emptied_and_flagged_without_touching_neighbors():
    # 单条拼接超过 12000 字符：该条 sourceText 置空并标记待核对，不硬失败整份简历；
    # 同草稿正常条目（含恰好 12000 的边界）保持逐字全文
    raw = source("甲" * 6000, "乙" * 6000, "丙" * 5999, "丁" * 6000)
    anchors = [
        {"anchorId": "a0", "kind": "projects", "page": 1, "text": "超长条目",
         "sourceBlockIds": ["p1_b0", "p1_b1"], "confidence": 1.0, "needsReview": False},
        {"anchorId": "a1", "kind": "campusExperience", "page": 1, "text": "边界条目",
         "sourceBlockIds": ["p1_b2", "p1_b3"], "confidence": 1.0, "needsReview": False}]
    model = FakeModel({"items": [
        {"anchorId": "a0", "kind": "projects", "title": "超长条目", "details": "- 摘要", "confidence": .9},
        {"anchorId": "a1", "kind": "campusExperience", "title": "边界条目", "details": "- 摘要", "confidence": .9}]})
    draft = make_anchored_draft(raw, "resume-1", anchors, await format_anchors(raw, anchors, model))
    sections = {section.kind: section for section in draft.sections}
    oversized = sections["projects"].items[0]
    assert oversized.sourceText == ""
    assert oversized.needsReview is True
    boundary = sections["campusExperience"].items[0]
    assert boundary.sourceText == "丙" * 5999 + "\n" + "丁" * 6000
    assert len(boundary.sourceText) == 12000
    assert boundary.needsReview is False
    validate_resume_draft(draft.model_dump(), ResumeSourceV1.model_validate(raw))
